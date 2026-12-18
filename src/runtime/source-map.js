const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function decodeVlq(text, start) {
  let value = 0;
  let shift = 0;
  let index = start;
  let continuation;
  do {
    const digit = BASE64.indexOf(text[index++]);
    if (digit < 0) throw new Error("Source map contains an invalid VLQ digit.");
    continuation = Boolean(digit & 32);
    value += (digit & 31) << shift;
    shift += 5;
    if (shift > 30) throw new Error("Source map VLQ value is too large.");
  } while (continuation && index < text.length);
  if (continuation) throw new Error("Source map contains an incomplete VLQ value.");
  return { value: value & 1 ? -(value >> 1) : value >> 1, index };
}

function decodeSegment(segment) {
  const values = [];
  for (let cursor = 0; cursor < segment.length;) {
    const decoded = decodeVlq(segment, cursor);
    values.push(decoded.value);
    cursor = decoded.index;
  }
  return values;
}

/** Maps generated one-based line/column positions back to original source. */
export function createSourceMapMapper(rawMap) {
  let map = rawMap;
  if (typeof map === "string") {
    try { map = JSON.parse(map); }
    catch { throw new Error("Debugger source map is invalid JSON."); }
  }
  if (!map || map.version !== 3 || typeof map.mappings !== "string" || !Array.isArray(map.sources)) {
    throw new Error("Debugger requires a valid version 3 source map.");
  }
  const generatedLines = [];
  let sourceIndex = 0;
  let originalLine = 0;
  let originalColumn = 0;
  for (const [lineIndex, line] of map.mappings.split(";").entries()) {
    let generatedColumn = 0;
    const segments = [];
    for (const encoded of line.split(",")) {
      if (!encoded) continue;
      const values = decodeSegment(encoded);
      if (values.length !== 1 && values.length !== 4 && values.length !== 5) {
        throw new Error("Source map contains a malformed mapping segment.");
      }
      generatedColumn += values[0];
      if (values.length > 1) {
        sourceIndex += values[1];
        originalLine += values[2];
        originalColumn += values[3];
        if (sourceIndex >= 0 && sourceIndex < map.sources.length && originalLine >= 0 && originalColumn >= 0) {
          segments.push({ generatedColumn, line: originalLine + 1, column: originalColumn + 1, source: map.sources[sourceIndex] });
        }
      }
    }
    generatedLines[lineIndex] = segments;
  }

  return (generatedLine, generatedColumn = 1) => {
    const line = Math.max(1, Number(generatedLine) || 1);
    const column = Math.max(1, Number(generatedColumn) || 1);
    const segments = generatedLines[line - 1] || [];
    let match = null;
    for (const segment of segments) {
      if (segment.generatedColumn > column - 1) break;
      match = segment;
    }
    if (!match) return null;
    return { line: match.line, column: match.column, source: match.source };
  };
}
