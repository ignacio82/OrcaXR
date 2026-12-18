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
    assert_eq!(reply.entries[0].referenced_by_layer_event_count, 1);
    assert_eq!(reply.entries[0].painted_facet_count, 1); // refined leaf on triangle 2
    assert_eq!(reply.entries[2].painted_facet_count, 3); // 2 whole + 1 refined leaf
    assert_eq!(
        reply.entries[4].filament_id,
        wire::OptionalId::Absent(wire::Empty {})
    );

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
