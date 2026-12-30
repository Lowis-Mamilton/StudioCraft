import { readFileSync } from "node:fs";
import { deflateSync, strToU8, zipSync } from "fflate";
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { flatten, type PartItem, type SubmodelItem } from "../editor/model";
import type { PartFile } from "../parts/partFile";
import { connAxes, decodeConn } from "./conn";
import { axisRotations, type StudioFrame, type StudioFrames } from "./frames";
import { IO_PASSWORD, importIo, type IoPart } from "./importIo";
import { MM_PER_LDU } from "./ldraw";
import { crc32, readZip, zipEncrypt } from "./zip";

// ---- Helpers -------------------------------------------------------------

const C = [1, 0, 0, 0, -1, 0, 0, 0, -1];
const sig = { min: [-10, -4, -2] as [number, number, number], max: [10, 0, 2] as [number, number, number], centroid: [0, -2, 0] as [number, number, number] };
const frame = (part: string, extra: Partial<StudioFrame> = {}): StudioFrame => ({
  part,
  rotation: C,
  translation: [1, 2, 3],
  dat: sig,
  center: [0, 0, 0],
  match: "name",
  fit: { median: 0, p90: 0, coverage: 1 },
  ...extra,
});

const FRAMES: StudioFrames = {
  formatVersion: 1,
  frames: {
    "mx02-0007": frame("02-0007"),
    "mxtt-tire_b-rim": frame("TT-TIRE_B", { piece: true, translation: [0, 0, 0], center: [5, 5, 5] }),
    "mxtt-tire_b-tyre": frame("TT-TIRE_B", { piece: true, translation: [0, -10, 0], center: [5, 5, 5] }),
  },
  unmapped: {},
};
const PARTS: IoPart[] = [
  { id: "02-0007", productCode: "02-0007" },
  { id: "TT-TIRE_B", productCode: "TT-TIRE_B" },
  { id: "07-0008-L", productCode: "07-0008", bounds: { min: [0, 0, 0], max: [10, 20, 30] } },
];
const text = (s: string) => strToU8(s);
const line = (file: string, t: number[], r: number[] = [1, 0, 0, 0, 1, 0, 0, 0, 1], colour = 16) => `1 ${colour} ${[...t, ...r].join(" ")} ${file}`;

/** Where Studio draws a point of our part (STEP mm): by the frame's definition, independently of importIo. */
function studioWorld(p: number[], values: { t: number[]; r: number[] }, f: Pick<StudioFrame, "rotation" | "translation">): THREE.Vector3 {
  const R = new THREE.Matrix3().fromArray(f.rotation);
  const dat = new THREE.Vector3(...p).applyMatrix3(R).add(new THREE.Vector3(...f.translation)).multiplyScalar(1 / MM_PER_LDU);
  const A = new THREE.Matrix3().set(...(values.r as [number, number, number, number, number, number, number, number, number]));
  const ld = dat.applyMatrix3(A).add(new THREE.Vector3(...values.t));
  return new THREE.Vector3(ld.x, -ld.y, -ld.z).multiplyScalar(MM_PER_LDU);
}

const at = (item: { matrix: number[] }, p: number[]) => new THREE.Vector3(...p).applyMatrix4(new THREE.Matrix4().fromArray(item.matrix));

function expectClose(a: THREE.Vector3, b: THREE.Vector3, tol = 1e-4) {
  expect(a.distanceTo(b), `${a.toArray()} vs ${b.toArray()}`).toBeLessThan(tol);
}

/** A zip with stored or deflated entries, optionally encrypted like Studio's. */
function makeZip(files: Record<string, Uint8Array>, password?: string): Uint8Array {
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const [name, data] of Object.entries(files)) {
    const nameBytes = strToU8(name);
    const crc = crc32(data);
    let payload: Uint8Array = deflateSync(data);
    if (password) payload = zipEncrypt(payload, password, crc >>> 24, new Uint8Array(11).fill(7));
    const flags = password ? 1 : 0;
    const header = (sig: number, size: number) => {
      const b = new Uint8Array(size);
      const v = new DataView(b.buffer);
      v.setUint32(0, sig, true);
      return { b, v };
    };
    const local = header(0x04034b50, 30 + nameBytes.length);
    local.v.setUint16(4, 20, true);
    local.v.setUint16(6, flags, true);
    local.v.setUint16(8, 8, true);
    local.v.setUint32(14, crc, true);
    local.v.setUint32(18, payload.length, true);
    local.v.setUint32(22, data.length, true);
    local.v.setUint16(26, nameBytes.length, true);
    local.b.set(nameBytes, 30);
    const dir = header(0x02014b50, 46 + nameBytes.length);
    dir.v.setUint16(6, 20, true);
    dir.v.setUint16(8, flags, true);
    dir.v.setUint16(10, 8, true);
    dir.v.setUint32(16, crc, true);
    dir.v.setUint32(20, payload.length, true);
    dir.v.setUint32(24, data.length, true);
    dir.v.setUint16(28, nameBytes.length, true);
    dir.v.setUint32(42, offset, true);
    dir.b.set(nameBytes, 46);
    chunks.push(local.b, payload);
    central.push(dir.b);
    offset += local.b.length + payload.length;
  }
  const dirSize = central.reduce((s, c) => s + c.length, 0);
  const end = new Uint8Array(22);
  const v = new DataView(end.buffer);
  v.setUint32(0, 0x06054b50, true);
  v.setUint16(8, central.length, true);
  v.setUint16(10, central.length, true);
  v.setUint32(12, dirSize, true);
  v.setUint32(16, offset, true);
  const all = [...chunks, ...central, end];
  const out = new Uint8Array(all.reduce((s, c) => s + c.length, 0));
  let o = 0;
  for (const c of all) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

// ---- LDraw → model --------------------------------------------------------

describe("importIo with LDraw text", () => {
  it("places a single part where Studio shows it", async () => {
    const t = [10, -20, 30];
    const { model, warnings } = await importIo(text(`0 Name: Bot\n${line("MX02-0007.dat", t)}\n`), PARTS, { frames: FRAMES });
    expect(warnings).toEqual([]);
    expect(model.name).toBe("Bot");
    expect(model.main.items).toHaveLength(1);
    const item = model.main.items[0] as PartItem;
    expect(item).toMatchObject({ type: "part", part: "02-0007", product: "02-0007" });
    for (const p of [
      [0, 0, 0],
      [5, -3, 7],
    ]) {
      expectClose(at(item, p), studioWorld(p, { t, r: [1, 0, 0, 0, 1, 0, 0, 0, 1] }, FRAMES.frames["mx02-0007"]!));
    }
    // LDU → mm, -Y up → Y up: Studio's 20 LDU above the ground is 8 mm up.
    expectClose(at(item, [0, 0, 0]), new THREE.Vector3(5, 6, -15));
  });

  it("applies the part's rotation and cleans Studio's rounding", async () => {
    // A quarter turn about Studio's vertical axis, written with float noise.
    const r = [0, 0, 1.000004, 0, 1, 0, -0.999997, 0, 0];
    const t = [40, -8, -12];
    const { model } = await importIo(text(line("mx02-0007.dat", t, r)), PARTS, { frames: FRAMES });
    const item = model.main.items[0]!;
    const m = new THREE.Matrix4().fromArray(item.matrix);
    expect(m.determinant()).toBeCloseTo(1, 6);
    const exact = [0, 0, 1, 0, 1, 0, -1, 0, 0];
    for (const p of [
      [0, 0, 0],
      [8, 1, -3],
    ]) {
      expectClose(at(item, p), studioWorld(p, { t, r: exact }, FRAMES.frames["mx02-0007"]!), 1e-3);
    }
  });

  it("turns MPD submodels into submodels", async () => {
    const ldr = [
      "0 FILE Robot.io",
      "0 Name: Robot",
      line("SubModel Group 1", [100, 0, 0]),
      line("submodel group 1", [-100, -40, 0], [0, 0, 1, 0, 1, 0, -1, 0, 0]),
      line("mx02-0007.dat", [0, -8, 0]),
      "0 NOFILE",
      "0 FILE SubModel Group 1",
      "0 Name: SubModel Group 1",
      line("mx02-0007.dat", [0, -4, 20]),
      line("mx02-0007.dat", [0, -8, 20]),
      "0 NOFILE",
    ].join("\r\n");
    const { model, warnings } = await importIo(text(ldr), PARTS, { frames: FRAMES });
    expect(warnings).toEqual([]);
    expect(model.name).toBe("Robot");
    expect(model.submodels).toHaveLength(1);
    const sub = model.submodels[0]!;
    expect(sub.name).toBe("SubModel Group 1");
    expect(sub.items).toHaveLength(2);
    const instances = model.main.items.filter((i): i is SubmodelItem => i.type === "submodel");
    expect(instances.map((i) => i.submodel)).toEqual([sub.id, sub.id]);
    expect(model.main.items.filter((i) => i.type === "part")).toHaveLength(1);

    // Nested placement equals placing the part directly with the combined LDraw transform.
    const flat = flatten(model, "main");
    expect(flat).toHaveLength(5);
    const second = flat.filter((f) => f.top === instances[1]!.id)[0]!;
    const combined = { t: [-100 + 20, -40 - 4, 0], r: [0, 0, 1, 0, 1, 0, -1, 0, 0] };
    expectClose(new THREE.Vector3(1, 2, 3).applyMatrix4(second.matrix), studioWorld([1, 2, 3], combined, FRAMES.frames["mx02-0007"]!), 1e-3);
  });

  it("skips unknown parts with one warning per file", async () => {
    const ldr = [line("3713.dat", [0, 0, 0]), line("3713.DAT", [20, 0, 0]), line("mx02-0007.dat", [0, 0, 0]), line("t_10tracer.dat", [0, 0, 0])].join("\n");
    const { model, warnings } = await importIo(text(ldr), PARTS, { frames: FRAMES });
    expect(model.main.items).toHaveLength(1);
    expect(warnings).toEqual(["Skipped 2 × 3713.dat: no matching StudioCraft part", "Skipped t_10tracer.dat: no matching StudioCraft part"]);
  });

  it("imports a wheel's rim and tyre as one part", async () => {
    // The tyre's frame is 10 mm (25 LDU) off the rim's; Studio places it 25 LDU lower.
    const ldr = [line("mxtt-tire_b-rim.dat", [50, -60, 0]), line("mxtt-tire_b-tyre.dat", [50, -35, 0]), line("mxtt-tire_b-rim.dat", [200, -60, 0])].join("\n");
    const { model } = await importIo(text(ldr), PARTS, { frames: FRAMES });
    expect(model.main.items.map((i) => (i as PartItem).part)).toEqual(["TT-TIRE_B", "TT-TIRE_B"]);
  });

  it("places parts missing from the frame table by name, with a warning", async () => {
    const { model, warnings } = await importIo(text(line("MX07-0008-L.dat", [0, 0, 0])), PARTS, { frames: FRAMES });
    expect(model.main.items).toHaveLength(1);
    expect((model.main.items[0] as PartItem).product).toBe("07-0008");
    expect(warnings).toEqual(["MX07-0008-L.dat: no Studio frame data for 07-0008-L; its position may be off"]);
  });

  it("skips mirrored copies", async () => {
    const { model, warnings } = await importIo(text(line("mx02-0007.dat", [0, 0, 0], [-1, 0, 0, 0, 1, 0, 0, 0, 1])), PARTS, { frames: FRAMES });
    expect(model.main.items).toHaveLength(0);
    expect(warnings[0]).toBe("Skipped mx02-0007.dat: mirrored copies cannot be imported");
  });
});

// ---- .io archives ------------------------------------------------------------

describe("importIo with .io archives", () => {
  const ldr = `0 Name: Zipped\n${line("mx02-0007.dat", [0, 0, 0])}\n`;

  it("reads a plain .io zip", async () => {
    const io = zipSync({ "model.ldr": text(ldr), "model2.ldr": text(""), ".info": text("{}") });
    const { model } = await importIo(io, PARTS, { frames: FRAMES });
    expect(model.name).toBe("Zipped");
    expect(model.main.items).toHaveLength(1);
  });

  it("reads an .io zip encrypted by another zip tool (7-Zip, ZipCrypto)", async () => {
    const io = new Uint8Array(readFileSync(new URL("./fixtures/encrypted.io", import.meta.url)));
    expect(readZip(io).map((e) => e.encrypted)).toEqual([true, true]);
    const { model, warnings } = await importIo(io, PARTS, { frames: FRAMES });
    expect(warnings).toEqual([]);
    expect(model.name).toBe("Encrypted");
    expect(model.main.items).toHaveLength(1);
  });

  it("rejects files that are neither", async () => {
    await expect(importIo(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]), PARTS, { frames: FRAMES })).rejects.toThrow("Not an .io file");
  });

  it("reads an encrypted .io zip", async () => {
    const io = makeZip({ "model.ldr": text(ldr), ".info": text("{}") }, IO_PASSWORD);
    expect(readZip(io).every((e) => e.encrypted)).toBe(true);
    expect(() => readZip(io, ["wrong"])[0]!.read()).toThrow(/unknown password/);
    const { model } = await importIo(io, PARTS, { frames: FRAMES });
    expect(model.main.items).toHaveLength(1);
  });

  it("follows a different version of the Studio part embedded in the file", async () => {
    // The table measured a .dat with bounds `sig`; the file carries the same
    // part turned a quarter about Y and shifted (as Studio did with MX07-0009).
    const turn = [0, 0, -1, 0, 1, 0, 1, 0, 0]; // column-major: x→-Z, z→+X
    const shift = [100, 0, -40];
    const tri = (pts: number[][]) => `3 16 ${pts.flat().join(" ")}`;
    const base = [
      [-10, 0, -2],
      [10, 0, -2],
      [10, -4, 2],
      [-10, -4, 2],
      [-10, -4, -2],
      [10, 0, 2],
    ];
    const moved = base.map((p) => {
      const v = new THREE.Vector3(...p).applyMatrix3(new THREE.Matrix3().fromArray(turn));
      return [v.x + shift[0]!, v.y + shift[1]!, v.z + shift[2]!];
    });
    const dat = (pts: number[][]) => [tri([pts[0]!, pts[1]!, pts[2]!]), tri([pts[0]!, pts[2]!, pts[3]!]), tri([pts[4]!, pts[1]!, pts[0]!]), tri([pts[5]!, pts[2]!, pts[1]!])].join("\n");
    // Signature of the measured version, as the generator would store it.
    const { datSignature, datTriangles } = await import("./ldraw");
    const measured = datSignature(datTriangles(dat(base)))!;
    const frames: StudioFrames = { formatVersion: 1, frames: { "mx02-0007": frame("02-0007", { dat: measured }) }, unmapped: {} };
    const t = [20, -30, 0];
    const io = zipSync({ "model.ldr": text(line("mx02-0007.dat", t)), "CustomParts/mx02-0007.dat": text(dat(moved)) });
    const { model, warnings } = await importIo(io, PARTS, { frames });
    expect(warnings).toEqual([]);
    // A point of the measured .dat (LDU) maps to its moved copy, so Studio draws it at t + moved.
    const step = new THREE.Vector3(...base[2]!).multiplyScalar(MM_PER_LDU).sub(new THREE.Vector3(1, 2, 3)).applyMatrix3(new THREE.Matrix3().fromArray(C));
    const expected = new THREE.Vector3(moved[2]![0]! + t[0]!, moved[2]![1]! + t[1]!, moved[2]![2]! + t[2]!);
    expectClose(at(model.main.items[0]!, step.toArray()), new THREE.Vector3(expected.x, -expected.y, -expected.z).multiplyScalar(MM_PER_LDU), 1e-3);

    // A renamed copy of the measured part (users save such copies) is recognised by its mesh.
    const copy = zipSync({ "model.ldr": text(line("t_my beam.dat", t)), "CustomParts/t_my beam.dat": text(dat(base)) });
    const renamed = await importIo(copy, PARTS, { frames });
    expect(renamed.warnings).toEqual([]);
    expect(renamed.model.main.items.map((i) => (i as PartItem).part)).toEqual(["02-0007"]);
  });
});

// ---- Real parts: Studio connectors land on ours --------------------------------

const root = new URL("../../../../", import.meta.url);
const realFrames = JSON.parse(readFileSync(new URL("public/io/studio-frames.json", root), "utf8")) as StudioFrames;
const partFile = (id: string) => JSON.parse(readFileSync(new URL(`public/parts/${id}.json`, root), "utf8")) as PartFile;
const index = JSON.parse(readFileSync(new URL("public/parts/index.json", root), "utf8")) as { parts: IoPart[] };

describe("Studio frames of real parts", () => {
  const cases: [string, URL][] = [
    ["MX01-0005", new URL("crates/core/tests/fixtures/MX01-0005.conn", root)],
    ["MX02-0007", new URL("crates/core/tests/fixtures/MX02-0007.conn", root)],
    ["MX07-0008-L", new URL("./fixtures/MX07-0008-L.conn", import.meta.url)],
    ["MX03-0003", new URL("./fixtures/MX03-0003.conn", import.meta.url)],
    ["MX13-0010", new URL("./fixtures/MX13-0010.conn", import.meta.url)],
  ];
  const rotations = axisRotations();

  it.each(cases)("%s: Studio's hole axes land on our connectors", async (name, connUrl) => {
    const f = realFrames.frames[name.toLowerCase()]!;
    expect(f, `${name} in studio-frames.json`).toBeDefined();
    const connectors = partFile(f.part).connectors;
    const axes = connAxes(decodeConn(new Uint8Array(readFileSync(connUrl))));
    expect(axes.length).toBeGreaterThan(0);

    // A few placements: every 5th axis rotation, shifted.
    for (let k = 0; k < rotations.length; k += 5) {
      const rc = rotations[k]!; // column-major
      const r = [rc[0]!, rc[3]!, rc[6]!, rc[1]!, rc[4]!, rc[7]!, rc[2]!, rc[5]!, rc[8]!]; // row by row, as in the file
      const t = [k * 20, -k * 8, 40 - k];
      const { model } = await importIo(text(line(`${name}.dat`, t, r)), index.parts, { frames: realFrames });
      const item = model.main.items[0]!;
      const m = new THREE.Matrix4().fromArray(item.matrix);
      const normal = new THREE.Matrix3().setFromMatrix4(m);
      const ours = connectors.map((c) => ({
        p: new THREE.Vector3(...c.position).applyMatrix4(m),
        a: new THREE.Vector3(...c.axis).applyMatrix3(normal).normalize(),
        len: c.length,
      }));
      const A = new THREE.Matrix3().set(...(r as [number, number, number, number, number, number, number, number, number]));
      for (const s of axes) {
        // Studio's axis in the scene: part frame (LDU) → Studio world → mm, Y up.
        const w = new THREE.Vector3(...s.position).applyMatrix3(A).add(new THREE.Vector3(...t));
        const p = new THREE.Vector3(w.x, -w.y, -w.z).multiplyScalar(MM_PER_LDU);
        const wa = new THREE.Vector3(...s.axis).applyMatrix3(A);
        const a = new THREE.Vector3(wa.x, -wa.y, -wa.z).normalize();
        const hit = ours.some((o) => {
          if (o.a.clone().cross(a).length() > 0.05) return false;
          const d = p.clone().sub(o.p);
          const along = d.dot(o.a);
          return d.clone().addScaledVector(o.a, -along).length() < 0.4 && along > -2 && along < o.len + 2;
        });
        expect(hit, `${name}: Studio axis at ${s.position.join(",")} (LDU)`).toBe(true);
      }
    }
  });

  it("maps most Studio parts with a tight fit", () => {
    const frames = Object.values(realFrames.frames);
    expect(frames.length).toBeGreaterThan(130);
    const tight = frames.filter((f) => f.fit.p90 < 0.05);
    expect(tight.length / frames.length).toBeGreaterThan(0.9);
    // Every mapped part exists in the parts index.
    const ids = new Set(index.parts.map((p) => p.id));
    expect(frames.filter((f) => !ids.has(f.part))).toEqual([]);
  });
});
