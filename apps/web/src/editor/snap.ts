// Connector snapping (ADR 0007): which connector under the pointer to attach
// to, and the transform that puts the moving part's connector there.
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

/** What the pointer is on: where the moving connector must go and which way. */
export interface TargetPick {
  connector: SnapConnector;
  /** World rotation of the target part, used to align the moving part to it. */
  frame: THREE.Quaternion;
  /** Point the moving connector's contact end goes to. */
  anchor: THREE.Vector3;
  /**
   * Hole target: points out of the hole mouth. Shaft target: the direction the
   * moving hole runs along the shaft from the anchor.
   */
  direction: THREE.Vector3;
  /** Distance along the ray. */
  t: number;
}

export interface PickOptions {
  /** Angle one pixel spans at the camera (radians). */
  pixelAngle: number;
  /** How far from the pointer a connector still snaps, in pixels. */
  tolerancePx: number;
  /** Nearest surface hit along the ray: connectors behind it are hidden. */
  maxT: number;
  /** Target kinds the moving part can attach to. */
  accepts: (kind: ConnectorKind) => boolean;
}

export interface TargetPart {
  connectors: SnapConnector[];
  frame: THREE.Quaternion;
}

/** Shaft ends within this distance (mm) snap the moving part to the end. */
const END_SNAP = 2;

/** The connector end nearest the pointer ray that the moving part can attach to. */
export function pickTarget(ray: THREE.Ray, parts: TargetPart[], o: PickOptions): TargetPick | null {
  const tolAngle = o.tolerancePx * o.pixelAngle;
  const found: { pick: TargetPick; angle: number }[] = [];
  const tmp = new THREE.Vector3();
  for (const part of parts) {
    for (const c of part.connectors) {
      if (!o.accepts(c.kind)) continue;
      if (!isShaft(c.kind)) {
        for (const which of [0, 1] as const) {
          const end = endOf(c, which);
          const outward = which === 0 ? c.axis.clone().negate() : c.axis.clone();
          if (outward.dot(ray.direction) > -0.05) continue; // mouth faces away
          const t = tmp.copy(end).sub(ray.origin).dot(ray.direction);
          if (t <= 0 || t > o.maxT + 1) continue;
          const dist = ray.distanceToPoint(end);
          const angle = dist / t;
          if (angle > tolAngle && dist > c.radius) continue;
          found.push({ pick: { connector: c, frame: part.frame, anchor: end, direction: outward, t }, angle });
        }
      } else {
        // Closest point on the shaft segment to the ray.
        const end = endOf(c, 1);
        const onRay = new THREE.Vector3();
        const onShaft = new THREE.Vector3();
        ray.distanceSqToSegment(c.start, end, onRay, onShaft);
        const t = onRay.clone().sub(ray.origin).dot(ray.direction);
        if (t <= 0 || t > o.maxT + c.radius + 1) continue;
        const dist = onRay.distanceTo(onShaft);
        const angle = Math.max(0, dist - c.radius) / t;
        if (angle > tolAngle) continue;
        const root = rootEnd(c);
        const rootPoint = endOf(c, root);
        const tip = endOf(c, root === 0 ? 1 : 0);
        const toTip = tip.clone().sub(rootPoint).normalize();
        let s = onShaft.distanceTo(rootPoint);
        let direction = toTip;
        if (s < END_SNAP) s = 0;
        else if (s > c.length - END_SNAP) {
          // At the tip the moving part ends flush with it, running back along the shaft.
          s = c.length;
          direction = toTip.clone().negate();
        } else s = Math.round(s * 2) / 2;
        found.push({ pick: { connector: c, frame: part.frame, anchor: rootPoint.clone().addScaledVector(toTip, s), direction, t }, angle });
      }
    }
  }
  if (!found.length) return null;
  // Nearest to the pointer, but prefer what is in front: aligned holes in a
  // stack all line up with the pointer, and the top one is meant.
  const tMin = Math.min(...found.map((f) => f.pick.t));
  let best = found[0]!;
  let bestScore = Infinity;
  for (const f of found) {
    const score = f.angle / tolAngle + (f.pick.t - tMin) / 10;
    if (score < bestScore) {
      bestScore = score;
      best = f;
    }
  }
  return best.pick;
}

/** The 24 rotations that map coordinate axes onto coordinate axes. */
export const CUBE_ROTATIONS: THREE.Quaternion[] = (() => {
  const out: THREE.Quaternion[] = [];
  const axes = [0, 1, 2];
  const perms = [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ];
  for (const p of perms)
    for (let s = 0; s < 8; s++) {
      const signs = axes.map((i) => ((s >> i) & 1 ? -1 : 1));
      const m = new THREE.Matrix4();
      const e = new Array(16).fill(0);
      for (let col = 0; col < 3; col++) e[col * 4 + p[col]!] = signs[col]!;
      e[15] = 1;
      m.fromArray(e);
      if (m.determinant() > 0) out.push(new THREE.Quaternion().setFromRotationMatrix(m));
    }
  return out;
})();

export interface SnapState {
  /** Which compatible moving connector to use (cycles). */
  active: number;
  /** Use the other end of the moving connector. */
  flip: boolean;
  /** Extra rotation steps about the connection axis. */
  spin: number;
  /** Degrees per spin step. */
  spinStep: number;
}

export interface SnapResult {
  /** New world transform of the moving unit's frame. */
  matrix: THREE.Matrix4;
  moving: SnapConnector;
  mating: Mating;
}

/** Rotation closeness: 1 for equal, 0 for opposite. */
const closeness = (a: THREE.Quaternion, b: THREE.Quaternion) => Math.abs(a.dot(b));

/**
 * Rotation that turns local direction `d` into world direction `n`, aligned to
 * the target frame when possible and otherwise as close to `pref` as it can be.
 */
function orient(d: THREE.Vector3, n: THREE.Vector3, frame: THREE.Quaternion, pref: THREE.Quaternion): { q: THREE.Quaternion; score: number } {
  let best: THREE.Quaternion | null = null;
  let bestScore = -1;
  const v = new THREE.Vector3();
  for (const c of CUBE_ROTATIONS) {
    const q = frame.clone().multiply(c);
    if (v.copy(d).applyQuaternion(q).dot(n) < 0.999) continue;
    const score = closeness(q, pref);
    if (score > bestScore + 1e-9) {
      bestScore = score;
      best = q;
    }
  }
  if (best) return { q: best, score: bestScore };
  const current = d.clone().applyQuaternion(pref);
  const q = new THREE.Quaternion().setFromUnitVectors(current, n).multiply(pref);
  return { q, score: closeness(q, pref) - 0.5 };
}

/**
 * Where the moving unit goes so that one of its connectors (in the unit's own
 * frame) attaches to the target. `pref` is the unit's rotation when the drag
 * started; the result keeps as close to it as the attachment allows.
 */
export function solveSnap(moving: SnapConnector[], pref: THREE.Quaternion, target: TargetPick, state: SnapState): SnapResult | null {
  const options = moving.filter((c) => mating(c.kind, target.connector.kind));
  if (!options.length) return null;
  const c = options[((state.active % options.length) + options.length) % options.length]!;
  const mode = mating(c.kind, target.connector.kind)!;
  // Each candidate: the moving connector's contact point and the local
  // direction that must line up with `want`.
  const want = mode === "insert" ? target.direction.clone().negate() : target.direction.clone();
  const candidates = ([0, 1] as const).map((which) => {
    const point = endOf(c, which);
    const into = which === 0 ? c.axis.clone() : c.axis.clone().negate();
    return { point, into, ...orient(into, want, target.frame, pref) };
  });
  let pick: (typeof candidates)[number];
  if (mode === "insert") {
    // The shaft goes in root first; flipping uses the tip.
    const root = rootEnd(c);
    pick = candidates[state.flip ? 1 - root : root]!;
  } else {
    const best = candidates[0]!.score >= candidates[1]!.score - 1e-9 ? 0 : 1;
    pick = candidates[state.flip ? 1 - best : best]!;
  }
  const spin = new THREE.Quaternion().setFromAxisAngle(want, THREE.MathUtils.degToRad(state.spin * state.spinStep));
  const q = spin.multiply(pick.q);
  const position = target.anchor.clone().sub(pick.point.clone().applyQuaternion(q));
  return { matrix: new THREE.Matrix4().compose(position, q, new THREE.Vector3(1, 1, 1)), moving: c, mating: mode };
}

/** Index of the moving connector nearest a point (the grab point), among those of `kinds`. */
export function nearestConnector(moving: SnapConnector[], point: THREE.Vector3): SnapConnector | null {
  let best: SnapConnector | null = null;
  let d = Infinity;
  const line = new THREE.Line3();
  const tmp = new THREE.Vector3();
  for (const c of moving) {
    line.set(c.start, endOf(c, 1));
    const dist = line.closestPointToPoint(point, true, tmp).distanceTo(point);
    if (dist < d) {
      d = dist;
      best = c;
    }
  }
  return best;
}
