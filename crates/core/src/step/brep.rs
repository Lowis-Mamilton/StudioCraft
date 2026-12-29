//! Reads B-rep geometry out of a parsed STEP file: every solid occurrence with
//! its world transform (assemblies included) and every cylindrical face with
//! its exact axis, radius, side (hole or boss), axial extent and angular coverage.

use std::collections::{HashMap, HashSet};
use std::f64::consts::TAU;
use std::fmt;

use glam::{DAffine3, DMat3, DVec3};

use super::parser::{Entity, Param, Record, StepFile};

/// A cylindrical face, in part (world) coordinates, millimetres.
#[derive(Debug, Clone, PartialEq)]
pub struct CylinderFace {
    pub face_id: u64,
    /// Index into [`PartGeometry::solids`].
    pub solid: usize,
    pub radius: f64,
    /// True when the material is outside the cylinder (a hole or bore),
    /// false when it is inside (a shaft, pin or boss).
    pub concave: bool,
    /// A point on the axis.
    pub origin: DVec3,
    /// Unit axis direction.
    pub axis: DVec3,
    /// Extent of the face along `axis`, as signed distances from `origin`.
    pub axial_min: f64,
    pub axial_max: f64,
    /// How much of the full circle the face covers, in degrees (0..=360).
    pub coverage_deg: f64,
}

/// One solid of the part: the brep entity and where the assembly placed it.
#[derive(Debug, Clone, PartialEq)]
pub struct SolidOccurrence {
    pub brep_id: u64,
    pub transform: DAffine3,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct PartGeometry {
    pub solids: Vec<SolidOccurrence>,
    pub cylinders: Vec<CylinderFace>,
    /// Axis-aligned bounds of all B-rep vertices, millimetres.
    pub bounds_min: DVec3,
    pub bounds_max: DVec3,
}

#[derive(Debug, Clone, PartialEq)]
pub struct BrepError(pub String);

impl fmt::Display for BrepError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "STEP geometry error: {}", self.0)
    }
}

impl std::error::Error for BrepError {}

const REP_TYPES: [&str; 4] = [
    "SHAPE_REPRESENTATION",
    "ADVANCED_BREP_SHAPE_REPRESENTATION",
    "MANIFOLD_SURFACE_SHAPE_REPRESENTATION",
    "FACETED_BREP_SHAPE_REPRESENTATION",
];

/// Extracts all solid occurrences and cylindrical faces, in millimetres.
pub fn extract(file: &StepFile) -> Result<PartGeometry, BrepError> {
    let scale = length_scale_to_mm(file);
    let reader = Reader { file, scale };
    let solids = reader.solid_occurrences()?;
    let mut geometry = PartGeometry {
        bounds_min: DVec3::splat(f64::INFINITY),
        bounds_max: DVec3::splat(f64::NEG_INFINITY),
        ..Default::default()
    };
    for (index, occ) in solids.iter().enumerate() {
        for face_id in reader.solid_faces(occ.brep_id)? {
            for p in reader.face_vertices(face_id) {
                let w = occ.transform.transform_point3(p);
                geometry.bounds_min = geometry.bounds_min.min(w);
                geometry.bounds_max = geometry.bounds_max.max(w);
            }
            if let Some(mut cyl) = reader.cylinder_face(face_id)? {
                cyl.solid = index;
                geometry.cylinders.push(cyl.transformed(&occ.transform));
            }
        }
    }
    if solids.is_empty() {
        geometry.bounds_min = DVec3::ZERO;
        geometry.bounds_max = DVec3::ZERO;
    }
    geometry.solids = solids;
    Ok(geometry)
}

impl CylinderFace {
    fn transformed(&self, t: &DAffine3) -> CylinderFace {
        let origin = t.transform_point3(self.origin);
        let axis = t.transform_vector3(self.axis);
        let len = axis.length();
        CylinderFace {
            origin,
            axis: axis / len,
            axial_min: self.axial_min * len,
            axial_max: self.axial_max * len,
            radius: self.radius * t.matrix3.x_axis.length(),
            ..self.clone()
        }
    }
}

/// Millimetres per file length unit, read from the unit context of the shape
/// representations (SolidWorks parts are usually in millimetres: 1.0). Files
/// in inches also define the metre the inch is converted from, so picking
/// any LENGTH_UNIT in the file is not enough.
fn length_scale_to_mm(file: &StepFile) -> f64 {
    let mut contexts: Vec<u64> = Vec::new();
    for (_, entity) in file.sorted() {
        if let Entity::Simple(r) = entity
            && REP_TYPES.contains(&r.name.as_str())
            && let Some(ctx) = r.params.get(2).and_then(Param::as_ref)
            && !contexts.contains(&ctx)
        {
            contexts.push(ctx);
        }
    }
    for (id, entity) in file.sorted() {
        if entity.record("GLOBAL_UNIT_ASSIGNED_CONTEXT").is_some() && !contexts.contains(&id) {
            contexts.push(id);
        }
    }
    for ctx in contexts {
        let Some(units) = file
            .get(ctx)
            .and_then(|e| e.record("GLOBAL_UNIT_ASSIGNED_CONTEXT"))
            .and_then(|r| r.params.first())
            .and_then(Param::as_list)
        else {
            continue;
        };
        if let Some(mm) = units
            .iter()
            .filter_map(Param::as_ref)
            .find_map(|u| unit_to_mm(file, u, 0))
        {
            return mm;
        }
    }
    1.0
}

/// Millimetres per unit for a LENGTH_UNIT entity: SI with prefix, or
/// conversion based (INCH = 0.0254 METRE) resolved through its factor.
fn unit_to_mm(file: &StepFile, id: u64, depth: usize) -> Option<f64> {
    if depth > 4 {
        return None;
    }
    let Entity::Complex(records) = file.get(id)? else {
        return None;
    };
    if !records.iter().any(|r| r.name == "LENGTH_UNIT") {
        return None;
    }
    if let Some(si) = records.iter().find(|r| r.name == "SI_UNIT") {
        if si.params.get(1).and_then(Param::as_enum) != Some("METRE") {
            return None;
        }
        return Some(match si.params.first().and_then(Param::as_enum) {
            Some("MILLI") => 1.0,
            Some("CENTI") => 10.0,
            Some("DECI") => 100.0,
            Some("MICRO") => 0.001,
            Some("KILO") => 1.0e6,
            _ => 1000.0,
        });
    }
    let cb = records.iter().find(|r| r.name == "CONVERSION_BASED_UNIT")?;
    let factor = cb
        .params
        .get(1)
        .and_then(Param::as_ref)
        .and_then(|f| match file.get(f)? {
            Entity::Simple(m) if m.name.ends_with("MEASURE_WITH_UNIT") => {
                let value = m.params.first()?.as_f64()?;
                Some(value * unit_to_mm(file, m.params.get(1)?.as_ref()?, depth + 1)?)
            }
            _ => None,
        });
    factor.or_else(|| match cb.params.first() {
        Some(Param::Str(name)) if name.eq_ignore_ascii_case("INCH") => Some(25.4),
        Some(Param::Str(name)) if name.eq_ignore_ascii_case("FOOT") => Some(304.8),
        _ => None,
    })
}

struct Reader<'a> {
    file: &'a StepFile,
    scale: f64,
}

impl Reader<'_> {
    fn record(&self, id: u64) -> Option<&Record> {
        match self.file.get(id)? {
            Entity::Simple(r) => Some(r),
            Entity::Complex(_) => None,
        }
    }

    fn param_ref(r: &Record, i: usize) -> Option<u64> {
        r.params.get(i).and_then(Param::as_ref)
    }

    fn ref_list(r: &Record, i: usize) -> Vec<u64> {
        r.params
            .get(i)
            .and_then(Param::as_list)
            .map(|l| l.iter().filter_map(Param::as_ref).collect())
            .unwrap_or_default()
    }

    fn point(&self, id: u64) -> Option<DVec3> {
        let r = self.record(id)?;
        if r.name != "CARTESIAN_POINT" {
            return None;
        }
        let c: Vec<f64> = r
            .params
            .get(1)?
            .as_list()?
            .iter()
            .filter_map(Param::as_f64)
            .collect();
        Some(
            DVec3::new(
                c.first().copied()?,
                c.get(1).copied().unwrap_or(0.0),
                c.get(2).copied().unwrap_or(0.0),
            ) * self.scale,
        )
    }

    fn direction(&self, id: u64) -> Option<DVec3> {
        let r = self.record(id)?;
        if r.name != "DIRECTION" {
            return None;
        }
        let c: Vec<f64> = r
            .params
            .get(1)?
            .as_list()?
            .iter()
            .filter_map(Param::as_f64)
            .collect();
        let v = DVec3::new(
            c.first().copied()?,
            c.get(1).copied().unwrap_or(0.0),
            c.get(2).copied().unwrap_or(0.0),
        );
        (v.length() > 0.0).then(|| v.normalize())
    }

    /// AXIS2_PLACEMENT_3D as (origin, x, y, z) with an orthonormal right-handed basis.
    fn placement(&self, id: u64) -> Option<(DVec3, DVec3, DVec3, DVec3)> {
        let r = self.record(id)?;
        if r.name != "AXIS2_PLACEMENT_3D" {
            return None;
        }
        let origin = self.point(Self::param_ref(r, 1)?)?;
        let z = Self::param_ref(r, 2)
            .and_then(|d| self.direction(d))
            .unwrap_or(DVec3::Z);
        let ref_dir = Self::param_ref(r, 3)
            .and_then(|d| self.direction(d))
            .unwrap_or_else(|| z.any_orthonormal_vector());
        let x = (ref_dir - z * ref_dir.dot(z))
            .try_normalize()
            .unwrap_or_else(|| z.any_orthonormal_vector());
        let y = z.cross(x);
        Some((origin, x, y, z))
    }

    fn placement_affine(&self, id: u64) -> Option<DAffine3> {
        let (o, x, y, z) = self.placement(id)?;
        Some(DAffine3::from_mat3_translation(
            DMat3::from_cols(x, y, z),
            o,
        ))
    }

    /// Items of a representation entity (SHAPE_REPRESENTATION and friends).
    fn rep_items(&self, id: u64) -> Option<Vec<u64>> {
        let r = self.record(id)?;
        REP_TYPES
            .contains(&r.name.as_str())
            .then(|| Self::ref_list(r, 1))
    }

    /// Product definition -> its shape representation, via SHAPE_DEFINITION_REPRESENTATION.
    fn rep_of_product_definitions(&self) -> HashMap<u64, u64> {
        let mut out = HashMap::new();
        for (_, sdr) in self.file.all("SHAPE_DEFINITION_REPRESENTATION") {
            let (Some(pds), Some(rep)) = (Self::param_ref(sdr, 0), Self::param_ref(sdr, 1)) else {
                continue;
            };
            let Some(pds_rec) = self.record(pds) else {
                continue;
            };
            if pds_rec.name != "PRODUCT_DEFINITION_SHAPE" {
                continue;
            }
            if let Some(pd) = Self::param_ref(pds_rec, 2) {
                out.entry(pd).or_insert(rep);
            }
        }
        out
    }

    /// Every solid in the file with its world transform, walking the assembly tree.
    fn solid_occurrences(&self) -> Result<Vec<SolidOccurrence>, BrepError> {
        let entities = self.file.sorted();
        let reps: Vec<u64> = entities
            .iter()
            .map(|(id, _)| *id)
            .filter(|id| self.rep_items(*id).is_some())
            .collect();

        // Representations that share a frame (no transform between them).
        // Only simple SHAPE_REPRESENTATION_RELATIONSHIP entities; the complex
        // ones carry a transformation and are handled below.
        let mut same_frame: HashMap<u64, Vec<u64>> = HashMap::new();
        for (_, entity) in &entities {
            let Entity::Simple(srr) = entity else {
                continue;
            };
            if srr.name != "SHAPE_REPRESENTATION_RELATIONSHIP" {
                continue;
            }
            if let (Some(a), Some(b)) = (Self::param_ref(srr, 2), Self::param_ref(srr, 3)) {
                same_frame.entry(a).or_default().push(b);
                same_frame.entry(b).or_default().push(a);
            }
        }

        // Placed sub-representations: parent rep -> (child rep, child-to-parent transform).
        let pd_rep = self.rep_of_product_definitions();
        let mut placed: HashMap<u64, Vec<(u64, DAffine3)>> = HashMap::new();
        let mut children: HashSet<u64> = HashSet::new();
        for &(rr_id, entity) in &entities {
            let Entity::Complex(_) = entity else { continue };
            let (Some(rr), Some(rrwt)) = (
                entity.record("REPRESENTATION_RELATIONSHIP"),
                entity.record("REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION"),
            ) else {
                continue;
            };
            let (Some(rep1), Some(rep2), Some(idt_id)) = (
                Self::param_ref(rr, 2),
                Self::param_ref(rr, 3),
                Self::param_ref(rrwt, 0),
            ) else {
                continue;
            };
            let Some(idt) = self
                .record(idt_id)
                .filter(|r| r.name == "ITEM_DEFINED_TRANSFORMATION")
            else {
                continue;
            };
            let (Some(item1), Some(item2)) = (Self::param_ref(idt, 2), Self::param_ref(idt, 3))
            else {
                continue;
            };

            let parent_is_rep1 = self.parent_is_rep1(rr_id, rep1, rep2, &pd_rep);
            let (parent, child) = if parent_is_rep1 {
                (rep1, rep2)
            } else {
                (rep2, rep1)
            };
            // Per Part 42, transform_item_1 lies in rep_1 and transform_item_2 in rep_2.
            let (parent_item, child_item) = if parent_is_rep1 {
                (item1, item2)
            } else {
                (item2, item1)
            };
            let (Some(fp), Some(fc)) = (
                self.placement_affine(parent_item),
                self.placement_affine(child_item),
            ) else {
                return Err(BrepError(format!(
                    "transformation #{idt_id} does not use axis placements"
                )));
            };
            placed
                .entry(parent)
                .or_default()
                .push((child, fp * fc.inverse()));
            children.insert(child);
        }

        // Group same-frame reps; a group is a child if any member is placed by a parent.
        let group_of = |start: u64| -> Vec<u64> {
            let mut seen = vec![start];
            let mut i = 0;
            while i < seen.len() {
                for n in same_frame.get(&seen[i]).into_iter().flatten() {
                    if !seen.contains(n) {
                        seen.push(*n);
                    }
                }
                i += 1;
            }
            seen
        };
        let mut visited_roots: HashSet<u64> = HashSet::new();
        let mut out = Vec::new();
        for &rep in &reps {
            if visited_roots.contains(&rep) {
                continue;
            }
            let group = group_of(rep);
            visited_roots.extend(group.iter().copied());
            if group.iter().any(|r| children.contains(r)) {
                continue;
            }
            self.walk(&group, DAffine3::IDENTITY, &placed, &group_of, 0, &mut out)?;
        }
        Ok(out)
    }

    /// Decides which side of a placed relationship is the assembly, using the
    /// NEXT_ASSEMBLY_USAGE_OCCURRENCE behind it; SolidWorks puts the parent first.
    fn parent_is_rep1(&self, rr_id: u64, rep1: u64, rep2: u64, pd_rep: &HashMap<u64, u64>) -> bool {
        for (_, cdsr) in self.file.all("CONTEXT_DEPENDENT_SHAPE_REPRESENTATION") {
            if Self::param_ref(cdsr, 0) != Some(rr_id) {
                continue;
            }
            let nauo = Self::param_ref(cdsr, 1)
                .and_then(|pds| self.record(pds))
                .and_then(|pds| Self::param_ref(pds, 2))
                .and_then(|n| self.record(n))
                .filter(|n| n.name == "NEXT_ASSEMBLY_USAGE_OCCURRENCE");
            if let Some(nauo) = nauo
                && let Some(parent_rep) = Self::param_ref(nauo, 3).and_then(|pd| pd_rep.get(&pd))
            {
                if *parent_rep == rep1 {
                    return true;
                }
                if *parent_rep == rep2 {
                    return false;
                }
            }
        }
        true
    }

    fn walk(
        &self,
        group: &[u64],
        transform: DAffine3,
        placed: &HashMap<u64, Vec<(u64, DAffine3)>>,
        group_of: &dyn Fn(u64) -> Vec<u64>,
        depth: usize,
        out: &mut Vec<SolidOccurrence>,
    ) -> Result<(), BrepError> {
        if depth > 32 {
            return Err(BrepError(
                "assembly nesting deeper than 32 levels (cycle?)".into(),
            ));
        }
        for &rep in group {
            for item in self.rep_items(rep).unwrap_or_default() {
                let Some(r) = self.record(item) else { continue };
                match r.name.as_str() {
                    "MANIFOLD_SOLID_BREP" | "BREP_WITH_VOIDS" => out.push(SolidOccurrence {
                        brep_id: item,
                        transform,
                    }),
                    // Surface bodies: each shell counts as one body.
                    "SHELL_BASED_SURFACE_MODEL" => out.extend(
                        Self::ref_list(r, 1)
                            .into_iter()
                            .map(|shell| SolidOccurrence {
                                brep_id: shell,
                                transform,
                            }),
                    ),
                    _ => {}
                }
            }
            for (child, local) in placed.get(&rep).into_iter().flatten() {
                let child_group = group_of(*child);
                self.walk(
                    &child_group,
                    transform * *local,
                    placed,
                    group_of,
                    depth + 1,
                    out,
                )?;
            }
        }
        Ok(())
    }

    /// Faces of a body: a MANIFOLD_SOLID_BREP or BREP_WITH_VOIDS (outer shell
    /// and voids), or a shell of a SHELL_BASED_SURFACE_MODEL.
    fn solid_faces(&self, brep_id: u64) -> Result<Vec<u64>, BrepError> {
        let r = self
            .record(brep_id)
            .ok_or_else(|| BrepError(format!("#{brep_id} is not a solid")))?;
        let shells = match r.name.as_str() {
            "MANIFOLD_SOLID_BREP" | "BREP_WITH_VOIDS" => {
                let mut shells = vec![
                    Self::param_ref(r, 1)
                        .ok_or_else(|| BrepError(format!("solid #{brep_id} has no shell")))?,
                ];
                if r.name == "BREP_WITH_VOIDS" {
                    shells.extend(Self::ref_list(r, 2));
                }
                shells
            }
            _ => vec![brep_id],
        };
        let mut faces = Vec::new();
        for shell in shells {
            let Some(s) = self.record(shell) else {
                continue;
            };
            let s = if s.name == "ORIENTED_CLOSED_SHELL" || s.name == "ORIENTED_OPEN_SHELL" {
                match Self::param_ref(s, 2).and_then(|id| self.record(id)) {
                    Some(inner) => inner,
                    None => continue,
                }
            } else {
                s
            };
            if s.name == "CLOSED_SHELL" || s.name == "OPEN_SHELL" {
                faces.extend(Self::ref_list(s, 1));
            }
        }
        Ok(faces)
    }

    /// Edge curves of a face, from all of its bounds.
    fn face_edges(&self, face: &Record) -> Vec<&Record> {
        let mut edges = Vec::new();
        for bound in Self::ref_list(face, 1) {
            let Some(loop_id) = self.record(bound).and_then(|b| Self::param_ref(b, 1)) else {
                continue;
            };
            let Some(lp) = self.record(loop_id) else {
                continue;
            };
            if lp.name != "EDGE_LOOP" {
                continue;
            }
            for oe in Self::ref_list(lp, 1) {
                let edge = self
                    .record(oe)
                    .and_then(|o| Self::param_ref(o, 3))
                    .and_then(|e| self.record(e))
                    .filter(|e| e.name == "EDGE_CURVE");
                if let Some(e) = edge {
                    edges.push(e);
                }
            }
        }
        edges
    }

    fn vertex_point(&self, vertex: u64) -> Option<DVec3> {
        let v = self.record(vertex)?;
        self.point(Self::param_ref(v, 1)?)
    }

    /// Points that bound a face: edge vertices, plus samples along circular
    /// arcs and B-spline control points, since curved edges bulge past their
    /// end vertices (rounded beam ends).
    fn face_vertices(&self, face_id: u64) -> Vec<DVec3> {
        const ARC_SAMPLES: usize = 32;
        let Some(face) = self.record(face_id) else {
            return Vec::new();
        };
        let mut out = Vec::new();
        for e in self.face_edges(face) {
            let v1 = Self::param_ref(e, 1);
            let v2 = Self::param_ref(e, 2);
            let p1 = v1.and_then(|v| self.vertex_point(v));
            let p2 = v2.and_then(|v| self.vertex_point(v));
            out.extend(p1);
            out.extend(p2);
            let Some(curve) = self.edge_curve_3d(e) else {
                continue;
            };
            match curve.name.as_str() {
                "CIRCLE" => {
                    let Some((c, x, y, _)) =
                        Self::param_ref(curve, 1).and_then(|p| self.placement(p))
                    else {
                        continue;
                    };
                    let r = curve.params.get(2).and_then(Param::as_f64).unwrap_or(0.0) * self.scale;
                    let angle = |p: DVec3| (p - c).dot(y).atan2((p - c).dot(x));
                    // Arc from start to end along the curve direction (full circle if closed).
                    let (from, sweep) = match (p1, p2) {
                        (Some(a), Some(b)) if v1 != v2 && a.distance(b) > 1e-9 => {
                            let (s0, s1) =
                                if e.params.get(4).and_then(Param::as_bool).unwrap_or(true) {
                                    (a, b)
                                } else {
                                    (b, a)
                                };
                            (angle(s0), (angle(s1) - angle(s0)).rem_euclid(TAU))
                        }
                        _ => (0.0, TAU),
                    };
                    for k in 1..ARC_SAMPLES {
                        let t = from + sweep * k as f64 / ARC_SAMPLES as f64;
                        out.push(c + (x * t.cos() + y * t.sin()) * r);
                    }
                }
                "B_SPLINE_CURVE_WITH_KNOTS" | "B_SPLINE_CURVE" => {
                    // Control points bound the curve (convex hull property).
                    let points = curve.params.get(2).and_then(Param::as_list).unwrap_or(&[]);
                    out.extend(
                        points
                            .iter()
                            .filter_map(Param::as_ref)
                            .filter_map(|id| self.point(id)),
                    );
                }
                _ => {}
            }
        }
        out
    }

    /// The 3D curve under an edge, unwrapping SURFACE_CURVE / SEAM_CURVE.
    fn edge_curve_3d(&self, edge: &Record) -> Option<&Record> {
        let mut c = self.record(Self::param_ref(edge, 3)?)?;
        for _ in 0..4 {
            if matches!(
                c.name.as_str(),
                "SURFACE_CURVE" | "SEAM_CURVE" | "INTERSECTION_CURVE"
            ) {
                c = self.record(Self::param_ref(c, 1)?)?;
            } else {
                break;
            }
        }
        Some(c)
    }

    fn cylinder_face(&self, face_id: u64) -> Result<Option<CylinderFace>, BrepError> {
        let Some(face) = self.record(face_id) else {
            return Ok(None);
        };
        if face.name != "ADVANCED_FACE" && face.name != "FACE_SURFACE" {
            return Ok(None);
        }
        let Some(surface) = Self::param_ref(face, 2).and_then(|s| self.record(s)) else {
            return Ok(None);
        };
        // Holes in moulded parts (the controller base plates) have draft: a
        // concave cone within a few degrees of a cylinder counts as a hole, at
        // its mean radius. Drafted bosses are screw towers, not shafts, so convex
        // cones are skipped. Catalog files give plane angles in radians.
        let semi_angle = match surface.name.as_str() {
            "CYLINDRICAL_SURFACE" => 0.0,
            "CONICAL_SURFACE" => surface
                .params
                .get(3)
                .and_then(Param::as_f64)
                .unwrap_or(f64::INFINITY),
            _ => return Ok(None),
        };
        if semi_angle.abs() > MAX_DRAFT_RAD {
            return Ok(None);
        }
        let (origin, x, y, axis) = Self::param_ref(surface, 1)
            .and_then(|p| self.placement(p))
            .ok_or_else(|| BrepError(format!("cylinder of face #{face_id} has no placement")))?;
        let radius = surface.params.get(2).and_then(Param::as_f64).unwrap_or(0.0) * self.scale;
        let taper = semi_angle.tan();
        let radius_at = |t: f64| radius + t * taper;
        let same_sense = face.params.get(3).and_then(Param::as_bool).unwrap_or(true);
        if semi_angle != 0.0 && same_sense {
            return Ok(None);
        }

        let angle_of = |p: DVec3| -> f64 {
            let d = p - origin;
            d.dot(y).atan2(d.dot(x)).rem_euclid(TAU)
        };
        let tol = (radius * 1e-3).max(1e-6);

        let mut axial = Vec::new();
        let mut vertex_angles = Vec::new();
        let mut circle_span: f64 = 0.0;
        for edge in self.face_edges(face) {
            let v1 = Self::param_ref(edge, 1);
            let v2 = Self::param_ref(edge, 2);
            let p1 = v1.and_then(|v| self.vertex_point(v));
            let p2 = v2.and_then(|v| self.vertex_point(v));
            for p in [p1, p2].into_iter().flatten() {
                axial.push((p - origin).dot(axis));
                if (p - origin).reject_from_normalized(axis).length() > tol {
                    vertex_angles.push(angle_of(p));
                }
            }
            let Some(curve) = self.edge_curve_3d(edge) else {
                continue;
            };
            if curve.name != "CIRCLE" {
                continue;
            }
            let Some((c_origin, c_x, c_y, c_axis)) =
                Self::param_ref(curve, 1).and_then(|p| self.placement(p))
            else {
                continue;
            };
            let c_radius = curve.params.get(2).and_then(Param::as_f64).unwrap_or(0.0) * self.scale;
            let coaxial = c_axis.cross(axis).length() < 1e-6
                && (c_origin - origin).reject_from_normalized(axis).length() < tol
                && (c_radius - radius_at((c_origin - origin).dot(axis))).abs() < tol;
            if !coaxial {
                continue;
            }
            axial.push((c_origin - origin).dot(axis));
            let span = match (p1, p2) {
                (Some(a), Some(b)) if v1 == v2 || a.distance(b) < tol => TAU,
                (Some(a), Some(b)) => {
                    let (from, to) = if edge.params.get(4).and_then(Param::as_bool).unwrap_or(true)
                    {
                        (a, b)
                    } else {
                        (b, a)
                    };
                    let ang = |p: DVec3| {
                        let d = p - c_origin;
                        d.dot(c_y).atan2(d.dot(c_x))
                    };
                    (ang(to) - ang(from)).rem_euclid(TAU)
                }
                _ => continue,
            };
            circle_span = circle_span.max(span);
        }

        let coverage = if circle_span > 0.0 {
            circle_span
        } else {
            coverage_from_angles(&mut vertex_angles)
        };
        let (axial_min, axial_max) = axial
            .iter()
            .fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), v| {
                (lo.min(*v), hi.max(*v))
            });
        if !axial_min.is_finite() {
            return Ok(None);
        }
        Ok(Some(CylinderFace {
            face_id,
            solid: 0,
            radius: radius_at(0.5 * (axial_min + axial_max)),
            concave: !same_sense,
            origin,
            axis,
            axial_min,
            axial_max,
            coverage_deg: coverage.to_degrees().min(360.0),
        }))
    }
}

/// Steepest cone still treated as a drafted cylinder (3.5°).
const MAX_DRAFT_RAD: f64 = 0.061;

/// Angular coverage when a face has no circular edges: the full turn minus the
/// largest gap between vertex angles.
fn coverage_from_angles(angles: &mut [f64]) -> f64 {
    if angles.len() < 2 {
        return 0.0;
    }
    angles.sort_by(f64::total_cmp);
    let mut largest_gap = angles[0] + TAU - angles[angles.len() - 1];
    for w in angles.windows(2) {
        largest_gap = largest_gap.max(w[1] - w[0]);
    }
    TAU - largest_gap
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::step::parser::parse;

    fn geometry(bytes: &[u8]) -> PartGeometry {
        extract(&parse(bytes).unwrap()).unwrap()
    }

    #[test]
    fn single_part_has_one_solid_and_ten_m4_holes() {
        // 01-0005: L-shaped beam, 5 holes on each flange, 8 mm pitch.
        // SolidWorks splits every hole into two half-cylinder faces.
        let g = geometry(include_bytes!("../../tests/fixtures/01-0005.step"));
        assert_eq!(g.solids.len(), 1);
        let halves: Vec<_> = g
            .cylinders
            .iter()
            .filter(|c| c.concave && (c.radius - 2.1).abs() < 1e-6)
            .collect();
        assert_eq!(halves.len(), 20);
        for h in &halves {
            assert!(
                (h.coverage_deg - 180.0).abs() < 0.5,
                "hole face #{} covers {}°",
                h.face_id,
                h.coverage_deg
            );
            assert!(
                h.axial_max - h.axial_min > 0.5,
                "hole face #{} has no depth",
                h.face_id
            );
        }
        let holes = halves;
        // Hole centres along the beam: 4, 12, 20, 28, 36 mm.
        let mut xs: Vec<i64> = holes.iter().map(|h| h.origin.x.round() as i64).collect();
        xs.sort_unstable();
        xs.dedup();
        assert_eq!(xs, vec![4, 12, 20, 28, 36]);
        // The bend fillet (r 2.3) is convex and only a quarter turn.
        let bend = g
            .cylinders
            .iter()
            .find(|c| (c.radius - 2.3).abs() < 1e-6)
            .unwrap();
        assert!(!bend.concave);
        assert!(
            bend.coverage_deg < 100.0,
            "bend covers {}°",
            bend.coverage_deg
        );
    }

    #[test]
    fn assembly_places_every_component() {
        // 11-7050: quick connector assembly with a fastener component.
        let g = geometry(include_bytes!("../../tests/fixtures/11-7050.STEP"));
        assert!(g.solids.len() >= 2, "found {} solids", g.solids.len());
        assert!(g.solids.iter().any(|s| s.transform != DAffine3::IDENTITY));
        let size = g.bounds_max - g.bounds_min;
        assert!(size.max_element() < 200.0, "bounds {size:?} look unplaced");
    }

    #[test]
    fn coverage_from_vertex_angles() {
        let mut quarter = [0.0, 0.5, 1.0, std::f64::consts::FRAC_PI_2];
        assert!((coverage_from_angles(&mut quarter) - std::f64::consts::FRAC_PI_2).abs() < 1e-9);
        assert_eq!(coverage_from_angles(&mut [1.0]), 0.0);
    }

    fn step(data: &str) -> Vec<u8> {
        format!("ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n{data}\nENDSEC;\nEND-ISO-10303-21;\n")
            .into_bytes()
    }

    #[test]
    fn drafted_hole_counts_as_a_cylinder_at_its_mean_radius() {
        // A Ø4.2 hole, 3 mm deep, narrowing 1° per side: a cone bounded by two circles.
        let file = parse(&step(
            "#1=CARTESIAN_POINT('',(0.,0.,0.));
             #2=DIRECTION('',(0.,0.,1.));
             #3=DIRECTION('',(1.,0.,0.));
             #4=AXIS2_PLACEMENT_3D('',#1,#2,#3);
             #5=CONICAL_SURFACE('',#4,2.1,-0.0174533);
             #6=CARTESIAN_POINT('',(0.,0.,3.));
             #7=AXIS2_PLACEMENT_3D('',#6,#2,#3);
             #8=CIRCLE('',#4,2.1);
             #9=CIRCLE('',#7,2.0476346);
             #10=CARTESIAN_POINT('',(2.1,0.,0.));
             #11=VERTEX_POINT('',#10);
             #12=CARTESIAN_POINT('',(2.0476346,0.,3.));
             #13=VERTEX_POINT('',#12);
             #14=EDGE_CURVE('',#11,#11,#8,.T.);
             #15=EDGE_CURVE('',#13,#13,#9,.T.);
             #16=ORIENTED_EDGE('',*,*,#14,.T.);
             #17=ORIENTED_EDGE('',*,*,#15,.F.);
             #18=EDGE_LOOP('',(#16));
             #19=EDGE_LOOP('',(#17));
             #20=FACE_BOUND('',#18,.T.);
             #21=FACE_BOUND('',#19,.T.);
             #22=ADVANCED_FACE('',(#20,#21),#5,.F.);
             #23=CONICAL_SURFACE('',#4,2.1,0.5);
             #24=ADVANCED_FACE('',(#20,#21),#23,.F.);
             #25=ADVANCED_FACE('',(#20,#21),#5,.T.);",
        ))
        .unwrap();
        let reader = Reader {
            file: &file,
            scale: 1.0,
        };
        let hole = reader.cylinder_face(22).unwrap().unwrap();
        assert!(hole.concave);
        assert!((hole.radius - 2.0738).abs() < 1e-3, "{}", hole.radius);
        assert!((hole.axial_max - hole.axial_min - 3.0).abs() < 1e-6);
        assert!((hole.coverage_deg - 360.0).abs() < 1e-6);
        // A countersink (about 29°) is not a cylinder, nor is a drafted boss.
        assert_eq!(reader.cylinder_face(24).unwrap(), None);
        assert_eq!(reader.cylinder_face(25).unwrap(), None);
    }

    #[test]
    fn inch_files_use_the_unit_of_their_context() {
        // The plain metre (#2) comes first; the context (#9) uses the inch (#4).
        let file = parse(&step(
            "#2=( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT($,.METRE.) );
             #3=LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(0.0254),#2);
             #4=( CONVERSION_BASED_UNIT('INCH',#3) LENGTH_UNIT() NAMED_UNIT(#5) );
             #5=DIMENSIONAL_EXPONENTS(1.,0.,0.,0.,0.,0.,0.);
             #6=( NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.RADIAN.) );
             #9=( GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNIT_ASSIGNED_CONTEXT((#4,#6)) REPRESENTATION_CONTEXT('NONE','WORKSPACE') );
             #10=ADVANCED_BREP_SHAPE_REPRESENTATION('part',(),#9);",
        ))
        .unwrap();
        assert!((length_scale_to_mm(&file) - 25.4).abs() < 1e-9);
    }

    #[test]
    fn millimetre_prefix_is_read_from_the_context() {
        let file = parse(&step(
            "#2=( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT($,.METRE.) );
             #3=( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.) );
             #9=( GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNIT_ASSIGNED_CONTEXT((#3)) REPRESENTATION_CONTEXT('NONE','WORKSPACE') );",
        ))
        .unwrap();
        assert_eq!(length_scale_to_mm(&file), 1.0);
    }

    #[test]
    fn surface_model_shells_count_as_bodies() {
        // 11-6050_New: exported as a SHELL_BASED_SURFACE_MODEL of open shells.
        let g = geometry(include_bytes!("../../tests/fixtures/11-6050_New.STEP"));
        assert!(g.solids.len() >= 4, "{} bodies", g.solids.len());
        assert!(
            (g.bounds_min.x + 4.0).abs() < 0.05 && (g.bounds_max.z - 8.0).abs() < 0.05,
            "{:?} {:?}",
            g.bounds_min,
            g.bounds_max
        );
    }

    #[test]
    fn extraction_is_deterministic() {
        // Each HashMap gets new hash keys, so any order dependence shows up here.
        let file = parse(include_bytes!("../../tests/fixtures/11-7050.STEP")).unwrap();
        let first = extract(&file).unwrap();
        for _ in 0..8 {
            assert_eq!(extract(&file).unwrap(), first);
        }
    }
}
