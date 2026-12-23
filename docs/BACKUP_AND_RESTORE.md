# PAVE Case Book — Backup & Disaster Recovery Guide

This guide documents the 2-layer backup architecture protecting the PAVE Case Book Cloudflare **D1** database and **R2** file uploads, with automated daily off-Cloudflare backups to **Google Drive**.

---

## 1. 2-Layer Backup Architecture

| Layer | What It Protects | Retention / RPO | How |
| :--- | :--- | :--- | :--- |
| **1. D1 Time Travel** | Point-in-time DB recovery down to the minute | 7 days (Free) / **30 days** (Workers Paid) | Always on inside Cloudflare |
| **2. Automated Google Drive Backup** | Off-provider disaster recovery, long-term archiving, and restore verification (D1 + R2 media) | **90 days** daily D1 + **indefinite** monthly D1 + **append-only** R2 media mirror | Daily GitHub Actions workflow (`.github/workflows/backup.yml`) at `03:00 UTC` |

### What Google Drive Stores

Under `PAVE-Backups/<environment>/` (prefix configurable via `GDRIVE_FOLDER_PREFIX` repo variable):

```text
PAVE-Backups/
├── production/
│   ├── d1/
│   │   ├── daily/      # Verified .sql.gz.age dumps (pruned after 90 days)
│   │   └── monthly/    # Archived on the 1st of each month (kept indefinitely)
│   └── r2-uploads/     # Append-only mirror via `rclone copy` (never `sync`)
└── staging/
    └── ...
```

---

## 2. Google Drive Setup

### Path A (Recommended for Google Workspace): Shared Drive + Service Account

Service accounts have **0 bytes** of personal Drive storage and will fail with `403 storageQuotaExceeded` if pointed at a normal folder. Using a **Google Workspace Shared Drive** solves this cleanly with no human OAuth tokens to expire.

1. In Google Drive, create a **Shared Drive** named e.g. `PAVE Case Book Backups`.
2. Open the Shared Drive in your browser and copy its ID from the URL:
   `https://drive.google.com/drive/folders/<GDRIVE_SHARED_DRIVE_ID>`
3. In Google Cloud Console:
   - Create (or reuse) a project and enable the **Google Drive API**.
   - Go to **IAM & Admin → Service Accounts → Create Service Account** (e.g. `pave-backup-bot`).
   - Open the service account → **Keys → Add Key → Create new key (JSON)** and download it.
   - Copy its email address (`pave-backup-bot@<project>.iam.gserviceaccount.com`).
4. Back in your **Shared Drive → Manage members**, add the service account email as **Content manager**.
5. Save the JSON key (raw JSON or single-line base64 via `base64 -w 0 key.json` / `base64 < key.json | tr -d '\n'`) as the GitHub Secret `GDRIVE_SERVICE_ACCOUNT_JSON`, and save the Shared Drive ID as `GDRIVE_SHARED_DRIVE_ID`.

*(If your Workspace plan does not include Shared Drives, configure Domain-Wide Delegation for the service account and set `GDRIVE_IMPERSONATE_EMAIL` instead.)*

### Path B (Personal My Drive Fallback): `rclone` OAuth2

1. Install `rclone` locally (`brew install rclone`).
2. Run `rclone authorize "drive"` and complete the browser sign-in.
3. Copy the printed JSON token (`{"access_token":...,"refresh_token":...}`) into GitHub Secret `GDRIVE_RCLONE_TOKEN`.
4. Optionally create a folder in My Drive and set its folder ID as `GDRIVE_ROOT_FOLDER_ID`.
5. *(Recommended for production)* Create your own OAuth2 Desktop client ID in Google Cloud Console and pass `GDRIVE_CLIENT_ID` / `GDRIVE_CLIENT_SECRET` so your token isn't shared with rclone's default rate limits.

---

## 3. Least-Privilege Cloudflare API Tokens

Create two narrowly scoped tokens in the Cloudflare Dashboard:

1. **`CLOUDFLARE_API_TOKEN`** (for D1 schema introspection & export via `scripts/export-d1-backup.js`):
   - **Account → D1 → Edit** (only the account holding `pave-casebook-db`).
   - *Important:* Cloudflare's `/d1/database/{id}/export` endpoint requires **`D1: Edit`** — a `D1: Read`-only token fails with `Authentication error [code: 10000]`.
   - Copy your **Account ID** into `CLOUDFLARE_ACCOUNT_ID`.
2. **R2 API Token** (`R2_ACCESS_KEY_ID` & `R2_SECRET_ACCESS_KEY` for `rclone copy`):
   - Dashboard → **R2 → Manage R2 API Tokens → Create API Token**.
   - Permission: **Object Read only**.
   - Scoped to `pave-casebook-uploads` (and `pave-casebook-uploads-dev` if you want to back up staging).

---

## 4. `age` Encryption Setup (Recommended)

D1 exports contain personal data (`submitter_email`, `submitter_name`, `outreach_email`, `users.email`) and private editorial notes (`research_journal_notes`). Use asymmetric **`age`** encryption so GitHub Actions can *encrypt* backups with only a public key and **cannot** decrypt past backups.

```bash
brew install age
age-keygen -o pave-backup.agekey
```

- Copy the **public key** (`age1...`) into GitHub Secret `BACKUP_AGE_PUBLIC_KEY`.
- Store `pave-backup.agekey` (the `AGE-SECRET-KEY-...` private key) **only** in your password manager (1Password / Bitwarden) — **never** commit it to git (`.gitignore` blocks `*.agekey`).

---

## 5. GitHub Secrets & Variables Reference

Configure under **GitHub Repo → Settings → Secrets and variables → Actions**:

| Name | Type | Required | Purpose |
| :--- | :--- | :---: | :--- |
| `CLOUDFLARE_API_TOKEN` | Secret | Yes | `Account → D1 → Edit` token (required by D1 `/export` API) |
| `CLOUDFLARE_ACCOUNT_ID` | Secret | Yes | Cloudflare Account ID |
| `BACKUP_AGE_PUBLIC_KEY` | Secret | Recommended | `age1...` public key to encrypt D1 dumps before upload |
| `GDRIVE_SERVICE_ACCOUNT_JSON` | Secret | Path A | Service Account JSON key (raw JSON or base64) |
| `GDRIVE_SHARED_DRIVE_ID` | Secret | Path A | Shared Drive ID (`team_drive`) — prevents `403 storageQuotaExceeded` |
| `GDRIVE_IMPERSONATE_EMAIL` | Secret | Optional | Workspace user to impersonate (only if not using Shared Drive) |
| `GDRIVE_RCLONE_TOKEN` | Secret | Path B | `rclone authorize "drive"` JSON token |
| `GDRIVE_CLIENT_ID` | Secret | Optional | Dedicated Google OAuth client ID (Path B) |
| `GDRIVE_CLIENT_SECRET` | Secret | Optional | Dedicated Google OAuth client secret (Path B) |
| `GDRIVE_ROOT_FOLDER_ID` | Secret | Optional | Restrict Drive uploads to a specific subfolder ID |
| `R2_ACCESS_KEY_ID` | Secret | For R2 mirror | Read-only R2 S3 access key |
| `R2_SECRET_ACCESS_KEY` | Secret | For R2 mirror | Read-only R2 S3 secret key |
| `GDRIVE_FOLDER_PREFIX` | Variable | Optional | Root folder name inside Drive (default: `PAVE-Backups`) |

---

## 6. First-Run Verification

1. Go to **GitHub → Actions → Automated Backup (D1 + R2 -> Google Drive) → Run workflow**.
2. First run with `environment: production`, `dry_run: true` — confirms Cloudflare auth, D1 export, and `sqlite3` verification table in the job summary without touching Drive.
3. Next run with `environment: staging`, `dry_run: false` — verifies Google Drive upload & R2 mirror end-to-end.
4. Finally run `environment: production`, `dry_run: false` and confirm the encrypted `.sql.gz.age` dump and `r2-uploads/` files appear in Google Drive.

Enable GitHub notification emails for failed workflow runs so any missed backup alerts you immediately.

---

## 7. Disaster Recovery Runbooks

### Scenario A: Recent Accidental Edit or Data Loss (< 30 days) — D1 Time Travel

```bash
# Inspect current bookmark
npx wrangler d1 time-travel info pave-casebook-db --env production

# Restore to a specific UTC timestamp (ISO-8601)
npx wrangler d1 time-travel restore pave-casebook-db --env production \
  --timestamp="2026-12-22T02:00:00Z"
```

### Scenario B: Recovery > 30 Days or Full DB Recreation from Google Drive

Full `wrangler d1 export` dumps contain `CREATE TABLE` statements without `IF NOT EXISTS`, so restore into a **brand-new empty D1 database** and swap `database_id` after verifying:

```bash
# 1. Download the desired .sql.gz.age backup from Google Drive
# 2. Verify decryption, SQLite integrity, and row counts first
bash scripts/verify-d1-backup.sh ./pave-casebook-db-YYYY-MM-DD_HHMMSSZ.sql.gz.age \
  --age-key ./pave-backup.agekey

# 3. Create a fresh D1 database
npx wrangler d1 create pave-casebook-db-restored

# 4. Restore using the interactive safety script
bash scripts/restore-d1-backup.sh ./pave-casebook-db-YYYY-MM-DD_HHMMSSZ.sql.gz.age \
  --target production \
  --db-name pave-casebook-db-restored \
  --age-key ./pave-backup.agekey

# 5. Update database_name / database_id in wrangler.toml, then redeploy
npm run deploy:production
```

### Scenario C: Restoring Missing R2 Uploads from Google Drive

```bash
rclone copy gdrive:PAVE-Backups/production/r2-uploads r2:pave-casebook-uploads \
  --ignore-existing \
  --fast-list
```

*(Uses `--ignore-existing` so healthy files already in R2 are untouched.)*

### Why `scripts/export-d1-backup.js` Is Used (FTS5 Compatibility)

Bare `wrangler d1 export` fails on databases with FTS5 virtual tables (`cases_fts`). While Cloudflare offers `--compatibility sqlite3_cli_only`, those dumps **cannot be re-imported into D1**. [`scripts/export-d1-backup.js`](../scripts/export-d1-backup.js) instead exports all real relational tables (plus `sqlite_sequence`) in native D1-compatible format using `--table`, then appends indexes, the `cases_fts` virtual table, triggers, and `INSERT INTO "cases_fts"("cases_fts") VALUES('rebuild');` — producing backups that restore cleanly into both Cloudflare D1 and plain `sqlite3`.

### Pre-Migration & Clerk Reminders

- Always run a manual snapshot right before schema migrations:
  ```bash
  npm run db:export
  npm run db:verify-backup -- backup.sql
  ```
- Clerk `public_metadata.permissions` (`pave:editor`, `pave:curator`) lives inside Clerk rather than D1 — keep a monthly export or documented record of staff role assignments.
