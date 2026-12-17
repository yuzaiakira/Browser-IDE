import { fileName, validateWorkspacePath } from "../shared/paths.js";
import { isBinaryContent } from "../shared/files.js";

function tokenize(command) {
  const tokens = [];
  const pattern = /"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|(\S+)/g;
  for (const match of String(command).matchAll(pattern)) tokens.push((match[1] ?? match[2] ?? match[3]).replace(/\\([\\"'])/g, "$1"));
  return tokens;
}

function resolvePath(cwd, raw = "") {
  const value = String(raw);
  const parts = value.startsWith("/") || value === "~" ? [] : cwd ? cwd.split("/") : [];
  for (const part of value.replace(/^\//, "").split("/")) {
    if (!part || part === "." || part === "~") continue;
    if (part === "..") { parts.pop(); continue; }
    if (part.includes("\\") || part.includes("\0")) throw new Error("Invalid workspace path.");
    parts.push(part);
  }
  const joined = parts.join("/");
  return joined ? validateWorkspacePath(joined) : "";
}

function childNames(entries, folder) {
  const prefix = folder ? `${folder}/` : "";
  const names = new Map();
  for (const entry of entries) {
    if (!entry.path.startsWith(prefix) || entry.path === folder) continue;
    const tail = entry.path.slice(prefix.length);
    if (!tail || tail.includes("/")) continue;
    names.set(tail, entry.kind);
  }
  return [...names].sort(([firstName, firstKind], [secondName, secondKind]) =>
    Number(secondKind === "folder") - Number(firstKind === "folder") || firstName.localeCompare(secondName));
}

export class VirtualShell {
  constructor(cwd = "") { this.cwd = cwd ? resolvePath("", cwd) : ""; }

  execute(command, fileSystem, { confirmDelete = () => true } = {}) {
    const [name, ...args] = tokenize(command);
    if (!name) return { output: [], cwd: this.cwd };
    try {
      switch (name) {
        case "pwd": return { output: [line(`/${this.cwd}`)], cwd: this.cwd };
        case "ls": {
          const target = resolvePath(this.cwd, args[0] || ".");
          const entry = target ? fileSystem.get(target) : null;
          if (target && (!entry || entry.kind !== "folder")) throw new Error(`Not a directory: ${target}`);
          const names = childNames(fileSystem.entries, target).map(([child, kind]) => `${child}${kind === "folder" ? "/" : ""}`);
          return { output: names.length ? [line(names.join("  "))] : [], cwd: this.cwd };
        }
        case "cd": {
          if (args.length > 1) throw new Error("Usage: cd [directory]");
          const target = resolvePath(this.cwd, args[0] || "/");
          const entry = target ? fileSystem.get(target) : null;
          if (target && (!entry || entry.kind !== "folder")) throw new Error(`Not a directory: ${target}`);
          this.cwd = target;
          return { output: [], cwd: this.cwd };
        }
        case "cat": {
          requireCount(name, args, 1);
          const target = resolvePath(this.cwd, args[0]);
          const entry = fileSystem.get(target);
          if (!entry || entry.kind !== "file") throw new Error(`Not a file: ${target}`);
          const content = isBinaryContent(entry.content) ? `[binary file · ${entry.content.byteLength} bytes]` : String(entry.content);
          return { output: [line(content)], cwd: this.cwd };
        }
        case "mkdir": {
          requireCount(name, args, 1);
          const target = resolvePath(this.cwd, args[0]);
          fileSystem.createFolder(target);
          return { output: [line(`created directory ${target}`)], cwd: this.cwd, changed: true };
        }
        case "touch": {
          requireCount(name, args, 1);
          const target = resolvePath(this.cwd, args[0]);
          const existing = fileSystem.get(target);
          if (existing?.kind === "folder") throw new Error(`Is a directory: ${target}`);
          if (!existing) fileSystem.createFile(target, "");
          return { output: [line(existing ? `exists ${target}` : `created ${target}`)], cwd: this.cwd, changed: !existing };
        }
        case "cp":
        case "mv": {
          requireCount(name, args, 2);
          const source = resolvePath(this.cwd, args[0]);
          const destination = resolvePath(this.cwd, args[1]);
          const entry = fileSystem.get(source);
          if (!entry) throw new Error(`Path does not exist: ${source}`);
          const targetEntry = destination ? fileSystem.get(destination) : null;
          const target = targetEntry?.kind === "folder" ? `${destination}/${fileName(source)}` : destination;
          if (name === "cp") fileSystem.copy(source, target);
          else fileSystem.move(source, target);
          return { output: [line(`${name === "cp" ? "copied" : "moved"} ${source} → ${target}`)], cwd: this.cwd, changed: true };
        }
        case "rm": {
          requireCount(name, args, 1);
          const target = resolvePath(this.cwd, args[0]);
          if (!fileSystem.has(target)) throw new Error(`Path does not exist: ${target}`);
          if (!confirmDelete(target)) return { output: [line(`cancelled removal of ${target}`, "info")], cwd: this.cwd };
          fileSystem.delete(target);
          return { output: [line(`removed ${target}`)], cwd: this.cwd, changed: true };
        }
        case "clear": return { output: [], cwd: this.cwd, clear: true };
        case "run": {
          requireCount(name, args, 1);
          const target = resolvePath(this.cwd, args[0]);
          const entry = fileSystem.get(target);
          if (!entry || entry.kind !== "file") throw new Error(`Not a file: ${target}`);
          return { output: [], cwd: this.cwd, runPath: target };
        }
        default: throw new Error(`Unknown command: ${name}. Use pwd, ls, cd, cat, mkdir, touch, cp, mv, rm, clear, or run.`);
      }
    } catch (error) {
      return { output: [line(error.message || String(error), "error")], cwd: this.cwd };
    }
  }
}

function requireCount(command, args, count) {
  if (args.length !== count) throw new Error(`Usage: ${command} ${count === 1 ? "<path>" : "<source> <destination>"}`);
}

function line(text, type = "output") { return { text: String(text), type }; }
