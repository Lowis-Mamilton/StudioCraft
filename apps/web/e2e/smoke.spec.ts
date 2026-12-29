import { expect, test } from "@playwright/test";

for (const page of ["/", "/admin.html"]) {
  test(`${page} loads the WASM core`, async ({ page: p }) => {
    await p.goto(page);
    await expect(p.getByTestId("core-version")).toHaveText(/^\d+\.\d+\.\d+$/);
  });
}
