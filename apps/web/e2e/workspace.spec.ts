// The workspace around the model: fixed views, exact positions, nudging,
// submodels taken apart, own set quantities, the example, dialogs, the logo.
import { expect, type Page, test } from "@playwright/test";

const ready = async (page: Page) => {
  await page.goto("/");
  await expect(page.locator(".viewport canvas")).toBeVisible();
  await page.waitForFunction(() => !!window.__sc);
};
const place = (page: Page, ids: string[]) =>
  page.evaluate(async (list) => {
    const { store, ctl } = window.__sc!;
    for (const id of list) {
      await ctl.placePart(id);
      ctl.commit();
    }
    store.select([store.get().model.main.items[0]!.id]);
  }, ids);
const at = (page: Page) => page.evaluate(() => window.__sc!.store.get().model.main.items[0]!.matrix.slice(12, 15).map((v) => Math.round(v * 100) / 100));

test("the example rover opens from an empty model and has nothing to fix", async ({ page }) => {
  await ready(page);
  await expect(page.getByRole("heading", { name: "Start with a beam" })).toBeVisible();
  await page.getByRole("button", { name: "Open the example rover" }).click();
  await expect(page.getByLabel("Model name")).toHaveValue("Rover chassis");
  await expect(page.getByRole("heading", { name: "Start with a beam" })).toHaveCount(0);
  const issues = await page.evaluate(async () => {
    const { checker } = window.__sc!;
    await checker.run();
    return checker.get().issues.map((i) => i.text);
  });
  expect(issues).toEqual([]);
});

test("the MATRIX logo loads", async ({ page }) => {
  await ready(page);
  await expect.poll(() => page.locator(".brand img").evaluateAll((imgs) => Math.min(...imgs.map((i) => (i as HTMLImageElement).naturalWidth)))).toBeGreaterThan(0);
  await expect(page.locator(".brand img:visible")).toHaveCount(1);
});

test("discarding changes asks in the app, and keeping them keeps them", async ({ page }) => {
  await ready(page);
  await place(page, ["01-0005"]);
  const newModel = async () => {
    await page.getByRole("button", { name: "Menu" }).click();
    await page.getByRole("menu").getByRole("button", { name: "New model" }).click();
  };
  await newModel();
  await page.getByRole("button", { name: "Keep building" }).click();
  expect(await page.evaluate(() => window.__sc!.store.get().model.main.items.length)).toBe(1);
  await newModel();
  await page.getByRole("button", { name: "Discard changes" }).click();
  await expect.poll(() => page.evaluate(() => window.__sc!.store.get().model.main.items.length)).toBe(0);
});

test("a submodel is made and taken apart from the selection bar", async ({ page }) => {
  await ready(page);
  await place(page, ["01-0005", "02-0005"]);
  await page.evaluate(() => {
    const { store } = window.__sc!;
    store.select(store.get().model.main.items.map((i) => i.id));
  });
  const bar = page.getByRole("toolbar", { name: "Selection" });
  await bar.getByRole("button", { name: "Make submodel" }).click();
  await expect.poll(() => page.evaluate(() => window.__sc!.store.get().model.main.items.map((i) => i.type))).toEqual(["submodel"]);
  await bar.getByRole("button", { name: "Take apart" }).click();
  await expect.poll(() => page.evaluate(() => window.__sc!.store.get().model.main.items.map((i) => i.type))).toEqual(["part", "part"]);
});

test("own set quantities limit the kit and survive a reload", async ({ page }, info) => {
  await ready(page);
  if (info.project.name === "phone") await page.locator(".phonebar").getByText("Parts").click();
  await page.getByLabel("Kit").selectOption("missiongo");
  await page.getByRole("button", { name: "What's in your box" }).click();
  const dialog = page.getByRole("dialog", { name: "Set quantities" });
  await dialog.getByRole("spinbutton").first().fill("1");
  await dialog.getByRole("button", { name: "Done" }).click();
  const part = await page.evaluate(() => Object.keys((JSON.parse(localStorage.getItem("studiocraft-kit-counts")!) as Record<string, object>).missiongo!)[0]!);
  await place(page, [part, part]);
  await expect.poll(() => page.evaluate(() => window.__sc!.checker.get().issues.filter((i) => i.kind === "kit").length)).toBe(1);
  await page.waitForTimeout(1200); // autosave
  await page.reload();
  if (info.project.name === "phone") await page.locator(".phonebar").getByText("Parts").click();
  await expect(page.locator(`.tile[data-part="${part}"] .tile-use`)).toHaveClass(/over/);
});

test.describe("desktop", () => {
  test.beforeEach(({}, info) => test.skip(info.project.name !== "desktop", "mouse and keyboard"));

  test("fixed views look from the front, right and top", async ({ page }) => {
    await ready(page);
    await place(page, ["01-0005"]);
    const dir = () => page.evaluate(() => window.__sc!.view.viewDirection().toArray().map((v) => Math.round(v)));
    await page.getByRole("button", { name: "Front view" }).click();
    await expect.poll(dir).toEqual([0, 0, 1]);
    await page.keyboard.press("3");
    await expect.poll(dir).toEqual([1, 0, 0]);
    await page.keyboard.press("4");
    await expect.poll(dir).toEqual([0, 1, 0]);
  });

  test("arrow keys and typed positions move the selection exactly", async ({ page }) => {
    await ready(page);
    await place(page, ["01-0005"]);
    await page.keyboard.press("2"); // from the front: right is +x
    const [x, y, z] = (await at(page)) as [number, number, number];
    await page.keyboard.press("ArrowRight");
    expect(await at(page)).toEqual([Math.round((x + 8) * 100) / 100, y, z]);
    const height = page.getByLabel("Height");
    const before = Number(await height.inputValue());
    await page.keyboard.press("Shift+PageUp");
    expect(await at(page)).toEqual([Math.round((x + 8) * 100) / 100, Math.round((y + 1) * 100) / 100, z]);
    await expect(height).toHaveValue(String(Math.round((before + 1) * 100) / 100));
    await height.fill("24");
    await height.press("Enter");
    const after = (await at(page)) as [number, number, number];
    expect(after[1]).toBeCloseTo(y + 24 - before, 1);
    await expect(height).toHaveValue("24");
  });

  test("the shortcuts list opens with ? and closes with Escape", async ({ page }) => {
    await ready(page);
    await page.keyboard.press("Shift+?");
    await expect(page.getByRole("dialog", { name: "Shortcuts" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Shortcuts" })).toHaveCount(0);
  });
});
