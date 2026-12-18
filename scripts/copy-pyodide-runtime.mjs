import { copyFile, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const source = join(projectRoot, "node_modules/pyodide");
const destination = join(projectRoot, "dist/pyodide");
const runtimeFiles = ["pyodide.mjs", "pyodide.asm.js", "pyodide.asm.wasm", "python_stdlib.zip", "pyodide-lock.json"];

await mkdir(destination, { recursive: true });
for (const file of runtimeFiles) await copyFile(join(source, file), join(destination, file));
console.log(`Copied the pinned Pyodide runtime (${runtimeFiles.length} files) into the deferred production asset directory.`);
