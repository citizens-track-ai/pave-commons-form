-- PAVE Case Book: Covering Indexes & Full-Text Search (FTS5)

-- Core lookup & sorting indexes
CREATE INDEX IF NOT EXISTS idx_cases_edit_key ON cases(edit_key);
CREATE INDEX IF NOT EXISTS idx_cases_workflow_status ON cases(workflow_status);
CREATE INDEX IF NOT EXISTS idx_cases_updated_at ON cases(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_cases_created_at ON cases(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_cases_curation_decision ON cases(curation_decision);

-- Search indexes for organisations & locations
CREATE INDEX IF NOT EXISTS idx_organisations_name ON organisations(name COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_locations_name ON locations(name COLLATE NOCASE);

-- Join table covering indexes (both directions)
CREATE INDEX IF NOT EXISTS idx_case_orgs_case ON case_organisations(case_id, role);
CREATE INDEX IF NOT EXISTS idx_case_orgs_org ON case_organisations(organisation_id);
CREATE INDEX IF NOT EXISTS idx_case_locations_case ON case_locations(case_id);
CREATE INDEX IF NOT EXISTS idx_case_locations_loc ON case_locations(location_id);
CREATE INDEX IF NOT EXISTS idx_case_participants_case ON case_participants(case_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_case_participants_part ON case_participants(participant_id);
CREATE INDEX IF NOT EXISTS idx_case_resources_case ON case_resources(case_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_case_resources_res ON case_resources(resource_id);
CREATE INDEX IF NOT EXISTS idx_case_messages_case ON case_messages(case_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_case_messages_msg ON case_messages(message_id);
CREATE INDEX IF NOT EXISTS idx_org_locations_org ON organisation_locations(organisation_id);
CREATE INDEX IF NOT EXISTS idx_org_locations_loc ON organisation_locations(location_id);
CREATE INDEX IF NOT EXISTS idx_part_locations_part ON participant_locations(participant_id);
CREATE INDEX IF NOT EXISTS idx_part_locations_loc ON participant_locations(location_id);

-- Operational indexes
CREATE INDEX IF NOT EXISTS idx_users_email ON users(email COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_case_assignees_user ON case_assignees(clerk_user_id);
CREATE INDEX IF NOT EXISTS idx_case_comments_case_created ON case_comments(case_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_case_revisions_case_ver ON case_revisions(case_id, case_version DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_case_presence_case_seen ON case_presence(case_id, last_seen_at);

-- Full-Text Search (FTS5) external-content table for fast case search
CREATE VIRTUAL TABLE IF NOT EXISTS cases_fts USING fts5(
  project_title,
  subject_matter,
  project_description,
  headline_findings,
  content='cases',
  content_rowid='id',
  tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS cases_fts_ai AFTER INSERT ON cases BEGIN
  INSERT INTO cases_fts(rowid, project_title, subject_matter, project_description, headline_findings)
  VALUES (new.id, new.project_title, COALESCE(new.subject_matter, ''), COALESCE(new.project_description, ''), COALESCE(new.headline_findings, ''));
END;

CREATE TRIGGER IF NOT EXISTS cases_fts_ad AFTER DELETE ON cases BEGIN
  INSERT INTO cases_fts(cases_fts, rowid, project_title, subject_matter, project_description, headline_findings)
  VALUES ('delete', old.id, old.project_title, COALESCE(old.subject_matter, ''), COALESCE(old.project_description, ''), COALESCE(old.headline_findings, ''));
END;

CREATE TRIGGER IF NOT EXISTS cases_fts_au AFTER UPDATE OF project_title, subject_matter, project_description, headline_findings ON cases BEGIN
  INSERT INTO cases_fts(cases_fts, rowid, project_title, subject_matter, project_description, headline_findings)
  VALUES ('delete', old.id, old.project_title, COALESCE(old.subject_matter, ''), COALESCE(old.project_description, ''), COALESCE(old.headline_findings, ''));
  INSERT INTO cases_fts(rowid, project_title, subject_matter, project_description, headline_findings)
  VALUES (new.id, new.project_title, COALESCE(new.subject_matter, ''), COALESCE(new.project_description, ''), COALESCE(new.headline_findings, ''));
END;
