# 2. One queue row per customer, in Postgres

**Status:** accepted, December 2026

## The problem

Stripe wants a quick answer to its webhooks, so the sync runs after the reply. That needs a queue. Two workers must not sync the same customer at once, or the slower one could save older data over newer.

A usual job queue has one row per event. Five events for one customer make five jobs, and something else has to keep them apart.

## The decision

The queue is a Postgres table with one row per customer. A new event raises a counter on that row, `requested_seq`. A finished sync records the counter it started from in `done_seq`. The job is due while the first is ahead of the second, so an event that lands during a sync makes it run again.

A worker claims a row with a lease of 60 seconds and a random token. Saving needs that token. If a worker stalls past its lease and another takes over, the token changes and the late save is refused.

The event and the queue row are saved in one transaction. The app answers 200 only after that.

## Why not a queue service

A separate queue could lose the job after the event was saved, or the other way round. Here one commit covers both, and there is one service less to run.

## What follows

- A burst of events for one customer costs one or two syncs.
- The first run starts right after the reply. If the process dies, a sweep every minute picks the job up.
- Failed jobs wait longer each time and stop after 8 attempts. The health report then turns red.
- Throughput is limited by Postgres and by the sweep, which takes 10 jobs at a time. That suits one app's billing, not a high-volume event stream.
