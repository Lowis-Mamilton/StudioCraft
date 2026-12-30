// Turns a Studio parts palette (the MATRIX-Studio2.0-parts "Folder" files)
// into a StudioCraft kit in public/kits/index.json (ADR 0011). Palettes list
// which parts a set has but not how many, so quantities start unknown (null);
// MATRIX staff fill them in by hand and re-running keeps them.
//
//   pnpm kits:import <palette file> --id missiongo --name "MATRIX MissionGo Set" --product MA321

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { KitFile } from "../src/library/kits";

/** The repository root, where public/ lives. */
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const file = args.find((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--"));
const id = opt("id");
const name = opt("name");
if (!file || !id || !name) {
  console.error('usage: pnpm kits:import <palette file> --id <id> --name "<kit name>" [--product <store code>]');
  process.exit(1);
}

const index = JSON.parse(readFileSync(resolve(root, "public/parts/index.json"), "utf8")) as { parts: { id: string }[] };
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
const byNorm = new Map(index.parts.map((p) => [norm(p.id), p.id]));
/** Studio part names whose STEP file is called differently (one STEP may hold several Studio parts). */
const ALIASES: Record<string, string> = {
  "METT-MG001": "MTT-MG001",
  "TT-TIRE_B-Rim": "TT-TIRE_B",
  "TT-TIRE_B-Tyre": "TT-TIRE_B",
};

// Entries: "0 MX<code>.dat", "1 <name>", "2 <colour>".
const lines = readFileSync(file, "utf8").split(/\r?\n/);
const entries: { code: string; label: string }[] = [];
for (let i = 0; i < lines.length; i++) {
  const m = /^0 MX(.+)\.dat$/i.exec(lines[i]!.trim());
  if (m) entries.push({ code: m[1]!, label: (lines[i + 1] ?? "").replace(/^1 /, "").trim() });
}

const out = resolve(root, "public/kits/index.json");
const kits: KitFile = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : { kits: [] };
const previous = kits.kits.find((k) => k.id === id);
const qtyOf = new Map((previous?.parts ?? []).map((p) => [p.part, p.qty]));
const parts: KitFile["kits"][number]["parts"] = [];
const missing: string[] = [];
for (const e of entries) {
  const part = byNorm.get(norm(ALIASES[e.code] ?? e.code));
  if (part && parts.some((p) => p.part === part)) continue;
  if (part) parts.push({ part, qty: qtyOf.get(part) ?? null });
  else missing.push(`${e.code} ${e.label}`);
}
const kit = { id, name, product: opt("product") ?? previous?.product ?? null, source: `Studio palette "${file.split(/[\\/]/).pop()}"`, parts, missing };
kits.kits = [...kits.kits.filter((k) => k.id !== id), kit].sort((a, b) => a.name.localeCompare(b.name));
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(kits, null, 2) + "\n");
console.log(`${name}: ${parts.length} parts${missing.length ? `, not in the parts library: ${missing.join("; ")}` : ""}`);
