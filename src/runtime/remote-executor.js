export const remoteLanguages = Object.freeze({
  c: { language: "c", version: "*" },
  cpp: { language: "c++", version: "*" },
  java: { language: "java", version: "*" },
  go: { language: "go", version: "*" },
  rust: { language: "rust", version: "*" },
  ruby: { language: "ruby", version: "*" },
  php: { language: "php", version: "*" },
  shell: { language: "bash", version: "*" }
});

const LANGUAGE_EXTENSIONS = Object.freeze({
  c: new Set(["c", "h"]),
  "c++": new Set(["cc", "cpp", "cxx", "h", "hh", "hpp", "hxx"]),
  java: new Set(["java"]),
  go: new Set(["go"]),
  rust: new Set(["rs"]),
  ruby: new Set(["rb"]),
  php: new Set(["php"]),
  bash: new Set(["sh", "bash"])
});

export function remoteSourceFiles(entries, activeEntry, language) {
  const allowed = LANGUAGE_EXTENSIONS[language];
  const files = (entries || []).filter((entry) => entry?.kind === "file" && typeof entry.content === "string" &&
    (entry.path === activeEntry?.path || (allowed && allowed.has(entry.path.split(".").pop().toLowerCase()))));
  if (!files.some((entry) => entry.path === activeEntry?.path) && activeEntry?.kind === "file" && typeof activeEntry.content === "string") {
    files.push(activeEntry);
  }
  return files.map((entry) => ({ name: entry.path.replaceAll("\\", "/"), content: entry.content }));
}

export function describeRemoteEndpoint(endpoint) {
  try {
    const url = new URL(endpoint);
    return `${url.origin}${url.pathname}`;
  } catch {
    return "the configured executor";
  }
}

function printableOutput(value) {
  return typeof value === "string" ? value : "";
}

export async function executeRemote(entry, target, { endpoint, stdin, signal, files, timeoutMs = 30000, fetchImpl = fetch }) {
  if (!target?.language) throw new Error("No runtime is configured for this file.");
  if (signal?.aborted) throw new DOMException("Remote execution was canceled.", "AbortError");
  const controller = new AbortController();
  const abortFromCaller = () => controller.abort(signal.reason);
  signal?.addEventListener("abort", abortFromCaller, { once: true });
  let timedOut = false;
  const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  const sourceFiles = files?.length ? files : [{ name: entry.path, content: entry.content }];
  try {
    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        language: target.language,
        version: target.version || "*",
        files: sourceFiles.map((file) => ({ name: String(file.name), content: String(file.content) })),
        stdin
      })
    });
    const raw = await response.text();
    if (!response.ok) {
      const detail = response.status === 429 ? "The executor rate limit was reached." : raw.slice(0, 180) || "Check the Runtime endpoint.";
      throw new Error(`Executor returned HTTP ${response.status}. ${detail}`);
    }

    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      throw new Error("Executor returned an invalid JSON response.");
    }
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Executor returned an invalid response shape.");
    const compile = data.compile && typeof data.compile === "object" ? data.compile : {};
    const result = data.run && typeof data.run === "object" ? data.run : data;
    const output = [];
    for (const value of [compile.stdout, result.stdout]) {
      const text = printableOutput(value);
      if (text) output.push({ text, type: "output" });
    }
    for (const value of [compile.stderr, compile.message, result.stderr, result.message]) {
      const text = printableOutput(value);
      if (text) output.push({ text, type: "error" });
    }

    const resultCode = Number(result.code);
    const compileCode = Number(compile.code);
    const exitCode = Number.isFinite(resultCode) ? resultCode
      : result.signal ? 1
        : Number.isFinite(compileCode) && compileCode !== 0 ? compileCode : 0;
    return { output, exitCode };
  } catch (error) {
    if (timedOut) throw new Error(`Remote execution timed out after ${Math.ceil(timeoutMs / 1000)} seconds.`, { cause: error });
    if (signal?.aborted) throw new DOMException("Remote execution was canceled.", "AbortError");
    if (error instanceof TypeError) throw new Error(`Could not reach the configured executor: ${error.message}`, { cause: error });
    throw error;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", abortFromCaller);
  }
}
