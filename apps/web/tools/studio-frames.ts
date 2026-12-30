// Measures how each Studio part (MATRIX-Studio2.0-parts/parts/MX<code>.dat)
// sits relative to our part mesh (public/parts/<id>.glb, STEP frame, mm) and
// writes public/io/studio-frames.json, which the .io import uses to put parts
// exactly where Studio shows them (ADR 0008), plus docs/reports/studio-frames.md.
//
// For each Studio file: find candidate parts by name (MX prefix dropped,
// letters and digits only, against part ids and product codes), by a
// hand-made alias (ALIASES), and for names that match nothing, by name
// containment (Studio splits some wheels into rim and tyre) or by shape.
// Then register the .dat mesh on our mesh: each of the 48 axis rotations /
// mirrors, translation by point-to-surface ICP, scored by how far Studio's
// surface lies from ours. Studio's own hole and shaft axes (.conn) are mapped
// through the result and checked against our connectors; they pick the
// rotation when Studio's mesh is too simplified to decide.
//
//   pnpm studio:frames [-- --studio ../../../MATRIX-Studio2.0-parts] [--only 07-0008] [--verbose]

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import * as THREE from "three";
import { MeshBVH } from "three-mesh-bvh";
import { connAxes, decodeConn } from "../src/io/conn";
import { axisRotations, looseName, looseStudioName, type StudioFrame, type StudioFrames, studioKey, type Vec3 } from "../src/io/frames";
import { datSignature, datTriangles, MM_PER_LDU } from "../src/io/ldraw";
import { gltfIO } from "../src/parts/convert";
import type { PartFile, PartIndex } from "../src/parts/partFile";

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}

const studioDir = resolve(arg("studio", "../../../MATRIX-Studio2.0-parts"));
const partsDir = resolve(arg("parts", "../../public/parts"));
const outFile = resolve(arg("out", "../../public/io/studio-frames.json"));
const reportFile = resolve(arg("report", "../../docs/reports/studio-frames.md"));
const only = arg("only", "");
const verbose = process.argv.includes("--verbose");

/** A Studio surface counts as fitting ours within this distance (mm, 90th percentile). */
const FIT_P90 = 0.3;
/** Our surface within this distance of Studio's counts as covered (mm). */
const COVER_DIST = 0.3;
/** A match found by shape alone must cover this share of our surface. */
const FULL_COVERAGE = 0.9;
/** Below this share, a Studio file found by name containment is a piece of our part (rim, tyre). */
const PIECE_COVERAGE = 0.7;

/**
 * Studio files whose part cannot be told by name or shape alone (renamed
 * products that look like others), decided by hand from the product names.
 */
const ALIASES: Record<string, { part: string; why: string }> = {
  "mxt_ma000_fcc": {
    part: "MA000",
    why: "Same mesh as MXMA000.dat (Matrix Mini R4 Controller, here with its FCC label).",
  },
  "mx08-0031": {
    part: "08-0037",
    why: "Studio's \"4mm to TT Adapter with M4 set screw\" is the catalog's 4mm to TT Adapter; hubs and couplings of the same size fit equally well.",
  },
};

// ---- Meshes ----------------------------------------------------------------

interface Shape {
  bvh: MeshBVH;
  min: Vec3;
  max: Vec3;
  /** Points on the surface, area-weighted, deterministic. */
  samples: Float64Array;
}

/** Deterministic random numbers (mulberry32), so re-runs give the same file. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeShape(positions: Float32Array, index: Uint32Array, sampleCount: number): Shape {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  const bvh = new MeshBVH(geometry);
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) {
    const k = i % 3;
    if (positions[i]! < min[k]!) min[k] = positions[i]!;
    if (positions[i]! > max[k]!) max[k] = positions[i]!;
  }
  // Area-weighted samples.
  const tri = index.length / 3;
  const cumulative = new Float64Array(tri);
  const v = (i: number, k: number) => positions[index[i]! * 3 + k]!;
  let total = 0;
  for (let t = 0; t < tri; t++) {
    const [a, b, c] = [t * 3, t * 3 + 1, t * 3 + 2];
    const u = [v(b, 0) - v(a, 0), v(b, 1) - v(a, 1), v(b, 2) - v(a, 2)];
    const w = [v(c, 0) - v(a, 0), v(c, 1) - v(a, 1), v(c, 2) - v(a, 2)];
    total += 0.5 * Math.hypot(u[1]! * w[2]! - u[2]! * w[1]!, u[2]! * w[0]! - u[0]! * w[2]!, u[0]! * w[1]! - u[1]! * w[0]!);
    cumulative[t] = total;
  }
  const random = rng(12345);
  const samples = new Float64Array(sampleCount * 3);
  for (let s = 0; s < sampleCount; s++) {
    const target = random() * total;
    let lo = 0;
    let hi = tri - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cumulative[mid]! < target) lo = mid + 1;
      else hi = mid;
    }
    let r1 = random();
    let r2 = random();
    if (r1 + r2 > 1) [r1, r2] = [1 - r1, 1 - r2];
    for (let k = 0; k < 3; k++) {
      const a = v(lo * 3, k);
      samples[s * 3 + k] = a + r1 * (v(lo * 3 + 1, k) - a) + r2 * (v(lo * 3 + 2, k) - a);
    }
  }
  return { bvh, min, max, samples };
}

async function loadGlb(path: string): Promise<Shape> {
  const io = await gltfIO();
  const doc = await io.readBinary(new Uint8Array(readFileSync(path)));
  const positions: number[] = [];
  const index: number[] = [];
  const p = new THREE.Vector3();
  const e = [0, 0, 0];
  for (const node of doc.getRoot().listNodes()) {
    const mesh = node.getMesh();
    if (!mesh) continue;
    const world = new THREE.Matrix4().fromArray(node.getWorldMatrix());
    for (const prim of mesh.listPrimitives()) {
      const pos = prim.getAttribute("POSITION");
      if (!pos) continue;
      const base = positions.length / 3;
      for (let i = 0; i < pos.getCount(); i++) {
        pos.getElement(i, e);
        p.set(e[0]!, e[1]!, e[2]!).applyMatrix4(world);
        positions.push(p.x, p.y, p.z);
      }
      const idx = prim.getIndices();
      const n = idx ? idx.getCount() : pos.getCount();
      for (let i = 0; i < n; i++) index.push(base + (idx ? idx.getScalar(i) : i));
    }
  }
  return makeShape(new Float32Array(positions), new Uint32Array(index), 4000);
}

/** A Studio .dat as a shape in millimetres (Studio part frame, LDraw axes). */
function datShape(triangles: Float64Array): Shape {
  const positions = new Float32Array(triangles.length);
  for (let i = 0; i < triangles.length; i++) positions[i] = triangles[i]! * MM_PER_LDU;
  return makeShape(positions, Uint32Array.from({ length: triangles.length / 3 }, (_, i) => i), 4000);
}

// ---- Registration ------------------------------------------------------------

const apply = (r: number[], x: number, y: number, z: number): Vec3 => [
  r[0]! * x + r[3]! * y + r[6]! * z,
  r[1]! * x + r[4]! * y + r[7]! * z,
  r[2]! * x + r[5]! * y + r[8]! * z,
];
/** Rᵀ·v (the inverse for rotations). */
const applyT = (r: number[], x: number, y: number, z: number): Vec3 => [
  r[0]! * x + r[1]! * y + r[2]! * z,
  r[3]! * x + r[4]! * y + r[5]! * z,
  r[6]! * x + r[7]! * y + r[8]! * z,
];
const det3 = (r: number[]) => new THREE.Matrix3().fromArray(r).determinant();

const q = new THREE.Vector3();
const hit = { point: new THREE.Vector3(), distance: 0, faceIndex: 0 };

/** Distances from Studio samples to our surface, and the mean offset of the closest share. */
function residuals(dat: Shape, ours: Shape, r: number[], t: Vec3, count: number, keep: number) {
  const n = Math.min(count, dat.samples.length / 3);
  const items: { d: number; e: Vec3 }[] = [];
  for (let s = 0; s < n; s++) {
    const [px, py, pz] = [dat.samples[s * 3]!, dat.samples[s * 3 + 1]!, dat.samples[s * 3 + 2]!];
    const local = applyT(r, px - t[0], py - t[1], pz - t[2]);
    q.set(local[0], local[1], local[2]);
    ours.bvh.closestPointToPoint(q, hit);
    const c = apply(r, hit.point.x, hit.point.y, hit.point.z);
    const e: Vec3 = [px - (c[0] + t[0]), py - (c[1] + t[1]), pz - (c[2] + t[2])];
    items.push({ d: hit.distance, e });
  }
  items.sort((a, b) => a.d - b.d);
  const inliers = items.slice(0, Math.max(1, Math.floor(items.length * keep)));
  const mean: Vec3 = [0, 0, 0];
  for (const i of inliers) for (let k = 0; k < 3; k++) mean[k]! += i.e[k]! / inliers.length;
  return { distances: items.map((i) => i.d), mean };
}

function icp(dat: Shape, ours: Shape, r: number[], t0: Vec3, samples: number, iterations: number): Vec3 {
  const t: Vec3 = [...t0];
  for (let i = 0; i < iterations; i++) {
    const { mean } = residuals(dat, ours, r, t, samples, 0.8);
    for (let k = 0; k < 3; k++) t[k]! += mean[k]!;
    if (Math.hypot(...mean) < 1e-5) break;
  }
  return t;
}

const percentile = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? Infinity;

interface Fit {
  rotation: number[];
  translation: Vec3;
  median: number;
  p90: number;
  coverage: number;
  mirrored: boolean;
  connectors?: Matches;
}

interface Matches {
  matched: number;
  total: number;
}

/** Below this 90th-percentile distance (mm) the meshes decide alone; above, Studio's connectors help. */
const TIGHT = 0.1;

/** Share of our surface lying on Studio's (our samples mapped into the Studio frame). */
function coverage(dat: Shape, ours: Shape, r: number[], t: Vec3): number {
  const n = ours.samples.length / 3;
  let covered = 0;
  for (let s = 0; s < n; s++) {
    const p = apply(r, ours.samples[s * 3]!, ours.samples[s * 3 + 1]!, ours.samples[s * 3 + 2]!);
    q.set(p[0] + t[0], p[1] + t[1], p[2] + t[2]);
    dat.bvh.closestPointToPoint(q, hit);
    if (hit.distance <= COVER_DIST) covered++;
  }
  return covered / n;
}

/** Rotated box of our part in the Studio frame (before translation). */
function rotatedBox(r: number[], s: Shape): { min: Vec3; max: Vec3 } {
  const a = apply(r, s.min[0], s.min[1], s.min[2]);
  const b = apply(r, s.max[0], s.max[1], s.max[2]);
  return { min: [0, 1, 2].map((k) => Math.min(a[k]!, b[k]!)) as Vec3, max: [0, 1, 2].map((k) => Math.max(a[k]!, b[k]!)) as Vec3 };
}

/**
 * Best rigid fit of the Studio shape on ours. Rotations whose box size does
 * not match are skipped, unless `anySize` (a name match whose meshes differ).
 */
function register(dat: Shape, ours: Shape, allowPiece: boolean, check: ((r: number[], t: Vec3) => Matches | undefined) | null, anySize = false): Fit | null {
  const datSize = [0, 1, 2].map((k) => dat.max[k]! - dat.min[k]!);
  const tol = (x: number) => 1 + 0.01 * x;
  const coarse: { r: number[]; t: Vec3; p90: number }[] = [];
  for (const r of axisRotations(true)) {
    const box = rotatedBox(r, ours);
    const size = [0, 1, 2].map((k) => box.max[k]! - box.min[k]!);
    const full = size.every((v, k) => Math.abs(v - datSize[k]!) <= tol(v));
    const piece = allowPiece && size.every((v, k) => datSize[k]! <= v + tol(v));
    if (!full && !piece && !anySize) continue;
    // Start from the box centres; a piece may sit against either face on each axis.
    const choices = (k: number) => {
      const centre = (dat.min[k]! + dat.max[k]!) / 2 - (box.min[k]! + box.max[k]!) / 2;
      return full ? [centre] : [centre, dat.min[k]! - box.min[k]!, dat.max[k]! - box.max[k]!];
    };
    let best: { t: Vec3; p90: number } | null = null;
    for (const x of choices(0)) {
      for (const y of choices(1)) {
        for (const z of choices(2)) {
          const t = icp(dat, ours, r, [x, y, z], 200, 10);
          const p90 = percentile(residuals(dat, ours, r, t, 400, 1).distances, 0.9);
          if (!best || p90 < best.p90) best = { t, p90 };
        }
      }
    }
    if (best) coarse.push({ r, ...best });
  }
  if (!coarse.length) return null;
  coarse.sort((a, b) => a.p90 - b.p90);
  const fits: Fit[] = [];
  // Refine the promising ones; keep every mirror-free candidate near the best.
  const limit = coarse[0]!.p90 + 1;
  for (const c of coarse.filter((c, i) => i < 6 || (c.p90 <= limit && det3(c.r) > 0)).slice(0, 12)) {
    const t = icp(dat, ours, c.r, c.t, 2000, 30);
    const distances = residuals(dat, ours, c.r, t, 4000, 1).distances;
    fits.push({
      rotation: c.r,
      translation: t,
      median: percentile(distances, 0.5),
      p90: percentile(distances, 0.9),
      coverage: coverage(dat, ours, c.r, t),
      mirrored: det3(c.r) < 0,
      connectors: check?.(c.r, t),
    });
  }
  // Best fit, then coverage; among equals a proper rotation, then the plainest one.
  const flips = (r: number[]) => r.filter((v) => v < 0).length + (r[0] === 0 ? 1 : 0) + (r[4] === 0 ? 1 : 0);
  const score = (f: Fit) => [Math.round(f.p90 / 0.02), -Math.round(f.coverage * 50), f.mirrored ? 1 : 0, flips(f.rotation)];
  const compare = (a: Fit, b: Fit) => {
    const [sa, sb] = [score(a), score(b)];
    for (let i = 0; i < sa.length; i++) if (sa[i] !== sb[i]) return sa[i]! - sb[i]!;
    return 0;
  };
  fits.sort(compare);
  const proper = fits.filter((f) => !f.mirrored);
  if (!proper.length) return null;
  // We cannot draw mirrored parts: choose among proper rotations. When even the
  // best mesh fit is loose (Studio's mesh is simplified or differs), Studio's
  // connectors landing on ours decide.
  const share = (f: Fit) => (f.connectors && f.connectors.total ? f.connectors.matched / f.connectors.total : 0);
  const chosen = fits[0]!.p90 < TIGHT ? proper[0]! : [...proper].sort((a, b) => share(b) - share(a) || compare(a, b))[0]!;
  // Flag parts where a mirror image fits clearly better than any rotation.
  const mirrored = fits[0]!.mirrored && fits[0]!.p90 < chosen.p90 - 0.05;
  return { ...chosen, mirrored };
}

// ---- Connectors ----------------------------------------------------------------

/** Counts Studio hole/shaft axes that land on one of our connectors under a fit. */
function connectorCheck(connPath: string, part: PartFile): ((r: number[], t: Vec3) => Matches | undefined) | null {
  if (!existsSync(connPath)) return null;
  const axes = connAxes(decodeConn(new Uint8Array(readFileSync(connPath))));
  if (!axes.length) return null;
  return (r, t) => countMatches(axes, part, r, t);
}

function countMatches(axes: ReturnType<typeof connAxes>, part: PartFile, r: number[], t: Vec3): Matches {
  let matched = 0;
  for (const a of axes) {
    const p = applyT(r, a.position[0] * MM_PER_LDU - t[0], a.position[1] * MM_PER_LDU - t[1], a.position[2] * MM_PER_LDU - t[2]);
    const axis = applyT(r, ...a.axis);
    const ok = part.connectors.some((c) => {
      const cross = Math.hypot(
        axis[1] * c.axis[2] - axis[2] * c.axis[1],
        axis[2] * c.axis[0] - axis[0] * c.axis[2],
        axis[0] * c.axis[1] - axis[1] * c.axis[0],
      );
      if (cross > 0.05) return false;
      const d = [p[0] - c.position[0], p[1] - c.position[1], p[2] - c.position[2]];
      const along = d[0]! * c.axis[0] + d[1]! * c.axis[1] + d[2]! * c.axis[2];
      const perp = Math.hypot(d[0]! - along * c.axis[0], d[1]! - along * c.axis[1], d[2]! - along * c.axis[2]);
      return perp <= 0.4 && along >= -2 && along <= c.length + 2;
    });
    if (ok) matched++;
  }
  return { matched, total: axes.length };
}

// ---- Main ------------------------------------------------------------------------

const round = (v: number, d: number) => {
  const r = Math.round(v * 10 ** d) / 10 ** d;
  return Object.is(r, -0) ? 0 : r;
};
const roundVec = (v: number[], d: number) => v.map((x) => round(x, d)) as Vec3;

async function main() {
  const datDir = join(studioDir, "parts");
  if (!existsSync(datDir)) throw new Error(`${datDir} not found; pass --studio <MATRIX-Studio2.0-parts folder>`);
  const index = JSON.parse(readFileSync(join(partsDir, "index.json"), "utf8")) as PartIndex;
  const partFile = (id: string) => JSON.parse(readFileSync(join(partsDir, `${id}.json`), "utf8")) as PartFile;
  const shapes = new Map<string, Promise<Shape>>();
  const shapeOf = (id: string) => {
    let s = shapes.get(id);
    if (!s) shapes.set(id, (s = loadGlb(join(partsDir, `${id}.glb`))));
    return s;
  };

  const exact = (name: string) => {
    const key = looseStudioName(name);
    const byId = index.parts.filter((p) => looseName(p.id) === key);
    return byId.length ? byId : index.parts.filter((p) => p.productCode && looseName(p.productCode) === key);
  };
  const containing = (name: string) => {
    const key = looseStudioName(name);
    return index.parts.filter((p) => looseName(p.id).length >= 5 && key.includes(looseName(p.id)) && key !== looseName(p.id));
  };

  // With --only, the other entries of the existing file are kept.
  const previous = only && existsSync(outFile) ? (JSON.parse(readFileSync(outFile, "utf8")) as StudioFrames) : null;
  const frames: Record<string, StudioFrame> = { ...previous?.frames };
  const unmapped: Record<string, string> = { ...previous?.unmapped };

  const files = readdirSync(datDir)
    .filter((n) => /\.dat$/i.test(n))
    .filter((n) => !only || n.toLowerCase().includes(only.toLowerCase()))
    .sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  for (const file of files) {
    const key = studioKey(file);
    delete frames[key];
    delete unmapped[key];
    const triangles = datTriangles(readFileSync(join(datDir, file), "utf8"));
    const signature = datSignature(triangles);
    if (!signature) {
      unmapped[key] = "no triangles in the .dat";
      continue;
    }
    const dat = datShape(triangles);
    const connPath = join(studioDir, "connectivity", file.replace(/\.dat$/i, ".conn"));

    let match: StudioFrame["match"] = "name";
    let candidates = exact(file);
    let strict = false;
    let allowPiece = false;
    const alias = ALIASES[key];
    if (alias) {
      candidates = index.parts.filter((p) => p.id === alias.part);
      if (!candidates.length) throw new Error(`alias ${key}: no part ${alias.part}`);
      match = "alias";
    } else if (!candidates.length) {
      candidates = containing(file);
      strict = true;
      allowPiece = true;
    }
    if (!candidates.length) {
      // Same overall size (any axis order) as the Studio part.
      const size = [0, 1, 2].map((k) => dat.max[k]! - dat.min[k]!).sort((a, b) => a - b);
      candidates = index.parts.filter((p) => {
        const s = [0, 1, 2].map((k) => p.bounds.max[k]! - p.bounds.min[k]!).sort((a, b) => a - b);
        return s.every((v, k) => Math.abs(v - size[k]!) <= 0.5 + 0.01 * v);
      });
      match = "geometry";
      strict = true;
    }
    const results: { id: string; fit: Fit }[] = [];
    for (const c of candidates) {
      const shape = await shapeOf(c.id);
      const check = connectorCheck(connPath, partFile(c.id));
      const fit = register(dat, shape, allowPiece, check) ?? (strict ? null : register(dat, shape, false, check, true));
      if (!fit) continue;
      if (verbose) console.log(`    ${c.id}: p90 ${fit.p90.toFixed(3)}, covers ${(fit.coverage * 100).toFixed(0)}%, connectors ${fit.connectors ? `${fit.connectors.matched}/${fit.connectors.total}` : "-"}`);
      results.push({ id: c.id, fit });
    }
    // A match found without the name must fit tightly, or fit roughly with
    // Studio's connectors landing on ours or with the very same overall size
    // (a simplified Studio mesh of the same part).
    const datSize = [0, 1, 2].map((k) => dat.max[k]! - dat.min[k]!).sort((a, b) => a - b);
    const sameSize = (id: string) => {
      const b = index.parts.find((p) => p.id === id)!.bounds;
      const s = [0, 1, 2].map((k) => b.max[k]! - b.min[k]!).sort((a, b) => a - b);
      return s.every((v, k) => Math.abs(v - datSize[k]!) <= 0.2);
    };
    const accept = (id: string, f: Fit) => {
      const conn = f.connectors;
      const rough = f.coverage >= 0.75 && f.p90 <= 1;
      const byConnectors = rough && !!conn && conn.total >= 2 && conn.matched / conn.total >= 0.8;
      const bySize = rough && match === "geometry" && sameSize(id);
      return byConnectors || bySize || (f.p90 <= FIT_P90 && (match !== "geometry" || f.coverage >= FULL_COVERAGE));
    };
    // Best fit first (within 0.02 mm, the larger coverage).
    results.sort((a, b) => (Math.abs(a.fit.p90 - b.fit.p90) > 0.02 ? a.fit.p90 - b.fit.p90 : b.fit.coverage - a.fit.coverage));
    const acceptable = strict ? results.filter((r) => accept(r.id, r.fit)) : results;
    const best = acceptable[0] ?? null;
    const closest = results[0];
    const tried = candidates.map((c) => c.id).join(", ");
    // Look-alikes (hubs, couplings): never guess which product it is.
    const lookAlikes = match === "geometry" ? acceptable.filter((r) => r.fit.p90 <= best!.fit.p90 + 0.1) : [];
    if (!closest) {
      unmapped[key] = candidates.length ? `no fit on ${tried}` : "no part with this name or shape";
    } else if (!best) {
      const conn = closest.fit.connectors ? `, connectors ${closest.fit.connectors.matched}/${closest.fit.connectors.total}` : "";
      unmapped[key] = `closest is ${closest.id} (90% within ${closest.fit.p90.toFixed(2)} mm, covers ${(closest.fit.coverage * 100).toFixed(0)}%${conn}), not close enough`;
    } else if (lookAlikes.length > 1) {
      unmapped[key] = `several parts have this shape (${lookAlikes.map((r) => r.id).join(", ")}); add an alias in tools/studio-frames.ts`;
    } else {
      const part = partFile(best.id);
      const { fit } = best;
      const center = [0, 1, 2].map((k) => (part.bounds.min[k]! + part.bounds.max[k]!) / 2);
      const piece = allowPiece && fit.coverage < PIECE_COVERAGE;
      frames[key] = {
        part: best.id,
        rotation: fit.rotation.map((v) => round(v, 6)),
        // ICP lands within a few µm of the designed offsets; 0.01 mm keeps them exact.
        translation: roundVec(fit.translation, 2),
        dat: { min: roundVec(signature.min, 3), max: roundVec(signature.max, 3), centroid: roundVec(signature.centroid, 3) },
        center: roundVec(center, 4),
        ...(piece ? { piece: true } : {}),
        ...(fit.mirrored ? { mirrored: true } : {}),
        match,
        fit: { median: round(fit.median, 3), p90: round(fit.p90, 3), coverage: round(fit.coverage, 3) },
      };
      if (fit.connectors) frames[key].connectors = fit.connectors;
    }
    const f = frames[key];
    const line = f
      ? `${file.padEnd(26)} → ${f.part.padEnd(24)} p90 ${f.fit.p90.toFixed(3)} mm, covers ${(f.fit.coverage * 100).toFixed(0)}%` +
        `${f.connectors ? `, connectors ${f.connectors.matched}/${f.connectors.total}` : ""}${f.piece ? " (piece)" : ""}${f.mirrored ? " MIRRORED" : ""}${f.match === "geometry" ? " (by shape)" : f.match === "alias" ? " (alias)" : ""}`
      : `${file.padEnd(26)} ✗ ${unmapped[key]}`;
    console.log(line);
  }

  const sorted = <T>(o: Record<string, T>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true })));
  const out: StudioFrames = { formatVersion: 1, frames: sorted(frames), unmapped: sorted(unmapped) };
  mkdirSync(dirname(outFile), { recursive: true });
  // One entry per line keeps diffs readable.
  const block = (o: Record<string, unknown>) =>
    Object.entries(o)
      .map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`)
      .join(",\n");
  writeFileSync(outFile, `{\n "formatVersion": 1,\n "frames": {\n${block(out.frames)}\n },\n "unmapped": {\n${block(out.unmapped)}\n }\n}\n`);
  writeReport(out);
  console.log(`\n${Object.keys(out.frames).length} Studio parts mapped, ${Object.keys(out.unmapped).length} not; written to ${outFile}`);
}

function writeReport(out: StudioFrames) {
  const rows = Object.entries(out.frames);
  const poor = rows.filter(([, f]) => f.fit.p90 > FIT_P90 || (f.connectors && f.connectors.matched < f.connectors.total));
  const s: string[] = [];
  s.push("# Studio part frames", "");
  s.push("Generated by `pnpm studio:frames` (apps/web/tools/studio-frames.ts). Do not edit by hand.", "");
  s.push(
    "Each Studio part mesh is registered on our part mesh (48 axis rotations and mirrors, translation by ICP). " +
      "*p90*: 90% of Studio's surface lies within this distance of ours. *covers*: share of our surface within " +
      `${COVER_DIST} mm of Studio's. *connectors*: Studio hole and shaft axes (.conn) that land on one of our connectors.`,
    "",
  );
  s.push("## Summary", "", "| | count |", "|---|---:|");
  s.push(`| Studio parts mapped | ${rows.length} |`);
  s.push(`| by shape (name differs) | ${rows.filter(([, f]) => f.match === "geometry").length} |`);
  s.push(`| by alias (decided by hand) | ${rows.filter(([, f]) => f.match === "alias").length} |`);
  s.push(`| pieces of one of our parts | ${rows.filter(([, f]) => f.piece).length} |`);
  s.push(`| only a mirror image fits | ${rows.filter(([, f]) => f.mirrored).length} |`);
  s.push(`| loose fit or missing connectors | ${poor.length} |`);
  s.push(`| not mapped | ${Object.keys(out.unmapped).length} |`, "");
  const conn = rows.reduce((a, [, f]) => [a[0]! + (f.connectors?.matched ?? 0), a[1]! + (f.connectors?.total ?? 0)], [0, 0]);
  s.push(`Studio connector axes on our connectors: ${conn[0]} of ${conn[1]}.`, "");
  s.push("## Aliases", "", "| Studio file | part | why |", "|---|---|---|");
  for (const [k, a] of Object.entries(ALIASES)) s.push(`| ${k} | ${a.part} | ${a.why} |`);
  s.push("");
  if (Object.keys(out.unmapped).length) {
    s.push("## Not mapped", "", "| Studio file | reason |", "|---|---|");
    for (const [k, why] of Object.entries(out.unmapped)) s.push(`| ${k} | ${why} |`);
    s.push("");
  }
  s.push("## Mapped", "", "| Studio file | part | match | p90 mm | covers | connectors | note |", "|---|---|---|---:|---:|---:|---|");
  for (const [k, f] of rows) {
    const note = [f.piece ? "piece" : "", f.mirrored ? "mirror image" : "", f.fit.p90 > FIT_P90 ? "loose fit" : ""].filter(Boolean).join(", ");
    s.push(
      `| ${k} | ${f.part} | ${f.match} | ${f.fit.p90.toFixed(3)} | ${(f.fit.coverage * 100).toFixed(0)}% | ${f.connectors ? `${f.connectors.matched}/${f.connectors.total}` : "–"} | ${note} |`,
    );
  }
  mkdirSync(dirname(reportFile), { recursive: true });
  writeFileSync(reportFile, `${s.join("\n")}\n`);
}

await main();
