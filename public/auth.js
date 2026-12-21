/**
 * PAVE Shared Frontend Auth Helper (Clerk + Dual-Domain Runtime Config)
 *
 * Fetches GET /api/config once.
 *   - On `form.pavecasebook.org` (`clerkEnabled: false`): zero Clerk JS loaded.
 *   - On `pave.tools.citizens-track.org` (`clerkEnabled: true`): dynamically loads
 *     `@clerk/clerk-js` from Clerk Frontend API and exposes fresh JWT helpers.
 */
(function () {
  let configPromise = null;
  let cachedConfig = null;
  let clerkReadyPromise = null;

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

  function loadClerkScript(frontendApi, publishableKey) {
    return new Promise((resolve, reject) => {
      if (window.Clerk) {
        resolve(window.Clerk);
        return;
      }
      const existing = document.querySelector("script[data-pave-clerk-js]");
      if (existing) {
        existing.addEventListener("load", () => resolve(window.Clerk), { once: true });
        existing.addEventListener("error", () => reject(new Error("Failed to load Clerk script.")), { once: true });
        return;
      }

      const normalizedApi = (frontendApi || "").replace(/\/+$/, "");
      const scriptUrl = normalizedApi
        ? `${normalizedApi}/npm/@clerk/clerk-js@5/dist/clerk.browser.js`
        : "https://cdn.jsdelivr.net/npm/@clerk/clerk-js@5/dist/clerk.browser.js";

      const script = document.createElement("script");
      script.src = scriptUrl;
      script.async = true;
      script.crossOrigin = "anonymous";
      script.setAttribute("data-clerk-publishable-key", publishableKey);
      script.setAttribute("data-pave-clerk-js", "true");
      script.onload = () => resolve(window.Clerk);
      script.onerror = () => reject(new Error(`Unable to load Clerk JS from ${scriptUrl}`));
      document.head.appendChild(script);
    });
  }

  async function init() {
    const config = await getConfig();
    if (!config.clerkEnabled || !config.clerkPublishableKey) {
      return { config, clerk: null };
    }
    if (!clerkReadyPromise) {
      clerkReadyPromise = loadClerkScript(config.clerkFrontendApi, config.clerkPublishableKey)
        .then(async (clerk) => {
          if (!clerk) return null;
          if (!clerk.loaded) {
            await clerk.load();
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
