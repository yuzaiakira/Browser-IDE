import { build, initialize } from "esbuild-wasm/esm/browser.js";
import wasmURL from "esbuild-wasm/esbuild.wasm?url";
import { compileScript, compileStyle, parse as parseVueSfc } from "@vue/compiler-sfc";
import reactRuntime from "../../node_modules/react/umd/react.production.min.js?raw";
import reactDomRuntime from "../../node_modules/react-dom/umd/react-dom.production.min.js?raw";
import vueRuntime from "../../node_modules/vue/dist/vue.runtime.global.prod.js?raw";
import nanoidModule from "../../node_modules/nanoid/index.browser.js?raw";
import nanoidAlphabetModule from "../../node_modules/nanoid/url-alphabet/index.js?raw";
import { exactPackageVersion, nodeBuiltinName, packageNameFromSpecifier, readWorkspacePackage } from "../workspace/browser-dependencies.js";
import { BROWSER_PACKAGE_LOCK_PATH, createBrowserPackageLock, sha256Integrity, validateBrowserPackageLock } from "../workspace/browser-package-lock.js";

const EXTENSIONS = [".tsx", ".ts", ".jsx", ".js", ".mjs", ".json", ".css", ".vue"];
const PACKAGE_CDN = "https://esm.sh";
const MAX_BUILD_FILES = 2_000;
const MAX_INPUT_BYTES = 50 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 50 * 1024 * 1024;
const DEPENDENCY_FETCH_TIMEOUT_MS = 15_000;
const VUE_EXPORTS = ["BaseTransition","BaseTransitionPropsValidators","Comment","DeprecationTypes","EffectScope","ErrorCodes","ErrorTypeStrings","Fragment","KeepAlive","ReactiveEffect","Static","Suspense","Teleport","Text","TrackOpTypes","Transition","TransitionGroup","TriggerOpTypes","VueElement","__esModule","assertNumber","callWithAsyncErrorHandling","callWithErrorHandling","camelize","capitalize","cloneVNode","compatUtils","compile","computed","createApp","createBlock","createCommentVNode","createElementBlock","createElementVNode","createHydrationRenderer","createPropsRestProxy","createRenderer","createSSRApp","createSlots","createStaticVNode","createTextVNode","createVNode","customRef","defineAsyncComponent","defineComponent","defineCustomElement","defineEmits","defineExpose","defineModel","defineOptions","defineProps","defineSSRCustomElement","defineSlots","devtools","effect","effectScope","getCurrentInstance","getCurrentScope","getCurrentWatcher","getTransitionRawChildren","guardReactiveProps","h","handleError","hasInjectionContext","hydrate","hydrateOnIdle","hydrateOnInteraction","hydrateOnMediaQuery","hydrateOnVisible","initCustomFormatter","initDirectivesForSSR","inject","isMemoSame","isProxy","isReactive","isReadonly","isRef","isRuntimeOnly","isShallow","isVNode","markRaw","mergeDefaults","mergeModels","mergeProps","nextTick","nodeOps","normalizeClass","normalizeProps","normalizeStyle","onActivated","onBeforeMount","onBeforeUnmount","onBeforeUpdate","onDeactivated","onErrorCaptured","onMounted","onRenderTracked","onRenderTriggered","onScopeDispose","onServerPrefetch","onUnmounted","onUpdated","onWatcherCleanup","openBlock","patchProp","popScopeId","provide","proxyRefs","pushScopeId","queuePostFlushCb","reactive","readonly","ref","registerRuntimeCompiler","render","renderList","renderSlot","resolveComponent","resolveDirective","resolveDynamicComponent","resolveFilter","resolveTransitionHooks","setBlockTracking","setDevtoolsHook","setTransitionHooks","shallowReactive","shallowReadonly","shallowRef","ssrContextKey","ssrUtils","stop","toDisplayString","toHandlerKey","toHandlers","toRaw","toRef","toRefs","toValue","transformVNodeArgs","triggerRef","unref","useAttrs","useCssModule","useCssVars","useHost","useId","useModel","useSSRContext","useShadowRoot","useSlots","useTemplateRef","useTransitionState","vModelCheckbox","vModelDynamic","vModelRadio","vModelSelect","vModelText","vShow","version","warn","watch","watchEffect","watchPostEffect","watchSyncEffect","withAsyncContext","withCtx","withDefaults","withDirectives","withKeys","withMemo","withModifiers","withScopeId"];
const LOCAL_PACKAGE_VERSIONS = Object.freeze({ react: "18.3.1", "react-dom": "18.3.1", vue: "3.5.47", nanoid: "5.1.16" });
const REACT_EXPORTS = ["Children", "Component", "Fragment", "Profiler", "PureComponent", "StrictMode", "Suspense", "cloneElement", "createContext", "createElement", "createFactory", "createRef", "forwardRef", "isValidElement", "lazy", "memo", "startTransition", "useCallback", "useContext", "useDebugValue", "useDeferredValue", "useEffect", "useId", "useImperativeHandle", "useInsertionEffect", "useLayoutEffect", "useMemo", "useReducer", "useRef", "useState", "useSyncExternalStore", "useTransition", "version"];
let initialized;

function initializeBundler() {
  return initialized ||= initialize({ wasmURL, worker: false });
}

function normalizePath(path) {
  const parts = [];
  for (const part of String(path).replaceAll("\\", "/").split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!parts.length) throw new Error("Workspace module import escapes the project root.");
      parts.pop();
    } else parts.push(part);
  }
  if (!parts.length) throw new Error("Workspace module path is empty.");
  return parts.join("/");
}

function dirname(path) {
  const index = path.lastIndexOf("/");
  return index < 0 ? "" : path.slice(0, index);
}

function resolveWorkspaceFile(files, importer, specifier) {
  const raw = specifier.split(/[?#]/)[0];
  const base = raw.startsWith("/") ? raw.slice(1) : [dirname(importer), raw].filter(Boolean).join("/");
  const normalized = normalizePath(base);
  const candidates = [normalized];
  if (!/\.[a-z0-9]+$/i.test(normalized)) {
    for (const extension of EXTENSIONS) candidates.push(`${normalized}${extension}`);
    for (const extension of EXTENSIONS) candidates.push(`${normalized}/index${extension}`);
  }
  return candidates.find((candidate) => files.has(candidate)) || null;
}

function dependencyError(specifier, dependencies) {
  const builtin = nodeBuiltinName(specifier);
  if (builtin) return `Node.js built-in module "${builtin}" is not supported in this browser runtime. Use a browser-compatible package or remove the import.`;
  const packageName = packageNameFromSpecifier(specifier);
  if (!packageName) return `Unsupported or unsafe module import: ${specifier}`;
  const version = exactPackageVersion(dependencies[packageName]);
  if (!version) return `Package "${packageName}" must be declared in package.json with a pinned version before it can be bundled.`;
  return null;
}

function packageUrl(specifier, dependencies) {
  const packageName = packageNameFromSpecifier(specifier);
  const error = dependencyError(specifier, dependencies);
  if (error) throw new Error(error);
  const version = exactPackageVersion(dependencies[packageName]);
  const packagePath = packageName.split("/").map(encodeURIComponent).join("/");
  const subpath = specifier.slice(packageName.length).split("?")[0];
  if (subpath && !/^\/(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+$/.test(subpath)) throw new Error(`Unsupported package subpath: ${specifier}`);
  if (subpath.split("/").some((part) => part === ".." || part === ".")) throw new Error(`Unsafe package subpath: ${specifier}`);
  const external = packageName === "react-dom" ? "external=react&" : "";
  return `${PACKAGE_CDN}/${packagePath}@${encodeURIComponent(version)}${subpath}?${external}bundle&target=es2022`;
}

function localPackage(specifier, dependencies) {
  const packageName = packageNameFromSpecifier(specifier);
  const version = exactPackageVersion(dependencies[packageName]);
  if (!packageName || LOCAL_PACKAGE_VERSIONS[packageName] !== version) return null;
  if (packageName === "react" && ["react", "react/jsx-runtime", "react/jsx-dev-runtime"].includes(specifier)) return packageName === "react" ? specifier : "react/jsx-runtime";
  if (packageName === "react-dom" && ["react-dom", "react-dom/client"].includes(specifier)) return specifier;
  if (packageName === "vue" && specifier === "vue") return specifier;
  if (packageName === "nanoid" && specifier === "nanoid") return "nanoid/index.browser.js";
  return null;
}

function packageShim(path) {
  if (path === "react") return {
    contents: `const React = globalThis.React; export default React;\n${REACT_EXPORTS.map((name) => `export const ${name} = React.${name};`).join("\n")}`,
    loader: "js"
  };
  if (path === "react/jsx-runtime" || path === "react/jsx-dev-runtime") return {
    contents: `import React from "react"; export const Fragment = React.Fragment; export function jsx(type, props, key) { return React.createElement(type, key === undefined ? props : { ...props, key }); } export const jsxs = jsx; export const jsxDEV = jsx;`,
    loader: "js"
  };
  if (path === "react-dom") return {
    contents: `const ReactDOM = globalThis.ReactDOM; export default ReactDOM; export const createPortal = ReactDOM.createPortal; export const createRoot = ReactDOM.createRoot; export const flushSync = ReactDOM.flushSync; export const hydrate = ReactDOM.hydrate; export const hydrateRoot = ReactDOM.hydrateRoot; export const render = ReactDOM.render; export const unmountComponentAtNode = ReactDOM.unmountComponentAtNode; export const version = ReactDOM.version;`,
    loader: "js"
  };
  if (path === "react-dom/client") return { contents: "export const createRoot = globalThis.ReactDOM.createRoot; export const hydrateRoot = globalThis.ReactDOM.hydrateRoot;", loader: "js" };
  if (path === "vue") return {
    contents: `const Vue = globalThis.Vue;\n${VUE_EXPORTS.map((name) => `export const ${name} = Vue.${name};`).join("\n")}`,
    loader: "js"
  };
  if (path === "nanoid/index.browser.js") return { contents: nanoidModule, loader: "js" };
  if (path === "nanoid/url-alphabet/index.js") return { contents: nanoidAlphabetModule, loader: "js" };
  return null;
}

function checkedRemoteUrl(value, importer = "") {
  const url = importer.startsWith("https://") ? new URL(value, importer) : new URL(value);
  if (url.protocol !== "https:" || !["esm.sh", "cdn.esm.sh"].includes(url.hostname)) {
    throw new Error(`Browser builds only load declared dependencies from ${PACKAGE_CDN}.`);
  }
  return url.href;
}

function stableId(path) {
  let value = 2166136261;
  for (const character of path) value = Math.imul(value ^ character.charCodeAt(0), 16777619);
  return (value >>> 0).toString(16);
}

function compileVue(source, path, styles) {
  const filename = `/${path}`;
  const { descriptor, errors } = parseVueSfc(source, { filename });
  if (errors.length) throw new Error(`Could not parse ${path}: ${errors.map((error) => error.message || String(error)).join("; ")}`);
  if (!descriptor.scriptSetup) throw new Error(`${path}: browser build supports Vue single-file components with <script setup>.`);
  if (descriptor.styles.some((style) => style.src)) throw new Error(`${path}: external <style src> blocks are not supported; import the stylesheet from the component instead.`);
  const id = stableId(path);
  const scopeId = `data-v-${id}`;
  const script = compileScript(descriptor, {
    id,
    inlineTemplate: true,
    templateOptions: { compilerOptions: { scopeId } }
  });
  for (const block of descriptor.styles) {
    const result = compileStyle({ source: block.content, filename, id: scopeId, scoped: Boolean(block.scoped) });
    if (result.errors.length) throw new Error(`Could not compile styles in ${path}: ${result.errors.map((error) => error.message || String(error)).join("; ")}`);
    if (result.code) styles.push(result.code);
  }
  return { contents: script.content, loader: descriptor.scriptSetup.lang === "ts" ? "ts" : "js" };
}

function formatMessages(messages = []) {
  return messages.map((message) => {
    const location = message.location ? `${message.location.file || ""}:${message.location.line}:${message.location.column}: ` : "";
    return `${location}${message.text}`;
  });
}

async function bundleProject({ entryPath, entries }) {
  if (entries.length > MAX_BUILD_FILES) throw new Error(`Browser builds are limited to ${MAX_BUILD_FILES} workspace files.`);
  const files = new Map();
  let inputBytes = 0;
  for (const entry of entries) {
    if (entry?.kind !== "file") continue;
    files.set(normalizePath(entry.path), entry.content);
    if (typeof entry.content === "string") inputBytes += new TextEncoder().encode(entry.content).byteLength;
    else if (entry.content instanceof Uint8Array) inputBytes += entry.content.byteLength;
    else if (entry.content instanceof ArrayBuffer) inputBytes += entry.content.byteLength;
    if (inputBytes > MAX_INPUT_BYTES) throw new Error("Browser build input exceeds the 50 MiB safety limit.");
  }
  const normalizedEntry = normalizePath(entryPath);
  if (!files.has(normalizedEntry)) throw new Error(`Build entry point not found: ${normalizedEntry}`);
  const packageInfo = readWorkspacePackage(entries);
  if (packageInfo.error) throw new Error(packageInfo.error);
  const dependencies = packageInfo.dependencies;
  const lockEntry = entries.find((entry) => entry?.kind === "file" && entry.path === BROWSER_PACKAGE_LOCK_PATH);
  const savedLock = lockEntry ? validateBrowserPackageLock(lockEntry.content, dependencies) : null;
  const lockedModules = new Map((savedLock?.modules || []).map((module) => [module.requested, module]));
  const resolvedModules = new Map();
  const vueStyles = [];
  const bundledPackages = new Set();

  const result = await build({
    absWorkingDir: "/workspace",
    entryPoints: [normalizedEntry],
    bundle: true,
    write: false,
    outdir: "/build",
    format: "iife",
    platform: "browser",
    target: "es2022",
    jsx: "automatic",
    sourcemap: "inline",
    metafile: true,
    logLevel: "silent",
    plugins: [{
      name: "browser-ide-workspace",
      setup(buildContext) {
        buildContext.onResolve({ filter: /.*/ }, (args) => {
          if (args.kind === "entry-point") return { path: normalizedEntry, namespace: "workspace" };
          if (args.namespace === "local-package" && args.importer === "nanoid/index.browser.js" && args.path === "./url-alphabet/index.js") {
            return { path: "nanoid/url-alphabet/index.js", namespace: "local-package" };
          }
          if (args.importer.startsWith("https://")) {
            try {
              const path = args.path.startsWith(".") || args.path.startsWith("/")
                ? checkedRemoteUrl(args.path, args.importer)
                : packageUrl(args.path, dependencies);
              return { path, namespace: "remote-package" };
            } catch (error) { return { errors: [{ text: error.message }] }; }
          }
          if (args.path.startsWith("http://") || args.path.startsWith("https://")) {
            return { errors: [{ text: `Direct network imports are disabled. Declare a pinned package dependency instead of importing ${args.path}.` }] };
          }
          const local = localPackage(args.path, dependencies);
          if (local) {
            const packageName = packageNameFromSpecifier(args.path);
            bundledPackages.add(packageName);
            return { path: local, namespace: "local-package" };
          }
          if (args.path.startsWith(".") || args.path.startsWith("/")) {
            let resolved;
            try { resolved = resolveWorkspaceFile(files, args.importer || normalizedEntry, args.path); }
            catch (error) { return { errors: [{ text: error.message }] }; }
            if (!resolved) return { errors: [{ text: `Local module not found: ${args.path} (imported from ${args.importer || normalizedEntry})` }] };
            return { path: resolved, namespace: "workspace" };
          }
          try { return { path: packageUrl(args.path, dependencies), namespace: "remote-package" }; }
          catch (error) { return { errors: [{ text: error.message }] }; }
        });
        buildContext.onLoad({ filter: /.*/, namespace: "remote-package" }, async (args) => {
          let response;
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), DEPENDENCY_FETCH_TIMEOUT_MS);
          try { response = await fetch(args.path, { signal: controller.signal }); }
          catch (error) {
            const reason = controller.signal.aborted ? `request timed out after ${DEPENDENCY_FETCH_TIMEOUT_MS / 1000} seconds` : error.message || error;
            return { errors: [{ text: `Could not download dependency module ${args.path}: ${reason}` }] };
          } finally { clearTimeout(timeout); }
          if (!response.ok) return { errors: [{ text: `Dependency module request failed (${response.status}): ${args.path}` }] };
          try { checkedRemoteUrl(response.url); }
          catch (error) { return { errors: [{ text: error.message }] }; }
          const contents = await response.text();
          const integrity = await sha256Integrity(contents);
          const existing = lockedModules.get(args.path);
          if (existing && existing.integrity !== integrity) {
            return { errors: [{ text: `Dependency integrity changed for ${args.path}. Review the package change, then remove ${BROWSER_PACKAGE_LOCK_PATH} to regenerate the lock.` }] };
          }
          resolvedModules.set(args.path, { requested: args.path, resolved: response.url, integrity });
          return { contents, loader: "js" };
        });
        buildContext.onLoad({ filter: /.*/, namespace: "local-package" }, (args) => packageShim(args.path) || { errors: [{ text: `Unsupported bundled dependency entry: ${args.path}` }] });
        buildContext.onLoad({ filter: /.*/, namespace: "workspace" }, (args) => {
          const path = normalizePath(args.path);
          const content = files.get(path);
          if (content === undefined) return { errors: [{ text: `Local module not found: ${path}` }] };
          const extension = `.${path.split(".").pop().toLowerCase()}`;
          if (extension === ".vue") {
            try { return { ...compileVue(String(content), path, vueStyles), resolveDir: dirname(path) || "/workspace" }; }
            catch (error) { return { errors: [{ text: error.message || String(error) }] }; }
          }
          if (extension === ".css") return { contents: String(content), loader: "css", resolveDir: dirname(path) || "/workspace" };
          if (extension === ".json") return { contents: typeof content === "string" ? content : new TextDecoder().decode(content), loader: "json", resolveDir: dirname(path) || "/workspace" };
          if (content instanceof Uint8Array || content instanceof ArrayBuffer) {
            return { contents: content instanceof Uint8Array ? content : new Uint8Array(content), loader: "dataurl", resolveDir: dirname(path) || "/workspace" };
          }
          const loader = extension === ".tsx" ? "tsx" : extension === ".ts" ? "ts" : extension === ".jsx" ? "jsx" : "js";
          return { contents: String(content), loader, resolveDir: dirname(path) || "/workspace" };
        });
      }
    }]
  });

  let javascript = result.outputFiles.find((file) => file.path.endsWith(".js"))?.text;
  const css = [result.outputFiles.find((file) => file.path.endsWith(".css"))?.text, ...vueStyles].filter(Boolean).join("\n");
  if (!javascript) throw new Error("Browser build did not produce JavaScript output.");
  const frameworkRuntime = [];
  if (bundledPackages.has("react") || bundledPackages.has("react-dom")) frameworkRuntime.push(reactRuntime, reactDomRuntime);
  if (bundledPackages.has("vue")) frameworkRuntime.push(vueRuntime);
  if (frameworkRuntime.length) javascript = `${frameworkRuntime.join("\n")}\n${javascript}`;
  const outputBytes = result.outputFiles.reduce((sum, file) => sum + file.contents.byteLength, 0) + new TextEncoder().encode(css).byteLength;
  if (outputBytes > MAX_OUTPUT_BYTES) throw new Error("Browser build output exceeds the 50 MiB safety limit.");
  return {
    javascript,
    css,
    warnings: formatMessages(result.warnings),
    outputBytes,
    inputCount: Object.keys(result.metafile.inputs).length,
    lockfile: Object.keys(dependencies).length ? createBrowserPackageLock(dependencies, [...resolvedModules.values()]) : null
  };
}

self.onmessage = async ({ data }) => {
  if (data?.type !== "bundle") return;
  const { jobId, entryPath, files = [] } = data;
  try {
    self.postMessage({ type: "progress", jobId, message: "Loading browser bundler…" });
    await initializeBundler();
    self.postMessage({ type: "progress", jobId, message: `Building ${entryPath}…` });
    const output = await bundleProject({ entryPath, entries: files });
    self.postMessage({ type: "result", jobId, output });
  } catch (error) {
    self.postMessage({ type: "failure", jobId, message: error?.stack || error?.message || String(error) });
  }
};
