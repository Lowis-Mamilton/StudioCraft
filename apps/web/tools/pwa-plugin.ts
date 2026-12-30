// Writes the service worker into the build (ADR 0016): src/pwa/sw.js with the
// list of files it looks after, each with the hash and size of its content.

import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import type { Plugin } from "vite";

/** Needed to open the app and use everything in it, except the parts. Not the parts admin and its STEP converter. */
export const inShell = (path: string) =>
  (/^assets\//.test(path) && !/^assets\/(admin-|convertWorker-|occt-)/.test(path)) ||
  (/^(brand|examples|kits|io)\/.*\.(png|scft|json)$/.test(path) && path !== "brand/app-icon-maskable-512.png") ||
  ["index.html", "manifest.webmanifest", "parts/index.json"].includes(path);

/** Saved when used: the parts' meshes and connectors. */
export const onUse = (path: string) => /^parts\/.*\.(glb|json)$/.test(path);

export function pwa(): Plugin {
  let out = "";
  return {
    name: "studiocraft-pwa",
    apply: "build",
    configResolved(config) {
      out = resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const files: Record<string, [string, number]> = {};
      for (const entry of readdirSync(out, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const full = join(entry.parentPath, entry.name);
        const path = relative(out, full).replaceAll("\\", "/");
        if (!inShell(path) && !onUse(path)) continue;
        const data = readFileSync(full);
        files[path] = [createHash("sha256").update(data).digest("hex").slice(0, 16), data.length];
      }
      const sorted = Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1)));
      const shell = Object.keys(sorted).filter(inShell);
      const code = readFileSync(resolve(import.meta.dirname, "../src/pwa/sw.js"), "utf8");
      writeFileSync(join(out, "sw.js"), `const FILES = ${JSON.stringify(sorted)};\nconst SHELL = ${JSON.stringify(shell)};\n${code}`);
    },
  };
}
