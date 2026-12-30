import { defineConfig, devices } from "@playwright/test";

// Locally we drive the installed Chrome; CI installs Playwright's Chromium.
const channel = process.env.CI ? undefined : "chrome";

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  reporter: process.env.CI ? "github" : "list",
  // CI machines draw WebGL in software, two browsers at a time: page start-up
  // alone can take several seconds there.
  // Elsewhere the store catalog, read from the real site, can take as long.
  expect: { timeout: 20_000 },
  use: {
    baseURL: "http://localhost:4173",
    // Page routes do not see what a service worker fetches; pwa.spec.ts allows it.
    serviceWorkers: "block",
    // The builder needs WebGL. CI machines have no GPU, and Chrome only falls
    // back to software rendering when allowed to.
    launchOptions: { args: ["--enable-unsafe-swiftshader"] },
  },
  webServer: {
    command: "pnpm build && pnpm preview",
    url: "http://localhost:4173",
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
  // The three device classes from the spec: all must support full building.
  projects: [
    { name: "desktop", testIgnore: /perf\.spec/, use: { ...devices["Desktop Chrome"], channel, viewport: { width: 1920, height: 1080 } } },
    { name: "tablet", testIgnore: /perf\.spec/, use: { ...devices["Desktop Chrome"], channel, viewport: { width: 1024, height: 1366 }, hasTouch: true, isMobile: true } },
    { name: "phone", testIgnore: /perf\.spec/, use: { ...devices["Desktop Chrome"], channel, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } },
    // Performance targets (SPEC §7), only with `pnpm perf`: headed, so the real GPU draws.
    { name: "perf", testMatch: /perf\.spec/, use: { ...devices["Desktop Chrome"], channel, viewport: { width: 1920, height: 1080 } } },
  ],
});
