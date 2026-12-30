import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";
import { pwa } from "./tools/pwa-plugin";

// Relative base so the build works both locally and under the GitHub Pages
// project path (https://<user>.github.io/StudioCraft/).
export default defineConfig({
  base: "./",
  // Generated part files and kits live in the repo-root public/ (ADR 0002).
  publicDir: resolve(import.meta.dirname, "../../public"),
  plugins: [react(), pwa()],
  worker: { format: "es" },
  // Pre-bundle the conversion worker's dependencies at startup; discovered
  // later, they make the dev server reload the page mid-conversion.
  optimizeDeps: {
    entries: ["index.html", "admin.html", "src/admin/convertWorker.ts"],
    include: ["occt-import-js", "@gltf-transform/core", "@gltf-transform/extensions", "@gltf-transform/functions", "meshoptimizer"],
  },
  build: {
    target: "es2023",
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, "index.html"),
        admin: resolve(import.meta.dirname, "admin.html"),
      },
    },
  },
  test: {
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
  },
});
