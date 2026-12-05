# Browser IDE

Browser IDE is a local-first, static coding workspace for GitHub Pages. It gives a project a familiar editor layout while keeping the source files in the browser instead of requiring a backend server.

## What is included

- CodeMirror editor with language-aware highlighting for JavaScript, TypeScript, Python, HTML, CSS, JSON, Markdown, Java, C/C++, Rust and Go.
- Persistent projects using IndexedDB, with a local-storage fallback.
- Multi-project manager for opening, renaming, switching and deleting saved browser workspaces.
- Project explorer with nested folders, tabs, rename, delete, new file and new folder actions.
- Workspace-wide search with case/whole-word filters, line navigation and replace-all.
- Command Palette (`Ctrl/⌘+P`) plus keyboard shortcuts for saving, searching, running and exporting.
- Session change view for new, modified and deleted files with an explicit clean snapshot action.
- Open a local folder with the File System Access API, with a directory-input fallback.
- Save back to a local folder where the browser supports it.
- Import and export complete projects as ZIP archives.
- ZIP and folder imports reject unsafe traversal paths and enforce file/count limits.
- Isolated HTML/CSS/JavaScript preview.
- JavaScript and TypeScript execution in a sandboxed iframe; TypeScript is transpiled in the browser.
- Python execution through Pyodide/WebAssembly, loaded only when Python is run.
- A configurable execution bridge for C, C++, Java, Go, Rust, Ruby and shell-like languages.
- Terminal-style output with optional `stdin`, exit codes, elapsed time and a stop action.
- Runtime language/version controls and an `AbortController`-backed cancel path for remote runs.
- A GitHub Pages deployment workflow with no build server required.
- Installable PWA shell with service-worker caching for repeat visits and offline startup after the first load.

## Run locally

The app is intentionally static. Serve the repository over HTTP so browser modules and IndexedDB work as expected:

```bash
python3 -m http.server 4173
```

Then open <http://localhost:4173>.

## GitHub Pages

The workflow in `.github/workflows/deploy-pages.yml` publishes the repository on every push to `main`. In the repository settings, set **Pages → Build and deployment → Source** to **GitHub Actions** once.

## Execution notes

JavaScript runs inside an isolated iframe and Python runs locally through Pyodide. C, C++, Java, Go, Rust, Ruby and shell files use the endpoint configured in the **Runtime** panel. The terminal sends the text from the `stdin` box before the process starts and displays stdout, stderr, compiler output, exit code and duration. Remote runs can be stopped through `AbortController` when the endpoint supports request cancellation.

The default endpoint is the public Piston-compatible service at `https://emkc.org/api/v2/piston/execute`; it may be unavailable, rate-limited, or blocked by a browser policy. Replace it with an executor you control when using the project seriously. Remote responses are validated, compiler/runtime diagnostics are shown, and request cancellation uses `AbortController`. Python code that is already running in WebAssembly cannot always be interrupted immediately; the UI suppresses stale output and reports the stop request.

Never send secrets or untrusted private source code to a remote execution endpoint.

## Project structure

```text
.
├── index.html
├── styles.css
├── src/main.js
├── manifest.webmanifest
├── sw.js
├── icon.svg
├── tests/smoke.mjs
└── .github/workflows/deploy-pages.yml
```

The project has no application backend and does not upload local files unless the user explicitly runs a language through the configured remote bridge. Saved projects remain in the browser's IndexedDB store, and the **Workspace** menu in the explorer switches between them.

## Completion status

| Phase | Scope | Status |
| --- | --- | --- |
| 0 | Editor shell, persistence, file tree, preview, runtime bridge | Complete |
| 1 | Multi-project manager, workspace search, replace, change tracking and Command Palette | Complete |
| 2 | Safe folder/ZIP import, empty-folder export, import limits and remote diagnostics | Complete |
| 3 | TypeScript execution, local asset resolution in Preview and release cache invalidation | Complete |
| 4 | Smoke checks, syntax checks, GitHub Pages deployment and live browser qualification | Complete |

The release qualification checks `npm test`, JavaScript syntax for the app and service worker, a successful Pages workflow, and live interaction with Search, Command Palette, Workspace Changes and the isolated Preview. C, C++, Java, Go, Rust, Ruby and Bash intentionally remain remote-bridge runtimes because GitHub Pages cannot provide a local compiler process; the endpoint is configurable and the limitation is surfaced in the Runtime panel.

## License

MIT. See [LICENSE](LICENSE).
