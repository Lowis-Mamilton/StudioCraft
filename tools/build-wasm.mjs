// Builds crates/core to WebAssembly and generates JS bindings for the web app.
// Requires: rustup target wasm32-unknown-unknown, and wasm-bindgen-cli matching
// the wasm-bindgen version in Cargo.lock.
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const env = { ...process.env, PATH: [join(homedir(), ".cargo", "bin"), process.env.PATH].join(delimiter) };
const run = (cmd, args) => execFileSync(cmd, args, { cwd: root, env, stdio: "inherit" });

run("cargo", ["build", "-p", "studiocraft-core", "--target", "wasm32-unknown-unknown", "--release"]);
run("wasm-bindgen", [
  "--target", "web",
  "--out-dir", "apps/web/src/wasm/core",
  "target/wasm32-unknown-unknown/release/studiocraft_core.wasm",
]);
