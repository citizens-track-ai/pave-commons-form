/**
 * D1 Data Export Helpers (Staff / Curator only)
 *
 * Replaces NocoDB's built-in CSV export with:
 *   - GET /api/export/cases.csv  (RFC 4180 escaped, UTF-8 BOM for Excel)
 *   - GET /api/export/cases.json (full nested relational JSON)
 */

import { parseJsonSafe } from "../utils/sanitize.js";

function csvEscape(value) {
  if (value === null || value === undefined) return "";
  let str = String(value);
  // Neutralize Excel formula injection on untrusted user strings
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

async function fetchAllExportData(db) {
  const [
    casesRes,
    orgLinksRes,
    orgsRes,
    locLinksRes,
    locsRes,
    partLinksRes,
    partsRes,
    resLinksRes,
    resourcesRes,
    msgLinksRes,
    msgsRes,
    assigneeLinksRes,
    usersRes,
  ] = await Promise.all([
    db.prepare("SELECT * FROM cases ORDER BY id ASC").all(),
    db.prepare("SELECT case_id, organisation_id, role FROM case_organisations").all(),
    db.prepare("SELECT * FROM organisations").all(),
    db.prepare("SELECT case_id, location_id FROM case_locations").all(),
    db.prepare("SELECT * FROM locations").all(),
    db.prepare("SELECT case_id, participant_id, sort_order FROM case_participants ORDER BY sort_order ASC").all(),
    db.prepare("SELECT * FROM participants").all(),
    db.prepare("SELECT case_id, resource_id, sort_order FROM case_resources ORDER BY sort_order ASC").all(),
    db.prepare("SELECT * FROM resources").all(),
    db.prepare("SELECT case_id, message_id, sort_order FROM case_messages ORDER BY sort_order ASC").all(),
    db.prepare("SELECT * FROM messages").all(),
    db.prepare("SELECT case_id, clerk_user_id FROM case_assignees").all(),
    db.prepare("SELECT clerk_user_id, email, display_name FROM users").all(),
  ]);

  const orgMap = new Map((orgsRes.results || []).map((o) => [Number(o.id), o]));
  const locMap = new Map((locsRes.results || []).map((l) => [Number(l.id), l]));
  const partMap = new Map((partsRes.results || []).map((p) => [Number(p.id), p]));
  const resMap = new Map((resourcesRes.results || []).map((r) => [Number(r.id), r]));
  const msgMap = new Map((msgsRes.results || []).map((m) => [Number(m.id), m]));
  const userMap = new Map((usersRes.results || []).map((u) => [u.clerk_user_id, u]));

  const groupByCase = (rows) => {
    const m = new Map();
    for (const r of rows || []) {
      const cid = Number(r.case_id);
      if (!m.has(cid)) m.set(cid, []);
      m.get(cid).push(r);
    }
    return m;
  };

  const orgsByCase = groupByCase(orgLinksRes.results);
  const locsByCase = groupByCase(locLinksRes.results);
  const partsByCase = groupByCase(partLinksRes.results);
  const ressByCase = groupByCase(resLinksRes.results);
  const msgsByCase = groupByCase(msgLinksRes.results);
  const assigneesByCase = groupByCase(assigneeLinksRes.results);

  return (casesRes.results || []).map((c) => {
    const cid = Number(c.id);
    const cOrgs = orgsByCase.get(cid) || [];
    const pickOrgs = (role) =>
      cOrgs
        .filter((l) => l.role === role)
        .map((l) => orgMap.get(Number(l.organisation_id)))
        .filter(Boolean)
        .map((o) => ({
          id: Number(o.id),
          name: o.name,
          website: o.website_address || "",
          type: parseJsonSafe(o.organisation_type, []),
        }));

    return {
      id: cid,
      projectTitle: c.project_title || "",
      projectUrl: c.project_url || "",
      workflowStatus: c.workflow_status || "",
      curationDecision: c.curation_decision || "",
      projectStatus: c.project_status || "",
      startYear: c.start_year,
      endYear: c.end_year,
      subjectMatter: c.subject_matter || "",
      projectDescription: c.project_description || "",
      importanceReason: c.importance_reason || "",
      headlineFindings: c.headline_findings || "",
      inclusionEfforts: c.inclusion_efforts || "",
      limitations: c.limitations || "",
      initiatedMethods: parseJsonSafe(c.initiated_methods, []),
      aiForms: parseJsonSafe(c.ai_forms, []),
      projectGoals: parseJsonSafe(c.project_goals, []),
      aiAssistance: parseJsonSafe(c.ai_assistance, []),
      publishedResources: parseJsonSafe(c.published_resources, []),
      photosAvailable: parseJsonSafe(c.photos_available, []),
      photosAndImages: parseJsonSafe(c.photos_and_images, []),
      methodImage: parseJsonSafe(c.method_image, []),
      methodImageCaption: c.method_image_caption || "",
      submitterName: c.submitter_name || "",
      submitterEmail: c.submitter_email || "",
      submitterRoles: parseJsonSafe(c.submitter_roles, []),
      additionalAcknowledgements: c.additional_acknowledgements || "",
      researchJournalNotes: c.research_journal_notes || "",
      nextAction: parseJsonSafe(c.next_action, []),
      outreachEmail: c.outreach_email || "",
      theme: parseJsonSafe(c.theme, []),
      levelOfEngagement: c.level_of_engagement || "",
      caseSignOffLog: c.case_sign_off_log || "",
      version: Number(c.version || 1),
      updatedByName: c.updated_by_name || "",
      createdAt: c.created_at || "",
      updatedAt: c.updated_at || "",
      assignedTo: (assigneesByCase.get(cid) || [])
        .map((l) => userMap.get(l.clerk_user_id))
        .filter(Boolean)
        .map((u) => ({ id: u.clerk_user_id, email: u.email || "", displayName: u.display_name || u.email || "" })),
      leadOrganisations: pickOrgs("lead"),
      fundingOrganisations: pickOrgs("funding"),
      involvedOrganisations: pickOrgs("involved"),
      geographicScope: (locsByCase.get(cid) || [])
        .map((l) => locMap.get(Number(l.location_id)))
        .filter(Boolean)
        .map((l) => ({ id: Number(l.id), name: l.name, countryCode: l.country_code || "", latitude: l.latitude, longitude: l.longitude })),
      participants: (partsByCase.get(cid) || [])
        .map((l) => partMap.get(Number(l.participant_id)))
        .filter(Boolean)
        .map((p) => ({
          id: Number(p.id),
          groupDescription: p.group_description,
          participantCount: p.participant_count,
          engagementHours: p.engagement_hours,
          recruitmentMethod: p.recruitment_method,
          engagementMethods: parseJsonSafe(p.engagement_methods, []),
        })),
      resources: (ressByCase.get(cid) || [])
        .map((l) => resMap.get(Number(l.resource_id)))
        .filter(Boolean)
        .map((r) => ({
          id: Number(r.id),
          title: r.title,
          url: r.url || "",
          resourceType: r.resource_type || "",
          license: r.license || "",
          attachments: parseJsonSafe(r.attachments, []),
        })),
      messages: (msgsByCase.get(cid) || [])
        .map((l) => msgMap.get(Number(l.message_id)))
        .filter(Boolean)
        .map((m) => ({
          id: Number(m.id),
          title: m.title || "",
          type: m.type || "",
          text: m.message || "",
          additionalCreditLine: m.additional_credit_line || "",
        })),
    };
  });
}

export async function exportCasesAsJson(db, includeCuratorOnly = false) {
  const cases = await fetchAllExportData(db);
  if (!includeCuratorOnly) {
    return cases.map(({ caseSignOffLog, ...rest }) => rest);
  }
  return cases;
}

export async function exportCasesAsCsv(db, includeCuratorOnly = false) {
  const cases = await fetchAllExportData(db);
  const headers = [
    "ID",
    "Project Title",
    "Project URL",
    "Workflow Status",
    "Curation Decision",
    "Project Status",
    "Start Year",
    "End Year",
    "Assigned To",
    "Lead Organisations",
    "Funding Organisations",
    "Involved Organisations",
    "Geographic Scope",
    "Subject Matter",
    "Project Description",
    "Importance Reason",
    "Headline Findings",
    "Inclusion Efforts",
    "Limitations",
    "Initiated Methods",
    "AI Forms",
    "Project Goals",
    "Submitter Name",
    "Submitter Email",
    "Submitter Roles",
    "Next Action",
    "Outreach Email",
    "Research Journal Notes",
    "Participants Count",
    "Resources Count",
    "Messages Count",
    ...(includeCuratorOnly ? ["Case Sign Off Log"] : []),
    "Version",
    "Last Updated By",
    "Created At",
    "Updated At",
  ];

  const lines = [headers.map(csvEscape).join(",")];
  for (const c of cases) {
    const row = [
      c.id,
      c.projectTitle,
      c.projectUrl,
      c.workflowStatus,
      c.curationDecision,
      c.projectStatus,
      c.startYear,
      c.endYear,
      c.assignedTo.map((u) => u.displayName || u.email).join("; "),
      c.leadOrganisations.map((o) => o.name).join("; "),
      c.fundingOrganisations.map((o) => o.name).join("; "),
      c.involvedOrganisations.map((o) => o.name).join("; "),
      c.geographicScope.map((l) => l.name).join("; "),
      c.subjectMatter,
      c.projectDescription,
      c.importanceReason,
      c.headlineFindings,
      c.inclusionEfforts,
      c.limitations,
      c.initiatedMethods.join("; "),
      c.aiForms.join("; "),
      c.projectGoals.join("; "),
      c.submitterName,
      c.submitterEmail,
      c.submitterRoles.join("; "),
      c.nextAction.join("; "),
      c.outreachEmail,
      c.researchJournalNotes,
      c.participants.length,
      c.resources.length,
      c.messages.length,
      ...(includeCuratorOnly ? [c.caseSignOffLog] : []),
      c.version,
      c.updatedByName,
      c.createdAt,
      c.updatedAt,
    ];
    lines.push(row.map(csvEscape).join(","));
  }

  // Prepend UTF-8 BOM so Excel opens international characters properly
  return "\uFEFF" + lines.join("\r\n");
}
