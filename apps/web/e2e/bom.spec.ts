// M4 kit mode and M5 parts list: kit palette and checks, BOM table,
// Excel / PDF downloads and the store cart link.

import { expect, test } from "@playwright/test";

const products = [
  { code: "01-0009", name: "L Shaped Beam - 9 Hole", category: "L SHAPED BEAM", price: "240", pack: 6, moq: "1" },
  { code: "02-0005", name: "Flat Beam - 5 Hole", category: "FLAT BEAM", price: "160", moq: "1" },
  { code: "01-0003", name: "L Shaped Beam - 3 Hole", category: "L SHAPED BEAM", price: "120", moq: "1" },
  { code: "11-4108", name: "M4 Button Head Screw - 8mm", category: "SCREW", price: "400", moq: "100", specs: { Notes: "100 pcs / pack" } },
  { code: "11-4501", name: "M4 Hex Nut", category: "NUT", price: "100", moq: "100" },
];
const categories = [{ name: "L SHAPED BEAM" }, { name: "FLAT BEAM" }, { name: "SCREW" }, { name: "NUT" }];

test.beforeEach(async ({ page }) => {
  await page.route(/MATRIX-BOM-GENERATOR\/products\.json/, (r) => r.fulfill({ json: products }));
  await page.route(/MATRIX-BOM-GENERATOR\/categories\.json/, (r) => r.fulfill({ json: categories }));
  await page.goto("/");
  await expect(page.locator(".viewport canvas")).toBeVisible();
});

test("kit mode limits the palette, counts parts and flags parts beyond the kit", async ({ page }, info) => {
  test.skip(info.project.name === "phone", "the palette drawer is covered on desktop and tablet");
  if (info.project.name === "tablet") await page.getByRole("button", { name: "Parts", exact: true }).click();
  await page.getByLabel("Kit").selectOption("missiongo");
  await expect(page.locator(".palette-grid .tile")).toHaveCount(27);
  await expect(page.getByText("quantities are not known yet")).toBeVisible();
  // One part from the kit, one from outside it.
  await page.evaluate(async () => {
    const sc = window.__sc!;
    await sc.ctl.placePart("01-0003");
    sc.ctl.commit();
    await sc.ctl.placePart("01-0009");
    sc.ctl.commit();
  });
  await expect(page.locator('.tile[data-part="01-0003"] .tile-use')).toHaveText("×1");
  const kinds = await page.evaluate(async () => {
    await window.__sc!.checker.run();
    return window.__sc!.checker.get().issues.filter((i) => i.kind === "kit").map((i) => i.text);
  });
  expect(kinds).toEqual(["L Shaped Beam - 9 Hole is not in MATRIX MissionGo Set"]);
  // The kit is part of the model and undoable.
  expect(await page.evaluate(() => window.__sc!.store.get().model.kit)).toBe("missiongo");
});

test("the parts list counts by product, exports Excel and PDF, and links to the store cart", async ({ page }, info) => {
  await page.evaluate(async () => {
    const sc = window.__sc!;
    for (const p of ["01-0009", "01-0009", "02-0005", "11-4108"]) {
      await sc.ctl.placePart(p);
      sc.ctl.commit();
    }
  });
  if (info.project.name === "phone") {
    await page.getByRole("button", { name: "Menu" }).click();
    await page.getByRole("button", { name: "Parts list" }).click();
  } else {
    await page.getByRole("button", { name: "Parts list" }).click();
  }
  const dialog = page.getByRole("dialog", { name: "Parts list" });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("tbody tr")).toHaveCount(3);
  await expect(dialog.locator("tbody tr").first()).toContainText("01-0009");
  await expect(dialog).toContainText("4 pieces");
  // One pack each: 6 beams at 240, a flat beam at 160, 100 screws at 400.
  await expect(dialog).toContainText("total NT$800");
  await expect(dialog.locator("tbody tr").last()).toContainText("pack of 100");
  const cart = dialog.getByRole("link", { name: /Add to MATRIX Store cart/ });
  await expect(cart).toHaveAttribute("href", /MATRIX-BOM-GENERATOR\/#cart\/01-0009:1,02-0005:1,11-4108:1$/);

  if (info.project.name !== "desktop") return; // downloads once is enough
  const [xlsx] = await Promise.all([page.waitForEvent("download"), dialog.getByRole("button", { name: "Excel" }).click()]);
  expect(xlsx.suggestedFilename()).toBe("Untitled - parts list.xlsx");
  const xbytes = await (await xlsx.createReadStream()).toArray();
  expect(Buffer.concat(xbytes).subarray(0, 2).toString()).toBe("PK"); // a zip, like every .xlsx
  const [pdf] = await Promise.all([page.waitForEvent("download"), dialog.getByRole("button", { name: "PDF" }).click()]);
  expect(pdf.suggestedFilename()).toBe("Untitled - parts list.pdf");
  const pbytes = await (await pdf.createReadStream()).toArray();
  expect(Buffer.concat(pbytes).subarray(0, 5).toString()).toBe("%PDF-");
});
