/**
 * PAVE Case Book — Admin Workspace
 *
 * Dedicated multi-tab workspace for authenticated PAVE editors & curators:
 *   1. Kanban Board   — loads all cases at once with drag-and-drop & quick moves
 *   2. Cases Table    — filterable, sortable table; click any row to edit in modal
 *   3. Organisations  — filterable, sortable table; click any row to edit in modal
 *   4. Locations      — filterable, sortable table; click any row to edit in modal (+ geocoder)
 */

const COLLAPSED_COLS_STORAGE_KEY = "pave_kanban_collapsed_columns";
const SORT_PREF_STORAGE_KEY = "pave_kanban_sort_pref";

const CURATOR_ONLY_STATUSES = new Set(["Completed", "Rejected"]);

const WORKFLOW_STATUSES = [
  "Nomination",
  "Submission",
  "Draft",
  "Under Review",
  "Completed",
  "Rejected",
  "Duplicate",
];

const CURATION_OPTIONS = [
  "Featured Full Case",
  "Full Case",
  "Mapping Entry",
  "Do not include",
];

const NEXT_ACTION_OPTIONS = [
  "Invite to submit their own case",
  "Find contact details",
  "Complete case study research",
  "Peer-review",
  "Triage assessment",
  "Invited to submit",
  "Await submission",
  "PAIRS Case to Invite or Write Up",
  "Completed: Ready to publish",
  "Low priority: Come back to",
];

const ORG_TYPE_OPTIONS = [
  "Private sector",
  "Funder",
  "Public sector",
  "Non-profit",
  "Research",
  "Individual Donor",
];

const VALID_TABS = ["kanban", "cases", "organisations", "locations"];
const textCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

const state = {
  activeTab: "kanban",
  publicFormOrigin: window.location.origin,

  // Cases / Kanban
  cases: [],
  totalCount: 0,
  currentUser: null,
  canEdit: false,
  isCurator: false,
  assignableUsers: [],
  collapsedColumns: new Set(),
  searchTerm: "",
  assigneeFilter: "all",
  curationFilter: "all",
  sortBy: "updated-desc",
  draggedCaseId: null,
  isLoading: false,

  // Cases Table filters
  casesSearch: "",
  casesStatusFilter: "all",
  casesAssigneeFilter: "all",
  casesCurationFilter: "all",
  casesNextActionFilter: "all",

  // Organisations
  organisations: [],
  orgsLoaded: false,
  orgsLoading: false,
  orgsSearch: "",
  orgsTypeFilter: "all",
  orgsQualityFilter: "all",

  // Locations
  locations: [],
  locsLoaded: false,
  locsLoading: false,
  locsSearch: "",
  locsCountryFilter: "all",
  locsQualityFilter: "all",
};

// Active modal sessions & stale-request guard
let caseModalState = { id: null, version: null, snapshot: null, requestToken: 0, isHydrating: false };
let orgModalState = { id: null, snapshot: null };
let locModalState = { id: null, snapshot: null };
let dialogControllers = {};
let newOrgLocPicker = null;
let editOrgLocPicker = null;

// ============================================================================
// Preference Storage & Formatting Helpers
// ============================================================================

function loadStoredPreferences() {
  try {
    const savedCollapsed = localStorage.getItem(COLLAPSED_COLS_STORAGE_KEY);
    if (savedCollapsed) {
      const arr = JSON.parse(savedCollapsed);
      if (Array.isArray(arr)) state.collapsedColumns = new Set(arr);
    }
  } catch (_) {}

  try {
    const savedSort = localStorage.getItem(SORT_PREF_STORAGE_KEY);
    if (savedSort) {
      state.sortBy = savedSort;
      const sortSelect = document.getElementById("kanbanSortSelect");
      if (sortSelect) sortSelect.value = savedSort;
    }
  } catch (_) {}
}

function persistCollapsedColumns() {
  try {
    localStorage.setItem(
      COLLAPSED_COLS_STORAGE_KEY,
      JSON.stringify(Array.from(state.collapsedColumns))
    );
  } catch (_) {}
}

function persistSortPreference() {
  try {
    localStorage.setItem(SORT_PREF_STORAGE_KEY, state.sortBy);
  } catch (_) {}
}

function formatRelativeTime(dateInput) {
  if (!dateInput) return "Unknown";
  const date = new Date(dateInput);
  if (isNaN(date.getTime())) return "Unknown";

  const diffMs = Date.now() - date.getTime();
  const diffSecs = Math.max(0, Math.floor(diffMs / 1000));
  const diffMins = Math.floor(diffSecs / 60);
  const diffHours = Math.floor(diffMins / 60);
  const diffDays = Math.floor(diffHours / 24);
  const diffMonths = Math.floor(diffDays / 30);
  const diffYears = Math.floor(diffDays / 365);

  if (diffSecs < 45) return "just now";
  if (diffMins < 60) return `${diffMins} min${diffMins === 1 ? "" : "s"} ago`;
  if (diffHours < 24) return `${diffHours} hour${diffHours === 1 ? "" : "s"} ago`;
  if (diffDays < 30) return `${diffDays} day${diffDays === 1 ? "" : "s"} ago`;
  if (diffMonths < 12) return `${diffMonths} month${diffMonths === 1 ? "" : "s"} ago`;
  return `${diffYears} year${diffYears === 1 ? "" : "s"} ago`;
}

function formatFullDateTime(dateInput) {
  if (!dateInput) return "";
  const d = new Date(dateInput);
  if (isNaN(d.getTime())) return "";
  return d.toLocaleString();
}

function escapeHtml(str) {
  if (str === null || str === undefined) return "";
  const div = document.createElement("div");
  div.textContent = String(str);
  return div.innerHTML;
}

function isSafeHttpUrl(url) {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function getCurationBadgeClass(val) {
  if (!val) return "curation-badge";
  const lower = val.toLowerCase();
  if (lower.includes("featured")) return "curation-badge curation-featured";
  if (lower.includes("full")) return "curation-badge curation-full";
  if (lower.includes("mapping")) return "curation-badge curation-mapping";
  if (lower.includes("do not")) return "curation-badge curation-exclude";
  return "curation-badge";
}

function matchesAssigneeFilter(caseItem, filterValue) {
  const currentUserId = state.currentUser?.id;
  const currentUserEmail = state.currentUser?.email?.toLowerCase();

  if (filterValue === "me") {
    if (!Array.isArray(caseItem.assignedTo) || caseItem.assignedTo.length === 0) return false;
    return caseItem.assignedTo.some((u) => {
      if (!u) return false;
      if (currentUserId && u.id === currentUserId) return true;
      if (currentUserEmail && u.email && u.email.toLowerCase() === currentUserEmail) return true;
      return false;
    });
  }
  if (filterValue === "unassigned") {
    return !Array.isArray(caseItem.assignedTo) || caseItem.assignedTo.length === 0;
  }
  if (filterValue !== "all") {
    if (!Array.isArray(caseItem.assignedTo)) return false;
    return caseItem.assignedTo.some(
      (u) =>
        u &&
        (u.id === filterValue ||
          (u.email && u.email.toLowerCase() === filterValue.toLowerCase()))
    );
  }
  return true;
}

function matchesCaseSearch(caseItem, rawQuery) {
  const query = (rawQuery || "").trim().toLowerCase();
  if (!query) return true;
  if ((caseItem.projectTitle || "").toLowerCase().includes(query)) return true;
  if (String(caseItem.id).includes(query)) return true;
  if ((caseItem.submitterName || "").toLowerCase().includes(query)) return true;
  if (
    Array.isArray(caseItem.leadOrganisations) &&
    caseItem.leadOrganisations.some((o) => o.toLowerCase().includes(query))
  ) {
    return true;
  }
  return false;
}

function matchesCurationFilter(caseItem, filterValue) {
  if (filterValue === "all") return true;
  const curVal = (caseItem.curationDecision || "").trim();
  if (filterValue === "undecided") return curVal === "";
  return curVal.toLowerCase() === filterValue.toLowerCase();
}

function getSortedAssignableUsers() {
  const userMap = new Map();
  (state.assignableUsers || []).forEach((u) => {
    if (!u) return;
    const key = u.id || u.email?.toLowerCase();
    if (key && !userMap.has(key)) userMap.set(key, u);
  });
  state.cases.forEach((c) => {
    if (Array.isArray(c.assignedTo)) {
      c.assignedTo.forEach((u) => {
        if (!u) return;
        const key = u.id || u.email?.toLowerCase();
        if (key && !userMap.has(key)) userMap.set(key, u);
      });
    }
  });
  return Array.from(userMap.values()).sort((a, b) =>
    textCollator.compare(a.displayName || a.email || "", b.displayName || b.email || "")
  );
}

function formatUpdatedCellHtml(dateInput, updatedByName = null) {
  if (!dateInput) return `<span class="muted-dash">&ndash;</span>`;
  return `
    <div class="table-updated-time" title="${escapeHtml(formatFullDateTime(dateInput))}">${escapeHtml(
      formatRelativeTime(dateInput)
    )}</div>
    ${
      updatedByName
        ? `<div class="table-updated-by" title="Last updated by ${escapeHtml(updatedByName)}">${escapeHtml(
            updatedByName
          )}</div>`
        : ""
    }
  `;
}

// ============================================================================
// Notification Toasts
// ============================================================================

function showToast(message, type = "info") {
  const container = document.getElementById("kanbanToastContainer");
  if (!container) return;

  const toast = document.createElement("div");
  toast.className = `kanban-toast is-${type}`;
  toast.setAttribute("role", "status");

  const icon = type === "success" ? "✓" : type === "error" ? "⚠️" : "ℹ️";
  toast.innerHTML = `<span aria-hidden="true">${icon}</span> <span>${escapeHtml(message)}</span>`;

  container.appendChild(toast);

  setTimeout(() => {
    toast.style.opacity = "0";
    toast.style.transition = "opacity 0.25s ease";
    setTimeout(() => toast.remove(), 250);
  }, 3500);
}

// ============================================================================
// Reusable Single-Location Autocomplete + Geocode Picker
// ============================================================================

function syncNewLocationIntoState(loc) {
  if (!loc || !loc.id || !state.locsLoaded) return;
  const exists = state.locations.some((l) => Number(l.id) === Number(loc.id));
  if (exists) return;
  state.locations.push({
    id: Number(loc.id),
    name: loc.name || "Unnamed Location",
    latitude: loc.latitude ?? null,
    longitude: loc.longitude ?? null,
    countryCode: loc.countryCode || "",
    caseCount: 0,
    orgCount: 1,
    participantCount: 0,
    totalUsage: 1,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
  populateCountryFilterOptions();
  updateTabCountBadges();
  renderLocationsTable();
}

function createSingleLocationPicker({ pickerEl, tagsEl, searchBoxEl, inputEl, dropdownEl, onChange }) {
  let selectedLocation = null;
  let debounceTimer = null;
  let searchToken = 0;
  let geocodeToken = 0;
  let activeIndex = -1;

  function getSelectableOptions() {
    if (!dropdownEl) return [];
    return Array.from(dropdownEl.querySelectorAll(".dropdown-item:not(.loading):not(.error)"));
  }

  function updateActiveOption(items) {
    items.forEach((el, idx) => {
      el.classList.toggle("is-active", idx === activeIndex);
      if (idx === activeIndex) {
        el.scrollIntoView({ block: "nearest" });
      }
    });
  }

  function closeDropdown() {
    clearTimeout(debounceTimer);
    searchToken++;
    activeIndex = -1;
    if (dropdownEl) {
      dropdownEl.innerHTML = "";
      dropdownEl.classList.add("hidden");
    }
    inputEl?.setAttribute("aria-expanded", "false");
  }

  function isDropdownOpen() {
    return Boolean(dropdownEl && !dropdownEl.classList.contains("hidden"));
  }

  function render() {
    if (!tagsEl || !searchBoxEl) return;
    tagsEl.innerHTML = "";

    if (selectedLocation) {
      const hasCoords =
        selectedLocation.latitude !== null &&
        selectedLocation.latitude !== undefined &&
        selectedLocation.longitude !== null &&
        selectedLocation.longitude !== undefined;

      const tag = document.createElement("span");
      tag.className = "tag" + (selectedLocation.isNew ? " tag-new" : "");
      const cc = selectedLocation.countryCode ? ` [${escapeHtml(selectedLocation.countryCode)}]` : "";
      const coordsBadge = hasCoords
        ? ` <small class="tag-coord-check" title="Coordinates (${Number(selectedLocation.latitude).toFixed(4)}, ${Number(selectedLocation.longitude).toFixed(4)})">&#10003;</small>`
        : "";
      const geoStatus = selectedLocation.isGeocoding
        ? ` <small class="tag-geocoding-spinner">(Geocoding...)</small>`
        : selectedLocation.isNew
        ? ` <small>(New)</small>`
        : "";

      tag.innerHTML = `
        📍 ${escapeHtml(selectedLocation.name || "Location")}${cc}${coordsBadge}${geoStatus}
        <button type="button" aria-label="Remove main location">&times;</button>
      `;
      tag.querySelector("button")?.addEventListener("click", () => {
        geocodeToken++;
        selectedLocation = null;
        render();
        onChange?.(null);
        if (inputEl) {
          inputEl.value = "";
          requestAnimationFrame(() => inputEl.focus());
        }
      });
      tagsEl.appendChild(tag);

      if (hasCoords) {
        const mapBtn = document.createElement("a");
        mapBtn.href = `https://www.google.com/maps?q=${encodeURIComponent(selectedLocation.latitude)},${encodeURIComponent(selectedLocation.longitude)}`;
        mapBtn.target = "_blank";
        mapBtn.rel = "noopener noreferrer";
        mapBtn.className = "btn-map-preview";
        mapBtn.title = "View on Google Maps";
        mapBtn.textContent = "🗺️ Map ↗";
        tagsEl.appendChild(mapBtn);
      }

      searchBoxEl.classList.add("hidden");
      closeDropdown();
    } else {
      searchBoxEl.classList.remove("hidden");
    }
  }

  async function selectLocation(loc) {
    const token = ++geocodeToken;
    selectedLocation = { ...loc };
    if (inputEl) inputEl.value = "";
    closeDropdown();
    render();
    onChange?.(getCleanValue());

    if (
      selectedLocation.isNew &&
      (selectedLocation.latitude === null ||
        selectedLocation.latitude === undefined ||
        selectedLocation.longitude === null ||
        selectedLocation.longitude === undefined)
    ) {
      selectedLocation.isGeocoding = true;
      render();
      try {
        const res = await fetch(`/api/locations?geocode=1&q=${encodeURIComponent(selectedLocation.name)}`);
        if (token !== geocodeToken || !selectedLocation) return;
        if (res.ok) {
          const data = await res.json();
          if (token !== geocodeToken || !selectedLocation) return;
          if (data.geocoded) {
            selectedLocation.latitude = data.geocoded.latitude;
            selectedLocation.longitude = data.geocoded.longitude;
            selectedLocation.countryCode = data.geocoded.countryCode || "";
          }
        }
      } catch (_) {
        // Leave coordinates empty; server-side resolveLocations or Locations tab can fill later
      } finally {
        if (token === geocodeToken && selectedLocation) {
          delete selectedLocation.isGeocoding;
          render();
          onChange?.(getCleanValue());
        }
      }
    }
  }

  function renderDropdown(query, results, hasExactMatch) {
    if (!dropdownEl) return;
    dropdownEl.innerHTML = "";
    activeIndex = -1;

    results.forEach((loc) => {
      const itemEl = document.createElement("div");
      itemEl.className = "dropdown-item";
      itemEl.setAttribute("role", "option");
      const cc = loc.countryCode ? ` <small>[${escapeHtml(loc.countryCode)}]</small>` : "";
      const coords =
        loc.latitude != null && loc.longitude != null
          ? ` <small class="dropdown-loc-badge">(${Number(loc.latitude).toFixed(2)}, ${Number(loc.longitude).toFixed(2)})</small>`
          : "";
      itemEl.innerHTML = `<strong>📍 ${escapeHtml(loc.name)}</strong>${cc}${coords}`;
      itemEl.addEventListener("click", () => {
        selectLocation({
          id: loc.id,
          name: loc.name,
          latitude: loc.latitude,
          longitude: loc.longitude,
          countryCode: loc.countryCode || "",
        });
      });
      dropdownEl.appendChild(itemEl);
    });

    if (!hasExactMatch) {
      const addNewEl = document.createElement("div");
      addNewEl.className = "dropdown-item add-new";
      addNewEl.setAttribute("role", "option");
      addNewEl.innerHTML = `<em>+ Add &amp; geocode new location:</em> <strong>"${escapeHtml(query)}"</strong>`;
      addNewEl.addEventListener("click", () => {
        selectLocation({
          name: query,
          isNew: true,
          latitude: null,
          longitude: null,
          countryCode: "",
        });
      });
      dropdownEl.appendChild(addNewEl);
    }

    dropdownEl.classList.remove("hidden");
    inputEl?.setAttribute("aria-expanded", "true");
  }

  function getCleanValue() {
    if (!selectedLocation) return null;
    const out = {
      name: selectedLocation.name || "",
      latitude: selectedLocation.latitude ?? null,
      longitude: selectedLocation.longitude ?? null,
      countryCode: selectedLocation.countryCode || "",
    };
    if (selectedLocation.id) out.id = Number(selectedLocation.id);
    if (selectedLocation.isNew) out.isNew = true;
    return out;
  }

  if (inputEl && dropdownEl) {
    inputEl.addEventListener("input", (e) => {
      clearTimeout(debounceTimer);
      const query = e.target.value.trim();
      if (query.length < 2) {
        closeDropdown();
        return;
      }

      const token = ++searchToken;
      debounceTimer = setTimeout(async () => {
        try {
          dropdownEl.innerHTML = `<div class="dropdown-item loading">Searching locations...</div>`;
          dropdownEl.classList.remove("hidden");
          inputEl.setAttribute("aria-expanded", "true");

          const res = await fetch(`/api/locations?q=${encodeURIComponent(query)}`);
          const data = await res.json();
          if (token !== searchToken) return;
          renderDropdown(query, data.list || [], Boolean(data.hasExactMatch));
        } catch {
          if (token !== searchToken) return;
          dropdownEl.innerHTML = `<div class="dropdown-item error">Error searching locations</div>`;
        }
      }, 220);
    });

    inputEl.addEventListener("keydown", (e) => {
      if (!isDropdownOpen()) return;
      const items = getSelectableOptions();

      if (e.key === "Escape") {
        // Capture Esc so dismissing suggestions inside a <dialog> never closes the modal
        e.preventDefault();
        e.stopPropagation();
        closeDropdown();
        return;
      }

      if (e.key === "ArrowDown" && items.length > 0) {
        e.preventDefault();
        activeIndex = (activeIndex + 1) % items.length;
        updateActiveOption(items);
      } else if (e.key === "ArrowUp" && items.length > 0) {
        e.preventDefault();
        activeIndex = activeIndex <= 0 ? items.length - 1 : activeIndex - 1;
        updateActiveOption(items);
      } else if (e.key === "Enter") {
        e.preventDefault();
        const target = activeIndex >= 0 ? items[activeIndex] : items[0];
        if (target) target.click();
      }
    });

    document.addEventListener("click", (e) => {
      if (pickerEl && !pickerEl.contains(e.target)) {
        closeDropdown();
      }
    });
  }

  return {
    getValue: getCleanValue,
    setValue(loc) {
      geocodeToken++;
      selectedLocation = loc ? { ...loc } : null;
      if (inputEl) inputEl.value = "";
      closeDropdown();
      render();
    },
    reset() {
      geocodeToken++;
      selectedLocation = null;
      if (inputEl) inputEl.value = "";
      closeDropdown();
      render();
    },
  };
}

// ============================================================================
// Shared Native <dialog> Controller (Modern Web Guidance)
// ============================================================================

function initModalDialogController(dialog, { isDirtyCheck, onReset }) {
  if (!dialog) return null;
  const discardBtn = dialog.querySelector(".js-dialog-discard");
  const closeBtns = dialog.querySelectorAll(".js-dialog-close, .js-dialog-cancel");

  function syncDirtyState() {
    const dirty = Boolean(isDirtyCheck());
    dialog.setAttribute("closedby", dirty ? "none" : "any");
    if (!dirty) {
      dialog.classList.remove("is-confirming-discard");
    }
    return dirty;
  }

  function promptDiscard() {
    dialog.classList.add("is-confirming-discard");
    discardBtn?.focus();
  }

  function attemptClose() {
    if (syncDirtyState()) {
      promptDiscard();
    } else {
      dialog.close("cancel");
    }
  }

  // Intercept Esc / requestClose when form has unsaved edits
  dialog.addEventListener("cancel", (e) => {
    if (syncDirtyState()) {
      e.preventDefault();
      promptDiscard();
    }
  });

  // Always reset returnValue so stale values cannot leak across opens
  dialog.addEventListener("close", () => {
    dialog.returnValue = "";
    dialog.classList.remove("is-confirming-discard");
    dialog.setAttribute("closedby", "any");
    onReset?.();
  });

  closeBtns.forEach((btn) => btn.addEventListener("click", attemptClose));

  discardBtn?.addEventListener("click", () => {
    dialog.classList.remove("is-confirming-discard");
    dialog.close("discard");
  });

  // Fallback light-dismiss ONLY for browsers without native `closedby`
  if (!("closedBy" in HTMLDialogElement.prototype)) {
    const isOutside = (e) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    let pressedOutside = false;
    dialog.addEventListener("pointerdown", (e) => {
      pressedOutside = dialog.getAttribute("closedby") === "any" && isOutside(e);
    });
    dialog.addEventListener("pointerup", (e) => {
      if (pressedOutside && dialog.getAttribute("closedby") === "any" && isOutside(e)) {
        dialog.close("cancel");
      }
      pressedOutside = false;
    });
  }

  return {
    dialog,
    syncDirtyState,
    open() {
      dialog.classList.remove("is-confirming-discard");
      dialog.setAttribute("closedby", "any");
      if (!dialog.open) dialog.showModal();
    },
    forceClose(returnValue = "saved") {
      dialog.classList.remove("is-confirming-discard");
      dialog.setAttribute("closedby", "any");
      dialog.close(returnValue);
    },
  };
}

// ============================================================================
// Initialization & Authentication Lifecycle
// ============================================================================

document.addEventListener("DOMContentLoaded", async () => {
  loadStoredPreferences();
  initTabs();
  initSortableTables();
  initToolbarEventListeners();
  initColumnCollapseEvents();
  initCasesTableEvents();
  initOrgsTableEvents();
  initLocsTableEvents();
  initCaseEditModal();
  initOrgEditModal();
  initLocEditModal();
  initGateFormEvents();

  if (!window.PaveAuth) {
    showLoginGate("Auth helper failed to load.");
    return;
  }

  const { config, clerk } = await window.PaveAuth.init();
  if (config?.publicFormOrigin) {
    state.publicFormOrigin = config.publicFormOrigin.replace(/\/$/, "");
  }
  const pubLink = document.getElementById("kanbanPublicReturnLink");
  if (pubLink && config?.publicFormOrigin) {
    pubLink.href = config.publicFormOrigin;
  }

  if (!config?.clerkEnabled) {
    if (config?.adminOrigin && config.adminOrigin !== window.location.origin) {
      window.location.href = `${config.adminOrigin}/kanban`;
      return;
    }
    showLoginGate("Clerk authentication is not enabled on this host.");
    return;
  }

  if (clerk?.user) {
    const initialTab = getTabFromHash();
    await fetchAndRenderKanbanData();
    if (initialTab && initialTab !== "kanban") {
      activateTab(initialTab, { updateHash: false });
    }
  } else {
    showLoginGate();
  }
});

function showLoginGate(errorMsg = "", noAccessUser = null) {
  const gate = document.getElementById("kanbanLoginGate");
  const workspace = document.getElementById("kanbanWorkspace");
  const badge = document.getElementById("kanbanStaffBadge");
  const authBtn = document.getElementById("kanbanAuthActionBtn");
  const authDivider = document.getElementById("kanbanAuthDivider");
  const signInContainer = document.getElementById("kanbanClerkSignIn");
  const noAccessCard = document.getElementById("kanbanNoAccessCard");
  const noAccessText = document.getElementById("kanbanNoAccessText");
  const errBox = document.getElementById("kanbanGateError");

  if (gate) gate.classList.remove("hidden");
  if (workspace) workspace.classList.add("hidden");
  if (badge) badge.classList.add("hidden");

  if (errBox) {
    if (errorMsg && !noAccessUser) {
      errBox.textContent = errorMsg;
      errBox.classList.remove("hidden");
    } else {
      errBox.classList.add("hidden");
    }
  }

  if (noAccessUser) {
    if (signInContainer) signInContainer.classList.add("hidden");
    if (noAccessCard) noAccessCard.classList.remove("hidden");
    if (noAccessText) {
      noAccessText.textContent =
        errorMsg ||
        `Signed in as ${noAccessUser.email || noAccessUser.id}, but your account does not have pave:editor or pave:curator access.`;
    }
    if (authBtn) authBtn.classList.add("hidden");
    if (authDivider) authDivider.classList.add("hidden");
  } else {
    if (noAccessCard) noAccessCard.classList.add("hidden");
    if (signInContainer) {
      signInContainer.classList.remove("hidden");
      window.PaveAuth?.mountSignIn(signInContainer, {
        fallbackRedirectUrl: window.location.href,
      });
    }
    if (authBtn) {
      authBtn.classList.remove("hidden");
      authBtn.textContent = "Sign in";
      authBtn.onclick = () => window.PaveAuth?.openSignIn();
    }
    if (authDivider) authDivider.classList.remove("hidden");
  }
}

function showWorkspace() {
  const gate = document.getElementById("kanbanLoginGate");
  const workspace = document.getElementById("kanbanWorkspace");
  const badge = document.getElementById("kanbanStaffBadge");
  const userLabel = document.getElementById("kanbanUserLabel");
  const rolePill = document.getElementById("kanbanRolePill");
  const authBtn = document.getElementById("kanbanAuthActionBtn");
  const authDivider = document.getElementById("kanbanAuthDivider");
  const userBtnSlot = document.getElementById("kanbanClerkUserButton");

  if (gate) gate.classList.add("hidden");
  if (workspace) workspace.classList.remove("hidden");
  if (badge) badge.classList.remove("hidden");
  if (authBtn) authBtn.classList.add("hidden");
  if (authDivider) authDivider.classList.add("hidden");

  if (state.currentUser) {
    const name = (state.currentUser.displayName || "").trim();
    const email = (state.currentUser.email || "").trim();
    const roleTag = state.isCurator ? "Curator" : "Editor";
    const fullTitle =
      name && email && !name.includes(email)
        ? `${name} (${email}) · ${roleTag}`
        : `${name || email || "Signed in"} · ${roleTag}`;
    if (userLabel) {
      userLabel.textContent = name || email || "Signed in";
      userLabel.title = fullTitle;
    }
    if (rolePill) rolePill.textContent = roleTag;
  }

  if (userBtnSlot && window.PaveAuth) {
    window.PaveAuth.mountUserButton(userBtnSlot);
  }
}

async function logoutKanban() {
  await window.PaveAuth?.signOut();
  state.currentUser = null;
  state.canEdit = false;
  state.isCurator = false;
  state.cases = [];
  state.organisations = [];
  state.orgsLoaded = false;
  state.locations = [];
  state.locsLoaded = false;
  showLoginGate();
  showToast("You have been signed out.", "info");
}

function initGateFormEvents() {
  document.getElementById("kanbanLogoutBtn")?.addEventListener("click", logoutKanban);
  document.getElementById("kanbanNoAccessSignOutBtn")?.addEventListener("click", logoutKanban);
}

// ============================================================================
// Accessible Admin Tabs (Selection by Activation + URL Hash Persistence)
// ============================================================================

function getTabFromHash() {
  const hash = (window.location.hash || "").replace(/^#/, "").toLowerCase();
  return VALID_TABS.includes(hash) ? hash : "kanban";
}

function initTabs() {
  const tablist = document.querySelector('.admin-tablist[role="tablist"]');
  if (!tablist) return;

  const tabs = Array.from(tablist.querySelectorAll('[role="tab"]'));

  tabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      activateTab(tab.id.replace(/^tab-/, ""));
    });
  });

  tablist.addEventListener("keydown", (e) => {
    const currentIndex = tabs.indexOf(document.activeElement);
    if (currentIndex === -1) return;

    let nextIndex = null;
    if (e.key === "ArrowRight") nextIndex = (currentIndex + 1) % tabs.length;
    else if (e.key === "ArrowLeft") nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
    else if (e.key === "Home") nextIndex = 0;
    else if (e.key === "End") nextIndex = tabs.length - 1;

    if (nextIndex !== null) {
      e.preventDefault();
      tabs[nextIndex].focus();
    }
  });

  window.addEventListener("hashchange", () => {
    const nextTab = getTabFromHash();
    if (nextTab !== state.activeTab) {
      activateTab(nextTab, { updateHash: false });
    }
  });
}

function activateTab(tabName, { updateHash = true } = {}) {
  const target = VALID_TABS.includes(tabName) ? tabName : "kanban";
  state.activeTab = target;

  VALID_TABS.forEach((name) => {
    const tabBtn = document.getElementById(`tab-${name}`);
    const panel = document.getElementById(`panel-${name}`);
    const isActive = name === target;
    if (tabBtn) {
      tabBtn.setAttribute("aria-selected", String(isActive));
      tabBtn.tabIndex = isActive ? 0 : -1;
    }
    if (panel) panel.hidden = !isActive;
  });

  if (updateHash && window.location.hash !== `#${target}`) {
    history.replaceState(null, "", `#${target}`);
  }

  if (target === "organisations" && !state.orgsLoaded && !state.orgsLoading) {
    loadOrganisationsData();
  } else if (target === "locations" && !state.locsLoaded && !state.locsLoading) {
    loadLocationsData();
  } else if (target === "cases") {
    renderCasesTable();
  }
}

function updateTabCountBadges() {
  const cKanban = document.getElementById("tabCountKanban");
  const cCases = document.getElementById("tabCountCases");
  const cOrgs = document.getElementById("tabCountOrgs");
  const cLocs = document.getElementById("tabCountLocs");

  const caseCount = state.cases.length;
  if (cKanban) cKanban.textContent = String(caseCount);
  if (cCases) cCases.textContent = String(caseCount);
  if (cOrgs) cOrgs.textContent = state.orgsLoaded ? String(state.organisations.length) : "–";
  if (cLocs) cLocs.textContent = state.locsLoaded ? String(state.locations.length) : "–";
}

// ============================================================================
// Reusable Sortable Table Controller (Invoker Commands + Fallback)
// ============================================================================

function initSortableTables() {
  document.querySelectorAll("table.admin-data-table").forEach((table) => setupSortableTable(table));
}

function setupSortableTable(tableEl) {
  if (!tableEl) return;

  tableEl.addEventListener("command", (e) => {
    if (e.command !== "--sort") return;
    const th = e.source?.closest("th");
    if (th && tableEl.contains(th)) {
      sortTableByHeader(tableEl, th, { toggle: true, announce: true });
    }
  });

  if (!("commandForElement" in HTMLButtonElement.prototype)) {
    const thead = tableEl.querySelector("thead");
    thead?.addEventListener("click", (e) => {
      const btn = e.target.closest('button[command="--sort"]');
      const th = btn?.closest("th");
      if (th && tableEl.contains(th)) {
        sortTableByHeader(tableEl, th, { toggle: true, announce: true });
      }
    });
  }
}

function sortTableByHeader(tableEl, th, { toggle = true, announce = true } = {}) {
  if (!tableEl || !th) return;
  const tbody = tableEl.querySelector("tbody");
  if (!tbody) return;

  const headerRow = th.parentElement;
  if (!headerRow) return;
  const allHeaders = Array.from(headerRow.children);
  const colIndex = allHeaders.indexOf(th);
  if (colIndex === -1) return;

  const currentSort = th.getAttribute("aria-sort");
  const direction = toggle
    ? currentSort === "ascending"
      ? "descending"
      : "ascending"
    : currentSort || "ascending";

  allHeaders.forEach((h) => {
    if (h === th) h.setAttribute("aria-sort", direction);
    else h.removeAttribute("aria-sort");
  });

  const dataType = th.dataset.type || "text";
  const rows = Array.from(tbody.querySelectorAll("tr")).filter(
    (r) => !r.querySelector(".table-empty-cell")
  );
  if (rows.length <= 1) {
    if (announce) announceSort(th, direction);
    return;
  }

  const getCellValue = (row) => {
    const cell = row.children[colIndex];
    if (!cell) return "";
    return cell.dataset.value !== undefined ? cell.dataset.value : cell.textContent.trim();
  };

  rows.sort((a, b) => {
    const rawA = getCellValue(a);
    const rawB = getCellValue(b);

    if (dataType === "number") {
      const emptyA = rawA === "" || rawA === null || rawA === undefined;
      const emptyB = rawB === "" || rawB === null || rawB === undefined;
      const numA = emptyA ? NaN : Number(rawA);
      const numB = emptyB ? NaN : Number(rawB);
      const badA = isNaN(numA);
      const badB = isNaN(numB);
      if (badA && badB) return 0;
      if (badA) return 1;
      if (badB) return -1;
      return direction === "ascending" ? numA - numB : numB - numA;
    }

    const cmp = textCollator.compare(String(rawA || ""), String(rawB || ""));
    return direction === "ascending" ? cmp : -cmp;
  });

  for (const row of rows) {
    if (typeof tbody.moveBefore === "function") tbody.moveBefore(row, null);
    else tbody.appendChild(row);
  }

  if (announce) announceSort(th, direction);
}

function reapplyCurrentTableSort(tableEl) {
  const activeTh = tableEl?.querySelector("thead th[aria-sort]");
  if (activeTh) {
    sortTableByHeader(tableEl, activeTh, { toggle: false, announce: false });
  }
}

function announceSort(th, direction) {
  const announcer = document.getElementById("adminSortAnnouncer");
  if (!announcer) return;
  const colLabel = th.querySelector("button")?.textContent.trim() || th.textContent.trim();
  announcer.textContent = "";
  requestAnimationFrame(() => {
    announcer.textContent = `Sorted by ${colLabel}, ${direction}`;
  });
}

// ============================================================================
// Cases / Kanban Data Loading & Mutations
// ============================================================================

async function fetchAndRenderKanbanData() {
  state.isLoading = true;
  updateStatsBadge();

  try {
    const headers = await window.PaveAuth.getAuthHeaders();
    const res = await fetch("/api/kanban/cases?scope=all", { headers });

    if (res.status === 401 || res.status === 403) {
      const errData = await res.json().catch(() => ({}));
      if (errData.clerkSignedIn && errData.hasPaveAccess === false) {
        showLoginGate(errData.error, errData.user || { email: "your account" });
      } else {
        showLoginGate(errData.error || "Please sign in with an authorized PAVE account.");
      }
      return;
    }

    if (!res.ok) throw new Error(`Failed to load cases: HTTP ${res.status}`);

    const data = await res.json();
    state.cases = Array.isArray(data.cases) ? data.cases : [];
    state.totalCount = data.totalCount || state.cases.length;
    state.currentUser = data.user || state.currentUser;
    state.canEdit = Boolean(data.canEdit);
    state.isCurator = Boolean(data.isCurator);
    if (Array.isArray(data.assignableUsers)) {
      state.assignableUsers = data.assignableUsers;
    }

    showWorkspace();
    populateAssigneeFilterOptions();
    populateNextActionFilterOptions();
    applyColumnCollapseStates();
    updateTabCountBadges();
    renderKanbanBoard();
    renderCasesTable();
  } catch (err) {
    console.error("Error fetching admin cases:", err);
    showToast(err.message || "Failed to load cases.", "error");
  } finally {
    state.isLoading = false;
    updateStatsBadge();
  }
}

async function updateCaseWorkflowFields(caseId, updates, description) {
  const targetCase = state.cases.find((c) => Number(c.id) === Number(caseId));
  if (!targetCase) return;

  const previousStatus = targetCase.workflowStatus;
  const previousCuration = targetCase.curationDecision;
  const previousAssignees = Array.isArray(targetCase.assignedTo)
    ? [...targetCase.assignedTo]
    : [];
  const previousVersion = targetCase.version;
  const previousUpdatedAt = targetCase.updatedAt;

  if (updates.workflowStatus !== undefined && updates.workflowStatus !== previousStatus) {
    if (
      !state.isCurator &&
      (CURATOR_ONLY_STATUSES.has(updates.workflowStatus) ||
        CURATOR_ONLY_STATUSES.has(previousStatus))
    ) {
      showToast(
        "Curator permission (pave:curator) is required to set or change Completed/Rejected status.",
        "error"
      );
      renderKanbanBoard();
      renderCasesTable();
      return;
    }
  }

  if (updates.workflowStatus !== undefined) targetCase.workflowStatus = updates.workflowStatus;
  if (updates.curationDecision !== undefined) targetCase.curationDecision = updates.curationDecision || null;
  targetCase.updatedAt = new Date().toISOString();
  renderKanbanBoard();
  renderCasesTable();

  showToast(description || `Updating case #${caseId}...`, "info");

  try {
    const headers = await window.PaveAuth.getAuthHeaders({ "Content-Type": "application/json" });
    const res = await fetch("/api/kanban/case/workflow", {
      method: "PATCH",
      headers,
      body: JSON.stringify({ id: Number(caseId), expectedVersion: previousVersion, ...updates }),
    });

    if (res.status === 409) {
      const conflictData = await res.json().catch(() => ({}));
      showToast(conflictData.error || "Conflict: another user updated this case. Refreshing...", "error");
      await fetchAndRenderKanbanData();
      return;
    }

    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || `Server returned error HTTP ${res.status}`);
    }

    const result = await res.json();
    if (result.version) targetCase.version = result.version;
    if (result.updatedAt) targetCase.updatedAt = result.updatedAt;
    if (result.updatedByName) targetCase.updatedByName = result.updatedByName;
    if (result.workflowStatus) targetCase.workflowStatus = result.workflowStatus;
    if (result.curationDecision !== undefined) targetCase.curationDecision = result.curationDecision;

    renderKanbanBoard();
    renderCasesTable();
    showToast(`Case #${caseId} updated.`, "success");
  } catch (err) {
    targetCase.workflowStatus = previousStatus;
    targetCase.curationDecision = previousCuration;
    targetCase.assignedTo = previousAssignees;
    targetCase.updatedAt = previousUpdatedAt;
    renderKanbanBoard();
    renderCasesTable();
    showToast(`Failed to update case #${caseId}: ${err.message}`, "error");
  }
}

function updateCaseWorkflowStatus(caseId, newStatus) {
  const targetCase = state.cases.find((c) => Number(c.id) === Number(caseId));
  if (!targetCase || targetCase.workflowStatus === newStatus) return;
  return updateCaseWorkflowFields(
    caseId,
    { workflowStatus: newStatus },
    `Moving #${caseId} to "${newStatus}"...`
  );
}

async function downloadExport(format) {
  try {
    const headers = await window.PaveAuth.getAuthHeaders();
    const res = await fetch(`/api/export/cases.${format}`, { headers });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || `Export failed (HTTP ${res.status})`);
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const dateStamp = new Date().toISOString().slice(0, 10);
    a.href = url;
    a.download = `pave-cases-${dateStamp}.${format}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast(`Downloaded ${format.toUpperCase()} export.`, "success");
  } catch (err) {
    showToast(err.message || "Export failed.", "error");
  }
}

// ============================================================================
// Filter Option Populators
// ============================================================================

function populateAssigneeFilterOptions() {
  const sortedUsers = getSortedAssignableUsers();
  const configs = [
    { groupId: "kanbanAssigneeOptGroup", selectId: "kanbanAssigneeFilter", value: state.assigneeFilter },
    { groupId: "casesAssigneeOptGroup", selectId: "casesAssigneeFilter", value: state.casesAssigneeFilter },
  ];

  configs.forEach(({ groupId, selectId, value }) => {
    const optGroup = document.getElementById(groupId);
    if (!optGroup) return;
    optGroup.innerHTML = "";
    sortedUsers.forEach((u) => {
      const option = document.createElement("option");
      option.value = u.id || u.email;
      option.textContent = u.displayName || u.email;
      optGroup.appendChild(option);
    });
    const select = document.getElementById(selectId);
    if (select && value) select.value = value;
  });
}

function populateNextActionFilterOptions() {
  const select = document.getElementById("casesNextActionFilter");
  if (!select) return;

  const actionsSet = new Set();
  state.cases.forEach((c) => {
    if (Array.isArray(c.nextAction)) {
      c.nextAction.forEach((a) => {
        if (a && String(a).trim()) actionsSet.add(String(a).trim());
      });
    }
  });

  const sortedActions = Array.from(actionsSet).sort((a, b) => textCollator.compare(a, b));
  select.innerHTML = `<option value="all">All Actions</option><option value="none">None</option>`;
  sortedActions.forEach((action) => {
    const opt = document.createElement("option");
    opt.value = action;
    opt.textContent = action;
    select.appendChild(opt);
  });
  select.value = state.casesNextActionFilter;
}

// ============================================================================
// PANEL 1: Kanban Board Rendering & Drag/Drop
// ============================================================================

function getFilteredAndSortedCases() {
  const list = state.cases.filter((c) => {
    if (!matchesCaseSearch(c, state.searchTerm)) return false;
    if (!matchesAssigneeFilter(c, state.assigneeFilter)) return false;
    if (!matchesCurationFilter(c, state.curationFilter)) return false;
    return true;
  });

  list.sort((a, b) => {
    if (state.sortBy === "title-asc") {
      return textCollator.compare(a.projectTitle || "", b.projectTitle || "");
    }
    if (state.sortBy === "created-desc") {
      return (b.createdAt ? new Date(b.createdAt).getTime() : 0) - (a.createdAt ? new Date(a.createdAt).getTime() : 0);
    }
    if (state.sortBy === "created-asc") {
      return (a.createdAt ? new Date(a.createdAt).getTime() : 0) - (b.createdAt ? new Date(b.createdAt).getTime() : 0);
    }
    if (state.sortBy === "updated-asc") {
      const timeA = a.updatedAt ? new Date(a.updatedAt).getTime() : a.createdAt ? new Date(a.createdAt).getTime() : 0;
      const timeB = b.updatedAt ? new Date(b.updatedAt).getTime() : b.createdAt ? new Date(b.createdAt).getTime() : 0;
      return timeA - timeB;
    }
    const timeA = a.updatedAt ? new Date(a.updatedAt).getTime() : a.createdAt ? new Date(a.createdAt).getTime() : 0;
    const timeB = b.updatedAt ? new Date(b.updatedAt).getTime() : b.createdAt ? new Date(b.createdAt).getTime() : 0;
    return timeB - timeA;
  });

  return list;
}

function renderKanbanBoard() {
  const filteredCases = getFilteredAndSortedCases();
  const groups = new Map();
  WORKFLOW_STATUSES.forEach((status) => groups.set(status, []));

  filteredCases.forEach((c) => {
    const rawStatus = (c.workflowStatus || "Nomination").trim();
    const match =
      WORKFLOW_STATUSES.find((s) => s.toLowerCase() === rawStatus.toLowerCase()) || "Nomination";
    groups.get(match).push(c);
  });

  WORKFLOW_STATUSES.forEach((status) => {
    const key = status.replace(/\s+/g, "-");
    const colList = document.getElementById(`list-${key}`);
    const countBadge = document.getElementById(`count-${key}`);
    const collapsedCount = document.getElementById(`collapsed-count-${key}`);
    const casesInGroup = groups.get(status) || [];

    if (countBadge) countBadge.textContent = casesInGroup.length;
    if (collapsedCount) collapsedCount.textContent = casesInGroup.length;

    if (colList) {
      colList.innerHTML =
        casesInGroup.length === 0
          ? `<div class="kanban-empty-col">No cases</div>`
          : casesInGroup.map((c) => buildCardHtml(c)).join("");
    }
  });

  attachCardEventListeners();
  updateStatsBadge(filteredCases.length);
}

function updateStatsBadge(showingCount) {
  const badge = document.getElementById("kanbanStatsBadge");
  if (!badge) return;

  const total = state.cases.length;
  if (state.isLoading && total === 0) {
    badge.textContent = "Loading cases...";
    return;
  }

  const isFiltered =
    Boolean(state.searchTerm) ||
    state.assigneeFilter !== "all" ||
    state.curationFilter !== "all";
  if (showingCount !== undefined && isFiltered) {
    badge.textContent = `Showing ${showingCount} of ${total} cases`;
  } else {
    badge.textContent = `${total} case${total === 1 ? "" : "s"}`;
  }
}

function buildCardHtml(caseItem) {
  const statusClass = `status-${(caseItem.workflowStatus || "Nomination").toLowerCase().replace(/\s+/g, "-")}`;
  const relativeCreated = formatRelativeTime(caseItem.createdAt);
  const relativeUpdated = formatRelativeTime(caseItem.updatedAt || caseItem.createdAt);
  const fullCreated = formatFullDateTime(caseItem.createdAt);
  const fullUpdated = formatFullDateTime(caseItem.updatedAt || caseItem.createdAt);

  const curationHtml = caseItem.curationDecision
    ? `<span class="${getCurationBadgeClass(caseItem.curationDecision)}" title="Curation decision">${escapeHtml(caseItem.curationDecision)}</span>`
    : "";

  let assigneeHtml = "";
  if (Array.isArray(caseItem.assignedTo) && caseItem.assignedTo.length > 0) {
    const userNames = caseItem.assignedTo.map((u) => u.displayName || u.email).join(", ");
    const firstInitial = (caseItem.assignedTo[0]?.displayName || caseItem.assignedTo[0]?.email || "U")[0].toUpperCase();
    assigneeHtml = `
      <div class="card-assignee-row" title="Assigned to ${escapeHtml(userNames)}">
        <span class="assignee-avatar" aria-hidden="true">${escapeHtml(firstInitial)}</span>
        <span class="assignee-name">${escapeHtml(userNames)}</span>
      </div>
    `;
  } else {
    assigneeHtml = `
      <div class="card-assignee-row">
        <span class="assignee-avatar" style="background-color: #f1f5f9; color: #94a3b8;" aria-hidden="true">&ndash;</span>
        <span class="assignee-name unassigned">Unassigned</span>
      </div>
    `;
  }

  const isLockedCuratorCase = !state.isCurator && CURATOR_ONLY_STATUSES.has(caseItem.workflowStatus);
  const quickMoveOptions = WORKFLOW_STATUSES.map((s) => {
    const selected = s === caseItem.workflowStatus ? "selected" : "";
    const disabled =
      !state.isCurator &&
      (CURATOR_ONLY_STATUSES.has(s) || isLockedCuratorCase) &&
      s !== caseItem.workflowStatus
        ? "disabled"
        : "";
    const suffix = disabled ? " (Curator only)" : "";
    return `<option value="${escapeHtml(s)}" ${selected} ${disabled}>${escapeHtml(s + suffix)}</option>`;
  }).join("");

  return `
    <article class="kanban-card" draggable="true" data-case-id="${caseItem.id}">
      <div class="card-top-row">
        <span class="card-id-badge">#${caseItem.id}</span>
        <div class="card-badges-group">
          <span class="card-status-badge ${statusClass}">${escapeHtml(caseItem.workflowStatus)}</span>
          ${curationHtml}
        </div>
      </div>

      <a href="/?id=${caseItem.id}" target="_blank" class="kanban-card-title" title="Open Case #${caseItem.id} in Casebook editor">
        ${escapeHtml(caseItem.projectTitle || "Untitled Case")}
      </a>

      ${assigneeHtml}

      <div class="card-timestamps-row">
        <div class="timestamp-item" title="Created: ${escapeHtml(fullCreated)}">
          <span class="timestamp-icon" aria-hidden="true">📅</span>
          <span class="timestamp-text">Created ${escapeHtml(relativeCreated)}</span>
        </div>
        <div class="timestamp-item" title="Last updated: ${escapeHtml(fullUpdated)}">
          <span class="timestamp-icon" aria-hidden="true">🕒</span>
          <span class="timestamp-text">Updated ${escapeHtml(relativeUpdated)}</span>
        </div>
      </div>

      <div class="card-actions-row">
        <a href="/?id=${caseItem.id}" target="_blank" class="btn-card-open" title="Open Case #${caseItem.id} in editor">
          Open &rarr;
        </a>
        <select class="card-quick-status-select" data-case-id="${caseItem.id}" aria-label="Workflow status for case ${caseItem.id}" title="Move case to a different workflow status">
          ${quickMoveOptions}
        </select>
      </div>
    </article>
  `;
}

function attachCardEventListeners() {
  document.querySelectorAll(".kanban-card").forEach((card) => {
    card.addEventListener("dragstart", handleCardDragStart);
    card.addEventListener("dragend", handleCardDragEnd);
  });
  document.querySelectorAll(".kanban-cards-list").forEach((list) => {
    list.addEventListener("dragover", handleListDragOver);
    list.addEventListener("dragleave", handleListDragLeave);
    list.addEventListener("drop", handleListDrop);
  });
  document.querySelectorAll(".card-quick-status-select").forEach((select) => {
    select.addEventListener("change", (e) => {
      const caseId = e.target.getAttribute("data-case-id");
      const newStatus = e.target.value;
      if (caseId && newStatus) updateCaseWorkflowStatus(caseId, newStatus);
    });
  });
}

function handleCardDragStart(e) {
  state.draggedCaseId = this.getAttribute("data-case-id");
  this.classList.add("is-dragging");
  e.dataTransfer.effectAllowed = "move";
  e.dataTransfer.setData("text/plain", state.draggedCaseId);
}

function handleCardDragEnd() {
  this.classList.remove("is-dragging");
  state.draggedCaseId = null;
  document.querySelectorAll(".kanban-cards-list").forEach((list) => {
    list.classList.remove("drag-over", "curator-locked");
  });
}

function handleListDragOver(e) {
  e.preventDefault();
  const targetStatus = this.getAttribute("data-status");
  if (!state.isCurator && CURATOR_ONLY_STATUSES.has(targetStatus)) {
    this.classList.add("curator-locked");
    e.dataTransfer.dropEffect = "none";
  } else {
    e.dataTransfer.dropEffect = "move";
  }
  this.classList.add("drag-over");
}

function handleListDragLeave() {
  this.classList.remove("drag-over", "curator-locked");
}

function handleListDrop(e) {
  e.preventDefault();
  this.classList.remove("drag-over", "curator-locked");
  const caseId = e.dataTransfer.getData("text/plain") || state.draggedCaseId;
  const newStatus = this.getAttribute("data-status");
  if (caseId && newStatus) updateCaseWorkflowStatus(caseId, newStatus);
}

function initColumnCollapseEvents() {
  document.querySelectorAll(".btn-toggle-col").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      toggleColumnCollapse(btn.getAttribute("data-toggle"));
    });
  });
  document.querySelectorAll(".column-collapsed-strip").forEach((strip) => {
    strip.addEventListener("click", () => {
      toggleColumnCollapse(strip.getAttribute("data-expand"), false);
    });
  });

  const toggleAllBtn = document.getElementById("kanbanToggleAllColsBtn");
  toggleAllBtn?.addEventListener("click", () => {
    const allCollapsed = WORKFLOW_STATUSES.every((s) => state.collapsedColumns.has(s));
    if (allCollapsed) {
      state.collapsedColumns.clear();
      toggleAllBtn.textContent = "Collapse All";
    } else {
      WORKFLOW_STATUSES.forEach((s) => state.collapsedColumns.add(s));
      toggleAllBtn.textContent = "Expand All";
    }
    persistCollapsedColumns();
    applyColumnCollapseStates();
  });
}

function toggleColumnCollapse(status, forceState) {
  if (forceState !== undefined) {
    if (forceState) state.collapsedColumns.add(status);
    else state.collapsedColumns.delete(status);
  } else if (state.collapsedColumns.has(status)) {
    state.collapsedColumns.delete(status);
  } else {
    state.collapsedColumns.add(status);
  }
  persistCollapsedColumns();
  applyColumnCollapseStates();
}

function applyColumnCollapseStates() {
  WORKFLOW_STATUSES.forEach((status) => {
    const col = document.querySelector(`.kanban-column[data-status="${status}"]`);
    if (col) col.classList.toggle("is-collapsed", state.collapsedColumns.has(status));
  });
  const toggleAllBtn = document.getElementById("kanbanToggleAllColsBtn");
  if (toggleAllBtn) {
    const allCollapsed = WORKFLOW_STATUSES.every((s) => state.collapsedColumns.has(s));
    toggleAllBtn.textContent = allCollapsed ? "Expand All" : "Collapse All";
  }
}

function initToolbarEventListeners() {
  const searchInput = document.getElementById("kanbanSearchInput");
  const clearBtn = document.getElementById("kanbanSearchClearBtn");
  searchInput?.addEventListener("input", (e) => {
    state.searchTerm = e.target.value;
    clearBtn?.classList.toggle("hidden", !state.searchTerm);
    renderKanbanBoard();
  });
  clearBtn?.addEventListener("click", () => {
    if (searchInput) searchInput.value = "";
    state.searchTerm = "";
    clearBtn.classList.add("hidden");
    renderKanbanBoard();
    searchInput?.focus();
  });
  document.getElementById("kanbanAssigneeFilter")?.addEventListener("change", (e) => {
    state.assigneeFilter = e.target.value;
    renderKanbanBoard();
  });
  document.getElementById("kanbanCurationFilter")?.addEventListener("change", (e) => {
    state.curationFilter = e.target.value;
    renderKanbanBoard();
  });
  document.getElementById("kanbanSortSelect")?.addEventListener("change", (e) => {
    state.sortBy = e.target.value;
    persistSortPreference();
    renderKanbanBoard();
  });
  document.getElementById("kanbanExportCsvBtn")?.addEventListener("click", () => downloadExport("csv"));
  document.getElementById("kanbanExportJsonBtn")?.addEventListener("click", () => downloadExport("json"));
  document.getElementById("kanbanRefreshBtn")?.addEventListener("click", () => {
    fetchAndRenderKanbanData();
    showToast("Refreshed case data.", "info");
  });
}

// ============================================================================
// PANEL 2: Filterable, Sortable Cases Table (Click Row -> Edit Modal)
// ============================================================================

function getFilteredCasesForTable() {
  return state.cases.filter((c) => {
    if (!matchesCaseSearch(c, state.casesSearch)) return false;
    if (
      state.casesStatusFilter !== "all" &&
      (c.workflowStatus || "").toLowerCase() !== state.casesStatusFilter.toLowerCase()
    ) {
      return false;
    }
    if (!matchesAssigneeFilter(c, state.casesAssigneeFilter)) return false;
    if (!matchesCurationFilter(c, state.casesCurationFilter)) return false;
    if (state.casesNextActionFilter !== "all") {
      const actions = Array.isArray(c.nextAction) ? c.nextAction : [];
      if (state.casesNextActionFilter === "none") {
        if (actions.length > 0) return false;
      } else if (!actions.includes(state.casesNextActionFilter)) {
        return false;
      }
    }
    return true;
  });
}

function renderCasesTable() {
  const tbody = document.getElementById("casesTableBody");
  const table = document.getElementById("casesTable");
  const statsBadge = document.getElementById("casesTableStatsBadge");
  const resetBtn = document.getElementById("casesResetFiltersBtn");
  if (!tbody || !table) return;

  const total = state.cases.length;
  const filtered = getFilteredCasesForTable();
  const isFiltered =
    Boolean(state.casesSearch) ||
    state.casesStatusFilter !== "all" ||
    state.casesAssigneeFilter !== "all" ||
    state.casesCurationFilter !== "all" ||
    state.casesNextActionFilter !== "all";

  if (statsBadge) {
    if (state.isLoading && total === 0) statsBadge.textContent = "Loading cases...";
    else if (isFiltered) statsBadge.textContent = `Showing ${filtered.length} of ${total} cases`;
    else statsBadge.textContent = `${total} case${total === 1 ? "" : "s"}`;
  }
  resetBtn?.classList.toggle("hidden", !isFiltered);

  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="10" class="table-empty-cell">${
      total === 0 ? "No cases found." : "No cases match the current filters."
    }</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered
    .map((c) => {
      const statusClass = `status-${(c.workflowStatus || "Nomination").toLowerCase().replace(/\s+/g, "-")}`;
      const curationHtml = c.curationDecision
        ? `<span class="${getCurationBadgeClass(c.curationDecision)}">${escapeHtml(c.curationDecision)}</span>`
        : `<span class="muted-dash">&ndash;</span>`;

      const assignedArr = Array.isArray(c.assignedTo) ? c.assignedTo : [];
      const assigneeText = assignedArr.map((u) => u.displayName || u.email).join(", ");
      const assigneeHtml = assigneeText
        ? `<span class="table-assignee-text">${escapeHtml(assigneeText)}</span>`
        : `<span class="table-assignee-text is-unassigned">Unassigned</span>`;

      const leadOrgs = Array.isArray(c.leadOrganisations) ? c.leadOrganisations : [];
      const leadOrgsText = leadOrgs.join(", ");
      const nextActions = Array.isArray(c.nextAction) ? c.nextAction : [];
      const nextActionsHtml =
        nextActions.length > 0
          ? `<div class="table-tag-list">${nextActions
              .map((a) => `<span class="table-mini-tag">${escapeHtml(a)}</span>`)
              .join("")}</div>`
          : `<span class="muted-dash">&ndash;</span>`;

      const pCount = Number(c.participantsCount || 0);
      const rCount = Number(c.resourcesCount || 0);
      const mCount = Number(c.messagesCount || 0);
      const totalContent = pCount + rCount + mCount;

      const updatedIso = c.updatedAt || c.createdAt || "";
      const updatedMs = updatedIso ? new Date(updatedIso).getTime() : "";

      const metaParts = [];
      if (c.startYear || c.endYear) {
        metaParts.push(
          c.startYear && c.endYear && c.startYear !== c.endYear
            ? `${c.startYear}–${c.endYear}`
            : String(c.startYear || c.endYear)
        );
      }
      if (c.projectStatus) metaParts.push(c.projectStatus);
      if (c.submitterName) metaParts.push(c.submitterName);

      return `
        <tr class="is-clickable" data-case-id="${c.id}">
          <td class="col-id" data-value="${c.id}">#${c.id}</td>
          <td class="col-title" data-value="${escapeHtml(c.projectTitle || "")}">
            <button type="button" class="table-row-trigger js-edit-case" data-case-id="${c.id}">
              ${escapeHtml(c.projectTitle || "Untitled Case")}
            </button>
            ${
              metaParts.length > 0
                ? `<div class="table-case-meta">${escapeHtml(metaParts.join(" · "))}</div>`
                : ""
            }
          </td>
          <td class="col-status" data-value="${escapeHtml(c.workflowStatus || "")}">
            <span class="card-status-badge ${statusClass}">${escapeHtml(c.workflowStatus || "Nomination")}</span>
          </td>
          <td class="col-curation" data-value="${escapeHtml(c.curationDecision || "")}">
            ${curationHtml}
          </td>
          <td class="col-assignee" data-value="${escapeHtml(assigneeText)}">
            ${assigneeHtml}
          </td>
          <td class="col-orgs" data-value="${escapeHtml(leadOrgsText)}">
            ${
              leadOrgsText
                ? `<span class="table-orgs-text" title="${escapeHtml(leadOrgsText)}">${escapeHtml(leadOrgsText)}</span>`
                : `<span class="muted-dash">&ndash;</span>`
            }
          </td>
          <td class="col-next-action" data-value="${escapeHtml(nextActions.join(", "))}">
            ${nextActionsHtml}
          </td>
          <td class="col-counts" data-value="${totalContent}">
            <span class="table-counts-badge" title="${pCount} participants, ${rCount} resources, ${mCount} messages">${pCount}P · ${rCount}R · ${mCount}M</span>
          </td>
          <td class="col-updated" data-value="${updatedMs}">
            ${formatUpdatedCellHtml(updatedIso, c.updatedByName)}
          </td>
          <td class="col-form-link">
            <a href="/?id=${c.id}" target="_blank" rel="noopener noreferrer" class="btn-card-open" title="Open Case #${c.id} in full form editor">
              Open &#8599;
            </a>
          </td>
        </tr>
      `;
    })
    .join("");

  reapplyCurrentTableSort(table);
}

function initCasesTableEvents() {
  const searchInput = document.getElementById("casesSearchInput");
  const clearBtn = document.getElementById("casesSearchClearBtn");
  const statusSelect = document.getElementById("casesStatusFilter");
  const assigneeSelect = document.getElementById("casesAssigneeFilter");
  const curationSelect = document.getElementById("casesCurationFilter");
  const nextActionSelect = document.getElementById("casesNextActionFilter");
  const resetBtn = document.getElementById("casesResetFiltersBtn");
  const tbody = document.getElementById("casesTableBody");

  searchInput?.addEventListener("input", (e) => {
    state.casesSearch = e.target.value;
    clearBtn?.classList.toggle("hidden", !state.casesSearch);
    renderCasesTable();
  });
  clearBtn?.addEventListener("click", () => {
    if (searchInput) searchInput.value = "";
    state.casesSearch = "";
    clearBtn.classList.add("hidden");
    renderCasesTable();
    searchInput?.focus();
  });
  statusSelect?.addEventListener("change", (e) => {
    state.casesStatusFilter = e.target.value;
    renderCasesTable();
  });
  assigneeSelect?.addEventListener("change", (e) => {
    state.casesAssigneeFilter = e.target.value;
    renderCasesTable();
  });
  curationSelect?.addEventListener("change", (e) => {
    state.casesCurationFilter = e.target.value;
    renderCasesTable();
  });
  nextActionSelect?.addEventListener("change", (e) => {
    state.casesNextActionFilter = e.target.value;
    renderCasesTable();
  });
  resetBtn?.addEventListener("click", () => {
    state.casesSearch = "";
    state.casesStatusFilter = "all";
    state.casesAssigneeFilter = "all";
    state.casesCurationFilter = "all";
    state.casesNextActionFilter = "all";
    if (searchInput) searchInput.value = "";
    clearBtn?.classList.add("hidden");
    if (statusSelect) statusSelect.value = "all";
    if (assigneeSelect) assigneeSelect.value = "all";
    if (curationSelect) curationSelect.value = "all";
    if (nextActionSelect) nextActionSelect.value = "all";
    renderCasesTable();
  });

  document.getElementById("casesExportCsvBtn")?.addEventListener("click", () => downloadExport("csv"));
  document.getElementById("casesExportJsonBtn")?.addEventListener("click", () => downloadExport("json"));
  document.getElementById("casesRefreshBtn")?.addEventListener("click", () => {
    fetchAndRenderKanbanData();
    showToast("Refreshed case data.", "info");
  });

  tbody?.addEventListener("click", (e) => {
    if (e.target.closest("a")) return;
    const tr = e.target.closest("tr[data-case-id]");
    if (tr) openCaseEditModal(Number(tr.getAttribute("data-case-id")));
  });
}

// ============================================================================
// PANEL 3: Organisations Table (Click Row -> Edit Modal)
// ============================================================================

async function loadOrganisationsData() {
  if (state.orgsLoading) return;
  state.orgsLoading = true;
  const tbody = document.getElementById("orgsTableBody");
  const statsBadge = document.getElementById("orgsStatsBadge");
  if (statsBadge) statsBadge.textContent = "Loading organisations...";
  if (tbody && !state.orgsLoaded) {
    tbody.innerHTML = `<tr><td colspan="7" class="table-empty-cell">Loading organisations...</td></tr>`;
  }

  try {
    const headers = await window.PaveAuth.getAuthHeaders();
    const orgRes = await fetch("/api/admin/organisations", { headers });

    if (!orgRes.ok) {
      const errData = await orgRes.json().catch(() => ({}));
      throw new Error(errData.error || `HTTP ${orgRes.status}`);
    }
    const orgData = await orgRes.json();
    state.organisations = Array.isArray(orgData.list) ? orgData.list : [];
    state.orgsLoaded = true;

    updateTabCountBadges();
    renderOrganisationsTable();
  } catch (err) {
    console.error("Failed to load organisations:", err);
    showToast(`Failed to load organisations: ${err.message}`, "error");
    if (statsBadge) statsBadge.textContent = "Error loading";
    if (tbody) {
      tbody.innerHTML = `<tr><td colspan="7" class="table-empty-cell">Failed to load organisations: ${escapeHtml(err.message)}</td></tr>`;
    }
  } finally {
    state.orgsLoading = false;
  }
}

function getFilteredOrganisations() {
  const query = (state.orgsSearch || "").trim().toLowerCase();
  return state.organisations.filter((org) => {
    if (query) {
      const nameMatch = (org.name || "").toLowerCase().includes(query);
      const webMatch = (org.website || "").toLowerCase().includes(query);
      const locMatch =
        Array.isArray(org.locations) &&
        org.locations.some((l) => (l.name || "").toLowerCase().includes(query));
      const idMatch = String(org.id).includes(query);
      if (!nameMatch && !webMatch && !locMatch && !idMatch) return false;
    }

    const types = Array.isArray(org.type) ? org.type : [];
    if (state.orgsTypeFilter === "none") {
      if (types.length > 0) return false;
    } else if (state.orgsTypeFilter !== "all") {
      if (!types.includes(state.orgsTypeFilter)) return false;
    }

    if (state.orgsQualityFilter === "missing-website" && (org.website || "").trim()) return false;
    if (
      state.orgsQualityFilter === "missing-location" &&
      Array.isArray(org.locations) &&
      org.locations.length > 0
    ) {
      return false;
    }
    if (state.orgsQualityFilter === "unused" && Number(org.caseCount || 0) > 0) return false;

    return true;
  });
}

function renderOrganisationsTable() {
  const tbody = document.getElementById("orgsTableBody");
  const table = document.getElementById("orgsTable");
  const statsBadge = document.getElementById("orgsStatsBadge");
  if (!tbody || !table || !state.orgsLoaded) return;

  const total = state.organisations.length;
  const filtered = getFilteredOrganisations();
  const isFiltered =
    Boolean(state.orgsSearch) ||
    state.orgsTypeFilter !== "all" ||
    state.orgsQualityFilter !== "all";

  if (statsBadge) {
    statsBadge.textContent = isFiltered
      ? `Showing ${filtered.length} of ${total} organisations`
      : `${total} organisation${total === 1 ? "" : "s"}`;
  }

  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="table-empty-cell">${
      total === 0 ? "No organisations yet." : "No organisations match the current filters."
    }</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered
    .map((org) => {
      const types = Array.isArray(org.type) ? org.type : [];
      const mainLoc = Array.isArray(org.locations) && org.locations.length > 0 ? org.locations[0] : null;
      const safeUrl = isSafeHttpUrl(org.website);
      const displayUrl = safeUrl ? org.website.replace(/^https?:\/\//i, "").replace(/\/$/, "") : "";
      const typesHtml =
        types.length > 0
          ? `<div class="table-tag-list">${types
              .map((t) => `<span class="table-mini-tag">${escapeHtml(t)}</span>`)
              .join("")}</div>`
          : `<span class="muted-dash">&ndash;</span>`;
      const updatedIso = org.updatedAt || org.createdAt || "";
      const updatedMs = updatedIso ? new Date(updatedIso).getTime() : "";

      return `
        <tr class="is-clickable" data-org-id="${org.id}">
          <td class="col-id" data-value="${org.id}">#${org.id}</td>
          <td class="col-org-name" data-value="${escapeHtml(org.name || "")}">
            <button type="button" class="table-row-trigger js-edit-org" data-org-id="${org.id}">
              ${escapeHtml(org.name || "Untitled Organisation")}
            </button>
          </td>
          <td class="col-org-website" data-value="${escapeHtml(org.website || "")}">
            ${
              safeUrl
                ? `<a href="${escapeHtml(org.website)}" target="_blank" rel="noopener noreferrer" class="table-link-ext">${escapeHtml(displayUrl)} &#8599;</a>`
                : `<span class="muted-dash">&ndash;</span>`
            }
          </td>
          <td class="col-org-type" data-value="${escapeHtml(types.join(", "))}">
            ${typesHtml}
          </td>
          <td class="col-org-location" data-value="${escapeHtml(mainLoc?.name || "")}">
            ${
              mainLoc
                ? `${escapeHtml(mainLoc.name)}${mainLoc.countryCode ? ` <span class="table-cc-badge">${escapeHtml(mainLoc.countryCode)}</span>` : ""}`
                : `<span class="muted-dash">&ndash;</span>`
            }
          </td>
          <td class="col-counts" data-value="${Number(org.caseCount || 0)}">
            ${
              Number(org.caseCount || 0) > 0
                ? `<span class="table-counts-badge">${Number(org.caseCount)}</span>`
                : `<span class="usage-zero">0</span>`
            }
          </td>
          <td class="col-updated" data-value="${updatedMs}">
            ${formatUpdatedCellHtml(updatedIso)}
          </td>
        </tr>
      `;
    })
    .join("");

  reapplyCurrentTableSort(table);
}

function initOrgsTableEvents() {
  const newOrgTypes = document.getElementById("newOrgTypes");
  if (newOrgTypes) {
    newOrgTypes.innerHTML = ORG_TYPE_OPTIONS.map(
      (t) =>
        `<label class="org-type-pill"><input type="checkbox" value="${escapeHtml(t)}"><span>${escapeHtml(t)}</span></label>`
    ).join("");
  }

  newOrgLocPicker = createSingleLocationPicker({
    pickerEl: document.getElementById("newOrgLocPicker"),
    tagsEl: document.getElementById("newOrgLocTags"),
    searchBoxEl: document.getElementById("newOrgLocSearchBox"),
    inputEl: document.getElementById("newOrgLocInput"),
    dropdownEl: document.getElementById("newOrgLocDropdown"),
  });

  const searchInput = document.getElementById("orgsSearchInput");
  const clearBtn = document.getElementById("orgsSearchClearBtn");
  const createPanel = document.getElementById("orgsCreatePanel");
  const createForm = document.getElementById("orgsCreateForm");
  const errEl = document.getElementById("newOrgError");

  searchInput?.addEventListener("input", (e) => {
    state.orgsSearch = e.target.value;
    clearBtn?.classList.toggle("hidden", !state.orgsSearch);
    renderOrganisationsTable();
  });
  clearBtn?.addEventListener("click", () => {
    if (searchInput) searchInput.value = "";
    state.orgsSearch = "";
    clearBtn.classList.add("hidden");
    renderOrganisationsTable();
    searchInput?.focus();
  });
  document.getElementById("orgsTypeFilter")?.addEventListener("change", (e) => {
    state.orgsTypeFilter = e.target.value;
    renderOrganisationsTable();
  });
  document.getElementById("orgsQualityFilter")?.addEventListener("change", (e) => {
    state.orgsQualityFilter = e.target.value;
    renderOrganisationsTable();
  });
  document.getElementById("orgsRefreshBtn")?.addEventListener("click", () => {
    loadOrganisationsData();
    showToast("Refreshed organisations.", "info");
  });

  document.getElementById("orgsAddToggleBtn")?.addEventListener("click", () => {
    const isHidden = createPanel?.classList.toggle("hidden");
    if (!isHidden) {
      document.getElementById("newOrgName")?.focus();
    }
  });
  document.getElementById("newOrgCancelBtn")?.addEventListener("click", () => {
    createPanel?.classList.add("hidden");
    createForm?.reset();
    newOrgLocPicker?.reset();
    errEl?.classList.add("hidden");
  });

  createForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const submitBtn = document.getElementById("newOrgSubmitBtn");
    const name = document.getElementById("newOrgName")?.value.trim() || "";
    const website = document.getElementById("newOrgWebsite")?.value.trim() || "";
    const mainLocation = newOrgLocPicker?.getValue() || null;
    const type = Array.from(newOrgTypes?.querySelectorAll("input:checked") || []).map((el) => el.value);

    errEl?.classList.add("hidden");
    if (submitBtn) submitBtn.disabled = true;

    try {
      const headers = await window.PaveAuth.getAuthHeaders({ "Content-Type": "application/json" });
      const res = await fetch("/api/admin/organisations", {
        method: "POST",
        headers,
        body: JSON.stringify({
          name,
          website,
          type,
          mainLocation,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

      state.organisations.push(data.organisation);
      syncNewLocationIntoState(data.organisation?.locations?.[0]);
      updateTabCountBadges();
      renderOrganisationsTable();
      createForm.reset();
      newOrgLocPicker?.reset();
      createPanel?.classList.add("hidden");
      showToast(`Created organisation "${data.organisation.name}".`, "success");
    } catch (err) {
      if (errEl) {
        errEl.textContent = err.message;
        errEl.classList.remove("hidden");
      }
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  document.getElementById("orgsTableBody")?.addEventListener("click", (e) => {
    if (e.target.closest("a")) return;
    const tr = e.target.closest("tr[data-org-id]");
    if (tr) openOrgEditModal(Number(tr.getAttribute("data-org-id")));
  });
}

// ============================================================================
// PANEL 4: Locations Table (Click Row -> Edit Modal)
// ============================================================================

async function loadLocationsData() {
  if (state.locsLoading) return;
  state.locsLoading = true;
  const tbody = document.getElementById("locsTableBody");
  const statsBadge = document.getElementById("locsStatsBadge");
  if (statsBadge) statsBadge.textContent = "Loading locations...";
  if (tbody && !state.locsLoaded) {
    tbody.innerHTML = `<tr><td colspan="7" class="table-empty-cell">Loading locations...</td></tr>`;
  }

  try {
    const headers = await window.PaveAuth.getAuthHeaders();
    const res = await fetch("/api/admin/locations", { headers });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || `HTTP ${res.status}`);
    }
    const data = await res.json();
    state.locations = Array.isArray(data.list) ? data.list : [];
    state.locsLoaded = true;
    populateCountryFilterOptions();
    updateTabCountBadges();
    renderLocationsTable();
  } catch (err) {
    console.error("Failed to load locations:", err);
    showToast(`Failed to load locations: ${err.message}`, "error");
    if (statsBadge) statsBadge.textContent = "Error loading";
    if (tbody) {
      tbody.innerHTML = `<tr><td colspan="7" class="table-empty-cell">Failed to load locations: ${escapeHtml(err.message)}</td></tr>`;
    }
  } finally {
    state.locsLoading = false;
  }
}

function populateCountryFilterOptions() {
  const select = document.getElementById("locsCountryFilter");
  if (!select) return;
  const prev = state.locsCountryFilter;
  const codes = new Set();
  state.locations.forEach((loc) => {
    if (loc.countryCode) codes.add(loc.countryCode.toUpperCase());
  });
  const sorted = Array.from(codes).sort((a, b) => textCollator.compare(a, b));
  select.innerHTML = `<option value="all">All Countries</option><option value="none">No Country Code</option>`;
  sorted.forEach((code) => {
    const opt = document.createElement("option");
    opt.value = code;
    opt.textContent = code;
    select.appendChild(opt);
  });
  select.value = prev;
}

function getFilteredLocations() {
  const query = (state.locsSearch || "").trim().toLowerCase();
  return state.locations.filter((loc) => {
    if (query) {
      const nameMatch = (loc.name || "").toLowerCase().includes(query);
      const ccMatch = (loc.countryCode || "").toLowerCase().includes(query);
      const idMatch = String(loc.id).includes(query);
      if (!nameMatch && !ccMatch && !idMatch) return false;
    }

    if (state.locsCountryFilter === "none") {
      if ((loc.countryCode || "").trim() !== "") return false;
    } else if (state.locsCountryFilter !== "all") {
      if ((loc.countryCode || "").toUpperCase() !== state.locsCountryFilter) return false;
    }

    if (state.locsQualityFilter === "missing-coords") {
      if (loc.latitude !== null && loc.longitude !== null) return false;
    } else if (state.locsQualityFilter === "missing-country") {
      if ((loc.countryCode || "").trim() !== "") return false;
    } else if (state.locsQualityFilter === "unused") {
      if (Number(loc.totalUsage || 0) > 0) return false;
    }

    return true;
  });
}

function renderLocationsTable() {
  const tbody = document.getElementById("locsTableBody");
  const table = document.getElementById("locsTable");
  const statsBadge = document.getElementById("locsStatsBadge");
  if (!tbody || !table || !state.locsLoaded) return;

  const total = state.locations.length;
  const filtered = getFilteredLocations();
  const isFiltered =
    Boolean(state.locsSearch) ||
    state.locsCountryFilter !== "all" ||
    state.locsQualityFilter !== "all";

  if (statsBadge) {
    statsBadge.textContent = isFiltered
      ? `Showing ${filtered.length} of ${total} locations`
      : `${total} location${total === 1 ? "" : "s"}`;
  }

  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="table-empty-cell">${
      total === 0 ? "No locations yet." : "No locations match the current filters."
    }</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered
    .map((loc) => {
      const hasLat = loc.latitude !== null && loc.latitude !== undefined;
      const hasLon = loc.longitude !== null && loc.longitude !== undefined;
      const latDisplay = hasLat ? Number(loc.latitude).toFixed(4) : "";
      const lonDisplay = hasLon ? Number(loc.longitude).toFixed(4) : "";
      const cCount = Number(loc.caseCount || 0);
      const oCount = Number(loc.orgCount || 0);
      const pCount = Number(loc.participantCount || 0);
      const totalUsage = Number(loc.totalUsage || cCount + oCount + pCount);
      const updatedIso = loc.updatedAt || loc.createdAt || "";
      const updatedMs = updatedIso ? new Date(updatedIso).getTime() : "";

      return `
        <tr class="is-clickable" data-loc-id="${loc.id}">
          <td class="col-id" data-value="${loc.id}">#${loc.id}</td>
          <td class="col-loc-name" data-value="${escapeHtml(loc.name || "")}">
            <button type="button" class="table-row-trigger js-edit-loc" data-loc-id="${loc.id}">
              ${escapeHtml(loc.name || "Unnamed Location")}
            </button>
          </td>
          <td class="col-loc-cc" data-value="${escapeHtml(loc.countryCode || "")}">
            ${
              loc.countryCode
                ? `<span class="table-cc-badge">${escapeHtml(loc.countryCode.toUpperCase())}</span>`
                : `<span class="muted-dash">&ndash;</span>`
            }
          </td>
          <td class="col-loc-coord" data-value="${hasLat ? loc.latitude : ""}">
            ${hasLat ? `<span class="table-coord-text">${escapeHtml(latDisplay)}</span>` : `<span class="muted-dash">&ndash;</span>`}
          </td>
          <td class="col-loc-coord" data-value="${hasLon ? loc.longitude : ""}">
            ${hasLon ? `<span class="table-coord-text">${escapeHtml(lonDisplay)}</span>` : `<span class="muted-dash">&ndash;</span>`}
          </td>
          <td class="col-loc-usage" data-value="${totalUsage}">
            ${
              totalUsage > 0
                ? `<span class="table-counts-badge" title="${cCount} cases, ${oCount} organisations, ${pCount} participants">${cCount}C · ${oCount}O · ${pCount}P</span>`
                : `<span class="usage-zero">Unused</span>`
            }
          </td>
          <td class="col-updated" data-value="${updatedMs}">
            ${formatUpdatedCellHtml(updatedIso)}
          </td>
        </tr>
      `;
    })
    .join("");

  reapplyCurrentTableSort(table);
}

function initLocsTableEvents() {
  const searchInput = document.getElementById("locsSearchInput");
  const clearBtn = document.getElementById("locsSearchClearBtn");
  const createPanel = document.getElementById("locsCreatePanel");
  const createForm = document.getElementById("locsCreateForm");
  const geoCreateBtn = document.getElementById("newLocGeocodeBtn");
  const errEl = document.getElementById("newLocError");

  searchInput?.addEventListener("input", (e) => {
    state.locsSearch = e.target.value;
    clearBtn?.classList.toggle("hidden", !state.locsSearch);
    renderLocationsTable();
  });
  clearBtn?.addEventListener("click", () => {
    if (searchInput) searchInput.value = "";
    state.locsSearch = "";
    clearBtn.classList.add("hidden");
    renderLocationsTable();
    searchInput?.focus();
  });
  document.getElementById("locsCountryFilter")?.addEventListener("change", (e) => {
    state.locsCountryFilter = e.target.value;
    renderLocationsTable();
  });
  document.getElementById("locsQualityFilter")?.addEventListener("change", (e) => {
    state.locsQualityFilter = e.target.value;
    renderLocationsTable();
  });
  document.getElementById("locsRefreshBtn")?.addEventListener("click", () => {
    loadLocationsData();
    showToast("Refreshed locations.", "info");
  });

  document.getElementById("locsAddToggleBtn")?.addEventListener("click", () => {
    const isHidden = createPanel?.classList.toggle("hidden");
    if (!isHidden) document.getElementById("newLocName")?.focus();
  });
  document.getElementById("newLocCancelBtn")?.addEventListener("click", () => {
    createPanel?.classList.add("hidden");
    createForm?.reset();
    errEl?.classList.add("hidden");
  });

  geoCreateBtn?.addEventListener("click", async () => {
    const name = document.getElementById("newLocName")?.value.trim() || "";
    const ccInput = document.getElementById("newLocCountry");
    const latInput = document.getElementById("newLocLat");
    const lonInput = document.getElementById("newLocLon");
    errEl?.classList.add("hidden");
    if (!name) {
      if (errEl) {
        errEl.textContent = "Enter a location name before geocoding.";
        errEl.classList.remove("hidden");
      }
      return;
    }
    geoCreateBtn.disabled = true;
    try {
      const params = new URLSearchParams({ q: name, geocode: "1" });
      if (ccInput?.value.trim()) params.set("cc", ccInput.value.trim());
      const res = await fetch(`/api/locations?${params.toString()}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.geocoded || data.geocoded.latitude === null) {
        throw new Error("Could not find coordinates for that location.");
      }
      if (latInput) latInput.value = String(data.geocoded.latitude);
      if (lonInput) lonInput.value = String(data.geocoded.longitude);
      if (ccInput && !ccInput.value.trim() && data.geocoded.countryCode) {
        ccInput.value = data.geocoded.countryCode;
      }
    } catch (err) {
      if (errEl) {
        errEl.textContent = err.message;
        errEl.classList.remove("hidden");
      }
    } finally {
      geoCreateBtn.disabled = false;
    }
  });

  createForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const submitBtn = document.getElementById("newLocSubmitBtn");
    const name = document.getElementById("newLocName")?.value.trim() || "";
    const countryCode = (document.getElementById("newLocCountry")?.value.trim() || "").toUpperCase();
    const latRaw = document.getElementById("newLocLat")?.value.trim() ?? "";
    const lonRaw = document.getElementById("newLocLon")?.value.trim() ?? "";

    errEl?.classList.add("hidden");
    if (submitBtn) submitBtn.disabled = true;

    try {
      const headers = await window.PaveAuth.getAuthHeaders({ "Content-Type": "application/json" });
      const res = await fetch("/api/admin/locations", {
        method: "POST",
        headers,
        body: JSON.stringify({
          name,
          countryCode,
          latitude: latRaw === "" ? null : Number(latRaw),
          longitude: lonRaw === "" ? null : Number(lonRaw),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

      state.locations.push(data.location);
      populateCountryFilterOptions();
      updateTabCountBadges();
      renderLocationsTable();
      createForm.reset();
      createPanel?.classList.add("hidden");
      showToast(`Created location "${data.location.name}".`, "success");
    } catch (err) {
      if (errEl) {
        errEl.textContent = err.message;
        errEl.classList.remove("hidden");
      }
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  document.getElementById("locsTableBody")?.addEventListener("click", (e) => {
    if (e.target.closest("a")) return;
    const tr = e.target.closest("tr[data-loc-id]");
    if (tr) openLocEditModal(Number(tr.getAttribute("data-loc-id")));
  });
}

// ============================================================================
// MODAL 1: Edit Case Dialog
// ============================================================================

function readCaseModalValues() {
  const checkedAssignees = Array.from(
    document.querySelectorAll('#editCaseAssignees input[type="checkbox"]:checked')
  )
    .map((el) => el.value)
    .sort();
  const checkedActions = Array.from(
    document.querySelectorAll('#editCaseNextActions input[type="checkbox"]:checked')
  )
    .map((el) => el.value)
    .sort();
  return {
    projectTitle: document.getElementById("editCaseTitle")?.value.trim() || "",
    projectUrl: document.getElementById("editCaseUrl")?.value.trim() || "",
    projectStatus: document.getElementById("editCaseProjectStatus")?.value || "",
    startYear: document.getElementById("editCaseStartYear")?.value.trim() || "",
    endYear: document.getElementById("editCaseEndYear")?.value.trim() || "",
    workflowStatus: document.getElementById("editCaseWorkflowStatus")?.value || "",
    curationDecision: document.getElementById("editCaseCuration")?.value || "",
    levelOfEngagement: document.getElementById("editCaseEngagement")?.value || "",
    outreachEmail: document.getElementById("editCaseOutreachEmail")?.value.trim() || "",
    researchJournalNotes: document.getElementById("editCaseJournal")?.value || "",
    assignedTo: checkedAssignees,
    nextAction: checkedActions,
  };
}

function isCaseModalDirty() {
  if (!caseModalState.snapshot || caseModalState.isHydrating) return false;
  return JSON.stringify(readCaseModalValues()) !== JSON.stringify(caseModalState.snapshot);
}

function populateCaseModalControls(caseData) {
  document.getElementById("editCaseTitle").value = caseData.projectTitle || "";
  document.getElementById("editCaseUrl").value = caseData.projectUrl || "";
  document.getElementById("editCaseProjectStatus").value = caseData.projectStatus || "";
  document.getElementById("editCaseStartYear").value =
    caseData.startYear !== null && caseData.startYear !== undefined ? String(caseData.startYear) : "";
  document.getElementById("editCaseEndYear").value =
    caseData.endYear !== null && caseData.endYear !== undefined ? String(caseData.endYear) : "";
  document.getElementById("editCaseEngagement").value = caseData.levelOfEngagement || "";
  document.getElementById("editCaseOutreachEmail").value = caseData.outreachEmail || "";
  document.getElementById("editCaseJournal").value = caseData.researchJournalNotes || "";

  // Workflow Status (respect curator lock)
  const wfSelect = document.getElementById("editCaseWorkflowStatus");
  const currentWf = caseData.workflowStatus || "Nomination";
  const isLockedCurator = !state.isCurator && CURATOR_ONLY_STATUSES.has(currentWf);
  wfSelect.innerHTML = WORKFLOW_STATUSES.map((s) => {
    const selected = s === currentWf ? "selected" : "";
    const disabled =
      !state.isCurator && (CURATOR_ONLY_STATUSES.has(s) || isLockedCurator) && s !== currentWf
        ? "disabled"
        : "";
    return `<option value="${escapeHtml(s)}" ${selected} ${disabled}>${escapeHtml(
      s + (disabled ? " (Curator only)" : "")
    )}</option>`;
  }).join("");

  // Curation Decision (curator-only)
  const curSelect = document.getElementById("editCaseCuration");
  const curHint = document.getElementById("editCaseCurationHint");
  const currentCur = caseData.curationDecision || "";
  curSelect.innerHTML = [
    `<option value="">(Undecided)</option>`,
    ...CURATION_OPTIONS.map(
      (opt) => `<option value="${escapeHtml(opt)}" ${opt === currentCur ? "selected" : ""}>${escapeHtml(opt)}</option>`
    ),
  ].join("");
  curSelect.disabled = !state.isCurator;
  curHint?.classList.toggle("hidden", state.isCurator);

  // Assignees pills
  const assignedIds = new Set(
    (Array.isArray(caseData.assignedTo) ? caseData.assignedTo : [])
      .map((u) => (typeof u === "string" ? u : u?.id))
      .filter(Boolean)
  );
  const assigneesEl = document.getElementById("editCaseAssignees");
  const users = getSortedAssignableUsers();
  assigneesEl.innerHTML =
    users.length > 0
      ? users
          .map((u) => {
            const checked = assignedIds.has(u.id) ? "checked" : "";
            return `<label class="org-type-pill"><input type="checkbox" value="${escapeHtml(u.id)}" ${checked}><span>${escapeHtml(u.displayName || u.email)}</span></label>`;
          })
          .join("")
      : `<span class="dialog-meta-note">No assignable users loaded.</span>`;

  // Next Action pills
  const activeActions = new Set(Array.isArray(caseData.nextAction) ? caseData.nextAction : []);
  const allActions = [...new Set([...NEXT_ACTION_OPTIONS, ...activeActions])];
  document.getElementById("editCaseNextActions").innerHTML = allActions
    .map((a) => {
      const checked = activeActions.has(a) ? "checked" : "";
      return `<label class="org-type-pill"><input type="checkbox" value="${escapeHtml(a)}" ${checked}><span>${escapeHtml(a)}</span></label>`;
    })
    .join("");

  // Submitter Edit Link
  const editLinkRow = document.getElementById("editCaseEditLinkRow");
  const editLinkInput = document.getElementById("editCaseSubmitterLink");
  if (caseData.editKey) {
    editLinkInput.value = `${state.publicFormOrigin}/?id=${caseData.id}&editkey=${encodeURIComponent(caseData.editKey)}`;
    editLinkRow.classList.remove("hidden");
  } else {
    editLinkInput.value = "";
    editLinkRow.classList.add("hidden");
  }
}

async function openCaseEditModal(caseId) {
  const summary = state.cases.find((c) => Number(c.id) === Number(caseId));
  if (!summary) return;

  const token = ++caseModalState.requestToken;
  caseModalState = {
    id: summary.id,
    version: summary.version,
    snapshot: null,
    requestToken: token,
    isHydrating: true,
  };

  document.getElementById("caseEditIdBadge").textContent = `#${summary.id}`;
  document.getElementById("caseEditFullFormLink").href = `/?id=${summary.id}`;
  document.getElementById("caseEditError").classList.add("hidden");
  document.getElementById("caseEditLoading").classList.remove("hidden");
  document.getElementById("caseEditSaveBtn").disabled = true;

  populateCaseModalControls(summary);
  dialogControllers.case?.open();

  try {
    const headers = await window.PaveAuth.getAuthHeaders();
    const res = await fetch(`/api/case?id=${encodeURIComponent(summary.id)}`, { headers });
    const data = await res.json().catch(() => ({}));
    if (token !== caseModalState.requestToken) return;
    if (!res.ok || !data.case) {
      throw new Error(data.error || `Failed to load case #${summary.id} (HTTP ${res.status})`);
    }

    if (Array.isArray(data.staff?.assignableUsers)) {
      state.assignableUsers = data.staff.assignableUsers;
    }

    const full = data.case;
    caseModalState.version = Number(full.version || summary.version || 1);
    populateCaseModalControls(full);
    caseModalState.snapshot = readCaseModalValues();
    caseModalState.isHydrating = false;
    document.getElementById("caseEditSaveBtn").disabled = false;
  } catch (err) {
    if (token !== caseModalState.requestToken) return;
    caseModalState.isHydrating = false;
    const errEl = document.getElementById("caseEditError");
    errEl.textContent = err.message;
    errEl.classList.remove("hidden");
  } finally {
    if (token === caseModalState.requestToken) {
      document.getElementById("caseEditLoading").classList.add("hidden");
    }
  }
}

function initCaseEditModal() {
  const dialog = document.getElementById("caseEditDialog");
  const form = document.getElementById("caseEditForm");
  const errEl = document.getElementById("caseEditError");
  const saveBtn = document.getElementById("caseEditSaveBtn");

  dialogControllers.case = initModalDialogController(dialog, {
    isDirtyCheck: isCaseModalDirty,
    onReset() {
      caseModalState.requestToken++;
      caseModalState.id = null;
      caseModalState.version = null;
      caseModalState.snapshot = null;
      caseModalState.isHydrating = false;
      errEl?.classList.add("hidden");
      document.getElementById("caseEditLoading")?.classList.add("hidden");
    },
  });

  form?.addEventListener("input", () => dialogControllers.case?.syncDirtyState());
  form?.addEventListener("change", () => dialogControllers.case?.syncDirtyState());

  // "+ Add entry" research journal prompt (matches main form's Workflow tab convention)
  document.getElementById("editCaseAddJournalBtn")?.addEventListener("click", () => {
    const textarea = document.getElementById("editCaseJournal");
    if (!textarea) return;
    const today = new Date().toISOString().slice(0, 10);
    const userId = state.currentUser?.email || state.currentUser?.displayName || "staff";
    const prefix = `${today} (${userId}): \n\n---\n\n`;
    textarea.value = prefix + textarea.value;
    textarea.focus();
    const cursorPos = `${today} (${userId}): `.length;
    textarea.setSelectionRange(cursorPos, cursorPos);
    dialogControllers.case?.syncDirtyState();
  });

  document.getElementById("editCaseCopyLinkBtn")?.addEventListener("click", async () => {
    const linkVal = document.getElementById("editCaseSubmitterLink")?.value || "";
    if (!linkVal) return;
    try {
      await navigator.clipboard.writeText(linkVal);
      showToast("Copied submitter edit link.", "success");
    } catch {
      showToast("Could not copy automatically — please copy from the box.", "error");
    }
  });

  form?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!caseModalState.id || !caseModalState.snapshot) return;

    const curr = readCaseModalValues();
    const snap = caseModalState.snapshot;
    errEl.classList.add("hidden");

    if (!curr.projectTitle) {
      errEl.textContent = "Project Title is required.";
      errEl.classList.remove("hidden");
      document.getElementById("editCaseTitle")?.focus();
      return;
    }

    // Build field-level diff payload so untouched/restricted fields are never sent
    const payload = {
      caseId: caseModalState.id,
      scopes: ["case"],
      expectedVersion: caseModalState.version,
    };

    const scalarFields = [
      "projectTitle",
      "projectUrl",
      "projectStatus",
      "startYear",
      "endYear",
      "levelOfEngagement",
      "outreachEmail",
      "researchJournalNotes",
    ];
    let changedCount = 0;
    for (const key of scalarFields) {
      if (curr[key] !== snap[key]) {
        if (key === "startYear" || key === "endYear") {
          payload[key] = curr[key] === "" ? null : Number(curr[key]);
        } else {
          payload[key] = curr[key] === "" ? null : curr[key];
        }
        changedCount++;
      }
    }

    if (curr.workflowStatus !== snap.workflowStatus) {
      payload.workflowStatus = curr.workflowStatus;
      changedCount++;
    }
    if (state.isCurator && curr.curationDecision !== snap.curationDecision) {
      payload.curationDecision = curr.curationDecision || null;
      changedCount++;
    }
    if (JSON.stringify(curr.nextAction) !== JSON.stringify(snap.nextAction)) {
      payload.nextAction = curr.nextAction;
      changedCount++;
    }
    if (JSON.stringify(curr.assignedTo) !== JSON.stringify(snap.assignedTo)) {
      payload.assignedTo = curr.assignedTo;
      changedCount++;
    }

    if (changedCount === 0) {
      dialogControllers.case?.forceClose("noop");
      return;
    }

    saveBtn.disabled = true;
    saveBtn.textContent = "Saving...";

    try {
      const headers = await window.PaveAuth.getAuthHeaders({ "Content-Type": "application/json" });
      const res = await fetch("/api/submit", {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));

      if (res.status === 409) {
        errEl.textContent = data.error || "Conflict: another user updated this case. Reloading board...";
        errEl.classList.remove("hidden");
        await fetchAndRenderKanbanData();
        return;
      }

      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

      // Sync updated values into local state
      const target = state.cases.find((c) => Number(c.id) === Number(caseModalState.id));
      if (target) {
        target.projectTitle = curr.projectTitle;
        target.projectStatus = curr.projectStatus || null;
        target.startYear = curr.startYear === "" ? null : Number(curr.startYear);
        target.endYear = curr.endYear === "" ? null : Number(curr.endYear);
        target.workflowStatus = curr.workflowStatus || target.workflowStatus;
        if (state.isCurator) target.curationDecision = curr.curationDecision || null;
        target.outreachEmail = curr.outreachEmail || null;
        target.nextAction = curr.nextAction;
        const users = getSortedAssignableUsers();
        target.assignedTo = curr.assignedTo
          .map((id) => users.find((u) => u.id === id))
          .filter(Boolean);
        target.version = data.version || target.version + 1;
        target.updatedAt = new Date().toISOString();
        target.updatedByName = state.currentUser?.displayName || state.currentUser?.email || target.updatedByName;
      }

      populateNextActionFilterOptions();
      renderKanbanBoard();
      renderCasesTable();
      const savedId = caseModalState.id;
      caseModalState.snapshot = readCaseModalValues();
      dialogControllers.case?.forceClose("saved");
      showToast(`Saved case #${savedId}.`, "success");
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove("hidden");
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = "Save Changes";
    }
  });
}

// ============================================================================
// MODAL 2: Edit Organisation Dialog
// ============================================================================

function readOrgModalValues() {
  const loc = editOrgLocPicker?.getValue() || null;
  return {
    name: document.getElementById("editOrgName")?.value.trim() || "",
    website: document.getElementById("editOrgWebsite")?.value.trim() || "",
    mainLocation: loc
      ? {
          id: loc.id ?? null,
          name: loc.name || "",
          latitude: loc.latitude ?? null,
          longitude: loc.longitude ?? null,
          countryCode: loc.countryCode || "",
        }
      : null,
    type: Array.from(document.querySelectorAll('#editOrgTypes input[type="checkbox"]:checked'))
      .map((el) => el.value)
      .sort(),
  };
}

function isOrgModalDirty() {
  if (!orgModalState.snapshot) return false;
  return JSON.stringify(readOrgModalValues()) !== JSON.stringify(orgModalState.snapshot);
}

function syncOrgModalWebsitePreview() {
  const val = document.getElementById("editOrgWebsite")?.value.trim() || "";
  const link = document.getElementById("editOrgWebsiteLink");
  if (!link) return;
  const valid = isSafeHttpUrl(val);
  link.href = valid ? val : "#";
  link.classList.toggle("is-empty", !valid);
}

function openOrgEditModal(orgId) {
  const org = state.organisations.find((o) => Number(o.id) === Number(orgId));
  if (!org) return;

  orgModalState.id = org.id;
  document.getElementById("orgEditIdBadge").textContent = `#${org.id}`;
  document.getElementById("orgEditError").classList.add("hidden");
  document.getElementById("editOrgName").value = org.name || "";
  document.getElementById("editOrgWebsite").value = org.website || "";
  syncOrgModalWebsitePreview();

  const mainLoc = Array.isArray(org.locations) && org.locations.length > 0 ? org.locations[0] : null;
  editOrgLocPicker?.setValue(mainLoc);

  const activeTypes = new Set(Array.isArray(org.type) ? org.type : []);
  document.getElementById("editOrgTypes").innerHTML = ORG_TYPE_OPTIONS.map((t) => {
    const checked = activeTypes.has(t) ? "checked" : "";
    return `<label class="org-type-pill"><input type="checkbox" value="${escapeHtml(t)}" ${checked}><span>${escapeHtml(t)}</span></label>`;
  }).join("");

  const caseCount = Number(org.caseCount || 0);
  document.getElementById("editOrgMeta").textContent =
    caseCount > 0 ? `Linked to ${caseCount} case${caseCount === 1 ? "" : "s"}.` : "Not currently linked to any cases.";

  orgModalState.snapshot = readOrgModalValues();
  dialogControllers.org?.open();
}

function initOrgEditModal() {
  const dialog = document.getElementById("orgEditDialog");
  const form = document.getElementById("orgEditForm");
  const errEl = document.getElementById("orgEditError");
  const saveBtn = document.getElementById("orgEditSaveBtn");

  editOrgLocPicker = createSingleLocationPicker({
    pickerEl: document.getElementById("editOrgLocPicker"),
    tagsEl: document.getElementById("editOrgLocTags"),
    searchBoxEl: document.getElementById("editOrgLocSearchBox"),
    inputEl: document.getElementById("editOrgLocInput"),
    dropdownEl: document.getElementById("editOrgLocDropdown"),
    onChange: () => dialogControllers.org?.syncDirtyState(),
  });

  dialogControllers.org = initModalDialogController(dialog, {
    isDirtyCheck: isOrgModalDirty,
    onReset() {
      orgModalState = { id: null, snapshot: null };
      editOrgLocPicker?.reset();
      errEl?.classList.add("hidden");
    },
  });

  form?.addEventListener("input", () => {
    syncOrgModalWebsitePreview();
    dialogControllers.org?.syncDirtyState();
  });
  form?.addEventListener("change", () => dialogControllers.org?.syncDirtyState());

  form?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!orgModalState.id) return;

    const curr = readOrgModalValues();
    errEl.classList.add("hidden");

    if (!curr.name) {
      errEl.textContent = "Organisation name is required.";
      errEl.classList.remove("hidden");
      document.getElementById("editOrgName")?.focus();
      return;
    }

    saveBtn.disabled = true;
    saveBtn.textContent = "Saving...";

    try {
      const headers = await window.PaveAuth.getAuthHeaders({ "Content-Type": "application/json" });
      const res = await fetch("/api/organisations/update", {
        method: "PATCH",
        headers,
        body: JSON.stringify({
          id: orgModalState.id,
          name: curr.name,
          website: curr.website,
          type: curr.type,
          mainLocation: editOrgLocPicker?.getValue() || null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

      const org = state.organisations.find((o) => Number(o.id) === Number(orgModalState.id));
      if (org && data.organisation) {
        org.name = data.organisation.name;
        org.website = data.organisation.website || "";
        org.type = Array.isArray(data.organisation.type) ? data.organisation.type : [];
        org.locations = Array.isArray(data.organisation.locations) ? data.organisation.locations : [];
        org.updatedAt = data.organisation.updatedAt || new Date().toISOString();
        syncNewLocationIntoState(org.locations[0]);
      }

      renderOrganisationsTable();
      orgModalState.snapshot = readOrgModalValues();
      dialogControllers.org?.forceClose("saved");
      showToast(`Saved organisation "${curr.name}".`, "success");
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove("hidden");
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = "Save Changes";
    }
  });
}

// ============================================================================
// MODAL 3: Edit Location Dialog
// ============================================================================

function readLocModalValues() {
  return {
    name: document.getElementById("editLocName")?.value.trim() || "",
    countryCode: (document.getElementById("editLocCountry")?.value.trim() || "").toUpperCase(),
    latitude: document.getElementById("editLocLat")?.value.trim() ?? "",
    longitude: document.getElementById("editLocLon")?.value.trim() ?? "",
  };
}

function isLocModalDirty() {
  if (!locModalState.snapshot) return false;
  return JSON.stringify(readLocModalValues()) !== JSON.stringify(locModalState.snapshot);
}

function openLocEditModal(locId) {
  const loc = state.locations.find((l) => Number(l.id) === Number(locId));
  if (!loc) return;

  locModalState.id = loc.id;
  document.getElementById("locEditIdBadge").textContent = `#${loc.id}`;
  document.getElementById("locEditError").classList.add("hidden");
  document.getElementById("editLocGeocodeStatus").textContent = "";
  document.getElementById("editLocName").value = loc.name || "";
  document.getElementById("editLocCountry").value = (loc.countryCode || "").toUpperCase();
  document.getElementById("editLocLat").value =
    loc.latitude !== null && loc.latitude !== undefined ? String(loc.latitude) : "";
  document.getElementById("editLocLon").value =
    loc.longitude !== null && loc.longitude !== undefined ? String(loc.longitude) : "";

  const cCount = Number(loc.caseCount || 0);
  const oCount = Number(loc.orgCount || 0);
  const pCount = Number(loc.participantCount || 0);
  document.getElementById("editLocMeta").textContent =
    `Used by ${cCount} case${cCount === 1 ? "" : "s"} · ${oCount} organisation${oCount === 1 ? "" : "s"} · ${pCount} participant${pCount === 1 ? "" : "s"}.`;

  locModalState.snapshot = readLocModalValues();
  dialogControllers.loc?.open();
}

function initLocEditModal() {
  const dialog = document.getElementById("locEditDialog");
  const form = document.getElementById("locEditForm");
  const errEl = document.getElementById("locEditError");
  const saveBtn = document.getElementById("locEditSaveBtn");
  const geoBtn = document.getElementById("editLocGeocodeBtn");
  const geoStatus = document.getElementById("editLocGeocodeStatus");

  dialogControllers.loc = initModalDialogController(dialog, {
    isDirtyCheck: isLocModalDirty,
    onReset() {
      locModalState = { id: null, snapshot: null };
      errEl?.classList.add("hidden");
      if (geoStatus) geoStatus.textContent = "";
    },
  });

  form?.addEventListener("input", () => dialogControllers.loc?.syncDirtyState());

  geoBtn?.addEventListener("click", async () => {
    const vals = readLocModalValues();
    errEl.classList.add("hidden");
    if (!vals.name) {
      errEl.textContent = "Enter a location name before geocoding.";
      errEl.classList.remove("hidden");
      return;
    }

    geoBtn.disabled = true;
    geoStatus.textContent = "Looking up coordinates...";
    try {
      const params = new URLSearchParams({ q: vals.name, geocode: "1" });
      if (vals.countryCode) params.set("cc", vals.countryCode);
      const res = await fetch(`/api/locations?${params.toString()}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.geocoded || data.geocoded.latitude === null) {
        throw new Error("No coordinates found for that location.");
      }

      document.getElementById("editLocLat").value = String(data.geocoded.latitude);
      document.getElementById("editLocLon").value = String(data.geocoded.longitude);
      const ccInput = document.getElementById("editLocCountry");
      if (ccInput && !ccInput.value.trim() && data.geocoded.countryCode) {
        ccInput.value = data.geocoded.countryCode;
      }

      geoStatus.textContent = "Coordinates filled — review and click Save Changes.";
      dialogControllers.loc?.syncDirtyState();
    } catch (err) {
      geoStatus.textContent = "";
      errEl.textContent = err.message;
      errEl.classList.remove("hidden");
    } finally {
      geoBtn.disabled = false;
    }
  });

  form?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!locModalState.id) return;

    const curr = readLocModalValues();
    errEl.classList.add("hidden");

    if (!curr.name) {
      errEl.textContent = "Location name is required.";
      errEl.classList.remove("hidden");
      document.getElementById("editLocName")?.focus();
      return;
    }

    saveBtn.disabled = true;
    saveBtn.textContent = "Saving...";

    try {
      const headers = await window.PaveAuth.getAuthHeaders({ "Content-Type": "application/json" });
      const res = await fetch("/api/locations/update", {
        method: "PATCH",
        headers,
        body: JSON.stringify({
          id: locModalState.id,
          name: curr.name,
          countryCode: curr.countryCode,
          latitude: curr.latitude === "" ? null : Number(curr.latitude),
          longitude: curr.longitude === "" ? null : Number(curr.longitude),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

      const updated = data.location;
      const loc = state.locations.find((l) => Number(l.id) === Number(locModalState.id));
      if (loc && updated) {
        loc.name = updated.name;
        loc.countryCode = updated.countryCode || "";
        loc.latitude = updated.latitude;
        loc.longitude = updated.longitude;
        loc.updatedAt = updated.updatedAt || new Date().toISOString();
      }

      // Sync any Organisations referencing this renamed/updated location
      if (state.orgsLoaded && updated) {
        state.organisations.forEach((org) => {
          if (Array.isArray(org.locations)) {
            org.locations.forEach((l) => {
              if (Number(l.id) === Number(updated.id)) {
                l.name = updated.name;
                l.countryCode = updated.countryCode || "";
                l.latitude = updated.latitude;
                l.longitude = updated.longitude;
              }
            });
          }
        });
        renderOrganisationsTable();
      }

      populateCountryFilterOptions();
      renderLocationsTable();
      locModalState.snapshot = readLocModalValues();
      dialogControllers.loc?.forceClose("saved");
      showToast(`Saved location "${curr.name}".`, "success");
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove("hidden");
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = "Save Changes";
    }
  });
}
