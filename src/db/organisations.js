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

const ALLOWED_ORG_TYPES = new Set([
  "Private sector",
  "Funder",
  "Public sector",
  "Non-profit",
  "Research",
  "Individual Donor",
]);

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
  const website = rawWeb && isValidHttpUrl(rawWeb) ? rawWeb : rawWeb ? null : null;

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
  return { organisation: orgMap.get(orgId) || { id: orgId, name, website: website || "", type: types, locations: [] } };
}
