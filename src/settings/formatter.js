import { extension } from "../shared/paths.js";

const PARSERS = Object.freeze({
  js: ["babel", "babel"], mjs: ["babel", "babel"], cjs: ["babel", "babel"],
  jsx: ["babel", "babel"], ts: ["babel-ts", "babel"], tsx: ["babel-ts", "babel"],
  json: ["json", "babel"], jsonc: ["jsonc", "babel"],
  html: ["html", "html"], htm: ["html", "html"], vue: ["vue", "html"],
  css: ["css", "postcss"], scss: ["scss", "postcss"], less: ["less", "postcss"],
  md: ["markdown", "markdown"], markdown: ["markdown", "markdown"]
});

const PLUGINS = Object.freeze({
  babel: () => import("prettier/plugins/babel"),
  estree: () => import("prettier/plugins/estree"),
  html: () => import("prettier/plugins/html"),
  postcss: () => import("prettier/plugins/postcss"),
  markdown: () => import("prettier/plugins/markdown")
});

export function formatterParserForPath(path) {
  return PARSERS[extension(path)]?.[0] || null;
}

export async function formatSource(path, source, preferences = {}) {
  const definition = PARSERS[extension(path)];
  if (!definition) throw new Error(`Formatting is not supported for .${extension(path) || "unknown"} files.`);
  const [{ format }, ...pluginModules] = await Promise.all([
    import("prettier/standalone.mjs"),
    ...pluginNames(definition[1]).map((name) => PLUGINS[name]())
  ]);
  const width = [80, 100, 120].includes(Number(preferences.printWidth)) ? Number(preferences.printWidth) : 100;
  const tabWidth = [2, 4, 8].includes(Number(preferences.tabSize)) ? Number(preferences.tabSize) : 2;
  return format(String(source), {
    parser: definition[0],
    plugins: pluginModules.map((module) => module.default),
    tabWidth,
    useTabs: preferences.indentation === "tabs",
    singleQuote: preferences.singleQuote !== false,
    printWidth: width,
    endOfLine: "lf"
  });
}

function pluginNames(group) {
  if (group === "babel") return ["babel", "estree"];
  if (group === "html") return ["html", "babel", "estree", "postcss"];
  return [group];
}
