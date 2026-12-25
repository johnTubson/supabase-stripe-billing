#!/bin/bash
D=$(cd "$(dirname "$0")" && pwd); S=$(mktemp -d); N=ssb-design-check
docker run -d --rm --name $N -e POSTGRES_PASSWORD=x postgres:17-alpine >/dev/null || exit 1
trap 'docker stop $N >/dev/null; echo stopped' EXIT
for i in $(seq 40); do docker exec $N pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1 && break; sleep 1; done
p(){ docker exec -e PGPASSWORD=x -i $N psql -h 127.0.0.1 -U postgres -v ON_ERROR_STOP=1 -qAt "$@"; }
q(){ p -c "$1"; }; sr(){ p -c "set role service_role" -c "$1"; }
u(){ p -c "set role authenticated" -c "set request.uid='$1'" -c "$2" 2>&1; }
p < $D/check-stub.sql && p < $D/sync-core.sql && echo SCHEMA_OK || exit 1
A=aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa; B=bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb
U1=11111111-1111-1111-1111-111111111111; U2=22222222-2222-2222-2222-222222222222
q "insert into auth.users values('$U1'),('$U2'); insert into organizations(id,name) values('$A','A'),('$B','B');
insert into memberships values('$A','$U1','owner'),('$B','$U2','owner'); insert into billing_customers values('$A','cus_a'),('$B','cus_b');"
sub(){ echo "[{\"id\":\"sub_a\",\"status\":\"$1\",\"price_id\":\"p\",\"cancel_at_period_end\":false,\"current_period_end\":\"2027-01-31T00:00:00Z\",\"past_due_since\":null}]"; }
tok(){ sr "select lease_token from claim_sync_jobs(10,${1:-60})"; }
ap(){ sr "select apply_customer_snapshot('cus_a','$1','$2')"; }
echo "1 want queued duplicate ignored: $(sr "select ingest_stripe_event('e1','t','cus_a')") $(sr "select ingest_stripe_event('e1','t','cus_a')") $(sr "select ingest_stripe_event('e0','t','cus_zzz')")"
T=$(tok); echo "2 want 0: $(sr "select count(*) from claim_sync_jobs(10)")"
sr "select ingest_stripe_event('e2','t','cus_a')" >/dev/null
echo "3 want changed, t: $(ap $T "$(sub active)") $(q "select requested_seq>done_seq from private.sync_queue")"
T1=$(tok 0); sleep 1; T2=$(tok)
echo "4 want changed lease_lost canceled: $(ap $T2 "$(sub canceled)") $(ap $T1 "$(sub active)") $(q "select status from subscriptions")"
q "update subscriptions set status='active'"; sr "select request_sync('cus_a','reconcile')" >/dev/null; T=$(tok)
echo "5 want changed 1: $(ap $T "$(sub canceled)") $(q "select count(*) from private.drift_log")"
sr "select request_sync('cus_a','webhook')" >/dev/null; sr "select request_sync('cus_a','reconcile')">/dev/null; echo "6 want webhook: $(q "select reason from private.sync_queue")"
T=$(tok); sr "select fail_sync_job('cus_a','$T','stripe_timeout')">/dev/null; echo "7 want 0 stripe_timeout: $(sr "select count(*) from claim_sync_jobs(10)") $(q "select last_error from private.sync_queue")"
echo "8 want 1 0: $(u $U1 'select count(*) from subscriptions') $(u $U2 'select count(*) from subscriptions')"
for s in "update subscriptions set status='active'" "insert into memberships values('$B','$U1','owner')" "select * from private.sync_queue" "select ingest_stripe_event('x','t','cus_a')" "select * from billing_customers"; do echo "9 want denied: $(u $U1 "$s" | tail -1)"; done
q "insert into organizations(name) select 'o'||g from generate_series(1,200) g; insert into billing_customers select id,'cus_'||name from organizations where name like 'o%'; select request_sync(stripe_customer_id,'webhook') from billing_customers where stripe_customer_id like 'cus_o%'" >/dev/null
for i in 1 2 3 4 5 6 7 8; do sr "select stripe_customer_id from claim_sync_jobs(50)" > $S/c$i & done; wait
echo "10 want 200/200: $(cat $S/c[1-8]|wc -l)/$(cat $S/c[1-8]|sort -u|wc -l)"
for i in $(seq 10); do sr "select ingest_stripe_event('same','t','cus_b')" > $S/d$i & done; wait; echo "11 want 9 duplicate 1 queued: $(cat $S/d*|sort|uniq -c|tr '\n' ' ')"
echo "12 want grace|none|none|full: $(q "select authz.access_level('past_due',now()-interval '6 days',now()),authz.access_level('past_due',now()-interval '8 days',now()),authz.access_level('past_due',null,now()),authz.access_level('active',null,now())")"
