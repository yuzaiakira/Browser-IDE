import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import git from "isomorphic-git";
import { LocalGitRepository } from "../src/workspace/local-git.js";

test("local Git repository supports init, stage, diff, commit, history, branches, and safe discard", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "browser-ide-git-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const repository = new LocalGitRepository({ git, fs, dir });
  const entries = [
    { path: "src", kind: "folder" },
    { path: "src/main.c", kind: "file", content: "int main(void) { return 0; }\n" },
    { path: "logo.png", kind: "file", content: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) }
  ];

  assert.deepEqual(await repository.initialize(entries), [
    { path: "logo.png", head: 0, worktree: 2, stage: 0 },
    { path: "src/main.c", head: 0, worktree: 2, stage: 0 }
  ]);
  assert.deepEqual(await repository.branches(), { current: "main", names: [] });
  assert.deepEqual(await repository.log(), []);
  await repository.stage("src/main.c");
  await repository.stage("logo.png");
  const commitId = await repository.commit("Add initial files", { name: "IDE User", email: "ide@example.test" });
  assert.match(commitId, /^[0-9a-f]{40}$/);
  assert.deepEqual(await repository.status(), []);
  assert.equal((await repository.log(1))[0].commit.message, "Add initial files\n");
  assert.equal((await repository.diff("logo.png")).binary, true);

  const changed = [
    ...entries,
    { path: "README.md", kind: "file", content: "one\ntwo\n" }
  ].filter((entry) => entry.path !== "src/main.c").concat({ path: "src/main.c", kind: "file", content: "int main(void) { return 1; }\n" });
  await repository.syncWorkspace(changed);
  const status = await repository.status();
  assert.deepEqual(status.map(({ path: file }) => file), ["README.md", "src/main.c"]);
  const diff = await repository.diff("src/main.c");
  assert.ok(diff.lines.some((line) => line.type === "deletion" && line.text.includes("return 0")));
  assert.ok(diff.lines.some((line) => line.type === "addition" && line.text.includes("return 1")));

  const restored = await repository.discard("src/main.c");
  assert.equal(restored.content, "int main(void) { return 0; }\n");
  assert.deepEqual((await repository.status()).map(({ path: file }) => file), ["README.md"]);
  await repository.stage("README.md");
  await repository.commit("Add readme", { name: "IDE User", email: "ide@example.test" });
  await repository.createBranch("feature/workspace");
  assert.ok((await repository.branches()).names.includes("feature/workspace"));
  await repository.checkout("feature/workspace");
  assert.equal((await repository.branches()).current, "feature/workspace");
  await assert.rejects(repository.createBranch("../unsafe"), /valid branch name/);
});

test("workspace Git synchronization refuses Git metadata paths and preserves binary bytes", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "browser-ide-git-sync-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const repository = new LocalGitRepository({ git, fs, dir });
  await assert.rejects(repository.syncWorkspace([{ path: "src/.git/config", kind: "file", content: "unsafe" }]), /Git metadata/);
  await repository.syncWorkspace([{ path: "assets/image.png", kind: "file", content: new Uint8Array([0, 255, 7]) }]);
  assert.deepEqual([...await fs.promises.readFile(path.join(dir, "assets/image.png"))], [0, 255, 7]);
});
