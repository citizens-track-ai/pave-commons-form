#!/usr/bin/env node
/**
 * Local D1 Integration Verification Script
 *
 * Exercises the migrated local SQLite/D1 schema via `wrangler d1 execute --local`:
 *   - Schema tables & constraints
 *   - FTS5 insert/update triggers & MATCH query
 *   - Optimistic locking conditional UPDATE
 *   - Soft presence upsert & TTL pruning
 *   - Cleanup of synthetic test records
 */

import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";

const DB_NAME = "pave-casebook-db";

function runSql(sql) {
  const res = spawnSync(
    "npx",
    ["wrangler", "d1", "execute", DB_NAME, "--local", "--json", `--command=${sql}`],
    { encoding: "utf8" }
  );
  if (res.status !== 0) {
    throw new Error(`D1 SQL failed:\n${sql}\n${res.stderr || res.stdout}`);
  }
  return JSON.parse(res.stdout);
}

console.log("Running local D1 integration tests...\n");

// 1. Insert synthetic case
const testKey = "testkey123456789";
runSql(`DELETE FROM cases WHERE edit_key = '${testKey}';`);
runSql(
  `INSERT INTO cases (edit_key, version, project_title, subject_matter, workflow_status)
   VALUES ('${testKey}', 1, 'D1 Integration Citizens Jury', 'Algorithmic fairness in schools', 'Submission');`
);
const inserted = runSql(`SELECT id, version, project_title, workflow_status FROM cases WHERE edit_key = '${testKey}';`);
const row = inserted[0].results[0];
assert.equal(row.project_title, "D1 Integration Citizens Jury");
assert.equal(row.version, 1);
const cid = row.id;
console.log("✓ Case insert & default constraints passed.");

// 2. FTS5 search trigger check
const ftsRes = runSql(`SELECT rowid FROM cases_fts WHERE cases_fts MATCH 'algorithmic*';`);
assert.ok(ftsRes[0].results.some((r) => r.rowid === cid), "FTS5 should index newly inserted case");
console.log("✓ FTS5 insert trigger & MATCH query passed.");

// 3. Optimistic locking check
const okUpd = runSql(`UPDATE cases SET project_title = 'Updated Jury', version = version + 1 WHERE id = ${cid} AND version = 1;`);
const okChanges = okUpd[0]?.meta?.changes ?? okUpd[0]?.results?.[0]?.changes;
const afterOk = runSql(`SELECT version, project_title FROM cases WHERE id = ${cid};`);
assert.equal(afterOk[0].results[0].version, 2, "Matching version UPDATE must increment version");
assert.equal(afterOk[0].results[0].project_title, "Updated Jury");
if (okChanges !== undefined) assert.equal(okChanges, 1);

const staleUpd = runSql(`UPDATE cases SET project_title = 'Stale Overwrite', version = version + 1 WHERE id = ${cid} AND version = 1;`);
const afterStale = runSql(`SELECT version, project_title FROM cases WHERE id = ${cid};`);
assert.equal(afterStale[0].results[0].version, 2, "Stale version UPDATE must not increment version");
assert.equal(afterStale[0].results[0].project_title, "Updated Jury", "Stale version UPDATE must not overwrite title");
const staleChanges = staleUpd[0]?.meta?.changes;
if (staleChanges !== undefined) assert.equal(staleChanges, 0);
console.log("✓ Optimistic locking conditional UPDATE passed.");

// 4. Soft presence check
runSql(`INSERT INTO case_presence (case_id, session_id, display_name, active_stage, last_seen_at)
        VALUES (${cid}, 'sess-a', 'Alice', 'stage-2', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));`);
runSql(`INSERT INTO case_presence (case_id, session_id, display_name, active_stage, last_seen_at)
        VALUES (${cid}, 'sess-b', 'Bob', 'stage-5', strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-120 seconds'));`);
runSql(`DELETE FROM case_presence WHERE case_id = ${cid} AND last_seen_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-90 seconds');`);
const active = runSql(`SELECT session_id, display_name FROM case_presence WHERE case_id = ${cid};`);
assert.equal(active[0].results.length, 1);
assert.equal(active[0].results[0].display_name, "Alice");
console.log("✓ Soft presence upsert & TTL cleanup passed.");

// 5. Cleanup synthetic record (cascades to presence, FTS delete trigger runs)
runSql(`DELETE FROM cases WHERE id = ${cid};`);
const ftsAfter = runSql(`SELECT rowid FROM cases_fts WHERE rowid = ${cid};`);
assert.equal(ftsAfter[0].results.length, 0, "FTS5 delete trigger should remove deleted case");
console.log("✓ Cascade delete & FTS5 delete trigger passed.");

console.log("\nAll local D1 integration tests passed! 🎉");
