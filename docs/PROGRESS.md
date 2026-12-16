# Browser IDE Progress

Updated 2026-12-16. This is the continuation/final qualification record for the existing implementation. It does not claim that every one of the original 22 tasks is complete.

## Current outcome

The project has a reproducible static build, a validated browser-local virtual filesystem, binary-safe project storage/import/export, local Git, browser and remote runtimes, and a growing regression suite. Production output is locally qualified under `/Browser-IDE/` in Chromium, Firefox, and WebKitGTK at the six requested viewport sizes. No remote CI, Pages workflow, deployment, live remote executor, or native OS folder chooser was used.

Status count in [ACCEPTANCE_CRITERIA.md](ACCEPTANCE_CRITERIA.md): **2 COMPLETE, 19 PARTIALLY IMPLEMENTED, 1 NOT IMPLEMENTED, 0 BLOCKED**. The exact limitations appear in the matrix.

## Work completed or extended

- Recovered and preserved the existing Vite/modules implementation. Rewrote the audit, 22-task plan, progress record, acceptance matrix, and README to describe actual tested behavior and gaps.
- Added `ProjectLifecycle` for startup selection, switching with save gating, rename with optimistic version checks, and project deletion/storage calls. Added tests for startup selection, save-canceled switching, switching persistence, monotonic rename timestamps, and conflict detection.
- Extracted DOM event registration to `src/ui/app-events.js`; `src/main.js` now composes the event actions rather than owning the full event listener implementation. Added regression tests for delegated action/keyboard routing and dirty-workspace unload protection. `main.js` still owns substantial UI/editor/runtime orchestration.
- Browser picker adapter integration now exercises cancel, permission denial, nested file import, empty folders, binary bytes, read/write modes, confirmed stale-file deletion, and synchronization using in-memory File System Access API handles.
- That browser integration caught and fixed a data-loss bug: switching projects could sync the outgoing editor into a same-path binary file in the incoming project. The old editor is detached before activating the next project. The E2E check now confirms the exact binary bytes survive import and synchronization.
- Folder sync snapshots overwritten/deleted files before mutation, enforces a rollback cap, aborts a failed writable, and restores files after partial write/delete errors. Unit tests cover those failure paths.
- Local Git is a real Git implementation backed by isomorphic-git and LightningFS in browser storage. Unit tests exercise init, stage, diff, commit, log, branch switching, discard, binary data, and `.git` path safety. Chromium exercised browser-local init/stage/commit.
- Remote execution is tested only with a controlled local HTTP server and fixture source. It covers multi-file payloads, compiler/run output, stderr, exit code, invalid payloads, rate limits, HTTP/network errors, cancellation, and timeout. Chromium verified cancel sends no request and confirm sends only fixture source to the local server. No project source was sent to an external provider.

## Final local validation record

| Command or workflow | Result |
| --- | --- |
| `npm ci --no-audit` | Pass; clean lockfile install completed. |
| `npm test` | Pass; 64 unit/integration tests plus smoke checks. |
| `npm audit` and `npm audit --omit=dev` | Pass; 0 total and production dependency vulnerabilities reported. |
| `npm run build` | Pass on the final source; build shows the TypeScript large-chunk warning. |
| `node scripts/browser-qualification.mjs` | Pass on final build. Chromium, `/Browser-IDE/`, six requested viewport sizes, picker adapter, runtime and remote-consent adapter flow, local Git, conflict copy, offline reload; no browser errors. |
| `node scripts/firefox-qualification.mjs` | Pass on final build. Startup, six viewports, vanilla project, local Git init. Process exited 0 after headless teardown channel messages. |
| `python3 scripts/webkit-qualification.py` | Pass on final build. WebKitGTK 2.54 startup/editor/tree and six viewport sizes, no browser errors. |
| Native OS folder chooser | Not run. Adapter integration used in-memory File System Access handles; no host files were touched. |
| Live remote execution provider | Not run by design. Only the local controlled test server was used. |
| GitHub Actions / Pages deployment | Not run by instruction. |

`npm ci --no-audit`, `npm test` (64 tests plus smoke), `npm run build`, both npm audits, Chromium, Firefox, WebKitGTK, source syntax checks, module-cycle inspection, and `git diff --check` were run after the event-router extraction and CodeMirror deduplication. No lint or type-check script is configured.

## Bundle size and loading

Latest measured production build after CodeMirror state/view deduplication:

| Graph | Raw | Gzip |
| --- | ---: | ---: |
| Static startup shell (HTML + entry JS + CSS) | 131,032 B | 38,673 B |
| First editor-ready graph (includes lazy CodeMirror chunk) | 454,592 B | 142,628 B |
| Optional deferred assets | 4,395,834 B | 1,289,747 B |
| TypeScript compiler, loaded on demand | 3,479,653 B | 972,409 B |

The shell matches the event-router build (131,032 B / 38,673 B). Aligning direct CodeMirror state/view versions with their transitive versions reduced the measured editor-ready graph from 644,245 B / 202,026 B to 454,592 B / 142,628 B. TypeScript remains lazy; the Vite large-chunk warning is visible and was not disabled. The pre-Vite MVP had no production build, so its external dependency network graph is not a comparable baseline.

## Requirements still incomplete

- `src/main.js` still owns project/UI/editor/runtime orchestration. Debugger, interactive shell/PTY, full npm package resolution, framework bundling, JSX/TSX, full language diagnostics/formatting, and broad editor preference settings are not implemented.
- React/Vue templates and package import maps exist, but CDN-backed framework execution has not been independently verified. They need a network on first use and do not provide full npm compatibility.
- Native File System Access operating-system chooser, real directory permission lifecycle, and write behavior still require manual testing against a temporary folder. The adapter fixture is not a substitute for that manual acceptance.
- Safari on a real Apple device is not verified. WebKitGTK is a distinct engine/runtime test.
- Remote provider availability, supported versions, and CORS are unverified. No source was sent externally.
- Fresh PWA installation needs network; repeat offline shell reload passed in Chromium. Service-worker update behavior is not separately tested.
- No real multi-tab automation was used; conflict E2E simulates a competing revision in IndexedDB.

## Workflow and repository release state

- `.github/workflows/deploy-pages.yml` has `workflow_dispatch` only and publishes `dist/`; it was inspected but not run.
- No deployment was performed.
- The release is committed on `main` atop fetched `origin/main` at `23fb7ca`; no workflow or deployment was run.

## Change log

| Date | Update |
| --- | --- |
| 2026-12-14 | Existing implementation added static Vite/Pages output, local modules, VFS, storage/import boundaries, runtime fixes, and initial Chromium checks. |
| 2026-12-16 | Continued with project lifecycle and event modules, local Git/runtime/picker qualification, 22-task reconciliation, binary switch data-loss fix, and Chromium/Firefox/WebKitGTK validation. |
