export class DebugRuntime {
  #worker = null;
  #sequence = 0;
  #active = null;

  constructor({ createWorker = () => new Worker(new URL("./debugger.worker.js", import.meta.url), { type: "module" }) } = {}) {
    this.createWorker = createWorker;
  }

  get active() { return Boolean(this.#active); }

  start({ source, path, sourceMap = null, breakpoints = [], onEvent = () => {} }) {
    this.stop(false);
    const worker = this.createWorker();
    const runId = ++this.#sequence;
    this.#worker = worker;
    this.#active = { runId, onEvent };
    worker.onmessage = ({ data }) => {
      if (data?.runId !== runId || this.#active?.runId !== runId) return;
      onEvent(data);
      if (data.type === "done") this.#dispose(runId);
    };
    worker.onerror = (event) => {
      if (this.#active?.runId !== runId) return;
      onEvent({ type: "exception", runId, message: event.message || "Debugger worker failed." });
      onEvent({ type: "done", runId, exitCode: 1 });
      this.#dispose(runId);
    };
    try { worker.postMessage({ type: "start", runId, source: String(source), path: String(path), sourceMap, breakpoints }); }
    catch (error) {
      this.#dispose(runId);
      throw error;
    }
    return runId;
  }

  command(action) {
    if (!this.#active) return false;
    this.#worker.postMessage({ type: "command", runId: this.#active.runId, action });
    return true;
  }

  stop(notify = true) {
    const active = this.#active;
    if (!active) return false;
    if (notify) active.onEvent({ type: "done", runId: active.runId, stopped: true, exitCode: 1 });
    this.#dispose(active.runId);
    return true;
  }

  #dispose(runId) {
    if (this.#active?.runId !== runId) return;
    this.#worker?.terminate();
    this.#worker = null;
    this.#active = null;
  }
}
