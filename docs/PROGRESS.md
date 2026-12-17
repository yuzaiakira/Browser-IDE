# Browser IDE Progress

Updated 2026-12-17. This continuation starts at the accepted local delivery `f8d980ca723519630f2f3b8e21ca3f8304906567` and preserves its working tree. It implements several remaining product requirements and reruns the local qualification suite; it does not claim that every one of the original 22 tasks is complete.

## Current status

The acceptance matrix records **2 COMPLETE, 20 PARTIALLY IMPLEMENTED, 0 NOT IMPLEMENTED, 0 BLOCKED**. Tasks 02 and 22 remain complete. The debugger moved from not implemented to a working, tested ECMAScript 5 subset; it remains partial because modern syntax and source-mapped TypeScript debugging are not supported.

The project builds as a static Vite site under `/Browser-IDE/`, with no required backend, account or paid service. The browser workspace remains local unless the user downloads/syncs a folder, a project page requests a permitted resource, or the user explicitly confirms remote execution.

## Implemented and verified in this continuation

- Extracted editor preference form, validation, persistence and application into `src/settings/settings-controller.js`; added tests for global/workspace preferences and storage failures. Browser qualification confirms the selected theme, font size, wrapping and line-number settings survive reload and affect CodeMirror.
- Added JavaScript program input to the isolated worker. The worker exposes the provided `stdin` string and line-based `readLine()`; browser qualification reads multiple lines and preserves a successful exit code.
- Replaced the browser path for HTML resource rewriting with `DOMParser` handling for stylesheet links, local scripts, images, SVG and objects. The Node test path remains a limited regex fallback because Node has no DOMParser.
- Made service-worker update caches safer. A new app worker uses a versioned shell cache, stable runtime/dependency caches, migrates older versioned runtime/dependency entries, and only removes stale app-owned caches after migration. A failed install does not replace the previous shell.
- Expanded real Chromium qualification to update the worker, verify runtime-cache preservation, cut the local origin connection, reload the app and successfully run Python from the cached Pyodide runtime.
- Fixed a debugger crash triggered by js-interpreter’s cyclic AST variable cache. The AST traversal now visits syntax nodes only with cycle protection; Chromium verifies stepping into and out of a real function and pausing a running infinite loop before stopping it.
- Extended framework browser qualification: the React workspace adds `dayjs@1.11.13` to its manifest, imports it through the esm.sh resolver, checks its result and responds to a click. React and Vue both render and update in the isolated preview.
- Kept `src/main.js` as the composition point but moved runtime orchestration and editor settings behavior into tested modules. The file remains about 2,225 lines; application/project/editor/Git/preview/terminal orchestration still needs more separation.

Earlier implementation carried forward into this delivery includes: IndexedDB recovery journal and revision conflict handling; actual two-tab conflict and forced-renderer crash-recovery checks; a Python worker that can be terminated; browser bundling with esbuild-WASM; Vue SFC compilation; syntax markers/Problems navigation; Prettier; a virtual workspace shell; and the local interpreter-backed debugger.

## Local release checks

| Check | Result |
| --- | --- |
| `npm ci --no-audit` | Pass; lockfile install completed. |
| `npm test` | Pass; 109 unit/integration tests and smoke checks. |
| `npm run lint` | Pass. |
| `npm run build` | Pass; Vite retains expected large-chunk and externalized Node-builtin warnings. |
| `node scripts/browser-qualification.mjs` | Pass in Chromium at `/Browser-IDE/`; covers six viewports, editor settings persistence, picker adapter, JavaScript stdin/stop, Python cancellation/rerun/multi-file import/offline reuse, local executor consent fixture, search, local Git, two live tabs, forced-renderer recovery, debugger breakpoints/variables/step-over/step-into/step-out/pause/resume/exception/stop, service-worker update/cache migration and offline startup. No application browser errors. |
| `node scripts/framework-preview-smoke.mjs` | Pass in Chromium; syntax diagnostics/gutter navigation, shell commands, package UI, React+dayjs build and interaction, Vue build and interaction. |
| `node scripts/debugger-smoke.mjs` | Pass in Chromium; breakpoint, real variable values, stepping and resume. The full Chromium run also checks exception reporting and termination. |
| `node scripts/firefox-qualification.mjs` | Pass; startup, JavaScript template creation, local Git initialization and all six viewports. |
| `python3 scripts/webkit-qualification.py` | Pass on WebKitGTK 2.54 for startup/editor/tree and all six viewports. It does not establish Safari behavior. |
| `npm audit` / `npm audit --omit=dev` | Pass; each reported zero known vulnerabilities. |

The native OS folder chooser was not manually driven. The browser integration uses an in-memory File System Access API fixture and does not touch host files. No live external executor was contacted and no project source was sent to an external execution provider. No GitHub Actions workflow, remote CI run or Pages deployment was used.

## Bundle measurements

| Graph | Previous reported baseline | Current build |
| --- | ---: | ---: |
| Static shell | 131,032 B / 38,673 gzip B | 199,817 B / 57,296 gzip B |
| First editor-ready graph | 454,592 B / 142,628 gzip B | 592,784 B / 183,116 gzip B |
| Deferred assets | 4,395,834 B / 1,289,747 gzip B | 35,380,682 B / 11,845,031 gzip B |
| TypeScript compiler | 3,479,653 B / 972,409 gzip B | 3,479,682 B / 980,250 gzip B |

The deferred increase is primarily the local esbuild-WASM bundle (13,978,850 B raw), Pyodide runtime/standard library, and additional lazy editor/build modules. The TypeScript compiler remains deferred. Startup and first editor graphs did grow; the new functionality has a measurable startup cost and this is not described as a size reduction. The Vite warning remains enabled.

## Known gaps still on the acceptance matrix

- `src/main.js` still owns substantial UI and project orchestration.
- Native OS directory chooser, permission lifecycle and write path require manual acceptance; sync does not detect a host edit made after import before overwrite.
- The localStorage fallback cannot atomically coordinate cross-tab saves like IndexedDB.
- TypeScript semantic diagnostics and symbol navigation are absent.
- Preview renders one HTML page at a time; it does not provide multi-page local navigation or a responsive device simulator.
- Full npm/Node package semantics, external package availability/CORS, Git remote transport/authentication and live executor availability are not verified or implemented.
- The debugger supports ECMAScript 5 only. Chromium now verifies function step-into/out and pause of a running loop, in addition to breakpoints, variables, step-over, resume, exceptions and stop. No TypeScript source mapping or Python debugger.
- The shell is virtual and lacks a PTY/interactive input after process start.
- No real screen-reader test, native mobile device test or Safari-on-Apple-device run.
- Offline execution is proven for the cached Python runtime; first install, uncached runtimes and uncached external packages need network.

## GitHub Pages and delivery

`.github/workflows/deploy-pages.yml` was inspected and remains `workflow_dispatch` only; it builds and publishes `dist/` when manually chosen. It was not run and no deployment occurred. Implementation commit `d52dd52` and this final evidence record are synchronized to `origin/main`; the final remote SHA is included in the delivery handoff.
