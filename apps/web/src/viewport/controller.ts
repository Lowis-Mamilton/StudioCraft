// Pointer interaction (ADR 0007): placing new parts, dragging parts with
// connector snapping, click and box selection, hover. Mouse and touch share
// the same state machine; only the gestures that start a mode differ.
//
// Snapping feel (the owner's earlier builder): a placed part being dragged
// moves on one screen-parallel plane fixed when the drag starts, 1:1 with the
// pointer; a new part touches the surface under the pointer. Either way it
// snaps by translation only when a parallel, compatible connector is within
// 6 mm, and it never turns by itself: R / F / arrows turn it, Ctrl allows the
// snap to turn it, Alt switches snapping off.

import * as THREE from "three";
import { TransformControls } from "three/examples/jsm/controls/TransformControls.js";
import { connectorsOf, ensureConnectors, type LibraryPart } from "../library/library";
import { addItems, cleanMat, flatten, flattenItems, getAssembly, type Item, toMatrix, transformItems, uid } from "../editor/model";
import { anchorFor, findSnap, mouthUnderRay, type SnapCandidate, SnapIndex, type SnapConnector, transformConnector } from "../editor/snap";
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
  /** Orientation of the unit frame; changed only by the user (R, F, arrows). */
  rot: THREE.Quaternion;
  frame: THREE.Matrix4;
  /** Dragging a placed part: the fixed screen-parallel plane, and the grabbed point in the unit frame. */
  plane: THREE.Plane | null;
  grabLocal: THREE.Vector3;
  lastRef: THREE.Vector3;
  /** Snap targets, indexed once per drag. */
  index: SnapIndex;
  snapped: SnapCandidate | null;
}

const UP = new THREE.Vector3(0, 1, 0);
const GROUND = new THREE.Plane(UP, 0);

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
  /** Which facing connector of a part being placed touches the surface (C cycles). */
  readonly snapState = { active: 0 };
  /** Alt: no snapping; Ctrl: the snap may turn the part. */
  private mods = { alt: false, ctrl: false };
  /** Orientation last used for each part, so the next one comes the same way round. */
  private lastRot = new Map<string, THREE.Quaternion>();
  private down: { id: number; x: number; y: number; button: number; touch: boolean; hit: string | null; started: boolean; point: THREE.Vector3 | null } | null = null;
  /** Instructions mode: clicks select, nothing moves. */
  locked = false;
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
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Alt" && this.unit) e.preventDefault(); // no menu-bar focus mid-drag
      this.setModifiers(e.altKey, e.ctrlKey || e.metaKey);
    };
    on(window, "keydown", onKey);
    on(window, "keyup", onKey);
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
    if (box.isEmpty()) box.set(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1));
    const rot = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(frame0));
    // Positions are relative to the frame's origin; its rotation lives in `rot`.
    const unrotate = new THREE.Matrix4().makeRotationFromQuaternion(rot.clone().invert());
    for (const p of parts) p.local.premultiply(new THREE.Matrix4().makeRotationFromQuaternion(rot)).premultiply(unrotate);
    const g = grab ? grab.clone().applyMatrix4(inv) : new THREE.Vector3();
    const index = new SnapIndex(this.view.snapTargets(moving));
    return { items, moving, parts, connectors, box, frame0, rot, frame: frame0.clone(), plane: null, grabLocal: g, lastRef: grab?.clone() ?? new THREE.Vector3(), index, snapped: null };
  }

  /** Starts placing new items (a palette part, a paste, a submodel). */
  async beginPlacing(items: Item[], opts: { touch?: boolean; keepPlacing?: boolean } = {}) {
    this.cancel();
    this.keepPlacing = !!opts.keepPlacing;
    this.snapState.active = 0;
    // Unit frame: the first item's frame, so a paste keeps its orientation.
    const first = items[0] ? toMatrix(items[0].matrix) : new THREE.Matrix4();
    const frame0 = new THREE.Matrix4().extractRotation(first).setPosition(new THREE.Vector3().setFromMatrixPosition(first));
    const unit = await this.makeUnit(items, new Set(), frame0);
    const single = items.length === 1 && items[0]!.type === "part" ? items[0]!.part : null;
    const identity = new THREE.Matrix4().elements;
    const remembered = single && items[0]!.matrix.every((v, i) => Math.abs(v - identity[i]!) < 1e-9) ? this.lastRot.get(single) : undefined;
    if (remembered) unit.rot.copy(remembered);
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

  /** Puts the moving unit where the pointer at (x, y) takes it, snapped when a connector is in reach. */
  private updateUnit(x: number, y: number) {
    const unit = this.unit;
    if (!unit) return;
    const ray = this.view.rayAt(x, y);
    const R = new THREE.Matrix4().makeRotationFromQuaternion(unit.rot);
    const free = R.clone();
    let focus: THREE.Vector3;
    if (unit.plane) {
      // Dragging a placed part: the plane fixed at the start, so it follows the pointer 1:1.
      const ref = ray.intersectPlane(unit.plane, new THREE.Vector3()) ?? unit.lastRef.clone();
      unit.lastRef.copy(ref);
      focus = ref.clone();
      free.setPosition(ref.sub(unit.grabLocal.clone().applyMatrix4(R)));
    } else {
      // Placing: the part touches the surface under the pointer, or the ground.
      const hit = this.view.pick(x, y, unit.moving);
      const ground = ray.intersectPlane(GROUND, new THREE.Vector3());
      const box = unit.box.clone().applyMatrix4(R);
      const rotated = unit.connectors.map((c) => transformConnector(c, R));
      const surfaceT = hit ? hit.distance : ground ? ray.origin.distanceTo(ground) : Infinity;
      // Pointing at a hole looks through it: its mouth is the surface then.
      const mouth = mouthUnderRay(ray, unit.index.targets, surfaceT);
      const surface = mouth ?? (hit && (!ground || hit.distance < ray.origin.distanceTo(ground)) ? { point: hit.point, normal: hit.normal.clone().normalize() } : null);
      if (surface) {
        const a = anchorFor(rotated, box, surface.normal, this.snapState.active);
        free.setPosition(surface.point.clone().sub(a.point));
        focus = surface.point.clone();
      } else {
        const point = ground ?? ray.at(this.view.camera.position.distanceTo(this.view.controls.target), new THREE.Vector3());
        const a = anchorFor(rotated, box, UP, this.snapState.active);
        // On the ground: resting on it, the touching hole on the 8 mm grid.
        const x0 = Math.round(point.x / PITCH) * PITCH - a.point.x;
        const z0 = Math.round(point.z / PITCH) * PITCH - a.point.z;
        free.setPosition(x0, ground ? -box.min.y : point.y - a.point.y, z0);
        focus = point.clone();
      }
    }
    const snap = this.mods.alt ? null : findSnap(unit.connectors.map((c) => transformConnector(c, free)), unit.index, { allowRotation: this.mods.ctrl, depthAxis: ray.direction, focus });
    unit.snapped = snap;
    if (snap) {
      unit.frame.copy(snap.delta).multiply(free);
      const { moving, target } = snap.primary;
      const m = transformConnector(moving, snap.delta);
      const mid = m.start.clone().addScaledVector(m.axis, m.length / 2);
      const e0 = target.start.clone();
      const e1 = target.start.clone().addScaledVector(target.axis, target.length);
      this.view.showMarker(e0.distanceToSquared(mid) <= e1.distanceToSquared(mid) ? e0 : e1, target.axis);
      const label = `${LABELS[moving.kind] ?? moving.kind} → ${LABELS[target.kind] ?? target.kind}`;
      this.set({ snap: snap.pairs.length > 1 ? `${label} ×${snap.pairs.length}` : label });
    } else {
      unit.frame.copy(free);
      this.view.showMarker(null);
      this.set({ snap: null });
    }
    this.applyUnit();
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
      if (unit.items.length === 1 && unit.items[0]!.type === "part") this.lastRot.set(unit.items[0]!.part, unit.rot.clone());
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

  /** R / Shift+R, ← →: turn the part about the vertical by the rotation step. */
  spin(dir: 1 | -1) {
    if (!this.unit) return;
    const step = THREE.MathUtils.degToRad(this.store.get().spinStep * dir);
    this.unit.rot.premultiply(new THREE.Quaternion().setFromAxisAngle(UP, step)).normalize();
    this.reupdate();
  }
  /** F, ↑ ↓: tip the part over by 90° about the horizontal axis facing the viewer. */
  flip(dir: 1 | -1 = 1) {
    if (!this.unit) return;
    const right = new THREE.Vector3().setFromMatrixColumn(this.view.camera.matrixWorld, 0);
    const axis = Math.abs(right.x) >= Math.abs(right.z) ? new THREE.Vector3(Math.sign(right.x) || 1, 0, 0) : new THREE.Vector3(0, 0, Math.sign(right.z) || 1);
    this.unit.rot.premultiply(new THREE.Quaternion().setFromAxisAngle(axis, (Math.PI / 2) * dir)).normalize();
    this.reupdate();
  }
  /** C: a part being placed touches the surface with its next connector. */
  cycle() {
    if (!this.unit) return;
    this.snapState.active++;
    this.reupdate();
  }
  /** Alt / Ctrl pressed or released mid-drag. */
  setModifiers(alt: boolean, ctrl: boolean) {
    if (alt === this.mods.alt && ctrl === this.mods.ctrl) return;
    this.mods = { alt, ctrl };
    if (this.unit) this.reupdate();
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
    this.mods = { alt: e.altKey, ctrl: e.ctrlKey || e.metaKey };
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
    // Locked (instructions): a finger always turns the view; taps still select.
    if (this.locked ? !touch : hit || !touch || s.boxMode) this.take(e);
    this.down = { id: e.pointerId, x: e.clientX, y: e.clientY, button: e.button, touch, hit: hit?.top ?? null, started: false, point: hit?.point ?? null };
  }

  /** Is the pointer on the move / rotate handle? (Touch has no hover, so test here.) */
  private onGizmo(e: PointerEvent): boolean {
    if (this.locked || !this.gizmo.object) return false;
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
    this.mods = { alt: e.altKey, ctrl: e.ctrlKey || e.metaKey };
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
      if (d.hit && this.locked) {
        // Locked: nothing moves.
      } else if (d.hit) void this.beginMove(d.hit, d.point, e.shiftKey || e.ctrlKey || e.metaKey);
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
    this.snapState.active = 0;
    this.set({ mode: "moving" });
    const frame0 = flat.matrix.clone();
    const grab = point ?? new THREE.Vector3().setFromMatrixPosition(frame0);
    const unit = await this.makeUnit(null, moving, frame0, grab);
    if (this.st.mode !== "moving") return; // released before the unit was ready
    unit.plane = new THREE.Plane().setFromNormalAndCoplanarPoint(this.view.camera.getWorldDirection(new THREE.Vector3()).negate(), grab);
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
      this.unit = { items: null, moving, parts, connectors: [], box: new THREE.Box3(), frame0: this.gizmoStart.clone(), rot: new THREE.Quaternion(), frame: this.gizmoStart.clone(), plane: null, grabLocal: new THREE.Vector3(), lastRef: new THREE.Vector3(), index: new SnapIndex([]), snapped: null };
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
