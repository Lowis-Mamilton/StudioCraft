// One render: its own WebGL context, the merged scene, the lighting and the
// path tracer. Loaded with import() by RenderDialog so three-gpu-pathtracer
// stays out of the builder's start-up bundle. Disposing it frees every GPU
// resource by dropping the whole context.

import * as THREE from "three";
import { FullScreenQuad } from "three/examples/jsm/postprocessing/Pass.js";
import { WebGLPathTracer } from "three-gpu-pathtracer";
import type { Library } from "../library/library";
import { BvhWorker } from "./bvhWorker";
import { Lighting } from "./lighting";
import { frameCamera, gradientOf, type RenderSettings } from "./options";
import { buildRenderScene, type RenderItem, type RenderScene } from "./scene";

export type LoadStage = "parts" | "bvh";

export interface SessionInit {
  items: readonly RenderItem[];
  library: Pick<Library, "parts">;
  /** The viewport camera; copied, never changed. */
  camera: THREE.PerspectiveCamera;
  settings: RenderSettings;
  /** Mesh detail, see `BuildOptions.detail`. */
  detail: "full" | "low" | "auto";
  signal: AbortSignal;
  onProgress: (stage: LoadStage, fraction: number) => void;
}

/** Pixels per tile: small enough that one draw call never stalls the GPU for long. */
const TILE_PIXELS = 384 * 384;

/**
 * Shows the accumulated (linear, straight-alpha) image on the canvas: exposure,
 * Khronos PBR Neutral tone mapping (as the viewport uses), sRGB, premultiplied.
 * With `noise` > 0 an edge-aware 5 × 5 filter smooths the remaining grain:
 * neighbours count only when their final colour is within about `noise` of
 * the pixel's, so edges and texture stay sharp.
 */
function displayMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { map: { value: null }, exposure: { value: 1 }, noise: { value: 0 } },
    vertexShader: "void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }",
    fragmentShader: /* glsl */ `
      uniform sampler2D map;
      uniform float exposure;
      uniform float noise;
      vec3 neutral(vec3 color) {
        const float start = 0.8 - 0.04;
        const float desaturation = 0.15;
        float x = min(color.r, min(color.g, color.b));
        float offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
        color -= offset;
        float peak = max(color.r, max(color.g, color.b));
        if (peak < start) return color;
        float d = 1.0 - start;
        float newPeak = 1.0 - d * d / (peak + d - start);
        color *= newPeak / peak;
        float g = 1.0 - 1.0 / (desaturation * (peak - newPeak) + 1.0);
        return mix(color, vec3(newPeak), g);
      }
      vec3 srgb(vec3 c) {
        return mix(c * 12.92, pow(c, vec3(0.41666)) * 1.055 - 0.055, step(0.0031308, c));
      }
      /** Final premultiplied colour of one accumulated pixel. */
      vec4 shade(ivec2 p) {
        vec4 c = texelFetch(map, p, 0);
        return vec4(srgb(clamp(neutral(max(c.rgb, 0.0) * exposure), 0.0, 1.0)) * c.a, c.a);
      }
      void main() {
        ivec2 p = ivec2(gl_FragCoord.xy);
        vec4 center = shade(p);
        if (noise <= 0.0) {
          gl_FragColor = center;
          return;
        }
        ivec2 last = textureSize(map, 0) - 1;
        float k = 0.5 / (noise * noise);
        vec4 sum = vec4(0.0);
        float total = 0.0;
        for (int y = -2; y <= 2; y++) {
          for (int x = -2; x <= 2; x++) {
            vec4 c = shade(clamp(p + ivec2(x, y), ivec2(0), last));
            vec4 d = c - center;
            float w = exp(-float(x * x + y * y) / 4.5 - dot(d, d) * k);
            sum += c * w;
            total += w;
          }
        }
        gl_FragColor = sum / total;
      }`,
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
  });
}

export class RenderSession {
  readonly canvas: HTMLCanvasElement;
  readonly tracer: WebGLPathTracer;
  /** For the dialog's notes: triangles, instances with simplified meshes, parts left out. */
  readonly triangles: number;
  readonly simplified: number;
  readonly missing: string[];
  /** Tiles in one full sample of the image. */
  tilesPerSample = 1;
  /** The context was lost (out of GPU memory, driver reset). */
  lost = false;
  onLost: (() => void) | null = null;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly lighting: Lighting;
  private readonly worker = new BvhWorker();
  private readonly displayMaterial = displayMaterial();
  private readonly display = new FullScreenQuad(this.displayMaterial);
  private settings: RenderSettings;
  private disposed = false;
  /** Frame pacing: tiles traced per frame, and how many times smaller than TILE_PIXELS tiles are. */
  private perFrame = 1;
  private tileDivisor = 1;
  private slowFrames = 0;

  static async create(init: SessionInit): Promise<RenderSession> {
    const renderer = new THREE.WebGLRenderer({ alpha: true, premultipliedAlpha: true, antialias: false, preserveDrawingBuffer: true, powerPreference: "high-performance" });
    let scene: RenderScene | null = null;
    try {
      scene = await buildRenderScene(init.items, init.library, { detail: init.detail, signal: init.signal, onProgress: (n, total) => init.onProgress("parts", total ? n / total : 1) });
    } catch (e) {
      renderer.dispose();
      renderer.forceContextLoss();
      throw e;
    }
    const session = new RenderSession(renderer, scene, init.camera, init.settings);
    try {
      await abortable(
        session.tracer.setSceneAsync(scene.scene, session.camera, { onProgress: (p) => init.onProgress("bvh", p) }),
        init.signal,
      );
      return session;
    } catch (e) {
      session.dispose();
      throw e;
    }
  }

  private constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly target: RenderScene,
    private readonly source: THREE.PerspectiveCamera,
    settings: RenderSettings,
  ) {
    this.settings = settings;
    this.triangles = target.triangles;
    this.simplified = target.simplified;
    this.missing = target.missing;
    renderer.setPixelRatio(1);
    renderer.setSize(settings.width, settings.height, false);
    renderer.setClearColor(0x000000, 0);
    // Linear output and no tone mapping, so the shader compiled in the
    // background is the same one used to render into the float targets
    // (three keys programs on both). Otherwise the first sample compiles it
    // again, synchronously, freezing the page for many seconds on Windows.
    // The display pass below tone maps instead.
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.canvas = renderer.domElement;
    this.canvas.addEventListener("webglcontextlost", this.handleLost);
    this.camera = frameCamera(source, settings.width, settings.height);

    const tracer = (this.tracer = new WebGLPathTracer(renderer));
    tracer.setBVHWorker(this.worker);
    // Show every tile as soon as it is traced; no raster stand-in.
    tracer.renderDelay = 0;
    tracer.minSamples = 0;
    tracer.fadeDuration = 0;
    tracer.rasterizeScene = false;
    tracer.dynamicLowRes = false;
    tracer.bounces = 6;
    tracer.transmissiveBounces = 2;
    // Blurs glossy bounces a little: far fewer fireflies on polished metal.
    tracer.filterGlossyFactor = 0.5;
    tracer.multipleImportanceSampling = true;
    // The only texture is the floor's fade.
    tracer.textureSize.set(128, 128);
    // The display pass below draws the canvas, once per frame.
    tracer.renderToCanvas = false;
    this.updateTiles();

    this.lighting = new Lighting(target, this.camera);
    this.applyLighting();
  }

  get samples(): number {
    return this.tracer.samples;
  }

  get done(): boolean {
    return this.tracer.samples >= this.settings.samples - 1e-6;
  }

  /** Shaders still compiling (the first frames after loading). */
  get compiling(): boolean {
    return (this.tracer as unknown as { isCompiling: boolean }).isCompiling;
  }

  /** Applies new settings; anything that changes the picture starts the samples over. */
  update(next: RenderSettings) {
    const prev = this.settings;
    this.settings = next;
    if (this.lost || this.disposed) return;
    if (next.width !== prev.width || next.height !== prev.height) {
      this.renderer.setSize(next.width, next.height, false);
      this.camera.copy(frameCamera(this.source, next.width, next.height));
      this.updateTiles();
      this.tracer.updateCamera();
    }
    if (next.preset !== prev.preset || next.background !== prev.background || next.floor !== prev.floor) {
      this.applyLighting();
      this.tracer.updateEnvironment();
      this.tracer.updateLights();
      this.tracer.updateMaterials();
    } else if (next.denoise !== prev.denoise) this.present();
  }

  /**
   * Draws the image so far on the canvas. Grain shrinks with the square root
   * of the samples, and so does the noise filter's colour tolerance.
   */
  present() {
    if (this.lost || this.disposed) return;
    const u = this.displayMaterial.uniforms;
    u.map!.value = this.tracer.target.texture;
    u.noise!.value = this.settings.denoise ? THREE.MathUtils.clamp(2.5 / Math.sqrt(Math.max(this.tracer.samples, 1)), 0.04, 0.4) : 0;
    this.display.render(this.renderer);
  }

  /** Throws away the samples so far. */
  restart() {
    if (!this.lost && !this.disposed) this.tracer.reset();
  }

  /**
   * One animation frame of rendering, `dt` ms after the previous one. Traces
   * more tiles while frames stay quick and fewer when they slow down; when
   * even one tile per frame is too slow (a big model or a slow GPU), tiles get
   * smaller. Keeps the page responsive whatever the model and GPU.
   */
  frame(dt: number) {
    if (this.lost || this.disposed || this.done || this.compiling) return;
    if (dt < 24) {
      this.slowFrames = 0;
      // At most two samples per frame, so little work queues up on the GPU.
      if (this.perFrame < this.tilesPerSample * 2) this.perFrame++;
      // Many small tiles per frame: back to bigger ones (less overhead).
      if (this.perFrame >= 12 && this.tileDivisor > 1) {
        this.tileDivisor /= 2;
        this.perFrame = Math.ceil(this.perFrame / 2);
        this.updateTiles();
      }
    } else if (dt > 45) {
      if (this.perFrame > 1) this.perFrame = Math.max(1, Math.floor(this.perFrame * 0.6));
      else if (++this.slowFrames >= 3 && this.tileDivisor < 32) {
        this.slowFrames = 0;
        this.tileDivisor *= 2;
        this.updateTiles();
      }
    }
    this.step(this.perFrame);
  }

  /** Traces up to `tiles` tiles and shows the result. */
  step(tiles: number) {
    if (this.lost || this.disposed) return;
    for (let i = 0; i < tiles && !this.done; i++) this.tracer.renderSample();
    this.present();
  }

  /** The image as a PNG, on the chosen background. */
  toBlob(): Promise<Blob> {
    const { width, height, background, preset } = this.settings;
    let source = this.canvas;
    if (background !== "transparent") {
      source = document.createElement("canvas");
      source.width = width;
      source.height = height;
      const ctx = source.getContext("2d")!;
      if (background === "white") ctx.fillStyle = "#ffffff";
      else {
        const [top, bottom] = gradientOf(preset);
        const g = ctx.createLinearGradient(0, 0, 0, height);
        g.addColorStop(0, top);
        g.addColorStop(1, bottom);
        ctx.fillStyle = g;
      }
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(this.canvas, 0, 0, width, height);
    }
    return new Promise((resolve, reject) => source.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not encode the PNG."))), "image/png"));
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.canvas.removeEventListener("webglcontextlost", this.handleLost);
    this.worker.dispose();
    this.tracer.dispose();
    this.displayMaterial.dispose();
    this.display.dispose();
    this.lighting.dispose();
    this.target.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.canvas.remove();
  }

  private applyLighting() {
    const { preset, background, floor } = this.settings;
    this.displayMaterial.uniforms.exposure!.value = this.lighting.apply(preset, background, floor);
  }

  private updateTiles() {
    const { width, height } = this.settings;
    const n = Math.max(1, Math.round((width * height * this.tileDivisor) / TILE_PIXELS));
    const x = Math.max(1, Math.round(Math.sqrt((n * width) / height)));
    const y = Math.max(1, Math.ceil(n / x));
    this.tracer.tiles.set(x, y);
    this.tilesPerSample = x * y;
  }

  private handleLost = () => {
    this.lost = true;
    this.onLost?.();
  };
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}
