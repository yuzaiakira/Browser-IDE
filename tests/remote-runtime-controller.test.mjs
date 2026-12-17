import assert from "node:assert/strict";
import test from "node:test";
import { createRemoteRuntimeController } from "../src/runtime/remote-runtime-controller.js";

class Element {
  value = "";
  textContent = "";
  hidden = true;
  disabled = false;
  classes = new Set();
  classList = {
    add: (...names) => names.forEach((name) => this.classes.add(name)),
    remove: (...names) => names.forEach((name) => this.classes.delete(name))
  };
  replaceChildren(...children) { this.children = children; }
}

function harness(discover) {
  const nodes = new Map([
    ["#runtime-catalog-endpoint", Object.assign(new Element(), { value: "https://provider.test/runtimes" })],
    ["[data-action=\"discover-runtimes\"]", new Element()],
    ["[data-action=\"cancel-runtime-discovery\"]", new Element()],
    ["#runtime-discovery-status", new Element()],
    ["#runtime-version-options", new Element()]
  ]);
  const language = Object.assign(new Element(), { value: "auto", options: ["auto", "c", "c++", "java", "go", "rust", "ruby", "bash"].map((value) => ({ value, disabled: false })) });
  Object.defineProperty(language, "selectedOptions", { get() { return language.options.filter((option) => option.value === language.value); } });
  nodes.set("#runtime-language", language);
  const calls = [];
  const controller = createRemoteRuntimeController({
    $: (selector) => nodes.get(selector),
    documentObject: { createElement: () => new Element() },
    getExecutionEndpoint: () => "https://provider.test/execute",
    describeEndpoint: (endpoint) => new URL(endpoint).origin + new URL(endpoint).pathname,
    discover
  });
  return { controller, nodes, calls, language };
}

test("remote runtime controller discovers capabilities and exposes matching version suggestions", async () => {
  const { controller, nodes, language } = harness(async (options) => {
    assert.equal(options.endpoint, "https://provider.test/execute");
    assert.equal(options.catalogEndpoint, "https://provider.test/runtimes");
    return {
      runtimes: [{ language: "c", version: "10.2", aliases: [] }, { language: "c", version: "11.1", aliases: [] }, { language: "rust", version: "1.8", aliases: [] }],
      supportedLanguages: ["c", "rust"]
    };
  });
  await controller.discover();
  assert.match(nodes.get("#runtime-discovery-status").textContent, /Runtime and version listing are supported/);
  assert.equal(language.options.find((option) => option.value === "java").disabled, true);
  language.value = "c";
  controller.renderVersions();
  assert.deepEqual(nodes.get("#runtime-version-options").children.map(({ value }) => value), ["10.2", "11.1"]);
});

test("remote runtime controller handles cancellation and clears stale versions after provider failures", async () => {
  let first = true;
  const { controller, nodes, language } = harness((_options) => {
    if (first) {
      first = false;
      return new Promise((_resolve, reject) => _options.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true }));
    }
    return Promise.reject(new Error("CORS refused the request"));
  });
  const pending = controller.discover();
  assert.equal(nodes.get("[data-action=\"cancel-runtime-discovery\"]").hidden, false);
  controller.cancel();
  await pending;
  assert.match(nodes.get("#runtime-discovery-status").textContent, /canceled/i);
  assert.equal(nodes.get("[data-action=\"discover-runtimes\"]").disabled, false);

  await controller.discover();
  assert.match(nodes.get("#runtime-discovery-status").textContent, /CORS refused/);
  assert.equal(nodes.get("#runtime-discovery-status").classes.has("is-error"), true);
  assert.equal(language.options.some((option) => option.disabled), false);
  assert.deepEqual(nodes.get("#runtime-version-options").children, []);
});

test("remote runtime controller rejects an empty catalog endpoint without contacting a provider", async () => {
  let called = false;
  const { controller, nodes } = harness(async () => { called = true; return { runtimes: [], supportedLanguages: [] }; });
  nodes.get("#runtime-catalog-endpoint").value = " ";
  await controller.discover();
  assert.equal(called, false);
  assert.match(nodes.get("#runtime-discovery-status").textContent, /Enter a runtime catalog URL/);
});
