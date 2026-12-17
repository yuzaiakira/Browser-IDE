export function runJavaScriptInSandbox({ frame, windowObject, code, stdin = "", run, runId, isActive, onOutput, timeoutMs = 8000, maxOutputBytes = 1_000_000 }) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timeoutId;
    let cancelFallback;
    const workerProgram = `self.onmessage = async () => {
      let failed = false;
      let outputBytes = 0;
      let outputLimited = false;
      const maxOutputBytes = ${Math.max(1024, Math.min(10_000_000, Number(maxOutputBytes) || 1_000_000))};
      const inputText = ${JSON.stringify(String(stdin ?? ""))};
      const inputLines = inputText.replace(/\\r\\n/g, "\\n").split("\\n");
      self.stdin = inputText;
      self.readLine = () => inputLines.length ? inputLines.shift() : null;
      const format = (value) => {
        if (value instanceof Error) return value.stack || value.name + ": " + value.message;
        try { return typeof value === "string" ? value : JSON.stringify(value, null, 2) ?? String(value); }
        catch { return String(value); }
      };
      const send = (level, values) => {
        const args = values.map(format);
        const size = args.reduce((sum, item) => sum + new TextEncoder().encode(item).length, 0);
        if (level !== "error" && outputBytes + size > maxOutputBytes) {
          if (!outputLimited) { outputLimited = true; postMessage({ level: "info", args: ["Output limit reached; remaining output was discarded."] }); }
          return;
        }
        outputBytes += size;
        postMessage({ level, args });
      };
      for (const level of ["log", "info", "warn", "error"]) {
        const original = console[level];
        console[level] = (...args) => { if (level === "error") failed = true; send(level === "warn" ? "info" : level, args); original(...args); };
      }
      self.addEventListener("error", (event) => { failed = true; send("error", [event.message]); });
      self.addEventListener("unhandledrejection", (event) => { failed = true; send("error", [event.reason]); });
      try { await (async () => { ${String(code)}\n })(); }
      catch (error) { failed = true; send("error", [error.stack || error.message || error]); }
      postMessage({ done: true, exitCode: failed ? 1 : 0 });
    };`;
    const workerLiteral = JSON.stringify(workerProgram).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
    const srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; worker-src blob:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none"><script>
      const runId = ${JSON.stringify(runId)};
      const report = (message) => parent.postMessage({ source: "browser-ide-runtime", runId, level: "error", args: [String(message)] }, "*");
      const release = () => { if (worker) worker.terminate(); if (workerUrl) URL.revokeObjectURL(workerUrl); worker = null; workerUrl = null; };
      let worker = null;
      let workerUrl = null;
      addEventListener("message", (event) => {
        if (event.source !== parent || event.data?.source !== "browser-ide-runtime-control" || event.data.runId !== runId) return;
        release();
        parent.postMessage({ source: "browser-ide-runtime", runId, done: true, canceled: true, exitCode: 130 }, "*");
      });
      try {
        workerUrl = URL.createObjectURL(new Blob([${workerLiteral}], { type: "text/javascript" }));
        worker = new Worker(workerUrl);
        worker.onmessage = ({ data }) => {
          if (data?.done) { release(); parent.postMessage({ source: "browser-ide-runtime", runId, ...data }, "*"); return; }
          parent.postMessage({ source: "browser-ide-runtime", runId, ...data }, "*");
        };
        worker.onerror = (event) => {
          event.preventDefault();
          report(event.message || "JavaScript worker failed.");
          release();
          parent.postMessage({ source: "browser-ide-runtime", runId, done: true, exitCode: 1 }, "*");
        };
        worker.postMessage({ type: "run" });
      } catch (error) {
        report(error.stack || error.message || error);
        release();
        parent.postMessage({ source: "browser-ide-runtime", runId, done: true, exitCode: 1 }, "*");
      }
    </script>`;
    const cleanup = () => {
      windowObject.removeEventListener("message", handler);
      clearTimeout(timeoutId);
      clearTimeout(cancelFallback);
      if (run?.cancel === cancel) run.cancel = null;
    };
    const settle = (value) => {
      if (settled) return;
      settled = true;
      cleanup();
      value instanceof Error ? reject(value) : resolve(value);
    };
    const cancel = () => {
      if (settled) return;
      frame.contentWindow.postMessage({ source: "browser-ide-runtime-control", runId }, "*");
      cancelFallback = setTimeout(() => {
        if (settled) return;
        frame.srcdoc = "<!doctype html><title>Stopped</title>";
        settle(null);
      }, 250);
    };
    const handler = (event) => {
      if (!isActive() || event.source !== frame.contentWindow || event.data?.source !== "browser-ide-runtime" || event.data.runId !== runId) return;
      if (event.data.done) { settle(event.data.canceled ? null : Number(event.data.exitCode) || 0); return; }
      const type = event.data.level === "error" ? "error" : event.data.level === "info" ? "info" : "output";
      onOutput((event.data.args || []).join(" "), type);
    };
    if (run) run.cancel = cancel;
    windowObject.addEventListener("message", handler);
    frame.srcdoc = srcdoc;
    timeoutId = setTimeout(() => {
      frame.srcdoc = "<!doctype html><title>Timed out</title>";
      settle(new Error(`JavaScript runtime timed out after ${Math.round(timeoutMs / 1000)} seconds.`));
    }, timeoutMs);
  });
}
