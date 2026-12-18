import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import git from "isomorphic-git";
import http from "isomorphic-git/http/node";
import { LocalGitRepository, validateGitProxyUrl, validateGitRemoteUrl } from "../src/workspace/local-git.js";
import { startGitHttpTestServer } from "../scripts/git-http-test-server.mjs";

const execFileAsync = promisify(execFile);

test("Git remote URL validation refuses embedded credentials and insecure non-local HTTP", () => {
  assert.throws(() => validateGitRemoteUrl("https://user:token@example.test/repo.git"), /without embedded credentials/);
  assert.throws(() => validateGitRemoteUrl("http://git.example.test/repo.git"), /Use HTTPS/);
  assert.throws(() => validateGitRemoteUrl("https://git.example.test/repo.git?token=secret"), /query strings/);
  assert.equal(validateGitRemoteUrl("http://127.0.0.1:8000/repo.git"), "http://127.0.0.1:8000/repo.git");
  assert.equal(validateGitProxyUrl("https://trusted-proxy.example/git"), "https://trusted-proxy.example/git");
});
test("remote clone, fetch, fast-forward pull, push, auth callback, and conflict handling use real Git HTTP operations", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "browser-ide-git-http-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bare = path.join(root, "remote.git");
  const seed = path.join(root, "seed");
  const cloneDir = path.join(root, "clone");
  const peerDir = path.join(root, "peer");
  await mkdir(seed);
  await execFileAsync("git", ["init", "--bare", bare]);
  await execFileAsync("git", ["--git-dir", bare, "config", "http.receivepack", "true"]);
  await execFileAsync("git", ["-C", seed, "init", "-b", "main"]);
  await execFileAsync("git", ["-C", seed, "config", "user.name", "Transport Test"]);
  await execFileAsync("git", ["-C", seed, "config", "user.email", "git-transport@example.test"]);
  await writeFile(path.join(seed, "README.md"), "one\n");
  await execFileAsync("git", ["-C", seed, "add", "README.md"]);
  await execFileAsync("git", ["-C", seed, "commit", "-m", "initial"]);
  await execFileAsync("git", ["-C", seed, "branch", "-M", "main"]);
  await execFileAsync("git", ["-C", seed, "remote", "add", "origin", bare]);
  await execFileAsync("git", ["-C", seed, "push", "origin", "main"]);
  await execFileAsync("git", ["--git-dir", bare, "symbolic-ref", "HEAD", "refs/heads/main"]);

  const authSeen = [];
  const server = await startGitHttpTestServer(root, { requireAuth: true });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/remote.git`;
  const repo = new LocalGitRepository({ git, fs, http, dir: cloneDir, credentialProvider: () => ({ username: "test-user", password: "ephemeral-secret" }) });
  const originalAuth = repo.credentialProvider;
  repo.credentialProvider = ({ url: requestUrl }) => {
    authSeen.push(requestUrl);
    return originalAuth();
  };

  await repo.cloneRemote({ url });
  assert.deepEqual((await repo.readWorkspace()).map(({ path: file }) => file), ["README.md"]);
  const configuredRemotes = await repo.remotes();
  assert.deepEqual(configuredRemotes.map(({ name }) => name), ["origin"]);
  assert.equal(configuredRemotes.some((remote) => remote.url.includes("ephemeral-secret")), false);
  await repo.configureRemote("origin", url, "https://trusted-proxy.example/git");
  assert.equal((await repo.remotes())[0].corsProxy, "https://trusted-proxy.example/git", "proxy is explicit and persists with this local remote");
  await repo.configureRemote("origin", url);
  const gitConfig = await readFile(path.join(cloneDir, ".git", "config"), "utf8");
  assert.equal(gitConfig.includes("ephemeral-secret"), false, "credentials are not written into the Git remote URL or config");
  await assert.rejects(
    repo.remoteInfo("origin", { username: "wrong-user", password: "unique-sensitive-token" }),
    (error) => /authentication failed/i.test(error.message) && !error.message.includes("unique-sensitive-token") && !error.message.includes("wrong-user"),
    "remote authentication errors do not echo temporary credentials"
  );
  const capabilities = await repo.remoteInfo("origin", { username: "test-user", password: "ephemeral-secret" });
  assert.ok(capabilities.refs?.heads?.main, "remote inspection discovers advertised branches");

  const peer = new LocalGitRepository({ git, fs, http, dir: peerDir });
  await peer.cloneRemote({ url, credentials: { username: "peer", password: "peer-token" } });
  await writeFile(path.join(peerDir, "README.md"), "one\ntwo\n");
  await peer.stage("README.md");
  await peer.commit("peer update", { name: "Peer", email: "peer@example.test" });
  await peer.pushRemote("origin", { username: "peer", password: "peer-token" });

  await repo.fetchRemote("origin", { username: "test-user", password: "ephemeral-secret" });
  assert.ok(await fs.promises.stat(path.join(cloneDir, ".git", "refs", "remotes", "origin", "main")));
  await writeFile(path.join(cloneDir, "README.md"), "local uncommitted\n");
  await assert.rejects(repo.pullRemote("origin", { name: "User", email: "user@example.test" }, { username: "test-user", password: "ephemeral-secret" }), /Commit or discard local changes/);
  const restored = await repo.discard("README.md");
  assert.equal(restored.content, "one\n");
  await repo.pullRemote("origin", null, { username: "test-user", password: "ephemeral-secret" });
  assert.equal(await readFile(path.join(cloneDir, "README.md"), "utf8"), "one\ntwo\n");

  await writeFile(path.join(cloneDir, "README.md"), "one\ntwo\nclient\n");
  await repo.stage("README.md");
  await repo.commit("client update", { name: "User", email: "user@example.test" });
  await repo.pushRemote("origin", { username: "test-user", password: "ephemeral-secret" });
  const remoteText = await execFileAsync("git", ["--git-dir", bare, "show", "refs/heads/main:README.md"], { encoding: "utf8" });
  assert.equal(remoteText.stdout, "one\ntwo\nclient\n");

  await peer.pullRemote("origin", { name: "Peer", email: "peer@example.test" }, { username: "peer", password: "peer-token" });
  await writeFile(path.join(cloneDir, "README.md"), "one\ntwo\nclient-local\n");
  await repo.stage("README.md");
  await repo.commit("local divergent update", { name: "User", email: "user@example.test" });
  await writeFile(path.join(peerDir, "README.md"), "one\ntwo\nclient\npeer\n");
  await peer.stage("README.md");
  await peer.commit("peer divergent update", { name: "Peer", email: "peer@example.test" });
  await peer.pushRemote("origin", { username: "peer", password: "peer-token" });
  await assert.rejects(repo.pushRemote("origin", { username: "test-user", password: "ephemeral-secret" }), /Remote update conflict|not-fast-forward|rejected/i);
  assert.ok(authSeen.length > 0);
  assert.equal(authSeen.some((requestUrl) => requestUrl.includes("ephemeral-secret")), false, "auth callbacks receive a sanitized URL");
});
