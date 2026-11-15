/**
 * PAVE Case Book - Declarative Policy Engine & Serialization
 *
 * Implements role-based access control (RBAC), multi-tiered permissions,
 * resilient column resolution (column ID + title dual-read fallback),
 * and mutation payload preparation.
 */

import { CASE_FIELDS, PERMISSION_TIERS, findCaseField } from "./caseFields.js";

export const ROLE_HIERARCHY = {
  [PERMISSION_TIERS.PUBLIC]: 1,
  [PERMISSION_TIERS.SUBMITTER]: 2,
  [PERMISSION_TIERS.STAFF]: 3,
  [PERMISSION_TIERS.SENIOR_STAFF]: 4,
  [PERMISSION_TIERS.SYSTEM]: 99,
};

/**
 * Check whether an actor possessing actorTier has sufficient privilege for requiredTier.
 */
export function isPermitted(requiredTier, actorTier) {
  if (requiredTier === PERMISSION_TIERS.SYSTEM) {
    return actorTier === PERMISSION_TIERS.SYSTEM;
  }
  const requiredLevel = ROLE_HIERARCHY[requiredTier] || 99;
  const actorLevel = ROLE_HIERARCHY[actorTier] || 0;
  return actorLevel >= requiredLevel;
}

/**
 * Parse a comma, semicolon, or whitespace delimited string of email addresses.
 */
export function parseEmailList(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.map((e) => String(e).trim().toLowerCase()).filter(Boolean);
  }
  return String(raw)
    .split(/[,;\s]+/)
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Determine the effective role for an incoming request.
 *
 * @param {Object} options
 * @param {Object|null} options.staff - Result from verifyStaffUser
 * @param {boolean} options.isSubmitter - True if caller supplied a matching EditKey
 * @param {Object|null} options.env - Worker environment variables
 * @returns {string} One of PERMISSION_TIERS (PUBLIC, SUBMITTER, STAFF, SENIOR_STAFF)
 */
export function resolveActorRole({ staff, isSubmitter, env }) {
  if (staff && staff.isAuthenticated) {
    const rawSeniorList =
      env?.SENIOR_STAFF_EMAILS ||
      (typeof process !== "undefined" && process.env?.SENIOR_STAFF_EMAILS) ||
      "";
    const seniorEmails = parseEmailList(rawSeniorList);
    const userEmail = (staff.user?.email || "").trim().toLowerCase();

    if (userEmail && seniorEmails.includes(userEmail)) {
      return PERMISSION_TIERS.SENIOR_STAFF;
    }
    return PERMISSION_TIERS.STAFF;
  }

  if (isSubmitter) {
    return PERMISSION_TIERS.SUBMITTER;
  }

  return PERMISSION_TIERS.PUBLIC;
}

/**
 * Read a field value from a raw NocoDB record using resilient fallbacks:
 * 1. Current nocodbTitle
 * 2. Internal NocoDB column id (e.g. cth5sqxxjmdukkm)
 * 3. Canonical clientKey
 */
export function getFieldValue(record, fieldDef) {
  if (!record || !fieldDef) return undefined;
  if (fieldDef.nocodbTitle && record[fieldDef.nocodbTitle] !== undefined) {
    return record[fieldDef.nocodbTitle];
  }
  if (fieldDef.id && record[fieldDef.id] !== undefined) {
    return record[fieldDef.id];
  }
  if (fieldDef.clientKey && record[fieldDef.clientKey] !== undefined) {
    return record[fieldDef.clientKey];
  }
  return undefined;
}

export function canReadField(fieldDef, actorTier) {
  if (!fieldDef || !fieldDef.permissions) return false;
  return isPermitted(fieldDef.permissions.read, actorTier);
}

export function canCreateField(fieldDef, actorTier) {
  if (!fieldDef || !fieldDef.permissions) return false;
  return isPermitted(fieldDef.permissions.create, actorTier);
}

export function canUpdateField(fieldDef, actorTier) {
  if (!fieldDef || !fieldDef.permissions) return false;
  return isPermitted(fieldDef.permissions.update, actorTier);
}

/**
 * Normalize an input into an array of strings.
 */
export function ensureArray(val) {
  if (!val) return [];
  if (Array.isArray(val)) {
    return val.map((v) => (typeof v === "string" ? v.trim() : String(v))).filter(Boolean);
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return parsed.map((v) => String(v).trim()).filter(Boolean);
      } catch (_) {}
    }
    return trimmed.split(",").map((s) => s.trim()).filter(Boolean);
  }
  return [];
}

/**
 * Serialize a raw NocoDB case record into a client-safe JSON object,
 * filtering out any fields the actor does not have read permissions for.
 */
export function serializeRecordForClient(record, actorTier) {
  if (!record) return null;
  const result = {};

  for (const [key, fieldDef] of Object.entries(CASE_FIELDS)) {
    if (!canReadField(fieldDef, actorTier)) {
      continue;
    }

    const rawVal = getFieldValue(record, fieldDef);

    switch (fieldDef.type) {
      case "MultiSelect":
        result[key] = ensureArray(rawVal);
        break;
      case "Number":
        result[key] = rawVal !== null && rawVal !== undefined && rawVal !== "" ? Number(rawVal) : "";
        break;
      case "Attachment":
        result[key] = Array.isArray(rawVal) ? rawVal : [];
        break;
      case "User":
        result[key] = Array.isArray(rawVal) ? rawVal : rawVal ? [rawVal] : [];
        break;
      default:
        result[key] = rawVal !== null && rawVal !== undefined ? rawVal : "";
        break;
    }
  }

  return result;
}

/**
 * Prepare and sanitize a mutation payload destined for NocoDB,
 * enforcing create/update permissions and field validation constraints.
 *
 * @param {Object} payload - User-submitted client payload
 * @param {string} actorTier - Role of the requesting actor
 * @param {boolean} isUpdate - True if updating existing record, false if creating
 * @returns {{ mutation: Object, errors: string[] }}
 */
export function prepareCaseMutation(payload, actorTier, isUpdate) {
  const mutation = {};
  const errors = [];

  for (const [clientKey, fieldDef] of Object.entries(CASE_FIELDS)) {
    // Check if client provided a value for this field
    let suppliedVal = undefined;
    if (payload[clientKey] !== undefined) {
      suppliedVal = payload[clientKey];
    } else if (payload[fieldDef.nocodbTitle] !== undefined) {
      suppliedVal = payload[fieldDef.nocodbTitle];
    } else if (payload[fieldDef.id] !== undefined) {
      suppliedVal = payload[fieldDef.id];
    }

    // Skip fields omitted from payload on partial updates
    if (suppliedVal === undefined) {
      continue;
    }

    // Check permission to modify
    const isAllowed = isUpdate
      ? canUpdateField(fieldDef, actorTier)
      : canCreateField(fieldDef, actorTier);

    if (!isAllowed) {
      // Ignore unauthorized field edits silently or reject if field was intentionally sent
      continue;
    }

    // Validate & sanitize based on field type and definition
    const validation = fieldDef.validation || {};
    const nocoTargetKey = fieldDef.nocodbTitle || fieldDef.id;

    if (validation.required && (!suppliedVal || (typeof suppliedVal === "string" && !suppliedVal.trim()))) {
      errors.push(`${fieldDef.nocodbTitle} is required.`);
      continue;
    }

    switch (fieldDef.type) {
      case "SingleLineText":
      case "LongText": {
        if (suppliedVal === null || suppliedVal === "") {
          mutation[nocoTargetKey] = null;
        } else {
          const str = String(suppliedVal).trim();
          const max = validation.maxLength || (fieldDef.type === "LongText" ? 20000 : 500);
          mutation[nocoTargetKey] = str.slice(0, max);
        }
        break;
      }

      case "Email": {
        if (!suppliedVal) {
          mutation[nocoTargetKey] = null;
        } else {
          const email = String(suppliedVal).trim();
          if (validation.isEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            errors.push(`Please enter a valid email address for ${fieldDef.nocodbTitle}.`);
          } else {
            mutation[nocoTargetKey] = email.slice(0, validation.maxLength || 254);
          }
        }
        break;
      }

      case "URL": {
        if (!suppliedVal) {
          mutation[nocoTargetKey] = null;
        } else {
          const urlStr = String(suppliedVal).trim();
          if (validation.isUrl && !/^https?:\/\/.+/i.test(urlStr)) {
            errors.push(`Please enter a valid http:// or https:// URL for ${fieldDef.nocodbTitle}.`);
          } else {
            mutation[nocoTargetKey] = urlStr.slice(0, validation.maxLength || 500);
          }
        }
        break;
      }

      case "Number": {
        if (suppliedVal === null || suppliedVal === "" || isNaN(Number(suppliedVal))) {
          mutation[nocoTargetKey] = null;
        } else {
          let num = Number(suppliedVal);
          if (validation.min !== undefined) num = Math.max(validation.min, num);
          if (validation.max !== undefined) num = Math.min(validation.max, num);
          mutation[nocoTargetKey] = num;
        }
        break;
      }

      case "SingleSelect": {
        if (!suppliedVal) {
          mutation[nocoTargetKey] = null;
        } else {
          const opt = String(suppliedVal).trim();
          if (validation.options && !validation.options.includes(opt)) {
            // Check case-insensitive match
            const match = validation.options.find((o) => o.toLowerCase() === opt.toLowerCase());
            mutation[nocoTargetKey] = match || null;
          } else {
            mutation[nocoTargetKey] = opt;
          }
        }
        break;
      }

      case "MultiSelect": {
        const arr = ensureArray(suppliedVal);
        const max = validation.maxItems || 20;
        const sliced = arr.slice(0, max);
        if (validation.options) {
          const validSet = new Set(validation.options.map((o) => o.toLowerCase()));
          const filtered = sliced.filter((item) => validSet.has(item.toLowerCase()));
          mutation[nocoTargetKey] = filtered;
        } else {
          mutation[nocoTargetKey] = sliced;
        }
        break;
      }

      case "Attachment": {
        if (Array.isArray(suppliedVal)) {
          const max = validation.maxItems || 20;
          mutation[nocoTargetKey] = suppliedVal.slice(0, max);
        } else {
          mutation[nocoTargetKey] = [];
        }
        break;
      }

      case "User": {
        if (Array.isArray(suppliedVal)) {
          mutation[nocoTargetKey] = suppliedVal;
        } else if (suppliedVal) {
          mutation[nocoTargetKey] = [suppliedVal];
        } else {
          mutation[nocoTargetKey] = [];
        }
        break;
      }

      default:
        mutation[nocoTargetKey] = suppliedVal;
        break;
    }
  }

  return { mutation, errors };
}

