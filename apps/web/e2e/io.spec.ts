// M8: importing a Studio 2.0 model (ADR 0008) through the toolbar / menu.

import { expect, test } from "@playwright/test";

const ldr = [
  "0 Test arm",
  "0 Name: model.ldr",
  "1 16 0 0 0 1 0 0 0 1 0 0 0 1 MX01-0005.dat",
  "1 16 0 -8 0 1 0 0 0 1 0 0 0 1 MX01-0005.dat",
  "1 16 40 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
  "",
].join("\r\n");

test("imports a Studio model as a new model, skipping parts it does not know", async ({ page }, info) => {
  await page.goto("/");
  await expect(page.locator(".viewport canvas")).toBeVisible();
  const chooser = page.waitForEvent("filechooser");
  if (info.project.name === "desktop") await page.getByRole("button", { name: "Import Studio model" }).click();
  else {
    await page.getByRole("button", { name: "Menu" }).click();
    await page.getByRole("menu").getByRole("button", { name: /Import Studio model/ }).click();
  }
  await (await chooser).setFiles({ name: "Arm.ldr", mimeType: "text/plain", buffer: Buffer.from(ldr) });
  await expect.poll(() => page.evaluate(() => window.__sc!.store.get().model.main.items.length)).toBe(2);
  const s = await page.evaluate(() => {
    const st = window.__sc!.store.get();
    return { name: st.model.name, parts: st.model.main.items.map((i) => (i.type === "part" ? i.part : i.submodel)), dirty: st.dirty, y: st.model.main.items.map((i) => Math.round(i.matrix[13]! * 10) / 10) };
  });
  expect(s.name).toBe("Arm");
  expect(s.parts).toEqual(["01-0005", "01-0005"]);
  expect(s.dirty).toBe(true);
  // LDraw −8 LDU up is 3.2 mm higher in StudioCraft.
  expect(Math.abs(s.y[1]! - s.y[0]! - 3.2)).toBeLessThan(0.01);
  await expect(page.getByRole("status")).toContainText("3001.dat");
});
