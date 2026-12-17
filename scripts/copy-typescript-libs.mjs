import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const projectRoot = fileURLToPath(new URL("../", import.meta.url));
const sourceRoot = join(projectRoot, "node_modules/typescript/lib");
const targetRoot = join(projectRoot, "dist/typescript-libs");
const pending = ["lib.es2022.full.d.ts"];
const files = new Set();
while (pending.length) {
  const name = pending.pop();
  if (files.has(name)) continue;
  const contents = await readFile(join(sourceRoot, name), "utf8");
  files.add(name);
  for (const [, library] of contents.matchAll(/<reference lib="([^"]+)"/g)) pending.push(`lib.${library}.d.ts`);
  for (const [, relative] of contents.matchAll(/<reference path="([^"]+)"/g)) pending.push(relative);
}
await mkdir(targetRoot, { recursive: true });
for (const name of files) await copyFile(join(sourceRoot, name), join(targetRoot, name));
await writeFile(join(targetRoot, "version.json"), `${JSON.stringify({ version: JSON.parse(await readFile(join(projectRoot, "node_modules/typescript/package.json"), "utf8")).version, files: [...files].sort() })}\n`);
const bytes = (await Promise.all([...files].map((name) => stat(join(sourceRoot, name))))).reduce((sum, item) => sum + item.size, 0);
console.log(`Copied ${files.size} deferred TypeScript library files (${bytes} raw bytes).`);
