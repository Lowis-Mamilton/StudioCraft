import { describe, expect, it } from "vitest";
import { mapCatalog, type PartSource, type Product } from "./catalog";
import { assemblePart } from "./pipeline";
import { alignmentIssue, buildIndex, type FreshPart, mergePartFile, partIdFromFile, type PartAnalysis, planConversion, sha256Hex } from "./partFile";

const hole = (x: number) => ({ kind: "hole_m4" as const, position: [x, 0, 0] as [number, number, number], axis: [0, 1, 0] as [number, number, number], length: 1.6, radius: 2.1 });

function fresh(sha: string, xs: number[]): FreshPart {
  const analysis: PartAnalysis = { solids: 1, boundsMin: [0, 0, 0], boundsMax: [10, 2, 10], connectors: xs.map(hole), features: [] };
  return {
    id: "02-0007",
    productCode: "02-0007",
    name: "Flat Beam - 7 Hole",
    source: { file: "02-0007.step", sha256: sha, bytes: 100 },
    analysis,
    mesh: { glb: "02-0007.glb", lod: "02-0007.lod.glb", triangles: 10, lodTriangles: 5, colors: ["#c8d0ed"] },
    meshBounds: { min: [0, 0, 0], max: [10, 2.2, 10] },
    recognizer: "0.1.0",
    pipeline: { core: "core-a", mesh: 1 },
  };
}

describe("partIdFromFile", () => {
  it("makes file-safe ids from messy CAD names", () => {
    expect(partIdFromFile("01-0005.step")).toBe("01-0005");
    expect(partIdFromFile("07-0008 L.STEP")).toBe("07-0008-L");
    expect(partIdFromFile("07-0005 .step")).toBe("07-0005");
    expect(partIdFromFile("13-0009(Wide Wheel).step")).toBe("13-0009-Wide-Wheel");
    expect(partIdFromFile("08-0019(screw).step")).toBe("08-0019-screw");
  });
});

describe("mergePartFile", () => {
  it("numbers auto connectors on first conversion", () => {
    const part = mergePartFile(undefined, fresh("a", [0, 8]));
    expect(part.connectors.map((c) => [c.id, c.origin])).toEqual([["c1", "auto"], ["c2", "auto"]]);
    expect(part.review.status).toBe("auto");
  });

  it("keeps a reviewed part's connectors when the STEP is unchanged", () => {
    const reviewed = { ...mergePartFile(undefined, fresh("a", [0, 8])), review: { status: "reviewed" as const, reviewedAt: "2026-12-29" } };
    reviewed.connectors = [reviewed.connectors[0]!];
    const again = mergePartFile(reviewed, fresh("a", [0, 8, 16]));
    expect(again.connectors).toHaveLength(1);
    expect(again.review.status).toBe("reviewed");
  });

  it("re-recognizes when the STEP changed and carries manual connectors", () => {
    const first = mergePartFile(undefined, fresh("a", [0]));
    const edited = {
      ...first,
      connectors: [...first.connectors, { ...hole(99), id: "c2", origin: "manual" as const }],
      review: { status: "reviewed" as const },
    };
    const next = mergePartFile(edited, fresh("b", [0, 8]));
    expect(next.connectors.map((c) => [c.id, c.origin, c.position[0]])).toEqual([
      ["c1", "auto", 0],
      ["c2", "auto", 8],
      ["c3", "manual", 99],
    ]);
    expect(next.review).toEqual({ status: "auto", note: "STEP file changed since the last review." });
  });

});

describe("buildIndex", () => {
  it("records who reviewed a part", () => {
    const part = mergePartFile(undefined, fresh("a", [0]));
    const byClaude = { ...part, id: "b", review: { status: "reviewed" as const, reviewedAt: "2026-12-29", reviewedBy: "claude" as const } };
    const index = buildIndex([byClaude, part]);
    expect(index.parts.map((p) => [p.id, p.status, p.reviewedBy])).toEqual([
      ["02-0007", "auto", undefined],
      ["b", "reviewed", "claude"],
    ]);
  });
});

describe("planConversion", () => {
  const part = mergePartFile(undefined, fresh("sha-a", [0]));
  it("converts new parts and changed STEP files fully", () => {
    expect(planConversion(undefined, "sha-a", { core: "core-a", mesh: 1 })).toBe("full");
    expect(planConversion(part, "sha-b", { core: "core-a", mesh: 1 })).toBe("full");
  });
  it("re-meshes parts made by an older mesh version", () => {
    expect(planConversion(part, "sha-a", { core: "core-a", mesh: 2 })).toBe("full");
  });
  it("only re-recognizes connectors when just the core changed", () => {
    expect(planConversion(part, "sha-a", { core: "core-b", mesh: 1 })).toBe("connectors");
  });
  it("skips parts that are up to date", () => {
    expect(planConversion(part, "sha-a", { core: "core-a", mesh: 1 })).toBe("skip");
  });
  it("converts part files written before pipelines were recorded", () => {
    const { pipeline: _, ...old } = part;
    expect(planConversion(old as typeof part, "sha-a", { core: "core-a", mesh: 1 })).toBe("full");
  });
});

describe("alignmentIssue", () => {
  const analysis = (min: [number, number, number], max: [number, number, number], solids = 1): PartAnalysis => ({ solids, boundsMin: min, boundsMax: max, connectors: [], features: [] });
  const mesh = { min: [-24, -24, -7.5] as [number, number, number], max: [24, 24, 7.5] as [number, number, number] };

  it("accepts B-rep bounds inside a bulging mesh", () => {
    expect(alignmentIssue(analysis([-20.5, -20.5, -7.5], [20.5, 20.5, 7.5]), mesh)).toBeNull();
  });
  it("flags B-rep points outside the mesh (wrong placement or unit)", () => {
    expect(alignmentIssue(analysis([-800, -24, -7.5], [1035, 24, 7.5]), mesh)).toMatch(/outside the mesh/);
  });
  it("flags a B-rep much smaller than the mesh", () => {
    expect(alignmentIssue(analysis([-1, -1, -0.3], [1, 1, 0.3]), mesh)).toMatch(/spans only/);
  });
  it("flags a STEP file without bodies", () => {
    expect(alignmentIssue(analysis([0, 0, 0], [0, 0, 0], 0), mesh)).toMatch(/No solid/);
  });
  it("is written into the review note on conversion", () => {
    const f = fresh("a", [0]);
    f.analysis = { ...f.analysis, boundsMax: [50, 2, 10] };
    expect(mergePartFile(undefined, f).review.note).toMatch(/outside the mesh/);
  });
});

describe("buildIndex", () => {
  it("sorts entries by id", () => {
    const a = { ...mergePartFile(undefined, fresh("a", [0])), id: "b-part" };
    const b = { ...mergePartFile(undefined, fresh("a", [0])), id: "a-part" };
    expect(buildIndex([a, b]).parts.map((p) => p.id)).toEqual(["a-part", "b-part"]);
  });
});

describe("sha256Hex", () => {
  it("hashes bytes", async () => {
    expect(await sha256Hex(new TextEncoder().encode("abc"))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

describe("mapCatalog", () => {
  const products: Product[] = [
    { code: "01-0005", name: "L Beam", category: "L SHAPED BEAM" },
    { code: "07-0005", name: "Bracket", category: "BRACKET & ACCESSORY" },
    { code: "07-0008", name: "TT bracket pair", category: "BRACKET & ACCESSORY", cad: ["07-0008 L.STEP", "07-0008 R.STEP"] },
    { code: "MS-001", name: "Sensor", category: "SENSOR" },
    { code: "MA-000 V1", name: "Controller", category: "CONTROLLER", cad: ["MA000.STEP"] },
    { code: "MAFI900", name: "Kit", category: "BUNDLE", cadNA: true },
  ];
  const files = ["01-0005.STEP", "07-0005 .step", "07-0008 L.STEP", "07-0008 R.STEP", "03-0004.step", "readme.txt"];

  it("resolves STEP files like the store does and lists the gaps", () => {
    const m = mapCatalog(products, files);
    expect(m.sources.map((s) => [s.id, s.productCode])).toEqual([
      ["01-0005", "01-0005"],
      ["03-0004", null],
      ["07-0005", "07-0005"],
      ["07-0008-L", "07-0008"],
      ["07-0008-R", "07-0008"],
    ]);
    expect(m.sources.find((s) => s.id === "07-0008-L")!.name).toBe("TT bracket pair (07-0008 L)");
    expect(m.missingStep.map((p) => p.code)).toEqual(["MS-001", "MA-000 V1"]);
    expect(m.brokenCadLinks).toEqual([{ code: "MA-000 V1", file: "MA000.STEP" }]);
    expect(m.notApplicable.map((p) => p.code)).toEqual(["MAFI900"]);
  });
});

describe("assemblePart", () => {
  const source: PartSource = { id: "02-0007", stepFile: "02-0007.step", productCode: "02-0007", name: "Flat Beam", category: "FLAT BEAM" };
  const analysis = fresh("a", [0, 8]).analysis;
  const mesh = {
    glb: new Uint8Array([1]),
    lod: new Uint8Array([2]),
    triangles: 10,
    lodTriangles: 5,
    colors: ["#c8d0ed"],
    boundsMin: [0, 0, 0] as [number, number, number],
    boundsMax: [10, 2.2, 10] as [number, number, number],
  };
  const pipeline = { core: "core-a", mesh: 1 };

  it("writes meshes and records the STEP size and pipeline", () => {
    const { part, files } = assemblePart(source, { sha256: "a", bytes: 1234 }, undefined, { analysis, mesh, recognizer: "0.1.0" }, pipeline);
    expect(files.map((f) => f.name)).toEqual(["02-0007.glb", "02-0007.lod.glb"]);
    expect(part.source).toEqual({ file: "02-0007.step", sha256: "a", bytes: 1234 });
    expect(part.pipeline).toEqual(pipeline);
    expect(part.connectors).toHaveLength(2);
  });

  it("keeps the previous meshes when only connectors were redone", () => {
    const first = assemblePart(source, { sha256: "a", bytes: 1234 }, undefined, { analysis, mesh, recognizer: "0.1.0" }, pipeline).part;
    const again = assemblePart(source, { sha256: "a", bytes: 1234 }, first, { analysis, mesh: null, recognizer: "0.1.1" }, { core: "core-b", mesh: 1 });
    expect(again.files).toEqual([]);
    expect(again.part.mesh).toEqual(first.mesh);
    expect(again.part.bounds).toEqual(first.bounds);
    expect(again.part.pipeline.core).toBe("core-b");
  });
});
