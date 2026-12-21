/**
 * Test Suite for Policy Engine, Clerk RBAC, Curator-Only Rules & Conflict Detection
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { CASE_FIELDS, PERMISSION_TIERS } from "../src/schema/caseFields.js";
import {
  isPermitted,
  resolveActorRole,
  canSetOption,
  serializeRecordForClient,
  prepareCaseMutation,
  detectOverlappingEdits,
} from "../src/schema/policyEngine.js";
import { isAdminHost, extractPavePermissions } from "../src/auth/clerk.js";

console.log("Running Policy Engine & Clerk RBAC tests...\n");

// 1. Role Hierarchy & isPermitted
{
  assert.equal(isPermitted(PERMISSION_TIERS.PUBLIC, PERMISSION_TIERS.PUBLIC), true);
  assert.equal(isPermitted(PERMISSION_TIERS.SUBMITTER, PERMISSION_TIERS.PUBLIC), false);
  assert.equal(isPermitted(PERMISSION_TIERS.STAFF, PERMISSION_TIERS.SUBMITTER), false);
  assert.equal(isPermitted(PERMISSION_TIERS.STAFF, PERMISSION_TIERS.STAFF), true);
  assert.equal(isPermitted(PERMISSION_TIERS.STAFF, PERMISSION_TIERS.SENIOR_STAFF), true);
  assert.equal(isPermitted(PERMISSION_TIERS.SENIOR_STAFF, PERMISSION_TIERS.STAFF), false);
  assert.equal(isPermitted(PERMISSION_TIERS.SENIOR_STAFF, PERMISSION_TIERS.SENIOR_STAFF), true);
  assert.equal(isPermitted(PERMISSION_TIERS.SYSTEM, PERMISSION_TIERS.SENIOR_STAFF), false);
  console.log("✓ Role hierarchy & isPermitted assertions passed.");
}

// 2. Clerk public_metadata.permissions extraction & role mapping
{
  assert.deepEqual(extractPavePermissions({ public_metadata: { permissions: ["pave:editor"] } }), ["pave:editor"]);
  assert.deepEqual(
    extractPavePermissions({ public_metadata: { permissions: ["other:admin", "pave:curator", "PAVE:EDITOR"] } }),
    ["pave:curator", "pave:editor"]
  );
  assert.deepEqual(extractPavePermissions({ public_metadata: { permissions: ["other:viewer"] } }), []);

  // Signed into Clerk without PAVE permissions -> PUBLIC
  const nonPaveClerk = { isAuthenticated: false, clerkSignedIn: true, hasPaveAccess: false, permissions: [] };
  assert.equal(resolveActorRole({ staff: nonPaveClerk, isSubmitter: false }), PERMISSION_TIERS.PUBLIC);
  assert.equal(resolveActorRole({ staff: nonPaveClerk, isSubmitter: true }), PERMISSION_TIERS.SUBMITTER);

  // pave:editor -> STAFF
  const editor = { isAuthenticated: true, hasPaveAccess: true, isCurator: false, permissions: ["pave:editor"] };
  assert.equal(resolveActorRole({ staff: editor, isSubmitter: false }), PERMISSION_TIERS.STAFF);

  // pave:curator -> SENIOR_STAFF (implies editor)
  const curator = { isAuthenticated: true, hasPaveAccess: true, isCurator: true, permissions: ["pave:curator"] };
  assert.equal(resolveActorRole({ staff: curator, isSubmitter: false }), PERMISSION_TIERS.SENIOR_STAFF);

  console.log("✓ Clerk public_metadata RBAC mapping passed.");
}

// 3. Dual-Domain Host Detection
{
  const env = {
    PUBLIC_FORM_ORIGIN: "https://form.pavecasebook.org",
    ADMIN_ORIGIN: "https://pave.tools.citizens-track.org",
  };
  assert.equal(isAdminHost(new URL("https://form.pavecasebook.org/"), env), false);
  assert.equal(isAdminHost(new URL("https://form.pavecasebook.org/kanban"), env), false);
  assert.equal(isAdminHost(new URL("https://pave.tools.citizens-track.org/"), env), true);
  assert.equal(isAdminHost(new URL("https://pave.tools.citizens-track.org/kanban"), env), true);
  assert.equal(isAdminHost(new URL("http://localhost:8787/"), env), true);
  assert.equal(isAdminHost(new URL("http://localhost:8787/?mode=public"), env), false);
  assert.equal(isAdminHost(new URL("https://evil.example.com/"), env), false);
  console.log("✓ Dual-domain host isolation passed.");
}

// 4. SQLite dbColumn Serialization & Privacy Filtering
{
  const dbRow = {
    id: 101,
    edit_key: "secret_key_123456",
    project_title: "Citizens Assembly on AI",
    submitter_email: "private@example.org",
    workflow_status: "Under Review",
    curation_decision: "Full Case",
    research_journal_notes: "Internal note",
    next_action: JSON.stringify(["Peer-review"]),
    case_sign_off_log: "Approved by curator",
  };

  const pub = serializeRecordForClient(dbRow, PERMISSION_TIERS.PUBLIC);
  assert.equal(pub.projectTitle, "Citizens Assembly on AI");
  assert.equal(pub.submitterEmail, undefined);
  assert.equal(pub.editKey, undefined);
  assert.equal(pub.curationDecision, undefined);
  assert.equal(pub.caseSignOffLog, undefined);

  const sub = serializeRecordForClient(dbRow, PERMISSION_TIERS.SUBMITTER);
  assert.equal(sub.submitterEmail, "private@example.org");
  assert.equal(sub.editKey, "secret_key_123456");
  assert.equal(sub.researchJournalNotes, undefined);

  const ed = serializeRecordForClient(dbRow, PERMISSION_TIERS.STAFF);
  assert.equal(ed.researchJournalNotes, "Internal note");
  assert.equal(ed.curationDecision, "Full Case");
  assert.deepEqual(ed.nextAction, ["Peer-review"]);
  assert.equal(ed.caseSignOffLog, undefined, "Editor must NOT see curator sign-off log");

  const cur = serializeRecordForClient(dbRow, PERMISSION_TIERS.SENIOR_STAFF);
  assert.equal(cur.caseSignOffLog, "Approved by curator", "Curator CAN see sign-off log");
  console.log("✓ D1 serialization & privacy filtering passed.");
}

// 5. Curator-Only Restrictions (optionPermissions + Curation decision + Sign-Off Log)
{
  assert.equal(canSetOption(CASE_FIELDS.workflowStatus, "Draft", PERMISSION_TIERS.STAFF), true);
  assert.equal(canSetOption(CASE_FIELDS.workflowStatus, "Completed", PERMISSION_TIERS.STAFF), false);
  assert.equal(canSetOption(CASE_FIELDS.workflowStatus, "Rejected", PERMISSION_TIERS.STAFF), false);
  assert.equal(canSetOption(CASE_FIELDS.workflowStatus, "Completed", PERMISSION_TIERS.SENIOR_STAFF), true);
  assert.equal(canSetOption(CASE_FIELDS.workflowStatus, "Rejected", PERMISSION_TIERS.SENIOR_STAFF), true);

  const existing = { workflow_status: "Under Review", curation_decision: "Mapping Entry", case_sign_off_log: "" };

  // Editor CAN set Draft and edit research notes
  const okEditor = prepareCaseMutation(
    { workflowStatus: "Draft", researchJournalNotes: "Checking sources" },
    PERMISSION_TIERS.STAFF,
    true,
    { existingRecord: existing }
  );
  assert.equal(okEditor.permissionErrors.length, 0);
  assert.equal(okEditor.mutation.workflow_status, "Draft");
  assert.equal(okEditor.mutation.research_journal_notes, "Checking sources");

  // Editor CANNOT set Completed
  const blockCompleted = prepareCaseMutation(
    { workflowStatus: "Completed" },
    PERMISSION_TIERS.STAFF,
    true,
    { existingRecord: existing }
  );
  assert.equal(blockCompleted.permissionErrors.length, 1);

  // Editor CANNOT set Rejected
  const blockRejected = prepareCaseMutation(
    { workflowStatus: "Rejected" },
    PERMISSION_TIERS.STAFF,
    true,
    { existingRecord: existing }
  );
  assert.equal(blockRejected.permissionErrors.length, 1);

  // Editor CANNOT change Curation decision
  const blockCuration = prepareCaseMutation(
    { curationDecision: "Featured Full Case" },
    PERMISSION_TIERS.STAFF,
    true,
    { existingRecord: existing }
  );
  assert.equal(blockCuration.permissionErrors.length, 1);

  // Editor submitting unchanged Curation decision is NOT blocked
  const sameCuration = prepareCaseMutation(
    { curationDecision: "Mapping Entry" },
    PERMISSION_TIERS.STAFF,
    true,
    { existingRecord: existing }
  );
  assert.equal(sameCuration.permissionErrors.length, 0);

  // Editor CANNOT change Case sign off log
  const blockSignOff = prepareCaseMutation(
    { caseSignOffLog: "Trying to sign off" },
    PERMISSION_TIERS.STAFF,
    true,
    { existingRecord: existing }
  );
  assert.equal(blockSignOff.permissionErrors.length, 1);

  // Editor CANNOT move a Completed case back to Draft
  const blockUnlock = prepareCaseMutation(
    { workflowStatus: "Draft" },
    PERMISSION_TIERS.STAFF,
    true,
    { existingRecord: { workflow_status: "Completed" } }
  );
  assert.equal(blockUnlock.permissionErrors.length, 1);

  // Curator CAN do all of the above
  const curatorOk = prepareCaseMutation(
    { workflowStatus: "Completed", curationDecision: "Featured Full Case", caseSignOffLog: "Approved by curator" },
    PERMISSION_TIERS.SENIOR_STAFF,
    true,
    { existingRecord: existing }
  );
  assert.equal(curatorOk.permissionErrors.length, 0);
  assert.equal(curatorOk.mutation.workflow_status, "Completed");
  assert.equal(curatorOk.mutation.curation_decision, "Featured Full Case");
  assert.equal(curatorOk.mutation.case_sign_off_log, "Approved by curator");

  console.log("✓ Curator-only field and option permissions passed.");
}

// 6. Field-Level Diff & Non-Overlapping Merge vs Conflict Detection
{
  const nonOverlap = detectOverlappingEdits(
    ["researchJournalNotes"],
    [],
    ["headlineFindings", "headline_findings"],
    []
  );
  assert.equal(nonOverlap.hasConflict, false);

  const scalarOverlap = detectOverlappingEdits(
    ["headlineFindings"],
    [],
    ["headline_findings"],
    []
  );
  assert.equal(scalarOverlap.hasConflict, true);

  const listOverlap = detectOverlappingEdits(
    [],
    ["messages"],
    [],
    ["messages"]
  );
  assert.equal(listOverlap.hasConflict, true);

  console.log("✓ Concurrent edit overlap & conflict detection passed.");
}

// 7. Clerk Core 3 SDK Version Guard (prevents accidental revert to Core 2)
{
  const rootDir = path.resolve(process.cwd());
  const authJs = fs.readFileSync(path.join(rootDir, "public/auth.js"), "utf8");
  const authJsCode = authJs
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
  const pkgJson = JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf8"));

  assert.match(authJsCode, /@clerk\/ui@1\/dist\/ui\.browser\.js/, "public/auth.js must load @clerk/ui@1 (Clerk Core 3)");
  assert.match(
    authJsCode,
    /@clerk\/clerk-js@6\/dist\/clerk\.browser\.js/,
    "public/auth.js must load @clerk/clerk-js@6 (Clerk Core 3)"
  );
  assert.match(
    authJsCode,
    /__internal_ClerkUICtor/,
    "public/auth.js must pass ClerkUI constructor into clerk.load()"
  );
  assert.doesNotMatch(
    authJsCode,
    /@clerk\/clerk-js@[45]\b/,
    "public/auth.js must NOT load outdated Clerk Core 2 (@clerk/clerk-js@5 or @4)"
  );

  const backendVer = pkgJson.dependencies?.["@clerk/backend"] || "";
  const majorMatch = backendVer.match(/(\d+)/);
  assert.ok(
    majorMatch && Number(majorMatch[1]) >= 3,
    `package.json @clerk/backend must be >= 3.x (found "${backendVer}")`
  );
  console.log("✓ Clerk Core 3 SDK version guard passed.");
}

console.log("\nAll Policy Engine, Clerk RBAC & Concurrency tests passed! 🎉");
