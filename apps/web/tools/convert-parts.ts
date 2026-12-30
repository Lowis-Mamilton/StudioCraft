// Converts the catalog's STEP files into public/parts, exactly as the parts
// admin's "Convert" / "Update" does (same pipeline and file format), for bulk
// runs without the browser. Review still happens in the admin.
//
// Redoes only what changed (planConversion): unchanged parts are skipped,
// reviewed connectors are kept. --force reconverts everything.
//
//   pnpm parts:convert -- --catalog ../../../MATRIX-BOM-GENERATOR [--jobs 4] [--force] [--only 01-00]

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { mapCatalog, type Product } from "../src/parts/catalog";
import { MESH_VERSION } from "../src/parts/convert";
import { buildIndex, type PartFile, planConversion } from "../src/parts/partFile";
import { assemblePart, relabel } from "../src/parts/pipeline";
import { CORE_FINGERPRINT } from "../src/wasm/core/fingerprint";
import { defaultJobs, Pool } from "./pool";

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}

const catalogDir = resolve(arg("catalog", "../../../MATRIX-BOM-GENERATOR"));
const partsDir = resolve(arg("parts", "../../public/parts"));
const jobs = Math.max(1, Number(arg("jobs", String(defaultJobs()))));
const force = process.argv.includes("--force");
const pipeline = { core: CORE_FINGERPRINT, mesh: MESH_VERSION };

const writeJson = (name: string, value: unknown) => writeFileSync(join(partsDir, name), `${JSON.stringify(value, null, 2)}\n`);

async function main() {
  if (!existsSync(join(partsDir, ".."))) throw new Error(`${partsDir} is not inside a public/ folder`);
  mkdirSync(partsDir, { recursive: true });
  const products = JSON.parse(readFileSync(join(catalogDir, "products.json"), "utf8")) as Product[];
  const cadDir = join(catalogDir, "cad");
  const mapping = mapCatalog(products, readdirSync(cadDir));
  const only = arg("only", "");
  const sources = only ? mapping.sources.filter((s) => s.id.includes(only)) : mapping.sources;

  const parts = new Map<string, PartFile>();
  for (const name of readdirSync(partsDir)) {
    if (name.endsWith(".json") && name !== "index.json") {
      const p = JSON.parse(readFileSync(join(partsDir, name), "utf8")) as PartFile;
      parts.set(p.id, p);
    }
  }

  const queue = [...sources].sort((a, b) => statSync(join(cadDir, b.stepFile)).size - statSync(join(cadDir, a.stepFile)).size);
  const total = queue.length;
  const pool = new Pool(jobs);
  const counts = { full: 0, connectors: 0, skip: 0 };
  const errors: { id: string; message: string }[] = [];
  const started = performance.now();
  let done = 0;

  const lane = async () => {
    for (let s = queue.shift(); s; s = queue.shift()) {
      const t0 = performance.now();
      const bytes = new Uint8Array(readFileSync(join(cadDir, s.stepFile)));
      const step = { sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.byteLength };
      const previous = parts.get(s.id);
      const action = force ? "full" : planConversion(previous, step.sha256, pipeline);
      let note = "";
      if (action !== "skip") {
        const r = await pool.run({ id: s.id, bytes, mesh: action === "full", files: true });
        if (r.ok && r.result) {
          const { part, files } = assemblePart(s, step, previous, r.result, pipeline);
          for (const f of files) writeFileSync(join(partsDir, f.name), f.data);
          writeJson(`${s.id}.json`, part);
          parts.set(s.id, part);
          note = `${part.connectors.length} conn${part.review.note ? ` — ${part.review.note}` : ""}`;
        } else {
          errors.push({ id: s.id, message: r.ok ? "no result" : r.error });
          note = `FAILED ${r.ok ? "no result" : r.error}`;
        }
      }
      if (action === "skip") {
        const renamed = relabel(s, previous!);
        if (renamed) {
          writeJson(`${s.id}.json`, renamed);
          parts.set(s.id, renamed);
          note = `now ${s.productCode ?? "not in the store"}`;
        }
      }
      if (!note.startsWith("FAILED")) counts[action] += 1;
      done += 1;
      const how = action === "skip" ? "up to date" : `${action}, ${((performance.now() - t0) / 1000).toFixed(1)} s`;
      process.stdout.write(`${String(done).padStart(3)}/${total} ${s.id.padEnd(28)} ${note} (${how})\n`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(jobs, total) }, lane));
  await pool.close();

  writeJson("index.json", buildIndex([...parts.values()]));
  const wall = ((performance.now() - started) / 1000).toFixed(0);
  console.log(`\nConverted ${counts.full}, connectors only ${counts.connectors}, up to date ${counts.skip}, failed ${errors.length} — ${wall} s with ${jobs} workers.`);
  for (const e of errors) console.log(`  ${e.id}: ${e.message}`);
  console.log(`Parts: ${partsDir} (${parts.size} parts in index.json)`);
}

await main();
