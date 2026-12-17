import assert from "node:assert/strict";
import test from "node:test";
import { createProjectTemplate, projectTemplateNames } from "../src/workspace/project-templates.js";

test("project template selector creates the supported local and remote-runtime workspaces", () => {
  assert.deepEqual(projectTemplateNames, ["empty", "html", "javascript", "typescript", "python", "c", "cpp", "java", "go", "rust", "react", "vue"]);
  assert.deepEqual(createProjectTemplate("Empty", "empty"), []);
  const html = createProjectTemplate("HTML Demo", "html");
  assert.ok(html.some((entry) => entry.path === "index.html" && entry.content.includes("./src/main.js")));
  assert.ok(html.some((entry) => entry.path === "style.css"));
  assert.ok(html.some((entry) => entry.path === "src/main.js" && entry.content.includes("addEventListener")));
  const javascript = createProjectTemplate("JS Demo", "javascript");
  assert.ok(javascript.some((entry) => entry.path === "src/main.js" && entry.content.includes("console.log")));
  const typescript = createProjectTemplate("TS Demo", "typescript");
  assert.ok(typescript.some((entry) => entry.path === "src/main.ts" && entry.content.includes("from \"./greeting\"")));
  assert.ok(typescript.some((entry) => entry.path === "src/greeting.ts"));
  const python = createProjectTemplate("Python Demo", "python");
  assert.ok(python.some((entry) => entry.path === "main.py" && entry.content.includes("from helper import greeting")));
  assert.ok(python.some((entry) => entry.path === "helper.py"));
  const remoteTemplates = { c: "src/main.c", cpp: "src/main.cpp", java: "Main.java", go: "main.go", rust: "main.rs" };
  for (const [template, path] of Object.entries(remoteTemplates)) {
    const entries = createProjectTemplate(`${template} Demo`, template);
    assert.ok(entries.some((entry) => entry.path === path && entry.kind === "file"), `${template} template has a compatible source entry`);
    assert.match(entries.find((entry) => entry.path === "README.md").content, /remote execution endpoint/);
  }
  const vanilla = createProjectTemplate("Vanilla Demo", "vanilla");
  assert.ok(vanilla.some((entry) => entry.path === "src/main.js" && entry.content.includes("console.log")));

  const react = createProjectTemplate("React Demo", "react");
  const reactPackage = JSON.parse(react.find((entry) => entry.path === "package.json").content);
  assert.equal(reactPackage.dependencies.react, "18.3.1");
  assert.equal(reactPackage.dependencies["react-dom"], "18.3.1");
  assert.equal(reactPackage.dependencies.nanoid, "5.1.16");
  assert.ok(react.find((entry) => entry.path === "src/main.jsx").content.includes('from "react-dom/client"'));
  assert.match(react.find((entry) => entry.path === "src/App.jsx").content, /<button.*onClick/);
  assert.ok(react.find((entry) => entry.path === "src/App.jsx").content.includes('from "nanoid"'));
  assert.ok(react.find((entry) => entry.path === "src/style.css"));
  assert.ok(react.find((entry) => entry.path === "index.html").content.includes("<div id=\"root\">"));

  const vue = createProjectTemplate("Vue Demo", "vue");
  const vuePackage = JSON.parse(vue.find((entry) => entry.path === "package.json").content);
  assert.equal(vuePackage.dependencies.vue, "3.5.47");
  assert.ok(vue.find((entry) => entry.path === "src/main.js").content.includes('from "vue"'));
  assert.ok(vue.find((entry) => entry.path === "src/App.vue").content.includes("<script setup>"));
  assert.ok(vue.find((entry) => entry.path === "src/App.vue").content.includes("<style>"));
  assert.ok(vue.find((entry) => entry.path === "index.html").content.includes("id=\"app\""));
});

test("template output escapes HTML names and rejects unknown templates", () => {
  const entries = createProjectTemplate("<img src=x>", "react");
  assert.ok(entries.find((entry) => entry.path === "index.html").content.includes("&lt;img src=x&gt;"));
  const packageJson = JSON.parse(entries.find((entry) => entry.path === "package.json").content);
  assert.equal(packageJson.name, "img-src-x");
  assert.throws(() => createProjectTemplate("Demo", "angular"), /Unknown project template/);
});
