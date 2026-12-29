// Converts every catalog STEP file the way the admin page does (OpenCascade
// mesh + Rust connector analysis) without writing parts, and reports failures,
// sizes, and whether each mesh lines up with the B-rep the connectors come from.
//
// Runs several worker threads, largest files first, and caches results by STEP
// hash, MESH_VERSION and core fingerprint: a re-run only redoes what changed.
//
//   pnpm parts:check -- --catalog ../../../MATRIX-BOM-GENERATOR [--jobs 4] [--no-cache] [--only 01-00]

import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Worker } from "node:worker_threads";
import { type CatalogMapping, mapCatalog, type Product } from "../src/parts/catalog";
import { MESH_VERSION } from "../src/parts/convert";
import { alignmentIssue, type PartAnalysis } from "../src/parts/partFile";
import { CORE_FINGERPRINT } from "../src/wasm/core/fingerprint";
import init, { core_version } from "../src/wasm/core/studiocraft_core.js";
import type { AnalysisSummary, MeshSummary, WorkerJob, WorkerResult } from "./convert-worker";

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}

const catalogDir = resolve(arg("catalog", "../../../MATRIX-BOM-GENERATOR"));
const outFile = resolve(arg("out", "../../docs/reports/part-conversion.md"));
const jobs = Math.max(1, Number(arg("jobs", String(Math.min(4, Math.floor(availableParallelism() / 2))))));
const useCache = !process.argv.includes("--no-cache");
const cacheFile = resolve("node_modules/.cache/studiocraft/parts-check.json");
/** Same recycling policy as the admin's worker pool. */
const RECYCLE_BYTES = 8 * 1024 * 1024;
const RECYCLE_JOBS = 25;

interface CacheEntry {
  sha256: string;
  analysis?: AnalysisSummary & { core: string };
  mesh?: MeshSummary & { version: number };
  error?: { stage: "analysis" | "mesh"; message: string; core: string; mesh: number };
}

interface Row {
  id: string;
  file: string;
  product: string | null;
  ok: boolean;
  error?: string;
  /** Conversion time as last measured (analysis, triangulation, encoding). */
  phases: [number, number, number];
  ms: number;
  /** What this run had to do. */
  did: "full" | "connectors" | "cached";
  solids?: number;
  connectors?: number;
  triangles?: number;
  lodTriangles?: number;
  glbBytes?: number;
  lodBytes?: number;
  colors?: number;
  /** Why the connectors may not sit on the mesh (see alignmentIssue). */
  alignment?: string | null;
}

/** Worker threads, each converting one file at a time, replaced like the admin's. */
class Pool {
  private free: { worker: Worker | undefined; jobs: number }[];
  private waiting: ((slot: { worker: Worker | undefined; jobs: number }) => void)[] = [];
  private all: { worker: Worker | undefined; jobs: number }[];

  constructor(size: number) {
    this.all = Array.from({ length: size }, () => ({ worker: undefined, jobs: 0 }));
    this.free = [...this.all];
  }

  async run(job: WorkerJob): Promise<WorkerResult> {
    const slot = this.free.pop() ?? (await new Promise<(typeof this.all)[number]>((r) => this.waiting.push(r)));
    const size = job.bytes.byteLength;
    try {
      const worker = (slot.worker ??= new Worker(new URL("./convert-worker.boot.mjs", import.meta.url)));
      return await new Promise<WorkerResult>((resolve, reject) => {
        const onMessage = (m: WorkerResult) => {
          if (m.id !== job.id) return;
          worker.off("message", onMessage).off("error", onError);
          resolve(m);
        };
        const onError = (e: Error) => {
          worker.off("message", onMessage).off("error", onError);
          slot.worker = undefined;
          reject(e);
        };
        worker.on("message", onMessage).on("error", onError);
        worker.postMessage(job, [job.bytes.buffer as ArrayBuffer]);
      });
    } finally {
      slot.jobs += 1;
      if ((job.mesh && size > RECYCLE_BYTES) || slot.jobs >= RECYCLE_JOBS) this.retire(slot);
      const next = this.waiting.shift();
      if (next) next(slot);
      else this.free.push(slot);
    }
  }

  async close(): Promise<void> {
    for (const slot of this.all) this.retire(slot);
  }

  private retire(slot: { worker: Worker | undefined; jobs: number }): void {
    void slot.worker?.terminate();
    slot.worker = undefined;
    slot.jobs = 0;
  }
}

function loadCache(): Record<string, CacheEntry> {
  if (!useCache) return {};
  try {
    return JSON.parse(readFileSync(cacheFile, "utf8")) as Record<string, CacheEntry>;
  } catch {
    return {};
  }
}

function saveCache(cache: Record<string, CacheEntry>): void {
  mkdirSync(dirname(cacheFile), { recursive: true });
  writeFileSync(cacheFile, JSON.stringify(cache));
}

function rowFrom(base: Pick<Row, "id" | "file" | "product" | "did">, entry: CacheEntry): Row {
  const a = entry.analysis;
  const m = entry.mesh;
  const phases: [number, number, number] = [a?.ms ?? 0, m?.triangulateMs ?? 0, m?.encodeMs ?? 0];
  const ms = phases[0] + phases[1] + phases[2];
  if (entry.error || !a || !m) return { ...base, ok: false, error: entry.error?.message ?? "not converted", phases, ms };
  const analysis = { solids: a.solids, boundsMin: a.boundsMin, boundsMax: a.boundsMax, connectors: [], features: [] } as PartAnalysis;
  return {
    ...base,
    ok: true,
    phases,
    ms,
    solids: a.solids,
    connectors: Object.values(a.kinds).reduce((x, y) => x + y, 0),
    triangles: m.triangles,
    lodTriangles: m.lodTriangles,
    glbBytes: m.glbBytes,
    lodBytes: m.lodBytes,
    colors: m.colors,
    alignment: alignmentIssue(analysis, m.bounds),
  };
}

async function main() {
  await init({ module_or_path: readFileSync(new URL("../src/wasm/core/studiocraft_core_bg.wasm", import.meta.url)) });
  const products = JSON.parse(readFileSync(join(catalogDir, "products.json"), "utf8")) as Product[];
  const cadDir = join(catalogDir, "cad");
  const mapping = mapCatalog(products, readdirSync(cadDir));
  const only = arg("only", "");
  const sources = only ? mapping.sources.filter((s) => s.id.includes(only)) : mapping.sources;
  // Largest first, so a slow file does not start last and run alone.
  const queue = [...sources].sort((a, b) => statSync(join(cadDir, b.stepFile)).size - statSync(join(cadDir, a.stepFile)).size);

  const cache = loadCache();
  const pool = new Pool(jobs);
  const rows = new Map<string, Row>();
  const started = performance.now();
  let done = 0;

  // One lane per worker: each lane holds at most one STEP file in memory.
  const lane = async () => {
    for (let s = queue.shift(); s; s = queue.shift()) {
      const bytes = new Uint8Array(readFileSync(join(cadDir, s.stepFile)));
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const prev = cache[s.stepFile]?.sha256 === sha256 ? cache[s.stepFile]! : { sha256 };
      const meshFresh = prev.mesh?.version === MESH_VERSION;
      const coreFresh = prev.analysis?.core === CORE_FINGERPRINT;
      const errorFresh = prev.error?.core === CORE_FINGERPRINT && prev.error.mesh === MESH_VERSION;
      const base = { id: s.id, file: s.stepFile, product: s.productCode };
      let entry: CacheEntry = prev;
      let did: Row["did"] = "cached";
      if (!errorFresh && !(meshFresh && coreFresh)) {
        did = meshFresh ? "connectors" : "full";
        const r = await pool.run({ id: s.id, bytes, mesh: !meshFresh });
        entry = r.ok
          ? { sha256, analysis: { ...r.analysis, core: CORE_FINGERPRINT }, mesh: r.mesh ? { ...r.mesh, version: MESH_VERSION } : prev.mesh }
          : { sha256, error: { stage: r.stage, message: r.error, core: CORE_FINGERPRINT, mesh: MESH_VERSION } };
        cache[s.stepFile] = entry;
        if (useCache) saveCache(cache);
      }
      const row = rowFrom({ ...base, did }, entry);
      rows.set(s.id, row);
      done += 1;
      const info = row.ok ? `${row.triangles} tris, ${row.connectors} conn${row.alignment ? ` MISALIGNED ${row.alignment}` : ""}` : `FAILED ${row.error}`;
      const how = did === "cached" ? "cached" : `${did}, ${(row.ms / 1000).toFixed(1)} s`;
      process.stdout.write(`${String(done).padStart(3)}/${total} ${s.id.padEnd(28)} ${info} (${how})\n`);
    }
  };
  const total = queue.length;
  await Promise.all(Array.from({ length: jobs }, lane));
  await pool.close();

  const wall = (performance.now() - started) / 1000;
  const ordered = sources.map((s) => rows.get(s.id)!);
  mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(outFile, render(ordered, mapping, { wall, jobs }));
  console.log(`\nDone in ${wall.toFixed(0)} s with ${jobs} workers. Report: ${outFile}`);
}

const secs = (rows: Row[], phase: number) => (rows.reduce((a, r) => a + r.phases[phase]!, 0) / 1000).toFixed(0);
const count = (rows: Row[], did: Row["did"]) => rows.filter((r) => r.did === did).length;
const kb = (n: number) => `${(n / 1024).toFixed(0)} KB`;
const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;

function render(rows: Row[], { missingStep: missing, notApplicable: na, brokenCadLinks }: CatalogMapping, run: { wall: number; jobs: number }): string {
  const ok = rows.filter((r) => r.ok);
  const failed = rows.filter((r) => !r.ok);
  const misaligned = ok.filter((r) => r.alignment);
  const noConnectors = ok.filter((r) => r.connectors === 0);
  const sum = (f: (r: Row) => number) => ok.reduce((a, r) => a + f(r), 0);
  const slowest = [...rows].sort((a, b) => b.ms - a.ms).slice(0, 5);
  const lines = [
    "# Part conversion check",
    "",
    `Generated by \`pnpm parts:check\` with core ${core_version()}. Every STEP file in the catalog's \`cad/\` folder is converted the way the admin page does it; nothing is written to \`public/parts\`.`,
    "",
    "## Summary",
    "",
    `- STEP files: **${rows.length}** (${rows.filter((r) => r.product).length} belong to a product, ${rows.filter((r) => !r.product).length} to none)`,
    `- Converted: **${ok.length}**, failed: **${failed.length}**`,
    `- Connectors may not sit on the mesh (B-rep outside the mesh box, or much smaller): **${misaligned.length}**`,
    `- No connector recognized: **${noConnectors.length}**`,
    `- Triangles: ${sum((r) => r.triangles!).toLocaleString("en-US")} full, ${sum((r) => r.lodTriangles!).toLocaleString("en-US")} LOD`,
    `- GLB size: ${mb(sum((r) => r.glbBytes!))} full, ${mb(sum((r) => r.lodBytes!))} LOD`,
    `- This run: ${count(rows, "full")} converted, ${count(rows, "connectors")} connectors only, ${count(rows, "cached")} unchanged (cached) in ${run.wall.toFixed(0)} s with ${run.jobs} workers`,
    `- Conversion time of all parts, one after another: ${(rows.reduce((a, r) => a + r.ms, 0) / 1000).toFixed(0)} s (analysis ${secs(rows, 0)} s, triangulation ${secs(rows, 1)} s, encoding ${secs(rows, 2)} s); slowest ${slowest.map((r) => `${r.id} ${(r.ms / 1000).toFixed(1)} s`).join(", ")}`,
    `- Products without a STEP file: ${missing.length}; products that need none (\`cadNA\`): ${na.length}`,
    `- \`cad\` entries in products.json naming a file that is not in \`cad/\`: **${brokenCadLinks.length}**`,
    "",
  ];
  if (brokenCadLinks.length) {
    lines.push("## CAD links to missing files", "", "| Product | File in products.json |", "|---|---|", ...brokenCadLinks.map((b) => `| ${b.code} | ${b.file} |`), "");
  }
  if (failed.length) {
    lines.push("## Failed", "", "| Part | File | Error |", "|---|---|---|", ...failed.map((r) => `| ${r.id} | ${r.file} | ${r.error} |`), "");
  }
  if (misaligned.length) {
    lines.push("## Connectors may not sit on the mesh", "", "| Part | Bodies | Issue |", "|---|---:|---|", ...misaligned.map((r) => `| ${r.id} | ${r.solids} | ${r.alignment} |`), "");
  }
  lines.push(
    "## All parts",
    "",
    "| Part | Product | Bodies | Connectors | Triangles | LOD | GLB | LOD GLB | Colours | Aligned | Time (s) |",
    "|---|---|---:|---:|---:|---:|---:|---:|---:|:---:|---:|",
    ...rows.map((r) =>
      r.ok
        ? `| ${r.id} | ${r.product ?? "—"} | ${r.solids} | ${r.connectors} | ${r.triangles} | ${r.lodTriangles} | ${kb(r.glbBytes!)} | ${kb(r.lodBytes!)} | ${r.colors} | ${r.alignment ? "no" : "yes"} | ${(r.ms / 1000).toFixed(1)} |`
        : `| ${r.id} | ${r.product ?? "—"} | failed | | | | | | | | ${(r.ms / 1000).toFixed(1)} |`,
    ),
    "",
    "## Products without a STEP file",
    "",
    ...missing.map((p) => `- ${p.code} — ${p.name} (${p.category})`),
    "",
  );
  return lines.join("\n");
}

await main();
