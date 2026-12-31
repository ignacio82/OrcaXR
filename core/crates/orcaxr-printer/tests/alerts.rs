use orcaxr_contracts::project_intent_types as wire;
use orcaxr_printer::alerts::evaluate_alert;

fn u(text: &str) -> Vec<u16> {
    text.encode_utf16().collect()
}

fn snapshot(
    state: wire::PrintJobState,
    filename: Option<&str>,
    message: Option<&str>,
    heads: Vec<(u64, Option<bool>)>,
) -> wire::PrintJobSnapshot {
    wire::PrintJobSnapshot {
        state,
        klippy_state: wire::OptionalText::Value(u("ready")),
        filename: filename.map_or(wire::OptionalText::Absent(wire::Empty {}), |f| {
            wire::OptionalText::Value(u(f))
        }),
        virtual_sd_active: wire::OptionalFlag::Value(state == wire::PrintJobState::Printing),
        message: message.map_or(wire::OptionalText::Absent(wire::Empty {}), |m| {
            wire::OptionalText::Value(u(m))
        }),
        progress: wire::OptionalFinite::Absent(wire::Empty {}),
        current_layer: wire::OptionalFinite::Absent(wire::Empty {}),
        total_layers: wire::OptionalFinite::Absent(wire::Empty {}),
        print_duration_s: wire::OptionalFinite::Absent(wire::Empty {}),
        total_duration_s: wire::OptionalFinite::Absent(wire::Empty {}),
        filament_used_mm: wire::OptionalFinite::Absent(wire::Empty {}),
        estimated_remaining_s: wire::OptionalFinite::Absent(wire::Empty {}),
        extruder: wire::OptionalPrintJobTemperature::Absent(wire::Empty {}),
        bed: wire::OptionalPrintJobTemperature::Absent(wire::Empty {}),
        updated_at_ms: 1000.0,
        capabilities: wire::OptionalPrinterCapabilities::Absent(wire::Empty {}),
        heads: if heads.is_empty() {
            wire::OptionalToolHeadStatusList::Absent(wire::Empty {})
        } else {
            wire::OptionalToolHeadStatusList::Value(
                heads
                    .into_iter()
                    .map(|(head_index, has_filament)| wire::ToolHeadStatus {
                        head_index,
                        actual_c: wire::OptionalFinite::Absent(wire::Empty {}),
                        target_c: wire::OptionalFinite::Absent(wire::Empty {}),
                        docking: wire::ToolHeadDocking::Unknown,
                        switch_count: wire::OptionalCounter::Absent(wire::Empty {}),
                        filament_type: wire::OptionalText::Absent(wire::Empty {}),
                        color_rgba: wire::OptionalText::Absent(wire::Empty {}),
                        has_filament: has_filament.map_or(
                            wire::OptionalFlag::Absent(wire::Empty {}),
                            wire::OptionalFlag::Value,
                        ),
                    })
                    .collect(),
            )
        },
        file_position: wire::OptionalCounter::Absent(wire::Empty {}),
        active_physical_head: wire::OptionalCounter::Absent(wire::Empty {}),
        speed_factor: wire::OptionalFinite::Absent(wire::Empty {}),
        fan_speed: wire::OptionalFinite::Absent(wire::Empty {}),
        cavity_led_on: wire::OptionalFlag::Absent(wire::Empty {}),
        pause_after_layer: wire::OptionalCounter::Absent(wire::Empty {}),
        active_tool_map: wire::OptionalToolHeadMappingList::Absent(wire::Empty {}),
    }
}

fn base_checkpoint(state: wire::PrintJobState, epoch: u64) -> wire::MonitorAlertCheckpoint {
    wire::MonitorAlertCheckpoint {
        printer_id: u("u1-1"),
        job_id_or_filename: u("benchy.gcode"),
        last_known_state: state,
        transition_epoch: epoch,
        fired_alert_keys: Vec::new(),
    }
}

#[test]
fn reconnect_and_watchdog_dedup_suppress_repeat_alerts() {
    let cp = base_checkpoint(wire::PrintJobState::Printing, 1);
    let err_snap = snapshot(
        wire::PrintJobState::Error,
        Some("benchy.gcode"),
        Some("Heater extruder not heating at http://192.168.1.228:7125"),
        vec![],
    );
    let r1 = evaluate_alert(&wire::PrintAlertEvaluateRequest {
        checkpoint: cp,
        current: err_snap.clone(),
        used_slots: vec![0],
        active_tool_map: vec![],
    });
    let ev = match r1.emit_alert {
        wire::OptionalPrintAlertEvent::Value(ev) => ev,
        other => panic!("expected error alert, got {other:?}"),
    };
    assert_eq!(ev.kind, wire::PrintAlertKind::Error);
    // URL inside Klipper error text must be redacted.
    let msg = match ev.message {
        wire::OptionalText::Value(v) => String::from_utf16_lossy(&v),
        _ => String::new(),
    };
    assert!(
        !msg.contains("192.168.1.228"),
        "IP should be redacted: {msg}"
    );

    // Reconnecting / watchdog cold-start seeing the same Error state stays suppressed.
    let r2 = evaluate_alert(&wire::PrintAlertEvaluateRequest {
        checkpoint: r1.next_checkpoint,
        current: err_snap,
        used_slots: vec![0],
        active_tool_map: vec![],
    });
    assert!(matches!(
        r2.emit_alert,
        wire::OptionalPrintAlertEvent::Absent(_)
    ));
}

#[test]
fn used_slots_filter_ignores_empty_unused_heads_and_maps_through_tool_head_map() {
    // Only logical slot 0 is used, remapped to physical head 2.
    // Physical head 1 is empty, physical head 2 is loaded -> NO alert.
    let cp = base_checkpoint(wire::PrintJobState::Printing, 1);
    let map = vec![wire::ToolHeadMappingEntry {
        logical_slot: 0,
        physical_head: 2,
    }];
    let ok_snap = snapshot(
        wire::PrintJobState::Printing,
        Some("benchy.gcode"),
        None,
        vec![
            (0, Some(false)),
            (1, Some(false)),
            (2, Some(true)),
            (3, Some(false)),
        ],
    );
    let r1 = evaluate_alert(&wire::PrintAlertEvaluateRequest {
        checkpoint: cp,
        current: ok_snap,
        used_slots: vec![0],
        active_tool_map: map.clone(),
    });
    assert!(matches!(
        r1.emit_alert,
        wire::OptionalPrintAlertEvent::Absent(_)
    ));

    // Now physical head 2 runs out of filament and printer pauses -> OutOfFilament on Head 2!
    let runout_snap = snapshot(
        wire::PrintJobState::Paused,
        Some("benchy.gcode"),
        None,
        vec![
            (0, Some(false)),
            (1, Some(false)),
            (2, Some(false)),
            (3, Some(false)),
        ],
    );
    let r2 = evaluate_alert(&wire::PrintAlertEvaluateRequest {
        checkpoint: r1.next_checkpoint,
        current: runout_snap,
        used_slots: vec![0],
        active_tool_map: map.clone(),
    });
    let ev = match r2.emit_alert {
        wire::OptionalPrintAlertEvent::Value(ev) => ev,
        other => panic!("expected OutOfFilament alert, got {other:?}"),
    };
    assert_eq!(ev.kind, wire::PrintAlertKind::OutOfFilament);
    assert_eq!(ev.physical_head, wire::OptionalCounter::Value(2));

    // Subsequent Paused tick after filament reloaded must NOT overwrite the critical runout alert
    // within the same transitionEpoch (critical-over-status priority).
    let paused_after_reload = snapshot(
        wire::PrintJobState::Paused,
        Some("benchy.gcode"),
        Some("Paused"),
        vec![(2, Some(true))],
    );
    let r3 = evaluate_alert(&wire::PrintAlertEvaluateRequest {
        checkpoint: r2.next_checkpoint,
        current: paused_after_reload,
        used_slots: vec![0],
        active_tool_map: map.clone(),
    });
    assert!(matches!(
        r3.emit_alert,
        wire::OptionalPrintAlertEvent::Absent(_)
    ));

    // Resuming into Printing increments transitionEpoch and signals clearAlert = true.
    let resumed = snapshot(
        wire::PrintJobState::Printing,
        Some("benchy.gcode"),
        None,
        vec![(2, Some(true))],
    );
    let r4 = evaluate_alert(&wire::PrintAlertEvaluateRequest {
        checkpoint: r3.next_checkpoint,
        current: resumed,
        used_slots: vec![0],
        active_tool_map: map.clone(),
    });
    assert!(r4.clear_alert);
    assert_eq!(r4.next_checkpoint.transition_epoch, 2);

    // An intentional pause in the new epoch now emits Paused normally.
    let intentional_pause = snapshot(
        wire::PrintJobState::Paused,
        Some("benchy.gcode"),
        Some("Pause after layer 12"),
        vec![(2, Some(true))],
    );
    let r5 = evaluate_alert(&wire::PrintAlertEvaluateRequest {
        checkpoint: r4.next_checkpoint,
        current: intentional_pause,
        used_slots: vec![0],
        active_tool_map: map,
    });
    assert!(matches!(
        r5.emit_alert,
        wire::OptionalPrintAlertEvent::Value(wire::PrintAlertEvent {
            kind: wire::PrintAlertKind::Paused,
            ..
        })
    ));
}

#[test]
fn unknown_state_preserves_checkpoint_and_complete_fires_once() {
    let cp = base_checkpoint(wire::PrintJobState::Printing, 3);
    let r_unknown = evaluate_alert(&wire::PrintAlertEvaluateRequest {
        checkpoint: cp.clone(),
        current: snapshot(wire::PrintJobState::Unknown, None, None, vec![]),
        used_slots: vec![0],
        active_tool_map: vec![],
    });
    assert_eq!(r_unknown.next_checkpoint, cp);
    assert!(!r_unknown.clear_alert);

    let done = snapshot(
        wire::PrintJobState::Complete,
        Some("benchy.gcode"),
        None,
        vec![],
    );
    let r_done = evaluate_alert(&wire::PrintAlertEvaluateRequest {
        checkpoint: r_unknown.next_checkpoint,
        current: done.clone(),
        used_slots: vec![0],
        active_tool_map: vec![],
    });
    assert!(matches!(
        r_done.emit_alert,
        wire::OptionalPrintAlertEvent::Value(wire::PrintAlertEvent {
            kind: wire::PrintAlertKind::Finished,
            ..
        })
    ));

    // Re-evaluating Complete stays deduplicated.
    let r_done_again = evaluate_alert(&wire::PrintAlertEvaluateRequest {
        checkpoint: r_done.next_checkpoint,
        current: done,
        used_slots: vec![0],
        active_tool_map: vec![],
    });
    assert!(matches!(
        r_done_again.emit_alert,
        wire::OptionalPrintAlertEvent::Absent(_)
    ));
}
