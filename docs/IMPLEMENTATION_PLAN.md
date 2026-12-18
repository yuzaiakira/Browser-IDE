# Browser IDE Implementation Plan

Updated 2026-12-18 for the first stable browser-only release candidate. This plan retains the original 22 tasks; current requirement-level status and evidence live in [ACCEPTANCE_CRITERIA.md](ACCEPTANCE_CRITERIA.md).

## Dependency order and disposition

| Group | Task IDs | Priority | Dependencies | Current disposition |
| --- | --- | --- | --- | --- |
| Architecture and data integrity | 01–04 | P0 | Existing VFS/storage | Controller boundaries now separate workspace, files, project IO, editor tabs, diagnostics, dialogs, event routing, and app services. Storage recovery/conflict behavior is tested. Native OS directory picker verification remains manual. |
| Verification and editor foundations | 05–08 | P0/P1 | 01–04 | 215 automated tests plus smoke, lint, production build, Chromium feature coverage, Firefox/WebKitGTK production checks, and local template execution pass. Navigation, syntax diagnostics, supported semantic checking, editor history, and formatter are integrated. |
| Preview, settings, runtimes, and terminal | 09–14 | P0/P1 | 02, 05–08 | Multi-page sandboxed preview, settings/layout transfer, isolated JS/TS/Python workers, controlled remote adapter, and persistent virtual terminal sessions pass local fixtures and browser checks. |
| Packages, Git, debugger, templates | 15–18 | P0/P1/P2 | 09–14 | Browser ESM lock/cache and React/Vue builds, real controlled smart-HTTP Git transport, modern JS/TS debugger subset, and local compile/run templates pass. Documented Node/native-extension limitations remain. |
| UX, PWA, security/performance | 19–21 | P1/P0 | 05–20 | Touch-pointer mobile workflow, axe checks, service-worker migration, offline TypeScript diagnostics/execution, offline cached Python package, and lazy runtime loading pass. Physical device/screen-reader installation checks remain; shell/editor graph remains above the supplied baseline. |
| Documentation and release | 22 | P0 | 01–21 | Documentation, matrix, local build/test/browser/security checks, and manual-only workflow inspection are updated. The final commit/push and matching remote SHA close this task. |

## Remaining release work

1. Complete local review of the full diff, secrets, generated files, dependency graph, and manual-only deployment workflow.
2. Keep the four partial matrix rows explicit: native filesystem manual acceptance (04), physical accessibility review (19), real installation prompt (20), and remaining transfer-size/platform-memory limitations (21).
3. Commit the completed release work, fetch and inspect `origin/main`, synchronize without force, push once after validation, and verify identical local/remote SHA and a clean tree (22).

## Validation order

1. `npm ci`; `npm test`; `npm run lint`; `npm audit`; `npm audit --omit=dev`.
2. `npm run build`; inspect warnings and the raw/gzip shell, editor-ready, and deferred graphs.
3. `npm run test:templates`, `node scripts/framework-preview-smoke.mjs`, and `node scripts/debugger-smoke.mjs` using temporary workspaces/local fixtures.
4. Run production Chromium, Firefox, and WebKitGTK checks under `/Browser-IDE/`; do not describe WebKitGTK as Safari.
5. Review the acceptance matrix, Git diff, secrets, and workflow trigger. Do not run workflows, remote CI, or deployment.

## Release controls

- `.github/workflows/deploy-pages.yml` keeps the sole trigger `workflow_dispatch` and publishes `dist/` if the repository owner manually chooses deployment.
- Use only temporary controlled directories and local HTTP/Git fixtures. Do not send project source or credentials to an external provider without explicit consent.
- Never force-push. Preserve unrelated work and verify the fetched `origin/main` before pushing.
