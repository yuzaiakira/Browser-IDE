# Browser IDE Project Audit

Updated 2026-12-19 from the current source, build, unit/integration suite, and production browser checks. The detailed 22-task results and evidence are in [ACCEPTANCE_CRITERIA.md](ACCEPTANCE_CRITERIA.md); implementation work and qualification commands are recorded in [PROGRESS.md](PROGRESS.md).

## Product and architecture

Browser IDE is a local-first static app built with Vite and CodeMirror. Project source is stored in the browser by default; local editing needs no account, backend, authentication, or paid service. The build remains relative-path compatible with the GitHub Pages `/Browser-IDE/` repository subpath.

`src/main.js` composes controllers rather than owning the file system, workspace persistence, project IO, editor tabs, diagnostics, Git, search, terminal, or event routing. Those responsibilities are separated under `src/workspace/`, `src/editor/`, `src/search/`, `src/terminal/`, `src/runtime/`, `src/settings/`, and `src/ui/`. Controllers receive dependencies through arguments, which keeps domain behavior testable without importing global application state. Optional controllers for Git, search, debugging, remote-runtime discovery, Python package management, and runtime orchestration are loaded on demand.

Persisted projects remain compatible with the existing `{ id, name, entries, updatedAt }` shape and optional workspace state. IndexedDB revision checks prevent an older tab from replacing a newer workspace. Recovery journals retain edits and binary content. When IndexedDB is unavailable, the localStorage fallback writes only under Web Locks; without a cross-tab lock, it refuses the write with recovery/export guidance. Corrupt records are left in place for recovery rather than silently replaced.

## Implemented behavior verified locally

- **Files and host folders:** Binary-safe nested VFS and explorer operations are unit and browser tested. Native directory sync uses imported-file fingerprints, detects changed/deleted/colliding paths, requires explicit conflict choices, protects unrelated files, and rolls back interrupted writes in fixture tests. Native OS picker interaction remains manual.
- **Editor and diagnostics:** CodeMirror snapshots persist per-file history, selection, cursor, scroll, and preferences. TypeScript's language service provides local cross-file navigation and semantic diagnostics for TS and checked JS. Grammar/syntax diagnostics cover JS/TS/JSX/TSX, JSON, CSS, HTML, Python, Java, C/C++, Go, and Rust. Unsupported language semantics are not described as working. Diagnostics are deferred and revision checked.
- **Preview and frameworks:** Multi-page path/query/hash navigation, history, refresh, viewport simulation, local modules/assets, React, and Vue pass Chromium tests. The sandbox uses an opaque origin, CSP restrictions, and a nonce-validated message bridge. Package/build workers resolve pinned browser-compatible ESM dependencies and reject Node built-ins.
- **Execution and debugging:** JavaScript/TypeScript and Python computation run in terminable workers; browser tests prove infinite-loop cancellation and successful subsequent execution. Python package requirements restore after worker recreation and a cached micropip package executes offline. Debugging executes a real documented single-file JS/TS interpreter subset with mapped source locations, breakpoints, frames, values, steps, pause/resume, exceptions, and stop.
- **Packages, Git, and remote execution:** `browser-ide.lock.json` records exact versions and module integrity. React/Vue multi-file builds pass with CSS/imported components and tested external modules. isomorphic-git handles local and remote operations; actual clone/fetch/fast-forward pull/push tests use a controlled local smart-HTTP server. Credentials are supplied per operation and redacted/not persisted. Remote execution discovery and requests use controlled localhost fixtures; execution asks before source submission.
- **Terminal and settings:** The virtual shell is bounded to workspace paths. Multiple sessions retain cwd, commands, and transcripts; execution output is tied to the session active when a run starts. Live stdin works for JavaScript waiting on input; Python and remote runtimes take input before launch. Settings and current workspace layout support versioned schema-validated import/export.
- **PWA and responsive UI:** Worker update migration preserves user projects, settings, dependencies, and optional runtime caches; failures retain the previous app shell. Offline startup, cached TypeScript diagnostics/execution, cached Python package execution, and safe optional-cache cleanup pass in Chromium. A touch-pointer mobile workflow, keyboard/pointer panel resizing, accessible names/focus checks, fullscreen, and axe audits run in Chromium. Firefox and WebKitGTK qualify startup, selected actions, and six viewport sizes.

## Security review

Project source stays in browser storage unless downloaded, synchronized to a directory the user selects, deliberately sent to an explicitly configured Git remote, or submitted after remote-execution consent. Git rejects credential-bearing remote URLs; UI credentials are per-operation and are cleared/redacted. A CORS proxy is user-configured, never implicit. Remote runtime discovery is a source-free GET.

Preview content cannot access the IDE origin/storage; external network access is blocked by CSP. Preview messages check the opaque origin, source frame, nonce, type, and message size. CPU execution, Python, analysis, bundling, and debugging use workers with cancellation paths and output bounds. VFS path validation and package URL/version checks are enforced. Dependency checks (`npm audit` and production-only audit) reported zero known vulnerabilities.

The focused December 19 review found three output resource-bound gaps: error-level JavaScript logs bypassed the worker byte cap, the console/Problems DOM had no row/message limit, and remote-provider response bodies were read completely before the previous size check. These are now fixed with shared JavaScript output caps, bounded visible history and per-message truncation, and streamed 2 MB provider/catalog response limits. Regression tests include real Chromium output flood behavior and unit-level oversized streamed responses.

Remaining risks are concrete: browser workers do not expose precise memory quotas; user-selected third-party dependencies remain trusted code; remote provider/Git host policy and CORS are not externally qualified; and native host-directory permission flows have only fixture automation, not manual OS-picker verification. These limits are not described as proof of perfect isolation.

## Performance and build

The production build completes under the Pages subpath with no Vite warnings. The optional Git/search/debugger/remote/Python UI controllers and runtime orchestration are deferred; Python, TypeScript analysis/declarations, formatter, and esbuild assets are fetched only by their features. Chromium's startup-resource test confirms their absence from initial startup.

The current raw/gzip build-graph estimates are 236,564/66,168 bytes for the shell, 630,631/192,916 bytes for editor-ready, and 37,341,488/12,158,417 bytes for optional assets. The recent output-safety hardening added about 0.8 KB raw/0.27 KB gzip to the shell. The graph remains above the supplied baseline, and Vite emits no warnings. Large optional assets are deferred rather than precached at first install; the TypeScript worker and esbuild WASM remain particularly large.

## Qualification findings and limits

- `npm ci`, 218 unit/integration tests plus smoke, lint, production build, and both dependency audits pass.
- Production Chromium exercises storage conflict/recovery, local filesystem adapters, mobile touch workflow, accessibility, runtime cancellation, package/framework builds, debugger, local Git, offline behavior, update migration, and all six target viewports without browser errors.
- Firefox passes production startup, template, local Git init, and six viewports. WebKitGTK 2.54 passes startup/editor/tree and six viewports; this is not Safari.
- C/C++/Java/Go/Rust templates compile and execute using installed local compilers in temporary workspaces.
- The native OS directory picker, physical Safari, real screen reader, 200% zoom, physical touch hardware, real PWA installation, live external execution provider, and authenticated GitHub remote were not exercised.
- `.github/workflows/deploy-pages.yml` has a sole `workflow_dispatch` trigger and builds/publishes `dist/` if manually invoked by the repository owner. No workflow, remote CI, repository settings, or deployment were changed or executed.

The four remaining partial rows and proposed v1 exclusions are stated in the acceptance matrix. They distinguish actionable performance work from browser/manual verification limits and owner scope decisions.
