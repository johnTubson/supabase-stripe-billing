import Stripe from 'stripe';
import { z } from 'zod';

import {
  InvalidWebhookError,
  StripeFetchError,
  type StripeEventSignal,
  type StripeGateway,
  type SubscriptionSnapshot,
} from './gateway';
import { eventSchema, openInvoiceSchema, pageSchema, subscriptionSchema } from './stripe-schemas';

const PAGE_SIZE = 100;

interface StripeGatewayOptions {
  readonly secretKey: string;
  readonly webhookSecret: string;
  readonly requestTimeoutMs?: number;
  /** For one whole customer. The last request may overrun it by one request timeout. */
  readonly fetchBudgetMs?: number;
  readonly fetch?: typeof fetch;
}

interface PageRequest {
  readonly limit: number;
  readonly starting_after?: string;
}

function toFetchError(error: unknown): StripeFetchError {
  if (error instanceof StripeFetchError) return error;
  if (error instanceof z.ZodError) {
    const fields = error.issues.map((issue) => `${issue.path.join('.')}:${issue.code}`);
    return new StripeFetchError('stripe_unexpected_response', fields.join(' '));
  }
  if (error instanceof Stripe.errors.StripeConnectionError) {
    return new StripeFetchError('stripe_unreachable');
  }
  if (error instanceof Stripe.errors.StripeError) {
    const detail = error.requestId ?? null;
    if (error.statusCode === 429) return new StripeFetchError('stripe_rate_limited', detail);
    if (error.statusCode !== undefined && error.statusCode >= 400 && error.statusCode < 500) {
      return new StripeFetchError('stripe_request_rejected', detail);
    }
    return new StripeFetchError('stripe_unavailable', detail);
  }
  throw error;
}

export function createStripeGateway({
  secretKey,
  webhookSecret,
  requestTimeoutMs = 10_000,
  fetchBudgetMs = 30_000,
  fetch: send = fetch,
}: StripeGatewayOptions): StripeGateway {
  const stripe = new Stripe(secretKey, {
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
      if (Date.now() >= deadline) throw new StripeFetchError('stripe_deadline_exceeded');
      const last = all.at(-1);
      const page = pageSchema.parse(
        await fetchPage({ limit: PAGE_SIZE, ...(last && { starting_after: last.id }) }),
      );
      all.push(...items.parse(page.data));
      if (!page.has_more) return all;
      if (page.data.length === 0) {
        throw new StripeFetchError('stripe_unexpected_response', 'empty page with has_more');
      }
    }
  }

  async function fetchOwedSince(
    customer: string,
    deadline: number,
  ): Promise<ReadonlyMap<string, Date>> {
    const invoices = await fetchAll(openInvoiceSchema, deadline, (page) =>
      stripe.invoices.list({ customer, status: 'open', ...page }),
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
          ? await fetchOwedSince(customer, deadline)
          : new Map<string, Date>();

        return subscriptions.map((subscription) => {
          if (subscription.status !== 'past_due') return { ...subscription, pastDueSince: null };
          const pastDueSince = owedSince.get(subscription.id);
          if (pastDueSince === undefined) {
            throw new StripeFetchError('past_due_without_open_invoice', subscription.id);
          }
          return { ...subscription, pastDueSince };
        });
      } catch (error) {
        throw toFetchError(error);
      }
    },
  };
}
