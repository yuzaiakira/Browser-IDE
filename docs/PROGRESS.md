# Browser IDE Progress

Updated 2026-12-18. This record continues from delivery `27b5b3f719bf277151ea92f6952c035380215651` on `main`. Existing code, saved-project compatibility, and the original 22-task matrix are preserved. Status remains **2 COMPLETE, 20 PARTIALLY IMPLEMENTED, 0 NOT IMPLEMENTED, 0 BLOCKED**; the partial items have specific limits in [the acceptance matrix](ACCEPTANCE_CRITERIA.md).

## Product work completed in this continuation

- Hardened IndexedDB revision/recovery handling and kept project migrations from discarding recovery records. Unsafe localStorage-only writes now require Web Locks; without them the app reports that it cannot safely save and gives recovery/export guidance.
- Added host-folder file fingerprints and conflict-aware synchronization. Externally edited, deleted, renamed, and untracked destination files are detected. Conflicting writes require an explicit path choice; unrelated host files are retained; partial write failures roll back prior file contents and empty folders created by the failed operation.
- Extracted preview build lifecycle, stale-build cancellation, local page navigation/history, responsive viewport preferences, Python package management, remote runtime discovery, and keyboard shortcut management into tested controllers/modules.
- Added multi-page preview navigation for relative and root-relative workspace pages, back/forward/refresh, nested CSS/SVG assets, and persisted responsive, desktop, tablet, mobile, and custom viewport dimensions. The preview retains its opaque origin, CSP, nonce bridge, and blocked network connections.
- Added Python package discovery/installation for pinned Pyodide packages and compatible pure-Python wheels through micropip. Requirements persist per workspace and restore after a worker is terminated. Chromium installed `more-itertools==10.5.0`, stopped an infinite loop, recreated the worker, and imported the package. Native Python extensions remain unsupported.
- Added separate source-free runtime catalog discovery and version selection for the remote executor. A controlled local fixture verified discovery and selection; actual execution still requires the separate source-consent flow. No live provider was contacted.
- Added six configurable keyboard shortcuts, platform-aware `Mod` handling, conflict/browser-reserved shortcut validation, persistence, execution after reload, and restore defaults.
- Added multi-file `.ts`/`.tsx` semantic diagnostics backed by the TypeScript compiler in a worker. TypeScript transpilation and analysis share that worker/compiler. Standard-library declarations are copied as deferred static assets and fetched/cached only after a TypeScript analysis request. A Chromium project imported a local TypeScript module, reported a real cross-file type mismatch at the correct line in Problems and the editor gutter, and removed the diagnostic after correction.
- Current `src/main.js` is 2,291 lines. These extractions establish useful module boundaries, but project/editor/Git/terminal/search/dialog and global orchestration still remain there; architecture is accurately marked partial.

## Local verification

| Check | Result |
| --- | --- |
| `npm test` | Pass: 152 unit/integration tests and smoke checks. |
| `npm run lint` | Pass. |
| `npm run build` | Pass. Vite large-chunk and externalized Node-builtin warnings remain visible. |
| `node scripts/browser-qualification.mjs` | Pass in Chromium at `/Browser-IDE/`, six viewport sizes, with no browser errors. Covers settings/shortcut persistence, multi-page preview, safe folder-sync fixtures, JavaScript/Python cancellation, Pyodide package install and worker recreation, remote discovery/execution fixtures, local Git, debugger, storage recovery, service-worker update, offline startup and cached Python. |
| `node scripts/framework-preview-smoke.mjs` | Pass in Chromium. Covers syntax and semantic TypeScript diagnostics, virtual shell, package UI, React + `dayjs@1.11.13`, Vue, and real interactions. |
| `node scripts/debugger-smoke.mjs` | Pass in Chromium for breakpoint, actual variable state, stepping and resume; the full Chromium suite also checks function stepping, pause, exceptions and stop. |
| `node scripts/firefox-qualification.mjs` | Pass in Firefox for startup, template, local Git and six viewport sizes. |
| `python3 scripts/webkit-qualification.py` | Pass in WebKitGTK 2.54 for startup/editor/tree and six viewport sizes. This does not establish Safari behavior. |
| `npm audit` and `npm audit --omit=dev` | Both report zero known vulnerabilities in the current lockfile. |
| Native OS chooser | Not manually driven. The automated test uses an in-memory File System Access fixture and does not modify host files. |
| External executor | No live provider contacted; controlled localhost fixtures only. |
| GitHub Actions / Pages | The existing workflow was inspected; no workflow, remote CI, or deployment was used. |

## Production transfer measurements

| Graph | Previous reported baseline | Current build |
| --- | ---: | ---: |
| Static shell | 131,032 B / 38,673 gzip B | 238,647 B / 68,300 gzip B |
| First editor-ready graph | 454,592 B / 142,628 gzip B | 631,614 B / 194,123 gzip B |
| Deferred assets | 4,395,834 B / 1,289,747 gzip B | 37,258,125 B / 12,126,101 gzip B |
| TypeScript analysis/transpilation worker | 3,479,653 B / 972,409 gzip B | 3,498,155 B / 976,465 gzip B |
| TypeScript standard-library declarations | n/a | 1,854,456 B / 273,978 gzip B; loaded on demand |
| esbuild WebAssembly | n/a | 13,978,850 B / 3,801,420 gzip B |

The current deferred total includes Pyodide runtime/standard library, esbuild WASM, the TypeScript worker, and 63 TypeScript declaration files. Chromium confirms the Python runtime, TypeScript worker, and esbuild are absent from initial startup. One TypeScript compiler copy is used for both TS analysis and transpilation. Vite's large-chunk warning remains enabled; shell/editor transfer grew from the prior reported baseline and is not presented as a size reduction.

## Remaining requirements

- `main.js` still owns substantial workspace/project/editor/Git/terminal/search/dialog orchestration.
- Language-aware Go to Definition, Find References and Rename Symbol are not implemented. Semantic TypeScript checks treat unresolved external browser packages without declarations as `any`.
- Native OS directory chooser, permission lifecycle and actual host write path remain manual verification items. The directory-input fallback cannot preserve empty folders.
- Remote Git clone/fetch/pull/push and authentication are not implemented. No credentials are embedded or persisted.
- Package management is a pinned browser-compatible subset, not full npm/Node.js; no lifecycle scripts or general dependency solver.
- The debugger supports an ECMAScript 5 subset; no modern TypeScript source maps or Python debugger.
- Terminal is a virtual VFS shell, not a native shell or PTY. Multiple durable/switchable execution sessions and interactive input after a process starts remain incomplete.
- Resizable panels/full-screen editor, exhaustive touch and keyboard workflows, settings import/export, and real assistive-technology testing remain.
- Offline first installation and uncached runtime/package resources need network. Offline TypeScript semantic analysis after declaration caching has not been separately qualified.
- Firefox and WebKitGTK runs cover startup/responsive flows, not the full Chromium feature suite. WebKitGTK is not Safari; no real Apple device or screen reader was tested.

## Release controls

`.github/workflows/deploy-pages.yml` retains only `workflow_dispatch` and builds/publishes `dist/` if the repository owner manually chooses to deploy. This task did not run it, any other workflow, remote CI, or deployment. Final commit, remote SHA, push result and clean-tree verification are reported in the completion handoff.
