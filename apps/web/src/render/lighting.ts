// Lighting presets for the path tracer. Each preset is an environment that is
// the same in every horizontal direction (so it needs no turning to the view)
// plus lights placed around the model relative to the camera.

import * as THREE from "three";
import { ProceduralEquirectTexture } from "three-gpu-pathtracer";
import { type BackgroundId, gradientOf, type PresetId } from "./options";
import type { RenderScene } from "./scene";

interface Preset {
  /** Linear radiance by height of the direction (-1 straight down … 1 straight up). */
  sky: (y: number, out: THREE.Color) => void;
  environmentIntensity: number;
  exposure: number;
  lights: (rig: Rig) => THREE.Light[];
  floor: { roughness: number; color?: string };
}

/** Where the lights go: around the model, relative to the camera. */
interface Rig {
  center: THREE.Vector3;
  radius: number;
  /** Horizontal unit vectors: toward the camera, and to the camera's right. */
  front: THREE.Vector3;
  right: THREE.Vector3;
}

const UP = new THREE.Vector3(0, 1, 0);
const tmp = new THREE.Color();

/** A softbox: a rectangular area light at `dir` (rig axes) aimed at the model. */
function softbox(rig: Rig, dir: [right: number, up: number, front: number], distance: number, size: [number, number], intensity: number, color = 0xffffff) {
  const offset = new THREE.Vector3()
    .addScaledVector(rig.right, dir[0])
    .addScaledVector(UP, dir[1])
    .addScaledVector(rig.front, dir[2])
    .normalize()
    .multiplyScalar(distance * rig.radius);
  const light = new THREE.RectAreaLight(color, intensity, size[0] * rig.radius, size[1] * rig.radius);
  light.position.copy(rig.center).add(offset);
  light.lookAt(rig.center);
  return light;
}

function mix(out: THREE.Color, a: THREE.Color, b: THREE.Color, t: number) {
  return out.copy(a).lerp(b, THREE.MathUtils.clamp(t, 0, 1));
}

const C = (hex: string, k = 1) => new THREE.Color(hex).multiplyScalar(k);

const STUDIO = { ground: C("#8a8a8a", 0.5), horizon: C("#ffffff", 1.1), wall: C("#e8eaee", 0.75), top: C("#ffffff", 3.5) };
const OUTDOOR = { ground: C("#8c8378", 0.45), horizon: C("#e3ecf7", 1.3), zenith: C("#4f86d9", 0.9) };
const DARK = { ground: C("#101114", 0.05), top: C("#2a3038", 0.35) };

const PRESETS: Record<PresetId, Preset> = {
  studio: {
    // A light room with a bright band at the horizon and a large softbox overhead.
    sky: (y, out) => {
      if (y < 0) return mix(out, STUDIO.horizon, STUDIO.ground, -y * 6);
      if (y > 0.86) return mix(out, STUDIO.wall, STUDIO.top, (y - 0.86) * 40);
      return mix(out, STUDIO.horizon, STUDIO.wall, y * 5);
    },
    environmentIntensity: 0.8,
    exposure: 1,
    lights: (rig) => [softbox(rig, [-0.8, 1.1, 0.9], 3.2, [2.2, 2.2], 2.8), softbox(rig, [1, 0.35, 0.6], 3.5, [1.2, 2.6], 0.8)],
    floor: { roughness: 0.85 },
  },
  outdoor: {
    // Blue sky, bright horizon, warm ground; the sun casts crisp shadows.
    sky: (y, out) => {
      if (y < 0) return mix(out, OUTDOOR.horizon, OUTDOOR.ground, -y * 8);
      return mix(out, OUTDOOR.horizon, OUTDOOR.zenith, Math.pow(y, 0.6));
    },
    environmentIntensity: 0.9,
    exposure: 1,
    lights: (rig) => {
      const sun = new THREE.DirectionalLight(0xfff1dc, 2.6);
      sun.position.copy(rig.center).add(new THREE.Vector3().addScaledVector(rig.right, 0.55).addScaledVector(UP, 1).addScaledVector(rig.front, 0.45).multiplyScalar(rig.radius * 4));
      sun.target.position.copy(rig.center);
      sun.target.updateMatrixWorld();
      return [sun];
    },
    floor: { roughness: 0.9 },
  },
  dark: {
    // Near-black surroundings, a soft light from above and two cool strips
    // behind the model that outline it.
    sky: (y, out) => mix(out, DARK.ground, DARK.top, y * 0.5 + 0.5),
    environmentIntensity: 1,
    exposure: 1,
    lights: (rig) => [
      softbox(rig, [-0.7, 0.9, -1], 3.5, [0.3, 2.2], 16, 0xdfe9ff),
      softbox(rig, [0.7, 0.9, -1], 3.5, [0.3, 2.2], 16, 0xdfe9ff),
      softbox(rig, [-0.3, 1.4, 0.8], 3.2, [1.8, 1.8], 4.5),
    ],
    floor: { roughness: 0.55, color: "#16181c" },
  },
};

export class Lighting {
  private readonly envs = new Map<PresetId, THREE.Texture>();
  private readonly lights = new Map<PresetId, THREE.Light[]>();
  private readonly rig: Rig;

  constructor(
    private readonly target: RenderScene,
    camera: THREE.Camera,
  ) {
    const sphere = target.bounds.isEmpty() ? new THREE.Sphere(new THREE.Vector3(), 50) : target.bounds.getBoundingSphere(new THREE.Sphere());
    const front = camera.getWorldPosition(new THREE.Vector3()).sub(sphere.center).setY(0);
    if (front.lengthSq() < 1e-6) front.set(0, 0, 1);
    front.normalize();
    this.rig = { center: sphere.center, radius: Math.max(sphere.radius, 10), front, right: new THREE.Vector3().crossVectors(UP, front).normalize() };
  }

  /**
   * Sets up the scene for a preset and returns the exposure for the display;
   * the caller then tells the path tracer what changed.
   */
  apply(preset: PresetId, background: BackgroundId, floor: boolean): number {
    const p = PRESETS[preset];
    const { scene } = this.target;
    scene.environment = this.environment(preset);
    scene.environmentIntensity = p.environmentIntensity;
    for (const [id, list] of this.lights) for (const l of list) l.visible = id === preset;
    if (!this.lights.has(preset)) {
      const list = p.lights(this.rig);
      this.lights.set(preset, list);
      for (const l of list) {
        scene.add(l);
        if (l instanceof THREE.DirectionalLight) scene.add(l.target);
      }
    }
    scene.updateMatrixWorld(true);

    const m = this.target.floor.material;
    const color = p.floor.color ?? (background === "gradient" ? gradientOf(preset)[1] : background === "white" ? "#f4f5f7" : "#e6e9ed");
    m.color.set(color);
    m.roughness = p.floor.roughness;
    // A hidden floor stays in the BVH (no rebuild) but lets every ray through.
    m.opacity = floor ? 1 : 0;
    return p.exposure;
  }

  private environment(preset: PresetId): THREE.Texture {
    let env = this.envs.get(preset);
    if (!env) {
      const texture = new ProceduralEquirectTexture(256, 128);
      const dir = new THREE.Vector3();
      texture.generationCallback = (polar, _uv, _coord, color) => {
        dir.setFromSpherical(polar);
        PRESETS[preset].sky(dir.y, tmp);
        color.copy(tmp);
      };
      texture.update();
      this.envs.set(preset, (env = texture));
    }
    return env;
  }

  dispose() {
    for (const env of this.envs.values()) env.dispose();
    for (const list of this.lights.values()) for (const l of list) l.removeFromParent();
    this.envs.clear();
    this.lights.clear();
  }
}
