import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { describeRemoteEndpoint, executeRemote, remoteLanguages, remoteSourceFiles } from "../src/runtime/remote-executor.js";

test("remote runtime mapping uses the expected bridge language ids", () => {
  assert.equal(remoteLanguages.cpp.language, "c++");
  assert.equal(remoteLanguages.shell.language, "bash");
});

test("remote destination display omits credentials and query values", () => {
  assert.equal(describeRemoteEndpoint("https://user:secret@executor.test/run?token=hidden"), "https://executor.test/run");
});

test("remote executor returns output and a truthful process code", async () => {
  const result = await executeRemote(
    { path: "src/main.c", content: "int main(){}" },
    { language: "c", version: "*" },
    {
      endpoint: "https://executor.test/run",
      stdin: "",
      fetchImpl: async (url, options) => {
        assert.equal(url, "https://executor.test/run");
        assert.match(options.body, /"name":"src\/main\.c"/);
        return { ok: true, text: async () => JSON.stringify({ run: { stdout: "warning", stderr: "bad", code: 3 } }) };
      }
    }
  );
  assert.equal(result.exitCode, 3);
  assert.deepEqual(result.output.map(({ text, type }) => [text, type]), [["warning", "output"], ["bad", "error"]]);
});

test("remote executor rejects invalid response shapes", async () => {
  await assert.rejects(executeRemote(
    { path: "main.c", content: "" },
    { language: "c" },
    { endpoint: "https://executor.test", stdin: "", fetchImpl: async () => ({ ok: true, text: async () => "[]" }) }
  ), /invalid response shape/);
});

test("multi-file selection includes related source but excludes binary and unrelated files", () => {
  const active = { path: "src/main.c", kind: "file", content: "#include \"lib.h\"" };
  const files = remoteSourceFiles([
    active,
    { path: "src/lib.h", kind: "file", content: "int answer(void);" },
    { path: "notes.txt", kind: "file", content: "private notes" },
    { path: "secret.c", kind: "file", content: "int token;" },
    { path: "image.png", kind: "file", content: new Uint8Array([0, 1]) }
  ], active, "c");
  assert.deepEqual(files.map((file) => file.name), ["src/main.c", "src/lib.h", "secret.c"]);
});

test("local controlled HTTP executor receives multiple files and returns compiler and run output", async (t) => {
  let payload;
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    payload = JSON.parse(Buffer.concat(chunks).toString());
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ compile: { stderr: "compiled", code: 0 }, run: { stdout: "42\n", stderr: "", code: 0 } }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const endpoint = `http://127.0.0.1:${server.address().port}/execute`;
  const result = await executeRemote({ path: "main.c", content: "" }, { language: "c", version: "1" }, {
    endpoint,
    stdin: "input",
    files: [{ name: "src/main.c", content: "int main(){}" }, { name: "src/lib.c", content: "int answer(){return 42;}" }]
  });
  assert.deepEqual(payload.files.map((file) => file.name), ["src/main.c", "src/lib.c"]);
  assert.equal(payload.stdin, "input");
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.output.map(({ text, type }) => [text, type]), [["42\n", "output"], ["compiled", "error"]]);
});

test("remote executor reports HTTP rate limits and network errors", async () => {
  await assert.rejects(executeRemote({ path: "a.c", content: "" }, { language: "c" }, {
    endpoint: "http://127.0.0.1:1/", fetchImpl: async () => ({ ok: false, status: 429, text: async () => "limited" })
  }), /rate limit/);
  await assert.rejects(executeRemote({ path: "a.c", content: "" }, { language: "c" }, {
    endpoint: "http://127.0.0.1:1/", fetchImpl: async () => { throw new TypeError("offline"); }
  }), /Could not reach.*offline/);
});

test("remote executor cancellation and timeout are distinct", async () => {
  const controller = new AbortController();
  const pending = executeRemote({ path: "a.c", content: "" }, { language: "c" }, {
    endpoint: "http://127.0.0.1:1/", signal: controller.signal,
    fetchImpl: (_url, { signal }) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true }))
  });
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });

  await assert.rejects(executeRemote({ path: "a.c", content: "" }, { language: "c" }, {
    endpoint: "http://127.0.0.1:1/", timeoutMs: 5,
    fetchImpl: (_url, { signal }) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true }))
  }), /timed out/);
});
