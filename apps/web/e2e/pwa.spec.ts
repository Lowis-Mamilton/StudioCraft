// The installed app and offline use (ADR 0016), on the built site served by a
// server of its own, which a test can stop or give a newer version.

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { readFile } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { createHash } from "node:crypto";
import { type Page, expect, test } from "./base";

const DIST = resolve(import.meta.dirname, "../dist");
const TYPES: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".webmanifest": "application/manifest+json", ".wasm": "application/wasm", ".png": "image/png", ".jpg": "image/jpeg", ".woff2": "font/woff2" };

test.use({ serviceWorkers: "allow" });
test.beforeEach(({}, info) => test.skip(info.project.name === "tablet", "same as on a phone"));

/** A folder below the root, as on GitHub Pages. */
class Site {
  asked: string[] = [];
  changed = new Map<string, string>();
  private constructor(
    private server: Server,
    readonly url: string,
  ) {}

  static async start(): Promise<Site> {
    const server = createServer((req, res) => {
      const path = decodeURIComponent(new URL(req.url!, "http://x").pathname).replace(/^\/app\//, "") || "index.html";
      site.asked.push(path);
      const changed = site.changed.get(path);
      (changed === undefined ? readFile(resolve(DIST, path)) : Promise.resolve(Buffer.from(changed))).then(
        (data) => res.writeHead(200, { "content-type": TYPES[extname(path)] ?? "application/octet-stream", "cache-control": "max-age=600" }).end(data),
        () => res.writeHead(404).end(),
      );
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const site = new Site(server, `http://127.0.0.1:${(server.address() as AddressInfo).port}/app/`);
    return site;
  }

  stop = () =>
    new Promise<void>((done) => {
      this.server.close(() => done());
      this.server.closeAllConnections();
    });
}

// Each test opens the app more than once, which is slow on CI machines.
test.setTimeout(90_000);

let site: Site;
test.beforeEach(async ({ context }) => {
  site = await Site.start();
  await context.route(/MATRIX-BOM-GENERATOR/, (r) => r.abort());
});
test.afterEach(() => site?.stop());

const items = (page: Page) => page.evaluate(() => window.__sc!.store.get().model.main.items.length);
const saved = (page: Page) => page.evaluate(async () => (await (await caches.open("studiocraft-files-v1")).keys()).map((r) => decodeURIComponent(new URL(r.url).pathname)));

async function visit(page: Page) {
  await page.goto(site.url);
  await expect(page.locator(".viewport canvas")).toBeVisible();
  await page.evaluate(() => navigator.serviceWorker.ready);
}

test("opens without internet, with the parts used before", async ({ page }) => {
  await visit(page);
  await page.evaluate(() => window.__sc!.actions.openExample());
  await expect.poll(() => items(page)).toBeGreaterThan(100);
  await expect.poll(async () => (await saved(page)).filter((p) => p.includes("/parts/MM-000-V2")).length).toBeGreaterThan(1);
  // Neither the parts admin nor its converter is downloaded for the builder.
  expect(site.asked.filter((p) => /occt|admin|convertWorker/.test(p))).toEqual([]);

  await site.stop();
  await page.reload();
  await expect(page.locator(".viewport canvas")).toBeVisible();
  await expect.poll(() => items(page)).toBeGreaterThan(100);
  await expect.poll(() => page.evaluate(() => window.__sc!.view.pendingMeshes())).toBe(0);
  // A part that is not on the device says so.
  await page.evaluate(() => window.__sc!.actions.placePart("17-0709"));
  await expect(page.getByText("isn't on this device yet")).toBeVisible();
  // Code that loads later is there too. Last: without a GPU, rendering takes all the time there is.
  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("menu").getByRole("button", { name: "Render" }).click();
  await expect(page.locator(".render-dialog")).toBeVisible();
});

test("saves all parts on the device", async ({ page }) => {
  await visit(page);
  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("menu").getByRole("button", { name: "Install and offline use" }).click();
  const dialog = page.getByRole("dialog", { name: "Install and offline use" });
  await dialog.getByRole("button", { name: /^Save all parts \(\d+ MB\)$/ }).click();
  await expect(dialog.getByText("StudioCraft and all 263 parts are saved")).toBeVisible();

  await site.stop();
  await page.reload();
  await page.waitForFunction(() => window.__sc);
  await page.evaluate(() => window.__sc!.actions.placePart("17-0709"));
  await expect.poll(() => page.evaluate(() => window.__sc!.ctl.get().mode)).toBe("placing");
});

test("offers a new version, and downloads only what changed", async ({ page }) => {
  await visit(page);
  await page.evaluate(() => window.__sc!.store.rename("Kept"));
  const notice = page.getByText("A new version of StudioCraft is ready.");
  await expect(notice).toHaveCount(0);

  const html = (await readFile(resolve(DIST, "index.html"), "utf8")).replace("<title>", "<title>New ");
  const sum = createHash("sha256").update(html).digest("hex").slice(0, 16);
  const worker = await readFile(resolve(DIST, "sw.js"), "utf8");
  site.changed.set("index.html", html);
  site.changed.set("sw.js", worker.replace(/"index\.html":\["\w+",\d+\]/, `"index.html":["${sum}",${html.length}]`));
  site.asked = [];
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration())!.update());
  await expect(notice).toBeVisible();
  // Thumbnails of the palette may still be loading.
  expect(new Set(site.asked.filter((p) => !p.startsWith("parts/") || p === "parts/index.json"))).toEqual(new Set(["sw.js", "index.html"]));

  await page.getByRole("button", { name: "Reload" }).click();
  await expect(page).toHaveTitle(/^New StudioCraft/);
  await expect(notice).toHaveCount(0);
});

test("can be installed", async ({ page, request }) => {
  await page.goto(site.url);
  const manifest = await (await request.get(`${site.url}manifest.webmanifest`)).json();
  for (const image of [...manifest.icons, ...manifest.screenshots]) {
    const size = await page.evaluate(async (src) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      return `${img.naturalWidth}x${img.naturalHeight}`;
    }, image.src);
    expect(size, image.src).toBe(image.sizes);
  }
  // Chrome's own check of the manifest and icons.
  const cdp = await page.context().newCDPSession(page);
  const { installabilityErrors } = await cdp.send("Page.getInstallabilityErrors");
  expect(installabilityErrors.filter((e) => e.errorId !== "in-incognito")).toEqual([]);
});
