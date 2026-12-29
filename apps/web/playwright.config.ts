import { defineConfig, devices } from "@playwright/test";

// Locally we drive the installed Chrome; CI installs Playwright's Chromium.
const channel = process.env.CI ? undefined : "chrome";

export default defineConfig({
  testDir: "e2e",
  fullyParallel: true,
  reporter: process.env.CI ? "github" : "list",
  use: { baseURL: "http://localhost:4173" },
  webServer: {
    command: "pnpm build && pnpm preview",
    url: "http://localhost:4173",
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
  // The three device classes from the spec: all must support full building.
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], channel, viewport: { width: 1920, height: 1080 } } },
    { name: "tablet", use: { ...devices["Desktop Chrome"], channel, viewport: { width: 1024, height: 1366 }, hasTouch: true, isMobile: true } },
    { name: "phone", use: { ...devices["Desktop Chrome"], channel, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } },
  ],
});
