import assert from "node:assert/strict";
import test from "node:test";
import { diagnoseSource, supportsDiagnostics } from "../src/editor/diagnostics.js";

test("diagnostics accurately mark JavaScript, TypeScript, TSX, JSON, CSS, HTML, and Python syntax errors", async () => {
  const cases = [
    ["src/main.js", "const value = ;", 1],
    ["src/main.ts", "const value: string = ;", 1],
    ["src/App.tsx", "export default () => <div>", 1],
    ["package.json", '{\n  "foo": nope\n}', 2],
    ["src/style.css", ".card { color red;", 1],
    ["src/index.html", "<html><body></html>", 1],
    ["src/main.py", "def greet(:\n    pass", 1]
  ];
  for (const [path, source, line] of cases) {
    const diagnostics = await diagnoseSource(path, source);
    assert.equal(diagnostics.length, 1, `${path} reports one syntax problem`);
    assert.equal(diagnostics[0].path, path);
    assert.equal(diagnostics[0].severity, "error");
    assert.equal(diagnostics[0].line, line, `${path} diagnostic has the expected source line`);
    assert.ok(diagnostics[0].from >= 0 && diagnostics[0].to >= diagnostics[0].from);
    assert.ok(diagnostics[0].message.length > 0);
  }
});

test("diagnostics accept valid TypeScript/JSX/CSS/HTML/Python and leave unsupported languages unmarked", async () => {
  assert.deepEqual(await diagnoseSource("src/App.tsx", "export const App = () => <main />;"), []);
  assert.deepEqual(await diagnoseSource("src/main.ts", "const value: string = 'ok';"), []);
  assert.deepEqual(await diagnoseSource("src/style.css", ".card { color: red; }"), []);
  assert.deepEqual(await diagnoseSource("src/index.html", "<!doctype html><main><p>Hello</p></main>"), []);
  assert.deepEqual(await diagnoseSource("src/main.py", "def greet(name):\n    return f'hi {name}'"), []);
  assert.deepEqual(await diagnoseSource("src/Main.java", "class Main { void run() {} }"), []);
  assert.deepEqual(await diagnoseSource("src/main.c", "int main(void) { return 0; }"), []);
  assert.deepEqual(await diagnoseSource("src/main.go", "package main\nfunc main() {}"), []);
  assert.deepEqual(await diagnoseSource("src/main.rs", "fn main() {}"), []);
  assert.deepEqual(await diagnoseSource("README.md", "const value = ;"), []);
  assert.equal(supportsDiagnostics("src/main.js"), true);
  assert.equal(supportsDiagnostics("examples/main.py"), true);
  assert.equal(supportsDiagnostics("examples/main.rs"), true);
  assert.equal(supportsDiagnostics("examples/main.go"), true);
  assert.equal(supportsDiagnostics("examples/main.java"), true);
});

test("Lezer-backed diagnostics find malformed HTML, Python, Java, C, Go, and Rust with source positions", async () => {
  const cases = [
    ["src/index.html", "<html><body></html>", 1, "HTML"],
    ["src/main.py", "def greet(:\n    pass", 1, "Python"],
    ["src/Main.java", "class Main { void x( { }", 1, "Java"],
    ["src/main.c", "int main( { return 0; }", 1, "C/C++"],
    ["src/main.go", "package main\nfunc main( {", 2, "Go"],
    ["src/main.rs", "fn main( {", 1, "Rust"]
  ];
  for (const [path, source, line, language] of cases) {
    const diagnostics = await diagnoseSource(path, source);
    assert.ok(diagnostics.length > 0, `${path} reports a syntax problem`);
    for (const diagnostic of diagnostics) {
      assert.equal(diagnostic.path, path);
      assert.equal(diagnostic.line, line);
      assert.equal(diagnostic.severity, "error");
      assert.ok(diagnostic.message.includes(language), `${path} identifies ${language}`);
      assert.ok(diagnostic.from >= 0 && diagnostic.to >= diagnostic.from);
    }
  }
});
