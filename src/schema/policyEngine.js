/**
 * PAVE Case Book - Declarative Policy Engine, RBAC & Field-Level Validation
 *
 * Role Tiers (derived from Clerk `public_metadata.permissions` + EditKey):
 *   PUBLIC       (1) - Anonymous user (or Clerk user without PAVE permissions)
 *   SUBMITTER    (2) - Caller with matching EditKey for this case
 *   STAFF        (3) - Clerk user with `pave:editor`
 *   SENIOR_STAFF (4) - Clerk user with `pave:curator` (implies `pave:editor`)
 *   SYSTEM      (99) - Internal database/worker operations
 *
 * Supports value-level option restrictions (`optionPermissions`), such as
 * restricting `Workflow: Status` transitions to/from `Completed` or `Rejected`
 * and `Curation decision` mutations to `pave:curator`.
 */

import {
  CASE_FIELDS,
  PERMISSION_TIERS,
  PAVE_PERMISSIONS,
  findCaseField,
} from "./caseFields.js";

export const ROLE_HIERARCHY = {
  [PERMISSION_TIERS.PUBLIC]: 1,
  [PERMISSION_TIERS.SUBMITTER]: 2,
  [PERMISSION_TIERS.STAFF]: 3,
  [PERMISSION_TIERS.SENIOR_STAFF]: 4,
  [PERMISSION_TIERS.SYSTEM]: 99,
};

export function isPermitted(requiredTier, actorTier) {
  if (requiredTier === PERMISSION_TIERS.SYSTEM) {
    return actorTier === PERMISSION_TIERS.SYSTEM;
  }
  const requiredLevel = ROLE_HIERARCHY[requiredTier] || 99;
  const actorLevel = ROLE_HIERARCHY[actorTier] || 0;
  return actorLevel >= requiredLevel;
}

export function normalizePermissions(raw) {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map((p) => String(p || "").trim().toLowerCase()).filter(Boolean))];
}

/**
 * Determine effective RBAC tier from verified Clerk staff state + submitter EditKey state.
 * Note: Being signed into Clerk alone NEVER grants staff permissions.
 */
export function resolveActorRole({ staff, isSubmitter }) {
  if (staff && staff.isAuthenticated) {
    const perms = normalizePermissions(staff.permissions);
    if (perms.includes(PAVE_PERMISSIONS.CURATOR) || staff.isCurator === true) {
      return PERMISSION_TIERS.SENIOR_STAFF;
    }
    if (perms.includes(PAVE_PERMISSIONS.EDITOR) || staff.hasPaveAccess === true) {
      return PERMISSION_TIERS.STAFF;
    }
  }

  if (isSubmitter) {
    return PERMISSION_TIERS.SUBMITTER;
  }

  return PERMISSION_TIERS.PUBLIC;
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
 * Check whether an actor is allowed to set (or leave) a specific option value
 * on a SingleSelect field with `optionPermissions`.
 */
export function canSetOption(fieldDef, optionValue, actorTier) {
  if (!fieldDef?.optionPermissions || optionValue === null || optionValue === undefined || optionValue === "") {
    return true;
  }
  const targetLower = String(optionValue).trim().toLowerCase();
  for (const [optName, requiredTier] of Object.entries(fieldDef.optionPermissions)) {
    if (optName.toLowerCase() === targetLower) {
      return isPermitted(requiredTier, actorTier);
    }
  }
  return true;
}

/**
 * Return the required tier for a specific option if restricted, or null.
 */
export function getOptionRequiredTier(fieldDef, optionValue) {
  if (!fieldDef?.optionPermissions || !optionValue) return null;
  const targetLower = String(optionValue).trim().toLowerCase();
  for (const [optName, requiredTier] of Object.entries(fieldDef.optionPermissions)) {
    if (optName.toLowerCase() === targetLower) {
      return requiredTier;
    }
  }
  return null;
}

/**
 * Normalize string/JSON-string/array into an array of trimmed strings.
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
        if (Array.isArray(parsed)) {
          return parsed.map((v) => (typeof v === "string" ? v.trim() : String(v))).filter(Boolean);
        }
      } catch (_) {}
    }
    return trimmed
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

/**
 * Safely parse a JSON array column stored in SQLite TEXT.
 */
export function parseJsonArray(val) {
  if (Array.isArray(val)) return val;
  if (!val || typeof val !== "string") return [];
  const trimmed = val.trim();
  if (!trimmed) return [];
  try {
    const parsed = JSON.parse(trimmed);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * Read a field value from a DB row (or legacy NocoDB record) with fallbacks.
 */
export function getFieldValue(record, fieldDef) {
  if (!record || !fieldDef) return undefined;
  if (fieldDef.dbColumn && record[fieldDef.dbColumn] !== undefined) {
    return record[fieldDef.dbColumn];
  }
  if (fieldDef.clientKey && record[fieldDef.clientKey] !== undefined) {
    return record[fieldDef.clientKey];
  }
  if (fieldDef.nocodbTitle && record[fieldDef.nocodbTitle] !== undefined) {
    return record[fieldDef.nocodbTitle];
  }
  if (fieldDef.id && record[fieldDef.id] !== undefined) {
    return record[fieldDef.id];
  }
  return undefined;
}

/**
 * Serialize a raw D1 row into a client-safe JSON object filtered by RBAC read permissions.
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
        result[key] =
          rawVal !== null && rawVal !== undefined && rawVal !== "" ? Number(rawVal) : "";
        break;
      case "Attachment":
        result[key] = parseJsonArray(rawVal);
        break;
      case "ID":
        result[key] = rawVal !== null && rawVal !== undefined ? Number(rawVal) : null;
        break;
      default:
        result[key] = rawVal !== null && rawVal !== undefined ? rawVal : "";
        break;
    }
  }

  return result;
}

function valuesEqual(a, b) {
  const normA = a === undefined || a === null ? "" : a;
  const normB = b === undefined || b === null ? "" : b;
  if (Array.isArray(normA) || Array.isArray(normB)) {
    const arrA = ensureArray(normA);
    const arrB = ensureArray(normB);
    return JSON.stringify(arrA) === JSON.stringify(arrB);
  }
  return String(normA).trim() === String(normB).trim();
}

/**
 * Prepare and validate a scalar mutation object for D1 (or NocoDB if targetFormat='nocodb').
 *
 * Returns:
 *   {
 *     mutation:         { [dbColumn]: sanitizedValue },
 *     clientKeys:       string[],   // canonical client keys included in mutation
 *     errors:           string[],   // 400 validation errors
 *     permissionErrors: string[],   // 403 RBAC / curator-only errors
 *   }
 */
export function prepareCaseMutation(payload, actorTier, isUpdate, options = {}) {
  const { existingRecord = null, targetFormat = "db", strictPermissions = false } = options;
  const mutation = {};
  const clientKeys = [];
  const errors = [];
  const permissionErrors = [];

  for (const [clientKey, fieldDef] of Object.entries(CASE_FIELDS)) {
    let suppliedVal = undefined;
    if (payload[clientKey] !== undefined) {
      suppliedVal = payload[clientKey];
    } else if (fieldDef.dbColumn && payload[fieldDef.dbColumn] !== undefined) {
      suppliedVal = payload[fieldDef.dbColumn];
    } else if (fieldDef.nocodbTitle && payload[fieldDef.nocodbTitle] !== undefined) {
      suppliedVal = payload[fieldDef.nocodbTitle];
    } else if (fieldDef.id && payload[fieldDef.id] !== undefined) {
      suppliedVal = payload[fieldDef.id];
    }

    if (suppliedVal === undefined) {
      continue;
    }

    // Check if value actually changed compared to existingRecord (important for curator-only fields)
    const existingRaw = existingRecord ? getFieldValue(existingRecord, fieldDef) : undefined;
    const isUnchangedOnUpdate =
      isUpdate && existingRecord !== null && valuesEqual(suppliedVal, existingRaw);

    const isAllowed = isUpdate
      ? canUpdateField(fieldDef, actorTier)
      : canCreateField(fieldDef, actorTier);

    if (!isAllowed) {
      // If a staff user explicitly attempted to modify a curator-only field, record a 403 error
      if (
        !isUnchangedOnUpdate &&
        fieldDef.permissions?.create !== PERMISSION_TIERS.SYSTEM &&
        fieldDef.permissions?.update !== PERMISSION_TIERS.SYSTEM
      ) {
        const requiredTier = isUpdate ? fieldDef.permissions?.update : fieldDef.permissions?.create;
        if (
          strictPermissions ||
          (requiredTier === PERMISSION_TIERS.SENIOR_STAFF &&
            actorTier === PERMISSION_TIERS.STAFF)
        ) {
          const label = fieldDef.label || fieldDef.nocodbTitle || clientKey;
          permissionErrors.push(
            `Curator permission (pave:curator) is required to modify "${label}".`
          );
        }
      }
      continue;
    }

    const validation = fieldDef.validation || {};
    const targetKey =
      targetFormat === "nocodb"
        ? fieldDef.nocodbTitle || fieldDef.id
        : fieldDef.dbColumn || clientKey;

    if (
      validation.required &&
      (!suppliedVal || (typeof suppliedVal === "string" && !suppliedVal.trim()))
    ) {
      errors.push(`${fieldDef.label || fieldDef.nocodbTitle || clientKey} is required.`);
      continue;
    }

    switch (fieldDef.type) {
      case "SingleLineText":
      case "LongText": {
        if (suppliedVal === null || suppliedVal === "") {
          mutation[targetKey] = null;
        } else {
          const str = String(suppliedVal).trim();
          const max = validation.maxLength || (fieldDef.type === "LongText" ? 20000 : 500);
          mutation[targetKey] = str ? str.slice(0, max) : null;
        }
        clientKeys.push(clientKey);
        break;
      }

      case "Email": {
        if (!suppliedVal || !String(suppliedVal).trim()) {
          mutation[targetKey] = null;
        } else {
          const email = String(suppliedVal).trim();
          if (validation.isEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            errors.push(
              `Please enter a valid email address for ${fieldDef.label || clientKey}.`
            );
            continue;
          }
          mutation[targetKey] = email.slice(0, validation.maxLength || 254);
        }
        clientKeys.push(clientKey);
        break;
      }

      case "URL": {
        if (!suppliedVal || !String(suppliedVal).trim()) {
          mutation[targetKey] = null;
        } else {
          const urlStr = String(suppliedVal).trim();
          if (validation.isUrl && !/^https?:\/\/.+/i.test(urlStr)) {
            errors.push(
              `Please enter a valid http:// or https:// URL for ${fieldDef.label || clientKey}.`
            );
            continue;
          }
          mutation[targetKey] = urlStr.slice(0, validation.maxLength || 500);
        }
        clientKeys.push(clientKey);
        break;
      }

      case "Number": {
        if (suppliedVal === null || suppliedVal === "" || isNaN(Number(suppliedVal))) {
          mutation[targetKey] = null;
        } else {
          let num = Number(suppliedVal);
          if (validation.min !== undefined) num = Math.max(validation.min, num);
          if (validation.max !== undefined) num = Math.min(validation.max, num);
          mutation[targetKey] = num;
        }
        clientKeys.push(clientKey);
        break;
      }

      case "SingleSelect": {
        let resolvedOpt = null;
        if (suppliedVal !== null && suppliedVal !== "") {
          const opt = String(suppliedVal).trim();
          if (validation.options) {
            const match = validation.options.find(
              (o) => o.toLowerCase() === opt.toLowerCase()
            );
            if (!match) {
              errors.push(`Invalid value "${opt}" for ${fieldDef.label || clientKey}.`);
              continue;
            }
            resolvedOpt = match;
          } else {
            resolvedOpt = opt;
          }
        }

        // Enforce option-level permissions (e.g., Workflow: Status -> Completed / Rejected)
        if (!isUnchangedOnUpdate) {
          if (resolvedOpt && !canSetOption(fieldDef, resolvedOpt, actorTier)) {
            permissionErrors.push(
              `Curator permission (pave:curator) is required to set ${fieldDef.label || clientKey} to "${resolvedOpt}".`
            );
            continue;
          }
          if (
            isUpdate &&
            existingRaw &&
            !canSetOption(fieldDef, existingRaw, actorTier) &&
            String(resolvedOpt || "").toLowerCase() !== String(existingRaw).trim().toLowerCase()
          ) {
            permissionErrors.push(
              `Curator permission (pave:curator) is required to change ${fieldDef.label || clientKey} from "${existingRaw}".`
            );
            continue;
          }
        }

        mutation[targetKey] = resolvedOpt;
        clientKeys.push(clientKey);
        break;
      }

      case "MultiSelect": {
        const arr = ensureArray(suppliedVal);
        const max = validation.maxItems || 20;
        const sliced = arr.slice(0, max);
        if (validation.options) {
          const optionMap = new Map(
            validation.options.map((o) => [o.toLowerCase(), o])
          );
          const filtered = sliced
            .map((item) => optionMap.get(item.toLowerCase()))
            .filter(Boolean);
          mutation[targetKey] = targetFormat === "nocodb" ? filtered : JSON.stringify(filtered);
        } else {
          mutation[targetKey] = targetFormat === "nocodb" ? sliced : JSON.stringify(sliced);
        }
        clientKeys.push(clientKey);
        break;
      }

      case "Attachment": {
        // Attachments are sanitized by caller via prepareAttachmentsForStorage()
        if (Array.isArray(suppliedVal)) {
          const max = validation.maxItems || 20;
          const sliced = suppliedVal.slice(0, max);
          mutation[targetKey] = targetFormat === "nocodb" ? sliced : JSON.stringify(sliced);
          clientKeys.push(clientKey);
        }
        break;
      }

      default:
        break;
    }
  }

  return { mutation, clientKeys, errors, permissionErrors };
}

/**
 * Determine if two sets of edited fields/scopes conflict with each other.
 */
export function detectOverlappingEdits(
  callerClientKeys = [],
  callerScopes = [],
  otherChangedFields = [],
  otherChangedScopes = []
) {
  const otherFieldSet = new Set(otherChangedFields.map((f) => String(f)));
  const otherScopeSet = new Set(otherChangedScopes.map((s) => String(s)));

  const overlappingFields = callerClientKeys.filter((k) => {
    const def = findCaseField(k);
    return (
      otherFieldSet.has(k) ||
      (def?.dbColumn && otherFieldSet.has(def.dbColumn)) ||
      (def?.label && otherFieldSet.has(def.label))
    );
  });

  // List scopes conflict if both users modified the same list scope
  const listScopes = ["organisations", "participants", "resources", "messages"];
  const overlappingScopes = callerScopes.filter(
    (s) => listScopes.includes(s) && otherScopeSet.has(s)
  );

  return {
    hasConflict: overlappingFields.length > 0 || overlappingScopes.length > 0,
    overlappingFields: [...new Set(overlappingFields)],
    overlappingScopes: [...new Set(overlappingScopes)],
  };
}
