/**
 * PAVE Case Book - Declarative Field Registry for Cases Table (m1e33iafsgoy4re)
 *
 * Provides a canonical mapping between internal NocoDB column IDs, current
 * column titles, client JSON property names, data types, and RBAC permissions.
 *
 * Security Model:
 *   PUBLIC: Anonymous public user (e.g. initial submission)
 *   SUBMITTER: Case submitter with valid EditKey for this specific case
 *   STAFF: Authenticated NocoDB editor
 *   SENIOR_STAFF: Authenticated NocoDB editor whose email is listed in SENIOR_STAFF_EMAILS
 *   SYSTEM: Database/Worker internals (read/write restricted from clients)
 *
 * Generated automatically by scripts/update-case-fields.js
 */

export const PERMISSION_TIERS = {
  PUBLIC: "PUBLIC",
  SUBMITTER: "SUBMITTER",
  STAFF: "STAFF",
  SENIOR_STAFF: "SENIOR_STAFF",
  SYSTEM: "SYSTEM",
};

export const CASE_FIELDS = {
  id: {
    id: "c7gnpxx1by75qa2",
    nocodbTitle: "Id",
    clientKey: "id",
    type: "ID",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.SYSTEM,
      update: PERMISSION_TIERS.SYSTEM
    }
  },
  projectTitle: {
    id: "cth5sqxxjmdukkm",
    nocodbTitle: "Project Title",
    clientKey: "projectTitle",
    type: "SingleLineText",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER
    },
    validation: {
      required: true,
      maxLength: 250
    }
  },
  projectUrl: {
    id: "clzg76lhhtaw1ui",
    nocodbTitle: "Project URL",
    clientKey: "projectUrl",
    type: "URL",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER
    },
    validation: {
      isUrl: true,
      maxLength: 500
    }
  },
  projectDescription: {
    id: "c53azieq3jktkug",
    nocodbTitle: "Provide a brief description of the project",
    clientKey: "projectDescription",
    type: "LongText",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER
    },
    validation: {
      maxLength: 10000
    }
  },
  importanceReason: {
    id: "c5q36qp64f3ukdw",
    nocodbTitle: "Why is this project important to include in the case book?",
    clientKey: "importanceReason",
    type: "LongText",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER
    },
    validation: {
      maxLength: 5000
    }
  },
  initiatedMethods: {
    id: "cv0j55urcc7qc4t",
    nocodbTitle: "How was the project initiated?",
    clientKey: "initiatedMethods",
    type: "MultiSelect",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER
    },
    validation: {
      maxItems: 5,
      options: [
        "Commissioned",
        "Academic research",
        "Community Led",
        "Co-created",
        "Other"
      ]
    }
  },
  startYear: {
    id: "c5lszm03eo9j6xc",
    nocodbTitle: "What year did the project start?",
    clientKey: "startYear",
    type: "Number",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER
    },
    validation: {
      min: 1950,
      max: 2050
    }
  },
  projectStatus: {
    id: "clnc9o6jnu3fxst",
    nocodbTitle: "Project status",
    clientKey: "projectStatus",
    type: "SingleSelect",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER
    },
    validation: {
      options: [
        "Planned",
        "In Progress",
        "Complete"
      ]
    }
  },
  endYear: {
    id: "cq5swskfvb2o3al",
    nocodbTitle: "What year did the project conclude?",
    clientKey: "endYear",
    type: "Number",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER
    },
    validation: {
      min: 1950,
      max: 2050
    }
  },
  submitterName: {
    id: "czp4p3u91facz7t",
    nocodbTitle: "Submitted by",
    clientKey: "submitterName",
    type: "SingleLineText",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER
    },
    validation: {
      maxLength: 150
    }
  },
  submitterEmail: {
    id: "c25htvd9z7984fw",
    nocodbTitle: "Contact e-mail",
    clientKey: "submitterEmail",
    type: "Email",
    permissions: {
      read: PERMISSION_TIERS.SUBMITTER,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER
    },
    validation: {
      required: true,
      isEmail: true,
      maxLength: 150
    }
  },
  submitterRoles: {
    id: "cblgdml8bx8my26",
    nocodbTitle: "Submitter role",
    clientKey: "submitterRoles",
    type: "MultiSelect",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER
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
        "Commissioner"
      ]
    }
  },
  additionalAcknowledgements: {
    id: "cbxhvqqz0hyritc",
    nocodbTitle: "Additional acknowledgements",
    clientKey: "additionalAcknowledgements",
    type: "SingleLineText",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER
    },
    validation: {
      maxLength: 500
    }
  },
  aiForms: {
    id: "cx4uxmcr21x7gdf",
    nocodbTitle: "What form of AI is the project about?",
    clientKey: "aiForms",
    type: "MultiSelect",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER
    },
    validation: {
      maxItems: 10,
      options: [
        "Generative AI",
        "Predictive AI",
        "Specific AI system(s)",
        "AI in general",
        "Current issues",
        "Future issues"
      ]
    }
  },
  subjectMatter: {
    id: "cyw46c9wovrhrqq",
    nocodbTitle: "Describe the subject matter in your own words (one line)",
    clientKey: "subjectMatter",
    type: "SingleLineText",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER
    },
    validation: {
      maxLength: 300
    }
  },
  projectGoals: {
    id: "cjv9q8y54k49blr",
    nocodbTitle: "Project goals",
    clientKey: "projectGoals",
    type: "MultiSelect",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER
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
        "Evaluate: Check the quality of evidence or engagement processes"
      ]
    }
  },
  inclusionEfforts: {
    id: "ci4tsuus4h63y9p",
    nocodbTitle: "Inclusion efforts",
    clientKey: "inclusionEfforts",
    type: "LongText",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER
    },
    validation: {
      maxLength: 5000
    }
  },
  limitations: {
    id: "cbjiqt7ng01w7up",
    nocodbTitle: "What limitations to the project should be noted?",
    clientKey: "limitations",
    type: "LongText",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER
    },
    validation: {
      maxLength: 5000
    }
  },
  headlineFindings: {
    id: "ckho3plzj1s7a0x",
    nocodbTitle: "Headline findings",
    clientKey: "headlineFindings",
    type: "LongText",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER
    },
    validation: {
      maxLength: 10000
    }
  },
  aiAssistance: {
    id: "czt5nob1s4ki2vz",
    nocodbTitle: "Was AI used to assist in summary generation?",
    clientKey: "aiAssistance",
    type: "MultiSelect",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER
    },
    validation: {
      maxItems: 5,
      options: [
        "AI was used in generating this summary",
        "The summary has been edited and checked for accuracy",
        "The summary was written by hand"
      ]
    }
  },
  publishedResources: {
    id: "c92rhvwj8m8b1uh",
    nocodbTitle: "Which of the following resources are available for this project?",
    clientKey: "publishedResources",
    type: "MultiSelect",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER
    },
    validation: {
      maxItems: 10,
      options: [
        "A project report",
        "A project video",
        "An independent evaluation",
        "A research poster",
        "A method guide or toolkit"
      ]
    }
  },
  photosAvailable: {
    id: "c0l1pact6lgg1l3",
    nocodbTitle: "Photos available?",
    clientKey: "photosAvailable",
    type: "MultiSelect",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER
    },
    validation: {
      maxItems: 5,
      options: [
        "I have photos from this project to upload",
        "Photos may be available from this project - contact me later",
        "There are no photos available from this project"
      ]
    }
  },
  photosAndImages: {
    id: "czjfu6u1tq78lux",
    nocodbTitle: "Photos and images",
    clientKey: "photosAndImages",
    type: "Attachment",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER
    },
    validation: {
      maxItems: 20
    }
  },
  methodImage: {
    id: "chy02gfwyc8nomc",
    nocodbTitle: "Method Image",
    clientKey: "methodImage",
    type: "Attachment",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER
    },
    validation: {
      maxItems: 1
    }
  },
  methodImageCaption: {
    id: "c4mbzgiy5ytwtyb",
    nocodbTitle: "Method image caption",
    clientKey: "methodImageCaption",
    type: "SingleLineText",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER
    },
    validation: {
      maxLength: 500
    }
  },
  targetGroup: {
    id: "ckkmwfrywkprtr6",
    nocodbTitle: "Target group",
    clientKey: "targetGroup",
    type: "LongText",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER
    },
    validation: {
      maxLength: 5000
    }
  },
  participationLocations: {
    id: "cuziaddy8kt8iqq",
    nocodbTitle: "Participation locations",
    clientKey: "participationLocations",
    type: "LongText",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER
    },
    validation: {
      maxLength: 5000
    }
  },
  workflowStatus: {
    id: "cbjkrq2vdqzzzab",
    nocodbTitle: "Workflow: Status",
    clientKey: "workflowStatus",
    type: "SingleSelect",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.STAFF,
      update: PERMISSION_TIERS.STAFF
    },
    validation: {
      options: [
        "Nomination",
        "Submission",
        "Draft",
        "Under Review",
        "Completed",
        "Rejected",
        "Duplicate"
      ]
    }
  },
  curationDecision: {
    id: "ctz220ss4ll50mp",
    nocodbTitle: "Curation decision",
    clientKey: "curationDecision",
    type: "SingleSelect",
    permissions: {
      read: PERMISSION_TIERS.STAFF,
      create: PERMISSION_TIERS.STAFF,
      update: PERMISSION_TIERS.STAFF
    },
    validation: {
      options: [
        "Featured Full Case",
        "Full Case",
        "Mapping Entry",
        "Do not include"
      ]
    }
  },
  assignedTo: {
    id: "co5yg7zf4w8t5an",
    nocodbTitle: "Assigned to",
    clientKey: "assignedTo",
    type: "User",
    permissions: {
      read: PERMISSION_TIERS.STAFF,
      create: PERMISSION_TIERS.STAFF,
      update: PERMISSION_TIERS.STAFF
    }
  },
  researchJournalNotes: {
    id: "ckqlbjuo3j3ff1v",
    nocodbTitle: "Research Journal Notes",
    clientKey: "researchJournalNotes",
    type: "LongText",
    permissions: {
      read: PERMISSION_TIERS.STAFF,
      create: PERMISSION_TIERS.STAFF,
      update: PERMISSION_TIERS.STAFF
    },
    validation: {
      maxLength: 20000
    }
  },
  nextAction: {
    id: "crfskvt5gfqvbmk",
    nocodbTitle: "Next Action",
    clientKey: "nextAction",
    type: "MultiSelect",
    permissions: {
      read: PERMISSION_TIERS.STAFF,
      create: PERMISSION_TIERS.STAFF,
      update: PERMISSION_TIERS.STAFF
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
        "Low priority: Come back to"
      ]
    }
  },
  outreachEmail: {
    id: "c08pz0l1utbpfu0",
    nocodbTitle: "Outreach E-mail",
    clientKey: "outreachEmail",
    type: "Email",
    permissions: {
      read: PERMISSION_TIERS.STAFF,
      create: PERMISSION_TIERS.STAFF,
      update: PERMISSION_TIERS.STAFF
    },
    validation: {
      isEmail: true,
      maxLength: 254
    }
  },
  caseLocationInternal: {
    id: "cwq0f4ez44vf3ft",
    nocodbTitle: "Case Location (Internal field)",
    clientKey: "caseLocationInternal",
    type: "SingleLineText",
    permissions: {
      read: PERMISSION_TIERS.STAFF,
      create: PERMISSION_TIERS.STAFF,
      update: PERMISSION_TIERS.STAFF
    },
    validation: {
      maxLength: 500
    }
  },
  theme: {
    id: "cffjfrb7spc6gf1",
    nocodbTitle: "Theme",
    clientKey: "theme",
    type: "MultiSelect",
    permissions: {
      read: PERMISSION_TIERS.STAFF,
      create: PERMISSION_TIERS.STAFF,
      update: PERMISSION_TIERS.STAFF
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
        "Internet governance"
      ]
    }
  },
  levelOfEngagement: {
    id: "c31axgot20sgto2",
    nocodbTitle: "Level of engagement",
    clientKey: "levelOfEngagement",
    type: "SingleSelect",
    permissions: {
      read: PERMISSION_TIERS.STAFF,
      create: PERMISSION_TIERS.STAFF,
      update: PERMISSION_TIERS.STAFF
    },
    validation: {
      options: [
        "Professional",
        "Community",
        "National",
        "Global"
      ]
    }
  },
  autoSummary: {
    id: "c7xjh0eo76lnm2u",
    nocodbTitle: "Auto-Summary",
    clientKey: "autoSummary",
    type: "LongText",
    permissions: {
      read: PERMISSION_TIERS.STAFF,
      create: PERMISSION_TIERS.STAFF,
      update: PERMISSION_TIERS.STAFF
    },
    validation: {
      maxLength: 20000
    }
  },
  airtableId: {
    id: "c8adfqx76vn2t1s",
    nocodbTitle: "AirTable ID",
    clientKey: "airtableId",
    type: "SingleLineText",
    permissions: {
      read: PERMISSION_TIERS.STAFF,
      create: PERMISSION_TIERS.SYSTEM,
      update: PERMISSION_TIERS.STAFF
    },
    validation: {
      maxLength: 100
    }
  },
  caseSignOffLog: {
    id: "cdpnov2t722iein",
    nocodbTitle: "Case sign off log",
    clientKey: "caseSignOffLog",
    type: "SingleLineText",
    permissions: {
      read: PERMISSION_TIERS.SENIOR_STAFF,
      create: PERMISSION_TIERS.SENIOR_STAFF,
      update: PERMISSION_TIERS.SENIOR_STAFF
    },
    validation: {
      maxLength: 1000
    }
  },
  leadOrganisations: {
    id: "cfsr6shftjp5rh8",
    nocodbTitle: "Lead organisations",
    clientKey: "leadOrganisations",
    type: "LinkToAnotherRecord",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER
    }
  },
  involvedOrganisations: {
    id: "crlcp2kthfjwijy",
    nocodbTitle: "Involved organisations",
    clientKey: "involvedOrganisations",
    type: "LinkToAnotherRecord",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER
    }
  },
  geographicScope: {
    id: "cjgs1ukudtfjqaf",
    nocodbTitle: "Geographic scope",
    clientKey: "geographicScope",
    type: "LinkToAnotherRecord",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER
    }
  },
  participants: {
    id: "clfmrd6qe6r4l6w",
    nocodbTitle: "Participants",
    clientKey: "participants",
    type: "LinkToAnotherRecord",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER
    }
  },
  resources: {
    id: "c3ph7cav2ieep3q",
    nocodbTitle: "Supporting resources",
    clientKey: "resources",
    type: "LinkToAnotherRecord",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER
    }
  },
  messages: {
    id: "cgcjd052mayfjgo",
    nocodbTitle: "Messages",
    clientKey: "messages",
    type: "LinkToAnotherRecord",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER
    }
  },
  editKey: {
    id: "cbazstmc65mq4ev",
    nocodbTitle: "EditKey",
    clientKey: "editKey",
    type: "SingleLineText",
    permissions: {
      read: PERMISSION_TIERS.SUBMITTER,
      create: PERMISSION_TIERS.SYSTEM,
      update: PERMISSION_TIERS.STAFF
    },
    validation: {
      maxLength: 60
    }
  },
  editLink: {
    id: "cgehzbkp9ew5bcf",
    nocodbTitle: "Edit link",
    clientKey: "editLink",
    type: "Formula",
    permissions: {
      read: PERMISSION_TIERS.STAFF,
      create: PERMISSION_TIERS.SYSTEM,
      update: PERMISSION_TIERS.SYSTEM
    }
  },
  created: {
    id: "cp4gkqdt5smx503",
    nocodbTitle: "Created",
    clientKey: "created",
    type: "DateTime",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.SYSTEM,
      update: PERMISSION_TIERS.SYSTEM
    }
  },
  createdAt: {
    id: "cy7qro2mpc42use",
    nocodbTitle: "Created At",
    clientKey: "createdAt",
    type: "CreatedTime",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.SYSTEM,
      update: PERMISSION_TIERS.SYSTEM
    }
  },
  updatedAt: {
    id: "cjrnp2rvouit0xo",
    nocodbTitle: "Updated At",
    clientKey: "updatedAt",
    type: "LastModifiedTime",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.SYSTEM,
      update: PERMISSION_TIERS.SYSTEM
    }
  },
  createdAt_lv2p: {
    id: "cghzq87jdk3lv2p",
    nocodbTitle: "CreatedAt",
    clientKey: "createdAt_lv2p",
    type: "CreatedTime",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.SYSTEM,
      update: PERMISSION_TIERS.SYSTEM
    }
  },
  updatedAt_e97v: {
    id: "cvppztqpewke97v",
    nocodbTitle: "UpdatedAt",
    clientKey: "updatedAt_e97v",
    type: "LastModifiedTime",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.SYSTEM,
      update: PERMISSION_TIERS.SYSTEM
    }
  },
  fundingOrganisations: {
    id: "ctry6dyg5238w16",
    nocodbTitle: "Funding Organisations",
    clientKey: "fundingOrganisations",
    type: "LinkToAnotherRecord",
    permissions: {
      read: PERMISSION_TIERS.PUBLIC,
      create: PERMISSION_TIERS.PUBLIC,
      update: PERMISSION_TIERS.SUBMITTER
    }
  }
};

export const CASE_FIELDS_BY_ID = new Map(
  Object.values(CASE_FIELDS).map((f) => [f.id, f])
);

export const CASE_FIELDS_BY_NOCODB_TITLE = new Map(
  Object.values(CASE_FIELDS).map((f) => [f.nocodbTitle, f])
);

/**
 * Find a field definition by clientKey, NocoDB column ID, or NocoDB column title.
 */
export function findCaseField(identifier) {
  if (!identifier) return null;
  if (CASE_FIELDS[identifier]) return CASE_FIELDS[identifier];
  if (CASE_FIELDS_BY_ID.has(identifier)) return CASE_FIELDS_BY_ID.get(identifier);
  if (CASE_FIELDS_BY_NOCODB_TITLE.has(identifier)) return CASE_FIELDS_BY_NOCODB_TITLE.get(identifier);
  return null;
}
