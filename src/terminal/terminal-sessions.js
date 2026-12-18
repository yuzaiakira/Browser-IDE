import { validateWorkspacePath } from "../shared/paths.js";

const DEFAULT_MAX_SESSIONS = 8;
const DEFAULT_MAX_LOG_ENTRIES = 300;
const DEFAULT_MAX_COMMANDS = 100;
const MAX_LINE_LENGTH = 4096;

function safeText(value, limit = MAX_LINE_LENGTH) {
  return String(value ?? "").slice(0, limit);
}

function safeCwd(value) {
  if (!value) return "";
  try { return validateWorkspacePath(String(value)); }
  catch { return ""; }
}

function makeSession({ id, name, cwd = "", commandHistory = [], log = [] }, limits) {
  const commands = Array.isArray(commandHistory)
    ? commandHistory.filter((item) => typeof item === "string").slice(-limits.maxCommands).map((item) => safeText(item, 1000))
    : [];
  const entries = Array.isArray(log)
    ? log.filter((item) => item && typeof item === "object" && ["command", "output", "error", "info", "success"].includes(item.type))
      .slice(-limits.maxLogEntries)
      .map((item) => ({ text: safeText(item.text), type: item.type, timestamp: Number.isFinite(item.timestamp) ? item.timestamp : 0 }))
    : [];
  return {
    id: safeText(id, 80),
    name: safeText(name, 80) || "Terminal",
    cwd: safeCwd(cwd),
    commandHistory: commands,
    log: entries,
    historyIndex: commands.length
  };
}

function legacySession(initial, legacyCwd, idFactory) {
  const oldCwd = initial && typeof initial === "object" ? initial.terminalCwd : legacyCwd;
  return { id: idFactory(), name: "Terminal 1", cwd: oldCwd || "", commandHistory: [], log: [] };
}

/** Bounded, serializable per-workspace virtual terminal state with legacy migration. */
export function createTerminalSessionStore({
  initial,
  legacyCwd = "",
  idFactory = () => `terminal-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
  now = () => Date.now(),
  maxSessions = DEFAULT_MAX_SESSIONS,
  maxLogEntries = DEFAULT_MAX_LOG_ENTRIES,
  maxCommands = DEFAULT_MAX_COMMANDS
} = {}) {
  const limits = {
    maxSessions: Math.max(1, Math.floor(maxSessions)),
    maxLogEntries: Math.max(1, Math.floor(maxLogEntries)),
    maxCommands: Math.max(1, Math.floor(maxCommands))
  };
  const recoveredCorruptState = Boolean(initial && typeof initial === "object" && initial.version === 1 && !Array.isArray(initial.sessions));
  const validInitial = initial?.version === 1 && Array.isArray(initial.sessions);
  const sourceSessions = validInitial ? initial.sessions : [legacySession(initial, legacyCwd, idFactory)];
  const ids = new Set();
  const sessions = sourceSessions.slice(-limits.maxSessions).map((item) => {
    let session = makeSession(item || {}, limits);
    if (!session.id || ids.has(session.id)) session = { ...session, id: idFactory() };
    ids.add(session.id);
    return session;
  });
  if (!sessions.length) sessions.push(makeSession(legacySession(null, legacyCwd, idFactory), limits));
  let activeId = sessions.some((session) => session.id === initial?.activeId) ? initial.activeId : sessions[0].id;

  function getSession(id = activeId) { return sessions.find((session) => session.id === id) || null; }
  function pushLog(session, item) {
    session.log.push({ text: safeText(item?.text), type: ["command", "output", "error", "info", "success"].includes(item?.type) ? item.type : "output", timestamp: Number.isFinite(item?.timestamp) ? item.timestamp : now() });
    if (session.log.length > limits.maxLogEntries) session.log.splice(0, session.log.length - limits.maxLogEntries);
  }

  return {
    recoveredCorruptState,
    get activeId() { return activeId; },
    get sessions() { return sessions.map((session) => ({ ...session, commandHistory: [...session.commandHistory], log: session.log.map((item) => ({ ...item })) })); },
    getSession,
    active() { return getSession(); },
    select(id) { if (!getSession(id)) return false; activeId = id; return true; },
    create() {
      if (sessions.length >= limits.maxSessions) return null;
      const session = makeSession({ id: idFactory(), name: `Terminal ${sessions.length + 1}` }, limits);
      sessions.push(session);
      activeId = session.id;
      return session;
    },
    close(id = activeId) {
      const index = sessions.findIndex((session) => session.id === id);
      if (index < 0) return false;
      if (sessions.length === 1) {
        const replacement = makeSession({ id: idFactory(), name: "Terminal 1" }, limits);
        sessions.splice(0, 1, replacement);
        activeId = replacement.id;
        return true;
      }
      sessions.splice(index, 1);
      if (activeId === id) activeId = sessions[Math.min(index, sessions.length - 1)].id;
      return true;
    },
    setCwd(cwd, id = activeId) { const session = getSession(id); if (!session) return false; session.cwd = safeCwd(cwd); return true; },
    addCommand(command, id = activeId) {
      const session = getSession(id);
      if (!session) return false;
      const value = safeText(command, 1000);
      if (!value.trim()) return false;
      session.commandHistory.push(value);
      if (session.commandHistory.length > limits.maxCommands) session.commandHistory.splice(0, session.commandHistory.length - limits.maxCommands);
      session.historyIndex = session.commandHistory.length;
      pushLog(session, { text: `/${session.cwd} $ ${value}`, type: "command" });
      return true;
    },
    append(item, id = activeId) { const session = getSession(id); if (!session) return false; pushLog(session, item); return true; },
    appendMany(items, id = activeId) { for (const item of items || []) this.append(item, id); },
    clear(id = activeId) { const session = getSession(id); if (!session) return false; session.log = []; return true; },
    historyMove(direction, id = activeId) {
      const session = getSession(id);
      if (!session || ![-1, 1].includes(direction)) return "";
      session.historyIndex = Math.max(0, Math.min(session.commandHistory.length, session.historyIndex + direction));
      return session.commandHistory[session.historyIndex] || "";
    },
    snapshot() {
      return { version: 1, activeId, sessions: sessions.map(({ id, name, cwd, commandHistory, log }) => ({
        id, name, cwd, commandHistory: [...commandHistory], log: log.map((item) => ({ ...item }))
      })) };
    }
  };
}

export function formatTerminalTranscript(session) {
  if (!session) return "";
  return session.log.map((item) => item.type === "command" ? `$ ${item.text.replace(/^\/[^$]*\$ /, "")}` : item.text).join("\n");
}
