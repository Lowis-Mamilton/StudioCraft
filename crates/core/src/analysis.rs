//! One-call analysis of a STEP file for the parts admin.

use serde::Serialize;

use crate::recognize::{self, Connector, ConnectorKind};
use crate::step;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PartAnalysis {
    pub solids: usize,
    pub bounds_min: [f64; 3],
    pub bounds_max: [f64; 3],
    pub connectors: Vec<Connector>,
    pub features: Vec<FeatureInfo>,
}

/// A merged cylindrical feature with how the rules judged it.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FeatureInfo {
    pub concave: bool,
    pub radius: f64,
    pub start: [f64; 3],
    pub axis: [f64; 3],
    pub length: f64,
    pub coverage_deg: f64,
    /// Connector type the rules gave it, if any.
    pub kind: Option<ConnectorKind>,
    /// Filled by another solid of the same part (not attachable).
    pub internal: bool,
}

pub fn analyze(bytes: &[u8]) -> Result<PartAnalysis, String> {
    let file = step::parse(bytes).map_err(|e| e.to_string())?;
    let geometry = step::extract(&file).map_err(|e| e.to_string())?;
    let features = recognize::merge_cylinders(&geometry.cylinders);
    let internal = recognize::occupied(&features);
    Ok(PartAnalysis {
        solids: geometry.solids.len(),
        bounds_min: geometry.bounds_min.to_array(),
        bounds_max: geometry.bounds_max.to_array(),
        connectors: recognize::recognize(&geometry),
        features: features
            .iter()
            .zip(internal)
            .map(|(f, internal)| FeatureInfo {
                concave: f.concave,
                radius: f.radius,
                start: f.start.to_array(),
                axis: f.axis.to_array(),
                length: f.length,
                coverage_deg: f.coverage_deg,
                kind: recognize::classify(f),
                internal,
            })
            .collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_connectors_with_snake_case_kinds() {
        let a = analyze(include_bytes!("../tests/fixtures/02-0007.step")).unwrap();
        let json = serde_json::to_value(&a).unwrap();
        assert_eq!(json["solids"], 1);
        assert_eq!(json["connectors"].as_array().unwrap().len(), 7);
        assert_eq!(json["connectors"][0]["kind"], "hole_m4");
        assert!(json["features"].as_array().unwrap().len() >= 7);
        assert!(json["boundsMin"].is_array());
    }

    #[test]
    fn reports_parse_errors() {
        assert!(analyze(b"not a step file").is_err());
    }
}
