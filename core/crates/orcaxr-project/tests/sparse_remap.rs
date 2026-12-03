//! Single-extruder sparse-slot auto-remap tests in Rust (`orcaxr_project`).
use orcaxr_contracts::canonical::{Value, parse};
use orcaxr_project::{
    assets::AssetRepository,
    ids::{AssetId, FilamentId, PhysicalFilamentId, PlateId},
    mesh,
    model::*,
    slicing::{
        plate::{ProjectionOptions, project_plate, project_plate_with_options},
        preflight::{
            BuildVolume, Code, Constraints, Limits, PrinterCapability, ToolConstraints,
            preflight_candidate,
        },
        sparse_remap::SINGLE_EXTRUDER_REMAP_DETAIL_CODE,
    },
    validation::{Severity, TimestampPolicy, V8Timestamps, timestamp},
};
use std::{collections::BTreeMap, sync::Arc};

fn utc() -> impl TimestampPolicy<Error = ()> {
    V8Timestamps::new(
        timestamp::V8IntegerMode::Smi32,
        |local: timestamp::LocalDateTime| Ok::<_, ()>(local.civil_milliseconds()),
    )
}

fn units(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

fn sparse_fixture() -> (ProjectState, AssetRepository, PlateId, PhysicalFilamentId) {
    let corpus: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../testdata/cross-platform/slice-preflight-vectors.json"
    ))
    .unwrap();
    let base = corpus["cases"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["name"] == "sparse-single-extruder-remap-pass")
        .expect("sparse-single-extruder-remap-pass vector must exist");
    let mut state =
        ProjectState::from_value(parse(base["stateJson"].as_str().unwrap()).unwrap()).unwrap();
    let plate_id = PlateId::try_from_str(base["plateId"].as_str().unwrap()).unwrap();
    let slot2_id = PhysicalFilamentId::try_from_str("import:preflight:physical2").unwrap();

    // Enrich state.config with single-extruder nozzle_diameter + multi-slot filament vectors.
    let Value::Object(mut cfg) = state.config.value().clone() else {
        panic!("config must be an object");
    };
    cfg.insert(units("nozzle_diameter"), Value::String(units("0.4")));
    cfg.insert(
        units("filament_colour"),
        Value::String(units("#FF0000;#0000FF;#00FF00")),
    );
    cfg.insert(
        units("nozzle_temperature"),
        Value::Array(vec![
            Value::String(units("220")),
            Value::String(units("245")),
            Value::String(units("215")),
        ]),
    );
    cfg.insert(
        units("filament_flow_ratio"),
        Value::Array(vec![
            Value::String(units("0.98")),
            Value::String(units("0.95")),
            Value::String(units("1.02")),
        ]),
    );
    cfg.insert(
        units("filament_max_volumetric_speed"),
        Value::Array(vec![
            Value::String(units("21")),
            Value::String(units("12")),
            Value::String(units("15")),
        ]),
    );
    cfg.insert(
        units("flush_volumes_matrix"),
        Value::Array(vec![Value::String(units("100")); 9]),
    );
    cfg.insert(
        units("flush_volumes_vector"),
        Value::Array(vec![
            Value::String(units("140")),
            Value::String(units("140")),
            Value::String(units("120")),
            Value::String(units("120")),
            Value::String(units("90")),
            Value::String(units("110")),
        ]),
    );
    state.config = ConfigMap::from_value(Value::Object(cfg)).unwrap();

    let mut assets = AssetRepository::new();
    for entry in base["assets"].as_array().unwrap() {
        let descriptor = parse(entry["descriptorJson"].as_str().unwrap()).unwrap();
        let bytes: Vec<u8> = entry["bytes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|b| b.as_u64().unwrap() as u8)
            .collect();
        assets.put(&descriptor, &bytes).unwrap();
    }
    (state, assets, plate_id, slot2_id)
}

fn limits() -> Limits {
    Limits {
        mesh: mesh::Limits {
            asset_bytes: 64 * 1024 * 1024,
            vertices: 1_000_000,
            indices: 3_000_000,
        },
        assets: 256,
        vertex_visits: 10_000_000,
    }
}

#[test]
fn single_extruder_projection_remaps_sparse_slot_and_preserves_vectors() {
    let (state, assets, plate_id, slot2_id) = sparse_fixture();
    let snap = assets.capture_internal();
    let projection = project_plate(
        &state,
        &plate_id,
        |id: &AssetId| snap.peek(id).is_some(),
        &mut utc(),
    )
    .unwrap();

    let notice = projection
        .sparse_filament_remap
        .as_ref()
        .expect("expected single-extruder sparse remap");
    assert_eq!(notice.filament_id, slot2_id);
    assert_eq!(notice.from_tool_id, 2.0);
    assert_eq!(notice.to_tool_id, 0.0);

    let projected = projection.project.state();
    assert_eq!(projected.printer.tool_count.get(), 1.0);
    assert_eq!(projected.filaments.physical.len(), 1);
    assert!(projected.filaments.mixed.is_empty());
    assert_eq!(projected.filaments.physical[0].id, slot2_id);
    assert_eq!(projected.filaments.physical[0].tool_id.get(), 0.0);
    assert_eq!(
        String::from_utf16_lossy(projected.filaments.physical[0].color.units()),
        "#00FF00"
    );

    let Value::Object(cfg) = projected.config.value() else {
        panic!("config must be an object");
    };
    assert_eq!(
        cfg.get(&units("nozzle_temperature")),
        Some(&Value::Array(vec![Value::Number(215.0)]))
    );
    assert_eq!(
        cfg.get(&units("filament_flow_ratio")),
        Some(&Value::Array(vec![Value::String(units("1.02"))]))
    );
    assert_eq!(
        cfg.get(&units("filament_max_volumetric_speed")),
        Some(&Value::Array(vec![Value::String(units("15"))]))
    );
    assert_eq!(
        cfg.get(&units("filament_colour")),
        Some(&Value::String(units("#00FF00")))
    );
    assert_eq!(
        cfg.get(&units("flush_volumes_matrix")),
        Some(&Value::Array(vec![Value::String(units("0"))]))
    );
    assert_eq!(
        cfg.get(&units("flush_volumes_vector")),
        Some(&Value::Array(vec![
            Value::String(units("90")),
            Value::String(units("110")),
        ]))
    );
}

#[test]
fn multi_extruder_projection_never_remaps_sparse_slot() {
    let (mut state, assets, plate_id, _) = sparse_fixture();
    let Value::Object(mut cfg) = state.config.value().clone() else {
        panic!("config must be an object");
    };
    cfg.insert(
        units("nozzle_diameter"),
        Value::Array(vec![Value::String(units("0.4")); 4]),
    );
    state.config = ConfigMap::from_value(Value::Object(cfg)).unwrap();

    let snap = assets.capture_internal();
    let projection = project_plate(
        &state,
        &plate_id,
        |id: &AssetId| snap.peek(id).is_some(),
        &mut utc(),
    )
    .unwrap();
    assert!(projection.sparse_filament_remap.is_none());
    assert_eq!(projection.project.state().filaments.physical.len(), 3);
    assert_eq!(
        projection.project.state().filaments.physical[2]
            .tool_id
            .get(),
        2.0
    );
}

#[test]
fn explicit_physical_tool_count_option_controls_remap_without_guessing() {
    let (mut state, assets, plate_id, _) = sparse_fixture();
    let Value::Object(mut cfg) = state.config.value().clone() else {
        panic!("config must be an object");
    };
    cfg.remove(&units("nozzle_diameter"));
    state.config = ConfigMap::from_value(Value::Object(cfg)).unwrap();

    let snap = assets.capture_internal();
    let no_guess = project_plate(
        &state,
        &plate_id,
        |id: &AssetId| snap.peek(id).is_some(),
        &mut utc(),
    )
    .unwrap();
    assert!(no_guess.sparse_filament_remap.is_none());
    assert_eq!(no_guess.project.state().filaments.physical.len(), 3);

    let explicit = project_plate_with_options(
        &state,
        &plate_id,
        ProjectionOptions {
            physical_tool_count: Some(1.0),
        },
        |id: &AssetId| snap.peek(id).is_some(),
        &mut utc(),
    )
    .unwrap();
    assert!(explicit.sparse_filament_remap.is_some());
    assert_eq!(explicit.project.state().filaments.physical.len(), 1);
    assert_eq!(
        explicit.project.state().filaments.physical[0].tool_id.get(),
        0.0
    );
}

#[test]
fn preflight_emits_warning_and_enforces_tool0_constraints_for_sparse_plate() {
    let (state, assets, plate_id, _) = sparse_fixture();
    let data = ProjectData::new(state).unwrap();
    let snap = assets.capture_internal();

    let ok_constraints = Constraints {
        build_volume: Some(BuildVolume {
            min_x_mm: 0.0,
            max_x_mm: 250.0,
            min_y_mm: 0.0,
            max_y_mm: 250.0,
            min_z_mm: Some(0.0),
            max_z_mm: 250.0,
        }),
        printer: Some(PrinterCapability {
            physical_tool_count: 1.0,
            max_total_filaments: None,
        }),
        tools: vec![Some(ToolConstraints {
            nozzle_diameter_mm: Some(0.4),
            supported_materials: Some(vec![Text::from_utf8("PLA")]),
            min_hotend_temperature_c: Some(190.0),
            max_hotend_temperature_c: Some(240.0),
        })],
        ..Default::default()
    };

    let result = preflight_candidate(
        &data,
        &mut utc(),
        &snap,
        &plate_id,
        &ok_constraints,
        limits(),
        || false,
    )
    .unwrap();
    assert!(result.can_slice);
    assert_eq!(result.blocking_count, 0);
    let remap_issue = result
        .issues
        .iter()
        .find(|i| i.code == Code::FilamentToolOutOfRange)
        .expect("expected non-blocking remap disclosure warning");
    assert_eq!(remap_issue.severity, Severity::Warning);
    assert_eq!(
        remap_issue
            .detail
            .as_ref()
            .map(|d| String::from_utf16_lossy(d.units())),
        Some(SINGLE_EXTRUDER_REMAP_DETAIL_CODE.to_owned())
    );

    // Multi-filament plate on 1-tool printer stays blocked.
    let mut multi_state = data.state().clone();
    let mut plate = (*multi_state.plates[0]).clone();
    let mut obj = (*plate.objects[0]).clone();
    let mut vol = (*obj.volumes[0]).clone();
    vol.filament_id = Some(FilamentId::from(
        multi_state.filaments.physical[0].id.clone(),
    ));
    obj.volumes = List::from(vec![Arc::new(vol)]);
    plate.objects = List::from(vec![Arc::new(obj)]);
    multi_state.plates = List::from(vec![Arc::new(plate)]);
    let multi_data = ProjectData::new(multi_state).unwrap();

    let blocked = preflight_candidate(
        &multi_data,
        &mut utc(),
        &snap,
        &plate_id,
        &ok_constraints,
        limits(),
        || false,
    )
    .unwrap();
    assert!(!blocked.can_slice);
    let error = blocked
        .issues
        .iter()
        .find(|i| i.code == Code::FilamentToolOutOfRange)
        .expect("expected blocking tool-out-of-range error");
    assert_eq!(error.severity, Severity::Error);
    assert!(error.detail.is_none());
}

#[test]
fn conflicting_slot_config_override_prevents_sparse_remap() {
    let (mut state, assets, plate_id, _) = sparse_fixture();
    let mut plate = (*state.plates[0]).clone();
    let mut obj = (*plate.objects[0]).clone();
    obj.config = ConfigMap::from_value(Value::Object(BTreeMap::from([(
        units("support_interface_filament"),
        Value::String(units("2")),
    )])))
    .unwrap();
    plate.objects = List::from(vec![Arc::new(obj)]);
    state.plates = List::from(vec![Arc::new(plate)]);

    let snap = assets.capture_internal();
    let projection = project_plate(
        &state,
        &plate_id,
        |id: &AssetId| snap.peek(id).is_some(),
        &mut utc(),
    )
    .unwrap();
    assert!(projection.sparse_filament_remap.is_none());
    assert_eq!(projection.project.state().filaments.physical.len(), 3);
}
