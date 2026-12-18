import { parse as parseJavaScript } from "@babel/parser";
import postcss from "postcss";
import { extension } from "../shared/paths.js";

const SCRIPT_EXTENSIONS = new Set(["js", "mjs", "cjs", "jsx", "ts", "tsx"]);
const TREE_PARSERS = {
  html: { name: "HTML", load: () => import("@lezer/html") },
  htm: { name: "HTML", load: () => import("@lezer/html") },
  py: { name: "Python", load: () => import("@lezer/python") },
  java: { name: "Java", load: () => import("@lezer/java") },
  c: { name: "C/C++", load: () => import("@lezer/cpp") },
  h: { name: "C/C++", load: () => import("@lezer/cpp") },
  cc: { name: "C/C++", load: () => import("@lezer/cpp") },
  cpp: { name: "C/C++", load: () => import("@lezer/cpp") },
  hpp: { name: "C/C++", load: () => import("@lezer/cpp") },
  go: { name: "Go", load: () => import("@lezer/go") },
  rs: { name: "Rust", load: () => import("@lezer/rust") }
};
const SUPPORTED_EXTENSIONS = new Set([...SCRIPT_EXTENSIONS, "json", "css", ...Object.keys(TREE_PARSERS)]);

export function supportsDiagnostics(path) {
  return SUPPORTED_EXTENSIONS.has(extension(path));
}

export async function diagnoseSource(path, source) {
  const text = String(source ?? "");
  const type = extension(path);
  if (!supportsDiagnostics(path)) return [];
  if (TREE_PARSERS[type]) {
    const definition = TREE_PARSERS[type];
    const { parser } = await definition.load();
    const cursor = parser.parse(text).cursor();
    const diagnostics = [];
    const seen = new Set();
    do {
      if (!cursor.type.isError) continue;
      const from = Math.max(0, Math.min(text.length, cursor.from));
      const signature = `${from}:${cursor.to}`;
      if (seen.has(signature)) continue;
      seen.add(signature);
      const position = positionAt(text, from);
      diagnostics.push({
        from,
        to: Math.min(text.length, Math.max(from + 1, cursor.to)),
        severity: "error",
        source: "syntax",
        path,
        line: position.line,
        column: position.column,
        message: `Unexpected or incomplete ${definition.name} syntax`
      });
      if (diagnostics.length >= 100) break;
    } while (cursor.next());
    return diagnostics;
  }
  try {
    if (SCRIPT_EXTENSIONS.has(type)) {
      parseJavaScript(text, {
        sourceType: "unambiguous",
        sourceFilename: path,
        plugins: ["jsx", "typescript", "decorators-legacy", "importAttributes", "topLevelAwait"]
      });
    } else if (type === "json") {
      JSON.parse(text);
    } else {
      postcss.parse(text, { from: path });
    }
    return [];
  } catch (error) {
    const position = sourcePosition(text, error);
    const from = Math.max(0, Math.min(text.length, position.offset));
    return [{
      from,
      to: Math.min(text.length, from + 1),
      severity: "error",
      path,
      line: position.line,
      column: position.column,
      message: String(error.message || error).replace(/\s*\(\d+:\d+\)$/, "")
    }];
  }
}

function positionAt(source, offset) {
  const before = source.slice(0, offset);
  const lastNewline = before.lastIndexOf("\n");
  return { line: before.split("\n").length, column: offset - lastNewline };
}

function sourcePosition(source, error) {
  if (Number.isInteger(error.pos)) {
    const before = source.slice(0, error.pos);
    const lastNewline = before.lastIndexOf("\n");
    return { offset: error.pos, line: before.split("\n").length, column: error.pos - lastNewline };
  }
  if (Number.isInteger(error.line) && Number.isInteger(error.column)) {
    const lines = source.split("\n");
    const line = Math.max(1, Math.min(lines.length, error.line));
    const offset = lines.slice(0, line - 1).reduce((sum, item) => sum + item.length + 1, 0) + Math.max(0, error.column - 1);
    return { offset, line, column: Math.max(1, error.column) };
  }
  const match = String(error.message || "").match(/position (\d+)/i);
  const unexpectedToken = String(error.message || "").match(/Unexpected token ['"]([^'"]+)['"]/i)?.[1];
  const tokenOffset = unexpectedToken ? source.lastIndexOf(unexpectedToken) : -1;
  const offset = match ? Math.min(source.length, Number(match[1]))
    : /end of json input/i.test(String(error.message || "")) ? source.length
      : tokenOffset >= 0 ? tokenOffset : 0;
  const before = source.slice(0, offset);
  const lastNewline = before.lastIndexOf("\n");
  return { offset, line: before.split("\n").length, column: offset - lastNewline };
}
