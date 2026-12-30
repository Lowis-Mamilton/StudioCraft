// What search engines get (ADR 0013): page metadata, the introduction pages,
// the sitemap, and an app page that is not blank without 3D graphics.

import { expect, test } from "@playwright/test";

const BASE = "https://lowis-mamilton.github.io/StudioCraft/";

test("the builder and its introduction pages describe themselves", async ({ request }) => {
  const sitemap = await (await request.get("/sitemap.xml")).text();
  for (const path of ["", "about.html", "zh-tw.html"]) {
    const html = await (await request.get(`/${path}`)).text();
    expect(html).toMatch(/<title>.*StudioCraft.*MATRIX.*<\/title>|<title>.*MATRIX.*StudioCraft.*<\/title>/);
    expect(html).toMatch(/<meta name="description" content=".{60,}"/);
    expect(html).toContain(`<link rel="canonical" href="${BASE}${path}" />`);
    expect(html).not.toContain("noindex");
    expect(sitemap).toContain(`<loc>${BASE}${path}</loc>`);
  }
  for (const image of ["card.jpg", "builder.jpg", "render.jpg"]) {
    expect((await request.get(`/about/${image}`)).headers()["content-type"]).toBe("image/jpeg");
  }
  expect(await (await request.get("/admin.html")).text()).toContain('content="noindex"');
});

test("a browser without WebGL keeps the introduction instead of a blank page", async ({ page }) => {
  await page.addInitScript(() => {
    HTMLCanvasElement.prototype.getContext = () => null;
  });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await expect(page.getByText("can't show 3D graphics")).toBeVisible();
  await expect(page.getByRole("heading", { name: "StudioCraft" })).toBeVisible();
  await page.getByRole("link", { name: "About StudioCraft" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Design MATRIX robots in your browser");
  expect(errors).toEqual([]);
});
