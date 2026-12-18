//! Opt-in trailer-first Wave Overhangs confirmation scanner for `orcaxr_gcode::Session`.
//!
//! Operates directly over the session's already-sealed `&[u16]` source with O(1)
//! auxiliary memory. Non-wave files exit in O(1) after inspecting the trailing
//! 64 KiB `CONFIG_BLOCK`.

use crate::cancellation::Cancellation;
use crate::session::SessionError;
use serde::Serialize;

const TRAILER_UNITS: usize = 65_536;
const CANCEL_CHECK_INTERVAL: usize = 4096;

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WaveScanReport {
    pub active: bool,
    pub debug_markers_disabled: bool,
    pub wave_block_count: u64,
    pub wave_layer_count: u32,
    pub first_wave_layer: Option<u32>,
    pub last_wave_layer: Option<u32>,
    pub min_wave_z_mm: Option<f64>,
    pub max_wave_z_mm: Option<f64>,
}

fn trim_ascii(line: &[u16]) -> &[u16] {
    let mut start = 0;
    let mut end = line.len();
    while start < end && line[start] <= 0x20 {
        start += 1;
    }
    while end > start && line[end - 1] <= 0x20 {
        end -= 1;
    }
    &line[start..end]
}

fn starts_with_ascii(slice: &[u16], prefix: &[u8]) -> bool {
    slice.len() >= prefix.len()
        && slice[..prefix.len()]
            .iter()
            .zip(prefix.iter())
            .all(|(&u, &b)| u == u16::from(b))
}

fn starts_with_ascii_ci(slice: &[u16], prefix: &[u8]) -> bool {
    slice.len() >= prefix.len()
        && slice[..prefix.len()]
            .iter()
            .zip(prefix.iter())
            .all(|(&u, &b)| u < 0x80 && (u as u8).eq_ignore_ascii_case(&b))
}

fn parse_ascii_f64(slice: &[u16]) -> Option<f64> {
    let trimmed = trim_ascii(slice);
    if trimmed.is_empty() || trimmed.len() > 64 {
        return None;
    }
    let mut buf = [0u8; 64];
    for (i, &u) in trimmed.iter().enumerate() {
        if u >= 0x80 {
            return None;
        }
        buf[i] = u as u8;
    }
    std::str::from_utf8(&buf[..trimmed.len()])
        .ok()
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|v| v.is_finite())
}

fn parse_trailer_bool(val: &[u16]) -> Option<bool> {
    let v = trim_ascii(val);
    if v == [b'1' as u16] || starts_with_ascii_ci(v, b"true") && v.len() == 4 {
        Some(true)
    } else if v == [b'0' as u16] || starts_with_ascii_ci(v, b"false") && v.len() == 5 {
        Some(false)
    } else {
        None
    }
}

/// Inspects the trailing 64 KiB `CONFIG_BLOCK` for `; wave_overhangs =` and
/// `; wave_overhang_debug_gcode =`.
fn inspect_trailer(source: &[u16]) -> (bool, bool) {
    let mut start = source.len().saturating_sub(TRAILER_UNITS);
    if start > 0 {
        // Advance to the start of the next complete line.
        while start < source.len() && source[start] != b'\n' as u16 {
            start += 1;
        }
        if start < source.len() {
            start += 1;
        }
    }
    let mut wave_enabled = false;
    let mut debug_disabled = false;
    let mut pos = start;
    while pos < source.len() {
        let line_start = pos;
        while pos < source.len() && source[pos] != b'\n' as u16 {
            pos += 1;
        }
        let line = trim_ascii(&source[line_start..pos]);
        if pos < source.len() {
            pos += 1;
        }
        if let Some(rest) = line.strip_prefix(&[b';' as u16]) {
            let trimmed = trim_ascii(rest);
            if starts_with_ascii(trimmed, b"wave_overhangs") {
                let after = trim_ascii(&trimmed[b"wave_overhangs".len()..]);
                if let Some(val) = after.strip_prefix(&[b'=' as u16])
                    && let Some(b) = parse_trailer_bool(val)
                {
                    wave_enabled = b;
                }
            } else if starts_with_ascii(trimmed, b"wave_overhang_debug_gcode") {
                let after = trim_ascii(&trimmed[b"wave_overhang_debug_gcode".len()..]);
                if let Some(val) = after.strip_prefix(&[b'=' as u16])
                    && let Some(b) = parse_trailer_bool(val)
                {
                    debug_disabled = !b;
                }
            }
        }
    }
    (wave_enabled, debug_disabled)
}

#[derive(Default)]
struct MotionWords {
    cmd: u8, // 0=G0, 1=G1, 2=G2, 3=G3, 82=M82, 83=M83, 92=G92, 255=other
    x: Option<f64>,
    y: Option<f64>,
    z: Option<f64>,
    e: Option<f64>,
}

fn parse_gcode_words(line: &[u16]) -> MotionWords {
    // Strip trailing comment
    let code_end = line
        .iter()
        .position(|&u| u == b';' as u16)
        .unwrap_or(line.len());
    let code = trim_ascii(&line[..code_end]);
    let mut out = MotionWords {
        cmd: 255,
        ..Default::default()
    };
    if code.is_empty() {
        return out;
    }

    let mut i = 0;
    let mut first = true;
    while i < code.len() {
        while i < code.len() && code[i] <= 0x20 {
            i += 1;
        }
        if i >= code.len() {
            break;
        }
        let tok_start = i;
        while i < code.len() && code[i] > 0x20 {
            i += 1;
        }
        let tok = &code[tok_start..i];
        if tok.is_empty() || tok[0] >= 0x80 {
            if first {
                return out;
            }
            continue;
        }
        let letter = (tok[0] as u8).to_ascii_uppercase();
        if first {
            first = false;
            out.cmd = match letter {
                b'G' => match parse_ascii_f64(&tok[1..]).map(|v| v as i32) {
                    Some(0) => 0,
                    Some(1) => 1,
                    Some(2) => 2,
                    Some(3) => 3,
                    Some(92) => 92,
                    _ => return out,
                },
                b'M' => match parse_ascii_f64(&tok[1..]).map(|v| v as i32) {
                    Some(82) => 82,
                    Some(83) => 83,
                    _ => return out,
                },
                _ => return out,
            };
            if out.cmd == 82 || out.cmd == 83 {
                return out;
            }
            continue;
        }
        match letter {
            b'X' => out.x = parse_ascii_f64(&tok[1..]),
            b'Y' => out.y = parse_ascii_f64(&tok[1..]),
            b'Z' => out.z = parse_ascii_f64(&tok[1..]),
            b'E' => out.e = parse_ascii_f64(&tok[1..]),
            _ => {}
        }
    }
    out
}

pub fn scan_wave_overhangs(
    source: &[u16],
    cancel: &Cancellation,
) -> Result<WaveScanReport, SessionError> {
    if cancel.is_cancelled() {
        return Err(SessionError::Cancelled);
    }

    let (wave_enabled, debug_disabled) = inspect_trailer(source);
    if !wave_enabled {
        return Ok(WaveScanReport::default());
    }
    if debug_disabled {
        return Ok(WaveScanReport {
            active: true,
            debug_markers_disabled: true,
            ..Default::default()
        });
    }

    let mut report = WaveScanReport {
        active: true,
        debug_markers_disabled: false,
        ..Default::default()
    };

    let mut layer: u32 = 0;
    let mut current_z: Option<f64> = None;
    let mut relative_e = false;
    let mut last_e: f64 = 0.0;
    let mut last_x: Option<f64> = None;
    let mut last_y: Option<f64> = None;

    let mut in_wave = false;
    let mut block_has_extrusion = false;
    let mut last_wave_layer_recorded: Option<u32> = None;

    let mut record_block = |layer_num: u32, z_opt: Option<f64>| {
        let effective_layer = layer_num.max(1);
        report.wave_block_count += 1;
        if last_wave_layer_recorded != Some(effective_layer) {
            report.wave_layer_count += 1;
            last_wave_layer_recorded = Some(effective_layer);
        }
        if report.first_wave_layer.is_none() {
            report.first_wave_layer = Some(effective_layer);
        }
        report.last_wave_layer = Some(effective_layer);
        if let Some(z) = z_opt {
            report.min_wave_z_mm = Some(report.min_wave_z_mm.map_or(z, |m| m.min(z)));
            report.max_wave_z_mm = Some(report.max_wave_z_mm.map_or(z, |m| m.max(z)));
        }
    };

    let mut pos = 0;
    let mut line_count: usize = 0;
    while pos < source.len() {
        line_count += 1;
        if line_count.is_multiple_of(CANCEL_CHECK_INTERVAL) && cancel.is_cancelled() {
            return Err(SessionError::Cancelled);
        }
        let line_start = pos;
        while pos < source.len() && source[pos] != b'\n' as u16 {
            pos += 1;
        }
        let line = trim_ascii(&source[line_start..pos]);
        if pos < source.len() {
            pos += 1;
        }
        if line.is_empty() {
            continue;
        }

        if line[0] == b';' as u16 {
            if starts_with_ascii(line, b";LAYER_CHANGE")
                || starts_with_ascii(line, b"; CHANGE_LAYER")
            {
                layer = layer.saturating_add(1);
            } else if starts_with_ascii(line, b";Z:") {
                if let Some(z) = parse_ascii_f64(&line[3..]) {
                    current_z = Some(z);
                }
            } else if starts_with_ascii(line, b"; WAVE_OVERHANG_START") {
                in_wave = true;
                block_has_extrusion = false;
            } else if starts_with_ascii(line, b"; WAVE_OVERHANG_END") {
                if in_wave && block_has_extrusion {
                    record_block(layer, current_z);
                }
                in_wave = false;
                block_has_extrusion = false;
            }
            continue;
        }

        let words = parse_gcode_words(line);
        match words.cmd {
            82 => relative_e = false,
            83 => relative_e = true,
            92 => {
                if let Some(ev) = words.e {
                    last_e = ev;
                }
            }
            0..=3 => {
                if let Some(z) = words.z
                    && current_z.is_none()
                {
                    current_z = Some(z);
                }
                let moved_xy = words
                    .x
                    .is_some_and(|nx| last_x.is_none_or(|ox| (nx - ox).abs() > 1e-6))
                    || words
                        .y
                        .is_some_and(|ny| last_y.is_none_or(|oy| (ny - oy).abs() > 1e-6));
                let delta_e = match words.e {
                    Some(ev) => {
                        let d = if relative_e { ev } else { ev - last_e };
                        last_e = if relative_e { last_e + ev } else { ev };
                        d
                    }
                    None => 0.0,
                };
                if let Some(nx) = words.x {
                    last_x = Some(nx);
                }
                if let Some(ny) = words.y {
                    last_y = Some(ny);
                }
                if in_wave && words.cmd != 0 && moved_xy && delta_e > 1e-7 {
                    block_has_extrusion = true;
                }
            }
            _ => {}
        }
    }

    if in_wave && block_has_extrusion {
        record_block(layer, current_z);
    }

    Ok(report)
}
