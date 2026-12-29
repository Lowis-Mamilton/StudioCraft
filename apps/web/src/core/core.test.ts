import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import init, { core_version } from "../wasm/core/studiocraft_core.js";

describe("WASM core", () => {
  it("loads and reports a semver version", async () => {
    const wasm = readFileSync(new URL("../wasm/core/studiocraft_core_bg.wasm", import.meta.url));
    await init({ module_or_path: wasm });
    expect(core_version()).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
