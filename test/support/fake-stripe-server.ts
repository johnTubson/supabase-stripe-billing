// A local stand-in for Stripe: its API, a page to pay on and a page to manage the subscription.
// Started by scripts/demo.mjs. Node runs this file directly, so imports need their extension.
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { text } from 'node:stream/consumers';

import { eventBody, FakeStripe, sign, type FakeSubscription } from './fake-stripe.ts';

const MONTH = 30 * 86_400;

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is missing. Start this with pnpm demo.`);
  return value;
}

const appUrl = required('APP_URL');
const secret = required('STRIPE_WEBHOOK_SECRET');
const { origin, port } = new URL(required('STRIPE_API_URL'));

const stripe = new FakeStripe();
stripe.pagesUrl = origin;

const now = (): number => Math.floor(Date.now() / 1000);

async function sendWebhook({ customer, status }: FakeSubscription, type: string): Promise<void> {
  const body = eventBody(customer, type, undefined, status);
  try {
    const response = await fetch(new URL('/api/stripe/webhook', appUrl), {
      method: 'POST',
      headers: { 'stripe-signature': sign(body, { secret }) },
      body,
      signal: AbortSignal.timeout(10_000),
    });
    console.log(`fake stripe: ${type} -> ${response.status}`);
  } catch (error) {
    console.error(`fake stripe: ${type} was not delivered`, error);
  }
}

stripe.onChange = (subscription, type) => {
  void sendWebhook(subscription, type);
};

function change(subscription: FakeSubscription, type: string): void {
  stripe.putSubscription(subscription);
  void sendWebhook(subscription, type);
}

function escape(value: string): string {
  return value.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);
}

function page(title: string, body: string): string {
  return `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width"><title>${title}</title>
<style>body{font:16px/1.5 system-ui;max-width:26rem;margin:4rem auto;padding:0 1rem}
button{font:inherit;padding:.6rem 1rem;margin:.25rem 0;width:100%;cursor:pointer}
.note{background:#fff3cd;color:#533f03;padding:.75rem 1rem}</style>
<p class="note">This is a local stand-in, not Stripe. No card is needed and nothing is charged.</p>
<h1>${title}</h1>${body}</html>`;
}

const PORTAL_ACTIONS: Readonly<
  Record<string, { label: string; run: (subscription: FakeSubscription) => void }>
> = {
  cancel: {
    label: 'Cancel at Period End',
    // The real portal sets the date and leaves cancel_at_period_end false.
    run: (subscription) =>
      change(
        { ...subscription, cancel_at: subscription.current_period_end ?? null },
        'customer.subscription.updated',
      ),
  },
  fail: {
    label: 'Fail the Next Payment',
    run: (subscription) => {
      const { id, customer } = subscription;
      stripe.putOpenInvoice({ id: `in_${id}`, customer, subscription: id, finalized_at: now() });
      change({ ...subscription, status: 'past_due' }, 'invoice.payment_failed');
    },
  },
  pay: {
    label: 'Fix the Payment',
    run: (subscription) => {
      stripe.removeOpenInvoice(`in_${subscription.id}`);
      change({ ...subscription, status: 'active' }, 'invoice.paid');
    },
  },
};

function send(response: ServerResponse, status: number, body: string): void {
  response.writeHead(status, { 'content-type': 'text/html; charset=utf-8' }).end(body);
}

function redirect(response: ServerResponse, location: string | null): void {
  response.writeHead(303, { location: location ?? appUrl }).end();
}

function servePage(url: URL, method: string, response: ServerResponse): void {
  const [, kind, id = '', action] = url.pathname.split('/');
  const params = (kind === 'checkout' ? stripe.checkouts : stripe.portals).get(id);
  if (params === undefined) return send(response, 404, page('Page not found', ''));
  const customer = params.get('customer') ?? '';

  if (kind === 'checkout') {
    if (method !== 'POST') {
      return send(
        response,
        200,
        page(
          'Subscribe to Pro',
          `<form method="post" action="/checkout/${id}/pay"><button>Pay and Subscribe</button></form>
<a href="${escape(params.get('cancel_url') ?? '')}">Go back without paying</a>`,
        ),
      );
    }
    stripe.checkouts.delete(id);
    change(
      {
        id: `sub_${randomUUID()}`,
        customer,
        status: 'active',
        price: params.get('line_items[0][price]') ?? '',
        current_period_end: now() + MONTH,
      },
      'customer.subscription.created',
    );
    return redirect(response, params.get('success_url'));
  }

  const [subscription] = stripe.liveSubscriptions(customer);
  const chosen = PORTAL_ACTIONS[action ?? ''];
  if (method === 'POST' && chosen !== undefined && subscription !== undefined) {
    chosen.run(subscription);
    return redirect(response, params.get('return_url'));
  }
  const buttons = Object.entries(PORTAL_ACTIONS).map(
    ([name, { label }]) =>
      `<form method="post" action="/portal/${id}/${name}"><button>${label}</button></form>`,
  );
  return send(
    response,
    200,
    page(
      'Manage subscription',
      `<p>Status: ${subscription?.status ?? 'no subscription'}</p>${subscription ? buttons.join('') : ''}
<a href="${escape(params.get('return_url') ?? '')}">Back to the app</a>`,
    ),
  );
}

async function serveApi(
  request: IncomingMessage,
  url: URL,
  response: ServerResponse,
): Promise<void> {
  const headers = new Headers();
  const key = request.headers['idempotency-key'];
  if (typeof key === 'string') headers.set('idempotency-key', key);
  const answer = await stripe.fetch(url, {
    method: request.method ?? 'GET',
    headers,
    body: await text(request),
  });
  response
    .writeHead(answer.status, { 'content-type': 'application/json' })
    .end(await answer.text());
}

createServer((request, response) => {
  const url = new URL(request.url ?? '/', origin);
  if (url.pathname === '/') return send(response, 200, page('Ready', ''));
  if (!url.pathname.startsWith('/v1/')) return servePage(url, request.method ?? 'GET', response);
  serveApi(request, url, response).catch((error: unknown) => {
    console.error('fake stripe failed', error);
    response.writeHead(500).end();
  });
}).listen(Number(port), '127.0.0.1', () => console.log(`fake stripe: ready on ${origin}`));
