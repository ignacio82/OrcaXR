//! Release performance & memory benchmark for `orcaxr_gcode::short_tower_verify::ShortTowerVerifier`.
//! Run with:
//! `cargo test --release --manifest-path core/Cargo.toml -p orcaxr-gcode --test short_tower_bench -- --ignored --nocapture`

use orcaxr_gcode::Cancellation;
use orcaxr_gcode::short_tower_verify::{
    ClearanceEnvelopeDto, GantryYBandDto, RectDto, ShortTowerVerifier, ShortTowerVerifyLimits,
    ShroudExtentsDto, VerificationStatus,
};
use std::time::Instant;

fn u1_envelope() -> ClearanceEnvelopeDto {
    ClearanceEnvelopeDto {
        bed_rect_mm: RectDto {
            x_min: 0.5,
            y_min: 1.0,
            x_max: 270.5,
            y_max: 271.0,
        },
        max_safe_z_mm: 266.5,
        shroud_extents_mm: ShroudExtentsDto {
            neg_x: 28.0,
            pos_x: 48.0,
            neg_y: 42.0,
            pos_y: 35.0,
        },
        gantry_rod_clearance_mm: 20.0,
        gantry_y_band_mm: GantryYBandDto {
            neg_y: 38.0,
            pos_y: 45.0,
        },
        dock_macro_safe_z_margin_mm: 2.0,
        start_purge_keepouts_mm: vec![],
        bed_exclude_rects_mm: vec![],
        expected_tower_rect_mm: Some(RectDto {
            x_min: 10.0,
            y_min: 10.0,
            x_max: 60.0,
            y_max: 60.0,
        }),
    }
}

#[test]
#[ignore]
fn bench_100_mib_stream_under_budget() {
    // Build a repeatable ~64 KiB chunk of realistic safe short-tower G-code and stream 100 MiB.
    let header = b"G90\nM83\n;LAYER_CHANGE\n;TYPE:Outer wall\nG1 Z0.25 F3000\nG1 X160 Y200\nG1 X180 Y200 E0.5\n;TYPE:Prime tower\nG1 X20 Y20\nG1 X40 Y20 E0.5\n; WIPE_TOWER_END\n";
    let mut layer_chunk = Vec::with_capacity(65_536);
    layer_chunk
        .extend_from_slice(b";LAYER_CHANGE\n;TYPE:Outer wall\nG1 Z20.0 F3000\nG1 X160 Y200\n");
    let line = b"G1 X180.000 Y200.000 E0.12345\nG1 X160.000 Y200.000 E0.12345\n";
    while layer_chunk.len() + line.len() < 64_000 {
        layer_chunk.extend_from_slice(line);
    }
    layer_chunk.extend_from_slice(
        b"G1 Z22.5 F3000\nT1\nG90\nG1 Z22.5 F3000\nG1 X20 Y20\nG1 Z0.45\n;TYPE:Prime tower\nG1 X40 Y20 E0.5\n; WIPE_TOWER_END\nG1 Z22.5 F3000\n",
    );

    let target_bytes: usize = 100 * 1024 * 1024;
    let mut verifier = ShortTowerVerifier::new(
        u1_envelope(),
        ShortTowerVerifyLimits::default(),
        Cancellation::default(),
    )
    .expect("valid envelope");

    let start = Instant::now();
    verifier.push_utf8(header);
    let mut streamed = header.len();
    while streamed < target_bytes {
        verifier.push_utf8(&layer_chunk);
        streamed += layer_chunk.len();
    }
    let report = verifier.finish();
    let elapsed = start.elapsed();

    println!(
        "ShortTowerVerifier 100 MiB stream: status={:?}, bytes={}, lines={}, elapsed={:.2} ms",
        report.status,
        report.bytes_scanned,
        report.lines_scanned,
        elapsed.as_secs_f64() * 1000.0
    );
    assert_eq!(report.status, VerificationStatus::Passed);
    assert!(report.bytes_scanned >= target_bytes);
}
