#!/usr/bin/env bash
set -euo pipefail

# Safely verify and restore a Cloudflare D1 SQL backup (.sql, .sql.gz, or .sql.gz.age).
#
# Usage:
#   scripts/restore-d1-backup.sh <backup-file> [--target local|staging|production] [--age-key <keyfile>] [--db-name <custom-db>]
#
# Notes:
#   - Full `wrangler d1 export` dumps emit `CREATE TABLE` without `IF NOT EXISTS`.
#     For remote disaster recovery, restore into a brand-new empty D1 database
#     (using `--db-name <new-db>`) and then update `database_id` in wrangler.toml.
#   - Always runs scripts/verify-d1-backup.sh before touching any database.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

BACKUP_FILE=""
TARGET="local"
AGE_KEY="${BACKUP_AGE_IDENTITY_FILE:-}"
CUSTOM_DB_NAME=""

usage() {
  echo "Usage: $0 <backup-file> [--target local|staging|production] [--age-key <keyfile>] [--db-name <custom-db>]" >&2
  exit 1
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --target)
      [[ $# -ge 2 ]] || { echo "Error: --target requires local, staging, or production." >&2; usage; }
      TARGET="$2"
      shift 2
      ;;
    --age-key)
      [[ $# -ge 2 ]] || { echo "Error: --age-key requires a path." >&2; usage; }
      AGE_KEY="$2"
      shift 2
      ;;
    --db-name)
      [[ $# -ge 2 ]] || { echo "Error: --db-name requires a database name." >&2; usage; }
      CUSTOM_DB_NAME="$2"
      shift 2
      ;;
    -h|--help)
      usage
      ;;
    -*)
      echo "Error: Unknown option '$1'." >&2
      usage
      ;;
    *)
      if [[ -n "$BACKUP_FILE" ]]; then
        echo "Error: Multiple backup files provided." >&2
        usage
      fi
      BACKUP_FILE="$1"
      shift
      ;;
  esac
done

[[ -n "$BACKUP_FILE" ]] || usage

if [[ ! -f "$BACKUP_FILE" ]]; then
  echo "Error: Backup file not found: $BACKUP_FILE" >&2
  exit 1
fi

WRANGLER_ARGS=()
IS_REMOTE=false

case "$TARGET" in
  local)
    DB_NAME="${CUSTOM_DB_NAME:-pave-casebook-db}"
    WRANGLER_ARGS+=(--local)
    ;;
  staging)
    DB_NAME="${CUSTOM_DB_NAME:-pave-casebook-db-dev}"
    WRANGLER_ARGS+=(--env staging --remote)
    IS_REMOTE=true
    ;;
  production)
    DB_NAME="${CUSTOM_DB_NAME:-pave-casebook-db}"
    WRANGLER_ARGS+=(--env production --remote)
    IS_REMOTE=true
    ;;
  *)
    echo "Error: Invalid --target '$TARGET'. Must be local, staging, or production." >&2
    exit 1
    ;;
esac

TMP_DIR="$(mktemp -d)"
chmod 700 "$TMP_DIR"
trap 'rm -rf "$TMP_DIR"' EXIT

SQL_FILE="$TMP_DIR/restore.sql"

echo "==> Step 1/4: Extracting backup..."
case "$BACKUP_FILE" in
  *.sql.gz.age)
    if ! command -v age >/dev/null 2>&1; then
      echo "Error: age CLI is required to decrypt '$BACKUP_FILE'." >&2
      exit 1
    fi
    if [[ -z "$AGE_KEY" ]]; then
      echo "Error: Encrypted backup requires --age-key <keyfile> or BACKUP_AGE_IDENTITY_FILE." >&2
      exit 1
    fi
    if [[ ! -f "$AGE_KEY" ]]; then
      echo "Error: Age key file not found: $AGE_KEY" >&2
      exit 1
    fi
    age -d -i "$AGE_KEY" "$BACKUP_FILE" | gunzip -c > "$SQL_FILE"
    ;;
  *.sql.gz)
    gunzip -c "$BACKUP_FILE" > "$SQL_FILE"
    ;;
  *.sql)
    cp "$BACKUP_FILE" "$SQL_FILE"
    ;;
  *)
    echo "Error: Unsupported backup extension for '$BACKUP_FILE'. Expected .sql, .sql.gz, or .sql.gz.age." >&2
    exit 1
    ;;
esac

echo "==> Step 2/4: Verifying extracted SQL backup..."
bash "$SCRIPT_DIR/verify-d1-backup.sh" "$SQL_FILE"

if [[ "$IS_REMOTE" == "true" ]]; then
  echo ""
  echo "==> Step 3/4: Remote pre-restore safety checks ($TARGET / $DB_NAME)..."
  echo "--- Current D1 Time Travel bookmark ---"
  npx wrangler d1 time-travel info "$DB_NAME" "${WRANGLER_ARGS[@]}" || \
    echo "Warning: Could not fetch Time Travel info (expected if restoring into a brand-new empty DB)."

  TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"
  SAFETY_DIR="$REPO_ROOT/backups"
  mkdir -p "$SAFETY_DIR"
  chmod 700 "$SAFETY_DIR"
  SAFETY_FILE="$SAFETY_DIR/pre-restore-${TARGET}-${TIMESTAMP}.sql"

  echo "--- Saving pre-restore safety export to $SAFETY_FILE ---"
  if node "$SCRIPT_DIR/export-d1-backup.js" --remote --env "$TARGET" --db-name "$DB_NAME" --output "$SAFETY_FILE"; then
    echo "Safety export saved."
  else
    rm -f "$SAFETY_FILE"
    echo "Warning: Pre-restore safety export failed (this can happen if '$DB_NAME' is empty or does not yet exist)."
  fi

  echo ""
  echo "WARNING: Full wrangler D1 SQL exports use 'CREATE TABLE' without 'IF NOT EXISTS'."
  echo "         They must be restored into an EMPTY / brand-new D1 database."
  echo "         Target: $TARGET  |  Database: $DB_NAME"
  echo ""
  read -r -p "Type 'RESTORE ${DB_NAME}' to proceed: " CONFIRM
  if [[ "$CONFIRM" != "RESTORE ${DB_NAME}" ]]; then
    echo "Aborted. No changes were made."
    exit 1
  fi
else
  echo ""
  echo "==> Step 3/4: Local target selected ($DB_NAME --local)."
  echo "    Note: Full SQL exports require an empty local DB (remove .wrangler/state/v3/d1 first if tables exist)."
fi

echo ""
echo "==> Step 4/4: Executing restore into '$DB_NAME'..."
npx wrangler d1 execute "$DB_NAME" "${WRANGLER_ARGS[@]}" --file="$SQL_FILE" --yes

echo ""
echo "Restore complete for '$DB_NAME' ($TARGET)."
if [[ "$IS_REMOTE" == "true" && -n "$CUSTOM_DB_NAME" ]]; then
  echo "Next steps: Verify the restored database, update database_id in wrangler.toml, and redeploy."
fi
