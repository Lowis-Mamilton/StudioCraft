// M3: the Checks panel and one-click fastening on the real parts.

import { type Page, expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.route(/MATRIX-BOM-GENERATOR/, (r) => r.fulfill({ status: 404, body: "" }));
  await page.goto("/");
  await expect(page.locator(".viewport canvas")).toBeVisible();
});

const items = (page: Page) => page.evaluate(() => window.__sc!.store.get().model.main.items.map((i) => (i.type === "part" ? i.part : i.submodel)));
const checks = (page: Page) =>
  page.evaluate(async () => {
    const c = window.__sc!.checker;
    await c.run();
    // Wait for the collision pass as well.
    for (let i = 0; i < 200 && c.get().colliding; i++) await new Promise((r) => setTimeout(r, 50));
    return c.get().issues.map((i) => i.kind);
  });

test("lined-up holes are reported, Fasten adds screws and nuts, and the model is then clean", async ({ page }, info) => {
  // An L beam with a flat beam laid on it, holes lined up (placed through the API, like a snap).
  await page.evaluate(async () => {
    const sc = window.__sc!;
    await sc.ctl.placePart("01-0009");
    sc.ctl.commit();
    sc.view.frame();
  });
  const first = await page.evaluate(() => window.__sc!.store.get().model.main.items[0]!.id);
  await page.evaluate(() => window.__sc!.ctl.placePart("02-0005"));
  const ends = await page.evaluate((id) => window.__sc!.view.connectorEnds(id).filter((e) => e.facing), first);
  await page.mouse.move(ends[2]!.x, ends[2]!.y, { steps: 4 });
  await expect.poll(() => page.evaluate(() => window.__sc!.ctl.get().snap)).toMatch(/×[3-5]$/);
  // How many holes line up depends on where the view puts the beam's end.
  const n = Number((await page.evaluate(() => window.__sc!.ctl.get().snap))!.split("×")[1]);
  await page.mouse.click(ends[2]!.x, ends[2]!.y);
  await expect.poll(async () => (await items(page)).length).toBe(2);

  const before = await checks(page);
  expect(before.filter((k) => k === "unfastened")).toHaveLength(1); // one row for the two beams
  expect(before).toContain("floating"); // not held together yet
  expect(before).not.toContain("collision");

  // The panel shows them and fastens them.
  if (info.project.name === "desktop") {
    await page.getByRole("tab", { name: /Checks/ }).click();
  } else if (info.project.name === "tablet") {
    await page.getByRole("button", { name: /Checks/ }).click();
  } else {
    await page.locator(".phonebar").getByText("Checks").click();
  }
  await expect(page.getByRole("heading", { name: /Holes without a screw/ })).toBeVisible();
  await expect(page.getByRole("button", { name: `${n} holes without a screw: L Shaped Beam - 9 Hole + Flat Beam - 5 Hole` })).toBeVisible();
  await page.getByRole("button", { name: `Fasten (${n})` }).click();
  await expect.poll(async () => (await items(page)).length).toBe(2 + 2 * n);
  const parts = await items(page);
  expect(parts.filter((p) => p === "11-4108")).toHaveLength(n); // 1.6 + 1.6 mm + a 3 mm nut: 8 mm screws
  expect(parts.filter((p) => p === "11-4501")).toHaveLength(n);
  await expect(page.locator(".toast")).toContainText(`Fastened ${n} hole stacks`);

  const after = await checks(page);
  expect(after).toEqual([]);
  await expect(page.getByText("No collisions, loose parts or open holes.")).toBeVisible();

  // One undo takes all the screws and nuts away again.
  await page.evaluate(() => window.__sc!.store.undo());
  expect(await items(page)).toHaveLength(2);
});

test("a part pushed into another is a collision, and clicking it selects both", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "panel interaction is covered above on every layout");
  await page.evaluate(async () => {
    const sc = window.__sc!;
    await sc.ctl.placePart("02-0005");
    sc.ctl.commit();
    const m = sc.store.get().model.main.items[0]!.matrix.slice();
    m[12] = m[12]! + 12; // same plane, overlapping by most of its length
    sc.store.edit((model) => ({ ...model, main: { ...model.main, items: [...model.main.items, { ...model.main.items[0]!, id: "copy", matrix: m }] } }));
    sc.store.clearSelection();
    sc.view.frame();
  });
  const kinds = await checks(page);
  expect(kinds).toContain("collision");
  await page.getByRole("tab", { name: /Checks/ }).click();
  await page.locator(".kind-collision .checks-row").first().click();
  await expect.poll(() => page.evaluate(() => window.__sc!.store.get().selection.size)).toBe(2);
});
