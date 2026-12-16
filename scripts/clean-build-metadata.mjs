import { rm } from "node:fs/promises";
import { join } from "node:path";

const root = new URL("../dist/", import.meta.url);
await rm(join(decodeURIComponent(root.pathname), ".vite"), { recursive: true, force: true });
