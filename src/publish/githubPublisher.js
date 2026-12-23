/**
 * GitHub API Publisher Client for `citizens-track-ai/pave` (Issue #4)
 *
 * Uses a fine-grained PAT (`GITHUB_PAVE_PUBLISH_TOKEN`) scoped solely to
 * `contents: write` + `actions: write` on `citizens-track-ai/pave`.
 */

const MANIFEST_PATH = "_data/publish_manifest.json";
const STAGING_WORKFLOW_FILE = "deploy-staging.yml";

export function getPublishConfig(env) {
  const token = String(env?.GITHUB_PAVE_PUBLISH_TOKEN || "").trim();
  const repo = String(env?.PAVE_SITE_REPO || "citizens-track-ai/pave").trim();
  const stagingBranch = String(env?.PAVE_SITE_STAGING_BRANCH || "staging").trim();
  const liveBranch = String(env?.PAVE_SITE_LIVE_BRANCH || "main").trim();
  const liveSiteUrl = String(env?.PAVE_SITE_LIVE_URL || "https://www.pavecasebook.org")
    .trim()
    .replace(/\/+$/, "");
  const cdnOrigin = String(env?.PUBLIC_CDN_ORIGIN || "https://cdn.pavecasebook.org")
    .trim()
    .replace(/\/+$/, "");

  return {
    token,
    configured: Boolean(token),
    repo,
    stagingBranch,
    liveBranch,
    liveSiteUrl,
    cdnOrigin,
  };
}

function githubHeaders(token) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "PAVE-Casebook-Worker/1.0",
    "Content-Type": "application/json",
  };
}

function decodeBase64Utf8(b64) {
  const clean = String(b64 || "").replace(/\s+/g, "");
  const binStr = atob(clean);
  const bytes = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i++) {
    bytes[i] = binStr.charCodeAt(i);
  }
  return new TextDecoder("utf-8").decode(bytes);
}

async function githubFetch(url, token, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: {
      ...githubHeaders(token),
      ...(options.headers || {}),
    },
  });
  return res;
}

export async function readBranchManifest(env, branch) {
  const cfg = getPublishConfig(env);
  if (!cfg.configured) {
    return {
      error: "GitHub publishing is not configured (missing GITHUB_PAVE_PUBLISH_TOKEN).",
      status: 503,
      manifest: { schemaVersion: 1, cases: {} },
    };
  }

  const url = `https://api.github.com/repos/${cfg.repo}/contents/${MANIFEST_PATH}?ref=${encodeURIComponent(branch)}`;
  const res = await githubFetch(url, cfg.token, { method: "GET" });

  if (res.status === 404) {
    return { manifest: { schemaVersion: 1, cases: {} }, exists: false };
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    return {
      error: `GitHub API error reading ${branch} manifest (${res.status}): ${text.slice(0, 200)}`,
      status: res.status >= 500 ? 502 : res.status,
      manifest: { schemaVersion: 1, cases: {} },
    };
  }

  const data = await res.json();
  let parsed = { schemaVersion: 1, cases: {} };
  try {
    const decoded = decodeBase64Utf8(data.content || "");
    const obj = JSON.parse(decoded);
    if (obj && typeof obj === "object") {
      parsed = {
        schemaVersion: obj.schemaVersion || 1,
        updatedAt: obj.updatedAt || null,
        cases: obj.cases && typeof obj.cases === "object" ? obj.cases : {},
      };
    }
  } catch (err) {
    return {
      error: `Invalid JSON in ${branch}:${MANIFEST_PATH}: ${err.message}`,
      status: 502,
      manifest: { schemaVersion: 1, cases: {} },
    };
  }

  return { manifest: parsed, exists: true, sha: data.sha || null };
}

export async function getLatestStagingBuild(env) {
  const cfg = getPublishConfig(env);
  if (!cfg.configured) return null;

  const url = `https://api.github.com/repos/${cfg.repo}/actions/workflows/${STAGING_WORKFLOW_FILE}/runs?branch=${encodeURIComponent(cfg.stagingBranch)}&per_page=1`;
  const res = await githubFetch(url, cfg.token, { method: "GET" });
  if (!res.ok) return null;

  const data = await res.json().catch(() => ({}));
  const run = Array.isArray(data.workflow_runs) ? data.workflow_runs[0] : null;
  if (!run) return null;

  return {
    id: run.id,
    status: run.status,
    conclusion: run.conclusion,
    createdAt: run.created_at,
    updatedAt: run.updated_at,
    htmlUrl: run.html_url,
  };
}

export async function commitFilesToBranch(env, { branch, files = [], deletions = [], commitMessage }) {
  const cfg = getPublishConfig(env);
  if (!cfg.configured) {
    return {
      error: "GitHub publishing is not configured (missing GITHUB_PAVE_PUBLISH_TOKEN).",
      status: 503,
    };
  }

  const base = `https://api.github.com/repos/${cfg.repo}`;

  // 1. Get branch ref
  const refRes = await githubFetch(`${base}/git/ref/heads/${encodeURIComponent(branch)}`, cfg.token, { method: "GET" });
  if (!refRes.ok) {
    const t = await refRes.text().catch(() => "");
    return { error: `Failed to read ref heads/${branch} (${refRes.status}): ${t.slice(0, 200)}`, status: 502 };
  }
  const refData = await refRes.json();
  const headCommitSha = refData?.object?.sha;
  if (!headCommitSha) {
    return { error: `Missing commit SHA for heads/${branch}.`, status: 502 };
  }

  // 2. Get base commit tree SHA
  const commitRes = await githubFetch(`${base}/git/commits/${headCommitSha}`, cfg.token, { method: "GET" });
  if (!commitRes.ok) {
    const t = await commitRes.text().catch(() => "");
    return { error: `Failed to read commit ${headCommitSha} (${commitRes.status}): ${t.slice(0, 200)}`, status: 502 };
  }
  const commitData = await commitRes.json();
  const baseTreeSha = commitData?.tree?.sha;

  // 3. Create tree with inline UTF-8 file contents and null-SHA deletions
  const treeEntries = [];
  const writtenPaths = new Set();
  for (const f of files) {
    if (!f?.path) continue;
    writtenPaths.add(f.path);
    treeEntries.push({
      path: f.path,
      mode: "100644",
      type: "blob",
      content: String(f.content ?? ""),
    });
  }
  const appliedDeletions = [];
  for (const delPath of deletions) {
    if (!delPath || writtenPaths.has(delPath)) continue;
    appliedDeletions.push(delPath);
    treeEntries.push({
      path: delPath,
      mode: "100644",
      type: "blob",
      sha: null,
    });
  }

  const treeRes = await githubFetch(`${base}/git/trees`, cfg.token, {
    method: "POST",
    body: JSON.stringify({
      base_tree: baseTreeSha,
      tree: treeEntries,
    }),
  });
  if (!treeRes.ok) {
    const t = await treeRes.text().catch(() => "");
    return { error: `Failed to create git tree (${treeRes.status}): ${t.slice(0, 200)}`, status: 502 };
  }
  const treeData = await treeRes.json();

  // 4. Create commit
  const newCommitRes = await githubFetch(`${base}/git/commits`, cfg.token, {
    method: "POST",
    body: JSON.stringify({
      message: commitMessage,
      tree: treeData.sha,
      parents: [headCommitSha],
    }),
  });
  if (!newCommitRes.ok) {
    const t = await newCommitRes.text().catch(() => "");
    return { error: `Failed to create git commit (${newCommitRes.status}): ${t.slice(0, 200)}`, status: 502 };
  }
  const newCommit = await newCommitRes.json();

  // 5. Fast-forward branch ref
  const patchRefRes = await githubFetch(`${base}/git/refs/heads/${encodeURIComponent(branch)}`, cfg.token, {
    method: "PATCH",
    body: JSON.stringify({
      sha: newCommit.sha,
      force: false,
    }),
  });
  if (!patchRefRes.ok) {
    const t = await patchRefRes.text().catch(() => "");
    return {
      error: `Failed to update heads/${branch} (${patchRefRes.status}): ${t.slice(0, 200)}`,
      status: patchRefRes.status === 422 ? 409 : 502,
    };
  }

  return {
    commitSha: newCommit.sha,
    commitUrl: newCommit.html_url || `https://github.com/${cfg.repo}/commit/${newCommit.sha}`,
    filesWritten: writtenPaths.size,
    filesDeleted: appliedDeletions.length,
  };
}

export async function triggerStagingRebuild(env) {
  const cfg = getPublishConfig(env);
  if (!cfg.configured) {
    return {
      error: "GitHub publishing is not configured (missing GITHUB_PAVE_PUBLISH_TOKEN).",
      status: 503,
    };
  }

  const url = `https://api.github.com/repos/${cfg.repo}/actions/workflows/${STAGING_WORKFLOW_FILE}/dispatches`;
  const res = await githubFetch(url, cfg.token, {
    method: "POST",
    body: JSON.stringify({ ref: cfg.stagingBranch }),
  });

  if (res.status !== 204 && !res.ok) {
    const t = await res.text().catch(() => "");
    return {
      error: `Failed to trigger staging rebuild (${res.status}): ${t.slice(0, 200)}`,
      status: res.status >= 500 ? 502 : res.status,
    };
  }

  return {
    success: true,
    triggeredAt: new Date().toISOString(),
    actionsUrl: `https://github.com/${cfg.repo}/actions/workflows/${STAGING_WORKFLOW_FILE}`,
  };
}
