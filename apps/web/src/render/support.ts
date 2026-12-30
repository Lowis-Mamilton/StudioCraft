// Can this device path trace? The renderer needs WebGL 2 and float render
// targets (it accumulates samples in 32-bit float textures).

export type RenderSupport = { ok: true; maxSize: number } | { ok: false; reason: string };

let cached: RenderSupport | null = null;

export function checkRenderSupport(): RenderSupport {
  if (cached) return cached;
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl2");
  if (!gl) {
    cached = { ok: false, reason: "Rendering needs WebGL 2, which this browser or device does not support. Try a recent version of Chrome, Edge, Firefox or Safari." };
    return cached;
  }
  const float = gl.getExtension("EXT_color_buffer_float");
  const maxSize = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE) as number, gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) as number);
  gl.getExtension("WEBGL_lose_context")?.loseContext();
  cached = float
    ? { ok: true, maxSize }
    : { ok: false, reason: "Rendering needs floating-point render targets (EXT_color_buffer_float), which this device's graphics do not support." };
  return cached;
}
