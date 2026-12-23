/**
 * D1 Repository: Case Review Dates / Timed Follow-Up Tasks (Issue #5)
 */

import { sanitizeString } from "../utils/sanitize.js";

export const TASK_STATUSES = ["open", "done", "cancelled"];
const TASK_STATUS_SET = new Set(TASK_STATUSES);

export const TASK_PRESETS = [
  "Check for evaluation report",
  "Follow up with contributor",
  "Look for additional data",
  "Review for publication",
  "Check project progress",
];

function getUtcDateString(offsetDays = 0) {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  if (offsetDays !== 0) {
    d.setUTCDate(d.getUTCDate() + offsetDays);
  }
  return d.toISOString().slice(0, 10);
}

/**
 * Validate optional ISO date string `YYYY-MM-DD` (rejects impossible calendar dates).
 */
export function normalizeDueDate(rawValue) {
  if (rawValue === null || rawValue === undefined) return { value: null };
  const trimmed = String(rawValue).trim();
  if (!trimmed) return { value: null };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return { error: "Due date must be in YYYY-MM-DD format." };
  }
  const [y, m, d] = trimmed.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() + 1 !== m ||
    dt.getUTCDate() !== d
  ) {
    return { error: `Invalid calendar date: ${trimmed}.` };
  }
  return { value: trimmed };
}

function formatTaskRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    caseId: Number(row.case_id),
    caseTitle: row.case_title || `Case #${row.case_id}`,
    caseWorkflowStatus: row.case_workflow_status || "Nomination",
    title: row.title || "",
    notes: row.notes || "",
    dueDate: row.due_date || null,
    assignedClerkUserId: row.assigned_clerk_user_id || null,
    assignedUserName: row.assigned_display_name || row.assigned_email || null,
    assignedUserEmail: row.assigned_email || null,
    assignedUserAvatar: row.assigned_avatar_url || null,
    status: row.status || "open",
    createdByClerkId: row.created_by_clerk_id || null,
    createdByName: row.created_by_name || null,
    completedAt: row.completed_at || null,
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null,
  };
}

async function getHydratedTaskById(db, taskId) {
  const row = await db
    .prepare(
      `SELECT t.*,
              c.project_title AS case_title,
              c.workflow_status AS case_workflow_status,
              u.display_name AS assigned_display_name,
              u.email AS assigned_email,
              u.avatar_url AS assigned_avatar_url
       FROM case_tasks t
       JOIN cases c ON c.id = t.case_id
       LEFT JOIN users u ON u.clerk_user_id = t.assigned_clerk_user_id
       WHERE t.id = ?`
    )
    .bind(Number(taskId))
    .first();
  return formatTaskRow(row);
}

/**
 * List tasks (all or filtered by caseId / status) with summary counts relative to UTC today.
 */
export async function listTasks(db, { caseId = null, status = "all" } = {}) {
  const conditions = [];
  const params = [];

  if (caseId !== null && caseId !== undefined && caseId !== "") {
    const cid = Number(caseId);
    if (!cid || isNaN(cid)) {
      return { error: "Valid caseId is required.", status: 400 };
    }
    conditions.push("t.case_id = ?");
    params.push(cid);
  }

  const normalizedStatus = String(status || "all").trim().toLowerCase();
  if (normalizedStatus !== "all") {
    if (!TASK_STATUS_SET.has(normalizedStatus)) {
      return { error: `Invalid status filter '${status}'.`, status: 400 };
    }
    conditions.push("t.status = ?");
    params.push(normalizedStatus);
  }

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const query = `
    SELECT t.*,
           c.project_title AS case_title,
           c.workflow_status AS case_workflow_status,
           u.display_name AS assigned_display_name,
           u.email AS assigned_email,
           u.avatar_url AS assigned_avatar_url
    FROM case_tasks t
    JOIN cases c ON c.id = t.case_id
    LEFT JOIN users u ON u.clerk_user_id = t.assigned_clerk_user_id
    ${whereSql}
    ORDER BY
      CASE t.status WHEN 'open' THEN 0 WHEN 'done' THEN 1 ELSE 2 END ASC,
      CASE WHEN t.due_date IS NULL THEN 1 ELSE 0 END ASC,
      t.due_date ASC,
      t.id DESC
  `;

  const stmt = params.length > 0 ? db.prepare(query).bind(...params) : db.prepare(query);
  const res = await stmt.all();
  const list = (res.results || []).map(formatTaskRow);

  // Compute global counts (or case-scoped counts if caseId is specified)
  const countConditions = [];
  const countParams = [];
  if (caseId !== null && caseId !== undefined && caseId !== "") {
    countConditions.push("case_id = ?");
    countParams.push(Number(caseId));
  }
  const countWhere = countConditions.length > 0 ? `WHERE ${countConditions.join(" AND ")}` : "";
  const today = getUtcDateString(0);
  const weekEnd = getUtcDateString(7);

  const countQuery = `
    SELECT
      COUNT(*) AS total_cnt,
      SUM(CASE WHEN status = 'open' THEN 1 ELSE 0 END) AS open_cnt,
      SUM(CASE WHEN status = 'open' AND due_date IS NOT NULL AND due_date < ? THEN 1 ELSE 0 END) AS overdue_cnt,
      SUM(CASE WHEN status = 'open' AND due_date IS NOT NULL AND due_date >= ? AND due_date <= ? THEN 1 ELSE 0 END) AS due_soon_cnt,
      SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END) AS done_cnt,
      SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled_cnt
    FROM case_tasks
    ${countWhere}
  `;
  const countRow = await db
    .prepare(countQuery)
    .bind(today, today, weekEnd, ...countParams)
    .first();

  return {
    list,
    counts: {
      total: Number(countRow?.total_cnt || 0),
      open: Number(countRow?.open_cnt || 0),
      overdue: Number(countRow?.overdue_cnt || 0),
      dueSoon: Number(countRow?.due_soon_cnt || 0),
      done: Number(countRow?.done_cnt || 0),
      cancelled: Number(countRow?.cancelled_cnt || 0),
    },
    presets: TASK_PRESETS,
    today,
  };
}

export async function createTask(db, body, staffUser) {
  const caseId = Number(body?.caseId);
  if (!caseId || isNaN(caseId)) {
    return { error: "Valid caseId is required.", status: 400 };
  }

  const title = sanitizeString(body?.title, 250);
  if (!title) {
    return { error: "Task title is required.", status: 400 };
  }

  const notes = sanitizeString(body?.notes, 2000) || null;
  const dueParsed = normalizeDueDate(body?.dueDate);
  if (dueParsed.error) {
    return { error: dueParsed.error, status: 400 };
  }

  const caseRow = await db.prepare("SELECT id FROM cases WHERE id = ?").bind(caseId).first();
  if (!caseRow) {
    return { error: `Case #${caseId} not found.`, status: 404 };
  }

  let assignedUserId = null;
  if (body?.assignedClerkUserId) {
    const rawUid = sanitizeString(body.assignedClerkUserId, 120);
    if (rawUid) {
      const userRow = await db
        .prepare("SELECT clerk_user_id FROM users WHERE clerk_user_id = ?")
        .bind(rawUid)
        .first();
      if (!userRow) {
        return { error: "Assigned user not found in directory.", status: 400 };
      }
      assignedUserId = userRow.clerk_user_id;
    }
  }

  const now = new Date().toISOString();
  const createdById = staffUser?.id || null;
  const createdByName = staffUser?.displayName || staffUser?.email || "Staff";

  const ins = await db
    .prepare(
      `INSERT INTO case_tasks (
         case_id, title, notes, due_date, assigned_clerk_user_id,
         status, created_by_clerk_id, created_by_name, completed_at, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, 'open', ?, ?, NULL, ?, ?)`
    )
    .bind(
      caseId,
      title,
      notes,
      dueParsed.value,
      assignedUserId,
      createdById,
      createdByName,
      now,
      now
    )
    .run();

  const newId = Number(ins?.meta?.last_row_id);
  const task = await getHydratedTaskById(db, newId);
  return { task };
}

export async function updateTask(db, body) {
  const taskId = Number(body?.id);
  if (!taskId || isNaN(taskId)) {
    return { error: "Valid task ID is required.", status: 400 };
  }

  const existing = await db.prepare("SELECT * FROM case_tasks WHERE id = ?").bind(taskId).first();
  if (!existing) {
    return { error: "Task not found.", status: 404 };
  }

  const setClauses = [];
  const params = [];
  const now = new Date().toISOString();

  if (body.title !== undefined) {
    const title = sanitizeString(body.title, 250);
    if (!title) {
      return { error: "Task title cannot be empty.", status: 400 };
    }
    setClauses.push("title = ?");
    params.push(title);
  }

  if (body.notes !== undefined) {
    setClauses.push("notes = ?");
    params.push(sanitizeString(body.notes, 2000) || null);
  }

  if (body.dueDate !== undefined) {
    const dueParsed = normalizeDueDate(body.dueDate);
    if (dueParsed.error) {
      return { error: dueParsed.error, status: 400 };
    }
    setClauses.push("due_date = ?");
    params.push(dueParsed.value);
  }

  if (body.assignedClerkUserId !== undefined) {
    const rawUid = sanitizeString(body.assignedClerkUserId || "", 120);
    if (!rawUid) {
      setClauses.push("assigned_clerk_user_id = ?");
      params.push(null);
    } else {
      const userRow = await db
        .prepare("SELECT clerk_user_id FROM users WHERE clerk_user_id = ?")
        .bind(rawUid)
        .first();
      if (!userRow) {
        return { error: "Assigned user not found in directory.", status: 400 };
      }
      setClauses.push("assigned_clerk_user_id = ?");
      params.push(userRow.clerk_user_id);
    }
  }

  if (body.status !== undefined) {
    const nextStatus = String(body.status || "").trim().toLowerCase();
    if (!TASK_STATUS_SET.has(nextStatus)) {
      return { error: `Invalid task status '${body.status}'.`, status: 400 };
    }
    setClauses.push("status = ?");
    params.push(nextStatus);

    if (nextStatus === "done" && existing.status !== "done") {
      setClauses.push("completed_at = ?");
      params.push(now);
    } else if (nextStatus === "open") {
      setClauses.push("completed_at = ?");
      params.push(null);
    }
  }

  if (setClauses.length === 0) {
    return { task: await getHydratedTaskById(db, taskId) };
  }

  setClauses.push("updated_at = ?");
  params.push(now);
  params.push(taskId);

  await db
    .prepare(`UPDATE case_tasks SET ${setClauses.join(", ")} WHERE id = ?`)
    .bind(...params)
    .run();

  return { task: await getHydratedTaskById(db, taskId) };
}

export async function deleteTask(db, rawId) {
  const taskId = Number(rawId);
  if (!taskId || isNaN(taskId)) {
    return { error: "Valid task ID is required.", status: 400 };
  }

  const delRes = await db.prepare("DELETE FROM case_tasks WHERE id = ?").bind(taskId).run();
  if (!delRes?.meta?.changes) {
    return { error: "Task not found.", status: 404 };
  }
  return { deleted: true, id: taskId };
}
