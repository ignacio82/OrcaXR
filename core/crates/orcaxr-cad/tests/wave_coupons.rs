use orcaxr_cad::{EvalOptions, evaluate_recipe_json};
use std::path::Path;

fn repo_root() -> &'static Path {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .and_then(Path::parent)
        .and_then(Path::parent)
        .expect("orcaxr-cad crate lives under core/crates/orcaxr-cad")
}

#[test]
fn screening_and_cantilever_coupons_bake_watertight_bed_flat_deterministically() {
    let cases = [
        (
            "contracts/wave-coupons/screening.recipe.json",
            "wave_screening_coupon",
            59.0_f64,
            24.0_f64,
            14.0_f64,
        ),
        (
            "contracts/wave-coupons/cantilever.recipe.json",
            "wave_cantilever_coupon",
            25.0_f64,
            20.0_f64,
            12.0_f64,
        ),
    ];

    for (rel_path, expected_tag, expected_x, expected_y, expected_z) in cases {
        let recipe_path = repo_root().join(rel_path);
        let recipe_json = std::fs::read_to_string(&recipe_path)
            .unwrap_or_else(|err| panic!("failed to read {}: {err}", recipe_path.display()));
        let first = evaluate_recipe_json(&recipe_json, &EvalOptions::default())
            .unwrap_or_else(|err| panic!("{rel_path} failed evaluation: {err:?}"));
        let second = evaluate_recipe_json(&recipe_json, &EvalOptions::default())
            .unwrap_or_else(|err| panic!("{rel_path} failed second evaluation: {err:?}"));

        assert_eq!(
            first.recipe_hash, second.recipe_hash,
            "{rel_path} hash deterministic"
        );
        assert_eq!(first.bodies.len(), 1, "{rel_path} single body");
        let body = &first.bodies[0];
        assert_eq!(body.body_tag, expected_tag);
        assert_eq!(
            body.mesh.mesh_fnv1a64, second.bodies[0].mesh.mesh_fnv1a64,
            "{rel_path} mesh hash deterministic"
        );
        assert_eq!(
            body.mesh.positions, second.bodies[0].mesh.positions,
            "{rel_path} positions deterministic"
        );
        assert_eq!(
            body.mesh.indices, second.bodies[0].mesh.indices,
            "{rel_path} indices deterministic"
        );
        assert_eq!(
            body.mesh.metrics.open_edges, 0,
            "{rel_path} open_edges == 0"
        );
        assert_eq!(
            body.mesh.metrics.non_manifold_edges, 0,
            "{rel_path} non_manifold_edges == 0"
        );
        assert!(
            body.mesh.metrics.signed_volume_mm3 > 1000.0,
            "{rel_path} positive signed volume"
        );

        let report = &first.inspection.bodies[0];
        assert!(
            report.bounds_min_mm[2].abs() < 1e-4,
            "{rel_path} must sit flat on Z=0, got min_z={}",
            report.bounds_min_mm[2]
        );
        assert!(
            (report.size_mm[0] - expected_x).abs() < 0.05,
            "{rel_path} X={}, expected {expected_x}",
            report.size_mm[0]
        );
        assert!(
            (report.size_mm[1] - expected_y).abs() < 0.05,
            "{rel_path} Y={}, expected {expected_y}",
            report.size_mm[1]
        );
        assert!(
            (report.size_mm[2] - expected_z).abs() < 0.05,
            "{rel_path} Z={}, expected {expected_z}",
            report.size_mm[2]
        );
        assert!(report.volume_mm3 > 1000.0, "{rel_path} positive volume");
        assert!(
            report.bed_contact_area_mm2 > 150.0,
            "{rel_path} solid bed contact"
        );
    }
}
