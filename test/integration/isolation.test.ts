import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { cleanUp, createTeam, createUser, env, service, type TestTeam } from './supabase';

type Actor = 'owner' | 'admin' | 'member' | 'outsider' | 'visitor';
const ACTORS = ['owner', 'admin', 'member', 'outsider', 'visitor'] as const;

const tokens = new Map<Actor, string>();
let team: TestTeam;
let otherTeam: TestTeam;

beforeAll(async () => {
  const [owner, admin, member, outsider] = await Promise.all([
    createUser(),
    createUser(),
    createUser(),
    createUser(),
  ]);
  [team, otherTeam] = await Promise.all([createTeam(owner), createTeam(outsider)]);
  await Promise.all([
    owner.client
      .rpc('add_member', { p_org: team.orgId, p_user: admin.id, p_role: 'admin' })
      .throwOnError(),
    owner.client
      .rpc('add_member', { p_org: team.orgId, p_user: member.id, p_role: 'member' })
      .throwOnError(),
    owner.client.rpc('create_project', { p_org: team.orgId, p_name: 'Secret' }).throwOnError(),
    service
      .from('subscriptions')
      .insert({
        id: `sub_${team.orgId}`,
        org_id: team.orgId,
        status: 'active',
        price_id: 'price_local_pro',
        cancel_at_period_end: false,
      })
      .throwOnError(),
  ]);
  for (const [actor, user] of Object.entries({ owner, admin, member, outsider })) {
    tokens.set(z.enum(ACTORS).parse(actor), user.accessToken);
  }
});

afterAll(cleanUp);

const rows = z.array(z.record(z.string(), z.unknown()));
const failure = z.object({ code: z.string() });

/** Plain HTTP, so the test sees what an attacker with the public key would see. */
async function request(
  actor: Actor,
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  path: string,
  body?: Record<string, unknown>,
): Promise<{ rows: number } | { denied: string }> {
  const token = tokens.get(actor);
  const response = await fetch(new URL(`/rest/v1/${path}`, env.NEXT_PUBLIC_SUPABASE_URL), {
    method,
    headers: {
      apikey: env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
      ...(token === undefined ? {} : { Authorization: `Bearer ${token}` }),
    },
    signal: AbortSignal.timeout(10_000),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const payload: unknown = await response.json();
  return response.ok
    ? { rows: rows.parse(payload).length }
    : { denied: failure.parse(payload).code };
}

const DENIED = { denied: '42501' };
const TEAM_TABLES = ['organizations', 'memberships', 'subscriptions', 'projects'] as const;
const teamColumn = (table: string): string => (table === 'organizations' ? 'id' : 'org_id');

describe('team isolation through the API', () => {
  it.each(TEAM_TABLES.flatMap((table) => ACTORS.map((actor) => ({ table, actor }))))(
    '$actor reading $table of the team',
    async ({ table, actor }) => {
      const result = await request(actor, 'GET', `${table}?${teamColumn(table)}=eq.${team.orgId}`);
      if (actor === 'visitor') expect(result).toEqual(DENIED);
      else if (actor === 'outsider') expect(result).toEqual({ rows: 0 });
      else expect(result).toEqual({ rows: table === 'memberships' ? 3 : 1 });
    },
  );

  it.each(ACTORS)('%s cannot read Stripe customer ids', async (actor) => {
    expect(await request(actor, 'GET', 'billing_customers')).toEqual(DENIED);
  });

  it('an outsider cannot reach the team through a joined table', async () => {
    const path = `memberships?select=org_id,organizations(name,projects(name))&org_id=eq.${team.orgId}`;
    expect(await request('outsider', 'GET', path)).toEqual({ rows: 0 });
  });

  it.each(ACTORS)('%s cannot give themselves Pro', async (actor) => {
    const filter = `subscriptions?org_id=eq.${team.orgId}`;
    expect(await request(actor, 'PATCH', filter, { status: 'active' })).toEqual(DENIED);
    expect(
      await request(actor, 'POST', 'subscriptions', {
        id: 'sub_forged',
        org_id: team.orgId,
        status: 'active',
        price_id: 'price_local_pro',
        cancel_at_period_end: false,
      }),
    ).toEqual(DENIED);
  });

  it.each(ACTORS)('%s cannot write memberships directly', async (actor) => {
    const filter = `memberships?org_id=eq.${team.orgId}`;
    expect(await request(actor, 'PATCH', filter, { role: 'owner' })).toEqual(DENIED);
    expect(await request(actor, 'DELETE', filter)).toEqual(DENIED);
  });

  it.each(ACTORS)('%s cannot call the sync worker functions', async (actor) => {
    const event = { p_id: 'evt_forged', p_type: 't', p_customer: team.customerId };
    expect(await request(actor, 'POST', 'rpc/ingest_stripe_event', event)).toEqual(DENIED);
    expect(await request(actor, 'POST', 'rpc/claim_sync_jobs', { p_limit: 10 })).toEqual(DENIED);
  });

  it('a member cannot move a project to another team', async () => {
    const filter = `projects?org_id=eq.${team.orgId}`;
    expect(await request('member', 'PATCH', filter, { org_id: otherTeam.orgId })).toEqual(DENIED);
  });

  it('an outsider cannot rename or delete the team project', async () => {
    const filter = `projects?org_id=eq.${team.orgId}`;
    expect(await request('outsider', 'PATCH', filter, { name: 'x' })).toEqual({ rows: 0 });
    expect(await request('outsider', 'DELETE', filter)).toEqual({ rows: 0 });
    expect(await request('member', 'GET', `${filter}&name=eq.Secret`)).toEqual({ rows: 1 });
  });
});
