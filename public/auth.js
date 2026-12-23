/**
 * PAVE Shared Frontend Auth Helper (Clerk + Dual-Domain Runtime Config)
 *
 * Fetches GET /api/config once.
 *   - On `form.pavecasebook.org` (`clerkEnabled: false`): zero Clerk JS loaded.
 *   - On `pave.tools.citizens-track.org` (`clerkEnabled: true`): dynamically loads
 *     Clerk Core 3 (`@clerk/ui@1` + `@clerk/clerk-js@6`) from Clerk Frontend API
 *     and exposes fresh JWT helpers.
 *
 * DO NOT downgrade `@clerk/clerk-js@6` / `@clerk/ui@1` to Core 2 (`@clerk/clerk-js@5`).
 */
(function () {
  let configPromise = null;
  let cachedConfig = null;
  let clerkReadyPromise = null;

  const ENV_META = {
    staging: { label: "STAGING", titlePrefix: "[STAGING] " },
    local: { label: "LOCAL DEV", titlePrefix: "[LOCAL] " },
  };

  function applyEnvironmentIndicator(envName) {
    const normalized = String(envName || "").trim().toLowerCase();
    const meta = ENV_META[normalized];
    const cleanTitle = (document.title || "").replace(/^\[(STAGING|LOCAL)\]\s+/i, "");

    if (!meta) {
      delete document.documentElement.dataset.appEnv;
      document.title = cleanTitle;
      const existing = document.getElementById("paveEnvBadge");
      if (existing) existing.remove();
      return;
    }

    document.documentElement.dataset.appEnv = normalized;
    document.title = `${meta.titlePrefix}${cleanTitle}`;

    const mountBadge = () => {
      if (!document.body) return;
      let badge = document.getElementById("paveEnvBadge");
      if (!badge) {
        badge = document.createElement("div");
        badge.id = "paveEnvBadge";
        badge.className = "env-indicator-badge";
        badge.setAttribute("aria-hidden", "true");
        document.body.appendChild(badge);
      }
      badge.textContent = meta.label;
    };

    if (document.body) {
      mountBadge();
    } else {
      document.addEventListener("DOMContentLoaded", mountBadge, { once: true });
    }
  }

  // Immediate hostname pre-check so the frame renders with zero flicker before /api/config resolves
  (function preApplyEnvFromHost() {
    const host = (window.location.hostname || "").toLowerCase();
    if (host === "localhost" || host === "127.0.0.1") {
      applyEnvironmentIndicator("local");
    } else if (/^pave-staging\.|-staging\./i.test(host)) {
      applyEnvironmentIndicator("staging");
    }
  })();

  async function getConfig() {
    if (cachedConfig) return cachedConfig;
    if (!configPromise) {
      configPromise = fetch("/api/config", { cache: "no-store" })
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          cachedConfig = data || {
            mode: "public",
            clerkEnabled: false,
            clerkPublishableKey: null,
            clerkFrontendApi: null,
            publicFormOrigin: window.location.origin,
            adminOrigin: window.location.origin,
          };
          if (cachedConfig.environment) {
            applyEnvironmentIndicator(cachedConfig.environment);
          }
          window.PAVE_CONFIG = cachedConfig;
          return cachedConfig;
        })
        .catch(() => {
          cachedConfig = {
            mode: "public",
            clerkEnabled: false,
            clerkPublishableKey: null,
            clerkFrontendApi: null,
            publicFormOrigin: window.location.origin,
            adminOrigin: window.location.origin,
          };
          window.PAVE_CONFIG = cachedConfig;
          return cachedConfig;
        });
    }
    return configPromise;
  }

  function deriveFrontendApi(frontendApi, publishableKey) {
    const normalized = (frontendApi || "").replace(/\/+$/, "");
    if (normalized) return normalized;
    try {
      const encoded = (publishableKey || "").split("_")[2];
      if (encoded) {
        const decoded = atob(encoded).replace(/\$$/, "");
        if (decoded) return `https://${decoded}`;
      }
    } catch (_) {}
    return "";
  }

  function loadScriptOnce(src, attrName, extraAttrs = {}) {
    return new Promise((resolve, reject) => {
      const existing = document.querySelector(`script[${attrName}]`);
      if (existing) {
        if (existing.dataset.loaded === "true") {
          resolve();
          return;
        }
        existing.addEventListener("load", () => resolve(), { once: true });
        existing.addEventListener("error", () => reject(new Error(`Unable to load ${src}`)), { once: true });
        return;
      }

      const script = document.createElement("script");
      script.src = src;
      script.async = true;
      script.crossOrigin = "anonymous";
      script.setAttribute(attrName, "true");
      for (const [k, v] of Object.entries(extraAttrs)) {
        script.setAttribute(k, v);
      }
      script.onload = () => {
        script.dataset.loaded = "true";
        resolve();
      };
      script.onerror = () => reject(new Error(`Unable to load ${src}`));
      document.head.appendChild(script);
    });
  }

  async function loadClerkCore3(frontendApi, publishableKey) {
    const apiBase = deriveFrontendApi(frontendApi, publishableKey);
    const uiUrl = apiBase
      ? `${apiBase}/npm/@clerk/ui@1/dist/ui.browser.js`
      : "https://cdn.jsdelivr.net/npm/@clerk/ui@1/dist/ui.browser.js";
    const coreUrl = apiBase
      ? `${apiBase}/npm/@clerk/clerk-js@6/dist/clerk.browser.js`
      : "https://cdn.jsdelivr.net/npm/@clerk/clerk-js@6/dist/clerk.browser.js";

    await loadScriptOnce(uiUrl, "data-pave-clerk-ui");
    if (!window.Clerk) {
      await loadScriptOnce(coreUrl, "data-pave-clerk-js", {
        "data-clerk-publishable-key": publishableKey,
      });
    }
    return window.Clerk || null;
  }

  async function init() {
    const config = await getConfig();
    if (!config.clerkEnabled || !config.clerkPublishableKey) {
      return { config, clerk: null };
    }
    if (!clerkReadyPromise) {
      clerkReadyPromise = loadClerkCore3(config.clerkFrontendApi, config.clerkPublishableKey)
        .then(async (clerk) => {
          if (!clerk) return null;
          if (!clerk.loaded) {
            await clerk.load(
              window.__internal_ClerkUICtor
                ? { ui: { ClerkUI: window.__internal_ClerkUICtor } }
                : {}
            );
          }
          return clerk;
        })
        .catch((err) => {
          console.error("Clerk initialization failed:", err);
          return null;
        });
    }
    const clerk = await clerkReadyPromise;
    return { config, clerk };
  }

  async function getToken() {
    const { clerk } = await init();
    if (!clerk || !clerk.session) return null;
    try {
      return await clerk.session.getToken();
    } catch (err) {
      console.warn("Failed to get Clerk session token:", err);
      return null;
    }
  }

  async function getAuthHeaders(extraHeaders = {}) {
    const headers = { ...extraHeaders };
    const token = await getToken();
    if (token) {
      headers["Authorization"] = `Bearer ${token}`;
    }
    return headers;
  }

  async function getClerkUser() {
    const { clerk } = await init();
    return clerk?.user || null;
  }

  async function openSignIn(opts = {}) {
    const { config, clerk } = await init();
    if (!config.clerkEnabled) {
      const target = opts.redirectUrl || `${config.adminOrigin}/kanban`;
      window.location.href = target;
      return;
    }
    if (clerk?.user) {
      if (typeof clerk.openUserProfile === "function") {
        clerk.openUserProfile();
      }
      return { alreadySignedIn: true };
    }
    if (clerk && typeof clerk.openSignIn === "function") {
      clerk.openSignIn(opts);
    }
  }

  async function mountSignIn(el, opts = {}) {
    const { clerk } = await init();
    if (clerk && el && typeof clerk.mountSignIn === "function") {
      el.innerHTML = "";
      clerk.mountSignIn(el, opts);
    }
  }

  async function mountUserButton(el, opts = {}) {
    const { clerk } = await init();
    if (clerk && clerk.user && el && typeof clerk.mountUserButton === "function") {
      el.innerHTML = "";
      clerk.mountUserButton(el, opts);
    }
  }

  async function signOut(opts = {}) {
    const { clerk } = await init();
    if (clerk && typeof clerk.signOut === "function") {
      await clerk.signOut(opts);
    }
  }

  function isClerkEnabled() {
    return Boolean(cachedConfig?.clerkEnabled);
  }

  window.PaveAuth = {
    init,
    getConfig,
    getToken,
    getAuthHeaders,
    getClerkUser,
    isClerkEnabled,
    openSignIn,
    mountSignIn,
    mountUserButton,
    signOut,
  };
})();
