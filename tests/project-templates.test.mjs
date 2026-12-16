import assert from "node:assert/strict";
import test from "node:test";
import { createProjectTemplate, projectTemplateNames } from "../src/workspace/project-templates.js";

test("project template selector creates runnable vanilla, React, and Vue workspaces", () => {
  assert.deepEqual(projectTemplateNames, ["vanilla", "react", "vue"]);
  const vanilla = createProjectTemplate("Vanilla Demo", "vanilla");
  assert.ok(vanilla.some((entry) => entry.path === "src/main.js" && entry.content.includes("console.log")));

  const react = createProjectTemplate("React Demo", "react");
  const reactPackage = JSON.parse(react.find((entry) => entry.path === "package.json").content);
  assert.equal(reactPackage.dependencies.react, "18.3.1");
  assert.ok(react.find((entry) => entry.path === "src/main.js").content.includes('from "react-dom/client"'));
  assert.ok(react.find((entry) => entry.path === "index.html").content.includes("<div id=\"root\">"));

  const vue = createProjectTemplate("Vue Demo", "vue");
  const vuePackage = JSON.parse(vue.find((entry) => entry.path === "package.json").content);
  assert.equal(vuePackage.dependencies.vue, "3.5.13");
  assert.ok(vue.find((entry) => entry.path === "src/main.js").content.includes('from "vue"'));
  assert.ok(vue.find((entry) => entry.path === "index.html").content.includes("id=\"app\""));
});

test("template output escapes HTML names and rejects unknown templates", () => {
  const entries = createProjectTemplate("<img src=x>", "react");
  assert.ok(entries.find((entry) => entry.path === "index.html").content.includes("&lt;img src=x&gt;"));
  const packageJson = JSON.parse(entries.find((entry) => entry.path === "package.json").content);
  assert.equal(packageJson.name, "img-src-x");
  assert.throws(() => createProjectTemplate("Demo", "angular"), /Unknown project template/);
});
