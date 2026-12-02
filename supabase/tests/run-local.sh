#!/usr/bin/env bash
# Builds the 242Konnect schema on a throwaway local PostgreSQL — the Supabase
# stand-in, every committed migration in order, three test accounts — then
# runs the adversarial security tests. Never touches the live project.
#
#   PGHOST=/tmp PGPORT=54329 PGUSER=postgres bash supabase/tests/run-local.sh
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
db="konnect_security_$$"
createdb "$db"
trap 'dropdb --if-exists "$db" >/dev/null 2>&1 || true' EXIT
run() { psql -v ON_ERROR_STOP=1 -q -X -d "$db" -f "$1" > /dev/null; }
run "$here/local/supabase_shim.sql"
run "$here/local/pre_migration_objects.sql"
for m in "$here"/../migrations/*.sql; do
  # SKIP_MIGRATION=<pattern> rebuilds without one migration, to show which
  # tests depend on it (a test that passes either way proves nothing).
  if [ -n "${SKIP_MIGRATION:-}" ] && [[ "$m" == *"$SKIP_MIGRATION"* ]]; then continue; fi
  run "$m"
done
run "$here/local/seed.sql"
# F-22: twenty data requests from one account in overlapping transactions;
# the quota is five a day, so exactly five may be stored.
parallel_quota_check() {
  local u
  u="$(psql -X -d "$db" -A -t -c "select id from auth.users order by created_at limit 1")"
  psql -X -q -d "$db" -c "delete from public.data_requests where user_id = '$u'" >/dev/null
  for _ in $(seq 1 20); do
    psql -X -q -d "$db" -c "begin; set local request.jwt.claims = '{\"sub\":\"$u\",\"role\":\"authenticated\"}'; set local role authenticated; insert into public.data_requests (kind) values ('correction'); select pg_sleep(0.3); commit;" >/dev/null 2>&1 &
  done
  wait
  local stored
  stored="$(psql -X -d "$db" -A -t -c "select count(*) from public.data_requests where user_id = '$u'")"
  psql -X -q -d "$db" -c "delete from public.data_requests where user_id = '$u'" >/dev/null
  local ok=f; [ "$stored" = "5" ] && ok=t
  echo "S98 | $ok | 20 overlapping requests from one account: the quota of 5 holds | $stored"
}

# F-17: twenty PIN attempts sent at the same moment, each in its own
# connection, must still yield exactly five evaluations before the lock.
parallel_pin_check() {
  local u
  u="$(psql -X -d "$db" -A -t -c "select id from auth.users order by created_at limit 1")"
  psql -X -q -d "$db" -c "delete from public.user_pin_security where user_id = '$u'" >/dev/null
  local allowed
  allowed="$(for _ in $(seq 1 20); do
      psql -X -d "$db" -A -t -c "select allowed from public.pin_begin_attempt('$u')" &
    done | grep -c '^t$'; wait)"
  psql -X -q -d "$db" -c "delete from public.user_pin_security where user_id = '$u'; delete from public.security_events where user_id = '$u' and kind = 'pin.locked'" >/dev/null 2>&1 || true
  local ok=f; [ "$allowed" = "5" ] && ok=t
  echo "S99 | $ok | 20 parallel PIN attempts: exactly 5 evaluated before the lock | $allowed"
}
out="$(psql -v ON_ERROR_STOP=0 -X -d "$db" -A -F ' | ' -t -f "$here/security_tests.sql")"
# The other test files number their rows from 1 again; prefixed so the lists read.
out="$out
$(psql -v ON_ERROR_STOP=0 -X -d "$db" -A -F ' | ' -t -f "$here/payment_tests.sql" 2>&1 | sed -E 's/^ *([0-9]+) \|/P\1 |/')
$(psql -v ON_ERROR_STOP=0 -X -d "$db" -A -F ' | ' -t -f "$here/provider_workspace_tests.sql" 2>&1 | sed -E 's/^ *([0-9]+) \|/W\1 |/')
$(psql -v ON_ERROR_STOP=0 -X -d "$db" -A -F ' | ' -t -f "$here/contact_tests.sql" 2>&1 | sed -E 's/^ *([0-9]+) \|/C\1 |/')
$(psql -v ON_ERROR_STOP=0 -X -d "$db" -A -F ' | ' -t -f "$here/admin_agent_tests.sql" 2>&1 | sed -E 's/^ *([0-9]+) \|/A\1 |/')
$(psql -v ON_ERROR_STOP=0 -X -d "$db" -A -F ' | ' -t -f "$here/security_round2_tests.sql" 2>&1 | sed -E 's/^ *([0-9]+) \|/S\1 |/')
$(psql -v ON_ERROR_STOP=0 -X -d "$db" -A -F ' | ' -t -f "$here/security_detection_tests.sql" 2>&1 | sed -E 's/^ *([0-9]+) \|/D\1 |/')
$(parallel_pin_check)
$(parallel_quota_check)"
echo "$out" | grep -E '^\s*[PWCASD]?[0-9]+ \|' || true
fails="$(echo "$out" | grep -cE '^\s*[PWCASD]?[0-9]+ \| f \|' || true)"
# A payment test block that aborts prints no rows; count the error instead.
fails=$((fails + $(echo "$out" | grep -c 'ERROR:' || true)))
total="$(echo "$out" | grep -cE '^\s*[PWCASD]?[0-9]+ \|' || true)"
echo
echo "$((total - fails)) passed, $fails failed"
[ "$total" -gt 0 ] && [ "$fails" -eq 0 ]
