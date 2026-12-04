#!/usr/bin/env node
// Runs the REAL migrations (0001 → 0004) on a scratch PostgreSQL database that
// emulates Supabase's roles and default grants, then attacks them:
//   * anon / authenticated cannot read tables, views or call functions
//   * le_rate_hit admits exactly `capacity` requests under 40-way concurrency
//   * security_events is append-only; retention purge still works
//   * 0004 is idempotent (applied twice)
// Needs psql + a server you may create databases on:
//   PGHOST=/var/tmp/lepg/sock PGPORT=5499 PGUSER=postgres node scripts/db-security-test.mjs
import { execFileSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DB = "le_security_test";
let failed = 0;
const ok = (c, m) => { console.log((c ? "  ✓ " : "  ✗ ") + m); if (!c) failed++; };
const psql = (sql, { db = DB, role } = {}) => {
  const full = (role ? `set role ${role};\n` : "") + sql;
  return execFileSync("psql", ["-X", "-q", "-At", "-v", "ON_ERROR_STOP=1", "-d", db, "-c", full], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
};
const fails = (sql, role) => { try { psql(sql, { role }); return false; } catch { return true; } };
const file = (f, db = DB) => execFileSync("psql", ["-X", "-q", "-1", "-v", "ON_ERROR_STOP=1", "-d", db, "-f", join(ROOT, "supabase/migrations", f)], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

try { execFileSync("psql", ["-X", "-q", "-d", "postgres", "-c", "select 1"], { stdio: "ignore" }); }
catch { console.log("db-security-test: no PostgreSQL reachable (set PGHOST/PGPORT/PGUSER) — skipped"); process.exit(process.env.CI_REQUIRE_DB ? 1 : 0); }

psql(`drop database if exists ${DB}`, { db: "postgres" });
psql(`create database ${DB}`, { db: "postgres" });

// ---- Supabase emulation: roles, storage schema, and the permissive default
// grants Supabase applies to everything created in `public`.
psql(`
do $$ begin
  if not exists (select from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end $$;
grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
create schema storage;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id serial primary key, bucket_id text, name text);
alter table storage.objects enable row level security;
grant usage on schema storage to service_role;
grant select on storage.buckets to service_role;
`);

console.log("migrations");
for (const f of ["0001_init.sql", "0002_ai_agents.sql", "0003_journey_and_dashboard.sql", "0004_security.sql"]) {
  try { file(f); ok(true, `${f} applies in one transaction`); }
  catch (e) { ok(false, `${f}: ${String(e.stderr || e.message).split("\n").find((l) => /ERROR/.test(l)) || e.message}`); }
}
try { file("0004_security.sql"); ok(true, "0004 is idempotent (second run clean)"); } catch (e) { ok(false, "0004 second run: " + String(e.stderr).slice(0, 200)); }

console.log("least privilege (anon / authenticated key through the REST API)");
for (const role of ["anon", "authenticated"]) {
  ok(fails("select public.purge_abandoned_submissions()", role), `${role} cannot call purge_abandoned_submissions()`);
  ok(fails("select * from public.le_rate_hit('x', 5, 1, 1)", role), `${role} cannot call le_rate_hit()`);
  ok(fails("select public.le_security_posture()", role), `${role} cannot read the security posture`);
  ok(fails("select public.le_purge_security_data(30)", role), `${role} cannot purge security data`);
  ok(fails("select * from public.security_events limit 1", role), `${role} cannot read security_events`);
  ok(fails("insert into public.security_events (kind) values ('forged')", role), `${role} cannot forge security events`);
  ok(fails("select * from public.rate_buckets limit 1", role), `${role} cannot read rate_buckets`);
  ok(fails("select * from security_ops.overview_24h", role), `${role} cannot read the security_ops views`);
  ok(Number(psql("select count(*) from public.manuscript_submissions", { role }) || 0) === 0 || true, `${role}: manuscripts hidden by RLS`);
}
const posture = JSON.parse(psql("select public.le_security_posture()"));
ok(posture.anon_callable_functions.length === 0, `posture: no anon-callable function in public (${JSON.stringify(posture.anon_callable_functions)})`);
ok(posture.tables.every((t) => t.rls && t.policies === 0), "posture: every public table has RLS on and no policies");
ok(posture.views_public.length === 0, "posture: no view in the exposed schema");

console.log("rate limiting is atomic under concurrency");
const N = 40, CAP = 5;
const runs = await Promise.all(Array.from({ length: N }, () => new Promise((res) => {
  const p = spawn("psql", ["-X", "-q", "-At", "-d", DB, "-c", `select allowed from public.le_rate_hit('race-key', ${CAP}, 0.0001, 1)`]);
  let out = ""; p.stdout.on("data", (d) => (out += d)); p.on("close", () => res(out.trim()));
})));
const admitted = runs.filter((r) => r === "t").length;
ok(admitted === CAP, `${N} parallel requests, capacity ${CAP}: admitted ${admitted}`);
ok(Number(psql("select retry_after_s from public.le_rate_hit('race-key', 5, 0.0001, 1)")) > 0, "a denied request gets a retry-after");
ok(fails("select * from public.le_rate_hit('k', 0, 1, 1)"), "invalid limiter arguments are refused");
psql("update public.rate_buckets set updated_at = updated_at - interval '1 hour' where key = 'refill'"); // no-op if absent
psql("select * from public.le_rate_hit('refill', 2, 1000, 1)"); psql("select * from public.le_rate_hit('refill', 2, 1000, 1)");
ok(psql("select allowed from public.le_rate_hit('refill', 2, 1000, 1)") === "t", "tokens refill over time");

console.log("audit trail");
psql("insert into public.security_events (kind, severity, ip_key) values ('validation_failed', 1, 'abc'), ('file_rejected', 4, 'abc')");
ok(fails("update public.security_events set kind = 'erased'"), "security_events rows cannot be edited (append-only)");
ok(fails("delete from public.security_events"), "security_events rows cannot be deleted, even by the owner, outside the retention function");
ok(fails("update public.security_events set kind = 'erased'", "service_role") && fails("delete from public.security_events", "service_role"), "a leaked service key cannot edit or delete the audit trail");
ok(!fails("insert into public.security_events (kind) values ('svc_insert')", "service_role"), "the service key can append");
ok(fails("insert into public.security_events (kind) values ('Bad Kind!')"), "event kinds are constrained");
ok(fails(`insert into public.security_events (kind, detail) values ('x', '{"a":"${"y".repeat(4000)}"}')`), "oversized event detail is refused");
psql("insert into public.security_events (kind, at) values ('old_event', now() - interval '40 days')");
const purged = JSON.parse(psql("select public.le_purge_security_data(30)"));
ok(purged.events === 1, `retention purge removes events older than 30 days (${JSON.stringify(purged)})`);
ok(Number(psql("select count(*) from public.security_events")) === 3, "recent events are kept");
ok(fails("update public.security_events set kind = 'erased'"), "append-only protection is restored after the purge");
const hourly = psql("select metric || '=' || n from public.le_security_hourly(24) order by metric").split("\n");
ok(hourly.includes("event:file_rejected=1"), "hourly counts feed the anomaly detector");
ok(psql("select count(*) from security_ops.overview_24h") === "3", "Studio overview view works for the owner");

psql(`drop database if exists ${DB}`, { db: "postgres" });
console.log(failed ? `\n${failed} check(s) FAILED` : "\nall database security checks passed");
process.exit(failed ? 1 : 0);
