// Imports .io files made in Studio the way the builder does and checks the
// result: part counts, skipped files, and whether parts line up. Parts that
// Studio shows fastened together share hole axes, so after a correct import
// most parts have a connector on the same axis line as another part's.
//
//   pnpm io:check -- <file.io> [more.io …] [--verbose]   (--verbose lists near misses)

import { readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import * as THREE from "three";
import { flatten } from "../src/editor/model";
import type { StudioFrames } from "../src/io/frames";
import { importIo, type IoPart } from "../src/io/importIo";
import type { PartFile, PartIndex } from "../src/parts/partFile";

const partsDir = resolve("../../public/parts");
const frames = JSON.parse(readFileSync(resolve("../../public/io/studio-frames.json"), "utf8")) as StudioFrames;
const index = JSON.parse(readFileSync(join(partsDir, "index.json"), "utf8")) as PartIndex;
const parts: IoPart[] = index.parts;
const verbose = process.argv.includes("--verbose");
const connectors = new Map<string, PartFile["connectors"]>();
const connectorsOf = (id: string) => {
  if (!connectors.has(id)) connectors.set(id, (JSON.parse(readFileSync(join(partsDir, `${id}.json`), "utf8")) as PartFile).connectors);
  return connectors.get(id)!;
};

interface Axis {
  owner: number;
  p: THREE.Vector3;
  a: THREE.Vector3;
}

async function check(file: string) {
  const { model, warnings } = await importIo(new Uint8Array(readFileSync(file)), parts, { frames });
  const flat = flatten(model, "main");
  console.log(`\n${basename(file)}: "${model.name}", ${flat.length} parts (${model.main.items.length} items, ${model.submodels.length} submodels)`);
  for (const w of warnings) console.log(`  ! ${w}`);

  const axes: Axis[] = [];
  flat.forEach((f, owner) => {
    const normal = new THREE.Matrix3().setFromMatrix4(f.matrix);
    for (const c of connectorsOf(f.part)) {
      axes.push({ owner, p: new THREE.Vector3(...c.position).applyMatrix4(f.matrix), a: new THREE.Vector3(...c.axis).applyMatrix3(normal).normalize() });
    }
  });
  // Parts with a connector coaxial (within 0.2 mm) with another part's, and how far off the near misses are.
  const aligned = new Set<number>();
  const near: number[] = [];
  for (let i = 0; i < axes.length; i++) {
    for (let j = i + 1; j < axes.length; j++) {
      const [x, y] = [axes[i]!, axes[j]!];
      if (x.owner === y.owner || x.a.clone().cross(y.a).length() > 0.02) continue;
      const d = y.p.clone().sub(x.p);
      const along = d.dot(x.a);
      if (Math.abs(along) > 60) continue;
      const perp = d.addScaledVector(x.a, -along).length();
      if (perp < 0.2) {
        aligned.add(x.owner);
        aligned.add(y.owner);
      } else if (perp < 2) {
        near.push(perp);
        if (verbose) console.log(`    near ${flat[x.owner]!.part} ~ ${flat[y.owner]!.part}: ${perp.toFixed(2)} mm off, ${along.toFixed(1)} mm apart`);
      }
    }
  }
  const lonely = flat.filter((_, i) => !aligned.has(i)).map((f) => f.part);
  console.log(`  parts sharing a hole axis with another part: ${aligned.size} of ${flat.length}`);
  if (lonely.length) console.log(`  not sharing one: ${[...new Set(lonely)].map((p) => `${p}×${lonely.filter((l) => l === p).length}`).join(", ")}`);
  if (near.length) console.log(`  near misses (0.2–2 mm off-axis): ${near.length}, e.g. ${near.slice(0, 5).map((v) => v.toFixed(2)).join(", ")} mm`);
}

for (const file of process.argv.slice(2).filter((a) => !a.startsWith("--"))) await check(file);
