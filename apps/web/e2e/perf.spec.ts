// Performance targets (SPEC §7) on generated scenes, run on real hardware
// with `pnpm perf` (the "perf" Playwright project, headed so the GPU draws).
// `lod=1` draws the low-detail meshes that tablets and phones use.

import { expect, test } from "@playwright/test";

const CASES = [
  { parts: 2000, lod: 0, fps: 55, label: "desktop target: 2000 parts, full detail" },
  { parts: 1000, lod: 1, fps: 55, label: "tablet target: 1000 parts, low detail" },
  { parts: 1000, lod: 1, fps: 28, label: "phone target: 1000 parts, low detail" },
];

for (const c of CASES) {
  test(c.label, async ({ page }) => {
    test.setTimeout(240_000);
    await page.goto(`/?bench=${c.parts}&lod=${c.lod}`);
    await expect.poll(() => page.evaluate(() => window.__sc?.store.get().model.main.items.length ?? 0), { timeout: 60_000 }).toBe(c.parts);
    await expect.poll(() => page.evaluate(() => window.__sc!.view.pendingMeshes()), { timeout: 120_000 }).toBe(0);
    await page.waitForTimeout(1000);
    const r = await page.evaluate(() => window.__sc!.measureFps(4000));
    const tris = await page.evaluate(() => window.__sc!.view.renderer.info.render.triangles);
    console.log(`${c.label}: ${r.fps.toFixed(1)} fps, worst frame ${r.worstMs.toFixed(1)} ms, ${(tris / 1e6).toFixed(1)}M triangles`);
    expect(r.fps).toBeGreaterThanOrEqual(c.fps);
  });
}
