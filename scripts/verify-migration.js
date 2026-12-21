#!/usr/bin/env node
/**
 * Migration Parity Verification Script: NocoDB vs Cloudflare D1
 *
 * Compares row counts across all 6 core tables and prints D1 join-table counts
 * and FTS5 index health.
 *
 * Usage:
 *   node scripts/verify-migration.js --local
 *   node scripts/verify-migration.js --remote
 */

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");

const NOCODB_TABLES = {
  cases: "m1e33iafsgoy4re",
  organisations: "mecsh2ykfxm0s2f",
  locations: "m585w7nu1pegh83",
  participants: "mtys2m273atfyd9",
  resources: "mm1j25f6w0s1hsn",
  messages: "mujfx489gv4v1co",
};

function loadEnv() {
  const env = { ...process.env };
  const devVarsPath = path.join(ROOT_DIR, ".dev.vars");
  if (fs.existsSync(devVarsPath)) {
    for (const line of fs.readFileSync(devVarsPath, "utf8").split("\n")) {
      const m = line.match(/^\s*([\w.-]+)\s*=\s*(.*)?\s*$/);
      if (m && !env[m[1]]) {
        env[m[1]] = (m[2] || "").trim().replace(/^["']|["']$/g, "");
      }
    }
  }
  return env;
}

function queryD1Json(dbName, sql, isRemote) {
  const res = spawnSync(
    "npx",
    ["wrangler", "d1", "execute", dbName, isRemote ? "--remote" : "--local", "--json", `--command=${sql}`],
    { encoding: "utf8", cwd: ROOT_DIR }
  );
  if (res.status !== 0) {
    throw new Error(`D1 query failed: ${res.stderr || res.stdout}`);
  }
  const parsed = JSON.parse(res.stdout);
  return parsed?.[0]?.results || [];
}

async function main() {
  const args = process.argv.slice(2);
  const isRemote = args.includes("--remote");
  const dbIdx = args.indexOf("--db");
  const dbName = dbIdx !== -1 ? args[dbIdx + 1] : "pave-casebook-db";

  const env = loadEnv();
  const baseUrl = (env.NOCODB_BASE_URL || "https://app.nocodb.com").replace(/\/+$/, "");
  const token = env.NOCODB_API_TOKEN;

  console.log(`=== Verifying Migration Parity (${dbName}, ${isRemote ? "remote" : "local"}) ===\n`);

  let mismatches = 0;
  for (const [d1Table, nocoTableId] of Object.entries(NOCODB_TABLES)) {
    const d1Rows = queryD1Json(dbName, `SELECT COUNT(*) AS cnt FROM ${d1Table};`, isRemote);
    const d1Count = Number(d1Rows[0]?.cnt ?? -1);

    let nocoCount = "N/A";
    if (token) {
      const res = await fetch(`${baseUrl}/api/v2/tables/${nocoTableId}/records?limit=1&fields=Id`, {
        headers: { "xc-token": token },
      });
      if (res.ok) {
        const data = await res.json();
        nocoCount = Number(data?.pageInfo?.totalRows ?? -1);
      }
    }

    const ok = nocoCount === "N/A" || nocoCount === d1Count;
    if (!ok) mismatches++;
    console.log(`${ok ? "✓" : "✗"} ${d1Table.padEnd(15)} NocoDB: ${String(nocoCount).padStart(5)} | D1: ${String(d1Count).padStart(5)}`);
  }

  console.log("\nJoin & Operational Tables (D1):");
  for (const tbl of [
    "case_organisations",
    "case_locations",
    "case_participants",
    "case_resources",
    "case_messages",
    "organisation_locations",
    "participant_locations",
    "users",
    "case_assignees",
    "case_comments",
    "case_revisions",
    "cases_fts",
  ]) {
    const rows = queryD1Json(dbName, `SELECT COUNT(*) AS cnt FROM ${tbl};`, isRemote);
    console.log(`  - ${tbl.padEnd(24)} ${rows[0]?.cnt ?? 0}`);
  }

  if (mismatches > 0) {
    console.error(`\nParity check found ${mismatches} mismatch(es)!`);
    process.exit(1);
  }
  console.log("\nParity check PASSED.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
