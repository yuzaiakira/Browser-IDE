/** Storage-backed project operations shared by workspace UI flows. */
export class ProjectLifecycle {
  constructor(store, { clock = Date.now } = {}) {
    this.store = store;
    this.clock = clock;
  }

  list() {
    return this.store.list();
  }

  async load(fallbackFactory) {
    const projects = await this.store.list();
    const lastId = this.store.getLastProjectId();
    const selected = projects.find((project) => project.id === lastId)
      || projects.sort((left, right) => (right.updatedAt || 0) - (left.updatedAt || 0))[0];
    if (selected) return selected;
    if (typeof fallbackFactory !== "function") return null;
    const fallback = fallbackFactory();
    await this.store.put(fallback);
    return fallback;
  }

  get(id) {
    return this.store.get(id);
  }

  async switchTo(id, saveCurrent = async () => true) {
    if (!await saveCurrent()) return null;
    const target = await this.store.get(id);
    if (!target) return null;
    // put() also updates the last-active project key used during the next startup.
    await this.store.put(target);
    return target;
  }

  async rename(id, name) {
    const target = await this.store.get(id);
    const nextName = String(name || "").trim();
    if (!target || !nextName) return null;
    if (nextName === target.name) return target;
    const expectedUpdatedAt = target.updatedAt ?? null;
    target.name = nextName;
    target.updatedAt = Math.max(Number(this.clock()), Number(expectedUpdatedAt || 0) + 1);
    await this.store.putIfCurrent(target, expectedUpdatedAt);
    return target;
  }

  remove(id) {
    return this.store.delete(id);
  }

  save(project, expectedUpdatedAt) {
    return this.store.putIfCurrent(project, expectedUpdatedAt);
  }

  put(project) {
    return this.store.put(project);
  }
}
