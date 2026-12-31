use orcaxr_contracts::project_intent_types as wire;
use orcaxr_printer::{preparation, tools};

fn u(text: &str) -> Vec<u16> {
    text.encode_utf16().collect()
}

fn slot(
    idx: u64,
    material: &str,
    sub_type: Option<&str>,
    color: &str,
    present: Option<bool>,
    nozzle_mm: Option<f64>,
) -> wire::MoonrakerFilamentSlot {
    wire::MoonrakerFilamentSlot {
        slot_index: idx,
        color_hex: u(color),
        material: u(material),
        material_raw: wire::OptionalText::Value(u(material)),
        sub_type: sub_type.map_or(wire::OptionalText::Absent(wire::Empty {}), |s| {
            wire::OptionalText::Value(u(s))
        }),
        vendor: u("Snapmaker"),
        present: present.map_or(
            wire::OptionalFlag::Absent(wire::Empty {}),
            wire::OptionalFlag::Value,
        ),
        nozzle_diameter_mm: nozzle_mm.map_or(
            wire::OptionalFinite::Absent(wire::Empty {}),
            wire::OptionalFinite::Value,
        ),
    }
}

#[test]
fn u1_strict_tool_head_mapping_enforces_bijection_nozzle_material_and_support_isolation() {
    let usage = wire::GcodeToolUsage {
        tools: vec![0, 1],
        multi_material: true,
        declared_colors: vec![u("#FF0000"), u("#EEEEEE")],
        declared_materials: vec![u("PLA"), u("PLA")],
        declared_support_flags: vec![u(""), u("1")],
        nozzle_diameters_mm: wire::OptionalFiniteList::Value(vec![0.4, 0.4]),
        no_sparse_layers: wire::OptionalFlag::Absent(wire::Empty {}),
        prime_tower_tool_slot: wire::OptionalCounter::Absent(wire::Empty {}),
    };
    let slots = vec![
        slot(0, "PLA", Some("Matte"), "#0000FF", Some(true), Some(0.4)),
        slot(
            1,
            "PLA",
            Some("Breakaway"),
            "#EEEEEE",
            Some(true),
            Some(0.4),
        ),
        slot(2, "PETG", None, "#00FF00", Some(true), Some(0.4)),
        slot(3, "PLA", Some("Basic"), "#FF0000", Some(true), Some(0.6)),
    ];

    // Valid identity mapping: only informational color warning on T0.
    let ok = tools::mapping(&wire::ToolMappingRequest {
        usage: usage.clone(),
        slots: wire::OptionalMoonrakerFilamentSlots::Value(slots.clone()),
        tool_head_map: wire::OptionalToolHeadMappingList::Value(vec![
            wire::ToolHeadMappingEntry {
                logical_slot: 0,
                physical_head: 0,
            },
            wire::ToolHeadMappingEntry {
                logical_slot: 1,
                physical_head: 1,
            },
        ]),
        u1_strict: wire::OptionalFlag::Value(true),
    });
    assert!(
        ok.blockers.is_empty(),
        "expected no blockers: {:?}",
        ok.blockers
    );
    assert_eq!(ok.warnings.len(), 1);
    assert_eq!(
        ok.warnings[0].code,
        wire::ToolMappingNoticeCode::ColorMismatch
    );

    // Duplicate physical head blocks.
    let dup = tools::mapping(&wire::ToolMappingRequest {
        usage: usage.clone(),
        slots: wire::OptionalMoonrakerFilamentSlots::Value(slots.clone()),
        tool_head_map: wire::OptionalToolHeadMappingList::Value(vec![
            wire::ToolHeadMappingEntry {
                logical_slot: 0,
                physical_head: 0,
            },
            wire::ToolHeadMappingEntry {
                logical_slot: 1,
                physical_head: 0,
            },
        ]),
        u1_strict: wire::OptionalFlag::Value(true),
    });
    assert!(
        dup.blockers
            .iter()
            .any(|b| b.code == wire::ToolMappingNoticeCode::DuplicateHead)
    );

    // Material mismatch (PLA -> PETG Head 3) blocks in strict mode.
    let mat = tools::mapping(&wire::ToolMappingRequest {
        usage: usage.clone(),
        slots: wire::OptionalMoonrakerFilamentSlots::Value(slots.clone()),
        tool_head_map: wire::OptionalToolHeadMappingList::Value(vec![
            wire::ToolHeadMappingEntry {
                logical_slot: 0,
                physical_head: 2,
            },
            wire::ToolHeadMappingEntry {
                logical_slot: 1,
                physical_head: 1,
            },
        ]),
        u1_strict: wire::OptionalFlag::Value(true),
    });
    assert!(
        mat.blockers
            .iter()
            .any(|b| b.code == wire::ToolMappingNoticeCode::MaterialMismatch)
    );

    // Nozzle diameter mismatch (0.4 -> 0.6 Head 4) blocks.
    let noz = tools::mapping(&wire::ToolMappingRequest {
        usage: usage.clone(),
        slots: wire::OptionalMoonrakerFilamentSlots::Value(slots.clone()),
        tool_head_map: wire::OptionalToolHeadMappingList::Value(vec![
            wire::ToolHeadMappingEntry {
                logical_slot: 0,
                physical_head: 3,
            },
            wire::ToolHeadMappingEntry {
                logical_slot: 1,
                physical_head: 1,
            },
        ]),
        u1_strict: wire::OptionalFlag::Value(true),
    });
    assert!(
        noz.blockers
            .iter()
            .any(|b| b.code == wire::ToolMappingNoticeCode::NozzleMismatch)
    );

    // Swapping model T0 <-> support T1 triggers bidirectional support isolation blockers.
    let sup = tools::mapping(&wire::ToolMappingRequest {
        usage: usage.clone(),
        slots: wire::OptionalMoonrakerFilamentSlots::Value(slots.clone()),
        tool_head_map: wire::OptionalToolHeadMappingList::Value(vec![
            wire::ToolHeadMappingEntry {
                logical_slot: 0,
                physical_head: 1,
            },
            wire::ToolHeadMappingEntry {
                logical_slot: 1,
                physical_head: 0,
            },
        ]),
        u1_strict: wire::OptionalFlag::Value(true),
    });
    assert_eq!(
        sup.blockers
            .iter()
            .filter(|b| b.code == wire::ToolMappingNoticeCode::SupportMismatch)
            .count(),
        2
    );

    // Missing nozzle metadata fails closed on non-identity remap, allowed on identity.
    let no_nozzle_slots = vec![
        slot(0, "PLA", None, "#FF0000", Some(true), None),
        slot(1, "PLA", Some("Breakaway"), "#EEEEEE", Some(true), None),
        slot(2, "PLA", None, "#FF0000", Some(true), None),
    ];
    let id_ok = tools::mapping(&wire::ToolMappingRequest {
        usage: usage.clone(),
        slots: wire::OptionalMoonrakerFilamentSlots::Value(no_nozzle_slots.clone()),
        tool_head_map: wire::OptionalToolHeadMappingList::Value(vec![
            wire::ToolHeadMappingEntry {
                logical_slot: 0,
                physical_head: 0,
            },
            wire::ToolHeadMappingEntry {
                logical_slot: 1,
                physical_head: 1,
            },
        ]),
        u1_strict: wire::OptionalFlag::Value(true),
    });
    assert!(id_ok.blockers.is_empty());

    let remap_blocked = tools::mapping(&wire::ToolMappingRequest {
        usage,
        slots: wire::OptionalMoonrakerFilamentSlots::Value(no_nozzle_slots),
        tool_head_map: wire::OptionalToolHeadMappingList::Value(vec![
            wire::ToolHeadMappingEntry {
                logical_slot: 0,
                physical_head: 2,
            },
            wire::ToolHeadMappingEntry {
                logical_slot: 1,
                physical_head: 1,
            },
        ]),
        u1_strict: wire::OptionalFlag::Value(true),
    });
    assert!(
        remap_blocked
            .blockers
            .iter()
            .any(|b| b.code == wire::ToolMappingNoticeCode::NozzleMetadataUnavailable)
    );
}

#[test]
fn filament_slots_parse_nozzle_diameter_and_preserve_empty_slots_as_present_false() {
    let reply = r#"{
        "status": {
            "print_task_config": {
                "filament_color_rgba": ["FF0000FF", "00FF00FF"],
                "filament_type": ["PC-Blend", "PLA"],
                "filament_vendor": ["Prusament", "Snapmaker"],
                "filament_exist": [true, false]
            },
            "extruder": { "nozzle_diameter": 0.4 },
            "extruder1": { "nozzle_diameter": 0.6 }
        }
    }"#;
    let parsed = match tools::filament_slots(reply) {
        wire::FilamentSlotsReply::Slots(slots) => slots,
        other => panic!("expected Slots, got {other:?}"),
    };
    assert_eq!(parsed.len(), 2);
    assert_eq!(String::from_utf16_lossy(&parsed[0].material), "PC");
    assert_eq!(parsed[0].present, wire::OptionalFlag::Value(true));
    assert_eq!(
        parsed[0].nozzle_diameter_mm,
        wire::OptionalFinite::Value(0.4)
    );
    assert_eq!(parsed[1].present, wire::OptionalFlag::Value(false));
    assert_eq!(
        parsed[1].nozzle_diameter_mm,
        wire::OptionalFinite::Value(0.6)
    );
}

#[test]
fn tool_usage_scanner_reads_nozzle_support_and_short_prime_tower_metadata() {
    let gcode = "\
; generated by OrcaSlicer\n\
T0\n\
G1 X10 Y10 E1.0\n\
T1\n\
G1 X20 Y20 E2.0\n\
; filament_colour = #FF0000;#EEEEEE\n\
; filament_type = PLA;PLA\n\
; nozzle_diameter = 0.4,0.6\n\
; support_interface_filament = 2\n\
; wipe_tower_no_sparse_layers = 1\n\
; wipe_tower_filament = 2\n";
    let mut scanner = tools::ToolUsageScanner::new();
    scanner.append(gcode.as_bytes());
    let usage = scanner.finish();
    assert_eq!(usage.tools, vec![0, 1]);
    assert_eq!(
        usage.nozzle_diameters_mm,
        wire::OptionalFiniteList::Value(vec![0.4, 0.6])
    );
    assert_eq!(usage.no_sparse_layers, wire::OptionalFlag::Value(true));
    assert_eq!(usage.prime_tower_tool_slot, wire::OptionalCounter::Value(1));
    assert_eq!(usage.declared_support_flags.len(), 2);
    assert!(usage.declared_support_flags[0].is_empty());
    assert_eq!(
        String::from_utf16_lossy(&usage.declared_support_flags[1]),
        "1"
    );
}

#[test]
fn macro_param_safety_rejects_shell_and_klipper_injection_characters() {
    assert!(preparation::is_safe_macro_param_value(&u(
        "benchy_plate_1.gcode"
    )));
    assert!(preparation::is_safe_macro_param_value(&u(
        "folder/part-01.gcode"
    )));
    assert!(!preparation::is_safe_macro_param_value(&u("")));
    assert!(!preparation::is_safe_macro_param_value(&u(
        "bad\"quote.gcode"
    )));
    assert!(!preparation::is_safe_macro_param_value(&u(
        "bad\nM112.gcode"
    )));
    assert!(!preparation::is_safe_macro_param_value(&u(
        "bad=param.gcode"
    )));
    assert!(!preparation::is_safe_macro_param_value(&u(
        "bad space.gcode"
    )));
}
