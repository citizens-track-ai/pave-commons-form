# PAVE Case Book — Production Rollback & Fallback Runbook

This document records the exact pre-cutover production state and step-by-step fallback paths to restore the legacy NocoDB-backed Worker if anything goes wrong after deploying the D1 + R2 + Clerk version to production.

---

## 1. Pre-Cutover Baseline (Snapshot: `2026-12-23`)

| Item | Value |
| :--- | :--- |
| **Cloudflare Worker name** | `pave-casebook-form` |
| **Previous live Version ID** | `388b7d79-7ffe-481c-8c61-080fe92c0bf3` (deployed `2026-11-30T08:31:57Z`) |
| **Exact git commit** | `e17e233` (annotated tag: `pre-d1-cutover-e17e233`) |
| **Legacy bindings** | `env.ASSETS`, `env.NOCODB_BASE_URL = "https://app.nocodb.com"` |
| **Retained Cloudflare secret** | `NOCODB_API_TOKEN` (kept on Worker during burn-in) |
| **Local backup directory** (gitignored) | `backups/pre-cutover-2026-12-23/` |

### Files Saved in `backups/pre-cutover-2026-12-23/`
- `worker-deployments.txt` — Full deployment history before cutover
- `worker-live-version-388b7d79.txt` — Exact bindings, compatibility date, and secret names for the legacy live version
- `worker-secrets-names.json` — Secret names on `pave-casebook-form` (no values)
- `staging-secrets-names.json` — Secret names on `pave-casebook-form-staging` (no values)
- `legacy-worker-e17e233.tar.gz` — Complete source tarball of commit `e17e233`
- `seed_production.sql` — SQL dump generated during the NocoDB → production D1 cutover migration
- `post-migration-prod.sql` — Verified FTS5-safe D1 export taken immediately after loading production data

---

## 2. Path A — Instant Cloudflare Rollback (~10 seconds)

Use this first if an issue is spotted right after cutover. It switches `pave-casebook-form` traffic immediately back to the previous NocoDB Worker version with its original static assets and `NOCODB_BASE_URL`:

```bash
npx wrangler rollback 388b7d79-7ffe-481c-8c61-080fe92c0bf3 --name pave-casebook-form
```

Because `NOCODB_API_TOKEN` is intentionally **not** deleted during the burn-in period, the rolled-back legacy Worker reconnects to NocoDB immediately.

*(Note: Rolling back the Worker version also removes the new `pave.tools.citizens-track.org` custom domain route if it was added only in the new deployment; `form.pavecasebook.org` continues serving the legacy form.)*

---

## 3. Path B — Full Source Redeploy from Git Tag or Local Archive

Use this only if the old Worker version is no longer available in Cloudflare's rollback history:

```bash
# Option 1: From the local backup tarball (works even offline from git)
mkdir -p /tmp/pave-legacy-rollback
tar -xzf backups/pre-cutover-2026-12-23/legacy-worker-e17e233.tar.gz -C /tmp/pave-legacy-rollback
cd /tmp/pave-legacy-rollback
npx wrangler deploy

# Option 2: From the annotated git tag
git checkout pre-d1-cutover-e17e233
npx wrangler deploy
```

If `NOCODB_API_TOKEN` had already been removed after burn-in, restore it first:

```bash
npx wrangler secret put NOCODB_API_TOKEN --name pave-casebook-form
```

---

## 4. Data Considerations During Rollback

- **Existing NocoDB data is untouched** by the D1/R2 migration (the migration only reads from NocoDB).
- **Submissions created *after* cutover** are written to D1 (`pave-casebook-db`) and R2 (`pave-casebook-uploads`), **not** to NocoDB.
- Before or immediately after rolling back, capture any post-cutover submissions so nothing is lost:
  ```bash
  npm run db:export
  npm run db:verify-backup -- backup.sql
  ```
  Review any cases created after the cutover timestamp (and their uploaded files in R2) to re-enter them into NocoDB if staying rolled back.

---

## 5. Post-Burn-In Cleanup (Do Not Run Until Stable)

Once production has run smoothly on D1 + R2 + Clerk and rollback to NocoDB is no longer needed, delete the unused legacy secret:

```bash
npx wrangler secret delete NOCODB_API_TOKEN --name pave-casebook-form
```
