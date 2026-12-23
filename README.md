# PAVE Case Book Form & Admin Workspace

This project hosts the **PAVE Case Book** submission form and internal editorial Kanban workspace on **Cloudflare Workers**, backed by **Cloudflare D1 (SQLite)**, **Cloudflare R2** object storage, and **Clerk** authentication (sharing SSO with `tools.citizens-track.org` on the Clerk Free plan).

---

## 1. Dual-Domain Architecture

A single Cloudflare Worker serves two isolated hostnames:

| Hostname | Role | Clerk Loaded? | Staff APIs |
| :--- | :--- | :---: | :---: |
| `https://form.pavecasebook.org` | Public nominations, submissions & submitter `editKey` edits | **No** | Blocked (`403`); `/kanban` redirects `302` to admin host |
| `https://pave.tools.citizens-track.org` | Staff case editor, Stage 8 Workflow tab, Kanban, CSV/JSON exports | **Yes** (shared SSO with `tools.citizens-track.org`) | Protected by Clerk JWT + `public_metadata.permissions` |

- **Database (`env.DB`)**: Cloudflare D1 with `FTS5` search (`migrations/0001_initial_schema.sql`, `migrations/0002_indexes_and_fts.sql`).
- **Storage (`env.UPLOADS`)**: Cloudflare R2, served via `GET /api/files/*` with `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox`, and immutable edge caching.
- **RBAC (`public_metadata.permissions`)**:
  - `pave:editor`: Kanban, Stage 8 Workflow tab, comments/history, org/location editing, CSV/JSON exports.
  - `pave:curator`: All editor permissions **plus** `Curation decision` edits, moving cases to/from `Completed` or `Rejected`, `Case sign off log`, and Clerk user sync.
- **Concurrency Safeguards**: Optimistic locking (`cases.version` + `409 Conflict` resolution banner), field-level diffs with non-overlapping auto-merge, per-item list deletions, and 30-second Soft Presence heartbeats.

---

## 2. Local Development & Testing

```bash
npm install
npm test                  # Policy engine, Clerk RBAC, curator rules, conflict logic
npm run db:migrate:local  # Apply D1 SQL migrations locally
npm run test:d1           # Verify local D1 schema, FTS5, optimistic lock, presence
npm run dev               # Start local Worker with D1, R2, and Clerk dev keys
```

Add optional `CLERK_JWT_KEY` (or `CLERK_SECRET_KEY` only if testing `/api/admin/sync-users`) to `.dev.vars` for local dev. By default, JWTs are verified using public keys from `${CLERK_FRONTEND_API}/.well-known/jwks.json` (use `?mode=public` on `http://localhost:8787` to preview public-hostname mode).

---

## 3. Data Exports & Migration Scripts

- **Exports (staff-only)**: `GET /api/export/cases.csv` (RFC 4180 + UTF-8 BOM, Excel formula-injection neutralized) and `GET /api/export/cases.json` (also wired to buttons on the Kanban toolbar).
- **NocoDB &rarr; D1 + R2 ETL**:
  ```bash
  node scripts/migrate-nocodb-to-d1-r2.js --dry-run
  node scripts/migrate-nocodb-to-d1-r2.js --r2-bucket pave-casebook-uploads-dev --local
  node scripts/verify-migration.js --local
  ```
- **Schema Backups**: `npm run db:export` exports a full `.sql` dump from remote D1, and `npm run db:verify-backup -- backup.sql` verifies SQLite integrity and table counts. Automated daily D1 + R2 backups to Google Drive are configured in [`.github/workflows/backup.yml`](.github/workflows/backup.yml) — see [`docs/BACKUP_AND_RESTORE.md`](docs/BACKUP_AND_RESTORE.md) for setup and disaster recovery runbooks.

---

## 4. Production Deployment & Cutover Checklist

1. In Clerk (`tools.citizens-track.org` production instance):
   - Add `pave.tools.citizens-track.org` to **DNS & Domains &rarr; Subdomain Allowlist**.
   - Custom Session Token claims (`public_metadata`, `email`, `full_name`) are configured on both Dev and Prod instances.
   - Assign `{ "permissions": ["pave:editor", "pave:curator"] }` or `{ "permissions": ["pave:editor"] }` to staff users.
2. Apply remote D1 migrations:
   ```bash
   npm run db:migrate:staging   # staging
   npm run db:migrate:remote    # production
   ```
3. Set Clerk secret keys in Cloudflare:
   ```bash
   npx wrangler secret put CLERK_SECRET_KEY --env staging
   npx wrangler secret put CLERK_SECRET_KEY --env production
   ```
4. Rehearse on staging (`npm run deploy:staging`), then perform production ETL (`--remote`) + verify (`scripts/verify-migration.js --remote`) + deploy (`npm run deploy:production`).
