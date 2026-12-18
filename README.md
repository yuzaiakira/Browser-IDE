# Browser IDE

Browser IDE is a local-first coding workspace for static hosting. Projects live in browser storage by default. Local editing does not require a backend, account, authentication, or paid service.

## Working features

- CodeMirror editing with JavaScript, TypeScript, Python, HTML, CSS, JSON, Markdown, Java, C/C++, Rust and Go language support; tabs, autocomplete, undo/redo snapshots, persistent cursor/scroll state, configurable editor preferences and autosave.
- Settings can be exported/imported as schema-validated JSON for editor preferences, keyboard shortcuts and preview viewport. Runtime endpoints and credentials are deliberately excluded.
- Workspace panels can be resized with pointer or keyboard, collapsed, and restored per project. The editor can enter browser fullscreen; panel layout and editor preferences persist locally.
- A nested browser-local filesystem with create, rename, move, copy, cut/paste, duplicate, delete and drag/drop operations. Text and binary data are kept separately and exported to ZIP.
- Multiple projects, revision-aware saves, cross-tab conflict copies, crash-recovery snapshots and persistent workspace/editor state.
- Workspace search/replace with counts, filters, replacement preview, apply and bounded undo; Quick Open and command palette.
- ZIP and folder import, plus File System Access API folder sync where supported. Folder sync detects host edits/deletes and untracked collisions, asks before overwriting conflicts, preserves unrelated files, and rolls back partial writes. Native OS picker flows remain unverified in this qualification.
- A sandboxed preview for local HTML/CSS/assets and multi-page workspace sites. Relative and root-relative page links use parent-managed history; local CSS and supported assets resolve per page. Responsive, desktop, tablet, mobile and custom CSS viewport sizes are available and saved in this browser. The browser build worker bundles local JavaScript and TypeScript modules, JSX/TSX, Vue `<script setup>` components and supported pinned browser dependencies. Preview runs in an isolated iframe with an opaque origin, CSP and message nonce.
- Preview page paths, query strings, and hashes are tracked in IDE-owned history and exposed to the page as `window.__BROWSER_IDE_ROUTE__`. The iframe keeps its opaque origin, so the browser's real `location.search` is not rewritten.
- JavaScript execution in a terminable worker, including `stdin` and `readLine()` for supplied input, output limits, timeouts, errors and cancellation. DOM-dependent code runs in the separate preview.
- Python through a dedicated Pyodide worker. Stop terminates the worker; another run creates a clean worker. Local imports, multiple files, supplied stdin/stdout/stderr, and cached offline execution work after the runtime has been downloaded. The Runtime panel lists packages from the pinned Pyodide catalog and installs supported Pyodide wheels or compatible pure-Python PyPI wheels through micropip. Requirements persist per workspace and restore after worker termination.
- Lazy formatting and syntax diagnostics for JavaScript, TypeScript, JSX/TSX, HTML, CSS, JSON, Vue and Markdown where supported. TypeScript `.ts`/`.tsx` projects also receive worker-based semantic checks across local files, with exact problem locations and editor markers; missing type declarations for external browser packages are treated as `any`.
- The deferred TypeScript language service supports Go to Definition, Find References, Rename Symbol, document symbols and workspace symbol search across local JS/TS/JSX/TSX files. Rename uses language-service edits and updates local files without sending source to a service.
- A JavaScript debugger backed by an isolated interpreter for an ECMAScript 5 subset: breakpoints, pause/resume, stepping, variable and call-stack views, exceptions and stop.
- A browser-only virtual filesystem shell with `pwd`, `ls`, `cd`, `cat`, `mkdir`, `touch`, `cp`, `mv`, `rm`, `clear` and `run`. Up to eight per-workspace sessions retain independent working directories, bounded command history and transcripts; output can be searched, copied or exported. This is not a native terminal or PTY, and runtime output is still shown in the shared Output panel.
- Browser-local Git repositories support init, status, diff, stage/unstage, commit, history, branches, clone, fetch, fast-forward-only pull and push over Git smart HTTP. Credentials are supplied per operation and cleared from the UI; remote URLs cannot embed credentials. Configure a trusted CORS proxy explicitly when the selected provider requires one. Remote transport was tested against a controlled local Git HTTP server, including real clone/fetch/pull/push and conflict cases; live GitHub authentication was not tested.
- Optional remote execution through a configurable HTTP adapter. The app asks before sending the selected source and input. Only a local controlled HTTP fixture was used for qualification; no live provider was contacted.
- Remote executor runtime discovery is configurable and uses a separate GET catalog request. Chromium verified runtime/version selection against a local fixture; catalog requests do not include workspace source.
- Templates for empty, HTML/CSS/JavaScript, JavaScript, TypeScript, Python, C, C++, Java, Go, Rust, React and Vue. Remote-only templates disclose that a configured compatible executor is required.
- PWA shell caching and offline startup after installation. Service-worker updates keep the previous app available on install failure and migrate cached runtimes/dependencies before old cache cleanup.

## Package and runtime boundaries

The package panel edits exact-version dependencies in `package.json`. The browser bundler resolves supported browser packages through `esm.sh`; React and Vue runtimes are bundled locally. Chromium qualification built a React JSX project importing `dayjs@1.11.13` and exercised React/Vue interactions. This is a useful browser package workflow, not full npm or Node.js compatibility: there is no `npm install`, lifecycle scripts, lockfile solver or unrestricted registry. External package builds need network until dependencies are cached and depend on browser ESM/CORS compatibility.

Python’s first runtime load and package installation need network. Chromium verified micropip installation of `more-itertools==10.5.0`, requirement persistence, and successful import after a stopped worker was recreated. The service worker caches the Pyodide and compatible PyPI wheel resources it sees; offline use requires the runtime and package resources to have been fetched already. Native Python extensions and packages incompatible with Pyodide are unsupported.

## Security and local data

Workspace source stays in browser storage unless the user downloads or syncs it to a selected folder, project code itself requests a permitted resource, or the user explicitly confirms a remote execution request. Browser builds fetch package modules by pinned package name/version; they do not upload the workspace source to an executor. Preview code cannot access the IDE origin/storage and the preview CSP blocks network connections. Third-party dependencies remain trust dependencies.

The native operating-system folder chooser was not manually driven. The File System Access adapter was tested with an in-memory browser fixture, including binary bytes, nested/empty folders, cancellation, denial and rollback. Safari on an Apple device was not tested; WebKitGTK is a separate engine test.

## Development and local qualification

Requires Node.js 20.19+ or 22.12+.

```sh
npm ci
npm run dev
```

Run the local checks:

```sh
npm test
npm run lint
npm run build
node scripts/browser-qualification.mjs
node scripts/framework-preview-smoke.mjs
node scripts/debugger-smoke.mjs
node scripts/firefox-qualification.mjs
python3 scripts/webkit-qualification.py
npm audit
npm audit --omit=dev
```

The browser scripts serve the production build at `/Browser-IDE/`. The Chromium run covers storage recovery, two live tabs, runtime stop/recovery, framework/package build, debugger, offline update and cached Python, plus six viewport sizes. Firefox covers startup, templates, local Git and the same viewports. WebKitGTK covers startup and responsive layout; it is not Safari. Native folder-picker acceptance remains manual.

The current suite reports 174 unit/integration tests plus smoke checks. ESLint is configured. Chromium qualification confirms the Python runtime, TypeScript analysis/transpilation worker, and esbuild are absent from initial startup. TypeScript analysis loads the compiler worker and its standard-library declarations only when a TypeScript workspace is checked; those same-origin resources are cached after first use. Chromium also verifies settings import/export, language navigation actions, multi-page query/hash navigation, persistent terminal sessions and layout, and authenticated Git clone through a local CORS-enabled smart HTTP server. No automated test command invokes GitHub Actions or deploys the site.

## Build size

Latest local production build:

| Graph | Raw | Gzip |
| --- | ---: | ---: |
| Static shell (HTML, entry JS, CSS) | 272,398 B | 78,024 B |
| First editor-ready graph (includes CodeMirror) | 665,365 B | 203,847 B |
| Optional deferred assets | 37,268,262 B | 12,129,409 B |
| TypeScript analysis/transpilation worker | 3,500,580 B | 977,302 B |
| TypeScript standard-library declarations, loaded on demand | 1,854,456 B | 273,978 B |
| esbuild WebAssembly, loaded for browser builds | 13,978,850 B | 3,801,420 B |

The TypeScript compiler and its declaration files, esbuild WebAssembly and Pyodide resources are deferred from the static shell. One TypeScript compiler copy now serves both diagnostics and transpilation in a worker. Vite’s large-chunk warning remains visible. Against the prior reported baseline, shell and editor-ready graphs grew as editor/runtime features were added; see [the audit](docs/PROJECT_AUDIT.md) and [progress record](docs/PROGRESS.md) for before/after numbers and attribution.

## GitHub Pages

`.github/workflows/deploy-pages.yml` has a `workflow_dispatch` trigger only and builds/publishes `dist/` when manually selected by the repository owner. No workflow, remote CI or deployment was run for this work.

See [the project audit](docs/PROJECT_AUDIT.md), [implementation plan](docs/IMPLEMENTATION_PLAN.md), [progress record](docs/PROGRESS.md), and [acceptance matrix](docs/ACCEPTANCE_CRITERIA.md) for verified scope and remaining limitations.
