// Which parts the render draws with their low-detail mesh (pure, unit-tested).
// Big models are mostly screws and nuts with finely modelled threads; their
// triangles cost BVH build time and GPU memory but are invisible at a distance.

import type { LibraryPart } from "../library/library";

/** Triangles the path tracer handles comfortably in a browser. */
export const TRIANGLE_BUDGET = 3_000_000;
/** A low-detail mesh has about this share of the full mesh's triangles. */
const LOD_SHARE = 0.27;
const FASTENERS = new Set(["SCREW", "NUT"]);

/**
 * None while the full-detail model fits the budget; then screws and nuts;
 * then every part.
 */
export function lowDetailParts(
  counts: ReadonlyMap<string, number>,
  parts: ReadonlyMap<string, Pick<LibraryPart, "category" | "triangles">>,
  budget = TRIANGLE_BUDGET,
): Set<string> {
  let total = 0;
  let fasteners = 0;
  for (const [id, n] of counts) {
    const p = parts.get(id);
    if (!p) continue;
    total += p.triangles * n;
    if (FASTENERS.has(p.category)) fasteners += p.triangles * n;
  }
  if (total <= budget) return new Set();
  if (total - fasteners * (1 - LOD_SHARE) <= budget) return new Set([...counts.keys()].filter((id) => FASTENERS.has(parts.get(id)?.category ?? "")));
  return new Set(counts.keys());
}
