/**
 * D1 Repository: Soft Presence ("Currently Editing" heartbeat)
 *
 * Prunes entries older than 90 seconds on every heartbeat and returns all
 * other active staff sessions currently viewing/editing the same case.
 */

import { sanitizeString } from "../utils/sanitize.js";

const PRESENCE_TTL_MS = 90 * 1000;

export async function heartbeatPresence(db, { caseId, sessionId, staff, activeStage }) {
  const cid = Number(caseId);
  const sid = sanitizeString(sessionId, 100);
  if (!cid || isNaN(cid) || !sid) {
    return { error: "Valid caseId and sessionId are required.", status: 400 };
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const cutoffIso = new Date(nowMs - PRESENCE_TTL_MS).toISOString();

  await db.batch([
    db
      .prepare("DELETE FROM case_presence WHERE case_id = ? AND last_seen_at < ?")
      .bind(cid, cutoffIso),
    db
      .prepare(
        `INSERT INTO case_presence (case_id, session_id, actor_clerk_id, display_name, email, active_stage, last_seen_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(case_id, session_id) DO UPDATE SET
           actor_clerk_id = excluded.actor_clerk_id,
           display_name = excluded.display_name,
           email = excluded.email,
           active_stage = excluded.active_stage,
           last_seen_at = excluded.last_seen_at`
      )
      .bind(
        cid,
        sid,
        staff?.user?.id || null,
        sanitizeString(staff?.user?.displayName || staff?.user?.email || "Staff User", 200),
        staff?.user?.email || null,
        sanitizeString(activeStage || "", 40) || null,
        nowIso
      ),
  ]);

  const res = await db
    .prepare(
      `SELECT session_id, actor_clerk_id, display_name, email, active_stage, last_seen_at
       FROM case_presence
       WHERE case_id = ? AND session_id != ? AND last_seen_at >= ?
       ORDER BY last_seen_at DESC`
    )
    .bind(cid, sid, cutoffIso)
    .all();

  const activeEditors = (res.results || []).map((row) => ({
    sessionId: row.session_id,
    userId: row.actor_clerk_id || null,
    displayName: row.display_name,
    email: row.email || "",
    activeStage: row.active_stage || null,
    lastSeenAt: row.last_seen_at,
  }));

  return { activeEditors, serverTime: nowIso };
}

export async function clearPresence(db, { caseId, sessionId }) {
  const cid = Number(caseId);
  const sid = sanitizeString(sessionId, 100);
  if (!cid || isNaN(cid) || !sid) return { ok: true };

  await db
    .prepare("DELETE FROM case_presence WHERE case_id = ? AND session_id = ?")
    .bind(cid, sid)
    .run();
  return { ok: true };
}
