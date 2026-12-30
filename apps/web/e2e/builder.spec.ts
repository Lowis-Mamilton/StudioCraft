// M2 acceptance (SPEC §6): on desktop, tablet and phone, place a part, snap a
// second one onto it, save the model, and open it again.

import { type Page, expect, test } from "@playwright/test";

const isTouch = (name: string) => name !== "desktop";

/** Touch drag through CDP: Playwright's touchscreen only taps. */
async function touchDrag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  const cdp = await page.context().newCDPSession(page);
  const point = (p: { x: number; y: number }) => [{ x: p.x, y: p.y, id: 1 }];
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: point(from) });
  for (let i = 1; i <= 8; i++) {
    const p = { x: from.x + ((to.x - from.x) * i) / 8, y: from.y + ((to.y - from.y) * i) / 8 };
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: point(p) });
  }
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}

async function openParts(page: Page, project: string) {
  if (project === "phone") await page.getByRole("navigation", { name: "Tools" }).getByRole("button", { name: "Parts", exact: true }).click();
  else if (project === "tablet" && !(await page.locator(".palette").isVisible())) await page.getByRole("button", { name: "Parts", exact: true }).click();
}

async function pickPart(page: Page, project: string, id: string) {
  await openParts(page, project);
  await page.getByLabel("Search parts").fill(id);
  const tile = page.locator(`.tile[data-part="${id}"]`);
  if (isTouch(project)) await tile.tap();
  else await tile.click();
  if (project === "tablet") await page.getByRole("button", { name: "Close Parts" }).tap();
}

const items = (page: Page) => page.evaluate(() => window.__sc!.store.get().model.main.items.map((i) => ({ part: (i as { part: string }).part, matrix: i.matrix })));

let pageErrors: string[] = [];

test.afterEach(() => {
  expect(pageErrors, "errors thrown in the page").toEqual([]);
});

test.beforeEach(async ({ page }) => {
  pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(String(e.stack ?? e)));
  // Deterministic and offline: no store catalog, and downloads instead of native file pickers.
  await page.route(/MATRIX-BOM-GENERATOR/, (r) => r.fulfill({ status: 404, body: "" }));
  await page.addInitScript(() => {
    delete (window as { showSaveFilePicker?: unknown }).showSaveFilePicker;
    delete (window as { showOpenFilePicker?: unknown }).showOpenFilePicker;
  });
});

test("place, snap, save and reopen a model", async ({ page }, info) => {
  const project = info.project.name;
  const touch = isTouch(project);
  await page.goto("/");
  await expect(page.getByTestId("core-version")).toHaveText(/^\d+\.\d+\.\d+$/);
  const canvas = page.locator(".viewport canvas");
  await expect(canvas).toBeVisible();
  const box = (await canvas.boundingBox())!;
  const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };

  // 1. First part.
  await pickPart(page, project, "01-0005");
  await expect.poll(() => page.evaluate(() => window.__sc!.ctl.get().mode)).toBe("placing");
  if (touch) {
    await expect(page.getByRole("button", { name: "Place" })).toBeVisible();
    await page.getByRole("button", { name: "Place" }).tap();
  } else {
    await page.mouse.move(center.x, center.y);
    await page.mouse.click(center.x, center.y);
  }
  await expect.poll(async () => (await items(page)).length).toBe(1);
  await page.evaluate(() => {
    window.__sc!.store.clearSelection();
    window.__sc!.view.frame();
  });

  // 2. A flat beam snapped onto one of the L beam's holes.
  const first = await page.evaluate(() => window.__sc!.store.get().model.main.items[0]!.id);
  await pickPart(page, project, "02-0005");
  await expect.poll(() => page.evaluate(() => window.__sc!.ctl.get().mode)).toBe("placing");
  // Closing the parts panel widens the view: aim once the hole has stopped moving.
  const hole = () => page.evaluate((id) => window.__sc!.view.connectorEnds(id).filter((e) => e.facing)[2]!, first);
  let target = await hole();
  await expect
    .poll(async () => {
      const before = target;
      await page.waitForTimeout(300);
      target = await hole();
      return Math.hypot(target.x - before.x, target.y - before.y);
    })
    .toBeLessThan(0.5);
  if (touch) await touchDrag(page, center, target);
  else await page.mouse.move(target.x + 1, target.y + 1, { steps: 5 });
  await expect.poll(() => page.evaluate(() => window.__sc!.ctl.get().snap)).toContain("→");
  if (touch) {
    // The whole placement bar fits on screen, Place included.
    const place = page.getByRole("button", { name: "Place" });
    await expect(place).toBeInViewport({ ratio: 1 });
    // Tapped right after the drag, while Chrome may still treat a tap as "stop the fling".
    await place.tap();
  } else await page.mouse.click(target.x + 1, target.y + 1);
  await expect.poll(async () => (await items(page)).length).toBe(2);
  const placed = await items(page);
  expect(placed.map((i) => i.part)).toEqual(["01-0005", "02-0005"]);

  // The two parts share a hole axis: some connector ends coincide.
  const shared = await page.evaluate(() => {
    const sc = window.__sc!;
    const [a, b] = sc.store.get().model.main.items;
    const ea = sc.view.connectorEnds(a!.id);
    const eb = sc.view.connectorEnds(b!.id);
    return ea.some((p) => eb.some((q) => Math.hypot(p.x - q.x, p.y - q.y) < 1.5));
  });
  expect(shared).toBe(true);

  // 3. Save (downloads, since the native picker is stubbed out).
  const download = page.waitForEvent("download");
  if (isTouch(project)) {
    await page.getByRole("button", { name: "Menu" }).tap();
    await page.getByRole("menu").getByRole("button", { name: "Save", exact: true }).tap();
  } else await page.getByRole("button", { name: "Save", exact: true }).click();
  const file = await (await download).path();
  expect(file).toBeTruthy();

  // 4. New model, then open the saved file.
  await page.evaluate(() => window.__sc!.actions.newModel());
  await expect.poll(async () => (await items(page)).length).toBe(0);
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("menu").getByRole("button", { name: "Open…" }).click();
  await (await chooser).setFiles(file);
  await expect.poll(async () => (await items(page)).length).toBe(2);
  expect(await items(page)).toEqual(placed);
});

test("undo, redo, delete and autosave restore", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "editor commands are layout independent");
  test.setTimeout(60_000); // software rendering on CI is slow
  // Toasts are short-lived: record every one that appears.
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { __toasts: string[] }).__toasts = seen;
    new MutationObserver(() => {
      for (const el of document.querySelectorAll('[role="status"]')) {
        const t = el.textContent ?? "";
        if (t && !seen.includes(t)) seen.push(t);
      }
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
  await page.goto("/");
  await expect(page.locator(".viewport canvas")).toBeVisible();
  await page.evaluate(async () => {
    const sc = window.__sc!;
    await sc.ctl.placePart("01-0005");
    sc.ctl.commit();
  });
  await expect.poll(async () => (await items(page)).length).toBe(1);
  await page.keyboard.press("Control+z");
  await expect.poll(async () => (await items(page)).length).toBe(0);
  await page.keyboard.press("Control+y");
  await expect.poll(async () => (await items(page)).length).toBe(1);
  await page.evaluate(() => window.__sc!.store.selectAll());
  await page.keyboard.press("Delete");
  await expect.poll(async () => (await items(page)).length).toBe(0);
  await page.keyboard.press("Control+z");
  await expect.poll(async () => (await items(page)).length).toBe(1);
  // The browser save lands a second after the last change; a reload restores it.
  const saved = () =>
    page.evaluate(
      () =>
        new Promise<number>((resolve) => {
          const req = indexedDB.open("studiocraft");
          req.onsuccess = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains("autosave")) return resolve(-1);
            const get = db.transaction("autosave").objectStore("autosave").get("current");
            get.onsuccess = () => resolve((get.result?.model.main.items.length as number | undefined) ?? -1);
            get.onerror = () => resolve(-1);
          };
          req.onerror = () => resolve(-1);
        }),
    );
  await expect.poll(saved, { timeout: 15_000 }).toBe(1);
  await page.reload();
  await expect.poll(async () => (await page.evaluate(() => window.__sc?.store.get().model.main.items.length ?? -1))).toBe(1);
  await expect.poll(() => page.evaluate(() => (window as unknown as { __toasts: string[] }).__toasts.join(" | "))).toContain("Restored");
});

test("a reload right after a change keeps it", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "layout independent");
  await page.goto("/");
  await expect(page.locator(".viewport canvas")).toBeVisible();
  await page.evaluate(async () => {
    const sc = window.__sc!;
    await sc.ctl.placePart("01-0005");
    sc.ctl.commit();
  });
  // Well within the one-second delay: leaving the page saves at once.
  await page.reload();
  await expect.poll(async () => await page.evaluate(() => window.__sc?.store.get().model.main.items.length ?? -1)).toBe(1);
});
