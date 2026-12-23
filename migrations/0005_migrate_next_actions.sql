-- PAVE Case Book: Migrate Legacy `cases.next_action` Items to `case_tasks` (Issue #5)
--
-- Migration rules:
--   - Skip cases with workflow_status IN ('Rejected', 'Duplicate').
--   - Skip table # < 8 items and dropped 'PAIRS Case to Invite or Write Up'.
--   - Migrate ONLY:
--       'Peer-review' / 'Peer review' -> 'Peer review'
--       'Completed: Ready to publish' -> 'Completed: Ready to publish'
--       'Low priority: Come back to'  -> 'Low priority: Come back to'
--   - Store note 'Imported from old follow-up system'.
--   - Assign to the case's first linked assignee (if any).
--   - Clear cases.next_action to '[]' after migration.

PRAGMA foreign_keys = ON;

INSERT INTO case_tasks (
  case_id,
  title,
  notes,
  due_date,
  assigned_clerk_user_id,
  status,
  created_by_clerk_id,
  created_by_name,
  completed_at,
  created_at,
  updated_at
)
SELECT
  c.id,
  CASE TRIM(j.value)
    WHEN 'Peer-review' THEN 'Peer review'
    WHEN 'Peer review' THEN 'Peer review'
    WHEN 'Completed: Ready to publish' THEN 'Completed: Ready to publish'
    WHEN 'Low priority: Come back to' THEN 'Low priority: Come back to'
  END AS mapped_title,
  'Imported from old follow-up system' AS notes,
  NULL AS due_date,
  (
    SELECT ca.clerk_user_id
    FROM case_assignees ca
    WHERE ca.case_id = c.id
    ORDER BY ca.clerk_user_id ASC
    LIMIT 1
  ) AS assigned_clerk_user_id,
  'open' AS status,
  NULL AS created_by_clerk_id,
  'Legacy Migration' AS created_by_name,
  NULL AS completed_at,
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now') AS created_at,
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now') AS updated_at
FROM cases c, json_each(c.next_action) j
WHERE json_valid(c.next_action)
  AND c.workflow_status NOT IN ('Rejected', 'Duplicate')
  AND TRIM(j.value) IN (
    'Peer-review',
    'Peer review',
    'Completed: Ready to publish',
    'Low priority: Come back to'
  )
  AND NOT EXISTS (
    SELECT 1
    FROM case_tasks t
    WHERE t.case_id = c.id
      AND t.title = CASE TRIM(j.value)
        WHEN 'Peer-review' THEN 'Peer review'
        WHEN 'Peer review' THEN 'Peer review'
        WHEN 'Completed: Ready to publish' THEN 'Completed: Ready to publish'
        WHEN 'Low priority: Come back to' THEN 'Low priority: Come back to'
      END
      AND t.notes = 'Imported from old follow-up system'
  );

UPDATE cases
SET next_action = '[]'
WHERE next_action IS NOT NULL AND next_action != '[]';
