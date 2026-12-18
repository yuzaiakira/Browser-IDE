/** Coordinates editor source preparation, debugger worker lifecycle, and debug UI. */
export function createDebuggerController({
  $, documentObject = document, state, debugRuntime, typeScriptAnalysis, findEntry, isFile, extension,
  syncEditorToFile, appendConsole, showDebugTab, setRuntimeLabel, setStatus
}) {
  let startGeneration = 0;
  let preparing = false;

  function updateControls({ paused = false, active = debugRuntime.active } = {}) {
    $("[data-action='debug-pause']").disabled = !active || paused;
    $("[data-action='debug-resume']").disabled = !active || !paused;
    $("[data-action='debug-step-over']").disabled = !active || !paused;
    $("[data-action='debug-step-into']").disabled = !active || !paused;
    $("[data-action='debug-step-out']").disabled = !active || !paused;
    $("[data-action='debug-stop']").disabled = !active;
  }

  function renderSnapshot(snapshot) {
    $("#debug-location").textContent = `Paused at ${snapshot.path}:${snapshot.line}:${snapshot.column} · ${snapshot.reason}`;
    const stack = $("#debug-call-stack");
    stack.replaceChildren();
    for (const frame of snapshot.callStack || []) {
      const item = documentObject.createElement("li");
      item.textContent = `${frame.name} (${frame.path}:${frame.line})`;
      stack.append(item);
    }
    const variables = $("#debug-variables");
    variables.replaceChildren();
    for (const [name, value] of Object.entries(snapshot.variables || {})) {
      const term = documentObject.createElement("dt"); term.textContent = name;
      const detail = documentObject.createElement("dd");
      detail.textContent = typeof value === "string" ? value : JSON.stringify(value);
      variables.append(term, detail);
    }
    const view = state.editorView;
    const line = view?.state.doc.line(Math.min(snapshot.line, view.state.doc.lines));
    if (line) view.dispatch({ selection: { anchor: line.from }, scrollIntoView: true });
    updateControls({ paused: true });
  }

  async function start() {
    if (debugRuntime.active) { debugRuntime.stop(); return; }
    if (preparing) {
      startGeneration += 1;
      preparing = false;
      setRuntimeLabel("Debugger canceled");
      setStatus("Debugger preparation canceled");
      return;
    }
    const entry = findEntry(state.currentPath);
    if (!entry || !isFile(entry)) { setStatus("Select a JavaScript or TypeScript file to debug", "error"); return; }
    if (!["js", "cjs", "mjs", "ts"].includes(extension(entry.path))) {
      appendConsole("The debugger supports single-file JavaScript and TypeScript. JSX/TSX, module imports, and browser or Node APIs are unsupported.", "error");
      showDebugTab();
      return;
    }
    syncEditorToFile();
    const projectId = state.project?.id;
    const source = findEntry(entry.path)?.content;
    const path = entry.path;
    if (typeof source !== "string") { setStatus("The selected source file cannot be debugged", "error"); return; }
    const generation = ++startGeneration;
    preparing = true;
    $("#debug-location").textContent = "Loading the lazy JavaScript/TypeScript compiler…";
    $("#debug-call-stack").replaceChildren();
    $("#debug-variables").replaceChildren();
    showDebugTab();
    setRuntimeLabel("Starting debugger");
    setStatus("Preparing isolated debugger…");
    const lines = state.editorView?.getBreakpointLines?.() || state.project?.workspaceState?.breakpoints?.[path] || [];
    try {
      const compiled = await typeScriptAnalysis.transpileForDebugging(source, path, { projectId });
      if (generation !== startGeneration) return;
      preparing = false;
      if (state.project?.id !== projectId || state.currentPath !== path || findEntry(path)?.content !== source) {
        setRuntimeLabel("Debugger canceled");
        setStatus("Source changed while the debugger was preparing; start it again.", "error");
        return;
      }
      debugRuntime.start({
        source: compiled.javascript,
        sourceMap: compiled.sourceMap,
        path,
        breakpoints: lines,
        onEvent: (event) => onDebuggerEvent(event, path)
      });
    } catch (error) {
      if (generation !== startGeneration) return;
      preparing = false;
      updateControls({ active: false, paused: false });
      setRuntimeLabel("Debugger failed");
      $("#debug-location").textContent = error.message || String(error);
      appendConsole(`Could not start debugger: ${error.message || error}`, "error");
      setStatus("Could not prepare the debugger", "error");
    }
  }

  function onDebuggerEvent(event, path) {
    if (event.type === "started") {
      setRuntimeLabel("Debugging");
      updateControls({ paused: false, active: true });
    } else if (event.type === "running") {
      $("#debug-location").textContent = "Running in isolated interpreter…";
      updateControls({ paused: false, active: true });
    } else if (event.type === "paused") {
      renderSnapshot(event);
      setStatus(`Paused at ${event.path}:${event.line}`, "info");
    } else if (event.type === "output") {
      appendConsole(event.text, event.level === "error" ? "error" : event.level === "warning" ? "info" : "output");
    } else if (event.type === "exception") {
      const location = event.line ? ` at ${path}:${event.line}` : "";
      $("#debug-location").textContent = `Exception${location}: ${event.message}`;
      appendConsole(`Debugger exception${location}: ${event.message}`, "error");
    } else if (event.type === "done") {
      updateControls({ active: false, paused: false });
      setRuntimeLabel(event.stopped ? "Debugger stopped" : event.exitCode === 0 ? "Debug complete" : "Debug failed");
      if (event.stopped) $("#debug-location").textContent = "Debugging stopped.";
      else if (event.exitCode === 0) $("#debug-location").textContent = `Execution completed after ${event.steps ?? 0} interpreter steps.`;
      setStatus(event.exitCode === 0 ? "Debugging complete" : "Debugger stopped or failed", event.exitCode === 0 ? "success" : "info");
    }
  }

  function command(action) { return debugRuntime.command(action); }

  function stop() {
    if (preparing) {
      startGeneration += 1;
      preparing = false;
      setRuntimeLabel("Debugger canceled");
      setStatus("Debugger preparation canceled");
      updateControls({ active: false, paused: false });
      return true;
    }
    return debugRuntime.stop();
  }

  return { start, command, stop, updateControls, renderSnapshot, get preparing() { return preparing; } };
}
