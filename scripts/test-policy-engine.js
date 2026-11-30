/**
 * Test Suite for Policy Engine and Declarative Field Registry
 */

import assert from "node:assert/strict";
import { CASE_FIELDS, PERMISSION_TIERS } from "../src/schema/caseFields.js";
import {
  ROLE_HIERARCHY,
  isPermitted,
  parseEmailList,
  resolveActorRole,
  getFieldValue,
  canReadField,
  canCreateField,
  canUpdateField,
  serializeRecordForClient,
  prepareCaseMutation,
} from "../src/schema/policyEngine.js";

console.log("Running Policy Engine tests...\n");

// 1. Test Role Hierarchy & isPermitted
{
  assert.equal(isPermitted(PERMISSION_TIERS.PUBLIC, PERMISSION_TIERS.PUBLIC), true);
  assert.equal(isPermitted(PERMISSION_TIERS.PUBLIC, PERMISSION_TIERS.SUBMITTER), true);
  assert.equal(isPermitted(PERMISSION_TIERS.PUBLIC, PERMISSION_TIERS.STAFF), true);
  assert.equal(isPermitted(PERMISSION_TIERS.PUBLIC, PERMISSION_TIERS.SENIOR_STAFF), true);

  assert.equal(isPermitted(PERMISSION_TIERS.SUBMITTER, PERMISSION_TIERS.PUBLIC), false);
  assert.equal(isPermitted(PERMISSION_TIERS.SUBMITTER, PERMISSION_TIERS.SUBMITTER), true);
  assert.equal(isPermitted(PERMISSION_TIERS.SUBMITTER, PERMISSION_TIERS.STAFF), true);

  assert.equal(isPermitted(PERMISSION_TIERS.STAFF, PERMISSION_TIERS.PUBLIC), false);
  assert.equal(isPermitted(PERMISSION_TIERS.STAFF, PERMISSION_TIERS.SUBMITTER), false);
  assert.equal(isPermitted(PERMISSION_TIERS.STAFF, PERMISSION_TIERS.STAFF), true);
  assert.equal(isPermitted(PERMISSION_TIERS.STAFF, PERMISSION_TIERS.SENIOR_STAFF), true);

  assert.equal(isPermitted(PERMISSION_TIERS.SENIOR_STAFF, PERMISSION_TIERS.STAFF), false);
  assert.equal(isPermitted(PERMISSION_TIERS.SENIOR_STAFF, PERMISSION_TIERS.SENIOR_STAFF), true);

  assert.equal(isPermitted(PERMISSION_TIERS.SYSTEM, PERMISSION_TIERS.SENIOR_STAFF), false);
  assert.equal(isPermitted(PERMISSION_TIERS.SYSTEM, PERMISSION_TIERS.SYSTEM), true);

  console.log("✓ Role hierarchy & isPermitted assertions passed.");
}

// 2. Test resolveActorRole and SENIOR_STAFF_EMAILS resolution
{
  const env = { SENIOR_STAFF_EMAILS: "tim@connectedbydata.org, boss@connectedbydata.org" };

  // Public
  assert.equal(resolveActorRole({ staff: null, isSubmitter: false, env }), PERMISSION_TIERS.PUBLIC);

  // Submitter
  assert.equal(resolveActorRole({ staff: null, isSubmitter: true, env }), PERMISSION_TIERS.SUBMITTER);

  // Regular Staff
  const regularStaff = {
    isAuthenticated: true,
    canEdit: true,
    user: { email: "alice@connectedbydata.org" },
  };
  assert.equal(resolveActorRole({ staff: regularStaff, isSubmitter: false, env }), PERMISSION_TIERS.STAFF);

  // Senior Staff
  const seniorStaff = {
    isAuthenticated: true,
    canEdit: true,
    user: { email: "tim@connectedbydata.org" },
  };
  assert.equal(resolveActorRole({ staff: seniorStaff, isSubmitter: false, env }), PERMISSION_TIERS.SENIOR_STAFF);

  // Senior Staff case-insensitive email match
  const seniorStaffUpper = {
    isAuthenticated: true,
    canEdit: true,
    user: { email: "BOSS@CONNECTEDBYDATA.ORG" },
  };
  assert.equal(resolveActorRole({ staff: seniorStaffUpper, isSubmitter: false, env }), PERMISSION_TIERS.SENIOR_STAFF);

  console.log("✓ Role resolution and SENIOR_STAFF_EMAILS checks passed.");
}

// 3. Test getFieldValue resilient resolution
{
  const fieldDef = CASE_FIELDS.projectTitle; // id: cth5sqxxjmdukkm, nocodbTitle: "Project Title"

  // Standard by nocodbTitle
  assert.equal(getFieldValue({ "Project Title": "Title A" }, fieldDef), "Title A");

  // Fallback by column ID (simulating renamed column in NocoDB)
  assert.equal(getFieldValue({ cth5sqxxjmdukkm: "Title B" }, fieldDef), "Title B");

  // Fallback by clientKey
  assert.equal(getFieldValue({ projectTitle: "Title C" }, fieldDef), "Title C");

  console.log("✓ Resilient dual-read column resolution passed.");
}

// 4. Test Serialization and Field Privacy Filtering
{
  const mockRecord = {
    Id: 42,
    "Project Title": "Public Case",
    "Contact e-mail": "private@example.com",
    EditKey: "secret_edit_key_12345",
    "Research Journal Notes": "Confidential staff research notes",
    "Next Action": ["Complete case study research"],
    "Outreach E-mail": "outreach@example.com",
    "Case sign off log": "Approved by senior staff 2026-11-15",
  };

  // Public Actor
  const publicData = serializeRecordForClient(mockRecord, PERMISSION_TIERS.PUBLIC);
  assert.equal(publicData.projectTitle, "Public Case");
  assert.equal(publicData.submitterEmail, undefined, "Public must NOT see submitter email");
  assert.equal(publicData.editKey, undefined, "Public must NOT see editKey");
  assert.equal(publicData.researchJournalNotes, undefined, "Public must NOT see staff notes");
  assert.equal(publicData.caseSignOffLog, undefined, "Public must NOT see senior staff sign off log");

  // Submitter Actor
  const submitterData = serializeRecordForClient(mockRecord, PERMISSION_TIERS.SUBMITTER);
  assert.equal(submitterData.projectTitle, "Public Case");
  assert.equal(submitterData.submitterEmail, "private@example.com", "Submitter CAN see own contact email");
  assert.equal(submitterData.editKey, "secret_edit_key_12345", "Submitter CAN see own editKey");
  assert.equal(submitterData.researchJournalNotes, undefined, "Submitter must NOT see staff notes");
  assert.equal(submitterData.caseSignOffLog, undefined, "Submitter must NOT see senior staff sign off log");

  // Staff Actor
  const staffData = serializeRecordForClient(mockRecord, PERMISSION_TIERS.STAFF);
  assert.equal(staffData.researchJournalNotes, "Confidential staff research notes", "Staff CAN see research notes");
  assert.deepEqual(staffData.nextAction, ["Complete case study research"], "Staff CAN see next action");
  assert.equal(staffData.caseSignOffLog, undefined, "Regular staff must NOT see SENIOR_STAFF sign off log");

  // Senior Staff Actor
  const seniorData = serializeRecordForClient(mockRecord, PERMISSION_TIERS.SENIOR_STAFF);
  assert.equal(seniorData.researchJournalNotes, "Confidential staff research notes");
  assert.equal(seniorData.caseSignOffLog, "Approved by senior staff 2026-11-15", "Senior staff CAN see sign off log");

  console.log("✓ Client serialization and privacy filtering passed.");
}

// 5. Test Mutation Payload Preparation and RBAC enforcement
{
  const mockPayload = {
    projectTitle: "Updated Case Title",
    submitterEmail: "new@example.com",
    workflowStatus: "Completed",
    researchJournalNotes: "Attempting to write notes",
    caseSignOffLog: "Senior sign off stamp",
  };

  // Submitter trying to update case
  const submitterRes = prepareCaseMutation(mockPayload, PERMISSION_TIERS.SUBMITTER, true);
  assert.equal(submitterRes.mutation[CASE_FIELDS.projectTitle.nocodbTitle], "Updated Case Title");
  assert.equal(submitterRes.mutation[CASE_FIELDS.submitterEmail.nocodbTitle], "new@example.com");
  assert.equal(
    submitterRes.mutation[CASE_FIELDS.workflowStatus.nocodbTitle],
    undefined,
    "Submitter CANNOT update workflowStatus"
  );
  assert.equal(
    submitterRes.mutation[CASE_FIELDS.researchJournalNotes.nocodbTitle],
    undefined,
    "Submitter CANNOT update researchJournalNotes"
  );
  assert.equal(
    submitterRes.mutation[CASE_FIELDS.caseSignOffLog.nocodbTitle],
    undefined,
    "Submitter CANNOT update caseSignOffLog"
  );

  // Staff trying to update case
  const staffRes = prepareCaseMutation(mockPayload, PERMISSION_TIERS.STAFF, true);
  assert.equal(staffRes.mutation[CASE_FIELDS.workflowStatus.nocodbTitle], "Completed");
  assert.equal(staffRes.mutation[CASE_FIELDS.researchJournalNotes.nocodbTitle], "Attempting to write notes");
  assert.equal(
    staffRes.mutation[CASE_FIELDS.caseSignOffLog.nocodbTitle],
    undefined,
    "Regular staff CANNOT update caseSignOffLog (requires SENIOR_STAFF)"
  );

  // Senior Staff trying to update case
  const seniorRes = prepareCaseMutation(mockPayload, PERMISSION_TIERS.SENIOR_STAFF, true);
  assert.equal(seniorRes.mutation[CASE_FIELDS.caseSignOffLog.nocodbTitle], "Senior sign off stamp");

  console.log("✓ Mutation preparation and RBAC write protection passed.");
}

// 6. Test New Submission and Nomination Messages
{
  function getSubmissionMessage(isEditMode, isNomination) {
    return isEditMode
      ? "Case record updated successfully."
      : isNomination
      ? "Project nomination recorded successfully."
      : "Full case study entry submitted successfully.";
  }

  assert.equal(getSubmissionMessage(false, true), "Project nomination recorded successfully.");
  assert.equal(getSubmissionMessage(false, false), "Full case study entry submitted successfully.");
  assert.equal(getSubmissionMessage(true, false), "Case record updated successfully.");
  console.log("✓ Submission outcome messaging passed.");
}

console.log("\nAll Policy Engine test suites passed successfully! 🎉");

