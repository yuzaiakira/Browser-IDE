import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { access } from "node:fs/promises";

const index = await readFile("index.html", "utf8");
const app = await readFile("src/main.js", "utf8");
const css = await readFile("styles.css", "utf8");
const readme = await readFile("README.md", "utf8");
const serviceWorker = await readFile("sw.js", "utf8");
const manifest = await readFile("manifest.webmanifest", "utf8");

assert.match(index, /id="file-tree"/);
assert.match(index, /id="preview-frame"/);
assert.match(index, /id="stdin-input"/);
assert.match(index, /id="runtime-language"/);
assert.match(index, /rel="manifest"/);
assert.match(index, /id="projects-modal"/);
assert.match(index, /id="project-list"/);
assert.match(index, /src="src\/main\.js\?v=/);
assert.match(app, /indexedDB/);
assert.match(app, /runPython/);
assert.match(app, /AbortController/);
assert.match(app, /stopActiveRun/);
assert.match(app, /stdin/);
assert.match(app, /exportProject/);
assert.match(app, /showDirectoryPicker/);
assert.match(app, /renderProjectList/);
assert.match(app, /serviceWorker/);
assert.match(css, /\.workspace/);
assert.match(readme, /GitHub Pages/);
assert.match(readme, /Multi-project manager/);
assert.match(serviceWorker, /APP_CACHE/);
assert.match(manifest, /"display": "standalone"/);

await access(".github/workflows/deploy-pages.yml");
await access("icon.svg");
console.log("Browser IDE smoke checks passed.");
