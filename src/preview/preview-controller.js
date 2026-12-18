import { fileName } from "../shared/paths.js";
import { resolveWorkspacePage } from "./navigation.js";

/** Owns the asynchronous preview build lifecycle and prevents stale builds from winning. */
export function createPreviewController({
  state,
  workspaceEntries,
  previewBuildEntry,
  buildPreviewDocument,
  getPreviewDiagnostics,
  setStatus,
  appendConsole,
  switchRightTab,
  showPreview,
  uid,
  persistPackageLock = () => {},
  updateHistory = () => {},
  loadBundler = () => import("../build/browser-bundler.js"),
  loadPreviewTools = () => import("./preview-builder.js"),
  parseDocument = (html) => new DOMParser().parseFromString(html, "text/html")
}) {
  let activeController = null;
  let browserBundler = null;
  let currentEntry = null;
  let currentRoute = null;
  let history = [];
  let historyIndex = -1;

  async function previewTools() {
    return loadPreviewTools();
  }

  async function renderEntry(activeEntry, route = null, signal = null) {
    activeController?.abort();
    const controller = new AbortController();
    activeController = controller;
    const abortBuild = () => controller.abort();
    if (signal?.aborted) controller.abort();
    else signal?.addEventListener("abort", abortBuild, { once: true });
    try {
      if (controller.signal.aborted) return 1;
      const entries = workspaceEntries();
      const entryPath = previewBuildEntry(activeEntry);
      let output = null;
      if (entryPath) {
        const { BrowserBundler } = await loadBundler();
        if (controller.signal.aborted) return 1;
        browserBundler ||= new BrowserBundler();
        appendConsole(`Building workspace entry ${entryPath}…`, "info");
        output = await browserBundler.bundle({
          entryPath,
          files: entries,
          signal: controller.signal,
          onProgress: (message) => setStatus(message, "info")
        });
        if (controller.signal.aborted) return 1;
        if (output.lockfile) persistPackageLock(output.lockfile);
        for (const warning of output.warnings) appendConsole(`Build warning: ${warning}`, "info");
        appendConsole(`Built ${output.inputCount} modules (${output.outputBytes.toLocaleString()} bytes).`, "success");
      }
      if (controller.signal.aborted) return 1;
      state.previewNonce = uid();
      const activeRoute = route || { path: activeEntry?.path || "", search: "", hash: "" };
      const tools = await previewTools();
      if (controller.signal.aborted) return 1;
      const buildDocument = buildPreviewDocument || tools.buildPreviewDocument;
      const diagnosticsForPreview = getPreviewDiagnostics || tools.getPreviewDiagnostics;
      const findPreviewPage = tools.findPreviewPage;
      const previewDocument = buildDocument(entries, activeEntry, output, state.previewNonce, activeRoute);
      const previewTitle = parseDocument(previewDocument).title || fileName(activeEntry?.path || "local");
      switchRightTab("preview");
      showPreview(previewDocument, previewTitle, activeRoute);
      currentEntry = findPreviewPage(entries, activeEntry) || activeEntry;
      currentRoute = { path: currentEntry?.path || activeRoute.path, search: activeRoute.search || "", hash: activeRoute.hash || "" };
      for (const diagnostic of diagnosticsForPreview(entries, activeEntry, { bundled: Boolean(output) })) {
        appendConsole(`Preview warning: ${diagnostic}`, "info");
      }
      return 0;
    } catch (error) {
      if (error?.name === "AbortError" || controller.signal.aborted) return 1;
      appendConsole(`Preview build failed: ${error.message || error}`, "error");
      setStatus("Preview build failed", "error");
      return 1;
    } finally {
      signal?.removeEventListener("abort", abortBuild);
      if (activeController === controller) activeController = null;
    }
  }

  function publishHistory() {
    updateHistory({
      path: currentEntry?.path || "",
      search: currentRoute?.search || "",
      hash: currentRoute?.hash || "",
      canGoBack: historyIndex > 0,
      canGoForward: historyIndex >= 0 && historyIndex < history.length - 1
    });
  }

  async function buildPreview(activeEntry, signal = null) {
    const result = await renderEntry(activeEntry, null, signal);
    if (result === 0) {
      currentRoute = { path: currentEntry?.path || "", search: "", hash: "" };
      history = currentRoute.path ? [{ ...currentRoute }] : [];
      historyIndex = history.length - 1;
      publishHistory();
    }
    return result;
  }

  async function navigate(href) {
    if (!currentEntry) return false;
    const route = resolveWorkspacePage(workspaceEntries(), currentEntry.path, href);
    if (!route || (route.path === currentRoute?.path && route.search === currentRoute.search && route.hash === currentRoute.hash)) return false;
    if (await renderEntry(route.entry, route) !== 0) return false;
    history = [...history.slice(0, historyIndex + 1), { path: route.path, search: route.search, hash: route.hash }];
    historyIndex = history.length - 1;
    publishHistory();
    return true;
  }

  async function moveHistory(nextIndex) {
    const route = history[nextIndex];
    if (!route) return false;
    const entry = workspaceEntries().find((item) => item.path === route.path && item.kind === "file");
    if (!entry || await renderEntry(entry, route) !== 0) return false;
    historyIndex = nextIndex;
    publishHistory();
    return true;
  }

  function goBack() { return historyIndex > 0 ? moveHistory(historyIndex - 1) : false; }
  function goForward() { return historyIndex >= 0 && historyIndex < history.length - 1 ? moveHistory(historyIndex + 1) : false; }
  function refresh() { return currentEntry ? renderEntry(currentEntry, currentRoute) : Promise.resolve(1); }

  function cancelBuild() {
    activeController?.abort();
  }

  return { buildPreview, cancelBuild, navigate, goBack, goForward, refresh, publishHistory };
}
