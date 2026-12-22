-- PAVE Case Book: Staff Email Notification Preferences & Delivery Log
-- Supports opt-in new case submission alerts (extensible for weekly digests & case watchers).

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS user_notification_prefs (
  clerk_user_id TEXT PRIMARY KEY,
  notify_new_submissions INTEGER NOT NULL DEFAULT 0 CHECK (notify_new_submissions IN (0, 1)),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (clerk_user_id) REFERENCES users(clerk_user_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS notification_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_type TEXT NOT NULL,
  case_id INTEGER,
  recipient_email TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('sent', 'failed', 'skipped')),
  error_message TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_notification_log_created ON notification_log(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notification_log_recipient ON notification_log(recipient_email, created_at DESC);
