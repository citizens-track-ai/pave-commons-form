/**
 * D1 Repository: Participants (Admin Directory & Updates)
 */

import {
  MAX_LOCATIONS_PER_PARTICIPANT,
  sanitizeString,
  sanitizeStringArray,
  clampNumber,
  clampArray,
  parseJsonSafe,
} from "../utils/sanitize.js";
import { formatLocationRow, resolveLocations } from "./locations.js";

function formatParticipantRow(row, locations = [], cases = []) {
  return {
    id: Number(row.id),
    groupDescription: row.group_description || "Participant Group",
    participantCount:
      row.participant_count !== null && row.participant_count !== undefined
        ? Number(row.participant_count)
        : null,
    engagementHours:
      row.engagement_hours !== null && row.engagement_hours !== undefined
        ? Number(row.engagement_hours)
        : null,
    engagementLocations: parseJsonSafe(row.engagement_locations, []),
    recruitmentMethod: row.recruitment_method || "",
    recruitmentDescription: row.recruitment_description || "",
    targetPopulation: row.target_population || "",
    geographicOrigin: row.geographic_origin || "",
    engagementMethods: parseJsonSafe(row.engagement_methods, []),
    learningFacilitationOptions: parseJsonSafe(row.learning_facilitation_options, []),
    notes: row.additional_notes || "",
    locations,
    cases,
    createdAt: row.created_at || null,
    updatedAt: row.updated_at || null,
  };
}

/**
 * List all participant groups with their linked cases and map locations
 * using parameterless batch queries (stays clear of D1's bind-parameter limit).
 */
export async function listAllParticipants(db) {
  const [partsRes, caseLinksRes, locLinksRes] = await Promise.all([
    db
      .prepare(
        `SELECT id, group_description, participant_count, engagement_hours,
                engagement_locations, recruitment_method, recruitment_description,
                target_population, geographic_origin, engagement_methods,
                learning_facilitation_options, additional_notes, created_at, updated_at
         FROM participants
         ORDER BY updated_at DESC, id DESC`
      )
      .all(),
    db
      .prepare(
        `SELECT cp.participant_id, c.id AS case_id, c.project_title, c.workflow_status
         FROM case_participants cp
         JOIN cases c ON c.id = cp.case_id
         ORDER BY c.id ASC`
      )
      .all(),
    db
      .prepare(
        `SELECT pl.participant_id, l.id, l.name, l.latitude, l.longitude, l.country_code
         FROM participant_locations pl
         JOIN locations l ON l.id = pl.location_id
         ORDER BY l.name COLLATE NOCASE ASC`
      )
      .all(),
  ]);

  const caseMap = new Map();
  for (const row of caseLinksRes.results || []) {
    const pid = Number(row.participant_id);
    if (!caseMap.has(pid)) caseMap.set(pid, []);
    caseMap.get(pid).push({
      id: Number(row.case_id),
      projectTitle: row.project_title || `Case #${row.case_id}`,
      workflowStatus: row.workflow_status || "Nomination",
    });
  }

  const locMap = new Map();
  for (const row of locLinksRes.results || []) {
    const pid = Number(row.participant_id);
    if (!locMap.has(pid)) locMap.set(pid, []);
    const formatted = formatLocationRow(row);
    if (formatted) locMap.get(pid).push(formatted);
  }

  const list = (partsRes.results || []).map((row) => {
    const id = Number(row.id);
    return formatParticipantRow(row, locMap.get(id) || [], caseMap.get(id) || []);
  });

  return { list, totalCount: list.length };
}

export async function updateParticipant(db, body) {
  const partId = Number(body?.id);
  if (!partId || isNaN(partId)) {
    return { error: "Valid participant ID is required.", status: 400 };
  }

  const groupDesc = sanitizeString(body.groupDescription, 250);
  if (!groupDesc) {
    return { error: "Group description cannot be empty.", status: 400 };
  }

  const count = clampNumber(body.participantCount, 0, 10000000);
  const hours = clampNumber(body.engagementHours, 0, 10000);
  const engLocs = JSON.stringify(sanitizeStringArray(body.engagementLocations, 5));
  const recMethod = sanitizeString(body.recruitmentMethod, 100) || null;
  const recDesc = sanitizeString(body.recruitmentDescription, 1000) || null;
  const targetPop = sanitizeString(body.targetPopulation, 500) || null;
  const geoOrigin = sanitizeString(body.geographicOrigin, 500) || null;
  const engMethods = JSON.stringify(sanitizeStringArray(body.engagementMethods, 20));
  const learningOpts = JSON.stringify(sanitizeStringArray(body.learningFacilitationOptions, 5));
  const notes = sanitizeString(body.notes, 3000) || null;
  const now = new Date().toISOString();

  const upd = await db
    .prepare(
      `UPDATE participants
       SET group_description = ?, participant_count = ?, engagement_hours = ?,
           engagement_locations = ?, recruitment_method = ?, recruitment_description = ?,
           target_population = ?, geographic_origin = ?, engagement_methods = ?,
           learning_facilitation_options = ?, additional_notes = ?, updated_at = ?
       WHERE id = ?`
    )
    .bind(
      groupDesc,
      count,
      hours,
      engLocs,
      recMethod,
      recDesc,
      targetPop,
      geoOrigin,
      engMethods,
      learningOpts,
      notes,
      now,
      partId
    )
    .run();

  if (!upd?.meta?.changes) {
    return { error: "Participant group not found.", status: 404 };
  }

  if (Array.isArray(body.locations)) {
    const locIds = await resolveLocations(
      db,
      clampArray(body.locations, MAX_LOCATIONS_PER_PARTICIPANT)
    );
    await db.batch([
      db.prepare("DELETE FROM participant_locations WHERE participant_id = ?").bind(partId),
      ...locIds.map((lid) =>
        db
          .prepare(
            "INSERT OR IGNORE INTO participant_locations (participant_id, location_id) VALUES (?, ?)"
          )
          .bind(partId, lid)
      ),
    ]);
  }

  const [freshRow, locRes, caseRes] = await Promise.all([
    db.prepare("SELECT * FROM participants WHERE id = ?").bind(partId).first(),
    db
      .prepare(
        `SELECT l.id, l.name, l.latitude, l.longitude, l.country_code
         FROM participant_locations pl
         JOIN locations l ON l.id = pl.location_id
         WHERE pl.participant_id = ?
         ORDER BY l.name COLLATE NOCASE ASC`
      )
      .bind(partId)
      .all(),
    db
      .prepare(
        `SELECT c.id AS case_id, c.project_title, c.workflow_status
         FROM case_participants cp
         JOIN cases c ON c.id = cp.case_id
         WHERE cp.participant_id = ?
         ORDER BY c.id ASC`
      )
      .bind(partId)
      .all(),
  ]);

  const locations = (locRes.results || []).map(formatLocationRow).filter(Boolean);
  const cases = (caseRes.results || []).map((c) => ({
    id: Number(c.case_id),
    projectTitle: c.project_title || `Case #${c.case_id}`,
    workflowStatus: c.workflow_status || "Nomination",
  }));

  return { participant: formatParticipantRow(freshRow, locations, cases) };
}

function formatRelationshipList(parts) {
  if (parts.length <= 1) return parts[0] || "";
  if (parts.length === 2) return `${parts[0]} and ${parts[1]}`;
  return `${parts.slice(0, -1).join(", ")}, and ${parts[parts.length - 1]}`;
}

export async function deleteParticipant(db, rawPartId) {
  const partId = Number(rawPartId);
  if (!partId || isNaN(partId)) {
    return { error: "Valid participant ID is required.", status: 400 };
  }

  const [existing, caseCntRow, locCntRow] = await Promise.all([
    db.prepare("SELECT id, group_description FROM participants WHERE id = ?").bind(partId).first(),
    db
      .prepare("SELECT COUNT(*) AS cnt FROM case_participants WHERE participant_id = ?")
      .bind(partId)
      .first(),
    db
      .prepare("SELECT COUNT(*) AS cnt FROM participant_locations WHERE participant_id = ?")
      .bind(partId)
      .first(),
  ]);

  if (!existing) {
    return { error: "Participant group not found.", status: 404 };
  }

  const caseCount = Number(caseCntRow?.cnt || 0);
  const locationCount = Number(locCntRow?.cnt || 0);
  if (caseCount > 0 || locationCount > 0) {
    const parts = [];
    if (caseCount > 0) parts.push(`${caseCount} case${caseCount === 1 ? "" : "s"}`);
    if (locationCount > 0) parts.push(`${locationCount} location${locationCount === 1 ? "" : "s"}`);
    return {
      error: `Cannot delete participant group while still linked to ${formatRelationshipList(parts)}. Unlink all relationships first.`,
      status: 409,
      relationships: { cases: caseCount, locations: locationCount },
    };
  }

  const delRes = await db
    .prepare(
      `DELETE FROM participants
       WHERE id = ?
         AND NOT EXISTS (SELECT 1 FROM case_participants WHERE participant_id = ?)
         AND NOT EXISTS (SELECT 1 FROM participant_locations WHERE participant_id = ?)`
    )
    .bind(partId, partId, partId)
    .run();

  if (!delRes?.meta?.changes) {
    return {
      error: "Participant group is currently linked to another record and cannot be deleted.",
      status: 409,
    };
  }

  return { deleted: true, id: partId, groupDescription: existing.group_description };
}
