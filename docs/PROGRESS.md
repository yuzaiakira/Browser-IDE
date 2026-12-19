# Browser IDE Progress

Updated 2026-12-19. This focused verification starts from `main` at `de2291a0916071dec2976b906a1bae2ffbc2fa3a`; the 22-task matrix in [ACCEPTANCE_CRITERIA.md](ACCEPTANCE_CRITERIA.md) remains authoritative. Current disposition: 18 COMPLETE and 4 PARTIALLY IMPLEMENTED. The remaining automated security/performance checks were run locally; the native OS picker, physical 200% zoom/screen-reader review, and actual PWA install still need hands-on verification. No workflow, remote CI, or deployment has been run.

## Work completed in this pass

- Finished extracting project/session recovery and virtual file explorer responsibilities into `src/workspace/workspace-session-controller.js` and `src/workspace/file-explorer-controller.js`; project UI and archive/folder IO remain in dedicated controllers. Editor tabs, Git UI, dialogs, event routing, and preview/runtime/terminal controllers are also module-owned. `src/main.js` is now the composition root plus app-specific view wiring, at 1,048 lines (about 2,225 before the earlier extraction).
- Extracted syntax/semantic diagnostics, stale-result protection, editor markers, Problems rendering, and navigation to `src/editor/diagnostics-controller.js`. An edit now clears stale syntax and semantic markers immediately; worker responses apply only to the project/file revision they analyzed. Tests cover old diagnostics, cross-file stale results, and project switching.
- Improved local syntax diagnostics. Babel/TypeScript/PostCSS handle JS/TS/JSX/TSX, JSON, and CSS. Deferred Lezer parsers add HTML, Python, Java, C/C++, Go, and Rust syntax diagnostics. TypeScript's worker language service provides semantic checking for TS and checked JavaScript. Chromium verifies offline Python syntax diagnostics after caching.
- Deferred Git, search, debugger, remote-runtime, Python-package UI, and runtime orchestration controllers until their views/actions are used. Dynamic entrypoints for templates, preview building, formatters, TypeScript, esbuild, Pyodide and associated resources remain demand-loaded. Chromium checks the startup resource graph and then exercises each deferred workflow.
- Capped JavaScript runtime output for error and non-error console levels, bounded application console and Problems history to 400/200 rows with per-message truncation, and capped remote runtime/catalog response bodies during streaming before full allocation. Browser and unit regressions exercise these limits.
- Kept existing project settings, layout import/export, remote Git/remote execution fixtures, Python worker/package restoration, debugger source mapping, multi-page preview, terminal sessions, and PWA update/offline behavior. No feature uses a live external provider during qualification.

## Local verification

| Check | Result |
| --- | --- |
| `npm ci` | Pass; 197 packages installed, zero install-time advisories. |
| `npm test` | Pass: 218 unit/integration tests and smoke checks. |
| `npm run lint` | Pass. |
| `npm run build` | Pass under relative paths for `/Browser-IDE/`; no Vite build warnings. |
| `npm audit` | Pass; zero known vulnerabilities. |
| `npm audit --omit=dev` | Pass; zero known vulnerabilities. |
| `node scripts/browser-qualification.mjs` | Chromium production pass at `/Browser-IDE/`; six viewports and broad workflow checks; no browser errors. Includes actual two-tab conflict/recovery, mobile touch journey, axe checks, JavaScript error-output flood bounds, sessions/stdin, Python install/worker reset, Git, debugger, settings, preview, offline TypeScript and Python package/syntax diagnostics. |
| `node scripts/framework-preview-smoke.mjs` | Chromium pass: TypeScript navigation, React and Vue interaction, package lock/cache/offline reuse, Node builtin rejection, and browser Git clone against local smart HTTP. |
| `node scripts/debugger-smoke.mjs` | Chromium pass: actual breakpoint, variable inspection, stepping, and resume. Full browser suite additionally checks pause, exceptions, step-in/out, and stop. |
| `node scripts/firefox-qualification.mjs` | Firefox production pass: startup, template, local Git, and six viewport sizes. Headless shutdown emits channel/GFX noise after the PASS result. |
| `python3 scripts/webkit-qualification.py` | WebKitGTK 2.54 production pass: startup/editor/tree and six viewport sizes; no browser errors. Binding deprecation warnings are emitted. This is not Safari. |
| `npm run test:templates` | Pass: temporary local C/C++/Java/Go/Rust template compile and execution with installed toolchains. |

The Chromium suite also tests filesystem adapters and fixture permission/cancel cases. It does not open the native operating-system folder picker. No live execution service, GitHub authentication, GitHub Actions, or Pages deployment was used.

## Production build measurements

The `scripts/measure-build.mjs` report separates the initial asset graph from optional assets. Gzip values are calculated for build artifacts and are not an observation of the remote Pages server's HTTP compression.

| Graph | Supplied baseline | Current build | Change from baseline |
| --- | ---: | ---: | ---: |
| Static shell | 199,817 B / 57,296 gzip B | 236,564 B / 66,168 gzip B | +36,747 B / +8,872 gzip B |
| First editor-ready graph | 592,784 B / 183,116 gzip B | 630,631 B / 192,916 gzip B | +37,847 B / +9,800 gzip B |
| Deferred assets | 35,380,682 B / 11,845,031 gzip B | 37,341,488 B / 12,158,417 gzip B | +1,960,806 B / +313,386 gzip B |
| TypeScript analysis/transpilation worker | 3,479,653 B / 972,409 gzip B | 3,501,290 B / 977,421 gzip B | +21,637 B / +5,012 gzip B |

Current deferred assets include the 13,978,850 B esbuild WASM, 10,087,885 B Pyodide WASM, 3,501,290 B TypeScript worker, and 1,854,456 B TypeScript standard-library declarations. Python, TypeScript compiler/declarations, esbuild, and optional feature controllers are not fetched during initial startup. Relative to the pre-optimization build measured in the previous pass, lazy feature loading cut about 39.9 KB raw / 12.2 KB gzip from the shell and editor-ready graphs. The output-safety changes add about 0.8 KB raw / 0.27 KB gzip to the shell; the result remains above baseline. Vite reports no build warnings and `npm dedupe --dry-run` reports no changes.

## Manual and platform limits

- Native OS directory picker, real host folder permissions, and partial host-write failure require a headed browser/manual temporary-directory check.
- Real screen-reader use, physical touch hardware, 200% zoom, and native PWA installation were not performed.
- No live external execution provider or authenticated GitHub remote was contacted.
- Worker memory is not precisely enforceable by the browser platform. WebKitGTK is not Safari.
- GitHub Actions and Pages deployment were not executed. `.github/workflows/deploy-pages.yml` was inspected and retains only `workflow_dispatch` and `dist/` publication.

## Release status

Final local qualification passed, and this progress record is versioned with the release closeout. The final local/remote SHA and clean-tree result are recorded in the delivery report. No workflow, remote CI, or deployment was run.
