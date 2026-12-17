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
  let lineNumber = 1;
  let lineStart = 0;
  let lineEnd = content.indexOf("\n");
  while ((match = regex.exec(content)) && matches.length < limit) {
    while (lineEnd >= 0 && lineEnd < match.index) {
      lineStart = lineEnd + 1;
      lineNumber += 1;
      lineEnd = content.indexOf("\n", lineStart);
    }
    const line = content.slice(lineStart, lineEnd < 0 ? content.length : lineEnd).trim();
    matches.push({ index: match.index, lineNumber, line: line || "(empty line)" });
    if (match[0] === "") regex.lastIndex += 1;
  }
  return matches;
}

export function searchWorkspace(entries, query, options = {}, resultLimit = 200) {
  if (!String(query || "").length) return { results: [], matchCount: 0, fileCount: 0, truncated: false };
  const results = [];
  let matchCount = 0;
  let fileCount = 0;
  let truncated = false;
  for (const entry of entries) {
    if (entry?.kind !== "file" || typeof entry.content !== "string") continue;
    const matches = findSearchMatches(entry.content, query, options, Number.POSITIVE_INFINITY);
    if (!matches.length) continue;
    fileCount += 1;
    matchCount += matches.length;
    const byLine = new Map();
    for (const match of matches) {
      const current = byLine.get(match.lineNumber);
      if (current) current.count += 1;
      else byLine.set(match.lineNumber, { ...match, path: entry.path, count: 1 });
    }
    for (const match of byLine.values()) {
      if (results.length >= resultLimit) { truncated = true; break; }
      results.push(match);
    }
  }
  return { results, matchCount, fileCount, truncated };
}

export const MAX_REPLACEMENT_UNDO_SIZE = 10 * 1024 * 1024;

export function prepareWorkspaceReplacement(entries, query, replacement, options = {}) {
  if (!String(query || "").trim()) return { files: [], matchCount: 0, snapshotSize: 0 };
  const regex = searchPattern(query, options);
  const files = [];
  let matchCount = 0;
  let snapshotSize = 0;
  for (const entry of entries) {
    if (entry?.kind !== "file" || typeof entry.content !== "string" || isBinaryContent(entry.content)) continue;
    const matches = entry.content.match(regex);
    if (!matches?.length) continue;
    const after = entry.content.replace(regex, replacement);
    files.push({ path: entry.path, before: entry.content, after, matchCount: matches.length });
    matchCount += matches.length;
    snapshotSize += entry.content.length + after.length;
    if (snapshotSize > MAX_REPLACEMENT_UNDO_SIZE) {
      return { files: [], matchCount: 0, snapshotSize, error: "Replacement preview exceeds the 10 MiB undo safety limit. Narrow the search first." };
    }
  }
  return { files, matchCount, snapshotSize };
}
import { isBinaryContent } from "../shared/files.js";
