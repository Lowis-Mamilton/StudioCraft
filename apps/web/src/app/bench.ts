// Generated scenes for the performance targets (SPEC §7): `?bench=2000`.
// About half the parts are screws and nuts, as in a real MATRIX robot. Only parts the store sells, so sorting old files into categories does not change the scene.

import * as THREE from "three";
import type { Library } from "../library/library";
import { cleanMat, emptyModel, type Item, type Model, uid } from "../editor/model";

const MIX: [category: string, weight: number][] = [
  ["SCREW", 30],
  ["NUT", 20],
  ["L SHAPED BEAM", 12],
  ["C SHAPED BEAM", 8],
  ["FLAT BEAM", 8],
  ["GUSSET PLATE", 6],
  ["BRACKET & ACCESSORY", 6],
  ["WHEEL", 4],
  ["MOTOR", 3],
  ["HUB", 3],
];

export function buildBench(library: Library, count: number): Model {
  let pools = MIX.map(([cat, w]) => ({ parts: (library.categories.find((c) => c.name === cat)?.parts ?? []).filter((p) => p.productCode), w })).filter((p) => p.parts.length);
  // Without the store catalog there are no categories: use every part.
  if (!pools.length) pools = [{ parts: [...library.parts.values()], w: 1 }];
  const total = pools.reduce((a, p) => a + p.w, 0);
  const items: Item[] = [];
  const side = Math.ceil(Math.sqrt(count));
  const spacing = 48;
  let seed = 1;
  const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  for (let i = 0; i < count; i++) {
    let r = rand() * total;
    const pool = pools.find((p) => (r -= p.w) < 0) ?? pools[0]!;
    const part = pool.parts[Math.floor(rand() * pool.parts.length)]!;
    const m = new THREE.Matrix4().makeRotationY(Math.floor(rand() * 4) * (Math.PI / 2));
    m.setPosition((i % side) * spacing - (side * spacing) / 2, -part.bounds.min[1], Math.floor(i / side) * spacing - (side * spacing) / 2);
    items.push({ id: uid("i"), type: "part", part: part.id, product: part.productCode, matrix: cleanMat(m) });
  }
  const model = emptyModel(`Benchmark ${count}`);
  return { ...model, main: { ...model.main, items } };
}

/** Average frames per second while the camera orbits for `ms` milliseconds. */
export async function measureFps(render: () => void, orbit: (t: number) => void, ms = 3000): Promise<{ fps: number; frames: number; worstMs: number }> {
  let frames = 0;
  let worst = 0;
  const start = performance.now();
  let last = start;
  await new Promise<void>((resolve) => {
    const tick = () => {
      const now = performance.now();
      worst = Math.max(worst, now - last);
      last = now;
      orbit((now - start) / ms);
      render();
      frames++;
      if (now - start < ms) requestAnimationFrame(tick);
      else resolve();
    };
    requestAnimationFrame(tick);
  });
  const elapsed = performance.now() - start;
  return { fps: (frames * 1000) / elapsed, frames, worstMs: worst };
}
