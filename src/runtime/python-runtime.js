export const PYODIDE_VERSION = "0.26.2";
let pyodidePromise;
let pythonExecutionQueue = Promise.resolve();

export function loadPyodideRuntime(onLoading = () => {}) {
  if (!pyodidePromise) {
    onLoading();
    pyodidePromise = import(`https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/pyodide.mjs`)
      .then(({ loadPyodide }) => loadPyodide({ indexURL: `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/` }));
    pyodidePromise.catch(() => { pyodidePromise = null; });
  }
  return pyodidePromise;
}

export async function runPythonLocally(code, { getStdin, isActive, onOutput, onLoading, loadRuntime = loadPyodideRuntime }) {
  const pyodide = await loadRuntime(onLoading);
  const previous = pythonExecutionQueue;
  let release;
  pythonExecutionQueue = new Promise((resolve) => { release = resolve; });
  await previous.catch(() => {});
  try {
    if (!isActive()) return;
    const inputLines = getStdin().split("\n");
    let inputIndex = 0;
    pyodide.setStdin({ stdin: () => inputLines[inputIndex++] ?? "" });
    pyodide.setStdout({ batched: (text) => isActive() && onOutput(text, "output") });
    pyodide.setStderr({ batched: (text) => isActive() && onOutput(text, "error") });
    const result = await pyodide.runPythonAsync(code);
    if (isActive() && result !== undefined && result !== null) onOutput(String(result), "output");
  } finally {
    release();
  }
}
