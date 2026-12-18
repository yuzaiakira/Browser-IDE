import test from "node:test";
import assert from "node:assert/strict";
import { createGitUiController } from "../src/workspace/git-ui-controller.js";

function fixture(repository) {
  const elements = new Map();
  const get = (selector) => {
    if (!elements.has(selector)) {
      elements.set(selector, {
        value: "", textContent: "", hidden: false,
        classList: { toggle(name, enabled) { this[name] = enabled; } }
      });
    }
    return elements.get(selector);
  };
  const state = { project: { id: "project-a" }, currentPath: "main.js", openFiles: ["main.js"], fileSystem: null };
  const messages = [];
  const controller = createGitUiController({
    $: get,
    state,
    documentObject: { createElement: () => ({ dataset: {}, classList: { add() {} }, append() {}, replaceChildren() {} }) },
    windowObject: { confirm: () => true, prompt: () => null },
    getRepository: async () => repository,
    getWorkspaceEntries: () => [{ path: "main.js", kind: "file", content: "source" }],
    syncProjectEntries() {}, setFileSystem() {}, findEntry: () => ({ kind: "file", path: "main.js" }),
    firstFile: () => ({ kind: "file", path: "main.js" }), createEditor() {}, renderAll() {}, setDirty() {}, scheduleSave() {},
    appendConsole: (message) => messages.push(message)
  });
  return { controller, get, state, messages };
}

test("Git UI controller initializes a local repository and reports real repository status", async () => {
  let initializedWith;
  const repository = {
    async initialize(entries) { initializedWith = entries; },
    async isInitialized() { return false; }
  };
  const { controller, get } = fixture(repository);
  await controller.runAction("git-init");
  assert.equal(initializedWith[0].path, "main.js");
  assert.equal(get("#git-output").textContent, "Initialize a browser-local repository for this project.");
  assert.equal(get("#git-init").hidden, false);
  assert.equal(get("#git-controls").hidden, true);
});

test("Git UI controller supplies credentials for one remote operation and clears the password on failure", async () => {
  let received;
  const repository = {
    async cloneRemote(options) { received = options; throw new Error("controlled transport failure"); }
  };
  const { controller, get, messages } = fixture(repository);
  get("#git-remote-url").value = "http://127.0.0.1/repository.git";
  get("#git-remote-name").value = "origin";
  get("#git-remote-username").value = "user";
  get("#git-remote-password").value = "temporary-token";
  await controller.runAction("git-clone");
  assert.deepEqual(received.credentials, { username: "user", password: "temporary-token" });
  assert.equal(get("#git-remote-password").value, "");
  assert.equal(get("#git-output").textContent, "controlled transport failure");
  assert.ok(messages.some((message) => message.includes("controlled transport failure")));
  assert.ok(!JSON.stringify(messages).includes("temporary-token"));
});
