// Connector snapping (ADR 0007, revised): the feel of the owner's earlier
// MATRIX builder. The moving part follows the pointer freely; when one of its
// connectors comes within SNAP_RADIUS of a compatible connector whose axis is
// already parallel, the part jumps there by translation only, never turning.
// Among the candidates, the pose that lines up the most connectors wins.
// Pure maths on THREE vectors, no scene access, so it is unit-tested.

import * as THREE from "three";
import type { ConnectorKind } from "../parts/partFile";

type Family = "4" | "3" | "2" | "6" | "8" | "tt" | "servo";
interface KindInfo {
  family: Family;
  shaft: boolean;
  /** D-shaped: a round shaft does not fit a D bore. */
  d?: boolean;
}

const KINDS: Record<ConnectorKind, KindInfo> = {
  hole_m4: { family: "4", shaft: false },
  hole_pin: { family: "4", shaft: false },
  bore_d4: { family: "4", shaft: false, d: true },
  shaft4: { family: "4", shaft: true },
  shaft_d4: { family: "4", shaft: true, d: true },
  hole_m3: { family: "3", shaft: false },
  hole_m3_tapped: { family: "3", shaft: false },
  shaft3: { family: "3", shaft: true },
  hole_m2: { family: "2", shaft: false },
  shaft2: { family: "2", shaft: true },
  bore6: { family: "6", shaft: false },
  bore_d6: { family: "6", shaft: false, d: true },
  shaft6: { family: "6", shaft: true },
  shaft_d6: { family: "6", shaft: true, d: true },
  bore8: { family: "8", shaft: false },
  shaft8: { family: "8", shaft: true },
  tt_bore: { family: "tt", shaft: false },
  tt_shaft: { family: "tt", shaft: true },
  servo_bore: { family: "servo", shaft: false },
  servo_shaft: { family: "servo", shaft: true },
};

export const isShaft = (kind: ConnectorKind) => KINDS[kind].shaft;
export const familyOf = (kind: ConnectorKind): string => KINDS[kind].family;

/**
 * How a moving connector attaches to a target connector:
 * - "flush": hole on hole, coaxial, faces touching (beam on beam);
 * - "insert": the moving shaft goes into the target hole (screw into a hole);
 * - "slide": the moving hole slides onto the target shaft (wheel onto a motor shaft).
 */
export type Mating = "flush" | "insert" | "slide";

export function mating(moving: ConnectorKind, target: ConnectorKind): Mating | null {
  const m = KINDS[moving];
  const t = KINDS[target];
  if (m.family !== t.family) return null;
  if (!m.shaft && !t.shaft) return "flush";
  if (m.shaft && t.shaft) return null;
  const [shaft, hole] = m.shaft ? [m, t] : [t, m];
  if (hole.d && !shaft.d) return null;
  return m.shaft ? "insert" : "slide";
}

/** A connector in some frame (world for targets, the moving unit's frame for moving ones). */
export interface SnapConnector {
  id: string;
  kind: ConnectorKind;
  start: THREE.Vector3;
  /** Unit vector; the connector spans `length` from `start`. */
  axis: THREE.Vector3;
  length: number;
  radius: number;
  /** Centre of the part's bounding box, same frame: tells a shaft's root from its tip. */
  center: THREE.Vector3;
}

export const endOf = (c: SnapConnector, which: 0 | 1) => (which === 0 ? c.start.clone() : c.start.clone().addScaledVector(c.axis, c.length));

/** End 0 or 1 of a shaft that sits in the part (the other is the tip). */
export function rootEnd(c: SnapConnector): 0 | 1 {
  return endOf(c, 0).distanceToSquared(c.center) <= endOf(c, 1).distanceToSquared(c.center) ? 0 : 1;
}

export function transformConnector(c: SnapConnector, m: THREE.Matrix4): SnapConnector {
  const end = endOf(c, 1).applyMatrix4(m);
  const start = c.start.clone().applyMatrix4(m);
  const length = end.distanceTo(start);
  return { ...c, start, axis: length > 1e-9 ? end.sub(start).divideScalar(length) : c.axis.clone().transformDirection(m), length, center: c.center.clone().applyMatrix4(m) };
}


/** Less than half the 8 mm hole pitch, so a part never hesitates between two neighbouring holes. */
export const SNAP_RADIUS = 6;
/** A connector counts as lined up when its seat is this close after the snap. */
export const ALIGN_TOL = 0.5;
/** Axes count as parallel within this angle. */
export const PARALLEL_COS = Math.cos(THREE.MathUtils.degToRad(2));
/** Grid of the spatial index: the hole pitch. */
const CELL = 8;
/** Only the nearest candidates get the (costly) multi-connector count. */
const MAX_SCORED = 24;
/** A sliding part snaps flush with a shaft end this close. */
const END_SNAP = 2;

/** A target connector in world space, tagged with the item it belongs to. */
export interface TargetConnector extends SnapConnector {
  owner: string;
}

/**
 * Target connectors in an 8 mm grid, built once when a drag starts (the
 * targets do not move during it).
 */
export class SnapIndex {
  /** Cell hash → indices of the targets crossing that cell (hash clashes only add candidates). */
  private cells = new Map<number, number[]>();
  private stamp: Uint32Array;
  private query = 0;

  constructor(readonly targets: readonly TargetConnector[]) {
    this.stamp = new Uint32Array(targets.length);
    const end = new THREE.Vector3();
    targets.forEach((t, i) => {
      end.copy(t.start).addScaledVector(t.axis, t.length);
      forEachCell(t.start, end, 0, (key) => {
        const list = this.cells.get(key);
        if (list) list.push(i);
        else this.cells.set(key, [i]);
      });
    });
  }

  /** Targets that may lie within `r` of the segment a–b. */
  near(a: THREE.Vector3, b: THREE.Vector3, r: number): TargetConnector[] {
    const q = ++this.query;
    const out: TargetConnector[] = [];
    forEachCell(a, b, r, (key) => {
      const list = this.cells.get(key);
      if (!list) return;
      for (const i of list) {
        if (this.stamp[i] === q) continue;
        this.stamp[i] = q;
        out.push(this.targets[i]!);
      }
    });
    return out;
  }
}

const cellKey = (x: number, y: number, z: number) => Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791);

function forEachCell(a: THREE.Vector3, b: THREE.Vector3, r: number, fn: (key: number) => void) {
  if (!(Number.isFinite(a.x) && Number.isFinite(a.y) && Number.isFinite(a.z) && Number.isFinite(b.x) && Number.isFinite(b.y) && Number.isFinite(b.z))) return;
  const x0 = Math.floor((Math.min(a.x, b.x) - r) / CELL);
  const x1 = Math.floor((Math.max(a.x, b.x) + r) / CELL);
  const y0 = Math.floor((Math.min(a.y, b.y) - r) / CELL);
  const y1 = Math.floor((Math.max(a.y, b.y) + r) / CELL);
  const z0 = Math.floor((Math.min(a.z, b.z) - r) / CELL);
  const z1 = Math.floor((Math.max(a.z, b.z) + r) / CELL);
  // A degenerate (huge) box would mean a broken transform: give up rather than spin.
  if ((x1 - x0 + 1) * (y1 - y0 + 1) * (z1 - z0 + 1) > 20000) return;
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) fn(cellKey(x, y, z));
}

/**
 * The translation that seats moving connector `m` on target `t`, both in
 * world space with parallel axes, or null when they cannot mate.
 * - flush (hole on hole): coaxial, the moving hole ends where the target hole begins;
 * - insert (moving shaft into hole): coaxial; a screw's head side rests on the
 *   face it enters through; a plain shaft keeps its depth unless its end is near;
 * - slide (moving hole onto shaft): coaxial, keeping its place along the shaft,
 *   flush with a shaft end when close.
 */
export function seat(m: SnapConnector, t: SnapConnector): THREE.Vector3 | null {
  const how = mating(m.kind, t.kind);
  if (!how) return null;
  const u = t.axis;
  const w = t.start.clone().sub(m.start);
  const lateral = w.clone().addScaledVector(u, -w.dot(u));
  const a = -w.dot(u); // moving start along the target axis, target start = 0
  const b = a + m.axis.dot(u) * m.length;
  const [lo, hi] = a <= b ? [a, b] : [b, a];
  const L = t.length;
  let axial: number;
  if (how === "flush") {
    const below = -hi;
    const above = L - lo;
    axial = Math.abs(below) <= Math.abs(above) ? below : above;
  } else if (how === "insert") {
    const root = rootEnd(m) === 0 ? a : b;
    const tip = root === a ? b : a;
    const seatAt = (tip >= root ? 0 : L) - root;
    // A screw (the part's middle sits off the shaft's middle, towards the head)
    // always rests on its head; a plain shaft keeps its depth unless an end is near.
    const mid = m.start.clone().addScaledVector(m.axis, m.length / 2);
    const headed = Math.abs(m.center.clone().sub(mid).dot(m.axis)) > 0.5;
    if (headed || Math.abs(seatAt) <= SNAP_RADIUS || hi - lo < L) axial = seatAt;
    else axial = clamp(0, L - hi, -lo);
  } else {
    const min = -lo;
    const max = L - hi;
    if (min > max) axial = (min + max) / 2;
    else {
      axial = clamp(0, min, max);
      if (axial - min < END_SNAP) axial = min;
      else if (max - axial < END_SNAP) axial = max;
    }
  }
  return lateral.addScaledVector(u, axial);
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export interface SnapPair {
  moving: SnapConnector;
  target: TargetConnector;
}

export interface SnapCandidate {
  /** World transform to apply on top of the free pose. */
  delta: THREE.Matrix4;
  /** The pair that produced it. */
  primary: SnapPair;
  /** Every pair lined up by it, the primary included. */
  pairs: SnapPair[];
  /** How far the snap moved the part (mm). */
  distance: number;
  /** Turn applied (degrees): always 0 unless rotation is allowed. */
  turn: number;
  score: number;
}

export interface SnapOptions {
  radius?: number;
  /** Ctrl while dragging: allow turning the part so the axes line up. */
  allowRotation?: boolean;
  /**
   * The view ray's direction: distance then counts across the screen only, and
   * the snap may move the part up to `maxDepth` along the ray, so what looks
   * lined up on screen snaps even when the drag plane sits at another depth.
   */
  depthAxis?: THREE.Vector3;
  maxDepth?: number;
  /** Where the user is aiming (grabbed point, touching point): its nearest connectors search in depth. */
  focus?: THREE.Vector3;
}

/** Moving connectors nearest the focus that also search along the view ray. */
const DEPTH_SEARCHERS = 16;

/**
 * Best snap for the moving connectors (world space, at the free pose), or
 * null. Candidates come from every moving connector within reach of a
 * compatible, parallel target; each is scored by how many connectors it lines
 * up (×100) minus its distance (×10) and turn.
 */
export function findSnap(moving: readonly SnapConnector[], index: SnapIndex, options: SnapOptions = {}): SnapCandidate | null {
  const radius = options.radius ?? SNAP_RADIUS;
  interface Viable {
    pair: SnapPair;
    delta: THREE.Matrix4;
    distance: number;
    turn: number;
    depth: number;
  }
  const viable: Viable[] = [];
  const D = options.depthAxis;
  const maxDepth = D ? (options.maxDepth ?? 48) : 0;
  const focus = options.focus;
  const searchers = new Set(
    D && focus
      ? [...moving].sort((p, q) => midOf(p).distanceToSquared(focus) - midOf(q).distanceToSquared(focus)).slice(0, DEPTH_SEARCHERS)
      : [],
  );
  for (const m of moving) {
    const end = endOf(m, 1);
    const deep = searchers.has(m);
    const candidates = deep ? index.near(m.start.clone().addScaledVector(D!, -maxDepth), end.clone().addScaledVector(D!, maxDepth), radius) : index.near(m.start, end, radius);
    for (const t of candidates) {
      if (!mating(m.kind, t.kind)) continue;
      const cos = m.axis.dot(t.axis);
      let mm = m;
      let rot: THREE.Matrix4 | null = null;
      let turn = 0;
      if (Math.abs(cos) < PARALLEL_COS) {
        if (!options.allowRotation) continue;
        const want = cos >= 0 ? t.axis : t.axis.clone().negate();
        const q = new THREE.Quaternion().setFromUnitVectors(m.axis, want);
        const pivot = m.start.clone().addScaledVector(m.axis, m.length / 2);
        rot = new THREE.Matrix4().makeTranslation(pivot.x, pivot.y, pivot.z).multiply(new THREE.Matrix4().makeRotationFromQuaternion(q)).multiply(new THREE.Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z));
        mm = transformConnector(m, rot);
        turn = THREE.MathUtils.radToDeg(2 * Math.acos(Math.min(1, Math.abs(q.w))));
      }
      const d = seat(mm, t);
      if (!d) continue;
      let distance = d.length();
      let depth = 0;
      if (D) {
        depth = Math.abs(d.dot(D));
        distance = Math.sqrt(Math.max(0, distance * distance - depth * depth));
        if (!deep && depth > radius) continue;
        if (depth > maxDepth) continue;
      }
      if (distance > radius) continue;
      const delta = new THREE.Matrix4().makeTranslation(d.x, d.y, d.z);
      if (rot) delta.multiply(rot);
      viable.push({ pair: { moving: m, target: t }, delta, distance, turn, depth });
    }
  }
  if (!viable.length) return null;
  const cost = (v: Viable) => v.distance + v.turn / 10 + v.depth / 20;
  viable.sort((x, y) => cost(x) - cost(y));

  let best: SnapCandidate | null = null;
  for (const v of viable.slice(0, MAX_SCORED)) {
    const pairs = alignedPairs(moving, v.delta, index);
    if (!pairs.some((p) => p.moving === v.pair.moving)) pairs.unshift(v.pair);
    // Nearer the camera wins over hidden ones behind, by a little.
    const score = pairs.length * 100 - v.distance * 10 - v.turn - v.depth * 0.5;
    if (!best || score > best.score + 1e-9) best = { delta: v.delta, primary: v.pair, pairs, distance: v.distance, turn: v.turn, score };
  }
  return best;
}

const midOf = (c: SnapConnector) => c.start.clone().addScaledVector(c.axis, c.length / 2);

/**
 * The hole opening the ray passes through, nearest the eye and not behind
 * `maxT`: pointing at a hole sees through it, so its mouth stands in for the
 * surface (point, and outward normal) when placing a part.
 */
export function mouthUnderRay(ray: THREE.Ray, targets: readonly SnapConnector[], maxT = Infinity): { point: THREE.Vector3; normal: THREE.Vector3; t: number } | null {
  let best: { point: THREE.Vector3; normal: THREE.Vector3; t: number } | null = null;
  const p = new THREE.Vector3();
  for (const c of targets) {
    if (isShaft(c.kind)) continue;
    for (const which of [0, 1] as const) {
      const normal = which === 0 ? c.axis.clone().negate() : c.axis.clone();
      if (normal.dot(ray.direction) > -0.2) continue;
      const end = endOf(c, which);
      const t = p.copy(end).sub(ray.origin).dot(ray.direction);
      if (t <= 0 || t > maxT + 2 || (best && t >= best.t)) continue;
      if (ray.distanceSqToPoint(end) > c.radius * c.radius) continue;
      best = { point: end, normal, t };
    }
  }
  return best;
}

/** Connectors lined up once `delta` is applied: each target and each moving connector counted once. */
function alignedPairs(moving: readonly SnapConnector[], delta: THREE.Matrix4, index: SnapIndex): SnapPair[] {
  const taken = new Set<TargetConnector>();
  const pairs: SnapPair[] = [];
  for (const m of moving) {
    const mm = transformConnector(m, delta);
    let best: { t: TargetConnector; err: number } | null = null;
    for (const t of index.near(mm.start, endOf(mm, 1), ALIGN_TOL + 0.01)) {
      if (taken.has(t) || !mating(mm.kind, t.kind) || Math.abs(mm.axis.dot(t.axis)) < PARALLEL_COS) continue;
      const d = seat(mm, t);
      if (!d) continue;
      const err = d.length();
      if (err <= ALIGN_TOL && (!best || err < best.err)) best = { t, err };
    }
    if (best) {
      taken.add(best.t);
      pairs.push({ moving: m, target: best.t });
    }
  }
  return pairs;
}

/**
 * Where a part being placed touches the surface under the pointer: the end of
 * its connector that faces the surface (axis along the normal) nearest the
 * part's middle, or else the part's lowest point along the normal. `skip`
 * picks a further connector (C key cycles).
 */
export function anchorFor(connectors: readonly SnapConnector[], box: THREE.Box3, normal: THREE.Vector3, skip = 0): { point: THREE.Vector3; connector: SnapConnector | null } {
  const center = box.getCenter(new THREE.Vector3());
  const along = connectors
    .filter((c) => Math.abs(c.axis.dot(normal)) >= PARALLEL_COS)
    .sort((p, q) => p.start.clone().addScaledVector(p.axis, p.length / 2).distanceToSquared(center) - q.start.clone().addScaledVector(q.axis, q.length / 2).distanceToSquared(center));
  if (along.length) {
    const c = along[skip % along.length]!;
    const e0 = endOf(c, 0);
    const e1 = endOf(c, 1);
    return { point: e0.dot(normal) <= e1.dot(normal) ? e0 : e1, connector: c };
  }
  // Lowest corner along the normal, under the middle.
  const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => new THREE.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z));
  const depth = Math.min(...corners.map((p) => p.dot(normal)));
  return { point: center.clone().addScaledVector(normal, depth - center.dot(normal)), connector: null };
}
