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
    settings::{
        catalog::{
            FilamentPresetCandidate, ProfileCatalog, ReportedFilamentSlot,
            filament_preset_agrees_with_slot, match_filament_preset,
        },
        presets::AsciiRootCollation,
    },
    supports::interface::{
        MANAGED_INTERFACE_KEYS, MANAGED_PROJECT_KEYS, PRINT_SEQUENCE_BY_OBJECT,
        SUPPORT_INTERFACE_PATTERN_INTERLACED, SUPPORT_TYPE_NORMAL_MANUAL, SUPPORT_TYPE_TREE_MANUAL,
        evaluate_support_interface, plan_apply_support_interface, plan_clear_support_interface,
    },
    validation::{TimestampPolicy, V8Timestamps, ValidatedProject, timestamp},
};
use serde_json::{Value as Json, json};
use std::time::Instant;

const NONCE: [u32; 4] = [7, 8, 9, 10];

fn u(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

fn s(units: &[u16]) -> String {
    String::from_utf16_lossy(units)
}

fn utc() -> impl TimestampPolicy<Error = ()> {
    V8Timestamps::new(
        timestamp::V8IntegerMode::Smi32,
        |local: timestamp::LocalDateTime| Ok::<_, ()>(local.civil_milliseconds()),
    )
}

fn box_mesh(min: [f64; 3], max: [f64; 3]) -> (Vec<f64>, Vec<u32>) {
    let [x0, y0, z0] = min;
    let [x1, y1, z1] = max;
    let positions = vec![
        x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0, x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1,
        z1,
    ];
    let indices = vec![
        0, 3, 2, 0, 2, 1, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3,
        1, 2, 6, 1, 6, 5,
    ];
    (positions, indices)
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

fn load_bundled_catalog() -> ProfileCatalog {
    let raw = include_str!("../../../../web/public/profiles/catalog.json");
    let value = parse(raw).unwrap();
    ProfileCatalog::build(&value, &mut AsciiRootCollation).unwrap()
}

fn u1_config(extra: Json) -> Json {
    let mut base = json!({
        "printer_model": "Snapmaker U1",
        "nozzle_diameter": ["0.4", "0.4", "0.4", "0.4"],
        "single_extruder_multi_material": "0",
        "printable_area": ["0.5x1", "270.5x1", "270.5x271", "0.5x271"],
        "curr_bed_type": "Textured PEI Plate",
        "layer_height": "0.20",
        "use_relative_e_distances": "1",
        "print_sequence": "by layer",
        "spiral_mode": "0"
    });
    if let (Some(map), Some(extra_map)) = (base.as_object_mut(), extra.as_object()) {
        for (k, v) in extra_map {
            map.insert(k.clone(), v.clone());
        }
    }
    base
}

fn build_state_and_assets(
    config: Json,
    settings_base_config: Option<Json>,
    settings_overrides: Option<Json>,
    filaments: Json,
    mixed: Json,
    plates: Json,
) -> (ProjectState, AssetRepository) {
    let (pos, idx) = box_mesh([0.0, 0.0, 0.0], [20.0, 20.0, 20.0]);
    let (desc, bytes) = encode_mesh("import:asset:cube", pos, idx);
    let mut assets = AssetRepository::new();
    assets
        .put(&parse(&desc.to_string()).unwrap(), &bytes)
        .unwrap();

    let mut state_json = json!({
        "schemaVersion": 1,
        "id": "324e21ba-312f-42c8-a131-6cd33a2da2a3",
        "name": "Support Interface Test",
        "createdAt": "2026-12-25T00:00:00.000Z",
        "updatedAt": "2026-12-25T00:00:00.000Z",
        "activePlateId": "078bfd75-9aa9-410f-816e-690593e4a91f",
        "config": config,
        "customGcode": [],
        "extensionBlobs": [],
        "thumbnails": [],
        "sourceAssets": [desc],
        "printer": { "profileId": "Snapmaker U1 (0.4 nozzle)", "toolCount": 4 },
        "filaments": { "physical": filaments, "mixed": mixed },
        "plates": plates
    });
    if let Some(base) = settings_base_config {
        state_json["settingsBaseConfig"] = base;
    }
    if let Some(ov) = settings_overrides {
        state_json["settingsOverrides"] = ov;
    }
    let state = ProjectState::from_value(parse(&state_json.to_string()).unwrap()).unwrap();
    (state, assets)
}

fn make_object(id: &str, name: &str, filament_id: &str, x: f64, y: f64, config: Json) -> Json {
    json!({
        "id": id,
        "name": name,
        "filamentId": filament_id,
        "config": config,
        "instances": [{
            "id": format!("11111111-1111-4111-8111-{:012x}", x.abs() as u64 + 1),
            "printable": true,
            "transform": {
                "translationMm": [x, y, 0.0],
                "rotation": [0, 0, 0, 1],
                "scale": [1, 1, 1]
            }
        }],
        "layerRanges": [],
        "volumes": [{
            "id": format!("22222222-2222-4222-8222-{:012x}", x.abs() as u64 + 1),
            "name": "Body",
            "role": "model",
            "config": {},
            "transform": {
                "translationMm": [0, 0, 0],
                "rotation": [0, 0, 0, 1],
                "scale": [1, 1, 1]
            },
            "source": {
                "assetId": "import:asset:cube",
                "triangleCount": 12,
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
}

fn make_plate(id: &str, order: u64, objects: Json) -> Json {
    json!({
        "id": id,
        "name": format!("Plate {}", order + 1),
        "order": order,
        "printable": true,
        "config": {},
        "objects": objects
    })
}

fn phys_filament(
    id: &str,
    name: &str,
    material: &str,
    tool_id: u64,
    config: Json,
    preset_id: Option<&str>,
) -> Json {
    let mut obj = json!({
        "id": id,
        "name": name,
        "material": material,
        "color": "#ffffff",
        "toolId": tool_id,
        "enabled": true,
        "config": config
    });
    if let Some(pid) = preset_id {
        obj["presetId"] = json!(pid);
    }
    obj
}

fn make_session(
    state: ProjectState,
    assets: AssetRepository,
) -> ProjectSession<impl TimestampPolicy<Error = ()>> {
    let project = ValidatedProject::new(ProjectData::new(state).unwrap(), &mut utc()).unwrap();
    let mut session = ProjectSession::new(
        project,
        SelectionStore::default(),
        assets,
        utc(),
        HistoryOptions {
            max_entries: 32,
            max_estimated_bytes: 16 * 1024 * 1024,
        },
        NONCE,
    )
    .unwrap();
    let hello = wire::SessionRequest {
        protocol_version: wire::SESSION_VERSION as u64,
        request_id: 1,
        generation: NONCE.iter().map(|&n| n as u64).collect(),
        operation: wire::SessionOperation::Hello(wire::Hello {
            min_protocol_version: wire::SESSION_VERSION as u64,
            max_protocol_version: wire::SESSION_VERSION as u64,
            project_schema_version: 1,
            intent_version: wire::VERSION as u64,
        }),
    };
    let encoded = wire::encode_session_request(&hello).unwrap();
    match session.submit(&encoded) {
        orcaxr_project::session::Submission::Ready(resp) => {
            let reply = wire::decode_session_reply(resp.wire()).unwrap();
            assert!(matches!(reply.result, wire::SessionResult::Welcome(_)));
        }
        _ => panic!("expected immediate Welcome"),
    }
    session
}

fn wire_guard<P: TimestampPolicy>(session: &ProjectSession<P>) -> wire::SessionGuard {
    let snap = session.snapshot();
    wire::SessionGuard {
        project_id: snap.state().id.as_utf16().to_vec(),
        revision: snap.revision(),
        semantic_hash: u(snap.hash()),
        asset_fingerprint: u(session.assets().bundle_fingerprint()),
        history_revision: session.history_revision(),
    }
}

fn run_session_op<P: TimestampPolicy>(
    session: &mut ProjectSession<P>,
    request_id: u64,
    operation: wire::SessionOperation,
) -> bool {
    let req = wire::SessionRequest {
        protocol_version: wire::SESSION_VERSION as u64,
        request_id,
        generation: NONCE.iter().map(|&n| n as u64).collect(),
        operation,
    };
    let encoded = wire::encode_session_request(&req).unwrap();
    let resp = match session.submit(&encoded) {
        orcaxr_project::session::Submission::Ready(r) => r,
        orcaxr_project::session::Submission::Queued { .. } => {
            session.run_next().expect("queued work")
        }
    };
    let reply = wire::decode_session_reply(resp.wire()).unwrap();
    match reply.result {
        wire::SessionResult::Acknowledged(ack) => ack.changed,
        other => panic!("expected Acknowledged, got {other:?}"),
    }
}

// ---------------------------------------------------------------------------
// 1. Static Policy Schema Validation against engine-options.schema.json
// ---------------------------------------------------------------------------

#[test]
fn static_policy_keys_and_enums_exist_in_pinned_engine_schema() {
    let raw = include_str!("../../../../web/src/settings/generated/engine-options.schema.json");
    let schema: Json = serde_json::from_str(raw).unwrap();
    let defs = schema["definitions"].as_array().unwrap();

    let find_def = |key: &str| {
        defs.iter()
            .find(|d| d["key"].as_str() == Some(key))
            .unwrap_or_else(|| {
                panic!("setting key '{key}' missing from engine-options.schema.json")
            })
    };

    for &(key, _) in MANAGED_PROJECT_KEYS {
        find_def(key);
    }
    for &key in MANAGED_INTERFACE_KEYS {
        find_def(key);
    }
    for key in [
        "print_sequence",
        "spiral_mode",
        "use_relative_e_distances",
        "raft_layers",
        "support_type",
        "filament_is_support",
        "filament_soluble",
        "wipe_tower_cone_angle",
        "bed_exclude_area",
    ] {
        find_def(key);
    }
    assert!(
        orcaxr_project::settings::wave_overhangs::generated::WAVE_OVERHANG_KEYS
            .contains(&"wave_overhangs"),
        "wave_overhangs must exist in generated WAVE_OVERHANG_KEYS"
    );

    let check_enum = |key: &str, expected: &str| {
        let def = find_def(key);
        let enum_obj = &def["enum"];
        let in_values = enum_obj["values"]
            .as_array()
            .is_some_and(|arr| arr.iter().any(|v| v["value"].as_str() == Some(expected)));
        let in_entries = enum_obj["type"]["entries"].as_array().is_some_and(|arr| {
            arr.iter()
                .any(|e| e["serialized"].as_str() == Some(expected))
        });
        assert!(
            in_values || in_entries,
            "enum value '{expected}' not found in '{key}': {enum_obj}"
        );
    };
    check_enum(
        "support_interface_pattern",
        SUPPORT_INTERFACE_PATTERN_INTERLACED,
    );
    check_enum("print_sequence", PRINT_SEQUENCE_BY_OBJECT);
    check_enum("support_type", SUPPORT_TYPE_NORMAL_MANUAL);
    check_enum("support_type", SUPPORT_TYPE_TREE_MANUAL);
}

// ---------------------------------------------------------------------------
// 2. Support-Aware Catalog Preset Matcher
// ---------------------------------------------------------------------------

#[test]
fn support_aware_preset_matcher_prefers_breakaway_and_never_downgrades_to_plain_pla() {
    let candidates = vec![
        FilamentPresetCandidate {
            preset_id: "filament:snapmaker-pla".to_owned(),
            preset_name: "Snapmaker PLA @U1".to_owned(),
            material: "PLA".to_owned(),
            vendor: Some("Snapmaker".to_owned()),
            is_support: false,
            is_soluble: false,
        },
        FilamentPresetCandidate {
            preset_id: "filament:snapmaker-breakaway".to_owned(),
            preset_name: "Snapmaker Breakaway Support For PLA @U1".to_owned(),
            material: "PLA".to_owned(),
            vendor: Some("Snapmaker".to_owned()),
            is_support: true,
            is_soluble: false,
        },
    ];

    let breakaway_slot = ReportedFilamentSlot {
        material: "PLA",
        sub_type: Some("Breakaway"),
        vendor: Some("Snapmaker"),
        material_raw: Some("PLA Breakaway"),
    };
    let matched =
        match_filament_preset(&candidates, &breakaway_slot).expect("should match breakaway");
    assert_eq!(matched.preset_id, "filament:snapmaker-breakaway");
    assert!(matched.vendor_matched);
    assert!(matched.grade_matched);

    // Alias agreement: Breakaway / PLA-S / Support all agree with Breakaway Support For PLA @U1.
    assert!(filament_preset_agrees_with_slot(
        &candidates[1],
        &breakaway_slot
    ));
    assert!(filament_preset_agrees_with_slot(
        &candidates[1],
        &ReportedFilamentSlot {
            material: "PLA",
            sub_type: Some("PLA-S"),
            vendor: Some("Snapmaker"),
            material_raw: None,
        }
    ));
    assert!(!filament_preset_agrees_with_slot(
        &candidates[0],
        &breakaway_slot
    ));

    // Fail closed: if no support preset exists, support-tagged slot MUST NOT fall back to plain PLA.
    let plain_only = vec![candidates[0].clone()];
    assert_eq!(match_filament_preset(&plain_only, &breakaway_slot), None);

    // Plain PLA slot MUST NOT pick the dedicated Breakaway Support preset.
    let plain_slot = ReportedFilamentSlot {
        material: "PLA",
        sub_type: None,
        vendor: Some("Snapmaker"),
        material_raw: Some("PLA"),
    };
    let plain_match = match_filament_preset(&candidates, &plain_slot).expect("plain PLA");
    assert_eq!(plain_match.preset_id, "filament:snapmaker-pla");
}

// ---------------------------------------------------------------------------
// 3. Material Taxonomy, Thermal Rules, PETG Matte Hard Block, Advisories
// ---------------------------------------------------------------------------

#[test]
fn breakaway_outranks_petg_for_pla_and_petg_matte_is_hard_blocked() {
    let (state, _assets) = build_state_and_assets(
        u1_config(json!({})),
        None,
        None,
        json!([
            phys_filament(
                "0c792039-0d6d-4a46-93e8-2bbf4ca9af1e",
                "Head 1 PLA",
                "PLA",
                0,
                json!({ "textured_plate_temp": "0", "hot_plate_temp": "55" }),
                None
            ),
            phys_filament(
                "1c792039-0d6d-4a46-93e8-2bbf4ca9af1e",
                "Head 2 PETG Matte",
                "PETG",
                1,
                json!({ "textured_plate_temp": "0", "hot_plate_temp": "75" }),
                None
            ),
            phys_filament(
                "2c792039-0d6d-4a46-93e8-2bbf4ca9af1e",
                "Head 3 PETG",
                "PETG",
                2,
                json!({ "textured_plate_temp": "0", "hot_plate_temp": "75" }),
                None
            ),
            phys_filament(
                "3c792039-0d6d-4a46-93e8-2bbf4ca9af1e",
                "Snapmaker Breakaway Support For PLA @U1",
                "PLA",
                3,
                json!({ "filament_is_support": "1", "filament_soluble": "0", "textured_plate_temp": "65" }),
                Some("Snapmaker Breakaway Support For PLA @U1")
            )
        ]),
        json!([]),
        json!([make_plate(
            "078bfd75-9aa9-410f-816e-690593e4a91f",
            0,
            json!([make_object(
                "60c4270b-c049-442a-8313-7564f4cad7ce",
                "PLA Part",
                "0c792039-0d6d-4a46-93e8-2bbf4ca9af1e",
                100.0,
                100.0,
                json!({})
            )])
        )]),
    );

    let report = evaluate_support_interface(&state, None, None, &[]);
    assert_eq!(report.status, wire::SupportInterfaceStatus::Off);
    assert_eq!(report.groups.len(), 1);
    let cands = &report.groups[0].candidates;
    // Head 4 (Breakaway, priority 1) ranks first; Head 3 (PETG, priority 2) second; Head 2 (PETG Matte) blocked!
    assert_eq!(cands[0].slot, 4);
    assert_eq!(s(&cands[0].material_family), "BreakawayForPla");
    assert_eq!(cands[0].priority, 1);
    assert!(cands[0].adoptable);

    assert_eq!(cands[1].slot, 3);
    assert_eq!(s(&cands[1].material_family), "PETG");
    assert_eq!(cands[1].priority, 2);
    assert!(cands[1].adoptable);

    let matte = cands
        .iter()
        .find(|c| c.slot == 2)
        .expect("PETG Matte listed as blocked");
    assert!(!matte.adoptable);
    assert_eq!(
        matte.blocked_reason_code,
        wire::OptionalText::Value(u("PetgMatteBondingHazard"))
    );

    // Bidirectional bed/vitrification venting advisory fires when Breakaway bed 65C > PLA vitrification 55C.
    assert!(
        report
            .warnings
            .iter()
            .any(|w| s(&w.code) == "BedVitrificationVentingAdvisory")
    );
}

#[test]
fn pva_bvoh_hips_and_dedicated_support_unknown_target_behave_per_spec() {
    // ABS model + HIPS -> SolventSoluble priority 1.
    let (state, _assets) = build_state_and_assets(
        u1_config(json!({})),
        None,
        None,
        json!([
            phys_filament(
                "0c792039-0d6d-4a46-93e8-2bbf4ca9af1e",
                "Head 1 ABS",
                "ABS",
                0,
                json!({ "hot_plate_temp": "100" }),
                None
            ),
            phys_filament(
                "1c792039-0d6d-4a46-93e8-2bbf4ca9af1e",
                "Head 2 HIPS",
                "HIPS",
                1,
                json!({ "hot_plate_temp": "100" }),
                None
            ),
            phys_filament(
                "2c792039-0d6d-4a46-93e8-2bbf4ca9af1e",
                "Head 3 Unknown Support",
                "TPU",
                2,
                json!({ "filament_is_support": "1", "filament_soluble": "0" }),
                None
            )
        ]),
        json!([]),
        json!([make_plate(
            "078bfd75-9aa9-410f-816e-690593e4a91f",
            0,
            json!([make_object(
                "60c4270b-c049-442a-8313-7564f4cad7ce",
                "ABS Part",
                "0c792039-0d6d-4a46-93e8-2bbf4ca9af1e",
                100.0,
                100.0,
                json!({})
            )])
        )]),
    );
    let report = evaluate_support_interface(&state, None, None, &[]);
    assert_eq!(report.status, wire::SupportInterfaceStatus::Off);
    assert_eq!(report.groups[0].candidates[0].slot, 2);
    assert_eq!(
        report.groups[0].candidates[0].removal_method,
        wire::SupportRemovalMethod::SolventSoluble
    );
    assert!(
        report
            .warnings
            .iter()
            .any(|w| s(&w.code) == "DedicatedSupportUnknownTargetAdvisory")
    );
}

// ---------------------------------------------------------------------------
// 4. Hardware Classifier: Elegoo Centauri Carbon & Imported SEMM Conflict
// ---------------------------------------------------------------------------

#[test]
fn elegoo_cc_is_unavailable_and_imported_semm_zero_gap_is_conflict_with_clear() {
    let ecc_cfg = json!({
        "printer_model": "Elegoo Centauri Carbon",
        "nozzle_diameter": ["0.4"],
        "single_extruder_multi_material": "1",
        "layer_height": "0.20"
    });
    let (state, assets) = build_state_and_assets(
        ecc_cfg.clone(),
        Some(ecc_cfg),
        Some(json!({})),
        json!([
            phys_filament(
                "0c792039-0d6d-4a46-93e8-2bbf4ca9af1e",
                "PLA",
                "PLA",
                0,
                json!({}),
                None
            ),
            phys_filament(
                "1c792039-0d6d-4a46-93e8-2bbf4ca9af1e",
                "PETG",
                "PETG",
                1,
                json!({}),
                None
            )
        ]),
        json!([]),
        json!([make_plate(
            "078bfd75-9aa9-410f-816e-690593e4a91f",
            0,
            json!([make_object(
                "60c4270b-c049-442a-8313-7564f4cad7ce",
                "Part",
                "0c792039-0d6d-4a46-93e8-2bbf4ca9af1e",
                100.0,
                100.0,
                json!({})
            )])
        )]),
    );
    let report = evaluate_support_interface(&state, None, None, &[]);
    assert_eq!(
        report.hardware_class,
        wire::MachineSupportCapability::UnsupportedHardware
    );
    assert_eq!(report.status, wire::SupportInterfaceStatus::Unavailable);
    let refused = plan_apply_support_interface(
        &state,
        &assets,
        None,
        1,
        "hash",
        None,
        &[],
        None,
        None,
        None,
    );
    assert!(
        matches!(refused, wire::SupportInterfaceReply::Refused(r) if s(&r.reason_code) == "UnsupportedHardware")
    );

    // Imported SEMM 3MF with active 0mm interface in base config -> Conflict + Clear emits safe resets!
    let semm_base = json!({
        "printer_model": "Imported SEMM",
        "nozzle_diameter": ["0.4"],
        "single_extruder_multi_material": "1",
        "layer_height": "0.24",
        "enable_support": "1",
        "support_interface_filament": "2",
        "support_top_z_distance": "0",
        "support_bottom_z_distance": "0",
        "support_interface_spacing": "0",
        "support_bottom_interface_spacing": "0",
        "independent_support_layer_height": "0",
        "enable_prime_tower": "1"
    });
    let (semm_state, _) = build_state_and_assets(
        semm_base.clone(),
        Some(semm_base),
        Some(json!({})),
        json!([
            phys_filament(
                "0c792039-0d6d-4a46-93e8-2bbf4ca9af1e",
                "PLA",
                "PLA",
                0,
                json!({}),
                None
            ),
            phys_filament(
                "1c792039-0d6d-4a46-93e8-2bbf4ca9af1e",
                "PETG",
                "PETG",
                1,
                json!({}),
                None
            )
        ]),
        json!([]),
        json!([{
            "id": "078bfd75-9aa9-410f-816e-690593e4a91f",
            "name": "Plate 1",
            "order": 0,
            "printable": true,
            "config": {},
            "wipeTower": { "enabled": true, "positionMm": [10, 10], "rotationDeg": 0 },
            "objects": [make_object("60c4270b-c049-442a-8313-7564f4cad7ce", "Part", "0c792039-0d6d-4a46-93e8-2bbf4ca9af1e", 100.0, 100.0, json!({}))]
        }]),
    );
    let semm_report = evaluate_support_interface(&semm_state, None, None, &[]);
    assert_eq!(semm_report.status, wire::SupportInterfaceStatus::Conflict);
    assert!(
        semm_report
            .conflicts
            .iter()
            .any(|c| s(&c.code) == "UnsupportedHardwareConflict")
    );

    let clear = plan_clear_support_interface(&semm_state, 1, "hash", None, true);
    let wire::SupportInterfaceReply::Planned(planned) = clear else {
        panic!("expected clear plan");
    };
    let proj_cmd = planned
        .commands
        .iter()
        .find_map(|c| match c {
            wire::Command::SetProjectSettingsOverrides(p) => Some(p),
            _ => None,
        })
        .expect("expected project overrides reset");
    let ov: Json = serde_json::from_str(&s(&proj_cmd.overrides_json)).unwrap();
    assert_eq!(ov["support_interface_filament"], "0");
    assert_eq!(ov["support_top_z_distance"], "0.24");
    assert_eq!(ov["support_bottom_z_distance"], "0.24");
    assert_eq!(ov["support_interface_spacing"], "0.5");
    assert_eq!(ov["support_bottom_interface_spacing"], "0.5");
    assert_eq!(ov["independent_support_layer_height"], "1");
    assert_eq!(ov["enable_prime_tower"], "0");
    assert_eq!(ov["enable_support"], "1");
}

// ---------------------------------------------------------------------------
// 5. CUJ 1 End-to-End: Unsynced Moonraker Spool Adoption + Atomic Undo/Redo
// ---------------------------------------------------------------------------

#[test]
fn cuj1_adopts_unsynced_breakaway_spool_atomically_and_single_step_undo_restores_hash() {
    let catalog = load_bundled_catalog();
    let cfg = u1_config(json!({}));
    let (state, assets) = build_state_and_assets(
        cfg.clone(),
        Some(cfg),
        Some(json!({})),
        json!([phys_filament(
            "0c792039-0d6d-4a46-93e8-2bbf4ca9af1e",
            "Head 1 PLA",
            "PLA",
            0,
            json!({ "hot_plate_temp": "55" }),
            Some("Snapmaker PLA @U1")
        )]),
        json!([]),
        json!([make_plate(
            "078bfd75-9aa9-410f-816e-690593e4a91f",
            0,
            json!([make_object(
                "60c4270b-c049-442a-8313-7564f4cad7ce",
                "PLA Model",
                "0c792039-0d6d-4a46-93e8-2bbf4ca9af1e",
                120.0,
                120.0,
                json!({})
            )])
        )]),
    );
    let mut session = make_session(state, assets);
    let initial_hash = session.snapshot().hash().to_owned();

    let external_slots = vec![
        wire::MoonrakerFilamentSlot {
            slot_index: 1,
            color_hex: u("#00ff00"),
            material: u("PETG"),
            material_raw: wire::OptionalText::Value(u("PETG")),
            sub_type: wire::OptionalText::Absent(wire::Empty {}),
            vendor: u("Snapmaker"),
            present: wire::OptionalFlag::Value(true),
            nozzle_diameter_mm: wire::OptionalFinite::Absent(wire::Empty {}),
        },
        wire::MoonrakerFilamentSlot {
            slot_index: 2,
            color_hex: u("#ffffff"),
            material: u("PLA"),
            material_raw: wire::OptionalText::Value(u("PLA Breakaway")),
            sub_type: wire::OptionalText::Value(u("Breakaway")),
            vendor: u("Snapmaker"),
            present: wire::OptionalFlag::Value(true),
            nozzle_diameter_mm: wire::OptionalFinite::Absent(wire::Empty {}),
        },
    ];

    let reply = session
        .support_interface(
            Some(&catalog),
            &wire::SupportInterfaceRequest::PlanApply(wire::SupportInterfacePlanApplyRequest {
                plate_id: wire::OptionalId::Absent(wire::Empty {}),
                external_slots: external_slots.clone(),
                candidate_slot: wire::OptionalCounter::Absent(wire::Empty {}),
                polymer_family: wire::OptionalText::Absent(wire::Empty {}),
                target_object_id: wire::OptionalId::Absent(wire::Empty {}),
            }),
        )
        .unwrap();

    let wire::SupportInterfaceReply::Planned(planned) = reply else {
        panic!("expected Planned reply, got {reply:?}");
    };
    assert!(planned.requires_printer_confirm);
    assert_eq!(planned.confirm_slot, wire::OptionalCounter::Value(3));
    assert!(matches!(
        planned.commands[0],
        wire::Command::SyncPhysicalFilaments(_)
    ));

    // Execute planned batch as ONE atomic transaction through ProjectSession!
    let g = wire_guard(&session);
    let changed = run_session_op(
        &mut session,
        2,
        wire::SessionOperation::Transaction(wire::GuardedBatch {
            guard: g,
            batch: wire::Batch {
                version: wire::VERSION as u16,
                label: planned.undo_label.clone(),
                commands: planned.commands.clone(),
            },
        }),
    );
    assert!(changed);
    assert_eq!(session.history().undo_count, 1);

    let after_snap = session.snapshot();
    let after_hash = after_snap.hash().to_owned();
    assert_ne!(after_hash, initial_hash);
    let after_state = after_snap.state();
    assert!(
        after_state
            .filaments
            .physical
            .iter()
            .any(|f| f.tool_id.get() == 2.0)
    );
    assert!(
        after_state.plates[0]
            .wipe_tower
            .as_deref()
            .is_some_and(|w| w.enabled && w.filament_id.is_some())
    );

    // Post-apply evaluation is Active!
    let post_eval = session
        .support_interface(
            Some(&catalog),
            &wire::SupportInterfaceRequest::Evaluate(wire::SupportInterfaceEvaluateRequest {
                plate_id: wire::OptionalId::Absent(wire::Empty {}),
                external_slots,
            }),
        )
        .unwrap();
    let wire::SupportInterfaceReply::Evaluated(ev) = post_eval else {
        panic!("expected Evaluated");
    };
    assert_eq!(ev.report.status, wire::SupportInterfaceStatus::Active);

    // Single-step Undo restores exact initial semanticHash!
    let g_undo = wire_guard(&session);
    let undo_changed = run_session_op(&mut session, 3, wire::SessionOperation::Undo(g_undo));
    assert!(undo_changed);
    assert_eq!(session.snapshot().hash(), initial_hash);

    // Redo restores exact after semanticHash!
    let g_redo = wire_guard(&session);
    let redo_changed = run_session_op(&mut session, 4, wire::SessionOperation::Redo(g_redo));
    assert!(redo_changed);
    assert_eq!(session.snapshot().hash(), after_hash);
}

// ---------------------------------------------------------------------------
// 6. CUJ 2: Mixed-Polymer Plate + Multi-Polymer Painted Mesh + BVOH
// ---------------------------------------------------------------------------

#[test]
fn cuj2_mixed_plate_splits_per_object_and_skips_multi_polymer_mesh_without_bvoh() {
    let cfg = u1_config(json!({}));
    let mut painted_obj = make_object(
        "80c4270b-c049-442a-8313-7564f4cad7ce",
        "Part C Painted",
        "0c792039-0d6d-4a46-93e8-2bbf4ca9af1e",
        180.0,
        100.0,
        json!({}),
    );
    painted_obj["volumes"][0]["annotations"]["color"] = json!([
        { "triangles": [0, 1], "value": "1c792039-0d6d-4a46-93e8-2bbf4ca9af1e" }
    ]);

    let (state, assets) = build_state_and_assets(
        cfg.clone(),
        Some(cfg),
        Some(json!({})),
        json!([
            phys_filament(
                "0c792039-0d6d-4a46-93e8-2bbf4ca9af1e",
                "Head 1 PLA",
                "PLA",
                0,
                json!({ "hot_plate_temp": "55" }),
                None
            ),
            phys_filament(
                "1c792039-0d6d-4a46-93e8-2bbf4ca9af1e",
                "Head 2 PETG",
                "PETG",
                1,
                json!({ "hot_plate_temp": "75" }),
                None
            )
        ]),
        json!([]),
        json!([make_plate(
            "078bfd75-9aa9-410f-816e-690593e4a91f",
            0,
            json!([
                make_object(
                    "60c4270b-c049-442a-8313-7564f4cad7ce",
                    "Part A PLA",
                    "0c792039-0d6d-4a46-93e8-2bbf4ca9af1e",
                    60.0,
                    100.0,
                    json!({})
                ),
                make_object(
                    "70c4270b-c049-442a-8313-7564f4cad7ce",
                    "Part B PETG",
                    "1c792039-0d6d-4a46-93e8-2bbf4ca9af1e",
                    120.0,
                    100.0,
                    json!({})
                ),
                painted_obj
            ])
        )]),
    );

    let mut session = make_session(state, assets);
    let reply = session
        .support_interface(
            None,
            &wire::SupportInterfaceRequest::PlanApply(wire::SupportInterfacePlanApplyRequest {
                plate_id: wire::OptionalId::Absent(wire::Empty {}),
                external_slots: Vec::new(),
                candidate_slot: wire::OptionalCounter::Absent(wire::Empty {}),
                polymer_family: wire::OptionalText::Absent(wire::Empty {}),
                target_object_id: wire::OptionalId::Absent(wire::Empty {}),
            }),
        )
        .unwrap();
    let wire::SupportInterfaceReply::Planned(planned) = reply else {
        panic!("expected Planned");
    };
    assert_eq!(
        planned.report.scope,
        wire::OptionalSupportInterfaceScope::Value(wire::SupportInterfaceScope::PerObject)
    );
    assert_eq!(planned.report.skipped_objects.len(), 1);
    assert_eq!(
        s(&planned.report.skipped_objects[0].reason_code),
        "MultiPolymerNoSharedRelease"
    );

    let g_cuj2 = wire_guard(&session);
    run_session_op(
        &mut session,
        2,
        wire::SessionOperation::Transaction(wire::GuardedBatch {
            guard: g_cuj2,
            batch: wire::Batch {
                version: wire::VERSION as u16,
                label: planned.undo_label,
                commands: planned.commands,
            },
        }),
    );

    let eval = evaluate_support_interface(session.snapshot().state(), None, None, &[]);
    assert_eq!(eval.status, wire::SupportInterfaceStatus::Partial);
    assert_eq!(eval.eligible_uncovered_count, 0);
}

// ---------------------------------------------------------------------------
// 7. Engine Preconditions, Wipe Tower No-Clearance, Zero-Layer Weld, Clear No-op
// ---------------------------------------------------------------------------

#[test]
fn preconditions_and_wipe_tower_exclusion_block_apply_and_surface_conflicts() {
    let base_filaments = json!([
        phys_filament(
            "0c792039-0d6d-4a46-93e8-2bbf4ca9af1e",
            "PLA",
            "PLA",
            0,
            json!({ "hot_plate_temp": "55" }),
            None
        ),
        phys_filament(
            "1c792039-0d6d-4a46-93e8-2bbf4ca9af1e",
            "PETG",
            "PETG",
            1,
            json!({ "hot_plate_temp": "75" }),
            None
        )
    ]);
    let objs = json!([
        make_object(
            "60c4270b-c049-442a-8313-7564f4cad7ce",
            "Obj 1",
            "0c792039-0d6d-4a46-93e8-2bbf4ca9af1e",
            60.0,
            60.0,
            json!({})
        ),
        make_object(
            "70c4270b-c049-442a-8313-7564f4cad7ce",
            "Obj 2",
            "0c792039-0d6d-4a46-93e8-2bbf4ca9af1e",
            140.0,
            60.0,
            json!({})
        )
    ]);

    for (extra, expected_code) in [
        (json!({ "spiral_mode": "1" }), "SpiralModeConflict"),
        (
            json!({ "print_sequence": "by object" }),
            "PrintSequenceByObjectConflict",
        ),
        (
            json!({ "use_relative_e_distances": "0" }),
            "UseRelativeEDistancesRequired",
        ),
        (json!({ "raft_layers": "2" }), "RaftWeldConflict"),
        (json!({ "wave_overhangs": "1" }), "WaveOverhangsConflict"),
        (
            json!({ "bed_exclude_area": ["0x0", "271x0", "271x271", "0x271"] }),
            "WipeTowerNoClearance",
        ),
    ] {
        let (state, assets) = build_state_and_assets(
            u1_config(extra),
            None,
            None,
            base_filaments.clone(),
            json!([]),
            json!([make_plate(
                "078bfd75-9aa9-410f-816e-690593e4a91f",
                0,
                objs.clone()
            )]),
        );
        let reply = plan_apply_support_interface(
            &state,
            &assets,
            None,
            1,
            "h",
            None,
            &[],
            None,
            None,
            None,
        );
        assert!(
            matches!(reply, wire::SupportInterfaceReply::Refused(ref r) if s(&r.reason_code) == expected_code),
            "expected {expected_code}, got {reply:?}"
        );
    }

    // ZeroInterfaceLayersWeld conflict detection
    let (weld_state, _) = build_state_and_assets(
        u1_config(json!({
            "enable_support": "1",
            "support_interface_filament": "2",
            "support_top_z_distance": "0",
            "support_bottom_z_distance": "0",
            "support_interface_top_layers": "0"
        })),
        None,
        None,
        base_filaments.clone(),
        json!([]),
        json!([make_plate(
            "078bfd75-9aa9-410f-816e-690593e4a91f",
            0,
            objs.clone()
        )]),
    );
    let weld_eval = evaluate_support_interface(&weld_state, None, None, &[]);
    assert_eq!(weld_eval.status, wire::SupportInterfaceStatus::Conflict);
    assert!(
        weld_eval
            .conflicts
            .iter()
            .any(|c| s(&c.code) == "ZeroInterfaceLayersWeld")
    );

    // Clear on already-off project is an exact no-op (never turns enable_support ON).
    let (off_state, _) = build_state_and_assets(
        u1_config(json!({ "enable_support": "0" })),
        None,
        None,
        base_filaments,
        json!([]),
        json!([make_plate("078bfd75-9aa9-410f-816e-690593e4a91f", 0, objs)]),
    );
    let noop = plan_clear_support_interface(&off_state, 1, "h", None, true);
    let wire::SupportInterfaceReply::Planned(p) = noop else {
        panic!("expected Planned");
    };
    assert!(p.commands.is_empty());
}

// ---------------------------------------------------------------------------
// 8. 10-Object Painted Plate Performance Check (< 1 ms in release)
// ---------------------------------------------------------------------------

#[test]
fn ten_object_painted_plate_evaluates_fast_without_mesh_decoding() {
    let mut objs = Vec::new();
    for i in 0..10 {
        let mut obj = make_object(
            &format!("60c4270b-c049-442a-8313-7564f4cad7c{i:x}"),
            &format!("Painted Part {i}"),
            "0c792039-0d6d-4a46-93e8-2bbf4ca9af1e",
            (i as f64) * 24.0 + 10.0,
            50.0,
            json!({}),
        );
        obj["volumes"][0]["annotations"]["color"] = json!([
            { "triangles": [0, 1, 2, 3, 4, 5], "value": "0c792039-0d6d-4a46-93e8-2bbf4ca9af1e" }
        ]);
        objs.push(obj);
    }
    let (state, _assets) = build_state_and_assets(
        u1_config(json!({})),
        None,
        None,
        json!([
            phys_filament(
                "0c792039-0d6d-4a46-93e8-2bbf4ca9af1e",
                "PLA",
                "PLA",
                0,
                json!({ "hot_plate_temp": "55" }),
                None
            ),
            phys_filament(
                "1c792039-0d6d-4a46-93e8-2bbf4ca9af1e",
                "PETG",
                "PETG",
                1,
                json!({ "hot_plate_temp": "75" }),
                None
            )
        ]),
        json!([]),
        json!([make_plate(
            "078bfd75-9aa9-410f-816e-690593e4a91f",
            0,
            Json::Array(objs)
        )]),
    );

    let iters = 25u32;
    let start = Instant::now();
    for _ in 0..iters {
        let rep = evaluate_support_interface(&state, None, None, &[]);
        assert_eq!(rep.status, wire::SupportInterfaceStatus::Off);
    }
    let per_call = start.elapsed() / iters;
    let ceiling_ms = if cfg!(debug_assertions) { 15 } else { 1 };
    assert!(
        per_call.as_millis() <= ceiling_ms,
        "10-object painted evaluation took {:?} per call (limit {ceiling_ms} ms)",
        per_call
    );
}

#[test]
fn golden_support_interface_vectors_match_rust_codec_and_preset_matcher() {
    let raw = include_str!("../../../../testdata/cross-platform/support-interface-vectors.json");
    let data: Json = serde_json::from_str(raw).unwrap();
    for case in data["presetMatchCases"].as_array().unwrap() {
        let name = case["name"].as_str().unwrap();
        let req_str = case["request"].as_str().unwrap();
        let expected_str = case["expected"].as_str().unwrap();
        let req = wire::decode_filament_preset_match_request(req_str).unwrap();
        let reply = orcaxr_project::settings::catalog::match_filament_preset_wire(&req);
        let actual_str = wire::encode_filament_preset_match_reply(&reply).unwrap();
        assert_eq!(
            actual_str, expected_str,
            "preset match vector failed: {name}"
        );
    }
    for req_val in data["sampleRequests"].as_array().unwrap() {
        let req_str = req_val.as_str().unwrap();
        let decoded = wire::decode_support_interface_request(req_str).unwrap();
        let reencoded = wire::encode_support_interface_request(&decoded).unwrap();
        assert_eq!(reencoded, req_str);
    }
}
