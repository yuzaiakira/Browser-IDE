import { defineConfig } from "vite";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const pyodideDirectory = fileURLToPath(new URL("./node_modules/pyodide/", import.meta.url));
const pyodideAssets = new Map([
  ["pyodide.mjs", "text/javascript"],
  ["pyodide.asm.js", "text/javascript"],
  ["pyodide.asm.wasm", "application/wasm"],
  ["python_stdlib.zip", "application/zip"],
  ["pyodide-lock.json", "application/json"]
]);

export default defineConfig({
  base: "./",
  publicDir: "public",
  resolve: {
    alias: [{ find: /^vm$/, replacement: fileURLToPath(new URL("./src/runtime/browser-vm-unavailable.js", import.meta.url)) }]
  },
  build: {
    target: "es2022",
    manifest: true,
    outDir: "dist",
    emptyOutDir: true
  },
  configureServer(server) {
    server.middlewares.use("/typescript-libs", (request, response, next) => {
      const file = decodeURIComponent(new URL(request.url || "/", "http://localhost").pathname).replace(/^\/+/, "");
      if (!/^lib\.[a-z0-9.]+\.d\.ts$/i.test(file)) return next();
      readFile(join(fileURLToPath(new URL("./node_modules/typescript/lib/", import.meta.url)), file)).then((contents) => {
        response.statusCode = 200;
        response.setHeader("content-type", "text/plain; charset=utf-8");
        response.setHeader("cache-control", "no-cache");
        response.end(contents);
      }).catch(next);
    });
    server.middlewares.use("/pyodide", (request, response, next) => {
      const file = decodeURIComponent(new URL(request.url || "/", "http://localhost").pathname).replace(/^\/+/, "");
      const mime = pyodideAssets.get(file);
      if (!mime) return next();
      readFile(join(pyodideDirectory, file)).then((contents) => {
        response.statusCode = 200;
        response.setHeader("content-type", mime);
        response.setHeader("cache-control", "no-cache");
        response.end(contents);
      }).catch(next);
    });
  }
});
