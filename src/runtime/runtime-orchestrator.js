import { fileName, extension } from "../shared/paths.js";
import { isBinaryContent } from "../shared/files.js";
import { fileLanguage } from "../editor/languages.js";
import { runJavaScriptInSandbox as defaultJavaScriptRunner } from "./javascript-runner.js";
import { pythonRuntime } from "./python-runtime.js";
import { transpileTypeScript } from "./typescript-runtime.js";
import { describeRemoteEndpoint, executeRemote, remoteLanguages, remoteSourceFiles } from "./remote-executor.js";
import { readWorkspacePackage } from "../workspace/browser-dependencies.js";

export function createRuntimeOrchestrator({
  state, runtimeRuns, $, findEntry, workspaceEntries, syncEditorToFile, previewBuildEntry, buildPreview,
  isFile, appendConsole, clearConsole, setRuntimeLabel, setStatus, showOutputTab, updateRunControls,
  beginExecution = () => null,
  persistPackageLock = () => {},
  runJavaScriptInSandbox = defaultJavaScriptRunner,
  runPythonInWorker = (request) => pythonRuntime.run(request),
  windowObject = window, performanceObject = performance
}) {
  let browserBundler = null;

  function isRunActive(run) { return runtimeRuns.isActive(run); }

  function startRun(entry) {
    const run = runtimeRuns.start(entry);
    run.executionSession = beginExecution(entry.path, run.id);
    updateRunControls(true);
    return run;
  }

  function appendRunOutput(run, message, type = "output") {
    appendConsole(message, type);
    run.executionSession?.append(message, type === "warning" ? "info" : type);
  }

  function stopActiveRun() {
    const run = runtimeRuns.active;
    if (!run) return;
    showOutputTab();
    const elapsed = Math.max(1, Math.round(performanceObject.now() - run.startedAt));
    runtimeRuns.cancel(run);
    updateRunControls(false);
    setRuntimeLabel("Stopped");
    setStatus("Run stopped");
    appendRunOutput(run, "Process stopped by user.", "info");
    run.executionSession?.finish(130, elapsed);
  }

  function finishRun(run, code = 0) {
    if (!isRunActive(run)) return;
    const elapsed = Math.max(1, Math.round(performanceObject.now() - run.startedAt));
    run.executionSession?.finish(code, elapsed);
    appendConsole(`Process exited with code ${code} · ${elapsed} ms.`, code === 0 ? "success" : "error");
    runtimeRuns.finish(run);
    updateRunControls(false);
    setRuntimeLabel(code === 0 ? "Ready" : `Exit ${code}`);
    setStatus(code === 0 ? "Run completed" : "Run failed", code === 0 ? "success" : "error");
  }

  function getStdin() { return $("#stdin-input").value.replace(/\r\n/g, "\n"); }

  async function runActiveFile() {
    if (runtimeRuns.active) { stopActiveRun(); return; }
    syncEditorToFile();
    const entry = findEntry(state.currentPath);
    if (!entry || !isFile(entry)) { appendConsole("Select a file to run.", "error"); return; }
    if (isBinaryContent(entry.content)) { appendConsole("Binary assets cannot be run as source code.", "error"); return; }
    const run = startRun(entry);
    showOutputTab();
    clearConsole();
    setRuntimeLabel(`Running ${fileName(entry.path)}`);
    setStatus("Running…");
    appendConsole(`› ${entry.path}`, "info");
    const language = fileLanguage(entry.path);
    try {
      let exitCode = 0;
      if (language === "html" || language === "css") {
        exitCode = await buildPreview(entry, run.controller.signal);
        if (exitCode === 0) appendRunOutput(run, "Preview updated.", "success");
      } else if (language === "javascript") {
        const sourceExtension = extension(entry.path);
        const entryPath = previewBuildEntry(entry);
        const packages = readWorkspacePackage(workspaceEntries()).dependencies;
        const frameworkPreview = Object.hasOwn(packages, "react") || Object.hasOwn(packages, "vue") || ["jsx", "tsx"].includes(sourceExtension);
        if (frameworkPreview) {
          exitCode = await buildPreview(entry, run.controller.signal);
        } else if (entryPath) {
          const { BrowserBundler } = await import("../build/browser-bundler.js");
          browserBundler ||= new BrowserBundler();
          const output = await browserBundler.bundle({ entryPath, files: workspaceEntries(), signal: run.controller.signal, onProgress: (message) => appendRunOutput(run, message, "info") });
          if (isRunActive(run) && output.lockfile) persistPackageLock(output.lockfile);
      exitCode = await runJavaScript(output.javascript, run);
        } else {
          const executable = ["ts", "tsx"].includes(sourceExtension) ? await transpileTypeScript(entry.content, entry.path, {
            isActive: () => isRunActive(run),
            onLoading: () => appendRunOutput(run, "Loading TypeScript compiler…", "info")
          }) : entry.content;
          if (!isRunActive(run)) return;
          exitCode = await runJavaScript(executable, run);
        }
      } else if (language === "python") await runPython(entry, run);
      else exitCode = await runRemote(entry, run);
      if (isRunActive(run)) finishRun(run, exitCode);
    } catch (error) {
      if (run.canceled || error?.name === "AbortError") return;
      appendRunOutput(run, error.message || error, "error");
      if (isRunActive(run)) finishRun(run, 1);
    }
  }

  function runJavaScript(code, run) {
    $("#preview-empty").hidden = true;
    return runJavaScriptInSandbox({
      frame: $("#preview-frame"),
      windowObject,
      code,
      stdin: getStdin(),
      run,
      runId: run.id,
      isActive: () => isRunActive(run),
      onOutput: (message, type) => appendRunOutput(run, message, type)
    });
  }

  function runPython(entry, run) {
    return runPythonInWorker({
      entryPath: entry.path,
      code: entry.content,
      files: workspaceEntries().filter((file) => file.kind === "file").map(({ path, content }) => ({ path, content })),
      packages: state.project?.workspaceState?.pythonPackages || [],
      stdin: getStdin(),
      run,
      isActive: () => isRunActive(run),
      onOutput: (message, type) => appendRunOutput(run, message, type),
      onLoading: (message) => { setRuntimeLabel(message); appendRunOutput(run, message, "info"); }
    });
  }

  function runtimeTargetFor(entry) {
    const automatic = remoteLanguages[fileLanguage(entry.path)];
    const selectedLanguage = $("#runtime-language").value || state.settings.runtimeLanguage;
    const language = selectedLanguage === "auto" ? automatic?.language : selectedLanguage;
    if (!language) return null;
    return { language, version: $("#runtime-version").value.trim() || "*" };
  }

  async function runRemote(entry, run) {
    const target = runtimeTargetFor(entry);
    if (!target) throw new Error(`No runtime is configured for ${fileLanguage(entry.path)} yet.`);
    const files = remoteSourceFiles(workspaceEntries(), entry, target.language);
    const names = files.map((file) => file.name).join("\n");
    const approved = windowObject.confirm(`This run will send ${files.length} source file(s) and program input to ${describeRemoteEndpoint(state.settings.runtimeEndpoint)}. Continue?\n\n${names}`);
    if (!approved) {
      runtimeRuns.cancel(run);
      updateRunControls(false);
      setRuntimeLabel("Canceled");
      setStatus("Remote run canceled");
      appendRunOutput(run, "Remote run canceled. No source was sent.", "info");
      run.executionSession?.finish(130, Math.max(1, Math.round(performanceObject.now() - run.startedAt)));
      return 0;
    }
    appendRunOutput(run, `Sending ${files.length} source file(s) to ${describeRemoteEndpoint(state.settings.runtimeEndpoint)}…`, "info");
    const result = await executeRemote(entry, target, {
      endpoint: state.settings.runtimeEndpoint,
      stdin: getStdin(),
      signal: run.controller.signal,
      files
    });
    result.output.forEach(({ text, type }) => appendRunOutput(run, text, type));
    return result.exitCode;
  }

  function sendInput(value = $("#stdin-input").value) {
    const run = runtimeRuns.active;
    if (!run) { setStatus("Start a supported runtime before sending input.", "error"); return false; }
    if (typeof run.sendInput !== "function") {
      setStatus("This runtime accepts input only before it starts. JavaScript supports input while running.", "error");
      return false;
    }
    const text = String(value).slice(0, 4096);
    if (!run.sendInput(text)) return false;
    $("#stdin-input").value = "";
    appendRunOutput(run, `stdin> ${text}`, "info");
    setStatus("Input sent to the running program.", "success");
    return true;
  }

  return { runActiveFile, stopActiveRun, isRunActive, runtimeTargetFor, sendInput };
}
