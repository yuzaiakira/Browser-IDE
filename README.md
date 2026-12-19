# Browser IDE

Browser IDE is a local-first coding workspace for static hosting. Multiple projects are stored in browser storage by default. Local editing does not require an account, backend, authentication, or paid service, and works under the GitHub Pages `/Browser-IDE/` path.

## Supported workflows

- Edit JavaScript, TypeScript, JSX/TSX, Python, HTML, CSS, JSON, Markdown, Java, C/C++, Go, and Rust with CodeMirror, per-file undo history, cursor/scroll restoration, autocomplete, and formatting. Local syntax diagnostics cover JavaScript/TypeScript, HTML, CSS, JSON, Python, Java, C/C++, Go, and Rust; semantic diagnostics use the worker-based TypeScript language service for TypeScript and checked JavaScript.
- Create and manage nested workspaces with a binary-safe virtual filesystem, project switching, conflict-safe persistence, crash recovery, search/replace, Quick Open, ZIP import/export, and recovery copies.
- Open or sync a selected host folder where the File System Access API is supported. Sync checks imported-file fingerprints, detects external edits/deletions and destination collisions, asks before overwriting, preserves unrelated files, and rolls back partial writes. The native OS picker flow still needs manual acceptance.
- Build browser-compatible multi-file JavaScript/TypeScript projects, React JSX/TSX, and Vue single-file components in a worker. `package.json` uses exact versions; `browser-ide.lock.json` records resolved modules and SHA-256 integrity. Cached modules can be reused offline. Node.js-only built-ins and unsupported package features are rejected with errors.
- Preview multi-page local sites with relative/root-relative navigation, query/hash state, history, refresh, viewport simulation, local modules/assets, and live rebuild. The preview has an opaque origin, CSP, and a validated message bridge.
- Run JavaScript/TypeScript in a terminable worker, with asynchronous execution, runtime output, limits, cancellation, and input supplied before launch or while JavaScript is waiting in `readLine()`. Run Python with Pyodide in a terminable worker, including local imports, supported Pyodide packages, compatible pure-Python `micropip` packages, saved requirements, and worker recreation after cancellation.
- Debug a practical single-file JavaScript/TypeScript subset in an isolated worker. Modern syntax is downleveled and TypeScript source locations use source maps. Breakpoints, live pause/resume, stepping, variable/call-stack inspection, exceptions, and termination are supported. Module imports, JSX, browser/Node APIs, and semantics outside the documented interpreter subset are not.
- Use a browser-only virtual shell with workspace commands and up to eight persistent sessions. Execution output is attached to the session active when a run starts; session history is bounded, searchable, switchable, copyable, and exportable. JavaScript accepts live input; other runtimes receive input before launch. This is not a host shell or PTY.
- Use local Git and remote Git smart HTTP for init, status, diff, stage/unstage, commit, history, branches, clone, fetch, fast-forward-only pull, and push. Credentials are supplied per operation and never stored in project files or plaintext persistent settings. Configure a trusted CORS proxy explicitly when needed.
- Configure editor preferences, conflict-checked keyboard shortcuts, preview viewport, and per-workspace panel layout. Versioned settings export/import validates the schema and excludes runtime endpoints and credentials.
- Install the PWA where the browser offers installation, work offline after the shell/resources are cached, inspect storage usage, clear only optional app-owned caches, and review/reload a verified app update. First installation and uncached resources require connectivity.
- Configure an optional remote executor. Runtime discovery uses a source-free GET request; execution asks before sending the selected source. Only controlled local fixtures were used for qualification.

## Package and runtime boundaries

Browser package support covers pinned browser-compatible packages served by the configured ESM resolver, a reproducible project lockfile, transitive bundle module hashes, and dependency caching. React, Vue, JSX, TSX, CSS imports, and the tested external packages work. It does not provide full npm or Node.js compatibility, lifecycle scripts, native add-ons, arbitrary Node APIs, or unrestricted registry access. Python packages must be available in the pinned Pyodide runtime or be compatible pure-Python wheels. Native Python extensions are unsupported.

Remote languages such as C, C++, Java, Go, and Rust require a user-configured compatible execution provider. Their templates were locally compiled and run with installed compilers, but Browser IDE does not bundle those native toolchains.

## Local data and security

Workspace source stays in browser storage unless the user downloads it, synchronizes it to a selected host folder, explicitly confirms remote execution, or uses Git to send it to the configured remote. Preview code cannot access the IDE origin/storage; its CSP blocks network connections. Computational JavaScript, Python, TypeScript analysis, bundling, and debugging run in workers with cancellation paths and output limits. Browser worker memory cannot be precisely capped. Third-party dependencies remain code the user chooses to trust.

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
npm run test:templates
node scripts/browser-qualification.mjs
node scripts/framework-preview-smoke.mjs
node scripts/debugger-smoke.mjs
node scripts/firefox-qualification.mjs
python3 scripts/webkit-qualification.py
npm audit
npm audit --omit=dev
```

The production browser scripts serve the build under `/Browser-IDE/`. Chromium covers storage recovery and two live tabs, runtime stop and recovery, TypeScript/debugger behavior, package/framework builds, multi-page preview, terminal sessions, settings, accessibility checks, service-worker update/offline behavior, and six viewport sizes. Firefox qualifies startup, templates, local Git, and responsive sizes. WebKitGTK qualifies startup/editor/tree and responsive sizes; it is not Safari. Native folder-picker acceptance, physical Safari, and real assistive-technology review remain manual checks.

## Current production transfer measurements

| Graph | Raw | Gzip |
| --- | ---: | ---: |
| Static shell: HTML, entry JavaScript, CSS | 236,564 B | 66,168 B |
| First editor-ready graph | 630,631 B | 192,916 B |
| Optional deferred assets | 37,341,488 B | 12,158,417 B |
| TypeScript analysis/transpilation worker | 3,501,290 B | 977,421 B |
| TypeScript standard-library declarations | 1,854,456 B | 273,978 B |
| esbuild WebAssembly | 13,978,850 B | 3,785,500 B |

Git, search, debugger, remote runtime, Python package UI, runtime orchestration, project templates, preview building, Python, TypeScript analysis, formatter, and package bundler are loaded only when their workflows need them. Chromium confirms these controllers and the large compiler/runtime assets are absent from initial startup. Large optional assets remain deferred and are cached after use. Measurements are calculated from the production asset graph and gzip equivalents; actual transfer compression depends on the hosting server. See [the acceptance matrix](docs/ACCEPTANCE_CRITERIA.md) and [audit](docs/PROJECT_AUDIT.md) for limitations and direct verification evidence.

## Proposed v1 scope exclusions (owner decision)

The following are proposed exclusions for a static browser-only IDE, not silently removed product requirements: full native Node.js compatibility and npm lifecycle scripts; a native operating-system shell/PTY; native Python extensions; and complete parity with a desktop IDE. These decisions remain subject to owner approval. Browser/platform checks that have not been performed are listed separately in the acceptance matrix.

## GitHub Pages

`.github/workflows/deploy-pages.yml` retains only `workflow_dispatch` and builds/publishes `dist/` when the repository owner manually selects it. No workflow, remote CI, or deployment is run as part of local development or qualification.

See [the project audit](docs/PROJECT_AUDIT.md), [implementation plan](docs/IMPLEMENTATION_PLAN.md), [progress record](docs/PROGRESS.md), and [acceptance matrix](docs/ACCEPTANCE_CRITERIA.md) for detailed status and remaining checks.
