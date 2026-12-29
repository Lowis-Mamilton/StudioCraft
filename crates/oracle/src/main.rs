//! Connector oracle: compares recognized connectors with the Studio 2.0
//! `.conn` files of the same parts and writes a recall / precision report.
//!
//! Usage:
//!   studiocraft-oracle --cad <step dir> --parts <MATRIX-Studio2.0-parts dir> --out <report.md>
//!   studiocraft-oracle --cad <dir> --parts <dir> --explain MX01-0005   (one part, detailed)
//!   ... --export <file.json>   also write every Studio connector in STEP millimetres
//!                              (used by apps/web/tools/review-parts.ts)
//!
//! STEP files are in millimetres in the CAD frame; `.conn` and `.dat` are in
//! LDraw units (0.4 mm) in an unknown frame. Each part is registered by trying
//! all 48 axis permutations / sign flips, centring the STEP bounds on the
//! `.dat` bounds, and keeping the one that matches the most connectors.

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use glam::{DMat3, DVec3};
use studiocraft_core::conn::{self, MM_PER_LDU};
use studiocraft_core::recognize::{Connector, ConnectorKind, classify, merge_cylinders, recognize};
use studiocraft_core::step;

/// Oracle axis matched when parallel, within this distance of the connector
/// axis line, and within this distance of its ends along the axis (LDU).
const PARALLEL_TOL: f64 = 0.05;
const PERP_TOL_LDU: f64 = 1.0;
const AXIAL_TOL_LDU: f64 = 5.0;

struct Args {
    cad: PathBuf,
    parts: PathBuf,
    out: Option<PathBuf>,
    explain: Option<String>,
    export: Option<PathBuf>,
}

fn parse_args() -> Result<Args, String> {
    let mut it = std::env::args().skip(1);
    let (mut cad, mut parts, mut out, mut explain, mut export) = (None, None, None, None, None);
    while let Some(flag) = it.next() {
        let value = it.next().ok_or(format!("{flag} needs a value"))?;
        match flag.as_str() {
            "--cad" => cad = Some(PathBuf::from(value)),
            "--parts" => parts = Some(PathBuf::from(value)),
            "--out" => out = Some(PathBuf::from(value)),
            "--explain" => explain = Some(value),
            "--export" => export = Some(PathBuf::from(value)),
            _ => return Err(format!("unknown flag {flag}")),
        }
    }
    Ok(Args {
        cad: cad.ok_or("--cad is required")?,
        parts: parts.ok_or("--parts is required")?,
        out: if explain.is_none() {
            Some(out.ok_or("--out is required")?)
        } else {
            out
        },
        explain,
        export,
    })
}

/// A ground-truth connector axis from a `.conn` file (type 10/11 duplicates merged).
struct TruthAxis {
    position: DVec3,
    axis: DVec3,
}

/// A Studio connection record mapped into the STEP frame (mm).
struct ExportedRecord {
    kind: u16,
    position: DVec3,
    axis: DVec3,
    /// Last float of the record's trailing bytes (LDU); looks like a length.
    tail: f32,
    /// Type 10/11 only: a recognized connector lies on this axis.
    matched: bool,
}

#[derive(Default)]
struct PartResult {
    name: String,
    truth: usize,
    truth_matched: usize,
    auto: usize,
    auto_matched: usize,
    auto_by_kind: BTreeMap<ConnectorKind, (usize, usize)>,
    rotation: String,
    note: String,
    step_file: String,
    /// Registered against all cylinders because no connector matched.
    by_cylinders: bool,
    exported: Vec<ExportedRecord>,
}

fn main() -> ExitCode {
    let args = match parse_args() {
        Ok(a) => a,
        Err(e) => {
            eprintln!(
                "error: {e}\nusage: studiocraft-oracle --cad <dir> --parts <dir> --out <report.md>"
            );
            return ExitCode::from(2);
        }
    };
    match run(&args) {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("error: {e}");
            ExitCode::FAILURE
        }
    }
}

fn run(args: &Args) -> Result<(), String> {
    let steps = step_files(&args.cad)?;
    let conn_dir = args.parts.join("connectivity");
    let dat_dir = args.parts.join("parts");
    let mut conn_names: Vec<String> = fs::read_dir(&conn_dir)
        .map_err(|e| format!("{}: {e}", conn_dir.display()))?
        .filter_map(|e| e.ok()?.file_name().into_string().ok())
        .filter_map(|n| n.strip_suffix(".conn").map(str::to_string))
        .collect();
    conn_names.sort();

    let mut results = Vec::new();
    let mut no_step = Vec::new();
    if let Some(name) = &args.explain {
        conn_names.retain(|n| n == name);
        if conn_names.is_empty() {
            return Err(format!("no .conn named {name}"));
        }
    }
    for name in &conn_names {
        let code = name.strip_prefix("MX").unwrap_or(name);
        let Some(step_path) = steps.get(&code.to_ascii_lowercase()) else {
            no_step.push(name.clone());
            continue;
        };
        let result = compare(
            name,
            step_path,
            &conn_dir.join(format!("{name}.conn")),
            &dat_dir.join(format!("{name}.dat")),
            args.explain.is_some(),
        );
        eprintln!(
            "{:<24} truth {:>4} matched {:>4} | auto {:>4} matched {:>4} {}",
            name, result.truth, result.truth_matched, result.auto, result.auto_matched, result.note
        );
        results.push(result);
    }
    if let Some(path) = &args.export {
        fs::write(path, export_json(&results)).map_err(|e| format!("{}: {e}", path.display()))?;
        eprintln!("Studio connectors written to {}", path.display());
    }
    let Some(out) = &args.out else { return Ok(()) };
    let report = render(&results, &no_step);
    if let Some(dir) = out.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    fs::write(out, report).map_err(|e| format!("{}: {e}", out.display()))?;
    eprintln!("report written to {}", out.display());
    Ok(())
}

/// STEP files by lower-case stem (file names mix `.step` and `.STEP`).
fn step_files(dir: &Path) -> Result<HashMap<String, PathBuf>, String> {
    let mut out = HashMap::new();
    for entry in fs::read_dir(dir).map_err(|e| format!("{}: {e}", dir.display()))? {
        let path = entry.map_err(|e| e.to_string())?.path();
        let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
            continue;
        };
        if !ext.eq_ignore_ascii_case("step") && !ext.eq_ignore_ascii_case("stp") {
            continue;
        }
        if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
            out.insert(stem.trim().to_ascii_lowercase(), path);
        }
    }
    Ok(out)
}

fn compare(
    name: &str,
    step_path: &Path,
    conn_path: &Path,
    dat_path: &Path,
    explain: bool,
) -> PartResult {
    let mut result = PartResult {
        name: name.to_string(),
        step_file: step_path
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_default(),
        ..Default::default()
    };
    let geometry = match fs::read(step_path)
        .map_err(|e| e.to_string())
        .and_then(|b| step::parse(&b).map_err(|e| e.to_string()))
        .and_then(|f| step::extract(&f).map_err(|e| e.to_string()))
    {
        Ok(g) => g,
        Err(e) => {
            result.note = format!("STEP failed: {e}");
            return result;
        }
    };
    let connectors = recognize(&geometry);
    if explain {
        eprintln!(
            "STEP {}: {} solids, bounds {:?} .. {:?}",
            step_path.display(),
            geometry.solids.len(),
            geometry.bounds_min,
            geometry.bounds_max
        );
        let mut features = merge_cylinders(&geometry.cylinders);
        features.sort_by(|a, b| a.radius.total_cmp(&b.radius));
        for f in &features {
            eprintln!(
                "  cyl r={:<7.3} {:<4} cov={:>5.1} len={:>6.2} start={:>8.2?} axis={:>5.2?} -> {:?}",
                f.radius,
                if f.concave { "hole" } else { "boss" },
                f.coverage_deg,
                f.length,
                f.start.to_array(),
                f.axis.to_array(),
                classify(f)
            );
        }
    }
    let conn_bytes = match fs::read(conn_path) {
        Ok(bytes) => bytes,
        Err(e) => {
            result.note = format!(".conn unreadable: {e}");
            return result;
        }
    };
    let truth = truth_axes(&conn_bytes);
    result.truth = truth.len();
    result.auto = connectors.len();
    for c in &connectors {
        result.auto_by_kind.entry(c.kind).or_default().0 += 1;
    }

    let dat_bounds = fs::read(dat_path).ok().and_then(|b| dat_bounds(&b));
    let Some((dat_min, dat_max)) = dat_bounds else {
        result.note = "no .dat bounds".into();
        return result;
    };
    let step_center = (geometry.bounds_min + geometry.bounds_max) * 0.5;
    let dat_center = (dat_min + dat_max) * 0.5;

    let best = register(&connectors, &truth, dat_center, step_center);
    // Without any matching connector the registration is a guess: redo it
    // against every cylinder of the part (quick connectors, servos).
    let cylinders: Vec<Connector> = merge_cylinders(&geometry.cylinders)
        .iter()
        .map(|f| Connector {
            kind: ConnectorKind::HoleM4,
            position: f.start.to_array(),
            axis: f.axis.to_array(),
            length: f.length,
            radius: f.radius,
        })
        .collect();
    let by_cylinders = best.as_ref().is_none_or(|b| b.0 == 0) && !truth.is_empty();
    let frame = if by_cylinders {
        register(&cylinders, &truth, dat_center, step_center).map(|b| (b.2, b.4))
    } else {
        best.as_ref().map(|b| (b.2, b.4))
    };
    if let Some((rot, translation)) = frame {
        result.by_cylinders = by_cylinders;
        let placed = place(&connectors, rot, translation);
        let to_step = |p: DVec3| rot.transpose() * (p - translation) * MM_PER_LDU;
        for r in conn::decode(&conn_bytes) {
            let (position, axis) = (r.position_ldu(), r.axis());
            if !position.is_finite() || axis == DVec3::ZERO {
                continue;
            }
            let t = TruthAxis { position, axis };
            let matched = (r.kind == 10 || r.kind == 11)
                && placed.iter().any(|(p, a, len)| matches(&t, *p, *a, *len));
            let dup = result.exported.iter().any(|e| {
                (e.kind == r.kind || (e.kind | 1 == 11 && r.kind | 1 == 11))
                    && e.position.distance(to_step(position)) < 0.01
                    && e.axis.cross(rot.transpose() * axis).length() < PARALLEL_TOL
            });
            if !dup {
                result.exported.push(ExportedRecord {
                    kind: r.kind,
                    position: to_step(position),
                    axis: rot.transpose() * axis,
                    tail: r.tail,
                    matched,
                });
            }
        }
    }
    if let Some((truth_hit, auto_count, rot, auto_hit, translation)) = best {
        if explain {
            eprintln!(
                "registration {} translation {:.2?} (LDU)",
                describe_rotation(rot),
                translation.to_array()
            );
            for t in &truth {
                eprintln!(
                    "  truth  pos={:>8.2?} axis={:>5.2?}",
                    t.position.to_array(),
                    t.axis.to_array()
                );
            }
            for ((p, a, len), hit) in place(&connectors, rot, translation).iter().zip(&auto_hit) {
                eprintln!(
                    "  auto   pos={:>8.2?} axis={:>5.2?} len={len:.2} {}",
                    p.to_array(),
                    a.to_array(),
                    if *hit { "match" } else { "MISS" }
                );
            }
        }
        result.truth_matched = truth_hit;
        result.auto_matched = auto_count;
        result.rotation = describe_rotation(rot);
        for (c, hit) in connectors.iter().zip(auto_hit) {
            if hit {
                result.auto_by_kind.entry(c.kind).or_default().1 += 1;
            }
        }
    }
    result
}

/// Best (truth matched, connectors matched, rotation, per-connector hits,
/// translation) over all signed axis permutations.
type Registration = (usize, usize, DMat3, Vec<bool>, DVec3);

fn register(
    connectors: &[Connector],
    truth: &[TruthAxis],
    dat_center: DVec3,
    step_center: DVec3,
) -> Option<Registration> {
    let mut best: Option<Registration> = None;
    for rot in signed_permutations() {
        let t0 = dat_center - rot * (step_center / MM_PER_LDU);
        let translation = refine_translation(connectors, truth, rot, t0);
        let placed = place(connectors, rot, translation);
        let (truth_hit, auto_hit) = count_matches(truth, &placed);
        let auto_count = auto_hit.iter().filter(|h| **h).count();
        if best
            .as_ref()
            .is_none_or(|b| (truth_hit, auto_count) > (b.0, b.1))
        {
            best = Some((truth_hit, auto_count, rot, auto_hit, translation));
        }
    }
    best
}

fn vec_json(v: DVec3) -> String {
    format!("[{:.4},{:.4},{:.4}]", v.x, v.y, v.z)
}

/// Every compared part's Studio records in STEP millimetres.
fn export_json(results: &[PartResult]) -> String {
    let parts: Vec<String> = results
        .iter()
        .filter(|r| !r.exported.is_empty())
        .map(|r| {
            let records: Vec<String> = r
                .exported
                .iter()
                .map(|e| {
                    format!(
                        "{{\"type\":{},\"position\":{},\"axis\":{},\"tail\":{},\"matched\":{}}}",
                        e.kind,
                        vec_json(e.position),
                        vec_json(e.axis),
                        e.tail,
                        e.matched
                    )
                })
                .collect();
            format!(
                "{{\"studio\":\"{}\",\"step\":\"{}\",\"byCylinders\":{},\"records\":[\n{}\n]}}",
                r.name,
                r.step_file.replace('\\', "\\\\").replace('"', "\\\""),
                r.by_cylinders,
                records.join(",\n")
            )
        })
        .collect();
    format!("{{\"parts\":[\n{}\n]}}\n", parts.join(",\n"))
}

/// Connectors mapped into LDraw space: (start, axis, length), LDU.
fn place(connectors: &[Connector], rot: DMat3, translation: DVec3) -> Vec<(DVec3, DVec3, f64)> {
    connectors
        .iter()
        .map(|c| {
            (
                rot * (DVec3::from(c.position) / MM_PER_LDU) + translation,
                rot * DVec3::from(c.axis),
                c.length / MM_PER_LDU,
            )
        })
        .collect()
}

/// Number of truth axes matched, and which placed connectors matched any.
fn count_matches(truth: &[TruthAxis], placed: &[(DVec3, DVec3, f64)]) -> (usize, Vec<bool>) {
    let mut auto_hit = vec![false; placed.len()];
    let mut truth_hit = 0;
    for t in truth {
        let mut hit = false;
        for (i, (p, a, len)) in placed.iter().enumerate() {
            if matches(t, *p, *a, *len) {
                auto_hit[i] = true;
                hit = true;
            }
        }
        truth_hit += usize::from(hit);
    }
    (truth_hit, auto_hit)
}

/// Line ICP: pairs each truth axis with the nearest parallel connector and
/// solves for the translation that minimizes their perpendicular offsets.
/// Needed because `.dat` and STEP bounds are not always centred alike.
fn refine_translation(
    connectors: &[Connector],
    truth: &[TruthAxis],
    rot: DMat3,
    mut translation: DVec3,
) -> DVec3 {
    const PAIR_RADIUS_LDU: f64 = 12.0;
    for _ in 0..8 {
        let placed = place(connectors, rot, translation);
        let mut normal = DMat3::ZERO;
        let mut rhs = DVec3::ZERO;
        let mut pairs = 0;
        for t in truth {
            let nearest = placed
                .iter()
                .filter(|(_, a, _)| t.axis.cross(*a).length() <= PARALLEL_TOL)
                .map(|(p, a, len)| {
                    let along = (t.position - *p).dot(*a).clamp(0.0, *len);
                    let closest = *p + *a * along;
                    (
                        t.position.distance(closest),
                        (t.position - *p).reject_from_normalized(*a),
                        *a,
                    )
                })
                .min_by(|x, y| x.0.total_cmp(&y.0));
            let Some((dist, offset, a)) = nearest else {
                continue;
            };
            if dist > PAIR_RADIUS_LDU {
                continue;
            }
            // Projection onto the plane perpendicular to the axis.
            let proj = DMat3::IDENTITY - DMat3::from_cols(a * a.x, a * a.y, a * a.z);
            normal += proj;
            rhs += offset;
            pairs += 1;
        }
        if pairs == 0 {
            break;
        }
        // Small ridge term keeps directions no pair constrains at zero shift.
        let delta = (normal + DMat3::IDENTITY * 1e-6).inverse() * rhs;
        translation += delta;
        if delta.length() < 1e-4 {
            break;
        }
    }
    translation
}

fn matches(t: &TruthAxis, p: DVec3, a: DVec3, len: f64) -> bool {
    if t.axis.cross(a).length() > PARALLEL_TOL {
        return false;
    }
    let d = t.position - p;
    let along = d.dot(a);
    d.reject_from_normalized(a).length() <= PERP_TOL_LDU
        && along >= -AXIAL_TOL_LDU
        && along <= len + AXIAL_TOL_LDU
}

fn truth_axes(bytes: &[u8]) -> Vec<TruthAxis> {
    let mut out: Vec<TruthAxis> = Vec::new();
    for r in conn::decode(bytes) {
        if r.kind != 10 && r.kind != 11 {
            continue;
        }
        let (position, axis) = (r.position_ldu(), r.axis());
        if !position.is_finite() || axis == DVec3::ZERO {
            continue;
        }
        let dup = out.iter().any(|t| {
            t.position.distance(position) < 0.01 && t.axis.cross(axis).length() < PARALLEL_TOL
        });
        if !dup {
            out.push(TruthAxis { position, axis });
        }
    }
    out
}

/// Bounds of all line, triangle and quad vertices of an LDraw `.dat` file.
fn dat_bounds(bytes: &[u8]) -> Option<(DVec3, DVec3)> {
    let text = String::from_utf8_lossy(bytes);
    let (mut lo, mut hi) = (DVec3::splat(f64::INFINITY), DVec3::splat(f64::NEG_INFINITY));
    for line in text.lines() {
        let tokens: Vec<&str> = line.split_whitespace().collect();
        let points = match tokens.first() {
            Some(&"2") => 2,
            Some(&"3") => 3,
            Some(&"4") => 4,
            _ => continue,
        };
        for k in 0..points {
            let coord = |i: usize| {
                tokens
                    .get(2 + 3 * k + i)
                    .and_then(|s| s.parse::<f64>().ok())
            };
            if let (Some(x), Some(y), Some(z)) = (coord(0), coord(1), coord(2)) {
                let p = DVec3::new(x, y, z);
                lo = lo.min(p);
                hi = hi.max(p);
            }
        }
    }
    lo.is_finite().then_some((lo, hi))
}

/// The 48 rotation/reflection matrices that map coordinate axes to signed axes.
fn signed_permutations() -> Vec<DMat3> {
    let perms = [
        [0, 1, 2],
        [0, 2, 1],
        [1, 0, 2],
        [1, 2, 0],
        [2, 0, 1],
        [2, 1, 0],
    ];
    let axes = [DVec3::X, DVec3::Y, DVec3::Z];
    let mut out = Vec::new();
    for p in perms {
        for signs in 0..8 {
            let s = |i: usize| if signs >> i & 1 == 1 { -1.0 } else { 1.0 };
            out.push(DMat3::from_cols(
                axes[p[0]] * s(0),
                axes[p[1]] * s(1),
                axes[p[2]] * s(2),
            ));
        }
    }
    out
}

/// "x->+X y->-Y z->-Z" style description of where each STEP axis lands.
fn describe_rotation(m: DMat3) -> String {
    let name = |v: DVec3| {
        let (i, val) = v
            .to_array()
            .into_iter()
            .enumerate()
            .max_by(|a, b| a.1.abs().total_cmp(&b.1.abs()))
            .unwrap_or((0, 1.0));
        format!(
            "{}{}",
            if val < 0.0 { "-" } else { "+" },
            ["X", "Y", "Z"][i]
        )
    };
    format!(
        "x→{} y→{} z→{}",
        name(m.x_axis),
        name(m.y_axis),
        name(m.z_axis)
    )
}

fn pct(num: usize, den: usize) -> String {
    if den == 0 {
        "–".into()
    } else {
        format!("{:.1}%", 100.0 * num as f64 / den as f64)
    }
}

fn render(results: &[PartResult], no_step: &[String]) -> String {
    let sum = |f: fn(&PartResult) -> usize| results.iter().map(f).sum::<usize>();
    let (truth, truth_hit, auto, auto_hit) = (
        sum(|r| r.truth),
        sum(|r| r.truth_matched),
        sum(|r| r.auto),
        sum(|r| r.auto_matched),
    );
    let mut by_kind: BTreeMap<ConnectorKind, (usize, usize)> = BTreeMap::new();
    let mut rotations: BTreeMap<&str, usize> = BTreeMap::new();
    for r in results {
        for (k, (n, hit)) in &r.auto_by_kind {
            let e = by_kind.entry(*k).or_default();
            e.0 += n;
            e.1 += hit;
        }
        if !r.rotation.is_empty() {
            *rotations.entry(r.rotation.as_str()).or_default() += 1;
        }
    }

    let mut s = String::new();
    s.push_str("# Connector recognition vs Studio `.conn`\n\n");
    s.push_str("Generated by `pnpm oracle` (crates/oracle). Do not edit by hand.\n\n");
    s.push_str(&format!(
        "Matching: parallel within {PARALLEL_TOL}, within {PERP_TOL_LDU} LDU of the axis line and {AXIAL_TOL_LDU} LDU of its ends.\n\n"
    ));
    s.push_str("## Summary\n\n| | count | matched | rate |\n|---|---:|---:|---:|\n");
    s.push_str(&format!("| Parts compared | {} | | |\n", results.len()));
    s.push_str(&format!(
        "| Studio connector axes (recall) | {truth} | {truth_hit} | {} |\n",
        pct(truth_hit, truth)
    ));
    s.push_str(&format!(
        "| Recognized connectors (precision) | {auto} | {auto_hit} | {} |\n",
        pct(auto_hit, auto)
    ));
    s.push_str("\n### Recognized connectors by kind\n\n| kind | count | matched by Studio | precision |\n|---|---:|---:|---:|\n");
    for (k, (n, hit)) in &by_kind {
        s.push_str(&format!("| {k:?} | {n} | {hit} | {} |\n", pct(*hit, *n)));
    }
    s.push_str("\n### Registration (STEP axis → LDraw axis)\n\n| mapping | parts |\n|---|---:|\n");
    let mut rot_list: Vec<_> = rotations.into_iter().collect();
    rot_list.sort_by_key(|r| std::cmp::Reverse(r.1));
    for (rot, n) in rot_list {
        s.push_str(&format!("| {rot} | {n} |\n"));
    }

    s.push_str("\n## Per part (worst recall first)\n\n| part | Studio axes | matched | recall | recognized | matched | precision | note |\n|---|---:|---:|---:|---:|---:|---:|---|\n");
    let mut sorted: Vec<&PartResult> = results.iter().collect();
    let recall = |r: &PartResult| {
        if r.truth == 0 {
            1.0
        } else {
            r.truth_matched as f64 / r.truth as f64
        }
    };
    sorted.sort_by(|a, b| {
        recall(a)
            .total_cmp(&recall(b))
            .then_with(|| a.name.cmp(&b.name))
    });
    for r in sorted {
        s.push_str(&format!(
            "| {} | {} | {} | {} | {} | {} | {} | {} |\n",
            r.name,
            r.truth,
            r.truth_matched,
            pct(r.truth_matched, r.truth),
            r.auto,
            r.auto_matched,
            pct(r.auto_matched, r.auto),
            r.note
        ));
    }
    if !no_step.is_empty() {
        s.push_str("\n## Studio parts without a STEP file\n\n");
        s.push_str(&no_step.join(", "));
        s.push('\n');
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn there_are_48_distinct_signed_permutations() {
        let perms = signed_permutations();
        assert_eq!(perms.len(), 48);
        for (i, a) in perms.iter().enumerate() {
            assert!((a.determinant().abs() - 1.0).abs() < 1e-12);
            assert!(perms[i + 1..].iter().all(|b| a != b));
        }
    }

    #[test]
    fn match_requires_parallel_nearby_axis() {
        let t = TruthAxis {
            position: DVec3::new(0.0, 2.0, 0.0),
            axis: DVec3::Y,
        };
        assert!(matches(&t, DVec3::ZERO, DVec3::Y, 3.75));
        assert!(
            matches(&t, DVec3::ZERO, -DVec3::Y, 3.75)
                || matches(&t, DVec3::new(0.0, 3.75, 0.0), -DVec3::Y, 3.75)
        );
        assert!(!matches(&t, DVec3::ZERO, DVec3::X, 3.75));
        assert!(!matches(&t, DVec3::new(2.0, 0.0, 0.0), DVec3::Y, 3.75));
    }
}
