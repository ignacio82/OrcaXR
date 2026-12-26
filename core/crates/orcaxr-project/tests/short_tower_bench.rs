//! Release performance benchmark for `orcaxr_project::placement::short_tower`
//! heightfield planning over a 2M-facet synthetic mesh.
//! Run with:
//! `cargo test --release --manifest-path core/Cargo.toml -p orcaxr-project --test short_tower_bench -- --ignored --nocapture`

use orcaxr_contracts::{canonical::parse, project_intent_types as wire};
use orcaxr_project::assets::AssetRepository;
use orcaxr_project::model::{Decode, ProjectState};
use orcaxr_project::placement::short_tower::short_prime_tower_wire;
use serde_json::json;
use std::time::Instant;

fn u16s(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

fn build_synthetic_mesh_bytes(triangles: usize) -> (Vec<u8>, usize, usize) {
    let side = ((triangles / 2) as f64).sqrt().ceil() as u32 + 1;
    let v_count = (side * side) as usize;
    let mut positions = Vec::with_capacity(v_count * 3);
    for iy in 0..side {
        for ix in 0..side {
            let x = 150.0f32 + (ix as f32) * (50.0 / side as f32);
            let y = 150.0f32 + (iy as f32) * (50.0 / side as f32);
            positions.push(x);
            positions.push(y);
            positions.push(40.0f32);
        }
    }
    let mut indices = Vec::with_capacity(triangles * 3);
    'outer: for iy in 0..(side - 1) {
        for ix in 0..(side - 1) {
            let i0 = iy * side + ix;
            let i1 = i0 + 1;
            let i2 = i0 + side;
            let i3 = i2 + 1;
            indices.extend_from_slice(&[i0, i1, i2]);
            if indices.len() / 3 >= triangles {
                break 'outer;
            }
            indices.extend_from_slice(&[i1, i3, i2]);
            if indices.len() / 3 >= triangles {
                break 'outer;
            }
        }
    }
    let mut out = Vec::with_capacity(positions.len() * 4 + indices.len() * 4);
    for p in positions {
        out.extend_from_slice(&p.to_le_bytes());
    }
    for idx in indices {
        out.extend_from_slice(&idx.to_le_bytes());
    }
    (out, v_count, triangles * 3)
}

fn fnv1a64_digest(bytes: &[u8]) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("fnv1a64:{hash:016x}")
}

#[test]
#[ignore]
fn bench_2m_facet_heightfield_planning() {
    let (bytes, v_count, idx_count) = build_synthetic_mesh_bytes(2_000_000);
    let digest = fnv1a64_digest(&bytes);
    let pos_bytes = v_count * 12;
    let idx_bytes = idx_count * 4;
    let mut assets = AssetRepository::new();
    let desc = json!({
        "id": "import:asset:bench-2m",
        "kind": "mesh",
        "mediaType": "application/vnd.orcaxr.indexed-mesh",
        "byteLength": bytes.len(),
        "digest": digest,
        "mesh": {
            "positions": {
                "byteOffset": 0,
                "byteLength": pos_bytes,
                "componentCount": 3,
                "componentType": "float32",
                "count": v_count
            },
            "indices": {
                "byteOffset": pos_bytes,
                "byteLength": idx_bytes,
                "componentCount": 1,
                "componentType": "uint32",
                "count": idx_count
            },
            "triangleCount": idx_count / 3
        }
    });
    assets
        .put(&parse(&desc.to_string()).unwrap(), &bytes)
        .unwrap();

    let state_json = json!({
        "schemaVersion": 1,
        "id": "import:project:bench",
        "name": "Bench",
        "units": "mm",
        "createdAt": "2026-01-01T00:00:00.000Z",
        "updatedAt": "2026-01-01T00:00:00.000Z",
        "activePlateId": "import:plate:1",
        "printer": {
            "profileId": "Snapmaker U1 0.4 nozzle",
            "name": "Snapmaker U1",
            "toolCount": 4
        },
        "filaments": {
            "physical": [
                { "id": "import:filament:1", "toolId": 0, "name": "PLA", "material": "PLA", "color": "#ffffff", "enabled": true, "config": {} },
                { "id": "import:filament:2", "toolId": 1, "name": "PETG", "material": "PETG", "color": "#000000", "enabled": true, "config": {} }
            ],
            "mixed": []
        },
        "config": {
            "printable_area": ["0.5x1", "270.5x1", "270.5x271", "0.5x271"],
            "printable_height": 270,
            "gcode_flavor": "klipper",
            "use_relative_e_distances": true
        },
        "plates": [
            {
                "id": "import:plate:1",
                "name": "Plate 1",
                "order": 0,
                "printable": true,
                "config": {},
                "wipeTower": { "enabled": true, "positionMm": [10, 10], "rotationDeg": 0, "noSparseLayers": false },
                "objects": [
                    {
                        "id": "import:object:1",
                        "name": "TallPart",
                        "filamentId": "import:filament:1",
                        "config": {},
                        "volumes": [
                            {
                                "id": "import:volume:1",
                                "name": "Body",
                                "role": "model",
                                "source": { "assetId": "import:asset:bench-2m", "topologyRevision": 0, "triangleCount": idx_count / 3 },
                                "annotations": { "brim": [], "color": [], "fuzzySkin": [], "seam": [], "support": [], "topologyRevision": 0 },
                                "transform": { "translationMm": [0, 0, 0], "rotation": [0, 0, 0, 1], "scale": [1, 1, 1] },
                                "filamentId": "import:filament:2",
                                "config": {}
                            }
                        ],
                        "instances": [
                            { "id": "import:instance:1", "printable": true, "transform": { "translationMm": [0, 0, 0], "rotation": [0, 0, 0, 1], "scale": [1, 1, 1] } }
                        ],
                        "layerRanges": []
                    }
                ]
            }
        ],
        "customGcode": [],
        "sourceAssets": [desc],
        "thumbnails": [],
        "extensionBlobs": []
    });
    let state = ProjectState::from_value(parse(&state_json.to_string()).unwrap()).unwrap();
    let req = wire::ShortPrimeTowerRequest::Evaluate(wire::ShortPrimeTowerEvaluateRequest {
        plate_id: u16s("import:plate:1"),
        excluded_corners: vec![],
    });
    let start = Instant::now();
    let reply = short_prime_tower_wire(&state, &assets, &req);
    let elapsed = start.elapsed();
    println!(
        "2M-facet short_prime_tower_wire evaluate elapsed={:.2} ms",
        elapsed.as_secs_f64() * 1000.0
    );
    assert!(matches!(reply, wire::ShortPrimeTowerReply::Evaluation(_)));
}
