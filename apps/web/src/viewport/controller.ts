// Pointer interaction (ADR 0007): placing new parts, dragging parts with
// connector snapping, click and box selection, hover. Mouse and touch share
// the same state machine; only the gestures that start a mode differ.

import * as THREE from "three";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";
import { connectorsOf, ensureConnectors, type LibraryPart } from "../library/library";
import { addItems, cleanMat, flatten, flattenItems, getAssembly, type Item, toMatrix, transformItems, uid } from "../editor/model";
import { mating, nearestConnector, pickTarget, solveSnap, type SnapConnector, type SnapState } from "../editor/snap";
import type { EditorStore } from "../editor/store";
import { type Viewport, worldConnector } from "./Viewport";

/** MATRIX hole pitch: free placement on the ground snaps to it. */
export const PITCH = 8;
const DRAG_START_PX = 5;

export type Mode = "idle" | "placing" | "moving" | "box";

export interface ControllerState {
  mode: Mode;
  /** What the moving part is attached by, e.g. "M4 hole → M4 hole"; null when free. */
  snap: string | null;
  /** Selection rectangle in client pixels. */
  box: { x0: number; y0: number; x1: number; y1: number } | null;
  /** Placing from a touch: the part waits for the Place button. */
  awaitingConfirm: boolean;
}

interface UnitPart {
  key: string;
  part: string;
  /** Transform relative to the unit frame. */
  local: THREE.Matrix4;
}

/** Parts that move together while placing or dragging. */
interface Unit {
  /** New items (placing) or ids of existing items (moving). */
  items: Item[] | null;
  moving: ReadonlySet<string>;
  parts: UnitPart[];
  connectors: SnapConnector[];
  /** Local bounding box of the unit. */
  box: THREE.Box3;
  /** Unit frame at the start; the result is a new frame. */
  frame0: THREE.Matrix4;
  pref: THREE.Quaternion;
  frame: THREE.Matrix4;
}

const LABELS: Record<string, string> = {
  hole_m4: "M4 hole",
  hole_m3: "M3 hole",
  hole_m2: "M2 hole",
  hole_pin: "pin hole",
  bore6: "6 mm bore",
  bore8: "8 mm bore",
  bore_d4: "4 mm D bore",
  bore_d6: "6 mm D bore",
  hole_m3_tapped: "M3 threaded hole",
  shaft4: "4 mm shaft",
  shaft3: "3 mm shaft",
  shaft2: "M2 screw",
  shaft6: "6 mm shaft",
  shaft8: "8 mm spigot",
  shaft_d4: "4 mm D shaft",
  shaft_d6: "6 mm D shaft",
  tt_shaft: "TT shaft",
  tt_bore: "TT bore",
  servo_shaft: "servo spline",
  servo_bore: "servo horn",
};

export class Controller {
  private listeners = new Set<() => void>();
  private st: ControllerState = { mode: "idle", snap: null, box: null, awaitingConfirm: false };
  private unit: Unit | null = null;
  readonly snapState: SnapState = { active: 0, flip: false, spin: 0, spinStep: 90 };
  private down: { id: number; x: number; y: number; button: number; touch: boolean; hit: string | null; started: boolean; point: THREE.Vector3 | null } | null = null;
  private lastPointer: { x: number; y: number } | null = null;
  private keepPlacing = false;
  private hovered: string | null = null;
  readonly gizmo: TransformControls;
  private pivot = new THREE.Object3D();
  private gizmoStart: THREE.Matrix4 | null = null;
  private disposers: (() => void)[] = [];
  /** Re-sends the model view to the viewport (owned by the app). */
  refresh: () => void = () => {};

  constructor(
    private view: Viewport,
    private store: EditorStore,
    private library: Map<string, LibraryPart>,
  ) {
    const c = view.canvas;
    const on = <K extends keyof HTMLElementEventMap>(el: HTMLElement | Window, type: K, fn: (e: HTMLElementEventMap[K]) => void, opts?: AddEventListenerOptions) => {
      el.addEventListener(type, fn as EventListener, opts);
      this.disposers.push(() => el.removeEventListener(type, fn as EventListener, opts));
    };
    // Capture: runs before OrbitControls, so a gesture we take never orbits.
    on(c, "pointerdown", (e) => this.onDown(e), { capture: true });
    on(window, "pointermove", (e) => this.onMove(e));
    on(window, "pointerup", (e) => this.onUp(e));
    on(window, "pointercancel", (e) => this.onUp(e, true));
    on(c, "contextmenu", (e) => e.preventDefault());
    on(c, "pointerleave", () => this.setHover(null));

    this.gizmo = new TransformControls(view.camera, c);
    this.gizmo.setTranslationSnap(PITCH);
    this.gizmo.setRotationSnap(THREE.MathUtils.degToRad(15));
    // Bigger handles for fingers.
    this.gizmo.setSize(window.matchMedia("(pointer: coarse)").matches ? 1.8 : 1.25);
    view.scene.add(this.pivot, this.gizmo.getHelper());
    this.gizmo.addEventListener("change", () => this.onGizmoChange());
    this.gizmo.addEventListener("dragging-changed", (e) => this.onGizmoDragging(e.value as boolean));
    this.disposers.push(store.subscribe(() => this.syncGizmo()));
  }

  dispose() {
    for (const d of this.disposers) d();
    this.gizmo.dispose();
  }

  get = () => this.st;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  private set(patch: Partial<ControllerState>) {
    this.st = { ...this.st, ...patch };
    for (const fn of this.listeners) fn();
  }

  /** Overrides and hover for the viewport, merged with the model view by the app. */
  overrides(): Map<string, THREE.Matrix4> {
    const out = new Map<string, THREE.Matrix4>();
    if (this.unit && !this.unit.items) for (const p of this.unit.parts) out.set(p.key, this.unit.frame.clone().multiply(p.local));
    return out;
  }
  hoveredItem = () => this.hovered;

  // ---- Units -----------------------------------------------------------

  private async makeUnit(items: Item[] | null, moving: ReadonlySet<string>, frame0: THREE.Matrix4, grab?: THREE.Vector3): Promise<Unit> {
    const model = this.store.get().model;
    const flat = items ? flattenItems(model, items) : flatten(model, this.store.get().editing).filter((p) => moving.has(p.top));
    await Promise.all([ensureConnectors(flat.map((p) => p.part)), this.view.ensureMeshes(flat.map((p) => p.part))]);
    const inv = frame0.clone().invert();
    const box = new THREE.Box3();
    const connectors: SnapConnector[] = [];
    const parts = flat.map((p) => {
      const local = inv.clone().multiply(p.matrix);
      const info = this.library.get(p.part);
      if (info) {
        const b = new THREE.Box3(new THREE.Vector3(...info.bounds.min), new THREE.Vector3(...info.bounds.max));
        const center = b.getCenter(new THREE.Vector3());
        box.union(b.applyMatrix4(local));
        for (const c of connectorsOf(p.part)) connectors.push({ ...worldConnector(c, center, local), id: `${p.key}:${c.id}` });
      }
      return { key: p.key, part: p.part, local };
    });
    if (grab) {
      // The connector nearest where the part was grabbed is tried first.
      const g = grab.clone().applyMatrix4(inv);
      const first = nearestConnector(connectors, g);
      if (first) connectors.sort((a, b) => (a === first ? -1 : b === first ? 1 : 0));
    }
    if (box.isEmpty()) box.set(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1));
    const pref = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(frame0));
    return { items, moving, parts, connectors, box, frame0, pref, frame: frame0.clone() };
  }

  /** Starts placing new items (a palette part, a paste, a submodel). */
  async beginPlacing(items: Item[], opts: { touch?: boolean; keepPlacing?: boolean } = {}) {
    this.cancel();
    this.keepPlacing = !!opts.keepPlacing;
    Object.assign(this.snapState, { active: 0, flip: false, spin: 0 });
    // Unit frame: the first item's frame, so a paste keeps its orientation.
    const first = items[0] ? toMatrix(items[0].matrix) : new THREE.Matrix4();
    const frame0 = new THREE.Matrix4().extractRotation(first).setPosition(new THREE.Vector3().setFromMatrixPosition(first));
    const unit = await this.makeUnit(items, new Set(), frame0);
    this.unit = unit;
    this.store.clearSelection();
    await this.view.setPreview(unit.parts.map((p) => ({ part: p.part, matrix: unit.frame.clone().multiply(p.local) })));
    this.set({ mode: "placing", awaitingConfirm: !!opts.touch, snap: null });
    const r = this.view.canvas.getBoundingClientRect();
    const at = opts.touch || !this.lastPointer ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : this.lastPointer;
    this.updateUnit(at.x, at.y);
  }

  /** Places a part from the palette. */
  placePart(part: string, opts: { touch?: boolean; keepPlacing?: boolean } = {}) {
    const info = this.library.get(part);
    return this.beginPlacing([{ id: uid("i"), type: "part", part, product: info?.productCode ?? null, matrix: new THREE.Matrix4().elements.slice() }], opts);
  }

  /** Puts the moving unit where the pointer at (x, y) attaches it. */
  private updateUnit(x: number, y: number) {
    const unit = this.unit;
    if (!unit) return;
    const ray = this.view.rayAt(x, y);
    const hit = this.view.pick(x, y, unit.moving);
    const touch = this.down?.touch ?? this.st.awaitingConfirm;
    const pixelAngle = this.view.pixelAngle();
    const tolerancePx = touch ? 28 : 16;
    const kinds = new Set(unit.connectors.map((c) => c.kind));
    const accepts = (k: SnapConnector["kind"]) => [...kinds].some((m) => mating(m, k));
    const targets = this.view.targetsNear(ray, unit.moving, tolerancePx * pixelAngle);
    const target = pickTarget(ray, targets, { pixelAngle, tolerancePx, maxT: hit?.distance ?? Infinity, accepts });
    const result = target ? solveSnap(unit.connectors, unit.pref, target, this.snapState) : null;
    if (target && result) {
      unit.frame.copy(result.matrix);
      this.view.showMarker(target.anchor, target.direction);
      this.set({ snap: `${LABELS[result.moving.kind] ?? result.moving.kind} → ${LABELS[target.connector.kind] ?? target.connector.kind}` });
    } else {
      this.view.showMarker(null);
      const spin = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(this.snapState.spin * this.snapState.spinStep));
      const q = spin.multiply(unit.pref);
      const ground = ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
      const onPart = hit && (!ground || hit.distance < ray.origin.distanceTo(ground));
      if (onPart) this.restOn(unit, q, hit.point, hit.normal);
      else if (ground) this.restOn(unit, q, ground, new THREE.Vector3(0, 1, 0), true);
      this.set({ snap: null });
    }
    this.applyUnit();
  }

  /** Free placement: the unit's box rests on a plane through `point`. */
  private restOn(unit: Unit, q: THREE.Quaternion, point: THREE.Vector3, normal: THREE.Vector3, grid = false) {
    const center = unit.box.getCenter(new THREE.Vector3());
    let support = 0;
    const corner = new THREE.Vector3();
    for (let i = 0; i < 8; i++) {
      corner.set(i & 1 ? unit.box.max.x : unit.box.min.x, i & 2 ? unit.box.max.y : unit.box.min.y, i & 4 ? unit.box.max.z : unit.box.min.z);
      support = Math.max(support, corner.sub(center).applyQuaternion(q).dot(normal) * -1);
    }
    const worldCenter = point.clone().addScaledVector(normal, support);
    if (grid) {
      // Line the first hole up with the 8 mm grid so parts on the ground align.
      const ref = unit.connectors[0] ? unit.connectors[0].start.clone().sub(center).applyQuaternion(q) : new THREE.Vector3();
      worldCenter.x = Math.round((worldCenter.x + ref.x) / PITCH) * PITCH - ref.x;
      worldCenter.z = Math.round((worldCenter.z + ref.z) / PITCH) * PITCH - ref.z;
    }
    const position = worldCenter.sub(center.clone().applyQuaternion(q));
    unit.frame.compose(position, q, new THREE.Vector3(1, 1, 1));
  }

  private applyUnit() {
    const unit = this.unit;
    if (!unit) return;
    if (unit.items) this.view.movePreview(unit.parts.map((p) => unit.frame.clone().multiply(p.local)));
    else this.refresh();
  }

  /** Adds the placed items (or keeps the moved ones) to the model. */
  commit() {
    const unit = this.unit;
    if (!unit) return;
    const s = this.store.get();
    if (unit.items) {
      const delta = unit.frame.clone().multiply(unit.frame0.clone().invert());
      const items = unit.items.map((i) => ({ ...i, id: uid("i"), matrix: cleanMat(delta.clone().multiply(toMatrix(i.matrix))) }));
      this.store.edit((m) => addItems(m, s.editing, items), items.map((i) => i.id));
      if (this.keepPlacing) {
        // Shift-click: keep the part on the pointer for the next one.
        unit.items = unit.items.map((i) => ({ ...i, id: uid("i") }));
        return;
      }
      this.store.select(items.map((i) => i.id));
    } else {
      const delta = unit.frame.clone().multiply(unit.frame0.clone().invert());
      if (!isIdentity(delta)) this.store.edit((m) => transformItems(m, s.editing, unit.moving, delta));
    }
    this.end();
  }

  cancel() {
    if (!this.unit) return;
    this.end();
  }

  private end() {
    this.unit = null;
    void this.view.setPreview(null);
    this.view.showMarker(null);
    this.set({ mode: "idle", snap: null, awaitingConfirm: false });
    this.refresh();
  }

  /** Rotate (R), flip (F) and cycle (C) while placing or dragging. */
  spin(dir: 1 | -1) {
    if (this.unit) {
      this.snapState.spin += dir;
      this.reupdate();
    }
  }
  flip() {
    if (this.unit) {
      this.snapState.flip = !this.snapState.flip;
      this.reupdate();
    }
  }
  cycle() {
    if (this.unit) {
      this.snapState.active++;
      this.reupdate();
    }
  }
  private reupdate() {
    const p = this.lastPointer ?? this.centerOfCanvas();
    this.updateUnit(p.x, p.y);
  }
  private centerOfCanvas() {
    const r = this.view.canvas.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }

  // ---- Pointer -------------------------------------------------------------

  private overCanvas(e: PointerEvent) {
    const r = this.view.canvas.getBoundingClientRect();
    return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
  }

  private onDown(e: PointerEvent) {
    const touch = e.pointerType !== "mouse";
    this.lastPointer = { x: e.clientX, y: e.clientY };
    if (this.down || this.onGizmo(e)) return;
    if (!touch && e.button !== 0) return; // right / middle: camera
    const s = this.store.get();
    if (this.st.mode === "placing") {
      this.take(e);
      this.down = { id: e.pointerId, x: e.clientX, y: e.clientY, button: e.button, touch, hit: null, started: true, point: null };
      if (touch) this.updateUnit(e.clientX, e.clientY);
      return;
    }
    const hit = this.view.pick(e.clientX, e.clientY);
    if (hit || !touch || s.boxMode) this.take(e);
    this.down = { id: e.pointerId, x: e.clientX, y: e.clientY, button: e.button, touch, hit: hit?.top ?? null, started: false, point: hit?.point ?? null };
  }

  /** Is the pointer on the move / rotate handle? (Touch has no hover, so test here.) */
  private onGizmo(e: PointerEvent): boolean {
    if (!this.gizmo.object) return false;
    const g = this.gizmo as unknown as { pointerHover(p: { x: number; y: number; button: number }): void; _getPointer(e: PointerEvent): { x: number; y: number; button: number } };
    g.pointerHover(g._getPointer(e));
    return this.gizmo.axis !== null;
  }

  /** Keeps OrbitControls out of this gesture. */
  private take(e: PointerEvent) {
    this.view.controls.enabled = false;
    e.stopImmediatePropagation();
    this.view.canvas.setPointerCapture?.(e.pointerId);
  }

  private onMove(e: PointerEvent) {
    const d = this.down;
    if (!d || d.id === e.pointerId) this.lastPointer = { x: e.clientX, y: e.clientY };
    if (this.st.mode === "placing" && (!d || d.id === e.pointerId)) {
      // Mouse: the part follows the pointer; touch: only while dragging.
      if ((e.pointerType === "mouse" && this.overCanvas(e)) || d) this.updateUnit(e.clientX, e.clientY);
      return;
    }
    if (!d) {
      if (e.pointerType === "mouse" && this.overCanvas(e)) this.setHover(this.view.pick(e.clientX, e.clientY)?.top ?? null);
      return;
    }
    if (d.id !== e.pointerId) return;
    const moved = Math.hypot(e.clientX - d.x, e.clientY - d.y) > (d.touch ? DRAG_START_PX * 2 : DRAG_START_PX);
    if (!d.started && moved) {
      d.started = true;
      if (d.hit) void this.beginMove(d.hit, d.point, e.shiftKey || e.ctrlKey || e.metaKey);
      else if (!d.touch || this.store.get().boxMode) this.set({ mode: "box", box: { x0: d.x, y0: d.y, x1: e.clientX, y1: e.clientY } });
    }
    if (this.st.mode === "moving") this.updateUnit(e.clientX, e.clientY);
    else if (this.st.mode === "box") this.set({ box: { x0: d.x, y0: d.y, x1: e.clientX, y1: e.clientY } });
  }

  private async beginMove(top: string, point: THREE.Vector3 | null, additive: boolean) {
    const s = this.store.get();
    if (!s.selection.has(top)) this.store.select([top], additive ? "add" : "replace");
    const moving = new Set(this.store.get().selection);
    const flat = flatten(s.model, s.editing).find((p) => p.top === top);
    if (!flat) return;
    Object.assign(this.snapState, { active: 0, flip: false, spin: 0 });
    this.set({ mode: "moving" });
    const unit = await this.makeUnit(null, moving, flat.matrix.clone(), point ?? undefined);
    if (this.st.mode !== "moving") return; // released before the unit was ready
    this.unit = unit;
    if (this.lastPointer) this.updateUnit(this.lastPointer.x, this.lastPointer.y);
  }

  private onUp(e: PointerEvent, cancelled = false) {
    const d = this.down;
    if (!d || d.id !== e.pointerId) return;
    this.down = null;
    this.view.controls.enabled = true;
    if (cancelled) {
      if (this.st.mode === "moving") this.end();
      this.set({ box: null, mode: this.st.mode === "box" ? "idle" : this.st.mode });
      return;
    }
    if (this.st.mode === "placing") {
      // Mouse: click drops the part. Touch: it stays until "Place".
      if (!d.touch && this.overCanvas(e)) {
        this.keepPlacing = e.shiftKey || this.keepPlacing;
        this.updateUnit(e.clientX, e.clientY);
        this.commit();
      }
      return;
    }
    if (this.st.mode === "moving") {
      if (this.unit) this.commit();
      else this.set({ mode: "idle" });
      return;
    }
    if (this.st.mode === "box" && this.st.box) {
      const b = this.st.box;
      const ids = this.view.itemsInRect(b.x0, b.y0, b.x1, b.y1);
      this.store.select(ids, e.shiftKey || e.ctrlKey || e.metaKey ? "add" : "replace");
      this.set({ mode: "idle", box: null });
      return;
    }
    if (!d.started) {
      const additive = e.shiftKey || e.ctrlKey || e.metaKey;
      if (d.hit) this.store.select([d.hit], additive ? "toggle" : "replace");
      else if (!additive) this.store.clearSelection();
    }
  }

  /** Releases the mouse button of a palette drag over the canvas: drops the part there. */
  dropAt(x: number, y: number) {
    if (this.st.mode !== "placing") return;
    this.updateUnit(x, y);
    this.commit();
  }

  private setHover(top: string | null) {
    if (top === this.hovered) return;
    this.hovered = top;
    this.refresh();
  }

  // ---- Gizmo (move / rotate tools) ---------------------------------------

  /** Shows the move or rotate handle at the selection. */
  syncGizmo() {
    const s = this.store.get();
    const show = s.tool !== "select" && s.selection.size > 0 && this.st.mode === "idle";
    if (!show) {
      if (this.gizmo.object) this.gizmo.detach();
      this.view.requestRender();
      return;
    }
    if (this.gizmoStart) return; // dragging
    this.gizmo.setMode(s.tool === "move" ? "translate" : "rotate");
    const box = this.view.boxOf(undefined, s.selection);
    if (box.isEmpty()) return;
    this.pivot.position.copy(box.getCenter(new THREE.Vector3()));
    this.pivot.quaternion.identity();
    this.pivot.updateMatrixWorld();
    if (this.gizmo.object !== this.pivot) this.gizmo.attach(this.pivot);
    this.view.requestRender();
  }

  private onGizmoDragging(dragging: boolean) {
    this.view.controls.enabled = !dragging;
    if (dragging) {
      this.pivot.updateMatrixWorld();
      this.gizmoStart = this.pivot.matrixWorld.clone();
      const s = this.store.get();
      const moving = new Set(s.selection);
      const parts = flatten(s.model, s.editing)
        .filter((p) => moving.has(p.top))
        .map((p) => ({ key: p.key, part: p.part, local: this.gizmoStart!.clone().invert().multiply(p.matrix) }));
      this.unit = { items: null, moving, parts, connectors: [], box: new THREE.Box3(), frame0: this.gizmoStart.clone(), pref: new THREE.Quaternion(), frame: this.gizmoStart.clone() };
    } else if (this.unit && this.gizmoStart) {
      this.pivot.updateMatrixWorld();
      this.unit.frame.copy(this.pivot.matrixWorld);
      const unit = this.unit;
      const delta = unit.frame.clone().multiply(unit.frame0.clone().invert());
      this.unit = null;
      this.gizmoStart = null;
      const s = this.store.get();
      if (!isIdentity(delta)) this.store.edit((m) => transformItems(m, s.editing, unit.moving, delta));
      else this.refresh();
      this.syncGizmo();
    }
  }

  private onGizmoChange() {
    if (this.unit && this.gizmoStart) {
      this.pivot.updateMatrixWorld();
      this.unit.frame.copy(this.pivot.matrixWorld);
      this.refresh();
    }
    this.view.requestRender();
  }

  /** The item ids being moved right now (excluded from picking). */
  movingItems(): ReadonlySet<string> {
    return this.unit?.moving ?? new Set();
  }

  /** Which assembly items exist (for tests and UI). */
  itemCount() {
    const s = this.store.get();
    return getAssembly(s.model, s.editing).items.length;
  }
}

function isIdentity(m: THREE.Matrix4) {
  const id = new THREE.Matrix4().elements;
  return m.elements.every((v, i) => Math.abs(v - id[i]!) < 1e-9);
}
