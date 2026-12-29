//! StudioCraft geometry core.
//!
//! Compiled to WebAssembly for the browser (via wasm-bindgen) and run natively
//! for tests and the connector oracle tool.

pub mod analysis;
pub mod conn;
pub mod recognize;
pub mod step;

use wasm_bindgen::prelude::*;

/// Version of the core crate, so the web app can show which core it loaded.
#[wasm_bindgen]
pub fn core_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

/// Analyzes a STEP file: solids, bounds, recognized connectors and every
/// cylindrical feature (so reviewers can promote ones the rules missed).
/// Returns JSON matching `PartAnalysis`.
#[wasm_bindgen]
pub fn analyze_step(bytes: &[u8]) -> Result<String, JsError> {
    let analysis = analysis::analyze(bytes).map_err(|e| JsError::new(&e))?;
    serde_json::to_string(&analysis).map_err(|e| JsError::new(&e.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports_crate_version() {
        assert_eq!(core_version(), env!("CARGO_PKG_VERSION"));
    }
}
