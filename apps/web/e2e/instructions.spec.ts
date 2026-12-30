// M6 instructions mode (ADR 0012): automatic steps, stepping, rearranging
// (undoable), the PDF export and going back to building.

import { expect, type Page, test } from "@playwright/test";

async function build(page: Page) {
  await page.evaluate(() => {
    const sc = window.__sc!;
    const at = (y: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, y, 0, 1];
    sc.store.edit((m) => ({
      ...m,
      main: {
        ...m.main,
        items: [
          { type: "part", id: "beam", part: "01-0003", product: "01-0003", matrix: at(60) },
          { type: "part", id: "plate", part: "04-0305", product: "04-0305", matrix: at(0) },
          { type: "part", id: "screw", part: "11-4108", product: "11-4108", matrix: at(140) },
        ],
      },
    }));
    sc.view.frame();
  });
}

async function openInstructions(page: Page, project: string) {
  if (project === "phone") {
    await page.getByRole("button", { name: "Menu" }).click();
    await page.getByRole("menu").getByRole("button", { name: "Instructions" }).click();
  } else await page.getByRole("button", { name: "Instructions" }).click();
}

test("steps through automatic steps, rearranges them and exports a PDF", async ({ page }, info) => {
  await page.goto("/");
  await expect(page.locator(".viewport canvas")).toBeVisible();
  await build(page);
  await openInstructions(page, info.project.name);

  const count = page.getByTestId("step-count");
  await expect(count).toHaveText("Step 1 / 3");
  // Bottom up: the plate first; the loose screw last.
  expect(await page.evaluate(() => [...window.__sc!.instr.current!.visible])).toEqual(["plate"]);
  await page.getByRole("button", { name: "Next step" }).click();
  await expect(count).toHaveText("Step 2 / 3");
  expect(await page.evaluate(() => [...window.__sc!.instr.current!.highlight])).toEqual(["beam"]);

  // Merging stores the arrangement in the model; undo goes back to automatic steps.
  await page.getByRole("button", { name: "Merge with previous" }).click();
  await expect(count).toHaveText("Step 1 / 2");
  expect(await page.evaluate(() => window.__sc!.store.get().model.main.steps)).toEqual([{ items: ["plate", "beam"] }, { items: ["screw"] }]);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => page.evaluate(() => window.__sc!.store.get().model.main.steps)).toBeUndefined();
  await expect(count).toHaveText(/\/ 3$/);

  if (info.project.name === "desktop") {
    const [pdf] = await Promise.all([page.waitForEvent("download", { timeout: 60_000 }), page.getByRole("button", { name: "Export PDF" }).click()]);
    expect(pdf.suggestedFilename()).toBe("Untitled - instructions.pdf");
    const bytes = Buffer.concat(await (await pdf.createReadStream()).toArray());
    expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
    expect(bytes.length).toBeGreaterThan(50_000); // pictures of every step
  }

  await page.getByRole("button", { name: "Done" }).click();
  await expect(count).toHaveCount(0);
  expect(await page.evaluate(() => window.__sc!.instr.current)).toBeNull();
  expect(await page.evaluate(() => window.__sc!.ctl.locked)).toBe(false);
});

test("previews the printed pages and changes numbers, angles, parts and notes on them", async ({ page }, info) => {
  await page.goto("/");
  await expect(page.locator(".viewport canvas")).toBeVisible();
  await build(page);
  await openInstructions(page, info.project.name);
  await page.getByRole("button", { name: "Pages", exact: true }).click();

  // Cover, parts, two pages of steps; it opens where the first step is.
  const count = page.getByTestId("page-count");
  await expect(count).toHaveText("Page 3 / 4");
  const paper = page.getByTestId("book-page");
  const pictures = paper.locator('[data-handle="picture"] image');
  await expect(pictures).toHaveCount(2);
  const box = (await paper.boundingBox())!;
  expect(box.width).toBeGreaterThan(box.height * 1.3);
  const steps = () => page.evaluate(() => window.__sc!.store.get().model.main.steps);

  // Drag the first picture to turn it: the arrangement is stored with the new angle.
  const picture = (await pictures.first().boundingBox())!;
  await page.mouse.move(picture.x + picture.width / 2, picture.y + picture.height / 2);
  await page.mouse.down();
  await page.mouse.move(picture.x + picture.width / 2 + 60, picture.y + picture.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await steps())?.[0]?.view?.length).toBe(3);

  // Type a number, a quantity and a note.
  await page.getByLabel("Step number").fill("5");
  await page.getByLabel("Step number").press("Enter");
  await expect(paper.getByText("5", { exact: true })).toBeVisible();
  await expect(paper.getByText("6", { exact: true })).toBeVisible();
  await page.getByLabel(/^Quantity of/).fill("3");
  await page.getByLabel(/^Quantity of/).press("Enter");
  await expect(paper.getByText("3×")).toBeVisible();
  await page.getByLabel("Note", { exact: true }).fill("Lay it flat");
  await page.getByLabel("Note", { exact: true }).blur();
  await expect(paper.getByText("Lay it flat")).toBeVisible();
  expect((await steps())![0]).toMatchObject({ number: 5, parts: { "04-0305": 3 }, note: "Lay it flat" });
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(paper.getByText("Lay it flat")).toHaveCount(0);

  // Move the plate to the next step: one step fewer. One step per page: more pages.
  await page.getByLabel(/^Step for/).selectOption({ index: 1 });
  await expect(page.getByTestId("step-count")).toHaveText(/\/ 2$/);
  await page.getByLabel("Steps per page").selectOption("1");
  await expect(count).toHaveText(/\/ 4$/);
  await page.getByLabel("Cover page").uncheck();
  await expect(count).toHaveText(/\/ 3$/);
  expect(await page.evaluate(() => window.__sc!.store.get().model.booklet)).toEqual({ perPage: 1, cover: false });
});

test("a page waits only for its own parts, and says so", async ({ page }, info) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/11-4108(\.lod)?\.glb/, async (r) => {
    await held;
    await r.continue();
  });
  await page.goto("/");
  await expect(page.locator(".viewport canvas")).toBeVisible();
  await build(page);
  await openInstructions(page, info.project.name);
  await page.getByRole("button", { name: "Pages", exact: true }).click();
  const paper = page.getByTestId("book-page");
  const pictures = paper.locator('[data-handle="picture"] image');
  await expect(pictures).toHaveCount(2);
  // The next page has the screw: no picture of an earlier step in its place.
  await page.getByRole("button", { name: "Next page" }).click();
  await expect(paper.getByText("Loading picture")).toHaveCount(1);
  await expect(pictures).toHaveCount(0);
  release();
  await expect(pictures).toHaveCount(1);
});
