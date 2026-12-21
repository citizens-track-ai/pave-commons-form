/**
 * D1 Repository: Case Comments & Revision History
 */

import { CASE_FIELDS_BY_DB_COLUMN } from "../schema/caseFields.js";
import { sanitizeString, parseJsonSafe } from "../utils/sanitize.js";

function normalizeValueForDiff(val) {
  if (val === undefined || val === null) return null;
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        return JSON.parse(trimmed);
      } catch {
        return trimmed;
      }
    }
    return trimmed;
  }
  return val;
}

/**
 * Build a structured diff array comparing existing DB row values against new SQL mutation columns.
 * Masks `edit_key` so secrets never leak into revision history.
 */
export function buildRevisionChanges(existingRow, updatedColumns) {
  const changes = [];
  for (const [dbCol, newValRaw] of Object.entries(updatedColumns || {})) {
    const fieldDef = CASE_FIELDS_BY_DB_COLUMN.get(dbCol);
    const oldVal = existingRow ? normalizeValueForDiff(existingRow[dbCol]) : null;
    const newVal = normalizeValueForDiff(newValRaw);

    if (JSON.stringify(oldVal) === JSON.stringify(newVal)) {
      continue;
    }

    if (dbCol === "edit_key") {
      changes.push({
        field: "EditKey",
        dbColumn: "edit_key",
        clientKey: "editKey",
        oldValue: oldVal ? "••••••••" : null,
        newValue: newVal ? "•••••••• (Updated)" : null,
      });
      continue;
    }

    changes.push({
      field: fieldDef?.label || fieldDef?.nocodbTitle || dbCol,
      dbColumn: dbCol,
      clientKey: fieldDef?.clientKey || dbCol,
      oldValue: oldVal,
      newValue: newVal,
    });
  }
  return changes;
}

/**
 * Build a D1 prepared statement to insert a revision row inside a `db.batch()`.
 */
export function insertRevisionStatement(
  db,
  { caseId, caseVersion, actorClerkId, actorName, actorEmail, actorType, action, changes }
) {
  const now = new Date().toISOString();
  return db
    .prepare(
      `INSERT INTO case_revisions (case_id, case_version, actor_clerk_id, actor_name, actor_email, actor_type, action, changes_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(
      Number(caseId),
      caseVersion !== undefined && caseVersion !== null ? Number(caseVersion) : null,
      actorClerkId || null,
      sanitizeString(actorName || "System", 200),
      actorEmail || null,
      sanitizeString(actorType || "staff", 40),
      sanitizeString(action || "DATA_UPDATE", 40),
      JSON.stringify(Array.isArray(changes) ? changes : []),
      now
    );
}

/**
 * Fetch comments and revision history formatted identically to the existing frontend drawer.
 */
export async function getCommentsAndRevisions(db, caseId) {
  const [commentsRes, revisionsRes] = await Promise.all([
    db
      .prepare(
        `SELECT id, author_clerk_id, author_name, author_email, comment, created_at, updated_at
         FROM case_comments
         WHERE case_id = ?
         ORDER BY created_at DESC
         LIMIT 200`
      )
      .bind(Number(caseId))
      .all(),
    db
      .prepare(
        `SELECT id, case_version, actor_clerk_id, actor_name, actor_email, actor_type, action, changes_json, created_at
         FROM case_revisions
         WHERE case_id = ?
         ORDER BY created_at DESC, id DESC
         LIMIT 200`
      )
      .bind(Number(caseId))
      .all(),
  ]);

  const comments = (commentsRes.results || []).map((row) => ({
    id: row.id,
    comment: row.comment,
    user: row.author_name || row.author_email || "Staff User",
    userId: row.author_clerk_id || null,
    resolved: false,
    createdAt: row.created_at,
    updatedAt: row.updated_at || null,
  }));

  const revisions = [];
  for (const row of revisionsRes.results || []) {
    const changes = parseJsonSafe(row.changes_json, []);
    if (row.action === "DATA_INSERT" || changes.length === 0) {
      revisions.push({
        id: row.id,
        caseVersion: row.case_version,
        opType: row.action,
        user: row.actor_name || row.actor_email || "System",
        field: null,
        oldValue: null,
        newValue: null,
        description:
          row.action === "DATA_INSERT"
            ? changes[0]?.description || "Record created"
            : changes[0]?.description || "Record updated",
        createdAt: row.created_at,
      });
    } else {
      for (const ch of changes) {
        revisions.push({
          id: `${row.id}-${ch.dbColumn || ch.field || "change"}`,
          caseVersion: row.case_version,
          opType: row.action,
          user: row.actor_name || row.actor_email || "System",
          field: ch.field || ch.dbColumn || null,
          oldValue: ch.oldValue !== undefined ? ch.oldValue : null,
          newValue: ch.newValue !== undefined ? ch.newValue : null,
          description: ch.description || null,
          createdAt: row.created_at,
        });
      }
    }
  }

  return { comments, revisions, permissionWarning: null };
}

export async function addCaseComment(db, { caseId, staff, comment }) {
  const cleanComment = sanitizeString(comment, 5000);
  if (!cleanComment) {
    return { error: "Comment text cannot be empty.", status: 400 };
  }

  const caseExists = await db
    .prepare("SELECT id FROM cases WHERE id = ?")
    .bind(Number(caseId))
    .first();
  if (!caseExists) {
    return { error: "Case not found.", status: 404 };
  }

  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO case_comments (case_id, author_clerk_id, author_name, author_email, comment, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .bind(
      Number(caseId),
      staff?.user?.id || null,
      sanitizeString(staff?.user?.displayName || staff?.user?.email || "Staff User", 200),
      staff?.user?.email || null,
      cleanComment,
      now
    )
    .run();

  return await getCommentsAndRevisions(db, caseId);
}
