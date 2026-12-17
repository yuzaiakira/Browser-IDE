const DEFAULT_TIMEOUT_MS = 30_000;

function abortError(message = "Python execution stopped.") {
  if (typeof DOMException === "function") return new DOMException(message, "AbortError");
  const error = new Error(message);
  error.name = "AbortError";
  return error;
}

export class PythonWorkerRuntime {
  #worker = null;
  #active = null;
  #sequence = 0;

  constructor({
    createWorker = () => new Worker(new URL("./python.worker.js", import.meta.url), { type: "module" }),
    timeoutMs = DEFAULT_TIMEOUT_MS
  } = {}) {
    this.createWorker = createWorker;
    this.timeoutMs = timeoutMs;
  }

  get active() { return Boolean(this.#active); }

  #ensureWorker() {
    if (this.#worker) return this.#worker;
    const worker = this.createWorker();
    worker.onmessage = (event) => this.#handleMessage(worker, event.data);
    worker.onerror = (event) => {
      event.preventDefault?.();
      this.#failWorker(worker, new Error(event.message || "The Python worker failed."));
    };
    worker.onmessageerror = () => this.#failWorker(worker, new Error("The Python worker returned an unreadable message."));
    this.#worker = worker;
    return worker;
  }

  #handleMessage(worker, message) {
    const job = this.#active;
    if (!job || job.worker !== worker || message?.runId !== job.id) return;
    if (message.type === "loading") {
      if (job.isActive()) job.onLoading(message.message || "Loading Python runtime…");
      return;
    }
    if (message.type === "output" || message.type === "error-output") {
      if (job.isActive()) job.onOutput(String(message.text ?? ""), message.type === "error-output" ? "error" : "output");
      return;
    }
    if (message.type === "done") {
      this.#settle(job, null, Number.isInteger(message.exitCode) ? message.exitCode : 0);
    } else if (message.type === "result") {
      this.#settle(job, null, message.value);
    } else if (message.type === "failure") {
      const error = new Error(message.message || "Python execution failed.");
      if (message.name) error.name = message.name;
      if (job.operation === "install-packages" && this.#worker === worker) {
        worker.terminate();
        this.#worker = null;
      }
      this.#settle(job, error);
    }
  }

  #clearJob(job) {
    clearTimeout(job.timer);
    job.signal?.removeEventListener("abort", job.abortFromSignal);
    if (job.run?.cancel === job.cancel) job.run.cancel = null;
    if (this.#active === job) this.#active = null;
  }

  #settle(job, error, result) {
    if (this.#active !== job) return;
    this.#clearJob(job);
    error ? job.reject(error) : job.resolve(result);
  }

  #failWorker(worker, error) {
    if (this.#worker === worker) {
      worker.terminate();
      this.#worker = null;
    }
    const job = this.#active;
    if (job?.worker === worker) this.#settle(job, error);
  }

  run({
    entryPath,
    code,
    files = [],
    stdin = "",
    packages = [],
    run,
    signal,
    isActive = () => true,
    onOutput = () => {},
    onLoading = () => {},
    timeoutMs = this.timeoutMs
  }) {
    return this.#request("run", { entryPath, code, files, stdin: String(stdin), packages }, {
      run, signal, isActive, onOutput, onLoading, timeoutMs
    });
  }

  listPackages(options = {}) {
    return this.#request("list-packages", {}, options);
  }

  installPackages(packages, options = {}) {
    return this.#request("install-packages", { packages }, options);
  }

  #request(type, payload, {
    run = null,
    signal,
    isActive = () => true,
    onOutput = () => {},
    onLoading = () => {},
    timeoutMs = this.timeoutMs
  } = {}) {
    if (this.#active) return Promise.reject(new Error("A Python process is already active."));
    if (signal?.aborted) return Promise.reject(abortError());

    let worker;
    try { worker = this.#ensureWorker(); }
    catch (error) { return Promise.reject(error); }

    const id = ++this.#sequence;
    return new Promise((resolve, reject) => {
      const job = { id, worker, run, signal, isActive, onOutput, onLoading, resolve, reject, timer: null, operation: type };
      job.cancel = () => {
        if (this.#active !== job) return;
        this.#clearJob(job);
        if (this.#worker === worker) this.#worker = null;
        worker.terminate();
        reject(abortError());
      };
      job.abortFromSignal = () => job.cancel();
      job.timer = setTimeout(() => {
        if (this.#active !== job) return;
        this.#clearJob(job);
        if (this.#worker === worker) this.#worker = null;
        worker.terminate();
        const label = type === "run" ? "Python runtime" : "Python package operation";
        const error = new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)} seconds.`);
        error.name = "TimeoutError";
        reject(error);
      }, timeoutMs);
      this.#active = job;
      if (run) run.cancel = job.cancel;
      signal?.addEventListener("abort", job.abortFromSignal, { once: true });
      try {
        worker.postMessage({ type, runId: id, ...payload });
      } catch (error) {
        this.#failWorker(worker, error);
      }
    });
  }

  cancel() {
    this.#active?.cancel();
  }

  reset() {
    const job = this.#active;
    if (job) job.cancel();
    this.#worker?.terminate();
    this.#worker = null;
  }
}

export const pythonRuntime = new PythonWorkerRuntime();
