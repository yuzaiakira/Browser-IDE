# Browser IDE Implementation Plan

This plan reconciles the complete 22-task mission with the local implementation and remaining acceptance work. Statuses reflect source and tests, not README claims. The current pass is release-qualified locally for the tested browser flows, but does not complete every product area.

## Priorities, dependencies, and acceptance

| ID | Priority | Work | Depends on | Acceptance |
| --- | --- | --- | --- | --- |
| 01 | P0 | Modular application architecture | None | Clear module ownership; `main.js` limited to composition; existing projects load; Pages subpath build works. **Partial:** domain modules and project/event extraction exist, but orchestration remains in `main.js`. |
| 02 | P0 | Workspace filesystem | 01 shared path rules | Nested create/update/rename/move/copy/paste/duplicate/delete/drag/drop preserve tree invariants and binary bytes. **Complete for the stated VFS/explorer scope.** |
| 03 | P0 | Storage and recovery | 02 | IndexedDB, fallback, binary snapshots, corrupt-data preservation, conflict-safe saves, and project switching avoid silent data loss. **Partial:** localStorage cross-tab writes cannot be atomic; no full crash-recovery UI. |
| 04 | P0 | Import and export | 02, 03 | Safe ZIP/folder imports, binary round-trip, limits, empty folders where supported, safe folder synchronization/rollback. **Partial:** native picker and OS permission flows need manual validation. |
| 05 | P0 | Testing infrastructure | 01–04 | Unit, integration, and cross-browser production checks cover critical workflows and errors. **Partial:** strong targeted suite exists; not every requirement/browser/device has coverage. |
| 06 | P1 | Code editor | 01, 02 | Editing, syntax modes, tabs/history, save, settings, and responsive use are verified. **Partial:** CodeMirror and per-instance undo exist; editor settings/persistent history are limited. |
| 07 | P1 | Search and navigation | 02, 06 | Workspace search/replace, navigation, command palette, and keyboard flows are usable and tested. **Partial:** symbol/project navigation is limited. |
| 08 | P1 | Formatting and diagnostics | 06, 07 | Format actions and useful editor/runtime Problems diagnostics are truthful. **Partial:** JSON formatting and runtime/preview/TypeScript messages only; no language servers. |
| 09 | P1 | Web preview | 02, 06 | Isolated preview resolves supported workspace assets and reports unsupported references. **Partial:** no local module bundling or browser navigation tooling. |
| 10 | P1 | Settings and preferences | 01, 06 | Preferences persist and have functional UI. **Partial:** runtime endpoint/language/version persist; editor/theme preferences do not. |
| 11 | P1 | JavaScript and TypeScript runtime | 06, 09 | Successful/error/canceled/timed-out code runs have truthful status and isolation. **Partial:** active-file execution only; no multi-file bundling or semantic type-check. |
| 12 | P1 | Python runtime | 05, 11 | Python/stdin/output/errors/cancellation work in-browser; offline limits are clear. **Partial:** Pyodide needs initial download and shared runtime cannot forcibly interrupt Python execution. |
| 13 | P1 | Remote execution | 10, 11 | Real provider adapter, version/files/stdin/output/errors/timeouts/cancel, explicit source consent. **Partial:** protocol verified on local server; live provider not verified. |
| 14 | P1 | Terminal and output | 11–13 | Output, stderr, stdin, cancellation, and Problems view are functional. **Partial:** output console, no shell/PTY/interactive stdin. |
| 15 | P2 | Package management and framework support | 09, 11 | Browser-compatible dependencies, caching, diagnostics, React/Vue/JSX/TSX workflows. **Partial:** pinned import maps and React/Vue starter sources; no npm installer/bundler, JSX/TSX unsupported, CDN execution unverified. |
| 16 | P2 | Git and GitHub integration | 02, 03 | Local init/status/stage/unstage/diff/discard/commit/history/branches; safe remote handling. **Partial:** real local repos work; no remote transport/auth. |
| 17 | P2 | Debugging | 11 | Breakpoints, pause/resume/step, variables, exceptions, editor mapping. **Not implemented.** |
| 18 | P2 | Project templates | 02, 15 | Usable vanilla and framework starters with accurate requirements. **Partial:** vanilla/React/Vue templates generated; React/Vue need esm.sh, no template gallery or verified runtime. |
| 19 | P1 | UI/UX and accessibility | 05, 06–14 | Responsive layouts, keyboard/focus, accessible controls, panels, and usable dialogs. **Partial:** tested overflow and dialog focus; no panel resizing/full accessibility audit. |
| 20 | P1 | PWA and offline support | 01, 09–13 | Static install, scoped worker, cached startup and update behavior; dependencies' offline requirements stated. **Partial:** repeat offline startup passes; fresh install and uncached remote runtimes need network. |
| 21 | P0 | Security and performance | 03–16, 20 | Local-first boundary, preview isolation, explicit remote consent, safe file operations, measured lazy bundles, dependency review. **Partial:** key boundaries and size metrics exist; user code/CDN trust and runtime limits remain. |
| 22 | P0 | Documentation and final release | 01–21 | Accurate 22-row matrix, reproducible build/tests, manual-only workflow, committed/pushed result. **Complete for the assigned local qualification:** changes are committed and pushed without running Actions or deploying; live Pages publish is outside scope. |

## Execution order

1. Keep the existing project format and establish path validation, VFS invariants, binary-safe snapshots, and recovery behavior (02–04).
2. Separate state, project lifecycle, storage, editor, explorer, search, preview, runtime, settings, terminal, and event routing without a framework rewrite (01, 06–14).
3. Exercise pure domain operations with unit tests and local controlled services. Add production-browser tests for project, runtime, picker-adapter, Git, responsive, and offline behavior (05).
4. Stabilize the static Vite build and relative Pages base path. Measure initial shell, editor-ready, and lazy runtime graphs independently (01, 20, 21).
5. Implement useful browser-compatible package/framework and local Git subsets; document platform boundaries rather than presenting nonfunctional controls (15, 16, 18).
6. Run Chromium, Firefox, and available WebKit engine checks; separately list Safari, native OS picker, live executor, and human accessibility checks that remain manual (05, 19).
7. Complete the task matrix and README, review all changes/workflows/secrets, run final local validation, commit and safely synchronize/push only after validation (22).

## Release gates

- Do not use GitHub Actions or deploy during development/validation. Retain `workflow_dispatch` only and build `dist/` in its manual workflow.
- Do not send project source to a live provider during qualification. The local controlled server is sufficient to test adapter protocol; production still uses the configured real provider.
- Do not label template CDN execution, Safari, native OS dialogs, or live provider behavior as verified without direct evidence.
- Preserve uncommitted changes until reviewed; never force-push or discard unrelated work.
