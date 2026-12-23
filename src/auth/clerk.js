/**
 * Clerk Authentication & Authorization Module for Cloudflare Workers
 *
 * Uses @clerk/backend with stateless JWT verification (zero Clerk API round-trips
 * per request) and dual-domain isolation:
 *   - Public host (`form.pavecasebook.org`): Clerk disabled, staff routes return 403
 *   - Admin host (`pave.tools.citizens-track.org`): Clerk enabled, shares SSO with
 *     primary domain `tools.citizens-track.org` on the Clerk Free plan
 *
 * RBAC is read from Custom Session Token claim `public_metadata.permissions`:
 *   - "pave:curator" -> SENIOR_STAFF (implies pave:editor)
 *   - "pave:editor"  -> STAFF
 *   - Authenticated Clerk user without either -> PUBLIC (403 on staff routes)
 */

import { createClerkClient, verifyToken } from "@clerk/backend";
import { PAVE_PERMISSIONS } from "../schema/caseFields.js";
import { normalizePermissions } from "../schema/policyEngine.js";

const DEFAULT_PUBLIC_ORIGIN = "https://form.pavecasebook.org";
const DEFAULT_ADMIN_ORIGIN = "https://pave.tools.citizens-track.org";

function getHostname(originOrUrl) {
  try {
    return new URL(originOrUrl).hostname.toLowerCase();
  } catch {
    return "";
  }
}

export function getPublicFormOrigin(env) {
  return (env?.PUBLIC_FORM_ORIGIN || DEFAULT_PUBLIC_ORIGIN).replace(/\/+$/, "");
}

export function getAdminOrigin(env) {
  return (env?.ADMIN_ORIGIN || DEFAULT_ADMIN_ORIGIN).replace(/\/+$/, "");
}

/**
 * Determine whether the incoming request is targeting the admin/staff hostname.
 * Localhost & *.workers.dev allow admin mode for dev/staging testing (supports ?mode=public).
 */
export function isAdminHost(url, env) {
  const host = url.hostname.toLowerCase();
  const publicHost = getHostname(getPublicFormOrigin(env));
  const adminHost = getHostname(getAdminOrigin(env));

  if (publicHost && host === publicHost) {
    return false;
  }

  if (adminHost && host === adminHost) {
    return true;
  }

  if (host === "localhost" || host === "127.0.0.1") {
    if (url.searchParams.get("mode") === "public") return false;
    return true;
  }

  // Staging / preview workers.dev hostnames allow both modes (respecting ?mode=public)
  if (host.endsWith(".workers.dev")) {
    if (url.searchParams.get("mode") === "public") return false;
    return true;
  }

  // Default to safe public mode for any unknown hostname
  return false;
}

export function getAuthorizedParties(env, reqUrl = null) {
  const raw = env?.CLERK_AUTHORIZED_PARTIES || "";
  const list = raw
    .split(/[,;\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  const parties =
    list.length > 0
      ? [...list]
      : [
          getAdminOrigin(env),
          "https://tools.citizens-track.org",
          "http://localhost:8787",
          "http://127.0.0.1:8787",
        ];

  if (reqUrl) {
    const host = (reqUrl.hostname || "").toLowerCase();
    if (host === "localhost" || host === "127.0.0.1") {
      const portPart = reqUrl.port ? `:${reqUrl.port}` : "";
      const candidates = [
        reqUrl.origin,
        `${reqUrl.protocol}//localhost${portPart}`,
        `${reqUrl.protocol}//127.0.0.1${portPart}`,
      ];
      for (const origin of candidates) {
        if (origin && !parties.includes(origin)) {
          parties.push(origin);
        }
      }
    }
  }

  return parties;
}

export function extractPavePermissions(claims) {
  const rawMeta =
    claims?.public_metadata ||
    claims?.publicMetadata ||
    claims?.metadata ||
    {};
  const allPerms = normalizePermissions(rawMeta?.permissions);
  const allowed = new Set([PAVE_PERMISSIONS.EDITOR, PAVE_PERMISSIONS.CURATOR]);
  return allPerms.filter((p) => allowed.has(p));
}

function buildDisplayName(claims, fallbackEmail) {
  const full = String(claims?.full_name || claims?.name || "").trim();
  if (full) return full;
  const first = String(claims?.first_name || "").trim();
  const last = String(claims?.last_name || "").trim();
  const joined = `${first} ${last}`.trim();
  if (joined) return joined;
  return fallbackEmail || "Staff User";
}

function unauthenticatedResult(reason, extras = {}) {
  return {
    isAuthenticated: false,
    clerkSignedIn: false,
    hasPaveAccess: false,
    canEdit: false,
    isCurator: false,
    permissions: [],
    user: null,
    reason,
    ...extras,
  };
}

/**
 * Convert an RSA public JWK into a standard SPKI PEM string using Web Crypto.
 */
export async function jwkToSpkiPem(jwk) {
  const key = await crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    true,
    ["verify"]
  );
  const spki = await crypto.subtle.exportKey("spki", key);
  const bytes = new Uint8Array(spki);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  const b64 = btoa(binary);
  const lines = b64.match(/.{1,64}/g) || [b64];
  return `-----BEGIN PUBLIC KEY-----\n${lines.join("\n")}\n-----END PUBLIC KEY-----`;
}

const JWKS_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
const jwksCache = new Map();

function deriveClerkFrontendApi(env) {
  const configured = (env?.CLERK_FRONTEND_API || "").trim().replace(/\/+$/, "");
  if (configured) return configured;
  const pk = (env?.CLERK_PUBLISHABLE_KEY || "").trim();
  const encoded = pk.split("_")[2];
  if (encoded) {
    try {
      const decoded = atob(encoded).replace(/\$$/, "");
      if (decoded) return `https://${decoded}`;
    } catch (_) {}
  }
  return "";
}

async function getPublicJwtKeys(env, { forceRefresh = false } = {}) {
  const rawPinned = (env?.CLERK_JWT_KEY || "").trim();
  if (rawPinned) {
    const normalized = rawPinned.replace(/\\n/g, "\n");
    const keys = normalized
      .split(/(?=-----BEGIN PUBLIC KEY-----)/)
      .map((k) => k.trim())
      .filter(Boolean);
    return { pems: keys.length > 0 ? keys : [normalized], source: "pinned" };
  }

  const frontendApi = deriveClerkFrontendApi(env);
  if (!frontendApi) return { pems: [], source: "none" };

  const jwksUrl = `${frontendApi}/.well-known/jwks.json`;
  const cached = jwksCache.get(jwksUrl);
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < JWKS_CACHE_TTL_MS) {
    return { pems: cached.pems, source: "jwks" };
  }

  const res = await fetch(jwksUrl, {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch Clerk JWKS from ${jwksUrl} (HTTP ${res.status})`);
  }
  const data = await res.json();
  const rsaKeys = Array.isArray(data?.keys)
    ? data.keys.filter((k) => k && k.kty === "RSA" && k.n && k.e)
    : [];
  if (rsaKeys.length === 0) {
    throw new Error(`No RSA public keys found in ${jwksUrl}`);
  }

  const pems = await Promise.all(rsaKeys.map((k) => jwkToSpkiPem(k)));
  jwksCache.set(jwksUrl, { pems, fetchedAt: Date.now() });
  return { pems, source: "jwks" };
}

/**
 * Extract Clerk session JWT from Authorization Bearer header or `__session` cookie.
 */
export function extractSessionToken(request) {
  const authHeader = request.headers.get("Authorization") || "";
  if (authHeader.toLowerCase().startsWith("bearer ")) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }

  const cookieHeader = request.headers.get("Cookie") || "";
  if (!cookieHeader) return "";

  const pairs = cookieHeader.split(";");
  let suffixedToken = "";
  for (const pair of pairs) {
    const eqIdx = pair.indexOf("=");
    if (eqIdx === -1) continue;
    const name = pair.slice(0, eqIdx).trim();
    const rawVal = pair.slice(eqIdx + 1).trim();
    if (!rawVal) continue;
    let val = rawVal;
    try {
      val = decodeURIComponent(rawVal);
    } catch (_) {}
    if (name === "__session") return val;
    if (!suffixedToken && name.startsWith("__session_")) suffixedToken = val;
  }
  return suffixedToken;
}

/**
 * Verify the caller's Clerk session token on admin hosts.
 * Uses public keys only (`CLERK_JWT_KEY` or cached `${CLERK_FRONTEND_API}/.well-known/jwks.json`).
 * `CLERK_SECRET_KEY` is optional and only used as a fallback if public keys are unavailable
 * or if a session token is missing custom claims (`public_metadata` / `email`).
 */
export async function verifyStaffUser(request, env, url) {
  const reqUrl = url || new URL(request.url);

  if (!isAdminHost(reqUrl, env)) {
    return unauthenticatedResult(
      "Staff authentication is only available on the admin domain.",
      { wrongHost: true }
    );
  }

  const frontendApi = deriveClerkFrontendApi(env);
  if (!env?.CLERK_JWT_KEY && !frontendApi && !env?.CLERK_SECRET_KEY) {
    return unauthenticatedResult(
      "Clerk authentication is not configured on this server (missing CLERK_FRONTEND_API / CLERK_JWT_KEY)."
    );
  }

  const sessionToken = extractSessionToken(request);
  if (!sessionToken) {
    return unauthenticatedResult("Please sign in to continue.");
  }

  const authorizedParties = getAuthorizedParties(env, reqUrl);
  let claims = null;

  try {
    let keyResult = { pems: [], source: "none" };
    try {
      keyResult = await getPublicJwtKeys(env);
    } catch (jwksErr) {
      if (!env?.CLERK_SECRET_KEY) throw jwksErr;
      console.warn("Public JWKS fetch failed; falling back to CLERK_SECRET_KEY:", jwksErr?.message || jwksErr);
    }

    if (keyResult.pems.length > 0) {
      try {
        claims = await verifyToken(sessionToken, {
          jwtKey: keyResult.pems,
          authorizedParties,
        });
      } catch (verifyErr) {
        // Retry once with refreshed JWKS in case Clerk rotated signing keys
        if (keyResult.source === "jwks") {
          const refreshed = await getPublicJwtKeys(env, { forceRefresh: true });
          claims = await verifyToken(sessionToken, {
            jwtKey: refreshed.pems,
            authorizedParties,
          });
        } else {
          throw verifyErr;
        }
      }
    } else if (env?.CLERK_SECRET_KEY) {
      claims = await verifyToken(sessionToken, {
        secretKey: env.CLERK_SECRET_KEY,
        authorizedParties,
      });
    }
  } catch (err) {
    console.warn("Clerk token verification failed:", err?.message || err);
    return unauthenticatedResult("Invalid or expired session token. Please sign in again.");
  }

  if (!claims || !claims.sub) {
    return unauthenticatedResult("Please sign in to continue.");
  }

  const userId = String(claims.sub);
  let email = String(claims.email || claims.primary_email_address || "").trim().toLowerCase();
  let displayName = buildDisplayName(claims, email);
  let avatarUrl = String(claims.image_url || claims.picture || "").trim() || null;
  let permissions = extractPavePermissions(claims);

  // Optional fallback lookup ONLY when CLERK_SECRET_KEY is configured and token lacks claims
  if (env?.CLERK_SECRET_KEY && (claims.public_metadata === undefined || !email)) {
    try {
      const clerkClient = createClerkClient({
        secretKey: env.CLERK_SECRET_KEY,
        publishableKey: env.CLERK_PUBLISHABLE_KEY || undefined,
      });
      const clerkUser = await clerkClient.users.getUser(userId);
      const primaryEmail =
        clerkUser.emailAddresses?.find((e) => e.id === clerkUser.primaryEmailAddressId)
          ?.emailAddress ||
        clerkUser.emailAddresses?.[0]?.emailAddress ||
        "";
      email = primaryEmail.toLowerCase();
      displayName =
        [clerkUser.firstName, clerkUser.lastName].filter(Boolean).join(" ").trim() ||
        email ||
        "Staff User";
      avatarUrl = clerkUser.imageUrl || null;
      permissions = extractPavePermissions({ public_metadata: clerkUser.publicMetadata });
    } catch (lookupErr) {
      console.warn("Clerk user fallback lookup failed:", lookupErr?.message || lookupErr);
    }
  }

  const isCurator = permissions.includes(PAVE_PERMISSIONS.CURATOR);
  const isEditor = permissions.includes(PAVE_PERMISSIONS.EDITOR) || isCurator;
  const hasPaveAccess = isEditor || isCurator;

  const userObj = {
    id: userId,
    email,
    displayName,
    avatarUrl,
    permissions,
    isCurator,
    role: isCurator ? PAVE_PERMISSIONS.CURATOR : isEditor ? PAVE_PERMISSIONS.EDITOR : "none",
  };

  if (!hasPaveAccess) {
    return unauthenticatedResult(
      `Signed in as ${email || userId}, but your account does not have pave:editor or pave:curator access.`,
      {
        clerkSignedIn: true,
        hasPaveAccess: false,
        user: userObj,
      }
    );
  }

  return {
    isAuthenticated: true,
    clerkSignedIn: true,
    hasPaveAccess: true,
    canEdit: true,
    isCurator,
    permissions,
    user: userObj,
    reason: null,
  };
}

/**
 * Upsert an authenticated Clerk staff user into D1 `users`.
 * If a historical `legacy:<id>` placeholder exists with the same email, migrate
 * its `case_assignees` rows to the real Clerk user ID cleanly.
 */
export async function upsertUserInD1(db, user) {
  if (!db || !user || !user.id) return;
  const now = new Date().toISOString();
  const email = user.email ? String(user.email).trim().toLowerCase() : null;
  const displayName = user.displayName || email || user.id;
  const avatarUrl = user.avatarUrl || null;
  const permissionsJson = JSON.stringify(normalizePermissions(user.permissions));

  try {
    // Check for existing legacy placeholder row with matching email
    if (email) {
      const existingByEmail = await db
        .prepare("SELECT clerk_user_id, legacy_nocodb_user_id FROM users WHERE email = ? COLLATE NOCASE")
        .bind(email)
        .first();

      if (existingByEmail && existingByEmail.clerk_user_id !== user.id) {
        const legacyId = existingByEmail.clerk_user_id;
        const legacyNocoId = existingByEmail.legacy_nocodb_user_id || null;
        await db.batch([
          db
            .prepare(
              `INSERT INTO users (clerk_user_id, email, display_name, avatar_url, permissions_json, legacy_nocodb_user_id, is_active, updated_at)
               VALUES (?, NULL, ?, ?, ?, ?, 1, ?)
               ON CONFLICT(clerk_user_id) DO UPDATE SET
                 display_name = excluded.display_name,
                 avatar_url = excluded.avatar_url,
                 permissions_json = excluded.permissions_json,
                 legacy_nocodb_user_id = COALESCE(excluded.legacy_nocodb_user_id, users.legacy_nocodb_user_id),
                 is_active = 1,
                 updated_at = excluded.updated_at`
            )
            .bind(user.id, displayName, avatarUrl, permissionsJson, legacyNocoId, now),
          db
            .prepare(
              `INSERT OR IGNORE INTO case_assignees (case_id, clerk_user_id)
               SELECT case_id, ? FROM case_assignees WHERE clerk_user_id = ?`
            )
            .bind(user.id, legacyId),
          db.prepare("DELETE FROM case_assignees WHERE clerk_user_id = ?").bind(legacyId),
          db.prepare("DELETE FROM users WHERE clerk_user_id = ?").bind(legacyId),
          db.prepare("UPDATE users SET email = ? WHERE clerk_user_id = ?").bind(email, user.id),
        ]);
        return;
      }
    }

    await db
      .prepare(
        `INSERT INTO users (clerk_user_id, email, display_name, avatar_url, permissions_json, is_active, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?)
         ON CONFLICT(clerk_user_id) DO UPDATE SET
           email = COALESCE(excluded.email, users.email),
           display_name = excluded.display_name,
           avatar_url = COALESCE(excluded.avatar_url, users.avatar_url),
           permissions_json = excluded.permissions_json,
           is_active = 1,
           updated_at = excluded.updated_at`
      )
      .bind(user.id, email, displayName, avatarUrl, permissionsJson, now)
      .run();
  } catch (err) {
    console.warn("Failed to upsert Clerk user into D1:", err?.message || err);
  }
}

/**
 * List assignable staff users from D1 `users`.
 */
export async function listAssignableUsers(db) {
  if (!db) return [];
  const res = await db
    .prepare(
      `SELECT clerk_user_id, email, display_name, avatar_url, permissions_json
       FROM users
       WHERE is_active = 1
       ORDER BY COALESCE(display_name, email, clerk_user_id) COLLATE NOCASE ASC`
    )
    .all();

  return (res.results || []).map((row) => ({
    id: row.clerk_user_id,
    email: row.email || "",
    displayName: row.display_name || row.email || row.clerk_user_id,
    avatarUrl: row.avatar_url || null,
    permissions: (() => {
      try {
        return JSON.parse(row.permissions_json || "[]");
      } catch {
        return [];
      }
    })(),
  }));
}

/**
 * Curator-only helper to pull all Clerk users holding PAVE permissions into D1 `users`.
 */
export async function syncClerkUsersToD1(env) {
  if (!env?.CLERK_SECRET_KEY || !env?.DB) {
    throw new Error("CLERK_SECRET_KEY and DB binding are required.");
  }
  const clerkClient = createClerkClient({
    secretKey: env.CLERK_SECRET_KEY,
    publishableKey: env.CLERK_PUBLISHABLE_KEY || undefined,
  });

  let offset = 0;
  const limit = 100;
  let synced = 0;
  let scanned = 0;

  while (offset < 1000) {
    const response = await clerkClient.users.getUserList({ limit, offset });
    const users = response?.data || (Array.isArray(response) ? response : []);
    if (users.length === 0) break;

    for (const u of users) {
      scanned++;
      const perms = extractPavePermissions({ public_metadata: u.publicMetadata });
      if (perms.length === 0) continue;
      const primaryEmail =
        u.emailAddresses?.find((e) => e.id === u.primaryEmailAddressId)?.emailAddress ||
        u.emailAddresses?.[0]?.emailAddress ||
        "";
      const displayName =
        [u.firstName, u.lastName].filter(Boolean).join(" ").trim() || primaryEmail || u.id;
      await upsertUserInD1(env.DB, {
        id: u.id,
        email: primaryEmail.toLowerCase(),
        displayName,
        avatarUrl: u.imageUrl || null,
        permissions: perms,
      });
      synced++;
    }

    if (users.length < limit) break;
    offset += limit;
  }

  return { scanned, synced };
}
