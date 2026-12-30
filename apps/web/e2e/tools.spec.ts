// Editing tools of M2: dragging placed parts with snapping, box selection,
// submodels, groups, hide / show, duplicate, and the move handle.

import { type Page, expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.route(/MATRIX-BOM-GENERATOR/, (r) => r.fulfill({ status: 404, body: "" }));
  await page.goto("/");
  await expect(page.locator(".viewport canvas")).toBeVisible();
});

const state = (page: Page) =>
  page.evaluate(() => {
    const s = window.__sc!.store.get();
    return { items: s.model.main.items, submodels: s.model.submodels.length, selection: [...s.selection] };
  });

/** An L beam on the ground and a flat beam snapped onto its third hole. */
async function twoBeams(page: Page) {
  await page.evaluate(async () => {
    const sc = window.__sc!;
    await sc.ctl.placePart("01-0009");
    sc.ctl.commit();
    sc.store.clearSelection();
    sc.view.frame();
  });
  const first = (await state(page)).items[0]!.id;
  await page.evaluate(() => window.__sc!.ctl.placePart("02-0005"));
  const ends = await page.evaluate((id) => window.__sc!.view.connectorEnds(id).filter((e) => e.facing), first);
  await page.mouse.move(ends[2]!.x, ends[2]!.y, { steps: 4 });
  await expect.poll(() => page.evaluate(() => window.__sc!.ctl.get().snap)).toContain("→");
  await page.mouse.click(ends[2]!.x, ends[2]!.y);
  await expect.poll(async () => (await state(page)).items.length).toBe(2);
  await page.evaluate(() => window.__sc!.store.clearSelection());
  return { first, second: (await state(page)).items[1]!.id };
}

/** A screen point on the solid web between two holes of an item. */
async function solidPoint(page: Page, id: string) {
  return page.evaluate((id) => {
    const sc = window.__sc!;
    const ends = sc.view.connectorEnds(id).filter((e) => e.facing);
    for (let i = 0; i + 1 < ends.length; i++) {
      const p = { x: (ends[i]!.x + ends[i + 1]!.x) / 2, y: (ends[i]!.y + ends[i + 1]!.y) / 2 };
      if (sc.view.pick(p.x, p.y)?.top === id) return p;
    }
    return null;
  }, id);
}

test("drag a placed part to another hole", async ({ page }, info) => {
  const { first, second } = await twoBeams(page);
  const before = (await state(page)).items[1]!.matrix;
  const grab = (await solidPoint(page, second))!;
  expect(grab).toBeTruthy();
  const ends = await page.evaluate((id) => window.__sc!.view.connectorEnds(id).filter((e) => e.facing), first);
  const to = ends[ends.length - 2]!;
  if (info.project.name === "desktop") {
    await page.mouse.move(grab.x, grab.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 10 });
    await expect.poll(() => page.evaluate(() => window.__sc!.ctl.get().snap)).toContain("→");
    await page.mouse.up();
  } else {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: grab.x, y: grab.y, id: 1 }] });
    for (let i = 1; i <= 10; i++)
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: grab.x + ((to.x - grab.x) * i) / 10, y: grab.y + ((to.y - grab.y) * i) / 10, id: 1 }] });
    await expect.poll(() => page.evaluate(() => window.__sc!.ctl.get().snap)).toContain("→");
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  }
  await expect.poll(async () => JSON.stringify((await state(page)).items[1]!.matrix)).not.toBe(JSON.stringify(before));
  // Snapping moved it without turning it: the rotation part of the matrix is unchanged.
  const after = (await state(page)).items[1]!.matrix;
  for (const i of [0, 1, 2, 4, 5, 6, 8, 9, 10]) expect(after[i]).toBeCloseTo(before[i]!, 6);
  expect((await state(page)).items).toHaveLength(2);
  await expect.poll(() => page.evaluate(() => window.__sc!.ctl.get().mode)).toBe("idle");
});

test("box select, submodel, group, hide, duplicate, move handle", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "keyboard shortcuts and mouse box selection");
  await twoBeams(page);
  const box = (await page.locator(".viewport canvas").boundingBox())!;

  // Box selection from empty space.
  await page.mouse.move(box.x + 8, box.y + 8);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 8, box.y + box.height - 8, { steps: 6 });
  await page.mouse.up();
  expect((await state(page)).selection).toHaveLength(2);

  // Submodel: two parts become one instance; explode and undo.
  await page.keyboard.press("Control+g");
  let s = await state(page);
  expect(s.items).toHaveLength(1);
  expect(s.items[0]!.type).toBe("submodel");
  expect(s.submodels).toBe(1);
  expect(await page.evaluate(() => window.__sc!.view.boxOf().isEmpty())).toBe(false);
  await page.evaluate(() => window.__sc!.actions.explode());
  expect((await state(page)).items.map((i) => i.type)).toEqual(["part", "part"]);
  await page.keyboard.press("Control+z");
  expect((await state(page)).items[0]!.type).toBe("submodel");
  await page.keyboard.press("Control+z");
  s = await state(page);
  expect(s.items).toHaveLength(2);

  // Group: selecting one member selects both.
  await page.evaluate(() => window.__sc!.store.selectAll());
  await page.keyboard.press("g");
  await page.evaluate((id) => window.__sc!.store.select([id]), s.items[0]!.id);
  expect((await state(page)).selection).toHaveLength(2);

  // Hide and show all.
  await page.keyboard.press("h");
  expect((await state(page)).items.every((i) => i.hidden)).toBe(true);
  await page.keyboard.press("Shift+h");
  expect((await state(page)).items.some((i) => i.hidden)).toBe(false);

  // Duplicate: the copy follows the pointer until a click drops it.
  await page.evaluate(() => window.__sc!.store.selectAll());
  await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.8);
  await page.keyboard.press("Control+d");
  await expect.poll(() => page.evaluate(() => window.__sc!.ctl.get().mode)).toBe("placing");
  await page.mouse.move(box.x + box.width * 0.85, box.y + box.height * 0.85, { steps: 3 });
  await page.mouse.click(box.x + box.width * 0.85, box.y + box.height * 0.85);
  await expect.poll(async () => (await state(page)).items.length).toBe(4);

  // Move handle appears on the selection with the Move tool.
  await page.keyboard.press("w");
  expect(await page.evaluate(() => !!window.__sc!.ctl.gizmo.object)).toBe(true);
  await page.keyboard.press("q");
  expect(await page.evaluate(() => !!window.__sc!.ctl.gizmo.object)).toBe(false);
});

test("drag a part from the palette into the view", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "touch layouts place with a tap and the Place button");
  await page.getByLabel("Search parts").fill("02-0005");
  const tile = (await page.locator('.tile[data-part="02-0005"]').boundingBox())!;
  const box = (await page.locator(".viewport canvas").boundingBox())!;
  await page.mouse.move(tile.x + tile.width / 2, tile.y + tile.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 12 });
  await page.mouse.up();
  await expect.poll(async () => (await state(page)).items.length).toBe(1);
  await expect.poll(() => page.evaluate(() => window.__sc!.ctl.get().mode)).toBe("idle");
});
