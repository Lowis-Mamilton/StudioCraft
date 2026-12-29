//! StudioCraft geometry core.
//!
//! Compiled to WebAssembly for the browser (via wasm-bindgen) and run natively
//! for tests and the connector oracle tool.

use wasm_bindgen::prelude::*;

/// Version of the core crate, so the web app can show which core it loaded.
#[wasm_bindgen]
pub fn core_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports_crate_version() {
        assert_eq!(core_version(), env!("CARGO_PKG_VERSION"));
    }
}
