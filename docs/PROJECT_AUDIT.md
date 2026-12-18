# Browser IDE Project Audit

Updated 2026-12-18 from the current source tree and local release checks. This audit continues the existing implementation. See [the acceptance matrix](ACCEPTANCE_CRITERIA.md) for all 22 task statuses and task-specific evidence.

## Product and architecture

The project is a static, local-first browser application built with Vite and CodeMirror. It needs no backend for local editing and remains compatible with GitHub Pages repository subpaths. IndexedDB stores workspaces; localStorage is a fallback. The repository has modules for state, project lifecycle, storage, VFS, import/export, editor/snapshots/diagnostics, search, preview assembly, JavaScript/Python/remote runtimes, runtime orchestration, settings, terminal output/shell, local Git, browser package resolution and event routing.

`src/main.js` is now 2,149 lines, down from the previously documented 2,493. Preview lifecycle/navigation/viewports, editor/runtime settings and transfer, shortcut handling, Python package controls, remote-runtime discovery, language navigation, project lifecycle, runtime execution, event routing, Git UI, search/replacement UI, terminal sessions and panel layout have module boundaries. It still owns substantial project creation/import/export, editor-tab, dialog and boot/global-event orchestration. Further extraction remains feasible; task 01 is partial.

The persisted project shape remains backward-compatible (`{ id, name, entries, updatedAt }` plus optional workspace state). IndexedDB compare-and-save protects against an older tab replacing a newer revision. Two actual pages were qualified: the stale page cannot overwrite the first write and can save its edits as a separate project. A forced renderer crash exercises the recovery journal and UI. When IndexedDB is unavailable, localStorage writes require Web Locks; browsers without Web Locks receive a clear safe-write failure instead of an unsafe competing write.

## Implemented behavior verified locally

- Binary-safe VFS operations and ZIP/folder import/export with path/size bounds. Folder sync snapshots affected files and rolls back partial write/delete errors. Browser tests use an in-memory File System Access API fixture; the native OS chooser and host write permissions remain unverified.
- CodeMirror editor snapshots retain selection, scroll and undo/redo history; global and workspace preferences apply and survive reload. Versioned settings export/import validates editor, shortcuts and viewport preferences, rolls back a partial storage write, applies imported settings immediately and excludes endpoints/credentials. Unit and Chromium UI tests cover this flow.
- Search/replace has exact totals, filters, preview-before-write, bounded undo and Quick Open. The deferred TypeScript language service resolves local imports and provides Go to Definition, Find References, Rename Symbol, document symbols and workspace symbol search across JS/TS/JSX/TSX; unit tests exercise multi-file edits and Chromium verifies the main navigation actions. It is not a language server for every editor mode.
- Prettier is loaded lazily. Syntax diagnostics cover JS/TS/JSX/TSX, JSON and CSS; a shared on-demand TypeScript worker adds `.ts`/`.tsx` semantic checks with editor markers and Problems locations. Browser package imports without declarations are treated as `any`.
- Preview uses DOMParser in browsers to rewrite local HTML styles/scripts/assets, with a Node regex fallback for unit testing. The opaque-origin sandbox and CSP remain. Multi-page local navigation/history, query/hash route state, refresh, responsive/custom viewports, local modules and Vue `<script setup>` builds passed Chromium qualification. Query/hash are exposed as `window.__BROWSER_IDE_ROUTE__`; the sandboxed document's native location is not rewritten.
- JavaScript computation runs in a terminable worker inside the preview's sandboxed frame; provided input is exposed as `stdin` and `readLine()`. JavaScript errors, cancellation, timeouts and output limits are covered. TypeScript transpilation and semantic analysis share one lazy worker/compiler, avoiding a duplicate compiler copy.
- Python uses a dedicated Pyodide worker. Stop terminates the worker, the next run restores persisted requirements, and multi-file imports/stdin/output are covered. Chromium installed `more-itertools==10.5.0`, canceled an infinite loop, recreated the worker and imported the package. Cached base Python execution passed after an origin outage.
- Browser builds use esbuild-WASM and a pinned package manifest. React/Vue templates were built and interacted with in Chromium. A React workspace added and imported `dayjs@1.11.13` through esm.sh. This validates a useful subset, not npm or Node.js compatibility.
- A worker-hosted `js-interpreter` debugger genuinely executes an ECMAScript 5 subset with breakpoints, variable/call-stack inspection, step/resume, error reporting and termination. It does not debug TypeScript or support modern JavaScript syntax generally.
- The terminal is an app-owned VFS shell; it never invokes a host shell. Up to eight workspace sessions retain cwd, bounded command history and transcripts, with search/copy/export. Runtime output still uses the shared Output panel. Local Git is a real isomorphic-git repository in browser storage. Remote smart-HTTP clone/fetch/fast-forward pull/push is implemented with ephemeral authentication, explicit trusted CORS proxy configuration, conflict handling and credential-redacted errors. Real operations were tested against a controlled local Git HTTP server; Chromium verified browser clone. Live GitHub auth was not used. Remote execution remains a genuine HTTP adapter tested against localhost fixtures; runtime discovery/version selection uses a separate source-free GET request and execution requires explicit source consent.
- Sidebar, preview and terminal panels have bounded pointer/keyboard resizers, saved per-workspace sizes, and collapse controls; the editor has a fullscreen toggle. The search controller now owns UI rendering, navigation, replacement preview, stale-check and undo behavior. Regression tests cover workspace edits and navigation.
- Service worker precaches the app shell, migrates versioned runtime/dependency cache entries on activation, and deletes only app-owned stale caches after migration. TypeScript declaration files and optional package/runtime resources are cached after first request. Offline startup and cached Python passed in Chromium. First install and uncached resources still need network.

## Local verification results

| Check | Result |
| --- | --- |
| Reproducible install | `npm ci` passed; zero vulnerabilities were reported during install. |
| Unit/integration/smoke | `npm test`: 174 tests passed plus smoke checks. |
| Lint | `npm run lint` passed. |
| Build | `npm run build` passed for `/Browser-IDE/`. Vite still reports large chunks and Pyodide/js-interpreter Node builtin externalization warnings. |
| Chromium | `node scripts/browser-qualification.mjs` passed on production output under `/Browser-IDE/`, including settings import/export/persistence, runtimes/cancellation, recovery, query/hash multi-page preview, local Git, package/framework preview, service-worker update/offline and six viewports. No application errors. |
| Framework, TypeScript navigation and browser Git | `node scripts/framework-preview-smoke.mjs` passed for Go to Definition, Find References and Rename Symbol, React/Vue execution, and authenticated Git clone through a local CORS-enabled smart HTTP server. |
| Debugger | `node scripts/debugger-smoke.mjs` passed for breakpoint, variable state, step-over and resume; full Chromium suite additionally covers step-into/out, live pause, exception and stop. |
| Firefox | `node scripts/firefox-qualification.mjs` passed for startup, template, Git init and six viewport sizes. |
| WebKit | `python3 scripts/webkit-qualification.py` passed on WebKitGTK 2.54 for startup/editor/tree and six viewport sizes. This is not Safari. |
| Remote Git transport | `node --test tests/git-transport.test.mjs`: real authenticated clone/fetch/pull/push, dirty tree refusal, non-fast-forward rejection and credential non-persistence/redaction passed against a local Git HTTP server. |
| Dependency audit | `npm audit` and `npm audit --omit=dev` each reported zero known vulnerabilities in this lockfile. |
| Native chooser | Not run; the fixture is not treated as manual chooser verification. |
| Live execution provider | Not contacted; all adapter integration used localhost. |
| GitHub Actions/Pages | Workflow inspected only; no workflow, remote CI or deployment was run. |

## Security review

Workspace source remains in browser storage unless downloaded, synchronized to a directory the user selects, explicitly submitted after remote-executor consent, or sent by a user-requested Git operation to the configured remote. The preview iframe is sandboxed without `allow-same-origin`; nonce checking is used for preview messages. CSP blocks preview network connections. JavaScript/Python/debugger CPU work runs in workers with termination paths and output bounds. Package resolution only allows HTTPS esm.sh hosts and requires pinned versions. Git rejects credential-bearing remote URLs; credentials are supplied per operation and redacted from errors, and a CORS proxy is never selected implicitly. Full and production npm audits were clean.

Residual risk remains: third-party package content is still code the user chooses to bundle; browser workers do not provide a precise memory quota; user-authored preview code still controls the preview document; external HTTP executors and CORS are not qualified; and native host directory picker flows were not manually exercised.

## Build size and performance

| Graph | Previous baseline | Current build |
| --- | ---: | ---: |
| Static shell | 199,817 B / 57,296 gzip B | 272,398 B / 78,024 gzip B |
| Editor-ready graph | 592,784 B / 183,116 gzip B | 665,365 B / 203,847 gzip B |
| Deferred graph | 35,380,682 B / 11,845,031 gzip B | 37,268,262 B / 12,129,409 gzip B |
| TypeScript analysis/transpilation worker | 3,479,653 B / 972,409 gzip B | 3,500,580 B / 977,302 gzip B |
| TypeScript standard-library declarations | n/a | 1,854,456 B raw / 273,978 gzip B; loaded only on semantic-check request |

Against the measurements supplied for this iteration, shell transfer grew by 72,581 raw / 20,728 gzip bytes, editor-ready transfer by 72,581 raw / 20,731 gzip bytes, and deferred transfer by 1,887,580 raw / 284,378 gzip bytes. Deferred size primarily reflects 13,978,850 bytes of esbuild WASM, local Pyodide WASM/stdlib, the TypeScript worker, and standard-library declarations. Chromium confirmed these TypeScript resources are not requested at startup. The existing compiler and analysis share the worker, avoiding an extra compiler copy. Startup and deferred measures are distinct in `scripts/measure-build.mjs`; Vite warnings remain enabled.

## Workflow and release constraints

Only `.github/workflows/deploy-pages.yml` is present. Its trigger is `workflow_dispatch` only and its artifact path is `dist/`. It was inspected, not run. No automatic workflow triggers, remote CI, manual workflow invocation, repository-setting change or deployment was performed. See the acceptance matrix for final Git status and delivery evidence.

## Remaining manual acceptance

Use a temporary host folder with nested text/binary files, an empty directory and a stale file. In a native File System Access browser, select the folder, compare imported bytes, modify and synchronize it, confirm stale deletion, then verify permission denial, dialog cancellation and a real partial-write failure. This manual OS chooser interaction was not automated or claimed. Also test Safari on Apple hardware and a real screen reader if those platforms are product targets.
