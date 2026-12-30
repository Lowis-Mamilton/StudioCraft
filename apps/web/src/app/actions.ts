// Editor commands shared by the toolbar, menus, keyboard shortcuts and the
// three layouts.

import * as THREE from "three";
import {
  contains,
  deleteSubmodel,
  emptyModel,
  explodeSubmodel,
  getAssembly,
  groupItems,
  type Item,
  MAIN,
  makeSubmodel,
  removeItems,
  renameAssembly,
  setHidden,
  transformItems,
  ungroupItems,
} from "../editor/model";
import { decodeScft, encodeScft, fileNameFor, forgetFileHandle, openFile, openFromFile, openHandle, saveToFile } from "../editor/persist";
import type { IoPart } from "../io/importIo";
import type { EditorStore } from "../editor/store";
import type { Controller } from "../viewport/controller";
import type { Viewport } from "../viewport/Viewport";
import { askDiscard } from "./ask";
import type { Checker } from "./checks";

/** Fixed directions to look from. */
export type ViewName = "angled" | "front" | "right" | "top";
const VIEW_DIRECTIONS: Record<ViewName, [number, number, number]> = {
  angled: [1, 0.85, 1.15],
  front: [0, 0, 1],
  right: [1, 0, 0],
  // Not exactly down: the orbit controls need to know which way is up.
  top: [0, 1, 0.0001],
};

export type Notify = (message: string, kind?: "info" | "error") => void;

let clipboard: Item[] | null = null;

export class Actions {
  constructor(
    private store: EditorStore,
    private view: Viewport,
    private ctl: Controller,
    private notify: Notify,
  ) {}

  /** Model checks and fastening, set once the builder has made them. */
  checker: Checker | null = null;
  /** The parts library for the Studio import, set by the builder. */
  ioParts: () => IoPart[] = () => [];

  private get s() {
    return this.store.get();
  }
  private get selection() {
    return new Set(this.s.selection);
  }

  undo = () => this.store.undo();
  redo = () => this.store.redo();
  selectAll = () => this.store.selectAll();

  deleteSelection = () => {
    const ids = this.selection;
    if (ids.size) this.store.edit((m) => removeItems(m, this.s.editing, ids));
  };

  copy = () => {
    const ids = this.selection;
    if (!ids.size) return false;
    clipboard = getAssembly(this.s.model, this.s.editing).items.filter((i) => ids.has(i.id));
    return true;
  };

  paste = (touch = false) => {
    if (!clipboard?.length) return;
    const editing = this.s.editing;
    // A submodel cannot go inside itself.
    const items = clipboard.filter((i) => i.type !== "submodel" || !contains(this.s.model, i.submodel, editing));
    if (items.length) void this.place(items, { touch });
  };

  duplicate = (touch = false) => {
    if (this.copy()) this.paste(touch);
  };

  hideSelection = () => {
    const ids = this.selection;
    if (!ids.size) return;
    this.store.edit((m) => setHidden(m, this.s.editing, ids, true));
    this.store.clearSelection();
  };

  setItemHidden = (id: string, hidden: boolean) => this.store.edit((m) => setHidden(m, this.s.editing, new Set([id]), hidden));

  showAll = () => {
    this.store.setIsolate(null);
    this.store.edit((m) => setHidden(m, this.s.editing, "all", false));
  };

  isolate = () => {
    if (this.s.isolate) this.store.setIsolate(null);
    else if (this.s.selection.size) this.store.setIsolate(this.s.selection);
  };

  group = () => {
    const ids = this.selection;
    if (ids.size < 2) return;
    this.store.edit((m) => groupItems(m, this.s.editing, ids).model, ids);
  };

  ungroup = () => {
    const ids = this.selection;
    if (ids.size) this.store.edit((m) => ungroupItems(m, this.s.editing, ids), ids);
  };

  makeSubmodel = () => {
    const ids = this.selection;
    if (!ids.size) return;
    const box = this.view.boxOf(undefined, ids);
    const pivot = new THREE.Matrix4().makeTranslation(box.isEmpty() ? new THREE.Vector3() : new THREE.Vector3((box.min.x + box.max.x) / 2, box.min.y, (box.min.z + box.max.z) / 2));
    let instance = "";
    this.store.edit((m) => {
      const r = makeSubmodel(m, this.s.editing, ids, pivot);
      instance = r.instance;
      return r.model;
    });
    this.store.select([instance]);
  };

  explode = () => {
    const ids = [...this.s.selection];
    const created: string[] = [];
    this.store.edit((m) => {
      let next = m;
      for (const id of ids) {
        const r = explodeSubmodel(next, this.s.editing, id);
        next = r.model;
        created.push(...r.items);
      }
      return next;
    }, created);
    this.store.select(created);
  };

  openSubmodel = (id: string) => {
    this.ctl.cancel();
    this.store.setEditing(id);
    requestAnimationFrame(() => this.view.frame());
  };

  backToMain = () => this.openSubmodel(MAIN);

  insertSubmodel = (id: string, touch = false) => {
    if (contains(this.s.model, id, this.s.editing)) {
      this.notify("A submodel cannot contain itself.", "error");
      return;
    }
    void this.place([{ id: "new", type: "submodel", submodel: id, matrix: new THREE.Matrix4().elements.slice() }], { touch });
  };

  renameSubmodel = (id: string, name: string) => this.store.edit((m) => renameAssembly(m, id, name));

  deleteSubmodel = (id: string) => {
    if (!this.store.edit((m) => deleteSubmodel(m, id))) this.notify("This submodel is still used in the model.", "error");
  };

  /** Turns the selection about its centre (touch layouts have no rotate keys). */
  rotateSelection = (axis: "x" | "y" | "z", degrees: number) => {
    const ids = this.selection;
    if (!ids.size) return;
    const box = this.view.boxOf(undefined, ids);
    if (box.isEmpty()) return;
    const c = box.getCenter(new THREE.Vector3());
    const dir = new THREE.Vector3(axis === "x" ? 1 : 0, axis === "y" ? 1 : 0, axis === "z" ? 1 : 0);
    const delta = new THREE.Matrix4()
      .makeTranslation(c)
      .multiply(new THREE.Matrix4().makeRotationAxis(dir, THREE.MathUtils.degToRad(degrees)))
      .multiply(new THREE.Matrix4().makeTranslation(c.clone().negate()));
    this.store.edit((m) => transformItems(m, this.s.editing, ids, delta));
  };

  /** Moves the selection by an exact distance in millimetres. */
  moveSelection = (by: THREE.Vector3) => {
    const ids = this.selection;
    if (ids.size && by.lengthSq() > 0) this.store.edit((m) => transformItems(m, this.s.editing, ids, new THREE.Matrix4().makeTranslation(by)));
  };

  /** Moves the selection along the ground axis nearest to a direction on screen, or up and down. */
  nudge = ([right, away, up]: readonly [number, number, number], distance: number) => {
    const d = this.view.viewDirection().negate().setY(0);
    // Looking straight down there is no "away" on the ground: the top of the screen is -z.
    if (d.lengthSq() < 1e-4) d.set(0, 0, -1);
    const forward = Math.abs(d.x) > Math.abs(d.z) ? new THREE.Vector3(Math.sign(d.x), 0, 0) : new THREE.Vector3(0, 0, Math.sign(d.z));
    const side = new THREE.Vector3().crossVectors(forward, new THREE.Vector3(0, 1, 0));
    this.moveSelection(side.multiplyScalar(right).addScaledVector(forward, away).add(new THREE.Vector3(0, up, 0)).multiplyScalar(distance));
  };

  // ---- Checks and fastening (ADR 0010) ------------------------------------

  /** Screws and nuts through every hole stack without one (only the selection's when there is one). */
  fasten = async () => {
    if (!this.checker) return;
    this.ctl.cancel();
    const r = await this.checker.fasten(this.view.camera.position.clone());
    const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
    if (!r.items.length) {
      this.notify(r.skipped.length ? `Nothing fastened: ${r.skipped[0]!.reason}.` : "Nothing to fasten: no lined-up holes without a screw.");
      return;
    }
    const left = r.skipped.length ? ` ${plural(r.skipped.length, "stack")} left: ${r.skipped[0]!.reason}.` : "";
    this.notify(`Fastened ${plural(r.fastened, "hole stack")}: ${plural(r.screws, "screw")}${r.nuts ? ` and ${plural(r.nuts, "nut")}` : ""}.${left}`);
  };

  /** Kit mode (ADR 0011): the set the model is built from; undoable, saved with the model. */
  setKit = (id: string | null) => this.store.edit((m) => ((m.kit ?? null) === id ? m : { ...m, kit: id }));

  /** Selects the parts of a check result and brings them into view. */
  showIssue = (tops: string[]) => {
    this.store.select(tops);
    this.frameSelection();
  };

  frameAll = () => this.view.frame();
  lookFrom = (name: ViewName) => this.view.frame(undefined, new THREE.Vector3(...VIEW_DIRECTIONS[name]));
  frameSelection = () => {
    const ids = this.s.selection;
    this.view.frame(ids.size ? this.view.boxOf(undefined, ids) : undefined);
  };

  // ---- Files --------------------------------------------------------------

  newModel = async () => {
    if (this.s.dirty && !(await askDiscard())) return;
    this.ctl.cancel();
    forgetFileHandle();
    this.store.load(emptyModel(), null);
  };

  save = async (saveAs = false) => {
    try {
      const png = await this.view.thumbnail();
      const bytes = encodeScft(this.s.model, png ? new Uint8Array(await png.arrayBuffer()) : null);
      const name = await saveToFile(bytes, this.s.fileName ?? fileNameFor(this.s.model), saveAs);
      if (name) {
        this.store.markSaved(name);
        this.notify(`Saved ${name}`);
      }
    } catch (e) {
      this.notify(`Could not save: ${(e as Error).message}`, "error");
    }
  };

  /** The rover that comes with the app, as a new model. */
  openExample = async () => {
    if (this.s.dirty && !(await askDiscard())) return;
    try {
      const r = await fetch(new URL("examples/rover.scft", document.baseURI));
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const model = decodeScft(new Uint8Array(await r.arrayBuffer()));
      this.ctl.cancel();
      forgetFileHandle();
      this.store.load(model, null);
      setTimeout(() => this.view.frame(), 50);
    } catch (e) {
      this.notify(`Could not open the example: ${(e as Error).message}`, "error");
    }
  };

  open = async () => {
    if (this.s.dirty && !(await askDiscard())) return;
    try {
      const r = await openFromFile();
      if (r) this.loaded(r.model, r.name);
    } catch (e) {
      this.notify(`Could not open: ${(e as Error).message}`, "error");
    }
  };

  /** Opens a Studio 2.0 model (.io, or LDraw .ldr / .mpd) as a new StudioCraft model (ADR 0008). */
  importStudio = async (file?: File) => {
    if (!file) {
      if (this.s.dirty && !(await askDiscard())) return;
      file = (await pickFile(".io,.ldr,.mpd")) ?? undefined;
      if (!file) return;
    }
    try {
      const { importIo } = await import("../io/importIo");
      const name = file.name.replace(/\.(io|ldr|mpd)$/i, "");
      const { model, warnings } = await importIo(new Uint8Array(await file.arrayBuffer()), this.ioParts(), { name });
      forgetFileHandle();
      this.ctl.cancel();
      this.store.load(model, null, true);
      const count = model.main.items.length + model.submodels.reduce((n, s) => n + s.items.length, 0);
      const more = warnings.length > 2 ? ` (+${warnings.length - 2} more)` : "";
      this.notify(`Imported ${file.name}: ${count} items.${warnings.length ? ` ${warnings.slice(0, 2).join("; ")}${more}` : ""}`, warnings.length ? "error" : "info");
      setTimeout(() => this.view.frame(), 50);
    } catch (e) {
      this.notify(`Could not import ${file.name}: ${(e as Error).message}`, "error");
    }
  };

  /** A model file opened from the device's file list with the installed app. */
  openLaunched = async (handle: unknown) => {
    if (this.s.dirty && !(await askDiscard())) return;
    try {
      const r = await openHandle(handle);
      this.loaded(r.model, r.name);
    } catch (e) {
      this.notify(`Could not open: ${(e as Error).message}`, "error");
    }
  };

  /** Starts placing, and says so when the part's files cannot be had. */
  place = (...args: Parameters<Controller["beginPlacing"]>) => this.loadsPart(this.ctl.beginPlacing(...args));
  placePart = (...args: Parameters<Controller["placePart"]>) => this.loadsPart(this.ctl.placePart(...args));
  private loadsPart = (started: Promise<void>) => started.catch((e) => (console.warn(e), this.notify("This part isn't on this device yet. Connect to the internet and try again.", "error")));

  openDropped = async (file: File) => {
    if (/\.(io|ldr|mpd)$/i.test(file.name)) return this.importStudio(file);
    try {
      this.loaded(await openFile(file), file.name);
    } catch (e) {
      this.notify(`Could not open: ${(e as Error).message}`, "error");
    }
  };

  private loaded(model: ReturnType<typeof emptyModel>, name: string) {
    this.ctl.cancel();
    this.store.load(model, name);
    this.notify(`Opened ${name}`);
    setTimeout(() => this.view.frame(), 50);
  }
}

/** A file chosen through a hidden <input type="file">, or null when cancelled. */
function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.addEventListener("cancel", () => resolve(null));
    input.click();
  });
}
