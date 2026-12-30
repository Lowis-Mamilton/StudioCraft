// Tests get the store catalog from a copy (catalog.json, taken 2026-12-31), so
// that a slow or changed store does not decide whether they pass. A test's own
// route for the store wins over this one.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test as base } from "@playwright/test";

export { expect, type Page } from "@playwright/test";

const catalog = JSON.parse(readFileSync(resolve(import.meta.dirname, "catalog.json"), "utf8")) as { products: unknown; categories: unknown };

export const test = base.extend({
  context: async ({ context }, use) => {
    await context.route(/MATRIX-BOM-GENERATOR\/products\.json/, (r) => r.fulfill({ json: catalog.products }));
    await context.route(/MATRIX-BOM-GENERATOR\/categories\.json/, (r) => r.fulfill({ json: catalog.categories }));
    await use(context);
  },
});
