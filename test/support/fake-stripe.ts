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
  readonly test_clock?: boolean;
  /** Two items make a subscription this app cannot read. */
  readonly items?: number;
}

export interface FakeInvoice {
  readonly id: string;
  readonly customer: string;
  readonly subscription: string | null;
  readonly due_date?: number | null;
  readonly finalized_at?: number | null;
}

export interface FakeRequest {
  readonly resource:
    | 'subscriptions'
    | 'invoices'
    | 'customers'
    | 'checkout'
    | 'portal'
    | 'cancel'
    | 'delete_customer';
  readonly page: number;
  readonly params: URLSearchParams;
}

/** Wraps every answer. Call `answer` early or late to decide which moment in Stripe it shows. */
type Interceptor = (request: FakeRequest, answer: () => Response) => Response | Promise<Response>;

export function stripeError(status: number, type = 'api_error'): Response {
  return Response.json({ error: { type, message: 'Simulated failure' } }, { status });
}

function whenAborted(signal: AbortSignal | null | undefined): Promise<never> {
  return new Promise((_resolve, reject) => {
    signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
  });
}

const DELETE_PATH = /^\/v1\/(subscriptions|customers)\/([^/]+)$/;

const RESOURCES: ReadonlyMap<string, FakeRequest['resource']> = new Map([
  ['GET /v1/subscriptions', 'subscriptions'],
  ['GET /v1/invoices', 'invoices'],
  ['POST /v1/customers', 'customers'],
  ['POST /v1/checkout/sessions', 'checkout'],
  ['POST /v1/billing_portal/sessions', 'portal'],
]);

/** Stripe's HTTP API in memory. The real SDK talks to it, so paging and timeouts are real. */
export class FakeStripe {
  readonly requests: FakeRequest[] = [];
  pageSize = 100;
  intercept: Interceptor = (_request, answer) => answer();

  /** Where checkout and portal pages live. */
  pagesUrl = 'https://stripe.test';
  /** Called after the API itself changes a subscription. Stripe sends a webhook then. */
  onChange: (subscription: FakeSubscription, type: string) => void = () => undefined;

  readonly checkouts = new Map<string, URLSearchParams>();
  readonly portals = new Map<string, URLSearchParams>();
  private readonly subscriptions = new Map<string, FakeSubscription>();
  private readonly invoices = new Map<string, FakeInvoice>();
  private readonly customersByKey = new Map<string, string>();
  private readonly deletedCustomers = new Set<string>();
  private readonly runningKeys = new Set<string>();

  putSubscription(subscription: FakeSubscription): void {
    this.subscriptions.set(subscription.id, subscription);
  }

  deleteSubscription(id: string): void {
    this.subscriptions.delete(id);
  }

  get createdCustomers(): readonly string[] {
    return [...this.customersByKey.values()];
  }

  putOpenInvoice(invoice: FakeInvoice): void {
    this.invoices.set(invoice.id, invoice);
  }

  readonly fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    const [, collection, target] = DELETE_PATH.exec(url.pathname) ?? [];
    const resource =
      target !== undefined && init?.method === 'DELETE'
        ? collection === 'customers'
          ? 'delete_customer'
          : 'cancel'
        : RESOURCES.get(`${init?.method ?? 'GET'} ${url.pathname}`);
    if (resource === undefined) return stripeError(404, 'invalid_request_error');

    const isPost = init?.method === 'POST';
    const params = isPost
      ? new URLSearchParams(typeof init.body === 'string' ? init.body : '')
      : url.searchParams;
    if (target !== undefined) params.set('id', target);
    const previous = this.requests.filter((request) => request.resource === resource);
    const page = params.has('starting_after') ? (previous.at(-1)?.page ?? 0) + 1 : 1;
    const request: FakeRequest = { resource, page, params };
    this.requests.push(request);

    const key = new Headers(init?.headers).get('idempotency-key') ?? '';
    const answer = (): Response => this.answer(request, key);
    const respond = (): Promise<Response> =>
      Promise.race([this.intercept(request, answer), whenAborted(init?.signal)]);
    if (!isPost) return respond();

    if (this.runningKeys.has(key)) return stripeError(409, 'idempotency_error');
    this.runningKeys.add(key);
    try {
      return await respond();
    } finally {
      this.runningKeys.delete(key);
    }
  };

  private answer({ resource, params }: FakeRequest, idempotencyKey: string): Response {
    switch (resource) {
      case 'subscriptions':
        return this.list(this.findSubscriptions(params).map(subscriptionBody), params);
      case 'invoices':
        return this.list(
          [...this.invoices.values()]
            .filter(() => params.get('status') === 'open')
            .filter((row) => !params.has('customer') || row.customer === params.get('customer'))
            .map(invoiceBody),
          params,
        );
      case 'customers': {
        const id = this.customersByKey.get(idempotencyKey) ?? `cus_${randomUUID()}`;
        this.customersByKey.set(idempotencyKey, id);
        return Response.json({ id, object: 'customer' });
      }
      case 'checkout':
        return this.openPage(this.checkouts, 'checkout', params);
      case 'portal':
        return this.openPage(this.portals, 'portal', params);
      case 'cancel': {
        const subscription = this.subscriptions.get(params.get('id') ?? '');
        if (subscription === undefined || subscription.status === 'canceled') {
          return stripeError(404, 'invalid_request_error');
        }
        const canceled = { ...subscription, status: 'canceled' } as const;
        this.putSubscription(canceled);
        this.onChange(canceled, 'customer.subscription.deleted');
        return Response.json(subscriptionBody(canceled));
      }
      case 'delete_customer': {
        const id = params.get('id') ?? '';
        if (this.deletedCustomers.has(id)) return stripeError(404, 'invalid_request_error');
        this.deletedCustomers.add(id);
        for (const row of this.findSubscriptions(new URLSearchParams({ customer: id }))) {
          this.putSubscription({ ...row, status: 'canceled' });
        }
        return Response.json({ id, object: 'customer', deleted: true });
      }
      default:
        return resource satisfies never;
    }
  }

  private openPage(
    pages: Map<string, URLSearchParams>,
    kind: 'checkout' | 'portal',
    params: URLSearchParams,
  ): Response {
    const id = `${kind}_${randomUUID()}`;
    pages.set(id, params);
    return Response.json({ id, url: `${this.pagesUrl}/${kind}/${id}` });
  }

  liveSubscriptions(customer: string): FakeSubscription[] {
    return this.findSubscriptions(new URLSearchParams({ customer }));
  }

  removeOpenInvoice(id: string): void {
    this.invoices.delete(id);
  }

  /** Like Stripe, leaves out canceled ones and, across the account, those on a test clock. */
  private findSubscriptions(params: URLSearchParams): FakeSubscription[] {
    const customer = params.get('customer');
    return [...this.subscriptions.values()]
      .filter((row) => params.get('status') === 'all' || row.status !== 'canceled')
      .filter((row) => (customer === null ? !row.test_clock : row.customer === customer));
  }

  private list(rows: readonly { readonly id: string }[], params: URLSearchParams): Response {
    const after = params.get('starting_after');
    const limit = Math.min(Number(params.get('limit')), this.pageSize);
    const start = after === null ? 0 : rows.findIndex((row) => row.id === after) + 1;
    return Response.json({
      object: 'list',
      data: rows.slice(start, start + limit),
      has_more: start + limit < rows.length,
    });
  }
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
      data: Array.from({ length: row.items ?? 1 }, (_item, index) => ({
        id: `si_${index}_${row.id}`,
        current_period_end: row.current_period_end ?? PERIOD_END,
        price: { id: row.price ?? 'price_local_pro', object: 'price' },
      })),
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
