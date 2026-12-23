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

const TASK_TYPES = [
  "Find contact details",
  "Triage assessment",
  "Invite to submit their own case",
  "Invited to submit",
  "Await submission",
  "Complete desk research",
  "Check for evaluation report",
  "Peer review",
  "Completed: Ready to publish",
  "Low priority: Come back to",
  "Check project progress",
];

const ORG_TYPE_OPTIONS = [
  "Private sector",
  "Funder",
  "Public sector",
  "Non-profit",
  "Research",
  "Individual Donor",
];

const PARTICIPANT_FORMAT_OPTIONS = ["Online", "Offline", "Hybrid"];
const PARTICIPANT_METHOD_OPTIONS = [
  "Citizens’ Assembly",
  "Citizens' Jury",
  "Deliberation",
  "Deliberative Polling®",
  "Focus Group",
  "Survey",
  "Opinion Polling",
  "Co-creation workshops",
  "Action Research",
  "Participatory Arts",
  "Public Dialogue",
  "Public Hearing",
  "Interviews",
  "Crowdsourcing",
];
const PARTICIPANT_LEARNING_OPTIONS = [
  "There was a learning phase for participants",
  "There were trained facilitators involved",
  "Materials from the learning phase have been published",
];

const VALID_TABS = ["kanban", "cases", "publish", "tasks", "organisations", "locations", "participants"];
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
  casesTasksFilter: "all",
  casesPublishFilter: "all",
  casesContextFilter: null,

  // Website Publication Status (Issue #4)
  publishStatus: {
    loaded: false,
    loading: false,
    configured: false,
    canWrite: false,
    tokenStatus: null,
    error: null,
    repo: "citizens-track-ai/pave",
    stagingSiteUrl: "https://staging.pavecasebook.org",
    liveSiteUrl: "https://www.pavecasebook.org",
    latestBuild: null,
    pendingRebuild: false,
    cases: {},
    counts: {},
  },
  publishSearch: "",
  publishViewFilter: "eligible",
  publishStatusFilter: "all",
  publishCurationFilter: "all",

  // Organisations
  organisations: [],
  orgsLoaded: false,
  orgsLoading: false,
  orgsSearch: "",
  orgsTypeFilter: "all",
  orgsQualityFilter: "all",
  orgsContextFilter: null,

  // Locations
  locations: [],
  locsLoaded: false,
  locsLoading: false,
  locsSearch: "",
  locsCountryFilter: "all",
  locsQualityFilter: "all",

  // Tasks / Review Dates (Issue #5)
  tasks: [],
  taskCounts: { total: 0, open: 0, overdue: 0, dueSoon: 0, done: 0, cancelled: 0 },
  tasksLoaded: false,
  tasksLoading: false,
  tasksSearch: "",
  tasksStatusFilter: "open",
  tasksAssigneeFilter: "all",
  tasksSort: "due-asc",
  tasksToday: new Date().toISOString().slice(0, 10),
  caseModalTasks: [],

  // Participants
  participants: [],
  partsLoaded: false,
  partsLoading: false,
  partsSearch: "",
  partsRecruitmentFilter: "all",
  partsQualityFilter: "all",
  partsContextFilter: null,
};

// Active modal sessions & stale-request guard
let caseModalState = { id: null, version: null, snapshot: null, requestToken: 0, isHydrating: false };
let orgModalState = { id: null, snapshot: null, usageToken: 0, usageCaseIds: [] };
let locModalState = { id: null, snapshot: null, usageToken: 0 };
let partModalState = { id: null, snapshot: null };
let taskModalState = { id: null, snapshot: null };
let alertsModalState = { snapshot: null };
let dialogControllers = {};
let newOrgLocPicker = null;
let editOrgLocPicker = null;
let editPartLocPicker = null;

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
// Reusable Multi-Location Autocomplete + Geocode Picker (Participants)
// ============================================================================

function createMultiLocationPicker({ pickerEl, tagsEl, inputEl, dropdownEl, onChange }) {
  let selectedLocations = [];
  let debounceTimer = null;
  let searchToken = 0;
  let activeIndex = -1;

  function getSelectableOptions() {
    if (!dropdownEl) return [];
    return Array.from(dropdownEl.querySelectorAll(".dropdown-item:not(.loading):not(.error)"));
  }

  function updateActiveOption(items) {
    items.forEach((el, idx) => {
      el.classList.toggle("is-active", idx === activeIndex);
      if (idx === activeIndex) el.scrollIntoView({ block: "nearest" });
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

  function getCleanValue() {
    return selectedLocations.map((loc) => {
      const out = {
        name: loc.name || "",
        latitude: loc.latitude ?? null,
        longitude: loc.longitude ?? null,
        countryCode: loc.countryCode || "",
      };
      if (loc.id) out.id = Number(loc.id);
      if (loc.isNew) out.isNew = true;
      return out;
    });
  }

  function render() {
    if (!tagsEl) return;
    tagsEl.innerHTML = "";
    selectedLocations.forEach((loc, idx) => {
      const hasCoords = loc.latitude !== null && loc.latitude !== undefined && loc.longitude !== null && loc.longitude !== undefined;
      const tag = document.createElement("span");
      tag.className = "tag" + (loc.isNew ? " tag-new" : "");
      const cc = loc.countryCode ? ` [${escapeHtml(loc.countryCode)}]` : "";
      const coordsBadge = hasCoords
        ? ` <small class="tag-coord-check" title="Coordinates (${Number(loc.latitude).toFixed(4)}, ${Number(loc.longitude).toFixed(4)})">&#10003;</small>`
        : "";
      const geoStatus = loc.isGeocoding
        ? ` <small class="tag-geocoding-spinner">(Geocoding...)</small>`
        : loc.isNew
        ? ` <small>(New)</small>`
        : "";

      tag.innerHTML = `
        📍 ${escapeHtml(loc.name || "Location")}${cc}${coordsBadge}${geoStatus}
        <button type="button" aria-label="Remove location ${escapeHtml(loc.name || "")}">&times;</button>
      `;
      tag.querySelector("button")?.addEventListener("click", () => {
        selectedLocations.splice(idx, 1);
        render();
        onChange?.(getCleanValue());
      });
      tagsEl.appendChild(tag);
    });
  }

  async function addLocation(loc) {
    const exists = selectedLocations.some(
      (existing) =>
        (loc.id && existing.id && Number(existing.id) === Number(loc.id)) ||
        (existing.name || "").trim().toLowerCase() === (loc.name || "").trim().toLowerCase()
    );
    if (exists) {
      if (inputEl) inputEl.value = "";
      closeDropdown();
      return;
    }

    const entry = { ...loc };
    selectedLocations.push(entry);
    if (inputEl) inputEl.value = "";
    closeDropdown();
    render();
    onChange?.(getCleanValue());

    if (entry.isNew && (entry.latitude == null || entry.longitude == null)) {
      entry.isGeocoding = true;
      render();
      try {
        const res = await fetch(`/api/locations?geocode=1&q=${encodeURIComponent(entry.name)}`);
        if (res.ok) {
          const data = await res.json();
          if (data.geocoded) {
            entry.latitude = data.geocoded.latitude;
            entry.longitude = data.geocoded.longitude;
            entry.countryCode = data.geocoded.countryCode || "";
          }
        }
      } catch (_) {
      } finally {
        delete entry.isGeocoding;
        if (selectedLocations.includes(entry)) {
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
        addLocation({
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
        addLocation({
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
      if (pickerEl && !pickerEl.contains(e.target)) closeDropdown();
    });
  }

  return {
    getValue: getCleanValue,
    setValue(locs) {
      selectedLocations = Array.isArray(locs) ? locs.map((l) => ({ ...l })) : [];
      if (inputEl) inputEl.value = "";
      closeDropdown();
      render();
    },
    reset() {
      selectedLocations = [];
      if (inputEl) inputEl.value = "";
      closeDropdown();
      render();
    },
  };
}

// ============================================================================
// Cross-Entity Filter Bar & Navigation Helpers
// ============================================================================

function renderContextFilterBar(barId, contextFilter, onClear) {
  const bar = document.getElementById(barId);
  if (!bar) return;
  if (!contextFilter) {
    bar.classList.add("hidden");
    bar.innerHTML = "";
    return;
  }
  bar.innerHTML = `
    <span class="context-filter-chip">
      <span>Filtered by ${escapeHtml(contextFilter.label)}</span>
      <span class="context-filter-count">${contextFilter.ids.size}</span>
    </span>
    <button type="button" class="btn-clear-context-filter">&times; Clear filter</button>
  `;
  bar.querySelector(".btn-clear-context-filter")?.addEventListener("click", onClear);
  bar.classList.remove("hidden");
}

function attemptDialogCloseAndRun(dialogKey, callback) {
  const ctrl = dialogControllers[dialogKey];
  if (!ctrl) {
    callback();
    return;
  }
  if (ctrl.syncDirtyState()) {
    ctrl.dialog.classList.add("is-confirming-discard");
    ctrl.dialog.querySelector(".js-dialog-discard")?.focus();
    return;
  }
  ctrl.forceClose("navigate");
  callback();
}

function applyCasesContextFilter(label, ids) {
  state.casesContextFilter = { label, ids: new Set(ids.map(Number)) };
  activateTab("cases");
  renderCasesTable();
}

async function applyOrgsContextFilter(label, ids) {
  state.orgsContextFilter = { label, ids: new Set(ids.map(Number)) };
  activateTab("organisations");
  if (!state.orgsLoaded && !state.orgsLoading) {
    await loadOrganisationsData();
  }
  renderOrganisationsTable();
}

async function applyPartsContextFilter(label, ids) {
  state.partsContextFilter = { label, ids: new Set(ids.map(Number)) };
  activateTab("participants");
  if (!state.partsLoaded && !state.partsLoading) {
    await loadParticipantsData();
  }
  renderParticipantsTable();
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
  initParticipantsTableEvents();
  initTasksPanelEvents();
  initPublishTabEvents();
  initCaseEditModal();
  initTaskEditModal();
  initOrgEditModal();
  initLocEditModal();
  initParticipantEditModal();
  initAlertsPrefsModal();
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
  document.getElementById("kanbanAlertsBtn")?.classList.add("hidden");
  document.getElementById("kanbanAlertsDivider")?.classList.add("hidden");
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
  document.getElementById("kanbanAlertsBtn")?.classList.remove("hidden");
  document.getElementById("kanbanAlertsDivider")?.classList.remove("hidden");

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
  state.participants = [];
  state.partsLoaded = false;
  state.tasks = [];
  state.taskCounts = { total: 0, open: 0, overdue: 0, dueSoon: 0, done: 0, cancelled: 0 };
  state.tasksLoaded = false;
  state.casesContextFilter = null;
  state.orgsContextFilter = null;
  state.partsContextFilter = null;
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
  } else if (target === "participants" && !state.partsLoaded && !state.partsLoading) {
    loadParticipantsData();
  } else if (target === "tasks" && !state.tasksLoaded && !state.tasksLoading) {
    loadTasksData();
  } else if (target === "cases" && !state.publishStatus.loaded && !state.publishStatus.loading) {
    loadPublishStatus();
  } else if (target === "publish") {
    if (!state.publishStatus.loaded && !state.publishStatus.loading) {
      loadPublishStatus();
    } else {
      renderPublishTab();
    }
  } else if (target === "cases") {
    renderCasesTable();
  }
}

function updateTabCountBadges() {
  const cKanban = document.getElementById("tabCountKanban");
  const cCases = document.getElementById("tabCountCases");
  const cOrgs = document.getElementById("tabCountOrgs");
  const cLocs = document.getElementById("tabCountLocs");
  const cParts = document.getElementById("tabCountParts");
  const cTasks = document.getElementById("tabCountTasks");
  const cPublish = document.getElementById("tabCountPublish");

  const caseCount = state.cases.length;
  if (cKanban) cKanban.textContent = String(caseCount);
  if (cCases) cCases.textContent = String(caseCount);
  if (cOrgs) cOrgs.textContent = state.orgsLoaded ? String(state.organisations.length) : "–";
  if (cLocs) cLocs.textContent = state.locsLoaded ? String(state.locations.length) : "–";
  if (cParts) cParts.textContent = state.partsLoaded ? String(state.participants.length) : "–";
  if (cTasks) {
    const overdue = Number(state.taskCounts?.overdue || 0);
    const open = Number(state.taskCounts?.open || 0);
    cTasks.textContent = state.tasksLoaded ? (overdue > 0 ? `${open} (${overdue}!)` : String(open)) : "–";
    cTasks.classList.toggle("is-overdue", overdue > 0);
  }
  if (cPublish) {
    if (!state.publishStatus.loaded) {
      cPublish.textContent = "–";
      cPublish.classList.remove("is-warning", "is-overdue");
    } else {
      const outdated = Number(state.publishStatus.counts?.stagingOutdated || 0);
      const stagingOk = Number(state.publishStatus.counts?.stagingUpToDate || 0);
      const tokState = state.publishStatus.tokenStatus?.state;
      cPublish.textContent = outdated > 0 ? `${outdated}↻` : String(outdated + stagingOk);
      cPublish.classList.toggle("is-warning", outdated > 0 || tokState === "expiring_soon");
      cPublish.classList.toggle("is-overdue", tokState === "expired");
    }
  }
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
    populateTaskTypeSelects();
    populateTaskCaseAndAssigneeSelects();
    applyColumnCollapseStates();
    updateTabCountBadges();
    renderKanbanBoard();
    renderCasesTable();
    loadTasksData({ silent: true });
    loadPublishStatus({ silent: true });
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
    { groupId: "tasksAssigneeOptGroup", selectId: "tasksAssigneeFilter", value: state.tasksAssigneeFilter },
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

function populateTaskTypeSelects() {
  ["newTaskTitle", "editCaseTaskTitle", "editTaskTitle"].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    const prev = el.value;
    el.innerHTML = `<option value="">Select task type...</option>`;
    TASK_TYPES.forEach((label) => {
      const opt = document.createElement("option");
      opt.value = label;
      opt.textContent = label;
      el.appendChild(opt);
    });
    if (prev && TASK_TYPES.includes(prev)) el.value = prev;
  });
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

  const openTaskCnt = Number(caseItem.openTasksCount || 0);
  const overdueTaskCnt = Number(caseItem.overdueTasksCount || 0);
  const taskBadgeHtml =
    overdueTaskCnt > 0
      ? `<span class="card-task-badge is-overdue" title="Next due: ${escapeHtml(caseItem.nextTaskDueDate || "—")}">⏰ ${overdueTaskCnt} overdue</span>`
      : openTaskCnt > 0
      ? `<span class="card-task-badge" title="Next due: ${escapeHtml(caseItem.nextTaskDueDate || "—")}">📋 ${openTaskCnt} task${openTaskCnt === 1 ? "" : "s"}</span>`
      : "";

  let publishBadgeHtml = "";
  if (state.publishStatus.loaded && !state.publishStatus.error) {
    const ps = state.publishStatus.cases?.[String(caseItem.id)];
    if (ps?.live === "up_to_date") {
      publishBadgeHtml = `<span class="card-publish-badge is-up-to-date" title="Live on main and up to date">Live ✓</span>`;
    } else if (ps?.live === "outdated") {
      publishBadgeHtml = `<span class="card-publish-badge is-outdated" title="Backend is newer than live copy">Live ↻</span>`;
    } else if (ps?.staging === "up_to_date") {
      publishBadgeHtml = `<span class="card-publish-badge is-up-to-date" title="Published to staging and up to date">Staging ✓</span>`;
    } else if (ps?.staging === "outdated") {
      publishBadgeHtml = `<span class="card-publish-badge is-outdated" title="Backend is newer than staging copy">Staging ↻</span>`;
    }
  }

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
          ${taskBadgeHtml}
          ${publishBadgeHtml}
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
    if (state.casesContextFilter && !state.casesContextFilter.ids.has(Number(c.id))) {
      return false;
    }
    if (!matchesCaseSearch(c, state.casesSearch)) return false;
    if (
      state.casesStatusFilter !== "all" &&
      (c.workflowStatus || "").toLowerCase() !== state.casesStatusFilter.toLowerCase()
    ) {
      return false;
    }
    if (!matchesAssigneeFilter(c, state.casesAssigneeFilter)) return false;
    if (!matchesCurationFilter(c, state.casesCurationFilter)) return false;
    if (state.casesTasksFilter !== "all") {
      const openCnt = Number(c.openTasksCount || 0);
      const overdueCnt = Number(c.overdueTasksCount || 0);
      if (state.casesTasksFilter === "has-open" && openCnt === 0) return false;
      if (state.casesTasksFilter === "has-overdue" && overdueCnt === 0) return false;
      if (state.casesTasksFilter === "none" && openCnt > 0) return false;
    }
    if (state.casesPublishFilter !== "all") {
      const ps = state.publishStatus.cases?.[String(c.id)] || { staging: "not_published", live: "not_published" };
      if (state.casesPublishFilter === "not_published" && ps.staging !== "not_published" && ps.live !== "not_published") return false;
      if (state.casesPublishFilter === "staging_outdated" && ps.staging !== "outdated") return false;
      if (state.casesPublishFilter === "staging_up_to_date" && ps.staging !== "up_to_date") return false;
      if (state.casesPublishFilter === "live_up_to_date" && ps.live !== "up_to_date") return false;
      if (state.casesPublishFilter === "live_outdated" && ps.live !== "outdated") return false;
    }
    return true;
  });
}

function formatSinglePublishPill(statusValue, envLabel) {
  if (!state.publishStatus.loaded) return `<span class="publish-pill is-unknown">...</span>`;
  if (state.publishStatus.error) return `<span class="publish-pill is-unknown" title="${escapeHtml(state.publishStatus.error)}">Unavailable</span>`;
  if (statusValue === "up_to_date") {
    return `<span class="publish-pill is-up-to-date">${escapeHtml(envLabel)} ✓</span>`;
  }
  if (statusValue === "outdated") {
    return `<span class="publish-pill is-outdated">${escapeHtml(envLabel)} ↻ Outdated</span>`;
  }
  return `<span class="publish-pill is-not-published">Not published</span>`;
}

function formatPublishPillsHtml(caseId) {
  if (!state.publishStatus.loaded) {
    return `<span class="publish-pill is-unknown">...</span>`;
  }
  if (state.publishStatus.error) {
    return `<span class="publish-pill is-unknown" title="${escapeHtml(state.publishStatus.error)}">Unavailable</span>`;
  }
  const st = state.publishStatus.cases?.[String(caseId)] || { staging: "not_published", live: "not_published" };
  const pills = [];
  if (st.staging === "up_to_date") {
    pills.push(`<span class="publish-pill is-up-to-date" title="Staging is up to date">Staging ✓</span>`);
  } else if (st.staging === "outdated") {
    pills.push(`<span class="publish-pill is-outdated" title="Backend is newer than staging copy">Staging ↻</span>`);
  }
  if (st.live === "up_to_date") {
    pills.push(`<span class="publish-pill is-up-to-date" title="Live on main and up to date">Live ✓</span>`);
  } else if (st.live === "outdated") {
    pills.push(`<span class="publish-pill is-outdated" title="Backend is newer than live copy">Live ↻</span>`);
  }
  if (pills.length === 0) {
    return `<span class="publish-pill is-not-published">Not published</span>`;
  }
  return `<div class="publish-pills-row">${pills.join("")}</div>`;
}

function getPublishSortKey(caseId) {
  const st = state.publishStatus.cases?.[String(caseId)];
  if (!st) return "0-none";
  if (st.live === "up_to_date") return "4-live-ok";
  if (st.live === "outdated") return "3-live-outdated";
  if (st.staging === "up_to_date") return "2-staging-ok";
  if (st.staging === "outdated") return "1-staging-outdated";
  return "0-none";
}

function applyBuildBadgeToElement(badge, rebuildBtn) {
  if (!badge) return;
  const canWrite = Boolean(state.publishStatus.canWrite);
  if (rebuildBtn) {
    rebuildBtn.disabled = state.publishStatus.loaded && !canWrite;
  }

  if (!state.publishStatus.loaded || state.publishStatus.error) {
    badge.classList.add("hidden");
    rebuildBtn?.classList.remove("is-pending");
    return;
  }

  badge.classList.remove("hidden", "is-pending", "is-ok", "is-running", "is-failed");
  const run = state.publishStatus.latestBuild;
  if (state.publishStatus.pendingRebuild) {
    badge.classList.add("is-pending");
    badge.textContent = "Staging rebuild needed";
    rebuildBtn?.classList.add("is-pending");
  } else if (run?.status === "in_progress" || run?.status === "queued") {
    badge.classList.add("is-running");
    badge.textContent = `Staging build: ${run.status.replace("_", " ")}`;
    rebuildBtn?.classList.remove("is-pending");
  } else if (run?.conclusion === "success") {
    badge.classList.add("is-ok");
    badge.textContent = `Staging built ${formatRelativeTime(run.updatedAt || run.createdAt)}`;
    rebuildBtn?.classList.remove("is-pending");
  } else if (run?.conclusion && run.conclusion !== "success") {
    badge.classList.add("is-failed");
    badge.textContent = `Staging build: ${run.conclusion}`;
    rebuildBtn?.classList.remove("is-pending");
  } else {
    badge.classList.add("hidden");
    rebuildBtn?.classList.remove("is-pending");
  }
}

function updateStagingBuildHeaderUI() {
  applyBuildBadgeToElement(
    document.getElementById("stagingBuildStatusBadge"),
    document.getElementById("rebuildStagingBtn")
  );
  applyBuildBadgeToElement(
    document.getElementById("publishTabBuildBadge"),
    document.getElementById("publishTabRebuildBtn")
  );
}

async function loadPublishStatus({ silent = false } = {}) {
  if (state.publishStatus.loading) return;
  state.publishStatus.loading = true;
  try {
    const headers = await window.PaveAuth.getAuthHeaders();
    const res = await fetch("/api/admin/publish/status", { headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

    state.publishStatus = {
      ...state.publishStatus,
      loaded: true,
      loading: false,
      configured: Boolean(data.configured),
      canWrite: Boolean(data.canWrite),
      tokenStatus: data.tokenStatus || null,
      error: null,
      repo: data.repo || state.publishStatus.repo,
      stagingSiteUrl: data.stagingSiteUrl || state.publishStatus.stagingSiteUrl,
      liveSiteUrl: data.liveSiteUrl || state.publishStatus.liveSiteUrl,
      latestBuild: data.latestBuild || null,
      pendingRebuild: Boolean(data.pendingRebuild),
      cases: data.cases || {},
      counts: data.counts || {},
    };
  } catch (err) {
    state.publishStatus.loaded = true;
    state.publishStatus.loading = false;
    state.publishStatus.canWrite = false;
    state.publishStatus.error = err.message;
    if (!silent) showToast(`Publish status error: ${err.message}`, "error");
  } finally {
    updateTabCountBadges();
    updateStagingBuildHeaderUI();
    renderKanbanBoard();
    renderCasesTable();
    renderPublishTab();
    if (caseModalState.id) renderCaseModalPublishSection(caseModalState.id);
  }
}

async function publishCaseToStaging(caseId, { statusEl = null, btnEl = null } = {}) {
  if (!caseId) return;
  const origText = btnEl ? btnEl.textContent : "";
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = "Publishing...";
  }
  if (statusEl) {
    statusEl.classList.add("hidden");
    statusEl.classList.remove("is-error");
  }

  try {
    const headers = await window.PaveAuth.getAuthHeaders({ "Content-Type": "application/json" });
    const res = await fetch("/api/admin/publish/staging", {
      method: "POST",
      headers,
      body: JSON.stringify({ caseId: Number(caseId) }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (data.tokenExpired) {
        loadPublishStatus({ silent: true });
      }
      throw new Error(data.error || `HTTP ${res.status}`);
    }

    await loadPublishStatus({ silent: true });
    if (statusEl) {
      const sha = String(data.commitSha || "").slice(0, 7);
      const cdnInfo = data.cdnStats?.copied ? `, ${data.cdnStats.copied} media copied to CDN` : "";
      statusEl.innerHTML = `Published #${caseId} to staging (<a href="${escapeHtml(data.commitUrl || "#")}" target="_blank" rel="noopener noreferrer">${escapeHtml(sha)}</a> · ${Number(data.filesWritten || 0)} files${escapeHtml(cdnInfo)}). Click "Rebuild Staging Site" when ready.`;
      statusEl.classList.remove("hidden", "is-error");
    }
    showToast(`Published case #${caseId} to staging.`, "success");
  } catch (err) {
    if (statusEl) {
      statusEl.textContent = `Publish failed: ${err.message}`;
      statusEl.classList.add("is-error");
      statusEl.classList.remove("hidden");
    } else {
      showToast(`Publish failed: ${err.message}`, "error");
    }
  } finally {
    if (btnEl) {
      btnEl.disabled = state.publishStatus.loaded && !state.publishStatus.canWrite;
      btnEl.textContent = origText || "Publish to Staging";
    }
  }
}

async function triggerStagingRebuildFromUI({ statusEl = null, btnEl = null } = {}) {
  const origText = btnEl ? btnEl.textContent : "";
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = "Triggering...";
  }
  try {
    const headers = await window.PaveAuth.getAuthHeaders({ "Content-Type": "application/json" });
    const res = await fetch("/api/admin/publish/rebuild-staging", {
      method: "POST",
      headers,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (data.tokenExpired) {
        loadPublishStatus({ silent: true });
      }
      throw new Error(data.error || `HTTP ${res.status}`);
    }

    if (statusEl) {
      statusEl.innerHTML = `Staging rebuild triggered (<a href="${escapeHtml(data.actionsUrl || "#")}" target="_blank" rel="noopener noreferrer">View GitHub Action</a>).`;
      statusEl.classList.remove("hidden", "is-error");
    }
    showToast("Triggered staging site rebuild.", "success");
    setTimeout(() => loadPublishStatus({ silent: true }), 1500);
  } catch (err) {
    if (statusEl) {
      statusEl.textContent = `Rebuild failed: ${err.message}`;
      statusEl.classList.add("is-error");
      statusEl.classList.remove("hidden");
    } else {
      showToast(`Rebuild failed: ${err.message}`, "error");
    }
  } finally {
    if (btnEl) {
      btnEl.disabled = state.publishStatus.loaded && !state.publishStatus.canWrite;
      btnEl.textContent = origText || "Rebuild Staging Site";
    }
  }
}

function renderCaseModalPublishSection(caseId) {
  const pillsEl = document.getElementById("editCasePublishStatePills");
  const metaEl = document.getElementById("editCasePublishMeta");
  const pubBtn = document.getElementById("editCasePublishStagingBtn");
  const rebuildBtn = document.getElementById("editCaseRebuildStagingBtn");
  if (!pillsEl || !metaEl) return;

  pillsEl.innerHTML = formatPublishPillsHtml(caseId);

  const summary = state.cases.find((c) => Number(c.id) === Number(caseId));
  const blockedReason =
    summary?.curationDecision === "Do not include"
      ? "Cannot publish: marked 'Do not include'."
      : summary?.workflowStatus === "Rejected" || summary?.workflowStatus === "Duplicate"
      ? `Cannot publish: status is '${summary.workflowStatus}'.`
      : null;

  const st = state.publishStatus.cases?.[String(caseId)];
  const tok = state.publishStatus.tokenStatus;
  const parts = [];
  if (tok?.warning) {
    parts.push(`<span>${escapeHtml(tok.warning)}</span>`);
  }
  if (st) {
    if (st.stagingPublishedAt) {
      parts.push(`<span>Staging: ${escapeHtml(formatFullDateTime(st.stagingPublishedAt))}</span>`);
    }
    if (st.stagingSlug) {
      const stagingOrigin = (state.publishStatus.stagingSiteUrl || "https://staging.pavecasebook.org").replace(/\/+$/, "");
      const stagingUrl = `${stagingOrigin}/cases/${encodeURIComponent(st.stagingSlug)}.html`;
      parts.push(`<a href="${escapeHtml(stagingUrl)}" target="_blank" rel="noopener noreferrer">View staging page &#8599;</a>`);
    }
    if (st.liveSlug) {
      const liveUrl = `${state.publishStatus.liveSiteUrl}/cases/${encodeURIComponent(st.liveSlug)}.html`;
      parts.push(`<a href="${escapeHtml(liveUrl)}" target="_blank" rel="noopener noreferrer">View live page &#8599;</a>`);
    }
  }
  if (blockedReason) parts.push(`<span>${escapeHtml(blockedReason)}</span>`);
  metaEl.innerHTML = parts.join("");

  if (pubBtn) {
    pubBtn.disabled = Boolean(blockedReason || (state.publishStatus.loaded && !state.publishStatus.canWrite));
  }
  if (rebuildBtn) {
    rebuildBtn.disabled = Boolean(state.publishStatus.loaded && !state.publishStatus.canWrite);
  }
}

function isCaseEligibleToPublish(c) {
  return (
    c.curationDecision !== "Do not include" &&
    c.workflowStatus !== "Rejected" &&
    c.workflowStatus !== "Duplicate"
  );
}

function renderPublishTab() {
  const alertEl = document.getElementById("publishTokenAlert");
  const tbody = document.getElementById("publishTableBody");
  const statsBadge = document.getElementById("publishTableStatsBadge");
  const expiryChip = document.getElementById("publishTokenExpiryChip");
  const kpiOutdated = document.getElementById("publishKpiOutdated");
  const kpiStagingOk = document.getElementById("publishKpiStagingOk");
  const kpiLiveOk = document.getElementById("publishKpiLiveOk");
  const kpiUnpub = document.getElementById("publishKpiUnpublished");
  if (!tbody) return;

  const tok = state.publishStatus.tokenStatus;
  if (alertEl) {
    alertEl.className = "publish-token-alert hidden";
    if (state.publishStatus.error) {
      alertEl.textContent = `Could not load publication status from GitHub: ${state.publishStatus.error}`;
      alertEl.classList.remove("hidden");
      alertEl.classList.add("is-expired");
    } else if (tok?.state === "expired") {
      alertEl.textContent = tok.warning;
      alertEl.classList.remove("hidden");
      alertEl.classList.add("is-expired");
    } else if (tok?.state === "expiring_soon") {
      alertEl.textContent = tok.warning;
      alertEl.classList.remove("hidden");
      alertEl.classList.add("is-expiring");
    } else if (tok?.state === "unconfigured") {
      alertEl.textContent = tok.warning;
      alertEl.classList.remove("hidden");
      alertEl.classList.add("is-unconfigured");
    }
  }

  if (expiryChip) {
    expiryChip.classList.remove("is-token-warn");
    if (tok?.dateStr && (tok.state === "valid" || tok.state === "expiring_soon")) {
      expiryChip.textContent = `Token expires ${tok.dateStr} (${tok.daysRemaining}d)`;
      expiryChip.classList.remove("hidden");
      if (tok.state === "expiring_soon") expiryChip.classList.add("is-token-warn");
    } else {
      expiryChip.classList.add("hidden");
    }
  }

  const counts = state.publishStatus.counts || {};
  if (kpiOutdated) kpiOutdated.textContent = `Outdated: ${state.publishStatus.loaded ? (counts.stagingOutdated || 0) : "–"}`;
  if (kpiStagingOk) kpiStagingOk.textContent = `Staging OK: ${state.publishStatus.loaded ? (counts.stagingUpToDate || 0) : "–"}`;
  if (kpiLiveOk) kpiLiveOk.textContent = `Live OK: ${state.publishStatus.loaded ? (counts.liveUpToDate || 0) : "–"}`;
  if (kpiUnpub) kpiUnpub.textContent = `Unpublished: ${state.publishStatus.loaded ? (counts.notPublished || 0) : "–"}`;

  if (!state.publishStatus.loaded) {
    tbody.innerHTML = `<tr><td colspan="7" class="table-empty-cell">Checking GitHub publication status...</td></tr>`;
    return;
  }

  const view = state.publishViewFilter || "eligible";
  const statusFilter = state.publishStatusFilter || "all";
  const explicitExcludedStatus = statusFilter === "Rejected" || statusFilter === "Duplicate";
  const filtered = state.cases.filter((c) => {
    if (!matchesCaseSearch(c, state.publishSearch)) return false;
    if (statusFilter !== "all" && (c.workflowStatus || "Nomination").toLowerCase() !== statusFilter.toLowerCase()) {
      return false;
    }
    if (!matchesCurationFilter(c, state.publishCurationFilter)) return false;
    const eligible = isCaseEligibleToPublish(c);
    const st = state.publishStatus.cases?.[String(c.id)] || { staging: "not_published", live: "not_published" };

    if (view === "eligible" && !eligible && !explicitExcludedStatus) return false;
    if (view === "needs-action") {
      if (!eligible) return false;
      const isCurated = Boolean(c.curationDecision && c.curationDecision !== "Do not include");
      if (!(st.staging === "outdated" || (st.staging === "not_published" && isCurated))) return false;
    } else if (view === "staging_outdated" && st.staging !== "outdated") {
      return false;
    } else if (view === "not_published" && (!eligible || st.staging !== "not_published")) {
      return false;
    } else if (view === "staging_up_to_date" && st.staging !== "up_to_date") {
      return false;
    } else if (view === "live" && st.live === "not_published") {
      return false;
    }
    return true;
  });

  const priority = (c) => {
    const st = state.publishStatus.cases?.[String(c.id)] || { staging: "not_published", live: "not_published" };
    if (!isCaseEligibleToPublish(c)) return 5;
    if (st.staging === "outdated") return 0;
    if (st.staging === "not_published" && c.curationDecision) return 1;
    if (st.staging === "up_to_date" && st.live !== "up_to_date") return 2;
    if (st.live === "up_to_date") return 3;
    return 4;
  };
  filtered.sort((a, b) => (priority(a) - priority(b)) || (Number(b.id) - Number(a.id)));

  if (statsBadge) {
    statsBadge.textContent = `${filtered.length} case${filtered.length === 1 ? "" : "s"}`;
  }

  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="table-empty-cell">No cases match the current publish filters.</td></tr>`;
    return;
  }

  const canWrite = Boolean(state.publishStatus.canWrite);
  const stagingOrigin = (state.publishStatus.stagingSiteUrl || "https://staging.pavecasebook.org").replace(/\/+$/, "");
  const liveOrigin = (state.publishStatus.liveSiteUrl || "https://www.pavecasebook.org").replace(/\/+$/, "");

  tbody.innerHTML = filtered
    .map((c) => {
      const st = state.publishStatus.cases?.[String(c.id)] || { staging: "not_published", live: "not_published" };
      const eligible = isCaseEligibleToPublish(c);
      const statusClass = `status-${(c.workflowStatus || "Nomination").toLowerCase().replace(/\s+/g, "-")}`;
      const curationHtml = c.curationDecision
        ? `<span class="${getCurationBadgeClass(c.curationDecision)}">${escapeHtml(c.curationDecision)}</span>`
        : `<span class="muted-dash">&ndash;</span>`;
      const updatedIso = c.updatedAt || c.createdAt || "";
      const stagingLink = st.stagingSlug
        ? `<a href="${escapeHtml(`${stagingOrigin}/cases/${encodeURIComponent(st.stagingSlug)}.html`)}" target="_blank" rel="noopener noreferrer" class="btn-card-open">Staging &#8599;</a>`
        : "";
      const liveLink = st.liveSlug
        ? `<a href="${escapeHtml(`${liveOrigin}/cases/${encodeURIComponent(st.liveSlug)}.html`)}" target="_blank" rel="noopener noreferrer" class="btn-card-open">Live &#8599;</a>`
        : "";
      const disabledReason = !eligible
        ? `Cannot publish: ${c.curationDecision === "Do not include" ? "Do not include" : c.workflowStatus}`
        : !canWrite
        ? tok?.warning || "Read-only mode"
        : "";
      let actionBtnHtml = "";
      if (st.staging === "not_published") {
        actionBtnHtml = `<button type="button" class="btn-row-action btn-row-publish js-publish-row-btn" data-case-id="${c.id}" ${eligible && canWrite ? "" : "disabled"} title="${escapeHtml(disabledReason)}">Publish to Staging</button>`;
      } else if (st.staging === "outdated") {
        actionBtnHtml = `<button type="button" class="btn-row-action btn-row-publish js-publish-row-btn" data-case-id="${c.id}" ${eligible && canWrite ? "" : "disabled"} title="${escapeHtml(disabledReason)}">Publish Update</button>`;
      }

      return `
        <tr data-case-id="${c.id}">
          <td class="col-id">#${c.id}</td>
          <td class="col-title">
            <button type="button" class="table-row-trigger js-publish-edit-case" data-case-id="${c.id}">
              ${escapeHtml(c.projectTitle || "Untitled Case")}
            </button>
          </td>
          <td class="col-curation">
            <div class="publish-pills-row">
              <span class="card-status-badge ${statusClass}">${escapeHtml(c.workflowStatus || "Nomination")}</span>
              ${curationHtml}
            </div>
          </td>
          <td class="col-publish">${formatSinglePublishPill(st.staging, "Staging")}</td>
          <td class="col-publish">${formatSinglePublishPill(st.live, "Live")}</td>
          <td class="col-updated">${formatUpdatedCellHtml(updatedIso, c.updatedByName)}</td>
          <td class="col-publish-action">
            <div class="publish-row-actions">
              ${actionBtnHtml}
              ${stagingLink}
              ${liveLink}
            </div>
          </td>
        </tr>
      `;
    })
    .join("");
}

function initPublishTabEvents() {
  const searchInput = document.getElementById("publishSearchInput");
  const clearBtn = document.getElementById("publishSearchClearBtn");
  const viewSelect = document.getElementById("publishViewFilter");
  const statusSelect = document.getElementById("publishStatusFilter");
  const curationSelect = document.getElementById("publishCurationFilter");
  const statusEl = document.getElementById("publishActionStatus");

  searchInput?.addEventListener("input", (e) => {
    state.publishSearch = e.target.value;
    clearBtn?.classList.toggle("hidden", !state.publishSearch);
    renderPublishTab();
  });
  clearBtn?.addEventListener("click", () => {
    if (searchInput) searchInput.value = "";
    state.publishSearch = "";
    clearBtn.classList.add("hidden");
    renderPublishTab();
    searchInput?.focus();
  });
  viewSelect?.addEventListener("change", (e) => {
    state.publishViewFilter = e.target.value;
    renderPublishTab();
  });
  statusSelect?.addEventListener("change", (e) => {
    state.publishStatusFilter = e.target.value;
    renderPublishTab();
  });
  curationSelect?.addEventListener("change", (e) => {
    state.publishCurationFilter = e.target.value;
    renderPublishTab();
  });
  document.getElementById("publishTabRefreshBtn")?.addEventListener("click", () => {
    if (statusEl) statusEl.classList.add("hidden");
    loadPublishStatus();
  });
  document.getElementById("publishTabRebuildBtn")?.addEventListener("click", (e) => {
    triggerStagingRebuildFromUI({ btnEl: e.currentTarget, statusEl });
  });
  document.getElementById("publishTableBody")?.addEventListener("click", (e) => {
    const pubBtn = e.target.closest(".js-publish-row-btn");
    if (pubBtn) {
      publishCaseToStaging(Number(pubBtn.getAttribute("data-case-id")), {
        btnEl: pubBtn,
        statusEl,
      });
      return;
    }
    const editBtn = e.target.closest(".js-publish-edit-case");
    if (editBtn) {
      openCaseEditModal(Number(editBtn.getAttribute("data-case-id")));
    }
  });
}

function renderCasesTable() {
  const tbody = document.getElementById("casesTableBody");
  const table = document.getElementById("casesTable");
  const statsBadge = document.getElementById("casesTableStatsBadge");
  const resetBtn = document.getElementById("casesResetFiltersBtn");
  if (!tbody || !table) return;

  renderContextFilterBar("casesContextChipBar", state.casesContextFilter, () => {
    state.casesContextFilter = null;
    renderCasesTable();
  });

  const total = state.cases.length;
  const filtered = getFilteredCasesForTable();
  const isFiltered =
    Boolean(state.casesContextFilter) ||
    Boolean(state.casesSearch) ||
    state.casesStatusFilter !== "all" ||
    state.casesAssigneeFilter !== "all" ||
    state.casesCurationFilter !== "all" ||
    state.casesTasksFilter !== "all" ||
    state.casesPublishFilter !== "all";

  if (statsBadge) {
    if (state.isLoading && total === 0) statsBadge.textContent = "Loading cases...";
    else if (isFiltered) statsBadge.textContent = `Showing ${filtered.length} of ${total} cases`;
    else statsBadge.textContent = `${total} case${total === 1 ? "" : "s"}`;
  }
  resetBtn?.classList.toggle("hidden", !isFiltered);

  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="11" class="table-empty-cell">${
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
      const openTaskCnt = Number(c.openTasksCount || 0);
      const overdueTaskCnt = Number(c.overdueTasksCount || 0);
      const tasksCellHtml =
        overdueTaskCnt > 0
          ? `<span class="card-task-badge is-overdue" title="Next due: ${escapeHtml(c.nextTaskDueDate || "—")}">⏰ ${overdueTaskCnt} overdue (${openTaskCnt} open)</span>`
          : openTaskCnt > 0
          ? `<span class="card-task-badge" title="Next due: ${escapeHtml(c.nextTaskDueDate || "—")}">📋 ${openTaskCnt} open${c.nextTaskDueDate ? ` · ${escapeHtml(c.nextTaskDueDate)}` : ""}</span>`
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
          <td class="col-next-action" data-value="${openTaskCnt}">
            ${tasksCellHtml}
          </td>
          <td class="col-counts" data-value="${totalContent}">
            <span class="table-counts-badge" title="${pCount} participants, ${rCount} resources, ${mCount} messages">${pCount}P · ${rCount}R · ${mCount}M</span>
          </td>
          <td class="col-publish" data-value="${escapeHtml(getPublishSortKey(c.id))}">
            ${formatPublishPillsHtml(c.id)}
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
  const tasksFilterSelect = document.getElementById("casesTasksFilter");
  const publishFilterSelect = document.getElementById("casesPublishFilter");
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
  tasksFilterSelect?.addEventListener("change", (e) => {
    state.casesTasksFilter = e.target.value;
    renderCasesTable();
  });
  publishFilterSelect?.addEventListener("change", (e) => {
    state.casesPublishFilter = e.target.value;
    renderCasesTable();
  });
  resetBtn?.addEventListener("click", () => {
    state.casesSearch = "";
    state.casesStatusFilter = "all";
    state.casesAssigneeFilter = "all";
    state.casesCurationFilter = "all";
    state.casesTasksFilter = "all";
    state.casesPublishFilter = "all";
    state.casesContextFilter = null;
    if (searchInput) searchInput.value = "";
    clearBtn?.classList.add("hidden");
    if (statusSelect) statusSelect.value = "all";
    if (assigneeSelect) assigneeSelect.value = "all";
    if (curationSelect) curationSelect.value = "all";
    if (tasksFilterSelect) tasksFilterSelect.value = "all";
    if (publishFilterSelect) publishFilterSelect.value = "all";
    renderCasesTable();
  });

  document.getElementById("rebuildStagingBtn")?.addEventListener("click", (e) => {
    triggerStagingRebuildFromUI({ btnEl: e.currentTarget });
  });
  document.getElementById("casesExportCsvBtn")?.addEventListener("click", () => downloadExport("csv"));
  document.getElementById("casesExportJsonBtn")?.addEventListener("click", () => downloadExport("json"));
  document.getElementById("casesRefreshBtn")?.addEventListener("click", () => {
    fetchAndRenderKanbanData();
    loadPublishStatus({ silent: true });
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
    if (state.orgsContextFilter && !state.orgsContextFilter.ids.has(Number(org.id))) {
      return false;
    }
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
  renderContextFilterBar("orgsContextChipBar", state.orgsContextFilter, () => {
    state.orgsContextFilter = null;
    renderOrganisationsTable();
  });
  const isFiltered =
    Boolean(state.orgsContextFilter) ||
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
  };
}

function isCaseModalDirty() {
  if (!caseModalState.snapshot || caseModalState.isHydrating) return false;
  return JSON.stringify(readCaseModalValues()) !== JSON.stringify(caseModalState.snapshot);
}

function formatEditKeyEventLabel(eventType) {
  if (eventType === "viewed") return "Opened";
  if (eventType === "saved") return "Saved";
  if (eventType === "regenerated") return "Regenerated";
  if (eventType === "signed_off") return "Signed off";
  return eventType || "Event";
}

function getEditKeyEventBadgeClass(eventType) {
  if (eventType === "viewed") return "is-viewed";
  if (eventType === "saved") return "is-saved";
  if (eventType === "regenerated") return "is-regenerated";
  if (eventType === "signed_off") return "is-signed-off";
  return "";
}

function renderCaseModalEditKeyLog(events) {
  const countEl = document.getElementById("editCaseEditKeyLogCount");
  const latestEl = document.getElementById("editCaseEditKeyLogLatest");
  const listEl = document.getElementById("editCaseEditKeyLogList");
  if (!listEl) return;

  const list = Array.isArray(events) ? events : [];
  if (countEl) countEl.textContent = String(list.length);

  if (list.length === 0) {
    if (latestEl) latestEl.textContent = "";
    listEl.innerHTML = `<p class="dialog-usage-empty">No edit link activity recorded yet.</p>`;
    return;
  }

  const latest = list[0];
  if (latestEl) {
    latestEl.textContent = ` · Last: ${formatEditKeyEventLabel(latest.eventType)} ${formatFullDateTime(latest.createdAt)}`;
  }

  listEl.innerHTML = list
    .map((ev) => {
      const label = formatEditKeyEventLabel(ev.eventType);
      const badgeCls = getEditKeyEventBadgeClass(ev.eventType);
      const fpHtml = ev.keyFingerprint
        ? `<span class="edit-key-fingerprint">&bull;&bull;&bull;&bull;${escapeHtml(ev.keyFingerprint)}</span>`
        : "";
      const actorText = ev.actorName || (ev.eventType === "viewed" || ev.eventType === "saved" ? "Submitter" : "Staff");
      return `
        <div class="edit-key-log-item">
          <div class="edit-key-log-item-main">
            <span class="edit-key-event-badge ${badgeCls}">${escapeHtml(label)}</span>
            ${fpHtml}
            <span class="edit-key-log-actor">${escapeHtml(actorText)}</span>
          </div>
          <span class="edit-key-log-time">${escapeHtml(formatFullDateTime(ev.createdAt))}</span>
        </div>
      `;
    })
    .join("");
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

  // Submitter Edit Link
  const editLinkRow = document.getElementById("editCaseEditLinkRow");
  const editLinkInput = document.getElementById("editCaseSubmitterLink");
  const copyLinkBtn = document.getElementById("editCaseCopyLinkBtn");
  if (caseData.id) {
    if (caseData.editKey) {
      editLinkInput.value = `${state.publicFormOrigin}/?id=${caseData.id}&editKey=${encodeURIComponent(caseData.editKey)}`;
      if (copyLinkBtn) copyLinkBtn.disabled = false;
    } else {
      editLinkInput.value = "";
      if (copyLinkBtn) copyLinkBtn.disabled = true;
    }
    editLinkRow.classList.remove("hidden");
  } else {
    editLinkInput.value = "";
    if (copyLinkBtn) copyLinkBtn.disabled = true;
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
  document.getElementById("editCaseRegenerateConfirmBar")?.classList.add("hidden");
  const logDetails = document.getElementById("editCaseEditKeyLogDetails");
  if (logDetails) logDetails.open = false;
  const logList = document.getElementById("editCaseEditKeyLogList");
  if (logList) logList.innerHTML = `<p class="dialog-usage-empty">Loading edit link log...</p>`;
  const logCount = document.getElementById("editCaseEditKeyLogCount");
  if (logCount) logCount.textContent = "0";
  const logLatest = document.getElementById("editCaseEditKeyLogLatest");
  if (logLatest) logLatest.textContent = "";

  populateCaseModalControls(summary);
  renderCaseModalPublishSection(summary.id);
  document.getElementById("editCasePublishStatus")?.classList.add("hidden");
  if (!state.publishStatus.loaded && !state.publishStatus.loading) {
    loadPublishStatus({ silent: true });
  }
  loadCaseModalTasks(summary.id, token);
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
    renderCaseModalEditKeyLog(full.editKeyEvents || []);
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
      document.getElementById("editCaseRegenerateConfirmBar")?.classList.add("hidden");
      state.caseModalTasks = [];
      const errTask = document.getElementById("editCaseTaskError");
      errTask?.classList.add("hidden");
    },
  });

  document.getElementById("editCaseTaskAddBtn")?.addEventListener("click", async () => {
    const cid = caseModalState.id;
    const titleEl = document.getElementById("editCaseTaskTitle");
    const dueEl = document.getElementById("editCaseTaskDueDate");
    const assigneeEl = document.getElementById("editCaseTaskAssignee");
    const notesEl = document.getElementById("editCaseTaskNotes");
    const errTask = document.getElementById("editCaseTaskError");
    if (!cid || !titleEl) return;

    const title = titleEl.value.trim();
    errTask?.classList.add("hidden");
    if (!title) {
      if (errTask) {
        errTask.textContent = "Select a task type first.";
        errTask.classList.remove("hidden");
      }
      titleEl.focus();
      return;
    }

    const addBtn = document.getElementById("editCaseTaskAddBtn");
    if (addBtn) addBtn.disabled = true;
    try {
      const headers = await window.PaveAuth.getAuthHeaders({ "Content-Type": "application/json" });
      const res = await fetch("/api/admin/tasks", {
        method: "POST",
        headers,
        body: JSON.stringify({
          caseId: cid,
          title,
          dueDate: dueEl?.value || null,
          assignedClerkUserId: assigneeEl?.value || null,
          notes: notesEl?.value.trim() || null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

      titleEl.value = "";
      if (dueEl) dueEl.value = "";
      if (assigneeEl) assigneeEl.value = "";
      if (notesEl) notesEl.value = "";
      await Promise.all([loadCaseModalTasks(cid, caseModalState.requestToken), loadTasksData({ silent: true })]);
      showToast("Added follow-up task.", "success");
    } catch (err) {
      if (errTask) {
        errTask.textContent = err.message;
        errTask.classList.remove("hidden");
      }
    } finally {
      if (addBtn) addBtn.disabled = false;
    }
  });

  document.getElementById("editCaseTasksList")?.addEventListener("click", async (e) => {
    const cid = caseModalState.id;
    const toggleBtn = e.target.closest(".js-case-task-toggle");
    if (toggleBtn && cid) {
      const tid = Number(toggleBtn.getAttribute("data-task-id"));
      const nextStatus = toggleBtn.getAttribute("data-next-status");
      await toggleTaskStatus(tid, nextStatus, { caseId: cid, token: caseModalState.requestToken });
      return;
    }
    const editBtn = e.target.closest(".js-case-task-open-edit");
    if (editBtn) {
      const tid = Number(editBtn.getAttribute("data-task-id"));
      if (!state.tasksLoaded) await loadTasksData({ silent: true });
      openTaskEditModal(tid);
    }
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

  document.getElementById("editCasePublishStagingBtn")?.addEventListener("click", (e) => {
    if (!caseModalState.id) return;
    publishCaseToStaging(caseModalState.id, {
      btnEl: e.currentTarget,
      statusEl: document.getElementById("editCasePublishStatus"),
    });
  });

  document.getElementById("editCaseRebuildStagingBtn")?.addEventListener("click", (e) => {
    triggerStagingRebuildFromUI({
      btnEl: e.currentTarget,
      statusEl: document.getElementById("editCasePublishStatus"),
    });
  });

  const regenBtn = document.getElementById("editCaseRegenerateKeyBtn");
  const regenConfirmBar = document.getElementById("editCaseRegenerateConfirmBar");
  const regenConfirmBtn = document.getElementById("editCaseRegenerateConfirmBtn");
  const regenCancelBtn = document.getElementById("editCaseRegenerateCancelBtn");

  regenBtn?.addEventListener("click", () => {
    if (!caseModalState.id) return;
    errEl?.classList.add("hidden");
    regenConfirmBar?.classList.remove("hidden");
  });

  regenCancelBtn?.addEventListener("click", () => {
    regenConfirmBar?.classList.add("hidden");
  });

  regenConfirmBtn?.addEventListener("click", async () => {
    const cid = caseModalState.id;
    if (!cid) return;
    regenConfirmBtn.disabled = true;
    const origText = regenConfirmBtn.textContent;
    regenConfirmBtn.textContent = "Regenerating...";
    errEl?.classList.add("hidden");

    try {
      const headers = await window.PaveAuth.getAuthHeaders({ "Content-Type": "application/json" });
      const res = await fetch("/api/case/regenerate-edit-key", {
        method: "POST",
        headers,
        body: JSON.stringify({ caseId: cid }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

      if (data.version !== undefined && data.version !== null) {
        caseModalState.version = Number(data.version);
      }
      const listItem = state.cases.find((item) => Number(item.id) === Number(cid));
      if (listItem) {
        listItem.editKey = data.editKey;
        if (data.version !== undefined && data.version !== null) {
          listItem.version = Number(data.version);
        }
      }
      const linkInput = document.getElementById("editCaseSubmitterLink");
      if (linkInput && data.editUrl) linkInput.value = data.editUrl;
      const copyBtn = document.getElementById("editCaseCopyLinkBtn");
      if (copyBtn) copyBtn.disabled = false;

      renderCaseModalEditKeyLog(data.editKeyEvents || []);
      const logDetails = document.getElementById("editCaseEditKeyLogDetails");
      if (logDetails) logDetails.open = true;
      regenConfirmBar?.classList.add("hidden");
      showToast("Regenerated submitter edit link (previous links invalidated).", "success");
    } catch (err) {
      if (errEl) {
        errEl.textContent = `Failed to regenerate edit link: ${err.message}`;
        errEl.classList.remove("hidden");
      } else {
        showToast(`Failed to regenerate edit link: ${err.message}`, "error");
      }
    } finally {
      regenConfirmBtn.disabled = false;
      regenConfirmBtn.textContent = origText;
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
        const users = getSortedAssignableUsers();
        target.assignedTo = curr.assignedTo
          .map((id) => users.find((u) => u.id === id))
          .filter(Boolean);
        target.version = data.version || target.version + 1;
        target.updatedAt = new Date().toISOString();
        target.updatedByName = state.currentUser?.displayName || state.currentUser?.email || target.updatedByName;
      }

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

function formatBlockerList(parts) {
  if (parts.length <= 1) return parts[0] || "";
  if (parts.length === 2) return `${parts[0]} and ${parts[1]}`;
  return `${parts.slice(0, -1).join(", ")}, and ${parts[parts.length - 1]}`;
}

function syncDeleteZoneState({ zoneEl, btn, hintEl, confirmBar, blockers, loading = false, locationOnlyTip = "" }) {
  if (confirmBar) confirmBar.classList.add("hidden");
  if (!btn || !hintEl) return;

  if (loading) {
    btn.disabled = true;
    zoneEl?.classList.remove("is-enabled");
    hintEl.textContent = "Checking linked relationships...";
    return;
  }

  if (!blockers || blockers.length === 0) {
    btn.disabled = false;
    zoneEl?.classList.add("is-enabled");
    hintEl.textContent = "No linked relationships. This record can be permanently deleted.";
  } else {
    btn.disabled = true;
    zoneEl?.classList.remove("is-enabled");
    const base = `Cannot delete while linked to ${formatBlockerList(blockers)}. Unlink all relationships first.`;
    hintEl.textContent = locationOnlyTip ? `${base} ${locationOnlyTip}` : base;
  }
}

function buildOrgDeleteBlockers(caseCount, locCount) {
  const blockers = [];
  if (caseCount > 0) blockers.push(`${caseCount} case${caseCount === 1 ? "" : "s"}`);
  if (locCount > 0) blockers.push(`${locCount} location${locCount === 1 ? "" : "s"}`);
  return {
    blockers,
    locationOnlyTip:
      caseCount === 0 && locCount > 0 ? "Clear Main Location above and save changes first." : "",
  };
}

function buildLocDeleteBlockers(caseCount, orgCount, partCount) {
  const blockers = [];
  if (caseCount > 0) blockers.push(`${caseCount} case${caseCount === 1 ? "" : "s"}`);
  if (orgCount > 0) blockers.push(`${orgCount} organisation${orgCount === 1 ? "" : "s"}`);
  if (partCount > 0) blockers.push(`${partCount} participant${partCount === 1 ? "" : "s"}`);
  return { blockers };
}

function buildPartDeleteBlockers(caseCount, locCount) {
  const blockers = [];
  if (caseCount > 0) blockers.push(`${caseCount} case${caseCount === 1 ? "" : "s"}`);
  if (locCount > 0) blockers.push(`${locCount} location${locCount === 1 ? "" : "s"}`);
  return {
    blockers,
    locationOnlyTip:
      caseCount === 0 && locCount > 0 ? "Remove Linked Map Locations above and save changes first." : "",
  };
}

function syncOrgModalWebsitePreview() {
  const val = document.getElementById("editOrgWebsite")?.value.trim() || "";
  const link = document.getElementById("editOrgWebsiteLink");
  if (!link) return;
  const valid = isSafeHttpUrl(val);
  link.href = valid ? val : "#";
  link.classList.toggle("is-empty", !valid);
}

async function openOrgEditModal(orgId) {
  const org = state.organisations.find((o) => Number(o.id) === Number(orgId));
  if (!org) return;

  const token = ++orgModalState.usageToken;
  orgModalState.id = org.id;
  orgModalState.usageCaseIds = [];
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
  const metaEl = document.getElementById("editOrgMeta");
  const filterBtn = document.getElementById("orgFilterCasesBtn");
  const usageListEl = document.getElementById("orgUsageList");
  metaEl.textContent =
    caseCount > 0 ? `Linked to ${caseCount} case${caseCount === 1 ? "" : "s"}` : "Not linked to any cases";
  filterBtn?.classList.add("hidden");
  if (usageListEl) {
    usageListEl.innerHTML =
      caseCount > 0
        ? `<p class="dialog-usage-empty">Loading linked cases...</p>`
        : `<p class="dialog-usage-empty">No linked cases yet.</p>`;
  }

  const locCount = Array.isArray(org.locations) ? org.locations.length : 0;
  const orgDelEls = {
    zoneEl: document.getElementById("orgDeleteZone"),
    btn: document.getElementById("orgDeleteBtn"),
    hintEl: document.getElementById("orgDeleteHint"),
    confirmBar: document.getElementById("orgDeleteConfirmBar"),
  };
  const initOrgDel = buildOrgDeleteBlockers(caseCount, locCount);
  syncDeleteZoneState({
    ...orgDelEls,
    blockers: initOrgDel.blockers,
    loading: caseCount > 0,
    locationOnlyTip: initOrgDel.locationOnlyTip,
  });

  orgModalState.snapshot = readOrgModalValues();
  dialogControllers.org?.open();

  if (caseCount === 0) return;

  try {
    const headers = await window.PaveAuth.getAuthHeaders();
    const res = await fetch(`/api/admin/organisations/usage?id=${encodeURIComponent(org.id)}`, { headers });
    const data = await res.json().catch(() => ({}));
    if (token !== orgModalState.usageToken) return;
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

    const cases = Array.isArray(data.cases) ? data.cases : [];
    orgModalState.usageCaseIds = cases.map((c) => c.id);
    metaEl.textContent =
      cases.length > 0
        ? `Linked to ${cases.length} case${cases.length === 1 ? "" : "s"}`
        : "Not linked to any cases";

    const liveOrgDel = buildOrgDeleteBlockers(cases.length, locCount);
    syncDeleteZoneState({
      ...orgDelEls,
      blockers: liveOrgDel.blockers,
      locationOnlyTip: liveOrgDel.locationOnlyTip,
    });

    if (filterBtn) {
      filterBtn.classList.toggle("hidden", cases.length === 0);
    }

    if (usageListEl) {
      if (cases.length === 0) {
        usageListEl.innerHTML = `<p class="dialog-usage-empty">No linked cases yet.</p>`;
      } else {
        usageListEl.innerHTML = cases
          .map((c) => {
            const statusClass = `status-${(c.workflowStatus || "Nomination").toLowerCase().replace(/\s+/g, "-")}`;
            const roleBadges = (Array.isArray(c.roles) ? c.roles : [])
              .map((r) => `<span class="usage-role-pill role-${escapeHtml(r)}">${escapeHtml(r)}</span>`)
              .join("");
            return `
              <div class="dialog-usage-item">
                <div class="dialog-usage-item-main">
                  <span class="card-id-badge">#${c.id}</span>
                  <button type="button" class="dialog-usage-item-btn js-usage-open-case" data-case-id="${c.id}">
                    ${escapeHtml(c.projectTitle)}
                  </button>
                </div>
                <div class="dialog-usage-item-meta">
                  ${roleBadges}
                  <span class="card-status-badge ${statusClass}">${escapeHtml(c.workflowStatus)}</span>
                  <a href="/?id=${c.id}" target="_blank" rel="noopener noreferrer" class="btn-card-open" title="Open full editor">Form &#8599;</a>
                </div>
              </div>
            `;
          })
          .join("");
      }
    }
  } catch (err) {
    if (token !== orgModalState.usageToken) return;
    if (usageListEl) {
      usageListEl.innerHTML = `<p class="dialog-usage-empty">Failed to load linked cases: ${escapeHtml(err.message)}</p>`;
    }
  }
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
      orgModalState = { id: null, snapshot: null, usageToken: orgModalState.usageToken + 1, usageCaseIds: [] };
      editOrgLocPicker?.reset();
      errEl?.classList.add("hidden");
      document.getElementById("orgDeleteConfirmBar")?.classList.add("hidden");
    },
  });

  const orgDeleteBtn = document.getElementById("orgDeleteBtn");
  const orgDeleteConfirmBar = document.getElementById("orgDeleteConfirmBar");
  const orgDeleteConfirmBtn = document.getElementById("orgDeleteConfirmBtn");
  const orgDeleteCancelBtn = document.getElementById("orgDeleteCancelBtn");

  orgDeleteBtn?.addEventListener("click", () => {
    if (orgDeleteBtn.disabled || !orgModalState.id) return;
    errEl?.classList.add("hidden");
    orgDeleteConfirmBar?.classList.remove("hidden");
  });

  orgDeleteCancelBtn?.addEventListener("click", () => {
    orgDeleteConfirmBar?.classList.add("hidden");
  });

  orgDeleteConfirmBtn?.addEventListener("click", async () => {
    const targetId = orgModalState.id;
    if (!targetId) return;
    errEl?.classList.add("hidden");
    orgDeleteConfirmBtn.disabled = true;
    orgDeleteConfirmBtn.textContent = "Deleting...";
    try {
      const headers = await window.PaveAuth.getAuthHeaders();
      const res = await fetch(`/api/admin/organisations?id=${encodeURIComponent(targetId)}`, {
        method: "DELETE",
        headers,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

      state.organisations = state.organisations.filter((o) => Number(o.id) !== Number(targetId));
      renderOrganisationsTable();
      dialogControllers.org?.forceClose("deleted");
      showToast(`Deleted organisation "${data.name || `#${targetId}`}".`, "success");
    } catch (err) {
      orgDeleteConfirmBar?.classList.add("hidden");
      if (errEl) {
        errEl.textContent = err.message;
        errEl.classList.remove("hidden");
      }
    } finally {
      orgDeleteConfirmBtn.disabled = false;
      orgDeleteConfirmBtn.textContent = "Confirm Delete";
    }
  });

  document.getElementById("orgFilterCasesBtn")?.addEventListener("click", () => {
    const org = state.organisations.find((o) => Number(o.id) === Number(orgModalState.id));
    const ids = [...orgModalState.usageCaseIds];
    if (!org || ids.length === 0) return;
    attemptDialogCloseAndRun("org", () => {
      applyCasesContextFilter(`Organisation: ${org.name}`, ids);
    });
  });

  document.getElementById("orgUsageList")?.addEventListener("click", (e) => {
    const btn = e.target.closest(".js-usage-open-case");
    if (!btn) return;
    const caseId = Number(btn.getAttribute("data-case-id"));
    attemptDialogCloseAndRun("org", () => openCaseEditModal(caseId));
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

async function openLocEditModal(locId) {
  const loc = state.locations.find((l) => Number(l.id) === Number(locId));
  if (!loc) return;

  const token = ++locModalState.usageToken;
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
  const total = cCount + oCount + pCount;
  const metaEl = document.getElementById("editLocMeta");
  const groupsEl = document.getElementById("locUsageGroups");

  metaEl.textContent =
    total > 0
      ? `Used by ${cCount} case${cCount === 1 ? "" : "s"} · ${oCount} organisation${oCount === 1 ? "" : "s"} · ${pCount} participant${pCount === 1 ? "" : "s"}`
      : "Not currently linked to any records";
  if (groupsEl) {
    groupsEl.innerHTML =
      total > 0
        ? `<p class="dialog-usage-empty">Loading linked records...</p>`
        : `<p class="dialog-usage-empty">No linked cases, organisations, or participants yet.</p>`;
  }

  const locDelEls = {
    zoneEl: document.getElementById("locDeleteZone"),
    btn: document.getElementById("locDeleteBtn"),
    hintEl: document.getElementById("locDeleteHint"),
    confirmBar: document.getElementById("locDeleteConfirmBar"),
  };
  const initLocDel = buildLocDeleteBlockers(cCount, oCount, pCount);
  syncDeleteZoneState({
    ...locDelEls,
    blockers: initLocDel.blockers,
    loading: total > 0,
  });

  locModalState.snapshot = readLocModalValues();
  dialogControllers.loc?.open();

  if (total === 0) return;

  try {
    const headers = await window.PaveAuth.getAuthHeaders();
    const res = await fetch(`/api/admin/locations/usage?id=${encodeURIComponent(loc.id)}`, { headers });
    const data = await res.json().catch(() => ({}));
    if (token !== locModalState.usageToken) return;
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

    const cases = Array.isArray(data.cases) ? data.cases : [];
    const orgs = Array.isArray(data.organisations) ? data.organisations : [];
    const parts = Array.isArray(data.participants) ? data.participants : [];

    metaEl.textContent =
      `Used by ${cases.length} case${cases.length === 1 ? "" : "s"} · ${orgs.length} organisation${orgs.length === 1 ? "" : "s"} · ${parts.length} participant${parts.length === 1 ? "" : "s"}`;

    const liveLocDel = buildLocDeleteBlockers(cases.length, orgs.length, parts.length);
    syncDeleteZoneState({
      ...locDelEls,
      blockers: liveLocDel.blockers,
    });

    if (!groupsEl) return;
    const sections = [];

    if (cases.length > 0) {
      const itemsHtml = cases
        .map((c) => {
          const statusClass = `status-${(c.workflowStatus || "Nomination").toLowerCase().replace(/\s+/g, "-")}`;
          return `
            <div class="dialog-usage-item">
              <div class="dialog-usage-item-main">
                <span class="card-id-badge">#${c.id}</span>
                <button type="button" class="dialog-usage-item-btn js-loc-open-case" data-case-id="${c.id}">
                  ${escapeHtml(c.projectTitle)}
                </button>
              </div>
              <div class="dialog-usage-item-meta">
                <span class="card-status-badge ${statusClass}">${escapeHtml(c.workflowStatus)}</span>
                <a href="/?id=${c.id}" target="_blank" rel="noopener noreferrer" class="btn-card-open">Form &#8599;</a>
              </div>
            </div>
          `;
        })
        .join("");
      sections.push(`
        <div class="dialog-usage-group">
          <div class="dialog-usage-group-head">
            <span class="dialog-usage-group-title">Cases (${cases.length})</span>
            <button type="button" class="btn-usage-jump js-loc-filter-cases" data-ids="${cases.map((c) => c.id).join(",")}">Filter in Cases &rarr;</button>
          </div>
          <div class="dialog-usage-list">${itemsHtml}</div>
        </div>
      `);
    }

    if (orgs.length > 0) {
      const itemsHtml = orgs
        .map((o) => {
          const types = Array.isArray(o.type) ? o.type.join(", ") : "";
          return `
            <div class="dialog-usage-item">
              <div class="dialog-usage-item-main">
                <span class="card-id-badge">#${o.id}</span>
                <button type="button" class="dialog-usage-item-btn js-loc-open-org" data-org-id="${o.id}">
                  ${escapeHtml(o.name)}
                </button>
              </div>
              <div class="dialog-usage-item-meta">
                ${types ? `<span class="dialog-usage-sub">${escapeHtml(types)}</span>` : ""}
              </div>
            </div>
          `;
        })
        .join("");
      sections.push(`
        <div class="dialog-usage-group">
          <div class="dialog-usage-group-head">
            <span class="dialog-usage-group-title">Organisations (${orgs.length})</span>
            <button type="button" class="btn-usage-jump js-loc-filter-orgs" data-ids="${orgs.map((o) => o.id).join(",")}">Filter in Organisations &rarr;</button>
          </div>
          <div class="dialog-usage-list">${itemsHtml}</div>
        </div>
      `);
    }

    if (parts.length > 0) {
      const itemsHtml = parts
        .map((p) => {
          const parentCases = Array.isArray(p.cases) ? p.cases : [];
          const parentText = parentCases.map((c) => `#${c.id} ${c.projectTitle}`).join(", ");
          const firstCase = parentCases[0];
          return `
            <div class="dialog-usage-item">
              <div class="dialog-usage-item-main">
                <span class="card-id-badge">#${p.id}</span>
                <button type="button" class="dialog-usage-item-btn js-loc-open-part" data-part-id="${p.id}">
                  ${escapeHtml(p.groupDescription)}
                </button>
                ${parentText ? `<span class="dialog-usage-sub" title="${escapeHtml(parentText)}">(${escapeHtml(parentText)})</span>` : ""}
              </div>
              <div class="dialog-usage-item-meta">
                ${p.participantCount !== null ? `<span class="table-counts-badge">${Number(p.participantCount)} ppl</span>` : ""}
                ${firstCase ? `<a href="/?id=${firstCase.id}" target="_blank" rel="noopener noreferrer" class="btn-card-open">Form &#8599;</a>` : ""}
              </div>
            </div>
          `;
        })
        .join("");
      sections.push(`
        <div class="dialog-usage-group">
          <div class="dialog-usage-group-head">
            <span class="dialog-usage-group-title">Participant Groups (${parts.length})</span>
            <button type="button" class="btn-usage-jump js-loc-filter-parts" data-ids="${parts.map((p) => p.id).join(",")}">Filter in Participants &rarr;</button>
          </div>
          <div class="dialog-usage-list">${itemsHtml}</div>
        </div>
      `);
    }

    groupsEl.innerHTML =
      sections.length > 0
        ? sections.join("")
        : `<p class="dialog-usage-empty">No linked cases, organisations, or participants yet.</p>`;
  } catch (err) {
    if (token !== locModalState.usageToken) return;
    if (groupsEl) {
      groupsEl.innerHTML = `<p class="dialog-usage-empty">Failed to load linked records: ${escapeHtml(err.message)}</p>`;
    }
  }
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
      locModalState = { id: null, snapshot: null, usageToken: locModalState.usageToken + 1 };
      errEl?.classList.add("hidden");
      if (geoStatus) geoStatus.textContent = "";
      document.getElementById("locDeleteConfirmBar")?.classList.add("hidden");
    },
  });

  const locDeleteBtn = document.getElementById("locDeleteBtn");
  const locDeleteConfirmBar = document.getElementById("locDeleteConfirmBar");
  const locDeleteConfirmBtn = document.getElementById("locDeleteConfirmBtn");
  const locDeleteCancelBtn = document.getElementById("locDeleteCancelBtn");

  locDeleteBtn?.addEventListener("click", () => {
    if (locDeleteBtn.disabled || !locModalState.id) return;
    errEl?.classList.add("hidden");
    locDeleteConfirmBar?.classList.remove("hidden");
  });

  locDeleteCancelBtn?.addEventListener("click", () => {
    locDeleteConfirmBar?.classList.add("hidden");
  });

  locDeleteConfirmBtn?.addEventListener("click", async () => {
    const targetId = locModalState.id;
    if (!targetId) return;
    errEl?.classList.add("hidden");
    locDeleteConfirmBtn.disabled = true;
    locDeleteConfirmBtn.textContent = "Deleting...";
    try {
      const headers = await window.PaveAuth.getAuthHeaders();
      const res = await fetch(`/api/admin/locations?id=${encodeURIComponent(targetId)}`, {
        method: "DELETE",
        headers,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

      state.locations = state.locations.filter((l) => Number(l.id) !== Number(targetId));
      renderLocationsTable();
      dialogControllers.loc?.forceClose("deleted");
      showToast(`Deleted location "${data.name || `#${targetId}`}".`, "success");
    } catch (err) {
      locDeleteConfirmBar?.classList.add("hidden");
      if (errEl) {
        errEl.textContent = err.message;
        errEl.classList.remove("hidden");
      }
    } finally {
      locDeleteConfirmBtn.disabled = false;
      locDeleteConfirmBtn.textContent = "Confirm Delete";
    }
  });

  document.getElementById("locUsageGroups")?.addEventListener("click", (e) => {
    const loc = state.locations.find((l) => Number(l.id) === Number(locModalState.id));
    const label = loc ? `Location: ${loc.name}` : "Location";

    const filterCasesBtn = e.target.closest(".js-loc-filter-cases");
    if (filterCasesBtn) {
      const ids = filterCasesBtn.getAttribute("data-ids").split(",").filter(Boolean).map(Number);
      attemptDialogCloseAndRun("loc", () => applyCasesContextFilter(label, ids));
      return;
    }
    const filterOrgsBtn = e.target.closest(".js-loc-filter-orgs");
    if (filterOrgsBtn) {
      const ids = filterOrgsBtn.getAttribute("data-ids").split(",").filter(Boolean).map(Number);
      attemptDialogCloseAndRun("loc", () => applyOrgsContextFilter(label, ids));
      return;
    }
    const filterPartsBtn = e.target.closest(".js-loc-filter-parts");
    if (filterPartsBtn) {
      const ids = filterPartsBtn.getAttribute("data-ids").split(",").filter(Boolean).map(Number);
      attemptDialogCloseAndRun("loc", () => applyPartsContextFilter(label, ids));
      return;
    }
    const openCaseBtn = e.target.closest(".js-loc-open-case");
    if (openCaseBtn) {
      const cid = Number(openCaseBtn.getAttribute("data-case-id"));
      attemptDialogCloseAndRun("loc", () => openCaseEditModal(cid));
      return;
    }
    const openOrgBtn = e.target.closest(".js-loc-open-org");
    if (openOrgBtn) {
      const oid = Number(openOrgBtn.getAttribute("data-org-id"));
      attemptDialogCloseAndRun("loc", async () => {
        if (!state.orgsLoaded && !state.orgsLoading) await loadOrganisationsData();
        openOrgEditModal(oid);
      });
      return;
    }
    const openPartBtn = e.target.closest(".js-loc-open-part");
    if (openPartBtn) {
      const pid = Number(openPartBtn.getAttribute("data-part-id"));
      attemptDialogCloseAndRun("loc", async () => {
        if (!state.partsLoaded && !state.partsLoading) await loadParticipantsData();
        openParticipantEditModal(pid);
      });
    }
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

// ============================================================================
// MODAL 4: Email Alerts Preferences Dialog
// ============================================================================

function showAlertsBanner(message, type = "loading") {
  const banner = document.getElementById("alertsStatusBanner");
  if (!banner) return;
  if (!message) {
    banner.classList.add("hidden");
    banner.textContent = "";
    return;
  }
  banner.textContent = message;
  banner.className = `dialog-banner is-${type}`;
}

function renderAlertsLastDelivery(lastDelivery) {
  const el = document.getElementById("alertsLastDelivery");
  if (!el) return;
  if (!lastDelivery) {
    el.classList.add("hidden");
    el.textContent = "";
    return;
  }
  const when = formatRelativeTime(lastDelivery.createdAt);
  const full = formatFullDateTime(lastDelivery.createdAt);
  if (lastDelivery.status === "sent") {
    el.textContent = `Last email (${lastDelivery.eventType}) sent ${when}.`;
  } else {
    el.textContent = `Last email (${lastDelivery.eventType}) ${lastDelivery.status} ${when}: ${lastDelivery.errorMessage || "Unknown error"}`;
  }
  el.title = full;
  el.classList.remove("hidden");
}

async function openAlertsPrefsModal() {
  const checkbox = document.getElementById("alertsNewSubCheckbox");
  const emailEl = document.getElementById("alertsEmailDisplay");
  const fromEl = document.getElementById("alertsFromDisplay");
  const saveBtn = document.getElementById("alertsSaveBtn");
  const testBtn = document.getElementById("alertsTestBtn");

  alertsModalState.snapshot = null;
  if (emailEl) emailEl.textContent = state.currentUser?.email || "Unknown";
  if (checkbox) checkbox.checked = false;
  if (saveBtn) saveBtn.disabled = true;
  if (testBtn) testBtn.disabled = true;
  renderAlertsLastDelivery(null);
  showAlertsBanner("Loading alert preferences...", "loading");
  dialogControllers.alerts?.open();

  try {
    const headers = await window.PaveAuth.getAuthHeaders();
    const res = await fetch("/api/notifications/prefs", { headers });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

    if (emailEl && data.email) emailEl.textContent = data.email;
    if (fromEl && data.fromAddress) fromEl.textContent = data.fromAddress;
    const optedIn = Boolean(data.notifyNewSubmissions);
    if (checkbox) checkbox.checked = optedIn;
    alertsModalState.snapshot = optedIn;
    renderAlertsLastDelivery(data.lastDelivery);
    showAlertsBanner(
      data.notificationsEnabled === false
        ? "Notifications are currently disabled in this environment."
        : "",
      "loading"
    );
    if (saveBtn) saveBtn.disabled = false;
    if (testBtn) testBtn.disabled = false;
  } catch (err) {
    showAlertsBanner(`Failed to load preferences: ${err.message}`, "error");
  }
}

function initAlertsPrefsModal() {
  const dialog = document.getElementById("alertsPrefsDialog");
  const form = document.getElementById("alertsPrefsForm");
  const checkbox = document.getElementById("alertsNewSubCheckbox");
  const saveBtn = document.getElementById("alertsSaveBtn");
  const testBtn = document.getElementById("alertsTestBtn");

  dialogControllers.alerts = initModalDialogController(dialog, {
    isDirtyCheck: () => {
      if (alertsModalState.snapshot === null) return false;
      return Boolean(checkbox?.checked) !== alertsModalState.snapshot;
    },
    onReset() {
      alertsModalState = { snapshot: null };
      showAlertsBanner("");
      renderAlertsLastDelivery(null);
    },
  });

  document.getElementById("kanbanAlertsBtn")?.addEventListener("click", openAlertsPrefsModal);
  checkbox?.addEventListener("change", () => dialogControllers.alerts?.syncDirtyState());

  testBtn?.addEventListener("click", async () => {
    if (!testBtn) return;
    testBtn.disabled = true;
    const origLabel = testBtn.textContent;
    testBtn.textContent = "Sending...";
    showAlertsBanner("Sending test email...", "loading");

    try {
      const headers = await window.PaveAuth.getAuthHeaders({ "Content-Type": "application/json" });
      const res = await fetch("/api/notifications/test", { method: "POST", headers });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      showAlertsBanner(`Test email sent to ${data.to}. Check your inbox (and spam folder).`, "success");
      renderAlertsLastDelivery({ eventType: "test", status: "sent", createdAt: new Date().toISOString() });
      showToast("Test email sent.", "success");
    } catch (err) {
      showAlertsBanner(`Test send failed: ${err.message}`, "error");
      renderAlertsLastDelivery({
        eventType: "test",
        status: "failed",
        errorMessage: err.message,
        createdAt: new Date().toISOString(),
      });
    } finally {
      testBtn.disabled = false;
      testBtn.textContent = origLabel;
    }
  });

  form?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!checkbox || !saveBtn) return;

    const notifyNewSubmissions = Boolean(checkbox.checked);
    saveBtn.disabled = true;
    saveBtn.textContent = "Saving...";
    showAlertsBanner("");

    try {
      const headers = await window.PaveAuth.getAuthHeaders({ "Content-Type": "application/json" });
      const res = await fetch("/api/notifications/prefs", {
        method: "PATCH",
        headers,
        body: JSON.stringify({ notifyNewSubmissions }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

      alertsModalState.snapshot = Boolean(data.notifyNewSubmissions);
      dialogControllers.alerts?.syncDirtyState();
      dialogControllers.alerts?.forceClose("saved");
      showToast(
        notifyNewSubmissions
          ? "Subscribed to new case submission alerts."
          : "Unsubscribed from new case submission alerts.",
        "success"
      );
    } catch (err) {
      showAlertsBanner(`Failed to save preferences: ${err.message}`, "error");
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = "Save";
    }
  });
}

// ============================================================================
// PANEL 5: Participants Table & Edit Participant Modal
// ============================================================================

async function loadParticipantsData() {
  if (state.partsLoading) return;
  state.partsLoading = true;
  const tbody = document.getElementById("partsTableBody");
  const statsBadge = document.getElementById("partsStatsBadge");
  if (statsBadge) statsBadge.textContent = "Loading participants...";
  if (tbody && !state.partsLoaded) {
    tbody.innerHTML = `<tr><td colspan="9" class="table-empty-cell">Loading participant groups...</td></tr>`;
  }

  try {
    const headers = await window.PaveAuth.getAuthHeaders();
    const res = await fetch("/api/admin/participants", { headers });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || `HTTP ${res.status}`);
    }
    const data = await res.json();
    state.participants = Array.isArray(data.list) ? data.list : [];
    state.partsLoaded = true;
    updateTabCountBadges();
    renderParticipantsTable();
  } catch (err) {
    console.error("Failed to load participants:", err);
    showToast(`Failed to load participants: ${err.message}`, "error");
    if (statsBadge) statsBadge.textContent = "Error loading";
    if (tbody) {
      tbody.innerHTML = `<tr><td colspan="9" class="table-empty-cell">Failed to load participants: ${escapeHtml(err.message)}</td></tr>`;
    }
  } finally {
    state.partsLoading = false;
  }
}

function getFilteredParticipants() {
  const query = (state.partsSearch || "").trim().toLowerCase();
  return state.participants.filter((p) => {
    if (state.partsContextFilter && !state.partsContextFilter.ids.has(Number(p.id))) {
      return false;
    }
    if (query) {
      const descMatch = (p.groupDescription || "").toLowerCase().includes(query);
      const targetMatch = (p.targetPopulation || "").toLowerCase().includes(query);
      const geoMatch = (p.geographicOrigin || "").toLowerCase().includes(query);
      const locMatch = Array.isArray(p.locations) && p.locations.some((l) => (l.name || "").toLowerCase().includes(query));
      const caseMatch = Array.isArray(p.cases) && p.cases.some((c) => (c.projectTitle || "").toLowerCase().includes(query) || String(c.id).includes(query));
      const idMatch = String(p.id).includes(query);
      if (!descMatch && !targetMatch && !geoMatch && !locMatch && !caseMatch && !idMatch) return false;
    }

    const rec = (p.recruitmentMethod || "").trim();
    if (state.partsRecruitmentFilter === "none") {
      if (rec !== "") return false;
    } else if (state.partsRecruitmentFilter !== "all") {
      if (rec.toLowerCase() !== state.partsRecruitmentFilter.toLowerCase()) return false;
    }

    if (state.partsQualityFilter === "missing-location" && Array.isArray(p.locations) && p.locations.length > 0) return false;
    if (state.partsQualityFilter === "missing-count" && p.participantCount !== null && p.participantCount !== undefined) return false;
    if (state.partsQualityFilter === "unlinked" && Array.isArray(p.cases) && p.cases.length > 0) return false;

    return true;
  });
}

function renderParticipantsTable() {
  const tbody = document.getElementById("partsTableBody");
  const table = document.getElementById("participantsTable");
  const statsBadge = document.getElementById("partsStatsBadge");
  const resetBtn = document.getElementById("partsResetFiltersBtn");
  if (!tbody || !table || !state.partsLoaded) return;

  renderContextFilterBar("partsContextChipBar", state.partsContextFilter, () => {
    state.partsContextFilter = null;
    renderParticipantsTable();
  });

  const total = state.participants.length;
  const filtered = getFilteredParticipants();
  const isFiltered =
    Boolean(state.partsContextFilter) ||
    Boolean(state.partsSearch) ||
    state.partsRecruitmentFilter !== "all" ||
    state.partsQualityFilter !== "all";

  if (statsBadge) {
    statsBadge.textContent = isFiltered
      ? `Showing ${filtered.length} of ${total} groups`
      : `${total} group${total === 1 ? "" : "s"}`;
  }
  resetBtn?.classList.toggle("hidden", !isFiltered);

  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="9" class="table-empty-cell">${
      total === 0 ? "No participant groups yet." : "No participant groups match the current filters."
    }</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered
    .map((p) => {
      const cases = Array.isArray(p.cases) ? p.cases : [];
      const casesSort = cases.map((c) => `#${c.id} ${c.projectTitle}`).join(", ");
      const casesHtml =
        cases.length > 0
          ? cases
              .map(
                (c) =>
                  `<a href="/?id=${c.id}" target="_blank" rel="noopener noreferrer" class="table-link-ext" title="Open Case #${c.id} in full editor">#${c.id} ${escapeHtml(c.projectTitle)}</a>`
              )
              .join("<br>")
          : `<span class="usage-zero">Unlinked</span>`;

      const methods = Array.isArray(p.engagementMethods) ? p.engagementMethods : [];
      const methodsHtml =
        methods.length > 0
          ? `<div class="table-tag-list">${methods.map((m) => `<span class="table-mini-tag">${escapeHtml(m)}</span>`).join("")}</div>`
          : `<span class="muted-dash">&ndash;</span>`;

      const locs = Array.isArray(p.locations) ? p.locations : [];
      const locsSort = locs.map((l) => l.name).join(", ");
      const locsHtml =
        locs.length > 0
          ? locs
              .map(
                (l) =>
                  `${escapeHtml(l.name)}${l.countryCode ? ` <span class="table-cc-badge">${escapeHtml(l.countryCode)}</span>` : ""}`
              )
              .join(", ")
          : `<span class="muted-dash">&ndash;</span>`;

      const hasCount = p.participantCount !== null && p.participantCount !== undefined;
      const hasHours = p.engagementHours !== null && p.engagementHours !== undefined;
      const updatedIso = p.updatedAt || p.createdAt || "";
      const updatedMs = updatedIso ? new Date(updatedIso).getTime() : "";

      return `
        <tr class="is-clickable" data-part-id="${p.id}">
          <td class="col-id" data-value="${p.id}">#${p.id}</td>
          <td class="col-part-desc" data-value="${escapeHtml(p.groupDescription || "")}">
            <button type="button" class="table-row-trigger js-edit-part" data-part-id="${p.id}">
              ${escapeHtml(p.groupDescription || "Participant Group")}
            </button>
            ${p.targetPopulation ? `<div class="table-case-meta">${escapeHtml(p.targetPopulation)}</div>` : ""}
          </td>
          <td class="col-part-cases" data-value="${escapeHtml(casesSort)}">${casesHtml}</td>
          <td class="col-part-num" data-value="${hasCount ? p.participantCount : ""}">
            ${hasCount ? Number(p.participantCount).toLocaleString() : `<span class="muted-dash">&ndash;</span>`}
          </td>
          <td class="col-part-num" data-value="${hasHours ? p.engagementHours : ""}">
            ${hasHours ? escapeHtml(String(p.engagementHours)) : `<span class="muted-dash">&ndash;</span>`}
          </td>
          <td class="col-part-rec" data-value="${escapeHtml(p.recruitmentMethod || "")}">
            ${p.recruitmentMethod ? escapeHtml(p.recruitmentMethod) : `<span class="muted-dash">&ndash;</span>`}
          </td>
          <td class="col-part-methods" data-value="${escapeHtml(methods.join(", "))}">${methodsHtml}</td>
          <td class="col-part-locs" data-value="${escapeHtml(locsSort)}">${locsHtml}</td>
          <td class="col-updated" data-value="${updatedMs}">${formatUpdatedCellHtml(updatedIso)}</td>
        </tr>
      `;
    })
    .join("");

  reapplyCurrentTableSort(table);
}

function initParticipantsTableEvents() {
  const searchInput = document.getElementById("partsSearchInput");
  const clearBtn = document.getElementById("partsSearchClearBtn");
  const recSelect = document.getElementById("partsRecruitmentFilter");
  const qualSelect = document.getElementById("partsQualityFilter");
  const resetBtn = document.getElementById("partsResetFiltersBtn");

  searchInput?.addEventListener("input", (e) => {
    state.partsSearch = e.target.value;
    clearBtn?.classList.toggle("hidden", !state.partsSearch);
    renderParticipantsTable();
  });
  clearBtn?.addEventListener("click", () => {
    if (searchInput) searchInput.value = "";
    state.partsSearch = "";
    clearBtn.classList.add("hidden");
    renderParticipantsTable();
    searchInput?.focus();
  });
  recSelect?.addEventListener("change", (e) => {
    state.partsRecruitmentFilter = e.target.value;
    renderParticipantsTable();
  });
  qualSelect?.addEventListener("change", (e) => {
    state.partsQualityFilter = e.target.value;
    renderParticipantsTable();
  });
  resetBtn?.addEventListener("click", () => {
    state.partsSearch = "";
    state.partsRecruitmentFilter = "all";
    state.partsQualityFilter = "all";
    state.partsContextFilter = null;
    if (searchInput) searchInput.value = "";
    clearBtn?.classList.add("hidden");
    if (recSelect) recSelect.value = "all";
    if (qualSelect) qualSelect.value = "all";
    renderParticipantsTable();
  });
  document.getElementById("partsRefreshBtn")?.addEventListener("click", () => {
    loadParticipantsData();
    showToast("Refreshed participants.", "info");
  });

  document.getElementById("partsTableBody")?.addEventListener("click", (e) => {
    if (e.target.closest("a")) return;
    const tr = e.target.closest("tr[data-part-id]");
    if (tr) openParticipantEditModal(Number(tr.getAttribute("data-part-id")));
  });
}

function readParticipantModalValues() {
  return {
    groupDescription: document.getElementById("editPartDesc")?.value.trim() || "",
    participantCount: document.getElementById("editPartCount")?.value.trim() ?? "",
    engagementHours: document.getElementById("editPartHours")?.value.trim() ?? "",
    recruitmentMethod: document.getElementById("editPartRecMethod")?.value || "",
    recruitmentDescription: document.getElementById("editPartRecDesc")?.value.trim() || "",
    targetPopulation: document.getElementById("editPartTargetPop")?.value.trim() || "",
    geographicOrigin: document.getElementById("editPartGeoOrigin")?.value.trim() || "",
    engagementLocations: Array.from(document.querySelectorAll('#editPartEngLocs input:checked')).map((el) => el.value).sort(),
    engagementMethods: Array.from(document.querySelectorAll('#editPartMethods input:checked')).map((el) => el.value).sort(),
    learningFacilitationOptions: Array.from(document.querySelectorAll('#editPartLearning input:checked')).map((el) => el.value).sort(),
    notes: document.getElementById("editPartNotes")?.value || "",
    locations: editPartLocPicker ? editPartLocPicker.getValue() : [],
  };
}

function isParticipantModalDirty() {
  if (!partModalState.snapshot) return false;
  return JSON.stringify(readParticipantModalValues()) !== JSON.stringify(partModalState.snapshot);
}

function openParticipantEditModal(partId) {
  const p = state.participants.find((item) => Number(item.id) === Number(partId));
  if (!p) return;

  partModalState.id = p.id;
  document.getElementById("partEditIdBadge").textContent = `#${p.id}`;
  document.getElementById("partEditError").classList.add("hidden");
  document.getElementById("editPartDesc").value = p.groupDescription || "";
  document.getElementById("editPartCount").value =
    p.participantCount !== null && p.participantCount !== undefined ? String(p.participantCount) : "";
  document.getElementById("editPartHours").value =
    p.engagementHours !== null && p.engagementHours !== undefined ? String(p.engagementHours) : "";
  document.getElementById("editPartRecMethod").value = p.recruitmentMethod || "";
  document.getElementById("editPartRecDesc").value = p.recruitmentDescription || "";
  document.getElementById("editPartTargetPop").value = p.targetPopulation || "";
  document.getElementById("editPartGeoOrigin").value = p.geographicOrigin || "";
  document.getElementById("editPartNotes").value = p.notes || "";

  const formatSet = new Set(Array.isArray(p.engagementLocations) ? p.engagementLocations : []);
  document.getElementById("editPartEngLocs").innerHTML = PARTICIPANT_FORMAT_OPTIONS.map(
    (opt) => `<label class="org-type-pill"><input type="checkbox" value="${escapeHtml(opt)}" ${formatSet.has(opt) ? "checked" : ""}><span>${escapeHtml(opt)}</span></label>`
  ).join("");

  const methodSet = new Set(Array.isArray(p.engagementMethods) ? p.engagementMethods : []);
  document.getElementById("editPartMethods").innerHTML = [...new Set([...PARTICIPANT_METHOD_OPTIONS, ...methodSet])]
    .map((opt) => `<label class="org-type-pill"><input type="checkbox" value="${escapeHtml(opt)}" ${methodSet.has(opt) ? "checked" : ""}><span>${escapeHtml(opt)}</span></label>`)
    .join("");

  const learningSet = new Set(Array.isArray(p.learningFacilitationOptions) ? p.learningFacilitationOptions : []);
  document.getElementById("editPartLearning").innerHTML = PARTICIPANT_LEARNING_OPTIONS.map(
    (opt) => `<label class="org-type-pill"><input type="checkbox" value="${escapeHtml(opt)}" ${learningSet.has(opt) ? "checked" : ""}><span>${escapeHtml(opt)}</span></label>`
  ).join("");

  editPartLocPicker?.setValue(Array.isArray(p.locations) ? p.locations : []);

  const linkedCasesEl = document.getElementById("editPartLinkedCases");
  const cases = Array.isArray(p.cases) ? p.cases : [];
  if (linkedCasesEl) {
    linkedCasesEl.innerHTML =
      cases.length > 0
        ? cases
            .map(
              (c) => `
              <div class="dialog-usage-item">
                <div class="dialog-usage-item-main">
                  <span class="card-id-badge">#${c.id}</span>
                  <button type="button" class="dialog-usage-item-btn js-part-open-case" data-case-id="${c.id}">
                    ${escapeHtml(c.projectTitle)}
                  </button>
                </div>
                <div class="dialog-usage-item-meta">
                  <a href="/?id=${c.id}" target="_blank" rel="noopener noreferrer" class="btn-card-open">Form &#8599;</a>
                </div>
              </div>
            `
            )
            .join("")
        : `<p class="dialog-usage-empty">Not linked to any case.</p>`;
  }

  const partDel = buildPartDeleteBlockers(
    cases.length,
    Array.isArray(p.locations) ? p.locations.length : 0
  );
  syncDeleteZoneState({
    zoneEl: document.getElementById("partDeleteZone"),
    btn: document.getElementById("partDeleteBtn"),
    hintEl: document.getElementById("partDeleteHint"),
    confirmBar: document.getElementById("partDeleteConfirmBar"),
    blockers: partDel.blockers,
    locationOnlyTip: partDel.locationOnlyTip,
  });

  partModalState.snapshot = readParticipantModalValues();
  dialogControllers.part?.open();
}

function initParticipantEditModal() {
  const dialog = document.getElementById("participantEditDialog");
  const form = document.getElementById("participantEditForm");
  const errEl = document.getElementById("partEditError");
  const saveBtn = document.getElementById("partEditSaveBtn");

  editPartLocPicker = createMultiLocationPicker({
    pickerEl: document.getElementById("editPartLocPicker"),
    tagsEl: document.getElementById("editPartLocTags"),
    inputEl: document.getElementById("editPartLocInput"),
    dropdownEl: document.getElementById("editPartLocDropdown"),
    onChange: () => dialogControllers.part?.syncDirtyState(),
  });

  dialogControllers.part = initModalDialogController(dialog, {
    isDirtyCheck: isParticipantModalDirty,
    onReset() {
      partModalState = { id: null, snapshot: null };
      editPartLocPicker?.reset();
      errEl?.classList.add("hidden");
      document.getElementById("partDeleteConfirmBar")?.classList.add("hidden");
    },
  });

  const partDeleteBtn = document.getElementById("partDeleteBtn");
  const partDeleteConfirmBar = document.getElementById("partDeleteConfirmBar");
  const partDeleteConfirmBtn = document.getElementById("partDeleteConfirmBtn");
  const partDeleteCancelBtn = document.getElementById("partDeleteCancelBtn");

  partDeleteBtn?.addEventListener("click", () => {
    if (partDeleteBtn.disabled || !partModalState.id) return;
    errEl?.classList.add("hidden");
    partDeleteConfirmBar?.classList.remove("hidden");
  });

  partDeleteCancelBtn?.addEventListener("click", () => {
    partDeleteConfirmBar?.classList.add("hidden");
  });

  partDeleteConfirmBtn?.addEventListener("click", async () => {
    const targetId = partModalState.id;
    if (!targetId) return;
    errEl?.classList.add("hidden");
    partDeleteConfirmBtn.disabled = true;
    partDeleteConfirmBtn.textContent = "Deleting...";
    try {
      const headers = await window.PaveAuth.getAuthHeaders();
      const res = await fetch(`/api/admin/participants?id=${encodeURIComponent(targetId)}`, {
        method: "DELETE",
        headers,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

      state.participants = state.participants.filter((item) => Number(item.id) !== Number(targetId));
      renderParticipantsTable();
      dialogControllers.part?.forceClose("deleted");
      showToast(`Deleted participant group "${data.groupDescription || `#${targetId}`}".`, "success");
    } catch (err) {
      partDeleteConfirmBar?.classList.add("hidden");
      if (errEl) {
        errEl.textContent = err.message;
        errEl.classList.remove("hidden");
      }
    } finally {
      partDeleteConfirmBtn.disabled = false;
      partDeleteConfirmBtn.textContent = "Confirm Delete";
    }
  });

  form?.addEventListener("input", () => dialogControllers.part?.syncDirtyState());
  form?.addEventListener("change", () => dialogControllers.part?.syncDirtyState());

  document.getElementById("editPartLinkedCases")?.addEventListener("click", (e) => {
    const btn = e.target.closest(".js-part-open-case");
    if (!btn) return;
    const cid = Number(btn.getAttribute("data-case-id"));
    attemptDialogCloseAndRun("part", () => openCaseEditModal(cid));
  });

  form?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!partModalState.id) return;

    const curr = readParticipantModalValues();
    errEl.classList.add("hidden");

    if (!curr.groupDescription) {
      errEl.textContent = "Group description is required.";
      errEl.classList.remove("hidden");
      document.getElementById("editPartDesc")?.focus();
      return;
    }

    saveBtn.disabled = true;
    saveBtn.textContent = "Saving...";

    try {
      const headers = await window.PaveAuth.getAuthHeaders({ "Content-Type": "application/json" });
      const res = await fetch("/api/admin/participants/update", {
        method: "PATCH",
        headers,
        body: JSON.stringify({
          id: partModalState.id,
          groupDescription: curr.groupDescription,
          participantCount: curr.participantCount === "" ? null : Number(curr.participantCount),
          engagementHours: curr.engagementHours === "" ? null : Number(curr.engagementHours),
          recruitmentMethod: curr.recruitmentMethod,
          recruitmentDescription: curr.recruitmentDescription,
          targetPopulation: curr.targetPopulation,
          geographicOrigin: curr.geographicOrigin,
          engagementLocations: curr.engagementLocations,
          engagementMethods: curr.engagementMethods,
          learningFacilitationOptions: curr.learningFacilitationOptions,
          notes: curr.notes,
          locations: curr.locations,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

      const idx = state.participants.findIndex((p) => Number(p.id) === Number(partModalState.id));
      if (idx !== -1 && data.participant) {
        state.participants[idx] = data.participant;
        (data.participant.locations || []).forEach(syncNewLocationIntoState);
      }

      renderParticipantsTable();
      partModalState.snapshot = readParticipantModalValues();
      dialogControllers.part?.forceClose("saved");
      showToast(`Saved participant group "${curr.groupDescription}".`, "success");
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
// PANEL 2B: Case Review Dates / Timed Follow-up Tasks (Issue #5)
// ============================================================================

function getTodayUtcStr() {
  return state.tasksToday || new Date().toISOString().slice(0, 10);
}

function getWeekAheadUtcStr() {
  const d = new Date(`${getTodayUtcStr()}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 7);
  return d.toISOString().slice(0, 10);
}

function renderTaskPresetChips(container, targetInputId) {
  if (!container) return;
  container.innerHTML = TASK_PRESETS.map(
    (label) => `<button type="button" class="task-preset-chip" data-preset="${escapeHtml(label)}">${escapeHtml(label)}</button>`
  ).join("");
  container.addEventListener("click", (e) => {
    const chip = e.target.closest(".task-preset-chip");
    if (!chip) return;
    const input = document.getElementById(targetInputId);
    if (input) {
      input.value = chip.getAttribute("data-preset") || "";
      input.focus();
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
  });
}

function populateTaskCaseAndAssigneeSelects() {
  const caseSelect = document.getElementById("newTaskCaseSelect");
  if (caseSelect) {
    const prev = caseSelect.value;
    const sorted = [...state.cases].sort((a, b) => Number(b.id) - Number(a.id));
    caseSelect.innerHTML = `<option value="">Select a case...</option>`;
    sorted.forEach((c) => {
      const opt = document.createElement("option");
      opt.value = String(c.id);
      opt.textContent = `#${c.id} — ${c.projectTitle || "Untitled Case"}`;
      caseSelect.appendChild(opt);
    });
    if (prev) caseSelect.value = prev;
  }

  const users = getSortedAssignableUsers();
  ["newTaskAssignee", "editTaskAssignee", "editCaseTaskAssignee"].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    const prev = el.value;
    el.innerHTML = `<option value="">Unassigned</option>`;
    users.forEach((u) => {
      if (!u.id) return;
      const opt = document.createElement("option");
      opt.value = u.id;
      opt.textContent = u.displayName || u.email || u.id;
      el.appendChild(opt);
    });
    if (prev) el.value = prev;
  });
}

function syncCaseTaskCountsFromState() {
  const today = getTodayUtcStr();
  const byCase = new Map();
  for (const t of state.tasks) {
    if (t.status !== "open") continue;
    const cid = Number(t.caseId);
    const cur = byCase.get(cid) || { open: 0, overdue: 0, nextDue: null };
    cur.open++;
    if (t.dueDate && t.dueDate < today) cur.overdue++;
    if (t.dueDate && (!cur.nextDue || t.dueDate < cur.nextDue)) cur.nextDue = t.dueDate;
    byCase.set(cid, cur);
  }
  state.cases.forEach((c) => {
    const agg = byCase.get(Number(c.id));
    c.openTasksCount = agg ? agg.open : 0;
    c.overdueTasksCount = agg ? agg.overdue : 0;
    c.nextTaskDueDate = agg ? agg.nextDue : null;
  });
  renderKanbanBoard();
  renderCasesTable();
}

async function loadTasksData({ silent = false } = {}) {
  if (state.tasksLoading) return;
  state.tasksLoading = true;
  const statsBadge = document.getElementById("tasksStatsBadge");
  const container = document.getElementById("tasksGroupedList");
  if (!silent && statsBadge) statsBadge.textContent = "Loading tasks...";
  if (!silent && container && !state.tasksLoaded) {
    container.innerHTML = `<p class="table-empty-cell">Loading follow-up tasks...</p>`;
  }

  try {
    const headers = await window.PaveAuth.getAuthHeaders();
    const res = await fetch("/api/admin/tasks", { headers });
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || `HTTP ${res.status}`);
    }
    const data = await res.json();
    state.tasks = Array.isArray(data.list) ? data.list : [];
    state.taskCounts = data.counts || { total: 0, open: 0, overdue: 0, dueSoon: 0, done: 0, cancelled: 0 };
    if (data.today) state.tasksToday = data.today;
    state.tasksLoaded = true;
    updateTabCountBadges();
    syncCaseTaskCountsFromState();
    renderTasksPanel();
  } catch (err) {
    if (!silent) {
      console.error("Failed to load tasks:", err);
      showToast(`Failed to load tasks: ${err.message}`, "error");
      if (statsBadge) statsBadge.textContent = "Error loading";
      if (container) {
        container.innerHTML = `<p class="table-empty-cell">Failed to load tasks: ${escapeHtml(err.message)}</p>`;
      }
    }
  } finally {
    state.tasksLoading = false;
  }
}

function getFilteredTasks() {
  const query = (state.tasksSearch || "").trim().toLowerCase();
  const today = getTodayUtcStr();
  const weekEnd = getWeekAheadUtcStr();
  const myId = state.currentUser?.id || "";

  return state.tasks.filter((t) => {
    if (state.tasksStatusFilter === "open" && t.status !== "open") return false;
    if (state.tasksStatusFilter === "overdue" && !(t.status === "open" && t.dueDate && t.dueDate < today)) return false;
    if (state.tasksStatusFilter === "due-soon" && !(t.status === "open" && t.dueDate && t.dueDate >= today && t.dueDate <= weekEnd)) return false;
    if (state.tasksStatusFilter === "done" && t.status !== "done") return false;
    if (state.tasksStatusFilter === "cancelled" && t.status !== "cancelled") return false;

    if (state.tasksAssigneeFilter === "me") {
      if (!myId || t.assignedClerkUserId !== myId) return false;
    } else if (state.tasksAssigneeFilter === "unassigned") {
      if (t.assignedClerkUserId) return false;
    } else if (state.tasksAssigneeFilter !== "all") {
      if (t.assignedClerkUserId !== state.tasksAssigneeFilter && t.assignedUserEmail !== state.tasksAssigneeFilter) {
        return false;
      }
    }

    if (query) {
      const hit =
        (t.title || "").toLowerCase().includes(query) ||
        (t.notes || "").toLowerCase().includes(query) ||
        (t.caseTitle || "").toLowerCase().includes(query) ||
        String(t.caseId).includes(query) ||
        (t.assignedUserName || "").toLowerCase().includes(query);
      if (!hit) return false;
    }
    return true;
  });
}

function getTaskUrgency(task) {
  if (!task || task.status !== "open") {
    return {
      key: "closed",
      cssClass: "",
      label: task?.dueDate || "No date",
      daysDiff: null,
    };
  }
  if (!task.dueDate) {
    return {
      key: "undated",
      cssClass: "is-undated",
      label: "No date",
      daysDiff: null,
    };
  }
  const today = getTodayUtcStr();
  const dueMs = Date.parse(`${task.dueDate}T00:00:00Z`);
  const todayMs = Date.parse(`${today}T00:00:00Z`);
  if (!Number.isFinite(dueMs) || !Number.isFinite(todayMs)) {
    return {
      key: "undated",
      cssClass: "is-undated",
      label: task.dueDate,
      daysDiff: null,
    };
  }
  const daysDiff = Math.round((dueMs - todayMs) / 86400000);
  if (daysDiff < 0) {
    return {
      key: "overdue",
      cssClass: "is-overdue",
      label: `Overdue ${Math.abs(daysDiff)}d · ${task.dueDate}`,
      daysDiff,
    };
  }
  if (daysDiff === 0) {
    return {
      key: "near",
      cssClass: "is-due-soon",
      label: `Due today · ${task.dueDate}`,
      daysDiff,
    };
  }
  if (daysDiff <= 7) {
    return {
      key: "near",
      cssClass: "is-due-soon",
      label: `In ${daysDiff}d · ${task.dueDate}`,
      daysDiff,
    };
  }
  if (daysDiff <= 30) {
    return {
      key: "upcoming",
      cssClass: "is-upcoming",
      label: `In ${daysDiff}d · ${task.dueDate}`,
      daysDiff,
    };
  }
  return {
    key: "far",
    cssClass: "is-far-future",
    label: `Far future (${daysDiff}d) · ${task.dueDate}`,
    daysDiff,
  };
}

function formatDuePillHtml(task) {
  const urgency = getTaskUrgency(task);
  const cls = urgency.cssClass ? ` ${urgency.cssClass}` : "";
  return `<span class="task-due-pill${cls}">${escapeHtml(urgency.label)}</span>`;
}

function sortTasksList(list, sortBy = "due-asc") {
  const arr = [...list];
  const compareDueAsc = (a, b) => {
    const aHas = Boolean(a.dueDate);
    const bHas = Boolean(b.dueDate);
    if (aHas !== bHas) return aHas ? -1 : 1;
    if (aHas && a.dueDate !== b.dueDate) return a.dueDate.localeCompare(b.dueDate);
    return (Number(a.caseId) - Number(b.caseId)) || (Number(a.id) - Number(b.id));
  };
  const compareDueDesc = (a, b) => {
    const aHas = Boolean(a.dueDate);
    const bHas = Boolean(b.dueDate);
    if (aHas !== bHas) return aHas ? -1 : 1;
    if (aHas && a.dueDate !== b.dueDate) return b.dueDate.localeCompare(a.dueDate);
    return (Number(a.caseId) - Number(b.caseId)) || (Number(a.id) - Number(b.id));
  };

  arr.sort((a, b) => {
    if (sortBy === "due-desc") return compareDueDesc(a, b);
    if (sortBy === "updated-desc") {
      const aTime = String(a.updatedAt || a.createdAt || "");
      const bTime = String(b.updatedAt || b.createdAt || "");
      if (aTime !== bTime) return bTime.localeCompare(aTime);
      return Number(b.id) - Number(a.id);
    }
    if (sortBy === "case-asc") {
      const diff = Number(a.caseId) - Number(b.caseId);
      if (diff !== 0) return diff;
      return compareDueAsc(a, b);
    }
    return compareDueAsc(a, b);
  });
  return arr;
}

function countClosedTasksMatchingFilters() {
  const query = (state.tasksSearch || "").trim().toLowerCase();
  const myId = state.currentUser?.id || "";

  return state.tasks.filter((t) => {
    if (t.status === "open") return false;
    if (state.tasksAssigneeFilter === "me") {
      if (!myId || t.assignedClerkUserId !== myId) return false;
    } else if (state.tasksAssigneeFilter === "unassigned") {
      if (t.assignedClerkUserId) return false;
    } else if (state.tasksAssigneeFilter !== "all") {
      if (t.assignedClerkUserId !== state.tasksAssigneeFilter && t.assignedUserEmail !== state.tasksAssigneeFilter) {
        return false;
      }
    }
    if (query) {
      const hit =
        (t.title || "").toLowerCase().includes(query) ||
        (t.notes || "").toLowerCase().includes(query) ||
        (t.caseTitle || "").toLowerCase().includes(query) ||
        String(t.caseId).includes(query) ||
        (t.assignedUserName || "").toLowerCase().includes(query);
      if (!hit) return false;
    }
    return true;
  }).length;
}

function buildTaskRowHtml(t) {
  const isDone = t.status === "done";
  const nextStatus = isDone ? "open" : "done";
  const urgency = getTaskUrgency(t);
  const users = getSortedAssignableUsers();
  const assigneeOptions = [
    `<option value="">Unassigned</option>`,
    ...users
      .filter((u) => u.id)
      .map(
        (u) =>
          `<option value="${escapeHtml(u.id)}" ${t.assignedClerkUserId === u.id ? "selected" : ""}>${escapeHtml(u.displayName || u.email || u.id)}</option>`
      ),
  ].join("");
  const rowClasses = ["task-row-item"];
  if (isDone) rowClasses.push("is-done");
  if (urgency.cssClass) rowClasses.push(urgency.cssClass);
  return `
    <div class="${rowClasses.join(" ")}" data-task-id="${t.id}">
      <div class="task-row-left">
        <button type="button" class="task-check-btn ${isDone ? "is-checked" : ""} js-toggle-task-done"
          data-task-id="${t.id}" data-next-status="${nextStatus}"
          aria-label="${isDone ? "Reopen task" : "Mark task complete"}"
          title="${isDone ? "Reopen task" : "Mark complete"}">${isDone ? "✓" : ""}</button>
        <div class="task-row-body">
          <button type="button" class="task-row-title js-edit-task" data-task-id="${t.id}">${escapeHtml(t.title)}</button>
          ${t.notes ? `<div class="task-row-notes">${escapeHtml(t.notes)}</div>` : ""}
          <div class="task-row-case-meta">
            <span class="card-id-badge">#${t.caseId}</span>
            <button type="button" class="dialog-usage-item-btn js-task-open-case" data-case-id="${t.caseId}">${escapeHtml(t.caseTitle)}</button>
            <a href="/?id=${t.caseId}" target="_blank" rel="noopener noreferrer" class="btn-card-open">Form &#8599;</a>
          </div>
        </div>
      </div>
      <div class="task-row-right">
        ${formatDuePillHtml(t)}
        <select class="task-inline-assignee-select" data-task-id="${t.id}" data-prev-assignee="${escapeHtml(t.assignedClerkUserId || "")}" aria-label="Assignee for task ${t.id}">
          ${assigneeOptions}
        </select>
        <button type="button" class="btn-row-action js-edit-task" data-task-id="${t.id}">Edit</button>
      </div>
    </div>
  `;
}

function renderTasksPanel() {
  const container = document.getElementById("tasksGroupedList");
  const statsBadge = document.getElementById("tasksStatsBadge");
  if (!container || !state.tasksLoaded) return;

  const filtered = getFilteredTasks();
  const c = state.taskCounts || {};
  if (statsBadge) {
    statsBadge.textContent = `${c.open || 0} open · ${c.overdue || 0} overdue`;
  }

  const closedCount = state.tasksStatusFilter === "open" ? countClosedTasksMatchingFilters() : 0;
  const closedFooterHtml =
    closedCount > 0
      ? `<button type="button" class="tasks-closed-toggle-bar js-show-all-tasks">${closedCount} closed task${closedCount === 1 ? "" : "s"} &mdash; Show all tasks</button>`
      : "";

  if (filtered.length === 0) {
    container.innerHTML = `<p class="table-empty-cell">${
      state.tasks.length === 0
        ? "No follow-up tasks yet. Click '+ New Task' to add a dated review task."
        : "No tasks match the current filters."
    }</p>${closedFooterHtml}`;
    return;
  }

  const legendHtml = `
    <div class="tasks-legend-bar" aria-label="Due date urgency legend">
      <span class="tasks-legend-item"><span class="tasks-legend-dot is-overdue" aria-hidden="true"></span>Overdue</span>
      <span class="tasks-legend-item"><span class="tasks-legend-dot is-due-soon" aria-hidden="true"></span>Next week (&le;7d)</span>
      <span class="tasks-legend-item"><span class="tasks-legend-dot is-upcoming" aria-hidden="true"></span>Upcoming (8&ndash;30d)</span>
      <span class="tasks-legend-item"><span class="tasks-legend-dot is-far-future" aria-hidden="true"></span>Far future (30+d)</span>
      <span class="tasks-legend-item"><span class="tasks-legend-dot is-undated" aria-hidden="true"></span>No due date</span>
    </div>
  `;

  const sortBy = state.tasksSort || "due-asc";

  if (sortBy === "updated-desc" || sortBy === "case-asc") {
    const sorted = sortTasksList(filtered, sortBy);
    const headerLabel =
      sortBy === "updated-desc"
        ? "Tasks (Sorted by Recently Updated)"
        : "Tasks (Sorted by Case ID)";
    container.innerHTML =
      legendHtml +
      `
      <section class="tasks-group-card">
        <div class="tasks-group-header">
          <span>${escapeHtml(headerLabel)}</span>
          <span>${sorted.length}</span>
        </div>
        <div class="tasks-list-rows">
          ${sorted.map(buildTaskRowHtml).join("")}
        </div>
      </section>
    ` +
      closedFooterHtml;
    return;
  }

  const groupDefs =
    sortBy === "due-desc"
      ? [
          { key: "far", title: "Far Future (30+ days)", cls: "is-far-future", items: [] },
          { key: "upcoming", title: "Upcoming (8–30 days)", cls: "is-upcoming", items: [] },
          { key: "near", title: "Due Next Week (≤7 days)", cls: "is-due-soon", items: [] },
          { key: "overdue", title: "Overdue", cls: "is-overdue", items: [] },
          { key: "undated", title: "No Due Date", cls: "is-undated", items: [] },
          { key: "closed", title: "Completed / Cancelled", cls: "", items: [] },
        ]
      : [
          { key: "overdue", title: "Overdue", cls: "is-overdue", items: [] },
          { key: "near", title: "Due Next Week (≤7 days)", cls: "is-due-soon", items: [] },
          { key: "upcoming", title: "Upcoming (8–30 days)", cls: "is-upcoming", items: [] },
          { key: "far", title: "Far Future (30+ days)", cls: "is-far-future", items: [] },
          { key: "undated", title: "No Due Date", cls: "is-undated", items: [] },
          { key: "closed", title: "Completed / Cancelled", cls: "", items: [] },
        ];

  const groupMap = new Map(groupDefs.map((g) => [g.key, g]));
  filtered.forEach((t) => {
    const urgency = getTaskUrgency(t);
    const target = groupMap.get(urgency.key) || groupMap.get("undated");
    target.items.push(t);
  });

  container.innerHTML =
    legendHtml +
    groupDefs
      .filter((g) => g.items.length > 0)
      .map((g) => {
        const sortedItems = sortTasksList(g.items, sortBy);
        return `
      <section class="tasks-group-card ${g.cls}">
        <div class="tasks-group-header">
          <span>${escapeHtml(g.title)}</span>
          <span>${sortedItems.length}</span>
        </div>
        <div class="tasks-list-rows">
          ${sortedItems.map(buildTaskRowHtml).join("")}
        </div>
      </section>
    `;
      })
      .join("") +
    closedFooterHtml;
}

async function toggleTaskStatus(taskId, nextStatus, caseCtx = null) {
  try {
    const headers = await window.PaveAuth.getAuthHeaders({ "Content-Type": "application/json" });
    const res = await fetch("/api/admin/tasks", {
      method: "PATCH",
      headers,
      body: JSON.stringify({ id: taskId, status: nextStatus }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

    const tasks = [loadTasksData({ silent: true })];
    if (caseCtx?.caseId) tasks.push(loadCaseModalTasks(caseCtx.caseId, caseCtx.token));
    await Promise.all(tasks);
    showToast(nextStatus === "done" ? "Marked task complete." : "Reopened task.", "success");
  } catch (err) {
    showToast(`Failed to update task: ${err.message}`, "error");
  }
}

async function deleteTaskById(taskId, caseCtx = null) {
  try {
    const headers = await window.PaveAuth.getAuthHeaders();
    const res = await fetch(`/api/admin/tasks?id=${encodeURIComponent(taskId)}`, {
      method: "DELETE",
      headers,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

    const tasks = [loadTasksData({ silent: true })];
    if (caseCtx?.caseId) tasks.push(loadCaseModalTasks(caseCtx.caseId, caseCtx.token));
    await Promise.all(tasks);
    showToast("Deleted task.", "success");
  } catch (err) {
    showToast(`Failed to delete task: ${err.message}`, "error");
  }
}

async function loadCaseModalTasks(caseId, token) {
  const listEl = document.getElementById("editCaseTasksList");
  const countEl = document.getElementById("editCaseTasksCount");
  if (!listEl) return;
  listEl.innerHTML = `<p class="dialog-usage-empty">Loading tasks...</p>`;
  try {
    const headers = await window.PaveAuth.getAuthHeaders();
    const res = await fetch(`/api/admin/tasks?caseId=${encodeURIComponent(caseId)}`, { headers });
    const data = await res.json().catch(() => ({}));
    if (token !== caseModalState.requestToken) return;
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

    const list = Array.isArray(data.list) ? data.list : [];
    state.caseModalTasks = list;
    const openCnt = Number(data.counts?.open || 0);
    const overdueCnt = Number(data.counts?.overdue || 0);
    if (countEl) {
      countEl.textContent = overdueCnt > 0 ? `${openCnt} open · ${overdueCnt} overdue` : `${openCnt} open`;
    }
    if (list.length === 0) {
      listEl.innerHTML = `<p class="dialog-usage-empty">No follow-up tasks yet for this case.</p>`;
      return;
    }
    listEl.innerHTML = list
      .map((t) => {
        const isDone = t.status === "done";
        const nextStatus = isDone ? "open" : "done";
        return `
          <div class="case-task-mini-item ${isDone ? "is-done" : ""}">
            <div class="task-row-left">
              <button type="button" class="task-check-btn ${isDone ? "is-checked" : ""} js-case-task-toggle"
                data-task-id="${t.id}" data-next-status="${nextStatus}"
                aria-label="${isDone ? "Reopen task" : "Mark complete"}">${isDone ? "✓" : ""}</button>
              <div class="task-row-body">
                <button type="button" class="dialog-usage-item-btn case-task-mini-title js-case-task-open-edit" data-task-id="${t.id}">${escapeHtml(t.title)}</button>
                <div class="task-row-case-meta">
                  ${formatDuePillHtml(t)}
                  <span class="dialog-usage-sub">👤 ${escapeHtml(t.assignedUserName || "Unassigned")}</span>
                </div>
              </div>
            </div>
          </div>
        `;
      })
      .join("");
  } catch (err) {
    if (token !== caseModalState.requestToken) return;
    listEl.innerHTML = `<p class="dialog-usage-empty">Failed to load tasks: ${escapeHtml(err.message)}</p>`;
  }
}

function initTasksPanelEvents() {
  const searchInput = document.getElementById("tasksSearchInput");
  const clearBtn = document.getElementById("tasksSearchClearBtn");
  const statusSelect = document.getElementById("tasksStatusFilter");
  const assigneeSelect = document.getElementById("tasksAssigneeFilter");
  const sortSelect = document.getElementById("tasksSortSelect");
  const createPanel = document.getElementById("tasksCreatePanel");
  const createForm = document.getElementById("tasksCreateForm");
  const errEl = document.getElementById("newTaskError");

  populateTaskTypeSelects();

  searchInput?.addEventListener("input", (e) => {
    state.tasksSearch = e.target.value;
    clearBtn?.classList.toggle("hidden", !state.tasksSearch);
    renderTasksPanel();
  });
  clearBtn?.addEventListener("click", () => {
    if (searchInput) searchInput.value = "";
    state.tasksSearch = "";
    clearBtn.classList.add("hidden");
    renderTasksPanel();
    searchInput?.focus();
  });
  statusSelect?.addEventListener("change", (e) => {
    state.tasksStatusFilter = e.target.value;
    renderTasksPanel();
  });
  assigneeSelect?.addEventListener("change", (e) => {
    state.tasksAssigneeFilter = e.target.value;
    renderTasksPanel();
  });
  sortSelect?.addEventListener("change", (e) => {
    state.tasksSort = e.target.value;
    renderTasksPanel();
  });
  document.getElementById("tasksAddToggleBtn")?.addEventListener("click", () => {
    populateTaskTypeSelects();
    populateTaskCaseAndAssigneeSelects();
    createPanel?.classList.toggle("hidden");
    if (createPanel && !createPanel.classList.contains("hidden")) {
      document.getElementById("newTaskCaseSelect")?.focus();
    }
  });
  document.getElementById("newTaskCancelBtn")?.addEventListener("click", () => {
    createForm?.reset();
    errEl?.classList.add("hidden");
    createPanel?.classList.add("hidden");
  });
  document.getElementById("tasksRefreshBtn")?.addEventListener("click", () => {
    loadTasksData();
    showToast("Refreshed tasks.", "info");
  });

  createForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    errEl?.classList.add("hidden");
    const caseId = document.getElementById("newTaskCaseSelect")?.value;
    const title = document.getElementById("newTaskTitle")?.value.trim();
    const dueDate = document.getElementById("newTaskDueDate")?.value || null;
    const assignedClerkUserId = document.getElementById("newTaskAssignee")?.value || null;
    const notes = document.getElementById("newTaskNotes")?.value.trim() || null;

    if (!caseId || !title) {
      if (errEl) {
        errEl.textContent = "Please choose a case and enter a task title.";
        errEl.classList.remove("hidden");
      }
      return;
    }

    const submitBtn = document.getElementById("newTaskSubmitBtn");
    if (submitBtn) submitBtn.disabled = true;
    try {
      const headers = await window.PaveAuth.getAuthHeaders({ "Content-Type": "application/json" });
      const res = await fetch("/api/admin/tasks", {
        method: "POST",
        headers,
        body: JSON.stringify({ caseId: Number(caseId), title, dueDate, assignedClerkUserId, notes }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

      createForm.reset();
      createPanel?.classList.add("hidden");
      await loadTasksData({ silent: true });
      showToast("Created follow-up task.", "success");
    } catch (err) {
      if (errEl) {
        errEl.textContent = err.message;
        errEl.classList.remove("hidden");
      }
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });

  document.getElementById("tasksGroupedList")?.addEventListener("click", (e) => {
    const showAllBtn = e.target.closest(".js-show-all-tasks");
    if (showAllBtn) {
      state.tasksStatusFilter = "all";
      if (statusSelect) statusSelect.value = "all";
      renderTasksPanel();
      return;
    }
    const toggleBtn = e.target.closest(".js-toggle-task-done");
    if (toggleBtn) {
      toggleTaskStatus(Number(toggleBtn.getAttribute("data-task-id")), toggleBtn.getAttribute("data-next-status"));
      return;
    }
    const openCaseBtn = e.target.closest(".js-task-open-case");
    if (openCaseBtn) {
      openCaseEditModal(Number(openCaseBtn.getAttribute("data-case-id")));
      return;
    }
    const editBtn = e.target.closest(".js-edit-task");
    if (editBtn) {
      openTaskEditModal(Number(editBtn.getAttribute("data-task-id")));
    }
  });

  document.getElementById("tasksGroupedList")?.addEventListener("change", async (e) => {
    const sel = e.target.closest(".task-inline-assignee-select");
    if (!sel) return;
    const tid = Number(sel.getAttribute("data-task-id"));
    const prevVal = sel.getAttribute("data-prev-assignee") || "";
    const nextVal = sel.value || null;
    sel.disabled = true;
    try {
      const headers = await window.PaveAuth.getAuthHeaders({ "Content-Type": "application/json" });
      const res = await fetch("/api/admin/tasks", {
        method: "PATCH",
        headers,
        body: JSON.stringify({ id: tid, assignedClerkUserId: nextVal }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      await loadTasksData({ silent: true });
      showToast("Updated task assignee.", "success");
    } catch (err) {
      sel.value = prevVal;
      showToast(`Failed to update assignee: ${err.message}`, "error");
    } finally {
      sel.disabled = false;
    }
  });
}

function readTaskModalValues() {
  return {
    title: document.getElementById("editTaskTitle")?.value.trim() || "",
    dueDate: document.getElementById("editTaskDueDate")?.value || "",
    assignedClerkUserId: document.getElementById("editTaskAssignee")?.value || "",
    status: document.getElementById("editTaskStatus")?.value || "open",
    notes: document.getElementById("editTaskNotes")?.value || "",
  };
}

function isTaskModalDirty() {
  if (!taskModalState.snapshot) return false;
  return JSON.stringify(readTaskModalValues()) !== JSON.stringify(taskModalState.snapshot);
}

function openTaskEditModal(taskId) {
  const t = state.tasks.find((item) => Number(item.id) === Number(taskId));
  if (!t) return;

  populateTaskTypeSelects();
  populateTaskCaseAndAssigneeSelects();
  taskModalState.id = t.id;
  document.getElementById("taskEditIdBadge").textContent = `#${t.id}`;
  document.getElementById("taskEditError").classList.add("hidden");
  document.getElementById("taskDeleteConfirmBar")?.classList.add("hidden");
  const caseLinkEl = document.getElementById("taskEditCaseLink");
  if (caseLinkEl) {
    caseLinkEl.innerHTML = `<span class="card-id-badge">#${t.caseId}</span> <strong>${escapeHtml(t.caseTitle)}</strong> <a href="/?id=${t.caseId}" target="_blank" rel="noopener noreferrer" class="btn-card-open">Form &#8599;</a>`;
  }
  document.getElementById("editTaskTitle").value = t.title || "";
  document.getElementById("editTaskDueDate").value = t.dueDate || "";
  document.getElementById("editTaskAssignee").value = t.assignedClerkUserId || "";
  document.getElementById("editTaskStatus").value = t.status || "open";
  document.getElementById("editTaskNotes").value = t.notes || "";

  taskModalState.snapshot = readTaskModalValues();
  dialogControllers.task?.open();
}

function initTaskEditModal() {
  const dialog = document.getElementById("taskEditDialog");
  const form = document.getElementById("taskEditForm");
  const errEl = document.getElementById("taskEditError");
  const saveBtn = document.getElementById("taskEditSaveBtn");

  dialogControllers.task = initModalDialogController(dialog, {
    isDirtyCheck: isTaskModalDirty,
    onReset() {
      taskModalState = { id: null, snapshot: null };
      errEl?.classList.add("hidden");
      document.getElementById("taskDeleteConfirmBar")?.classList.add("hidden");
    },
  });

  form?.addEventListener("input", () => dialogControllers.task?.syncDirtyState());
  form?.addEventListener("change", () => dialogControllers.task?.syncDirtyState());

  const delBtn = document.getElementById("taskDeleteBtn");
  const confirmBar = document.getElementById("taskDeleteConfirmBar");
  const confirmBtn = document.getElementById("taskDeleteConfirmBtn");
  const cancelBtn = document.getElementById("taskDeleteCancelBtn");

  delBtn?.addEventListener("click", () => {
    if (!taskModalState.id) return;
    errEl?.classList.add("hidden");
    confirmBar?.classList.remove("hidden");
  });
  cancelBtn?.addEventListener("click", () => confirmBar?.classList.add("hidden"));
  confirmBtn?.addEventListener("click", async () => {
    const tid = taskModalState.id;
    if (!tid) return;
    confirmBtn.disabled = true;
    confirmBtn.textContent = "Deleting...";
    try {
      const headers = await window.PaveAuth.getAuthHeaders();
      const res = await fetch(`/api/admin/tasks?id=${encodeURIComponent(tid)}`, {
        method: "DELETE",
        headers,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

      await loadTasksData({ silent: true });
      dialogControllers.task?.forceClose("deleted");
      showToast("Deleted task.", "success");
    } catch (err) {
      confirmBar?.classList.add("hidden");
      if (errEl) {
        errEl.textContent = err.message;
        errEl.classList.remove("hidden");
      }
    } finally {
      confirmBtn.disabled = false;
      confirmBtn.textContent = "Confirm Delete";
    }
  });

  form?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!taskModalState.id) return;
    const curr = readTaskModalValues();
    errEl?.classList.add("hidden");
    if (!curr.title) {
      errEl.textContent = "Task title is required.";
      errEl.classList.remove("hidden");
      document.getElementById("editTaskTitle")?.focus();
      return;
    }

    saveBtn.disabled = true;
    saveBtn.textContent = "Saving...";
    try {
      const headers = await window.PaveAuth.getAuthHeaders({ "Content-Type": "application/json" });
      const res = await fetch("/api/admin/tasks", {
        method: "PATCH",
        headers,
        body: JSON.stringify({
          id: taskModalState.id,
          title: curr.title,
          dueDate: curr.dueDate || null,
          assignedClerkUserId: curr.assignedClerkUserId || null,
          status: curr.status,
          notes: curr.notes,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

      await loadTasksData({ silent: true });
      taskModalState.snapshot = readTaskModalValues();
      dialogControllers.task?.forceClose("saved");
      showToast(`Saved task "${curr.title}".`, "success");
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove("hidden");
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = "Save Changes";
    }
  });
}
