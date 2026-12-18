const APP_PREFIX = "browser-ide-";
const RUNTIME_CACHE = "browser-ide-runtime";
const PACKAGE_CACHE = "browser-ide-external";

/** Owns install guidance, update activation UI, and app-owned cache management. */
export function createPwaController({
  $, windowObject = globalThis.window, navigatorObject = globalThis.navigator,
  cachesObject = globalThis.caches, confirmClear = (message) => windowObject.confirm(message)
}) {
  let installPrompt = null;
  let updateReady = false;
  let installed = isInstalled();

  function isInstalled() {
    return Boolean(windowObject.matchMedia?.("(display-mode: standalone)")?.matches || navigatorObject.standalone === true);
  }

  function renderInstallState() {
    const button = $("#pwa-install");
    const status = $("#pwa-install-status");
    if (button) button.textContent = installed ? "Installed" : "Install app";
    if (button) button.setAttribute("aria-label", installed ? "Browser IDE is installed" : "Install Browser IDE");
    if (button) button.disabled = installed;
    if (status) {
      status.textContent = installed
        ? "Browser IDE is running as an installed app."
        : installPrompt
          ? "This browser can install Browser IDE."
          : "Use your browser’s Install or Add to Home Screen menu when it offers this app.";
    }
  }

  function renderUpdateState() {
    const button = $("#pwa-update-reload");
    const status = $("#pwa-update-status");
    if (button) button.hidden = !updateReady;
    if (status) status.textContent = updateReady ? "A verified app update is ready. Reload to use it." : "Updates are checked by the browser service worker.";
  }

  function onBeforeInstallPrompt(event) {
    event.preventDefault?.();
    installPrompt = event;
    renderInstallState();
  }

  function onInstalled() {
    installed = true;
    installPrompt = null;
    renderInstallState();
  }

  async function install() {
    installed = isInstalled();
    if (installed) { renderInstallState(); return false; }
    if (!installPrompt) {
      $("#pwa-install-status").textContent = "This browser has not offered an install prompt. Check its menu for Install or Add to Home Screen.";
      return false;
    }
    const prompt = installPrompt;
    installPrompt = null;
    try {
      await prompt.prompt();
      const choice = await prompt.userChoice;
      if (choice?.outcome === "accepted") installed = true;
      $("#pwa-install-status").textContent = choice?.outcome === "accepted"
        ? "Browser IDE was installed."
        : "Installation was dismissed. You can try again from the browser menu.";
      renderInstallState();
      return choice?.outcome === "accepted";
    } catch (error) {
      $("#pwa-install-status").textContent = `The browser could not open its install prompt: ${error.message || error}`;
      renderInstallState();
      return false;
    }
  }

  function markUpdateReady() {
    updateReady = true;
    renderUpdateState();
  }

  function observeServiceWorker(registration) {
    let hasControlledPage = Boolean(navigatorObject.serviceWorker?.controller);
    navigatorObject.serviceWorker?.addEventListener("controllerchange", () => {
      if (hasControlledPage) markUpdateReady();
      hasControlledPage = true;
    });
    registration?.addEventListener("updatefound", () => {
      const installing = registration.installing;
      installing?.addEventListener("statechange", () => {
        if (installing.state === "installed" && navigatorObject.serviceWorker?.controller) markUpdateReady();
      });
    });
  }

  async function inspectStorage() {
    try {
      const names = (await cachesObject.keys()).filter((name) => name.startsWith(APP_PREFIX));
      const counts = { app: 0, runtime: 0, packages: 0 };
      for (const name of names) {
        const cache = await cachesObject.open(name);
        const size = (await cache.keys()).length;
        if (name.endsWith("-app")) counts.app += size;
        else if (name === RUNTIME_CACHE) counts.runtime += size;
        else if (name === PACKAGE_CACHE) counts.packages += size;
      }
      const estimate = await navigatorObject.storage?.estimate?.();
      const usage = Number.isFinite(estimate?.usage) ? ` · origin storage ${formatBytes(estimate.usage)}` : "";
      $("#pwa-storage-status").textContent = `Cached resources: app shell ${counts.app}, runtime ${counts.runtime}, packages ${counts.packages}${usage}.`;
      return { ...counts, usage: estimate?.usage, quota: estimate?.quota };
    } catch (error) {
      $("#pwa-storage-status").textContent = `Could not inspect offline storage: ${error.message || error}`;
      return null;
    }
  }

  async function clearOptionalCaches() {
    if (!confirmClear("Clear downloaded compilers, runtimes, and browser packages? The app shell, projects, settings, and workspace dependencies in package.json will remain. Optional resources must be downloaded again before offline use.")) return false;
    try {
      const counts = await inspectCounts();
      await Promise.all([cachesObject.delete(RUNTIME_CACHE), cachesObject.delete(PACKAGE_CACHE)]);
      $("#pwa-storage-status").textContent = `Cleared ${counts.runtime} runtime and ${counts.packages} package cache entries. The app shell, projects, and settings were preserved; optional resources need an online download again.`;
      return true;
    } catch (error) {
      $("#pwa-storage-status").textContent = `Could not clear optional caches: ${error.message || error}`;
      return false;
    }
  }

  async function inspectCounts() {
    const names = await cachesObject.keys();
    const counts = { runtime: 0, packages: 0 };
    if (names.includes(RUNTIME_CACHE)) counts.runtime = (await (await cachesObject.open(RUNTIME_CACHE)).keys()).length;
    if (names.includes(PACKAGE_CACHE)) counts.packages = (await (await cachesObject.open(PACKAGE_CACHE)).keys()).length;
    return counts;
  }

  function reloadForUpdate() {
    if (!updateReady) return false;
    windowObject.location.reload();
    return true;
  }

  windowObject.addEventListener("beforeinstallprompt", onBeforeInstallPrompt);
  windowObject.addEventListener("appinstalled", onInstalled);
  $("#pwa-install")?.addEventListener("click", () => { void install(); });
  $("#pwa-storage-refresh")?.addEventListener("click", () => { void inspectStorage(); });
  $("#pwa-cache-clear")?.addEventListener("click", () => { void clearOptionalCaches(); });
  $("#pwa-update-reload")?.addEventListener("click", reloadForUpdate);
  renderInstallState();
  renderUpdateState();

  return {
    install, inspectStorage, clearOptionalCaches, observeServiceWorker, markUpdateReady,
    isInstalled: () => installed,
    dispose() {
      windowObject.removeEventListener("beforeinstallprompt", onBeforeInstallPrompt);
      windowObject.removeEventListener("appinstalled", onInstalled);
    }
  };
}

function formatBytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  const index = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1);
  return `${(value / 1024 ** index).toFixed(index ? 1 : 0)} ${units[index]}`;
}
