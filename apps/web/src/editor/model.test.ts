import * as THREE from "three";
import { describe, expect, it } from "vitest";
import {
  addItems,
  cleanMat,
  contains,
  emptyModel,
  explodeSubmodel,
  flatten,
  groupItems,
  type Item,
  MAIN,
  makeSubmodel,
  type Model,
  removeItems,
  setHidden,
  transformItems,
  ungroupItems,
} from "./model";
import { decodeScft, encodeScft, parseModel } from "./persist";
import { EditorStore } from "./store";

const at = (x: number, y = 0, z = 0) => cleanMat(new THREE.Matrix4().makeTranslation(x, y, z));
const part = (id: string, x: number): Item => ({ id, type: "part", part: "01-0005", product: "01-0005", matrix: at(x) });
const withParts = (...items: Item[]): Model => addItems(emptyModel(), MAIN, items);
const pos = (m: THREE.Matrix4) => new THREE.Vector3().setFromMatrixPosition(m).toArray();

describe("model edits", () => {
  it("keeps untouched items identical so snapshots stay cheap", () => {
    const m = withParts(part("a", 0), part("b", 8));
    const next = transformItems(m, MAIN, new Set(["b"]), new THREE.Matrix4().makeTranslation(0, 5, 0));
    expect(next.main.items[0]).toBe(m.main.items[0]);
    expect(next.main.items[1]!.matrix.slice(12, 15)).toEqual([8, 5, 0]);
  });

  it("makes a submodel at a pivot and explodes it back in place", () => {
    const m = withParts(part("a", 10), part("b", 18), part("c", 100));
    const pivot = new THREE.Matrix4().makeTranslation(14, 0, 0);
    const { model, instance, submodel } = makeSubmodel(m, MAIN, new Set(["a", "b"]), pivot, "Arm");
    expect(model.main.items.map((i) => i.id)).toEqual(["c", instance]);
    expect(model.submodels[0]!.items.map((i) => i.matrix.slice(12, 15))).toEqual([
      [-4, 0, 0],
      [4, 0, 0],
    ]);
    // Drawn where they were.
    expect(flatten(model, MAIN).map((p) => pos(p.matrix)[0])).toEqual([100, 10, 18]);
    expect(flatten(model, MAIN).filter((p) => p.top === instance)).toHaveLength(2);
    const exploded = explodeSubmodel(model, MAIN, instance).model;
    expect(flatten(exploded, MAIN).map((p) => pos(p.matrix)[0])).toEqual([100, 10, 18]);
    expect(exploded.main.items.every((i) => i.type === "part")).toBe(true);
    expect(submodel).toBe(model.submodels[0]!.id);
  });

  it("knows which submodels contain which, so none goes inside itself", () => {
    const m = withParts(part("a", 0));
    const inner = makeSubmodel(m, MAIN, new Set(["a"]), new THREE.Matrix4());
    const outer = makeSubmodel(inner.model, MAIN, new Set([inner.instance]), new THREE.Matrix4());
    expect(contains(outer.model, outer.submodel, inner.submodel)).toBe(true);
    expect(contains(outer.model, inner.submodel, outer.submodel)).toBe(false);
    expect(contains(outer.model, inner.submodel, inner.submodel)).toBe(true);
  });

  it("drops groups that fall below two members", () => {
    const m = withParts(part("a", 0), part("b", 8), part("c", 16));
    const g = groupItems(m, MAIN, new Set(["a", "b"])).model;
    expect(g.main.groups).toHaveLength(1);
    expect(removeItems(g, MAIN, new Set(["a"])).main.groups).toHaveLength(0);
    expect(ungroupItems(g, MAIN, new Set(["a", "b"])).main.items.some((i) => i.group)).toBe(false);
  });

  it("hides and shows without leaving stray flags", () => {
    const m = withParts(part("a", 0), part("b", 8));
    const hidden = setHidden(m, MAIN, new Set(["a"]), true);
    expect(flatten(hidden, MAIN).map((p) => p.hidden)).toEqual([true, false]);
    expect(setHidden(hidden, MAIN, "all", false).main.items[0]).not.toHaveProperty("hidden");
  });
});

describe("EditorStore", () => {
  it("undoes and redoes whole edits and keeps the selection valid", () => {
    const store = new EditorStore();
    store.edit((m) => addItems(m, MAIN, [part("a", 0)]), ["a"]);
    store.edit((m) => addItems(m, MAIN, [part("b", 8)]), ["b"]);
    expect(store.get().selection).toEqual(new Set(["b"]));
    store.undo();
    expect(store.get().model.main.items).toHaveLength(1);
    expect(store.get().selection.size).toBe(0);
    store.redo();
    expect(store.get().model.main.items).toHaveLength(2);
    store.undo();
    store.edit((m) => addItems(m, MAIN, [part("c", 16)]));
    expect(store.get().canRedo).toBe(false);
  });

  it("selects whole groups", () => {
    const store = new EditorStore(groupItems(withParts(part("a", 0), part("b", 8), part("c", 16)), MAIN, new Set(["a", "b"])).model);
    store.select(["a"]);
    expect(store.get().selection).toEqual(new Set(["a", "b"]));
    store.select(["c"], "add");
    store.select(["b"], "toggle");
    expect(store.get().selection).toEqual(new Set(["c"]));
  });
});

describe(".scft files", () => {
  it("round-trips a model with submodels, groups and hidden items", () => {
    let m = withParts(part("a", 0), part("b", 8), part("c", 16));
    m = makeSubmodel(m, MAIN, new Set(["a"]), new THREE.Matrix4().makeTranslation(1, 2, 3), "Wheel").model;
    m = groupItems(m, MAIN, new Set(["b", "c"])).model;
    m = setHidden(m, MAIN, new Set(["c"]), true);
    const back = decodeScft(encodeScft({ ...m, name: "Robot" }, new Uint8Array([137, 80, 78, 71])));
    expect(back).toEqual({ ...m, name: "Robot" });
  });

  it("rejects other files and future formats", () => {
    expect(() => decodeScft(new Uint8Array([1, 2, 3]))).toThrow(/not a StudioCraft model/);
    expect(() => parseModel({ app: "StudioCraft", formatVersion: 2, main: { items: [] } })).toThrow(/format 2/);
    expect(() => parseModel({ hello: 1 })).toThrow(/Not a StudioCraft/);
  });
});
