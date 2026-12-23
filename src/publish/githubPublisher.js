/**
 * GitHub API Publisher Client for `citizens-track-ai/pave` (Issue #4)
 *
 * Uses a fine-grained PAT (`GITHUB_PAVE_PUBLISH_TOKEN`) scoped solely to
 * `contents: write` + `actions: write` on `citizens-track-ai/pave`.
 *
 * Read-only status checks work without a token (or fall back automatically if
 * the token expires/is revoked with HTTP 401) because `citizens-track-ai/pave`
 * is public. GitHub's `github-authentication-token-expiration` response header
 * is parsed to surface advance expiry warnings inside the Admin UI.
 */

const MANIFEST_PATH = "_data/publish_manifest.json";
const STAGING_WORKFLOW_FILE = "deploy-staging.yml";
const DEFAULT_EXPIRY_WARNING_DAYS = 14;

export function getPublishConfig(env) {
  const token = String(env?.GITHUB_PAVE_PUBLISH_TOKEN || "").trim();
  const fallbackExpiresAt = String(env?.GITHUB_PAVE_PUBLISH_TOKEN_EXPIRES_AT || "").trim() || null;
  const repo = String(env?.PAVE_SITE_REPO || "citizens-track-ai/pave").trim();
  const stagingBranch = String(env?.PAVE_SITE_STAGING_BRANCH || "staging").trim();
  const liveBranch = String(env?.PAVE_SITE_LIVE_BRANCH || "main").trim();
  const stagingSiteUrl = String(env?.PAVE_SITE_STAGING_URL || "https://staging.pavecasebook.org")
    .trim()
    .replace(/\/+$/, "");
  const liveSiteUrl = String(env?.PAVE_SITE_LIVE_URL || "https://www.pavecasebook.org")
    .trim()
    .replace(/\/+$/, "");
  const cdnOrigin = String(env?.PUBLIC_CDN_ORIGIN || "https://cdn.pavecasebook.org")
    .trim()
    .replace(/\/+$/, "");

  return {
    token,
    configured: Boolean(token),
    fallbackExpiresAt,
    repo,
    stagingBranch,
    liveBranch,
    stagingSiteUrl,
    liveSiteUrl,
    cdnOrigin,
  };
}

export function parseGitHubTokenExpiration(headerValue, nowMs = Date.now()) {
  const raw = String(headerValue || "").trim();
  if (!raw) return null;

  let normalized = raw;
  // "2026-03-15 12:00:00 UTC" -> "2026-03-15T12:00:00Z"
  const utcMatch = raw.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})\s*UTC$/i);
  if (utcMatch) {
    normalized = `${utcMatch[1]}T${utcMatch[2]}Z`;
  } else {
    // "2026-03-15 12:00:00 +0000" -> "2026-03-15T12:00:00+00:00"
    const tzMatch = raw.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})\s*([+-]\d{2}):?(\d{2})$/);
    if (tzMatch) {
      normalized = `${tzMatch[1]}T${tzMatch[2]}${tzMatch[3]}:${tzMatch[4]}`;
    } else if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
      normalized = `${raw}T23:59:59Z`;
    }
  }

  const ms = Date.parse(normalized);
  if (!Number.isFinite(ms)) return null;

  const expiresAt = new Date(ms).toISOString();
  return {
    expiresAt,
    dateStr: expiresAt.slice(0, 10),
    daysRemaining: Math.ceil((ms - nowMs) / 86400000),
  };
}

export function evaluateTokenStatus({
  configured,
  expired = false,
  expiresAtHeader = null,
  fallbackExpiresAt = null,
  warningDays = DEFAULT_EXPIRY_WARNING_DAYS,
  nowMs = Date.now(),
}) {
  if (!configured) {
    return {
      state: "unconfigured",
      canWrite: false,
      expiresAt: null,
      dateStr: null,
      daysRemaining: null,
      warning:
        "Read-only mode: GITHUB_PAVE_PUBLISH_TOKEN is not set. Add a fine-grained GitHub PAT for citizens-track-ai/pave (contents:write + actions:write) to enable publishing and staging rebuilds.",
    };
  }

  const expiredWarning =
    "GitHub publish token has expired or was revoked (HTTP 401). Generate a new fine-grained PAT for citizens-track-ai/pave (contents:write + actions:write) and update GITHUB_PAVE_PUBLISH_TOKEN (npx wrangler secret put GITHUB_PAVE_PUBLISH_TOKEN).";

  if (expired) {
    return {
      state: "expired",
      canWrite: false,
      expiresAt: null,
      dateStr: null,
      daysRemaining: 0,
      warning: expiredWarning,
    };
  }

  const parsed = parseGitHubTokenExpiration(expiresAtHeader || fallbackExpiresAt, nowMs);
  if (parsed && parsed.daysRemaining <= 0) {
    return {
      state: "expired",
      canWrite: false,
      expiresAt: parsed.expiresAt,
      dateStr: parsed.dateStr,
      daysRemaining: parsed.daysRemaining,
      warning: expiredWarning,
    };
  }

  if (parsed && parsed.daysRemaining <= warningDays) {
    const dayLabel = parsed.daysRemaining === 1 ? "day" : "days";
    return {
      state: "expiring_soon",
      canWrite: true,
      expiresAt: parsed.expiresAt,
      dateStr: parsed.dateStr,
      daysRemaining: parsed.daysRemaining,
      warning: `GitHub publish token expires in ${parsed.daysRemaining} ${dayLabel} (${parsed.dateStr}). Rotate GITHUB_PAVE_PUBLISH_TOKEN before expiry.`,
    };
  }

  return {
    state: "valid",
    canWrite: true,
    expiresAt: parsed?.expiresAt || null,
    dateStr: parsed?.dateStr || null,
    daysRemaining: parsed?.daysRemaining ?? null,
    warning: null,
  };
}

export function formatGitHubWriteError(res, bodyText, actionLabel = "complete GitHub request") {
  const statusCode = Number(res?.status || 500);
  if (statusCode === 401) {
    return {
      status: 401,
      tokenExpired: true,
      error:
        "GitHub publish token has expired or is invalid (HTTP 401). Generate a new fine-grained PAT for citizens-track-ai/pave (contents:write + actions:write) and update GITHUB_PAVE_PUBLISH_TOKEN.",
    };
  }
  if (statusCode === 403) {
    const remaining = res?.headers?.get?.("x-ratelimit-remaining");
    if (remaining === "0") {
      return {
        status: 429,
        error: "GitHub API rate limit exceeded. Wait for reset or check GITHUB_PAVE_PUBLISH_TOKEN.",
      };
    }
    return {
      status: 403,
      error: `GitHub token lacks required permissions to ${actionLabel} (HTTP 403). Ensure the fine-grained PAT grants Contents (Read & write) and Actions (Read & write) on citizens-track-ai/pave.`,
    };
  }
  if (statusCode === 422) {
    return {
      status: 409,
      error: `Target branch updated concurrently while ${actionLabel}. Please retry.`,
    };
  }
  return {
    status: statusCode >= 500 ? 502 : statusCode,
    error: `GitHub API error while ${actionLabel} (${statusCode}): ${String(bodyText || "").slice(0, 200)}`,
  };
}

function githubHeaders(token) {
  const headers = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "PAVE-Casebook-Worker/1.0",
    "Content-Type": "application/json",
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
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
  return await fetch(url, {
    ...options,
    headers: {
      ...githubHeaders(token),
      ...(options.headers || {}),
    },
  });
}

async function parseManifestResponse(res, branch) {
  if (res.status === 404) {
    return { manifest: { schemaVersion: 1, cases: {} }, exists: false };
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    return {
      ...formatGitHubWriteError(res, text, `read ${branch} manifest`),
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

export async function readBranchManifest(env, branch, { allowPublicFallback = false } = {}) {
  const cfg = getPublishConfig(env);
  if (!cfg.configured && !allowPublicFallback) {
    return {
      error: "GitHub publishing is not configured (missing GITHUB_PAVE_PUBLISH_TOKEN).",
      status: 503,
      manifest: { schemaVersion: 1, cases: {} },
    };
  }

  const url = `https://api.github.com/repos/${cfg.repo}/contents/${MANIFEST_PATH}?ref=${encodeURIComponent(branch)}`;
  const res = await githubFetch(url, cfg.configured ? cfg.token : "", { method: "GET" });
  const tokenExpiresAtHeader = cfg.configured
    ? res.headers.get("github-authentication-token-expiration")
    : null;

  if (cfg.configured && res.status === 401 && allowPublicFallback) {
    const publicRes = await githubFetch(url, "", { method: "GET" });
    const parsedPublic = await parseManifestResponse(publicRes, branch);
    return { ...parsedPublic, tokenExpired: true, tokenExpiresAtHeader: null };
  }

  const parsed = await parseManifestResponse(res, branch);
  return {
    ...parsed,
    tokenExpired: Boolean(cfg.configured && res.status === 401),
    tokenExpiresAtHeader,
  };
}

function extractWorkflowRun(data) {
  const run = Array.isArray(data?.workflow_runs) ? data.workflow_runs[0] : null;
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

export async function getLatestStagingBuild(env) {
  const cfg = getPublishConfig(env);
  const url = `https://api.github.com/repos/${cfg.repo}/actions/workflows/${STAGING_WORKFLOW_FILE}/runs?branch=${encodeURIComponent(cfg.stagingBranch)}&per_page=1`;
  const res = await githubFetch(url, cfg.configured ? cfg.token : "", { method: "GET" });
  const tokenExpiresAtHeader = cfg.configured
    ? res.headers.get("github-authentication-token-expiration")
    : null;

  if (cfg.configured && res.status === 401) {
    const publicRes = await githubFetch(url, "", { method: "GET" });
    const publicData = publicRes.ok ? await publicRes.json().catch(() => ({})) : {};
    return {
      run: extractWorkflowRun(publicData),
      tokenExpired: true,
      tokenExpiresAtHeader: null,
    };
  }

  if (!res.ok) {
    return { run: null, tokenExpired: false, tokenExpiresAtHeader };
  }

  const data = await res.json().catch(() => ({}));
  return {
    run: extractWorkflowRun(data),
    tokenExpired: false,
    tokenExpiresAtHeader,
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
    return formatGitHubWriteError(refRes, t, `read branch ${branch}`);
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
    return formatGitHubWriteError(commitRes, t, `read commit on ${branch}`);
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
    return formatGitHubWriteError(treeRes, t, `create git tree on ${branch}`);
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
    return formatGitHubWriteError(newCommitRes, t, `create git commit on ${branch}`);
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
    return formatGitHubWriteError(patchRefRes, t, `update branch ${branch}`);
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
    return formatGitHubWriteError(res, t, "trigger staging rebuild");
  }

  return {
    success: true,
    triggeredAt: new Date().toISOString(),
    actionsUrl: `https://github.com/${cfg.repo}/actions/workflows/${STAGING_WORKFLOW_FILE}`,
  };
}
