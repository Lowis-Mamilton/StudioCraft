// The 3D view (ADR 0007): WebGL2, one InstancedMesh per part type and colour,
// selection shown through per-instance colour, BVH picking, rendering only
// when something changed.

import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { connectorsOf, type LibraryPart } from "../library/library";
import { loadPartMesh, type PartMesh } from "../library/meshes";
import type { FlatPart } from "../editor/model";
import { endOf, type SnapConnector, type TargetPart } from "../editor/snap";

const SELECTED = new THREE.Color("#2563eb");
const HOVERED = new THREE.Color("#60a5fa");
const UP = new THREE.Vector3(0, 1, 0);

interface Batch {
  part: string;
  mesh: PartMesh;
  instanced: THREE.InstancedMesh[];
  /** Outline edges drawn for every instance, sharing the instance matrices. */
  edges: THREE.LineSegments | null;
  /** Visible instance keys in slot order. */
  keys: string[];
  capacity: number;
}

export interface PickHit {
  key: string;
  top: string;
  part: string;
  point: THREE.Vector3;
  normal: THREE.Vector3;
  distance: number;
}

export interface ViewState {
  parts: FlatPart[];
  selection: ReadonlySet<string>;
  hovered: string | null;
  isolate: ReadonlySet<string> | null;
  /** Live matrices of items being dragged, by flat key. */
  overrides: ReadonlyMap<string, THREE.Matrix4>;
}

export interface PreviewItem {
  part: string;
  matrix: THREE.Matrix4;
}

export class Viewport {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(40, 1, 1, 40000);
  readonly controls: OrbitControls;
  readonly canvas: HTMLCanvasElement;
  private readonly world = new THREE.Group();
  private readonly preview = new THREE.Group();
  private readonly marker: THREE.Mesh;
  // Faces are pushed back a little so the outlines win the depth test.
  private readonly material = new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0.15, roughness: 0.55, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
  private readonly edgeMaterial = new THREE.ShaderMaterial({
    uniforms: { color: { value: new THREE.Color("#1f2a37") }, opacity: { value: 0.55 } },
    vertexShader: "attribute mat4 instanceMatrix;\nvoid main() { gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0); }",
    fragmentShader: "uniform vec3 color;\nuniform float opacity;\nvoid main() { gl_FragColor = vec4(color, opacity); }",
    transparent: true,
  });
  private readonly batches = new Map<string, Batch>();
  private readonly loading = new Set<string>();
  private state: ViewState = { parts: [], selection: new Set(), hovered: null, isolate: null, overrides: new Map() };
  private flatByKey = new Map<string, FlatPart>();
  private targetCache = new Map<string, { elements: string; target: TargetPart; sphere: THREE.Sphere }>();
  private rafId = 0;
  private resizeObserver: ResizeObserver;
  /** Called after a part mesh finishes loading (the scene may look different). */
  onMeshLoaded: (() => void) | null = null;

  constructor(
    private host: HTMLElement,
    private library: Map<string, LibraryPart>,
    private lod: boolean,
  ) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, lod ? 1.5 : 2));
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.canvas = this.renderer.domElement;
    this.canvas.style.display = "block";
    this.canvas.style.touchAction = "none";
    host.appendChild(this.canvas);

    this.scene.background = new THREE.Color("#eef0f3");
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.45;
    pmrem.dispose();
    const sun = new THREE.DirectionalLight(0xffffff, 1.8);
    sun.position.set(300, 600, 400);
    this.scene.add(sun, new THREE.HemisphereLight(0xffffff, 0x8899aa, 0.6));

    const grid = new THREE.GridHelper(1280, 160, 0xb8c0cc, 0xd8dde4);
    (grid.material as THREE.Material).depthWrite = false;
    grid.renderOrder = -1;
    this.scene.add(grid, this.world, this.preview);

    this.marker = new THREE.Mesh(new THREE.RingGeometry(2.6, 3.6, 32), new THREE.MeshBasicMaterial({ color: "#16a34a", side: THREE.DoubleSide, depthTest: false, transparent: true, opacity: 0.9 }));
    this.marker.renderOrder = 20;
    this.marker.visible = false;
    this.scene.add(this.marker);

    this.camera.position.set(240, 200, 280);
    this.controls = new OrbitControls(this.camera, this.canvas);
    this.controls.mouseButtons = { LEFT: null, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE };
    this.controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
    this.controls.zoomToCursor = true;
    this.controls.screenSpacePanning = true;
    this.controls.minDistance = 10;
    this.controls.maxDistance = 8000;
    this.controls.addEventListener("change", () => this.requestRender());

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(host);
    this.resize();
  }

  dispose() {
    cancelAnimationFrame(this.rafId);
    this.resizeObserver.disconnect();
    this.controls.dispose();
    this.renderer.dispose();
    this.canvas.remove();
  }

  private resize() {
    const w = Math.max(1, this.host.clientWidth);
    const h = Math.max(1, this.host.clientHeight);
    this.renderer.setSize(w, h, false);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.requestRender();
  }

  requestRender() {
    if (this.rafId) return;
    this.rafId = requestAnimationFrame(() => {
      this.rafId = 0;
      this.renderer.render(this.scene, this.camera);
    });
  }

  /** Meshes still loading (benchmarks wait for zero). */
  pendingMeshes = () => this.loading.size;

  /** Renders now (tests and benchmarks). */
  renderNow() {
    this.renderer.render(this.scene, this.camera);
  }

  meshFile = (part: string) => {
    const p = this.library.get(part);
    return p ? (this.lod ? p.lod : p.glb) : `${part}.glb`;
  };

  /** Loads the meshes of parts; resolves when all are ready. */
  async ensureMeshes(parts: Iterable<string>): Promise<void> {
    await Promise.all([...new Set(parts)].map((p) => this.batchFor(p)));
  }

  private async batchFor(part: string): Promise<Batch | null> {
    const existing = this.batches.get(part);
    if (existing) return existing;
    try {
      const mesh = await loadPartMesh(this.meshFile(part));
      if (this.batches.has(part)) return this.batches.get(part)!;
      const batch: Batch = { part, mesh, instanced: [], edges: null, keys: [], capacity: 0 };
      this.batches.set(part, batch);
      return batch;
    } catch (e) {
      console.error(e);
      return null;
    }
  }

  // ---- Model view -----------------------------------------------------

  /** Shows the given part instances; missing meshes load in the background. */
  setState(state: ViewState) {
    this.state = state;
    this.flatByKey = new Map(state.parts.map((p) => [p.key, p]));
    const byPart = new Map<string, FlatPart[]>();
    for (const p of state.parts) {
      if (p.hidden || (state.isolate && !state.isolate.has(p.top))) continue;
      if (!byPart.has(p.part)) byPart.set(p.part, []);
      byPart.get(p.part)!.push(p);
    }
    for (const [part, batch] of this.batches) this.fill(batch, byPart.get(part) ?? []);
    for (const part of byPart.keys()) {
      if (this.batches.has(part) || this.loading.has(part)) continue;
      this.loading.add(part);
      void this.batchFor(part).then(() => {
        this.loading.delete(part);
        this.setState(this.state);
        this.onMeshLoaded?.();
      });
    }
    this.requestRender();
  }

  private fill(batch: Batch, list: FlatPart[]) {
    if (list.length > batch.capacity) this.grow(batch, Math.max(8, list.length * 2));
    const m = new THREE.Matrix4();
    const c = new THREE.Color();
    batch.keys = list.map((p) => p.key);
    list.forEach((p, i) => {
      m.copy(this.state.overrides.get(p.key) ?? p.matrix);
      batch.instanced.forEach((inst, k) => {
        inst.setMatrixAt(i, m);
        c.copy(batch.mesh.primitives[k]!.color);
        if (this.state.selection.has(p.top)) c.lerp(SELECTED, 0.55);
        else if (this.state.hovered === p.top) c.lerp(HOVERED, 0.35);
        inst.setColorAt(i, c);
      });
    });
    if (batch.edges) {
      (batch.edges.geometry as THREE.InstancedBufferGeometry).instanceCount = list.length;
      batch.edges.visible = list.length > 0;
    }
    for (const inst of batch.instanced) {
      inst.count = list.length;
      inst.visible = list.length > 0;
      inst.instanceMatrix.needsUpdate = true;
      if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
      inst.computeBoundingSphere();
      inst.computeBoundingBox();
    }
  }

  private grow(batch: Batch, capacity: number) {
    for (const old of batch.instanced) {
      this.world.remove(old);
      old.dispose();
    }
    batch.instanced = batch.mesh.primitives.map((prim) => {
      const inst = new THREE.InstancedMesh(prim.geometry, this.material, capacity);
      inst.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      inst.setColorAt(0, prim.color);
      inst.count = 0;
      inst.userData.batch = batch;
      this.world.add(inst);
      return inst;
    });
    batch.capacity = capacity;
    if (batch.edges) {
      this.world.remove(batch.edges);
      batch.edges.geometry.dispose();
    }
    const positions = edgePositions(batch.mesh);
    if (positions.length && batch.instanced[0]) {
      const g = new THREE.InstancedBufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      g.setAttribute("instanceMatrix", batch.instanced[0].instanceMatrix);
      g.instanceCount = 0;
      batch.edges = new THREE.LineSegments(g, this.edgeMaterial);
      batch.edges.frustumCulled = false;
      batch.edges.raycast = () => {};
      this.world.add(batch.edges);
    } else batch.edges = null;
  }

  // ---- Picking -------------------------------------------------------

  private raycaster = new THREE.Raycaster();

  rayAt(clientX: number, clientY: number): THREE.Ray {
    const r = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    return this.raycaster.ray.clone();
  }

  /** Nearest visible part under the pointer, skipping items in `exclude` (top ids). */
  pick(clientX: number, clientY: number, exclude?: ReadonlySet<string>): PickHit | null {
    this.rayAt(clientX, clientY);
    const hits = this.raycaster.intersectObjects(
      [...this.batches.values()].flatMap((b) => b.instanced.filter((i) => i.visible)),
      false,
    );
    for (const h of hits) {
      const batch = (h.object as THREE.InstancedMesh).userData.batch as Batch;
      const key = batch.keys[h.instanceId ?? -1];
      const flat = key ? this.flatByKey.get(key) : undefined;
      if (!flat || exclude?.has(flat.top)) continue;
      const inst = new THREE.Matrix4();
      (h.object as THREE.InstancedMesh).getMatrixAt(h.instanceId!, inst);
      const normal = (h.face?.normal ?? UP).clone().transformDirection(inst).normalize();
      if (normal.dot(this.raycaster.ray.direction) > 0) normal.negate();
      return { key: key!, top: flat.top, part: flat.part, point: h.point.clone(), normal, distance: h.distance };
    }
    return null;
  }

  /** Radians one pixel spans at the camera, for pointer tolerances. */
  pixelAngle(): number {
    return THREE.MathUtils.degToRad(this.camera.fov) / Math.max(1, this.canvas.clientHeight);
  }

  /** Connectors in world space of the visible parts near a ray. */
  targetsNear(ray: THREE.Ray, exclude: ReadonlySet<string>, margin: number): TargetPart[] {
    const out: TargetPart[] = [];
    for (const p of this.state.parts) {
      if (p.hidden || exclude.has(p.top) || (this.state.isolate && !this.state.isolate.has(p.top))) continue;
      const t = this.targetOf(p);
      if (!t) continue;
      const along = t.sphere.center.clone().sub(ray.origin).dot(ray.direction);
      if (ray.distanceToPoint(t.sphere.center) <= t.sphere.radius + margin * Math.max(along, 1)) out.push(t.target);
    }
    return out;
  }

  private targetOf(p: FlatPart) {
    const info = this.library.get(p.part);
    if (!info) return null;
    const m = this.state.overrides.get(p.key) ?? p.matrix;
    const elements = m.elements.join(",");
    const cached = this.targetCache.get(p.key);
    if (cached && cached.elements === elements && cached.target.connectors.length === connectorsOf(p.part).length) return cached;
    const box = new THREE.Box3(new THREE.Vector3(...info.bounds.min), new THREE.Vector3(...info.bounds.max));
    const center = box.getCenter(new THREE.Vector3());
    const connectors = connectorsOf(p.part).map((c) => worldConnector(c, center, m));
    const frame = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(m));
    const sphere = new THREE.Sphere(center.clone().applyMatrix4(m), box.getSize(new THREE.Vector3()).length() / 2);
    const entry = { elements, target: { connectors, frame }, sphere };
    this.targetCache.set(p.key, entry);
    return entry;
  }

  /** Screen positions of an item's connector ends, with the way each faces (tests, debugging). */
  connectorEnds(top: string): { id: string; kind: string; x: number; y: number; facing: boolean }[] {
    const out: { id: string; kind: string; x: number; y: number; facing: boolean }[] = [];
    const eye = this.camera.position;
    for (const p of this.state.parts) {
      if (p.top !== top) continue;
      const t = this.targetOf(p);
      for (const c of t?.target.connectors ?? []) {
        for (const which of [0, 1] as const) {
          const end = endOf(c, which);
          const outward = which === 0 ? c.axis.clone().negate() : c.axis.clone();
          const s = this.projectToScreen(end);
          out.push({ id: `${p.key}:${c.id}:${which}`, kind: c.kind, x: s.x, y: s.y, facing: outward.dot(eye.clone().sub(end)) > 0 });
        }
      }
    }
    return out;
  }

  // ---- Preview and marker ---------------------------------------------

  private previewMaterials = new Map<string, THREE.MeshStandardMaterial>();

  /** Parts drawn as ordinary meshes while they are being placed. */
  async setPreview(items: PreviewItem[] | null): Promise<void> {
    if (items) await this.ensureMeshes(items.map((i) => i.part));
    this.preview.clear();
    for (const item of items ?? []) {
      const batch = this.batches.get(item.part);
      if (!batch) continue;
      const group = new THREE.Group();
      group.matrixAutoUpdate = false;
      group.matrix.copy(item.matrix);
      for (const prim of batch.mesh.primitives) {
        const hex = prim.color.getHexString();
        let mat = this.previewMaterials.get(hex);
        if (!mat) {
          mat = new THREE.MeshStandardMaterial({ color: prim.color, metalness: 0.15, roughness: 0.55, emissive: new THREE.Color("#2563eb"), emissiveIntensity: 0.15 });
          this.previewMaterials.set(hex, mat);
        }
        group.add(new THREE.Mesh(prim.geometry, mat));
      }
      this.preview.add(group);
    }
    this.requestRender();
  }

  /** Moves preview items without rebuilding them. */
  movePreview(matrices: THREE.Matrix4[]) {
    this.preview.children.forEach((g, i) => {
      if (matrices[i]) g.matrix.copy(matrices[i]);
    });
    this.requestRender();
  }

  showMarker(point: THREE.Vector3 | null, direction?: THREE.Vector3) {
    this.marker.visible = !!point;
    if (point) {
      this.marker.position.copy(point);
      this.marker.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), direction ?? UP);
    }
    this.requestRender();
  }

  // ---- Camera ----------------------------------------------------------

  /** World bounding box of the given parts (all visible ones by default). */
  boxOf(keys?: ReadonlySet<string>, tops?: ReadonlySet<string>): THREE.Box3 {
    const box = new THREE.Box3();
    for (const p of this.state.parts) {
      if (keys && !keys.has(p.key)) continue;
      if (tops && !tops.has(p.top)) continue;
      if (!keys && !tops && p.hidden) continue;
      const info = this.library.get(p.part);
      if (!info) continue;
      const b = new THREE.Box3(new THREE.Vector3(...info.bounds.min), new THREE.Vector3(...info.bounds.max)).applyMatrix4(this.state.overrides.get(p.key) ?? p.matrix);
      box.union(b);
    }
    return box;
  }

  frame(box?: THREE.Box3, direction = new THREE.Vector3(1, 0.85, 1.15)) {
    const b = box && !box.isEmpty() ? box : this.boxOf();
    if (b.isEmpty()) b.set(new THREE.Vector3(-60, 0, -60), new THREE.Vector3(60, 30, 60));
    const center = b.getCenter(new THREE.Vector3());
    const radius = Math.max(20, b.getSize(new THREE.Vector3()).length() / 2);
    const fov = THREE.MathUtils.degToRad(this.camera.fov);
    const dist = radius / Math.sin(Math.min(fov, fov * this.camera.aspect) / 2);
    this.camera.position.copy(center).addScaledVector(direction.clone().normalize(), dist * 1.05);
    this.controls.target.copy(center);
    this.controls.update();
    this.requestRender();
  }

  projectToScreen(point: THREE.Vector3): { x: number; y: number } {
    const r = this.canvas.getBoundingClientRect();
    const p = point.clone().project(this.camera);
    return { x: r.left + ((p.x + 1) / 2) * r.width, y: r.top + ((1 - p.y) / 2) * r.height };
  }

  /** Items whose box centre falls inside a screen rectangle (client px). */
  itemsInRect(x0: number, y0: number, x1: number, y1: number): Set<string> {
    const [ax, bx] = [Math.min(x0, x1), Math.max(x0, x1)];
    const [ay, by] = [Math.min(y0, y1), Math.max(y0, y1)];
    const out = new Set<string>();
    for (const p of this.state.parts) {
      if (p.hidden || (this.state.isolate && !this.state.isolate.has(p.top))) continue;
      const info = this.library.get(p.part);
      if (!info) continue;
      const c = new THREE.Box3(new THREE.Vector3(...info.bounds.min), new THREE.Vector3(...info.bounds.max)).getCenter(new THREE.Vector3()).applyMatrix4(p.matrix);
      if (c.clone().sub(this.camera.position).dot(this.camera.getWorldDirection(new THREE.Vector3())) <= 0) continue;
      const s = this.projectToScreen(c);
      if (s.x >= ax && s.x <= bx && s.y >= ay && s.y <= by) out.add(p.top);
    }
    return out;
  }

  /** PNG of the model from the default angle, for the .scft thumbnail. */
  async thumbnail(size = 256): Promise<Blob | null> {
    const camera = this.camera.clone();
    const saved = { position: this.camera.position.clone(), target: this.controls.target.clone() };
    this.frame(this.boxOf());
    camera.copy(this.camera);
    camera.aspect = 1;
    camera.updateProjectionMatrix();
    this.camera.position.copy(saved.position);
    this.controls.target.copy(saved.target);
    this.controls.update();
    const target = new THREE.WebGLRenderTarget(size, size, { samples: 4 });
    const marker = this.marker.visible;
    this.marker.visible = false;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.scene, camera);
    const pixels = new Uint8Array(size * size * 4);
    this.renderer.readRenderTargetPixels(target, 0, 0, size, size, pixels);
    this.renderer.setRenderTarget(null);
    this.marker.visible = marker;
    target.dispose();
    this.requestRender();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext("2d")!;
    const img = ctx.createImageData(size, size);
    for (let y = 0; y < size; y++) img.data.set(pixels.subarray((size - 1 - y) * size * 4, (size - y) * size * 4), y * size * 4);
    ctx.putImageData(img, 0, 0);
    return new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  }
}

const edgeCache = new WeakMap<PartMesh, Float32Array>();

/** Feature edges (creases over 30°) of all of a part's primitives, as line segments. */
function edgePositions(mesh: PartMesh): Float32Array {
  let cached = edgeCache.get(mesh);
  if (!cached) {
    const parts = mesh.primitives.map((p) => new THREE.EdgesGeometry(p.geometry, 30).getAttribute("position").array as Float32Array);
    cached = new Float32Array(parts.reduce((n, a) => n + a.length, 0));
    let o = 0;
    for (const a of parts) {
      cached.set(a, o);
      o += a.length;
    }
    edgeCache.set(mesh, cached);
  }
  return cached;
}

/** A part connector placed in the world by the part's matrix. */
export function worldConnector(c: { id: string; kind: SnapConnector["kind"]; position: number[]; axis: number[]; length: number; radius: number }, center: THREE.Vector3, m: THREE.Matrix4): SnapConnector {
  const local: SnapConnector = { id: c.id, kind: c.kind, start: new THREE.Vector3(...c.position), axis: new THREE.Vector3(...c.axis).normalize(), length: c.length, radius: c.radius, center };
  const start = local.start.clone().applyMatrix4(m);
  const end = endOf(local, 1).applyMatrix4(m);
  const length = start.distanceTo(end);
  return { ...local, start, axis: length > 1e-9 ? end.sub(start).divideScalar(length) : local.axis, length, center: center.clone().applyMatrix4(m) };
}
