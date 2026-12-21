/**
 * PAVE Case Book - Declarative Field Registry for `cases` (Cloudflare D1)
 *
 * Canonical mapping between SQLite `dbColumn` names, client JSON `clientKey`
 * properties, data types, validation constraints, and RBAC permissions.
 *
 * Permission Tiers (Clerk + EditKey):
 *   PUBLIC:       Anonymous visitors (or Clerk users without PAVE permissions)
 *   SUBMITTER:    Case submitter possessing a valid matching EditKey
 *   STAFF:        Clerk user with `pave:editor` (in public_metadata.permissions)
 *   SENIOR_STAFF: Clerk user with `pave:curator` (implies `pave:editor`)
 *   SYSTEM:       Worker/database internals only
 */

export const PERMISSION_TIERS = {
  PUBLIC: "PUBLIC",
  SUBMITTER: "SUBMITTER",
  STAFF: "STAFF",
  SENIOR_STAFF: "SENIOR_STAFF",
  SYSTEM: "SYSTEM",
};

export const PAVE_PERMISSIONS = {
  EDITOR: "pave:editor",
  CURATOR: "pave:curator",
};

export const CURATOR_ONLY_WORKFLOW_STATUSES = ["Completed", "Rejected"];

export const WORKFLOW_STATUS_OPTIONS = [
  "Nomination",
  "Submission",
  "Draft",
  "Under Review",
  "Completed",
  "Rejected",
  "Duplicate",
];

export const CURATION_DECISION_OPTIONS = [
  "Featured Full Case",
  "Full Case",
  "Mapping Entry",
  "Do not include",
];

export const CASE_FIELDS = {
  id: {
    id: "c7gnpxx1by75qa2",
    dbColumn: "id",
    nocodbTitle: "Id",
    clientKey: "id",
    type: "ID",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.SYSTEM,
      update: PERMISSION_TIERS.SYSTEM,
    },
  },
  projectTitle: {
    id: "cth5sqxxjmdukkm",
    dbColumn: "project_title",
    nocodbTitle: "Project Title",
    clientKey: "projectTitle",
    type: "SingleLineText",
    label: "Project Title",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER,
    },
    validation: {
      required: true,
      maxLength: 250,
    },
  },
  projectUrl: {
    id: "clzg76lhhtaw1ui",
    dbColumn: "project_url",
    nocodbTitle: "Project URL",
    clientKey: "projectUrl",
    type: "URL",
    label: "Project URL",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER,
    },
    validation: {
      isUrl: true,
      maxLength: 500,
    },
  },
  projectDescription: {
    id: "c53azieq3jktkug",
    dbColumn: "project_description",
    nocodbTitle: "Provide a brief description of the project",
    clientKey: "projectDescription",
    type: "LongText",
    label: "Project description",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER,
    },
    validation: { maxLength: 10000 },
  },
  importanceReason: {
    id: "c5q36qp64f3ukdw",
    dbColumn: "importance_reason",
    nocodbTitle: "Why is this project important to include in the case book?",
    clientKey: "importanceReason",
    type: "LongText",
    label: "Why is this project important?",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER,
    },
    validation: { maxLength: 5000 },
  },
  initiatedMethods: {
    id: "cv0j55urcc7qc4t",
    dbColumn: "initiated_methods",
    nocodbTitle: "How was the project initiated?",
    clientKey: "initiatedMethods",
    type: "MultiSelect",
    label: "How was the project initiated?",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER,
    },
    validation: {
      maxItems: 5,
      options: [
        "Commissioned",
        "Academic research",
        "Community Led",
        "Co-created",
        "Other",
      ],
    },
  },
  startYear: {
    id: "c5lszm03eo9j6xc",
    dbColumn: "start_year",
    nocodbTitle: "What year did the project start?",
    clientKey: "startYear",
    type: "Number",
    label: "Start year",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER,
    },
    validation: { min: 1950, max: 2050 },
  },
  projectStatus: {
    id: "clnc9o6jnu3fxst",
    dbColumn: "project_status",
    nocodbTitle: "Project status",
    clientKey: "projectStatus",
    type: "SingleSelect",
    label: "Project status",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER,
    },
    validation: {
      options: ["Planned", "In Progress", "Complete"],
    },
  },
  endYear: {
    id: "cq5swskfvb2o3al",
    dbColumn: "end_year",
    nocodbTitle: "What year did the project conclude?",
    clientKey: "endYear",
    type: "Number",
    label: "End year",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER,
    },
    validation: { min: 1950, max: 2050 },
  },
  submitterName: {
    id: "czp4p3u91facz7t",
    dbColumn: "submitter_name",
    nocodbTitle: "Submitted by",
    clientKey: "submitterName",
    type: "SingleLineText",
    label: "Submitted by",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER,
    },
    validation: { maxLength: 150 },
  },
  submitterEmail: {
    id: "c25htvd9z7984fw",
    dbColumn: "submitter_email",
    nocodbTitle: "Contact e-mail",
    clientKey: "submitterEmail",
    type: "Email",
    label: "Contact e-mail",
    permissions: {
      read: PERMISSION_TIERS.SUBMITTER,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER,
    },
    validation: {
      required: true,
      isEmail: true,
      maxLength: 150,
    },
  },
  submitterRoles: {
    id: "cblgdml8bx8my26",
    dbColumn: "submitter_roles",
    nocodbTitle: "Submitter role",
    clientKey: "submitterRoles",
    type: "MultiSelect",
    label: "Submitter role",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER,
    },
    validation: {
      maxItems: 10,
      options: [
        "Project leader",
        "Project team",
        "Participant",
        "Observer",
        "Other",
        "Not involved",
        "Commissioner",
      ],
    },
  },
  additionalAcknowledgements: {
    id: "cbxhvqqz0hyritc",
    dbColumn: "additional_acknowledgements",
    nocodbTitle: "Additional acknowledgements",
    clientKey: "additionalAcknowledgements",
    type: "SingleLineText",
    label: "Additional acknowledgements",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER,
    },
    validation: { maxLength: 500 },
  },
  aiForms: {
    id: "cx4uxmcr21x7gdf",
    dbColumn: "ai_forms",
    nocodbTitle: "What form of AI is the project about?",
    clientKey: "aiForms",
    type: "MultiSelect",
    label: "Form of AI",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER,
    },
    validation: {
      maxItems: 10,
      options: [
        "Generative AI",
        "Predictive AI",
        "Specific AI system(s)",
        "AI in general",
        "Current issues",
        "Future issues",
      ],
    },
  },
  subjectMatter: {
    id: "cyw46c9wovrhrqq",
    dbColumn: "subject_matter",
    nocodbTitle: "Describe the subject matter in your own words (one line)",
    clientKey: "subjectMatter",
    type: "SingleLineText",
    label: "Subject matter",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER,
    },
    validation: { maxLength: 300 },
  },
  projectGoals: {
    id: "cjv9q8y54k49blr",
    dbColumn: "project_goals",
    nocodbTitle: "Project goals",
    clientKey: "projectGoals",
    type: "MultiSelect",
    label: "Project goals",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER,
    },
    validation: {
      maxItems: 15,
      options: [
        "Policy: Inform a policy-making process",
        "Quantitative: Generate statistical evidence on public attitudes to AI",
        "Qualitative: Capture qualitative evidence on public attitudes to AI",
        "Empowerment: Build community power with respect to AI",
        "Methods: Create re-usable participation tools & methods",
        "Capacity: Build participant capacity to engage with AI",
        "AI Development: Shape the development of AI tools",
        "Audit: Review design or implementation of AI tools",
        "Evaluate: Check the quality of evidence or engagement processes",
      ],
    },
  },
  inclusionEfforts: {
    id: "ci4tsuus4h63y9p",
    dbColumn: "inclusion_efforts",
    nocodbTitle: "Inclusion efforts",
    clientKey: "inclusionEfforts",
    type: "LongText",
    label: "Inclusion efforts",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER,
    },
    validation: { maxLength: 5000 },
  },
  limitations: {
    id: "cbjiqt7ng01w7up",
    dbColumn: "limitations",
    nocodbTitle: "What limitations to the project should be noted?",
    clientKey: "limitations",
    type: "LongText",
    label: "Limitations",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER,
    },
    validation: { maxLength: 5000 },
  },
  headlineFindings: {
    id: "ckho3plzj1s7a0x",
    dbColumn: "headline_findings",
    nocodbTitle: "Headline findings",
    clientKey: "headlineFindings",
    type: "LongText",
    label: "Headline findings",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER,
    },
    validation: { maxLength: 10000 },
  },
  aiAssistance: {
    id: "czt5nob1s4ki2vz",
    dbColumn: "ai_assistance",
    nocodbTitle: "Was AI used to assist in summary generation?",
    clientKey: "aiAssistance",
    type: "MultiSelect",
    label: "AI assistance disclosure",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER,
    },
    validation: {
      maxItems: 5,
      options: [
        "AI was used in generating this summary",
        "The summary has been edited and checked for accuracy",
        "The summary was written by hand",
      ],
    },
  },
  publishedResources: {
    id: "c92rhvwj8m8b1uh",
    dbColumn: "published_resources",
    nocodbTitle: "Which of the following resources are available for this project?",
    clientKey: "publishedResources",
    type: "MultiSelect",
    label: "Available resources",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER,
    },
    validation: {
      maxItems: 10,
      options: [
        "A project report",
        "A project video",
        "An independent evaluation",
        "A research poster",
        "A method guide or toolkit",
      ],
    },
  },
  photosAvailable: {
    id: "c0l1pact6lgg1l3",
    dbColumn: "photos_available",
    nocodbTitle: "Photos available?",
    clientKey: "photosAvailable",
    type: "MultiSelect",
    label: "Photos available?",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER,
    },
    validation: {
      maxItems: 5,
      options: [
        "I have photos from this project to upload",
        "Photos may be available from this project - contact me later",
        "There are no photos available from this project",
      ],
    },
  },
  photosAndImages: {
    id: "czjfu6u1tq78lux",
    dbColumn: "photos_and_images",
    nocodbTitle: "Photos and images",
    clientKey: "photosAndImages",
    type: "Attachment",
    label: "Photos and images",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER,
    },
    validation: { maxItems: 20 },
  },
  methodImage: {
    id: "chy02gfwyc8nomc",
    dbColumn: "method_image",
    nocodbTitle: "Method Image",
    clientKey: "methodImage",
    type: "Attachment",
    label: "Method image",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.STAFF,
      update: PERMISSION_TIERS.STAFF,
    },
    validation: { maxItems: 1 },
  },
  methodImageCaption: {
    id: "c4mbzgiy5ytwtyb",
    dbColumn: "method_image_caption",
    nocodbTitle: "Method image caption",
    clientKey: "methodImageCaption",
    type: "SingleLineText",
    label: "Method image caption",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.STAFF,
      update: PERMISSION_TIERS.STAFF,
    },
    validation: { maxLength: 500 },
  },
  targetGroup: {
    id: "ckkmwfrywkprtr6",
    dbColumn: "target_group",
    nocodbTitle: "Target group",
    clientKey: "targetGroup",
    type: "LongText",
    label: "Target group",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER,
    },
    validation: { maxLength: 5000 },
  },
  participationLocations: {
    id: "cuziaddy8kt8iqq",
    dbColumn: "participation_locations",
    nocodbTitle: "Participation locations",
    clientKey: "participationLocations",
    type: "LongText",
    label: "Participation locations",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER,
    },
    validation: { maxLength: 5000 },
  },

  // ---------------- Staff (pave:editor) Fields ----------------
  workflowStatus: {
    id: "cbjkrq2vdqzzzab",
    dbColumn: "workflow_status",
    nocodbTitle: "Workflow: Status",
    clientKey: "workflowStatus",
    type: "SingleSelect",
    label: "Workflow Status",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.STAFF,
      update: PERMISSION_TIERS.STAFF,
    },
    optionPermissions: {
      Completed: PERMISSION_TIERS.SENIOR_STAFF,
      Rejected: PERMISSION_TIERS.SENIOR_STAFF,
    },
    validation: {
      options: WORKFLOW_STATUS_OPTIONS,
    },
  },
  researchJournalNotes: {
    id: "ckqlbjuo3j3ff1v",
    dbColumn: "research_journal_notes",
    nocodbTitle: "Research Journal Notes",
    clientKey: "researchJournalNotes",
    type: "LongText",
    label: "Research Journal Notes",
    permissions: {
      read: PERMISSION_TIERS.STAFF,
      create: PERMISSION_TIERS.STAFF,
      update: PERMISSION_TIERS.STAFF,
    },
    validation: { maxLength: 20000 },
  },
  nextAction: {
    id: "crfskvt5gfqvbmk",
    dbColumn: "next_action",
    nocodbTitle: "Next Action",
    clientKey: "nextAction",
    type: "MultiSelect",
    label: "Next Action",
    permissions: {
      read: PERMISSION_TIERS.STAFF,
      create: PERMISSION_TIERS.STAFF,
      update: PERMISSION_TIERS.STAFF,
    },
    validation: {
      maxItems: 15,
      options: [
        "Invite to submit their own case",
        "Find contact details",
        "Complete case study research",
        "Peer-review",
        "Triage assessment",
        "Invited to submit",
        "Await submission",
        "PAIRS Case to Invite or Write Up",
        "Completed: Ready to publish",
        "Low priority: Come back to",
      ],
    },
  },
  outreachEmail: {
    id: "c08pz0l1utbpfu0",
    dbColumn: "outreach_email",
    nocodbTitle: "Outreach E-mail",
    clientKey: "outreachEmail",
    type: "Email",
    label: "Outreach E-mail",
    permissions: {
      read: PERMISSION_TIERS.STAFF,
      create: PERMISSION_TIERS.STAFF,
      update: PERMISSION_TIERS.STAFF,
    },
    validation: {
      isEmail: true,
      maxLength: 254,
    },
  },
  caseLocationInternal: {
    id: "cwq0f4ez44vf3ft",
    dbColumn: "case_location_internal",
    nocodbTitle: "Case Location (Internal field)",
    clientKey: "caseLocationInternal",
    type: "SingleLineText",
    label: "Case Location (Internal)",
    permissions: {
      read: PERMISSION_TIERS.STAFF,
      create: PERMISSION_TIERS.STAFF,
      update: PERMISSION_TIERS.STAFF,
    },
    validation: { maxLength: 500 },
  },
  theme: {
    id: "cffjfrb7spc6gf1",
    dbColumn: "theme",
    nocodbTitle: "Theme",
    clientKey: "theme",
    type: "MultiSelect",
    label: "Theme",
    permissions: {
      read: PERMISSION_TIERS.STAFF,
      create: PERMISSION_TIERS.STAFF,
      update: PERMISSION_TIERS.STAFF,
    },
    validation: {
      maxItems: 20,
      options: [
        "Education",
        "Healthcare",
        "Environment",
        "Safety",
        "Work",
        "Youth",
        "Artificial Intelligence",
        "Infrastructure",
        "Social media",
        "Language",
        "Identity",
        "Research",
        "Public Services",
        "Justice",
        "Privacy",
        "Culture",
        "Cities",
        "Internet governance",
      ],
    },
  },
  levelOfEngagement: {
    id: "c31axgot20sgto2",
    dbColumn: "level_of_engagement",
    nocodbTitle: "Level of engagement",
    clientKey: "levelOfEngagement",
    type: "SingleSelect",
    label: "Level of engagement",
    permissions: {
      read: PERMISSION_TIERS.STAFF,
      create: PERMISSION_TIERS.STAFF,
      update: PERMISSION_TIERS.STAFF,
    },
    validation: {
      options: ["Professional", "Community", "National", "Global"],
    },
  },
  autoSummary: {
    id: "c7xjh0eo76lnm2u",
    dbColumn: "auto_summary",
    nocodbTitle: "Auto-Summary",
    clientKey: "autoSummary",
    type: "LongText",
    label: "Auto-Summary",
    permissions: {
      read: PERMISSION_TIERS.STAFF,
      create: PERMISSION_TIERS.STAFF,
      update: PERMISSION_TIERS.STAFF,
    },
    validation: { maxLength: 20000 },
  },
  airtableId: {
    id: "c8adfqx76vn2t1s",
    dbColumn: "airtable_id",
    nocodbTitle: "AirTable ID",
    clientKey: "airtableId",
    type: "SingleLineText",
    label: "AirTable ID",
    permissions: {
      read: PERMISSION_TIERS.STAFF,
      create: PERMISSION_TIERS.SYSTEM,
      update: PERMISSION_TIERS.SENIOR_STAFF,
    },
    validation: { maxLength: 100 },
  },

  // ---------------- Curator (pave:curator / SENIOR_STAFF) Fields ----------------
  curationDecision: {
    id: "ctz220ss4ll50mp",
    dbColumn: "curation_decision",
    nocodbTitle: "Curation decision",
    clientKey: "curationDecision",
    type: "SingleSelect",
    label: "Curation decision",
    permissions: {
      read: PERMISSION_TIERS.STAFF,
      create: PERMISSION_TIERS.SENIOR_STAFF,
      update: PERMISSION_TIERS.SENIOR_STAFF,
    },
    validation: {
      options: CURATION_DECISION_OPTIONS,
    },
  },
  caseSignOffLog: {
    id: "cdpnov2t722iein",
    dbColumn: "case_sign_off_log",
    nocodbTitle: "Case sign off log",
    clientKey: "caseSignOffLog",
    type: "LongText",
    label: "Case sign off log",
    permissions: {
      read: PERMISSION_TIERS.SENIOR_STAFF,
      create: PERMISSION_TIERS.SENIOR_STAFF,
      update: PERMISSION_TIERS.SENIOR_STAFF,
    },
    validation: { maxLength: 5000 },
  },

  // ---------------- System-Managed Scalar Fields ----------------
  editKey: {
    id: "cbazstmc65mq4ev",
    dbColumn: "edit_key",
    nocodbTitle: "EditKey",
    clientKey: "editKey",
    type: "SingleLineText",
    label: "EditKey",
    permissions: {
      read: PERMISSION_TIERS.SUBMITTER,
      create: PERMISSION_TIERS.SYSTEM,
      update: PERMISSION_TIERS.SYSTEM,
    },
    validation: { maxLength: 60 },
  },
  version: {
    dbColumn: "version",
    clientKey: "version",
    type: "Number",
    label: "Version",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.SYSTEM,
      update: PERMISSION_TIERS.SYSTEM,
    },
  },
  updatedByName: {
    dbColumn: "updated_by_name",
    clientKey: "updatedByName",
    type: "SingleLineText",
    label: "Last updated by",
    permissions: {
      read: PERMISSION_TIERS.STAFF,
      create: PERMISSION_TIERS.SYSTEM,
      update: PERMISSION_TIERS.SYSTEM,
    },
  },
  createdAt: {
    id: "cy7qro2mpc42use",
    dbColumn: "created_at",
    nocodbTitle: "Created At",
    clientKey: "createdAt",
    type: "CreatedTime",
    label: "Created At",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.SYSTEM,
      update: PERMISSION_TIERS.SYSTEM,
    },
  },
  updatedAt: {
    id: "cjrnp2rvouit0xo",
    dbColumn: "updated_at",
    nocodbTitle: "Updated At",
    clientKey: "updatedAt",
    type: "LastModifiedTime",
    label: "Updated At",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.SYSTEM,
      update: PERMISSION_TIERS.SYSTEM,
    },
  },
};

export const CASE_FIELDS_BY_ID = new Map(
  Object.values(CASE_FIELDS)
    .filter((f) => Boolean(f.id))
    .map((f) => [f.id, f])
);

export const CASE_FIELDS_BY_DB_COLUMN = new Map(
  Object.values(CASE_FIELDS)
    .filter((f) => Boolean(f.dbColumn))
    .map((f) => [f.dbColumn, f])
);

export const CASE_FIELDS_BY_NOCODB_TITLE = new Map(
  Object.values(CASE_FIELDS)
    .filter((f) => Boolean(f.nocodbTitle))
    .map((f) => [f.nocodbTitle, f])
);

export const CASE_SCALAR_DB_COLUMNS = Object.values(CASE_FIELDS)
  .map((f) => f.dbColumn)
  .filter(Boolean);

/**
 * Find a field definition by clientKey, SQLite dbColumn, legacy NocoDB ID, or title.
 */
export function findCaseField(identifier) {
  if (!identifier) return null;
  if (CASE_FIELDS[identifier]) return CASE_FIELDS[identifier];
  if (CASE_FIELDS_BY_DB_COLUMN.has(identifier)) return CASE_FIELDS_BY_DB_COLUMN.get(identifier);
  if (CASE_FIELDS_BY_ID.has(identifier)) return CASE_FIELDS_BY_ID.get(identifier);
  if (CASE_FIELDS_BY_NOCODB_TITLE.has(identifier)) return CASE_FIELDS_BY_NOCODB_TITLE.get(identifier);
  return null;
}
