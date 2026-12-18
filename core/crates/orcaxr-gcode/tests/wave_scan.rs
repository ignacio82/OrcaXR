use orcaxr_gcode::{Cancellation, Session, wave_scan::scan_wave_overhangs};

fn utf16(text: &str) -> Vec<u16> {
    text.encode_utf16().collect()
}

#[test]
fn non_wave_gcode_exits_inactive_in_o1_trailer_check() {
    let gcode = ";LAYER_CHANGE\n;Z:0.2\nG1 X10 Y10 E1.0\n; wave_overhangs = 0\n";
    let report = scan_wave_overhangs(&utf16(gcode), &Cancellation::default()).unwrap();
    assert!(!report.active);
    assert_eq!(report.wave_block_count, 0);
}

#[test]
fn debug_markers_disabled_is_reported_without_claiming_zero_waves() {
    let gcode = ";LAYER_CHANGE\n;Z:8.2\nG1 X10 Y10 E1.0\n; wave_overhangs = 1\n; wave_overhang_debug_gcode = 0\n";
    let report = scan_wave_overhangs(&utf16(gcode), &Cancellation::default()).unwrap();
    assert!(report.active);
    assert!(report.debug_markers_disabled);
    assert_eq!(report.wave_block_count, 0);
}

#[test]
fn tracks_m82_m83_g92_xy_motion_change_layer_and_ignores_travel_or_unretract_only_blocks() {
    let gcode = "\
M82
;LAYER_CHANGE
;Z:0.2
G92 E0
G1 X0 Y0 E0
; CHANGE_LAYER
;Z:8.2
; WAVE_OVERHANG_START
G0 X5 Y5
G1 E1.0
; WAVE_OVERHANG_END
; WAVE_OVERHANG_START
G1 X15 Y5 E2.5 F120
; WAVE_OVERHANG_END
M83
;LAYER_CHANGE
;Z:8.4
; WAVE_OVERHANG_START
G1 X20 Y5 E0.4 F120
; WAVE_OVERHANG_END
; wave_overhangs = 1
; wave_overhang_debug_gcode = 1
";
    let report = scan_wave_overhangs(&utf16(gcode), &Cancellation::default()).unwrap();
    assert!(report.active);
    assert!(!report.debug_markers_disabled);
    assert_eq!(
        report.wave_block_count, 2,
        "pure unretract block must not count"
    );
    assert_eq!(report.wave_layer_count, 2);
    assert_eq!(report.first_wave_layer, Some(2));
    assert_eq!(report.last_wave_layer, Some(3));
    assert_eq!(report.min_wave_z_mm, Some(8.2));
    assert_eq!(report.max_wave_z_mm, Some(8.4));
}

#[test]
fn session_wave_scan_round_trips_json() {
    let gcode = ";LAYER_CHANGE\n;Z:8.0\nM83\n; WAVE_OVERHANG_START\nG1 X10 Y0 E0.5\n; WAVE_OVERHANG_END\n; wave_overhangs = 1\n; wave_overhang_debug_gcode = 1\n";
    let units = utf16(gcode);
    let mut session = Session::new(units.len(), "{}", Cancellation::default()).unwrap();
    session.append(0, &units).unwrap();
    session.seal().unwrap();
    let json = session.wave_scan().unwrap();
    assert!(json.contains("\"active\":true"));
    assert!(json.contains("\"waveBlockCount\":1"));
    assert!(json.contains("\"firstWaveLayer\":1"));
}
