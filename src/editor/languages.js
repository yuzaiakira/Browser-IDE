import { extension } from "../shared/paths.js";

export const languageByExtension = Object.freeze({
  js: "javascript", mjs: "javascript", cjs: "javascript", ts: "javascript", tsx: "javascript", jsx: "javascript",
  py: "python", html: "html", htm: "html", css: "css", scss: "css", json: "json",
  md: "markdown", markdown: "markdown", java: "java", c: "c", h: "c", cc: "cpp", cpp: "cpp", hpp: "cpp",
  rs: "rust", go: "go", rb: "ruby", php: "php", sh: "shell", bash: "shell", txt: "text"
});

export function fileLanguage(path) {
  return languageByExtension[extension(path)] || "text";
}
