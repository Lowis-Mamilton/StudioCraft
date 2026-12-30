// The MATRIX logo for the PDF exports.

/** The logo as PNG bytes, or null when it cannot be loaded: an export never fails over it. */
export async function brandLogo(colour: "blue" | "white"): Promise<Uint8Array | null> {
  try {
    const r = await fetch(new URL(colour === "white" ? "brand/matrix-logo-white.png" : "brand/matrix-logo.png", document.baseURI));
    return r.ok ? new Uint8Array(await r.arrayBuffer()) : null;
  } catch {
    return null;
  }
}
