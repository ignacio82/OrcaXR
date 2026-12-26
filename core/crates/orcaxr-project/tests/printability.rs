#![recursion_limit = "256"]

use orcaxr_contracts::canonical::parse;
use orcaxr_contracts::project_intent_types as wire;
use orcaxr_project::{
    assets::AssetRepository,
    history::HistoryOptions,
    ids::AssetId,
    mesh,
    model::{Decode, ProjectData, ProjectState},
    selection::SelectionStore,
    session::ProjectSession,
    validation::{TimestampPolicy, V8Timestamps, ValidatedProject, timestamp},
};
use serde_json::{Value as Json, json};
use std::time::Instant;

const NONCE: [u32; 4] = [1, 2, 3, 4];

fn utf16_string(units: &[u16]) -> String {
    String::from_utf16(units).unwrap()
}

fn utc() -> impl TimestampPolicy<Error = ()> {
    V8Timestamps::new(
        timestamp::V8IntegerMode::Smi32,
        |local: timestamp::LocalDateTime| Ok::<_, ()>(local.civil_milliseconds()),
    )
}

fn encode_mesh(asset_id: &str, positions: Vec<f64>, indices: Vec<u32>) -> (Json, Vec<u8>) {
    let payload = mesh::encode(
        mesh::EncodeOptions {
            id: AssetId::try_from_str(asset_id).unwrap(),
            source_filename: None,
            provenance: None,
            metadata_bytes: usize::MAX,
        },
        mesh::Coordinates::Float64(&positions),
        Some(&indices),
        mesh::Limits {
            asset_bytes: usize::MAX,
            vertices: usize::MAX,
            indices: usize::MAX,
        },
        || false,
    )
    .unwrap();
    let mut desc_bytes = Vec::new();
    payload.descriptor.write_canonical(&mut desc_bytes).unwrap();
    let desc_json: Json = serde_json::from_slice(&desc_bytes).unwrap();
    (desc_json, payload.bytes)
}

fn box_mesh(min: [f64; 3], max: [f64; 3]) -> (Vec<f64>, Vec<u32>) {
    let [x0, y0, z0] = min;
    let [x1, y1, z1] = max;
    let positions = vec![
        x0, y0, z0, // 0
        x1, y0, z0, // 1
        x1, y1, z0, // 2
        x0, y1, z0, // 3
        x0, y0, z1, // 4
        x1, y0, z1, // 5
        x1, y1, z1, // 6
        x0, y1, z1, // 7
    ];
    let indices = vec![
        0, 3, 2, 0, 2, 1, // -Z
        4, 5, 6, 4, 6, 7, // +Z
        0, 1, 5, 0, 5, 4, // -Y
        3, 7, 6, 3, 6, 2, // +Y
        0, 4, 7, 0, 7, 3, // -X
        1, 2, 6, 1, 6, 5, // +X
    ];
    (positions, indices)
}

/// Watertight U-bridge extruded along `y in [0, 10]`:
/// left leg `[0, 5] x [0, 10] x [0, 10]`, right leg `[25, 30] x [0, 10] x [0, 10]`,
/// top span `[0, 30] x [0, 10] x [10, 16]` with a `20 mm` clear overhang ceiling at `z = 10`.
fn bridge_mesh() -> (Vec<f64>, Vec<u32>) {
    // Profile vertices in XZ plane (CCW viewed from -Y), duplicated at y=0 (0..8) and y=10 (8..16).
    let xz = [
        (0.0, 0.0),   // 0
        (5.0, 0.0),   // 1
        (5.0, 10.0),  // 2
        (25.0, 10.0), // 3
        (25.0, 0.0),  // 4
        (30.0, 0.0),  // 5
        (30.0, 16.0), // 6
        (0.0, 16.0),  // 7
    ];
    let mut positions = Vec::with_capacity(16 * 3 + 4 * 3);
    for &(x, z) in &xz {
        positions.extend_from_slice(&[x, 0.0, z]);
    }
    for &(x, z) in &xz {
        positions.extend_from_slice(&[x, 10.0, z]);
    }
    // Helper vertices on the top span seam z=10 for clean non-T caps: (0, 10) and (30, 10).
    // Front cap helpers: 16=(0,0,10), 17=(30,0,10); Back cap helpers: 18=(0,10,10), 19=(30,10,10).
    positions.extend_from_slice(&[0.0, 0.0, 10.0]); // 16
    positions.extend_from_slice(&[30.0, 0.0, 10.0]); // 17
    positions.extend_from_slice(&[0.0, 10.0, 10.0]); // 18
    positions.extend_from_slice(&[30.0, 10.0, 10.0]); // 19

    let mut indices = Vec::new();
    // Front face (y=0, normal -Y): left leg [0,1,2,16], right leg [4,5,17,3], top [16,17,6,7].
    indices.extend_from_slice(&[0, 1, 2, 0, 2, 16, 4, 5, 17, 4, 17, 3, 16, 17, 6, 16, 6, 7]);
    // Back face (y=10, normal +Y): reversed winding.
    indices.extend_from_slice(&[
        8, 10, 9, 8, 18, 10, 12, 19, 13, 12, 11, 19, 18, 14, 19, 18, 15, 14,
    ]);
    // Side walls around the XZ perimeter extruded from y=0 to y=10.
    // Perimeter segments in order (including the z=10 vertices 16/17 so edge meshes match):
    let front_loop = [0u32, 1, 2, 3, 4, 5, 17, 6, 7, 16];
    let back_loop = [8u32, 9, 10, 11, 12, 13, 19, 14, 15, 18];
    for idx in 0..front_loop.len() {
        let next = (idx + 1) % front_loop.len();
        let a = front_loop[idx];
        let b = front_loop[next];
        let c = back_loop[next];
        let d = back_loop[idx];
        // Outward normal is (b - a) x (d - a). For bottom (0->1): (+X) x (+Y) = +Z (wait: inward!).
        // Check: for bottom edge 0=(0,0,0) -> 1=(5,0,0), a->b = +X, a->d = +Y. (+X) x (+Y) = +Z (inside!).
        // We want -Z outside, so [a, c, b] and [a, d, c] gives (c-a) x (b-a) = (+Y) x (+X) = -Z!
        indices.extend_from_slice(&[a, c, b, a, d, c]);
    }
    (positions, indices)
}

/// Watertight subdivided rectangular box with at least `min_triangles` facets.
fn subdivided_box_mesh(
    nx: usize,
    ny: usize,
    width: f64,
    depth: f64,
    height: f64,
) -> (Vec<f64>, Vec<u32>) {
    let cols = nx + 1;
    let rows = ny + 1;
    let ring_perim = 2 * (nx + ny);
    let mut positions = Vec::with_capacity((2 * cols * rows + ring_perim * 2) * 3);
    let mut indices = Vec::with_capacity((4 * nx * ny + 2 * ring_perim) * 3);

    // Bottom grid (z = 0, normal -Z): index 0..cols*rows
    for j in 0..rows {
        let y = depth * (j as f64 / ny as f64);
        for i in 0..cols {
            let x = width * (i as f64 / nx as f64);
            positions.extend_from_slice(&[x, y, 0.0]);
        }
    }
    // Top grid (z = height, normal +Z): index cols*rows..2*cols*rows
    let top_base = (cols * rows) as u32;
    for j in 0..rows {
        let y = depth * (j as f64 / ny as f64);
        for i in 0..cols {
            let x = width * (i as f64 / nx as f64);
            positions.extend_from_slice(&[x, y, height]);
        }
    }
    for j in 0..ny {
        for i in 0..nx {
            let b00 = (j * cols + i) as u32;
            let b10 = b00 + 1;
            let b01 = ((j + 1) * cols + i) as u32;
            let b11 = b01 + 1;
            indices.extend_from_slice(&[b00, b01, b11, b00, b11, b10]);

            let t00 = top_base + b00;
            let t10 = top_base + b10;
            let t01 = top_base + b01;
            let t11 = top_base + b11;
            indices.extend_from_slice(&[t00, t10, t11, t00, t11, t01]);
        }
    }
    // Perimeter side walls connecting bottom and top border vertices
    let mut b_perim = Vec::with_capacity(ring_perim);
    let mut t_perim = Vec::with_capacity(ring_perim);
    for i in 0..nx {
        b_perim.push(i as u32);
        t_perim.push(top_base + i as u32);
    }
    for j in 0..ny {
        let id = (j * cols + nx) as u32;
        b_perim.push(id);
        t_perim.push(top_base + id);
    }
    for i in (1..=nx).rev() {
        let id = (ny * cols + i) as u32;
        b_perim.push(id);
        t_perim.push(top_base + id);
    }
    for j in (1..=ny).rev() {
        let id = (j * cols) as u32;
        b_perim.push(id);
        t_perim.push(top_base + id);
    }
    for k in 0..b_perim.len() {
        let next = (k + 1) % b_perim.len();
        let b0 = b_perim[k];
        let b1 = b_perim[next];
        let t0 = t_perim[k];
        let t1 = t_perim[next];
        indices.extend_from_slice(&[b0, b1, t1, b0, t1, t0]);
    }
    (positions, indices)
}

struct ObjectSpec<'a> {
    id: &'a str,
    name: &'a str,
    asset_id: &'a str,
    triangle_count: usize,
    translation_mm: [f64; 3],
    config: Json,
}

fn build_session(
    assets_list: Vec<(&str, Vec<f64>, Vec<u32>)>,
    plate_config: Json,
    objects: Vec<ObjectSpec<'_>>,
) -> ProjectSession<impl TimestampPolicy<Error = ()>> {
    let mut assets = AssetRepository::new();
    let mut source_assets = Vec::new();
    for (id, positions, indices) in assets_list {
        let (desc, bytes) = encode_mesh(id, positions, indices);
        let mut desc_bytes = Vec::new();
        serde_json::to_writer(&mut desc_bytes, &desc).unwrap();
        let desc_str = std::str::from_utf8(&desc_bytes).unwrap();
        assets.put(&parse(desc_str).unwrap(), &bytes).unwrap();
        source_assets.push(desc);
    }

    let objects_json: Vec<Json> = objects
        .into_iter()
        .enumerate()
        .map(|(idx, obj)| {
            json!({
                "id": obj.id,
                "name": obj.name,
                "filamentId": "0c792039-0d6d-4a46-93e8-2bbf4ca9af1e",
                "config": obj.config,
                "instances": [{
                    "id": format!("11111111-1111-4111-8111-{:012x}", idx + 1),
                    "printable": true,
                    "transform": {
                        "translationMm": obj.translation_mm,
                        "rotation": [0, 0, 0, 1],
                        "scale": [1, 1, 1]
                    }
                }],
                "layerRanges": [],
                "volumes": [{
                    "id": format!("22222222-2222-4222-8222-{:012x}", idx + 1),
                    "name": "Body",
                    "role": "model",
                    "config": {},
                    "transform": {
                        "translationMm": [0, 0, 0],
                        "rotation": [0, 0, 0, 1],
                        "scale": [1, 1, 1]
                    },
                    "source": {
                        "assetId": obj.asset_id,
                        "triangleCount": obj.triangle_count,
                        "topologyRevision": 0
                    },
                    "annotations": {
                        "topologyRevision": 0,
                        "color": [],
                        "support": [],
                        "seam": [],
                        "fuzzySkin": [],
                        "brim": []
                    }
                }]
            })
        })
        .collect();

    let state_json = json!({
        "schemaVersion": 1,
        "id": "324e21ba-312f-42c8-a131-6cd33a2da2a3",
        "name": "Printability Test",
        "createdAt": "2026-07-17T00:00:00.000Z",
        "updatedAt": "2026-07-17T00:00:00.000Z",
        "activePlateId": "078bfd75-9aa9-410f-816e-690593e4a91f",
        "config": {
            "layer_height": 0.2,
            "initial_layer_height": 0.2,
            "sparse_infill_density": 15
        },
        "customGcode": [],
        "extensionBlobs": [],
        "thumbnails": [],
        "sourceAssets": source_assets,
        "printer": {
            "profileId": "snapmaker-u1",
            "toolCount": 1
        },
        "filaments": {
            "physical": [{
                "id": "0c792039-0d6d-4a46-93e8-2bbf4ca9af1e",
                "name": "Head 1 PLA",
                "material": "PLA",
                "color": "#ff0000",
                "toolId": 0,
                "enabled": true,
                "config": {}
            }],
            "mixed": []
        },
        "plates": [{
            "id": "078bfd75-9aa9-410f-816e-690593e4a91f",
            "name": "Plate 1",
            "order": 0,
            "printable": true,
            "config": plate_config,
            "objects": objects_json
        }]
    });

    let state = ProjectState::from_value(parse(&state_json.to_string()).unwrap()).unwrap();
    let project = ValidatedProject::new(ProjectData::new(state).unwrap(), &mut utc()).unwrap();
    ProjectSession::new(
        project,
        SelectionStore::default(),
        assets,
        utc(),
        HistoryOptions {
            max_entries: 16,
            max_estimated_bytes: 8 * 1024 * 1024,
        },
        NONCE,
    )
    .unwrap()
}

fn audit<P: TimestampPolicy>(session: &ProjectSession<P>) -> wire::PrintabilitySummary {
    let report = session
        .audit_printability(&wire::PrintabilityAuditRequest {
            plate_id: wire::OptionalId::Absent(wire::Empty {}),
            external_slots: Vec::new(),
        })
        .unwrap();
    match report {
        wire::PrintabilityReport::Summary(summary) => summary,
        wire::PrintabilityReport::Refused(err) => {
            panic!("unexpected refusal: {:?}", utf16_string(&err.message))
        }
    }
}

#[test]
fn grounded_cube_is_ready_to_slice_with_zero_remediations() {
    let (pos, idx) = box_mesh([0.0, 0.0, 0.0], [20.0, 20.0, 20.0]);
    let session = build_session(
        vec![("import:asset:cube", pos, idx)],
        json!({}),
        vec![ObjectSpec {
            id: "60c4270b-c049-442a-8313-7564f4cad7ce",
            name: "Grounded Cube",
            asset_id: "import:asset:cube",
            triangle_count: 12,
            translation_mm: [50.0, 50.0, 0.0],
            config: json!({}),
        }],
    );

    let summary = audit(&session);
    assert_eq!(summary.object_count, 1);
    assert_eq!(summary.facet_count, 12);
    assert_eq!(summary.floating_part_count, 0);
    assert!((summary.bed_contact_area_mm2 - 400.0).abs() < 1e-3);
    assert_eq!(summary.overhang_percent, 0.0);
    assert_eq!(summary.severe_overhang_percent, 0.0);
    assert!(summary.ready_to_slice);
    assert!(summary.remediations.is_empty());
}

#[test]
fn bridge_overhang_detects_span_and_recommends_supports_until_enabled() {
    let (pos, idx) = bridge_mesh();
    let tris = idx.len() / 3;

    let unconfigured = build_session(
        vec![("import:asset:bridge", pos.clone(), idx.clone())],
        json!({}),
        vec![ObjectSpec {
            id: "60c4270b-c049-442a-8313-7564f4cad7ce",
            name: "Bridge",
            asset_id: "import:asset:bridge",
            triangle_count: tris,
            translation_mm: [20.0, 20.0, 0.0],
            config: json!({}),
        }],
    );

    let summary = audit(&unconfigured);
    assert_eq!(summary.floating_part_count, 0);
    assert!(summary.overhang_over_bed_area_mm2 >= 199.0);
    assert!(summary.severe_overhang_percent > 0.0);
    assert!(
        summary.max_bridge_span_mm >= 18.0,
        "bridge span = {}",
        summary.max_bridge_span_mm
    );
    assert!(!summary.support_enabled);
    assert!(!summary.ready_to_slice);
    assert!(summary.remediations.iter().any(|r| r.kind
        == wire::PrintabilityRemediationKind::EnableSupports
        && utf16_string(&r.setting_key) == "enable_support"
        && utf16_string(&r.recommended_value) == "1"));

    let with_supports = build_session(
        vec![("import:asset:bridge", pos, idx)],
        json!({ "enable_support": "1" }),
        vec![ObjectSpec {
            id: "60c4270b-c049-442a-8313-7564f4cad7ce",
            name: "Bridge",
            asset_id: "import:asset:bridge",
            triangle_count: tris,
            translation_mm: [20.0, 20.0, 0.0],
            config: json!({}),
        }],
    );
    let fixed = audit(&with_supports);
    assert!(fixed.support_enabled);
    assert!(
        !fixed
            .remediations
            .iter()
            .any(|r| r.kind == wire::PrintabilityRemediationKind::EnableSupports)
    );
}

#[test]
fn slender_pillar_recommends_brim_until_outer_brim_enabled() {
    let (pos, idx) = box_mesh([0.0, 0.0, 0.0], [3.0, 3.0, 40.0]);
    let unbrimmed = build_session(
        vec![("import:asset:pillar", pos.clone(), idx.clone())],
        json!({}),
        vec![ObjectSpec {
            id: "60c4270b-c049-442a-8313-7564f4cad7ce",
            name: "Slender Pillar",
            asset_id: "import:asset:pillar",
            triangle_count: 12,
            translation_mm: [40.0, 40.0, 0.0],
            config: json!({}),
        }],
    );

    let summary = audit(&unbrimmed);
    assert!((summary.tallest_object_mm - 40.0).abs() < 1e-6);
    assert!((summary.bed_contact_area_mm2 - 9.0).abs() < 1e-3);
    assert!(summary.slenderness_ratio >= 13.0);
    assert!(!summary.brim_enabled);
    assert!(!summary.ready_to_slice);
    assert!(
        summary
            .remediations
            .iter()
            .any(|r| r.kind == wire::PrintabilityRemediationKind::EnableBrim
                && utf16_string(&r.setting_key) == "brim_type"
                && utf16_string(&r.recommended_value) == "brim_ears")
    );

    let brimmed = build_session(
        vec![("import:asset:pillar", pos, idx)],
        json!({ "brim_type": "brim_ears" }),
        vec![ObjectSpec {
            id: "60c4270b-c049-442a-8313-7564f4cad7ce",
            name: "Slender Pillar",
            asset_id: "import:asset:pillar",
            triangle_count: 12,
            translation_mm: [40.0, 40.0, 0.0],
            config: json!({}),
        }],
    );
    let fixed = audit(&brimmed);
    assert!(fixed.brim_enabled);
    assert!(
        !fixed
            .remediations
            .iter()
            .any(|r| r.kind == wire::PrintabilityRemediationKind::EnableBrim)
    );
}

#[test]
fn floating_cube_is_flagged_as_not_ready_with_zero_bed_contact() {
    let (pos, idx) = box_mesh([0.0, 0.0, 0.0], [15.0, 15.0, 15.0]);
    let session = build_session(
        vec![("import:asset:floater", pos, idx)],
        json!({}),
        vec![ObjectSpec {
            id: "60c4270b-c049-442a-8313-7564f4cad7ce",
            name: "Floating Cube",
            asset_id: "import:asset:floater",
            triangle_count: 12,
            translation_mm: [30.0, 30.0, 10.0],
            config: json!({}),
        }],
    );

    let summary = audit(&session);
    assert_eq!(summary.floating_part_count, 1);
    assert_eq!(summary.bed_contact_area_mm2, 0.0);
    assert!(!summary.ready_to_slice);
}

#[test]
fn thin_wall_recommends_finer_layer_height() {
    let (pos, idx) = box_mesh([0.0, 0.0, 0.0], [0.5, 20.0, 15.0]);
    let session = build_session(
        vec![("import:asset:thin", pos, idx)],
        json!({ "layer_height": 0.2 }),
        vec![ObjectSpec {
            id: "60c4270b-c049-442a-8313-7564f4cad7ce",
            name: "Thin Wall",
            asset_id: "import:asset:thin",
            triangle_count: 12,
            translation_mm: [30.0, 30.0, 0.0],
            config: json!({}),
        }],
    );

    let summary = audit(&session);
    assert!(summary.thin_feature_count > 0);
    assert!(summary.min_feature_thickness_mm <= 0.6);
    assert!(summary.remediations.iter().any(|r| r.kind
        == wire::PrintabilityRemediationKind::ReduceLayerHeight
        && utf16_string(&r.setting_key) == "layer_height"
        && utf16_string(&r.recommended_value) == "0.16"));
}

#[test]
fn quarter_million_facets_complete_under_100ms_in_release() {
    let (pos, idx) = subdivided_box_mesh(250, 250, 80.0, 80.0, 20.0);
    let tris = idx.len() / 3;
    assert!(tris >= 250_000, "expected >= 250k tris, got {tris}");

    let session = build_session(
        vec![("import:asset:dense_box", pos, idx)],
        json!({}),
        vec![ObjectSpec {
            id: "60c4270b-c049-442a-8313-7564f4cad7ce",
            name: "Dense Box",
            asset_id: "import:asset:dense_box",
            triangle_count: tris,
            translation_mm: [20.0, 20.0, 0.0],
            config: json!({}),
        }],
    );

    let started = Instant::now();
    let summary = audit(&session);
    let elapsed = started.elapsed();

    assert_eq!(summary.facet_count, tris as u64);
    assert_eq!(summary.floating_part_count, 0);
    assert!(summary.ready_to_slice);
    let budget_s = if cfg!(debug_assertions) { 1.5 } else { 0.1 };
    assert!(
        elapsed.as_secs_f64() < budget_s,
        "250k-facet audit took {:?} (budget {:.0} ms; < 100 ms in --release)",
        elapsed,
        budget_s * 1000.0
    );
}

#[test]
fn risk_overlay_emits_1to1_bitmasks_including_degenerate_facets_and_per_instance_hashes() {
    use orcaxr_project::printability::{
        RISK_FLOATING, RISK_LONG_BRIDGE, RISK_NONE, RISK_OVERHANG, RISK_SEVERE_OVERHANG,
    };

    let (mut pos, mut idx) = bridge_mesh();
    // Append a degenerate zero-area facet to prove strict 1:1 mask indexing.
    let v_deg = (pos.len() / 3) as u32;
    pos.extend_from_slice(&[1.0, 1.0, 1.0]);
    idx.extend_from_slice(&[v_deg, v_deg, v_deg]);
    let tris = idx.len() / 3;

    let mut assets = AssetRepository::new();
    let (desc_json, payload) = encode_mesh("import:asset:bridge_deg", pos, idx);
    assets
        .put(&parse(&desc_json.to_string()).unwrap(), &payload)
        .unwrap();

    let state_json = json!({
        "schemaVersion": 1,
        "id": "324e21ba-312f-42c8-a131-6cd33a2da2a3",
        "name": "Overlay Test",
        "createdAt": "2026-07-17T00:00:00.000Z",
        "updatedAt": "2026-07-17T00:00:00.000Z",
        "activePlateId": "078bfd75-9aa9-410f-816e-690593e4a91f",
        "config": { "layer_height": 0.2 },
        "customGcode": [],
        "extensionBlobs": [],
        "thumbnails": [],
        "sourceAssets": [desc_json],
        "printer": { "profileId": "snapmaker-u1", "toolCount": 1 },
        "filaments": {
            "physical": [{
                "id": "0c792039-0d6d-4a46-93e8-2bbf4ca9af1e",
                "name": "Head 1 PLA",
                "material": "PLA",
                "color": "#ff0000",
                "toolId": 0,
                "enabled": true,
                "config": {}
            }],
            "mixed": []
        },
        "plates": [{
            "id": "078bfd75-9aa9-410f-816e-690593e4a91f",
            "name": "Plate 1",
            "order": 0,
            "printable": true,
            "config": {},
            "objects": [{
                "id": "60c4270b-c049-442a-8313-7564f4cad7ce",
                "name": "Shared Bridge",
                "config": {},
                "instances": [
                    {
                        "id": "11111111-1111-4111-8111-000000000001",
                        "printable": true,
                        "transform": {
                            "translationMm": [20, 20, 0],
                            "rotation": [0, 0, 0, 1],
                            "scale": [1, 1, 1]
                        }
                    },
                    {
                        "id": "11111111-1111-4111-8111-000000000002",
                        "printable": true,
                        "transform": {
                            "translationMm": [80, 20, 10],
                            "rotation": [0, 0, 0, 1],
                            "scale": [1, 1, 1]
                        }
                    }
                ],
                "layerRanges": [],
                "volumes": [{
                    "id": "22222222-2222-4222-8222-000000000001",
                    "name": "Body",
                    "role": "model",
                    "config": {},
                    "transform": {
                        "translationMm": [0, 0, 0],
                        "rotation": [0, 0, 0, 1],
                        "scale": [1, 1, 1]
                    },
                    "source": {
                        "assetId": "import:asset:bridge_deg",
                        "triangleCount": tris,
                        "topologyRevision": 0
                    },
                    "annotations": {
                        "topologyRevision": 0,
                        "color": [],
                        "support": [],
                        "seam": [],
                        "fuzzySkin": [],
                        "brim": []
                    }
                }]
            }]
        }]
    });
    let state = ProjectState::from_value(parse(&state_json.to_string()).unwrap()).unwrap();
    let project = ValidatedProject::new(ProjectData::new(state).unwrap(), &mut utc()).unwrap();
    let session = ProjectSession::new(
        project,
        SelectionStore::default(),
        assets,
        utc(),
        HistoryOptions {
            max_entries: 16,
            max_estimated_bytes: 8 * 1024 * 1024,
        },
        NONCE,
    )
    .unwrap();

    let (reply, bytes) = session
        .audit_printability_overlay(&wire::PrintabilityRiskOverlayRequest {
            plate_id: wire::OptionalId::Absent(wire::Empty {}),
        })
        .unwrap();
    let wire::PrintabilityRiskOverlayReply::Ready(summary) = reply else {
        panic!("expected Ready risk overlay");
    };
    assert_eq!(summary.entries.len(), 2);
    assert_eq!(summary.total_facets as usize, tris * 2);
    assert_eq!(bytes.len(), tris * 2);

    let e0 = &summary.entries[0];
    let e1 = &summary.entries[1];
    assert_eq!(e0.facet_count as usize, tris);
    assert_eq!(e1.facet_count as usize, tris);
    assert_ne!(
        e0.mask_hash, e1.mask_hash,
        "distinct instances must have distinct mask hashes"
    );

    let m0 = &bytes[e0.mask_offset as usize..(e0.mask_offset + e0.mask_length) as usize];
    let m1 = &bytes[e1.mask_offset as usize..(e1.mask_offset + e1.mask_length) as usize];
    assert_eq!(m0[tris - 1], RISK_NONE, "degenerate facet must map to 0x00");
    assert_eq!(m1[tris - 1], RISK_NONE, "degenerate facet must map to 0x00");
    assert!(
        m0.iter()
            .any(|&b| (b & RISK_OVERHANG) != 0 && (b & RISK_SEVERE_OVERHANG) != 0)
    );
    assert!(m0.iter().any(|&b| (b & RISK_LONG_BRIDGE) != 0));
    assert!(m0.iter().all(|&b| (b & RISK_FLOATING) == 0));
    assert!(m1[..tris - 1].iter().all(|&b| (b & RISK_FLOATING) != 0));
}

#[test]
fn suggest_best_orientations_ranks_overhanging_t_shape_and_flags_layer_ranges() {
    // T-shaped mesh standing on a narrow 4x4 stem with a wide 30x30 top cap at Z=16..20.
    // Flipping it upside down eliminates the overhang and drastically increases bed contact.
    let (mut pos, mut idx) = box_mesh([13.0, 13.0, 0.0], [17.0, 17.0, 16.0]);
    let (p2, i2) = box_mesh([0.0, 0.0, 16.0], [30.0, 30.0, 20.0]);
    let base = (pos.len() / 3) as u32;
    pos.extend(p2);
    idx.extend(i2.into_iter().map(|v| v + base));
    let tris = idx.len() / 3;

    let mut assets = AssetRepository::new();
    let (desc_json, payload) = encode_mesh("import:asset:tshape", pos, idx);
    assets
        .put(&parse(&desc_json.to_string()).unwrap(), &payload)
        .unwrap();

    let state_json = json!({
        "schemaVersion": 1,
        "id": "324e21ba-312f-42c8-a131-6cd33a2da2a3",
        "name": "Orient Test",
        "createdAt": "2026-07-17T00:00:00.000Z",
        "updatedAt": "2026-07-17T00:00:00.000Z",
        "activePlateId": "078bfd75-9aa9-410f-816e-690593e4a91f",
        "config": { "layer_height": 0.2 },
        "customGcode": [],
        "extensionBlobs": [],
        "thumbnails": [],
        "sourceAssets": [desc_json],
        "printer": { "profileId": "snapmaker-u1", "toolCount": 1 },
        "filaments": {
            "physical": [{
                "id": "0c792039-0d6d-4a46-93e8-2bbf4ca9af1e",
                "name": "Head 1 PLA",
                "material": "PLA",
                "color": "#ff0000",
                "toolId": 0,
                "enabled": true,
                "config": {}
            }],
            "mixed": []
        },
        "plates": [{
            "id": "078bfd75-9aa9-410f-816e-690593e4a91f",
            "name": "Plate 1",
            "order": 0,
            "printable": true,
            "config": {},
            "objects": [{
                "id": "60c4270b-c049-442a-8313-7564f4cad7ce",
                "name": "T Shape",
                "config": {},
                "instances": [{
                    "id": "11111111-1111-4111-8111-000000000001",
                    "printable": true,
                    "transform": {
                        "translationMm": [40, 40, 0],
                        "rotation": [0, 0, 0, 1],
                        "scale": [1, 1, 1]
                    }
                }],
                "layerRanges": [{
                    "id": "33333333-3333-4333-8333-000000000001",
                    "minZMm": 0.0,
                    "maxZMm": 5.0,
                    "config": { "layer_height": "0.12" }
                }],
                "volumes": [{
                    "id": "22222222-2222-4222-8222-000000000001",
                    "name": "Body",
                    "role": "model",
                    "config": {},
                    "transform": {
                        "translationMm": [0, 0, 0],
                        "rotation": [0, 0, 0, 1],
                        "scale": [1, 1, 1]
                    },
                    "source": {
                        "assetId": "import:asset:tshape",
                        "triangleCount": tris,
                        "topologyRevision": 0
                    },
                    "annotations": {
                        "topologyRevision": 0,
                        "color": [],
                        "support": [],
                        "seam": [],
                        "fuzzySkin": [],
                        "brim": []
                    }
                }]
            }]
        }]
    });
    let state = ProjectState::from_value(parse(&state_json.to_string()).unwrap()).unwrap();
    let project = ValidatedProject::new(ProjectData::new(state).unwrap(), &mut utc()).unwrap();
    let session = ProjectSession::new(
        project,
        SelectionStore::default(),
        assets,
        utc(),
        HistoryOptions {
            max_entries: 16,
            max_estimated_bytes: 8 * 1024 * 1024,
        },
        NONCE,
    )
    .unwrap();

    let reply = session
        .suggest_best_orientations(&wire::BestOrientationRequest {
            instance_id: "11111111-1111-4111-8111-000000000001"
                .encode_utf16()
                .collect(),
            plate_id: wire::OptionalId::Absent(wire::Empty {}),
        })
        .unwrap();
    let wire::BestOrientationReply::Ready(summary) = reply else {
        panic!("expected Ready orientation candidates");
    };
    assert!(summary.has_layer_range_warning);
    assert!(matches!(
        summary.warning_message,
        wire::OptionalText::Value(_)
    ));
    assert!(!summary.candidates.is_empty() && summary.candidates.len() <= 3);
    let best = &summary.candidates[0];
    assert_eq!(best.rank, 1);
    assert!(
        best.support_reduction_percent >= 80.0,
        "got {}",
        best.support_reduction_percent
    );
    assert!(
        best.bed_contact_gain_mm2 >= 700.0,
        "got {}",
        best.bed_contact_gain_mm2
    );
    assert!(!best.already_optimal);

    // Zero-denominator cube check: already optimal with 0% support reduction.
    let (cpos, cidx) = box_mesh([0.0, 0.0, 0.0], [20.0, 20.0, 20.0]);
    let cube_session = build_session(
        vec![("import:asset:cube", cpos, cidx)],
        json!({}),
        vec![ObjectSpec {
            id: "60c4270b-c049-442a-8313-7564f4cad7ce",
            name: "Cube",
            asset_id: "import:asset:cube",
            triangle_count: 12,
            translation_mm: [50.0, 50.0, 0.0],
            config: json!({}),
        }],
    );
    let cube_reply = cube_session
        .suggest_best_orientations(&wire::BestOrientationRequest {
            instance_id: "11111111-1111-4111-8111-000000000001"
                .encode_utf16()
                .collect(),
            plate_id: wire::OptionalId::Absent(wire::Empty {}),
        })
        .unwrap();
    let wire::BestOrientationReply::Ready(cube_summary) = cube_reply else {
        panic!("expected Ready cube orientation");
    };
    assert!(!cube_summary.has_layer_range_warning);
    assert_eq!(cube_summary.candidates[0].support_reduction_percent, 0.0);
    assert!(cube_summary.candidates[0].already_optimal);
}

#[test]
fn u1_multimaterial_recommends_object_scoped_petg_interface_and_rejects_thermal_mismatch() {
    let (pos, idx) = bridge_mesh();
    let tris = idx.len() / 3;

    let run_with_filaments = |filaments_json: serde_json::Value| -> wire::PrintabilitySummary {
        let mut assets = AssetRepository::new();
        let (desc_json, payload) = encode_mesh("import:asset:bridge", pos.clone(), idx.clone());
        assets
            .put(&parse(&desc_json.to_string()).unwrap(), &payload)
            .unwrap();

        let state_json = json!({
            "schemaVersion": 1,
            "id": "324e21ba-312f-42c8-a131-6cd33a2da2a3",
            "name": "U1 Multi-Material Test",
            "createdAt": "2026-07-17T00:00:00.000Z",
            "updatedAt": "2026-07-17T00:00:00.000Z",
            "activePlateId": "078bfd75-9aa9-410f-816e-690593e4a91f",
            "config": {
                "layer_height": 0.2,
                "nozzle_diameter": ["0.4", "0.4", "0.4", "0.4"],
                "single_extruder_multi_material": "0"
            },
            "customGcode": [],
            "extensionBlobs": [],
            "thumbnails": [],
            "sourceAssets": [desc_json],
            "printer": { "profileId": "snapmaker-u1", "toolCount": 4 },
            "filaments": { "physical": filaments_json, "mixed": [] },
            "plates": [{
                "id": "078bfd75-9aa9-410f-816e-690593e4a91f",
                "name": "Plate 1",
                "order": 0,
                "printable": true,
                "config": {},
                "objects": [{
                    "id": "60c4270b-c049-442a-8313-7564f4cad7ce",
                    "name": "Bridge Part",
                    "filamentId": "0c792039-0d6d-4a46-93e8-2bbf4ca9af1e",
                    "config": {},
                    "instances": [{
                        "id": "11111111-1111-4111-8111-000000000001",
                        "printable": true,
                        "transform": {
                            "translationMm": [20, 20, 0],
                            "rotation": [0, 0, 0, 1],
                            "scale": [1, 1, 1]
                        }
                    }],
                    "layerRanges": [],
                    "volumes": [{
                        "id": "22222222-2222-4222-8222-000000000001",
                        "name": "Body",
                        "role": "model",
                        "config": {},
                        "transform": {
                            "translationMm": [0, 0, 0],
                            "rotation": [0, 0, 0, 1],
                            "scale": [1, 1, 1]
                        },
                        "source": {
                            "assetId": "import:asset:bridge",
                            "triangleCount": tris,
                            "topologyRevision": 0
                        },
                        "annotations": {
                            "topologyRevision": 0,
                            "color": [],
                            "support": [],
                            "seam": [],
                            "fuzzySkin": [],
                            "brim": []
                        }
                    }]
                }]
            }]
        });
        let state = ProjectState::from_value(parse(&state_json.to_string()).unwrap()).unwrap();
        let project = ValidatedProject::new(ProjectData::new(state).unwrap(), &mut utc()).unwrap();
        let session = ProjectSession::new(
            project,
            SelectionStore::default(),
            assets,
            utc(),
            HistoryOptions {
                max_entries: 16,
                max_estimated_bytes: 8 * 1024 * 1024,
            },
            NONCE,
        )
        .unwrap();
        audit(&session)
    };

    // Compatible pair: Head 1 PLA+ and Head 2 PETG-CF.
    let compatible = run_with_filaments(json!([
        {
            "id": "0c792039-0d6d-4a46-93e8-2bbf4ca9af1e",
            "name": "Head 1 PLA+",
            "material": "PLA+",
            "color": "#ff0000",
            "toolId": 0,
            "enabled": true,
            "config": { "textured_plate_temp": "60" }
        },
        {
            "id": "1c792039-0d6d-4a46-93e8-2bbf4ca9af1e",
            "name": "Head 2 PETG-CF",
            "material": "PETG-CF",
            "color": "#00ff00",
            "toolId": 1,
            "enabled": true,
            "config": { "textured_plate_temp": "70" }
        }
    ]));
    let iface = compatible
        .remediations
        .iter()
        .find(|r| r.kind == wire::PrintabilityRemediationKind::ConfigureSupportInterface)
        .expect("expected ConfigureSupportInterface remediation for PLA+ + PETG-CF");
    assert!(iface.requires_wipe_tower);
    assert_eq!(iface.extruder_slot, wire::OptionalCounter::Value(2));
    assert_eq!(
        iface.target_object_id,
        wire::OptionalId::Value(
            "60c4270b-c049-442a-8313-7564f4cad7ce"
                .encode_utf16()
                .collect()
        )
    );
    // Printability Audit delegates support-interface planning to `supports::interface`
    // via `target_object_id` and 1-based `extruder_slot` with `overrides = []`.
    assert!(
        iface.overrides.is_empty(),
        "delegated ConfigureSupportInterface must carry empty overrides"
    );

    // Incompatible pair: Head 1 PLA and Head 2 ABS (rejected).
    let incompatible = run_with_filaments(json!([
        {
            "id": "0c792039-0d6d-4a46-93e8-2bbf4ca9af1e",
            "name": "Head 1 PLA",
            "material": "PLA",
            "color": "#ff0000",
            "toolId": 0,
            "enabled": true,
            "config": { "textured_plate_temp": "55" }
        },
        {
            "id": "1c792039-0d6d-4a46-93e8-2bbf4ca9af1e",
            "name": "Head 2 ABS",
            "material": "ABS",
            "color": "#0000ff",
            "toolId": 1,
            "enabled": true,
            "config": { "textured_plate_temp": "105" }
        }
    ]));
    assert!(
        incompatible
            .remediations
            .iter()
            .all(|r| r.kind != wire::PrintabilityRemediationKind::ConfigureSupportInterface),
        "PLA + ABS must not recommend support interface"
    );
}

#[test]
fn thin_wall_threshold_scales_with_nozzle_and_line_width() {
    // 1.2 mm wall passes with a 0.4 mm nozzle (threshold 0.84 mm) but triggers with a 0.8 mm nozzle
    // (105% line width = 0.84 mm -> threshold 1.68 mm).
    let (pos, idx) = box_mesh([0.0, 0.0, 0.0], [1.2, 20.0, 15.0]);

    let session_04 = build_session(
        vec![("import:asset:wall12", pos.clone(), idx.clone())],
        json!({ "nozzle_diameter": ["0.4"], "line_width": "105%" }),
        vec![ObjectSpec {
            id: "60c4270b-c049-442a-8313-7564f4cad7cf",
            name: "1.2mm Wall",
            asset_id: "import:asset:wall12",
            triangle_count: 12,
            translation_mm: [30.0, 30.0, 0.0],
            config: json!({}),
        }],
    );
    let summary_04 = audit(&session_04);
    assert_eq!(summary_04.thin_feature_count, 0);

    let session_08 = build_session(
        vec![("import:asset:wall12", pos, idx)],
        json!({ "nozzle_diameter": ["0.8"], "line_width": "0" }),
        vec![ObjectSpec {
            id: "60c4270b-c049-442a-8313-7564f4cad7d0",
            name: "1.2mm Wall 0.8",
            asset_id: "import:asset:wall12",
            triangle_count: 12,
            translation_mm: [30.0, 30.0, 0.0],
            config: json!({}),
        }],
    );
    let summary_08 = audit(&session_08);
    assert!(summary_08.thin_feature_count > 0);
    assert!(summary_08.min_feature_thickness_mm <= 1.25);
}

#[test]
fn audit_candidate_meshes_reports_node_thin_wall_and_bed_overflow() {
    let (pos, idx) = box_mesh([10.0, 10.0, 0.0], [10.6, 30.0, 15.0]);
    let session = build_session(
        vec![],
        json!({
            "nozzle_diameter": ["0.4"],
            "line_width": "0.42",
            "printable_area": ["0x0", "200x0", "200x200", "0x200"],
            "printable_height": "200"
        }),
        vec![],
    );
    let snapshot = session.snapshot();
    let state = snapshot.state();
    let pos_f32: Vec<f32> = pos.iter().map(|&v| v as f32).collect();
    let node_ids = vec![7u32; idx.len() / 3];
    let report = orcaxr_project::printability::audit_candidate_meshes(
        state,
        None,
        &[orcaxr_project::printability::CandidateMeshBody {
            body_tag: "label_rim",
            positions: &pos_f32,
            indices: &idx,
            face_node_ids: Some(&node_ids),
        }],
        None,
    )
    .expect("candidate audit should succeed");

    assert!((report.thin_wall_threshold_mm - 0.84).abs() < 1e-6);
    assert!(report.fits_build_volume);
    assert!(report.thin_feature_count > 0);
    assert!(report.min_feature_thickness_mm < 0.7);
    assert!(
        report
            .node_defects
            .iter()
            .any(|d| d.node_id == 7 && d.kind == "thin_wall" && d.body_tag == "label_rim")
    );

    // Oversized candidate exceeding 200x200 bed
    let (big_pos, big_idx) = box_mesh([0.0, 0.0, 0.0], [260.0, 50.0, 10.0]);
    let big_pos_f32: Vec<f32> = big_pos.iter().map(|&v| v as f32).collect();
    let big_report = orcaxr_project::printability::audit_candidate_meshes(
        state,
        None,
        &[orcaxr_project::printability::CandidateMeshBody {
            body_tag: "bracket",
            positions: &big_pos_f32,
            indices: &big_idx,
            face_node_ids: None,
        }],
        None,
    )
    .expect("oversized candidate audit should succeed");
    assert!(!big_report.fits_build_volume);
    assert!(big_report.warnings.iter().any(|w| w.contains("exceed")));
}

#[test]
fn wave_overhangs_suppresses_support_remediations_for_pla_but_keeps_them_for_petg() {
    let (pos, idx) = bridge_mesh();
    let tris = idx.len() / 3;

    let build_u1 = |wave_on: bool, model_material: &str| {
        let mut assets = AssetRepository::new();
        let (desc_json, payload) =
            encode_mesh("import:asset:wave_bridge", pos.clone(), idx.clone());
        assets
            .put(&parse(&desc_json.to_string()).unwrap(), &payload)
            .unwrap();
        let state_json = json!({
            "schemaVersion": 1,
            "id": "324e21ba-312f-42c8-a131-6cd33a2da2a3",
            "name": "Wave Printability Test",
            "createdAt": "2026-07-17T00:00:00.000Z",
            "updatedAt": "2026-07-17T00:00:00.000Z",
            "activePlateId": "078bfd75-9aa9-410f-816e-690593e4a91f",
            "config": {
                "layer_height": 0.16,
                "nozzle_diameter": ["0.4", "0.4"],
                "single_extruder_multi_material": "0",
                "enable_support": "0",
                "wave_overhangs": if wave_on { "1" } else { "0" }
            },
            "customGcode": [],
            "extensionBlobs": [],
            "thumbnails": [],
            "sourceAssets": [desc_json],
            "printer": { "profileId": "snapmaker-u1", "toolCount": 2 },
            "filaments": {
                "physical": [
                    {
                        "id": "0c792039-0d6d-4a46-93e8-2bbf4ca9af1e",
                        "name": format!("Head 1 {model_material}"),
                        "material": model_material,
                        "color": "#ff0000",
                        "toolId": 0,
                        "enabled": true,
                        "config": {}
                    },
                    {
                        "id": "1c792039-0d6d-4a46-93e8-2bbf4ca9af1e",
                        "name": if model_material == "PLA" { "Head 2 PETG" } else { "Head 2 PLA" },
                        "material": if model_material == "PLA" { "PETG" } else { "PLA" },
                        "color": "#00ff00",
                        "toolId": 1,
                        "enabled": true,
                        "config": {}
                    }
                ],
                "mixed": []
            },
            "plates": [{
                "id": "078bfd75-9aa9-410f-816e-690593e4a91f",
                "name": "Plate 1",
                "order": 0,
                "printable": true,
                "config": {},
                "objects": [{
                    "id": "60c4270b-c049-442a-8313-7564f4cad7ce",
                    "name": "Bridge",
                    "filamentId": "0c792039-0d6d-4a46-93e8-2bbf4ca9af1e",
                    "config": {},
                    "instances": [{
                        "id": "11111111-1111-4111-8111-000000000001",
                        "printable": true,
                        "transform": {
                            "translationMm": [30, 30, 0],
                            "rotation": [0, 0, 0, 1],
                            "scale": [1, 1, 1]
                        }
                    }],
                    "layerRanges": [],
                    "volumes": [{
                        "id": "22222222-2222-4222-8222-000000000001",
                        "name": "Body",
                        "role": "model",
                        "config": {},
                        "transform": {
                            "translationMm": [0, 0, 0],
                            "rotation": [0, 0, 0, 1],
                            "scale": [1, 1, 1]
                        },
                        "source": {
                            "assetId": "import:asset:wave_bridge",
                            "triangleCount": tris,
                            "topologyRevision": 0
                        },
                        "annotations": {
                            "topologyRevision": 0,
                            "color": [],
                            "support": [],
                            "seam": [],
                            "fuzzySkin": [],
                            "brim": []
                        }
                    }]
                }]
            }]
        });
        let state = ProjectState::from_value(parse(&state_json.to_string()).unwrap()).unwrap();
        let project = ValidatedProject::new(ProjectData::new(state).unwrap(), &mut utc()).unwrap();
        ProjectSession::new(
            project,
            SelectionStore::default(),
            assets,
            utc(),
            HistoryOptions {
                max_entries: 16,
                max_estimated_bytes: 8 * 1024 * 1024,
            },
            NONCE,
        )
        .unwrap()
    };

    // Wave OFF + PLA -> emits EnableSupports & ConfigureSupportInterface
    let off_pla = audit(&build_u1(false, "PLA"));
    assert!(
        off_pla
            .remediations
            .iter()
            .any(|r| r.kind == wire::PrintabilityRemediationKind::EnableSupports)
    );
    assert!(
        off_pla
            .remediations
            .iter()
            .any(|r| r.kind == wire::PrintabilityRemediationKind::ConfigureSupportInterface)
    );

    // Wave ON + PLA -> suppresses both support remediations so ready_to_slice is true
    let on_pla = audit(&build_u1(true, "PLA"));
    assert!(
        !on_pla
            .remediations
            .iter()
            .any(|r| r.kind == wire::PrintabilityRemediationKind::EnableSupports)
    );
    assert!(
        !on_pla
            .remediations
            .iter()
            .any(|r| r.kind == wire::PrintabilityRemediationKind::ConfigureSupportInterface)
    );
    assert!(on_pla.ready_to_slice);

    // Wave ON + PETG -> keeps support remediations for non-PLA
    let on_petg = audit(&build_u1(true, "PETG"));
    assert!(
        on_petg
            .remediations
            .iter()
            .any(|r| r.kind == wire::PrintabilityRemediationKind::EnableSupports)
    );
    assert!(
        on_petg
            .remediations
            .iter()
            .any(|r| r.kind == wire::PrintabilityRemediationKind::ConfigureSupportInterface)
    );
}

#[test]
fn support_interface_conflict_sets_ready_to_slice_false() {
    let (pos, idx) = box_mesh([0.0, 0.0, 0.0], [20.0, 20.0, 20.0]);
    let session = build_session(
        vec![("import:asset:cube", pos, idx)],
        json!({
            "nozzle_diameter": ["0.4", "0.4", "0.4", "0.4"],
            "single_extruder_multi_material": "0",
            "enable_support": "1",
            "support_interface_filament": "1",
            "support_top_z_distance": "0",
            "support_bottom_z_distance": "0",
            "support_interface_top_layers": "2"
        }),
        vec![ObjectSpec {
            id: "60c4270b-c049-442a-8313-7564f4cad7ce",
            name: "PLA Cube",
            asset_id: "import:asset:cube",
            triangle_count: 12,
            translation_mm: [50.0, 50.0, 0.0],
            config: json!({}),
        }],
    );
    let summary = audit(&session);
    assert!(
        !summary.ready_to_slice,
        "SamePolymerZeroGap conflict must mark ready_to_slice = false"
    );
    assert!(
        summary
            .remediations
            .iter()
            .any(|r| r.kind == wire::PrintabilityRemediationKind::ConfigureSupportInterface),
        "expected ConfigureSupportInterface conflict remediation"
    );
}
