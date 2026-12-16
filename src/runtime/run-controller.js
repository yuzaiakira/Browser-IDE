export class RuntimeRunController {
  #active = null;
  #sequence = 0;

  constructor(now = () => globalThis.performance?.now?.() ?? Date.now()) {
    this.now = now;
  }

  get active() {
    return this.#active;
  }

  start(entry) {
    if (this.#active) throw new Error("A runtime process is already active.");
    const run = {
      id: ++this.#sequence,
      entryPath: entry.path,
      startedAt: this.now(),
      controller: new AbortController(),
      canceled: false,
      cancel: null
    };
    this.#active = run;
    return run;
  }

  isActive(run) {
    return this.#active === run && !run.canceled;
  }

  cancel(run = this.#active) {
    if (!run || this.#active !== run) return null;
    run.canceled = true;
    run.controller.abort();
    run.cancel?.();
    this.#active = null;
    return run;
  }

  finish(run) {
    if (!this.isActive(run)) return false;
    this.#active = null;
    return true;
  }
}
