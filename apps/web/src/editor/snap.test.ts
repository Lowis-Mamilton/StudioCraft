import * as THREE from "three";
import { describe, expect, it } from "vitest";
import type { ConnectorKind } from "../parts/partFile";
import { CUBE_ROTATIONS, mating, pickTarget, type PickOptions, solveSnap, type SnapConnector, type SnapState, type TargetPart } from "./snap";

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const conn = (kind: ConnectorKind, start: THREE.Vector3, axis: THREE.Vector3, length: number, center = v(0, 0, 0), radius = 2.1): SnapConnector => ({
  id: kind,
  kind,
  start,
  axis: axis.normalize(),
  length,
  radius,
  center,
});
const state = (s: Partial<SnapState> = {}): SnapState => ({ active: 0, flip: false, spin: 0, spinStep: 90, ...s });
const opts = (o: Partial<PickOptions> = {}): PickOptions => ({ pixelAngle: 0.001, tolerancePx: 20, maxT: Infinity, accepts: () => true, ...o });
const down = new THREE.Ray(v(0, 100, 0), v(0, -1, 0));
const ident = new THREE.Quaternion();
const decompose = (m: THREE.Matrix4) => {
  const p = new THREE.Vector3();
  const q = new THREE.Quaternion();
  m.decompose(p, q, new THREE.Vector3());
  return { p, q };
};
const close = (a: THREE.Vector3, b: THREE.Vector3) => expect(a.distanceTo(b)).toBeLessThan(1e-6);

/** A 2 mm plate with one M4 hole at the origin, top face at y = 1. */
const plate: TargetPart = { connectors: [conn("hole_m4", v(0, -1, 0), v(0, 1, 0), 2, v(12, 0, 0))], frame: ident };

describe("mating", () => {
  it("pairs connectors of one size", () => {
    expect(mating("hole_m4", "hole_m4")).toBe("flush");
    expect(mating("hole_m4", "hole_pin")).toBe("flush");
    expect(mating("shaft4", "hole_m4")).toBe("insert");
    expect(mating("hole_m4", "shaft4")).toBe("slide");
    expect(mating("shaft3", "hole_m3_tapped")).toBe("insert");
    expect(mating("tt_bore", "tt_shaft")).toBe("slide");
    expect(mating("shaft4", "shaft4")).toBeNull();
    expect(mating("shaft3", "hole_m4")).toBeNull();
  });

  it("keeps round shafts out of D bores but lets D shafts turn in round holes", () => {
    expect(mating("shaft4", "bore_d4")).toBeNull();
    expect(mating("bore_d6", "shaft6")).toBeNull();
    expect(mating("shaft_d4", "hole_m4")).toBe("insert");
    expect(mating("shaft_d4", "bore_d4")).toBe("insert");
  });
});

describe("pickTarget", () => {
  it("finds the mouth of a hole facing the pointer", () => {
    const pick = pickTarget(down, [plate], opts())!;
    close(pick.anchor, v(0, 1, 0));
    close(pick.direction, v(0, 1, 0));
  });

  it("ignores holes behind the nearest surface and mouths facing away", () => {
    expect(pickTarget(down, [plate], opts({ maxT: 50 }))).toBeNull();
    const up = new THREE.Ray(v(0, -100, 0), v(0, 1, 0));
    close(pickTarget(up, [plate], opts())!.anchor, v(0, -1, 0));
  });

  it("prefers the top hole of a stack", () => {
    const lower: TargetPart = { connectors: [conn("hole_m4", v(0, -3, 0), v(0, 1, 0), 2)], frame: ident };
    close(pickTarget(down, [lower, plate], opts())!.anchor, v(0, 1, 0));
  });

  it("snaps to a shaft's root when the pointer is near it", () => {
    // Motor shaft along +y from its body (centre below).
    const motor: TargetPart = { connectors: [conn("shaft_d4", v(0, 0, 0), v(0, 1, 0), 10, v(0, -20, 0), 2)], frame: ident };
    const side = (y: number) => new THREE.Ray(v(100, y, 0), v(-1, 0, 0));
    const root = pickTarget(side(1), [motor], opts())!;
    close(root.anchor, v(0, 0, 0));
    close(root.direction, v(0, 1, 0));
    close(pickTarget(side(5.2), [motor], opts())!.anchor, v(0, 5, 0));
    const tip = pickTarget(side(9), [motor], opts())!;
    close(tip.anchor, v(0, 10, 0));
    close(tip.direction, v(0, -1, 0));
  });
});

describe("solveSnap", () => {
  const target = () => pickTarget(down, [plate], opts())!;

  it("stacks a plate flush on a plate", () => {
    const moving = [conn("hole_m4", v(0, 0, 0), v(0, 1, 0), 2, v(10, 1, 0))];
    const r = solveSnap(moving, ident, target(), state())!;
    expect(r.mating).toBe("flush");
    const { p, q } = decompose(r.matrix);
    close(p, v(0, 1, 0));
    expect(Math.abs(q.dot(ident))).toBeCloseTo(1);
  });

  it("spins about the connection axis", () => {
    const moving = [conn("hole_m4", v(0, 0, 0), v(0, 1, 0), 2, v(10, 1, 0))];
    const r = solveSnap(moving, ident, target(), state({ spin: 1 }))!;
    close(v(10, 1, 0).applyMatrix4(r.matrix), v(0, 2, -10));
  });

  it("flips to the other face", () => {
    const moving = [conn("hole_m4", v(0, 0, 0), v(0, 1, 0), 2, v(10, 1, 0))];
    const r = solveSnap(moving, ident, target(), state({ flip: true }))!;
    // The hole's top end now sits on the plate and the part hangs upside down above it.
    close(v(0, 2, 0).applyMatrix4(r.matrix), v(0, 1, 0));
    close(v(0, 0, 0).applyMatrix4(r.matrix), v(0, 3, 0));
  });

  it("inserts a screw head-side first", () => {
    // Shaft from y 0 to 6, head from 6 to 8: the root is under the head.
    const screw = [conn("shaft4", v(0, 0, 0), v(0, 1, 0), 6, v(0, 4, 0), 2)];
    const r = solveSnap(screw, ident, target(), state())!;
    expect(r.mating).toBe("insert");
    close(v(0, 6, 0).applyMatrix4(r.matrix), v(0, 1, 0));
    close(v(0, 0, 0).applyMatrix4(r.matrix), v(0, -5, 0));
  });

  it("slides a hub onto a shaft", () => {
    const motor: TargetPart = { connectors: [conn("shaft_d4", v(0, 0, 0), v(0, 1, 0), 10, v(0, -20, 0), 2)], frame: ident };
    const pick = pickTarget(new THREE.Ray(v(100, 1, 0), v(-1, 0, 0)), [motor], opts())!;
    const hub = [conn("bore_d4", v(0, -3, 0), v(0, 1, 0), 6, v(0, 0, 0))];
    const r = solveSnap(hub, ident, pick, state())!;
    expect(r.mating).toBe("slide");
    close(v(0, -3, 0).applyMatrix4(r.matrix), v(0, 0, 0));
    close(v(0, 3, 0).applyMatrix4(r.matrix), v(0, 6, 0));
  });

  it("lines up with a rotated target part", () => {
    const frame = new THREE.Quaternion().setFromAxisAngle(v(0, 1, 0), Math.PI / 6);
    const pick = pickTarget(down, [{ ...plate, frame }], opts())!;
    const moving = [conn("hole_m4", v(0, 0, 0), v(0, 1, 0), 2, v(10, 1, 0))];
    const { q } = decompose(solveSnap(moving, ident, pick, state())!.matrix);
    expect(Math.abs(q.dot(frame))).toBeCloseTo(1);
  });

  it("cycles through the compatible connectors only", () => {
    const moving = [conn("shaft4", v(0, 0, 0), v(0, 1, 0), 6, v(0, 4, 0)), conn("hole_m4", v(20, 0, 0), v(0, 1, 0), 2), conn("hole_m4", v(28, 0, 0), v(0, 1, 0), 2)];
    expect(solveSnap(moving, ident, target(), state({ active: 0 }))!.moving.start.x).toBe(0);
    expect(solveSnap(moving, ident, target(), state({ active: 1 }))!.moving.start.x).toBe(20);
    expect(solveSnap(moving, ident, target(), state({ active: 4 }))!.moving.start.x).toBe(20);
  });

  it("has 24 axis-aligned rotations", () => {
    expect(CUBE_ROTATIONS).toHaveLength(24);
  });
});
