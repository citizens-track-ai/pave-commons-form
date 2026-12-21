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

export async function updateLocation(db, body) {
  const locId = Number(body.id);
  if (!locId || isNaN(locId)) {
    return { error: "Valid location ID is required.", status: 400 };
  }

  const name = sanitizeString(body.name, 200);
  if (!name) {
    return { error: "Location name cannot be empty.", status: 400 };
  }

  let latitude =
    body.latitude !== undefined && body.latitude !== null && body.latitude !== ""
      ? Number(body.latitude)
      : null;
  if (latitude !== null && isNaN(latitude)) latitude = null;

  let longitude =
    body.longitude !== undefined && body.longitude !== null && body.longitude !== ""
      ? Number(body.longitude)
      : null;
  if (longitude !== null && isNaN(longitude)) longitude = null;

  const rawCc = sanitizeString(body.countryCode || "", 10);
  const countryCode = rawCc ? rawCc.toUpperCase() : null;
  const now = new Date().toISOString();

  const res = await db
    .prepare(
      `UPDATE locations
       SET name = ?, latitude = ?, longitude = ?, country_code = ?, updated_at = ?
       WHERE id = ?`
    )
    .bind(name, latitude, longitude, countryCode, now, locId)
    .run();

  if (!res?.meta?.changes) {
    return { error: "Location not found.", status: 404 };
  }

  return {
    location: {
      id: locId,
      name,
      latitude,
      longitude,
      countryCode: countryCode || "",
    },
  };
}
