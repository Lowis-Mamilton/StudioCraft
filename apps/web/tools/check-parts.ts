// Converts every catalog STEP file the way the admin page does (OpenCascade
// mesh + Rust connector analysis) without writing parts, and reports failures,
// sizes, and whether each mesh lines up with the B-rep the connectors come from.
//
//   pnpm parts:check -- --catalog ../../../MATRIX-BOM-GENERATOR --out ../../docs/reports/part-conversion.md

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import occtimportjs, { type Occt } from "occt-import-js";
import { type CatalogMapping, mapCatalog, type Product } from "../src/parts/catalog";
import { encodeMesh, triangulate } from "../src/parts/convert";
import { alignmentIssue, type PartAnalysis } from "../src/parts/partFile";
import init, { analyze_step, core_version } from "../src/wasm/core/studiocraft_core.js";

const require = createRequire(import.meta.url);

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}

const catalogDir = resolve(arg("catalog", "../../../MATRIX-BOM-GENERATOR"));
const outFile = resolve(arg("out", "../../docs/reports/part-conversion.md"));

interface Row {
  id: string;
  file: string;
  product: string | null;
  ok: boolean;
  error?: string;
  ms: number;
  /** Rust STEP analysis, OpenCascade triangulation, GLB encoding. */
  phases?: [number, number, number];
  solids?: number;
  connectors?: number;
  kinds?: Record<string, number>;
  triangles?: number;
  lodTriangles?: number;
  glbBytes?: number;
  lodBytes?: number;
  colors?: number;
  /** Why the connectors may not sit on the mesh (see alignmentIssue). */
  alignment?: string | null;
}

const loadOcct = () => occtimportjs({ wasmBinary: readFileSync(require.resolve("occt-import-js/dist/occt-import-js.wasm")) });

async function main() {
  await init({ module_or_path: readFileSync(new URL("../src/wasm/core/studiocraft_core_bg.wasm", import.meta.url)) });
  const products = JSON.parse(readFileSync(join(catalogDir, "products.json"), "utf8")) as Product[];
  const cadDir = join(catalogDir, "cad");
  const mapping = mapCatalog(products, readdirSync(cadDir));
  const only = arg("only", "");
  const sources = only ? mapping.sources.filter((s) => s.id.includes(only)) : mapping.sources;

  let occt: Occt = await loadOcct();
  const rows: Row[] = [];
  for (const [i, s] of sources.entries()) {
    // OpenCascade's WASM heap only grows; start fresh now and then.
    if (i > 0 && i % 40 === 0) occt = await loadOcct();
    const bytes = new Uint8Array(readFileSync(join(cadDir, s.stepFile)));
    const t0 = performance.now();
    const row: Row = { id: s.id, file: s.stepFile, product: s.productCode, ok: false, ms: 0 };
    try {
      const analysis = JSON.parse(analyze_step(bytes)) as PartAnalysis;
      const t1 = performance.now();
      const groups = triangulate(occt, bytes, s.id);
      const t2 = performance.now();
      const mesh = await encodeMesh(groups, s.id);
      row.phases = [t1 - t0, t2 - t1, performance.now() - t2];
      const kinds: Record<string, number> = {};
      for (const c of analysis.connectors) kinds[c.kind] = (kinds[c.kind] ?? 0) + 1;
      Object.assign(row, {
        ok: true,
        solids: analysis.solids,
        connectors: analysis.connectors.length,
        kinds,
        triangles: mesh.triangles,
        lodTriangles: mesh.lodTriangles,
        glbBytes: mesh.glb.byteLength,
        lodBytes: mesh.lod.byteLength,
        colors: mesh.colors.length,
        alignment: alignmentIssue(analysis, { min: mesh.boundsMin, max: mesh.boundsMax }),
      });
    } catch (e) {
      row.error = e instanceof Error ? e.message : String(e);
    }
    row.ms = performance.now() - t0;
    rows.push(row);
    process.stdout.write(`${String(i + 1).padStart(3)}/${sources.length} ${s.id.padEnd(28)} ${row.ok ? `${row.triangles} tris, ${row.connectors} conn${row.alignment ? ` MISALIGNED ${row.alignment}` : ""}` : `FAILED ${row.error}`} (${(row.ms / 1000).toFixed(1)} s${row.phases ? ` = ${row.phases.map((p) => (p / 1000).toFixed(1)).join(" + ")}` : ""})\n`);
  }

  mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(outFile, render(rows, mapping));
  console.log(`\nReport: ${outFile}`);
}

const secs = (rows: Row[], phase: number) => (rows.reduce((a, r) => a + (r.phases?.[phase] ?? 0), 0) / 1000).toFixed(0);
const kb = (n: number) => `${(n / 1024).toFixed(0)} KB`;
const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;

function render(rows: Row[], { missingStep: missing, notApplicable: na, brokenCadLinks }: CatalogMapping): string {
  const ok = rows.filter((r) => r.ok);
  const failed = rows.filter((r) => !r.ok);
  const misaligned = ok.filter((r) => r.alignment);
  const noConnectors = ok.filter((r) => r.connectors === 0);
  const sum = (f: (r: Row) => number) => ok.reduce((a, r) => a + f(r), 0);
  const slowest = [...ok].sort((a, b) => b.ms - a.ms).slice(0, 5);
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
    `- Time: ${(rows.reduce((a, r) => a + r.ms, 0) / 1000).toFixed(0)} s total (analysis ${secs(ok, 0)} s, triangulation ${secs(ok, 1)} s, encoding ${secs(ok, 2)} s); slowest ${slowest.map((r) => `${r.id} ${(r.ms / 1000).toFixed(1)} s`).join(", ")}`,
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
