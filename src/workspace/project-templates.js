export const projectTemplateNames = Object.freeze(["vanilla", "react", "vue"]);

const templates = {
  vanilla(name) {
    return [
      { path: "README.md", kind: "file", content: `# ${name}\n\nVanilla JavaScript project. Run src/main.js to see its output.\n` },
      { path: "src", kind: "folder" },
      { path: "src/main.js", kind: "file", content: 'console.log("Hello from your new project!");\n' },
      { path: "package.json", kind: "file", content: JSON.stringify({ name: slug(name), private: true, version: "1.0.0", dependencies: {} }, null, 2) + "\n" }
    ];
  },
  react(name) {
    return [
      { path: "README.md", kind: "file", content: `# ${name}\n\nReact starter using browser ESM imports. Preview requires a first network load to fetch React.\n` },
      { path: "index.html", kind: "file", content: `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(name)}</title></head><body><div id="root"></div><script type="module" src="./src/main.js"></script></body></html>\n` },
      { path: "src", kind: "folder" },
      { path: "src/main.js", kind: "file", content: 'import React, { useState } from "react";\nimport { createRoot } from "react-dom/client";\n\nfunction App() {\n  const [count, setCount] = useState(0);\n  return React.createElement("main", null,\n    React.createElement("h1", null, "React is running"),\n    React.createElement("button", { onClick: () => setCount(count + 1) }, `Clicks: ${count}`)\n  );\n}\n\ncreateRoot(document.getElementById("root")).render(React.createElement(App));\n' },
      { path: "package.json", kind: "file", content: JSON.stringify({ name: slug(name), private: true, version: "1.0.0", dependencies: { react: "18.3.1", "react-dom": "18.3.1" } }, null, 2) + "\n" }
    ];
  },
  vue(name) {
    return [
      { path: "README.md", kind: "file", content: `# ${name}\n\nVue starter using browser ESM imports. Preview requires a first network load to fetch Vue.\n` },
      { path: "index.html", kind: "file", content: `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(name)}</title></head><body><div id="app"></div><script type="module" src="./src/main.js"></script></body></html>\n` },
      { path: "src", kind: "folder" },
      { path: "src/main.js", kind: "file", content: 'import { createApp } from "vue";\n\ncreateApp({\n  data: () => ({ count: 0 }),\n  template: `<main><h1>Vue is running</h1><button @click="count++">Clicks: {{ count }}</button></main>`\n}).mount("#app");\n' },
      { path: "package.json", kind: "file", content: JSON.stringify({ name: slug(name), private: true, version: "1.0.0", dependencies: { vue: "3.5.13" } }, null, 2) + "\n" }
    ];
  }
};

export function createProjectTemplate(name, template = "vanilla") {
  const key = String(template || "vanilla").trim().toLowerCase();
  const create = templates[key];
  if (!create) throw new Error(`Unknown project template: ${template}`);
  return create(String(name || "untitled-project").trim() || "untitled-project");
}

function slug(value) {
  return String(value).toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "browser-ide-project";
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[character]));
}
