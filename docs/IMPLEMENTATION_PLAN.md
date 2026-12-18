# Browser IDE Implementation Plan

Updated 2026-12-18. This plan tracks the original 22 tasks and their remaining acceptance gaps, not a reduced scope. This continuation starts from `7cec697a047292afff6e164b9dbe1d00e425fe41`; detailed requirement-level verification is in [the acceptance matrix](ACCEPTANCE_CRITERIA.md).

## Task order, dependencies and current acceptance

| ID | Priority | Depends on | Current state and next acceptance |
| --- | --- | --- | --- |
| 01 Architecture | P0 | — | Partial. Git UI, workspace search/replacement, terminal sessions, layout, language navigation and settings transfer have tested module boundaries. `main.js` fell from 2,493 to 2,149 lines; project/import/export/editor/dialog/global event composition still merits extraction. |
| 02 VFS | P0 | 01 path interface | Complete for the in-browser filesystem/explorer scope. Keep invariant and binary tests. |
| 03 Storage/recovery | P0 | 02 | Partial. IndexedDB revision writes, migration/recovery retention, UI, two-tab conflict copy and crash recovery pass; localStorage writes require Web Locks, otherwise fail safely. |
| 04 Import/export/filesystem | P0 | 02, 03 | Partial. Hash baselines, external-change conflicts, explicit overwrite choices and rollback are implemented/tested; native chooser and host-permission acceptance remains manual. |
| 05 Testing | P0 | 01–04 | Partial. 174 unit/integration tests, smoke, Chromium, Firefox, WebKitGTK, lint, audits and build pass; broader accessibility/assistive technology and full feature parity across browsers remain. |
| 06 Editor | P1 | 01, 02 | Partial. Persistent snapshots/preferences, autocomplete and undo are implemented; validate complete keyboard and accessibility workflows and fill editor interaction gaps. |
| 07 Search/navigation | P1 | 02, 06 | Complete for the supported JavaScript/TypeScript language-service scope. Search/replace, Quick Open, filters, counts, undo, definitions, references, rename and document/workspace symbols have unit or Chromium evidence. |
| 08 Formatting/diagnostics | P1 | 06, 11 | Partial. Lazy Prettier, syntax diagnostics and worker-based multi-file TypeScript semantic diagnostics with clickable Problems locations pass; broader language-specific linting remains. |
| 09 Web preview | P1 | 01, 02, 15 | Complete for local workspace sites. Path/query/hash history, relative/root-relative pages, local assets, refresh and responsive/custom viewports pass Chromium; opaque-origin route metadata is documented in the matrix. |
| 10 Settings | P1 | 06, 09, 11 | Partial. Editor/runtime/preview settings and configurable conflict-checked shortcuts persist and apply. Versioned JSON import/export validates editor, shortcut and preview settings while excluding runtime endpoints/credentials. Per-workspace panel sizing/collapse and fullscreen work; remaining preferences and portable layout settings need completion. |
| 11 JS/TS runtime | P0 | 06, 08, 09 | Partial. Terminable JS worker, worker-based TS transpilation/type checks, browser bundler, local modules, JSX/TSX, stdin and cancellation work; wider Node/API semantics remain. |
| 12 Python | P0 | 05, 11, 20 | Partial. Dedicated terminable Pyodide worker, multi-file imports, supplied input, cached offline base runtime, package catalog and persisted Pyodide/micropip requirements pass; first download remains network-dependent. |
| 13 Remote runtime | P1 | 05, 14 | Partial. Real configurable HTTP adapter, explicit consent and source-free runtime/version discovery pass against localhost fixtures; external provider/CORS remain unqualified. |
| 14 Terminal/output | P1 | 11–13 | Partial. Virtual VFS shell now has bounded, persistent/switchable sessions, cwd, command history, searchable transcripts, copy/export and cleanup. Runtime stdout remains in shared output rather than individually attached sessions; input remains supplied before supported runs. |
| 15 Packages/frameworks | P0 | 09, 11 | Partial. Pinned package manifest, esbuild-WASM, React, Vue SFC, JSX/TSX and an actual external package build pass; full npm semantics are outside the current browser-only resolver. |
| 16 Git | P1 | 02, 03 | Complete for browser-compatible Git smart HTTP. Real clone/fetch/fast-forward pull/push, authentication, conflicts and credential redaction passed controlled server tests; Chromium verified browser clone. Live GitHub auth remains unverified. |
| 17 Debugger | P2 | 11 | Partial. A real worker-hosted ES5 interpreter supports breakpoint, inspect, step/resume/exception/stop; modern syntax, TS source maps and Python debugging remain. |
| 18 Templates | P2 | 02, 15 | Partial. Twelve chooser entries are generated; local HTML/JS/Python/React/Vue flows work and remote-only templates disclose requirements. Run each remote template only against a controlled compatible compiler. |
| 19 UX/accessibility | P1 | 05, 06–14 | Partial. Bounded pointer/keyboard resizers, per-workspace panel layout, collapse and browser fullscreen now pass Chromium; Chromium/Firefox/WebKitGTK startup/responsive checks pass at six viewports. Touch workflows and assistive-technology behavior remain. |
| 20 PWA/offline | P1 | 01, 09–13 | Partial. Shell, update rollback, cache migration and cached-Python offline run are verified; test installation UI/device behavior and report uncached resource availability. |
| 21 Security/performance | P0 | 03–16, 20 | Partial. Worker/preview boundaries, pinned package URLs, consent, cache ownership, output limits, audits and graph measurements are in place; deepen dependency/runtime threat review and resource limits. |
| 22 Docs/release | P0 | 01–21 | Pending final commit, safe synchronization and push to `origin/main`; local qualification is complete. Manual workflow remains unrun and Pages deployment is excluded. |

## Execution order

1. Keep file/path, storage revision, recovery and binary invariants stable (02–04).
2. Continue module extraction for project, editor, Git, preview, terminal and app error handling (01, 06, 09, 14, 16).
3. Keep CPU work cancellable and outside the UI thread; verify cancellation and resource cleanup in real browsers (11, 12, 17, 21).
4. Maintain local module bundling and explicit package constraints; test genuine React/Vue builds and interactions, not generated source alone (09, 15, 18).
5. Improve diagnostics/navigation/settings only where there is a real implementation and regression test (06–10).
6. Preserve remote Git credential boundaries; test transport only against controlled repositories (16).
7. Re-run local unit/lint/build/security checks and Chromium/Firefox/WebKitGTK qualification after code changes. Keep native picker, Safari hardware, live executor, and screen-reader status separate (05, 19, 20).
8. Review the complete diff, workflow trigger and secrets, synchronize with `origin/main`, revalidate after synchronization, commit and push once. Never force-push or run Actions/deploy (22).

## Release controls

- No GitHub Actions, remote CI or Pages deployment during development or qualification.
- `.github/workflows/deploy-pages.yml` must remain manual-only (`workflow_dispatch`) and publish `dist/` only when the repository owner manually selects it.
- Use only temporary controlled directories/servers for tests. Do not send project source to a live executor.
- Keep remaining partial items visible in the matrix; do not convert browser/environment limitations into hidden acceptance changes.
