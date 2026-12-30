// Palette thumbnails rendered in the browser from the low-detail meshes and
// kept in Cache Storage (ADR 0007): no extra files in the parts pipeline, and
// a new mesh or colour gives a new thumbnail because they are in the cache key.

import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { partsBase, type LibraryPart } from "./library";
import { loadPartMesh } from "./meshes";

const SIZE = 128;
const CACHE = "studiocraft-thumbs-v5";

let stage: { renderer: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.PerspectiveCamera; holder: THREE.Group } | null = null;

function getStage() {
  if (stage) return stage;
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
  renderer.setSize(SIZE, SIZE, false);
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 0.72; // white parts must stand out from the light tile
  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.45;
  pmrem.dispose();
  const sun = new THREE.DirectionalLight(0xffffff, 2);
  sun.position.set(3, 6, 4);
  scene.add(sun, new THREE.HemisphereLight(0xffffff, 0x8899aa, 0.5));
  const holder = new THREE.Group();
  scene.add(holder);
  stage = { renderer, scene, camera: new THREE.PerspectiveCamera(30, 1, 0.1, 10000), holder };
  return stage;
}

const memory = new Map<string, Promise<string>>();
const hurry = new Set<string>();
/** Thumbnails still to do. A few load at once, so that one slow download does not hold up the rest. */
const waiting: { key: string; run: () => Promise<void> }[] = [];
const AT_ONCE = 6;
let running = 0;

async function work() {
  if (running >= AT_ONCE) return;
  running++;
  while (waiting.length) await waiting.shift()!.run();
  running--;
}

/** Object URL of a part's thumbnail. `urgent` ones go before the palette's, which can be hundreds. */
export function thumbnailUrl(part: LibraryPart, urgent = false): Promise<string> {
  const look = `${part.triangles}${part.paint ? JSON.stringify(part.paint) : ""}`;
  const key = `${partsBase()}${part.lod}?look=${encodeURIComponent(look)}`;
  let p = memory.get(key);
  if (urgent) {
    hurry.add(key);
    const i = waiting.findIndex((w) => w.key === key);
    if (i > 0) waiting.unshift(...waiting.splice(i, 1));
  }
  if (!p) {
    p = (async () => {
      const cache = typeof caches !== "undefined" ? await caches.open(CACHE).catch(() => null) : null;
      const hit = await cache?.match(key);
      if (hit) return URL.createObjectURL(await hit.blob());
      const b = await new Promise<Blob>((resolve, reject) => {
        const job = { key, run: () => render(part).then(resolve, reject) };
        if (hurry.has(key)) waiting.unshift(job);
        else waiting.push(job);
        void work();
      });
      await cache?.put(key, new Response(b, { headers: { "content-type": "image/png" } }));
      return URL.createObjectURL(b);
    })();
    p.catch(() => memory.delete(key));
    memory.set(key, p);
  }
  return p;
}

async function render(part: LibraryPart): Promise<Blob> {
  const mesh = await loadPartMesh(part.lod, part.paint);
  // From here to toBlob nothing waits, so the shared renderer draws one part at a time.
  const { renderer, scene, camera, holder } = getStage();
  holder.clear();
  for (const prim of mesh.primitives) holder.add(new THREE.Mesh(prim.geometry, new THREE.MeshStandardMaterial({ color: prim.color, metalness: 0.15, roughness: 0.55 })));
  const center = mesh.box.getCenter(new THREE.Vector3());
  const radius = Math.max(1, mesh.box.getSize(new THREE.Vector3()).length() / 2);
  const dist = radius / Math.sin(THREE.MathUtils.degToRad(camera.fov) / 2);
  camera.position.copy(center).add(new THREE.Vector3(1, 0.8, 1.2).normalize().multiplyScalar(dist));
  camera.near = dist / 100;
  camera.far = dist * 4;
  camera.lookAt(center);
  camera.updateProjectionMatrix();
  renderer.render(scene, camera);
  for (const m of holder.children) ((m as THREE.Mesh).material as THREE.Material).dispose();
  return new Promise((resolve, reject) => renderer.domElement.toBlob((b) => (b ? resolve(b) : reject(new Error("thumbnail"))), "image/png"));
}
