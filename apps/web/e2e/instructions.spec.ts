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
