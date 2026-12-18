# Browser IDE Progress

Updated 2026-12-18. This continuation started at `c8572df1bd03e3397110f2f830afd6b3235c1e03` on `main`; the implementation commit `8470a75ea1ff525be415a21a4a70b860ad28d472` was pushed and verified against `origin/main`. Existing application behavior and saved-project compatibility are preserved. The original 22-task matrix remains in [ACCEPTANCE_CRITERIA.md](ACCEPTANCE_CRITERIA.md); current status is **5 COMPLETE, 17 PARTIALLY IMPLEMENTED, 0 NOT IMPLEMENTED, 0 BLOCKED**. The working tree was clean at post-push verification. No workflow or deployment was run.

## Product changes in this continuation

- Added a deferred TypeScript language-service controller for Go to Definition, Find References, Rename Symbol, document symbols and workspace symbol search across local JavaScript, TypeScript, JSX and TSX files. Rename groups all edits before mutation, preserves CodeMirror history in the open file, updates other workspace files, saves, and schedules fresh diagnostics. Unit tests cover cross-file edits and stale workspace results; Chromium exercised definition, reference and rename UI actions.
- Added query and hash state to multi-page preview history. Relative and root-relative routes, back/forward/branch, refresh and hash scrolling preserve IDE-managed route metadata as `window.__BROWSER_IDE_ROUTE__`. Chromium verified nested page navigation, local CSS/SVG assets and history at the Pages subpath. The opaque-origin iframe's native `location.search` is not rewritten.
- Implemented real remote Git smart-HTTP operations in the browser: remote configuration and inspection, clone into empty workspaces, fetch, clean-tree fast-forward-only pull, push, progress and actionable conflict/auth errors. Credentials are supplied per operation, omitted from Git config/URLs, cleared from the password field and redacted from errors. CORS proxies are user-configured and never selected implicitly.
- Added a controlled local Git HTTP server fixture backed by `git-http-backend`. Integration tests performed actual authenticated clone/fetch/pull/push, rejected dirty-tree pulls and non-fast-forward pushes, and verified credential non-persistence/redaction. Chromium verified authenticated clone through a local CORS-enabled server. Live GitHub credentials/services were not used.
- Added versioned, schema-validated settings JSON import/export for editor preferences, keyboard shortcuts and preview viewport. Import validates all groups before writing, rolls back a partial localStorage failure, applies settings immediately and intentionally excludes runtime endpoints and credentials. Unit tests cover schema rejection, unsupported fields, size bounds and rollback; Chromium imports through the actual settings UI and verifies editor, shortcut and viewport effects.
- Updated the production Chromium harness to attach to the sandboxed preview target even when Chromium reports a blank `srcdoc` URL.
- Added bounded, versioned per-workspace virtual terminal sessions with independent working directories, persistent command history/transcripts, output search, copy/export/clear, and legacy working-directory migration. Controller tests cover restoration, corruption, unsafe paths and VFS command dispatch; Chromium verified sessions and layout state in another live tab.
- Added pointer and keyboard resizers for the sidebar, preview and terminal panels, clamped to viewport-aware dimensions. Panel sizes and sidebar/preview collapse state persist per workspace, and the editor can enter browser fullscreen. Chromium exercised pointer drag, keyboard resize, fullscreen and cross-tab restoration at the required responsive sizes.
- Extracted Git UI and workspace-search UI/replacement into dependency-injected controllers. Tests cover Git initialization/error credential cleanup, accurate search navigation, multi-file replacement, safe undo and stale-preview refusal. `src/main.js` is now 2,149 lines (down from the prior documented 2,493); project import/export, editor tabs and some dialog/global orchestration remain there.

## Local verification

| Check | Result |
| --- | --- |
| `npm ci` | Pass; clean dependency installation, zero install-time advisories. |
| `npm test` | Pass: 174 unit/integration tests and smoke checks. |
| `npm run lint` | Pass, including the new controllers, settings transfer, Git fixture and browser scripts. |
| `npm run build` | Pass for GitHub Pages `/Browser-IDE/` base path. Vite still reports Node built-in externalization warnings from Pyodide/js-interpreter and large deferred chunks. |
| `npm audit` and `npm audit --omit=dev` | Both report zero known vulnerabilities. |
| `node scripts/browser-qualification.mjs` | Pass in Chromium at `/Browser-IDE/`, six viewport sizes, no browser errors. Includes schema-validated settings import/export, query/hash preview history, two live-tab conflict/recovery, terminal sessions and layout persistence, pointer/keyboard resizing, fullscreen, cancellation, Python package install/recreation, offline cached Python, service-worker update, accessibility basics and runtime fixtures. |
| `node scripts/framework-preview-smoke.mjs` | Pass in Chromium: TypeScript definition/reference/rename UI, React/Vue execution, and authenticated browser Git clone through controlled local CORS smart HTTP. |
| `node scripts/debugger-smoke.mjs` | Pass in Chromium for breakpoint, variable inspection, stepping and resume. |
| `node scripts/firefox-qualification.mjs` | Pass in Firefox for startup, template, local Git and six responsive viewports. |
| `python3 scripts/webkit-qualification.py` | Pass in WebKitGTK 2.54 for startup/editor/tree and six viewport sizes; this is not Safari. |
| Native OS folder picker | Not manually driven. The in-memory File System Access fixture remains the automated evidence; no unrelated host files were touched. |
| External Git host/provider | No live GitHub authentication or remote executor was contacted; controlled localhost servers only. |
| GitHub Actions / Pages | Workflow inspected only. No workflow, remote CI or deployment was run. |

## Production transfer measurements

| Graph | Previous reported baseline | Current build |
| --- | ---: | ---: |
| Static shell | 199,817 B / 57,296 gzip B | 272,398 B / 78,024 gzip B |
| First editor-ready graph | 592,784 B / 183,116 gzip B | 665,365 B / 203,847 gzip B |
| Deferred assets | 35,380,682 B / 11,845,031 gzip B | 37,268,262 B / 12,129,409 gzip B |
| TypeScript analysis/transpilation worker | 3,479,682 B / 980,250 gzip B | 3,500,580 B / 977,302 gzip B |
| TypeScript standard-library declarations | n/a | 1,854,456 B / 273,978 gzip B; loaded on demand |
| esbuild WebAssembly | n/a | 13,978,850 B / 3,801,420 gzip B; loaded for browser builds |

The TypeScript compiler, declarations, esbuild and Python runtime remain lazy; Chromium confirms these are absent from initial startup. The build warnings remain visible. Against the measurements supplied for this iteration, shell transfer grew by 72,581 raw / 20,728 gzip bytes, editor-ready transfer by 72,581 raw / 20,731 gzip bytes, and deferred transfer by 1,887,580 raw / 284,378 gzip bytes. This UI/controller pass did not reduce transfer size.

## Remaining feasible work and platform limits

- `src/main.js` remains 2,149 lines and owns substantial project creation/import/export, editor/tab, dialog and global event composition. More extraction remains feasible.
- Runtime output remains shared between runs rather than multiplexed into recoverable terminal process sessions; interactive input is supplied before launch for supported runtimes.
- Settings import/export does not bundle workspace-specific layout, and some requested theme/editor/runtime preferences are not exposed.
- Pointer/keyboard panel controls and fullscreen now work, but full mobile workflow usability and assistive-technology behavior are not independently qualified.
- Browser package support is pinned and browser-oriented, not full npm/Node.js; no lifecycle scripts or arbitrary native modules are supported.
- Debugging remains a real but ECMAScript 5 interpreter subset; modern syntax, TypeScript source maps and Python debugging remain incomplete.
- Full Firefox/WebKit feature parity, a physical Safari device, screen-reader/assistive-technology review and native OS chooser interaction were not verified.
- Offline TypeScript semantic analysis after caching and offline execution of arbitrary installed Python packages remain unverified. First install and uncached resources require network.

## Release controls

`.github/workflows/deploy-pages.yml` retains only `workflow_dispatch` and publishes `dist/` if the repository owner manually selects it. No workflow, remote CI or deployment is part of this qualification. Commit, remote SHA, push result and clean-tree state are recorded in the final delivery report.
