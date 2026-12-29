# CLAUDE.md

## What this is

StudioCraft: a static web app for building MATRIX Robotics models (a Studio 2.0 replacement for MATRIX parts only). Product spec: `docs/SPEC.md`. Decisions: `docs/adr/`. Read both before changing behavior or architecture.

Milestones run in order M0 → M8; **M1 (the complete parts library) must be finished before any builder UI (M2)**.

## Layout

- `apps/web/` — Vite + React + TypeScript. `index.html` is the builder, `admin.html` the parts admin. Three.js scene is managed imperatively, not via react-three-fiber.
- `crates/core/` — Rust geometry core, compiled to WASM (`pnpm wasm` → `apps/web/src/wasm/`, git-ignored) and run natively for tests.
- `parts/` — generated part assets (`<code>.glb`, `<code>.json`, `index.json`), committed and deployed.
- `kits/` — kit definitions. `tools/` — build and oracle scripts.

## Commands

- `pnpm test` — `cargo test`, WASM build, Vitest. `pnpm e2e` — Playwright on desktop/tablet/phone viewports (uses installed Chrome locally).
- Rust on this machine uses the `x86_64-pc-windows-gnu` toolchain (no MSVC installed); cargo lives in `~/.cargo/bin`, which may not be on PATH in a fresh shell.
- `wasm-bindgen-cli` must match the `wasm-bindgen` version in `Cargo.lock`; bump both together.

## External data (other repos on this machine)

- `C:\LTP\CODE\MATRIX-BOM-GENERATOR` — `products.json` / `categories.json` are the shared product catalog (ADR 0003); `cad/` holds the STEP sources. Product code = STEP file name.
- `C:\LTP\CODE\MATRIX-Studio2.0-parts` — Studio parts; `connectivity/*.conn` decoded = ground truth for connector recognition (ADR 0002).

## Conventions

- Units are millimetres; Y-up, matching Three.js.
- UI text is English. Docs for the owner (SPEC, ADRs) are Traditional Chinese.
- Never use BrickLink / LEGO names, logos or icons in the product.
