import { typeScriptWorkerController } from "../editor/typescript-analysis.js";

export async function transpileTypeScript(code, path, { isActive = () => true, onLoading = () => {} } = {}) {
  onLoading();
  if (!isActive()) return null;
  const output = await typeScriptWorkerController.transpile(code, path);
  return isActive() ? output : null;
}
