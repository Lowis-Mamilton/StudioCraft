// 3D view of one part for connector review: the GLB mesh, connectors drawn as
// translucent cylinders that stay visible through the part, and optionally the
// cylindrical features the rules did not turn into connectors.

import { MeshoptDecoder } from "meshoptimizer";
import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { type ConnectorKind, type FeatureInfo, paintOf, type PartConnector, type Vec3 } from "../parts/partFile";

export const KIND_COLORS: Record<ConnectorKind, string> = {
  hole_m4: "#f97316",
  hole_m3: "#eab308",
  hole_m2: "#84cc16",
  hole_pin: "#a855f7",
  bore6: "#06b6d4",
  bore_d4: "#3b82f6",
  bore_d6: "#6366f1",
  shaft4: "#ef4444",
  shaft3: "#ec4899",
  shaft6: "#14b8a6",
  shaft_d4: "#f43f5e",
  shaft_d6: "#0ea5e9",
  hole_m3_tapped: "#ca8a04",
  bore8: "#0891b2",
  shaft8: "#be123c",
  shaft2: "#d946ef",
  tt_shaft: "#16a34a",
  tt_bore: "#4ade80",
  servo_shaft: "#7c3aed",
  servo_bore: "#c4b5fd",
};

interface Props {
  glb: Uint8Array | null;
  connectors: PartConnector[];
  features: FeatureInfo[];
  showFeatures: boolean;
  selected: string | null;
  onSelect: (id: string | null) => void;
  /** Hides the connectors, so clicks pick colours. */
  showConnectors: boolean;
  paint: Record<string, string> | undefined;
  picked: string | null;
  onPick: (material: string | null) => void;
  /** The mesh's colour groups, once loaded. */
  onMaterials: (names: string[]) => void;
}

interface Stage {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  model: THREE.Group;
  markers: THREE.Group;
  render: () => void;
}

const UP = new THREE.Vector3(0, 1, 0);

/** A cylinder spanning `length` from `start` along `axis`. */
function axisCylinder(start: Vec3, axis: Vec3, length: number, radius: number, material: THREE.Material): THREE.Mesh {
  const len = Math.max(length, 0.8);
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, len, 24, 1, false), material);
  const dir = new THREE.Vector3(...axis).normalize();
  mesh.quaternion.setFromUnitVectors(UP, dir);
  mesh.position.copy(new THREE.Vector3(...start).addScaledVector(dir, length / 2));
  mesh.renderOrder = 10;
  return mesh;
}

export function PartViewer({ glb, connectors, features, showFeatures, selected, onSelect, showConnectors, paint, picked, onPick, onMaterials }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const stage = useRef<Stage | null>(null);
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const pickRef = useRef({ onPick, onMaterials });
  pickRef.current = { onPick, onMaterials };
  const [loaded, setLoaded] = useState(0);

  // Renderer, camera, controls and picking: created once.
  useEffect(() => {
    const el = host.current!;
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#f4f5f7");
    scene.add(new THREE.HemisphereLight("#ffffff", "#8a8f99", 2.2));
    const sun = new THREE.DirectionalLight("#ffffff", 2.0);
    sun.position.set(1, 2, 1.5);
    scene.add(sun);
    const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 10_000);
    const controls = new OrbitControls(camera, renderer.domElement);
    const model = new THREE.Group();
    const markers = new THREE.Group();
    scene.add(model, markers);
    const render = () => renderer.render(scene, camera);
    controls.addEventListener("change", render);
    stage.current = { renderer, scene, camera, controls, model, markers, render };

    const resize = () => {
      const { clientWidth: w, clientHeight: h } = el;
      renderer.setSize(w, h);
      camera.aspect = w / Math.max(h, 1);
      camera.updateProjectionMatrix();
      render();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(el);

    // Click (not drag) picks a marker.
    let down: { x: number; y: number } | null = null;
    const onDown = (e: PointerEvent) => (down = { x: e.clientX, y: e.clientY });
    const onUp = (e: PointerEvent) => {
      if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return;
      const rect = renderer.domElement.getBoundingClientRect();
      const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      const ray = new THREE.Raycaster();
      ray.setFromCamera(ndc, camera);
      const hit = ray.intersectObjects(markers.children, false)[0];
      const body = hit ? undefined : ray.intersectObject(model, true)[0];
      if (body) pickRef.current.onPick(((body.object as THREE.Mesh).material as THREE.Material).name);
      onSelectRef.current((hit?.object.userData.id as string | undefined) ?? null);
    };
    renderer.domElement.addEventListener("pointerdown", onDown);
    renderer.domElement.addEventListener("pointerup", onUp);

    return () => {
      observer.disconnect();
      controls.dispose();
      renderer.dispose();
      el.removeChild(renderer.domElement);
      stage.current = null;
    };
  }, []);

  // The part mesh; re-frames the camera when a new part loads.
  useEffect(() => {
    const s = stage.current;
    if (!s) return;
    s.model.clear();
    if (!glb) {
      s.render();
      return;
    }
    let cancelled = false;
    const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
    const copy = glb.slice().buffer;
    loader.parse(copy, "", (gltf) => {
      if (cancelled) return;
      s.model.add(gltf.scene);
      const box = new THREE.Box3().setFromObject(gltf.scene);
      const center = box.getCenter(new THREE.Vector3());
      const radius = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 1);
      s.controls.target.copy(center);
      s.camera.position.copy(center).add(new THREE.Vector3(1, 0.8, 1.2).normalize().multiplyScalar(radius * 2.1));
      s.camera.near = radius / 100;
      s.camera.far = radius * 100;
      s.camera.updateProjectionMatrix();
      s.controls.update();
      const names = new Set<string>();
      gltf.scene.traverse((o) => {
        const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
        if (m) names.add(m.name);
      });
      pickRef.current.onMaterials([...names]);
      setLoaded((n) => n + 1);
    });
    return () => {
      cancelled = true;
    };
  }, [glb]);

  // Colours painted over the STEP's; the picked one glows a little.
  useEffect(() => {
    const s = stage.current;
    if (!s) return;
    s.model.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
      if (!m) return;
      m.userData.step ??= m.color.clone();
      const painted = paintOf(m.name, paint);
      if (painted) m.color.set(painted);
      else m.color.copy(m.userData.step as THREE.Color);
      m.emissive.set(picked && (m.name === picked || m.name.startsWith(`${picked}/`)) ? "#7a3a00" : "#000000");
    });
    s.render();
  }, [paint, picked, loaded]);

  // Connector and feature markers.
  useEffect(() => {
    const s = stage.current;
    if (!s) return;
    for (const m of s.markers.children) {
      (m as THREE.Mesh).geometry.dispose();
    }
    s.markers.clear();
    if (!showConnectors) return s.render();
    connectors.forEach((c) => {
      const isSel = c.id === selected;
      const material = new THREE.MeshBasicMaterial({
        color: isSel ? "#111827" : KIND_COLORS[c.kind],
        transparent: true,
        opacity: isSel ? 0.85 : 0.55,
        depthTest: false,
      });
      const mesh = axisCylinder(c.position, c.axis, c.length, c.radius * 1.08, material);
      mesh.userData.id = c.id;
      s.markers.add(mesh);
    });
    if (showFeatures) {
      features.forEach((f, i) => {
        if (f.kind && !f.internal) return; // already a connector
        const id = `f${i}`;
        const material = new THREE.MeshBasicMaterial({ color: id === selected ? "#111827" : "#64748b", wireframe: true, depthTest: false, transparent: true, opacity: 0.6 });
        const mesh = axisCylinder(f.start, f.axis, f.length, f.radius * 1.04, material);
        mesh.userData.id = id;
        s.markers.add(mesh);
      });
    }
    s.render();
  }, [connectors, features, showFeatures, selected, showConnectors]);

  return <div ref={host} className="viewer" data-testid="part-viewer" />;
}
