export const projectTemplateNames = Object.freeze([
  "empty", "html", "javascript", "typescript", "python", "c", "cpp", "java", "go", "rust", "react", "vue"
]);

export const projectTemplateDescriptions = Object.freeze({
  empty: "An empty local workspace with no source files.",
  html: "HTML, CSS, and JavaScript preview locally in an isolated browser frame.",
  javascript: "Run JavaScript in a terminable worker. Use Preview for DOM-dependent code.",
  typescript: "Build a multi-file TypeScript web app locally with deferred worker-based semantic diagnostics.",
  python: "Run Python locally with Pyodide. The runtime downloads on first use and is cached for offline use.",
  c: "Requires a compatible remote execution endpoint. Source is sent only after explicit consent.",
  cpp: "Requires a compatible remote execution endpoint. Source is sent only after explicit consent.",
  java: "Requires a compatible remote execution endpoint. Source is sent only after explicit consent.",
  go: "Requires a compatible remote execution endpoint. Source is sent only after explicit consent.",
  rust: "Requires a compatible remote execution endpoint. Source is sent only after explicit consent.",
  react: "React and React DOM are bundled locally. Other pinned dependencies can be fetched on first build.",
  vue: "Vue runtime and single-file component compilation are bundled locally. Other pinned dependencies can be fetched on first build."
});

const file = (path, content) => ({ path, kind: "file", content });
const folder = (path) => ({ path, kind: "folder" });
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
const slug = (value) => String(value).toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "browser-ide-project";
const safeName = (value) => String(value).replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[character]));
const htmlPage = (name, mount = "app", source = "./src/main.js") => `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${safeName(name)}</title></head><body><div id="${mount}"></div><script type="module" src="${source}"></script></body></html>\n`;
const packageFile = (name, dependencies = {}) => file("package.json", json({ name: slug(name), private: true, version: "1.0.0", dependencies }));
const readme = (name, description) => file("README.md", `# ${name}\n\n${description}\n`);

const templates = {
  empty: () => [],
  vanilla(name) {
    return [readme(name, "Vanilla JavaScript project. Run src/main.js to see its output."), folder("src"), file("src/main.js", 'console.log("Hello from your new project!");\n'), packageFile(name)];
  },
  html(name) {
    return [
      readme(name, "HTML, CSS, and JavaScript preview locally in the Browser IDE."),
      file("index.html", `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${safeName(name)}</title><link rel="stylesheet" href="./style.css"></head><body><main><h1>${safeName(name)}</h1><p id="message">Edit this page and press Run.</p><button id="count">Clicks: 0</button></main><script src="./src/main.js"></script></body></html>\n`),
      file("style.css", "body { margin: 0; font: 16px system-ui, sans-serif; color: #23315c; }\nmain { padding: 2rem; }\nbutton { padding: .6rem 1rem; cursor: pointer; }\n"),
      folder("src"),
      file("src/main.js", 'let count = 0;\ndocument.querySelector("#count").addEventListener("click", (event) => {\n  count += 1;\n  event.currentTarget.textContent = `Clicks: ${count}`;\n  console.log(`Clicks: ${count}`);\n});\nconsole.log("HTML template is running");\n')
    ];
  },
  javascript(name) {
    return [readme(name, "Run src/main.js in the isolated JavaScript worker. Use the Preview panel for DOM-dependent code."), folder("src"), file("src/main.js", 'const message = "JavaScript is running";\nconsole.log(message);\n')];
  },
  typescript(name) {
    return [
      readme(name, "A multi-file TypeScript web app. Run index.html to bundle local imports and preview the result."),
      file("index.html", htmlPage(name, "app", "./src/main.ts")),
      folder("src"),
      file("src/main.ts", 'import { greet } from "./greeting";\nconst heading: string = greet("TypeScript");\ndocument.querySelector("#app")!.textContent = heading;\nconsole.log(heading);\n'),
      file("src/greeting.ts", 'export function greet(name: string): string {\n  return `${name} is running`;\n}\n'),
      file("tsconfig.json", json({ compilerOptions: { target: "ES2022", module: "ESNext", strict: true }, include: ["src"] }))
    ];
  },
  python(name) {
    return [
      readme(name, "Run main.py locally with the Pyodide worker. The first run downloads and caches the Python runtime."),
      file("main.py", "from helper import greeting\n\nprint(greeting())\n"),
      file("helper.py", `def greeting():\n    return "${String(name).replace(/[\\\\\n\r"']/g, "") || "Python"} is running"\n`)
    ];
  },
  c(name) {
    return [readme(name, "C starter. Configure a compatible remote execution endpoint before running; the app asks before sending source."), folder("src"), file("src/main.c", '#include <stdio.h>\n\nint main(void) {\n    puts("C is running");\n    return 0;\n}\n')];
  },
  cpp(name) {
    return [readme(name, "C++ starter. Configure a compatible remote execution endpoint before running; the app asks before sending source."), folder("src"), file("src/main.cpp", '#include <iostream>\n\nint main() {\n    std::cout << "C++ is running\\n";\n    return 0;\n}\n')];
  },
  java(name) {
    return [readme(name, "Java starter. Configure a compatible remote execution endpoint before running; the app asks before sending source."), file("Main.java", 'public class Main {\n    public static void main(String[] args) {\n        System.out.println("Java is running");\n    }\n}\n')];
  },
  go(name) {
    return [readme(name, "Go starter. Configure a compatible remote execution endpoint before running; the app asks before sending source."), file("main.go", 'package main\n\nimport "fmt"\n\nfunc main() {\n    fmt.Println("Go is running")\n}\n')];
  },
  rust(name) {
    return [readme(name, "Rust starter. Configure a compatible remote execution endpoint before running; the app asks before sending source."), file("main.rs", 'fn main() {\n    println!("Rust is running");\n}\n')];
  },
  react(name) {
    return [
      readme(name, "React JSX starter. React and React DOM are bundled locally. Additional pinned packages resolve through esm.sh on first build and are cached when available."),
      file("index.html", htmlPage(name, "root", "./src/main.jsx")),
      folder("src"),
      file("src/main.jsx", 'import React from "react";\nimport { createRoot } from "react-dom/client";\nimport App from "./App.jsx";\nimport "./style.css";\n\ncreateRoot(document.getElementById("root")).render(<App />);\n'),
      file("src/App.jsx", 'import { useState } from "react";\nimport { nanoid } from "nanoid";\n\nexport default function App() {\n  const [count, setCount] = useState(0);\n  const [id] = useState(() => nanoid(6));\n  console.log(`React is running · Session ${id} · Clicks: ${count}`);\n  return <main className="app"><h1>React is running</h1><p>Session {id}</p><button onClick={() => setCount((value) => value + 1)}>Clicks: {count}</button></main>;\n}\n'),
      file("src/style.css", "body { margin: 0; font: 16px system-ui, sans-serif; }\n.app { padding: 2rem; color: #23315c; }\nbutton { padding: .6rem 1rem; cursor: pointer; }\n"),
      packageFile(name, { react: "18.3.1", "react-dom": "18.3.1", nanoid: "5.1.16" })
    ];
  },
  vue(name) {
    return [
      readme(name, "Vue single-file component starter. Vue is bundled locally; additional pinned packages resolve through esm.sh on first build and are cached when available."),
      file("index.html", htmlPage(name, "app")),
      folder("src"),
      file("src/main.js", 'import { createApp } from "vue";\nimport App from "./App.vue";\n\ncreateApp(App).mount("#app");\n'),
      file("src/App.vue", '<script setup>\nimport { onMounted, ref } from "vue";\nconst count = ref(0);\nonMounted(() => console.log("Vue is running · Clicks: 0"));\nfunction increment() { count.value++; console.log(`Clicks: ${count.value}`); }\n</script>\n\n<template>\n  <main class="app"><h1>Vue is running</h1><button @click="increment">Clicks: {{ count }}</button></main>\n</template>\n\n<style>\nbody { margin: 0; font: 16px system-ui, sans-serif; }\n.app { padding: 2rem; color: #245c49; }\nbutton { padding: .6rem 1rem; cursor: pointer; }\n</style>\n'),
      packageFile(name, { vue: "3.5.47" })
    ];
  }
};

export function createProjectTemplate(name, template = "html") {
  const projectName = String(name || "untitled-project").trim() || "untitled-project";
  const key = String(template || "html").trim().toLowerCase();
  const create = templates[key];
  if (!create) throw new Error(`Unknown project template: ${template}`);
  return create(projectName);
}
