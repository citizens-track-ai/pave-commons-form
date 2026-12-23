/**
 * Jekyll Markdown Serializer & Publish Bundle Builder (Issue #4)
 *
 * Pure ES module (WebCrypto only, zero external deps) that turns D1 case records
 * into exact Jekyll frontmatter files matching `citizens-track-ai/pave`, syncs
 * missing attachments from `env.UPLOADS` to `env.PUBLIC_CDN` (`cdn.pavecasebook.org`),
 * and computes per-case publish status against branch manifests.
 *
 * Privacy invariant: NEVER emit internal/private fields (`edit_key`,
 * `submitter_email`, `submitter_roles`, `research_journal_notes`,
 * `outreach_email`, `case_sign_off_log`, `workflow_status`, `next_action`,
 * `auto_summary`, `case_location_internal`, `ai_assistance`, `photos_available`).
 */

import { parseJsonSafe } from "../utils/sanitize.js";

const FRONTMATTER_COMMENTS = {
  // Cases
  "project-title": "Project Title",
  "headline-findings": "Headline findings",
  "how-was-the-project-initiated": "How was the project initiated?",
  "participation-locations": "Participation locations",
  "project-url": "Project URL",
  "what-year-did-the-project-start": "What year did the project start?",
  "project-goals": "Project goals",
  "provide-a-brief-description-of-the-project": "Provide a brief description of the project",
  "submitted-by": "Submitted by",
  "target-group": "Target group",
  "why-is-this-project-important-to-include-in-the": "Why is this project important to include in the case book?",
  "what-year-did-the-project-conclude": "What year did the project conclude?",
  "what-form-of-ai-is-the-project-about": "What form of AI is the project about?",
  "photos-and-images": "Photos and images",
  "additional-acknowledgements": "Additional acknowledgements",
  "describe-the-subject-matter-in-your-own-words-one": "Describe the subject matter in your own words (one line)",
  "which-of-the-following-resources-are-available": "Which of the following resources are available for this project?",
  "inclusion-efforts": "Inclusion efforts",
  "what-limitations-to-the-project-should-be-noted": "What limitations to the project should be noted?",
  "curation-decision": "Curation decision",
  "project-status": "Project status",
  theme: "Theme",
  "level-of-engagement": "Level of engagement",
  "method-image": "Method Image",
  "method-image-caption": "Method image caption",
  messages: "Messages",
  "involved-organisations": "Involved organisations",
  "lead-organisations": "Lead organisations",
  "supporting-resources": "Supporting resources",
  "funding-organisations": "Funding Organisations",
  participants: "Participants",
  "geographic-scope": "Geographic scope",
  // Organisations
  name: "Name",
  "website-address": "Website address",
  "organisation-type": "Organisation type",
  "mission-statement": "Mission statement",
  "main-location": "Main Location",
  "lead-organisation-for": "Lead organisation for",
  "funding-organisation-for": "Funding organisation for",
  "involved-organisation-for": "Involved organisation for",
  // Locations
  latitude: "Latitude",
  longitude: "Longitude",
  "country-code": "Country Code",
  cases: "Cases",
  organisations: "Organisations",
  // Participants
  "how-many-people-took-part": "How many people took part?",
  "on-average-how-many-hours-did-each-participant": "On average, how many hours did each participant engage for?",
  "where-did-engagement-take-place": "Where did engagement take place?",
  "group-description": "Group description",
  "recruitment-method": "Recruitment method",
  "recruitment-description": "Recruitment description",
  "was-there-a-specific-target-population": "Was there a specific target population?",
  "where-were-participants-from": "Where were participants from?",
  "which-of-the-following-methods-were-used-to": "Which of the following methods were used to engage participants?",
  "do-any-of-the-following-apply": "Do any of the following apply?",
  "additional-notes": "Additional notes",
  locations: "Locations",
  // Resources
  select: "Select",
  external_url: "URL",
  license: "License",
  "short-description": "Short description",
  attachments: "Attachments",
  "featured-video-resource": "Featured Video / Resource",
  startat: "StartAt",
  // Messages
  message: "Message",
  type: "Type",
  "additional-credit-line": "Additional Credit Line",
  featured: "Featured (Theme)",
};

const YAML_RESERVED = new Set([
  "true", "false", "null", "yes", "no", "on", "off", "y", "n", "~",
]);

export async function sha256Hex16(input) {
  const bytes = new TextEncoder().encode(String(input ?? ""));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 16);
}

export function slugify(text) {
  return String(text || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/[\s_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 100)
    .replace(/-+$/g, "");
}

export function rawSlugify(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/[\s_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 100)
    .replace(/-+$/g, "");
}

export async function getCasePermalinkId(caseRow) {
  const airtableId = String(caseRow?.airtable_id || "").trim();
  if (airtableId) return sha256Hex16(airtableId);
  return sha256Hex16(`nc_${caseRow?.id}`);
}

export async function getEntityPermalinkId(tableName, id) {
  return sha256Hex16(`nc_${String(tableName).toLowerCase()}_${id}`);
}

function cleanMarkdownToPlainText(text) {
  if (!text) return "";
  return String(text)
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, "")
    .replace(/[*_`#>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function truncateText(text, maxLength = 160) {
  if (!text || text.length <= maxLength) return text;
  const sliced = text.slice(0, maxLength);
  const lastSpace = sliced.lastIndexOf(" ");
  const cut = lastSpace > 0 ? sliced.slice(0, lastSpace) : sliced;
  return cut.replace(/[.,;:]+$/g, "") + "...";
}

export function deriveCaseDescription(caseRow, maxLength = 160) {
  const subject = cleanMarkdownToPlainText(caseRow?.subject_matter);
  if (subject) return truncateText(subject, maxLength);

  const brief = cleanMarkdownToPlainText(caseRow?.project_description);
  if (brief) return truncateText(brief, maxLength);

  const title = cleanMarkdownToPlainText(caseRow?.project_title);
  if (title) {
    const themes = parseJsonSafe(caseRow?.theme, []);
    const themeStr = Array.isArray(themes) && themes.length > 0
      ? ` in ${cleanMarkdownToPlainText(themes[0])}`
      : "";
    return truncateText(
      `Case study on ${title}${themeStr}, exploring public voice and participatory engagement in AI governance.`,
      maxLength
    );
  }
  return null;
}

function needsYamlQuoting(str) {
  if (str === "") return true;
  if (YAML_RESERVED.has(str.toLowerCase())) return true;
  if (/^-?\d+(\.\d+)?$/.test(str)) return true;
  if (/^\s|\s$/.test(str)) return true;
  if (/[\n\r\t:"'\\#\[\]{},&*!?|<>=%@`]/.test(str)) return true;
  if (/^[-?]/.test(str)) return true;
  if (/[^\x20-\x7e]/.test(str)) return true;
  return false;
}

function formatYamlScalar(value) {
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "null";
  const str = String(value);
  if (!needsYamlQuoting(str)) return str;
  const escaped = str
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t");
  return `"${escaped}"`;
}

export function serializeYamlFrontmatter(data, { commentMap = FRONTMATTER_COMMENTS, allowEmptyKeys = [] } = {}) {
  const allowEmpty = new Set(allowEmptyKeys);
  const skipCommentKeys = new Set(["layout", "title", "description", "airtable_id", "slug", "redirect_from"]);
  const lines = ["---"];

  for (const [key, value] of Object.entries(data || {})) {
    if (value === undefined || value === null) continue;
    if (typeof value === "string" && value === "" && !allowEmpty.has(key)) continue;
    if (Array.isArray(value) && value.length === 0) continue;

    if (!skipCommentKeys.has(key) && commentMap[key]) {
      lines.push(`# ${commentMap[key]}`);
    }

    if (Array.isArray(value)) {
      lines.push(`${key}:`);
      for (const item of value) {
        if (item && typeof item === "object" && !Array.isArray(item)) {
          const entries = Object.entries(item).filter(([, v]) => v !== undefined && v !== null && v !== "");
          entries.forEach(([subKey, subVal], idx) => {
            const prefix = idx === 0 ? "- " : "  ";
            lines.push(`${prefix}${subKey}: ${formatYamlScalar(subVal)}`);
          });
        } else {
          lines.push(`- ${formatYamlScalar(item)}`);
        }
      }
    } else {
      lines.push(`${key}: ${formatYamlScalar(value)}`);
    }
  }

  lines.push("---");
  return `${lines.join("\n")}\n`;
}

function extractFileExt(filename) {
  const clean = String(filename || "").split("?")[0].split("#")[0];
  const lastDot = clean.lastIndexOf(".");
  if (lastDot === -1 || lastDot === clean.length - 1) return "";
  const ext = clean.slice(lastDot).toLowerCase();
  return /^\.[a-z0-9]{1,10}$/.test(ext) ? ext : "";
}

function extractUploadsKey(att) {
  if (att?.key && String(att.key).trim()) {
    return String(att.key).trim().replace(/^\/+/, "");
  }
  const rawUrl = String(att?.url || "").trim();
  const marker = "/api/files/";
  const idx = rawUrl.indexOf(marker);
  if (idx !== -1) {
    return rawUrl.slice(idx + marker.length).split("?")[0];
  }
  return "";
}

export async function syncAttachmentToCdn(
  att,
  { permId, fieldSlug, index = 0, cdnOrigin = "https://cdn.pavecasebook.org", uploadsBucket = null, cdnBucket = null }
) {
  if (!att || typeof att !== "object") return { attachment: null, status: "skipped" };

  const origin = String(cdnOrigin || "https://cdn.pavecasebook.org").replace(/\/+$/, "");
  const rawUrl = String(att.url || "").trim();
  const filename = String(att.filename || att.title || "attachment").trim();
  const attId = String(att.id || (await sha256Hex16(`${filename}:${index}`))).trim();
  const normalized = {
    id: attId,
    url: rawUrl,
    filename,
  };
  for (const prop of ["width", "height", "size"]) {
    if (att[prop] !== undefined && att[prop] !== null) normalized[prop] = att[prop];
  }
  const mime = att.mimetype || att.type;
  if (mime) normalized.type = mime;

  if (rawUrl.startsWith(`${origin}/`)) {
    return { attachment: normalized, status: "cached" };
  }

  const ext = extractFileExt(filename) || extractFileExt(att.key) || extractFileExt(rawUrl);
  const cdnKey = `attachments/${permId}_${fieldSlug}_${attId}${ext}`;
  const publicUrl = `${origin}/${cdnKey}`;
  normalized.url = publicUrl;

  let status = "skipped";
  const sourceKey = extractUploadsKey(att);

  if (cdnBucket && uploadsBucket && sourceKey) {
    const existing = await cdnBucket.head(cdnKey);
    if (existing) {
      status = "cached";
    } else {
      const obj = await uploadsBucket.get(sourceKey);
      if (obj) {
        await cdnBucket.put(cdnKey, obj.body, {
          httpMetadata: obj.httpMetadata || (mime ? { contentType: mime } : undefined),
        });
        status = "copied";
      } else {
        status = "missing";
      }
    }
  } else if (rawUrl && /^https?:\/\//i.test(rawUrl)) {
    normalized.url = rawUrl;
    status = "cached";
  }

  return { attachment: normalized, status };
}

async function syncAttachmentList(rawList, opts, stats) {
  const list = Array.isArray(rawList) ? rawList : parseJsonSafe(rawList, []);
  if (!Array.isArray(list) || list.length === 0) return [];
  const results = [];
  for (let i = 0; i < list.length; i++) {
    const { attachment, status } = await syncAttachmentToCdn(list[i], { ...opts, index: i });
    if (attachment) results.push(attachment);
    if (status === "copied") stats.copied++;
    else if (status === "cached") stats.cached++;
    else if (status === "missing") stats.missing++;
  }
  return results;
}

function buildDeduplicatedSlugMap(rows, getTitle, getFallbackId) {
  const sorted = [...rows].sort((a, b) => Number(a.id) - Number(b.id));
  const used = new Set();
  const idToSlug = new Map();
  for (const row of sorted) {
    const base = slugify(getTitle(row)) || getFallbackId(row);
    let slug = base;
    let counter = 1;
    while (used.has(slug)) {
      slug = `${base}-${counter}`;
      counter++;
    }
    used.add(slug);
    idToSlug.set(Number(row.id), slug);
  }
  return idToSlug;
}

export function computeCasePublishStatus(caseRow, stagingEntry = null, liveEntry = null) {
  const evaluate = (entry) => {
    if (!entry) return "not_published";
    const dbVersion = caseRow?.version !== undefined && caseRow?.version !== null ? Number(caseRow.version) : null;
    if (entry.caseVersion !== undefined && entry.caseVersion !== null && dbVersion !== null) {
      return Number(entry.caseVersion) >= dbVersion ? "up_to_date" : "outdated";
    }
    const dbTime = Date.parse(caseRow?.updated_at || "");
    const entryTime = Date.parse(entry.updatedAt || entry.publishedAt || "");
    if (!Number.isFinite(dbTime) || !Number.isFinite(entryTime)) {
      return "outdated";
    }
    return dbTime <= entryTime ? "up_to_date" : "outdated";
  };

  return {
    staging: evaluate(stagingEntry),
    live: evaluate(liveEntry),
    stagingSlug: stagingEntry?.slug || null,
    liveSlug: liveEntry?.slug || null,
    stagingPublishedAt: stagingEntry?.publishedAt || null,
    livePublishedAt: liveEntry?.publishedAt || null,
    stagingUpdatedAt: stagingEntry?.updatedAt || null,
    liveUpdatedAt: liveEntry?.updatedAt || null,
  };
}

function sanitizeJsonStringArray(raw) {
  const arr = Array.isArray(raw) ? raw : parseJsonSafe(raw, []);
  if (!Array.isArray(arr)) return [];
  return arr.map((v) => String(v ?? "").trim()).filter(Boolean);
}

export async function buildCasePublishBundle(
  db,
  caseId,
  {
    stagingManifest = { schemaVersion: 1, cases: {} },
    cdnOrigin = "https://cdn.pavecasebook.org",
    uploadsBucket = null,
    cdnBucket = null,
    actorName = "Staff User",
  } = {}
) {
  const numCaseId = Number(caseId);
  if (!Number.isInteger(numCaseId) || numCaseId <= 0) {
    return { error: "Valid caseId is required.", status: 400 };
  }

  const caseRow = await db
    .prepare("SELECT * FROM cases WHERE id = ?")
    .bind(numCaseId)
    .first();
  if (!caseRow) {
    return { error: "Case not found.", status: 404 };
  }

  if (caseRow.curation_decision === "Do not include") {
    return {
      error: "Cannot publish a case marked 'Do not include'.",
      status: 400,
    };
  }
  if (caseRow.workflow_status === "Rejected" || caseRow.workflow_status === "Duplicate") {
    return {
      error: `Cannot publish a case with workflow status '${caseRow.workflow_status}'.`,
      status: 400,
    };
  }

  // Parameterless full-table reads respect D1's ~100 bind-parameter limit
  const [
    allCasesRes,
    allOrgsRes,
    allLocsRes,
    allCaseOrgsRes,
    allCaseLocsRes,
    allOrgLocsRes,
    allPartLocsRes,
    allCasePartsRes,
    caseParticipantsRes,
    caseResourcesRes,
    caseMessagesRes,
  ] = await Promise.all([
    db.prepare("SELECT id, project_title, airtable_id FROM cases ORDER BY id ASC").all(),
    db.prepare("SELECT * FROM organisations ORDER BY id ASC").all(),
    db.prepare("SELECT * FROM locations ORDER BY id ASC").all(),
    db.prepare("SELECT case_id, organisation_id, role FROM case_organisations").all(),
    db.prepare("SELECT case_id, location_id FROM case_locations").all(),
    db.prepare("SELECT organisation_id, location_id FROM organisation_locations").all(),
    db.prepare("SELECT participant_id, location_id FROM participant_locations").all(),
    db.prepare("SELECT case_id, participant_id FROM case_participants").all(),
    db
      .prepare(
        `SELECT p.* FROM participants p
         JOIN case_participants cp ON cp.participant_id = p.id
         WHERE cp.case_id = ?
         ORDER BY cp.sort_order ASC, p.id ASC`
      )
      .bind(numCaseId)
      .all(),
    db
      .prepare(
        `SELECT r.* FROM resources r
         JOIN case_resources cr ON cr.resource_id = r.id
         WHERE cr.case_id = ?
         ORDER BY cr.sort_order ASC, r.id ASC`
      )
      .bind(numCaseId)
      .all(),
    db
      .prepare(
        `SELECT m.* FROM messages m
         JOIN case_messages cm ON cm.message_id = m.id
         WHERE cm.case_id = ?
         ORDER BY cm.sort_order ASC, m.id ASC`
      )
      .bind(numCaseId)
      .all(),
  ]);

  const allCases = allCasesRes.results || [];
  const allOrgs = allOrgsRes.results || [];
  const allLocs = allLocsRes.results || [];
  const allCaseOrgs = allCaseOrgsRes.results || [];
  const allCaseLocs = allCaseLocsRes.results || [];
  const allOrgLocs = allOrgLocsRes.results || [];
  const allPartLocs = allPartLocsRes.results || [];
  const allCaseParts = allCasePartsRes.results || [];
  const caseParticipants = caseParticipantsRes.results || [];
  const caseResources = caseResourcesRes.results || [];
  const caseMessages = caseMessagesRes.results || [];

  const caseById = new Map(allCases.map((c) => [Number(c.id), c]));
  const orgById = new Map(allOrgs.map((o) => [Number(o.id), o]));
  const locById = new Map(allLocs.map((l) => [Number(l.id), l]));

  const caseSlugMap = buildDeduplicatedSlugMap(
    allCases,
    (c) => c.project_title,
    (c) => `case-${c.id}`
  );
  const orgSlugMap = buildDeduplicatedSlugMap(
    allOrgs,
    (o) => o.name,
    (o) => `org-${o.id}`
  );
  const locSlugMap = buildDeduplicatedSlugMap(
    allLocs,
    (l) => l.name,
    (l) => `loc-${l.id}`
  );

  const manifestCases = stagingManifest?.cases && typeof stagingManifest.cases === "object"
    ? stagingManifest.cases
    : {};
  const publishedCaseIds = new Set(
    [...Object.keys(manifestCases).map((k) => Number(k)).filter(Number.isFinite), numCaseId]
  );

  // Permalinks & slugs for this case + its linked child entities
  const casePermId = await getCasePermalinkId(caseRow);
  const caseSlug = caseSlugMap.get(numCaseId) || slugify(caseRow.project_title) || casePermId;

  const participantSlugMap = new Map();
  const partUsedSlugs = new Set();
  const participantTitles = new Map();
  for (const p of caseParticipants) {
    const title = `${caseRow.project_title} - ${p.group_description || "Participant Group"}`;
    participantTitles.set(Number(p.id), title);
    const perm = await getEntityPermalinkId("Participants", p.id);
    const base = slugify(title) || perm;
    let s = base;
    let i = 1;
    while (partUsedSlugs.has(s)) {
      s = `${base}-${i++}`;
    }
    partUsedSlugs.add(s);
    participantSlugMap.set(Number(p.id), { slug: s, permId: perm });
  }

  const resourceSlugMap = new Map();
  const resUsedSlugs = new Set();
  for (const r of caseResources) {
    const perm = await getEntityPermalinkId("Resources", r.id);
    const base = slugify(r.title) || perm;
    let s = base;
    let i = 1;
    while (resUsedSlugs.has(s)) {
      s = `${base}-${i++}`;
    }
    resUsedSlugs.add(s);
    resourceSlugMap.set(Number(r.id), { slug: s, permId: perm });
  }

  const messageSlugMap = new Map();
  const msgUsedSlugs = new Set();
  for (const m of caseMessages) {
    const perm = await getEntityPermalinkId("Messages", m.id);
    const base = slugify(m.message || m.title || perm) || perm;
    let s = base;
    let i = 1;
    while (msgUsedSlugs.has(s)) {
      s = `${base}-${i++}`;
    }
    msgUsedSlugs.add(s);
    messageSlugMap.set(Number(m.id), { slug: s, permId: perm });
  }

  // Case -> Org links by role
  const leadOrgIds = [];
  const fundingOrgIds = [];
  const involvedOrgIds = [];
  const linkedOrgIdSet = new Set();
  for (const link of allCaseOrgs) {
    if (Number(link.case_id) !== numCaseId) continue;
    const oid = Number(link.organisation_id);
    if (!orgById.has(oid)) continue;
    linkedOrgIdSet.add(oid);
    if (link.role === "lead") leadOrgIds.push(oid);
    else if (link.role === "funding") fundingOrgIds.push(oid);
    else if (link.role === "involved") involvedOrgIds.push(oid);
  }

  // Direct case locations + org locations + participant locations
  const caseLocIds = allCaseLocs
    .filter((l) => Number(l.case_id) === numCaseId && locById.has(Number(l.location_id)))
    .map((l) => Number(l.location_id));

  const linkedLocIdSet = new Set(caseLocIds);
  const orgToLocIds = new Map();
  for (const ol of allOrgLocs) {
    const oid = Number(ol.organisation_id);
    const lid = Number(ol.location_id);
    if (!locById.has(lid)) continue;
    if (!orgToLocIds.has(oid)) orgToLocIds.set(oid, []);
    orgToLocIds.get(oid).push(lid);
    if (linkedOrgIdSet.has(oid)) linkedLocIdSet.add(lid);
  }

  const partToLocIds = new Map();
  const casePartIdSet = new Set(caseParticipants.map((p) => Number(p.id)));
  for (const pl of allPartLocs) {
    const pid = Number(pl.participant_id);
    const lid = Number(pl.location_id);
    if (!locById.has(lid)) continue;
    if (!partToLocIds.has(pid)) partToLocIds.set(pid, []);
    partToLocIds.get(pid).push(lid);
    if (casePartIdSet.has(pid)) linkedLocIdSet.add(lid);
  }

  // Sync attachments to public CDN bucket
  const cdnStats = { copied: 0, cached: 0, missing: 0 };
  const photosAndImages = await syncAttachmentList(
    caseRow.photos_and_images,
    { permId: casePermId, fieldSlug: "photos-and-images", cdnOrigin, uploadsBucket, cdnBucket },
    cdnStats
  );
  const methodImages = await syncAttachmentList(
    caseRow.method_image,
    { permId: casePermId, fieldSlug: "method-image", cdnOrigin, uploadsBucket, cdnBucket },
    cdnStats
  );

  // Build redirect_from matching sync_nocodb.py
  const redirects = [`/c/${casePermId}/`];
  const rawSlug = rawSlugify(caseRow.project_title);
  if (rawSlug && rawSlug !== caseSlug) {
    const quoted = encodeURI(rawSlug);
    const candidates = [
      `/cases/${rawSlug}.html`,
      `/cases/${rawSlug}/`,
      `/cases/${rawSlug}`,
    ];
    if (quoted !== rawSlug) {
      candidates.push(
        `/cases/${quoted}.html`,
        `/cases/${quoted}/`,
        `/cases/${quoted}`
      );
    }
    for (const rPath of candidates) {
      if (!redirects.includes(rPath)) redirects.push(rPath);
    }
  }

  const description = deriveCaseDescription(caseRow);
  const files = [];
  const linkedFiles = [];

  // 1. Case markdown (ONLY public sync:true fields)
  const caseFrontmatter = {
    layout: "case",
    title: caseRow.project_title,
    airtable_id: casePermId,
    slug: caseSlug,
    redirect_from: redirects,
    description,
    "project-title": caseRow.project_title,
    "headline-findings": caseRow.headline_findings,
    "how-was-the-project-initiated": sanitizeJsonStringArray(caseRow.initiated_methods),
    "participation-locations": caseRow.participation_locations,
    "project-url": caseRow.project_url,
    "what-year-did-the-project-start": caseRow.start_year,
    "project-goals": sanitizeJsonStringArray(caseRow.project_goals),
    "provide-a-brief-description-of-the-project": caseRow.project_description,
    "submitted-by": caseRow.submitter_name,
    "target-group": caseRow.target_group,
    "why-is-this-project-important-to-include-in-the": caseRow.importance_reason,
    "what-year-did-the-project-conclude": caseRow.end_year,
    "what-form-of-ai-is-the-project-about": sanitizeJsonStringArray(caseRow.ai_forms),
    "photos-and-images": photosAndImages,
    "additional-acknowledgements": caseRow.additional_acknowledgements,
    "describe-the-subject-matter-in-your-own-words-one": caseRow.subject_matter,
    "which-of-the-following-resources-are-available": sanitizeJsonStringArray(caseRow.published_resources),
    "inclusion-efforts": caseRow.inclusion_efforts,
    "what-limitations-to-the-project-should-be-noted": caseRow.limitations,
    "curation-decision": caseRow.curation_decision,
    "project-status": caseRow.project_status,
    theme: sanitizeJsonStringArray(caseRow.theme),
    "level-of-engagement": caseRow.level_of_engagement,
    "method-image": methodImages,
    "method-image-caption": caseRow.method_image_caption,
    messages: caseMessages.map((m) => messageSlugMap.get(Number(m.id))?.slug).filter(Boolean),
    "involved-organisations": involvedOrgIds.map((id) => orgSlugMap.get(id)).filter(Boolean),
    "lead-organisations": leadOrgIds.map((id) => orgSlugMap.get(id)).filter(Boolean),
    "supporting-resources": caseResources.map((r) => resourceSlugMap.get(Number(r.id))?.slug).filter(Boolean),
    "funding-organisations": fundingOrgIds.map((id) => orgSlugMap.get(id)).filter(Boolean),
    participants: caseParticipants.map((p) => participantSlugMap.get(Number(p.id))?.slug).filter(Boolean),
    "geographic-scope": caseLocIds.map((id) => locSlugMap.get(id)).filter(Boolean),
  };

  files.push({
    path: `_cases/${caseSlug}.md`,
    content: serializeYamlFrontmatter(caseFrontmatter),
  });

  // 2. Organisations (preserve reverse links to all other published staging cases)
  for (const oid of [...linkedOrgIdSet].sort((a, b) => a - b)) {
    const org = orgById.get(oid);
    if (!org) continue;
    const orgSlug = orgSlugMap.get(oid);
    const orgPermId = await getEntityPermalinkId("Organisations", oid);
    const leadFor = [];
    const fundingFor = [];
    const involvedFor = [];
    for (const link of allCaseOrgs) {
      if (Number(link.organisation_id) !== oid) continue;
      const cid = Number(link.case_id);
      if (!publishedCaseIds.has(cid)) continue;
      const slug = caseSlugMap.get(cid);
      if (!slug) continue;
      if (link.role === "lead" && !leadFor.includes(slug)) leadFor.push(slug);
      else if (link.role === "funding" && !fundingFor.includes(slug)) fundingFor.push(slug);
      else if (link.role === "involved" && !involvedFor.includes(slug)) involvedFor.push(slug);
    }

    const orgLocSlugs = (orgToLocIds.get(oid) || [])
      .map((lid) => locSlugMap.get(lid))
      .filter(Boolean);

    files.push({
      path: `_organisations/${orgSlug}.md`,
      content: serializeYamlFrontmatter({
        layout: "organisation",
        title: org.name,
        airtable_id: orgPermId,
        slug: orgSlug,
        name: org.name,
        "website-address": org.website_address,
        "organisation-type": sanitizeJsonStringArray(org.organisation_type),
        "mission-statement": org.mission_statement,
        "main-location": orgLocSlugs,
        "lead-organisation-for": leadFor,
        "funding-organisation-for": fundingFor,
        "involved-organisation-for": involvedFor,
      }),
    });
  }

  // 3. Locations (preserve reverse links to published cases, orgs, and participant groups)
  const publishedOrgIds = new Set();
  for (const link of allCaseOrgs) {
    if (publishedCaseIds.has(Number(link.case_id))) {
      publishedOrgIds.add(Number(link.organisation_id));
    }
  }
  const partToCaseId = new Map();
  for (const cp of allCaseParts) {
    partToCaseId.set(Number(cp.participant_id), Number(cp.case_id));
  }

  for (const lid of [...linkedLocIdSet].sort((a, b) => a - b)) {
    const loc = locById.get(lid);
    if (!loc) continue;
    const locSlug = locSlugMap.get(lid);
    const locPermId = await getEntityPermalinkId("Locations", lid);

    const locCases = [];
    for (const cl of allCaseLocs) {
      if (Number(cl.location_id) !== lid) continue;
      const cid = Number(cl.case_id);
      if (!publishedCaseIds.has(cid)) continue;
      const slug = caseSlugMap.get(cid);
      if (slug && !locCases.includes(slug)) locCases.push(slug);
    }

    const locOrgs = [];
    for (const ol of allOrgLocs) {
      if (Number(ol.location_id) !== lid) continue;
      const oid = Number(ol.organisation_id);
      if (!publishedOrgIds.has(oid)) continue;
      const slug = orgSlugMap.get(oid);
      if (slug && !locOrgs.includes(slug)) locOrgs.push(slug);
    }

    const locParts = [];
    for (const pl of allPartLocs) {
      if (Number(pl.location_id) !== lid) continue;
      const pid = Number(pl.participant_id);
      if (casePartIdSet.has(pid)) {
        const slug = participantSlugMap.get(pid)?.slug;
        if (slug && !locParts.includes(slug)) locParts.push(slug);
      } else {
        const ownerCaseId = partToCaseId.get(pid);
        if (ownerCaseId && publishedCaseIds.has(ownerCaseId)) {
          const ownerSlug = caseSlugMap.get(ownerCaseId);
          if (ownerSlug && !locParts.includes(ownerSlug)) locParts.push(ownerSlug);
        }
      }
    }

    files.push({
      path: `_locations/${locSlug}.md`,
      content: serializeYamlFrontmatter({
        layout: "generic",
        title: loc.name,
        airtable_id: locPermId,
        slug: locSlug,
        name: loc.name,
        latitude: loc.latitude,
        longitude: loc.longitude,
        "country-code": loc.country_code,
        cases: locCases,
        organisations: locOrgs,
        participants: locParts,
      }),
    });
  }

  // 4. Participants
  for (const p of caseParticipants) {
    const pid = Number(p.id);
    const meta = participantSlugMap.get(pid);
    if (!meta) continue;
    const pLocSlugs = (partToLocIds.get(pid) || [])
      .map((lid) => locSlugMap.get(lid))
      .filter(Boolean);
    const filePath = `_participants/${meta.slug}.md`;
    linkedFiles.push(filePath);
    files.push({
      path: filePath,
      content: serializeYamlFrontmatter({
        layout: "generic",
        title: participantTitles.get(pid),
        airtable_id: meta.permId,
        slug: meta.slug,
        "how-many-people-took-part": p.participant_count,
        "on-average-how-many-hours-did-each-participant": p.engagement_hours,
        "where-did-engagement-take-place": sanitizeJsonStringArray(p.engagement_locations),
        "group-description": p.group_description,
        "recruitment-method": p.recruitment_method,
        "recruitment-description": p.recruitment_description,
        "was-there-a-specific-target-population": p.target_population,
        "where-were-participants-from": p.geographic_origin,
        "which-of-the-following-methods-were-used-to": sanitizeJsonStringArray(p.engagement_methods),
        "do-any-of-the-following-apply": sanitizeJsonStringArray(p.learning_facilitation_options),
        "additional-notes": p.additional_notes,
        cases: [caseSlug],
        locations: pLocSlugs,
      }),
    });
  }

  // 5. Resources
  for (const r of caseResources) {
    const rid = Number(r.id);
    const meta = resourceSlugMap.get(rid);
    if (!meta) continue;
    const resAttachments = await syncAttachmentList(
      r.attachments,
      { permId: meta.permId, fieldSlug: "attachments", cdnOrigin, uploadsBucket, cdnBucket },
      cdnStats
    );
    const filePath = `_resources/${meta.slug}.md`;
    linkedFiles.push(filePath);
    files.push({
      path: filePath,
      content: serializeYamlFrontmatter({
        layout: "generic",
        title: r.title,
        airtable_id: meta.permId,
        slug: meta.slug,
        select: r.resource_type,
        external_url: r.url,
        license: r.license,
        "short-description": r.short_description,
        attachments: resAttachments,
        "featured-video-resource": Boolean(r.featured_resource),
        startat: r.start_at,
        cases: [caseSlug],
      }),
    });
  }

  // 6. Messages
  for (const m of caseMessages) {
    const mid = Number(m.id);
    const meta = messageSlugMap.get(mid);
    if (!meta) continue;
    const filePath = `_messages/${meta.slug}.md`;
    linkedFiles.push(filePath);
    files.push({
      path: filePath,
      content: serializeYamlFrontmatter(
        {
          layout: "generic",
          title: m.title !== undefined && m.title !== null ? String(m.title).trim() : "",
          airtable_id: meta.permId,
          slug: meta.slug,
          message: m.message,
          type: m.type,
          "additional-credit-line": m.additional_credit_line,
          featured: sanitizeJsonStringArray(m.featured_themes),
          cases: [caseSlug],
        },
        { allowEmptyKeys: ["title"] }
      ),
    });
  }

  // Compute stale file deletions if slug or linked entities changed
  const deletions = [];
  const prevEntry = manifestCases[String(numCaseId)];
  const newLinkedSet = new Set(linkedFiles);
  if (prevEntry) {
    if (prevEntry.slug && prevEntry.slug !== caseSlug) {
      deletions.push(`_cases/${prevEntry.slug}.md`);
    }
    if (Array.isArray(prevEntry.linkedFiles)) {
      for (const oldPath of prevEntry.linkedFiles) {
        if (oldPath && !newLinkedSet.has(oldPath)) {
          deletions.push(oldPath);
        }
      }
    }
  }

  // Update manifest
  const now = new Date().toISOString();
  const manifestEntry = {
    caseId: numCaseId,
    slug: caseSlug,
    permId: casePermId,
    title: caseRow.project_title,
    updatedAt: caseRow.updated_at || now,
    caseVersion: Number(caseRow.version || 1),
    publishedAt: now,
    publishedBy: actorName || "Staff User",
    linkedFiles: [...linkedFiles].sort(),
  };

  const nextManifest = {
    schemaVersion: 1,
    updatedAt: now,
    cases: {
      ...manifestCases,
      [String(numCaseId)]: manifestEntry,
    },
  };

  files.push({
    path: "_data/publish_manifest.json",
    content: `${JSON.stringify(nextManifest, null, 2)}\n`,
  });

  return {
    caseId: numCaseId,
    slug: caseSlug,
    permId: casePermId,
    title: caseRow.project_title,
    files,
    deletions,
    cdnStats,
    manifestEntry,
  };
}
