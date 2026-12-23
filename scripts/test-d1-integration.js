#!/usr/bin/env node
/**
 * Local D1 Integration Verification Script
 *
 * Exercises the migrated local SQLite/D1 schema via `wrangler d1 execute --local`:
 *   - Schema tables & constraints
 *   - FTS5 insert/update triggers & MATCH query
 *   - Optimistic locking conditional UPDATE
 *   - Soft presence upsert & TTL pruning
 *   - Cleanup of synthetic test records
 */

import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { listKanbanCases, saveCase } from "../src/db/cases.js";
import {
  listAllOrganisations,
  createOrganisation,
  updateOrganisation,
  deleteOrganisation,
  getOrganisationUsage,
} from "../src/db/organisations.js";
import {
  listAllLocations,
  createLocation,
  updateLocation,
  deleteLocation,
  getLocationUsage,
} from "../src/db/locations.js";
import {
  listAllParticipants,
  updateParticipant,
  deleteParticipant,
} from "../src/db/participants.js";
import {
  buildRawMimeEmail,
  getUserNotificationPrefs,
  setUserNotificationPrefs,
  notifyNewSubmission,
} from "../src/email/notifications.js";
import {
  listTasks,
  createTask,
  updateTask,
  deleteTask,
} from "../src/db/tasks.js";
import {
  getEditKeyFingerprint,
  recordEditKeyEvent,
  listEditKeyEvents,
  regenerateCaseEditKey,
} from "../src/db/editKeys.js";
import {
  sha256Hex16,
  slugify,
  rawSlugify,
  getCasePermalinkId,
  deriveCaseDescription,
  computeCasePublishStatus,
  buildCasePublishBundle,
} from "../src/publish/jekyllSerializer.js";
import {
  parseGitHubTokenExpiration,
  evaluateTokenStatus,
  formatGitHubWriteError,
} from "../src/publish/githubPublisher.js";

/**
 * Minimal Cloudflare D1-compatible wrapper around Node's built-in DatabaseSync
 * so we can test the actual repository functions against the real SQL schema.
 */
function createInMemoryD1() {
  const sqlite = new DatabaseSync(":memory:");
  const migrationsDir = path.resolve(process.cwd(), "migrations");
  for (const file of ["0001_initial_schema.sql", "0002_indexes_and_fts.sql", "0003_notifications.sql", "0004_case_tasks.sql", "0006_edit_key_log.sql"]) {
    sqlite.exec(fs.readFileSync(path.join(migrationsDir, file), "utf8"));
  }

  function makeStatement(sql, bound = []) {
    return {
      bind(...params) {
        return makeStatement(sql, params);
      },
      async first() {
        const stmt = sqlite.prepare(sql);
        const row = stmt.get(...bound);
        return row === undefined ? null : row;
      },
      async all() {
        const stmt = sqlite.prepare(sql);
        return { results: stmt.all(...bound), meta: {} };
      },
      async run() {
        const stmt = sqlite.prepare(sql);
        const info = stmt.run(...bound);
        return {
          success: true,
          meta: {
            changes: Number(info.changes || 0),
            last_row_id: Number(info.lastInsertRowid || 0),
          },
        };
      },
    };
  }

  return {
    prepare(sql) {
      return makeStatement(sql);
    },
    async batch(statements) {
      const results = [];
      for (const s of statements) {
        results.push(await s.run());
      }
      return results;
    },
    raw: sqlite,
  };
}

async function runRepositoryTests() {
  console.log("\nRunning Admin Workspace repository tests (in-memory D1)...");
  const db = createInMemoryD1();

  // --- Locations: create, duplicate, invalid coords, update, list ---
  const locBadLat = await createLocation(db, { name: "Bad Lat", latitude: 120, longitude: 0 });
  assert.equal(locBadLat.status, 400);
  const locBadLon = await createLocation(db, { name: "Bad Lon", latitude: 50, longitude: -200 });
  assert.equal(locBadLon.status, 400);

  const locCreated = await createLocation(db, {
    name: "Bristol, UK",
    countryCode: "gb",
    latitude: 51.4545,
    longitude: -2.5879,
  });
  assert.ok(locCreated.location?.id);
  assert.equal(locCreated.location.countryCode, "GB");

  const locDup = await createLocation(db, { name: "bristol, uk" });
  assert.equal(locDup.status, 409);

  const locBadUpd = await updateLocation(db, {
    id: locCreated.location.id,
    name: "Bristol, UK",
    latitude: "not-a-number",
    longitude: -2.5879,
  });
  assert.equal(locBadUpd.status, 400);

  const locUpd = await updateLocation(db, {
    id: locCreated.location.id,
    name: "Bristol, United Kingdom",
    countryCode: "GB",
    latitude: 51.4545,
    longitude: -2.5879,
  });
  assert.equal(locUpd.location.name, "Bristol, United Kingdom");

  // --- Organisations: create, duplicate, invalid website, update, list ---
  const orgBadUrl = await createOrganisation(db, {
    name: "Bad URL Org",
    website: "ftp://invalid.example",
  });
  assert.equal(orgBadUrl.status, 400);

  const orgCreated = await createOrganisation(db, {
    name: "Connected by Data",
    website: "https://connectedbydata.org",
    type: ["Non-profit", "InvalidType"],
    mainLocationId: locCreated.location.id,
  });
  assert.ok(orgCreated.organisation?.id);
  assert.deepEqual(orgCreated.organisation.type, ["Non-profit"]);
  assert.equal(orgCreated.organisation.locations.length, 1);

  const orgDup = await createOrganisation(db, { name: "connected by data" });
  assert.equal(orgDup.status, 409);

  const orgBadUpdUrl = await updateOrganisation(db, {
    id: orgCreated.organisation.id,
    name: "Connected by Data",
    website: "javascript:alert(1)",
    type: ["Non-profit"],
  });
  assert.equal(orgBadUpdUrl.status, 400);

  const orgUpd = await updateOrganisation(db, {
    id: orgCreated.organisation.id,
    name: "Connected by Data UK",
    website: "https://connectedbydata.org",
    type: ["Non-profit", "Research"],
    mainLocationId: locCreated.location.id,
  });
  assert.equal(orgUpd.organisation.name, "Connected by Data UK");
  assert.deepEqual(orgUpd.organisation.type, ["Non-profit", "Research"]);

  // --- Seed linked case data to verify enriched listKanbanCases & usage counts ---
  db.raw.exec(`
    INSERT INTO cases (id, edit_key, project_title, workflow_status, curation_decision, project_status, start_year, end_year, submitter_name, outreach_email, next_action)
    VALUES
      (1, 'key111111111111', 'Active Jury', 'Under Review', 'Featured Full Case', 'In Progress', 2025, 2026, 'Alice Smith', 'alice@example.org', '["Follow up","Fact check"]'),
      (2, 'key222222222222', 'Archived Case', 'Completed', 'Full Case', 'Complete', 2024, 2024, 'Bob Jones', NULL, '[]');
    INSERT INTO case_organisations (case_id, organisation_id, role) VALUES (1, ${orgCreated.organisation.id}, 'lead');
    INSERT INTO case_locations (case_id, location_id) VALUES (1, ${locCreated.location.id});
    INSERT INTO participants (id, group_description) VALUES (1, 'Residents');
    INSERT INTO case_participants (case_id, participant_id) VALUES (1, 1);
    INSERT INTO resources (id, title) VALUES (1, 'Final Report');
    INSERT INTO case_resources (case_id, resource_id) VALUES (1, 1);
    INSERT INTO messages (id, title, message, type) VALUES (1, 'Rec 1', 'Engage early', 'Recommendation');
    INSERT INTO case_messages (case_id, message_id) VALUES (1, 1);
    INSERT INTO case_comments (case_id, author_name, comment) VALUES (1, 'Alice', 'Looks solid');
  `);

  const board = await listKanbanCases(db, { scope: "all" });
  assert.equal(board.cases.length, 2);
  assert.equal(board.hasMore, false);
  const c1 = board.cases.find((c) => c.id === 1);
  assert.deepEqual(c1.leadOrganisations, ["Connected by Data UK"]);
  assert.deepEqual(c1.nextAction, ["Follow up", "Fact check"]);
  assert.equal(c1.participantsCount, 1);
  assert.equal(c1.resourcesCount, 1);
  assert.equal(c1.messagesCount, 1);
  assert.equal(c1.commentsCount, 1);
  assert.equal(c1.projectStatus, "In Progress");
  assert.equal(c1.startYear, 2025);
  assert.equal(c1.submitterName, "Alice Smith");
  console.log("✓ Enriched listKanbanCases (scope='all', hasMore=false) passed.");

  const allOrgs = await listAllOrganisations(db);
  assert.equal(allOrgs.totalCount, 1);
  assert.equal(allOrgs.list[0].caseCount, 1);
  assert.equal(allOrgs.list[0].locations[0].name, "Bristol, United Kingdom");
  console.log("✓ listAllOrganisations, createOrganisation & updateOrganisation passed.");

  const allLocs = await listAllLocations(db);
  assert.equal(allLocs.totalCount, 1);
  assert.equal(allLocs.list[0].caseCount, 1);
  assert.equal(allLocs.list[0].orgCount, 1);
  assert.equal(allLocs.list[0].participantCount, 0);
  assert.equal(allLocs.list[0].totalUsage, 2);
  console.log("✓ listAllLocations, createLocation & updateLocation passed.");

  // --- Notifications: prefs, MIME builder, opt-in dispatch & delivery log ---
  db.raw.exec(`
    INSERT INTO users (clerk_user_id, email, display_name, permissions_json, is_active) VALUES
      ('user_optin', 'optin@example.org', 'Opted In', '["pave:editor"]', 1),
      ('user_optout', 'optout@example.org', 'Opted Out', '["pave:editor"]', 1),
      ('user_fail', 'fail@example.org', 'Unverified', '["pave:editor"]', 1);
  `);

  const initialPrefs = await getUserNotificationPrefs(db, "user_optin", "optin@example.org");
  assert.equal(initialPrefs.notifyNewSubmissions, false);

  await setUserNotificationPrefs(db, "user_optin", { notifyNewSubmissions: true });
  await setUserNotificationPrefs(db, "user_fail", { notifyNewSubmissions: true });
  await setUserNotificationPrefs(db, "user_optout", { notifyNewSubmissions: false });

  const mime = buildRawMimeEmail({
    from: "notifications@pavecasebook.org",
    to: "optin@example.org",
    subject: "Test — Café Alert",
    bodyText: "Line 1\nLine 2",
  });
  assert.ok(mime.includes("From: PAVE Case Book <notifications@pavecasebook.org>\r\n"));
  assert.ok(mime.includes("To: optin@example.org\r\n"));
  assert.ok(mime.includes("Subject: =?UTF-8?B?"));
  assert.ok(mime.includes("Line 1\r\nLine 2\r\n"));

  const sentCalls = [];
  const notifyRes = await notifyNewSubmission({
    db,
    env: {
      NOTIFICATIONS_ENABLED: "true",
      NOTIFICATION_FROM: "notifications@pavecasebook.org",
      ADMIN_ORIGIN: "https://pave-staging.tools.citizens-track.org",
    },
    sendRawEmail: async (from, to, raw) => {
      if (to === "fail@example.org") throw new Error("destination address not verified");
      sentCalls.push({ from, to, raw });
    },
    caseSummary: {
      caseId: 1,
      projectTitle: "Active Jury",
      submissionIntent: "full",
      submitterName: "Alice Smith",
      subjectMatter: "AI governance",
    },
  });
  assert.equal(notifyRes.subscribers, 2);
  assert.equal(notifyRes.sent, 1);
  assert.equal(notifyRes.failed, 1);
  assert.equal(sentCalls.length, 1);
  assert.equal(sentCalls[0].to, "optin@example.org");
  assert.ok(sentCalls[0].raw.includes("https://pave-staging.tools.citizens-track.org/?id=1"));

  const optInAfter = await getUserNotificationPrefs(db, "user_optin", "optin@example.org");
  assert.equal(optInAfter.notifyNewSubmissions, true);
  assert.equal(optInAfter.lastDelivery?.status, "sent");

  const failAfter = await getUserNotificationPrefs(db, "user_fail", "fail@example.org");
  assert.equal(failAfter.lastDelivery?.status, "failed");
  assert.match(failAfter.lastDelivery?.errorMessage || "", /not verified/);
  console.log("✓ Notifications prefs, MIME builder, opt-in dispatch & log passed.");

  // --- Usage endpoints & Participants directory/update ---
  db.raw.exec(`
    INSERT INTO case_organisations (case_id, organisation_id, role) VALUES (1, ${orgCreated.organisation.id}, 'funding');
    INSERT INTO participant_locations (participant_id, location_id) VALUES (1, ${locCreated.location.id});
  `);

  const orgUsage = await getOrganisationUsage(db, orgCreated.organisation.id);
  assert.equal(orgUsage.cases.length, 1);
  assert.deepEqual(orgUsage.cases[0].roles.sort(), ["funding", "lead"]);

  const locUsage = await getLocationUsage(db, locCreated.location.id);
  assert.equal(locUsage.cases.length, 1);
  assert.equal(locUsage.organisations.length, 1);
  assert.equal(locUsage.participants.length, 1);
  assert.equal(locUsage.participants[0].cases[0].id, 1);

  const allParts = await listAllParticipants(db);
  assert.equal(allParts.totalCount, 1);
  assert.equal(allParts.list[0].groupDescription, "Residents");
  assert.equal(allParts.list[0].locations.length, 1);
  assert.equal(allParts.list[0].cases[0].id, 1);

  const updPart = await updateParticipant(db, {
    id: 1,
    groupDescription: "Local Residents Panel",
    participantCount: 42,
    engagementHours: 12.5,
    recruitmentMethod: "Demographic lottery",
    engagementLocations: ["Offline", "Hybrid"],
    engagementMethods: ["Citizens' Jury"],
    locations: [{ id: locCreated.location.id }],
  });
  assert.equal(updPart.participant.groupDescription, "Local Residents Panel");
  assert.equal(updPart.participant.participantCount, 42);
  assert.equal(updPart.participant.engagementHours, 12.5);
  assert.equal(updPart.participant.locations.length, 1);
  console.log("✓ getOrganisationUsage, getLocationUsage, listAllParticipants & updateParticipant passed.");

  // --- saveCase syncedData hydrates newly created orgs & participant locations with DB IDs ---
  const saveRes = await saveCase(db, {
    payload: {
      caseId: 1,
      expectedVersion: 1,
      leadOrganisations: [{ name: "Brand New Test Org", isNew: true, website: "", locations: [] }],
      fundingOrganisations: [],
      involvedOrganisations: [],
      participants: [
        {
          id: 1,
          groupDescription: "Local Residents Panel",
          locations: [{ name: "Bristol", isNew: true, latitude: 51.4545, longitude: -2.5879, countryCode: "GB" }],
        },
      ],
    },
    isEditMode: true,
    existingRec: db.raw.prepare("SELECT * FROM cases WHERE id = 1").get(),
    actorRole: "pave:editor",
    staff: {
      isAuthenticated: true,
      canEdit: true,
      isCurator: false,
      user: { id: "user_optin", email: "optin@example.org", displayName: "Opt-In Editor" },
    },
    activeScopes: new Set(["organisations", "participants"]),
  });
  assert.equal(saveRes.success, true);
  assert.equal(saveRes.syncedData.leadOrganisations.length, 1);
  assert.ok(
    Number(saveRes.syncedData.leadOrganisations[0].id) > 0,
    "Newly created organisation must include assigned DB id in syncedData"
  );
  assert.equal(saveRes.syncedData.leadOrganisations[0].isNew, undefined);
  assert.equal(saveRes.syncedData.leadOrganisations[0].name, "Brand New Test Org");
  assert.equal(saveRes.syncedData.participants.length, 1);
  assert.equal(saveRes.syncedData.participants[0].locations.length, 1);
  assert.ok(
    Number(saveRes.syncedData.participants[0].locations[0].id) > 0,
    "Newly created participant location must include assigned DB id in syncedData"
  );
  assert.equal(saveRes.syncedData.participants[0].locations[0].isNew, undefined);
  assert.equal(saveRes.syncedData.participants[0].locations[0].name, "Bristol");
  console.log("✓ saveCase syncedData hydrates newly created orgs & participant locations passed.");

  // --- Safe deletion guards (reject linked with 409, allow unlinked) ---
  const newOrgId = saveRes.syncedData.leadOrganisations[0].id;
  const bristolLocId = saveRes.syncedData.participants[0].locations[0].id;

  // Organisation linked to case -> 409
  const delOrgLinkedCase = await deleteOrganisation(db, newOrgId);
  assert.equal(delOrgLinkedCase.status, 409);
  assert.equal(delOrgLinkedCase.relationships.cases, 1);

  // Unlink org from case, link to location -> still 409
  db.raw.prepare("DELETE FROM case_organisations WHERE organisation_id = ?").run(newOrgId);
  db.raw
    .prepare("INSERT INTO organisation_locations (organisation_id, location_id) VALUES (?, ?)")
    .run(newOrgId, bristolLocId);
  const delOrgLinkedLoc = await deleteOrganisation(db, newOrgId);
  assert.equal(delOrgLinkedLoc.status, 409);
  assert.equal(delOrgLinkedLoc.relationships.locations, 1);

  // Unlink org from location -> succeeds, second delete -> 404
  db.raw.prepare("DELETE FROM organisation_locations WHERE organisation_id = ?").run(newOrgId);
  const delOrgOk = await deleteOrganisation(db, newOrgId);
  assert.equal(delOrgOk.deleted, true);
  assert.equal(delOrgOk.id, newOrgId);
  const delOrgMissing = await deleteOrganisation(db, newOrgId);
  assert.equal(delOrgMissing.status, 404);

  // Location linked to participant -> 409
  const delLocPart = await deleteLocation(db, bristolLocId);
  assert.equal(delLocPart.status, 409);
  assert.equal(delLocPart.relationships.participants, 1);

  // Participant linked to case -> 409
  const delPartCase = await deleteParticipant(db, 1);
  assert.equal(delPartCase.status, 409);
  assert.equal(delPartCase.relationships.cases, 1);

  // Unlink participant from case (still linked to location) -> 409
  db.raw.prepare("DELETE FROM case_participants WHERE participant_id = ?").run(1);
  const delPartLoc = await deleteParticipant(db, 1);
  assert.equal(delPartLoc.status, 409);
  assert.ok(delPartLoc.relationships.locations >= 1);

  // Unlink participant from all locations -> participant & now-orphan Bristol location can be deleted
  db.raw.prepare("DELETE FROM participant_locations WHERE participant_id = ?").run(1);
  const delPartOk = await deleteParticipant(db, 1);
  assert.equal(delPartOk.deleted, true);
  assert.equal(delPartOk.id, 1);

  const delLocOk = await deleteLocation(db, bristolLocId);
  assert.equal(delLocOk.deleted, true);
  assert.equal(delLocOk.id, bristolLocId);

  // Location linked to case_locations -> 409
  db.raw.prepare("INSERT OR IGNORE INTO case_locations (case_id, location_id) VALUES (1, ?)").run(locCreated.location.id);
  const delLocCase = await deleteLocation(db, locCreated.location.id);
  assert.equal(delLocCase.status, 409);
  assert.equal(delLocCase.relationships.cases, 1);

  // Location linked only to organisation_locations -> 409
  db.raw.prepare("DELETE FROM case_locations WHERE location_id = ?").run(locCreated.location.id);
  db.raw.prepare("INSERT OR IGNORE INTO organisation_locations (organisation_id, location_id) VALUES (?, ?)").run(orgCreated.organisation.id, locCreated.location.id);
  const delLocOrg = await deleteLocation(db, locCreated.location.id);
  assert.equal(delLocOrg.status, 409);
  assert.equal(delLocOrg.relationships.organisations, 1);

  console.log("✓ deleteOrganisation, deleteParticipant & deleteLocation relationship guards passed.");

  // --- Case review dates / timed follow-up tasks (Issue #5) ---
  const shiftUtc = (days) => {
    const d = new Date();
    d.setUTCHours(0, 0, 0, 0);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  };
  const overdueDate = shiftUtc(-3);
  const dueSoonDate = shiftUtc(3);

  const editorActor = { id: "user_optin", displayName: "Opt-In Editor", email: "optin@example.org" };
  const badTypeRes = await createTask(db, { caseId: 1, title: "Arbitrary free text task" }, editorActor);
  assert.equal(badTypeRes.status, 400, "Free-text task title must be rejected");

  const badDateRes = await createTask(db, { caseId: 1, title: "Check for evaluation report", dueDate: "2026-02-31" }, editorActor);
  assert.equal(badDateRes.status, 400);

  const missingCaseRes = await createTask(db, { caseId: 99999, title: "Check for evaluation report" }, editorActor);
  assert.equal(missingCaseRes.status, 404);

  const versionBeforeTasks = Number(db.raw.prepare("SELECT version FROM cases WHERE id = 1").get().version);

  const tOverdue = await createTask(
    db,
    { caseId: 1, title: "Check for evaluation report", dueDate: overdueDate, assignedClerkUserId: "user_optin", notes: "Look on org website" },
    editorActor
  );
  assert.ok(tOverdue.task?.id);
  assert.equal(tOverdue.task.status, "open");
  assert.equal(tOverdue.task.dueDate, overdueDate);

  const tSoon = await createTask(
    db,
    { caseId: 1, title: "Complete desk research", dueDate: dueSoonDate },
    editorActor
  );
  assert.ok(tSoon.task?.id);

  const tUndated = await createTask(
    db,
    { caseId: 1, title: "Check project progress" },
    editorActor
  );
  assert.ok(tUndated.task?.id);

  const taskListRes = await listTasks(db, { caseId: 1 });
  assert.equal(taskListRes.counts.total, 3);
  assert.equal(taskListRes.counts.open, 3);
  assert.equal(taskListRes.counts.overdue, 1);
  assert.equal(taskListRes.counts.dueSoon, 1);
  assert.equal(taskListRes.list[0].id, tOverdue.task.id, "Overdue task should sort first");
  assert.ok(Array.isArray(taskListRes.taskTypes) && taskListRes.taskTypes.length === 11);

  const boardWithTasks = await listKanbanCases(db, { scope: "all" });
  const case1 = boardWithTasks.cases.find((c) => c.id === 1);
  assert.equal(case1.openTasksCount, 3);
  assert.equal(case1.overdueTasksCount, 1);
  assert.equal(case1.nextTaskDueDate, overdueDate);

  const doneRes = await updateTask(
    db,
    { id: tOverdue.task.id, status: "done", assignedClerkUserId: null },
    editorActor
  );
  assert.equal(doneRes.task.status, "done");
  assert.ok(doneRes.task.completedAt, "completedAt must be set when marked done");

  const reopenedRes = await updateTask(db, { id: tOverdue.task.id, status: "open" }, editorActor);
  assert.equal(reopenedRes.task.status, "open");
  assert.equal(reopenedRes.task.completedAt, null, "completedAt must clear when reopened");

  const delTaskOk = await deleteTask(db, tUndated.task.id, editorActor);
  assert.equal(delTaskOk.deleted, true);
  const delTaskMissing = await deleteTask(db, tUndated.task.id, editorActor);
  assert.equal(delTaskMissing.status, 404);

  // Verify revision history logged task events WITHOUT bumping cases.version
  const versionAfterTasks = Number(db.raw.prepare("SELECT version FROM cases WHERE id = 1").get().version);
  assert.equal(versionAfterTasks, versionBeforeTasks, "Task operations must not bump cases.version");
  const taskRevs = db.raw
    .prepare("SELECT action, changes_json FROM case_revisions WHERE case_id = 1 AND action LIKE 'TASK_%' ORDER BY id ASC")
    .all();
  assert.ok(taskRevs.some((r) => r.action === "TASK_CREATED"));
  assert.ok(taskRevs.some((r) => r.action === "TASK_UPDATED"));
  assert.ok(taskRevs.some((r) => r.action === "TASK_DELETED"));

  // Verify 0005_migrate_next_actions.sql backfill rules
  db.raw.exec(`
    INSERT INTO cases (id, edit_key, version, project_title, workflow_status, next_action)
    VALUES
      (901, 'legkey9011111111', 1, 'Active Case', 'Draft', '["Find contact details","Peer-review","Completed: Ready to publish","Low priority: Come back to","PAIRS Case to Invite or Write Up"]'),
      (902, 'legkey9022222222', 1, 'Rejected Case', 'Rejected', '["Peer-review","Low priority: Come back to"]'),
      (903, 'legkey9033333333', 1, 'Duplicate Case', 'Duplicate', '["Peer-review"]');
  `);
  const mig0005 = fs.readFileSync(path.resolve(process.cwd(), "migrations/0005_migrate_next_actions.sql"), "utf8");
  db.raw.exec(mig0005);
  const migratedForCase901 = db.raw
    .prepare("SELECT title, notes, status FROM case_tasks WHERE case_id = 901 ORDER BY title ASC")
    .all();
  assert.deepEqual(
    migratedForCase901.map((r) => r.title),
    ["Completed: Ready to publish", "Low priority: Come back to", "Peer review"]
  );
  assert.ok(migratedForCase901.every((r) => r.notes === "Imported from old follow-up system" && r.status === "open"));
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS cnt FROM case_tasks WHERE case_id IN (902, 903)").get().cnt, 0);
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS cnt FROM cases WHERE next_action != '[]'").get().cnt, 0);
  console.log("✓ case_tasks controlled types, revision logging, counts & 0005 legacy migration passed.");

  // --- EditKey rotation & usage audit log (Issue #2) ---
  assert.equal(getEditKeyFingerprint("abcdef123456"), "3456");
  assert.equal(getEditKeyFingerprint("abc"), null);
  assert.equal(getEditKeyFingerprint(""), null);

  const badEvt = await recordEditKeyEvent(db, { caseId: 1, eventType: "invalid_event", editKey: "abcdef123456" });
  assert.equal(badEvt.status, 400);

  const oldCase1 = db.raw.prepare("SELECT version, edit_key FROM cases WHERE id = 1").get();
  const oldKey = oldCase1.edit_key;
  const oldFp = getEditKeyFingerprint(oldKey);

  const viewedEvt = await recordEditKeyEvent(db, {
    caseId: 1,
    eventType: "viewed",
    editKey: oldKey,
    actorName: "Submitter",
  });
  assert.equal(viewedEvt.recorded, true);
  assert.equal(viewedEvt.keyFingerprint, oldFp);

  const savedEvt = await recordEditKeyEvent(db, {
    caseId: 1,
    eventType: "saved",
    editKey: oldKey,
    actorName: "Submitter",
  });
  assert.equal(savedEvt.recorded, true);

  const signedOffEvt = await recordEditKeyEvent(db, {
    caseId: 1,
    eventType: "signed_off",
    editKey: oldKey,
    actorName: "Submitter",
  });
  assert.equal(signedOffEvt.recorded, true);

  const missingRegen = await regenerateCaseEditKey(db, {
    caseId: 99999,
    staff: { user: editorActor },
    publicFormOrigin: "https://form.pavecasebook.org",
  });
  assert.equal(missingRegen.status, 404);

  const regenRes = await regenerateCaseEditKey(db, {
    caseId: 1,
    staff: { user: editorActor },
    publicFormOrigin: "https://form.pavecasebook.org",
  });
  assert.equal(regenRes.success, true);
  assert.equal(regenRes.editKey.length, 16);
  assert.notEqual(regenRes.editKey, oldKey);
  assert.equal(regenRes.keyFingerprint, getEditKeyFingerprint(regenRes.editKey));
  assert.equal(regenRes.version, Number(oldCase1.version) + 1);
  assert.ok(regenRes.editUrl.includes(`editKey=${encodeURIComponent(regenRes.editKey)}`));

  const updatedCase1 = db.raw.prepare("SELECT version, edit_key FROM cases WHERE id = 1").get();
  assert.equal(updatedCase1.edit_key, regenRes.editKey);
  assert.equal(updatedCase1.version, regenRes.version);

  const events = await listEditKeyEvents(db, 1);
  assert.equal(events.length, 4);
  assert.equal(events[0].eventType, "regenerated", "Newest event should be first");
  assert.equal(events[0].keyFingerprint, regenRes.keyFingerprint);
  assert.equal(events[0].actorClerkId, editorActor.id);

  // Security check: plaintext old/new keys must never appear in audit log or revision history
  const rawEventsJson = JSON.stringify(db.raw.prepare("SELECT * FROM case_edit_key_events WHERE case_id = 1").all());
  assert.ok(!rawEventsJson.includes(oldKey), "Old plaintext editKey must never be stored in case_edit_key_events");
  assert.ok(!rawEventsJson.includes(regenRes.editKey), "New plaintext editKey must never be stored in case_edit_key_events");

  const keyRev = db.raw
    .prepare("SELECT action, changes_json, case_version FROM case_revisions WHERE case_id = 1 AND action = 'EDIT_KEY_REGENERATED' ORDER BY id DESC LIMIT 1")
    .get();
  assert.ok(keyRev, "EDIT_KEY_REGENERATED revision entry must exist");
  assert.equal(keyRev.case_version, regenRes.version);
  assert.ok(keyRev.changes_json.includes(`••••${regenRes.keyFingerprint}`));
  if (oldFp) assert.ok(keyRev.changes_json.includes(`••••${oldFp}`));
  assert.ok(!keyRev.changes_json.includes(oldKey), "Old plaintext editKey must never be stored in case_revisions");
  assert.ok(!keyRev.changes_json.includes(regenRes.editKey), "New plaintext editKey must never be stored in case_revisions");
  console.log("✓ editKey rotation, 4-char fingerprint audit log & no-plaintext-leak checks passed.");

  // --- Jekyll Publish Bundle, CDN Sync & Status Tests (Issue #4) ---
  assert.equal(slugify("Café & AI: Citizens' Jury!"), "cafe-ai-citizens-jury");
  assert.equal(rawSlugify("AI: Citizens' Jury"), "ai-citizens-jury");
  assert.equal((await sha256Hex16("recABC123")).length, 16);
  assert.equal(await getCasePermalinkId({ id: 42, airtable_id: "recABC123" }), await sha256Hex16("recABC123"));
  assert.equal(await getCasePermalinkId({ id: 42, airtable_id: null }), await sha256Hex16("nc_42"));
  assert.ok(deriveCaseDescription({ project_title: "Test Jury", subject_matter: "Public **AI** consultation." }).includes("Public AI consultation."));

  // Status checks (version-tracked + git-seeded)
  assert.equal(computeCasePublishStatus({ version: 2, updated_at: "2026-12-23T12:00:00Z" }, null, null).staging, "not_published");
  assert.equal(computeCasePublishStatus({ version: 2, updated_at: "2026-12-23T12:00:00Z" }, { caseVersion: 2 }, null).staging, "up_to_date");
  assert.equal(computeCasePublishStatus({ version: 3, updated_at: "2026-12-23T12:00:00Z" }, { caseVersion: 2 }, null).staging, "outdated");
  assert.equal(computeCasePublishStatus({ version: 5, updated_at: "2026-12-20T00:00:00Z" }, { caseVersion: null, updatedAt: "2026-12-21T00:00:00Z" }, null).staging, "up_to_date");
  assert.equal(computeCasePublishStatus({ version: 5, updated_at: "2026-12-22T00:00:00Z" }, { caseVersion: null, updatedAt: "2026-12-21T00:00:00Z" }, null).staging, "outdated");

  // Seed linked publish case + private fields + shared org + blocked cases
  const privEmail = "secret-submitter@example.invalid";
  const privJournal = "INTERNAL_JOURNAL_SECRET_XYZ";
  const privOutreach = "private-outreach@example.invalid";
  const privSignOff = "INTERNAL_SIGNOFF_SECRET_ABC";
  db.raw.prepare(`
    INSERT INTO cases (id, edit_key, version, project_title, subject_matter, submitter_name, submitter_email,
      research_journal_notes, outreach_email, case_sign_off_log, workflow_status, curation_decision,
      airtable_id, photos_and_images, updated_at)
    VALUES
      (950, 'pubsecretkey9501', 2, 'Bristol AI Assembly', 'Public oversight of AI', 'Ada Lovelace', ?,
       ?, ?, ?, 'Completed', 'Full Case', 'recBristol950',
       ?, '2026-12-23T10:00:00Z'),
      (951, 'pubsecretkey9512', 1, 'Other Published Case', 'Shared org test', 'Grace', 'g@example.invalid',
       NULL, NULL, NULL, 'Draft', 'Mapping Entry', NULL, '[]', '2026-12-23T10:00:00Z'),
      (952, 'pubsecretkey9523', 1, 'Unpublished Draft Case', 'Must not leak', 'Alan', 'a@example.invalid',
       NULL, NULL, NULL, 'Draft', 'Mapping Entry', NULL, '[]', '2026-12-23T10:00:00Z'),
      (953, 'pubsecretkey9534', 1, 'Excluded Case', 'Do not publish', 'Test', 't@example.invalid',
       NULL, NULL, NULL, 'Completed', 'Do not include', NULL, '[]', '2026-12-23T10:00:00Z')
  `).run(
    privEmail,
    privJournal,
    privOutreach,
    privSignOff,
    JSON.stringify([
      { id: "attNew1", key: "photo/new1.jpg", url: "/api/files/photo/new1.jpg", title: "new1.jpg", mimetype: "image/jpeg", size: 1234 },
      { id: "attOld1", key: "photo/old1.png", url: "/api/files/photo/old1.png", title: "old1.png", mimetype: "image/png", size: 567 },
    ])
  );
  db.raw.exec(`
    INSERT INTO organisations (id, name, website_address, organisation_type) VALUES (950, 'Shared Civic Lab', 'https://civic.example.org', '["Non-profit"]');
    INSERT INTO case_organisations (case_id, organisation_id, role) VALUES (950, 950, 'lead'), (951, 950, 'involved'), (952, 950, 'lead');
    INSERT INTO locations (id, name, latitude, longitude, country_code) VALUES (950, 'Bath, UK', 51.3758, -2.3599, 'GB');
    INSERT INTO case_locations (case_id, location_id) VALUES (950, 950);
    INSERT INTO participants (id, group_description, participant_count, engagement_methods) VALUES (950, 'Local Residents', 40, '["Deliberation"]');
    INSERT INTO case_participants (case_id, participant_id, sort_order) VALUES (950, 950, 0);
    INSERT INTO participant_locations (participant_id, location_id) VALUES (950, 950);
    INSERT INTO resources (id, title, url, resource_type, featured_resource) VALUES (950, 'Assembly Report', 'https://civic.example.org/report', 'Project report', 1);
    INSERT INTO case_resources (case_id, resource_id, sort_order) VALUES (950, 950, 0);
    INSERT INTO messages (id, title, message, type) VALUES (950, 'Rec 1', 'Publish AI audit reports annually.', 'Recommendation');
    INSERT INTO case_messages (case_id, message_id, sort_order) VALUES (950, 950, 0);
  `);

  // Blocked case check
  const blockedRes = await buildCasePublishBundle(db, 953);
  assert.equal(blockedRes.status, 400);
  const rejRes = await buildCasePublishBundle(db, 902);
  assert.equal(rejRes.status, 400);

  // Mock R2 buckets
  const perm950 = await sha256Hex16("recBristol950");
  const uploadsStore = new Map([
    ["photo/new1.jpg", { body: new Uint8Array([1, 2, 3]), httpMetadata: { contentType: "image/jpeg" } }],
    ["photo/old1.png", { body: new Uint8Array([4, 5, 6]), httpMetadata: { contentType: "image/png" } }],
  ]);
  const cdnStore = new Map([
    [`attachments/${perm950}_photos-and-images_attOld1.png`, { body: new Uint8Array([4, 5, 6]) }],
  ]);
  const mockUploads = {
    async get(key) { return uploadsStore.get(key) || null; },
  };
  const mockCdn = {
    async head(key) { return cdnStore.has(key) ? { key } : null; },
    async put(key, body, opts) { cdnStore.set(key, { body, opts }); },
  };

  const bundle = await buildCasePublishBundle(db, 950, {
    stagingManifest: {
      schemaVersion: 1,
      cases: {
        "950": { slug: "old-bristol-slug", linkedFiles: ["_messages/stale-removed-msg.md"] },
        "951": { slug: "other-published-case", linkedFiles: [] },
      },
    },
    cdnOrigin: "https://cdn.pavecasebook.org",
    uploadsBucket: mockUploads,
    cdnBucket: mockCdn,
    actorName: "Test Editor",
  });

  assert.equal(bundle.slug, "bristol-ai-assembly");
  assert.equal(bundle.permId, perm950);
  assert.equal(bundle.cdnStats.copied, 1, "Should copy missing photo to CDN bucket");
  assert.equal(bundle.cdnStats.cached, 1, "Should skip already-cached CDN photo");
  assert.ok(cdnStore.has(`attachments/${perm950}_photos-and-images_attNew1.jpg`));

  const fileMap = new Map(bundle.files.map((f) => [f.path, f.content]));
  assert.ok(fileMap.has("_cases/bristol-ai-assembly.md"));
  assert.ok(fileMap.has("_organisations/shared-civic-lab.md"));
  assert.ok(fileMap.has("_locations/bath-uk.md"));
  assert.ok(fileMap.has("_participants/bristol-ai-assembly-local-residents.md"));
  assert.ok(fileMap.has("_resources/assembly-report.md"));
  assert.ok(fileMap.has("_messages/publish-ai-audit-reports-annually.md"));
  assert.ok(fileMap.has("_data/publish_manifest.json"));

  assert.ok(bundle.deletions.includes("_cases/old-bristol-slug.md"), "Old case slug must be deleted");
  assert.ok(bundle.deletions.includes("_messages/stale-removed-msg.md"), "Removed linked file must be deleted");

  const caseMd = fileMap.get("_cases/bristol-ai-assembly.md");
  assert.ok(caseMd.includes(`https://cdn.pavecasebook.org/attachments/${perm950}_photos-and-images_attNew1.jpg`));
  assert.ok(caseMd.includes(`/c/${perm950}/`));

  const orgMd = fileMap.get("_organisations/shared-civic-lab.md");
  assert.ok(orgMd.includes("bristol-ai-assembly"), "Shared org must link current case");
  assert.ok(orgMd.includes("other-published-case"), "Shared org must keep link to published case 951");
  assert.ok(!orgMd.includes("unpublished-draft-case"), "Shared org must NOT leak unpublished draft 952");

  // Privacy guard across ALL emitted markdown files
  for (const f of bundle.files) {
    if (!f.path.endsWith(".md")) continue;
    for (const secretVal of ["pubsecretkey9501", privEmail, privJournal, privOutreach, privSignOff]) {
      assert.ok(!f.content.includes(secretVal), `Private value leaked into ${f.path}`);
    }
  }
  console.log("✓ Jekyll publish bundle, CDN sync, reverse links, deletions & privacy guards passed.");

  // --- GitHub PAT expiry parsing, advance warning & actionable errors ---
  const fixedNow = Date.parse("2026-12-23T12:00:00Z");
  const expUtc = parseGitHubTokenExpiration("2027-01-02 12:00:00 UTC", fixedNow);
  assert.equal(expUtc.dateStr, "2027-01-02");
  assert.equal(expUtc.daysRemaining, 10);
  const expTz = parseGitHubTokenExpiration("2027-01-02 12:00:00 +0000", fixedNow);
  assert.equal(expTz.dateStr, "2027-01-02");
  assert.equal(parseGitHubTokenExpiration("not-a-date", fixedNow), null);

  assert.equal(evaluateTokenStatus({ configured: false, nowMs: fixedNow }).state, "unconfigured");
  assert.equal(evaluateTokenStatus({ configured: false, nowMs: fixedNow }).canWrite, false);
  const expFlag = evaluateTokenStatus({ configured: true, expired: true, nowMs: fixedNow });
  assert.equal(expFlag.state, "expired");
  assert.equal(expFlag.canWrite, false);
  assert.ok(expFlag.warning.includes("GITHUB_PAVE_PUBLISH_TOKEN"));

  const expSoon = evaluateTokenStatus({
    configured: true,
    expiresAtHeader: "2027-01-02 12:00:00 UTC",
    nowMs: fixedNow,
  });
  assert.equal(expSoon.state, "expiring_soon");
  assert.equal(expSoon.canWrite, true);
  assert.ok(expSoon.warning.includes("10 days"));

  const expValid = evaluateTokenStatus({
    configured: true,
    expiresAtHeader: "2027-06-01 12:00:00 UTC",
    nowMs: fixedNow,
  });
  assert.equal(expValid.state, "valid");
  assert.equal(expValid.canWrite, true);
  assert.equal(expValid.warning, null);

  const err401 = formatGitHubWriteError({ status: 401, headers: new Headers() }, "Bad credentials", "publish case");
  assert.equal(err401.status, 401);
  assert.equal(err401.tokenExpired, true);
  assert.ok(err401.error.toLowerCase().includes("expired"));

  const err403Scope = formatGitHubWriteError({ status: 403, headers: new Headers({ "x-ratelimit-remaining": "50" }) }, "Forbidden", "publish case");
  assert.equal(err403Scope.status, 403);
  assert.ok(err403Scope.error.includes("Contents"));

  const err403Rate = formatGitHubWriteError({ status: 403, headers: new Headers({ "x-ratelimit-remaining": "0" }) }, "rate limit", "publish case");
  assert.equal(err403Rate.status, 429);

  const err422 = formatGitHubWriteError({ status: 422, headers: new Headers() }, "conflict", "update branch staging");
  assert.equal(err422.status, 409);
  console.log("✓ GitHub PAT expiry detection, warnings & actionable error formatting passed.");
}

const DB_NAME = "pave-casebook-db";

function runSql(sql) {
  const res = spawnSync(
    "npx",
    ["wrangler", "d1", "execute", DB_NAME, "--local", "--json", `--command=${sql}`],
    { encoding: "utf8" }
  );
  if (res.status !== 0) {
    throw new Error(`D1 SQL failed:\n${sql}\n${res.stderr || res.stdout}`);
  }
  return JSON.parse(res.stdout);
}

console.log("Running local D1 integration tests...\n");

// 1. Insert synthetic case
const testKey = "testkey123456789";
runSql(`DELETE FROM cases WHERE edit_key = '${testKey}';`);
runSql(
  `INSERT INTO cases (edit_key, version, project_title, subject_matter, workflow_status)
   VALUES ('${testKey}', 1, 'D1 Integration Citizens Jury', 'Algorithmic fairness in schools', 'Submission');`
);
const inserted = runSql(`SELECT id, version, project_title, workflow_status FROM cases WHERE edit_key = '${testKey}';`);
const row = inserted[0].results[0];
assert.equal(row.project_title, "D1 Integration Citizens Jury");
assert.equal(row.version, 1);
const cid = row.id;
console.log("✓ Case insert & default constraints passed.");

// 2. FTS5 search trigger check
const ftsRes = runSql(`SELECT rowid FROM cases_fts WHERE cases_fts MATCH 'algorithmic*';`);
assert.ok(ftsRes[0].results.some((r) => r.rowid === cid), "FTS5 should index newly inserted case");
console.log("✓ FTS5 insert trigger & MATCH query passed.");

// 3. Optimistic locking check
const okUpd = runSql(`UPDATE cases SET project_title = 'Updated Jury', version = version + 1 WHERE id = ${cid} AND version = 1;`);
const okChanges = okUpd[0]?.meta?.changes ?? okUpd[0]?.results?.[0]?.changes;
const afterOk = runSql(`SELECT version, project_title FROM cases WHERE id = ${cid};`);
assert.equal(afterOk[0].results[0].version, 2, "Matching version UPDATE must increment version");
assert.equal(afterOk[0].results[0].project_title, "Updated Jury");
if (okChanges !== undefined) assert.equal(okChanges, 1);

const staleUpd = runSql(`UPDATE cases SET project_title = 'Stale Overwrite', version = version + 1 WHERE id = ${cid} AND version = 1;`);
const afterStale = runSql(`SELECT version, project_title FROM cases WHERE id = ${cid};`);
assert.equal(afterStale[0].results[0].version, 2, "Stale version UPDATE must not increment version");
assert.equal(afterStale[0].results[0].project_title, "Updated Jury", "Stale version UPDATE must not overwrite title");
const staleChanges = staleUpd[0]?.meta?.changes;
if (staleChanges !== undefined) assert.equal(staleChanges, 0);
console.log("✓ Optimistic locking conditional UPDATE passed.");

// 4. Soft presence check
runSql(`INSERT INTO case_presence (case_id, session_id, display_name, active_stage, last_seen_at)
        VALUES (${cid}, 'sess-a', 'Alice', 'stage-2', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));`);
runSql(`INSERT INTO case_presence (case_id, session_id, display_name, active_stage, last_seen_at)
        VALUES (${cid}, 'sess-b', 'Bob', 'stage-5', strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-120 seconds'));`);
runSql(`DELETE FROM case_presence WHERE case_id = ${cid} AND last_seen_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-90 seconds');`);
const active = runSql(`SELECT session_id, display_name FROM case_presence WHERE case_id = ${cid};`);
assert.equal(active[0].results.length, 1);
assert.equal(active[0].results[0].display_name, "Alice");
console.log("✓ Soft presence upsert & TTL cleanup passed.");

// 5. Cleanup synthetic record (cascades to presence, FTS delete trigger runs)
runSql(`DELETE FROM cases WHERE id = ${cid};`);
const ftsAfter = runSql(`SELECT rowid FROM cases_fts WHERE rowid = ${cid};`);
assert.equal(ftsAfter[0].results.length, 0, "FTS5 delete trigger should remove deleted case");
console.log("✓ Cascade delete & FTS5 delete trigger passed.");

await runRepositoryTests();

console.log("\nAll local D1 integration tests passed! 🎉");
