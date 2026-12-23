#!/usr/bin/env node
/**
 * FTS5-Safe Cloudflare D1 SQL Backup Exporter
 *
 * Cloudflare's `wrangler d1 export` fails on databases containing virtual tables
 * (such as `cases_fts` using FTS5):
 *   "D1 Export error: cannot export databases with Virtual Tables (fts5)"
 *
 * Passing `--compatibility sqlite3_cli_only` creates dumps that Cloudflare warns
 * cannot be re-imported back into D1. Instead, this script:
 *   1. Introspects `sqlite_master` via `wrangler d1 execute --json`.
 *   2. Exports all real relational tables (plus `sqlite_sequence` if present),
 *      excluding virtual tables and their shadow tables (`<vt>_*`), using
 *      native D1-compatible `wrangler d1 export -y --table ...`.
 *   3. Appends indexes, virtual tables (FTS5), triggers, and FTS5 `rebuild`
 *      statements so the resulting `.sql` dump is 100% restorable into both
 *      Cloudflare D1 and plain `sqlite3`.
 *
 * Usage:
 *   node scripts/export-d1-backup.js --output <path.sql> [--local | --remote] [--env <staging|production>] [--db-name <name>]
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

function printUsageAndExit(message) {
  if (message) {
    console.error(`Error: ${message}\n`);
  }
  console.error(
    "Usage: node scripts/export-d1-backup.js --output <path.sql> [--local | --remote] [--env <staging|production>] [--db-name <name>]"
  );
  process.exit(1);
}

function parseArgs(argv) {
  let outputPath = "";
  let isRemote = false;
  let isLocal = false;
  let envName = "";
  let dbName = "";

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--output" || arg === "-o") {
      outputPath = argv[++i] || "";
    } else if (arg.startsWith("--output=")) {
      outputPath = arg.slice("--output=".length);
    } else if (arg === "--remote") {
      isRemote = true;
    } else if (arg === "--local") {
      isLocal = true;
    } else if (arg === "--env" || arg === "-e") {
      envName = argv[++i] || "";
    } else if (arg.startsWith("--env=")) {
      envName = arg.slice("--env=".length);
    } else if (arg === "--db-name") {
      dbName = argv[++i] || "";
    } else if (arg.startsWith("--db-name=")) {
      dbName = arg.slice("--db-name=".length);
    } else if (arg === "--help" || arg === "-h") {
      printUsageAndExit();
    } else {
      printUsageAndExit(`Unknown option: ${arg}`);
    }
  }

  if (!outputPath) {
    printUsageAndExit("--output <path.sql> is required.");
  }
  if (isRemote && isLocal) {
    printUsageAndExit("Specify only one of --local or --remote.");
  }
  if (!dbName) {
    dbName = envName === "staging" ? "pave-casebook-db-dev" : "pave-casebook-db";
  }

  return {
    outputPath: path.resolve(outputPath),
    isRemote,
    envName,
    dbName,
  };
}

function resolveWrangler() {
  const localBin = path.join(
    REPO_ROOT,
    "node_modules",
    ".bin",
    process.platform === "win32" ? "wrangler.cmd" : "wrangler"
  );
  if (fs.existsSync(localBin)) {
    return { bin: localBin, prefixArgs: [] };
  }
  return { bin: process.platform === "win32" ? "npx.cmd" : "npx", prefixArgs: ["wrangler"] };
}

function ensureTrailingSemicolon(sql) {
  const trimmed = String(sql || "").trim();
  return trimmed.endsWith(";") ? trimmed : `${trimmed};`;
}

function makeIdempotent(sql, kind) {
  const trimmed = ensureTrailingSemicolon(sql);
  if (kind === "index") {
    return trimmed
      .replace(/^CREATE\s+UNIQUE\s+INDEX\s+(?!IF\s+NOT\s+EXISTS\b)/i, "CREATE UNIQUE INDEX IF NOT EXISTS ")
      .replace(/^CREATE\s+INDEX\s+(?!IF\s+NOT\s+EXISTS\b)/i, "CREATE INDEX IF NOT EXISTS ");
  }
  if (kind === "virtual_table") {
    return trimmed.replace(
      /^CREATE\s+VIRTUAL\s+TABLE\s+(?!IF\s+NOT\s+EXISTS\b)/i,
      "CREATE VIRTUAL TABLE IF NOT EXISTS "
    );
  }
  if (kind === "trigger") {
    return trimmed.replace(
      /^CREATE\s+TRIGGER\s+(?!IF\s+NOT\s+EXISTS\b)/i,
      "CREATE TRIGGER IF NOT EXISTS "
    );
  }
  return trimmed;
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function extractJsonArray(stdout) {
  const firstBracket = stdout.indexOf("[");
  const lastBracket = stdout.lastIndexOf("]");
  if (firstBracket === -1 || lastBracket === -1 || lastBracket <= firstBracket) {
    throw new Error(`Could not locate JSON array in wrangler output:\n${stdout.slice(0, 500)}`);
  }
  return JSON.parse(stdout.slice(firstBracket, lastBracket + 1));
}

function main() {
  const { outputPath, isRemote, envName, dbName } = parseArgs(process.argv.slice(2));
  const { bin, prefixArgs } = resolveWrangler();
  const modeFlag = isRemote ? "--remote" : "--local";
  const envArgs = envName ? ["--env", envName] : [];

  console.log(`==> Introspecting schema for '${dbName}' (${isRemote ? "remote" : "local"}${envName ? `, env=${envName}` : ""})...`);

  const introspectArgs = [
    ...prefixArgs,
    "d1",
    "execute",
    dbName,
    modeFlag,
    ...envArgs,
    "--json",
    "--command",
    "SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY rowid;",
  ];

  const rawJson = execFileSync(bin, introspectArgs, {
    cwd: REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
  });

  const parsed = extractJsonArray(rawJson);
  const rows = parsed?.[0]?.results || [];
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error(`No schema objects returned from sqlite_master for '${dbName}'.`);
  }

  const virtualTables = rows.filter(
    (r) =>
      r.type === "table" &&
      typeof r.sql === "string" &&
      /^CREATE\s+VIRTUAL\s+TABLE\b/i.test(r.sql.trim())
  );
  const virtualPrefixes = virtualTables.map((vt) => `${vt.name}_`);

  const exportTables = [];
  let hasSqliteSequence = false;

  for (const r of rows) {
    if (r.type !== "table" || typeof r.name !== "string") continue;
    if (r.name === "sqlite_sequence") {
      hasSqliteSequence = true;
      continue;
    }
    if (r.name.startsWith("sqlite_") || r.name.startsWith("_cf_")) continue;
    if (typeof r.sql === "string" && /^CREATE\s+VIRTUAL\s+TABLE\b/i.test(r.sql.trim())) continue;
    if (virtualPrefixes.some((prefix) => r.name.startsWith(prefix))) continue;
    exportTables.push(r.name);
  }

  if (exportTables.length === 0) {
    throw new Error(`No exportable non-virtual tables found in '${dbName}'.`);
  }

  const exportTableSet = new Set(exportTables);
  if (hasSqliteSequence) {
    exportTables.push("sqlite_sequence");
  }

  const indexes = rows.filter(
    (r) => r.type === "index" && r.sql && exportTableSet.has(r.tbl_name)
  );
  const triggers = rows.filter((r) => r.type === "trigger" && r.sql);

  console.log(
    `    Found ${exportTables.length} tables (${hasSqliteSequence ? "including sqlite_sequence" : "no sqlite_sequence"}), ` +
      `${indexes.length} indexes, ${virtualTables.length} virtual table(s), ${triggers.length} trigger(s).`
  );

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });

  console.log(`==> Exporting tables via wrangler d1 export -> ${outputPath}`);
  const exportArgs = [
    ...prefixArgs,
    "d1",
    "export",
    dbName,
    modeFlag,
    ...envArgs,
    "-y",
    "--output",
    outputPath,
    ...exportTables.flatMap((t) => ["--table", t]),
  ];

  execFileSync(bin, exportArgs, {
    cwd: REPO_ROOT,
    stdio: "inherit",
  });

  // Append indexes, virtual tables (FTS5), triggers, and FTS5 rebuild statements
  const footerLines = [
    "",
    "-- ---------------------------------------------------------------------------",
    "-- Post-export schema objects appended by scripts/export-d1-backup.js",
    "-- (Excluded from wrangler d1 export --table to preserve native D1 format)",
    "-- ---------------------------------------------------------------------------",
    "",
  ];

  if (indexes.length > 0) {
    footerLines.push("-- Indexes");
    for (const idx of indexes) {
      footerLines.push(makeIdempotent(idx.sql, "index"));
    }
    footerLines.push("");
  }

  if (virtualTables.length > 0) {
    footerLines.push("-- Virtual tables");
    for (const vt of virtualTables) {
      footerLines.push(makeIdempotent(vt.sql, "virtual_table"));
    }
    footerLines.push("");
  }

  if (triggers.length > 0) {
    footerLines.push("-- Triggers");
    for (const trg of triggers) {
      footerLines.push(makeIdempotent(trg.sql, "trigger"));
    }
    footerLines.push("");
  }

  const fts5Tables = virtualTables.filter((vt) => /\bUSING\s+fts5\b/i.test(vt.sql));
  if (fts5Tables.length > 0) {
    footerLines.push("-- Rebuild FTS5 search indexes from table data");
    for (const vt of fts5Tables) {
      const safeName = vt.name.replace(/"/g, '""');
      footerLines.push(`INSERT INTO "${safeName}"("${safeName}") VALUES('rebuild');`);
    }
    footerLines.push("");
  }

  fs.appendFileSync(outputPath, footerLines.join("\n"), "utf8");

  const stats = fs.statSync(outputPath);
  console.log(
    `==> Backup export complete: ${outputPath} (${formatBytes(stats.size)})` +
      ` | tables=${exportTables.length}, indexes=${indexes.length}, virtual_tables=${virtualTables.length}, triggers=${triggers.length}`
  );
}

main();
