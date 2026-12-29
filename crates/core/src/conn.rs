//! Decoder for Studio 2.0 `.conn` connectivity files, used only as ground
//! truth to measure connector recognition (see the `oracle` tool).
//!
//! Layout, worked out from the MATRIX parts library: a sequence of 60-byte
//! little-endian records: `u16` (always 0), `u16` type, nine `f32` forming a
//! 3x3 rotation, three `f32` position in LDraw units (LDU, 0.4 mm), and eight
//! bytes: four of unknown flags, then an `f32` (`tail`) that looks like a length. The nine rotation floats are stored column
//! by column, and the rotation's Y axis is the connector axis. (Read row by
//! row, cyclic rotations put axes on the wrong coordinate and oracle recall
//! drops from 98% to 87%.) MATRIX holes appear as a type 10 and a type 11
//! record at the same place.

use glam::{DMat3, DVec3};

pub const RECORD_SIZE: usize = 60;

/// Millimetres per LDraw unit.
pub const MM_PER_LDU: f64 = 0.4;

#[derive(Debug, Clone, PartialEq)]
pub struct ConnRecord {
    pub kind: u16,
    /// The nine floats in file order.
    pub rotation: [f32; 9],
    /// Position in LDU.
    pub position: [f32; 3],
    /// Last four bytes as `f32`: 4.0 on MATRIX holes, longer on shaft-like
    /// type 2/3 records, so probably a length in LDU.
    pub tail: f32,
}

impl ConnRecord {
    /// The rotation, from nine floats stored column by column.
    pub fn matrix(&self) -> DMat3 {
        DMat3::from_cols_array(&self.rotation.map(f64::from))
    }

    /// Connector axis: the rotation's Y axis.
    pub fn axis(&self) -> DVec3 {
        self.matrix().y_axis.normalize_or_zero()
    }

    pub fn position_ldu(&self) -> DVec3 {
        DVec3::new(
            self.position[0].into(),
            self.position[1].into(),
            self.position[2].into(),
        )
    }
}

/// Decodes every complete record; a trailing partial record is ignored.
pub fn decode(bytes: &[u8]) -> Vec<ConnRecord> {
    let f32_at = |b: &[u8], i: usize| f32::from_le_bytes([b[i], b[i + 1], b[i + 2], b[i + 3]]);
    bytes
        .as_chunks::<RECORD_SIZE>()
        .0
        .iter()
        .map(|r| ConnRecord {
            kind: u16::from_le_bytes([r[2], r[3]]),
            rotation: std::array::from_fn(|k| f32_at(r, 4 + 4 * k)),
            position: std::array::from_fn(|k| f32_at(r, 40 + 4 * k)),
            tail: f32_at(r, 56),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_flat_beam_holes() {
        // MX02-0007: flat beam, 7 holes at 20 LDU (8 mm) pitch, each as type 10 + 11.
        let recs = decode(include_bytes!("../tests/fixtures/MX02-0007.conn"));
        assert_eq!(recs.len(), 14);
        assert_eq!(recs.iter().filter(|r| r.kind == 10).count(), 7);
        assert_eq!(recs.iter().filter(|r| r.kind == 11).count(), 7);
        let mut xs: Vec<i32> = recs
            .iter()
            .filter(|r| r.kind == 10)
            .map(|r| r.position[0].round() as i32)
            .collect();
        xs.sort_unstable();
        assert_eq!(xs, vec![-60, -40, -20, 0, 20, 40, 60]);
        assert!(recs.iter().all(|r| (r.axis() - DVec3::Y).length() < 1e-6));
    }

    #[test]
    fn decodes_rotated_axes() {
        // MX01-0005: L beam; the second flange's holes point along Z.
        let recs = decode(include_bytes!("../tests/fixtures/MX01-0005.conn"));
        assert_eq!(recs.len(), 20);
        let along_z = recs
            .iter()
            .filter(|r| r.axis().cross(DVec3::Z).length() < 1e-6)
            .count();
        assert_eq!(along_z, 10);
    }

    #[test]
    fn ignores_trailing_partial_record() {
        let mut bytes = include_bytes!("../tests/fixtures/MX02-0007.conn").to_vec();
        bytes.extend_from_slice(&[0; 59]);
        assert_eq!(decode(&bytes).len(), 14);
    }
}
