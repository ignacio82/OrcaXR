use orcaxr_contracts::project_intent_types as wire;
use orcaxr_printer::{control, status, tools};

fn u(text: &str) -> Vec<u16> {
    text.encode_utf16().collect()
}

fn s(units: &[u16]) -> String {
    String::from_utf16_lossy(units)
}

#[test]
fn exclude_object_query_and_patch_populate_bounded_state_and_guard_commands() {
    let mut job = status::JobStatus::new();
    // Before exclude_object is reported, available is false with actionable hint.
    let initial = job.exclude_object();
    assert!(!initial.available);
    assert!(matches!(initial.hint, wire::OptionalText::Value(_)));

    let query = r#"{
        "status": {
            "webhooks": { "state": "ready" },
            "print_stats": { "state": "printing", "filename": "plate1.gcode" },
            "exclude_object": {
                "current_object": "Part_A",
                "excluded_objects": ["Part_C"],
                "objects": [
                    { "name": "Part_A", "center": [50.0, 50.0], "polygon": [[40, 40], [60, 40], [60, 60], [40, 60]] },
                    { "name": "Part_B", "center": [120.5, 80.25], "polygon": [[110, 70], [130, 70], [130, 90]] },
                    { "name": "Part_C", "center": [10.0, 10.0], "polygon": [] }
                ]
            }
        }
    }"#;
    job.apply_query(query, 1000.0).unwrap();
    let eo = job.exclude_object();
    assert!(eo.available);
    assert_eq!(eo.objects.len(), 3);
    assert!(eo.objects[0].current && !eo.objects[0].excluded);
    assert!(!eo.objects[1].current && !eo.objects[1].excluded);
    assert!(eo.objects[2].excluded);

    // Valid command for active non-excluded object produces URL-encoded POST plan.
    let plan = control::plan_exclude_object(&wire::ExcludeObjectCommandRequest {
        printer_epoch: 7,
        job_filename: wire::OptionalText::Value(u("plate1.gcode")),
        object_name: u("Part_B"),
        observed_state: eo.clone(),
        observed_filename: wire::OptionalText::Value(u("plate1.gcode")),
        active: true,
        busy: wire::OptionalFlag::Absent(wire::Empty {}),
    });
    match plan {
        wire::ExcludeObjectCommandPlan::Send(send) => {
            assert_eq!(s(&send.method), "POST");
            assert_eq!(s(&send.gcode), "EXCLUDE_OBJECT NAME=Part_B");
            assert_eq!(
                s(&send.path),
                "/printer/gcode/script?script=EXCLUDE_OBJECT%20NAME%3DPart_B"
            );
            assert_eq!(send.printer_epoch, 7);
        }
        wire::ExcludeObjectCommandPlan::Refused(err) => {
            panic!("unexpected refusal: {}", s(&err.message))
        }
    }

    // Refuses already-excluded object.
    assert!(matches!(
        control::plan_exclude_object(&wire::ExcludeObjectCommandRequest {
            printer_epoch: 7,
            job_filename: wire::OptionalText::Value(u("plate1.gcode")),
            object_name: u("Part_C"),
            observed_state: eo.clone(),
            observed_filename: wire::OptionalText::Value(u("plate1.gcode")),
            active: true,
            busy: wire::OptionalFlag::Absent(wire::Empty {}),
        }),
        wire::ExcludeObjectCommandPlan::Refused(_)
    ));

    // Refuses when another exclude command is already in flight (`busy = true`).
    assert!(matches!(
        control::plan_exclude_object(&wire::ExcludeObjectCommandRequest {
            printer_epoch: 7,
            job_filename: wire::OptionalText::Value(u("plate1.gcode")),
            object_name: u("Part_B"),
            observed_state: eo.clone(),
            observed_filename: wire::OptionalText::Value(u("plate1.gcode")),
            active: true,
            busy: wire::OptionalFlag::Value(true),
        }),
        wire::ExcludeObjectCommandPlan::Refused(r) if r.code == wire::PrintJobCommandErrorCode::Busy
    ));

    // Refuses excluding the last remaining active object.
    let mut one_left = eo.clone();
    one_left.objects[1].excluded = true;
    assert!(matches!(
        control::plan_exclude_object(&wire::ExcludeObjectCommandRequest {
            printer_epoch: 7,
            job_filename: wire::OptionalText::Value(u("plate1.gcode")),
            object_name: u("Part_A"),
            observed_state: one_left,
            observed_filename: wire::OptionalText::Value(u("plate1.gcode")),
            active: true,
            busy: wire::OptionalFlag::Absent(wire::Empty {}),
        }),
        wire::ExcludeObjectCommandPlan::Refused(r) if r.code == wire::PrintJobCommandErrorCode::NotAllowed
    ));

    // Refuses job filename drift.
    assert!(matches!(
        control::plan_exclude_object(&wire::ExcludeObjectCommandRequest {
            printer_epoch: 7,
            job_filename: wire::OptionalText::Value(u("plate1.gcode")),
            object_name: u("Part_B"),
            observed_state: eo.clone(),
            observed_filename: wire::OptionalText::Value(u("other.gcode")),
            active: true,
            busy: wire::OptionalFlag::Absent(wire::Empty {}),
        }),
        wire::ExcludeObjectCommandPlan::Refused(r) if r.code == wire::PrintJobCommandErrorCode::JobChanged
    ));

    // Refuses injection payloads (newlines, Jinja braces, quotes, whitespace).
    for bad in [
        "Part_B\nM112",
        "Part_B;M112",
        "{{printer.gcode}}",
        "Part B",
        "Part\"B",
    ] {
        let mut fake = eo.clone();
        fake.objects.push(wire::ExcludeObjectItem {
            name: u(bad),
            center: wire::OptionalExcludeObjectPoint::Absent(wire::Empty {}),
            polygon: Vec::new(),
            excluded: false,
            current: false,
        });
        assert!(
            matches!(
                control::plan_exclude_object(&wire::ExcludeObjectCommandRequest {
                    printer_epoch: 7,
                    job_filename: wire::OptionalText::Value(u("plate1.gcode")),
                    object_name: u(bad),
                    observed_state: fake,
                    observed_filename: wire::OptionalText::Value(u("plate1.gcode")),
                    active: true,
                    busy: wire::OptionalFlag::Absent(wire::Empty {}),
                }),
                wire::ExcludeObjectCommandPlan::Refused(_)
            ),
            "must refuse unsafe name: {bad:?}"
        );
    }
}

#[test]
fn spoolman_parses_inventory_extracts_gcode_weights_and_flags_deficits_and_unmapped_heads() {
    let gcode = b"; filament used [g] = 42.5, 12.0\nG28\nG1 X10 Y10 E5\n";
    let weights = tools::artifact_tool_weights(gcode);
    assert_eq!(weights.len(), 2);
    assert_eq!(weights[0].tool_index, 0);
    assert!((weights[0].weight_g - 42.5).abs() < 1e-6);
    assert_eq!(weights[1].tool_index, 1);
    assert!((weights[1].weight_g - 12.0).abs() < 1e-6);

    let status_json = r#"{"result":{"spoolman_connected":true,"spool_id":1}}"#;
    let spools_json = r#"{"result":{"response":[
        {"id":1,"remaining_weight":40.0,"archived":false,"filament":{"name":"Snapmaker Red PLA","material":"PLA","color_hex":"FF0000"}},
        {"id":2,"remaining_weight":250.0,"archived":false,"filament":{"name":"Clear PETG","material":"PETG","color_hex":"00FF00"}}
    ]}}"#;
    let inventory = tools::parse_spoolman_inventory(status_json, spools_json);
    assert!(inventory.available);
    assert_eq!(inventory.active_spool_id, wire::OptionalCounter::Value(1));
    assert_eq!(inventory.spools.len(), 2);

    // Multi-head printer (U1, extruder_count = 4): Head 1 bound to Spool 1 (40g remaining < 42.5 * 1.1 = 46.75g -> Deficit),
    // Head 2 unmapped -> UnmappedHead (no active_spool_id fallback on multi-head!).
    let reply = tools::evaluate_spoolman(&wire::SpoolmanCheckRequest {
        inventory: inventory.clone(),
        tool_weights: weights.clone(),
        bindings: vec![wire::SpoolBinding {
            tool_index: 0,
            spool_id: 1,
        }],
        extruder_count: 4,
        safety_margin: 1.10,
        tool_head_map: wire::OptionalToolHeadMappingList::Absent(wire::Empty {}),
    });
    assert!(reply.requires_confirmation);
    assert!(
        reply
            .warnings
            .iter()
            .any(|w| { w.kind == wire::SpoolmanWarningKind::Deficit && w.tool_index == 0 })
    );
    assert!(
        reply
            .warnings
            .iter()
            .any(|w| { w.kind == wire::SpoolmanWarningKind::UnmappedHead && w.tool_index == 1 })
    );

    // Single-head printer (Centauri Carbon, extruder_count = 1) with no explicit binding uses active_spool_id (Spool 1 -> Deficit).
    let single = tools::evaluate_spoolman(&wire::SpoolmanCheckRequest {
        inventory,
        tool_weights: vec![wire::ToolWeight {
            tool_index: 0,
            weight_g: 42.5,
        }],
        bindings: Vec::new(),
        extruder_count: 1,
        safety_margin: 1.10,
        tool_head_map: wire::OptionalToolHeadMappingList::Absent(wire::Empty {}),
    });
    assert!(single.requires_confirmation);
    assert_eq!(single.warnings.len(), 1);
    assert_eq!(single.warnings[0].kind, wire::SpoolmanWarningKind::Deficit);
}
