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
export const supportedRemoteLanguages = Object.freeze([...new Set(Object.values(remoteLanguages).map(({ language }) => language))]);
const MAX_REMOTE_RESPONSE_BYTES = 2_000_000;

async function readRemoteResponseText(response, responseName) {
  const tooLarge = () => new Error(`${responseName} response exceeded the 2 MB safety limit.`);
  const declaredLength = Number(response.headers?.get?.("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_REMOTE_RESPONSE_BYTES) {
    try { await response.body?.cancel?.(); } catch { /* The declared length is enough to reject this response. */ }
    throw tooLarge();
  }

  if (!response.body?.getReader) {
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > MAX_REMOTE_RESPONSE_BYTES) throw tooLarge();
    return text;
  }

  const reader = response.body.getReader();
  const chunks = [];
  let byteLength = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      byteLength += value.byteLength;
      if (byteLength > MAX_REMOTE_RESPONSE_BYTES) {
        try { await reader.cancel(); } catch { /* Stop reading after the configured limit. */ }
        throw tooLarge();
      }
      chunks.push(value);
    }
  } catch (error) {
    try { await reader.cancel(); } catch { /* The stream may already be closed. */ }
    throw error;
  }

  const bytes = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder().decode(bytes);
}

export function deriveRuntimeCatalogEndpoint(endpoint) {
  let url;
  try { url = new URL(endpoint); }
  catch { throw new Error("Enter a valid runtime catalog URL."); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("Runtime catalog URLs must use HTTP or HTTPS and cannot embed credentials.");
  }
  url.search = "";
  url.hash = "";
  const segments = url.pathname.split("/").filter(Boolean);
  if (["execute", "run"].includes(segments.at(-1)?.toLowerCase())) segments[segments.length - 1] = "runtimes";
  else segments.push("runtimes");
  url.pathname = `/${segments.join("/")}`;
  return url.href;
}

export async function discoverRemoteRuntimes({
  endpoint,
  catalogEndpoint = deriveRuntimeCatalogEndpoint(endpoint),
  signal,
  timeoutMs = 10_000,
  fetchImpl = fetch
}) {
  let url;
  try { url = new URL(catalogEndpoint); }
  catch { throw new Error("Enter a valid runtime catalog URL."); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("Runtime catalog URLs must use HTTP or HTTPS and cannot embed credentials.");
  }
  if (signal?.aborted) throw new DOMException("Runtime discovery was canceled.", "AbortError");
  const controller = new AbortController();
  const abortFromCaller = () => controller.abort(signal.reason);
  signal?.addEventListener("abort", abortFromCaller, { once: true });
  let timedOut = false;
  const timeout = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  try {
    const response = await fetchImpl(url.href, {
      method: "GET",
      headers: { Accept: "application/json" },
      credentials: "omit",
      cache: "no-store",
      signal: controller.signal
    });
    const raw = await readRemoteResponseText(response, "Runtime catalog");
    if (!response.ok) {
      const capability = response.status === 404 || response.status === 405 ? " This endpoint does not expose a compatible runtime catalog." : "";
      const rateLimit = response.status === 429 ? " The provider rate limit was reached." : "";
      throw new Error(`Runtime discovery returned HTTP ${response.status}.${rateLimit}${capability}`);
    }
    let data;
    try { data = JSON.parse(raw); }
    catch { throw new Error("Runtime provider returned invalid catalog JSON."); }
    if (!Array.isArray(data)) throw new Error("Runtime provider does not expose a compatible Piston-style runtime list.");
    const runtimes = data.filter((item) => item && typeof item.language === "string" && typeof item.version === "string" && item.language.length <= 80 && item.version.length <= 80)
      .map(({ language, version, aliases }) => ({
        language: language.trim().toLowerCase(),
        version: version.trim(),
        aliases: Array.isArray(aliases) ? aliases.filter((alias) => typeof alias === "string" && alias.length <= 80).map((alias) => alias.trim().toLowerCase()) : []
      })).filter(({ language, version }) => language && version);
    if (data.length && !runtimes.length) throw new Error("Runtime provider returned no valid language/version records.");
    const availableLanguages = supportedRemoteLanguages.filter((language) => runtimes.some((runtime) => runtime.language === language || runtime.aliases.includes(language)));
    return {
      runtimes,
      supportedLanguages: availableLanguages,
      capabilities: { runtimeListing: true, versionListing: true }
    };
  } catch (error) {
    if (timedOut) throw new Error(`Runtime discovery timed out after ${Math.ceil(timeoutMs / 1000)} seconds.`, { cause: error });
    if (signal?.aborted) throw new DOMException("Runtime discovery was canceled.", "AbortError");
    if (error instanceof TypeError) throw new Error(`Could not connect to the runtime catalog. Check the URL, provider CORS support, and network connection. ${error.message}`, { cause: error });
    throw error;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", abortFromCaller);
  }
}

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
    const raw = await readRemoteResponseText(response, "Executor");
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
