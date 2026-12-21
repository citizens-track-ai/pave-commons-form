/**
 * Shared validation, sanitization, and response helpers for PAVE Worker.
 */

export const MAX_PAYLOAD_BYTES = 512 * 1024; // 512 KB JSON payload limit
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB multipart ceiling
export const MAX_SINGLE_FILE_BYTES = 20 * 1024 * 1024; // 20 MB per file limit
export const MAX_PARTICIPANTS = 15;
export const MAX_RESOURCES = 20;
export const MAX_PHOTOS = 20;
export const MAX_RESOURCE_ATTACHMENTS = 10;
export const MAX_ORGS_PER_FIELD = 20;
export const MAX_LOCATIONS_PER_PARTICIPANT = 15;
export const MAX_MESSAGES = 100;

export const IGNORED_LOCATIONS = new Set([
  "global",
  "worldwide",
  "international",
  "online",
  "various",
  "remote",
  "virtual",
  "n/a",
  "none",
]);

export function sanitizeString(str, maxLength = 500) {
  if (str === null || str === undefined) return "";
  return String(str).trim().slice(0, maxLength);
}

export function sanitizeSearchQuery(q) {
  return sanitizeString(q, 100)
    .replace(/[(),~'"\\]/g, "")
    .trim();
}

export function sanitizeStringArray(arr, maxItems = 20, maxItemLength = 150) {
  if (!Array.isArray(arr)) return [];
  return arr
    .map((item) => sanitizeString(item, maxItemLength))
    .filter(Boolean)
    .slice(0, maxItems);
}

export function sanitizeAllowedOption(val, allowedOptions = []) {
  const s = sanitizeString(val, 150);
  if (!s) return null;
  const match = allowedOptions.find((opt) => opt.toLowerCase() === s.toLowerCase());
  return match || null;
}

export function clampNumber(val, min, max) {
  if (val === null || val === undefined || val === "") return null;
  const num = Number(val);
  if (isNaN(num)) return null;
  return Math.max(min, Math.min(max, num));
}

export function clampArray(arr, maxLen) {
  if (!Array.isArray(arr)) return [];
  return arr.slice(0, maxLen);
}

export function isValidEmail(email) {
  if (!email || typeof email !== "string") return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

export function isValidHttpUrl(urlStr) {
  if (!urlStr || typeof urlStr !== "string") return false;
  try {
    const u = new URL(urlStr.trim());
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

export function generateSecureKey(length = 16) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let key = "";
  for (let i = 0; i < length; i++) {
    key += alphabet[bytes[i] % alphabet.length];
  }
  return key;
}

export function getCorsHeaders(request) {
  const origin = request?.headers?.get("Origin") || "*";
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

export function jsonResponse(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...headers,
    },
  });
}

export function normalizeAttachmentsForStorage(attArr, maxItems = 20) {
  if (!Array.isArray(attArr)) return [];
  return attArr
    .slice(0, maxItems)
    .map((att) => {
      if (!att || typeof att !== "object") return null;
      const key = sanitizeString(att.key || "", 500);
      const rawUrl = sanitizeString(att.url || att.rawUrl || "", 1000);
      const finalUrl = key ? `/api/files/${key}` : rawUrl;
      if (!finalUrl) return null;
      // Only allow relative /api/files/* paths or valid http(s) URLs
      if (!finalUrl.startsWith("/api/files/") && !isValidHttpUrl(finalUrl)) {
        return null;
      }
      const item = {
        id: sanitizeString(att.id || crypto.randomUUID(), 80),
        title: sanitizeString(att.title || att.fileName || "Attachment", 255),
        mimetype: sanitizeString(att.mimetype || "application/octet-stream", 120),
        size: att.size !== undefined && !isNaN(Number(att.size)) ? Math.max(0, Math.round(Number(att.size))) : 0,
        url: finalUrl,
        thumbUrl: sanitizeString(att.thumbUrl || finalUrl, 1000),
      };
      if (key) item.key = key;
      if (att.width && !isNaN(Number(att.width))) item.width = Math.round(Number(att.width));
      if (att.height && !isNaN(Number(att.height))) item.height = Math.round(Number(att.height));
      return item;
    })
    .filter(Boolean);
}

export function parseJsonSafe(val, fallback = []) {
  if (Array.isArray(val)) return val;
  if (!val || typeof val !== "string") return fallback;
  try {
    return JSON.parse(val);
  } catch {
    return fallback;
  }
}
