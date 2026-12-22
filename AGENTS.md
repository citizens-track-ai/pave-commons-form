# PAVE Case Book — Agent & Repository Guidelines

Key architectural invariants and conventions to preserve when modifying this repository.

## 1. Clerk Core 3 SDK Mandate (Do Not Downgrade)
- This Clerk instance requires **Core 3** on both backend and frontend.
- `public/auth.js` **must** load **both** Core 3 browser bundles:
  - `@clerk/ui@1/dist/ui.browser.js`
  - `@clerk/clerk-js@6/dist/clerk.browser.js`
  and pass `{ ui: { ClerkUI: window.__internal_ClerkUICtor } }` into `clerk.load(...)`.
- `package.json` **must** keep `@clerk/backend` at major version `>= 3` (currently `^3.41.0`).
- **Never** revert `public/auth.js` to Core 2 (`@clerk/clerk-js@5` or `@4`). `npm test` enforces this automatically.
- Backend JWT verification uses **public keys only** (`CLERK_JWT_KEY` or cached `${CLERK_FRONTEND_API}/.well-known/jwks.json`). `CLERK_SECRET_KEY` is **optional** (only needed for `POST /api/admin/sync-users`).

## 2. Dual-Domain Single-Worker Architecture
- One Cloudflare Worker serves two hostnames:
  - **Public / Submitter (`form.pavecasebook.org`)**: Zero Clerk JS loaded (`clerkEnabled: false`). Staff APIs return `403`, and `/kanban` redirects to the admin origin.
  - **Admin / Staff (`pave.tools.citizens-track.org`)**: Clerk auth sharing session cookies with `tools.citizens-track.org` (Clerk Free plan — **do not** introduce Clerk satellite domains).

## 3. RBAC & Curator-Only Controls
- Clerk `public_metadata` uses `{ "permissions": ["pave:editor", "pave:curator"] }`.
- `pave:curator` implies `pave:editor`.
- Curator-only (`pave:curator`) restrictions must remain enforced on both backend (`src/schema/caseFields.js`, `src/schema/policyEngine.js`) and UI (`public/app.js`, `public/kanban.js`):
  - `Curation decision` (`curation_decision`)
  - `Case sign off log` (`case_sign_off_log`)
  - Setting or changing `Workflow: Status` (`workflow_status`) to or from `Completed` / `Rejected`

## 4. Cloudflare Workers Assets Routing (`/kanban`)
- Preserve in `wrangler.toml`:
  ```toml
  html_handling = "drop-trailing-slash"
  run_worker_first = ["/api/*", "/kanban", "/kanban/", "/kanban.html"]
  ```
  Removing or weakening these causes a `/kanban/` `307` redirect loop.

## 5. D1 / SQLite & Concurrency Rules
- D1 has a bind-parameter limit (~100 per query). Never pass unbounded arrays (e.g. 300+ IDs) into `WHERE id IN (?, ?, ...)`; use parameterless batch `SELECT` queries for full-table admin reads.
- Preserve optimistic locking (`cases.version` + `409 Conflict`), non-overlapping field-level diff merging, per-item list deletions, and `case_revisions` logging.
- Keep `src/schema/caseFields.js` as the single source of truth for case field definitions and permissions.

## 6. Verification Before Committing
Run:
- `npm test` (Policy Engine, Clerk RBAC, concurrency, and Clerk Core 3 SDK guard)
- `npm run test:d1` (D1 schema/FTS5/optimistic locking + admin repository tests)
- `npx wrangler deploy --dry-run` (bundle & assets check)
