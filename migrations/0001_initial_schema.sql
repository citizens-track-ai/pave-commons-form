-- PAVE Case Book: Initial Cloudflare D1 (SQLite) Schema
-- Preserves integer primary keys and EditKey values from NocoDB so legacy edit links keep working.

PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------------------
-- 1. Core Entity Tables
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS cases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  edit_key TEXT NOT NULL UNIQUE,
  version INTEGER NOT NULL DEFAULT 1,
  updated_by_clerk_id TEXT,
  updated_by_name TEXT,

  -- Public / Submitter fields
  project_title TEXT NOT NULL,
  project_url TEXT,
  project_description TEXT,
  importance_reason TEXT,
  initiated_methods TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(initiated_methods)),
  start_year INTEGER,
  project_status TEXT CHECK (project_status IS NULL OR project_status IN ('Planned', 'In Progress', 'Complete')),
  end_year INTEGER,
  submitter_name TEXT,
  submitter_email TEXT,
  submitter_roles TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(submitter_roles)),
  additional_acknowledgements TEXT,
  ai_forms TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(ai_forms)),
  subject_matter TEXT,
  project_goals TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(project_goals)),
  inclusion_efforts TEXT,
  limitations TEXT,
  headline_findings TEXT,
  ai_assistance TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(ai_assistance)),
  published_resources TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(published_resources)),
  photos_available TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(photos_available)),
  photos_and_images TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(photos_and_images)),
  method_image TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(method_image)),
  method_image_caption TEXT,
  target_group TEXT,
  participation_locations TEXT,

  -- Staff / Curator workflow fields
  workflow_status TEXT NOT NULL DEFAULT 'Submission'
    CHECK (workflow_status IN ('Nomination', 'Submission', 'Draft', 'Under Review', 'Completed', 'Rejected', 'Duplicate')),
  curation_decision TEXT
    CHECK (curation_decision IS NULL OR curation_decision IN ('Featured Full Case', 'Full Case', 'Mapping Entry', 'Do not include')),
  research_journal_notes TEXT,
  next_action TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(next_action)),
  outreach_email TEXT,
  case_location_internal TEXT,
  theme TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(theme)),
  level_of_engagement TEXT
    CHECK (level_of_engagement IS NULL OR level_of_engagement IN ('Professional', 'Community', 'National', 'Global')),
  auto_summary TEXT,
  case_sign_off_log TEXT,
  airtable_id TEXT,

  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS organisations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  website_address TEXT,
  organisation_type TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(organisation_type)),
  mission_statement TEXT,
  logo TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(logo)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS locations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  latitude REAL,
  longitude REAL,
  country_code TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS participants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_description TEXT NOT NULL DEFAULT 'Participant Group',
  participant_count REAL,
  engagement_hours REAL,
  engagement_locations TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(engagement_locations)),
  recruitment_method TEXT,
  recruitment_description TEXT,
  target_population TEXT,
  geographic_origin TEXT,
  engagement_methods TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(engagement_methods)),
  learning_facilitation_options TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(learning_facilitation_options)),
  additional_notes TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS resources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  url TEXT,
  resource_type TEXT DEFAULT 'Other',
  license TEXT,
  short_description TEXT,
  attachments TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(attachments)),
  featured_resource INTEGER NOT NULL DEFAULT 0 CHECK (featured_resource IN (0, 1)),
  video_notes TEXT,
  start_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'Recommendation'
    CHECK (type IN ('Action', 'Issue', 'Recommendation', 'Quote')),
  additional_credit_line TEXT,
  featured_themes TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(featured_themes)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- ---------------------------------------------------------------------------
-- 2. Relational Join Tables (7)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS case_organisations (
  case_id INTEGER NOT NULL,
  organisation_id INTEGER NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('lead', 'funding', 'involved')),
  PRIMARY KEY (case_id, organisation_id, role),
  FOREIGN KEY (case_id) REFERENCES cases(id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id) REFERENCES organisations(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS case_locations (
  case_id INTEGER NOT NULL,
  location_id INTEGER NOT NULL,
  PRIMARY KEY (case_id, location_id),
  FOREIGN KEY (case_id) REFERENCES cases(id) ON DELETE CASCADE,
  FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS case_participants (
  case_id INTEGER NOT NULL,
  participant_id INTEGER NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (case_id, participant_id),
  FOREIGN KEY (case_id) REFERENCES cases(id) ON DELETE CASCADE,
  FOREIGN KEY (participant_id) REFERENCES participants(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS case_resources (
  case_id INTEGER NOT NULL,
  resource_id INTEGER NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (case_id, resource_id),
  FOREIGN KEY (case_id) REFERENCES cases(id) ON DELETE CASCADE,
  FOREIGN KEY (resource_id) REFERENCES resources(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS case_messages (
  case_id INTEGER NOT NULL,
  message_id INTEGER NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (case_id, message_id),
  FOREIGN KEY (case_id) REFERENCES cases(id) ON DELETE CASCADE,
  FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS organisation_locations (
  organisation_id INTEGER NOT NULL,
  location_id INTEGER NOT NULL,
  PRIMARY KEY (organisation_id, location_id),
  FOREIGN KEY (organisation_id) REFERENCES organisations(id) ON DELETE CASCADE,
  FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS participant_locations (
  participant_id INTEGER NOT NULL,
  location_id INTEGER NOT NULL,
  PRIMARY KEY (participant_id, location_id),
  FOREIGN KEY (participant_id) REFERENCES participants(id) ON DELETE CASCADE,
  FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE
);

-- ---------------------------------------------------------------------------
-- 3. Operational Tables (Users, Assignees, Comments, Revisions, Presence)
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS users (
  clerk_user_id TEXT PRIMARY KEY,
  email TEXT UNIQUE,
  display_name TEXT,
  avatar_url TEXT,
  permissions_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(permissions_json)),
  legacy_nocodb_user_id TEXT,
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS case_assignees (
  case_id INTEGER NOT NULL,
  clerk_user_id TEXT NOT NULL,
  PRIMARY KEY (case_id, clerk_user_id),
  FOREIGN KEY (case_id) REFERENCES cases(id) ON DELETE CASCADE,
  FOREIGN KEY (clerk_user_id) REFERENCES users(clerk_user_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS case_comments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  case_id INTEGER NOT NULL,
  author_clerk_id TEXT,
  author_name TEXT NOT NULL,
  author_email TEXT,
  comment TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT,
  FOREIGN KEY (case_id) REFERENCES cases(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS case_revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  case_id INTEGER NOT NULL,
  case_version INTEGER,
  actor_clerk_id TEXT,
  actor_name TEXT NOT NULL,
  actor_email TEXT,
  actor_type TEXT NOT NULL DEFAULT 'staff',
  action TEXT NOT NULL DEFAULT 'DATA_UPDATE',
  changes_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(changes_json)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (case_id) REFERENCES cases(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS case_presence (
  case_id INTEGER NOT NULL,
  session_id TEXT NOT NULL,
  actor_clerk_id TEXT,
  display_name TEXT NOT NULL,
  email TEXT,
  active_stage TEXT,
  last_seen_at TEXT NOT NULL,
  PRIMARY KEY (case_id, session_id),
  FOREIGN KEY (case_id) REFERENCES cases(id) ON DELETE CASCADE
);
