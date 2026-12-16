# Browser IDE

Browser IDE is a local-first coding workspace for static hosting. Projects are stored in the browser by default. Local editing does not require a backend, account, authentication, or paid service.

## What works

- CodeMirror editing with language modes for JavaScript, TypeScript, Python, HTML, CSS, JSON, Markdown, Java, C/C++, Rust, and Go; multi-file tabs, undo/redo while an editor is open, and JSON formatting.
- A multi-project manager stores browser-local projects in IndexedDB with a localStorage fallback and small recovery snapshots. Stale writes are detected; the UI can save the current tab's work as a separate project.
- A nested virtual filesystem with create, rename, move, copy, cut/paste, duplicate, delete, drag/drop, and ZIP export. Text and binary file contents are retained.
- Workspace search and replace, command palette, project switching, a session change list, and keyboard shortcuts.
- ZIP and folder import, plus folder synchronization through the File System Access API where available. Imports enforce entry and byte limits and reject unsafe paths. The directory-input fallback cannot retain empty folders; native folder synchronization asks before deleting extra files and uses rollback snapshots for failures.
- Sandboxed HTML preview with local styles, scripts, images, fonts, SVGs, and CSS assets inlined when supported. JavaScript runs in a sandboxed iframe with an 8-second stop timeout. TypeScript is transpiled by a lazily loaded local compiler chunk.
- Python through Pyodide/WebAssembly, loaded from jsDelivr on first use and cached for later offline use.
- Optional remote execution for C, C++, Java, Go, Rust, Ruby, PHP, and Bash through the configured HTTP executor. Before sending source files and stdin, the app asks for explicit confirmation and shows the destination. Canceling sends nothing.
- Browser-local Git repositories with status, stage/unstage, diffs, discard, commit history, and local branches. Git data stays in browser storage; remote clone, push, pull, and authentication are not implemented.
- Vanilla, React, and Vue starter projects. React and Vue resolve pinned browser ESM dependencies from esm.sh; their first preview needs network access. There is no general `npm install` workflow or local bundler for arbitrary project packages. JSX/TSX preview is not supported.
- A Vite static build, repository-subpath URLs, a GitHub Pages manual deployment workflow, and a service worker for repeat offline startup.

## Security and limits

Workspace files remain in browser storage unless the user downloads or synchronizes them locally, runs code through the optional remote executor after confirmation, or project code itself makes a network request. The preview has no same-origin access to the IDE DOM or storage, but browser sandboxing does not prevent preview code from making network requests.

The preview does not bundle local JavaScript module imports or arbitrary npm packages. `package.json` dependencies are mapped to pinned esm.sh ESM URLs; package compatibility depends on esm.sh and the package's browser support. React and Vue templates use plain JavaScript, not JSX/TSX. There is no interactive shell/PTY or debugger. Remote provider availability has not been tested against the live service. The default endpoint is `https://emkc.org/api/v2/piston/execute`; its availability, version list, and browser CORS behavior may change.

The File System Access API adapter has browser integration coverage using an in-memory directory-handle fixture, plus unit tests for import/export and failure rollback. The operating-system folder chooser has not been manually driven in this qualification. Safari on an Apple device has not been tested; WebKitGTK was tested separately.

## Development

Requires Node.js 20.19+ or 22.12+.

```sh
npm ci
npm run dev
```

Run the unit/smoke suite and static build:

```sh
npm test
npm run build
npm run preview
```

`npm run build` writes the production site to `dist/` and records initial transfer sizes in the build output. Assets use relative paths, so the build works from a repository subpath. The automated browser scripts serve the build at `/Browser-IDE/`:

```sh
node scripts/browser-qualification.mjs
node scripts/firefox-qualification.mjs
python3 scripts/webkit-qualification.py  # needs system PyGObject, GTK 3, and WebKit2GTK 4.1
```

The Chromium run covers workspace runtime, file-picker adapter flows, Git basics, conflict detection, offline repeat startup, dialog focus, and all six target viewport sizes. Firefox covers startup, templates, local Git initialization, and those viewports. WebKitGTK covers startup and responsive layout; it is not Safari. Native operating-system picker interaction remains a manual check.

## Production size

The latest production build measured the static shell (HTML, entry JavaScript, and CSS) at 131,032 bytes / 38,673 gzip bytes. The first editor-ready graph, including the lazily imported CodeMirror chunk, was 454,592 bytes / 142,628 gzip bytes. Optional deferred chunks total 4,395,834 bytes / 1,289,747 gzip bytes; the TypeScript compiler accounts for 3,479,653 bytes / 972,409 gzip bytes and is loaded only for TypeScript runs. Vite still reports the compiler's large chunk; the warning is not suppressed. The direct CodeMirror state and view pins now match their transitive versions, removing duplicate copies. A clean `npm ci --no-audit` lockfile install passed; both full and production `npm audit` reported zero known vulnerabilities.

## GitHub Pages

`.github/workflows/deploy-pages.yml` is triggered by `workflow_dispatch` only and publishes `dist/`. No workflow was run and no live Pages deployment was performed during qualification. To deploy manually, select **Actions → Deploy Browser IDE → Run workflow** in the repository after ensuring Pages uses GitHub Actions as its source.

See [the audit](docs/PROJECT_AUDIT.md), [implementation plan](docs/IMPLEMENTATION_PLAN.md), [progress report](docs/PROGRESS.md), and [acceptance matrix](docs/ACCEPTANCE_CRITERIA.md) for verified scope and remaining manual checks.
