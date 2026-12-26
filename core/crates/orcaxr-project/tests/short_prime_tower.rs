//! Comprehensive safety matrix tests for Clearance-Checked "Short Prime Tower (No Sparse Layers)".

use orcaxr_contracts::{canonical::parse, project_intent_types as wire};
use orcaxr_project::assets::AssetRepository;
use orcaxr_project::model::{Decode, ProjectData, ProjectState};
use orcaxr_project::placement::short_tower::short_prime_tower_wire;
use orcaxr_project::slicing::preflight::{self, Constraints, Limits};
use orcaxr_project::validation::{TimestampPolicy, V8Timestamps, timestamp};
use serde_json::{Value, json};

fn u16s(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

fn box_mesh_bytes(x0: f32, y0: f32, z0: f32, x1: f32, y1: f32, z1: f32) -> Vec<u8> {
    let verts: [[f32; 3]; 8] = [
        [x0, y0, z0],
        [x1, y0, z0],
        [x1, y1, z0],
        [x0, y1, z0],
        [x0, y0, z1],
        [x1, y0, z1],
        [x1, y1, z1],
        [x0, y1, z1],
    ];
    let tris: [[u32; 3]; 12] = [
        [0, 2, 1],
        [0, 3, 2],
        [4, 5, 6],
        [4, 6, 7],
        [0, 1, 5],
        [0, 5, 4],
        [2, 3, 7],
        [2, 7, 6],
        [0, 4, 7],
        [0, 7, 3],
        [1, 2, 6],
        [1, 6, 5],
    ];
    let mut out = Vec::with_capacity(verts.len() * 12 + tris.len() * 12);
    for v in verts {
        for c in v {
            out.extend_from_slice(&c.to_le_bytes());
        }
    }
    for t in tris {
        for i in t {
            out.extend_from_slice(&i.to_le_bytes());
        }
    }
    out
}

fn fnv1a64_digest(bytes: &[u8]) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for &b in bytes {
        hash ^= b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("fnv1a64:{hash:016x}")
}

fn build_u1_project(
    mesh_box: [f32; 6],
    tower_pos: [f64; 2],
    no_sparse: Option<bool>,
    extra_cfg: &[(&str, Value)],
    printer_profile_id: &str,
    custom_gcode: Vec<Value>,
) -> (ProjectState, AssetRepository) {
    let bytes = box_mesh_bytes(
        mesh_box[0],
        mesh_box[1],
        mesh_box[2],
        mesh_box[3],
        mesh_box[4],
        mesh_box[5],
    );
    let digest = fnv1a64_digest(&bytes);
    let mut assets = AssetRepository::new();
    let desc = json!({
        "id": "import:asset:box",
        "kind": "mesh",
        "mediaType": "application/vnd.orcaxr.indexed-mesh",
        "byteLength": bytes.len(),
        "digest": digest,
        "mesh": {
            "positions": {
                "byteOffset": 0,
                "byteLength": 8 * 12,
                "componentCount": 3,
                "componentType": "float32",
                "count": 8
            },
            "indices": {
                "byteOffset": 8 * 12,
                "byteLength": 36 * 4,
                "componentCount": 1,
                "componentType": "uint32",
                "count": 36
            },
            "triangleCount": 12
        }
    });
    assets
        .put(&parse(&desc.to_string()).unwrap(), &bytes)
        .unwrap();

    let mut cfg = serde_json::Map::new();
    cfg.insert(
        "printable_area".into(),
        json!(["0.5x1", "270.5x1", "270.5x271", "0.5x271"]),
    );
    cfg.insert("printable_height".into(), json!(270));
    cfg.insert("gcode_flavor".into(), json!("klipper"));
    cfg.insert("use_relative_e_distances".into(), json!(true));
    for (k, v) in extra_cfg {
        cfg.insert((*k).to_string(), v.clone());
    }

    let mut tower = serde_json::Map::new();
    tower.insert("enabled".into(), json!(true));
    tower.insert("positionMm".into(), json!(tower_pos));
    tower.insert("rotationDeg".into(), json!(0));
    if let Some(b) = no_sparse {
        tower.insert("noSparseLayers".into(), json!(b));
    }

    let state_json = json!({
        "schemaVersion": 1,
        "id": "import:project:short-tower",
        "name": "Short Tower Test",
        "units": "mm",
        "createdAt": "2026-01-01T00:00:00.000Z",
        "updatedAt": "2026-01-01T00:00:00.000Z",
        "activePlateId": "import:plate:1",
        "printer": {
            "profileId": printer_profile_id,
            "name": printer_profile_id,
            "toolCount": 4
        },
        "filaments": {
            "physical": [
                {
                    "id": "import:filament:1",
                    "toolId": 0,
                    "name": "PLA",
                    "material": "PLA",
                    "color": "#ffffff",
                    "enabled": true,
                    "config": {}
                },
                {
                    "id": "import:filament:2",
                    "toolId": 1,
                    "name": "PETG",
                    "material": "PETG",
                    "color": "#000000",
                    "enabled": true,
                    "config": {}
                }
            ],
            "mixed": []
        },
        "config": Value::Object(cfg),
        "plates": [
            {
                "id": "import:plate:1",
                "name": "Plate 1",
                "order": 0,
                "printable": true,
                "config": {},
                "wipeTower": Value::Object(tower),
                "objects": [
                    {
                        "id": "import:object:1",
                        "name": "ModelA",
                        "filamentId": "import:filament:1",
                        "config": {},
                        "volumes": [
                            {
                                "id": "import:volume:1",
                                "name": "Body",
                                "role": "model",
                                "source": {
                                    "assetId": "import:asset:box",
                                    "topologyRevision": 0,
                                    "triangleCount": 12
                                },
                                "annotations": {
                                    "brim": [],
                                    "color": [],
                                    "fuzzySkin": [],
                                    "seam": [],
                                    "support": [],
                                    "topologyRevision": 0
                                },
                                "transform": {
                                    "translationMm": [0, 0, 0],
                                    "rotation": [0, 0, 0, 1],
                                    "scale": [1, 1, 1]
                                },
                                "filamentId": "import:filament:2",
                                "config": {}
                            }
                        ],
                        "instances": [
                            {
                                "id": "import:instance:1",
                                "printable": true,
                                "transform": {
                                    "translationMm": [0, 0, 0],
                                    "rotation": [0, 0, 0, 1],
                                    "scale": [1, 1, 1]
                                }
                            }
                        ],
                        "layerRanges": []
                    }
                ]
            }
        ],
        "customGcode": custom_gcode,
        "sourceAssets": [desc],
        "thumbnails": [],
        "extensionBlobs": []
    });

    let state = ProjectState::from_value(parse(&state_json.to_string()).unwrap()).unwrap();
    (state, assets)
}

fn eval_status(state: &ProjectState, assets: &AssetRepository) -> wire::ShortPrimeTowerEvaluation {
    let req = wire::ShortPrimeTowerRequest::Evaluate(wire::ShortPrimeTowerEvaluateRequest {
        plate_id: u16s("import:plate:1"),
        excluded_corners: vec![],
    });
    match short_prime_tower_wire(state, assets, &req) {
        wire::ShortPrimeTowerReply::Evaluation(e) => e,
        other => panic!("expected evaluation, got {other:?}"),
    }
}

#[test]
fn u1_clear_corner_available_and_plan_enable_produces_atomic_batch() {
    let (state, assets) = build_u1_project(
        [170.0, 40.0, 0.0, 210.0, 80.0, 40.0],
        [15.0, 200.0],
        Some(false),
        &[],
        "Snapmaker U1 0.4 nozzle",
        vec![],
    );
    let eval = eval_status(&state, &assets);
    assert!(
        matches!(
            eval.status,
            wire::ShortPrimeTowerStatus::Available
                | wire::ShortPrimeTowerStatus::AvailableWithRelocation
        ),
        "unexpected status: {:?}",
        eval.status
    );
    assert!(matches!(
        eval.envelope,
        wire::OptionalClearanceEnvelope::Value(_)
    ));

    let plan_req =
        wire::ShortPrimeTowerRequest::PlanEnable(wire::ShortPrimeTowerPlanEnableRequest {
            plate_id: u16s("import:plate:1"),
            excluded_corners: vec![],
            guard: wire::SettingsGuard {
                source_revision: 1,
                source_hash: u16s("hash"),
            },
        });
    match short_prime_tower_wire(&state, &assets, &plan_req) {
        wire::ShortPrimeTowerReply::Plan(plan) => {
            assert!(!plan.commands.is_empty());
            assert!(!plan.undo_label.is_empty());
        }
        other => panic!("expected plan, got {other:?}"),
    }
}

#[test]
fn unverified_printer_and_spoofed_foreign_specs_refuse_closed() {
    let (state, assets) = build_u1_project(
        [170.0, 40.0, 0.0, 210.0, 80.0, 40.0],
        [15.0, 200.0],
        Some(false),
        &[],
        "Generic Unknown CoreXY 0.4 nozzle",
        vec![],
    );
    assert_eq!(
        eval_status(&state, &assets).status,
        wire::ShortPrimeTowerStatus::UnavailableUnverifiedPrinter
    );

    let (spoofed, assets2) = build_u1_project(
        [170.0, 40.0, 0.0, 210.0, 80.0, 40.0],
        [15.0, 200.0],
        Some(false),
        &[("gcode_flavor", json!("marlin2"))],
        "Snapmaker U1 0.4 nozzle",
        vec![],
    );
    assert_eq!(
        eval_status(&spoofed, &assets2).status,
        wire::ShortPrimeTowerStatus::UnavailableUnverifiedPrinter
    );
}

#[test]
fn custom_gcode_hooks_and_project_custom_gcode_refuse_closed() {
    let (state, assets) = build_u1_project(
        [170.0, 40.0, 0.0, 210.0, 80.0, 40.0],
        [15.0, 200.0],
        Some(false),
        &[("change_filament_gcode", json!("M600 ; custom unsafe hook"))],
        "Snapmaker U1 0.4 nozzle",
        vec![],
    );
    assert_eq!(
        eval_status(&state, &assets).status,
        wire::ShortPrimeTowerStatus::UnavailableCustomToolchangeGcode
    );

    let (state2, assets2) = build_u1_project(
        [170.0, 40.0, 0.0, 210.0, 80.0, 40.0],
        [15.0, 200.0],
        Some(false),
        &[],
        "Snapmaker U1 0.4 nozzle",
        vec![json!({
            "id": "import:gcode:1",
            "scope": "project",
            "trigger": "before-plate",
            "code": "G28\nG1 Z0.2"
        })],
    );
    assert_eq!(
        eval_status(&state2, &assets2).status,
        wire::ShortPrimeTowerStatus::UnavailableCustomToolchangeGcode
    );
}

#[test]
fn incompatible_modes_and_height_ceiling_and_preflight_fail_closed() {
    let (tall, assets) = build_u1_project(
        [170.0, 40.0, 0.0, 210.0, 80.0, 268.0],
        [15.0, 200.0],
        Some(false),
        &[],
        "Snapmaker U1 0.4 nozzle",
        vec![],
    );
    assert_eq!(
        eval_status(&tall, &assets).status,
        wire::ShortPrimeTowerStatus::Blocked
    );

    let (full, assets2) = build_u1_project(
        [5.0, 5.0, 0.0, 265.0, 265.0, 40.0],
        [15.0, 200.0],
        Some(false),
        &[],
        "Snapmaker U1 0.4 nozzle",
        vec![],
    );
    assert_eq!(
        eval_status(&full, &assets2).status,
        wire::ShortPrimeTowerStatus::Blocked
    );

    let (spiral, assets3) = build_u1_project(
        [170.0, 40.0, 0.0, 210.0, 80.0, 40.0],
        [15.0, 200.0],
        Some(false),
        &[("spiral_vase", json!(true))],
        "Snapmaker U1 0.4 nozzle",
        vec![],
    );
    assert_eq!(
        eval_status(&spiral, &assets3).status,
        wire::ShortPrimeTowerStatus::UnavailableIncompatibleMode
    );

    // Skirt loops = 0 with skirt_height = 3 is NOT a tall skirt
    let (no_skirt, assets4) = build_u1_project(
        [170.0, 40.0, 0.0, 210.0, 80.0, 40.0],
        [15.0, 200.0],
        Some(false),
        &[("skirt_loops", json!(0)), ("skirt_height", json!(3))],
        "Snapmaker U1 0.4 nozzle",
        vec![],
    );
    assert!(matches!(
        eval_status(&no_skirt, &assets4).status,
        wire::ShortPrimeTowerStatus::Available
            | wire::ShortPrimeTowerStatus::AvailableWithRelocation
    ));

    // Preflight is silent when no_sparse_layers = false, blocking when true on unverified printer
    let (off_state, off_assets) = build_u1_project(
        [170.0, 40.0, 0.0, 210.0, 80.0, 40.0],
        [15.0, 200.0],
        Some(false),
        &[],
        "Unknown Printer",
        vec![],
    );
    fn utc() -> impl TimestampPolicy<Error = ()> {
        V8Timestamps::new(
            timestamp::V8IntegerMode::Smi32,
            |local: timestamp::LocalDateTime| Ok::<_, ()>(local.civil_milliseconds()),
        )
    }
    fn test_limits() -> Limits {
        Limits {
            mesh: orcaxr_project::mesh::Limits {
                asset_bytes: 1 << 24,
                vertices: 1 << 20,
                indices: 1 << 22,
            },
            assets: 16,
            vertex_visits: 1 << 20,
        }
    }
    let off_plate = off_state.active_plate_id.clone();
    let off_data = ProjectData::new(off_state).unwrap();
    let off_snap = off_assets.capture_internal();
    let pre_off = preflight::preflight_candidate(
        &off_data,
        &mut utc(),
        &off_snap,
        &off_plate,
        &Constraints::default(),
        test_limits(),
        || false,
    )
    .unwrap();
    assert!(
        !pre_off
            .issues
            .iter()
            .any(|i| format!("{:?}", i.code).contains("WipeTowerShort")),
        "preflight must stay silent when short prime tower is off"
    );

    let (on_state, on_assets) = build_u1_project(
        [170.0, 40.0, 0.0, 210.0, 80.0, 40.0],
        [15.0, 200.0],
        Some(true),
        &[],
        "Unknown Printer",
        vec![],
    );
    let on_plate = on_state.active_plate_id.clone();
    let on_data = ProjectData::new(on_state).unwrap();
    let on_snap = on_assets.capture_internal();
    let pre_on = preflight::preflight_candidate(
        &on_data,
        &mut utc(),
        &on_snap,
        &on_plate,
        &Constraints::default(),
        test_limits(),
        || false,
    )
    .unwrap();
    assert!(
        pre_on
            .issues
            .iter()
            .any(|i| format!("{:?}", i.code).contains("WipeTowerShort")),
        "preflight must block when short prime tower is enabled on unverified printer"
    );
}
