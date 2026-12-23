-- PAVE Case Book: Edit Key Usage & Regeneration Audit Log (Issue #2)

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS case_edit_key_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  case_id INTEGER NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('viewed', 'saved', 'regenerated', 'signed_off')),
  key_fingerprint TEXT,
  actor_clerk_id TEXT,
  actor_name TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (case_id) REFERENCES cases(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_case_edit_key_events_case_created
  ON case_edit_key_events(case_id, created_at DESC, id DESC);
