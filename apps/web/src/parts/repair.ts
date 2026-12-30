// Fixes what OpenCascade leaves wrong in STEP files exported as surfaces
// instead of solids (SolidWorks SHELL_BASED_SURFACE_MODEL), before the bodies
// are grouped by colour: open shells may face inwards, which hides their
// outside, and colours styled on the shells are not reported at all.

import type { OcctResult, Rgb } from "occt-import-js";

type Mesh = OcctResult["meshes"][number];
type P3 = [number, number, number];
interface Box {
  min: P3;
  max: P3;
}

function boxOf(meshes: Mesh[]): Box {
  const box: Box = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  for (const m of meshes) {
    const p = m.attributes.position.array;
    for (let i = 0; i < p.length; i++) {
      const k = i % 3;
      box.min[k] = Math.min(box.min[k]!, p[i]!);
      box.max[k] = Math.max(box.max[k]!, p[i]!);
    }
  }
  return box;
}

const center = (b: Box): P3 => [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];

/** Whether some edge has a triangle on one side only. */
function isOpen(m: Mesh): boolean {
  const p = m.attributes.position.array;
  const x = m.index.array;
  const ids = new Map<string, number>();
  const id = (v: number) => {
    const key = `${Math.round(p[v * 3]! * 1e3)},${Math.round(p[v * 3 + 1]! * 1e3)},${Math.round(p[v * 3 + 2]! * 1e3)}`;
    let i = ids.get(key);
    if (i === undefined) ids.set(key, (i = ids.size));
    return i;
  };
  const at = Array.from({ length: p.length / 3 }, (_, v) => id(v));
  const edges = new Set<number>();
  const n = ids.size;
  for (let t = 0; t < x.length; t += 3) for (let k = 0; k < 3; k++) edges.add(at[x[t + k]!]! * n + at[x[t + ((k + 1) % 3)]!]!);
  for (const e of edges) if (!edges.has((e % n) * n + Math.floor(e / n))) return true;
  return false;
}

/** Volume enclosed between the triangles and a point: negative when they face it. */
function volumeAbout(m: Mesh, o: P3): number {
  const p = m.attributes.position.array;
  const x = m.index.array;
  let sum = 0;
  for (let t = 0; t < x.length; t += 3) {
    const [a, b, c] = [x[t]! * 3, x[t + 1]! * 3, x[t + 2]! * 3] as P3;
    const ax = p[a]! - o[0], ay = p[a + 1]! - o[1], az = p[a + 2]! - o[2];
    const bx = p[b]! - o[0], by = p[b + 1]! - o[1], bz = p[b + 2]! - o[2];
    const cx = p[c]! - o[0], cy = p[c + 1]! - o[1], cz = p[c + 2]! - o[2];
    sum += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
  }
  return sum / 6;
}

function flip(m: Mesh) {
  const x = m.index.array as number[];
  for (let t = 0; t < x.length; t += 3) [x[t + 1], x[t + 2]] = [x[t + 2]!, x[t + 1]!];
  const n = m.attributes.normal?.array as number[] | undefined;
  if (n) for (let i = 0; i < n.length; i++) n[i] = -n[i]!;
}

/**
 * Turns open shells that face inwards. A shell around some space is judged by
 * its own volume; a nearly flat one should face away from the part's middle.
 * Closed bodies are left alone: OpenCascade already orients them.
 */
export function orientShells(result: OcctResult): number {
  const middle = center(boxOf(result.meshes));
  let flipped = 0;
  for (const m of result.meshes) {
    if (m.index.array.length === 0 || !isOpen(m)) continue;
    const box = boxOf([m]);
    const size = (box.max[0] - box.min[0]) * (box.max[1] - box.min[1]) * (box.max[2] - box.min[2]);
    const own = volumeAbout(m, center(box));
    if ((Math.abs(own) > 0.05 * size ? own : volumeAbout(m, middle)) < 0) {
      flip(m);
      flipped++;
    }
  }
  return flipped;
}

/** The colour (sRGB) of a STEP file that uses only one, else null. */
export function onlyColor(step: Uint8Array): Rgb | null {
  const found = new Map<string, Rgb>();
  for (const m of new TextDecoder("latin1").decode(step).matchAll(/COLOUR_RGB\s*\(\s*'[^']*'\s*,\s*([\d.eE+-]+)\s*,\s*([\d.eE+-]+)\s*,\s*([\d.eE+-]+)\s*\)/g)) {
    found.set(m.slice(1).join(), [Number(m[1]), Number(m[2]), Number(m[3])]);
    if (found.size > 1) return null;
  }
  return [...found.values()][0] ?? null;
}

interface Paint {
  /** Bodies that lie inside this box (mm, STEP frame)… */
  min: P3;
  max: P3;
  /** …get this sRGB colour. */
  color: Rgb;
}

const MATRIX_BLUE: Rgb = [0.24, 0.32, 0.72];
const EVERYWHERE = 1e6;

/**
 * Colours for parts whose STEP file has none of the product's: the TT encoder
 * motor (METT-MG001) was exported in CAD grey, the product is blue with a
 * white logo and a metal shaft. The first box that holds a body wins.
 */
const PAINT: Record<string, Paint[]> = {
  "DC-Motor-Encorder-logo": [
    { min: [-54, -4, 1.95], max: [-22, 7, 2.05], color: [1, 1, 1] },
    { min: [-51.2, -18.5, -12.9], max: [-43.8, 18.5, -5.6], color: [0.776, 0.757, 0.745] },
    { min: [-EVERYWHERE, -EVERYWHERE, -EVERYWHERE], max: [EVERYWHERE, EVERYWHERE, EVERYWHERE], color: MATRIX_BLUE },
  ],
};

/** sRGB colour of a body from the paint table, if its part is in it. */
export function paintOf(name: string, mesh: Mesh): Rgb | undefined {
  const paints = PAINT[name];
  if (!paints || mesh.index.array.length === 0) return undefined;
  const b = boxOf([mesh]);
  return paints.find((p) => [0, 1, 2].every((k) => b.min[k]! >= p.min[k]! && b.max[k]! <= p.max[k]!))?.color;
}
