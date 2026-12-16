import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  publicDir: "public",
  build: {
    target: "es2022",
    manifest: true,
    outDir: "dist",
    emptyOutDir: true
  }
});
