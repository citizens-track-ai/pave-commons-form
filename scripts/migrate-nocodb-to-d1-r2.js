#!/usr/bin/env node
/**
 * Idempotent ETL Migration Script: NocoDB -> Cloudflare D1 + R2
 *
 * Exports all 6 NocoDB tables (Cases, Organisations, Locations, Participants,
 * Resources, Messages), all 7 M2M link relationships, and existing comments/audits.
 * Preserves original integer primary keys and EditKey values so legacy edit links
 * continue working seamlessly.
 *
 * Usage:
 *   node scripts/migrate-nocodb-to-d1-r2.js --dry-run
 *   node scripts/migrate-nocodb-to-d1-r2.js --skip-files --out migrations/seed_from_nocodb.sql
 *   node scripts/migrate-nocodb-to-d1-r2.js --r2-bucket pave-casebook-uploads-dev --local
 *   node scripts/migrate-nocodb-to-d1-r2.js --r2-bucket pave-casebook-uploads --remote
 */

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");

const DEFAULT_BASE_URL = "https://app.nocodb.com";
const TABLES = {
  CASES: "m1e33iafsgoy4re",
  ORGANISATIONS: "mecsh2ykfxm0s2f",
  LOCATIONS: "m585w7nu1pegh83",
  PARTICIPANTS: "mtys2m273atfyd9",
  RESOURCES: "mm1j25f6w0s1hsn",
  MESSAGES: "mujfx489gv4v1co",
};

const ALLOWED_WORKFLOW_STATUSES = new Set([
  "Nomination", "Submission", "Draft", "Under Review", "Completed", "Rejected", "Duplicate",
]);
const ALLOWED_CURATION_DECISIONS = new Set([
  "Featured Full Case", "Full Case", "Mapping Entry", "Do not include",
]);
const ALLOWED_PROJECT_STATUSES = new Set(["Planned", "In Progress", "Complete"]);
const ALLOWED_ENGAGEMENT_LEVELS = new Set(["Professional", "Community", "National", "Global"]);
const ALLOWED_MESSAGE_TYPES = new Set(["Action", "Issue", "Recommendation", "Quote"]);

function loadEnv() {
  const env = { ...process.env };
  const devVarsPath = path.join(ROOT_DIR, ".dev.vars");
  if (fs.existsSync(devVarsPath)) {
    for (const line of fs.readFileSync(devVarsPath, "utf8").split("\n")) {
      const m = line.match(/^\s*([\w.-]+)\s*=\s*(.*)?\s*$/);
      if (m && !env[m[1]]) {
        let v = (m[2] || "").trim();
        if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
          v = v.slice(1, -1);
        }
        env[m[1]] = v;
      }
    }
  }
  return env;
}

function sqlVal(val) {
  if (val === undefined || val === null) return "NULL";
  if (typeof val === "number") return isNaN(val) ? "NULL" : String(val);
  if (typeof val === "boolean") return val ? "1" : "0";
  return `'${String(val).replace(/'/g, "''")}'`;
}

function toJsonArray(val) {
  if (!val) return "[]";
  if (Array.isArray(val)) return JSON.stringify(val);
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (!trimmed) return "[]";
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed = JSON.parse(trimmed);
        return JSON.stringify(Array.isArray(parsed) ? parsed : []);
      } catch {}
    }
    return JSON.stringify(trimmed.split(",").map((s) => s.trim()).filter(Boolean));
  }
  return "[]";
}

function normalizeCheck(val, allowedSet, fallback = null) {
  if (!val) return fallback;
  const s = String(val).trim();
  for (const opt of allowedSet) {
    if (opt.toLowerCase() === s.toLowerCase()) return opt;
  }
  return fallback;
}

function extractIds(arr) {
  if (!Array.isArray(arr)) return [];
  return arr
    .map((item) => {
      if (typeof item === "number") return item;
      if (typeof item === "string" && /^\d+$/.test(item)) return Number(item);
      if (item && typeof item === "object") {
        const id = item.Id ?? item.id ?? item.id_fields?.Id;
        if (id !== undefined && !isNaN(Number(id))) return Number(id);
      }
      return null;
    })
    .filter((id) => id !== null);
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function fetchWithRetry(url, opts = {}, retries = 5) {
  for (let attempt = 0; attempt <= retries; attempt++) {
    const res = await fetch(url, opts);
    if (res.status === 429 && attempt < retries) {
      const delay = 1000 * (attempt + 1);
      await sleep(delay);
      continue;
    }
    return res;
  }
}

async function fetchAllTableRecords(baseUrl, token, tableId, label) {
  const all = [];
  let offset = 0;
  const limit = 100;
  while (true) {
    const url = `${baseUrl}/api/v2/tables/${tableId}/records?limit=${limit}&offset=${offset}`;
    const res = await fetchWithRetry(url, { headers: { "xc-token": token } });
    if (!res.ok) {
      throw new Error(`Failed fetching ${label} (offset ${offset}): ${res.status} ${await res.text()}`);
    }
    const data = await res.json();
    const list = data.list || [];
    all.push(...list);
    if (!data.pageInfo || data.pageInfo.isLastPage || list.length < limit) break;
    offset += limit;
    await sleep(250);
  }
  console.log(`  Fetched ${all.length} rows from ${label}`);
  return all;
}

function sanitizeFilename(name) {
  return String(name || "file")
    .replace(/[/\\?%*:|"<>]/g, "_")
    .replace(/\s+/g, "-")
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .replace(/_{2,}/g, "_")
    .slice(0, 120) || "file";
}

const LOCAL_WRANGLER_BIN = path.join(ROOT_DIR, "node_modules", ".bin", "wrangler");
const HAS_LOCAL_WRANGLER = fs.existsSync(LOCAL_WRANGLER_BIN);

function uploadFileToR2(localPath, r2Key, contentType, bucket, isRemote, timeoutMs = 60000) {
  const wranglerArgs = [
    "r2",
    "object",
    "put",
    `${bucket}/${r2Key}`,
    `--file=${localPath}`,
    `--content-type=${contentType}`,
    isRemote ? "--remote" : "--local",
  ];
  const cmd = HAS_LOCAL_WRANGLER ? LOCAL_WRANGLER_BIN : "npx";
  const args = HAS_LOCAL_WRANGLER ? wranglerArgs : ["wrangler", ...wranglerArgs];

  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);

    child.stdout?.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(new Error(`wrangler r2 object put timed out after ${Math.round(timeoutMs / 1000)}s for ${r2Key}`));
      } else if (code !== 0) {
        reject(new Error(`wrangler r2 object put failed for ${r2Key}: ${(stderr || stdout).trim().slice(0, 400)}`));
      } else {
        resolve();
      }
    });
  });
}

function queueAttachments(attArr, category, targetArr, uploadQueue, { skipFiles, dryRun, baseUrl }) {
  if (!Array.isArray(attArr) || attArr.length === 0) return;

  for (const att of attArr) {
    if (!att || typeof att !== "object") continue;
    const title = String(att.title || att.fileName || "attachment").slice(0, 255);
    const mimetype = String(att.mimetype || "application/octet-stream").toLowerCase();
    const downloadUrl = att.signedUrl || (att.url?.startsWith("http") ? att.url : att.path ? `${baseUrl}/${att.path}` : "");
    const stableId = att.id
      ? String(att.id)
      : crypto.createHash("sha256").update(`${category}:${title}:${att.path || downloadUrl}`).digest("hex").slice(0, 16);
    const r2Key = `${category}/migrated/${stableId}-${sanitizeFilename(title)}`;

    const baseEntry = {
      id: stableId,
      key: r2Key,
      url: `/api/files/${r2Key}`,
      thumbUrl: `/api/files/${r2Key}`,
      title,
      mimetype,
      size: Number(att.size || 0),
      ...(att.width ? { width: Number(att.width) } : {}),
      ...(att.height ? { height: Number(att.height) } : {}),
    };

    const slotIdx = targetArr.length;
    if (skipFiles || dryRun) {
      targetArr.push(baseEntry);
      continue;
    }

    if (!downloadUrl) {
      console.warn(`  [WARN] No download URL for attachment "${title}" (${category})`);
      continue;
    }

    // Reserve slot so concurrent uploads preserve original attachment ordering
    targetArr.push(null);
    uploadQueue.push({
      targetArr,
      slotIdx,
      baseEntry,
      title,
      mimetype,
      r2Key,
      downloadUrl,
      stableId,
    });
  }
}

async function runUploadPool(uploadQueue, { r2Bucket, isRemote, tmpDir, baseUrl, token, concurrency }) {
  if (uploadQueue.length === 0) return { uploaded: 0, failed: 0 };

  let nextIdx = 0;
  let completed = 0;
  let uploaded = 0;
  let failed = 0;
  const total = uploadQueue.length;

  async function processJob(job) {
    const tmpFile = path.join(tmpDir, `${job.stableId}-${sanitizeFilename(job.title)}`);
    try {
      const res = await fetch(job.downloadUrl, {
        headers: job.downloadUrl.startsWith(baseUrl) ? { "xc-token": token } : {},
        signal: AbortSignal.timeout(45000),
      });
      if (!res.ok) {
        throw new Error(`download HTTP ${res.status}`);
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length === 0) {
        throw new Error("empty file");
      }

      fs.writeFileSync(tmpFile, buf);
      let lastErr;
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          await uploadFileToR2(tmpFile, job.r2Key, job.mimetype, r2Bucket, isRemote);
          lastErr = null;
          break;
        } catch (err) {
          lastErr = err;
          if (attempt < 2) await sleep(800);
        }
      }
      if (lastErr) throw lastErr;

      job.targetArr[job.slotIdx] = { ...job.baseEntry, size: buf.length };
      uploaded++;
      completed++;
      const kb = Math.max(1, Math.round(buf.length / 1024));
      console.log(`  [${completed}/${total}] Uploaded ${job.r2Key} (${kb} KB)`);
    } catch (err) {
      failed++;
      completed++;
      console.warn(`  [WARN] [${completed}/${total}] Skipped "${job.title}" (${job.r2Key}): ${err?.message || err}`);
    } finally {
      try {
        if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
      } catch (_) {}
    }
  }

  const workerCount = Math.min(Math.max(1, concurrency), total);
  const workers = Array.from({ length: workerCount }, async () => {
    while (true) {
      const idx = nextIdx++;
      if (idx >= total) break;
      await processJob(uploadQueue[idx]);
    }
  });
  await Promise.all(workers);
  return { uploaded, failed };
}

async function fetchNocoDetailIfMissingLinks(baseUrl, token, tableId, rec, linkFields) {
  const missing = linkFields.some((f) => rec[f] === undefined);
  if (!missing) return rec;
  const id = rec.Id ?? rec.id;
  const res = await fetchWithRetry(`${baseUrl}/api/v2/tables/${tableId}/records/${id}`, {
    headers: { "xc-token": token },
  });
  await sleep(150);
  if (!res.ok) return rec;
  return await res.json();
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const skipFiles = args.includes("--skip-files");
  const isRemote = args.includes("--remote");
  const outIdx = args.indexOf("--out");
  const outPath = outIdx !== -1 ? path.resolve(process.cwd(), args[outIdx + 1]) : path.join(ROOT_DIR, "migrations", "seed_from_nocodb.sql");
  const bucketIdx = args.indexOf("--r2-bucket");
  const r2Bucket = bucketIdx !== -1 ? args[bucketIdx + 1] : isRemote ? "pave-casebook-uploads" : "pave-casebook-uploads-dev";
  const concArg = args.find((a) => a.startsWith("--concurrency="));
  const concIdx = args.indexOf("--concurrency");
  const rawConc = concArg ? concArg.split("=")[1] : concIdx !== -1 ? args[concIdx + 1] : "6";
  const concurrency = Math.max(1, Math.min(16, Number(rawConc) || 6));

  const env = loadEnv();
  const token = env.NOCODB_API_TOKEN;
  const baseUrl = (env.NOCODB_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, "");

  if (!token) {
    console.error("Error: NOCODB_API_TOKEN is required in .dev.vars or environment.");
    process.exit(1);
  }

  console.log("=== PAVE Migration: NocoDB -> Cloudflare D1 + R2 ===");
  console.log(`Mode: ${dryRun ? "DRY RUN" : "GENERATE SQL"} | Files: ${skipFiles ? "SKIPPED" : `R2 bucket=${r2Bucket} (${isRemote ? "remote" : "local"}, concurrency=${concurrency})`}\n`);

  console.log("1. Exporting NocoDB tables (sequential with rate-limit backoff)...");
  const casesRaw = await fetchAllTableRecords(baseUrl, token, TABLES.CASES, "Cases");
  await sleep(300);
  const orgsRaw = await fetchAllTableRecords(baseUrl, token, TABLES.ORGANISATIONS, "Organisations");
  await sleep(300);
  const locsRaw = await fetchAllTableRecords(baseUrl, token, TABLES.LOCATIONS, "Locations");
  await sleep(300);
  const partsRaw = await fetchAllTableRecords(baseUrl, token, TABLES.PARTICIPANTS, "Participants");
  await sleep(300);
  const resRaw = await fetchAllTableRecords(baseUrl, token, TABLES.RESOURCES, "Resources");
  await sleep(300);
  const msgsRaw = await fetchAllTableRecords(baseUrl, token, TABLES.MESSAGES, "Messages");

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pave-r2-migrate-"));
  const queueOpts = { skipFiles, dryRun, baseUrl };
  const uploadQueue = [];

  try {
    console.log("\n2. Resolving linked records & preparing SQL...");

    const usersMap = new Map();
    const validIds = {
      cases: new Set(),
      organisations: new Set(),
      locations: new Set(),
      participants: new Set(),
      resources: new Set(),
      messages: new Set(),
    };
    let maxIds = { cases: 0, organisations: 0, locations: 0, participants: 0, resources: 0, messages: 0 };

    const locRecords = [];
    const orgRecords = [];
    const partRecords = [];
    const resRecords = [];
    const msgRecords = [];
    const caseRecords = [];
    const orgLocLinks = [];
    const partLocLinks = [];
    const caseOrgLinks = [];
    const caseLocLinks = [];
    const casePartLinks = [];
    const caseResLinks = [];
    const caseMsgLinks = [];
    const caseAssignLinks = [];

    // Locations
    for (const r of locsRaw) {
      const id = Number(r.Id ?? r.id);
      if (!id) continue;
      validIds.locations.add(id);
      maxIds.locations = Math.max(maxIds.locations, id);
      locRecords.push({ id, r });
    }
    console.log(`  Locations prepared:     ${locRecords.length}`);

    // Organisations
    for (let i = 0; i < orgsRaw.length; i++) {
      const r = orgsRaw[i];
      const id = Number(r.Id ?? r.id);
      if (!id) continue;
      validIds.organisations.add(id);
      maxIds.organisations = Math.max(maxIds.organisations, id);
      const logos = [];
      queueAttachments(r["Logo"], "org-logo", logos, uploadQueue, queueOpts);
      const fullOrg = await fetchNocoDetailIfMissingLinks(baseUrl, token, TABLES.ORGANISATIONS, r, ["Main Location"]);
      for (const lid of extractIds(fullOrg["Main Location"])) {
        orgLocLinks.push([id, lid]);
      }
      orgRecords.push({ id, r, logos });
      if ((i + 1) % 100 === 0 || i + 1 === orgsRaw.length) {
        console.log(`  Organisations prepared: ${i + 1}/${orgsRaw.length}`);
      }
    }

    // Participants
    for (let i = 0; i < partsRaw.length; i++) {
      const r = partsRaw[i];
      const id = Number(r.Id ?? r.id);
      if (!id) continue;
      validIds.participants.add(id);
      maxIds.participants = Math.max(maxIds.participants, id);
      const fullPart = await fetchNocoDetailIfMissingLinks(baseUrl, token, TABLES.PARTICIPANTS, r, ["Locations"]);
      for (const lid of extractIds(fullPart["Locations"])) {
        partLocLinks.push([id, lid]);
      }
      partRecords.push({ id, r });
      if ((i + 1) % 100 === 0 || i + 1 === partsRaw.length) {
        console.log(`  Participants prepared:  ${i + 1}/${partsRaw.length}`);
      }
    }

    // Resources
    for (const r of resRaw) {
      const id = Number(r.Id ?? r.id);
      if (!id) continue;
      validIds.resources.add(id);
      maxIds.resources = Math.max(maxIds.resources, id);
      const atts = [];
      queueAttachments(r["Attachments"], "resource", atts, uploadQueue, queueOpts);
      resRecords.push({ id, r, atts });
    }
    console.log(`  Resources prepared:     ${resRecords.length}`);

    // Messages
    for (const r of msgsRaw) {
      const id = Number(r.Id ?? r.id);
      if (!id) continue;
      validIds.messages.add(id);
      maxIds.messages = Math.max(maxIds.messages, id);
      msgRecords.push({ id, r });
    }
    console.log(`  Messages prepared:      ${msgRecords.length}`);

    // Cases + M2M links
    for (let i = 0; i < casesRaw.length; i++) {
      const r = casesRaw[i];
      const id = Number(r.Id ?? r.id);
      if (!id) continue;
      validIds.cases.add(id);
      maxIds.cases = Math.max(maxIds.cases, id);
      const full = await fetchNocoDetailIfMissingLinks(baseUrl, token, TABLES.CASES, r, [
        "Lead organisations", "Funding Organisations", "Involved organisations",
        "Geographic scope", "Participants", "Supporting resources", "Messages",
      ]);

      const photos = [];
      const methodImgs = [];
      queueAttachments(full["Photos and images"], "photo", photos, uploadQueue, queueOpts);
      queueAttachments(full["Method Image"], "method-image", methodImgs, uploadQueue, queueOpts);
      caseRecords.push({ id, full, photos, methodImgs });

      for (const oid of extractIds(full["Lead organisations"])) caseOrgLinks.push([id, oid, "lead"]);
      for (const oid of extractIds(full["Funding Organisations"])) caseOrgLinks.push([id, oid, "funding"]);
      for (const oid of extractIds(full["Involved organisations"])) caseOrgLinks.push([id, oid, "involved"]);
      for (const lid of extractIds(full["Geographic scope"])) caseLocLinks.push([id, lid]);
      extractIds(full["Participants"]).forEach((pid, idx) => casePartLinks.push([id, pid, idx]));
      extractIds(full["Supporting resources"]).forEach((rid, idx) => caseResLinks.push([id, rid, idx]));
      extractIds(full["Messages"]).forEach((mid, idx) => caseMsgLinks.push([id, mid, idx]));

      const assignedRaw = Array.isArray(full["Assigned to"]) ? full["Assigned to"] : full["Assigned to"] ? [full["Assigned to"]] : [];
      for (const u of assignedRaw) {
        if (!u || typeof u !== "object") continue;
        const email = String(u.email || "").trim().toLowerCase();
        const legacyId = String(u.id || email || "").trim();
        if (!legacyId) continue;
        const placeholderId = `legacy:${legacyId}`;
        if (!usersMap.has(placeholderId)) {
          usersMap.set(placeholderId, {
            clerk_user_id: placeholderId,
            email: email || null,
            display_name: u.display_name || u.displayName || email || legacyId,
            legacy_nocodb_user_id: legacyId,
          });
        }
        caseAssignLinks.push([id, placeholderId, email || null]);
      }

      if ((i + 1) % 50 === 0 || i + 1 === casesRaw.length) {
        console.log(`  Cases prepared:         ${i + 1}/${casesRaw.length}`);
      }
    }

    // Upload queued attachments concurrently with live progress
    let totalFiles = 0;
    let failedFiles = 0;
    if (skipFiles || dryRun) {
      totalFiles =
        orgRecords.reduce((s, x) => s + x.logos.length, 0) +
        resRecords.reduce((s, x) => s + x.atts.length, 0) +
        caseRecords.reduce((s, x) => s + x.photos.length + x.methodImgs.length, 0);
    } else if (uploadQueue.length > 0) {
      console.log(`\n3. Uploading ${uploadQueue.length} attachments to R2 (${r2Bucket}, concurrency=${concurrency})...`);
      const stats = await runUploadPool(uploadQueue, {
        r2Bucket,
        isRemote,
        tmpDir,
        baseUrl,
        token,
        concurrency,
      });
      totalFiles = stats.uploaded;
      failedFiles = stats.failed;
    }

    // Serialize SQL after uploads complete so failed slots are filtered out
    const sql = [];
    sql.push("-- Generated by scripts/migrate-nocodb-to-d1-r2.js");
    sql.push(`-- Exported at: ${new Date().toISOString()}`);

    sql.push("\n-- Locations");
    for (const { id, r } of locRecords) {
      sql.push(
        `INSERT INTO locations (id, name, latitude, longitude, country_code) VALUES (${sqlVal(id)}, ${sqlVal(r["Name"] || "Unnamed Location")}, ${sqlVal(r["Latitude"] !== undefined && r["Latitude"] !== null && r["Latitude"] !== "" ? Number(r["Latitude"]) : null)}, ${sqlVal(r["Longitude"] !== undefined && r["Longitude"] !== null && r["Longitude"] !== "" ? Number(r["Longitude"]) : null)}, ${sqlVal(r["Country Code"] || null)}) ON CONFLICT(id) DO UPDATE SET name = excluded.name, latitude = excluded.latitude, longitude = excluded.longitude, country_code = excluded.country_code;`
      );
    }

    sql.push("\n-- Organisations");
    for (const { id, r, logos } of orgRecords) {
      const cleanLogos = logos.filter(Boolean);
      sql.push(
        `INSERT INTO organisations (id, name, website_address, organisation_type, mission_statement, logo) VALUES (${sqlVal(id)}, ${sqlVal(r["Name"] || "Untitled Organisation")}, ${sqlVal(r["Website address"] || null)}, ${sqlVal(toJsonArray(r["Organisation type"]))}, ${sqlVal(r["Mission statement (DATA CLEANING NEEDED)"] || null)}, ${sqlVal(JSON.stringify(cleanLogos))}) ON CONFLICT(id) DO UPDATE SET name = excluded.name, website_address = excluded.website_address, organisation_type = excluded.organisation_type, mission_statement = excluded.mission_statement, logo = excluded.logo;`
      );
    }

    sql.push("\n-- Participants");
    for (const { id, r } of partRecords) {
      sql.push(
        `INSERT INTO participants (id, group_description, participant_count, engagement_hours, engagement_locations, recruitment_method, recruitment_description, target_population, geographic_origin, engagement_methods, learning_facilitation_options, additional_notes) VALUES (${sqlVal(id)}, ${sqlVal(r["Group description"] || "Participant Group")}, ${sqlVal(r["How many people took part?"] !== undefined && r["How many people took part?"] !== null && r["How many people took part?"] !== "" ? Number(r["How many people took part?"]) : null)}, ${sqlVal(r["On average, how many hours did each participant engage for?"] !== undefined && r["On average, how many hours did each participant engage for?"] !== null && r["On average, how many hours did each participant engage for?"] !== "" ? Number(r["On average, how many hours did each participant engage for?"]) : null)}, ${sqlVal(toJsonArray(r["Where did engagement take place?"]))}, ${sqlVal(r["Recruitment method"] || null)}, ${sqlVal(r["Recruitment description"] || null)}, ${sqlVal(r["Was there a specific target population?"] || null)}, ${sqlVal(r["Where were participants from?"] || null)}, ${sqlVal(toJsonArray(r["Which of the following methods were used to engage participants?"]))}, ${sqlVal(toJsonArray(r["Do any of the following apply?"]))}, ${sqlVal(r["Additional notes"] || null)}) ON CONFLICT(id) DO UPDATE SET group_description = excluded.group_description, participant_count = excluded.participant_count, engagement_hours = excluded.engagement_hours, engagement_locations = excluded.engagement_locations, recruitment_method = excluded.recruitment_method, recruitment_description = excluded.recruitment_description, target_population = excluded.target_population, geographic_origin = excluded.geographic_origin, engagement_methods = excluded.engagement_methods, learning_facilitation_options = excluded.learning_facilitation_options, additional_notes = excluded.additional_notes;`
      );
    }

    sql.push("\n-- Resources");
    for (const { id, r, atts } of resRecords) {
      const cleanAtts = atts.filter(Boolean);
      sql.push(
        `INSERT INTO resources (id, title, url, resource_type, license, short_description, attachments, featured_resource, video_notes, start_at) VALUES (${sqlVal(id)}, ${sqlVal(r["Title"] || "Untitled Resource")}, ${sqlVal(r["URL"] || null)}, ${sqlVal(r["Select"] || "Other")}, ${sqlVal(r["License"] || null)}, ${sqlVal(r["Short description"] || null)}, ${sqlVal(JSON.stringify(cleanAtts))}, ${sqlVal(Boolean(r["Featured Video / Resource"]))}, ${sqlVal(r["Video notes"] || null)}, ${sqlVal(r["StartAt"] || null)}) ON CONFLICT(id) DO UPDATE SET title = excluded.title, url = excluded.url, resource_type = excluded.resource_type, license = excluded.license, short_description = excluded.short_description, attachments = excluded.attachments, featured_resource = excluded.featured_resource, video_notes = excluded.video_notes, start_at = excluded.start_at;`
      );
    }

    sql.push("\n-- Messages");
    for (const { id, r } of msgRecords) {
      const msgType = normalizeCheck(r["Type"], ALLOWED_MESSAGE_TYPES, "Recommendation");
      const body = r["Message"] || r["Messages"] || r["Name"] || "";
      sql.push(
        `INSERT INTO messages (id, title, message, type, additional_credit_line, featured_themes) VALUES (${sqlVal(id)}, ${sqlVal(r["Title"] || "")}, ${sqlVal(body)}, ${sqlVal(msgType)}, ${sqlVal(r["Additional Credit Line"] || null)}, ${sqlVal(toJsonArray(r["Featured (Theme)"]))}) ON CONFLICT(id) DO UPDATE SET title = excluded.title, message = excluded.message, type = excluded.type, additional_credit_line = excluded.additional_credit_line, featured_themes = excluded.featured_themes;`
      );
    }

    sql.push("\n-- Cases");
    for (const { id, full, photos, methodImgs } of caseRecords) {
      const cleanPhotos = photos.filter(Boolean);
      const cleanMethodImgs = methodImgs.filter(Boolean);
      const editKey =
        (full["EditKey"] && String(full["EditKey"]).trim()) ||
        crypto.randomBytes(12).toString("base64url").slice(0, 16);
      const wfStatus = normalizeCheck(full["Workflow: Status"], ALLOWED_WORKFLOW_STATUSES, "Submission");
      const curation = normalizeCheck(full["Curation decision"], ALLOWED_CURATION_DECISIONS, null);
      const projStatus = normalizeCheck(full["Project status"], ALLOWED_PROJECT_STATUSES, null);
      const engLevel = normalizeCheck(full["Level of engagement"], ALLOWED_ENGAGEMENT_LEVELS, null);
      const createdAt = full["CreatedAt"] || full["Created"] || new Date().toISOString();
      const updatedAt = full["UpdatedAt"] || createdAt;

      sql.push(
        `INSERT INTO cases (
          id, edit_key, version, project_title, project_url, project_description, importance_reason,
          initiated_methods, start_year, project_status, end_year, submitter_name, submitter_email,
          submitter_roles, additional_acknowledgements, ai_forms, subject_matter, project_goals,
          inclusion_efforts, limitations, headline_findings, ai_assistance, published_resources,
          photos_available, photos_and_images, method_image, method_image_caption, target_group,
          participation_locations, workflow_status, curation_decision, research_journal_notes,
          next_action, outreach_email, case_location_internal, theme, level_of_engagement,
          auto_summary, case_sign_off_log, airtable_id, created_at, updated_at
        ) VALUES (
          ${sqlVal(id)}, ${sqlVal(editKey)}, 1, ${sqlVal(full["Project Title"] || `Untitled Case #${id}`)},
          ${sqlVal(full["Project URL"] || null)}, ${sqlVal(full["Provide a brief description of the project"] || null)},
          ${sqlVal(full["Why is this project important to include in the case book?"] || null)},
          ${sqlVal(toJsonArray(full["How was the project initiated?"]))},
          ${sqlVal(full["What year did the project start?"] ? Number(full["What year did the project start?"]) : null)},
          ${sqlVal(projStatus)},
          ${sqlVal(full["What year did the project conclude?"] ? Number(full["What year did the project conclude?"]) : null)},
          ${sqlVal(full["Submitted by"] || null)}, ${sqlVal(full["Contact e-mail"] || null)},
          ${sqlVal(toJsonArray(full["Submitter role"]))}, ${sqlVal(full["Additional acknowledgements"] || null)},
          ${sqlVal(toJsonArray(full["What form of AI is the project about?"]))},
          ${sqlVal(full["Describe the subject matter in your own words (one line)"] || null)},
          ${sqlVal(toJsonArray(full["Project goals"]))}, ${sqlVal(full["Inclusion efforts"] || null)},
          ${sqlVal(full["What limitations to the project should be noted?"] || null)},
          ${sqlVal(full["Headline findings"] || null)},
          ${sqlVal(toJsonArray(full["Was AI used to assist in summary generation?"]))},
          ${sqlVal(toJsonArray(full["Which of the following resources are available for this project?"]))},
          ${sqlVal(toJsonArray(full["Photos available?"]))},
          ${sqlVal(JSON.stringify(cleanPhotos))}, ${sqlVal(JSON.stringify(cleanMethodImgs))},
          ${sqlVal(full["Method image caption"] || null)}, ${sqlVal(full["Target group"] || null)},
          ${sqlVal(full["Participation locations"] || null)}, ${sqlVal(wfStatus)}, ${sqlVal(curation)},
          ${sqlVal(full["Research Journal Notes"] || null)}, ${sqlVal(toJsonArray(full["Next Action"]))},
          ${sqlVal(full["Outreach E-mail"] || null)}, ${sqlVal(full["Case Location (Internal field)"] || null)},
          ${sqlVal(toJsonArray(full["Theme"]))}, ${sqlVal(engLevel)}, ${sqlVal(full["Auto-Summary"] || null)},
          ${sqlVal(full["Case sign off log"] || null)}, ${sqlVal(full["AirTable ID"] || null)},
          ${sqlVal(createdAt)}, ${sqlVal(updatedAt)}
        ) ON CONFLICT(id) DO UPDATE SET
          edit_key = excluded.edit_key, project_title = excluded.project_title, project_url = excluded.project_url,
          project_description = excluded.project_description, importance_reason = excluded.importance_reason,
          initiated_methods = excluded.initiated_methods, start_year = excluded.start_year,
          project_status = excluded.project_status, end_year = excluded.end_year,
          submitter_name = excluded.submitter_name, submitter_email = excluded.submitter_email,
          submitter_roles = excluded.submitter_roles, additional_acknowledgements = excluded.additional_acknowledgements,
          ai_forms = excluded.ai_forms, subject_matter = excluded.subject_matter, project_goals = excluded.project_goals,
          inclusion_efforts = excluded.inclusion_efforts, limitations = excluded.limitations,
          headline_findings = excluded.headline_findings, ai_assistance = excluded.ai_assistance,
          published_resources = excluded.published_resources, photos_available = excluded.photos_available,
          photos_and_images = excluded.photos_and_images, method_image = excluded.method_image,
          method_image_caption = excluded.method_image_caption, target_group = excluded.target_group,
          participation_locations = excluded.participation_locations, workflow_status = excluded.workflow_status,
          curation_decision = excluded.curation_decision, research_journal_notes = excluded.research_journal_notes,
          next_action = excluded.next_action, outreach_email = excluded.outreach_email,
          case_location_internal = excluded.case_location_internal, theme = excluded.theme,
          level_of_engagement = excluded.level_of_engagement, auto_summary = excluded.auto_summary,
          case_sign_off_log = excluded.case_sign_off_log, airtable_id = excluded.airtable_id,
          created_at = excluded.created_at, updated_at = excluded.updated_at;`
      );
    }

    // Legacy placeholder users (auto-linked to existing Clerk user if email already exists)
    sql.push("\n-- Legacy Assignees (auto-linked to Clerk by email if already signed in)");
    for (const u of usersMap.values()) {
      sql.push(
        `INSERT OR IGNORE INTO users (clerk_user_id, email, display_name, permissions_json, legacy_nocodb_user_id, is_active) VALUES (${sqlVal(u.clerk_user_id)}, ${sqlVal(u.email)}, ${sqlVal(u.display_name)}, '[]', ${sqlVal(u.legacy_nocodb_user_id)}, 1);`
      );
      if (u.email) {
        sql.push(
          `UPDATE users SET legacy_nocodb_user_id = ${sqlVal(u.legacy_nocodb_user_id)} WHERE email = ${sqlVal(u.email)} COLLATE NOCASE AND legacy_nocodb_user_id IS NULL;`
        );
      }
    }

    // Join tables (skipping any dangling references)
    sql.push("\n-- Join Tables");
    let skippedLinks = 0;
    for (const [cid, oid, role] of caseOrgLinks) {
      if (!validIds.cases.has(cid) || !validIds.organisations.has(oid)) { skippedLinks++; continue; }
      sql.push(`INSERT OR IGNORE INTO case_organisations (case_id, organisation_id, role) VALUES (${cid}, ${oid}, ${sqlVal(role)});`);
    }
    for (const [cid, lid] of caseLocLinks) {
      if (!validIds.cases.has(cid) || !validIds.locations.has(lid)) { skippedLinks++; continue; }
      sql.push(`INSERT OR IGNORE INTO case_locations (case_id, location_id) VALUES (${cid}, ${lid});`);
    }
    for (const [cid, pid, order] of casePartLinks) {
      if (!validIds.cases.has(cid) || !validIds.participants.has(pid)) { skippedLinks++; continue; }
      sql.push(`INSERT OR IGNORE INTO case_participants (case_id, participant_id, sort_order) VALUES (${cid}, ${pid}, ${order});`);
    }
    for (const [cid, rid, order] of caseResLinks) {
      if (!validIds.cases.has(cid) || !validIds.resources.has(rid)) { skippedLinks++; continue; }
      sql.push(`INSERT OR IGNORE INTO case_resources (case_id, resource_id, sort_order) VALUES (${cid}, ${rid}, ${order});`);
    }
    for (const [cid, mid, order] of caseMsgLinks) {
      if (!validIds.cases.has(cid) || !validIds.messages.has(mid)) { skippedLinks++; continue; }
      sql.push(`INSERT OR IGNORE INTO case_messages (case_id, message_id, sort_order) VALUES (${cid}, ${mid}, ${order});`);
    }
    for (const [oid, lid] of orgLocLinks) {
      if (!validIds.organisations.has(oid) || !validIds.locations.has(lid)) { skippedLinks++; continue; }
      sql.push(`INSERT OR IGNORE INTO organisation_locations (organisation_id, location_id) VALUES (${oid}, ${lid});`);
    }
    for (const [pid, lid] of partLocLinks) {
      if (!validIds.participants.has(pid) || !validIds.locations.has(lid)) { skippedLinks++; continue; }
      sql.push(`INSERT OR IGNORE INTO participant_locations (participant_id, location_id) VALUES (${pid}, ${lid});`);
    }
    for (const [cid, uid, email] of caseAssignLinks) {
      if (!validIds.cases.has(cid)) { skippedLinks++; continue; }
      const emailClause = email ? ` OR email = ${sqlVal(email)} COLLATE NOCASE` : "";
      sql.push(
        `INSERT OR IGNORE INTO case_assignees (case_id, clerk_user_id) SELECT ${cid}, clerk_user_id FROM users WHERE clerk_user_id = ${sqlVal(uid)}${emailClause} ORDER BY CASE WHEN clerk_user_id LIKE 'legacy:%' THEN 1 ELSE 0 END LIMIT 1;`
      );
    }
    if (skippedLinks > 0) {
      console.log(`  Skipped ${skippedLinks} dangling link(s) referencing missing rows.`);
    }

    // Advance sqlite_sequence above MAX(id)
    sql.push("\n-- Sequence Sync");
    for (const [tbl, maxId] of Object.entries(maxIds)) {
      if (maxId > 0) {
        sql.push(`DELETE FROM sqlite_sequence WHERE name = ${sqlVal(tbl)};`);
        sql.push(`INSERT INTO sqlite_sequence (name, seq) VALUES (${sqlVal(tbl)}, ${maxId});`);
      }
    }

    console.log("\n=== Migration Summary ===");
    console.log(`Cases:         ${casesRaw.length} (max id: ${maxIds.cases})`);
    console.log(`Organisations: ${orgsRaw.length} (max id: ${maxIds.organisations})`);
    console.log(`Locations:     ${locsRaw.length} (max id: ${maxIds.locations})`);
    console.log(`Participants:  ${partsRaw.length} (max id: ${maxIds.participants})`);
    console.log(`Resources:     ${resRaw.length} (max id: ${maxIds.resources})`);
    console.log(`Messages:      ${msgsRaw.length} (max id: ${maxIds.messages})`);
    console.log(`Attachments:   ${totalFiles} (${skipFiles || dryRun ? "metadata rewritten only" : `uploaded to R2${failedFiles ? `, ${failedFiles} skipped` : ""}`})`);
    console.log(`Legacy users:  ${usersMap.size}`);

    if (dryRun) {
      console.log("\n[--dry-run] No SQL file written.");
      return;
    }

    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, sql.join("\n") + "\n", "utf8");
    console.log(`\nWrote seed SQL to: ${path.relative(ROOT_DIR, outPath)}`);
    console.log(`Apply to D1 with:\n  npx wrangler d1 execute pave-casebook-db ${isRemote ? "--remote --yes" : "--local"} --file=${path.relative(ROOT_DIR, outPath)}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("\nMigration failed:", err);
  process.exit(1);
});
