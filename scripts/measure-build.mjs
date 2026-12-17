import { gzipSync } from "node:zlib";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

const rootPath = decodeURIComponent(new URL("../dist/", import.meta.url).pathname);
const html = await readFile(join(rootPath, "index.html"), "utf8");
const manifest = JSON.parse(await readFile(join(rootPath, ".vite/manifest.json"), "utf8"));
const entryKey = Object.keys(manifest).find((key) => key === "index.html" || (manifest[key].src === "index.html" && manifest[key].isEntry));
if (!entryKey) throw new Error("Could not find the HTML entry in Vite's build manifest.");

function closure(startKeys, followDynamic = false) {
  const found = new Set();
  const visit = (key) => {
    if (!manifest[key] || found.has(key)) return;
    found.add(key);
    for (const imported of [...(manifest[key].imports || []), ...(followDynamic ? manifest[key].dynamicImports || [] : [])]) visit(imported);
  };
  startKeys.forEach(visit);
  return found;
}

const shellKeys = closure([entryKey]);
const editorKey = Object.keys(manifest).find((key) => key.includes("src/editor/code-editor.js") || key.includes("src/editor/code-editor"));
const editorKeys = closure(editorKey ? [editorKey] : []);
const editorReadyKeys = new Set([...shellKeys, ...editorKeys]);
async function measurePaths(assetPaths) {
  const assets = await Promise.all([...assetPaths].map(async (file) => {
    const contents = await readFile(join(rootPath, file));
    return { path: file, bytes: contents.byteLength, gzipBytes: gzipSync(contents).byteLength };
  }));
  return {
    assets: assets.sort((a, b) => b.bytes - a.bytes),
    totalBytes: assets.reduce((sum, asset) => sum + asset.bytes, 0),
    totalGzipBytes: assets.reduce((sum, asset) => sum + asset.gzipBytes, 0)
  };
}

async function measure(keys) {
  const assetPaths = new Set();
  for (const key of keys) {
    const record = manifest[key];
    if (record?.file) assetPaths.add(record.file);
    for (const css of record?.css || []) assetPaths.add(css);
  }
  return measurePaths(assetPaths);
}

const [shellGraph, editorGraph] = await Promise.all([
  measure(shellKeys), measure(editorReadyKeys)
]);
const htmlBytes = Buffer.byteLength(html);
const htmlGzipBytes = gzipSync(Buffer.from(html)).byteLength;
const shell = {
  assets: [{ path: "index.html", bytes: htmlBytes, gzipBytes: htmlGzipBytes }, ...shellGraph.assets],
  totalBytes: htmlBytes + shellGraph.totalBytes,
  totalGzipBytes: htmlGzipBytes + shellGraph.totalGzipBytes
};
const editorReady = {
  assets: [{ path: "index.html", bytes: htmlBytes, gzipBytes: htmlGzipBytes }, ...editorGraph.assets],
  totalBytes: htmlBytes + editorGraph.totalBytes,
  totalGzipBytes: htmlGzipBytes + editorGraph.totalGzipBytes
};
const serviceWorkerManifest = JSON.parse(await readFile(join(rootPath, "precache-manifest.json"), "utf8"));
const deferredPaths = serviceWorkerManifest.runtime.map((path) => path.replace(/^\.\//, ""));
const deferred = await measurePaths(new Set(deferredPaths));
const editorOnlyKeys = new Set([...editorKeys].filter((key) => !shellKeys.has(key)));
const editorChunkBytes = editorOnlyKeys.size ? (await measure(editorOnlyKeys)).totalBytes : 0;
console.log(JSON.stringify({
  shellTransfer: shell,
  firstEditorReadyTransfer: editorReady,
  dynamicEditorChunkBytesForInitialEditor: editorChunkBytes,
  deferredAssets: {
    count: deferred.assets.length,
    totalBytes: deferred.totalBytes,
    totalGzipBytes: deferred.totalGzipBytes,
    largest: deferred.assets.slice(0, 5)
  },
  offlineShell: {
    startupFilesPrecached: serviceWorkerManifest.precache.length,
    deferredFilesCachedAfterFirstRequest: serviceWorkerManifest.runtime.length,
    deferredRuntimeBytes: deferred.totalBytes,
    deferredRuntimeGzipBytes: deferred.totalGzipBytes
  }
}, null, 2));
