# StudioCraft

A web-based builder for MATRIX Robotics parts: browse parts, snap them together,
fasten with screws, check stability, export a BOM, make building instructions and
render the model. Runs in the browser on desktop, tablet and phone.

## Development

Requirements: Node 22+, pnpm, Rust (stable) with the `wasm32-unknown-unknown`
target, and `wasm-bindgen-cli` matching the `wasm-bindgen` version in `Cargo.lock`.

```sh
pnpm install
pnpm dev        # build the WASM core, start the Vite dev server
pnpm test       # cargo test + WASM build + Vitest
pnpm e2e        # Playwright on desktop / tablet / phone viewports
pnpm build      # production build in apps/web/dist
```

Pages: `index.html` (builder) and `admin.html` (parts conversion and connector review).

See `docs/SPEC.md` for what is being built and `docs/adr/` for why.
