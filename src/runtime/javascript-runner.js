export function runJavaScriptInSandbox({ frame, windowObject, code, run, runId, isActive, onOutput, timeoutMs = 8000 }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timeoutId;
    const safeCode = String(code).replace(/<\/script/gi, "<\\/script");
    const srcdoc = `<!doctype html><html><body><script type="module">
      let failed = false;
      const format = (value) => {
        if (value instanceof Error) return value.stack || value.name + ": " + value.message;
        try { return typeof value === "string" ? value : JSON.stringify(value, null, 2) ?? String(value); }
        catch { return String(value); }
      };
      const send = (level, args) => parent.postMessage({ source: "browser-ide-runtime", runId: ${runId}, level, args: args.map(format) }, "*");
      for (const level of ["log", "info", "warn", "error"]) {
        const original = console[level];
        console[level] = (...args) => { if (level === "error") failed = true; send(level === "warn" ? "info" : level, args); original(...args); };
      }
      window.addEventListener("error", (event) => { failed = true; send("error", [event.message]); });
      window.addEventListener("unhandledrejection", (event) => { failed = true; send("error", [event.reason]); });
      try { await (async () => { ${safeCode}\n })(); }
      catch (error) { failed = true; send("error", [error.stack || error.message || error]); }
      await new Promise((resolve) => setTimeout(resolve, 0));
      parent.postMessage({ source: "browser-ide-runtime", runId: ${runId}, done: true, exitCode: failed ? 1 : 0 }, "*");
    <\/script></body></html>`;
    const cleanup = () => {
      windowObject.removeEventListener("message", handler);
      clearTimeout(timeoutId);
      if (run) run.cancel = null;
    };
    const settle = (value) => {
      if (settled) return;
      settled = true;
      cleanup();
      value instanceof Error ? reject(value) : resolve(value);
    };
    const handler = (event) => {
      if (!isActive() || event.source !== frame.contentWindow || event.data?.source !== "browser-ide-runtime" || event.data.runId !== runId) return;
      if (event.data.done) { settle(Number(event.data.exitCode) || 0); return; }
      const type = event.data.level === "error" ? "error" : event.data.level === "info" ? "info" : "output";
      onOutput(event.data.args.join(" "), type);
    };
    if (run) run.cancel = () => { frame.srcdoc = "<!doctype html><title>Stopped</title>"; settle(null); };
    windowObject.addEventListener("message", handler);
    frame.srcdoc = srcdoc;
    timeoutId = setTimeout(() => {
      frame.srcdoc = "<!doctype html><title>Timed out</title>";
      settle(new Error(`JavaScript runtime timed out after ${Math.round(timeoutMs / 1000)} seconds.`));
    }, timeoutMs);
  });
}
