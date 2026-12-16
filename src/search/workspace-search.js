export function searchPattern(query, { caseSensitive = false, wholeWord = false } = {}) {
  const escaped = String(query).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const source = wholeWord ? `\\b${escaped}\\b` : escaped;
  return new RegExp(source, caseSensitive ? "g" : "gi");
}

export function findSearchMatches(content, query, options = {}, limit = 200) {
  if (!query || isBinaryContent(content)) return [];
  const regex = searchPattern(query, options);
  const matches = [];
  let match;
  while ((match = regex.exec(content)) && matches.length < limit) {
    const before = content.slice(0, match.index);
    const lineNumber = before.split("\n").length;
    const lineStart = before.lastIndexOf("\n") + 1;
    const lineEnd = content.indexOf("\n", match.index);
    const line = content.slice(lineStart, lineEnd < 0 ? content.length : lineEnd).trim();
    matches.push({ index: match.index, lineNumber, line: line || "(empty line)" });
    if (match[0] === "") regex.lastIndex += 1;
  }
  return matches;
}
import { isBinaryContent } from "../shared/files.js";
