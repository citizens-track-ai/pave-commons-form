/**
 * D1 Repository: Locations
 */

import {
  sanitizeString,
  sanitizeSearchQuery,
  IGNORED_LOCATIONS,
} from "../utils/sanitize.js";

export function formatLocationRow(row) {
  if (!row) return null;
  const lat =
    row.latitude !== null && row.latitude !== undefined && row.latitude !== ""
      ? Number(row.latitude)
      : null;
  const lon =
    row.longitude !== null && row.longitude !== undefined && row.longitude !== ""
      ? Number(row.longitude)
      : null;
  return {
    id: Number(row.id),
    name: sanitizeString(row.name || "Unnamed Location", 200),
    latitude: lat !== null && !isNaN(lat) ? lat : null,
    longitude: lon !== null && !isNaN(lon) ? lon : null,
    countryCode: sanitizeString(row.country_code || "", 10),
  };
}

export async function searchLocations(db, rawQuery) {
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
      `SELECT id, name, latitude, longitude, country_code
       FROM locations
       WHERE name LIKE ? COLLATE NOCASE
       ORDER BY name COLLATE NOCASE ASC
       LIMIT 25`
    )
    .bind(pattern)
    .all();

  const list = (res.results || []).map(formatLocationRow);
  const hasExactMatch = list.some(
    (loc) => loc.name.toLowerCase() === query.toLowerCase()
  );

  return { list, query, hasExactMatch };
}

export async function getLocationsByIds(db, ids) {
  const uniqueIds = [...new Set((ids || []).map(Number).filter((id) => id && !isNaN(id)))];
  const map = new Map();
  if (uniqueIds.length === 0) return map;

  const placeholders = uniqueIds.map(() => "?").join(",");
  const res = await db
    .prepare(
      `SELECT id, name, latitude, longitude, country_code
       FROM locations
       WHERE id IN (${placeholders})`
    )
    .bind(...uniqueIds)
    .all();

  for (const row of res.results || []) {
    const loc = formatLocationRow(row);
    if (loc) map.set(loc.id, loc);
  }
  return map;
}

export async function geocodeLocationName(locationName, countryCode = "") {
  const clean = sanitizeString(locationName, 200);
  if (!clean || IGNORED_LOCATIONS.has(clean.toLowerCase())) {
    return null;
  }
  const cc = sanitizeString(countryCode || "", 10).toLowerCase();
  try {
    let nomUrl = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(clean)}&format=json&addressdetails=1&limit=1`;
    if (cc && cc.length === 2) {
      nomUrl += `&countrycodes=${encodeURIComponent(cc)}`;
    }
    const res = await fetch(nomUrl, {
      headers: {
        "User-Agent": "PAVE-Casebook-Geocoder/2.0 (connectedbydata.org)",
        Accept: "application/json",
      },
    });
    if (!res.ok) return null;
    const results = await res.json();
    if (Array.isArray(results) && results.length > 0) {
      const top = results[0];
      const lat = parseFloat(top.lat);
      const lon = parseFloat(top.lon);
      const resCc = (top.address?.country_code || cc || "").toUpperCase();
      return {
        latitude: !isNaN(lat) ? lat : null,
        longitude: !isNaN(lon) ? lon : null,
        countryCode: resCc,
      };
    }
  } catch (err) {
    console.warn(`Geocoding failed for '${clean}':`, err?.message || err);
  }
  return null;
}

/**
 * Resolve an array of location inputs ({ id?, name, latitude?, longitude?, countryCode? })
 * against D1 `locations`, creating missing entries (with best-effort geocoding).
 */
export async function resolveLocations(db, locationsList) {
  if (!Array.isArray(locationsList) || locationsList.length === 0) return [];
  const finalIds = [];

  for (const item of locationsList) {
    if (!item) continue;
    if (typeof item === "number" || (typeof item === "string" && /^\d+$/.test(item.trim()))) {
      finalIds.push(Number(item));
      continue;
    }

    const explicitId = item.id && !isNaN(Number(item.id)) ? Number(item.id) : null;
    if (explicitId) {
      finalIds.push(explicitId);
      continue;
    }

    const rawName = sanitizeString(
      typeof item === "string" ? item : item.name || item.Name || "",
      200
    );
    if (!rawName) continue;

    // Look up existing case-insensitive exact match
    const existing = await db
      .prepare("SELECT id FROM locations WHERE name = ? COLLATE NOCASE LIMIT 1")
      .bind(rawName)
      .first();

    if (existing?.id) {
      finalIds.push(Number(existing.id));
      continue;
    }

    let lat =
      item.latitude !== undefined && item.latitude !== null && item.latitude !== ""
        ? Number(item.latitude)
        : null;
    let lon =
      item.longitude !== undefined && item.longitude !== null && item.longitude !== ""
        ? Number(item.longitude)
        : null;
    let cc = sanitizeString(item.countryCode || "", 10).toUpperCase();

    if (lat !== null && isNaN(lat)) lat = null;
    if (lon !== null && isNaN(lon)) lon = null;

    if ((lat === null || lon === null) && !IGNORED_LOCATIONS.has(rawName.toLowerCase())) {
      const geo = await geocodeLocationName(rawName, cc);
      if (geo) {
        if (lat === null) lat = geo.latitude;
        if (lon === null) lon = geo.longitude;
        if (!cc && geo.countryCode) cc = geo.countryCode;
      }
    }

    const now = new Date().toISOString();
    const insertRes = await db
      .prepare(
        `INSERT INTO locations (name, latitude, longitude, country_code, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .bind(rawName, lat, lon, cc || null, now, now)
      .run();

    const newId = insertRes?.meta?.last_row_id;
    if (newId) finalIds.push(Number(newId));
  }

  return [...new Set(finalIds.filter(Boolean))];
}

function parseCoordinate(raw, min, max, label) {
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return { value: null };
  }
  const num = Number(raw);
  if (isNaN(num) || num < min || num > max) {
    return { error: `${label} must be a number between ${min} and ${max}.` };
  }
  return { value: num };
}

export async function listAllLocations(db) {
  const [locsRes, caseCountsRes, orgCountsRes, partCountsRes] = await Promise.all([
    db
      .prepare(
        `SELECT id, name, latitude, longitude, country_code, created_at, updated_at
         FROM locations
         ORDER BY name COLLATE NOCASE ASC`
      )
      .all(),
    db
      .prepare(
        `SELECT location_id, COUNT(DISTINCT case_id) as cnt
         FROM case_locations
         GROUP BY location_id`
      )
      .all(),
    db
      .prepare(
        `SELECT location_id, COUNT(DISTINCT organisation_id) as cnt
         FROM organisation_locations
         GROUP BY location_id`
      )
      .all(),
    db
      .prepare(
        `SELECT location_id, COUNT(DISTINCT participant_id) as cnt
         FROM participant_locations
         GROUP BY location_id`
      )
      .all(),
  ]);

  const caseMap = new Map();
  const orgMap = new Map();
  const partMap = new Map();
  for (const row of caseCountsRes.results || []) caseMap.set(Number(row.location_id), Number(row.cnt || 0));
  for (const row of orgCountsRes.results || []) orgMap.set(Number(row.location_id), Number(row.cnt || 0));
  for (const row of partCountsRes.results || []) partMap.set(Number(row.location_id), Number(row.cnt || 0));

  const list = (locsRes.results || []).map((row) => {
    const formatted = formatLocationRow(row);
    const caseCount = caseMap.get(formatted.id) || 0;
    const orgCount = orgMap.get(formatted.id) || 0;
    const participantCount = partMap.get(formatted.id) || 0;
    return {
      ...formatted,
      caseCount,
      orgCount,
      participantCount,
      totalUsage: caseCount + orgCount + participantCount,
      createdAt: row.created_at || null,
      updatedAt: row.updated_at || null,
    };
  });

  return { list, totalCount: list.length };
}

export async function createLocation(db, body) {
  const name = sanitizeString(body?.name, 200);
  if (!name) {
    return { error: "Location name cannot be empty.", status: 400 };
  }

  const duplicate = await db
    .prepare("SELECT id FROM locations WHERE name = ? COLLATE NOCASE LIMIT 1")
    .bind(name)
    .first();
  if (duplicate?.id) {
    return { error: "A location with this name already exists.", status: 409 };
  }

  const latParsed = parseCoordinate(body?.latitude, -90, 90, "Latitude");
  if (latParsed.error) return { error: latParsed.error, status: 400 };
  const lonParsed = parseCoordinate(body?.longitude, -180, 180, "Longitude");
  if (lonParsed.error) return { error: lonParsed.error, status: 400 };

  const rawCc = sanitizeString(body?.countryCode || "", 10);
  const countryCode = rawCc ? rawCc.toUpperCase() : null;
  const now = new Date().toISOString();

  const insertRes = await db
    .prepare(
      `INSERT INTO locations (name, latitude, longitude, country_code, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .bind(name, latParsed.value, lonParsed.value, countryCode, now, now)
    .run();

  const newId = Number(insertRes?.meta?.last_row_id);
  if (!newId) {
    return { error: "Failed to create location.", status: 500 };
  }

  return {
    location: {
      id: newId,
      name,
      latitude: latParsed.value,
      longitude: lonParsed.value,
      countryCode: countryCode || "",
      caseCount: 0,
      orgCount: 0,
      participantCount: 0,
      totalUsage: 0,
      createdAt: now,
      updatedAt: now,
    },
  };
}

export async function updateLocation(db, body) {
  const locId = Number(body.id);
  if (!locId || isNaN(locId)) {
    return { error: "Valid location ID is required.", status: 400 };
  }

  const name = sanitizeString(body.name, 200);
  if (!name) {
    return { error: "Location name cannot be empty.", status: 400 };
  }

  const latParsed = parseCoordinate(body.latitude, -90, 90, "Latitude");
  if (latParsed.error) return { error: latParsed.error, status: 400 };
  const lonParsed = parseCoordinate(body.longitude, -180, 180, "Longitude");
  if (lonParsed.error) return { error: lonParsed.error, status: 400 };

  const rawCc = sanitizeString(body.countryCode || "", 10);
  const countryCode = rawCc ? rawCc.toUpperCase() : null;
  const now = new Date().toISOString();

  const res = await db
    .prepare(
      `UPDATE locations
       SET name = ?, latitude = ?, longitude = ?, country_code = ?, updated_at = ?
       WHERE id = ?`
    )
    .bind(name, latParsed.value, lonParsed.value, countryCode, now, locId)
    .run();

  if (!res?.meta?.changes) {
    return { error: "Location not found.", status: 404 };
  }

  return {
    location: {
      id: locId,
      name,
      latitude: latParsed.value,
      longitude: lonParsed.value,
      countryCode: countryCode || "",
      updatedAt: now,
    },
  };
}

export async function getLocationUsage(db, rawLocationId) {
  const locationId = Number(rawLocationId);
  if (!locationId || isNaN(locationId)) {
    return { error: "Valid location ID is required.", status: 400 };
  }

  const [casesRes, orgsRes, partsRes] = await Promise.all([
    db
      .prepare(
        `SELECT c.id, c.project_title, c.workflow_status, c.curation_decision
         FROM case_locations cl
         JOIN cases c ON c.id = cl.case_id
         WHERE cl.location_id = ?
         ORDER BY c.updated_at DESC, c.id ASC`
      )
      .bind(locationId)
      .all(),
    db
      .prepare(
        `SELECT o.id, o.name, o.organisation_type
         FROM organisation_locations ol
         JOIN organisations o ON o.id = ol.organisation_id
         WHERE ol.location_id = ?
         ORDER BY o.name COLLATE NOCASE ASC`
      )
      .bind(locationId)
      .all(),
    db
      .prepare(
        `SELECT p.id, p.group_description, p.participant_count, p.recruitment_method,
                c.id AS case_id, c.project_title AS case_title
         FROM participant_locations pl
         JOIN participants p ON p.id = pl.participant_id
         LEFT JOIN case_participants cp ON cp.participant_id = p.id
         LEFT JOIN cases c ON c.id = cp.case_id
         WHERE pl.location_id = ?
         ORDER BY p.id ASC`
      )
      .bind(locationId)
      .all(),
  ]);

  const cases = (casesRes.results || []).map((c) => ({
    id: Number(c.id),
    projectTitle: c.project_title || `Case #${c.id}`,
    workflowStatus: c.workflow_status || "Nomination",
    curationDecision: c.curation_decision || null,
  }));

  const organisations = (orgsRes.results || []).map((o) => {
    let type = [];
    try {
      const parsed = JSON.parse(o.organisation_type || "[]");
      if (Array.isArray(parsed)) type = parsed;
    } catch (_) {}
    return {
      id: Number(o.id),
      name: o.name || `Organisation #${o.id}`,
      type,
    };
  });

  const partMap = new Map();
  for (const row of partsRes.results || []) {
    const pid = Number(row.id);
    if (!partMap.has(pid)) {
      partMap.set(pid, {
        id: pid,
        groupDescription: row.group_description || "Participant Group",
        participantCount:
          row.participant_count !== null && row.participant_count !== undefined
            ? Number(row.participant_count)
            : null,
        recruitmentMethod: row.recruitment_method || "",
        cases: [],
      });
    }
    if (row.case_id !== null && row.case_id !== undefined) {
      const cid = Number(row.case_id);
      const entry = partMap.get(pid);
      if (!entry.cases.some((c) => c.id === cid)) {
        entry.cases.push({
          id: cid,
          projectTitle: row.case_title || `Case #${cid}`,
        });
      }
    }
  }

  return {
    locationId,
    cases,
    organisations,
    participants: Array.from(partMap.values()),
  };
}

function formatRelationshipList(parts) {
  if (parts.length <= 1) return parts[0] || "";
  if (parts.length === 2) return `${parts[0]} and ${parts[1]}`;
  return `${parts.slice(0, -1).join(", ")}, and ${parts[parts.length - 1]}`;
}

export async function deleteLocation(db, rawLocationId) {
  const locationId = Number(rawLocationId);
  if (!locationId || isNaN(locationId)) {
    return { error: "Valid location ID is required.", status: 400 };
  }

  const [existing, caseCntRow, orgCntRow, partCntRow] = await Promise.all([
    db.prepare("SELECT id, name FROM locations WHERE id = ?").bind(locationId).first(),
    db
      .prepare("SELECT COUNT(*) AS cnt FROM case_locations WHERE location_id = ?")
      .bind(locationId)
      .first(),
    db
      .prepare("SELECT COUNT(*) AS cnt FROM organisation_locations WHERE location_id = ?")
      .bind(locationId)
      .first(),
    db
      .prepare("SELECT COUNT(*) AS cnt FROM participant_locations WHERE location_id = ?")
      .bind(locationId)
      .first(),
  ]);

  if (!existing) {
    return { error: "Location not found.", status: 404 };
  }

  const caseCount = Number(caseCntRow?.cnt || 0);
  const orgCount = Number(orgCntRow?.cnt || 0);
  const partCount = Number(partCntRow?.cnt || 0);
  if (caseCount > 0 || orgCount > 0 || partCount > 0) {
    const parts = [];
    if (caseCount > 0) parts.push(`${caseCount} case${caseCount === 1 ? "" : "s"}`);
    if (orgCount > 0) parts.push(`${orgCount} organisation${orgCount === 1 ? "" : "s"}`);
    if (partCount > 0) parts.push(`${partCount} participant${partCount === 1 ? "" : "s"}`);
    return {
      error: `Cannot delete location while still linked to ${formatRelationshipList(parts)}. Unlink all relationships first.`,
      status: 409,
      relationships: { cases: caseCount, organisations: orgCount, participants: partCount },
    };
  }

  const delRes = await db
    .prepare(
      `DELETE FROM locations
       WHERE id = ?
         AND NOT EXISTS (SELECT 1 FROM case_locations WHERE location_id = ?)
         AND NOT EXISTS (SELECT 1 FROM organisation_locations WHERE location_id = ?)
         AND NOT EXISTS (SELECT 1 FROM participant_locations WHERE location_id = ?)`
    )
    .bind(locationId, locationId, locationId, locationId)
    .run();

  if (!delRes?.meta?.changes) {
    return {
      error: "Location is currently linked to another record and cannot be deleted.",
      status: 409,
    };
  }

  return { deleted: true, id: locationId, name: existing.name };
}
