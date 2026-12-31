# Backup and recovery

## What must survive, and where it lives

| Data | Store | Backup today | Target RPO | Target RTO |
|---|---|---|---|---|
| Site code, content, migrations, decision records | GitHub (`main`) + every clone | Git history; Netlify keeps every deploy | 0 (every commit) | 15 min (re-publish a previous deploy) |
| Accounts (Supabase Auth) | Supabase Postgres `auth` schema | Supabase daily backups (plan-dependent retention) | 24 h | 4 h |
| Projects, leads, events, quota | Supabase Postgres `public` | Same | 24 h | 4 h |
| Generation jobs | Netlify Blobs | None needed: transient (minutes), safe to lose | n/a | n/a |
| Secrets | Netlify env vars | **Keep an offline copy in a password manager**; every secret can also be regenerated (see `INCIDENT_RESPONSE.md`) | n/a | 30 min |

RPO/RTO above are targets for a single-founder company on managed services,
not measured values. They become real once the restore drill below has
been run and timed.

## Supabase

- **Free plan:** no self-service point-in-time recovery, and daily backups
  are not downloadable. For anything beyond an MVP, either move to a plan with
  PITR (paid — needs the founder's decision) or take your own logical dump:

  ```bash
  # Read-only connection string from Supabase → Project settings → Database.
  pg_dump "$SUPABASE_DB_URL" --schema=public --schema=auth \
    --no-owner --no-privileges -Fc -f mwinda-$(date +%F).dump
  # Encrypt before it leaves the machine:
  age -r <recipient-public-key> -o mwinda-$(date +%F).dump.age mwinda-$(date +%F).dump && shred -u mwinda-$(date +%F).dump
  ```
  Store the encrypted file outside Supabase (separate account/provider).
  Never commit a dump: it contains personal data and password hashes.
- **Schema** is reproducible from `supabase/migrations/` in order. Each
  migration documents its rollback in comments.

## Restore drill (quarterly; record the time it took)

1. Create a **separate, empty** Supabase project (never restore over
   production to test).
2. Apply `supabase/migrations/*.sql` in order, or `pg_restore` the latest
   dump into it.
3. Point a Netlify deploy preview at it (preview-scoped env vars), sign in
   with a test account, open a project, generate one stage.
4. Delete the drill project. Write the date and duration in
   `docs/decisions/`.

## Site rollback

Netlify → Deploys → last good deploy → *Publish deploy* (seconds). Then
`git revert` the bad commit on `main` so the next push does not bring it back.

## Not covered yet

- Automated, scheduled encrypted dumps (needs a scheduled job with a
  read-only database role and a storage target — not configured).
- Immutable/offsite backup retention policy.
