import { readFile, readdir, writeFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";

const root = new URL("../dist/", import.meta.url);
const rootPath = decodeURIComponent(root.pathname);
const files = [];

async function visit(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const absolute = join(directory, entry.name);
    if (entry.isDirectory()) {
      await visit(absolute);
      continue;
    }
    const path = relative(rootPath, absolute).split(sep).join("/");
    if (path === "sw.js" || path === "precache-manifest.json" || path === ".vite/manifest.json") continue;
    files.push(`./${path}`);
  }
}

await visit(rootPath);
files.sort();
const html = await readFile(join(rootPath, "index.html"), "utf8");
const precache = new Set(["./index.html", "./.nojekyll", "./icon.svg", "./manifest.webmanifest"]);
for (const match of html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi)) {
  precache.add(match[1].startsWith("./") ? match[1] : `./${match[1]}`);
}
for (const match of html.matchAll(/<link\b[^>]*\brel=["']stylesheet["'][^>]*>/gi)) {
  const asset = match[0].match(/\bhref=["']([^"']+)["']/i)?.[1];
  if (asset) precache.add(asset.startsWith("./") ? asset : `./${asset}`);
}
const manifest = {
  precache: [...precache].filter((path) => files.includes(path)).sort(),
  runtime: files.filter((path) => !precache.has(path))
};
await writeFile(join(rootPath, "precache-manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Wrote precache manifest for ${manifest.precache.length} startup files and ${manifest.runtime.length} on-demand assets.`);
