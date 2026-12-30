// Every control stays on screen, uncovered and big enough to touch, at the
// sizes of common tablets, phones and small windows, in every mode.
import { mkdirSync } from "node:fs";
import { expect, type Page, test } from "./base";

const SIZES: [name: string, width: number, height: number][] = [
  ["ipad-mini-portrait", 744, 1133],
  ["android-portrait", 800, 1280],
  ["ipad-portrait", 820, 1180],
  ["ipad-pro-portrait", 1024, 1366],
  ["ipad-mini-landscape", 1133, 744],
  ["ipad-landscape", 1180, 820],
  ["android-landscape", 1280, 800],
  ["ipad-pro-landscape", 1366, 1024],
  ["split-view", 507, 1024],
  ["phone", 390, 844],
  ["small-phone", 360, 640],
  ["phone-landscape", 844, 390],
  ["small-phone-landscape", 667, 375],
];

const shots = process.env.SHOTS;

/** Controls that are off screen, covered by something else, or squeezed. */
const problems = (page: Page) =>
  page.evaluate(() => {
    const found: string[] = [];
    if (document.documentElement.scrollWidth > innerWidth) found.push(`page is ${document.documentElement.scrollWidth} wide`);
    const dialog = document.querySelector(".modal, .render-dialog, .sheet.menu");
    for (const el of (dialog ?? document).querySelectorAll<HTMLElement>("button, select, input, a")) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || getComputedStyle(el).visibility === "hidden") continue;
      // What a list scrolls away is reachable; what the page clips is not.
      let scrolls = false;
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) if (/auto|scroll/.test(getComputedStyle(p).overflow)) scrolls = true;
      const name = `${el.getAttribute("aria-label") ?? el.title ?? ""} ${el.textContent?.trim() ?? ""}`.trim().slice(0, 30);
      const at = `${name} (${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}×${Math.round(r.height)})`;
      const row = el.closest(".instr-tools, .instr-callout, .selection-bar, .rail");
      if (row && row.scrollWidth > row.clientWidth) continue; // a row that is swiped sideways
      if (r.left < -0.5 || r.right > innerWidth + 0.5) found.push(`off the side: ${at}`);
      if (scrolls) continue;
      if (r.top < -0.5 || r.bottom > innerHeight + 0.5) found.push(`off the end: ${at}`);
      const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      if (!top || !(el.contains(top) || top.contains(el))) found.push(`covered by ${top?.className}: ${at}`);
      if (el.scrollWidth > el.clientWidth + 2 && el.tagName === "BUTTON" && !el.querySelector(".crumb-name")) found.push(`squeezed: ${at}`);
      if (el.tagName === "BUTTON" && Math.min(r.width, r.height) < 39) found.push(`too small: ${at}`);
    }
    return found;
  });

for (const [name, width, height] of SIZES) {
  test(`fits ${name} (${width}×${height})`, async ({ page }, info) => {
    test.skip(info.project.name !== "tablet", "sets its own screen sizes");
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height });
    await page.goto("/");
    // Devices have their own fonts: leave room for a wide one.
    await page.addStyleTag({ content: ":root, .render-backdrop { font-family: Verdana, 'DejaVu Sans', sans-serif !important; }" });
    await expect(page.locator(".viewport canvas")).toBeVisible();
    await expect(page.locator(".topbar")).toBeVisible();
    const found: string[] = [];
    const check = async (state: string) => {
      await page.waitForTimeout(150);
      if (shots) {
        mkdirSync(shots, { recursive: true });
        await page.waitForTimeout(500);
        await page.screenshot({ path: `${shots}/${name}-${state}.png` });
      }
      found.push(...(await problems(page)).map((p) => `${state}: ${p}`));
    };
    const phone = await page.locator(".phonebar").isVisible();
    const menu = (item: string | RegExp) => page.getByRole("button", { name: "Menu" }).tap().then(() => page.locator(".sheet.menu").getByText(item).tap());

    await check("start");
    const view = (await page.locator(".viewport").boundingBox())!;
    expect(view.width, "room for the model").toBeGreaterThan(Math.min(width * 0.6, 420));
    expect(view.height, "room for the model").toBeGreaterThan(200);

    if (phone) await page.locator(".phonebar").getByText("Parts").tap();
    await check("parts");
    await page.locator(".palette .tile").first().tap();
    await expect(page.getByRole("toolbar", { name: "Placement" })).toBeVisible();
    await check("placing");
    await page.getByRole("button", { name: "Place", exact: true }).tap();
    await page.evaluate(() => {
      const { store } = window.__sc!;
      store.select([store.get().model.main.items[0]!.id]);
    });
    await expect(page.getByRole("toolbar", { name: "Selection" })).toBeVisible();
    await check("selected");
    await page.getByRole("toolbar", { name: "Selection" }).getByRole("button", { name: "Make submodel" }).tap();
    await page.evaluate(() => window.__sc!.store.setEditing(window.__sc!.store.get().model.submodels[0]!.id));
    await check("submodel");
    await page.locator(".chip.crumb").tap();
    for (const panel of ["Model", "Checks"]) {
      await page.locator(phone ? ".phonebar button" : ".panel-btn").filter({ hasText: panel }).tap();
      await check(panel.toLowerCase());
    }
    if (phone) await page.locator(".drawer-header button").tap();
    await page.getByRole("button", { name: "Menu" }).tap();
    await check("menu");
    await page.locator(".sheet.menu").getByText("New model").tap();
    await expect(page.locator(".modal.ask")).toBeVisible();
    await check("ask");
    await page.locator(".modal.ask").getByRole("button", { name: "Keep building" }).tap();
    await page.getByRole("button", { name: "Menu" }).tap();
    await page.locator(".sheet-backdrop").tap({ position: { x: width - 5, y: height - 5 } });
    await menu("Parts list");
    await check("bom");
    await page.locator(".modal-head button").tap();
    await menu("Install and offline use");
    await check("offline");
    await page.locator(".modal-head button").tap();
    await menu("Instructions");
    await expect(page.getByTestId("step-count")).toHaveText(/Step 1/);
    await check("instructions");
    await page.getByRole("button", { name: "Pages", exact: true }).tap();
    await expect(page.getByTestId("page-count")).toBeVisible();
    await check("instruction-pages");
    await page.getByRole("button", { name: "Back to building" }).tap();
    // Only the dialog's layout matters here: without float textures it does not
    // start path tracing, which would keep machines without a GPU busy.
    await page.evaluate(() => {
      const real = WebGL2RenderingContext.prototype.getExtension;
      WebGL2RenderingContext.prototype.getExtension = function (this: WebGL2RenderingContext, name: string) {
        return name.includes("float") ? null : real.call(this, name as "OCULUS_multiview");
      } as typeof real;
    });
    await menu("Render");
    await expect(page.locator(".render-dialog")).toBeVisible();
    await check("render");
    expect(found).toEqual([]);
  });
}

test("the desktop toolbar fits small windows while editing a submodel", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "sets its own window sizes");
  await page.goto("/");
  await expect(page.locator(".viewport canvas")).toBeVisible();
  await page.evaluate(async () => {
    const { store, ctl, actions } = window.__sc!;
    await ctl.placePart("01-0005");
    ctl.commit();
    store.select([store.get().model.main.items[0]!.id]);
    actions.makeSubmodel();
    store.rename("A robot with quite a long name");
    store.setEditing(store.get().model.submodels[0]!.id);
  });
  for (const width of [1100, 1200, 1280, 1366, 1536]) {
    await page.setViewportSize({ width, height: 720 });
    await page.waitForTimeout(200);
    if (shots) await page.screenshot({ path: `${shots}/desktop-${width}.png` });
    const found = (await problems(page)).filter((p) => !p.startsWith("too small")); // a mouse needs less
    expect(found, `${width} wide`).toEqual([]);
  }
});

test("the introduction pages fit phones and tablets", async ({ page }, info) => {
  test.skip(info.project.name !== "tablet", "sets its own screen sizes");
  for (const path of ["about.html", "zh-tw.html"]) {
    for (const width of [360, 820]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`/${path}`);
      expect(await page.evaluate(() => document.documentElement.scrollWidth), `${path} at ${width}`).toBeLessThanOrEqual(width);
    }
  }
});

test("turning a tablet keeps the instruction step", async ({ page }, info) => {
  test.skip(info.project.name !== "tablet", "sets its own screen sizes");
  await page.setViewportSize({ width: 820, height: 1180 });
  await page.goto("/");
  await expect(page.locator(".viewport canvas")).toBeVisible();
  await page.evaluate(async () => {
    const { store, ctl } = window.__sc!;
    for (const id of ["01-0005", "02-0005"]) {
      await ctl.placePart(id);
      ctl.commit();
    }
    store.clearSelection();
  });
  await page.getByRole("button", { name: "Menu" }).tap();
  await page.locator(".sheet.menu").getByText("Instructions").tap();
  await page.getByRole("button", { name: "Next step" }).tap();
  await expect(page.getByTestId("step-count")).toHaveText("Step 2 / 2");
  await page.setViewportSize({ width: 1180, height: 820 });
  await expect(page.locator(".instr-beside")).toBeVisible();
  await expect(page.getByTestId("step-count")).toHaveText("Step 2 / 2");
});
