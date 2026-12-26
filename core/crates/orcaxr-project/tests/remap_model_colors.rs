#![recursion_limit = "256"]

use orcaxr_contracts::canonical::parse;
use orcaxr_contracts::project_intent_types as wire;
use orcaxr_project::{
    assets::{AssetRepository, content_digest},
    filaments::usage::{UsageError, model_color_usage, volume_filament_bindings},
    history::HistoryOptions,
    ids::{FilamentId, ObjectId, PlateId},
    model::{Decode, ProjectData, ProjectState},
    selection::SelectionStore,
    session::ProjectSession,
    validation::{TimestampPolicy, V8Timestamps, ValidatedProject, timestamp},
};

fn utc() -> impl TimestampPolicy<Error = ()> {
    V8Timestamps::new(
        timestamp::V8IntegerMode::Smi32,
        |local: timestamp::LocalDateTime| Ok::<_, ()>(local.civil_milliseconds()),
    )
}

fn u(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

fn mesh_bytes() -> Vec<u8> {
    vec![0u8; 144] // 12 vertices * 3 f32 * 4 bytes = 4 triangles
}

fn asset_descriptor_json(bytes: &[u8]) -> serde_json::Value {
    serde_json::json!({
        "id": "import:asset:1",
        "kind": "mesh",
        "digest": content_digest(bytes),
        "byteLength": bytes.len(),
        "mediaType": "application/vnd.orcaxr.indexed-mesh",
        "sourceFilename": "cube.stl",
        "provenance": { "source": "import", "uri": "fixture:cube" },
        "mesh": {
            "positions": {
                "byteOffset": 0,
                "byteLength": bytes.len(),
                "componentType": "float32",
                "componentCount": 3,
                "count": 12
            },
            "triangleCount": 4
        }
    })
}

fn minimal_four_head_json(bytes: &[u8]) -> String {
    serde_json::json!({
        "schemaVersion": 1,
        "id": "import:project:remap",
        "name": "Remap Test",
        "createdAt": "2026-10-10T00:00:00.000Z",
        "updatedAt": "2026-10-10T00:00:00.000Z",
        "printer": { "toolCount": 4 },
        "config": {},
        "activePlateId": "import:plate:1",
        "plates": [
            {
                "id": "import:plate:1",
                "name": "Plate 1",
                "order": 0,
                "printable": true,
                "config": {},
                "wipeTower": {
                    "enabled": true,
                    "positionMm": [10, 10],
                    "widthMm": 30,
                    "depthMm": 20,
                    "rotationDeg": 0,
                    "filamentId": "import:filament:0"
                },
                "objects": [
                    {
                        "id": "import:object:1",
                        "name": "Cube",
                        "filamentId": "import:filament:0",
                        "config": {},
                        "volumes": [
                            {
                                "id": "import:volume:1",
                                "name": "Body",
                                "role": "model",
                                "filamentId": "import:filament:1",
                                "source": {
                                    "assetId": "import:asset:1",
                                    "meshIndex": 0,
                                    "triangleCount": 4,
                                    "topologyRevision": 1,
                                    "boundsMm": { "min": [0, 0, 0], "max": [10, 10, 10] }
                                },
                                "transform": {
                                    "translationMm": [0, 0, 0],
                                    "rotation": [0, 0, 0, 1],
                                    "scale": [1, 1, 1]
                                },
                                "annotations": {
                                    "topologyRevision": 1,
                                    "color": [{ "value": "import:filament:2", "triangles": [0, 1] }],
                                    "support": [],
                                    "seam": [],
                                    "fuzzySkin": [],
                                    "brim": [],
                                    "refinement": {
                                        "color": {
                                            "version": 2,
                                            "triangleCount": 4,
                                            "splits": [{
                                                "triangle": 2,
                                                "node": {
                                                    "kind": "split",
                                                    "splitSides": 3,
                                                    "specialSide": 0,
                                                    "children": [
                                                        { "kind": "leaf", "state": { "kind": "assigned", "value": "import:filament:0" } },
                                                        { "kind": "leaf", "state": { "kind": "assigned", "value": "import:filament:3" } },
                                                        { "kind": "leaf", "state": { "kind": "assigned", "value": "import:filament:2" } },
                                                        { "kind": "leaf", "state": { "kind": "unpainted" } }
                                                    ]
                                                }
                                            }]
                                        }
                                    }
                                },
                                "config": {}
                            }
                        ],
                        "instances": [
                            {
                                "id": "import:instance:1",
                                "printable": true,
                                "transform": { "translationMm": [0, 0, 0], "rotation": [0, 0, 0, 1], "scale": [1, 1, 1] }
                            },
                            {
                                "id": "import:instance:2",
                                "printable": true,
                                "transform": { "translationMm": [20, 0, 0], "rotation": [0, 0, 0, 1], "scale": [1, 1, 1] }
                            }
                        ],
                        "layerRanges": [
                            { "id": "import:range:1", "minZMm": 0, "maxZMm": 2, "filamentId": "import:filament:3", "config": {} }
                        ]
                    },
                    {
                        "id": "import:object:unassigned",
                        "name": "STL",
                        "config": {},
                        "volumes": [
                            {
                                "id": "import:volume:unassigned",
                                "name": "Mesh",
                                "role": "model",
                                "source": {
                                    "assetId": "import:asset:1",
                                    "meshIndex": 0,
                                    "triangleCount": 4,
                                    "topologyRevision": 1,
                                    "boundsMm": { "min": [0, 0, 0], "max": [10, 10, 10] }
                                },
                                "transform": { "translationMm": [0, 0, 0], "rotation": [0, 0, 0, 1], "scale": [1, 1, 1] },
                                "annotations": { "topologyRevision": 1, "color": [], "support": [], "seam": [], "fuzzySkin": [], "brim": [] },
                                "config": {}
                            }
                        ],
                        "instances": [
                            { "id": "import:instance:unassigned", "printable": true, "transform": { "translationMm": [40, 0, 0], "rotation": [0, 0, 0, 1], "scale": [1, 1, 1] } }
                        ],
                        "layerRanges": []
                    }
                ]
            }
        ],
        "filaments": {
            "physical": [
                { "id": "import:filament:0", "name": "Blue PLA", "toolId": 0, "material": "PLA", "color": "#0000ff", "config": {}, "enabled": true },
                { "id": "import:filament:1", "name": "Pink PLA", "toolId": 1, "material": "PLA", "color": "#ff66cc", "config": {}, "enabled": true },
                { "id": "import:filament:2", "name": "Yellow PLA", "toolId": 2, "material": "PLA", "color": "#ffff00", "config": {}, "enabled": true },
                { "id": "import:filament:3", "name": "White PLA", "toolId": 3, "material": "PLA", "color": "#ffffff", "config": {}, "enabled": true }
            ],
            "mixed": [
                {
                    "id": "import:mixed:purple",
                    "name": "Purple Mix",
                    "displayColor": "#8833cc",
                    "components": [
                        { "filamentId": "import:filament:0", "weight": 0.5 },
                        { "filamentId": "import:filament:1", "weight": 0.5 }
                    ],
                    "distribution": { "mode": "ratio" },
                    "config": {},
                    "enabled": true
                }
            ]
        },
        "sourceAssets": [
            asset_descriptor_json(bytes)
        ],
        "customGcode": [
            {
                "id": "import:gcode:1",
                "scope": "plate",
                "plateId": "import:plate:1",
                "trigger": "before-layer",
                "code": "",
                "layerEvent": { "type": "color-change", "topZMm": 1.0, "toolIndex": 1, "color": "#0000ff" }
            }
        ],
        "thumbnails": [],
        "extensionBlobs": []
    })
    .to_string()
}

fn open_session() -> ProjectSession<impl TimestampPolicy<Error = ()> + use<>> {
    let bytes = mesh_bytes();
    let json = minimal_four_head_json(&bytes);
    let state = ProjectState::from_value(parse(&json).unwrap()).unwrap();
    let project = ValidatedProject::new(ProjectData::new(state).unwrap(), &mut utc()).unwrap();
    let mut assets = AssetRepository::new();
    let asset_desc = asset_descriptor_json(&bytes).to_string();
    assets.put(&parse(&asset_desc).unwrap(), &bytes).unwrap();
    ProjectSession::new(
        project,
        SelectionStore::default(),
        assets,
        utc(),
        HistoryOptions::default(),
        [1, 2, 3, 4],
    )
    .unwrap()
}

#[test]
fn model_color_usage_reports_physical_refined_unassigned_and_plate_hints() {
    let session = open_session();
    let snap = session.snapshot();
    let hash: Vec<u16> = snap.hash().encode_utf16().collect();
    let reply = model_color_usage(
        snap.state(),
        snap.revision(),
        &hash,
        &wire::ModelColorScope::Plate(wire::PlateScope {
            plate_id: u("import:plate:1"),
        }),
    )
    .expect("usage");
    assert_eq!(reply.scope_object_count, 2);
    assert_eq!(reply.affected_instance_count, 3);
    assert_eq!(reply.remaining_filament_budget, 59); // 64 - (4 physical + 1 enabled mixed)
    assert_eq!(reply.entries.len(), 5); // f0, f1, f2, f3, None
    assert_eq!(
        reply.entries[0].filament_id,
        wire::OptionalId::Value(u("import:filament:0"))
    );
    assert!(reply.entries[0].referenced_by_wipe_tower);
    assert_eq!(reply.entries[0].layer_event_count, 1);
    assert_eq!(reply.entries[0].referenced_by_layer_event_count, 0);
    assert_eq!(reply.entries[0].painted_facet_count, 1); // refined leaf on triangle 2
    assert_eq!(reply.entries[2].painted_facet_count, 3); // 2 whole + 1 refined leaf
    assert_eq!(
        reply.entries[4].filament_id,
        wire::OptionalId::Absent(wire::Empty {})
    );

    // Selecting only 1 of 2 objects on the plate leaves the plate-wide layer event untouched
    // and reports it under `referenced_by_layer_event_count` instead of `layer_event_count`.
    let partial = model_color_usage(
        snap.state(),
        snap.revision(),
        &hash,
        &wire::ModelColorScope::Objects(vec![u("import:object:1")]),
    )
    .expect("partial usage");
    assert_eq!(partial.entries[0].layer_event_count, 0);
    assert_eq!(partial.entries[0].referenced_by_layer_event_count, 1);

    let bindings = volume_filament_bindings(
        snap.state(),
        &wire::ModelColorScope::Objects(vec![u("import:object:1"), u("import:object:unassigned")]),
    )
    .expect("bindings");
    assert_eq!(bindings.len(), 2);
    assert_eq!(
        bindings[0],
        (u("import:volume:1"), Some(u("import:filament:1")))
    );
    assert_eq!(bindings[1], (u("import:volume:unassigned"), None));

    assert!(matches!(
        model_color_usage(
            snap.state(),
            snap.revision(),
            &hash,
            &wire::ModelColorScope::Objects(vec![]),
        ),
        Err(UsageError::EmptyObjectScope)
    ));
    assert!(matches!(
        model_color_usage(
            snap.state(),
            snap.revision(),
            &hash,
            &wire::ModelColorScope::Plate(wire::PlateScope {
                plate_id: u("import:plate:nope")
            }),
        ),
        Err(UsageError::UnknownPlate(_))
    ));
    let _ = (
        FilamentId::try_from_utf16(u("import:filament:0")).unwrap(),
        ObjectId::try_from_utf16(u("import:object:1")).unwrap(),
        PlateId::try_from_utf16(u("import:plate:1")).unwrap(),
    );
}

#[test]
fn streaming_remap_color_values_matches_facet_channel_and_avoids_unchanged_refinement_copies() {
    use orcaxr_contracts::canonical::Value;
    use orcaxr_project::facets::{
        Channel, EncodingUpdate, FacetChannel, PaintValue, ValidationOptions, remap_color_values,
    };
    use orcaxr_project::model::Encode;
    let session = open_session();
    let snap = session.snapshot();
    let vol = &snap.state().plates[0].objects[0].volumes[0];
    let assignments = vol.annotations.color.to_value().expect("color value");
    let refinement = vol
        .annotations
        .refinement
        .as_ref()
        .expect("refinement")
        .to_value()
        .expect("refinement value");
    let Value::Object(ref_fields) = &refinement else {
        panic!("expected refinement object");
    };
    let encoding = ref_fields.get(&u("color"));
    let options = ValidationOptions::new(4.0, "");

    // 1. Remapping an ID not present in refinement leaves encoding Unchanged (zero copy).
    let res_unchanged = remap_color_values(&assignments, encoding, &options, &mut |id| {
        (id == u("import:filament:1")).then(|| u("import:filament:3"))
    })
    .expect("unchanged");
    assert!(matches!(res_unchanged.encoding, EncodingUpdate::Unchanged));

    // 2. Simultaneous 4-way swap matches FacetChannel::decode + remap bit-for-bit.
    let swap = |id: &[u16]| -> Option<Vec<u16>> {
        if id == u("import:filament:0") {
            Some(u("import:filament:1"))
        } else if id == u("import:filament:1") {
            Some(u("import:filament:2"))
        } else if id == u("import:filament:2") {
            Some(u("import:filament:3"))
        } else if id == u("import:filament:3") {
            Some(u("import:filament:0"))
        } else {
            None
        }
    };
    let expected = FacetChannel::decode(Channel::Color, &assignments, encoding, &options)
        .expect("decode")
        .remap(
            |v| match v {
                PaintValue::Text(id) => swap(id).map(PaintValue::text).unwrap_or_else(|| v.clone()),
                other => other.clone(),
            },
            None,
        )
        .expect("remap")
        .to_value();
    let actual = remap_color_values(&assignments, encoding, &options, &mut |id| swap(id))
        .expect("streaming swap");
    let Value::Object(exp_obj) = expected else {
        panic!("expected object");
    };
    assert_eq!(actual.assignments, *exp_obj.get(&u("assignments")).unwrap());
    let EncodingUpdate::Replaced(actual_enc) = actual.encoding else {
        panic!("expected replaced encoding");
    };
    assert_eq!(actual_enc, *exp_obj.get(&u("encoding")).unwrap());
}

#[test]
fn layer_color_swap_bands_are_discovered_and_remapped_atomically() {
    let bytes = mesh_bytes();
    let json = serde_json::json!({
        "schemaVersion": 1,
        "id": "import:project:balloon",
        "name": "Balloon",
        "createdAt": "2026-10-10T00:00:00.000Z",
        "updatedAt": "2026-10-10T00:00:00.000Z",
        "printer": { "toolCount": 4 },
        "config": {},
        "activePlateId": "import:plate:1",
        "plates": [{
            "id": "import:plate:1",
            "name": "Plate 1",
            "order": 0,
            "printable": true,
            "config": {},
            "objects": [{
                "id": "import:object:balloon",
                "name": "Balloon",
                "filamentId": "import:filament:0",
                "config": {},
                "volumes": [{
                    "id": "import:volume:balloon",
                    "name": "Body",
                    "role": "model",
                    "source": {
                        "assetId": "import:asset:1",
                        "meshIndex": 0,
                        "triangleCount": 4,
                        "topologyRevision": 1,
                        "boundsMm": { "min": [0, 0, 0], "max": [10, 10, 100] }
                    },
                    "transform": { "translationMm": [0, 0, 0], "rotation": [0, 0, 0, 1], "scale": [1, 1, 1] },
                    "annotations": { "topologyRevision": 1, "color": [], "support": [], "seam": [], "fuzzySkin": [], "brim": [] },
                    "config": {}
                }],
                "instances": [{
                    "id": "import:instance:balloon",
                    "printable": true,
                    "transform": { "translationMm": [0, 0, 0], "rotation": [0, 0, 0, 1], "scale": [1, 1, 1] }
                }],
                "layerRanges": []
            }]
        }],
        "filaments": {
            "physical": [
                { "id": "import:filament:0", "name": "Yellow PLA", "toolId": 0, "material": "PLA", "color": "#ffff00", "config": {}, "enabled": true },
                { "id": "import:filament:1", "name": "Orange PLA", "toolId": 1, "material": "PLA", "color": "#ff9016", "config": {}, "enabled": true },
                { "id": "import:filament:2", "name": "Pink PLA", "toolId": 2, "material": "PLA", "color": "#ff0080", "config": {}, "enabled": true },
                { "id": "import:filament:3", "name": "Blue PLA", "toolId": 3, "material": "PLA", "color": "#0000ff", "config": {}, "enabled": true }
            ],
            "mixed": []
        },
        "sourceAssets": [asset_descriptor_json(&bytes)],
        "customGcode": [
            {
                "id": "import:gcode:swap1",
                "scope": "plate",
                "plateId": "import:plate:1",
                "trigger": "before-layer",
                "code": "",
                "layerEvent": { "type": "tool-change", "topZMm": 23.56, "toolIndex": 2, "color": "#ff9016" }
            },
            {
                "id": "import:gcode:swap2",
                "scope": "plate",
                "plateId": "import:plate:1",
                "trigger": "before-layer",
                "code": "",
                "layerEvent": { "type": "tool-change", "topZMm": 46.92, "toolIndex": 3, "color": "#ff0080" }
            }
        ],
        "thumbnails": [],
        "extensionBlobs": []
    })
    .to_string();

    let state = ProjectState::from_value(parse(&json).unwrap()).unwrap();
    let project = ValidatedProject::new(ProjectData::new(state).unwrap(), &mut utc()).unwrap();
    let mut assets = AssetRepository::new();
    assets
        .put(
            &parse(&asset_descriptor_json(&bytes).to_string()).unwrap(),
            &bytes,
        )
        .unwrap();
    let mut session = ProjectSession::new(
        project,
        SelectionStore::default(),
        assets,
        utc(),
        HistoryOptions::default(),
        [5, 6, 7, 8],
    )
    .unwrap();

    let snap = session.snapshot();
    let hash: Vec<u16> = snap.hash().encode_utf16().collect();
    // Both Plate scope and full-plate Objects([balloon]) scope expose Yellow + Orange + Pink.
    for scope in [
        wire::ModelColorScope::Plate(wire::PlateScope {
            plate_id: u("import:plate:1"),
        }),
        wire::ModelColorScope::Objects(vec![u("import:object:balloon")]),
    ] {
        let usage = model_color_usage(snap.state(), snap.revision(), &hash, &scope).expect("usage");
        assert_eq!(usage.entries.len(), 3);
        assert_eq!(
            usage.entries[0].filament_id,
            wire::OptionalId::Value(u("import:filament:0"))
        );
        assert_eq!(usage.entries[0].object_count, 1);
        assert_eq!(usage.entries[0].layer_event_count, 0);
        assert_eq!(
            usage.entries[1].filament_id,
            wire::OptionalId::Value(u("import:filament:1"))
        );
        assert_eq!(usage.entries[1].layer_event_count, 1);
        assert_eq!(usage.entries[1].referenced_by_layer_event_count, 0);
        assert_eq!(
            usage.entries[2].filament_id,
            wire::OptionalId::Value(u("import:filament:2"))
        );
        assert_eq!(usage.entries[2].layer_event_count, 1);
    }

    // Remap Orange (tool 2) -> Blue (tool 4) and Pink (tool 3) -> Orange (tool 2) atomically.
    let before_hash = snap.hash().to_string();
    let run_op =
        |session: &mut ProjectSession<_>, req_id: u64, operation: wire::SessionOperation| {
            let req = wire::SessionRequest {
                protocol_version: wire::SESSION_VERSION as u64,
                generation: vec![5, 6, 7, 8],
                request_id: req_id,
                operation,
            };
            let wire_req = wire::encode_session_request(&req).expect("encode request");
            let response = match session.submit(&wire_req) {
                orcaxr_project::session::Submission::Ready(r) => r,
                orcaxr_project::session::Submission::Queued { .. } => {
                    session.run_next().expect("run queued")
                }
            };
            wire::decode_session_reply(response.wire()).expect("decode reply")
        };
    let _ = run_op(
        &mut session,
        1,
        wire::SessionOperation::Hello(wire::Hello {
            min_protocol_version: wire::SESSION_VERSION as u64,
            max_protocol_version: wire::SESSION_VERSION as u64,
            project_schema_version: 1,
            intent_version: wire::VERSION as u64,
        }),
    );
    let wire::SessionResult::Acknowledged(query_ack) = run_op(
        &mut session,
        2,
        wire::SessionOperation::Query(wire::Empty {}),
    )
    .result
    else {
        panic!("expected query ack");
    };
    let wire::SessionResult::Acknowledged(exec_ack) = run_op(
        &mut session,
        3,
        wire::SessionOperation::Execute(wire::GuardedIntent {
            guard: query_ack.guard,
            intent: wire::Intent {
                version: wire::VERSION as u16,
                command: wire::Command::RemapModelColors(wire::RemapModelColors {
                    scope: wire::ModelColorScope::Objects(vec![u("import:object:balloon")]),
                    mappings: vec![
                        wire::ModelColorMapping {
                            source_filament_id: wire::OptionalId::Value(u("import:filament:1")),
                            destination_filament_id: u("import:filament:3"),
                        },
                        wire::ModelColorMapping {
                            source_filament_id: wire::OptionalId::Value(u("import:filament:2")),
                            destination_filament_id: u("import:filament:1"),
                        },
                    ],
                    new_mixed_filaments: vec![],
                }),
            },
        }),
    )
    .result
    else {
        panic!("expected remap ack");
    };
    assert!(exec_ack.changed);
    let after = session.snapshot();
    let ev0 = after.state().custom_gcode[0].layer_event.as_ref().unwrap();
    let ev1 = after.state().custom_gcode[1].layer_event.as_ref().unwrap();
    assert_eq!(
        ev0.filament_id.as_ref().map(|f| f.as_utf16()),
        Some(u("import:filament:3").as_slice())
    );
    assert_eq!(ev0.tool_index.map(|n| n.get()), Some(4.0));
    assert_eq!(
        ev0.color.as_ref().map(|t| t.units()),
        Some(u("#0000ff").as_slice())
    );
    assert_eq!(
        ev1.filament_id.as_ref().map(|f| f.as_utf16()),
        Some(u("import:filament:1").as_slice())
    );
    assert_eq!(ev1.tool_index.map(|n| n.get()), Some(2.0));
    assert_eq!(
        ev1.color.as_ref().map(|t| t.units()),
        Some(u("#ff9016").as_slice())
    );

    // Undo restores exact hash.
    let undo_reply = run_op(
        &mut session,
        4,
        wire::SessionOperation::Undo(exec_ack.guard),
    );
    assert!(matches!(
        undo_reply.result,
        wire::SessionResult::Acknowledged(_)
    ));
    assert_eq!(session.snapshot().hash(), before_hash);
}

#[test]
fn remove_physical_filament_preserves_surviving_ids_remaps_in_use_and_undoes_atomically() {
    let bytes = mesh_bytes();
    let json = serde_json::json!({
        "schemaVersion": 1,
        "id": "import:project:remove-fil",
        "name": "Remove Filament",
        "createdAt": "2026-10-10T00:00:00.000Z",
        "updatedAt": "2026-10-10T00:00:00.000Z",
        "printer": { "toolCount": 4 },
        "config": { "filament_colour": "#ffff00;#ff9016;#ff0080;#0000ff" },
        "activePlateId": "import:plate:1",
        "plates": [{
            "id": "import:plate:1",
            "name": "Plate 1",
            "order": 0,
            "printable": true,
            "config": {},
            "objects": [{
                "id": "import:object:1",
                "name": "Balloon",
                "filamentId": "import:filament:0",
                "config": {},
                "volumes": [{
                    "id": "import:volume:1",
                    "name": "Body",
                    "role": "model",
                    "source": {
                        "assetId": "import:asset:1",
                        "meshIndex": 0,
                        "triangleCount": 4,
                        "topologyRevision": 1,
                        "boundsMm": { "min": [0, 0, 0], "max": [10, 10, 100] }
                    },
                    "transform": { "translationMm": [0, 0, 0], "rotation": [0, 0, 0, 1], "scale": [1, 1, 1] },
                    "annotations": { "topologyRevision": 1, "color": [], "support": [], "seam": [], "fuzzySkin": [], "brim": [] },
                    "config": {}
                }],
                "instances": [{
                    "id": "import:instance:1",
                    "printable": true,
                    "transform": { "translationMm": [0, 0, 0], "rotation": [0, 0, 0, 1], "scale": [1, 1, 1] }
                }],
                "layerRanges": []
            }]
        }, {
            "id": "import:plate:2",
            "name": "Plate 2",
            "order": 1,
            "printable": true,
            "config": {},
            "objects": [{
                "id": "import:object:2",
                "name": "Basket",
                "filamentId": "import:filament:3",
                "config": {},
                "volumes": [{
                    "id": "import:volume:2",
                    "name": "Mesh",
                    "role": "model",
                    "source": {
                        "assetId": "import:asset:1",
                        "meshIndex": 0,
                        "triangleCount": 4,
                        "topologyRevision": 1,
                        "boundsMm": { "min": [0, 0, 0], "max": [10, 10, 10] }
                    },
                    "transform": { "translationMm": [0, 0, 0], "rotation": [0, 0, 0, 1], "scale": [1, 1, 1] },
                    "annotations": { "topologyRevision": 1, "color": [], "support": [], "seam": [], "fuzzySkin": [], "brim": [] },
                    "config": {}
                }],
                "instances": [{
                    "id": "import:instance:2",
                    "printable": true,
                    "transform": { "translationMm": [0, 0, 0], "rotation": [0, 0, 0, 1], "scale": [1, 1, 1] }
                }],
                "layerRanges": []
            }]
        }],
        "filaments": {
            "physical": [
                { "id": "import:filament:0", "name": "Yellow", "toolId": 0, "material": "PLA", "color": "#ffff00", "config": {}, "enabled": true },
                { "id": "import:filament:1", "name": "Unused Orange", "toolId": 1, "material": "PLA", "color": "#ff9016", "config": {}, "enabled": true },
                { "id": "import:filament:2", "name": "Pink", "toolId": 2, "material": "PLA", "color": "#ff0080", "config": {}, "enabled": true },
                { "id": "import:filament:3", "name": "Blue", "toolId": 3, "material": "PLA", "color": "#0000ff", "config": {}, "enabled": true }
            ],
            "mixed": []
        },
        "sourceAssets": [asset_descriptor_json(&bytes)],
        "customGcode": [{
            "id": "import:gcode:swap",
            "scope": "plate",
            "plateId": "import:plate:1",
            "trigger": "before-layer",
            "code": "",
            "layerEvent": { "type": "tool-change", "topZMm": 40.0, "toolIndex": 3, "color": "#ff0080" }
        }],
        "thumbnails": [],
        "extensionBlobs": []
    })
    .to_string();

    let state = ProjectState::from_value(parse(&json).unwrap()).unwrap();
    let project = ValidatedProject::new(ProjectData::new(state).unwrap(), &mut utc()).unwrap();
    let mut assets = AssetRepository::new();
    assets
        .put(
            &parse(&asset_descriptor_json(&bytes).to_string()).unwrap(),
            &bytes,
        )
        .unwrap();
    let mut session = ProjectSession::new(
        project,
        SelectionStore::default(),
        assets,
        utc(),
        HistoryOptions::default(),
        [9, 10, 11, 12],
    )
    .unwrap();
    let run_op =
        |session: &mut ProjectSession<_>, req_id: u64, operation: wire::SessionOperation| {
            let req = wire::SessionRequest {
                protocol_version: wire::SESSION_VERSION as u64,
                generation: vec![9, 10, 11, 12],
                request_id: req_id,
                operation,
            };
            let wire_req = wire::encode_session_request(&req).expect("encode");
            let response = match session.submit(&wire_req) {
                orcaxr_project::session::Submission::Ready(r) => r,
                orcaxr_project::session::Submission::Queued { .. } => {
                    session.run_next().expect("run queued")
                }
            };
            wire::decode_session_reply(response.wire()).expect("decode")
        };
    let _ = run_op(
        &mut session,
        1,
        wire::SessionOperation::Hello(wire::Hello {
            min_protocol_version: wire::SESSION_VERSION as u64,
            max_protocol_version: wire::SESSION_VERSION as u64,
            project_schema_version: 1,
            intent_version: wire::VERSION as u64,
        }),
    );
    let wire::SessionResult::Acknowledged(q0) = run_op(
        &mut session,
        2,
        wire::SessionOperation::Query(wire::Empty {}),
    )
    .result
    else {
        panic!("expected query ack");
    };
    let initial_hash = session.snapshot().hash().to_string();

    // 1. Removing unused middle slot (filament:1) keeps filament:2 & filament:3 IDs intact,
    //    shifts their toolIds 2,3 -> 1,2, and updates the surviving layer event toolIndex 3 -> 2.
    let wire::SessionResult::Acknowledged(ack1) = run_op(
        &mut session,
        3,
        wire::SessionOperation::Execute(wire::GuardedIntent {
            guard: q0.guard,
            intent: wire::Intent {
                version: wire::VERSION as u16,
                command: wire::Command::RemovePhysicalFilament(wire::RemovePhysicalFilament {
                    filament_id: u("import:filament:1"),
                    replacement_filament_id: wire::OptionalId::Absent(wire::Empty {}),
                    clear_support_references: false,
                }),
            },
        }),
    )
    .result
    else {
        panic!("expected remove unused ack");
    };
    assert!(ack1.changed);
    let snap1 = session.snapshot();
    assert_eq!(snap1.state().filaments.physical.len(), 3);
    assert_eq!(
        snap1.state().filaments.physical[1].id.as_utf16(),
        u("import:filament:2")
    );
    assert_eq!(snap1.state().filaments.physical[1].tool_id.get(), 1.0);
    assert_eq!(
        snap1.state().filaments.physical[2].id.as_utf16(),
        u("import:filament:3")
    );
    assert_eq!(snap1.state().filaments.physical[2].tool_id.get(), 2.0);
    assert_eq!(
        snap1.state().custom_gcode[0]
            .layer_event
            .as_ref()
            .unwrap()
            .tool_index
            .map(|n| n.get()),
        Some(2.0)
    );
    assert_eq!(snap1.state().printer.tool_count.get(), 3.0);

    // 2. Removing in-use filament:3 without a replacement is refused cleanly.
    let refused = run_op(
        &mut session,
        4,
        wire::SessionOperation::Execute(wire::GuardedIntent {
            guard: ack1.guard.clone(),
            intent: wire::Intent {
                version: wire::VERSION as u16,
                command: wire::Command::RemovePhysicalFilament(wire::RemovePhysicalFilament {
                    filament_id: u("import:filament:3"),
                    replacement_filament_id: wire::OptionalId::Absent(wire::Empty {}),
                    clear_support_references: false,
                }),
            },
        }),
    );
    assert!(matches!(refused.result, wire::SessionResult::Error(_)));

    // 3. Removing in-use filament:3 WITH replacement filament:0 reassigns Plate 2 atomically.
    let wire::SessionResult::Acknowledged(q1) = run_op(
        &mut session,
        5,
        wire::SessionOperation::Query(wire::Empty {}),
    )
    .result
    else {
        panic!("expected query after refusal");
    };
    let wire::SessionResult::Acknowledged(ack2) = run_op(
        &mut session,
        6,
        wire::SessionOperation::Execute(wire::GuardedIntent {
            guard: q1.guard,
            intent: wire::Intent {
                version: wire::VERSION as u16,
                command: wire::Command::RemovePhysicalFilament(wire::RemovePhysicalFilament {
                    filament_id: u("import:filament:3"),
                    replacement_filament_id: wire::OptionalId::Value(u("import:filament:0")),
                    clear_support_references: false,
                }),
            },
        }),
    )
    .result
    else {
        panic!("expected remove with replacement ack");
    };
    let snap2 = session.snapshot();
    assert_eq!(snap2.state().filaments.physical.len(), 2);
    assert_eq!(
        snap2.state().plates[1].objects[0]
            .filament_id
            .as_ref()
            .map(|f| f.as_utf16()),
        Some(u("import:filament:0").as_slice())
    );

    // 4. Two Undos restore the exact initial hash.
    let wire::SessionResult::Acknowledged(u1) =
        run_op(&mut session, 7, wire::SessionOperation::Undo(ack2.guard)).result
    else {
        panic!("expected undo 1");
    };
    let _ = run_op(&mut session, 8, wire::SessionOperation::Undo(u1.guard));
    assert_eq!(session.snapshot().hash(), initial_hash);
}
