#!/usr/bin/env node
/**
 * Interactive Schema Synchronizer for PAVE Cases Field Registry
 *
 * Compares the live NocoDB database schema with src/schema/caseFields.js.
 * - Detects column renames and updates nocodbTitle while preserving permissions
 * - Detects new columns and interactively prompts for Read/Create/Update RBAC permissions
 * - Syncs Select / MultiSelect choices automatically
 *
 * Usage:
 *   node scripts/update-case-fields.js
 *   node scripts/update-case-fields.js --dry-run
 *   node scripts/update-case-fields.js --file path/to/schema.json
 */

import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");
const CASE_FIELDS_PATH = path.join(ROOT_DIR, "src", "schema", "caseFields.js");

const TABLE_ID = "m1e33iafsgoy4re";
const DEFAULT_BASE_URL = "https://app.nocodb.com";

const TIERS = ["PUBLIC", "SUBMITTER", "STAFF", "SENIOR_STAFF", "SYSTEM"];

function toCamelCase(str) {
  return str
    .replace(/[^a-zA-Z0-9]+(.)/g, (_, chr) => chr.toUpperCase())
    .replace(/^[A-Z]/, (c) => c.toLowerCase())
    .replace(/[^a-zA-Z0-9]/g, "");
}

function loadEnv() {
  const envVars = { ...process.env };
  const devVarsPath = path.join(ROOT_DIR, ".dev.vars");
  if (fs.existsSync(devVarsPath)) {
    const lines = fs.readFileSync(devVarsPath, "utf8").split("\n");
    for (const line of lines) {
      const match = line.match(/^\s*([\w.-]+)\s*=\s*(.*)?\s*$/);
      if (match) {
        const key = match[1];
        let val = (match[2] || "").trim();
        if (val.startsWith('"') && val.endsWith('"')) val = val.slice(1, -1);
        if (val.startsWith("'") && val.endsWith("'")) val = val.slice(1, -1);
        if (!envVars[key]) envVars[key] = val;
      }
    }
  }
  return envVars;
}

async function fetchTableSchema(baseUrl, token, tableId) {
  const url = `${baseUrl}/api/v1/db/meta/tables/${tableId}`;
  const res = await fetch(url, {
    headers: {
      "xc-token": token,
    },
  });

  if (!res.ok) {
    throw new Error(`Failed to fetch schema from NocoDB (${res.status} ${res.statusText}): ${await res.text()}`);
  }

  return await res.json();
}

async function promptTier(rl, promptText, defaultTier = "PUBLIC") {
  const defaultIdx = TIERS.indexOf(defaultTier) + 1;
  const menu = TIERS.map((t, idx) => `[${idx + 1}] ${t}`).join(", ");
  while (true) {
    const answer = await rl.question(`${promptText}\n  Options: ${menu} (default: [${defaultIdx}] ${defaultTier}): `);
    const trimmed = answer.trim();
    if (!trimmed) return defaultTier;
    const num = parseInt(trimmed, 10);
    if (!isNaN(num) && num >= 1 && num <= TIERS.length) {
      return TIERS[num - 1];
    }
    const upper = trimmed.toUpperCase();
    if (TIERS.includes(upper)) {
      return upper;
    }
    console.log(`  Invalid selection. Please choose a number between 1 and ${TIERS.length} or type tier name.`);
  }
}

async function main() {
  const args = process.argv.slice(2);
  const isDryRun = args.includes("--dry-run");
  const isNonInteractive = args.includes("--non-interactive") || args.includes("-y") || !process.stdin.isTTY;
  const fileArgIdx = args.indexOf("--file");
  const localFilePath = fileArgIdx !== -1 ? args[fileArgIdx + 1] : null;

  console.log("=================================================");
  console.log("  PAVE Cases Field Registry - Schema Synchronizer");
  console.log("=================================================\n");

  const env = loadEnv();
  const token = env.NOCODB_API_TOKEN;
  const baseUrl = env.NOCODB_BASE_URL || DEFAULT_BASE_URL;

  let rawTable;
  if (localFilePath) {
    console.log(`Loading schema from local file: ${localFilePath}`);
    rawTable = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), localFilePath), "utf8"));
  } else {
    if (!token) {
      console.error("Error: NOCODB_API_TOKEN not found in environment or .dev.vars.");
      console.error("Please add NOCODB_API_TOKEN to .dev.vars or run with --file <schema.json>.");
      process.exit(1);
    }
    console.log(`Connecting to NocoDB (${baseUrl})...`);
    console.log(`Fetching schema for table: ${TABLE_ID}...`);
    rawTable = await fetchTableSchema(baseUrl, token, TABLE_ID);
  }

  const liveColumns = rawTable.columns || rawTable.fields || [];
  console.log(`Found ${liveColumns.length} columns in NocoDB table.`);

  // Load existing CASE_FIELDS
  const caseFieldsModule = await import(`file://${CASE_FIELDS_PATH}`);
  const existingFields = { ...caseFieldsModule.CASE_FIELDS };
  const existingById = new Map();
  for (const [key, fieldDef] of Object.entries(existingFields)) {
    existingById.set(fieldDef.id, { key, ...fieldDef });
  }

  const liveById = new Map();
  for (const col of liveColumns) {
    liveById.set(col.id, col);
  }

  // 1. Detect renames and choice updates for existing fields
  let updatedCount = 0;
  for (const [colId, existing] of existingById.entries()) {
    const live = liveById.get(colId);
    if (!live) continue;

    let modified = false;
    if (live.title && live.title !== existing.nocodbTitle) {
      console.log(`Column title changed for ID ${colId}: "${existing.nocodbTitle}" -> "${live.title}"`);
      existing.nocodbTitle = live.title;
      modified = true;
    }

    // Check select choices
    const choices = live.dtxp || live.colOptions?.options?.map((o) => o.title) || live.meta?.options?.map((o) => o.title);
    if (Array.isArray(choices) && choices.length > 0 && existing.validation?.options) {
      const oldOpts = JSON.stringify(existing.validation.options);
      const newOpts = JSON.stringify(choices);
      if (oldOpts !== newOpts) {
        console.log(`Updated options for "${existing.nocodbTitle}": ${choices.join(", ")}`);
        existing.validation.options = choices;
        modified = true;
      }
    }

    if (modified) {
      updatedCount++;
      existingFields[existing.key] = existing;
    }
  }

  // 2. Detect removed columns
  const removedFields = [];
  for (const [colId, existing] of existingById.entries()) {
    if (!liveById.has(colId)) {
      removedFields.push(existing);
    }
  }
  if (removedFields.length > 0) {
    console.log(`\nNote: ${removedFields.length} field(s) in registry are not in the live NocoDB schema:`);
    for (const r of removedFields) {
      console.log(`  - ${r.key} (${r.nocodbTitle}, ID: ${r.id})`);
    }
  }

  // 3. Detect new columns
  const includeInternal = args.includes("--all-internal");
  const newColumns = [];
  for (const col of liveColumns) {
    if (!existingById.has(col.id)) {
      const isInternalJoinOrMeta =
        col.title.startsWith("nc_") ||
        col.title.startsWith("__nc_") ||
        col.title.startsWith("_nc_") ||
        col.title.startsWith("ncRecord");
      if (!isInternalJoinOrMeta || includeInternal) {
        newColumns.push(col);
      }
    }
  }

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  try {
    if (newColumns.length === 0) {
      console.log("\nNo new columns detected in NocoDB table.");
    } else {
      console.log(`\nDetected ${newColumns.length} NEW column(s) in NocoDB table!`);
      console.log("Please specify client keys and RBAC permissions for each new column:\n");

      for (const col of newColumns) {
        console.log("-----------------------------------------------------------------");
        console.log(`Column: "${col.title}"`);
        console.log(`ID:     ${col.id}`);
        console.log(`Type:   ${col.uidt || col.dt || "SingleLineText"}`);
        console.log("-----------------------------------------------------------------");

        let suggestedKey = toCamelCase(col.title) || `field_${col.id}`;
        let suffix = 1;
        while (existingFields[suggestedKey]) {
          suggestedKey = `${toCamelCase(col.title) || "field"}_${col.id.slice(-4)}`;
          if (existingFields[suggestedKey]) {
            suggestedKey = `${toCamelCase(col.title) || "field"}_${suffix++}`;
          }
        }

        // Suggest default permissions
        let defRead = "PUBLIC";
        let defCreate = "PUBLIC";
        let defUpdate = "SUBMITTER";

        const lowerTitle = col.title.toLowerCase();
        if (
          lowerTitle.includes("internal") ||
          lowerTitle.includes("workflow") ||
          lowerTitle.includes("sign off") ||
          lowerTitle.includes("staff")
        ) {
          defRead = "STAFF";
          defCreate = "STAFF";
          defUpdate = "STAFF";
        }
        if (col.system || col.uidt === "CreatedTime" || col.uidt === "LastModifiedTime" || col.uidt === "Formula" || col.uidt === "Rollup" || col.uidt === "Lookup") {
          defCreate = "SYSTEM";
          defUpdate = "SYSTEM";
        }

        let clientKey = suggestedKey;
        let readTier = defRead;
        let createTier = defCreate;
        let updateTier = defUpdate;

        if (!isNonInteractive) {
          clientKey = (await rl.question(`Client Key (property name in JSON) [${suggestedKey}]: `)).trim() || suggestedKey;
          while (existingFields[clientKey]) {
            console.log(`Key "${clientKey}" already exists in registry!`);
            clientKey = (await rl.question("Please enter a unique client key: ")).trim();
          }

          readTier = await promptTier(rl, `Read Permission for "${clientKey}"`, defRead);
          createTier = await promptTier(rl, `Create Permission for "${clientKey}"`, defCreate);
          updateTier = await promptTier(rl, `Update Permission for "${clientKey}"`, defUpdate);
        } else {
          console.log(`[Non-interactive] Using key: "${clientKey}", Read: ${readTier}, Create: ${createTier}, Update: ${updateTier}`);
        }

        const choices = col.dtxp || col.colOptions?.options?.map((o) => o.title) || col.meta?.options?.map((o) => o.title);

        const fieldDef = {
          id: col.id,
          nocodbTitle: col.title,
          clientKey,
          type: col.uidt || "SingleLineText",
          permissions: {
            read: readTier,
            create: createTier,
            update: updateTier,
          },
        };

        const validation = {};
        if (Array.isArray(choices) && choices.length > 0) {
          validation.options = choices;
        }
        if (col.uidt === "SingleLineText") {
          validation.maxLength = col.clen ? Number(col.clen) : 255;
        } else if (col.uidt === "LongText") {
          validation.maxLength = 10000;
        } else if (col.uidt === "Email") {
          validation.isEmail = true;
          validation.maxLength = 254;
        } else if (col.uidt === "URL") {
          validation.isUrl = true;
          validation.maxLength = 500;
        }

        if (Object.keys(validation).length > 0) {
          fieldDef.validation = validation;
        }

        existingFields[clientKey] = fieldDef;
        console.log(`Added "${clientKey}" to schema registry.\n`);
      }
    }

    if (isDryRun) {
      console.log("\n[--dry-run] Dry run complete. No files were written.");
      return;
    }

    // Format new caseFields.js file
    const fileContent = generateCaseFieldsFileContent(existingFields);
    fs.writeFileSync(CASE_FIELDS_PATH, fileContent, "utf8");
    console.log(`\nSuccessfully saved updated schema to: ${path.relative(ROOT_DIR, CASE_FIELDS_PATH)}`);
  } finally {
    rl.close();
  }
}

function generateCaseFieldsFileContent(fieldsObj) {
  const jsonStr = JSON.stringify(fieldsObj, null, 2)
    .replace(/"read":\s*"([A-Z_]+)"/g, 'read: PERMISSION_TIERS.$1')
    .replace(/"create":\s*"([A-Z_]+)"/g, 'create: PERMISSION_TIERS.$1')
    .replace(/"update":\s*"([A-Z_]+)"/g, 'update: PERMISSION_TIERS.$1')
    .replace(/"([a-zA-Z0-9_]+)":/g, "$1:");

  return `/**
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

export const CASE_FIELDS = ${jsonStr};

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
`;
}

main().catch((err) => {
  console.error("\nExecution failed:", err.message);
  process.exit(1);
});
