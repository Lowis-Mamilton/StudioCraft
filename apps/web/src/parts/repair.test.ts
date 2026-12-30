import type { OcctResult } from "occt-import-js";
import { describe, expect, it } from "vitest";
import { colorKey, groupByColor, MESH_PARAMS, RETRY_PARAMS, triangulate } from "./convert";
import { onlyColor, orientShells, paintOf } from "./repair";

// A 10 mm box; `skip` leaves off its last triangles, `inward` turns it inside out.
function box(skip: number, inward: boolean, at = 0): OcctResult["meshes"][number] {
  const position = [0, 1, 2, 3, 4, 5, 6, 7].flatMap((i) => [at + (i & 1) * 10, ((i >> 1) & 1) * 10, (i >> 2) * 10]);
  const out = [0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5].slice(0, 36 - skip * 3);
  const index = inward ? out.flatMap((_, i) => (i % 3 ? [] : [out[i]!, out[i + 2]!, out[i + 1]!])) : out;
  return { name: "", brep_faces: [], attributes: { position: { array: position }, normal: { array: position.map(() => 1) } }, index: { array: index } };
}
const result = (...meshes: OcctResult["meshes"]): OcctResult => ({ success: true, root: { name: "", meshes: [], children: [] }, meshes });

describe("surface model repair", () => {
  it("turns only open shells that face inwards", () => {
    const wrong = box(1, true);
    const r = result(wrong, box(1, false, 20), box(0, true, 40));
    expect(orientShells(r)).toBe(1);
    expect(wrong.index.array).toEqual(box(1, false).index.array);
    expect(wrong.attributes.normal!.array[0]).toBe(-1);
    expect(orientShells(r)).toBe(0);
  });

  it("reads a file again with a fixed tolerance when faces are missing", () => {
    const read = (missing: number): OcctResult => {
      const mesh = box(0, false);
      mesh.brep_faces = [{ first: 0, last: 11 - missing, color: null }, ...Array.from({ length: missing }, () => ({ first: 0, last: -1, color: null }))];
      return result(mesh);
    };
    const triangles = (coarse: number, fine: number) => {
      const used: unknown[] = [];
      const occt = { ReadStepFile: (_: Uint8Array, p: unknown) => (used.push(p), read(p === RETRY_PARAMS ? fine : coarse)) };
      const [group] = triangulate(occt, new Uint8Array(), "x");
      return { used, count: group!.indices.length / 3 };
    };
    expect(triangles(0, 0)).toEqual({ used: [MESH_PARAMS], count: 12 });
    expect(triangles(3, 1)).toEqual({ used: [MESH_PARAMS, RETRY_PARAMS], count: 11 });
    expect(triangles(3, 5).count).toBe(9);
  });

  it("finds the colour of a one-colour STEP file", () => {
    const step = (...c: string[]) => new TextEncoder().encode(c.map((v, i) => `#${i} = COLOUR_RGB ( '',${v} ) ;`).join("\n"));
    expect(onlyColor(step("0.5, 0.25, 1.0", "0.5, 0.25, 1.0"))).toEqual([0.5, 0.25, 1]);
    expect(onlyColor(step("0.5, 0.25, 1.0", "0.1, 0.25, 1.0"))).toBeNull();
    expect(onlyColor(step())).toBeNull();
  });

  it("keeps STEP colours, which OpenCascade reports in linear RGB, and lets paint win", () => {
    const mesh = { ...box(0, false), color: [0.591, 0.638, 0.855] as [number, number, number] };
    expect(colorKey(groupByColor(result(mesh))[0]!.color)).toBe("#cad1ee");
    expect(groupByColor(result(box(0, false)), [0.5, 0.5, 0.5])[0]!.color).toEqual([0.5, 0.5, 0.5]);
    expect(groupByColor(result(mesh), undefined, () => [0, 0, 1])[0]!.color).toEqual([0, 0, 1]);
    expect(paintOf("01-0009", mesh)).toBeUndefined();
    expect(paintOf("DC-Motor-Encorder-logo", mesh)).toBeDefined();
  });
});
