const SOURCE_FILE = /\.[cm]?[jt]sx?$/i;

export function snapshotDiagnosticRevisions(entries, projectId, revisions) {
  return Object.fromEntries((entries || [])
    .filter((entry) => entry?.kind === "file" && typeof entry.content === "string" && SOURCE_FILE.test(entry.path || ""))
    .map((entry) => [entry.path, revisions.get(`${projectId}\u0000${entry.path}`) || 0]));
}

export function isDiagnosticRevisionCurrent(context, path, currentRevision) {
  return !context?.sourceRevisions || context.sourceRevisions[path] === currentRevision;
}
