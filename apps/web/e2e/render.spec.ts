// M7: the render dialog opens from the toolbar / menu, starts preparing the
// path tracer, keeps the builder's shortcuts away and closes with Esc.
// (Whether a sample finishes depends on the GPU; CI may have none.)

import { expect, test } from "@playwright/test";

test("opens the render dialog and closes it again", async ({ page }, info) => {
  await page.goto("/");
  await expect(page.locator(".viewport canvas")).toBeVisible();
  await page.evaluate(async () => {
    const sc = window.__sc!;
    await sc.ctl.placePart("01-0005");
    sc.ctl.commit();
    sc.view.frame();
  });
  if (info.project.name === "phone") {
    await page.getByRole("button", { name: "Menu" }).click();
    await page.getByRole("menu").getByRole("button", { name: "Render" }).click();
  } else await page.getByRole("button", { name: "Render", exact: true }).click();
  const dialog = page.getByTestId("render-dialog");
  await expect(dialog).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("render-status")).toHaveText(/Loading|Preparing|Compiling|Rendering|Done|WebGL|floating-point/, { timeout: 20_000 });
  // Delete must not reach the builder while the dialog is open.
  await page.evaluate(() => window.__sc!.store.select([window.__sc!.store.get().model.main.items[0]!.id]));
  await page.keyboard.press("Delete");
  expect(await page.evaluate(() => window.__sc!.store.get().model.main.items.length)).toBe(1);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});
