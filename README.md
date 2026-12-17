# Browser IDE

Browser IDE is a local-first coding workspace for static hosting. Projects live in browser storage by default. Local editing does not require a backend, account, authentication, or paid service.

## Working features

- CodeMirror editing with JavaScript, TypeScript, Python, HTML, CSS, JSON, Markdown, Java, C/C++, Rust and Go language support; tabs, autocomplete, undo/redo snapshots, persistent cursor/scroll state, configurable editor preferences and autosave.
- A nested browser-local filesystem with create, rename, move, copy, cut/paste, duplicate, delete and drag/drop operations. Text and binary data are kept separately and exported to ZIP.
- Multiple projects, revision-aware saves, cross-tab conflict copies, crash-recovery snapshots and persistent workspace/editor state.
- Workspace search/replace with counts, filters, replacement preview, apply and bounded undo; Quick Open and command palette.
- ZIP and folder import, plus File System Access API folder sync where supported. Folder sync confirms stale-file deletion and attempts rollback after partial writes. Native OS picker flows remain unverified in this qualification.
- A sandboxed preview for local HTML/CSS/assets. The browser build worker bundles local JavaScript and TypeScript modules, JSX/TSX, Vue `<script setup>` components and supported pinned browser dependencies. Preview HTML changes occur in an isolated iframe with an opaque origin, CSP and message nonce.
- JavaScript execution in a terminable worker, including `stdin` and `readLine()` for supplied input, output limits, timeouts, errors and cancellation. DOM-dependent code runs in the separate preview.
- Python through a dedicated Pyodide worker. Stop terminates the worker; another run creates a clean worker. Local imports, multiple files, supplied stdin/stdout/stderr, and cached offline execution work after the runtime has been downloaded.
- Lazy formatting and syntax diagnostics for JavaScript, TypeScript, JSX/TSX, HTML, CSS, JSON, Vue and Markdown where supported. Problems are clickable and move the editor to the source location.
- A JavaScript debugger backed by an isolated interpreter for an ECMAScript 5 subset: breakpoints, pause/resume, stepping, variable and call-stack views, exceptions and stop.
- A browser-only virtual filesystem shell with `pwd`, `ls`, `cd`, `cat`, `mkdir`, `touch`, `cp`, `mv`, `rm`, `clear` and `run`. It is not a native terminal or PTY.
- Browser-local Git repositories with init, status, diff, stage/unstage, commit, history and local branches. Remote clone/fetch/pull/push are not implemented.
- Optional remote execution through a configurable HTTP adapter. The app asks before sending the selected source and input. Only a local controlled HTTP fixture was used for qualification; no live provider was contacted.
- Templates for empty, HTML/CSS/JavaScript, JavaScript, TypeScript, Python, C, C++, Java, Go, Rust, React and Vue. Remote-only templates disclose that a configured compatible executor is required.
- PWA shell caching and offline startup after installation. Service-worker updates keep the previous app available on install failure and migrate cached runtimes/dependencies before old cache cleanup.

## Package and runtime boundaries

The package panel edits exact-version dependencies in `package.json`. The browser bundler resolves supported browser packages through `esm.sh`; React and Vue runtimes are bundled locally. Chromium qualification built a React JSX project importing `dayjs@1.11.13` and exercised React/Vue interactions. This is a useful browser package workflow, not full npm or Node.js compatibility: there is no `npm install`, lifecycle scripts, lockfile solver or unrestricted registry. External package builds need network until dependencies are cached and depend on browser ESM/CORS compatibility.

Python’s first runtime load and a first browser-package fetch need network. Offline Python was verified after the Pyodide assets were cached and the app service worker updated. No claim is made for resources that have not yet been downloaded.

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

The current suite reports 109 unit/integration tests plus smoke checks. ESLint is configured. No automated test command invokes GitHub Actions or deploys the site.

## Build size

Latest local production build:

| Graph | Raw | Gzip |
| --- | ---: | ---: |
| Static shell (HTML, entry JS, CSS) | 199,817 B | 57,296 B |
| First editor-ready graph (includes CodeMirror) | 592,784 B | 183,116 B |
| Optional deferred assets | 35,380,682 B | 11,845,031 B |
| TypeScript compiler, loaded on demand | 3,479,682 B | 980,250 B |
| esbuild WebAssembly, loaded for browser builds | 13,978,850 B | 3,801,420 B |

The 3.48 MB TypeScript compiler, esbuild WebAssembly and Pyodide resources are deferred from the static shell. Vite’s large-chunk warning remains visible. Against the prior reported baseline, shell and editor-ready graphs grew as editor/runtime features were added; see [the audit](docs/PROJECT_AUDIT.md) and [progress record](docs/PROGRESS.md) for before/after numbers and attribution.

## GitHub Pages

`.github/workflows/deploy-pages.yml` has a `workflow_dispatch` trigger only and builds/publishes `dist/` when manually selected by the repository owner. No workflow, remote CI or deployment was run for this work.

See [the project audit](docs/PROJECT_AUDIT.md), [implementation plan](docs/IMPLEMENTATION_PLAN.md), [progress record](docs/PROGRESS.md), and [acceptance matrix](docs/ACCEPTANCE_CRITERIA.md) for verified scope and remaining limitations.
