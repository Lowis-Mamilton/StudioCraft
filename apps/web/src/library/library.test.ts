import { describe, expect, it } from "vitest";
import { type PartIndexEntry, paintOf } from "../parts/partFile";
import { buildLibrary, NOT_IN_STORE } from "./library";

const entry = (id: string, more: Partial<PartIndexEntry> = {}): PartIndexEntry => ({
  id, productCode: null, name: id, status: "auto", connectors: 0, triangles: 1, glb: `${id}.glb`, lod: `${id}.lod.glb`, bounds: { min: [0, 0, 0], max: [1, 1, 1] }, ...more,
});
const catalog = { products: [{ code: "09-1", name: "Spacer", category: "SPACER" }], categories: [{ name: "SCREW" }, { name: "SPACER" }] };

describe("palette categories (ADR 0015)", () => {
  it("use the store's, else the one given in the parts admin, and list what the store sells first", () => {
    const parts = [entry("01-old", { category: "SPACER" }), entry("unknown"), entry("spacer", { productCode: "09-1", category: "SCREW" }), entry("bolt", { category: "SCREW", paint: { "#cad1ee": "#c6c1bc" } })];
    const lib = buildLibrary({ formatVersion: 1, parts }, catalog, "live");
    expect(lib.categories.map((c) => [c.name, c.parts.map((p) => p.id)])).toEqual([["SCREW", ["bolt"]], ["SPACER", ["spacer", "01-old"]], [NOT_IN_STORE, ["unknown"]]]);
    expect(lib.parts.get("bolt")!.paint).toEqual({ "#cad1ee": "#c6c1bc" });
  });
});

describe("paint", () => {
  it("prefers the piece's colour over the colour of all pieces", () => {
    const paint = { "#cad1ee": "#222222", "#cad1ee/2": "#1c5fae" };
    expect(["#cad1ee/1", "#cad1ee/2", "#ffffff"].map((m) => paintOf(m, paint))).toEqual(["#222222", "#1c5fae", null]);
  });
});
