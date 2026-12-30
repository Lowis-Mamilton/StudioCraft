import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { type CollideMesh, findCollisions, partsOverlap } from "./collide";

/** A closed box mesh like a part's (indexed, with normals). */
function boxMesh(w: number, h: number, d: number): CollideMesh {
  const geometry = new THREE.BoxGeometry(w, h, d).translate(w / 2, h / 2, d / 2);
  geometry.computeBoundingBox();
  return { primitives: [{ geometry }], box: geometry.boundingBox!.clone() };
}
const at = (x: number, y: number, z: number) => new THREE.Matrix4().makeTranslation(x, y, z);

describe("collisions", () => {
  const plate = boxMesh(40, 1.6, 10);
  const washer = boxMesh(8, 0.2, 8);

  it("does not count faces that only touch", () => {
    expect(partsOverlap({ mesh: plate, matrix: at(0, 0, 0) }, { mesh: plate, matrix: at(0, 1.6, 0) })).toBe(false);
    expect(partsOverlap({ mesh: plate, matrix: at(0, 0, 0) }, { mesh: plate, matrix: at(40, 0, 0) })).toBe(false);
    // A 0.2 mm washer sandwiched between two plates touches both, enters neither.
    expect(partsOverlap({ mesh: washer, matrix: at(4, 1.6, 1) }, { mesh: plate, matrix: at(0, 0, 0) })).toBe(false);
    expect(partsOverlap({ mesh: washer, matrix: at(4, 1.6, 1) }, { mesh: plate, matrix: at(0, 1.8, 0) })).toBe(false);
  });

  it("finds two plates overlapping in the same plane, and one pushed into another", () => {
    expect(partsOverlap({ mesh: plate, matrix: at(0, 0, 0) }, { mesh: plate, matrix: at(32, 0, 0) })).toBe(true);
    expect(partsOverlap({ mesh: plate, matrix: at(0, 0, 0) }, { mesh: plate, matrix: at(0, 0.8, 0) })).toBe(true);
    // Rotated a quarter turn, crossing through the middle.
    const crossing = new THREE.Matrix4().makeRotationZ(Math.PI / 2).premultiply(at(20, -10, 0));
    expect(partsOverlap({ mesh: plate, matrix: at(0, 0, 0) }, { mesh: plate, matrix: crossing })).toBe(true);
  });

  it("checks a model pair by pair and skips pairs that fit together", async () => {
    const parts = [
      { key: "a", part: "plate", matrix: at(0, 0, 0) },
      { key: "b", part: "plate", matrix: at(0, 1.6, 0) }, // touching
      { key: "c", part: "plate", matrix: at(30, 0, 0) }, // overlaps a
      { key: "d", part: "plate", matrix: at(30, 1, 0) }, // overlaps a (0.6 mm deep), b and c
    ];
    const meshOf = async () => plate;
    const all = await findCollisions(parts, meshOf, () => false);
    expect(all.map((p) => p.sort().join("")).sort()).toEqual(["ac", "ad", "bd", "cd"]);
    const skipped = await findCollisions(parts, meshOf, (x, y) => [x, y].sort().join("") === "cd");
    expect(skipped.map((p) => p.sort().join("")).sort()).toEqual(["ac", "ad", "bd"]);
  });
});
