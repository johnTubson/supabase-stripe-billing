import { randomUUID } from 'node:crypto';
import Stripe from 'stripe';

import type { SubscriptionStatus } from '@/server/stripe/gateway';

export const WEBHOOK_SECRET = 'whsec_test_only';

const PERIOD_END = Date.UTC(2027, 0, 31) / 1000;

export interface FakeSubscription {
  readonly id: string;
  readonly customer: string;
  readonly status: SubscriptionStatus;
  readonly price?: string;
  readonly cancel_at_period_end?: boolean;
  readonly cancel_at?: number | null;
  readonly current_period_end?: number;
}

export interface FakeInvoice {
  readonly id: string;
  readonly customer: string;
  readonly subscription: string | null;
  readonly due_date?: number | null;
  readonly finalized_at?: number | null;
}

export interface FakeRequest {
  readonly resource: 'subscriptions' | 'invoices';
  readonly page: number;
}

/** Wraps every answer. Call `answer` early or late to decide which moment in Stripe it shows. */
type Interceptor = (request: FakeRequest, answer: () => Response) => Response | Promise<Response>;

export function stripeError(status: number, type = 'api_error'): Response {
  return Response.json({ error: { type, message: 'Simulated failure' } }, { status });
}

/** Stripe's HTTP API in memory. The real SDK talks to it, so paging and timeouts are real. */
export class FakeStripe {
  readonly requests: FakeRequest[] = [];
  pageSize = 100;
  intercept: Interceptor = (_request, answer) => answer();

  private readonly subscriptions = new Map<string, FakeSubscription>();
  private readonly invoices = new Map<string, FakeInvoice>();

  putSubscription(subscription: FakeSubscription): void {
    this.subscriptions.set(subscription.id, subscription);
  }

  putOpenInvoice(invoice: FakeInvoice): void {
    this.invoices.set(invoice.id, invoice);
  }

  readonly fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    const customer = url.searchParams.get('customer');
    const after = url.searchParams.get('starting_after');
    const status = url.searchParams.get('status');
    const limit = Math.min(Number(url.searchParams.get('limit')), this.pageSize);

    const answer = (resource: FakeRequest['resource']): Response => {
      const rows =
        resource === 'subscriptions'
          ? [...this.subscriptions.values()]
              // Like Stripe, leaves canceled subscriptions out unless asked for them.
              .filter((row) => status === 'all' || row.status !== 'canceled')
              .filter((row) => row.customer === customer)
              .map(subscriptionBody)
          : [...this.invoices.values()]
              .filter((row) => status === 'open' && row.customer === customer)
              .map(invoiceBody);
      const start = after === null ? 0 : rows.findIndex((row) => row.id === after) + 1;
      return Response.json({
        object: 'list',
        data: rows.slice(start, start + limit),
        has_more: start + limit < rows.length,
      });
    };

    const resource = url.pathname === '/v1/invoices' ? 'invoices' : 'subscriptions';
    if (url.pathname !== `/v1/${resource}`) return stripeError(404, 'invalid_request_error');
    const previous = this.requests.filter((request) => request.resource === resource);
    const request = {
      resource,
      page: after === null ? 1 : (previous.at(-1)?.page ?? 0) + 1,
    } as const;
    this.requests.push(request);

    const { signal } = init ?? {};
    const aborted = new Promise<never>((_resolve, reject) => {
      signal?.addEventListener('abort', () => {
        reject(new DOMException('Aborted', 'AbortError'));
      });
    });
    return Promise.race([this.intercept(request, () => answer(resource)), aborted]);
  };
}

function subscriptionBody(row: FakeSubscription): { id: string } & Record<string, unknown> {
  return {
    id: row.id,
    object: 'subscription',
    customer: row.customer,
    status: row.status,
    cancel_at_period_end: row.cancel_at_period_end ?? false,
    cancel_at: row.cancel_at ?? null,
    items: {
      object: 'list',
      data: [
        {
          id: `si_${row.id}`,
          current_period_end: row.current_period_end ?? PERIOD_END,
          price: { id: row.price ?? 'price_local_pro', object: 'price' },
        },
      ],
    },
  };
}

function invoiceBody(row: FakeInvoice): { id: string } & Record<string, unknown> {
  return {
    id: row.id,
    object: 'invoice',
    customer: row.customer,
    status: 'open',
    due_date: row.due_date ?? null,
    status_transitions: { finalized_at: row.finalized_at ?? null },
    parent:
      row.subscription === null
        ? null
        : {
            type: 'subscription_details',
            subscription_details: { subscription: row.subscription },
          },
  };
}

/** The object in the payload is deliberately stale: nothing may read more than the customer. */
export function eventBody(
  customer: string,
  type = 'customer.subscription.updated',
  id = `evt_${randomUUID()}`,
  status: SubscriptionStatus = 'incomplete',
): string {
  return JSON.stringify({
    id,
    object: 'event',
    type,
    created: 1,
    data: { object: { id: 'sub_from_event', object: 'subscription', customer, status } },
  });
}

export function sign(
  payload: string,
  { secret = WEBHOOK_SECRET, ageSeconds = 0 }: { secret?: string; ageSeconds?: number } = {},
): string {
  return Stripe.webhooks.generateTestHeaderString({
    payload,
    secret,
    timestamp: Math.floor(Date.now() / 1000) - ageSeconds,
  });
}

export function webhookRequest(body: string, signature: string | null = sign(body)): Request {
  return new Request('http://localhost/api/stripe/webhook', {
    method: 'POST',
    body,
    ...(signature !== null && { headers: { 'stripe-signature': signature } }),
  });
}
