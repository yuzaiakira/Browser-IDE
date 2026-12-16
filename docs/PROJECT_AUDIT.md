# Browser IDE Project Audit

## Scope and method

Updated 2026-12-16 from the current `main` working tree and its complete local source diff. The repository, prior project notes, package metadata and lockfile, app entry, styles, runtime/storage/workspace modules, tests, Vite build, public PWA assets, recent Git history, and every workflow under `.github/workflows/` were reviewed. Dependencies were installed with `npm ci`. Unit/smoke checks, a production build, and production-browser runs were performed locally. No remote CI or deployment was used.

## Current architecture

The app is still a small static vanilla-JavaScript product with CodeMirror. Vite bundles pinned browser dependencies for GitHub Pages deployment; no backend is needed. Responsibilities now have modules for application state, project lifecycle, storage, filesystem paths and mutations, file import/export, editor creation and languages, search, preview assembly, JavaScript/TypeScript/Python/remote runtimes, run cancellation, local Git, browser package import maps, runtime settings, terminal output, file tree rendering, dialog handling, and DOM event registration.

`src/main.js` still owns substantial DOM orchestration: project activation and editor tabs, explorer and search rendering, Git panel presentation, preview/runtime interaction, settings/terminal actions, and composition of event callbacks. It is about 1,400 lines and is not yet a composition-only bootstrap. The event router and project lifecycle were extracted in this continuation, but further separation is still justified.

IndexedDB remains the primary project store, with a localStorage fallback and small recovery copies. Existing project records keep their `{ id, name, entries, updatedAt }` shape. Binary contents are represented as byte arrays and are serialized for recovery copies. A conditional IndexedDB transaction prevents an older tab from overwriting a newer revision; localStorage fallback checks versions but cannot provide the same cross-tab atomic guarantee.

The production build uses relative URLs and was served locally at `/Browser-IDE/`. The retained Pages workflow only has `workflow_dispatch`, runs `npm ci`, `npm test`, and `npm run build`, then publishes `dist/`. The workflow was not run.

## Verification evidence

| Check | Result | Evidence |
| --- | --- | --- |
| Reproducible dependency install | Pass | `npm ci --no-audit`; clean lockfile install completed. Separate full and production audits each found 0 vulnerabilities. |
| Unit and smoke tests | Pass | `npm test`: 64 tests passed, then smoke checks passed. Includes VFS, project lifecycle/storage, binary recovery, import/export rollback, templates/dependency mapping, runtimes, local Git, and remote executor protocol tests. |
| Production build | Pass with expected warning | `npm run build`; 6 startup files precached, 18 assets listed for on-demand cache. Vite retains a warning for the 3.48 MB TypeScript chunk. |
| Chromium | Pass | Production build under `/Browser-IDE/`; startup, six viewports, focus/accessibility checks, directory-handle adapter cancellation/permission/import/binary/sync flows, JS run/error/stop, remote source-consent flow against the local controlled executor, search, local Git init/stage/commit, competing revision conflict-copy, offline repeat startup; no browser errors. |
| Firefox | Pass | Production startup, six viewports, new vanilla project, browser-local Git initialization. Firefox closed cleanly with exit 0 after emitting headless teardown channel messages. |
| WebKit | Pass, limited scope | WebKitGTK 2.54 production startup/editor/tree and six viewport sizes; no reported browser errors. This does not establish Safari-on-Apple-device behavior. |
| Runtime service integration | Pass locally | Remote executor tests used a controlled local HTTP server for multi-file payloads, compiler/run output, stderr, exit codes, cancellation, timeout, malformed JSON, HTTP/rate-limit, and network error handling. No source was sent to an external provider. |
| Production base path | Pass | Browser scripts loaded the built site at `/Browser-IDE/`. |
| Offline repeat startup | Pass in Chromium | Browser script installed/controlled service worker, disabled the network, and reloaded the app. A fresh install still needs network access. |
| Native OS folder picker | Not verified | Chromium integration substitutes an in-memory File System Access API fixture. No native picker dialog was driven and no host directory was modified. |

## Findings and current limitations

### Architecture and product scope

- The original monolithic application has been divided into domain modules, and this continuation extracted project lifecycle and DOM event registration with regression tests. `src/main.js` still has substantial orchestration/UI responsibilities.
- VFS operations validate nested paths and commit mutations atomically in memory. Unit tests cover create/update/rename/move/copy/duplicate/delete and binary snapshot safety. The previous Chromium qualification also exercised explorer create/rename/copy/cut/paste/duplicate/delete/drag/drop flows.
- Project switching used to leave the outgoing editor attached while changing the incoming project model. The new folder-handle browser check reproduced a same-path binary overwrite; activation now destroys the old editor before opening the new project's file. The regression check verifies exact binary bytes after folder synchronization.
- Editor history is per open CodeMirror instance; session history is not persisted across browser restarts. Formatting is JSON-only. Diagnostics include TypeScript transpile errors, preview/runtime messages, and a Problems mirror for errors, not language-server-grade diagnostics.
- Terminal means captured process output and supplied stdin. There is no interactive shell or PTY.
- Settings persist only remote endpoint/language/version. Theme and broader editor/workspace preferences are not configurable.

### Preview, package, and runtime limits

- Preview HTML runs in a sandboxed iframe without `allow-same-origin`; preview code may still make network requests. Supported local CSS, scripts and assets are inlined; local module imports are not bundled. Missing/unsupported resources produce diagnostics.
- `package.json` dependencies with pinned semantic versions become import-map entries to esm.sh. This does not implement full npm semantics, installation, lockfile resolution, local dependency cache management, or build diagnostics. React/Vue templates are generated and package mapping is unit-tested, but their CDN-backed runtime was not independently exercised. JSX/TSX project preview is unsupported.
- JavaScript uses an isolated iframe with an 8-second timeout and stop/recreate behavior. TypeScript is a separate lazy 3.48 MB bundle with syntax/transpile diagnostics but no full project type-check. Python uses Pyodide from jsDelivr, serializes access to its shared runtime, and suppresses canceled-run output; first load requires network.
- Remote execution is a genuine HTTP adapter with an explicit confirmation before source submission. Unit tests cover protocol failures; Chromium verified cancel sends no request and confirm sends only fixture source to the local controlled server. Live availability, endpoint-specific version names, and CORS policy of the default external provider remain unverified.

### Storage, import/export, and security

- ZIP and folder imports validate paths and enforce count/size caps. Common binary formats are retained as bytes, not decoded. ZIP input is capped at 32 MiB and expanded content at 100 MiB; folder imports cap at 2,000 files/entries and 100 MiB.
- Native directory-handle reads preserve nested and empty folders; the `webkitdirectory` fallback does not represent empty folders. Folder sync confirms stale-file deletion, snapshots affected existing files up to a 100 MiB rollback limit, and attempts rollback on partial write/delete failure. Empty directories created before a failed sync may remain; rollback can itself fail if the host denies writes.
- Corrupt recovery copies are retained rather than deleted. A save conflict leaves the in-memory edits dirty and provides a copy-save action. IndexedDB compare-and-write is atomic; the localStorage fallback is best-effort across tabs.
- Full and production npm audits reported no known vulnerabilities in this install. This does not certify third-party package safety. Browser preview isolation does not stop network requests from user code.

## Build measurements

The current Vite import-graph measurement separates the startup shell from the editor-ready and deferred graphs:

| Graph | Raw bytes | Gzip bytes |
| --- | ---: | ---: |
| HTML + entry JavaScript + CSS shell | 131,032 | 38,673 |
| First editor-ready graph including lazy CodeMirror chunk | 454,592 | 142,628 |
| Optional deferred assets | 4,395,834 | 1,289,747 |
| TypeScript compiler, loaded on demand | 3,479,653 | 972,409 |

The latest shell is unchanged from the event-router build. Aligning direct CodeMirror state/view versions with transitive versions removed duplicate copies and reduced the measured editor-ready transfer from 644,245 / 202,026 bytes to 454,592 / 142,628 bytes. Deferred graph raw size is unchanged. The TypeScript compiler was already lazy and remains so; the large-chunk warning is intentionally visible. The previous MVP had no reproducible production bundle, so a full apples-to-apples comparison to its external-CDN transfer graph is unavailable.

## Workflow and release constraints

Only `.github/workflows/deploy-pages.yml` exists. Its sole trigger is `workflow_dispatch`; there are no automatic push, pull request, schedule, or other triggers. It uploads `dist/`. No workflow, remote CI, GitHub Pages deployment, or repository settings were used during this work.

## Manual acceptance still required

Use a temporary folder with nested text and binary files, an empty directory, and a stale destination file. In a browser with the native File System Access API, select the folder for import, verify the workspace contents/bytes, modify and synchronize the project, approve stale-file deletion, reopen the folder, and compare the files. Also check native dialog cancellation, read/write permission denial, unsupported-browser fallback, and a real partial-write failure. The browser adapter and rollback mechanics have automated fixture coverage, but native OS picker behavior is not claimed as tested.
