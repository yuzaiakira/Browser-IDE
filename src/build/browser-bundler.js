export class BrowserBundler {
  #worker = null;
  #sequence = 0;
  #jobs = new Map();

  constructor({ createWorker = () => new Worker(new URL("./bundler.worker.js", import.meta.url), { type: "module" }) } = {}) {
    this.createWorker = createWorker;
  }

  #ensureWorker() {
    if (this.#worker) return this.#worker;
    const worker = this.createWorker();
    worker.onmessage = ({ data }) => {
      const job = this.#jobs.get(data?.jobId);
      if (!job) return;
      if (data.type === "progress") { job.onProgress(data.message); return; }
      this.#jobs.delete(job.id);
      job.signal?.removeEventListener("abort", job.abort);
      data.type === "result" ? job.resolve(data.output) : job.reject(new Error(data.message || "Browser build failed."));
    };
    worker.onerror = (event) => this.#failWorker(worker, new Error(event.message || "The browser build worker failed."));
    worker.onmessageerror = () => this.#failWorker(worker, new Error("The browser build worker returned an unreadable message."));
    this.#worker = worker;
    return worker;
  }

  #failWorker(worker, error) {
    if (this.#worker === worker) {
      worker.terminate();
      this.#worker = null;
    }
    for (const job of this.#jobs.values()) {
      job.signal?.removeEventListener("abort", job.abort);
      job.reject(error);
    }
    this.#jobs.clear();
  }

  bundle({ entryPath, files, signal, onProgress = () => {} }) {
    if (signal?.aborted) return Promise.reject(abortError());
    let worker;
    try { worker = this.#ensureWorker(); }
    catch (error) { return Promise.reject(error); }
    const id = ++this.#sequence;
    return new Promise((resolve, reject) => {
      const job = { id, resolve, reject, signal, onProgress };
      job.abort = () => {
        if (!this.#jobs.has(id)) return;
        this.#failWorker(worker, abortError());
      };
      this.#jobs.set(id, job);
      signal?.addEventListener("abort", job.abort, { once: true });
      try { worker.postMessage({ type: "bundle", jobId: id, entryPath, files }); }
      catch (error) { this.#failWorker(worker, error); }
    });
  }

  dispose() {
    if (this.#worker) this.#failWorker(this.#worker, abortError("Browser build worker disposed."));
  }
}

function abortError(message = "Browser build canceled.") {
  const error = new Error(message);
  error.name = "AbortError";
  return error;
}
