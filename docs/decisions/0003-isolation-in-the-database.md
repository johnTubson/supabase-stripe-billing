# 3. Keep teams apart in the database

**Status:** accepted, December 2026

## The problem

Every query in a multi-team app needs a filter on the team. One forgotten filter leaks data. With Supabase the risk is greater, because browsers can call the database API directly with a public key and skip the app's code altogether.

## The decision

Postgres decides who may read what.

- Every table has row level security. A test fails the build if a new one doesn't.
- Signed-in users can read their own teams' rows. The only direct writes they have are renaming and deleting projects.
- Everything else that they change goes through a few functions that check the caller, such as `create_project` and `change_role`. These lock the team first, so two requests at once can't pass a limit or remove the last owner.
- Customer ids, the queue and the event log are not readable by users at all.

The app doesn't repeat the check in its queries. The failure lab shows this: it asks for another team's projects as the visitor, and the database returns none.

## How we know it works

Tests try every role against every table. That still leaves a question: would they notice a broken rule? `pnpm test:mutation` answers it. It copies the database, breaks one rule at a time, such as a dropped policy or a skipped role check, and expects the tests to fail. A change that no test notices is a missing test.

## What follows

- A bug in the app can show the wrong page, but not another team's rows.
- Background work uses a key that skips these rules. It stays on the server, and the functions it calls take a user id only from a verified session.
- Rules in SQL are harder to read than rules in TypeScript, so each non-obvious one has a comment and a test.
- `SECURITY DEFINER` functions run with more rights than their caller. Each one fixes its `search_path` and checks the caller itself.
