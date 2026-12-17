import assert from "node:assert/strict";
import test from "node:test";
import { diagnoseSource, supportsDiagnostics } from "../src/editor/diagnostics.js";

test("diagnostics accurately mark JavaScript, TypeScript, TSX, JSON, and CSS syntax errors", async () => {
  const cases = [
    ["src/main.js", "const value = ;", 1],
    ["src/main.ts", "const value: string = ;", 1],
    ["src/App.tsx", "export default () => <div>", 1],
    ["package.json", '{\n  "foo": nope\n}', 2],
    ["src/style.css", ".card { color red;", 1]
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

test("diagnostics accept valid TypeScript/JSX/CSS and leave unsupported languages unmarked", async () => {
  assert.deepEqual(await diagnoseSource("src/App.tsx", "export const App = () => <main />;"), []);
  assert.deepEqual(await diagnoseSource("src/main.ts", "const value: string = 'ok';"), []);
  assert.deepEqual(await diagnoseSource("src/style.css", ".card { color: red; }"), []);
  assert.deepEqual(await diagnoseSource("README.md", "const value = ;"), []);
  assert.equal(supportsDiagnostics("src/main.js"), true);
  assert.equal(supportsDiagnostics("examples/main.py"), false);
});
