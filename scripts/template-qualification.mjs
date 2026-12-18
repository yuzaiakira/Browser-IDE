import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createProjectTemplate } from "../src/workspace/project-templates.js";

const cases = [
  { template: "c", source: "src/main.c", compile: ["gcc", ["src/main.c", "-o", "build/main"]], run: ["./build/main"], output: "C is running" },
  { template: "cpp", source: "src/main.cpp", compile: ["g++", ["src/main.cpp", "-o", "build/main"]], run: ["./build/main"], output: "C++ is running" },
  { template: "java", source: "Main.java", compile: ["javac", ["Main.java"]], run: ["java", ["-cp", ".", "Main"]], output: "Java is running" },
  { template: "go", source: "main.go", compile: ["go", ["build", "-o", "build/main", "main.go"]], run: ["./build/main"], output: "Go is running" },
  { template: "rust", source: "main.rs", compile: ["rustc", ["main.rs", "-o", "build/main"]], run: ["./build/main"], output: "Rust is running" }
];

const root = await mkdtemp(path.join(os.tmpdir(), "browser-ide-template-qualification-"));
try {
  const results = [];
  for (const item of cases) {
    const workspace = path.join(root, item.template);
    await mkdir(path.join(workspace, "build"), { recursive: true });
    const files = createProjectTemplate(item.template + " qualification", item.template);
    assert.ok(files.some((entry) => entry.path === item.source && entry.kind === "file"), item.template + " template includes its selected source file");
    for (const file of files) {
      if (file.kind !== "file" || typeof file.content !== "string") continue;
      const target = path.join(workspace, file.path);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, file.content, { encoding: "utf8", flag: "wx" });
    }
    const env = {
      ...process.env,
      GOCACHE: path.join(root, "go-cache"),
      GOMODCACHE: path.join(root, "go-mod-cache"),
      CARGO_HOME: path.join(root, "cargo-home")
    };
    run(item.compile[0], item.compile[1], workspace, env);
    const result = run(item.run[0], item.run[1], workspace, env);
    assert.ok(result.stdout.includes(item.output), item.template + " starter executes its actual entry point");
    results.push({ template: item.template, compiler: item.compile[0], output: result.stdout.trim() });
  }
  console.log(JSON.stringify({ result: "PASS", scope: "controlled local compilers in temporary workspaces", templates: results }, null, 2));
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

function run(command, args = [], cwd, env) {
  const result = spawnSync(command, args, { cwd, env, encoding: "utf8", timeout: 60_000, maxBuffer: 1_000_000, windowsHide: true });
  if (result.error) throw new Error(command + " could not run: " + result.error.message);
  assert.equal(result.status, 0, command + " " + args.join(" ") + " failed in the temporary workspace:\n" + result.stdout + "\n" + result.stderr);
  return result;
}
