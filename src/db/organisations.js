/**
 * D1 Repository: Organisations
 */

import {
  sanitizeString,
  sanitizeSearchQuery,
  isValidHttpUrl,
  parseJsonSafe,
} from "../utils/sanitize.js";
import { formatLocationRow, resolveLocations } from "./locations.js";

export const ORG_TYPE_OPTIONS = [
  "Private sector",
  "Funder",
  "Public sector",
  "Non-profit",
  "Research",
  "Individual Donor",
];

export const ALLOWED_ORG_TYPES = new Set(ORG_TYPE_OPTIONS);

function formatOrgRow(row, locations = []) {
  const types = parseJsonSafe(row.organisation_type, []);
  return {
    id: Number(row.id),
    name: sanitizeString(row.name || "Untitled Organisation", 200),
    website: sanitizeString(row.website_address || "", 255),
    type: Array.isArray(types) ? types : [],
    logo: parseJsonSafe(row.logo, []),
    locations,
  };
}

async function hydrateOrgLocations(db, orgIds) {
  const map = new Map();
  const uniqueIds = [...new Set((orgIds || []).map(Number).filter((id) => id && !isNaN(id)))];
  if (uniqueIds.length === 0) return map;

  const placeholders = uniqueIds.map(() => "?").join(",");
  const res = await db
    .prepare(
      `SELECT ol.organisation_id, l.id, l.name, l.latitude, l.longitude, l.country_code
       FROM organisation_locations ol
       JOIN locations l ON l.id = ol.location_id
       WHERE ol.organisation_id IN (${placeholders})
       ORDER BY l.name COLLATE NOCASE ASC`
    )
    .bind(...uniqueIds)
    .all();

  for (const row of res.results || []) {
    const oid = Number(row.organisation_id);
    if (!map.has(oid)) map.set(oid, []);
    map.get(oid).push(formatLocationRow(row));
  }
  return map;
}

export async function searchOrganisations(db, rawQuery) {
  const query = sanitizeSearchQuery(rawQuery);
  if (query.length < 2) {
    return {
      list: [],
      query,
      hasExactMatch: false,
      message: "Please enter at least 2 characters to search.",
    };
  }

  const pattern = `%${query}%`;
  const res = await db
    .prepare(
      `SELECT id, name, website_address, organisation_type, logo
       FROM organisations
       WHERE name LIKE ? COLLATE NOCASE
       ORDER BY name COLLATE NOCASE ASC
       LIMIT 25`
    )
    .bind(pattern)
    .all();

  const rows = res.results || [];
  const locMap = await hydrateOrgLocations(
    db,
    rows.map((r) => r.id)
  );
  const list = rows.map((row) => formatOrgRow(row, locMap.get(Number(row.id)) || []));
  const hasExactMatch = list.some(
    (org) => org.name.toLowerCase() === query.toLowerCase()
  );

  return { list, query, hasExactMatch };
}

export async function getOrganisationsByIds(db, orgIds) {
  const map = new Map();
  const uniqueIds = [...new Set((orgIds || []).map(Number).filter((id) => id && !isNaN(id)))];
  if (uniqueIds.length === 0) return map;

  const placeholders = uniqueIds.map(() => "?").join(",");
  const res = await db
    .prepare(
      `SELECT id, name, website_address, organisation_type, logo
       FROM organisations
       WHERE id IN (${placeholders})`
    )
    .bind(...uniqueIds)
    .all();

  const rows = res.results || [];
  const locMap = await hydrateOrgLocations(db, uniqueIds);
  for (const row of rows) {
    const id = Number(row.id);
    map.set(id, formatOrgRow(row, locMap.get(id) || []));
  }
  return map;
}

/**
 * Resolve an array of organisation inputs against D1 `organisations`,
 * creating new organisations (with optional main location) when no match exists.
 */
export async function resolveOrganisations(db, orgsList) {
  if (!Array.isArray(orgsList) || orgsList.length === 0) return [];
  const finalIds = [];

  for (const item of orgsList) {
    if (!item) continue;

    if (item.id && !isNaN(Number(item.id))) {
      finalIds.push(Number(item.id));
      continue;
    }

    const name = sanitizeString(
      typeof item === "string" ? item : item.name || item.Name || "",
      200
    );
    if (!name) continue;

    const existing = await db
      .prepare("SELECT id FROM organisations WHERE name = ? COLLATE NOCASE LIMIT 1")
      .bind(name)
      .first();

    if (existing?.id) {
      finalIds.push(Number(existing.id));
      continue;
    }

    const rawWeb = sanitizeString(item.website || item.Website || "", 255);
    const website = rawWeb && isValidHttpUrl(rawWeb) ? rawWeb : null;
    const rawTypes = Array.isArray(item.type)
      ? item.type
      : item.type
      ? [item.type]
      : [];
    const types = rawTypes
      .map((t) => sanitizeString(t, 60))
      .filter((t) => ALLOWED_ORG_TYPES.has(t));

    const now = new Date().toISOString();
    const insertRes = await db
      .prepare(
        `INSERT INTO organisations (name, website_address, organisation_type, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .bind(name, website, JSON.stringify(types), now, now)
      .run();

    const newOrgId = insertRes?.meta?.last_row_id;
    if (newOrgId) {
      finalIds.push(Number(newOrgId));

      const locInputs = [];
      if (item.mainLocation) locInputs.push(item.mainLocation);
      if (Array.isArray(item.locations)) locInputs.push(...item.locations);
      if (locInputs.length > 0) {
        const locIds = await resolveLocations(db, locInputs);
        if (locIds.length > 0) {
          await db.batch(
            locIds.map((lid) =>
              db
                .prepare(
                  `INSERT OR IGNORE INTO organisation_locations (organisation_id, location_id)
                   VALUES (?, ?)`
                )
                .bind(Number(newOrgId), lid)
            )
          );
        }
      }
    }
  }

  return [...new Set(finalIds.filter(Boolean))];
}

export async function listAllOrganisations(db) {
  const [orgsRes, locsRes, countsRes] = await Promise.all([
    db
      .prepare(
        `SELECT id, name, website_address, organisation_type, logo, created_at, updated_at
         FROM organisations
         ORDER BY name COLLATE NOCASE ASC`
      )
      .all(),
    db
      .prepare(
        `SELECT ol.organisation_id, l.id, l.name, l.latitude, l.longitude, l.country_code
         FROM organisation_locations ol
         JOIN locations l ON l.id = ol.location_id
         ORDER BY l.name COLLATE NOCASE ASC`
      )
      .all(),
    db
      .prepare(
        `SELECT organisation_id, COUNT(DISTINCT case_id) as case_count
         FROM case_organisations
         GROUP BY organisation_id`
      )
      .all(),
  ]);

  const locMap = new Map();
  for (const row of locsRes.results || []) {
    const oid = Number(row.organisation_id);
    if (!locMap.has(oid)) locMap.set(oid, []);
    locMap.get(oid).push(formatLocationRow(row));
  }

  const caseCountMap = new Map();
  for (const row of countsRes.results || []) {
    caseCountMap.set(Number(row.organisation_id), Number(row.case_count || 0));
  }

  const list = (orgsRes.results || []).map((row) => {
    const id = Number(row.id);
    return {
      ...formatOrgRow(row, locMap.get(id) || []),
      caseCount: caseCountMap.get(id) || 0,
      createdAt: row.created_at || null,
      updatedAt: row.updated_at || null,
    };
  });

  return { list, totalCount: list.length };
}

export async function createOrganisation(db, body) {
  const name = sanitizeString(body?.name, 200);
  if (!name) {
    return { error: "Organisation name cannot be empty.", status: 400 };
  }

  const rawWeb = sanitizeString(body?.website, 255);
  if (rawWeb && !isValidHttpUrl(rawWeb)) {
    return { error: "Website must be a valid http:// or https:// URL.", status: 400 };
  }
  const website = rawWeb || null;

  const duplicate = await db
    .prepare("SELECT id FROM organisations WHERE name = ? COLLATE NOCASE LIMIT 1")
    .bind(name)
    .first();
  if (duplicate?.id) {
    return { error: "An organisation with this name already exists.", status: 409 };
  }

  const rawTypes = Array.isArray(body?.type)
    ? body.type
    : typeof body?.type === "string" && body.type.trim()
    ? body.type.split(",").map((s) => s.trim())
    : [];
  const types = rawTypes.filter((t) => ALLOWED_ORG_TYPES.has(t));
  const now = new Date().toISOString();

  const insertRes = await db
    .prepare(
      `INSERT INTO organisations (name, website_address, organisation_type, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)`
    )
    .bind(name, website, JSON.stringify(types), now, now)
    .run();

  const newOrgId = Number(insertRes?.meta?.last_row_id);
  if (!newOrgId) {
    return { error: "Failed to create organisation.", status: 500 };
  }

  let desiredLocIds = [];
  if (body?.mainLocation && typeof body.mainLocation === "object") {
    desiredLocIds = await resolveLocations(db, [body.mainLocation]);
  } else if (body?.mainLocationId && !isNaN(Number(body.mainLocationId))) {
    desiredLocIds = [Number(body.mainLocationId)];
  }

  if (desiredLocIds.length > 0) {
    await db.batch(
      desiredLocIds.map((lid) =>
        db
          .prepare(
            `INSERT OR IGNORE INTO organisation_locations (organisation_id, location_id)
             VALUES (?, ?)`
          )
          .bind(newOrgId, lid)
      )
    );
  }

  const orgMap = await getOrganisationsByIds(db, [newOrgId]);
  const org = orgMap.get(newOrgId) || {
    id: newOrgId,
    name,
    website: website || "",
    type: types,
    logo: [],
    locations: [],
  };
  return {
    organisation: {
      ...org,
      caseCount: 0,
      createdAt: now,
      updatedAt: now,
    },
  };
}

export async function updateOrganisation(db, body) {
  const orgId = Number(body.id);
  if (!orgId || isNaN(orgId)) {
    return { error: "Valid organisation ID is required.", status: 400 };
  }

  const name = sanitizeString(body.name, 200);
  if (!name) {
    return { error: "Organisation title cannot be empty.", status: 400 };
  }

  const rawWeb = sanitizeString(body.website, 255);
  if (rawWeb && !isValidHttpUrl(rawWeb)) {
    return { error: "Website must be a valid http:// or https:// URL.", status: 400 };
  }
  const website = rawWeb || null;

  const rawTypes = Array.isArray(body.type)
    ? body.type
    : typeof body.type === "string" && body.type.trim()
    ? body.type.split(",").map((s) => s.trim())
    : [];
  const types = rawTypes.filter((t) => ALLOWED_ORG_TYPES.has(t));
  const now = new Date().toISOString();

  const updateRes = await db
    .prepare(
      `UPDATE organisations
       SET name = ?, website_address = ?, organisation_type = ?, updated_at = ?
       WHERE id = ?`
    )
    .bind(name, website, JSON.stringify(types), now, orgId)
    .run();

  if (!updateRes?.meta?.changes) {
    return { error: "Organisation not found.", status: 404 };
  }

  if (body.mainLocation !== undefined || body.mainLocationId !== undefined) {
    let desiredLocIds = [];
    if (body.mainLocation && typeof body.mainLocation === "object") {
      desiredLocIds = await resolveLocations(db, [body.mainLocation]);
    } else if (body.mainLocationId && !isNaN(Number(body.mainLocationId))) {
      desiredLocIds = [Number(body.mainLocationId)];
    }

    const stmts = [
      db.prepare("DELETE FROM organisation_locations WHERE organisation_id = ?").bind(orgId),
      ...desiredLocIds.map((lid) =>
        db
          .prepare(
            `INSERT OR IGNORE INTO organisation_locations (organisation_id, location_id)
             VALUES (?, ?)`
          )
          .bind(orgId, lid)
      ),
    ];
    await db.batch(stmts);
  }

  const orgMap = await getOrganisationsByIds(db, [orgId]);
  const org = orgMap.get(orgId) || { id: orgId, name, website: website || "", type: types, logo: [], locations: [] };
  return { organisation: { ...org, updatedAt: now } };
}

export async function getOrganisationUsage(db, rawOrgId) {
  const orgId = Number(rawOrgId);
  if (!orgId || isNaN(orgId)) {
    return { error: "Valid organisation ID is required.", status: 400 };
  }

  const res = await db
    .prepare(
      `SELECT c.id, c.project_title, c.workflow_status, c.curation_decision, co.role
       FROM case_organisations co
       JOIN cases c ON c.id = co.case_id
       WHERE co.organisation_id = ?
       ORDER BY c.updated_at DESC, c.id ASC`
    )
    .bind(orgId)
    .all();

  const byCase = new Map();
  for (const row of res.results || []) {
    const cid = Number(row.id);
    if (!byCase.has(cid)) {
      byCase.set(cid, {
        id: cid,
        projectTitle: row.project_title || `Case #${cid}`,
        workflowStatus: row.workflow_status || "Nomination",
        curationDecision: row.curation_decision || null,
        roles: [],
      });
    }
    if (row.role && !byCase.get(cid).roles.includes(row.role)) {
      byCase.get(cid).roles.push(row.role);
    }
  }

  return {
    organisationId: orgId,
    cases: Array.from(byCase.values()),
  };
}

function formatRelationshipList(parts) {
  if (parts.length <= 1) return parts[0] || "";
  if (parts.length === 2) return `${parts[0]} and ${parts[1]}`;
  return `${parts.slice(0, -1).join(", ")}, and ${parts[parts.length - 1]}`;
}

export async function deleteOrganisation(db, rawOrgId) {
  const orgId = Number(rawOrgId);
  if (!orgId || isNaN(orgId)) {
    return { error: "Valid organisation ID is required.", status: 400 };
  }

  const [existing, caseCntRow, locCntRow] = await Promise.all([
    db.prepare("SELECT id, name FROM organisations WHERE id = ?").bind(orgId).first(),
    db
      .prepare("SELECT COUNT(DISTINCT case_id) AS cnt FROM case_organisations WHERE organisation_id = ?")
      .bind(orgId)
      .first(),
    db
      .prepare("SELECT COUNT(*) AS cnt FROM organisation_locations WHERE organisation_id = ?")
      .bind(orgId)
      .first(),
  ]);

  if (!existing) {
    return { error: "Organisation not found.", status: 404 };
  }

  const caseCount = Number(caseCntRow?.cnt || 0);
  const locationCount = Number(locCntRow?.cnt || 0);
  if (caseCount > 0 || locationCount > 0) {
    const parts = [];
    if (caseCount > 0) parts.push(`${caseCount} case${caseCount === 1 ? "" : "s"}`);
    if (locationCount > 0) parts.push(`${locationCount} location${locationCount === 1 ? "" : "s"}`);
    return {
      error: `Cannot delete organisation while still linked to ${formatRelationshipList(parts)}. Unlink all relationships first.`,
      status: 409,
      relationships: { cases: caseCount, locations: locationCount },
    };
  }

  const delRes = await db
    .prepare(
      `DELETE FROM organisations
       WHERE id = ?
         AND NOT EXISTS (SELECT 1 FROM case_organisations WHERE organisation_id = ?)
         AND NOT EXISTS (SELECT 1 FROM organisation_locations WHERE organisation_id = ?)`
    )
    .bind(orgId, orgId, orgId)
    .run();

  if (!delRes?.meta?.changes) {
    return {
      error: "Organisation is currently linked to another record and cannot be deleted.",
      status: 409,
    };
  }

  return { deleted: true, id: orgId, name: existing.name };
}
