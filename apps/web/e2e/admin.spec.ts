// Parts admin end to end: connect folders, convert STEP files, review
// connectors, and check the files written. The native folder picker cannot be
// automated, so it is replaced by folders in the origin private file system.

import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";

const fixture = (name: string) => readFileSync(new URL(`../../../crates/core/tests/fixtures/${name}`, import.meta.url)).toString("base64");

const products = [
  { code: "02-0007", name: "Flat Beam - 7 Hole", category: "FLAT BEAM" },
  { code: "11-7050", name: "Pin Connector", category: "CONNECTOR" },
  { code: "MS-001", name: "Sensor without CAD", category: "SENSOR" },
  { code: "MAFI900", name: "Bundle", category: "BUNDLE", cadNA: true },
];

/** Sets up catalog/ and project/ in OPFS and makes the picker return them. */
async function fakeFolders(page: Page) {
  await page.evaluate(
    async ({ products, steps }) => {
      const root = await navigator.storage.getDirectory();
      for await (const name of (root as unknown as { keys(): AsyncIterable<string> }).keys()) await root.removeEntry(name, { recursive: true });
      const write = async (dir: FileSystemDirectoryHandle, name: string, data: string | Uint8Array) => {
        const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
        await w.write(data as FileSystemWriteChunkType);
        await w.close();
      };
      const catalog = await root.getDirectoryHandle("catalog", { create: true });
      await write(catalog, "products.json", JSON.stringify(products));
      const cad = await catalog.getDirectoryHandle("cad", { create: true });
      for (const [name, b64] of Object.entries(steps)) await write(cad, name, Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
      await write(await catalog.getDirectoryHandle("img", { create: true }), "02-0007.png", "a picture");
      const project = await root.getDirectoryHandle("project", { create: true });
      await write(project, "Cargo.toml", "[workspace]\n");
      await project.getDirectoryHandle("public", { create: true });
      (window as unknown as { showDirectoryPicker: (o: { id: string }) => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker = async (o) =>
        o.id === "studiocraft-catalog" ? catalog : project;
    },
    { products, steps: { "02-0007.step": fixture("02-0007.step"), "11-7050.STEP": fixture("11-7050.STEP") } },
  );
}

/** Reads a written part file back from OPFS. */
const readPart = (page: Page, name: string) =>
  page.evaluate(async (name) => {
    const root = await navigator.storage.getDirectory();
    const parts = await (await (await root.getDirectoryHandle("project")).getDirectoryHandle("public")).getDirectoryHandle("parts");
    const file = await (await parts.getFileHandle(name)).getFile();
    return name.endsWith(".json") ? JSON.parse(await file.text()) : file.size;
  }, name);

/** Last-modified time of a written part file. */
const partModified = (page: Page, name: string) =>
  page.evaluate(async (name) => {
    const root = await navigator.storage.getDirectory();
    const parts = await (await (await root.getDirectoryHandle("project")).getDirectoryHandle("public")).getDirectoryHandle("parts");
    return (await (await parts.getFileHandle(name)).getFile()).lastModified;
  }, name);

test("converts STEP files and saves a connector review", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "the parts admin is a desktop tool");
  test.setTimeout(120_000);
  await page.goto("/admin.html");
  await expect(page.getByTestId("core-version")).toHaveText(/^\d+\.\d+\.\d+$/);
  await fakeFolders(page);

  await page.getByRole("button", { name: /StudioCraft folder/ }).click();
  await page.getByRole("button", { name: /Catalog folder/ }).click();
  await expect(page.getByRole("button", { name: "2 STEP parts" })).toBeVisible();
  await expect(page.getByRole("button", { name: "1 products without STEP" })).toBeVisible();
  await expect(page.getByText("1 products need no CAD")).toBeVisible();

  await page.getByRole("button", { name: "Convert 2 new" }).click();
  await expect(page.getByText("Converted 2 parts.")).toBeVisible({ timeout: 90_000 });

  const index = await readPart(page, "index.json");
  expect(index.parts.map((p: { id: string; status: string }) => [p.id, p.status])).toEqual([
    ["02-0007", "auto"],
    ["11-7050", "auto"],
  ]);
  const converted = await readPart(page, "02-0007.json");
  expect(converted.source).toMatchObject({ file: "02-0007.step", bytes: Buffer.from(fixture("02-0007.step"), "base64").byteLength });
  expect(converted.pipeline.mesh).toBe(3);
  expect(await readPart(page, "02-0007.glb")).toBeGreaterThan(1000);
  expect(await readPart(page, "02-0007.lod.glb")).toBeGreaterThan(500);

  // Nothing changed: an update skips both parts without touching their files.
  const before = await partModified(page, "02-0007.glb");
  await page.getByRole("button", { name: "Update 2 shown" }).click();
  await expect(page.getByText("2 already up to date.")).toBeVisible();
  expect(await partModified(page, "02-0007.glb")).toBe(before);

  // Review: open the flat beam, drop one connector, retype another, save as reviewed.
  await page.getByRole("row", { name: /02-0007.*Flat Beam/ }).click();
  await expect(page.getByTestId("part-viewer").locator("canvas")).toBeVisible();
  const connectorRows = page.locator("table.connectors tbody tr");
  await expect(connectorRows).toHaveCount(7);
  await page.getByRole("button", { name: "Delete c7" }).click();
  await connectorRows.first().locator("select").selectOption("hole_m3");
  await page.getByRole("button", { name: "Save as reviewed" }).click();
  await expect(page.getByRole("button", { name: "Reviewed ✓" })).toBeVisible();

  const part = await readPart(page, "02-0007.json");
  expect(part.review.status).toBe("reviewed");
  expect(part.connectors).toHaveLength(6);
  expect(part.connectors[0]).toMatchObject({ id: "c1", kind: "hole_m3", origin: "manual" });
  expect((await readPart(page, "index.json")).parts[0]).toMatchObject({ id: "02-0007", status: "reviewed", connectors: 6 });

  // Paint: the new colour is kept with the part and in the index, and the review stands.
  await expect(page.getByText("Store photo")).toBeVisible();
  const color = page.getByLabel(/^Colour of/).first();
  const step = await color.inputValue();
  await color.fill("#1c5fae");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  const painted = { paint: { [step]: "#1c5fae" } };
  await expect.poll(async () => (await readPart(page, "index.json")).parts[0].paint).toEqual(painted.paint);
  expect(await readPart(page, "02-0007.json")).toMatchObject({ edits: painted, review: { status: "reviewed" } });

  // A reload reconnects both remembered folders and shows the saved review.
  await page.reload();
  await expect(page.getByRole("button", { name: "1 reviewed" })).toBeVisible();
});
