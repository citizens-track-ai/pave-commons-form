/**
 * Cloudflare Worker for PAVE Case Book (D1 + R2 + Clerk)
 *
 * Single Worker serving two hostnames cleanly:
 *   - Public / Submitter host (`form.pavecasebook.org`):
 *       No Clerk JS, /kanban redirects 302 -> admin origin, staff APIs blocked (403)
 *   - Admin / Staff host (`pave.tools.citizens-track.org`):
 *       Clerk auth sharing session cookies with `tools.citizens-track.org` (Free plan),
 *       RBAC via Clerk public_metadata.permissions: ["pave:editor", "pave:curator"]
 */

import { EmailMessage } from "cloudflare:email";
import { PERMISSION_TIERS } from "./schema/caseFields.js";
import {
  getUserNotificationPrefs,
  setUserNotificationPrefs,
  notifyNewSubmission,
  sendTestNotification,
} from "./email/notifications.js";
import { resolveActorRole } from "./schema/policyEngine.js";
import {
  isAdminHost,
  getPublicFormOrigin,
  getAdminOrigin,
  verifyStaffUser,
  upsertUserInD1,
  listAssignableUsers,
  syncClerkUsersToD1,
} from "./auth/clerk.js";
import { handleFileUpload, handleServeFile } from "./storage/r2.js";
import {
  searchOrganisations,
  listAllOrganisations,
  createOrganisation,
  updateOrganisation,
  deleteOrganisation,
  getOrganisationUsage,
} from "./db/organisations.js";
import {
  searchLocations,
  listAllLocations,
  createLocation,
  geocodeLocationName,
  updateLocation,
  deleteLocation,
  getLocationUsage,
} from "./db/locations.js";
import {
  listAllParticipants,
  updateParticipant,
  deleteParticipant,
} from "./db/participants.js";
import {
  listTasks,
  createTask,
  updateTask,
  deleteTask,
} from "./db/tasks.js";
import {
  recordEditKeyEvent,
  listEditKeyEvents,
  regenerateCaseEditKey,
} from "./db/editKeys.js";
import {
  getCaseRawById,
  getCaseRawByEditKey,
  hydrateCaseRelations,
  serializeFullCase,
  listKanbanCases,
  updateCaseWorkflow,
  saveCase,
} from "./db/cases.js";
import {
  getCommentsAndRevisions,
  addCaseComment,
  insertRevisionStatement,
} from "./db/activity.js";
import {
  buildCasePublishBundle,
  computeCasePublishStatus,
} from "./publish/jekyllSerializer.js";
import {
  getPublishConfig,
  evaluateTokenStatus,
  readBranchManifest,
  getLatestStagingBuild,
  commitFilesToBranch,
  triggerStagingRebuild,
} from "./publish/githubPublisher.js";
import {
  heartbeatPresence,
  clearPresence,
} from "./db/presence.js";
import {
  exportCasesAsCsv,
  exportCasesAsJson,
} from "./db/export.js";
import {
  MAX_PAYLOAD_BYTES,
  sanitizeString,
  getCorsHeaders,
  jsonResponse,
} from "./utils/sanitize.js";

function createCloudflareEmailSender(env) {
  if (!env?.SEND_EMAIL) return null;
  return async (from, to, rawMime) => {
    const msg = new EmailMessage(from, to, rawMime);
    await env.SEND_EMAIL.send(msg);
  };
}

function staffAuthErrorStatus(staff) {
  if (staff.wrongHost) return 403;
  if (staff.clerkSignedIn && !staff.hasPaveAccess) return 403;
  return 401;
}

function buildStaffPayload(staff, actorRole, assignableUsers = undefined) {
  return {
    authenticated: true,
    clerkSignedIn: true,
    hasPaveAccess: true,
    canEdit: Boolean(staff.canEdit),
    isCurator: Boolean(staff.isCurator),
    isSeniorStaff: actorRole === PERMISSION_TIERS.SENIOR_STAFF,
    actorRole,
    permissions: staff.permissions || [],
    user: {
      ...staff.user,
      isCurator: Boolean(staff.isCurator),
      isSeniorStaff: actorRole === PERMISSION_TIERS.SENIOR_STAFF,
      actorRole,
    },
    ...(assignableUsers !== undefined ? { assignableUsers } : {}),
  };
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const corsHeaders = getCorsHeaders(request);

    if (request.method === "OPTIONS") {
      return new Response(null, { headers: corsHeaders });
    }

    if (url.pathname === "/favicon.ico") {
      return new Response(null, { status: 204 });
    }

    const adminHost = isAdminHost(url, env);
    const publicFormOrigin = getPublicFormOrigin(env);
    const adminOrigin = getAdminOrigin(env);

    // Ensure D1 binding is present for API requests
    if (url.pathname.startsWith("/api/") && url.pathname !== "/api/config" && !url.pathname.startsWith("/api/files/") && url.pathname !== "/api/upload" && !env.DB) {
      return jsonResponse(
        { error: "Database configuration error (missing DB binding)." },
        500,
        corsHeaders
      );
    }

    try {
      // -------------------------------------------------------------------
      // 1. Runtime Public Config (drives Clerk loading on admin host only)
      // -------------------------------------------------------------------
      if (url.pathname === "/api/config" && request.method === "GET") {
        const clerkEnabled = adminHost && Boolean(env.CLERK_PUBLISHABLE_KEY);
        const isLocalHost = url.hostname === "localhost" || url.hostname === "127.0.0.1";
        const appEnv = isLocalHost ? "local" : env.APP_ENV || "production";
        return jsonResponse(
          {
            mode: adminHost ? "admin" : "public",
            environment: appEnv,
            clerkEnabled,
            clerkPublishableKey: clerkEnabled ? env.CLERK_PUBLISHABLE_KEY : null,
            clerkFrontendApi: clerkEnabled ? env.CLERK_FRONTEND_API || null : null,
            publicFormOrigin,
            adminOrigin,
          },
          200,
          { ...corsHeaders, "Cache-Control": "no-store" }
        );
      }

      // -------------------------------------------------------------------
      // 2. Staff Auth Profile & User Directory Sync (admin host only)
      // -------------------------------------------------------------------
      if (url.pathname === "/api/auth/me" && request.method === "GET") {
        if (!adminHost) {
          return jsonResponse(
            { authenticated: false, error: "Staff sign-in is only available on the admin domain." },
            403,
            corsHeaders
          );
        }
        const staff = await verifyStaffUser(request, env, url);
        if (!staff.isAuthenticated) {
          return jsonResponse(
            {
              authenticated: false,
              clerkSignedIn: Boolean(staff.clerkSignedIn),
              hasPaveAccess: false,
              user: staff.clerkSignedIn ? staff.user : null,
              error: staff.reason || "Unauthorized",
            },
            staffAuthErrorStatus(staff),
            corsHeaders
          );
        }

        await upsertUserInD1(env.DB, staff.user);
        const actorRole = resolveActorRole({ staff, isSubmitter: false });
        const assignableUsers = await listAssignableUsers(env.DB);
        return jsonResponse(
          buildStaffPayload(staff, actorRole, assignableUsers),
          200,
          corsHeaders
        );
      }

      if (url.pathname === "/api/admin/sync-users" && request.method === "POST") {
        if (!adminHost) {
          return jsonResponse({ error: "Admin host required." }, 403, corsHeaders);
        }
        const staff = await verifyStaffUser(request, env, url);
        if (!staff.isAuthenticated) {
          return jsonResponse({ error: staff.reason }, staffAuthErrorStatus(staff), corsHeaders);
        }
        if (!staff.isCurator) {
          return jsonResponse(
            { error: "Curator permission (pave:curator) is required to sync users." },
            403,
            corsHeaders
          );
        }
        if (!env.CLERK_SECRET_KEY) {
          return jsonResponse(
            { error: "CLERK_SECRET_KEY is not configured. Staff users are automatically synced to D1 when they sign in." },
            501,
            corsHeaders
          );
        }
        const stats = await syncClerkUsersToD1(env);
        const assignableUsers = await listAssignableUsers(env.DB);
        return jsonResponse({ success: true, ...stats, assignableUsers }, 200, corsHeaders);
      }

      // -------------------------------------------------------------------
      // 2b. Staff Email Notification Preferences & Test Send
      // -------------------------------------------------------------------
      if (url.pathname === "/api/notifications/prefs" && (request.method === "GET" || request.method === "PATCH")) {
        const staff = await verifyStaffUser(request, env, url);
        if (!staff.isAuthenticated) {
          return jsonResponse({ error: staff.reason }, staffAuthErrorStatus(staff), corsHeaders);
        }
        await upsertUserInD1(env.DB, staff.user);

        if (request.method === "GET") {
          const prefs = await getUserNotificationPrefs(env.DB, staff.user.id, staff.user.email);
          return jsonResponse(
            {
              ...prefs,
              email: staff.user.email || "",
              fromAddress: env.NOTIFICATION_FROM || "notifications@pavecasebook.org",
              notificationsEnabled: String(env.NOTIFICATIONS_ENABLED || "").toLowerCase() === "true",
            },
            200,
            { ...corsHeaders, "Cache-Control": "no-store" }
          );
        }

        let body;
        try {
          body = await request.json();
        } catch {
          return jsonResponse({ error: "Invalid JSON body." }, 400, corsHeaders);
        }
        if (typeof body?.notifyNewSubmissions !== "boolean") {
          return jsonResponse({ error: "notifyNewSubmissions boolean is required." }, 400, corsHeaders);
        }
        const updated = await setUserNotificationPrefs(env.DB, staff.user.id, {
          notifyNewSubmissions: body.notifyNewSubmissions,
        });
        return jsonResponse(
          { success: true, ...updated, email: staff.user.email || "" },
          200,
          corsHeaders
        );
      }

      if (url.pathname === "/api/notifications/test" && request.method === "POST") {
        const staff = await verifyStaffUser(request, env, url);
        if (!staff.isAuthenticated) {
          return jsonResponse({ error: staff.reason }, staffAuthErrorStatus(staff), corsHeaders);
        }
        await upsertUserInD1(env.DB, staff.user);
        const sendRawEmail = createCloudflareEmailSender(env);
        const testRes = await sendTestNotification({
          db: env.DB,
          env,
          sendRawEmail,
          user: staff.user,
        });
        if (testRes.error) {
          return jsonResponse({ error: testRes.error }, testRes.status || 502, corsHeaders);
        }
        return jsonResponse(testRes, 200, corsHeaders);
      }

      // -------------------------------------------------------------------
      // 3. Organisations & Locations Search / Update
      // -------------------------------------------------------------------
      if (url.pathname === "/api/organisations" && request.method === "GET") {
        const result = await searchOrganisations(env.DB, url.searchParams.get("q") || "");
        return jsonResponse(result, 200, {
          ...corsHeaders,
          "Cache-Control": "public, max-age=60",
        });
      }

      if (url.pathname === "/api/organisations/update" && (request.method === "POST" || request.method === "PATCH")) {
        const staff = await verifyStaffUser(request, env, url);
        if (!staff.isAuthenticated) {
          return jsonResponse({ error: staff.reason }, staffAuthErrorStatus(staff), corsHeaders);
        }
        let body;
        try {
          body = await request.json();
        } catch {
          return jsonResponse({ error: "Invalid JSON body." }, 400, corsHeaders);
        }
        const res = await updateOrganisation(env.DB, body);
        if (res.error) return jsonResponse({ error: res.error }, res.status || 400, corsHeaders);
        return jsonResponse({ success: true, organisation: res.organisation }, 200, corsHeaders);
      }

      if (url.pathname === "/api/locations" && request.method === "GET") {
        const query = url.searchParams.get("q") || "";
        if (url.searchParams.get("geocode") === "1") {
          const countryCode = url.searchParams.get("countryCode") || url.searchParams.get("cc") || "";
          const geocoded = await geocodeLocationName(query, countryCode);
          return jsonResponse(
            { query, countryCode, geocoded },
            200,
            { ...corsHeaders, "Cache-Control": "public, max-age=300" }
          );
        }
        const result = await searchLocations(env.DB, query);
        return jsonResponse(result, 200, {
          ...corsHeaders,
          "Cache-Control": "public, max-age=60",
        });
      }

      if (url.pathname === "/api/locations/update" && (request.method === "POST" || request.method === "PATCH")) {
        const staff = await verifyStaffUser(request, env, url);
        if (!staff.isAuthenticated) {
          return jsonResponse({ error: staff.reason }, staffAuthErrorStatus(staff), corsHeaders);
        }
        let body;
        try {
          body = await request.json();
        } catch {
          return jsonResponse({ error: "Invalid JSON body." }, 400, corsHeaders);
        }
        const res = await updateLocation(env.DB, body);
        if (res.error) return jsonResponse({ error: res.error }, res.status || 400, corsHeaders);
        return jsonResponse({ success: true, location: res.location }, 200, corsHeaders);
      }

      // Admin reference-data management endpoints (admin host + staff only)
      if (url.pathname === "/api/admin/organisations" && request.method === "GET") {
        const staff = await verifyStaffUser(request, env, url);
        if (!staff.isAuthenticated) {
          return jsonResponse({ error: staff.reason }, staffAuthErrorStatus(staff), corsHeaders);
        }
        const data = await listAllOrganisations(env.DB);
        return jsonResponse(data, 200, { ...corsHeaders, "Cache-Control": "no-store" });
      }

      if (url.pathname === "/api/admin/organisations" && request.method === "POST") {
        const staff = await verifyStaffUser(request, env, url);
        if (!staff.isAuthenticated) {
          return jsonResponse({ error: staff.reason }, staffAuthErrorStatus(staff), corsHeaders);
        }
        let body;
        try {
          body = await request.json();
        } catch {
          return jsonResponse({ error: "Invalid JSON body." }, 400, corsHeaders);
        }
        const res = await createOrganisation(env.DB, body);
        if (res.error) return jsonResponse({ error: res.error }, res.status || 400, corsHeaders);
        return jsonResponse({ success: true, organisation: res.organisation }, 201, corsHeaders);
      }

      if (url.pathname === "/api/admin/locations" && request.method === "GET") {
        const staff = await verifyStaffUser(request, env, url);
        if (!staff.isAuthenticated) {
          return jsonResponse({ error: staff.reason }, staffAuthErrorStatus(staff), corsHeaders);
        }
        const data = await listAllLocations(env.DB);
        return jsonResponse(data, 200, { ...corsHeaders, "Cache-Control": "no-store" });
      }

      if (url.pathname === "/api/admin/locations" && request.method === "POST") {
        const staff = await verifyStaffUser(request, env, url);
        if (!staff.isAuthenticated) {
          return jsonResponse({ error: staff.reason }, staffAuthErrorStatus(staff), corsHeaders);
        }
        let body;
        try {
          body = await request.json();
        } catch {
          return jsonResponse({ error: "Invalid JSON body." }, 400, corsHeaders);
        }
        const res = await createLocation(env.DB, body);
        if (res.error) return jsonResponse({ error: res.error }, res.status || 400, corsHeaders);
        return jsonResponse({ success: true, location: res.location }, 201, corsHeaders);
      }

      if (url.pathname === "/api/admin/organisations/usage" && request.method === "GET") {
        const staff = await verifyStaffUser(request, env, url);
        if (!staff.isAuthenticated) {
          return jsonResponse({ error: staff.reason }, staffAuthErrorStatus(staff), corsHeaders);
        }
        const res = await getOrganisationUsage(env.DB, url.searchParams.get("id"));
        if (res.error) return jsonResponse({ error: res.error }, res.status || 400, corsHeaders);
        return jsonResponse(res, 200, { ...corsHeaders, "Cache-Control": "no-store" });
      }

      if (url.pathname === "/api/admin/locations/usage" && request.method === "GET") {
        const staff = await verifyStaffUser(request, env, url);
        if (!staff.isAuthenticated) {
          return jsonResponse({ error: staff.reason }, staffAuthErrorStatus(staff), corsHeaders);
        }
        const res = await getLocationUsage(env.DB, url.searchParams.get("id"));
        if (res.error) return jsonResponse({ error: res.error }, res.status || 400, corsHeaders);
        return jsonResponse(res, 200, { ...corsHeaders, "Cache-Control": "no-store" });
      }

      if (url.pathname === "/api/admin/participants" && request.method === "GET") {
        const staff = await verifyStaffUser(request, env, url);
        if (!staff.isAuthenticated) {
          return jsonResponse({ error: staff.reason }, staffAuthErrorStatus(staff), corsHeaders);
        }
        const data = await listAllParticipants(env.DB);
        return jsonResponse(data, 200, { ...corsHeaders, "Cache-Control": "no-store" });
      }

      if (url.pathname === "/api/admin/organisations" && request.method === "DELETE") {
        const staff = await verifyStaffUser(request, env, url);
        if (!staff.isAuthenticated) {
          return jsonResponse({ error: staff.reason }, staffAuthErrorStatus(staff), corsHeaders);
        }
        let targetId = url.searchParams.get("id");
        if (!targetId) {
          const body = await request.json().catch(() => ({}));
          targetId = body?.id;
        }
        const res = await deleteOrganisation(env.DB, targetId);
        if (res.error) {
          return jsonResponse(
            { error: res.error, ...(res.relationships ? { relationships: res.relationships } : {}) },
            res.status || 400,
            corsHeaders
          );
        }
        return jsonResponse({ success: true, ...res }, 200, corsHeaders);
      }

      if (url.pathname === "/api/admin/locations" && request.method === "DELETE") {
        const staff = await verifyStaffUser(request, env, url);
        if (!staff.isAuthenticated) {
          return jsonResponse({ error: staff.reason }, staffAuthErrorStatus(staff), corsHeaders);
        }
        let targetId = url.searchParams.get("id");
        if (!targetId) {
          const body = await request.json().catch(() => ({}));
          targetId = body?.id;
        }
        const res = await deleteLocation(env.DB, targetId);
        if (res.error) {
          return jsonResponse(
            { error: res.error, ...(res.relationships ? { relationships: res.relationships } : {}) },
            res.status || 400,
            corsHeaders
          );
        }
        return jsonResponse({ success: true, ...res }, 200, corsHeaders);
      }

      if (url.pathname === "/api/admin/participants" && request.method === "DELETE") {
        const staff = await verifyStaffUser(request, env, url);
        if (!staff.isAuthenticated) {
          return jsonResponse({ error: staff.reason }, staffAuthErrorStatus(staff), corsHeaders);
        }
        let targetId = url.searchParams.get("id");
        if (!targetId) {
          const body = await request.json().catch(() => ({}));
          targetId = body?.id;
        }
        const res = await deleteParticipant(env.DB, targetId);
        if (res.error) {
          return jsonResponse(
            { error: res.error, ...(res.relationships ? { relationships: res.relationships } : {}) },
            res.status || 400,
            corsHeaders
          );
        }
        return jsonResponse({ success: true, ...res }, 200, corsHeaders);
      }

      if (url.pathname === "/api/admin/participants/update" && (request.method === "POST" || request.method === "PATCH")) {
        const staff = await verifyStaffUser(request, env, url);
        if (!staff.isAuthenticated) {
          return jsonResponse({ error: staff.reason }, staffAuthErrorStatus(staff), corsHeaders);
        }
        let body;
        try {
          body = await request.json();
        } catch {
          return jsonResponse({ error: "Invalid JSON body." }, 400, corsHeaders);
        }
        const res = await updateParticipant(env.DB, body);
        if (res.error) return jsonResponse({ error: res.error }, res.status || 400, corsHeaders);
        return jsonResponse({ success: true, participant: res.participant }, 200, corsHeaders);
      }

      // Case review dates / timed follow-up tasks (Issue #5 — admin host + staff only)
      if (url.pathname === "/api/admin/tasks" && request.method === "GET") {
        const staff = await verifyStaffUser(request, env, url);
        if (!staff.isAuthenticated) {
          return jsonResponse({ error: staff.reason }, staffAuthErrorStatus(staff), corsHeaders);
        }
        const caseId = url.searchParams.get("caseId");
        const status = url.searchParams.get("status") || "all";
        const res = await listTasks(env.DB, { caseId, status });
        if (res.error) return jsonResponse({ error: res.error }, res.status || 400, corsHeaders);
        return jsonResponse(res, 200, { ...corsHeaders, "Cache-Control": "no-store" });
      }

      if (url.pathname === "/api/admin/tasks" && request.method === "POST") {
        const staff = await verifyStaffUser(request, env, url);
        if (!staff.isAuthenticated) {
          return jsonResponse({ error: staff.reason }, staffAuthErrorStatus(staff), corsHeaders);
        }
        let body;
        try {
          body = await request.json();
        } catch {
          return jsonResponse({ error: "Invalid JSON body." }, 400, corsHeaders);
        }
        await upsertUserInD1(env.DB, staff.user);
        const res = await createTask(env.DB, body, staff.user);
        if (res.error) return jsonResponse({ error: res.error }, res.status || 400, corsHeaders);
        return jsonResponse({ success: true, task: res.task }, 201, corsHeaders);
      }

      if (
        (url.pathname === "/api/admin/tasks" && request.method === "PATCH") ||
        (url.pathname === "/api/admin/tasks/update" && (request.method === "POST" || request.method === "PATCH"))
      ) {
        const staff = await verifyStaffUser(request, env, url);
        if (!staff.isAuthenticated) {
          return jsonResponse({ error: staff.reason }, staffAuthErrorStatus(staff), corsHeaders);
        }
        let body;
        try {
          body = await request.json();
        } catch {
          return jsonResponse({ error: "Invalid JSON body." }, 400, corsHeaders);
        }
        await upsertUserInD1(env.DB, staff.user);
        const res = await updateTask(env.DB, body, staff.user);
        if (res.error) return jsonResponse({ error: res.error }, res.status || 400, corsHeaders);
        return jsonResponse({ success: true, task: res.task }, 200, corsHeaders);
      }

      if (url.pathname === "/api/admin/tasks" && request.method === "DELETE") {
        const staff = await verifyStaffUser(request, env, url);
        if (!staff.isAuthenticated) {
          return jsonResponse({ error: staff.reason }, staffAuthErrorStatus(staff), corsHeaders);
        }
        let targetId = url.searchParams.get("id");
        if (!targetId) {
          const body = await request.json().catch(() => ({}));
          targetId = body?.id;
        }
        await upsertUserInD1(env.DB, staff.user);
        const res = await deleteTask(env.DB, targetId, staff.user);
        if (res.error) return jsonResponse({ error: res.error }, res.status || 400, corsHeaders);
        return jsonResponse({ success: true, ...res }, 200, corsHeaders);
      }

      // -------------------------------------------------------------------
      // 3b. Website Publication Workflow (Issue #4 — admin host + editor/curator)
      // -------------------------------------------------------------------
      if (url.pathname === "/api/admin/publish/status" && request.method === "GET") {
        const staff = await verifyStaffUser(request, env, url);
        if (!staff.isAuthenticated || !staff.canEdit) {
          return jsonResponse(
            { error: staff.reason || "Staff editor or curator access required." },
            staffAuthErrorStatus(staff),
            corsHeaders
          );
        }

        const cfg = getPublishConfig(env);

        const [stagingRes, liveRes, buildRes, casesRes] = await Promise.all([
          readBranchManifest(env, cfg.stagingBranch, { allowPublicFallback: true }),
          readBranchManifest(env, cfg.liveBranch, { allowPublicFallback: true }),
          getLatestStagingBuild(env),
          env.DB.prepare(
            "SELECT id, version, updated_at, curation_decision, workflow_status, project_title, airtable_id FROM cases ORDER BY id ASC"
          ).all(),
        ]);

        const tokenExpired = Boolean(
          stagingRes.tokenExpired || liveRes.tokenExpired || buildRes?.tokenExpired
        );
        const tokenExpiresAtHeader =
          stagingRes.tokenExpiresAtHeader ||
          liveRes.tokenExpiresAtHeader ||
          buildRes?.tokenExpiresAtHeader ||
          null;
        const tokenStatus = evaluateTokenStatus({
          configured: cfg.configured,
          expired: tokenExpired,
          expiresAtHeader: tokenExpiresAtHeader,
          fallbackExpiresAt: cfg.fallbackExpiresAt,
        });

        if (stagingRes.error) {
          return jsonResponse(
            { error: stagingRes.error, configured: cfg.configured, canWrite: tokenStatus.canWrite, tokenStatus },
            stagingRes.status || 502,
            corsHeaders
          );
        }
        if (liveRes.error) {
          return jsonResponse(
            { error: liveRes.error, configured: cfg.configured, canWrite: tokenStatus.canWrite, tokenStatus },
            liveRes.status || 502,
            corsHeaders
          );
        }

        const latestBuild = buildRes?.run || null;
        const stagingCases = stagingRes.manifest?.cases || {};
        const liveCases = liveRes.manifest?.cases || {};
        const caseStatuses = {};
        const counts = {
          notPublished: 0,
          stagingUpToDate: 0,
          stagingOutdated: 0,
          liveUpToDate: 0,
          liveOutdated: 0,
        };

        for (const row of casesRes.results || []) {
          const st = computeCasePublishStatus(row, stagingCases[String(row.id)], liveCases[String(row.id)]);
          caseStatuses[String(row.id)] = st;
          if (st.staging === "not_published") counts.notPublished++;
          else if (st.staging === "up_to_date") counts.stagingUpToDate++;
          else if (st.staging === "outdated") counts.stagingOutdated++;
          if (st.live === "up_to_date") counts.liveUpToDate++;
          else if (st.live === "outdated") counts.liveOutdated++;
        }

        const manifestUpdatedMs = Date.parse(stagingRes.manifest?.updatedAt || "");
        const latestBuildMs = Date.parse(latestBuild?.createdAt || "");
        const pendingRebuild = Boolean(
          Number.isFinite(manifestUpdatedMs) && (!Number.isFinite(latestBuildMs) || manifestUpdatedMs > latestBuildMs)
        );

        return jsonResponse(
          {
            configured: cfg.configured,
            canWrite: tokenStatus.canWrite,
            tokenStatus,
            repo: cfg.repo,
            stagingBranch: cfg.stagingBranch,
            liveBranch: cfg.liveBranch,
            stagingSiteUrl: cfg.stagingSiteUrl,
            liveSiteUrl: cfg.liveSiteUrl,
            stagingManifestUpdatedAt: stagingRes.manifest?.updatedAt || null,
            liveManifestUpdatedAt: liveRes.manifest?.updatedAt || null,
            latestBuild,
            pendingRebuild,
            counts,
            cases: caseStatuses,
          },
          200,
          { ...corsHeaders, "Cache-Control": "no-store" }
        );
      }

      if (url.pathname === "/api/admin/publish/staging" && request.method === "POST") {
        const staff = await verifyStaffUser(request, env, url);
        if (!staff.isAuthenticated || !staff.canEdit) {
          return jsonResponse(
            { error: staff.reason || "Staff editor or curator access required." },
            staffAuthErrorStatus(staff),
            corsHeaders
          );
        }

        const cfg = getPublishConfig(env);
        if (!cfg.configured) {
          return jsonResponse(
            { error: "GitHub publishing is not configured (missing GITHUB_PAVE_PUBLISH_TOKEN)." },
            503,
            corsHeaders
          );
        }

        let body;
        try {
          body = await request.json();
        } catch {
          return jsonResponse({ error: "Invalid JSON body." }, 400, corsHeaders);
        }
        const caseId = Number(body?.caseId || body?.id);
        if (!Number.isInteger(caseId) || caseId <= 0) {
          return jsonResponse({ error: "Valid caseId is required." }, 400, corsHeaders);
        }

        await upsertUserInD1(env.DB, staff.user);

        const stagingManifestRes = await readBranchManifest(env, cfg.stagingBranch);
        if (stagingManifestRes.error) {
          return jsonResponse(
            { error: stagingManifestRes.error, tokenExpired: Boolean(stagingManifestRes.tokenExpired) },
            stagingManifestRes.status || 502,
            corsHeaders
          );
        }

        const actorName = sanitizeString(
          staff?.user?.displayName || staff?.user?.email || "Staff User",
          200
        );
        const bundle = await buildCasePublishBundle(env.DB, caseId, {
          stagingManifest: stagingManifestRes.manifest,
          cdnOrigin: cfg.cdnOrigin,
          uploadsBucket: env.UPLOADS || null,
          cdnBucket: env.PUBLIC_CDN || null,
          actorName,
        });
        if (bundle.error) {
          return jsonResponse({ error: bundle.error }, bundle.status || 400, corsHeaders);
        }

        const commitRes = await commitFilesToBranch(env, {
          branch: cfg.stagingBranch,
          files: bundle.files,
          deletions: bundle.deletions,
          commitMessage: `Publish case #${bundle.caseId}: ${bundle.title}\n\nPublished to ${cfg.stagingBranch} by ${actorName} via PAVE Admin.`,
        });
        if (commitRes.error) {
          return jsonResponse(
            { error: commitRes.error, tokenExpired: Boolean(commitRes.tokenExpired) },
            commitRes.status || 502,
            corsHeaders
          );
        }

        // Log publication in case_revisions WITHOUT bumping cases.version or cases.updated_at
        await insertRevisionStatement(env.DB, {
          caseId: bundle.caseId,
          caseVersion: bundle.manifestEntry?.caseVersion ?? null,
          actorClerkId: staff?.user?.id || null,
          actorName,
          actorEmail: staff?.user?.email || null,
          actorType: "staff",
          action: "PUBLISHED_TO_STAGING",
          changes: [
            {
              field: "Website Publication",
              dbColumn: null,
              clientKey: "publishStaging",
              oldValue: null,
              newValue: `staging (${commitRes.commitSha.slice(0, 7)})`,
              description: `Published case #${bundle.caseId} to staging branch (${commitRes.filesWritten} files written, ${commitRes.filesDeleted} removed)`,
            },
          ],
        })
          .run()
          .catch((err) => console.warn("Failed to log PUBLISHED_TO_STAGING revision:", err?.message || err));

        return jsonResponse(
          {
            success: true,
            caseId: bundle.caseId,
            slug: bundle.slug,
            permId: bundle.permId,
            commitSha: commitRes.commitSha,
            commitUrl: commitRes.commitUrl,
            filesWritten: commitRes.filesWritten,
            filesDeleted: commitRes.filesDeleted,
            cdnStats: bundle.cdnStats,
            manifestEntry: bundle.manifestEntry,
          },
          200,
          { ...corsHeaders, "Cache-Control": "no-store" }
        );
      }

      if (url.pathname === "/api/admin/publish/rebuild-staging" && request.method === "POST") {
        const staff = await verifyStaffUser(request, env, url);
        if (!staff.isAuthenticated || !staff.canEdit) {
          return jsonResponse(
            { error: staff.reason || "Staff editor or curator access required." },
            staffAuthErrorStatus(staff),
            corsHeaders
          );
        }

        const res = await triggerStagingRebuild(env);
        if (res.error) {
          return jsonResponse(
            { error: res.error, tokenExpired: Boolean(res.tokenExpired) },
            res.status || 502,
            corsHeaders
          );
        }
        return jsonResponse(res, 200, { ...corsHeaders, "Cache-Control": "no-store" });
      }

      // -------------------------------------------------------------------
      // 4. Kanban Board Endpoints (admin host + PAVE staff only)
      // -------------------------------------------------------------------
      if (url.pathname === "/api/kanban/cases" && request.method === "GET") {
        const staff = await verifyStaffUser(request, env, url);
        if (!staff.isAuthenticated) {
          return jsonResponse(
            { error: staff.reason, clerkSignedIn: Boolean(staff.clerkSignedIn), hasPaveAccess: false },
            staffAuthErrorStatus(staff),
            corsHeaders
          );
        }
        await upsertUserInD1(env.DB, staff.user);
        const actorRole = resolveActorRole({ staff, isSubmitter: false });
        const scope = (url.searchParams.get("scope") || "all").toLowerCase();
        const search = url.searchParams.get("q") || "";
        const [boardData, assignableUsers] = await Promise.all([
          listKanbanCases(env.DB, { scope, search }),
          listAssignableUsers(env.DB),
        ]);
        return jsonResponse(
          {
            ...buildStaffPayload(staff, actorRole, assignableUsers),
            ...boardData,
          },
          200,
          corsHeaders
        );
      }

      if (url.pathname === "/api/kanban/case/workflow" && (request.method === "POST" || request.method === "PATCH")) {
        const staff = await verifyStaffUser(request, env, url);
        if (!staff.isAuthenticated) {
          return jsonResponse({ error: staff.reason }, staffAuthErrorStatus(staff), corsHeaders);
        }
        let body;
        try {
          body = await request.json();
        } catch {
          return jsonResponse({ error: "Invalid JSON body." }, 400, corsHeaders);
        }
        const caseId = Number(body.id || body.caseId);
        if (!caseId || isNaN(caseId)) {
          return jsonResponse({ error: "Valid case ID is required." }, 400, corsHeaders);
        }
        const actorRole = resolveActorRole({ staff, isSubmitter: false });
        const result = await updateCaseWorkflow(env.DB, {
          caseId,
          workflowStatus: body.workflowStatus,
          curationDecision: body.curationDecision,
          assignedTo: body.assignedTo,
          expectedVersion: body.expectedVersion,
          forceOverwrite: Boolean(body.forceOverwrite),
          staff,
          actorRole,
        });
        if (result.conflict) {
          return jsonResponse(result, 409, corsHeaders);
        }
        if (result.error) {
          return jsonResponse({ error: result.error, errors: result.errors }, result.status || 400, corsHeaders);
        }
        return jsonResponse(result, 200, corsHeaders);
      }

      // -------------------------------------------------------------------
      // 5. Load Case for Editing (Staff OR matching EditKey)
      // -------------------------------------------------------------------
      if (url.pathname === "/api/case" && request.method === "GET") {
        const staff = adminHost ? await verifyStaffUser(request, env, url) : { isAuthenticated: false };
        const isStaff = Boolean(staff.isAuthenticated && staff.canEdit);

        const editKey = sanitizeString(
          url.searchParams.get("editKey") || url.searchParams.get("editkey") || "",
          60
        );
        const rawId = url.searchParams.get("id") || url.searchParams.get("caseId") || "";
        const caseId = rawId && !isNaN(Number(rawId)) ? Number(rawId) : null;

        if (!isStaff && (!editKey || editKey.length < 12)) {
          return jsonResponse(
            { error: "A valid edit key of at least 12 characters is required." },
            400,
            corsHeaders
          );
        }
        if (isStaff && !caseId && (!editKey || editKey.length < 12)) {
          return jsonResponse(
            { error: "Please provide a valid Case ID (?id=...) or EditKey to load a case." },
            400,
            corsHeaders
          );
        }

        const caseRow =
          isStaff && caseId && (!editKey || editKey.length < 12)
            ? await getCaseRawById(env.DB, caseId)
            : await getCaseRawByEditKey(env.DB, editKey, caseId);

        if (!caseRow) {
          return jsonResponse({ error: "Case not found or invalid edit key." }, 404, corsHeaders);
        }

        const storedKey = (caseRow.edit_key || "").trim();
        const isSubmitter = Boolean(storedKey.length >= 12 && storedKey === editKey);
        const statusLower = (caseRow.workflow_status || "").trim().toLowerCase();

        if (statusLower === "completed" && !isStaff) {
          return jsonResponse(
            {
              error:
                "This case has been marked as 'Completed' and can no longer be edited by submitters. (Editors and curators can sign in on the admin portal.)",
              currentStatus: caseRow.workflow_status,
            },
            403,
            corsHeaders
          );
        }

        if (!isStaff && !isSubmitter) {
          return jsonResponse({ error: "Invalid edit key for this case." }, 403, corsHeaders);
        }

        if (isStaff) {
          await upsertUserInD1(env.DB, staff.user);
        } else if (isSubmitter) {
          await recordEditKeyEvent(env.DB, {
            caseId: caseRow.id,
            eventType: "viewed",
            editKey: storedKey,
            actorClerkId: null,
            actorName: "Submitter",
          }).catch((err) =>
            console.warn("Failed to record editKey viewed event:", err?.message || err)
          );
        }

        const actorRole = resolveActorRole({ staff, isSubmitter });
        const relations = await hydrateCaseRelations(env.DB, caseRow.id);

        let comments = undefined;
        let revisions = undefined;
        let activityWarning = undefined;
        let editKeyEvents = undefined;
        let assignableUsers = [];

        if (isStaff) {
          const [activity, users, keyEvents] = await Promise.all([
            getCommentsAndRevisions(env.DB, caseRow.id),
            listAssignableUsers(env.DB),
            listEditKeyEvents(env.DB, caseRow.id),
          ]);
          comments = activity.comments;
          revisions = activity.revisions;
          activityWarning = activity.permissionWarning;
          assignableUsers = users;
          editKeyEvents = keyEvents;
        }

        const serializedCase = serializeFullCase(caseRow, relations, actorRole);
        if (isStaff) {
          serializedCase.comments = comments;
          serializedCase.revisions = revisions;
          serializedCase.activityWarning = activityWarning;
          serializedCase.editKeyEvents = editKeyEvents;
        }

        return jsonResponse(
          {
            staff: isStaff
              ? buildStaffPayload(staff, actorRole, assignableUsers)
              : { authenticated: false },
            case: serializedCase,
          },
          200,
          corsHeaders
        );
      }

      // -------------------------------------------------------------------
      // 5b. Regenerate Case EditKey (admin host + editor/curator only)
      // -------------------------------------------------------------------
      if (url.pathname === "/api/case/regenerate-edit-key" && request.method === "POST") {
        const staff = await verifyStaffUser(request, env, url);
        if (!staff.isAuthenticated || !staff.canEdit) {
          return jsonResponse(
            { error: staff.reason || "Staff editor or curator access required." },
            staffAuthErrorStatus(staff),
            corsHeaders
          );
        }
        let body;
        try {
          body = await request.json();
        } catch {
          return jsonResponse({ error: "Invalid JSON body." }, 400, corsHeaders);
        }
        const caseId = Number(body?.caseId || body?.id);
        if (!caseId || isNaN(caseId)) {
          return jsonResponse({ error: "Valid caseId is required." }, 400, corsHeaders);
        }
        await upsertUserInD1(env.DB, staff.user);
        const res = await regenerateCaseEditKey(env.DB, {
          caseId,
          staff,
          publicFormOrigin,
        });
        if (res.error) {
          return jsonResponse({ error: res.error }, res.status || 400, corsHeaders);
        }
        return jsonResponse(res, 200, { ...corsHeaders, "Cache-Control": "no-store" });
      }

      // -------------------------------------------------------------------
      // 6. Case Comments & Revision History (admin host + staff only)
      // -------------------------------------------------------------------
      if (url.pathname === "/api/case/comments" && (request.method === "GET" || request.method === "POST")) {
        const staff = await verifyStaffUser(request, env, url);
        if (!staff.isAuthenticated) {
          return jsonResponse({ error: staff.reason }, staffAuthErrorStatus(staff), corsHeaders);
        }

        if (request.method === "GET") {
          const caseId = Number(url.searchParams.get("id") || url.searchParams.get("caseId") || "");
          if (!caseId || isNaN(caseId)) {
            return jsonResponse({ error: "Valid caseId is required." }, 400, corsHeaders);
          }
          const [activity, editKeyEvents] = await Promise.all([
            getCommentsAndRevisions(env.DB, caseId),
            listEditKeyEvents(env.DB, caseId),
          ]);
          return jsonResponse({ caseId, ...activity, editKeyEvents }, 200, corsHeaders);
        }

        let body;
        try {
          body = await request.json();
        } catch {
          return jsonResponse({ error: "Invalid JSON body." }, 400, corsHeaders);
        }
        const caseId = Number(body.caseId || body.id);
        if (!caseId || isNaN(caseId)) {
          return jsonResponse({ error: "Valid caseId is required." }, 400, corsHeaders);
        }
        const res = await addCaseComment(env.DB, { caseId, staff, comment: body.comment });
        if (res.error) return jsonResponse({ error: res.error }, res.status || 400, corsHeaders);
        return jsonResponse({ caseId, ...res }, 200, corsHeaders);
      }

      // -------------------------------------------------------------------
      // 7. Soft Presence Heartbeat (admin host + staff only)
      // -------------------------------------------------------------------
      if (url.pathname === "/api/case/presence" && (request.method === "POST" || request.method === "DELETE")) {
        const staff = await verifyStaffUser(request, env, url);
        if (!staff.isAuthenticated) {
          return jsonResponse({ error: staff.reason }, staffAuthErrorStatus(staff), corsHeaders);
        }

        let body = {};
        try {
          body = await request.json();
        } catch {
          body = {};
        }

        if (request.method === "DELETE") {
          const res = await clearPresence(env.DB, {
            caseId: body.caseId || url.searchParams.get("caseId"),
            sessionId: body.sessionId || url.searchParams.get("sessionId"),
          });
          return jsonResponse(res, 200, corsHeaders);
        }

        const res = await heartbeatPresence(env.DB, {
          caseId: body.caseId,
          sessionId: body.sessionId,
          staff,
          activeStage: body.activeStage,
        });
        if (res.error) return jsonResponse({ error: res.error }, res.status || 400, corsHeaders);
        return jsonResponse(res, 200, corsHeaders);
      }

      // -------------------------------------------------------------------
      // 8. R2 File Upload & Serving
      // -------------------------------------------------------------------
      if (url.pathname === "/api/upload" && request.method === "POST") {
        const staff = adminHost ? await verifyStaffUser(request, env, url) : null;
        return await handleFileUpload(request, url, env, corsHeaders, staff);
      }

      if (url.pathname.startsWith("/api/files/") && (request.method === "GET" || request.method === "HEAD")) {
        return await handleServeFile(request, url, env, corsHeaders);
      }

      // -------------------------------------------------------------------
      // 9. Submit or Edit Case Entry (Atomic D1 + Optimistic Locking)
      // -------------------------------------------------------------------
      if (url.pathname === "/api/submit" && request.method === "POST") {
        const contentLength = request.headers.get("content-length");
        if (contentLength && parseInt(contentLength, 10) > MAX_PAYLOAD_BYTES) {
          return jsonResponse(
            { error: "Request payload too large. Maximum allowed size is 512 KB." },
            413,
            corsHeaders
          );
        }

        let payload;
        try {
          payload = await request.json();
        } catch {
          return jsonResponse({ error: "Invalid JSON payload." }, 400, corsHeaders);
        }
        if (!payload || typeof payload !== "object") {
          return jsonResponse({ error: "Invalid request format." }, 400, corsHeaders);
        }

        const staff = adminHost
          ? await verifyStaffUser(request, env, url)
          : { isAuthenticated: false, canEdit: false, isCurator: false, permissions: [] };
        const isStaffEditor = Boolean(staff.isAuthenticated && staff.canEdit);

        const isEditMode = Boolean(payload.caseId && (payload.editKey || isStaffEditor));
        let existingRec = null;
        let isSubmitter = false;

        if (isEditMode) {
          const editKey = sanitizeString(payload.editKey, 60);
          const caseId = Number(payload.caseId);
          if (isNaN(caseId) || (!isStaffEditor && (!editKey || editKey.length < 12))) {
            return jsonResponse({ error: "Invalid edit credentials provided." }, 400, corsHeaders);
          }

          existingRec = await getCaseRawById(env.DB, caseId);
          if (!existingRec) {
            return jsonResponse({ error: "Existing case record not found." }, 404, corsHeaders);
          }

          const statusLower = (existingRec.workflow_status || "").trim().toLowerCase();
          const storedKey = (existingRec.edit_key || "").trim();

          if (statusLower === "completed" && !isStaffEditor) {
            return jsonResponse(
              { error: "This case has been marked as 'Completed' and can no longer be edited." },
              403,
              corsHeaders
            );
          }

          isSubmitter = Boolean(storedKey.length >= 12 && storedKey === editKey);
          if (!isStaffEditor && !isSubmitter) {
            return jsonResponse({ error: "Invalid edit key for this case." }, 403, corsHeaders);
          }
        }

        if (isStaffEditor) {
          await upsertUserInD1(env.DB, staff.user);
        }

        const actorRole = resolveActorRole({ staff, isSubmitter });
        const allScopes = ["case", "organisations", "participants", "resources", "messages"];
        const requestedScopes =
          isEditMode && Array.isArray(payload.scopes) && payload.scopes.length > 0
            ? payload.scopes.filter((s) => allScopes.includes(s))
            : allScopes;
        const activeScopes = new Set(requestedScopes.length > 0 ? requestedScopes : allScopes);

        const result = await saveCase(env.DB, {
          payload,
          isEditMode,
          existingRec,
          actorRole,
          staff,
          activeScopes,
        });

        if (result.conflict) {
          return jsonResponse(result, 409, corsHeaders);
        }
        if (result.error) {
          return jsonResponse(
            { error: result.error, errors: result.errors },
            result.status || 400,
            corsHeaders
          );
        }

        // Record edit-key 'saved' event when a non-staff submitter saves via EditKey
        if (isEditMode && !isStaffEditor && isSubmitter && result.success) {
          await recordEditKeyEvent(env.DB, {
            caseId: result.caseId || existingRec.id,
            eventType: "saved",
            editKey: existingRec.edit_key,
            actorClerkId: null,
            actorName: "Submitter",
          }).catch((err) =>
            console.warn("Failed to record editKey saved event:", err?.message || err)
          );
        }

        // Fire opt-in new submission alerts asynchronously (never blocks submitters or fires on edits)
        if (!isEditMode && result.success && result.caseId) {
          const sendRawEmail = createCloudflareEmailSender(env);
          if (sendRawEmail && ctx?.waitUntil) {
            ctx.waitUntil(
              notifyNewSubmission({
                db: env.DB,
                env,
                sendRawEmail,
                caseSummary: {
                  caseId: result.caseId,
                  projectTitle: payload.projectTitle || `Case #${result.caseId}`,
                  submissionIntent: payload.submissionIntent || "full",
                  workflowStatus: payload.submissionIntent === "nomination" ? "Nomination" : "Submission",
                  submitterName: payload.submitterName || "",
                  subjectMatter: payload.subjectMatter || "",
                },
              }).catch((err) =>
                console.warn("New submission notification error:", err?.message || err)
              )
            );
          }
        }

        return jsonResponse(result, 200, corsHeaders);
      }

      // -------------------------------------------------------------------
      // 10. Data Exports (CSV & JSON — admin host + staff only)
      // -------------------------------------------------------------------
      if (url.pathname === "/api/export/cases.csv" && request.method === "GET") {
        const staff = await verifyStaffUser(request, env, url);
        if (!staff.isAuthenticated) {
          return jsonResponse({ error: staff.reason }, staffAuthErrorStatus(staff), corsHeaders);
        }
        const csv = await exportCasesAsCsv(env.DB, staff.isCurator);
        const dateStamp = new Date().toISOString().slice(0, 10);
        return new Response(csv, {
          status: 200,
          headers: {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": `attachment; filename="pave-cases-${dateStamp}.csv"`,
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
            ...corsHeaders,
          },
        });
      }

      if (url.pathname === "/api/export/cases.json" && request.method === "GET") {
        const staff = await verifyStaffUser(request, env, url);
        if (!staff.isAuthenticated) {
          return jsonResponse({ error: staff.reason }, staffAuthErrorStatus(staff), corsHeaders);
        }
        const cases = await exportCasesAsJson(env.DB, staff.isCurator);
        const dateStamp = new Date().toISOString().slice(0, 10);
        return new Response(JSON.stringify({ exportedAt: new Date().toISOString(), count: cases.length, cases }, null, 2), {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Content-Disposition": `attachment; filename="pave-cases-${dateStamp}.json"`,
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
            ...corsHeaders,
          },
        });
      }

      // -------------------------------------------------------------------
      // 11. Static Assets + Dual-Domain /kanban Redirect
      // -------------------------------------------------------------------
      if (env.ASSETS) {
        if (url.pathname === "/kanban" || url.pathname === "/kanban/" || url.pathname === "/kanban.html") {
          if (!adminHost) {
            return Response.redirect(`${adminOrigin}/kanban`, 302);
          }
          if (url.pathname === "/kanban/") {
            return Response.redirect(`${url.origin}/kanban${url.search}`, 302);
          }
          const kanbanUrl = new URL(request.url);
          kanbanUrl.pathname = "/kanban";
          const assetRes = await env.ASSETS.fetch(new Request(kanbanUrl, request));
          if (assetRes.status === 404) {
            kanbanUrl.pathname = "/kanban.html";
            return await env.ASSETS.fetch(new Request(kanbanUrl, request));
          }
          return assetRes;
        }
        return await env.ASSETS.fetch(request);
      }

      return jsonResponse({ error: "Endpoint not found" }, 404, corsHeaders);
    } catch (err) {
      console.error("Worker unhandled error:", err);
      return jsonResponse(
        { error: "An unexpected error occurred. Please try again later." },
        500,
        corsHeaders
      );
    }
  },
};
