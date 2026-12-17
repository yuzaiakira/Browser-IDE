import test from "node:test";
import assert from "node:assert/strict";
import { formatSource, formatterParserForPath } from "../src/settings/formatter.js";

test("formatter selects supported JavaScript, TypeScript, markup, style and documentation parsers", () => {
  assert.equal(formatterParserForPath("src/App.jsx"), "babel");
  assert.equal(formatterParserForPath("src/App.tsx"), "babel-ts");
  assert.equal(formatterParserForPath("index.html"), "html");
  assert.equal(formatterParserForPath("src/style.css"), "css");
  assert.equal(formatterParserForPath("README.md"), "markdown");
  assert.equal(formatterParserForPath("image.png"), null);
});

test("Prettier formats JS, TSX, HTML, CSS and JSON with saved preferences", async () => {
  assert.match(await formatSource("main.js", "const answer={value:42}\n", { singleQuote: true }), /const answer = \{ value: 42 \};/);
  assert.match(await formatSource("main.tsx", "const App=()=> <div>ok</div>\n"), /const App = \(\) =>/);
  assert.equal(await formatSource("index.html", "<main><p>Hello</p></main>"), "<main><p>Hello</p></main>\n");
  assert.match(await formatSource("style.css", "a{color:red}"), /a \{\n {2}color: red;\n\}/);
  assert.equal(await formatSource("data.json", '{"answer":42}'), '{ "answer": 42 }\n');
});

test("formatter rejects unsupported languages instead of changing their contents", async () => {
  await assert.rejects(() => formatSource("main.py", "print('hello')"), /not supported/);
});
