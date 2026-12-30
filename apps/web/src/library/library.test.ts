import { afterEach, describe, expect, it, vi } from "vitest";
import { type PartIndexEntry, paintOf } from "../parts/partFile";
import { buildLibrary, loadCatalog, NOT_IN_STORE, readPart } from "./library";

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

describe("store catalog", () => {
  afterEach(() => vi.unstubAllGlobals());
  /** Answers every request with `name` after `delay` ms, on top of what `saved` holds. */
  const setUp = (saved: Map<string, Response>, name: string, delay: number) => {
    vi.stubGlobal("caches", { open: async () => ({ match: async (k: string) => saved.get(k)?.clone(), put: async (k: string, r: Response) => void saved.set(k, r) }) });
    vi.stubGlobal("fetch", () => new Promise((resolve) => setTimeout(resolve, delay, Response.json([{ name }]))));
  };
  const load = () => loadCatalog("https://store/", 40).then((r) => [r.source, r.data?.products[0]?.name]);

  it("starts with the last copy when the store answers late, and keeps the new one for next time", async () => {
    const saved = new Map<string, Response>();
    setUp(saved, "first", 80);
    expect(await load()).toEqual(["live", "first"]); // nothing saved yet: waits
    setUp(saved, "second", 80);
    expect(await load()).toEqual(["cached", "first"]);
    await new Promise((r) => setTimeout(r, 80));
    vi.stubGlobal("fetch", () => Promise.reject(new Error("offline")));
    expect(await load()).toEqual(["cached", "second"]);
    setUp(saved, "third", 0);
    expect(await load()).toEqual(["live", "third"]);
  });
});

describe("a store that does not answer", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("does not keep a first visitor waiting for ever", async () => {
    vi.stubGlobal("caches", { open: async () => ({ match: async () => undefined, put: async () => undefined }) });
    vi.stubGlobal("fetch", () => new Promise(() => undefined));
    expect(await loadCatalog("https://store/", 10, 30)).toEqual({ data: null, source: "none" });
  });
});

describe("part files", () => {
  afterEach(() => vi.unstubAllGlobals());
  const answers = (...list: (Response | Error)[]) => {
    const fetch = vi.fn(async () => {
      const next = list.shift()!;
      if (next instanceof Error) throw next;
      return next;
    });
    vi.stubGlobal("document", { baseURI: "https://app/" });
    vi.stubGlobal("fetch", fetch);
    return fetch;
  };
  const read = () => readPart("a.json", (r) => r.json(), 1);

  it("are asked for again when the connection breaks, but not when they do not exist", async () => {
    answers(new Error("reset"), new Response("{", {}), Response.json(7));
    expect(await read()).toBe(7);
    const missing = answers(new Response("", { status: 404 }));
    await expect(read()).rejects.toThrow("404");
    expect(missing).toHaveBeenCalledTimes(1);
    const down = answers(new Error("1"), new Error("2"), new Error("3"));
    await expect(read()).rejects.toThrow("3");
    expect(down).toHaveBeenCalledTimes(3);
  });
});

describe("paint", () => {
  it("prefers the piece's colour over the colour of all pieces", () => {
    const paint = { "#cad1ee": "#222222", "#cad1ee/2": "#1c5fae" };
    expect(["#cad1ee/1", "#cad1ee/2", "#ffffff"].map((m) => paintOf(m, paint))).toEqual(["#222222", "#1c5fae", null]);
  });
});
