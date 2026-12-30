// Collision check (ADR 0010): parts whose solids share volume. Faces that only
// touch (a beam on a beam, a screw head on a plate) are not collisions, so the
// test samples points just inside each part's surface and asks whether they
// are also inside the other part (ray parity against its BVH). Parts joined by
// a shaft in a hole are skipped by the caller: a screw sits in its hole.
// Runs in time slices so a large model never blocks the page.

import * as THREE from "three";
import { MeshBVH } from "three-mesh-bvh";

export interface CollideMesh {
  primitives: { geometry: THREE.BufferGeometry }[];
  box: THREE.Box3;
}

export interface CollidePart {
  key: string;
  part: string;
  matrix: THREE.Matrix4;
}

/** Points are taken this far inside a surface (mm): shallower overlaps are tolerated. */
const INSET = 0.3;
/** Boxes are shrunk by this before the coarse test, so face contact does not count (mm). */
const SHRINK = 0.15;
const DIRS = [new THREE.Vector3(0.31, 0.83, 0.46).normalize(), new THREE.Vector3(-0.71, 0.13, 0.69).normalize()];

interface Samples {
  /** Local points, already moved INSET inside the surface. */
  points: Float32Array;
  count: number;
}
const sampleCache = new WeakMap<CollideMesh, Samples>();

const bvhOf = (g: THREE.BufferGeometry): MeshBVH => (g.boundsTree as MeshBVH | undefined) ?? (g.boundsTree = new MeshBVH(g));

/** Deterministic pseudo-random numbers, so a check gives the same answer every time. */
function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Points spread over the surface by area, about one per 2.5 mm², 64 to 1500 of them. */
function samplesOf(mesh: CollideMesh): Samples {
  const cached = sampleCache.get(mesh);
  if (cached) return cached;
  const tris: { g: THREE.BufferGeometry; i: number }[] = [];
  const areas: number[] = [];
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  const vertex = (g: THREE.BufferGeometry, i: number, k: number, out: THREE.Vector3) => out.fromBufferAttribute(g.getAttribute("position") as THREE.BufferAttribute, g.index ? g.index.getX(i * 3 + k) : i * 3 + k);
  let total = 0;
  for (const { geometry: g } of mesh.primitives) {
    const n = (g.index ? g.index.count : g.getAttribute("position").count) / 3;
    for (let i = 0; i < n; i++) {
      vertex(g, i, 0, a);
      vertex(g, i, 1, b);
      vertex(g, i, 2, c);
      const area = b.sub(a).cross(c.sub(a)).length() / 2;
      if (area < 1e-9) continue;
      total += area;
      tris.push({ g, i });
      areas.push(total);
    }
  }
  const count = tris.length ? Math.max(64, Math.min(1500, Math.round(total / 2.5))) : 0;
  const points = new Float32Array(count * 3);
  const rand = rng(tris.length * 7919 + Math.round(total));
  const p = new THREE.Vector3();
  const nrm = new THREE.Vector3();
  const vn = new THREE.Vector3();
  for (let s = 0; s < count; s++) {
    const target = rand() * total;
    let lo = 0;
    let hi = areas.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (areas[mid]! < target) lo = mid + 1;
      else hi = mid;
    }
    const { g, i } = tris[lo]!;
    vertex(g, i, 0, a);
    vertex(g, i, 1, b);
    vertex(g, i, 2, c);
    let u = rand();
    let v = rand();
    if (u + v > 1) {
      u = 1 - u;
      v = 1 - v;
    }
    p.copy(a).addScaledVector(b.clone().sub(a), u).addScaledVector(c.clone().sub(a), v);
    nrm.copy(b).sub(a).cross(c.clone().sub(a)).normalize();
    // Outward according to the vertex normals, whatever the winding.
    const normals = g.getAttribute("normal") as THREE.BufferAttribute | undefined;
    if (normals) {
      vn.set(0, 0, 0);
      for (let k = 0; k < 3; k++) vn.add(new THREE.Vector3().fromBufferAttribute(normals, g.index ? g.index.getX(i * 3 + k) : i * 3 + k));
      if (vn.dot(nrm) < 0) nrm.negate();
    }
    p.addScaledVector(nrm, -INSET).toArray(points, s * 3);
  }
  const out = { points, count };
  sampleCache.set(mesh, out);
  return out;
}

const ray = new THREE.Ray();
/** Inside a closed mesh: an odd number of crossings, along two directions. */
function inside(mesh: CollideMesh, p: THREE.Vector3): boolean {
  if (!mesh.box.containsPoint(p)) return false;
  for (const d of DIRS) {
    ray.origin.copy(p);
    ray.direction.copy(d);
    let n = 0;
    for (const prim of mesh.primitives) n += bvhOf(prim.geometry).raycast(ray, THREE.DoubleSide).length;
    if (n % 2 === 0) return false;
  }
  return true;
}

/** At most this many points per part and pair are tested, spread over the overlap. */
const MAX_TESTED = 160;

/** Points of `a` inside `b`, among those in the overlap box `o`. */
function intrudes(a: { mesh: CollideMesh; matrix: THREE.Matrix4 }, b: { mesh: CollideMesh; matrix: THREE.Matrix4 }, o: THREE.Box3): boolean {
  const s = samplesOf(a.mesh);
  const toB = b.matrix.clone().invert().multiply(a.matrix);
  const w = new THREE.Vector3();
  const candidates: number[] = [];
  for (let i = 0; i < s.count; i++) {
    w.fromArray(s.points, i * 3).applyMatrix4(a.matrix);
    if (o.containsPoint(w)) candidates.push(i);
  }
  const stride = Math.max(1, candidates.length / MAX_TESTED);
  const p = new THREE.Vector3();
  const q = new THREE.Vector3();
  let found = 0;
  for (let k = 0; k < candidates.length; k += stride) {
    const i = candidates[Math.floor(k)]!;
    p.fromArray(s.points, i * 3);
    // Inside the other part first: most points are not, which ends the test early.
    if (!inside(b.mesh, q.copy(p).applyMatrix4(toB))) continue;
    // A part thinner than twice the inset would put the point outside itself.
    if (!inside(a.mesh, p)) continue;
    if (++found >= 2) return true;
  }
  return found === 1 && candidates.length < 6;
}

/** Whether two placed parts share volume (deeper than the inset). */
export function partsOverlap(a: { mesh: CollideMesh; matrix: THREE.Matrix4 }, b: { mesh: CollideMesh; matrix: THREE.Matrix4 }): boolean {
  const o = a.mesh.box.clone().applyMatrix4(a.matrix).intersect(b.mesh.box.clone().applyMatrix4(b.matrix));
  if (o.isEmpty()) return false;
  o.expandByScalar(INSET);
  return intrudes(a, b, o) || intrudes(b, a, o);
}

/**
 * Pairs of parts that collide. `skip` leaves out pairs known to fit together
 * (joined parts). Yields to the page every few milliseconds; stops early when
 * `signal` is aborted (then returns what it found so far).
 */
export async function findCollisions(
  parts: readonly CollidePart[],
  meshOf: (part: string) => Promise<CollideMesh | null>,
  skip: (a: string, b: string) => boolean,
  signal?: AbortSignal,
): Promise<[string, string][]> {
  const meshes = new Map<string, CollideMesh | null>();
  await Promise.all([...new Set(parts.map((p) => p.part))].map(async (id) => meshes.set(id, await meshOf(id).catch(() => null))));
  const entries = parts.flatMap((p) => {
    const mesh = meshes.get(p.part);
    if (!mesh) return [];
    const box = mesh.box.clone().applyMatrix4(p.matrix).expandByScalar(-SHRINK);
    return box.isEmpty() ? [] : [{ ...p, mesh, box }];
  });
  entries.sort((x, y) => x.box.min.x - y.box.min.x);
  const out: [string, string][] = [];
  let last = performance.now();
  for (let i = 0; i < entries.length; i++) {
    const a = entries[i]!;
    for (let j = i + 1; j < entries.length; j++) {
      const b = entries[j]!;
      if (b.box.min.x > a.box.max.x) break;
      if (!a.box.intersectsBox(b.box) || skip(a.key, b.key)) continue;
      if (partsOverlap(a, b)) out.push([a.key, b.key]);
      if (performance.now() - last > 8) {
        await new Promise((r) => setTimeout(r, 0));
        if (signal?.aborted) return out;
        last = performance.now();
      }
    }
  }
  return out;
}
