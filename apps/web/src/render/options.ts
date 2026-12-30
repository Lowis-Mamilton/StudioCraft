// Render settings shared by the dialog and the render session. No WebGL here,
// so the dialog can show its controls before the path tracer is loaded.

import * as THREE from "three";

export type PresetId = "studio" | "outdoor" | "dark";
export type BackgroundId = "white" | "gradient" | "transparent";

export interface RenderSettings {
  preset: PresetId;
  background: BackgroundId;
  /** Floor under the model that catches its shadow. */
  floor: boolean;
  width: number;
  height: number;
  /** Samples per pixel to accumulate before the render is done. */
  samples: number;
  /** Smooth the remaining grain with an edge-aware filter. */
  denoise: boolean;
}

export const PRESETS: { id: PresetId; label: string }[] = [
  { id: "studio", label: "Studio" },
  { id: "outdoor", label: "Outdoor" },
  { id: "dark", label: "Dark" },
];

export const BACKGROUNDS: { id: BackgroundId; label: string }[] = [
  { id: "white", label: "White" },
  { id: "gradient", label: "Gradient" },
  { id: "transparent", label: "Transparent" },
];

/** "window" renders at the size of the current browser window. */
export const SIZES: { id: string; label: string; width: number; height: number }[] = [
  { id: "1080p", label: "1920 × 1080", width: 1920, height: 1080 },
  { id: "4k", label: "3840 × 2160", width: 3840, height: 2160 },
  { id: "square", label: "2048 × 2048", width: 2048, height: 2048 },
  { id: "window", label: "Current window", width: 0, height: 0 },
];

export const SAMPLE_COUNTS = [64, 128, 256, 512, 1024, 2048];

/** Top and bottom colours of the "Gradient" background; "Dark" has its own. */
export function gradientOf(preset: PresetId): [top: string, bottom: string] {
  return preset === "dark" ? ["#3a3f47", "#0f1114"] : ["#ffffff", "#d5dbe2"];
}

/** CSS for the preview behind the (transparent) rendered image. */
export function backgroundCss(preset: PresetId, background: BackgroundId): string {
  if (background === "white") return "#ffffff";
  if (background === "gradient") {
    const [top, bottom] = gradientOf(preset);
    return `linear-gradient(${top}, ${bottom})`;
  }
  return "repeating-conic-gradient(#d9dde3 0% 25%, #f3f4f6 0% 50%) 0 0 / 20px 20px";
}

/**
 * A copy of the viewport camera for an image of another shape. A narrower
 * image widens the vertical field of view so everything visible across the
 * viewport stays in the picture; a wider one keeps it.
 */
export function frameCamera(source: THREE.PerspectiveCamera, width: number, height: number): THREE.PerspectiveCamera {
  const camera = source.clone();
  const aspect = width / height;
  if (aspect < source.aspect) {
    const tan = Math.tan(THREE.MathUtils.degToRad(source.fov / 2)) * (source.aspect / aspect);
    camera.fov = Math.min(150, THREE.MathUtils.radToDeg(2 * Math.atan(tan)));
  }
  camera.aspect = aspect;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
  return camera;
}

/** Output size for a size choice; "window" uses the window in device pixels. */
export function sizeOf(id: string, maxSize: number): { width: number; height: number } {
  const s = SIZES.find((x) => x.id === id) ?? SIZES[0]!;
  let { width, height } = s;
  if (!width) {
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    width = Math.round(window.innerWidth * ratio);
    height = Math.round(window.innerHeight * ratio);
  }
  const scale = Math.min(1, maxSize / Math.max(width, height));
  return { width: Math.max(16, Math.floor(width * scale)), height: Math.max(16, Math.floor(height * scale)) };
}
