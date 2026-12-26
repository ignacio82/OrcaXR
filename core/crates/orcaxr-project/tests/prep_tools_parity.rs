//! Integration tests for Phase 2 preparation tools:
//! - Auto-Orient (`PlacementRequest::AutoOrient`)
//! - Planar Cut (`PlanarCutRequest`, `PlanarCutStage`, connectors, paint confirmation, undo/redo)
//! - Variable Layer Height conflict diagnostics (`check_layer_height_conflicts`)

use orcaxr_contracts::{
    canonical::{Value as CanonicalValue, parse},
    project_intent_types as wire,
};
use orcaxr_project::{
    assets::*,
    history::*,
    ids::{EntityId, ObjectId},
    layer_heights::{LayerHeightConflict, check_layer_height_conflicts},
    model::*,
    selection::*,
    session::*,
    validation::*,
};
use serde_json::Value;
use std::collections::BTreeMap;
use std::sync::Arc;

fn fixture() -> Value {
    serde_json::from_str(include_str!(
        "../../../../testdata/cross-platform/placement-vectors.json"
    ))
    .unwrap()
}

fn utc() -> impl TimestampPolicy<Error = ()> {
    V8Timestamps::new(
        timestamp::V8IntegerMode::Smi32,
        |local: timestamp::LocalDateTime| Ok::<_, ()>(local.civil_milliseconds()),
    )
}

fn u16s(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

fn open_fixture_session() -> (
    ProjectSession<impl TimestampPolicy<Error = ()>>,
    ProjectState,
) {
    let f = fixture();
    let state = ProjectState::from_value(parse(f["stateJson"].as_str().unwrap()).unwrap()).unwrap();
    let project =
        ValidatedProject::new(ProjectData::new(state.clone()).unwrap(), &mut utc()).unwrap();
    let mut assets = AssetRepository::new();
    for asset in f["assets"].as_array().unwrap() {
        let bytes: Vec<u8> = asset["bytes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|b| b.as_u64().unwrap() as u8)
            .collect();
        assets
            .put(
                &parse(asset["descriptorJson"].as_str().unwrap()).unwrap(),
                &bytes,
            )
            .unwrap();
    }
    let mut session = ProjectSession::new(
        project,
        SelectionStore::default(),
        assets,
        utc(),
        HistoryOptions::default(),
        [1, 2, 3, 4],
    )
    .unwrap();
    session
        .configure_staging(StagingLimits {
            max_resources: 8,
            max_units: 16 * 1024 * 1024,
            max_commands: 8,
            max_asset_bytes: 64 * 1024 * 1024,
        })
        .unwrap();
    let hello = wire::encode_session_request(&wire::SessionRequest {
        protocol_version: wire::SESSION_VERSION as u64,
        generation: vec![1, 2, 3, 4],
        request_id: 1,
        operation: wire::SessionOperation::Hello(wire::Hello {
            min_protocol_version: wire::SESSION_VERSION as u64,
            max_protocol_version: wire::SESSION_VERSION as u64,
            project_schema_version: 1,
            intent_version: wire::VERSION as u64,
        }),
    })
    .unwrap();
    assert!(matches!(session.submit(&hello), Submission::Ready(_)));
    (session, state)
}

fn run_session_op<P: TimestampPolicy<Error = ()>>(
    session: &mut ProjectSession<P>,
    request_id: u64,
    operation: wire::SessionOperation,
) {
    let text = wire::encode_session_request(&wire::SessionRequest {
        protocol_version: wire::SESSION_VERSION as u64,
        generation: vec![1, 2, 3, 4],
        request_id,
        operation,
    })
    .unwrap();
    match session.submit(&text) {
        Submission::Queued { .. } => {
            let resp = session.run_next().unwrap();
            let decoded = wire::decode_session_reply(resp.wire()).unwrap();
            assert!(
                matches!(decoded.result, wire::SessionResult::Acknowledged(_)),
                "Unexpected result: {:?}",
                decoded.result
            );
        }
        Submission::Ready(resp) => {
            panic!("Expected queued submission, got ready: {}", resp.wire());
        }
    }
}

#[test]
fn auto_orient_plans_valid_transform_and_refuses_invalid_selections() {
    let (session, state) = open_fixture_session();
    let first_instance_id = state.plates[0].objects[0].instances[0]
        .id
        .as_utf16()
        .to_vec();

    let reply = session
        .plan_placement(&wire::PlacementRequest::AutoOrient(
            wire::PlacementSelection {
                instance_ids: vec![first_instance_id.clone()],
            },
        ))
        .unwrap();
    match reply {
        wire::PlacementReply::Plan(plan) => {
            assert_eq!(plan.changes.len(), 1);
            let change = &plan.changes[0];
            assert_eq!(change.instance_id, first_instance_id);
            assert_eq!(change.transform.rotation.len(), 4);
            let q_norm: f64 = change
                .transform
                .rotation
                .iter()
                .map(|v| v * v)
                .sum::<f64>()
                .sqrt();
            assert!((q_norm - 1.0).abs() < 1e-6);
            assert!(
                change
                    .transform
                    .translation_mm
                    .iter()
                    .all(|v| v.is_finite())
            );
        }
        wire::PlacementReply::Refused(r) => {
            panic!("Expected AutoOrient plan, got refusal: {:?}", r.code);
        }
    }

    let empty_reply = session
        .plan_placement(&wire::PlacementRequest::AutoOrient(
            wire::PlacementSelection {
                instance_ids: Vec::new(),
            },
        ))
        .unwrap();
    assert!(matches!(
        empty_reply,
        wire::PlacementReply::Refused(wire::PlacementRefusal {
            code: wire::PlacementRefusalCode::EmptySelection,
            ..
        })
    ));

    let dup_reply = session
        .plan_placement(&wire::PlacementRequest::AutoOrient(
            wire::PlacementSelection {
                instance_ids: vec![first_instance_id.clone(), first_instance_id],
            },
        ))
        .unwrap();
    assert!(matches!(
        dup_reply,
        wire::PlacementReply::Refused(wire::PlacementRefusal {
            code: wire::PlacementRefusalCode::DuplicateInstance,
            ..
        })
    ));
}

#[test]
fn planar_cut_splits_to_parts_and_objects_with_connectors_and_undo_redo() {
    let (mut session, state) = open_fixture_session();
    let object = &state.plates[0].objects[0];
    let instance_id = object.instances[0].id.as_utf16().to_vec();
    let volume_id = object.volumes[0].id.as_utf16().to_vec();

    let drop_reply = session
        .plan_placement(&wire::PlacementRequest::DropToBed(
            wire::PlacementSelection {
                instance_ids: vec![instance_id],
            },
        ))
        .unwrap();
    let min_z = match drop_reply {
        wire::PlacementReply::Plan(plan) => plan.drops[0].min_z_before_mm,
        _ => panic!("Expected drop plan"),
    };
    let cut_z = min_z + 5.0;

    // 1. Prepare cut without connectors
    let guard = session.capture_guard().unwrap();
    let base_cut = session
        .planar_cut(
            &guard,
            &wire::PlanarCutRequest {
                volume_id: volume_id.clone(),
                z_mm: cut_z,
                normal: vec![0.0, 0.0, 1.0],
                keep_upper: true,
                keep_lower: true,
                place_upper_on_cut: false,
                place_lower_on_cut: false,
                confirm_clear_paint: false,
                connectors: Vec::new(),
            },
        )
        .unwrap();
    let base_preview = match base_cut.reply() {
        wire::PlanarCutReply::Prepared(p) => p,
        wire::PlanarCutReply::Refused(r) => panic!("Cut refused: {:?}", r.code),
    };
    assert_eq!(base_preview.parts.len(), 2);
    assert!(base_preview.parts[0].triangle_count > 0);
    assert!(base_preview.parts[1].triangle_count > 0);
    assert!(base_preview.contour_loop_count >= 1);

    // 2. Prepare cut with Plug, Dowel, and Snap connectors
    let conn_cut = session
        .planar_cut(
            &guard,
            &wire::PlanarCutRequest {
                volume_id: volume_id.clone(),
                z_mm: cut_z,
                normal: vec![0.0, 0.0, 1.0],
                keep_upper: true,
                keep_lower: true,
                place_upper_on_cut: true,
                place_lower_on_cut: false,
                confirm_clear_paint: false,
                connectors: vec![
                    wire::CutConnectorSpec {
                        kind: wire::CutConnectorKind::Plug,
                        shape: wire::CutConnectorShape::Circle,
                        depth_mm: 3.0,
                        size_mm: 4.0,
                        tolerance_mm: 0.15,
                        offset_x_mm: 0.0,
                        offset_y_mm: 0.0,
                    },
                    wire::CutConnectorSpec {
                        kind: wire::CutConnectorKind::Dowel,
                        shape: wire::CutConnectorShape::Hexagon,
                        depth_mm: 3.0,
                        size_mm: 4.0,
                        tolerance_mm: 0.15,
                        offset_x_mm: 2.0,
                        offset_y_mm: 0.0,
                    },
                    wire::CutConnectorSpec {
                        kind: wire::CutConnectorKind::Snap,
                        shape: wire::CutConnectorShape::Square,
                        depth_mm: 3.0,
                        size_mm: 4.0,
                        tolerance_mm: 0.15,
                        offset_x_mm: -2.0,
                        offset_y_mm: 0.0,
                    },
                ],
            },
        )
        .unwrap();
    let conn_preview = match conn_cut.reply() {
        wire::PlanarCutReply::Prepared(p) => p,
        wire::PlanarCutReply::Refused(r) => panic!("Connector cut refused: {:?}", r.code),
    };
    assert!(conn_preview.parts[0].triangle_count > base_preview.parts[0].triangle_count);
    assert!(conn_preview.parts[1].triangle_count > base_preview.parts[1].triangle_count);

    // 3. Stage and commit CutToParts
    let initial_vol_count = session.snapshot().state().plates[0].objects[0]
        .volumes
        .len();
    let staged_handle = session
        .stage_planar_cut(
            &conn_cut,
            &wire::PlanarCutStage {
                volume_ids: vec![
                    u16s("import:cut:vol-lower-1"),
                    u16s("import:cut:vol-upper-1"),
                ],
                asset_ids: vec![
                    u16s("import:cut:asset-lower-1"),
                    u16s("import:cut:asset-upper-1"),
                ],
                objects: wire::OptionalSeparatedObjects::Absent(wire::Empty {}),
            },
        )
        .unwrap();

    run_session_op(
        &mut session,
        2,
        wire::SessionOperation::ExecuteStaged(wire::StagedReference {
            staged_id: staged_handle,
        }),
    );
    assert_eq!(
        session.snapshot().state().plates[0].objects[0]
            .volumes
            .len(),
        initial_vol_count + 1
    );

    // Undo CutToParts
    let snap = session.snapshot();
    let wire_guard = wire::SessionGuard {
        project_id: snap.state().id.as_utf16().to_vec(),
        revision: snap.revision(),
        semantic_hash: u16s(snap.hash()),
        asset_fingerprint: u16s(session.assets().bundle_fingerprint()),
        history_revision: session.history_revision(),
    };
    run_session_op(&mut session, 3, wire::SessionOperation::Undo(wire_guard));
    assert_eq!(
        session.snapshot().state().plates[0].objects[0]
            .volumes
            .len(),
        initial_vol_count
    );

    // 4. Stage and commit CutToObjects
    let guard2 = session.capture_guard().unwrap();
    let obj_cut = session
        .planar_cut(
            &guard2,
            &wire::PlanarCutRequest {
                volume_id: volume_id.clone(),
                z_mm: cut_z,
                normal: vec![0.0, 0.0, 1.0],
                keep_upper: true,
                keep_lower: true,
                place_upper_on_cut: false,
                place_lower_on_cut: false,
                confirm_clear_paint: false,
                connectors: Vec::new(),
            },
        )
        .unwrap();
    let initial_obj_count = session.snapshot().state().plates[0].objects.len();
    let inst_count = session.snapshot().state().plates[0].objects[0]
        .instances
        .len();
    let new_inst_ids: Vec<Vec<u16>> = (0..inst_count)
        .map(|i| u16s(&format!("import:cut:inst-sep-{i}")))
        .collect();
    let obj_handle = session
        .stage_planar_cut(
            &obj_cut,
            &wire::PlanarCutStage {
                volume_ids: vec![
                    u16s("import:cut:vol-lower-2"),
                    u16s("import:cut:vol-upper-2"),
                ],
                asset_ids: vec![
                    u16s("import:cut:asset-lower-2"),
                    u16s("import:cut:asset-upper-2"),
                ],
                objects: wire::OptionalSeparatedObjects::Value(vec![wire::SeparatedObject {
                    source_volume_id: u16s("import:cut:vol-upper-2"),
                    object_id: u16s("import:cut:obj-sep-1"),
                    instance_ids: new_inst_ids,
                }]),
            },
        )
        .unwrap();
    run_session_op(
        &mut session,
        4,
        wire::SessionOperation::ExecuteStaged(wire::StagedReference {
            staged_id: obj_handle,
        }),
    );
    assert_eq!(
        session.snapshot().state().plates[0].objects.len(),
        initial_obj_count + 1
    );
}

#[test]
fn planar_cut_requires_confirmation_when_painted_facets_are_bisected() {
    let f = fixture();
    let mut state =
        ProjectState::from_value(parse(f["stateJson"].as_str().unwrap()).unwrap()).unwrap();
    let mut assets = AssetRepository::new();
    for asset in f["assets"].as_array().unwrap() {
        let bytes: Vec<u8> = asset["bytes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|b| b.as_u64().unwrap() as u8)
            .collect();
        assets
            .put(
                &parse(asset["descriptorJson"].as_str().unwrap()).unwrap(),
                &bytes,
            )
            .unwrap();
    }

    let tri_count = state.plates[0].objects[0].volumes[0]
        .source
        .triangle_count
        .get() as usize;
    let painted_tris: Vec<CanonicalValue> = (0..tri_count)
        .map(|t| CanonicalValue::Number(t as f64))
        .collect();
    let mut entry = BTreeMap::new();
    entry.insert(
        u16s("value"),
        CanonicalValue::String(state.filaments.physical[0].id.as_utf16().to_vec()),
    );
    entry.insert(u16s("triangles"), CanonicalValue::Array(painted_tris));
    let mut plates = state.plates.to_vec();
    let plate = Arc::make_mut(&mut plates[0]);
    let mut objects = plate.objects.to_vec();
    let obj = Arc::make_mut(&mut objects[0]);
    let mut volumes = obj.volumes.to_vec();
    let vol = Arc::make_mut(&mut volumes[0]);
    let mut ann = (*vol.annotations).clone();
    ann.color = Assignments::from_value(CanonicalValue::Array(vec![CanonicalValue::Object(entry)]))
        .unwrap();
    vol.annotations = Arc::new(ann);
    obj.volumes = volumes.into();
    plate.objects = objects.into();
    state.plates = plates.into();

    let volume_id = state.plates[0].objects[0].volumes[0].id.as_utf16().to_vec();

    let instance_id = state.plates[0].objects[0].instances[0]
        .id
        .as_utf16()
        .to_vec();
    let min_z = match orcaxr_project::placement::reply(
        &state,
        &assets,
        &wire::PlacementRequest::DropToBed(wire::PlacementSelection {
            instance_ids: vec![instance_id],
        }),
    ) {
        wire::PlacementReply::Plan(p) => p.drops[0].min_z_before_mm,
        _ => 0.0,
    };
    let cut_z = min_z + 5.0;

    let unconfirmed = orcaxr_project::cut::prepare(
        &state,
        &assets,
        &wire::PlanarCutRequest {
            volume_id: volume_id.clone(),
            z_mm: cut_z,
            normal: vec![0.0, 0.0, 1.0],
            keep_upper: true,
            keep_lower: true,
            place_upper_on_cut: false,
            place_lower_on_cut: false,
            confirm_clear_paint: false,
            connectors: Vec::new(),
        },
    );
    assert!(matches!(
        unconfirmed.reply(),
        wire::PlanarCutReply::Refused(wire::PlanarCutRefusal {
            code: wire::PlanarCutRefusalCode::PaintConfirmationRequired,
            ..
        })
    ));

    let confirmed = orcaxr_project::cut::prepare(
        &state,
        &assets,
        &wire::PlanarCutRequest {
            volume_id,
            z_mm: cut_z,
            normal: vec![0.0, 0.0, 1.0],
            keep_upper: true,
            keep_lower: true,
            place_upper_on_cut: false,
            place_lower_on_cut: false,
            confirm_clear_paint: true,
            connectors: Vec::new(),
        },
    );
    match confirmed.reply() {
        wire::PlanarCutReply::Prepared(p) => assert!(p.clears_paint),
        wire::PlanarCutReply::Refused(r) => panic!("Unexpected refusal: {:?}", r.code),
    }
}

#[test]
fn variable_layer_height_conflict_diagnostics_detect_all_three_cases() {
    let f = fixture();
    let mut state =
        ProjectState::from_value(parse(f["stateJson"].as_str().unwrap()).unwrap()).unwrap();
    let object_id: ObjectId = state.plates[0].objects[0].id.clone();

    assert!(check_layer_height_conflicts(&state, &object_id).is_empty());

    let mut plates = state.plates.to_vec();
    let plate = Arc::make_mut(&mut plates[0]);
    plate.wipe_tower = Some(Arc::new(WipeTowerState {
        enabled: true,
        position_mm: [Number::new(100.0).unwrap(), Number::new(100.0).unwrap()],
        rotation_deg: Number::new(0.0).unwrap(),
        filament_id: None,
        no_sparse_layers: None,
        extra: ExtraFields::default(),
    }));
    let mut objects = plate.objects.to_vec();
    let obj = Arc::make_mut(&mut objects[0]);
    obj.layer_height_profile = Some(List::from(vec![
        Number::new(0.0).unwrap(),
        Number::new(0.2).unwrap(),
        Number::new(10.0).unwrap(),
        Number::new(0.12).unwrap(),
    ]));

    let mut range_cfg = BTreeMap::new();
    range_cfg.insert(u16s("layer_height"), CanonicalValue::Number(0.16));
    obj.layer_ranges = List::from(vec![Arc::new(LayerRange {
        id: EntityId::try_from_utf16(u16s("import:test:range-1")).unwrap(),
        min_z_mm: Number::new(2.0).unwrap(),
        max_z_mm: Number::new(5.0).unwrap(),
        config: ConfigMap::from_value(CanonicalValue::Object(range_cfg)).unwrap(),
        filament_id: None,
        extra: ExtraFields::default(),
    })]);

    let mut obj_cfg = BTreeMap::new();
    obj_cfg.insert(u16s("enable_support"), CanonicalValue::Bool(true));
    obj_cfg.insert(
        u16s("support_type"),
        CanonicalValue::String(u16s("tree(auto)")),
    );
    obj_cfg.insert(
        u16s("support_style"),
        CanonicalValue::String(u16s("tree_organic")),
    );
    obj.config = ConfigMap::from_value(CanonicalValue::Object(obj_cfg)).unwrap();
    plate.objects = objects.into();
    state.plates = plates.into();

    let conflicts = check_layer_height_conflicts(&state, &object_id);
    assert!(
        conflicts.contains(&LayerHeightConflict::HeightRangeOverride {
            min_z_mm: 2.0,
            max_z_mm: 5.0,
        })
    );
    assert!(conflicts.contains(&LayerHeightConflict::OrganicTreeSupportIncompatible));
    assert!(conflicts.contains(&LayerHeightConflict::PrimeTowerMultiObjectMismatch));
}
