// The model document (saved as model.json inside .scft, ADR 0004 / 0007) and
// the pure edits on it. Every edit returns a new document; items it does not
// touch keep their identity, so undo snapshots and the viewport diff are cheap.

import * as THREE from "three";

/** 4×4 transform, column-major (THREE.Matrix4.elements), millimetres, Y up. */
export type Mat = number[];

interface ItemBase {
  id: string;
  matrix: Mat;
  hidden?: boolean;
  /** Group id within the same assembly; flat (ADR 0007). */
  group?: string;
}

export interface PartItem extends ItemBase {
  type: "part";
  /** Part id: the STEP file name (parts/<id>.glb). */
  part: string;
  /** Product code for BOM and cart; null for parts not in the store. */
  product: string | null;
}

export interface SubmodelItem extends ItemBase {
  type: "submodel";
  submodel: string;
}

export type Item = PartItem | SubmodelItem;

export interface Group {
  id: string;
  name: string;
}

/** A building step of the instructions (ADR 0012): items put in together, and the camera direction to show it from. */
export interface Step {
  items: string[];
  view?: [number, number, number];
  // How the step is printed (ADR 0012); all optional, absent means automatic.
  /** Printed number; the steps after it count on from here. */
  number?: number;
  /** Size of the picture, 1 = fills its place. */
  zoom?: number;
  /** Picture moved right and down, as a share of its place. */
  shift?: [number, number];
  /** Pieces shown per callout entry (part id, or "sub:<id>") instead of the real count; 0 leaves it out. */
  parts?: Record<string, number>;
  /** Text printed under the picture. */
  note?: string;
  /** Print "Turn the model" (or not) whatever the angles are. */
  turn?: boolean;
  /** Number, parts box and note dragged from their usual place (mm). */
  move?: Partial<Record<"number" | "parts" | "note", [number, number]>>;
}

/** Settings of the printed instructions; absent values are the defaults in app/bookPages.ts. */
export interface Booklet {
  title?: string;
  subtitle?: string;
  paper?: "a4" | "letter";
  perPage?: 1 | 2 | 4;
  cover?: boolean;
  partsList?: boolean;
  /** Part codes under the pictures in the parts boxes. */
  codes?: boolean;
  /** Tint what each step adds. */
  highlight?: boolean;
}

export interface Assembly {
  id: string;
  name: string;
  items: Item[];
  groups: Group[];
  /** Arranged instruction steps; absent means automatic. */
  steps?: Step[];
}

export interface Model {
  formatVersion: 1;
  app: "StudioCraft";
  name: string;
  main: Assembly;
  submodels: Assembly[];
  /** Printed instructions (ADR 0012). Optional. */
  booklet?: Booklet;
  /** Kit mode (ADR 0011): the MATRIX set the model is built from. Optional; formatVersion stays 1. */
  kit?: string | null;
}

export const MAIN = "main";

export function uid(prefix = ""): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return prefix + [...bytes].map((b) => (b % 36).toString(36)).join("");
}

export function emptyModel(name = "Untitled"): Model {
  return { formatVersion: 1, app: "StudioCraft", name, main: { id: MAIN, name: "Main model", items: [], groups: [] }, submodels: [] };
}

export const IDENTITY: Mat = new THREE.Matrix4().elements.slice();

/** Rounds away float noise so saved files stay readable and diffs stable. */
export function cleanMat(m: THREE.Matrix4 | Mat): Mat {
  const e = Array.isArray(m) ? m : m.elements;
  return e.map((v) => {
    const r = Math.round(v * 1e6) / 1e6;
    return Object.is(r, -0) ? 0 : r;
  });
}

export const toMatrix = (m: Mat) => new THREE.Matrix4().fromArray(m);

export function getAssembly(model: Model, id: string): Assembly {
  if (id === MAIN) return model.main;
  const a = model.submodels.find((s) => s.id === id);
  if (!a) throw new Error(`No assembly ${id}`);
  return a;
}

export function updateAssembly(model: Model, id: string, fn: (a: Assembly) => Assembly): Model {
  if (id === MAIN) return { ...model, main: fn(model.main) };
  return { ...model, submodels: model.submodels.map((s) => (s.id === id ? fn(s) : s)) };
}

/** A part instance as drawn: its path through submodels and its world matrix. */
export interface FlatPart {
  /** Unique path: "<top item id>/<nested item id>/…". */
  key: string;
  /** The item of the edited assembly it belongs to (the unit that gets selected). */
  top: string;
  part: string;
  product: string | null;
  matrix: THREE.Matrix4;
  hidden: boolean;
}

/** All part instances of an assembly, with submodels expanded. */
export function flatten(model: Model, assemblyId: string): FlatPart[] {
  return flattenItems(model, getAssembly(model, assemblyId).items, [assemblyId]);
}

/** Part instances of a list of items (with submodels expanded), e.g. a clipboard. */
export function flattenItems(model: Model, items: Item[], stack: string[] = []): FlatPart[] {
  const out: FlatPart[] = [];
  const walk = (list: Item[], parent: THREE.Matrix4 | null, path: string, top: string | null, hidden: boolean, stack: string[]) => {
    for (const item of list) {
      const m = toMatrix(item.matrix);
      if (parent) m.premultiply(parent);
      const key = path ? `${path}/${item.id}` : item.id;
      const t = top ?? item.id;
      const h = hidden || !!item.hidden;
      if (item.type === "part") out.push({ key, top: t, part: item.part, product: item.product, matrix: m, hidden: h });
      else if (!stack.includes(item.submodel)) {
        const sub = model.submodels.find((s) => s.id === item.submodel);
        if (sub) walk(sub.items, m, key, t, h, [...stack, item.submodel]);
      }
    }
  };
  walk(items, null, "", null, false, stack);
  return out;
}

/** Does assembly `outer` contain `inner`, directly or through other submodels? */
export function contains(model: Model, outer: string, inner: string): boolean {
  if (outer === inner) return true;
  const seen = new Set<string>();
  const walk = (id: string): boolean => {
    if (seen.has(id)) return false;
    seen.add(id);
    const a = id === MAIN ? model.main : model.submodels.find((s) => s.id === id);
    return !!a?.items.some((i) => i.type === "submodel" && (i.submodel === inner || walk(i.submodel)));
  };
  return walk(outer);
}

/** Item ids widened to whole groups (clicking one member selects its group). */
export function expandGroups(assembly: Assembly, ids: Iterable<string>): Set<string> {
  const set = new Set(ids);
  const groups = new Set(assembly.items.filter((i) => set.has(i.id) && i.group).map((i) => i.group));
  if (groups.size) for (const i of assembly.items) if (i.group && groups.has(i.group)) set.add(i.id);
  return set;
}

// ---- Edits ---------------------------------------------------------------

export function addItems(model: Model, assemblyId: string, items: Item[]): Model {
  return updateAssembly(model, assemblyId, (a) => ({ ...a, items: [...a.items, ...items] }));
}

export function removeItems(model: Model, assemblyId: string, ids: ReadonlySet<string>): Model {
  return updateAssembly(model, assemblyId, (a) => pruneGroups({ ...a, items: a.items.filter((i) => !ids.has(i.id)) }));
}

/** Applies `delta` (world-space) to the items' matrices. */
export function transformItems(model: Model, assemblyId: string, ids: ReadonlySet<string>, delta: THREE.Matrix4): Model {
  return updateAssembly(model, assemblyId, (a) => ({
    ...a,
    items: a.items.map((i) => (ids.has(i.id) ? { ...i, matrix: cleanMat(toMatrix(i.matrix).premultiply(delta)) } : i)),
  }));
}

export function setHidden(model: Model, assemblyId: string, ids: ReadonlySet<string> | "all", hidden: boolean): Model {
  return updateAssembly(model, assemblyId, (a) => ({
    ...a,
    items: a.items.map((i) => {
      if (ids !== "all" && !ids.has(i.id)) return i;
      if (!!i.hidden === hidden) return i;
      const { hidden: _, ...rest } = i;
      return (hidden ? { ...rest, hidden: true } : rest) as Item;
    }),
  }));
}

export function groupItems(model: Model, assemblyId: string, ids: ReadonlySet<string>, name?: string): { model: Model; group: string } {
  const group = uid("g");
  const next = updateAssembly(model, assemblyId, (a) =>
    pruneGroups({
      ...a,
      groups: [...a.groups, { id: group, name: name ?? `Group ${a.groups.length + 1}` }],
      items: a.items.map((i) => (ids.has(i.id) ? { ...i, group } : i)),
    }),
  );
  return { model: next, group };
}

export function ungroupItems(model: Model, assemblyId: string, ids: ReadonlySet<string>): Model {
  return updateAssembly(model, assemblyId, (a) =>
    pruneGroups({
      ...a,
      items: a.items.map((i) => {
        if (!ids.has(i.id) || !i.group) return i;
        const { group: _, ...rest } = i;
        return rest as Item;
      }),
    }),
  );
}

/** Drops groups with fewer than two members. */
function pruneGroups(a: Assembly): Assembly {
  const counts = new Map<string, number>();
  for (const i of a.items) if (i.group) counts.set(i.group, (counts.get(i.group) ?? 0) + 1);
  const keep = new Set([...counts].filter(([, n]) => n >= 2).map(([g]) => g));
  if (keep.size === a.groups.length && a.items.every((i) => !i.group || keep.has(i.group))) return a;
  return {
    ...a,
    groups: a.groups.filter((g) => keep.has(g.id)),
    items: a.items.map((i) => {
      if (!i.group || keep.has(i.group)) return i;
      const { group: _, ...rest } = i;
      return rest as Item;
    }),
  };
}

/**
 * Moves the items into a new submodel whose origin is `pivot` (world), and puts
 * one instance of it where they were.
 */
export function makeSubmodel(model: Model, assemblyId: string, ids: ReadonlySet<string>, pivot: THREE.Matrix4, name?: string): { model: Model; instance: string; submodel: string } {
  const source = getAssembly(model, assemblyId);
  const inverse = pivot.clone().invert();
  const moved = source.items
    .filter((i) => ids.has(i.id))
    .map((i) => {
      const { group: _, ...rest } = i;
      return { ...rest, matrix: cleanMat(toMatrix(i.matrix).premultiply(inverse)) } as Item;
    });
  const submodel: Assembly = { id: uid("s"), name: name ?? `Submodel ${model.submodels.length + 1}`, items: moved, groups: [] };
  const instance: SubmodelItem = { id: uid("i"), type: "submodel", submodel: submodel.id, matrix: cleanMat(pivot) };
  let next: Model = { ...model, submodels: [...model.submodels, submodel] };
  next = updateAssembly(next, assemblyId, (a) => pruneGroups({ ...a, items: [...a.items.filter((i) => !ids.has(i.id)), instance] }));
  return { model: next, instance: instance.id, submodel: submodel.id };
}

/** Replaces a submodel instance with copies of its items. */
export function explodeSubmodel(model: Model, assemblyId: string, itemId: string): { model: Model; items: string[] } {
  const assembly = getAssembly(model, assemblyId);
  const inst = assembly.items.find((i) => i.id === itemId);
  if (!inst || inst.type !== "submodel") return { model, items: [] };
  const sub = getAssembly(model, inst.submodel);
  const parent = toMatrix(inst.matrix);
  const copies = sub.items.map((i) => {
    const { group: _, ...rest } = i;
    return { ...rest, id: uid("i"), matrix: cleanMat(toMatrix(i.matrix).premultiply(parent)) } as Item;
  });
  const next = updateAssembly(model, assemblyId, (a) => ({ ...a, items: a.items.flatMap((i) => (i.id === itemId ? copies : [i])) }));
  return { model: next, items: copies.map((c) => c.id) };
}

export function renameAssembly(model: Model, id: string, name: string): Model {
  return updateAssembly(model, id, (a) => ({ ...a, name }));
}

export function isSubmodelUsed(model: Model, id: string): boolean {
  return [model.main, ...model.submodels].some((a) => a.items.some((i) => i.type === "submodel" && i.submodel === id));
}

export function deleteSubmodel(model: Model, id: string): Model {
  if (isSubmodelUsed(model, id)) return model;
  return { ...model, submodels: model.submodels.filter((s) => s.id !== id) };
}

/** Number of part instances, submodels expanded (what the BOM will count). */
export const partCount = (model: Model, assemblyId = MAIN) => flatten(model, assemblyId).length;

/** Changes settings of the printed instructions; undefined goes back to the default. */
export function setBooklet(model: Model, patch: Booklet): Model {
  const merged = Object.fromEntries(Object.entries({ ...model.booklet, ...patch }).filter(([, v]) => v !== undefined && v !== "")) as Booklet;
  const { booklet: _old, ...rest } = model;
  return Object.keys(merged).length ? { ...rest, booklet: merged } : rest;
}

/** Stores an assembly's instruction steps (null goes back to automatic steps). */
export function setSteps(model: Model, assemblyId: string, steps: Step[] | null): Model {
  return updateAssembly(model, assemblyId, (a) => {
    const { steps: _old, ...rest } = a;
    return steps ? { ...rest, steps } : rest;
  });
}
