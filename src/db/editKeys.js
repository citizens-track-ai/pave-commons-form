/**
 * D1 Repository: Case Edit Key Audit Log & Key Rotation (Issue #2)
 *
 * Security invariant: never store or expose plaintext edit keys in
 * `case_edit_key_events` or `case_revisions` — record only the 4-character
 * trailing fingerprint (displayed in UI as `••••xxxx`).
 */

import { insertRevisionStatement } from "./activity.js";
import { generateSecureKey, sanitizeString } from "../utils/sanitize.js";

export const VALID_EDIT_KEY_EVENTS = new Set([
  "viewed",
  "saved",
  "regenerated",
  "signed_off",
]);

export function getEditKeyFingerprint(editKey) {
  const trimmed = String(editKey ?? "").trim();
  if (trimmed.length < 4) return null;
  return trimmed.slice(-4);
}

export async function recordEditKeyEvent(
  db,
  {
    caseId,
    eventType,
    editKey = null,
    keyFingerprint = null,
    actorClerkId = null,
    actorName = null,
  }
) {
  const numId = Number(caseId);
  if (!Number.isInteger(numId) || numId <= 0) {
    return { error: "Valid caseId is required.", status: 400 };
  }
  if (!VALID_EDIT_KEY_EVENTS.has(eventType)) {
    return { error: `Invalid edit key event type: ${eventType}`, status: 400 };
  }

  const fp = keyFingerprint
    ? sanitizeString(keyFingerprint, 12)
    : getEditKeyFingerprint(editKey);
  const now = new Date().toISOString();

  await db
    .prepare(
      `INSERT INTO case_edit_key_events (
         case_id, event_type, key_fingerprint, actor_clerk_id, actor_name, created_at
       ) VALUES (?, ?, ?, ?, ?, ?)`
    )
    .bind(
      numId,
      eventType,
      fp || null,
      actorClerkId || null,
      actorName ? sanitizeString(actorName, 200) : null,
      now
    )
    .run();

  return { recorded: true, keyFingerprint: fp || null };
}

export async function listEditKeyEvents(db, caseId, limit = 100) {
  const numId = Number(caseId);
  if (!Number.isInteger(numId) || numId <= 0) return [];

  const safeLimit = Math.max(1, Math.min(200, Number(limit) || 100));
  const res = await db
    .prepare(
      `SELECT id, case_id, event_type, key_fingerprint, actor_clerk_id, actor_name, created_at
       FROM case_edit_key_events
       WHERE case_id = ?
       ORDER BY created_at DESC, id DESC
       LIMIT ?`
    )
    .bind(numId, safeLimit)
    .all();

  return (res.results || []).map((row) => ({
    id: row.id,
    caseId: row.case_id,
    eventType: row.event_type,
    keyFingerprint: row.key_fingerprint || null,
    actorClerkId: row.actor_clerk_id || null,
    actorName: row.actor_name || null,
    createdAt: row.created_at,
  }));
}

export async function regenerateCaseEditKey(db, { caseId, staff, publicFormOrigin }) {
  const numId = Number(caseId);
  if (!Number.isInteger(numId) || numId <= 0) {
    return { error: "Valid caseId is required.", status: 400 };
  }

  const existing = await db
    .prepare("SELECT id, version, edit_key FROM cases WHERE id = ?")
    .bind(numId)
    .first();
  if (!existing) {
    return { error: "Case not found.", status: 404 };
  }

  const oldKey = String(existing.edit_key || "").trim();
  let newEditKey = generateSecureKey(16);
  if (newEditKey === oldKey) {
    newEditKey = generateSecureKey(16);
  }

  const oldFingerprint = getEditKeyFingerprint(oldKey);
  const newFingerprint = getEditKeyFingerprint(newEditKey);
  const nextVersion = Number(existing.version || 1) + 1;
  const now = new Date().toISOString();
  const actorClerkId = staff?.user?.id || null;
  const actorEmail = staff?.user?.email || null;
  const actorName = sanitizeString(
    staff?.user?.displayName || staff?.user?.email || "Staff User",
    200
  );

  await db.batch([
    db
      .prepare(
        `UPDATE cases
         SET edit_key = ?,
             version = ?,
             updated_at = ?,
             updated_by_clerk_id = ?,
             updated_by_name = ?
         WHERE id = ?`
      )
      .bind(newEditKey, nextVersion, now, actorClerkId, actorName, numId),
    db
      .prepare(
        `INSERT INTO case_edit_key_events (
           case_id, event_type, key_fingerprint, actor_clerk_id, actor_name, created_at
         ) VALUES (?, 'regenerated', ?, ?, ?, ?)`
      )
      .bind(numId, newFingerprint, actorClerkId, actorName, now),
    insertRevisionStatement(db, {
      caseId: numId,
      caseVersion: nextVersion,
      actorClerkId,
      actorName,
      actorEmail,
      actorType: "staff",
      action: "EDIT_KEY_REGENERATED",
      changes: [
        {
          field: "EditKey",
          dbColumn: "edit_key",
          clientKey: "editKey",
          oldValue: oldFingerprint ? `••••${oldFingerprint}` : null,
          newValue: `••••${newFingerprint}`,
          description: `Regenerated submitter edit link (key ••••${newFingerprint})`,
        },
      ],
    }),
  ]);

  const editKeyEvents = await listEditKeyEvents(db, numId);
  const origin = String(publicFormOrigin || "").replace(/\/+$/, "");
  const editUrl = `${origin}/?id=${numId}&editKey=${encodeURIComponent(newEditKey)}`;

  return {
    success: true,
    caseId: numId,
    version: nextVersion,
    editKey: newEditKey,
    keyFingerprint: newFingerprint,
    editUrl,
    editKeyEvents,
  };
}
