/**
 * Cloudflare R2 Storage Module
 *
 * Handles:
 *   - POST /api/upload  -> streams validated multipart uploads into env.UPLOADS
 *   - GET  /api/files/* -> streams R2 objects with strict security & edge-cache headers
 */

import {
  MAX_UPLOAD_BYTES,
  MAX_SINGLE_FILE_BYTES,
  sanitizeString,
  jsonResponse,
} from "../utils/sanitize.js";

const ALLOWED_CATEGORIES = new Map([
  ["photo", "photo"],
  ["method-image", "method-image"],
  ["method", "method-image"],
  ["resource", "resource"],
  ["org-logo", "org-logo"],
  ["logo", "org-logo"],
]);

const ALLOWED_SERVE_PREFIXES = ["photo/", "method-image/", "resource/", "org-logo/"];

const ALLOWED_PHOTO_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif", ".avif"]);

const INLINE_SAFE_MIMES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "image/avif",
  "application/pdf",
]);

const BLOCKED_EXTENSIONS = new Set([
  ".exe", ".bat", ".cmd", ".sh", ".bash", ".ps1", ".msi", ".dll", ".so", ".dylib",
  ".js", ".mjs", ".cjs", ".html", ".htm", ".xhtml", ".svg", ".php", ".py", ".rb",
  ".pl", ".jar",
]);

function getFileExtension(filename) {
  if (!filename || typeof filename !== "string") return "";
  const lastDot = filename.lastIndexOf(".");
  if (lastDot < 0) return "";
  return filename.slice(lastDot).toLowerCase().trim();
}

function sanitizeFilenameForKey(filename) {
  const base = sanitizeString(filename || "upload", 120)
    .replace(/[/\\?%*:|"<>]/g, "_")
    .replace(/\s+/g, "-")
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .replace(/_{2,}/g, "_")
    .replace(/^[._-]+/, "");
  return base || "upload";
}

function isSafeR2Key(key) {
  if (!key || typeof key !== "string") return false;
  if (key.includes("..") || key.includes("\\") || key.startsWith("/")) return false;
  return ALLOWED_SERVE_PREFIXES.some((prefix) => key.startsWith(prefix));
}

export async function handleFileUpload(request, url, env, corsHeaders, staff = null) {
  if (!env?.UPLOADS) {
    return jsonResponse(
      { error: "File storage is not configured (missing UPLOADS R2 binding)." },
      500,
      corsHeaders
    );
  }

  const contentLength = request.headers.get("content-length");
  if (contentLength && parseInt(contentLength, 10) > MAX_UPLOAD_BYTES) {
    return jsonResponse(
      { error: "Upload payload too large. Maximum allowed upload size is 25 MB." },
      413,
      corsHeaders
    );
  }

  const contentType = request.headers.get("content-type") || "";
  if (!contentType.toLowerCase().includes("multipart/form-data")) {
    return jsonResponse(
      { error: "Content-Type must be multipart/form-data." },
      400,
      corsHeaders
    );
  }

  let formData;
  try {
    formData = await request.formData();
  } catch {
    return jsonResponse({ error: "Invalid multipart form data." }, 400, corsHeaders);
  }

  const rawCategory = sanitizeString(
    formData.get("category") || url.searchParams.get("category") || "resource",
    30
  ).toLowerCase();
  const category = ALLOWED_CATEGORIES.get(rawCategory) || "resource";

  // Method images and org logos are staff-only upload categories
  if ((category === "method-image" || category === "org-logo") && !staff?.isAuthenticated) {
    return jsonResponse(
      { error: "Staff authentication required to upload this asset type." },
      403,
      corsHeaders
    );
  }

  const rawFiles = [...formData.getAll("file"), ...formData.getAll("files")].filter(
    (f) => f && typeof f === "object" && typeof f.arrayBuffer === "function" && f.size > 0
  );

  if (rawFiles.length === 0) {
    return jsonResponse({ error: "No valid file provided for upload." }, 400, corsHeaders);
  }
  if (rawFiles.length > 10) {
    return jsonResponse(
      { error: "Maximum of 10 files can be uploaded at once." },
      400,
      corsHeaders
    );
  }

  const now = new Date();
  const yyyy = String(now.getUTCFullYear());
  const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
  const uploadedAttachments = [];

  for (const file of rawFiles) {
    if (file.size > MAX_SINGLE_FILE_BYTES) {
      return jsonResponse(
        { error: `File "${file.name || "unnamed"}" exceeds the 20 MB per-file size limit.` },
        413,
        corsHeaders
      );
    }

    const originalName = sanitizeString(file.name || "upload", 255).replace(
      /[/\\?%*:|"<>]/g,
      "_"
    );
    const ext = getFileExtension(originalName);
    const mime = sanitizeString(file.type || "application/octet-stream", 120).toLowerCase();

    if (BLOCKED_EXTENSIONS.has(ext)) {
      return jsonResponse(
        { error: `File type "${ext}" is not permitted for security reasons.` },
        400,
        corsHeaders
      );
    }

    if (category === "photo" || category === "method-image" || category === "org-logo") {
      const isAllowedImageMime =
        mime.startsWith("image/") && !mime.includes("svg") && !mime.includes("xml");
      const isAllowedImageExt = ALLOWED_PHOTO_EXTENSIONS.has(ext);
      if (!isAllowedImageMime && !isAllowedImageExt) {
        return jsonResponse(
          {
            error: `File "${originalName}" must be a supported image format (JPEG, PNG, WebP, GIF, or AVIF).`,
          },
          400,
          corsHeaders
        );
      }
    }

    const fileId = crypto.randomUUID();
    const safeName = sanitizeFilenameForKey(originalName);
    const key = `${category}/${yyyy}/${mm}/${fileId}-${safeName}`;

    await env.UPLOADS.put(key, file.stream(), {
      httpMetadata: {
        contentType: mime,
        cacheControl: "public, max-age=31536000, immutable",
      },
      customMetadata: {
        originalName,
        uploadedBy: staff?.user?.email || "public",
      },
    });

    const servedUrl = `/api/files/${key}`;
    uploadedAttachments.push({
      id: fileId,
      key,
      url: servedUrl,
      thumbUrl: servedUrl,
      title: originalName,
      mimetype: mime,
      size: file.size,
    });
  }

  return jsonResponse(
    {
      success: true,
      attachments: uploadedAttachments,
    },
    200,
    corsHeaders
  );
}

export async function handleServeFile(request, url, env, corsHeaders) {
  if (!env?.UPLOADS) {
    return jsonResponse({ error: "File storage unavailable." }, 500, corsHeaders);
  }

  let key = "";
  try {
    key = decodeURIComponent(url.pathname.slice("/api/files/".length));
  } catch {
    return jsonResponse({ error: "Invalid file path." }, 400, corsHeaders);
  }

  if (!isSafeR2Key(key)) {
    return jsonResponse({ error: "Invalid or forbidden file key." }, 400, corsHeaders);
  }

  const ifNoneMatch = request.headers.get("If-None-Match");
  const object = await env.UPLOADS.get(key);

  if (!object) {
    return jsonResponse({ error: "File not found." }, 404, corsHeaders);
  }

  if (ifNoneMatch && object.httpEtag && ifNoneMatch === object.httpEtag) {
    return new Response(null, {
      status: 304,
      headers: {
        ETag: object.httpEtag,
        "Cache-Control": "public, max-age=31536000, immutable",
        ...corsHeaders,
      },
    });
  }

  const contentType = (
    object.httpMetadata?.contentType || "application/octet-stream"
  ).toLowerCase();
  const originalName =
    object.customMetadata?.originalName || key.split("/").pop() || "download";
  const safeDownloadName = originalName.replace(/["\r\n]/g, "_");
  const disposition = INLINE_SAFE_MIMES.has(contentType.split(";")[0].trim())
    ? "inline"
    : "attachment";

  const headers = new Headers(corsHeaders);
  headers.set("Content-Type", contentType);
  headers.set("Content-Disposition", `${disposition}; filename="${safeDownloadName}"`);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Content-Security-Policy", "sandbox");
  headers.set("Cache-Control", "public, max-age=31536000, immutable");
  if (object.httpEtag) {
    headers.set("ETag", object.httpEtag);
  }
  if (object.size !== undefined) {
    headers.set("Content-Length", String(object.size));
  }

  return new Response(object.body, { status: 200, headers });
}
