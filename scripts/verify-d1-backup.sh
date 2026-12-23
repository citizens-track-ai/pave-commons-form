#!/usr/bin/env bash
set -euo pipefail

# Verify a Cloudflare D1 SQL backup by importing it into a throwaway SQLite
# database, running PRAGMA integrity_check, checking required tables + FTS5,
# and printing PII-free row counts.
#
# Usage:
#   scripts/verify-d1-backup.sh <backup.sql|backup.sql.gz|backup.sql.gz.age> [--age-key <keyfile>] [--markdown]

CORE_TABLES=(
  "cases"
  "organisations"
  "locations"
  "participants"
  "resources"
  "messages"
  "case_revisions"
  "case_comments"
  "users"
  "user_notification_prefs"
  "notification_log"
)

BACKUP_FILE=""
AGE_KEY="${BACKUP_AGE_IDENTITY_FILE:-}"
MARKDOWN=false

usage() {
  echo "Usage: $0 <backup.sql|backup.sql.gz|backup.sql.gz.age> [--age-key <keyfile>] [--markdown]" >&2
  exit 1
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --age-key)
      [[ $# -ge 2 ]] || { echo "Error: --age-key requires a path." >&2; usage; }
      AGE_KEY="$2"
      shift 2
      ;;
    --markdown)
      MARKDOWN=true
      shift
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

if [[ ! -s "$BACKUP_FILE" ]]; then
  echo "Error: Backup file is empty: $BACKUP_FILE" >&2
  exit 1
fi

if ! command -v sqlite3 >/dev/null 2>&1; then
  echo "Error: sqlite3 is required but not installed." >&2
  exit 1
fi

TMP_DIR="$(mktemp -d)"
chmod 700 "$TMP_DIR"
trap 'rm -rf "$TMP_DIR"' EXIT

SQL_FILE="$TMP_DIR/backup.sql"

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

if [[ ! -s "$SQL_FILE" ]]; then
  echo "Error: Extracted SQL file is empty." >&2
  exit 1
fi

DB_FILE="$TMP_DIR/verify.db"
sqlite3 -bail "$DB_FILE" < "$SQL_FILE"

INTEGRITY="$(sqlite3 "$DB_FILE" "PRAGMA integrity_check;")"
if [[ "$INTEGRITY" != "ok" ]]; then
  echo "Error: SQLite integrity_check failed: $INTEGRITY" >&2
  exit 1
fi

MISSING_TABLES=()
for tbl in "${CORE_TABLES[@]}"; do
  EXISTS="$(sqlite3 "$DB_FILE" "SELECT 1 FROM sqlite_master WHERE type='table' AND name='${tbl}' LIMIT 1;")"
  if [[ "$EXISTS" != "1" ]]; then
    MISSING_TABLES+=("$tbl")
  fi
done

if [[ ${#MISSING_TABLES[@]} -gt 0 ]]; then
  echo "Error: Missing required tables in backup: ${MISSING_TABLES[*]}" >&2
  exit 1
fi

FTS_EXISTS="$(sqlite3 "$DB_FILE" "SELECT 1 FROM sqlite_master WHERE type='table' AND name='cases_fts' LIMIT 1;")"
if [[ "$FTS_EXISTS" != "1" ]]; then
  echo "Error: Missing required FTS5 virtual table: cases_fts" >&2
  exit 1
fi
FTS_COUNT="$(sqlite3 "$DB_FILE" "SELECT count(*) FROM cases_fts;")"

if [[ "$MARKDOWN" == "true" ]]; then
  echo "### D1 Backup Verification Summary"
  echo ""
  echo "- **SQLite integrity check**: \`ok\`"
  echo "- **Source file**: \`$(basename "$BACKUP_FILE")\`"
  echo ""
  echo "| Table | Rows |"
  echo "| :--- | ---: |"
  for tbl in "${CORE_TABLES[@]}"; do
    COUNT="$(sqlite3 "$DB_FILE" "SELECT count(*) FROM \"${tbl}\";")"
    echo "| \`${tbl}\` | ${COUNT} |"
  done
  echo "| \`cases_fts\` (FTS5 index) | ${FTS_COUNT} |"
else
  echo "Backup verification PASSED: $(basename "$BACKUP_FILE")"
  echo "PRAGMA integrity_check: ok"
  echo ""
  printf "%-26s %s\n" "TABLE" "ROWS"
  printf "%-26s %s\n" "--------------------------" "------"
  for tbl in "${CORE_TABLES[@]}"; do
    COUNT="$(sqlite3 "$DB_FILE" "SELECT count(*) FROM \"${tbl}\";")"
    printf "%-26s %s\n" "$tbl" "$COUNT"
  done
  printf "%-26s %s\n" "cases_fts (FTS5)" "$FTS_COUNT"
fi
