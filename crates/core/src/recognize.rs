//! Connector recognition: merges the cylindrical faces of a part into whole
//! holes and shafts, then classifies them with a rule table.

use glam::DVec3;
use serde::{Deserialize, Serialize};

use crate::step::{CylinderFace, PartGeometry};

/// A whole cylindrical feature: all coaxial faces of one hole or shaft merged.
#[derive(Debug, Clone, PartialEq)]
pub struct CylFeature {
    pub solid: usize,
    pub concave: bool,
    pub radius: f64,
    /// Axis point where the feature starts; it runs `length` along `axis`.
    pub start: DVec3,
    pub axis: DVec3,
    pub length: f64,
    pub coverage_deg: f64,
    pub face_ids: Vec<u64>,
}

/// Connector types StudioCraft knows. Serialized names are part of the
/// part-file format, so renaming one needs a format migration.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, PartialOrd, Ord)]
#[serde(rename_all = "snake_case")]
pub enum ConnectorKind {
    /// Ø4.2 clearance hole for M4 screws: the standard MATRIX hole.
    HoleM4,
    /// Ø3-Ø3.6 clearance hole for M3 screws (electronics, motors, rails).
    HoleM3,
    /// Ø2 hole for M2 screws (micro servos).
    HoleM2,
    /// Ø4.8 pin hole, compatible with LEGO Technic pins (controllers).
    HolePin,
    /// Ø6 round bore for 6 mm shafts (bearing tubes, couplings, hubs).
    Bore6,
    /// D-shaped bore for 4 mm D shafts.
    BoreD4,
    /// D-shaped bore for 6 mm D shafts.
    BoreD6,
    /// Ø4 cylindrical shaft or M4 screw shank.
    Shaft4,
    /// Ø3 shaft or M3 screw shank.
    Shaft3,
    /// Ø6 round shaft.
    Shaft6,
    /// 4 mm D shaft.
    ShaftD4,
    /// 6 mm D shaft.
    ShaftD6,
    /// Threaded M3 hole (Ø2.5 tap drill): motor faces, rail carriages, set
    /// screws. A screw goes in without a nut.
    HoleM3Tapped,
    /// Ø8 bore: hub seats in gears and pulleys, bearing holes in channels.
    Bore8,
    /// Ø8 spigot that seats in a `Bore8` (hub collars). Assigned in review.
    Shaft8,
    /// Ø2 screw shank (M2, M2.5 micro screws). Assigned in review.
    Shaft2,
    /// TT gear-motor output shaft (double-D, about Ø5.4). Assigned in review.
    TtShaft,
    /// Bore of a TT wheel or hub that takes a `TtShaft`. Assigned in review.
    TtBore,
    /// Servo output spline. Assigned in review; `radius` tells splines apart.
    ServoShaft,
    /// Spline hole of a servo horn that takes a `ServoShaft`. Assigned in review.
    ServoBore,
}

/// One rule of the classification table.
#[derive(Debug, Clone, Copy)]
pub struct Rule {
    pub kind: ConnectorKind,
    pub concave: bool,
    pub radius_min: f64,
    pub radius_max: f64,
    /// Angular coverage range; rejects fillets and slot ends of the same radius
    /// and separates round from D-shaped features.
    pub min_coverage_deg: f64,
    pub max_coverage_deg: f64,
    pub min_length: f64,
}

/// The rule table. Tuned against the Studio `.conn` ground truth (`oracle`).
pub const RULES: &[Rule] = &[
    // Full holes and bores (material outside), at least 300° of the circle.
    rule(ConnectorKind::HoleM4, true, 1.95, 2.25, FULL),
    rule(ConnectorKind::HoleM3, true, 1.4, 1.85, FULL),
    rule(ConnectorKind::HoleM3Tapped, true, 1.18, 1.32, FULL),
    rule(ConnectorKind::HoleM2, true, 0.95, 1.1, FULL),
    rule(ConnectorKind::HolePin, true, 2.35, 2.5, FULL),
    rule(ConnectorKind::Bore6, true, 2.95, 3.2, FULL),
    rule(ConnectorKind::Bore8, true, 3.9, 4.1, FULL),
    // D-shaped bores and shafts: the flat leaves roughly 240-300° of the circle.
    rule(ConnectorKind::BoreD4, true, 1.95, 2.1, D_SHAPE),
    rule(ConnectorKind::BoreD6, true, 2.95, 3.1, D_SHAPE),
    // Full shafts (material inside). Bosses shorter than a millimetre are
    // screw heads, chain rollers and decoration, not shafts.
    shaft(ConnectorKind::Shaft4, 1.95, 2.05, FULL),
    shaft(ConnectorKind::Shaft3, 1.45, 1.55, FULL),
    shaft(ConnectorKind::Shaft6, 2.95, 3.05, FULL),
    shaft(ConnectorKind::ShaftD4, 1.95, 2.05, D_SHAPE),
    shaft(ConnectorKind::ShaftD6, 2.95, 3.05, D_SHAPE),
];

const FULL: (f64, f64) = (300.0, 360.0);
const D_SHAPE: (f64, f64) = (240.0, 300.0);
/// Thin parts such as nylon washers are only a few tenths of a millimetre thick.
const MIN_LENGTH: f64 = 0.1;
const MIN_SHAFT_LENGTH: f64 = 1.0;

const fn shaft(
    kind: ConnectorKind,
    radius_min: f64,
    radius_max: f64,
    coverage: (f64, f64),
) -> Rule {
    let mut r = rule(kind, false, radius_min, radius_max, coverage);
    r.min_length = MIN_SHAFT_LENGTH;
    r
}

const fn rule(
    kind: ConnectorKind,
    concave: bool,
    radius_min: f64,
    radius_max: f64,
    coverage: (f64, f64),
) -> Rule {
    Rule {
        kind,
        concave,
        radius_min,
        radius_max,
        min_coverage_deg: coverage.0,
        max_coverage_deg: coverage.1,
        min_length: MIN_LENGTH,
    }
}

/// A recognized connector, in part coordinates (mm).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Connector {
    pub kind: ConnectorKind,
    /// Axis start point.
    pub position: [f64; 3],
    /// Unit axis direction; the connector spans `length` from `position`.
    pub axis: [f64; 3],
    pub length: f64,
    pub radius: f64,
}

const LINEAR_TOL: f64 = 1e-3;
const PARALLEL_TOL: f64 = 1e-6;

/// Merges coaxial faces of equal radius and side that touch along the axis.
pub fn merge_cylinders(faces: &[CylinderFace]) -> Vec<CylFeature> {
    let n = faces.len();
    let mut parent: Vec<usize> = (0..n).collect();
    fn find(parent: &mut [usize], mut i: usize) -> usize {
        while parent[i] != i {
            parent[i] = parent[parent[i]];
            i = parent[i];
        }
        i
    }
    // Sort indices by radius so only neighbours of equal radius are compared.
    let mut order: Vec<usize> = (0..n).collect();
    order.sort_by(|a, b| faces[*a].radius.total_cmp(&faces[*b].radius));
    for (oi, &i) in order.iter().enumerate() {
        for &j in &order[oi + 1..] {
            let (a, b) = (&faces[i], &faces[j]);
            if b.radius - a.radius > LINEAR_TOL {
                break;
            }
            if a.solid != b.solid || a.concave != b.concave || !coaxial(a, b) {
                continue;
            }
            let shift = (b.origin - a.origin).dot(a.axis);
            let sign = a.axis.dot(b.axis).signum();
            let (b_lo, b_hi) = {
                let (x, y) = (shift + sign * b.axial_min, shift + sign * b.axial_max);
                (x.min(y), x.max(y))
            };
            if b_lo <= a.axial_max + LINEAR_TOL && a.axial_min <= b_hi + LINEAR_TOL {
                let (ri, rj) = (find(&mut parent, i), find(&mut parent, j));
                parent[ri] = rj;
            }
        }
    }

    let mut groups: std::collections::BTreeMap<usize, Vec<usize>> = Default::default();
    for i in 0..n {
        let root = find(&mut parent, i);
        groups.entry(root).or_default().push(i);
    }
    groups
        .into_values()
        .map(|members| {
            let first = &faces[members[0]];
            let (mut lo, mut hi, mut coverage) = (f64::INFINITY, f64::NEG_INFINITY, 0.0);
            for &m in &members {
                let f = &faces[m];
                let shift = (f.origin - first.origin).dot(first.axis);
                let sign = first.axis.dot(f.axis).signum();
                let (x, y) = (shift + sign * f.axial_min, shift + sign * f.axial_max);
                lo = lo.min(x.min(y));
                hi = hi.max(x.max(y));
                coverage += f.coverage_deg;
            }
            CylFeature {
                solid: first.solid,
                concave: first.concave,
                radius: first.radius,
                start: first.origin + first.axis * lo,
                axis: first.axis,
                length: hi - lo,
                coverage_deg: f64::min(coverage, 360.0),
                face_ids: members.iter().map(|m| faces[*m].face_id).collect(),
            }
        })
        .collect()
}

fn coaxial(a: &CylinderFace, b: &CylinderFace) -> bool {
    a.axis.cross(b.axis).length() < PARALLEL_TOL
        && (b.origin - a.origin)
            .reject_from_normalized(a.axis)
            .length()
            < LINEAR_TOL
}

/// The first rule a feature satisfies, if any.
pub fn classify(feature: &CylFeature) -> Option<ConnectorKind> {
    RULES
        .iter()
        .find(|r| {
            r.concave == feature.concave
                && feature.radius >= r.radius_min
                && feature.radius <= r.radius_max
                && feature.coverage_deg >= r.min_coverage_deg
                && feature.coverage_deg <= r.max_coverage_deg
                && feature.length >= r.min_length
        })
        .map(|r| r.kind)
}

/// Largest radial gap between a hole and a pin of another solid sitting in it
/// for the pair to count as assembled (omni-wheel roller axles: Ø3 bore, Ø2 pin).
const OCCUPIED_MAX_GAP: f64 = 0.6;
/// How much larger than the hole a pin may be: threads are modelled at the
/// major diameter, tapped holes at the tap drill (M3 set screw in a Ø2.5 hole).
const OCCUPIED_MAX_THREAD: f64 = 0.3;

/// Features of an assembled part that are filled by another of its own solids
/// (a pin in a bore, an axle through a roller). Both sides are internal and are
/// not connectors a user can attach to.
pub fn occupied(features: &[CylFeature]) -> Vec<bool> {
    let mut out = vec![false; features.len()];
    for (i, hole) in features.iter().enumerate().filter(|(_, f)| f.concave) {
        for (j, pin) in features.iter().enumerate().filter(|(_, f)| !f.concave) {
            if pin.solid == hole.solid
                || pin.radius > hole.radius + OCCUPIED_MAX_THREAD
                || hole.radius - pin.radius > OCCUPIED_MAX_GAP
            {
                continue;
            }
            let parallel = hole.axis.cross(pin.axis).length() < PARALLEL_TOL;
            let on_axis = (pin.start - hole.start)
                .reject_from_normalized(hole.axis)
                .length()
                < LINEAR_TOL;
            if !parallel || !on_axis {
                continue;
            }
            // Axial overlap of the pin with the hole, as a share of the shorter
            // of the two (a short set screw deep in a long hole still fills it).
            let a = (pin.start - hole.start).dot(hole.axis);
            let b = a + pin.length * pin.axis.dot(hole.axis);
            let overlap = (a.max(b).min(hole.length) - a.min(b).max(0.0)).max(0.0);
            if overlap >= 0.5 * hole.length.min(pin.length) {
                out[i] = true;
                out[j] = true;
            }
        }
    }
    out
}

/// Joins connectors of one kind on one axis whose extents touch: one hole split
/// by an assembly seam (the two hubs of a double omni wheel) or a modelling step.
fn merge_touching(mut connectors: Vec<Connector>) -> Vec<Connector> {
    loop {
        let mut merged = false;
        let mut out: Vec<Connector> = Vec::with_capacity(connectors.len());
        'next: for c in connectors {
            let (cp, ca) = (DVec3::from(c.position), DVec3::from(c.axis));
            for o in out.iter_mut() {
                let (op, oa) = (DVec3::from(o.position), DVec3::from(o.axis));
                if o.kind != c.kind || oa.cross(ca).length() > PARALLEL_TOL {
                    continue;
                }
                let d = cp - op;
                if d.reject_from_normalized(oa).length() > LINEAR_TOL {
                    continue;
                }
                let a = d.dot(oa);
                let b = a + c.length * ca.dot(oa);
                let (lo, hi) = (a.min(b), a.max(b));
                if lo > o.length + LINEAR_TOL || hi < -LINEAR_TOL {
                    continue;
                }
                let (lo, hi) = (lo.min(0.0), hi.max(o.length));
                o.position = (op + oa * lo).to_array();
                o.length = hi - lo;
                o.radius = o.radius.min(c.radius);
                merged = true;
                continue 'next;
            }
            out.push(c);
        }
        connectors = out;
        if !merged {
            return connectors;
        }
    }
}

/// Recognizes all connectors of a part.
pub fn recognize(geometry: &PartGeometry) -> Vec<Connector> {
    let features = merge_cylinders(&geometry.cylinders);
    let internal = occupied(&features);
    let connectors: Vec<Connector> = features
        .iter()
        .zip(internal)
        .filter(|(_, internal)| !internal)
        .filter_map(|(f, _)| {
            classify(f).map(|kind| Connector {
                kind,
                position: f.start.to_array(),
                axis: f.axis.to_array(),
                length: f.length,
                radius: f.radius,
            })
        })
        .collect();
    let mut connectors = merge_touching(connectors);
    // Stable order: by kind, then position, so re-running gives identical files.
    connectors.sort_by(|a, b| {
        a.kind.cmp(&b.kind).then_with(|| {
            a.position
                .iter()
                .zip(&b.position)
                .map(|(x, y)| x.total_cmp(y))
                .find(|o| o.is_ne())
                .unwrap_or(std::cmp::Ordering::Equal)
        })
    });
    connectors
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::step::{extract, parse};

    fn connectors(bytes: &[u8]) -> Vec<Connector> {
        recognize(&extract(&parse(bytes).unwrap()).unwrap())
    }

    #[test]
    fn l_beam_has_ten_m4_holes_on_two_flanges() {
        let c = connectors(include_bytes!("../tests/fixtures/01-0005.step"));
        assert_eq!(c.len(), 10, "{c:#?}");
        assert!(c.iter().all(|c| c.kind == ConnectorKind::HoleM4));
        // Two flanges: hole axes along Y on one, along Z on the other.
        let along = |v: DVec3| {
            c.iter()
                .filter(|c| DVec3::from(c.axis).cross(v).length() < 1e-6)
                .count()
        };
        assert_eq!(along(DVec3::Y), 5);
        assert_eq!(along(DVec3::Z), 5);
    }

    #[test]
    fn flat_beam_has_seven_m4_holes_in_a_row() {
        let c = connectors(include_bytes!("../tests/fixtures/02-0007.step"));
        assert_eq!(c.len(), 7, "{c:#?}");
        let mut xs: Vec<f64> = c.iter().map(|c| c.position[0]).collect();
        xs.sort_by(f64::total_cmp);
        for w in xs.windows(2) {
            assert!((w[1] - w[0] - 8.0).abs() < 1e-6, "pitch {}", w[1] - w[0]);
        }
    }

    #[test]
    fn half_faces_merge_into_one_full_hole() {
        let half = |axial_min, axial_max, origin: DVec3, coverage| CylinderFace {
            face_id: 0,
            solid: 0,
            radius: 2.1,
            concave: true,
            origin,
            axis: DVec3::Y,
            axial_min,
            axial_max,
            coverage_deg: coverage,
        };
        // Same hole, second half described from a shifted origin.
        let faces = [
            half(0.0, 1.5, DVec3::ZERO, 180.0),
            half(-1.0, 0.5, DVec3::new(0.0, 1.0, 0.0), 180.0),
        ];
        let merged = merge_cylinders(&faces);
        assert_eq!(merged.len(), 1);
        assert_eq!(merged[0].coverage_deg, 360.0);
        assert!((merged[0].length - 1.5).abs() < 1e-9);
        assert_eq!(classify(&merged[0]), Some(ConnectorKind::HoleM4));

        // A quarter-turn fillet of the same radius is not a hole (360° would be).
        assert_eq!(
            classify(&merge_cylinders(&[half(0.0, 10.0, DVec3::ZERO, 360.0)])[0]),
            Some(ConnectorKind::HoleM4)
        );
        let fillet = merge_cylinders(&[half(0.0, 10.0, DVec3::ZERO, 90.0)]);
        assert_eq!(classify(&fillet[0]), None);
    }

    fn feature(solid: usize, concave: bool, radius: f64, start: DVec3, length: f64) -> CylFeature {
        CylFeature {
            solid,
            concave,
            radius,
            start,
            axis: DVec3::X,
            length,
            coverage_deg: 360.0,
            face_ids: vec![],
        }
    }

    #[test]
    fn pin_of_another_solid_fills_a_bore() {
        let features = [
            feature(0, true, 1.5, DVec3::ZERO, 29.0), // roller bore
            feature(1, false, 1.0, DVec3::new(-1.0, 0.0, 0.0), 31.0), // axle through it
            feature(0, true, 2.1, DVec3::new(0.0, 8.0, 0.0), 1.6), // a free M4 hole
            feature(0, false, 1.0, DVec3::new(0.0, 8.0, 0.0), 1.6), // same solid: not assembled
        ];
        assert_eq!(occupied(&features), vec![true, true, false, false]);

        // A pin much thinner than the bore is not seated in it.
        let loose = [
            feature(0, true, 3.0, DVec3::ZERO, 10.0),
            feature(1, false, 1.0, DVec3::ZERO, 10.0),
        ];
        assert_eq!(occupied(&loose), vec![false, false]);
    }

    #[test]
    fn touching_coaxial_connectors_merge() {
        let hole = |x: f64, length: f64| Connector {
            kind: ConnectorKind::HoleM4,
            position: [x, 0.0, 0.0],
            axis: [1.0, 0.0, 0.0],
            length,
            radius: 2.05,
        };
        // Two hubs of a double omni wheel, and a separate hole further along.
        let merged = merge_touching(vec![hole(0.0, 8.0), hole(8.0, 9.5), hole(30.0, 2.0)]);
        assert_eq!(merged.len(), 2);
        assert_eq!((merged[0].position[0], merged[0].length), (0.0, 17.5));
        // Opposite axis direction and a different kind are handled too.
        let flipped = Connector {
            position: [8.0, 0.0, 0.0],
            axis: [-1.0, 0.0, 0.0],
            ..hole(0.0, 8.0)
        };
        assert_eq!(merge_touching(vec![hole(8.0, 4.0), flipped]).len(), 1);
        let shaft = Connector {
            kind: ConnectorKind::Shaft4,
            ..hole(8.0, 4.0)
        };
        assert_eq!(merge_touching(vec![hole(0.0, 8.0), shaft]).len(), 2);
    }

    #[test]
    fn set_screw_fills_a_tapped_hole() {
        let features = [
            feature(0, true, 1.25, DVec3::ZERO, 8.0), // Ø2.5 tapped hole
            feature(1, false, 1.5, DVec3::new(1.0, 0.0, 0.0), 3.0), // M3 set screw, threads at Ø3
        ];
        assert_eq!(occupied(&features), vec![true, true]);

        // A screw clearly wider than the hole is not in it.
        let wide = [
            feature(0, true, 1.25, DVec3::ZERO, 8.0),
            feature(1, false, 2.0, DVec3::ZERO, 8.0),
        ];
        assert_eq!(occupied(&wide), vec![false, false]);
    }

    #[test]
    fn rules_cover_tapped_and_large_holes_and_skip_short_bosses() {
        let kind =
            |concave, radius, length| classify(&feature(0, concave, radius, DVec3::ZERO, length));
        assert_eq!(kind(true, 1.25, 6.0), Some(ConnectorKind::HoleM3Tapped));
        assert_eq!(kind(true, 1.75, 3.0), Some(ConnectorKind::HoleM3));
        assert_eq!(kind(true, 4.0, 2.0), Some(ConnectorKind::Bore8));
        assert_eq!(kind(false, 2.0, 0.5), None); // a screw head's rim, not a shaft
        assert_eq!(kind(false, 2.0, 8.0), Some(ConnectorKind::Shaft4));
        assert_eq!(kind(true, 2.1, 0.3), Some(ConnectorKind::HoleM4)); // thin washer
    }
}
