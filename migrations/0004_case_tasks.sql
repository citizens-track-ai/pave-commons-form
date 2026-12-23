-- PAVE Case Book: Timed Follow-Up Tasks & Case Review Dates (Issue #5)

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS case_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  case_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  notes TEXT,
  due_date TEXT,
  assigned_clerk_user_id TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'cancelled')),
  created_by_clerk_id TEXT,
  created_by_name TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (case_id) REFERENCES cases(id) ON DELETE CASCADE,
  FOREIGN KEY (assigned_clerk_user_id) REFERENCES users(clerk_user_id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_case_tasks_status_due ON case_tasks(status, due_date ASC);
CREATE INDEX IF NOT EXISTS idx_case_tasks_case_status ON case_tasks(case_id, status, due_date ASC);
CREATE INDEX IF NOT EXISTS idx_case_tasks_assignee ON case_tasks(assigned_clerk_user_id, status, due_date ASC);
