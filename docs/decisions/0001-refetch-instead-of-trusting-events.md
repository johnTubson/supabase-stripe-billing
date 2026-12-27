# 1. Refetch from Stripe instead of trusting events

**Status:** accepted, December 2026

## The problem

Stripe sends a webhook when a subscription changes. The obvious handler copies the subscription out of the event and saves it. That goes wrong because Stripe doesn't promise order and may send an event more than once. An old "active" event that arrives after "canceled" gives a team free access.

A common fix is to compare the events' `created` times. Stripe [advises against relying on order](https://docs.stripe.com/webhooks), and the time only has a resolution of one second, so two changes in the same second can't be told apart.

## The decision

An event is only a signal that something changed for a customer. The app reads three fields from it: the event id, its type and the customer id. A worker then fetches all of that customer's subscriptions from Stripe and saves the result.

Every path works the same way. Webhooks, the page after checkout and the reconciler all queue a customer, and one database function, `apply_customer_snapshot()`, does every write.

## What follows

- Late, repeated and reordered events are harmless, because none of them carries data that gets saved.
- A lost event costs time, not correctness. Any later sync repairs it.
- A snapshot must be complete. If one page of the list fails, nothing is saved, because a missing subscription would look canceled.
- Each sync costs at least one Stripe request. A burst of events for one customer is merged into few syncs, but a large account needs to watch its rate limit.
- Access changes a moment after the webhook, not during it.
- Stripe's API can briefly return older data just after an event. The next event or the hourly reconcile corrects that.
