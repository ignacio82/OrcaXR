use orcaxr_contracts::{project_intent_types::*, project_intents::InvalidIntent};
use serde_json::Value;

#[test]
fn decodes_and_reencodes_shared_corpus() {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../../testdata/cross-platform/project-intent-vectors.json"
    ))
    .unwrap();
    for case in fixture["cases"].as_array().unwrap() {
        let raw = case["input"].as_str().unwrap();
        let decoded = if case["kind"] == "SessionRequest" {
            decode_session_request(raw).and_then(|value| encode_session_request(&value))
        } else if case["kind"] == "SessionReply" {
            decode_session_reply(raw).and_then(|value| encode_session_reply(&value))
        } else if case["kind"] == "Batch" {
            decode_batch(raw).and_then(|value| encode_batch(&value))
        } else {
            decode_intent(raw).and_then(|value| encode_intent(&value))
        };
        if case["expected"].is_null() {
            assert_eq!(decoded, Err(InvalidIntent), "{}", case["label"]);
        } else {
            let output: Value =
                serde_json::from_str(&decoded.unwrap_or_else(|_| panic!("{}", case["label"])))
                    .unwrap();
            assert!(equivalent(&output, &case["expected"]), "{}", case["label"]);
        }
    }
}

#[test]
fn rejects_resource_limits_before_unbounded_conversion_and_recovers() {
    let valid = r#"{"version":1,"command":{"deletePlate":{"plateId":[65]}}}"#;
    assert!(decode_intent(valid).is_ok());
    assert_eq!(
        decode_intent(&" ".repeat(MAX_BYTES + 1)),
        Err(InvalidIntent)
    );
    let nodes = format!(
        r#"{{"version":1,"command":{{"deletePlate":{{"plateId":[{}]}}}}}}"#,
        vec!["65"; MAX_NODES].join(",")
    );
    assert!(nodes.len() < MAX_BYTES);
    assert_eq!(decode_intent(&nodes), Err(InvalidIntent));
    let bytes = Intent {
        version: 1,
        command: Command::AddPlate(AddPlate {
            plate_id: vec![65],
            name: vec![65],
            order: f64::INFINITY,
            activate: true,
        }),
    };
    assert_eq!(encode_intent(&bytes), Err(InvalidIntent));
    assert!(decode_intent(valid).is_ok());
    assert_eq!(InvalidIntent.to_string(), "Invalid project command intent");
}

#[test]
fn preserves_every_utf16_unit_and_bounds_typed_output() {
    let intent = Intent {
        version: 1,
        command: Command::DeletePlate(DeletePlate {
            plate_id: (0..=u16::MAX).collect(),
        }),
    };
    assert_eq!(
        decode_intent(&encode_intent(&intent).unwrap()).unwrap(),
        intent
    );
    let too_many = Intent {
        version: 1,
        command: Command::DeletePlate(DeletePlate {
            plate_id: vec![65; MAX_NODES],
        }),
    };
    assert_eq!(encode_intent(&too_many), Err(InvalidIntent));
    let wide = Intent {
        version: 1,
        command: Command::DuplicatePlate(DuplicatePlate {
            source_plate_id: vec![65],
            plate_id: vec![65],
            custom_gcode_ids: vec![],
            thumbnail_ids: vec![],
            objects: vec![
                DuplicateObject {
                    object_id: vec![65],
                    volume_ids: vec![],
                    instance_ids: vec![],
                    layer_range_ids: vec![]
                };
                18000
            ],
        }),
    };
    assert_eq!(encode_intent(&wide), Err(InvalidIntent));
}

#[test]
fn round_trips_model_color_usage_and_worst_case_remap_within_wire_budget() {
    let request = ModelColorUsageRequest {
        scope: ModelColorScope::Objects(
            (0..512u16)
                .map(|i| format!("object:fixture:{i:04}").encode_utf16().collect())
                .collect(),
        ),
    };
    let encoded_req = encode_model_color_usage_request(&request).unwrap();
    assert!(encoded_req.len() <= MAX_BYTES);
    assert_eq!(
        decode_model_color_usage_request(&encoded_req).unwrap(),
        request
    );

    let reply = ModelColorUsageReply {
        revision: 42,
        hash: "0123456789abcdef".encode_utf16().collect(),
        scope_object_count: 512,
        affected_instance_count: 600,
        entries: (0..128u16)
            .map(|i| ModelColorUsageEntry {
                filament_id: if i == 127 {
                    OptionalId::Absent(Empty {})
                } else {
                    OptionalId::Value(format!("filament:{i}").encode_utf16().collect())
                },
                object_count: 4,
                volume_count: 8,
                layer_range_count: 1,
                layer_event_count: 1,
                painted_facet_count: 250,
                referenced_by_wipe_tower: i == 0,
                referenced_by_layer_event_count: if i == 1 { 2 } else { 0 },
            })
            .collect(),
        remaining_filament_budget: 58,
    };
    let encoded_reply = encode_model_color_usage_reply(&reply).unwrap();
    assert!(encoded_reply.len() <= MAX_BYTES);
    assert_eq!(
        decode_model_color_usage_reply(&encoded_reply).unwrap(),
        reply
    );

    let mixed_item = |i: u16| MixedFilamentInput {
        mixed_filament_id: format!("mixed:{i}").encode_utf16().collect(),
        name: format!("Mix {i}").encode_utf16().collect(),
        display_color: "#FF8800".encode_utf16().collect(),
        components: vec![
            MixedComponentInput {
                filament_id: "filament:1".encode_utf16().collect(),
                weight: 0.6,
            },
            MixedComponentInput {
                filament_id: "filament:2".encode_utf16().collect(),
                weight: 0.4,
            },
        ],
        distribution: MixedDistributionInput::Ratio(Empty {}),
        full_spectrum: OptionalFullSpectrum::Value(FullSpectrumInput {
            upstream_stable_id: format!("fs:{i}").encode_utf16().collect(),
            ui_mode: FullSpectrumUiMode::Ui1,
            component_a_id: "filament:1".encode_utf16().collect(),
            component_b_id: "filament:2".encode_utf16().collect(),
            ratio_a: 0.6,
            ratio_b: 0.4,
            mix_b_percent: 40.0,
            manual_pattern_groups: vec![vec![
                "filament:1".encode_utf16().collect(),
                "filament:2".encode_utf16().collect(),
            ]],
            gradient_component_ids: vec!["filament:1".encode_utf16().collect()],
            gradient_component_weights: vec![1.0],
            distribution_mode: FullSpectrumDistributionMode::M0,
            local_z_max_sublayers: 2.0,
            gradient_enabled: false,
            gradient_start: 0.0,
            gradient_end: 10.0,
            component_a_surface_offset_mm: 0.0,
            component_b_surface_offset_mm: 0.0,
            deleted: false,
            custom: true,
            origin_auto: false,
        }),
        config_json: "{}".encode_utf16().collect(),
        enabled: true,
        extension_data_json: OptionalJsonText::Absent(Empty {}),
    };
    let worst = SessionRequest {
        protocol_version: 1,
        generation: vec![1, 2, 3, 4],
        request_id: 7,
        operation: SessionOperation::Execute(GuardedIntent {
            guard: SessionGuard {
                project_id: "project:1".encode_utf16().collect(),
                revision: 1,
                semantic_hash: "0123456789abcdef".encode_utf16().collect(),
                asset_fingerprint: "0123456789abcdef".encode_utf16().collect(),
                history_revision: 1,
            },
            intent: Intent {
                version: 1,
                command: Command::RemapModelColors(RemapModelColors {
                    scope: ModelColorScope::Objects(
                        (0..512u16)
                            .map(|i| format!("object:{i:04}").encode_utf16().collect())
                            .collect(),
                    ),
                    mappings: (0..128u16)
                        .map(|i| ModelColorMapping {
                            source_filament_id: if i == 0 {
                                OptionalId::Absent(Empty {})
                            } else {
                                OptionalId::Value(format!("f:{i}").encode_utf16().collect())
                            },
                            destination_filament_id: format!("mixed:{}", i % 16)
                                .encode_utf16()
                                .collect(),
                        })
                        .collect(),
                    new_mixed_filaments: (0..16u16).map(mixed_item).collect(),
                }),
            },
        }),
    };
    let encoded_worst = encode_session_request(&worst).unwrap();
    assert!(encoded_worst.len() <= MAX_BYTES);
    assert_eq!(decode_session_request(&encoded_worst).unwrap(), worst);
}

fn equivalent(left: &Value, right: &Value) -> bool {
    match (left, right) {
        (Value::Number(a), Value::Number(b)) => a.as_f64() == b.as_f64(),
        (Value::Array(a), Value::Array(b)) => {
            a.len() == b.len() && a.iter().zip(b).all(|(a, b)| equivalent(a, b))
        }
        (Value::Object(a), Value::Object(b)) => {
            a.len() == b.len()
                && a.iter()
                    .all(|(key, value)| b.get(key).is_some_and(|other| equivalent(value, other)))
        }
        _ => left == right,
    }
}
