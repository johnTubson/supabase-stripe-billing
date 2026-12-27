import Stripe from 'stripe';
import { z } from 'zod';

import {
  InvalidWebhookError,
  StripeGatewayError,
  type ListedSubscription,
  type StripeEventSignal,
  type StripeGateway,
  type SubscriptionSnapshot,
} from './gateway';
import {
  createdCustomerSchema,
  eventSchema,
  hostedPageSchema,
  openInvoiceSchema,
  pageSchema,
  subscriptionOwnerSchema,
  subscriptionSchema,
} from './stripe-schemas';

const PAGE_SIZE = 100;

interface StripeGatewayOptions {
  readonly secretKey: string;
  readonly webhookSecret: string;
  readonly apiUrl?: string;
  readonly requestTimeoutMs?: number;
  /** For one whole customer. The last request may overrun it by one request timeout. */
  readonly fetchBudgetMs?: number;
  /** For the whole account. Paging longer than this needs a longer route limit too. */
  readonly listBudgetMs?: number;
  readonly fetch?: typeof fetch;
}

interface PageRequest {
  readonly limit: number;
  readonly starting_after?: string;
}

function toHostConfig({ hostname, port, protocol }: URL): Stripe.StripeConfig {
  return { host: hostname, port, protocol: protocol === 'http:' ? 'http' : 'https' };
}

type UndatedSubscription = Omit<SubscriptionSnapshot, 'pastDueSince'>;

/** Null when a past_due subscription has no open invoice to date it from. */
function withPastDueDate(
  subscription: UndatedSubscription,
  owedSince: ReadonlyMap<string, Date>,
): SubscriptionSnapshot | null {
  if (subscription.status !== 'past_due') return { ...subscription, pastDueSince: null };
  const pastDueSince = owedSince.get(subscription.id);
  return pastDueSince === undefined ? null : { ...subscription, pastDueSince };
}

function toGatewayError(error: unknown): StripeGatewayError {
  if (error instanceof StripeGatewayError) return error;
  if (error instanceof z.ZodError) {
    const fields = error.issues.map((issue) => `${issue.path.join('.')}:${issue.code}`);
    return new StripeGatewayError('stripe_unexpected_response', fields.join(' '));
  }
  if (error instanceof Stripe.errors.StripeConnectionError) {
    return new StripeGatewayError('stripe_unreachable');
  }
  if (error instanceof Stripe.errors.StripeError) {
    const detail = error.requestId ?? null;
    if (error.statusCode === 429) return new StripeGatewayError('stripe_rate_limited', detail);
    if (error.statusCode !== undefined && error.statusCode >= 400 && error.statusCode < 500) {
      return new StripeGatewayError('stripe_request_rejected', detail);
    }
    return new StripeGatewayError('stripe_unavailable', detail);
  }
  throw error;
}

export function createStripeGateway({
  secretKey,
  webhookSecret,
  apiUrl,
  requestTimeoutMs = 10_000,
  fetchBudgetMs = 30_000,
  listBudgetMs = 40_000,
  fetch: send = fetch,
}: StripeGatewayOptions): StripeGateway {
  const stripe = new Stripe(secretKey, {
    ...(apiUrl !== undefined && toHostConfig(new URL(apiUrl))),
    // The queue retries with backoff. Retrying here too would eat into the lease.
    maxNetworkRetries: 0,
    timeout: requestTimeoutMs,
    telemetry: false,
    // A cached answer would defeat the refetch, and this client's timeout covers the whole request.
    httpClient: Stripe.createFetchHttpClient((input: string | URL | Request, init?: RequestInit) =>
      send(input, { ...init, cache: 'no-store' }),
    ),
  });

  async function fetchAll<T extends { readonly id: string }>(
    item: z.ZodType<T>,
    deadline: number,
    fetchPage: (page: PageRequest) => Promise<unknown>,
  ): Promise<readonly T[]> {
    const items = z.array(item);
    const all: T[] = [];
    for (;;) {
      if (Date.now() >= deadline) throw new StripeGatewayError('stripe_deadline_exceeded');
      const last = all.at(-1);
      const page = pageSchema.parse(
        await fetchPage({ limit: PAGE_SIZE, ...(last && { starting_after: last.id }) }),
      );
      all.push(...items.parse(page.data));
      if (!page.has_more) return all;
      if (page.data.length === 0) {
        throw new StripeGatewayError('stripe_unexpected_response', 'empty page with has_more');
      }
    }
  }

  async function fetchOwedSince(
    deadline: number,
    filter: { readonly customer?: string } = {},
  ): Promise<ReadonlyMap<string, Date>> {
    const invoices = await fetchAll(openInvoiceSchema, deadline, (page) =>
      stripe.invoices.list({ ...filter, status: 'open', ...page }),
    );
    const oldest = new Map<string, Date>();
    for (const { subscriptionId, owedSince } of invoices) {
      if (subscriptionId === null || owedSince === null) continue;
      const known = oldest.get(subscriptionId);
      if (known === undefined || owedSince < known) oldest.set(subscriptionId, owedSince);
    }
    return oldest;
  }

  return {
    readEvent(rawBody, signature): StripeEventSignal {
      let event: unknown;
      try {
        event = stripe.webhooks.constructEvent(rawBody, signature, webhookSecret);
      } catch (error) {
        const forged = error instanceof Stripe.errors.StripeSignatureVerificationError;
        throw new InvalidWebhookError(forged ? 'bad_signature' : 'bad_payload');
      }
      const parsed = eventSchema.safeParse(event);
      if (!parsed.success) throw new InvalidWebhookError('bad_payload');
      return parsed.data;
    },

    async fetchSubscriptions(customer): Promise<readonly SubscriptionSnapshot[]> {
      const deadline = Date.now() + fetchBudgetMs;
      try {
        const subscriptions = await fetchAll(subscriptionSchema, deadline, (page) =>
          stripe.subscriptions.list({ customer, status: 'all', ...page }),
        );
        const owedSince = subscriptions.some(({ status }) => status === 'past_due')
          ? await fetchOwedSince(deadline, { customer })
          : new Map<string, Date>();

        return subscriptions.map((subscription) => {
          const dated = withPastDueDate(subscription, owedSince);
          if (dated !== null) return dated;
          throw new StripeGatewayError('past_due_without_open_invoice', subscription.id);
        });
      } catch (error) {
        throw toGatewayError(error);
      }
    },

    async listAllSubscriptions(): Promise<readonly ListedSubscription[]> {
      const deadline = Date.now() + listBudgetMs;
      try {
        const listed = await fetchAll(subscriptionOwnerSchema, deadline, (page) =>
          stripe.subscriptions.list({ status: 'all', ...page }),
        );
        const rows = listed.map(({ id, customerId, raw }) => {
          const parsed = subscriptionSchema.safeParse(raw);
          return { id, customerId, subscription: parsed.success ? parsed.data : null };
        });
        const owedSince = rows.some(({ subscription }) => subscription?.status === 'past_due')
          ? await fetchOwedSince(deadline)
          : new Map<string, Date>();

        return rows.map(({ subscription, ...row }) => ({
          ...row,
          subscription: subscription && withPastDueDate(subscription, owedSince),
        }));
      } catch (error) {
        throw toGatewayError(error);
      }
    },

    async createCustomer(orgId): Promise<string> {
      try {
        const customer = await stripe.customers.create(
          // Stripe refuses a reused key if anything here changed, so only the id goes in.
          { metadata: { org_id: orgId } },
          // Stripe answers 409 while the first of two identical requests is still running.
          { idempotencyKey: `customer-${orgId}`, maxNetworkRetries: 2 },
        );
        return createdCustomerSchema.parse(customer).id;
      } catch (error) {
        throw toGatewayError(error);
      }
    },

    async createCheckoutUrl(request): Promise<string> {
      try {
        const session = await stripe.checkout.sessions.create({
          mode: 'subscription',
          customer: request.customerId,
          client_reference_id: request.orgId,
          line_items: [{ price: request.priceId, quantity: 1 }],
          success_url: request.successUrl,
          cancel_url: request.cancelUrl,
        });
        return hostedPageSchema.parse(session).url;
      } catch (error) {
        throw toGatewayError(error);
      }
    },

    async cancelSubscription(subscriptionId): Promise<void> {
      try {
        await stripe.subscriptions.cancel(subscriptionId);
      } catch (error) {
        throw toGatewayError(error);
      }
    },

    async deleteCustomer(customerId): Promise<void> {
      try {
        await stripe.customers.del(customerId);
      } catch (error) {
        if (error instanceof Stripe.errors.StripeError && error.statusCode === 404) return;
        throw toGatewayError(error);
      }
    },

    async createPortalUrl(customer, returnUrl): Promise<string> {
      try {
        const session = await stripe.billingPortal.sessions.create({
          customer,
          return_url: returnUrl,
        });
        return hostedPageSchema.parse(session).url;
      } catch (error) {
        throw toGatewayError(error);
      }
    },
  };
}
