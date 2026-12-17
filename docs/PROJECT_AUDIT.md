# Browser IDE Project Audit

Updated 2026-12-17 from the current source tree and local release checks. This audit continues the previous committed implementation; it does not discard or restart the existing project. See [the acceptance matrix](ACCEPTANCE_CRITERIA.md) for all 22 task statuses and task-specific evidence.

## Product and architecture

The project is a static, local-first browser application built with Vite and CodeMirror. It needs no backend for local editing and remains compatible with GitHub Pages repository subpaths. IndexedDB stores workspaces; localStorage is a fallback. The repository has modules for state, project lifecycle, storage, VFS, import/export, editor/snapshots/diagnostics, search, preview assembly, JavaScript/Python/remote runtimes, runtime orchestration, settings, terminal output/shell, local Git, browser package resolution and event routing.

`src/main.js` remains about 2,225 lines. It still owns substantial workspace/project/UI/editor-tab/Git/preview/terminal/dialog orchestration and boot wiring. Runtime orchestration, editor settings, project lifecycle, dialogs and event routing have separate modules, but the application is not composition-only. Further extraction is implementable; task 01 remains partial.

The persisted project shape remains backward-compatible (`{ id, name, entries, updatedAt }` plus optional workspace state). IndexedDB compare-and-save protects against an older tab replacing a newer revision. Two actual pages were qualified: the stale page cannot overwrite the first write and can save its edits as a separate project. A forced renderer crash exercises the recovery journal and UI. The localStorage fallback still lacks atomic cross-tab compare-and-write semantics.

## Implemented behavior verified locally

- Binary-safe VFS operations and ZIP/folder import/export with path/size bounds. Folder sync snapshots affected files and rolls back partial write/delete errors. Browser tests use an in-memory File System Access API fixture; the native OS chooser and host write permissions remain unverified.
- CodeMirror editor snapshots retain selection, scroll and undo/redo history; global and workspace preferences apply and survive reload. Settings UI behavior is in a unit-tested controller.
- Search/replace has exact totals, filters, preview-before-write, bounded undo, and Quick Open. Symbol navigation is not implemented.
- Prettier is loaded lazily. Syntax diagnostics identify JS/TS/JSX/TSX, JSON and CSS issues and render as gutter markers and Problems entries. Semantic TypeScript diagnostics remain unimplemented.
- Preview uses DOMParser in browsers to rewrite local HTML styles/scripts/assets, with a Node regex fallback for unit testing. The preview sandbox omits same-origin privilege and applies a CSP that blocks network connections. Local JS/TS modules and Vue `<script setup>` components are bundled in a separate worker. Only one selected HTML page is shown; multi-page navigation and responsive preview controls are absent.
- JavaScript computation runs in a terminable worker inside an opaque sandbox frame; provided input is exposed as `stdin` and `readLine()`. JavaScript errors, cancellation, timeouts and output limits are covered. TypeScript transpilation and browser module builds are supported, but no semantic project typecheck is provided.
- Python uses a dedicated Pyodide worker. Stop terminates the worker, the next run creates a clean worker, and multi-file imports/stdin/output are covered. Chromium verified cached Python execution after a worker update and simulated origin outage.
- Browser builds use esbuild-WASM and a pinned package manifest. React/Vue templates were built and interacted with in Chromium. A React workspace added and imported `dayjs@1.11.13` through esm.sh. This validates a useful subset, not npm or Node.js compatibility.
- A worker-hosted `js-interpreter` debugger genuinely executes an ECMAScript 5 subset with breakpoints, variable/call-stack inspection, step/resume, error reporting and termination. It does not debug TypeScript or support modern JavaScript syntax generally.
- The terminal is an app-owned VFS shell; it never invokes a host shell. Local Git is a real isomorphic-git repository in browser storage, but remote transport is absent. Remote execution is a genuine HTTP adapter tested only against localhost fixtures and requires explicit source consent.
- Service worker precaches the app shell, migrates existing versioned runtime/dependency cache entries on activation, and deletes only app-owned stale caches after successful migration. Offline startup and cached Python passed in Chromium. First install and uncached resources still need network.

## Local verification results

| Check | Result |
| --- | --- |
| Reproducible install | `npm ci --no-audit` passed. |
| Unit/integration/smoke | `npm test`: 109 tests passed plus smoke checks. |
| Lint | `npm run lint` passed. |
| Build | `npm run build` passed. Vite still reports large chunks and Pyodide/js-interpreter Node builtin externalization warnings. |
| Chromium | `node scripts/browser-qualification.mjs` passed on production output under `/Browser-IDE/`, including settings persistence, runtimes/cancellation, recovery, local Git, package/framework preview, service-worker update/offline and six viewports. No application errors. |
| Framework | `node scripts/framework-preview-smoke.mjs` passed for syntax diagnostics/navigation, virtual shell, React with external dayjs, Vue, and real button updates. |
| Debugger | `node scripts/debugger-smoke.mjs` passed for breakpoint, variable state, step-over and resume; full Chromium suite additionally covers step-into/out, live pause, exception and stop. |
| Firefox | `node scripts/firefox-qualification.mjs` passed for startup, template, Git init and six viewport sizes. |
| WebKit | `python3 scripts/webkit-qualification.py` passed on WebKitGTK 2.54 for startup/editor/tree and six viewport sizes. This is not Safari. |
| Dependency audit | `npm audit` and `npm audit --omit=dev` each reported zero known vulnerabilities in this lockfile. |
| Native chooser | Not run; the fixture is not treated as manual chooser verification. |
| Live execution provider | Not contacted; all adapter integration used localhost. |
| GitHub Actions/Pages | Workflow inspected only; no workflow, remote CI or deployment was run. |

## Security review

Workspace source remains in browser storage unless downloaded, synchronized to a directory the user selects, or explicitly submitted after the remote executor consent. The preview iframe is sandboxed without `allow-same-origin`; nonce checking is used for preview messages. CSP blocks preview network connections. JavaScript/Python/debugger CPU work runs in workers with termination paths and output bounds. Package resolution only allows HTTPS esm.sh hosts and requires pinned versions. Git credentials are not embedded; remote Git/auth is not implemented. Full and production npm audits were clean.

Residual risk remains: third-party package content is still code the user chooses to bundle; browser workers do not provide a precise memory quota; user-authored preview code still controls the preview document; external HTTP executors and CORS are not qualified; and full host-folder optimistic conflict detection is missing.

## Build size and performance

| Graph | Previous baseline | Current build |
| --- | ---: | ---: |
| Static shell | 131,032 B / 38,673 gzip B | 199,817 B / 57,296 gzip B |
| Editor-ready graph | 454,592 B / 142,628 gzip B | 592,784 B / 183,116 gzip B |
| Deferred graph | 4,395,834 B / 1,289,747 gzip B | 35,380,682 B / 11,845,031 gzip B |
| TypeScript compiler | 3,479,653 B / 972,409 gzip B | 3,479,682 B / 980,250 gzip B |

The app shell/editor graph increased. Deferred size primarily reflects 13,978,850 bytes of esbuild WASM, local Pyodide WASM/stdlib, and lazy diagnostics/formatter/debugger/editor dependencies. TypeScript remains on demand. Startup and deferred measures are distinct in `scripts/measure-build.mjs`; the large-chunk warning is not suppressed.

## Workflow and release constraints

Only `.github/workflows/deploy-pages.yml` is present. Its trigger is `workflow_dispatch` only and its artifact path is `dist/`. It was inspected, not run. No automatic workflow triggers, remote CI, manual workflow invocation, repository-setting change or deployment was performed. See the acceptance matrix for final Git status and delivery evidence.

## Remaining manual acceptance

Use a temporary host folder with nested text/binary files, an empty directory and a stale file. In a native File System Access browser, select the folder, compare imported bytes, modify and synchronize it, confirm stale deletion, then verify permission denial, dialog cancellation and a real partial-write failure. This manual OS chooser interaction was not automated or claimed. Also test Safari on Apple hardware and a real screen reader if those platforms are product targets.
