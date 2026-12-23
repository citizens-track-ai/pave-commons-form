/**
 * D1 Repository: Cases (Full Hydration, Kanban, Optimistic Locking & Atomic Saves)
 */

import {
  CASE_FIELDS,
  WORKFLOW_STATUS_OPTIONS,
  CURATION_DECISION_OPTIONS,
  PERMISSION_TIERS,
} from "../schema/caseFields.js";
import {
  prepareCaseMutation,
  serializeRecordForClient,
  canReadField,
  canUpdateField,
  canSetOption,
  detectOverlappingEdits,
} from "../schema/policyEngine.js";
import {
  MAX_PARTICIPANTS,
  MAX_RESOURCES,
  MAX_PHOTOS,
  MAX_RESOURCE_ATTACHMENTS,
  MAX_ORGS_PER_FIELD,
  MAX_LOCATIONS_PER_PARTICIPANT,
  MAX_MESSAGES,
  sanitizeString,
  sanitizeStringArray,
  sanitizeAllowedOption,
  clampNumber,
  clampArray,
  isValidEmail,
  isValidHttpUrl,
  generateSecureKey,
  normalizeAttachmentsForStorage,
  parseJsonSafe,
} from "../utils/sanitize.js";
import { formatLocationRow, resolveLocations, getLocationsByIds } from "./locations.js";
import { getOrganisationsByIds, resolveOrganisations } from "./organisations.js";
import { buildRevisionChanges, insertRevisionStatement } from "./activity.js";

const STATUS_PRIORITY = {
  nomination: 1,
  submission: 2,
  draft: 3,
  "under review": 4,
  completed: 5,
  rejected: 6,
  duplicate: 7,
};

const ACTIVE_STATUSES = ["Nomination", "Submission", "Draft", "Under Review"];
const REMAINING_STATUSES = ["Completed", "Rejected", "Duplicate"];

export async function getCaseRawById(db, caseId) {
  const id = Number(caseId);
  if (!id || isNaN(id)) return null;
  return await db.prepare("SELECT * FROM cases WHERE id = ?").bind(id).first();
}

export async function getCaseRawByEditKey(db, editKey, caseId = null) {
  const cleanKey = sanitizeString(editKey, 60);
  if (!cleanKey) return null;
  if (caseId && !isNaN(Number(caseId))) {
    return await db
      .prepare("SELECT * FROM cases WHERE id = ? AND edit_key = ?")
      .bind(Number(caseId), cleanKey)
      .first();
  }
  return await db
    .prepare("SELECT * FROM cases WHERE edit_key = ?")
    .bind(cleanKey)
    .first();
}

/**
 * Hydrate all linked entities (organisations, locations, participants, resources,
 * messages, assignees) for a single case ID.
 */
export async function hydrateCaseRelations(db, caseId) {
  const cid = Number(caseId);

  const [orgLinksRes, geoRes, partsRes, resRes, msgRes, assigneesRes] = await Promise.all([
    db
      .prepare("SELECT organisation_id, role FROM case_organisations WHERE case_id = ?")
      .bind(cid)
      .all(),
    db
      .prepare(
        `SELECT l.id, l.name, l.latitude, l.longitude, l.country_code
         FROM case_locations cl
         JOIN locations l ON l.id = cl.location_id
         WHERE cl.case_id = ?
         ORDER BY l.name COLLATE NOCASE ASC`
      )
      .bind(cid)
      .all(),
    db
      .prepare(
        `SELECT p.*, cp.sort_order
         FROM case_participants cp
         JOIN participants p ON p.id = cp.participant_id
         WHERE cp.case_id = ?
         ORDER BY cp.sort_order ASC, p.id ASC`
      )
      .bind(cid)
      .all(),
    db
      .prepare(
        `SELECT r.*, cr.sort_order
         FROM case_resources cr
         JOIN resources r ON r.id = cr.resource_id
         WHERE cr.case_id = ?
         ORDER BY cr.sort_order ASC, r.id ASC`
      )
      .bind(cid)
      .all(),
    db
      .prepare(
        `SELECT m.*, cm.sort_order
         FROM case_messages cm
         JOIN messages m ON m.id = cm.message_id
         WHERE cm.case_id = ?
         ORDER BY cm.sort_order ASC, m.id ASC`
      )
      .bind(cid)
      .all(),
    db
      .prepare(
        `SELECT u.clerk_user_id, u.email, u.display_name, u.avatar_url
         FROM case_assignees ca
         JOIN users u ON u.clerk_user_id = ca.clerk_user_id
         WHERE ca.case_id = ?`
      )
      .bind(cid)
      .all(),
  ]);

  // Organisations grouped by role
  const orgLinks = orgLinksRes.results || [];
  const allOrgIds = orgLinks.map((l) => Number(l.organisation_id));
  const orgMap = await getOrganisationsByIds(db, allOrgIds);

  const leadOrganisations = [];
  const fundingOrganisations = [];
  const involvedOrganisations = [];
  for (const link of orgLinks) {
    const org = orgMap.get(Number(link.organisation_id));
    if (!org) continue;
    if (link.role === "lead") leadOrganisations.push(org);
    else if (link.role === "funding") fundingOrganisations.push(org);
    else if (link.role === "involved") involvedOrganisations.push(org);
  }

  // Geographic scope
  const geographicScope = (geoRes.results || []).map(formatLocationRow).filter(Boolean);

  // Participants + their linked locations
  const partRows = partsRes.results || [];
  const partLocMap = new Map();
  if (partRows.length > 0) {
    const partIds = partRows.map((p) => Number(p.id));
    const placeholders = partIds.map(() => "?").join(",");
    const pLocRes = await db
      .prepare(
        `SELECT pl.participant_id, l.id, l.name, l.latitude, l.longitude, l.country_code
         FROM participant_locations pl
         JOIN locations l ON l.id = pl.location_id
         WHERE pl.participant_id IN (${placeholders})
         ORDER BY l.name COLLATE NOCASE ASC`
      )
      .bind(...partIds)
      .all();
    for (const row of pLocRes.results || []) {
      const pid = Number(row.participant_id);
      if (!partLocMap.has(pid)) partLocMap.set(pid, []);
      partLocMap.get(pid).push(formatLocationRow(row));
    }
  }

  const participants = partRows.map((p) => ({
    id: Number(p.id),
    groupDescription: p.group_description || "",
    participantCount: p.participant_count !== null && p.participant_count !== undefined ? Number(p.participant_count) : null,
    engagementHours: p.engagement_hours !== null && p.engagement_hours !== undefined ? Number(p.engagement_hours) : null,
    engagementLocations: parseJsonSafe(p.engagement_locations, []),
    recruitmentMethod: p.recruitment_method || "",
    recruitmentDescription: p.recruitment_description || "",
    targetPopulation: p.target_population || "",
    geographicOrigin: p.geographic_origin || "",
    engagementMethods: parseJsonSafe(p.engagement_methods, []),
    learningFacilitationOptions: parseJsonSafe(p.learning_facilitation_options, []),
    notes: p.additional_notes || "",
    locations: partLocMap.get(Number(p.id)) || [],
  }));

  // Resources
  const resources = (resRes.results || []).map((r) => ({
    id: Number(r.id),
    title: r.title || "",
    url: r.url || "",
    resourceType: r.resource_type || "Other",
    description: r.short_description || "",
    license: r.license || "",
    featuredResource: Boolean(r.featured_resource),
    videoNotes: r.video_notes || "",
    startAt: r.start_at || "",
    attachments: parseJsonSafe(r.attachments, []),
  }));

  // Messages
  const typeCounters = {};
  const messages = (msgRes.results || []).map((m) => {
    const type = m.type || "Recommendation";
    typeCounters[type] = (typeCounters[type] || 0) + 1;
    return {
      id: Number(m.id),
      title: m.title || `${type} ${typeCounters[type]}`,
      text: m.message || "",
      type,
      additionalCreditLine: m.additional_credit_line || "",
      featuredThemes: parseJsonSafe(m.featured_themes, []),
    };
  });

  // Assignees
  const assignedTo = (assigneesRes.results || []).map((u) => ({
    id: u.clerk_user_id,
    email: u.email || "",
    displayName: u.display_name || u.email || u.clerk_user_id,
    avatarUrl: u.avatar_url || null,
  }));

  return {
    leadOrganisations,
    fundingOrganisations,
    involvedOrganisations,
    geographicScope,
    participants,
    resources,
    messages,
    assignedTo,
  };
}

/**
 * Serialize a hydrated case record for the requesting actorTier.
 */
export function serializeFullCase(caseRow, relations, actorTier) {
  const base = serializeRecordForClient(caseRow, actorTier);
  const isStaff = actorTier === PERMISSION_TIERS.STAFF || actorTier === PERMISSION_TIERS.SENIOR_STAFF;
  return {
    ...base,
    id: Number(caseRow.id),
    version: Number(caseRow.version || 1),
    updatedAt: caseRow.updated_at || null,
    createdAt: caseRow.created_at || null,
    updatedByName: isStaff ? caseRow.updated_by_name || null : undefined,
    assignedTo: isStaff ? relations.assignedTo : undefined,
    leadOrganisations: relations.leadOrganisations,
    fundingOrganisations: relations.fundingOrganisations,
    involvedOrganisations: relations.involvedOrganisations,
    geographicScope: relations.geographicScope,
    participants: relations.participants,
    resources: relations.resources,
    messages: relations.messages,
  };
}

/**
 * List cases for the Staff Kanban board with optional scope & FTS5 search.
 */
export async function listKanbanCases(db, { scope = "all", search = "" } = {}) {
  const countRow = await db.prepare("SELECT COUNT(*) as total FROM cases").first();
  const totalCount = Number(countRow?.total || 0);

  const conditions = [];
  const params = [];

  if (scope === "active") {
    conditions.push(`c.workflow_status IN (${ACTIVE_STATUSES.map(() => "?").join(",")})`);
    params.push(...ACTIVE_STATUSES);
  } else if (scope === "remaining" || scope === "archived") {
    conditions.push(`c.workflow_status IN (${REMAINING_STATUSES.map(() => "?").join(",")})`);
    params.push(...REMAINING_STATUSES);
  }

  let sql;
  const cleanSearch = sanitizeString(search, 120);
  if (cleanSearch) {
    // Convert plain words into prefix FTS5 query
    const ftsTokens = cleanSearch
      .replace(/[^\p{L}\p{N}\s-]/gu, " ")
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map((t) => `"${t}"*`);

    if (ftsTokens.length > 0) {
      conditions.push("c.id IN (SELECT rowid FROM cases_fts WHERE cases_fts MATCH ?)");
      params.push(ftsTokens.join(" "));
    }
  }

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  sql = `
    SELECT c.id, c.project_title, c.workflow_status, c.curation_decision,
           c.project_status, c.start_year, c.end_year,
           c.submitter_name, c.outreach_email, c.next_action,
           c.created_at, c.updated_at, c.updated_by_name, c.version, c.edit_key
    FROM cases c
    ${whereSql}
    ORDER BY c.updated_at DESC
    LIMIT 2500
  `;

  const casesRes = await db.prepare(sql).bind(...params).all();
  const caseRows = casesRes.results || [];

  // Batch hydrate assignees, lead organisations, and linked counts in parallel
  // using parameterless queries to stay clear of D1's bind-parameter limit.
  const assigneeMap = new Map();
  const leadOrgMap = new Map();
  const partCountMap = new Map();
  const resCountMap = new Map();
  const msgCountMap = new Map();
  const commentCountMap = new Map();
  const taskSummaryMap = new Map();

  if (caseRows.length > 0) {
    const [
      allAssignRes,
      leadOrgRes,
      partCountRes,
      resCountRes,
      msgCountRes,
      commentCountRes,
      taskAggRes,
    ] = await Promise.all([
      db
        .prepare(
          `SELECT ca.case_id, u.clerk_user_id, u.email, u.display_name, u.avatar_url
           FROM case_assignees ca
           JOIN users u ON u.clerk_user_id = ca.clerk_user_id`
        )
        .all(),
      db
        .prepare(
          `SELECT co.case_id, o.name
           FROM case_organisations co
           JOIN organisations o ON o.id = co.organisation_id
           WHERE co.role = 'lead'
           ORDER BY o.name COLLATE NOCASE ASC`
        )
        .all(),
      db.prepare("SELECT case_id, COUNT(*) as cnt FROM case_participants GROUP BY case_id").all(),
      db.prepare("SELECT case_id, COUNT(*) as cnt FROM case_resources GROUP BY case_id").all(),
      db.prepare("SELECT case_id, COUNT(*) as cnt FROM case_messages GROUP BY case_id").all(),
      db.prepare("SELECT case_id, COUNT(*) as cnt FROM case_comments GROUP BY case_id").all(),
      db
        .prepare(
          `SELECT case_id,
                  COUNT(*) AS open_cnt,
                  SUM(CASE WHEN due_date IS NOT NULL AND due_date < date('now') THEN 1 ELSE 0 END) AS overdue_cnt,
                  MIN(CASE WHEN due_date IS NOT NULL THEN due_date END) AS next_due
           FROM case_tasks
           WHERE status = 'open'
           GROUP BY case_id`
        )
        .all()
        .catch(() => ({ results: [] })),
    ]);

    for (const row of allAssignRes.results || []) {
      const cid = Number(row.case_id);
      if (!assigneeMap.has(cid)) assigneeMap.set(cid, []);
      assigneeMap.get(cid).push({
        id: row.clerk_user_id,
        email: row.email || "",
        displayName: row.display_name || row.email || row.clerk_user_id,
        avatarUrl: row.avatar_url || null,
      });
    }
    for (const row of leadOrgRes.results || []) {
      const cid = Number(row.case_id);
      if (!leadOrgMap.has(cid)) leadOrgMap.set(cid, []);
      if (row.name) leadOrgMap.get(cid).push(row.name);
    }
    for (const row of partCountRes.results || []) partCountMap.set(Number(row.case_id), Number(row.cnt || 0));
    for (const row of resCountRes.results || []) resCountMap.set(Number(row.case_id), Number(row.cnt || 0));
    for (const row of msgCountRes.results || []) msgCountMap.set(Number(row.case_id), Number(row.cnt || 0));
    for (const row of commentCountRes.results || []) commentCountMap.set(Number(row.case_id), Number(row.cnt || 0));
    for (const row of taskAggRes.results || []) {
      taskSummaryMap.set(Number(row.case_id), {
        openTasksCount: Number(row.open_cnt || 0),
        overdueTasksCount: Number(row.overdue_cnt || 0),
        nextTaskDueDate: row.next_due || null,
      });
    }
  }

  const mappedCases = caseRows.map((rec) => {
    const cid = Number(rec.id);
    const parsedNextAction = parseJsonSafe(rec.next_action, []);
    return {
      id: cid,
      projectTitle: rec.project_title || "Untitled Case",
      workflowStatus: rec.workflow_status || "Nomination",
      curationDecision: rec.curation_decision || null,
      projectStatus: rec.project_status || null,
      startYear: rec.start_year !== null && rec.start_year !== undefined ? Number(rec.start_year) : null,
      endYear: rec.end_year !== null && rec.end_year !== undefined ? Number(rec.end_year) : null,
      submitterName: rec.submitter_name || null,
      outreachEmail: rec.outreach_email || null,
      nextAction: Array.isArray(parsedNextAction) ? parsedNextAction : [],
      leadOrganisations: leadOrgMap.get(cid) || [],
      participantsCount: partCountMap.get(cid) || 0,
      resourcesCount: resCountMap.get(cid) || 0,
      messagesCount: msgCountMap.get(cid) || 0,
      commentsCount: commentCountMap.get(cid) || 0,
      openTasksCount: taskSummaryMap.get(cid)?.openTasksCount || 0,
      overdueTasksCount: taskSummaryMap.get(cid)?.overdueTasksCount || 0,
      nextTaskDueDate: taskSummaryMap.get(cid)?.nextTaskDueDate || null,
      assignedTo: assigneeMap.get(cid) || [],
      createdAt: rec.created_at || null,
      updatedAt: rec.updated_at || null,
      updatedByName: rec.updated_by_name || null,
      version: Number(rec.version || 1),
      editKey: rec.edit_key || null,
    };
  });

  mappedCases.sort((a, b) => {
    const pA = STATUS_PRIORITY[(a.workflowStatus || "").trim().toLowerCase()] || 99;
    const pB = STATUS_PRIORITY[(b.workflowStatus || "").trim().toLowerCase()] || 99;
    return pA - pB;
  });

  return {
    cases: mappedCases,
    totalCount: Math.max(totalCount, mappedCases.length),
    loadedCount: mappedCases.length,
    scope,
    hasMore: scope === "active" ? totalCount > mappedCases.length : false,
  };
}

/**
 * Inspect `case_revisions` after `expectedVersion` to identify which fields & scopes
 * were modified by other users since this client loaded the case.
 */
async function getConcurrentChangesSince(db, caseId, expectedVersion) {
  const res = await db
    .prepare(
      `SELECT changes_json, actor_name, created_at, case_version
       FROM case_revisions
       WHERE case_id = ? AND (case_version IS NULL OR case_version > ?)
       ORDER BY id DESC`
    )
    .bind(Number(caseId), Number(expectedVersion))
    .all();

  const changedFields = new Set();
  const changedScopes = new Set();

  for (const row of res.results || []) {
    const changes = parseJsonSafe(row.changes_json, []);
    for (const ch of changes) {
      if (ch.scope) changedScopes.add(ch.scope);
      if (ch.clientKey) changedFields.add(ch.clientKey);
      if (ch.dbColumn) changedFields.add(ch.dbColumn);
      if (ch.field) changedFields.add(ch.field);
    }
  }

  return {
    changedFields: [...changedFields],
    changedScopes: [...changedScopes],
  };
}

/**
 * Resolve assignee identifiers against D1 `users`.
 */
async function resolveAssigneeIds(db, rawInput) {
  const list = Array.isArray(rawInput) ? rawInput : rawInput ? [rawInput] : [];
  if (list.length === 0) return [];

  const usersRes = await db
    .prepare("SELECT clerk_user_id, email FROM users WHERE is_active = 1")
    .all();
  const known = usersRes.results || [];
  const resolved = [];

  for (const item of list) {
    if (!item) continue;
    const targetId =
      typeof item === "string"
        ? sanitizeString(item, 120)
        : sanitizeString(String(item.id || ""), 120);
    const targetEmail =
      typeof item === "string" && item.includes("@")
        ? sanitizeString(item, 150).toLowerCase()
        : typeof item === "object" && item.email
        ? sanitizeString(String(item.email), 150).toLowerCase()
        : "";

    const matched = known.find(
      (u) =>
        (targetId && u.clerk_user_id === targetId) ||
        (targetEmail && u.email && u.email.toLowerCase() === targetEmail) ||
        (targetId && u.email && u.email.toLowerCase() === targetId.toLowerCase())
    );
    if (matched) {
      resolved.push(matched.clerk_user_id);
    }
  }

  return [...new Set(resolved)];
}

/**
 * Update Kanban workflow status, curation decision, and/or assignees with
 * curator-only enforcement and optimistic locking.
 */
export async function updateCaseWorkflow(
  db,
  { caseId, workflowStatus, curationDecision, assignedTo, expectedVersion, forceOverwrite, staff, actorRole }
) {
  const cid = Number(caseId);
  const existing = await getCaseRawById(db, cid);
  if (!existing) {
    return { error: "Case not found.", status: 404 };
  }

  // Build policy-checked scalar mutation
  const partialPayload = {};
  if (workflowStatus !== undefined) partialPayload.workflowStatus = workflowStatus;
  if (curationDecision !== undefined) partialPayload.curationDecision = curationDecision;

  const { mutation, clientKeys, errors, permissionErrors } = prepareCaseMutation(
    partialPayload,
    actorRole,
    true,
    { existingRecord: existing, targetFormat: "db" }
  );

  if (permissionErrors.length > 0) {
    return { error: permissionErrors[0], errors: permissionErrors, status: 403 };
  }
  if (errors.length > 0) {
    return { error: errors[0], errors, status: 400 };
  }

  const currentVersion = Number(existing.version || 1);
  const hasExpectedVersion =
    expectedVersion !== undefined && expectedVersion !== null && !isNaN(Number(expectedVersion));
  const isStale = hasExpectedVersion && Number(expectedVersion) !== currentVersion;

  if (isStale && !forceOverwrite) {
    const concurrent = await getConcurrentChangesSince(db, cid, Number(expectedVersion));
    const overlap = detectOverlappingEdits(
      clientKeys,
      [],
      concurrent.changedFields,
      concurrent.changedScopes
    );
    if (overlap.hasConflict || (assignedTo !== undefined && concurrent.changedFields.includes("assignedTo"))) {
      return {
        conflict: true,
        status: 409,
        code: "VERSION_CONFLICT",
        error: `Conflict: This case was modified by ${existing.updated_by_name || "another user"} at ${existing.updated_at}.`,
        currentVersion,
        updatedByName: existing.updated_by_name || null,
        updatedAt: existing.updated_at,
        changedFields: [...new Set([...overlap.overlappingFields, ...concurrent.changedFields])],
      };
    }
  }

  const now = new Date().toISOString();
  const newVersion = currentVersion + 1;
  const actorName = staff?.user?.displayName || staff?.user?.email || "Staff User";
  const actorEmail = staff?.user?.email || null;
  const actorId = staff?.user?.id || null;

  const revisionChanges = buildRevisionChanges(existing, mutation);
  const setClauses = ["version = ?", "updated_at = ?", "updated_by_clerk_id = ?", "updated_by_name = ?"];
  const setValues = [newVersion, now, actorId, actorName];

  for (const [col, val] of Object.entries(mutation)) {
    setClauses.push(`${col} = ?`);
    setValues.push(val);
  }

  const statements = [];
  if (hasExpectedVersion && !forceOverwrite) {
    statements.push(
      db
        .prepare(`UPDATE cases SET ${setClauses.join(", ")} WHERE id = ? AND version = ?`)
        .bind(...setValues, cid, currentVersion)
    );
  } else {
    statements.push(
      db
        .prepare(`UPDATE cases SET ${setClauses.join(", ")} WHERE id = ?`)
        .bind(...setValues, cid)
    );
  }

  let resolvedAssignees = null;
  if (assignedTo !== undefined) {
    resolvedAssignees = await resolveAssigneeIds(db, assignedTo);
    statements.push(db.prepare("DELETE FROM case_assignees WHERE case_id = ?").bind(cid));
    for (const uid of resolvedAssignees) {
      statements.push(
        db
          .prepare("INSERT OR IGNORE INTO case_assignees (case_id, clerk_user_id) VALUES (?, ?)")
          .bind(cid, uid)
      );
    }
    revisionChanges.push({
      field: "Assigned to",
      dbColumn: "assigned_to",
      clientKey: "assignedTo",
      oldValue: null,
      newValue: resolvedAssignees,
    });
  }

  if (revisionChanges.length > 0) {
    statements.push(
      insertRevisionStatement(db, {
        caseId: cid,
        caseVersion: newVersion,
        actorClerkId: actorId,
        actorName,
        actorEmail,
        actorType: "staff",
        action: forceOverwrite ? "DATA_OVERWRITE" : "DATA_UPDATE",
        changes: revisionChanges,
      })
    );
  }

  const results = await db.batch(statements);
  if (hasExpectedVersion && !forceOverwrite && !results[0]?.meta?.changes) {
    const fresh = await getCaseRawById(db, cid);
    return {
      conflict: true,
      status: 409,
      code: "VERSION_CONFLICT",
      error: "This case was just updated by another user. Please refresh and try again.",
      currentVersion: Number(fresh?.version || currentVersion + 1),
      updatedByName: fresh?.updated_by_name || null,
      updatedAt: fresh?.updated_at || now,
      changedFields: [],
    };
  }

  return {
    success: true,
    id: cid,
    version: newVersion,
    updatedAt: now,
    updatedByName: actorName,
    workflowStatus: mutation.workflow_status ?? existing.workflow_status,
    curationDecision: mutation.curation_decision !== undefined ? mutation.curation_decision : existing.curation_decision,
    assignedTo: resolvedAssignees,
  };
}

/**
 * Create a new case OR update an existing case with:
 *   - PolicyEngine RBAC + curator-only restrictions
 *   - Field-level diffs (only submitted scalar fields are updated)
 *   - Optimistic locking + smart non-overlapping auto-merge
 *   - Per-item list syncing for participants/resources/messages
 *   - Atomic D1 `batch()` execution
 */
export async function saveCase(
  db,
  { payload, isEditMode, existingRec, actorRole, staff, activeScopes }
) {
  const isNomination = payload.submissionIntent === "nomination";
  const shouldSyncCase = !isEditMode || activeScopes.has("case");
  const shouldSyncOrgs = !isEditMode || activeScopes.has("organisations");
  const shouldSyncParticipants = !isEditMode || activeScopes.has("participants");
  const shouldSyncResources = !isEditMode || activeScopes.has("resources");
  const shouldSyncMessages = !isEditMode || activeScopes.has("messages");

  // 1. Validate & sanitize scalar case fields via Policy Engine
  const { mutation: caseData, clientKeys, errors, permissionErrors } = prepareCaseMutation(
    payload,
    actorRole,
    isEditMode,
    { existingRecord: existingRec, targetFormat: "db" }
  );

  if (permissionErrors.length > 0) {
    return { error: permissionErrors[0], errors: permissionErrors, status: 403 };
  }
  if (errors.length > 0) {
    return { error: errors[0], errors, status: 400 };
  }

  // Handle attachments via R2-safe sanitizer (only if supplied and allowed)
  if (payload.photosAndImages !== undefined && canUpdateField(CASE_FIELDS.photosAndImages, actorRole)) {
    caseData.photos_and_images = JSON.stringify(
      normalizeAttachmentsForStorage(payload.photosAndImages, MAX_PHOTOS)
    );
    if (!clientKeys.includes("photosAndImages")) clientKeys.push("photosAndImages");
  }
  if (
    payload.methodImage !== undefined &&
    (isEditMode ? canUpdateField(CASE_FIELDS.methodImage, actorRole) : actorRole === PERMISSION_TIERS.STAFF || actorRole === PERMISSION_TIERS.SENIOR_STAFF)
  ) {
    caseData.method_image = JSON.stringify(
      normalizeAttachmentsForStorage(payload.methodImage, 1)
    );
    if (!clientKeys.includes("methodImage")) clientKeys.push("methodImage");
  }

  // Enforce required Project Title on create (or if edited to empty)
  const effectiveTitle = isEditMode
    ? caseData.project_title !== undefined
      ? caseData.project_title
      : existingRec.project_title
    : caseData.project_title;

  if (!effectiveTitle || !String(effectiveTitle).trim()) {
    return { error: "Project Title is required.", status: 400 };
  }

  // Enforce required Contact e-mail on create
  if (!isEditMode) {
    const email = caseData.submitter_email;
    if (!email || !isValidEmail(email)) {
      return { error: "A valid contact email address is required.", status: 400 };
    }
  } else if (caseData.submitter_email && !isValidEmail(caseData.submitter_email)) {
    return { error: "Please enter a valid contact email address.", status: 400 };
  }

  if (caseData.project_url && !isValidHttpUrl(caseData.project_url)) {
    return { error: "Project URL must be a valid http:// or https:// address.", status: 400 };
  }

  const now = new Date().toISOString();
  const actorId = staff?.isAuthenticated ? staff.user.id : null;
  const actorName = staff?.isAuthenticated
    ? staff.user.displayName || staff.user.email || "Staff User"
    : sanitizeString(payload.submitterName, 120) || "Submitter";
  const actorEmail = staff?.isAuthenticated
    ? staff.user.email || null
    : sanitizeString(caseData.submitter_email || existingRec?.submitter_email || "", 150) || null;
  const actorType = staff?.isAuthenticated ? "staff" : isEditMode ? "submitter" : "public";

  // 2. Optimistic locking + smart non-overlapping merge check (edit mode only)
  const currentVersion = isEditMode ? Number(existingRec.version || 1) : 1;
  const expectedVersionRaw = payload.expectedVersion;
  const hasExpectedVersion =
    isEditMode &&
    expectedVersionRaw !== undefined &&
    expectedVersionRaw !== null &&
    !isNaN(Number(expectedVersionRaw));
  const forceOverwrite = Boolean(payload.forceOverwrite);
  let mergedNonOverlapping = false;

  if (isEditMode && hasExpectedVersion && Number(expectedVersionRaw) !== currentVersion && !forceOverwrite) {
    const concurrent = await getConcurrentChangesSince(
      db,
      existingRec.id,
      Number(expectedVersionRaw)
    );
    const activeListScopes = [
      ...(shouldSyncOrgs ? ["organisations"] : []),
      ...(shouldSyncParticipants ? ["participants"] : []),
      ...(shouldSyncResources ? ["resources"] : []),
      ...(shouldSyncMessages ? ["messages"] : []),
    ];
    const callerModifiedKeys = shouldSyncCase ? clientKeys : [];
    const overlap = detectOverlappingEdits(
      callerModifiedKeys,
      activeListScopes,
      concurrent.changedFields,
      concurrent.changedScopes
    );

    if (overlap.hasConflict) {
      return {
        conflict: true,
        status: 409,
        code: "VERSION_CONFLICT",
        error: `This case was updated by ${existingRec.updated_by_name || "another user"} since you opened it.`,
        currentVersion,
        updatedByName: existingRec.updated_by_name || null,
        updatedAt: existingRec.updated_at || null,
        changedFields: [
          ...new Set([...overlap.overlappingFields, ...overlap.overlappingScopes, ...concurrent.changedFields]),
        ],
      };
    }

    // No overlapping fields/scopes — safe to merge automatically onto latest version!
    mergedNonOverlapping = true;
  }

  // 3. Create or update parent `cases` row
  let finalCaseId = isEditMode ? Number(existingRec.id) : null;
  let generatedEditKey = null;
  let newVersion = isEditMode ? currentVersion + 1 : 1;
  const revisionChanges = [];

  if (!isEditMode) {
    generatedEditKey = generateSecureKey(16);
    caseData.edit_key = generatedEditKey;
    caseData.workflow_status =
      staff?.isAuthenticated && caseData.workflow_status
        ? caseData.workflow_status
        : isNomination
        ? "Nomination"
        : "Submission";
    caseData.version = 1;
    caseData.updated_by_clerk_id = actorId;
    caseData.updated_by_name = actorName;
    caseData.created_at = now;
    caseData.updated_at = now;

    const cols = Object.keys(caseData);
    const placeholders = cols.map(() => "?").join(",");
    const vals = cols.map((c) => caseData[c]);

    const insertRes = await db
      .prepare(`INSERT INTO cases (${cols.join(",")}) VALUES (${placeholders})`)
      .bind(...vals)
      .run();

    finalCaseId = Number(insertRes?.meta?.last_row_id);
    if (!finalCaseId) {
      return { error: "Failed to create case record in database.", status: 500 };
    }
    revisionChanges.push({
      description: `Record created: "${effectiveTitle}"`,
      clientKey: "projectTitle",
      dbColumn: "project_title",
      oldValue: null,
      newValue: effectiveTitle,
    });
  }

  // 4. Resolve Organisations (when in scope)
  let leadOrgIds = null;
  let fundingOrgIds = null;
  let involvedOrgIds = null;
  if (shouldSyncOrgs) {
    leadOrgIds = await resolveOrganisations(db, clampArray(payload.leadOrganisations, MAX_ORGS_PER_FIELD));
    fundingOrgIds = await resolveOrganisations(db, clampArray(payload.fundingOrganisations, MAX_ORGS_PER_FIELD));
    involvedOrgIds = await resolveOrganisations(db, clampArray(payload.involvedOrganisations, MAX_ORGS_PER_FIELD));
  }

  // 5. Resolve/Upsert Participants, Resources, Messages (per-item safe!)
  const syncedParticipants = [];
  const participantUpsertIds = [];
  const deletedParticipantIds = Array.isArray(payload.deletedParticipantIds)
    ? payload.deletedParticipantIds.map(Number).filter((id) => id && !isNaN(id))
    : null;

  if (shouldSyncParticipants) {
    const rawParticipants = clampArray(payload.participants, MAX_PARTICIPANTS);
    for (let idx = 0; idx < rawParticipants.length; idx++) {
      const p = rawParticipants[idx];
      const groupDesc = sanitizeString(p.groupDescription, 250) || "Participant Group";
      const count = clampNumber(p.participantCount, 0, 10000000);
      const hours = clampNumber(p.engagementHours, 0, 10000);
      const engLocs = JSON.stringify(sanitizeStringArray(p.engagementLocations, 5));
      const recMethod = sanitizeString(p.recruitmentMethod, 100) || null;
      const recDesc = sanitizeString(p.recruitmentDescription, 1000) || null;
      const targetPop = sanitizeString(p.targetPopulation, 500) || null;
      const geoOrigin = sanitizeString(p.geographicOrigin, 500) || null;
      const engMethods = JSON.stringify(sanitizeStringArray(p.engagementMethods, 20));
      const learningOpts = JSON.stringify(sanitizeStringArray(p.learningFacilitationOptions, 5));
      const notes = sanitizeString(p.notes, 3000) || null;

      let partId = p.id && !isNaN(Number(p.id)) ? Number(p.id) : null;
      if (partId) {
        await db
          .prepare(
            `UPDATE participants
             SET group_description = ?, participant_count = ?, engagement_hours = ?,
                 engagement_locations = ?, recruitment_method = ?, recruitment_description = ?,
                 target_population = ?, geographic_origin = ?, engagement_methods = ?,
                 learning_facilitation_options = ?, additional_notes = ?, updated_at = ?
             WHERE id = ?`
          )
          .bind(groupDesc, count, hours, engLocs, recMethod, recDesc, targetPop, geoOrigin, engMethods, learningOpts, notes, now, partId)
          .run();
      } else {
        const res = await db
          .prepare(
            `INSERT INTO participants (
               group_description, participant_count, engagement_hours,
               engagement_locations, recruitment_method, recruitment_description,
               target_population, geographic_origin, engagement_methods,
               learning_facilitation_options, additional_notes, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .bind(groupDesc, count, hours, engLocs, recMethod, recDesc, targetPop, geoOrigin, engMethods, learningOpts, notes, now, now)
          .run();
        partId = Number(res?.meta?.last_row_id);
      }

      let syncedLocs = p.locations;
      if (partId) {
        participantUpsertIds.push({ id: partId, order: idx });
        if (Array.isArray(p.locations)) {
          const locIds = await resolveLocations(db, clampArray(p.locations, MAX_LOCATIONS_PER_PARTICIPANT));
          await db.batch([
            db.prepare("DELETE FROM participant_locations WHERE participant_id = ?").bind(partId),
            ...locIds.map((lid) =>
              db
                .prepare("INSERT OR IGNORE INTO participant_locations (participant_id, location_id) VALUES (?, ?)")
                .bind(partId, lid)
            ),
          ]);
          const hydratedLocsMap = locIds.length > 0 ? await getLocationsByIds(db, locIds) : new Map();
          syncedLocs = locIds.map((lid) => hydratedLocsMap.get(Number(lid))).filter(Boolean);
        }
      }

      syncedParticipants.push({
        ...p,
        id: partId || p.id || null,
        ...(Array.isArray(p.locations) ? { locations: syncedLocs } : {}),
      });
    }
  }

  const syncedResources = [];
  const resourceUpsertIds = [];
  const deletedResourceIds = Array.isArray(payload.deletedResourceIds)
    ? payload.deletedResourceIds.map(Number).filter((id) => id && !isNaN(id))
    : null;

  if (shouldSyncResources) {
    const rawResources = clampArray(payload.resources, MAX_RESOURCES);
    for (let idx = 0; idx < rawResources.length; idx++) {
      const r = rawResources[idx];
      const title = sanitizeString(r.title, 250);
      const resUrl = sanitizeString(r.url, 500);
      const validUrl = resUrl && isValidHttpUrl(resUrl) ? resUrl : null;
      const attachmentsForDb = normalizeAttachmentsForStorage(r.attachments, MAX_RESOURCE_ATTACHMENTS);

      if (!title || (!validUrl && attachmentsForDb.length === 0)) continue;

      const resourceType = sanitizeString(r.resourceType, 100) || "Other";
      const description = sanitizeString(r.description, 1000) || null;
      const license = sanitizeString(r.license, 100) || null;
      const featured = r.featuredResource ? 1 : 0;
      const videoNotes = sanitizeString(r.videoNotes, 500) || null;
      const startAt = sanitizeString(r.startAt, 50) || null;
      const attachmentsJson = JSON.stringify(attachmentsForDb);

      let resId = r.id && !isNaN(Number(r.id)) ? Number(r.id) : null;
      if (resId) {
        await db
          .prepare(
            `UPDATE resources
             SET title = ?, url = ?, resource_type = ?, short_description = ?,
                 license = ?, attachments = ?, featured_resource = ?, video_notes = ?,
                 start_at = ?, updated_at = ?
             WHERE id = ?`
          )
          .bind(title, validUrl, resourceType, description, license, attachmentsJson, featured, videoNotes, startAt, now, resId)
          .run();
      } else {
        const ins = await db
          .prepare(
            `INSERT INTO resources (
               title, url, resource_type, short_description, license,
               attachments, featured_resource, video_notes, start_at, created_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .bind(title, validUrl, resourceType, description, license, attachmentsJson, featured, videoNotes, startAt, now, now)
          .run();
        resId = Number(ins?.meta?.last_row_id);
      }

      if (resId) {
        resourceUpsertIds.push({ id: resId, order: idx });
      }
      syncedResources.push({
        ...r,
        id: resId || r.id || null,
        url: validUrl || "",
        attachments: attachmentsForDb,
      });
    }
  }

  const syncedMessages = [];
  const messageUpsertIds = [];
  const deletedMessageIds = Array.isArray(payload.deletedMessageIds)
    ? payload.deletedMessageIds.map(Number).filter((id) => id && !isNaN(id))
    : null;

  if (shouldSyncMessages) {
    const rawMessages = clampArray(payload.messages, MAX_MESSAGES);
    const counters = {};
    for (let idx = 0; idx < rawMessages.length; idx++) {
      const m = rawMessages[idx];
      const text = sanitizeString(m.text || m.message || m.name || m.Message || m.Messages, 10000);
      if (!text) continue;
      const type = sanitizeAllowedOption(m.type, ["Action", "Issue", "Recommendation", "Quote"]) || "Recommendation";
      counters[type] = (counters[type] || 0) + 1;
      const title = sanitizeString(m.title, 250) || `${type} ${counters[type]}`;
      const creditLine =
        m.additionalCreditLine !== undefined
          ? sanitizeString(m.additionalCreditLine, 255) || null
          : null;
      const themesJson = JSON.stringify(sanitizeStringArray(m.featuredThemes, 15));

      let msgId = m.id && !isNaN(Number(m.id)) ? Number(m.id) : null;
      if (msgId) {
        if (m.additionalCreditLine !== undefined) {
          await db
            .prepare(
              `UPDATE messages
               SET title = ?, message = ?, type = ?, additional_credit_line = ?, featured_themes = ?, updated_at = ?
               WHERE id = ?`
            )
            .bind(title, text, type, creditLine, themesJson, now, msgId)
            .run();
        } else {
          await db
            .prepare(
              `UPDATE messages
               SET title = ?, message = ?, type = ?, featured_themes = ?, updated_at = ?
               WHERE id = ?`
            )
            .bind(title, text, type, themesJson, now, msgId)
            .run();
        }
      } else {
        const ins = await db
          .prepare(
            `INSERT INTO messages (title, message, type, additional_credit_line, featured_themes, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
          )
          .bind(title, text, type, creditLine, themesJson, now, now)
          .run();
        msgId = Number(ins?.meta?.last_row_id);
      }

      if (msgId) {
        messageUpsertIds.push({ id: msgId, order: idx });
      }
      syncedMessages.push({
        ...m,
        id: msgId || m.id || null,
        title,
        text,
        type,
        additionalCreditLine: creditLine || m.additionalCreditLine || "",
      });
    }
  }

  // 6. Build atomic batch for case update + link tables + revision log
  const batchStatements = [];

  if (isEditMode) {
    const scalarDiffs = shouldSyncCase ? buildRevisionChanges(existingRec, caseData) : [];
    revisionChanges.push(...scalarDiffs);

    const setClauses = ["version = ?", "updated_at = ?", "updated_by_clerk_id = ?", "updated_by_name = ?"];
    const setVals = [newVersion, now, actorId, actorName];

    if (shouldSyncCase) {
      for (const [col, val] of Object.entries(caseData)) {
        setClauses.push(`${col} = ?`);
        setVals.push(val);
      }
    }

    if (hasExpectedVersion && !forceOverwrite && !mergedNonOverlapping) {
      batchStatements.push(
        db
          .prepare(`UPDATE cases SET ${setClauses.join(", ")} WHERE id = ? AND version = ?`)
          .bind(...setVals, finalCaseId, currentVersion)
      );
    } else {
      batchStatements.push(
        db
          .prepare(`UPDATE cases SET ${setClauses.join(", ")} WHERE id = ?`)
          .bind(...setVals, finalCaseId)
      );
    }

    // Assignees (staff only, when explicitly supplied)
    if (shouldSyncCase && staff?.isAuthenticated && payload.assignedTo !== undefined) {
      const resolvedAssignees = await resolveAssigneeIds(db, payload.assignedTo);
      batchStatements.push(db.prepare("DELETE FROM case_assignees WHERE case_id = ?").bind(finalCaseId));
      for (const uid of resolvedAssignees) {
        batchStatements.push(
          db
            .prepare("INSERT OR IGNORE INTO case_assignees (case_id, clerk_user_id) VALUES (?, ?)")
            .bind(finalCaseId, uid)
        );
      }
      revisionChanges.push({
        field: "Assigned to",
        dbColumn: "assigned_to",
        clientKey: "assignedTo",
        oldValue: null,
        newValue: resolvedAssignees,
      });
    }
  }

  // Sync organisation links atomically
  if (shouldSyncOrgs) {
    batchStatements.push(db.prepare("DELETE FROM case_organisations WHERE case_id = ?").bind(finalCaseId));
    for (const oid of leadOrgIds) {
      batchStatements.push(
        db
          .prepare("INSERT OR IGNORE INTO case_organisations (case_id, organisation_id, role) VALUES (?, ?, 'lead')")
          .bind(finalCaseId, oid)
      );
    }
    for (const oid of fundingOrgIds) {
      batchStatements.push(
        db
          .prepare("INSERT OR IGNORE INTO case_organisations (case_id, organisation_id, role) VALUES (?, ?, 'funding')")
          .bind(finalCaseId, oid)
      );
    }
    for (const oid of involvedOrgIds) {
      batchStatements.push(
        db
          .prepare("INSERT OR IGNORE INTO case_organisations (case_id, organisation_id, role) VALUES (?, ?, 'involved')")
          .bind(finalCaseId, oid)
      );
    }
    if (isEditMode) {
      revisionChanges.push({
        field: "Organisations",
        scope: "organisations",
        description: "Updated linked organisations",
        oldValue: null,
        newValue: `${leadOrgIds.length} lead, ${fundingOrgIds.length} funding, ${involvedOrgIds.length} involved`,
      });
    }
  }

  // Sync participants links (per-item safe when deletedParticipantIds is provided)
  if (shouldSyncParticipants) {
    if (deletedParticipantIds !== null) {
      for (const delId of deletedParticipantIds) {
        batchStatements.push(
          db.prepare("DELETE FROM case_participants WHERE case_id = ? AND participant_id = ?").bind(finalCaseId, delId)
        );
      }
    } else {
      batchStatements.push(db.prepare("DELETE FROM case_participants WHERE case_id = ?").bind(finalCaseId));
    }
    for (const item of participantUpsertIds) {
      batchStatements.push(
        db
          .prepare(
            `INSERT INTO case_participants (case_id, participant_id, sort_order)
             VALUES (?, ?, ?)
             ON CONFLICT(case_id, participant_id) DO UPDATE SET sort_order = excluded.sort_order`
          )
          .bind(finalCaseId, item.id, item.order)
      );
    }
    if (isEditMode) {
      revisionChanges.push({
        field: "Participants",
        scope: "participants",
        description: `Synced ${participantUpsertIds.length} participant group(s)`,
        oldValue: null,
        newValue: `${participantUpsertIds.length} group(s)`,
      });
    }
  }

  // Sync resources links (per-item safe when deletedResourceIds is provided)
  if (shouldSyncResources) {
    if (deletedResourceIds !== null) {
      for (const delId of deletedResourceIds) {
        batchStatements.push(
          db.prepare("DELETE FROM case_resources WHERE case_id = ? AND resource_id = ?").bind(finalCaseId, delId)
        );
      }
    } else {
      batchStatements.push(db.prepare("DELETE FROM case_resources WHERE case_id = ?").bind(finalCaseId));
    }
    for (const item of resourceUpsertIds) {
      batchStatements.push(
        db
          .prepare(
            `INSERT INTO case_resources (case_id, resource_id, sort_order)
             VALUES (?, ?, ?)
             ON CONFLICT(case_id, resource_id) DO UPDATE SET sort_order = excluded.sort_order`
          )
          .bind(finalCaseId, item.id, item.order)
      );
    }
    if (isEditMode) {
      revisionChanges.push({
        field: "Resources",
        scope: "resources",
        description: `Synced ${resourceUpsertIds.length} resource(s)`,
        oldValue: null,
        newValue: `${resourceUpsertIds.length} resource(s)`,
      });
    }
  }

  // Sync messages links (per-item safe when deletedMessageIds is provided)
  if (shouldSyncMessages) {
    if (deletedMessageIds !== null) {
      for (const delId of deletedMessageIds) {
        batchStatements.push(
          db.prepare("DELETE FROM case_messages WHERE case_id = ? AND message_id = ?").bind(finalCaseId, delId)
        );
      }
    } else {
      batchStatements.push(db.prepare("DELETE FROM case_messages WHERE case_id = ?").bind(finalCaseId));
    }
    for (const item of messageUpsertIds) {
      batchStatements.push(
        db
          .prepare(
            `INSERT INTO case_messages (case_id, message_id, sort_order)
             VALUES (?, ?, ?)
             ON CONFLICT(case_id, message_id) DO UPDATE SET sort_order = excluded.sort_order`
          )
          .bind(finalCaseId, item.id, item.order)
      );
    }
    if (isEditMode) {
      revisionChanges.push({
        field: "Messages",
        scope: "messages",
        description: `Synced ${messageUpsertIds.length} message(s)`,
        oldValue: null,
        newValue: `${messageUpsertIds.length} message(s)`,
      });
    }
  }

  // Record revision log
  batchStatements.push(
    insertRevisionStatement(db, {
      caseId: finalCaseId,
      caseVersion: newVersion,
      actorClerkId: actorId,
      actorName,
      actorEmail,
      actorType,
      action: !isEditMode ? "DATA_INSERT" : forceOverwrite ? "DATA_OVERWRITE" : "DATA_UPDATE",
      changes: revisionChanges,
    })
  );

  const batchResults = await db.batch(batchStatements);

  // Guard against race between our read and batch write
  if (isEditMode && hasExpectedVersion && !forceOverwrite && !mergedNonOverlapping) {
    if (!batchResults[0]?.meta?.changes) {
      const fresh = await getCaseRawById(db, finalCaseId);
      return {
        conflict: true,
        status: 409,
        code: "VERSION_CONFLICT",
        error: "This case was just updated by another user. Please reload or choose to overwrite.",
        currentVersion: Number(fresh?.version || currentVersion + 1),
        updatedByName: fresh?.updated_by_name || null,
        updatedAt: fresh?.updated_at || now,
        changedFields: [],
      };
    }
  }

  let hydratedLeadOrgs = null;
  let hydratedFundingOrgs = null;
  let hydratedInvolvedOrgs = null;
  if (shouldSyncOrgs) {
    const allOrgIds = [...(leadOrgIds || []), ...(fundingOrgIds || []), ...(involvedOrgIds || [])];
    const hydratedOrgsMap = allOrgIds.length > 0 ? await getOrganisationsByIds(db, allOrgIds) : new Map();
    const mapSyncedOrgs = (ids) => (ids || []).map((id) => hydratedOrgsMap.get(Number(id))).filter(Boolean);
    hydratedLeadOrgs = mapSyncedOrgs(leadOrgIds);
    hydratedFundingOrgs = mapSyncedOrgs(fundingOrgIds);
    hydratedInvolvedOrgs = mapSyncedOrgs(involvedOrgIds);
  }

  return {
    success: true,
    caseId: finalCaseId,
    editKey: isEditMode ? existingRec.edit_key : generatedEditKey,
    version: newVersion,
    merged: mergedNonOverlapping,
    mode: isEditMode ? "edit" : "create",
    syncedScopes: [...activeScopes],
    syncedData: {
      ...(shouldSyncOrgs
        ? {
            leadOrganisations: hydratedLeadOrgs,
            fundingOrganisations: hydratedFundingOrgs,
            involvedOrganisations: hydratedInvolvedOrgs,
          }
        : {}),
      ...(shouldSyncParticipants ? { participants: syncedParticipants } : {}),
      ...(shouldSyncResources ? { resources: syncedResources } : {}),
      ...(shouldSyncMessages ? { messages: syncedMessages } : {}),
    },
    message: isEditMode
      ? mergedNonOverlapping
        ? "Your changes were merged with another recent update."
        : "Case record updated successfully."
      : isNomination
      ? "Project nomination recorded successfully."
      : "Full case study entry submitted successfully.",
  };
}
