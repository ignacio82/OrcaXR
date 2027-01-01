//! Raw-byte zero-allocation streaming G-code line scanner and kinematic state
//! machine for `LivePrintPlan` (Phase A) and `TwinSession` (Phase B).
//!
//! Tracks exact raw `u64` byte offsets matching Klipper's `virtual_sdcard.file_position`
//! across UTF-8 BOMs, `\r\n`, `\n`, `\r`, and arbitrary non-UTF-8 comments without
//! rejecting invalid UTF-8 bytes or holding the whole file in memory.
use crate::{Cancellation, arc};

/// Maximum single line length retained in the rolling line buffer (`64 KiB`).
/// Lines longer than this (such as base64 thumbnails) are skipped safely while
/// still advancing exact raw byte offsets.
const MAX_LINE_BYTES: usize = 65_536;

/// Tool indices `>= 64` are slicer sentinels (`T255` parks the head).
pub const MAX_LOGICAL_TOOLS: u8 = 64;

/// Compact extrusion feature role IDs parsed from `;TYPE:` comments.
pub const ROLE_UNKNOWN: u16 = 0;
pub const ROLE_OUTER_WALL: u16 = 1;
pub const ROLE_INNER_WALL: u16 = 2;
pub const ROLE_TOP: u16 = 3;
pub const ROLE_BOTTOM: u16 = 4;
pub const ROLE_OVERHANG: u16 = 5;
pub const ROLE_BRIDGE: u16 = 6;
pub const ROLE_SUPPORT: u16 = 7;
pub const ROLE_SUPPORT_INTERFACE: u16 = 8;
pub const ROLE_PRIME_TOWER: u16 = 9;
pub const ROLE_INFILL: u16 = 10;
pub const ROLE_SKIRT_BRIM: u16 = 11;
pub const ROLE_CUSTOM: u16 = 12;

/// Outer-visible roles eligible for Phase B `ghost_polylines`.
#[inline]
pub fn is_outer_visible_role(role_id: u16) -> bool {
    matches!(
        role_id,
        ROLE_OUTER_WALL
            | ROLE_TOP
            | ROLE_BOTTOM
            | ROLE_OVERHANG
            | ROLE_BRIDGE
            | ROLE_SUPPORT
            | ROLE_SUPPORT_INTERFACE
            | ROLE_PRIME_TOWER
    )
}

/// Modal state bits packed into `LiveCheckpoint.modal_flags`.
pub const MODAL_ABS_XYZ: u8 = 1 << 0;
pub const MODAL_ABS_E: u8 = 1 << 1;
pub const MODAL_INCHES: u8 = 1 << 2;

/// Unassigned object sentinel (`EXCLUDE_OBJECT_START` inactive).
pub const NO_OBJECT_ID: u16 = u16::MAX;

/// Kinematic state snapshot mirrored into `LiveCheckpoint` so `TwinSession` can
/// seek directly to any checkpoint byte offset and resume decoding accurately.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct KinematicState {
    pub xyz_e: [f32; 4],
    pub origin_xyze: [f32; 4],
    pub cum_filament_mm: f64,
    pub layer_1based: u32,
    pub logical_tool: u8,
    pub role_id: u16,
    pub active_object_id: u16,
    pub width_mm: f32,
    pub height_mm: f32,
    pub feedrate_mm_min: f32,
    pub m73_remaining_s: Option<u32>,
    pub modal_flags: u8,
}

impl Default for KinematicState {
    fn default() -> Self {
        Self {
            xyz_e: [0.0; 4],
            origin_xyze: [0.0; 4],
            cum_filament_mm: 0.0,
            layer_1based: 1,
            logical_tool: 0,
            role_id: ROLE_UNKNOWN,
            active_object_id: NO_OBJECT_ID,
            width_mm: 0.42,
            height_mm: 0.2,
            feedrate_mm_min: 1800.0,
            m73_remaining_s: None,
            modal_flags: MODAL_ABS_XYZ | MODAL_ABS_E,
        }
    }
}

/// One parsed linear move (G0/G1 or linearized G2/G3 arc segment).
#[derive(Debug, Clone, Copy)]
pub struct MoveRecord {
    pub start_byte: u64,
    pub end_byte: u64,
    pub start: [f32; 3],
    pub end: [f32; 3],
    pub delta_e_mm: f64,
    pub is_extrusion: bool,
    pub layer_1based: u32,
    pub logical_tool: u8,
    pub role_id: u16,
    pub active_object_id: u16,
    pub width_mm: f32,
    pub height_mm: f32,
}

/// Events emitted by [`LineKernel`] as raw bytes stream through.
pub enum KernelEvent<'a> {
    Move(MoveRecord),
    LayerChange {
        byte_offset: u64,
        layer_1based: u32,
        z_mm: f32,
    },
    ToolChange {
        byte_offset: u64,
        layer_1based: u32,
        logical_tool: u8,
        m73_remaining_s: Option<u32>,
        cum_filament_mm: f64,
    },
    ExcludeObjectDefine {
        name: &'a str,
        polygon: Vec<[f32; 2]>,
    },
    ExcludeObjectStart {
        name: &'a str,
    },
    ExcludeObjectEnd,
}

/// Zero-allocation raw-byte streaming G-code kernel.
pub struct LineKernel {
    pub state: KinematicState,
    bytes_read: u64,
    line_start_byte: u64,
    line_buf: Vec<u8>,
    line_overflow: bool,
    saw_cr: bool,
    checked_bom: bool,
    saw_explicit_layer_change: bool,
    skip_layer_change_at: Option<u64>,
    last_extrusion_z: Option<f32>,
}

impl Default for LineKernel {
    fn default() -> Self {
        Self::new()
    }
}

impl LineKernel {
    pub fn new() -> Self {
        Self {
            state: KinematicState::default(),
            bytes_read: 0,
            line_start_byte: 0,
            line_buf: Vec::with_capacity(256),
            line_overflow: false,
            saw_cr: false,
            checked_bom: false,
            saw_explicit_layer_change: false,
            skip_layer_change_at: None,
            last_extrusion_z: None,
        }
    }

    /// Restores the kernel at a checkpoint byte offset for windowed replay.
    pub fn from_checkpoint(byte_offset: u64, state: KinematicState) -> Self {
        Self {
            state,
            bytes_read: byte_offset,
            line_start_byte: byte_offset,
            line_buf: Vec::with_capacity(256),
            line_overflow: false,
            saw_cr: false,
            checked_bom: byte_offset > 0,
            saw_explicit_layer_change: byte_offset > 0,
            skip_layer_change_at: (byte_offset > 0).then_some(byte_offset),
            last_extrusion_z: Some(state.xyz_e[2]),
        }
    }

    pub fn bytes_read(&self) -> u64 {
        self.bytes_read
    }

    pub fn set_active_object_id(&mut self, id: u16) {
        self.state.active_object_id = id;
    }

    pub fn push(
        &mut self,
        chunk: &[u8],
        mut on_event: impl FnMut(&mut KinematicState, KernelEvent<'_>),
    ) {
        for &byte in chunk {
            let pos = self.bytes_read;
            self.bytes_read += 1;

            if self.saw_cr {
                self.saw_cr = false;
                if byte == b'\n' {
                    self.line_start_byte = self.bytes_read;
                    continue;
                }
            }

            if byte == b'\n' || byte == b'\r' {
                if byte == b'\r' {
                    self.saw_cr = true;
                }
                let start = self.line_start_byte;
                let end = pos;
                self.flush_line(start, end, &mut on_event);
                self.line_start_byte = self.bytes_read;
                continue;
            }

            if !self.line_overflow {
                if self.line_buf.len() < MAX_LINE_BYTES {
                    self.line_buf.push(byte);
                } else {
                    self.line_overflow = true;
                    self.line_buf.clear();
                }
            }
        }
    }

    pub fn finish(&mut self, mut on_event: impl FnMut(&mut KinematicState, KernelEvent<'_>)) {
        if !self.line_buf.is_empty() || self.line_overflow {
            let start = self.line_start_byte;
            let end = self.bytes_read;
            self.flush_line(start, end, &mut on_event);
            self.line_start_byte = self.bytes_read;
        }
    }

    fn flush_line(
        &mut self,
        start_byte: u64,
        end_byte: u64,
        on_event: &mut impl FnMut(&mut KinematicState, KernelEvent<'_>),
    ) {
        let overflow = self.line_overflow;
        self.line_overflow = false;
        if overflow {
            self.line_buf.clear();
            return;
        }
        let strip_bom = if !self.checked_bom {
            self.checked_bom = true;
            self.line_buf.starts_with(&[0xEF, 0xBB, 0xBF])
        } else {
            false
        };
        let line = std::mem::take(&mut self.line_buf);
        let effective = if strip_bom {
            &line[3..]
        } else {
            line.as_slice()
        };
        self.process_line(effective, start_byte, end_byte, on_event);
        self.line_buf = line;
        self.line_buf.clear();
    }

    fn process_line(
        &mut self,
        raw: &[u8],
        start_byte: u64,
        end_byte: u64,
        on_event: &mut impl FnMut(&mut KinematicState, KernelEvent<'_>),
    ) {
        let trimmed = trim_ascii(raw);
        if trimmed.is_empty() {
            return;
        }

        // Split statement and comment at first `;`.
        let (stmt, comment) = match trimmed.iter().position(|&b| b == b';') {
            Some(idx) => (
                trim_ascii(&trimmed[..idx]),
                Some(trim_ascii(&trimmed[idx + 1..])),
            ),
            None => (trimmed, None),
        };

        if let Some(c) = comment {
            self.process_comment(c, start_byte, on_event);
        }

        if stmt.is_empty() {
            return;
        }

        // Strip optional N-line-number prefix (e.g. `N123 G1 ...`).
        let stmt = strip_line_number(stmt);
        if stmt.is_empty() {
            return;
        }

        // Klipper extended commands (`EXCLUDE_OBJECT_*`, `SET_PRINT_STATS_INFO`).
        if let Some(rest) = strip_ascii_cmd(stmt, b"EXCLUDE_OBJECT_DEFINE") {
            self.parse_exclude_object_define(rest, on_event);
            return;
        }
        if let Some(rest) = strip_ascii_cmd(stmt, b"EXCLUDE_OBJECT_START") {
            if let Some(name) = extract_kv_value(rest, b"NAME") {
                on_event(&mut self.state, KernelEvent::ExcludeObjectStart { name });
            }
            return;
        }
        if strip_ascii_cmd(stmt, b"EXCLUDE_OBJECT_END").is_some() {
            on_event(&mut self.state, KernelEvent::ExcludeObjectEnd);
            return;
        }
        if let Some(rest) = strip_ascii_cmd(stmt, b"SET_PRINT_STATS_INFO") {
            if let Some(layer_str) = extract_kv_value(rest, b"CURRENT_LAYER")
                && let Ok(layer) = layer_str.parse::<u32>()
                && layer > 0
                && layer != self.state.layer_1based
            {
                self.saw_explicit_layer_change = true;
                self.state.layer_1based = layer;
                let z_mm = self.state.xyz_e[2];
                on_event(
                    &mut self.state,
                    KernelEvent::LayerChange {
                        byte_offset: start_byte,
                        layer_1based: layer,
                        z_mm,
                    },
                );
            }
            return;
        }

        // Standard G/M/T commands.
        let first = stmt[0].to_ascii_uppercase();
        let (code_val, mut rest) = match parse_u32_prefix(&stmt[1..]) {
            Some(parsed) => parsed,
            None => return,
        };
        // Strip checksum `*NN` if present.
        if let Some(star) = rest.iter().position(|&b| b == b'*') {
            rest = &rest[..star];
        }

        match first {
            b'G' => match code_val {
                0 | 1 => self.handle_linear_move(rest, start_byte, end_byte, on_event),
                2 | 3 => self.handle_arc_move(code_val == 3, rest, start_byte, end_byte, on_event),
                20 => self.state.modal_flags |= MODAL_INCHES,
                21 => self.state.modal_flags &= !MODAL_INCHES,
                90 => self.state.modal_flags |= MODAL_ABS_XYZ,
                91 => self.state.modal_flags &= !MODAL_ABS_XYZ,
                92 => self.handle_g92(rest),
                _ => {}
            },
            b'M' => match code_val {
                73 => self.handle_m73(rest),
                82 => self.state.modal_flags |= MODAL_ABS_E,
                83 => self.state.modal_flags &= !MODAL_ABS_E,
                _ => {}
            },
            b'T' => {
                if code_val < u32::from(MAX_LOGICAL_TOOLS) {
                    let tool = code_val as u8;
                    let changed = tool != self.state.logical_tool;
                    self.state.logical_tool = tool;
                    if changed {
                        let layer_1based = self.state.layer_1based;
                        let m73_remaining_s = self.state.m73_remaining_s;
                        let cum_filament_mm = self.state.cum_filament_mm;
                        on_event(
                            &mut self.state,
                            KernelEvent::ToolChange {
                                byte_offset: start_byte,
                                layer_1based,
                                logical_tool: tool,
                                m73_remaining_s,
                                cum_filament_mm,
                            },
                        );
                    }
                }
            }
            _ => {}
        }
    }

    fn process_comment(
        &mut self,
        comment: &[u8],
        byte_offset: u64,
        on_event: &mut impl FnMut(&mut KinematicState, KernelEvent<'_>),
    ) {
        if eq_ascii_icase(comment, b"LAYER_CHANGE") {
            if self.skip_layer_change_at == Some(byte_offset) {
                self.skip_layer_change_at = None;
                self.saw_explicit_layer_change = true;
            } else if self.saw_explicit_layer_change {
                self.state.layer_1based = self.state.layer_1based.saturating_add(1);
            } else {
                self.saw_explicit_layer_change = true;
                self.state.layer_1based = 1;
            }
            let layer_1based = self.state.layer_1based;
            let z_mm = self.state.xyz_e[2];
            on_event(
                &mut self.state,
                KernelEvent::LayerChange {
                    byte_offset,
                    layer_1based,
                    z_mm,
                },
            );
            return;
        }
        if let Some(val) = strip_ascii_prefix_icase(comment, b"LAYER:") {
            if let Ok(n) = std::str::from_utf8(trim_ascii(val))
                .unwrap_or("")
                .parse::<i64>()
                && n >= 0
            {
                let next_layer = (n as u32).saturating_add(1);
                self.saw_explicit_layer_change = true;
                if next_layer != self.state.layer_1based {
                    self.state.layer_1based = next_layer;
                    let z_mm = self.state.xyz_e[2];
                    on_event(
                        &mut self.state,
                        KernelEvent::LayerChange {
                            byte_offset,
                            layer_1based: next_layer,
                            z_mm,
                        },
                    );
                }
            }
            return;
        }
        if let Some(val) = strip_ascii_prefix_icase(comment, b"TYPE:") {
            self.state.role_id = classify_role(trim_ascii(val));
            return;
        }
        if let Some(val) = strip_ascii_prefix_icase(comment, b"HEIGHT:") {
            if let Some(h) = parse_f32_ascii(trim_ascii(val))
                && h > 0.0
                && h < 10.0
            {
                self.state.height_mm = h;
            }
            return;
        }
        if let Some(val) = strip_ascii_prefix_icase(comment, b"WIDTH:") {
            if let Some(w) = parse_f32_ascii(trim_ascii(val))
                && w > 0.0
                && w < 10.0
            {
                self.state.width_mm = w;
            }
            return;
        }
        if let Some(val) = strip_ascii_prefix_icase(comment, b"Z:")
            && let Some(z) = parse_f32_ascii(trim_ascii(val))
            && z.is_finite()
        {
            self.state.xyz_e[2] = z;
        }
    }

    fn handle_m73(&mut self, rest: &[u8]) {
        let params = parse_word_params(rest);
        if let Some(rem_min) = params.get(b'R')
            && rem_min.is_finite()
            && rem_min >= 0.0
        {
            let secs = (rem_min * 60.0).round();
            if secs.is_finite() && secs >= 0.0 && secs <= u32::MAX as f64 {
                self.state.m73_remaining_s = Some(secs as u32);
            }
        }
    }

    fn handle_g92(&mut self, rest: &[u8]) {
        let params = parse_word_params(rest);
        let scale = if (self.state.modal_flags & MODAL_INCHES) != 0 {
            25.4
        } else {
            1.0
        };
        let mut any = false;
        if let Some(x) = params.get(b'X') {
            self.state.origin_xyze[0] = (self.state.xyz_e[0] as f64 - x * scale) as f32;
            any = true;
        }
        if let Some(y) = params.get(b'Y') {
            self.state.origin_xyze[1] = (self.state.xyz_e[1] as f64 - y * scale) as f32;
            any = true;
        }
        if let Some(z) = params.get(b'Z') {
            self.state.origin_xyze[2] = (self.state.xyz_e[2] as f64 - z * scale) as f32;
            any = true;
        }
        if let Some(e) = params.get(b'E') {
            self.state.origin_xyze[3] = (self.state.xyz_e[3] as f64 - e * scale) as f32;
            any = true;
        }
        if !any {
            self.state.origin_xyze = self.state.xyz_e;
        }
    }

    fn handle_linear_move(
        &mut self,
        rest: &[u8],
        start_byte: u64,
        end_byte: u64,
        on_event: &mut impl FnMut(&mut KinematicState, KernelEvent<'_>),
    ) {
        let params = parse_word_params(rest);
        let scale = if (self.state.modal_flags & MODAL_INCHES) != 0 {
            25.4
        } else {
            1.0
        };
        let abs_xyz = (self.state.modal_flags & MODAL_ABS_XYZ) != 0;
        let abs_e = (self.state.modal_flags & MODAL_ABS_E) != 0;

        if let Some(f_val) = params.get(b'F')
            && f_val.is_finite()
            && f_val > 0.0
        {
            self.state.feedrate_mm_min = (f_val * scale) as f32;
        }

        let start = [
            self.state.xyz_e[0],
            self.state.xyz_e[1],
            self.state.xyz_e[2],
        ];
        let mut end = start;
        if let Some(x) = params.get(b'X') {
            let v = x * scale;
            end[0] = if abs_xyz {
                (self.state.origin_xyze[0] as f64 + v) as f32
            } else {
                (start[0] as f64 + v) as f32
            };
        }
        if let Some(y) = params.get(b'Y') {
            let v = y * scale;
            end[1] = if abs_xyz {
                (self.state.origin_xyze[1] as f64 + v) as f32
            } else {
                (start[1] as f64 + v) as f32
            };
        }
        if let Some(z) = params.get(b'Z') {
            let v = z * scale;
            end[2] = if abs_xyz {
                (self.state.origin_xyze[2] as f64 + v) as f32
            } else {
                (start[2] as f64 + v) as f32
            };
        }

        let mut delta_e = 0.0_f64;
        if let Some(e) = params.get(b'E') {
            let v = e * scale;
            if abs_e {
                let target_e = self.state.origin_xyze[3] as f64 + v;
                delta_e = target_e - self.state.xyz_e[3] as f64;
                self.state.xyz_e[3] = target_e as f32;
            } else {
                delta_e = v;
                self.state.xyz_e[3] = (self.state.xyz_e[3] as f64 + v) as f32;
            }
        }

        self.state.xyz_e[0] = end[0];
        self.state.xyz_e[1] = end[1];
        self.state.xyz_e[2] = end[2];

        let moved_xyz = (end[0] - start[0]).abs() > 1e-6
            || (end[1] - start[1]).abs() > 1e-6
            || (end[2] - start[2]).abs() > 1e-6;
        let is_extrusion = delta_e > 1e-6 && moved_xyz;
        if delta_e > 0.0 {
            self.state.cum_filament_mm += delta_e;
        }

        // Implicit layer change fallback for files lacking `;LAYER_CHANGE` comments.
        if is_extrusion && !self.saw_explicit_layer_change {
            if let Some(prev_z) = self.last_extrusion_z {
                if end[2] > prev_z + 0.02 {
                    self.state.layer_1based = self.state.layer_1based.saturating_add(1);
                    let layer_1based = self.state.layer_1based;
                    on_event(
                        &mut self.state,
                        KernelEvent::LayerChange {
                            byte_offset: start_byte,
                            layer_1based,
                            z_mm: end[2],
                        },
                    );
                }
            } else {
                let layer_1based = self.state.layer_1based;
                on_event(
                    &mut self.state,
                    KernelEvent::LayerChange {
                        byte_offset: start_byte,
                        layer_1based,
                        z_mm: end[2],
                    },
                );
            }
            self.last_extrusion_z = Some(end[2]);
        }

        if moved_xyz {
            let mv = MoveRecord {
                start_byte,
                end_byte,
                start,
                end,
                delta_e_mm: if is_extrusion { delta_e } else { 0.0 },
                is_extrusion,
                layer_1based: self.state.layer_1based,
                logical_tool: self.state.logical_tool,
                role_id: self.state.role_id,
                active_object_id: self.state.active_object_id,
                width_mm: self.state.width_mm,
                height_mm: self.state.height_mm,
            };
            on_event(&mut self.state, KernelEvent::Move(mv));
        }
    }

    fn handle_arc_move(
        &mut self,
        ccw: bool,
        rest: &[u8],
        start_byte: u64,
        end_byte: u64,
        on_event: &mut impl FnMut(&mut KinematicState, KernelEvent<'_>),
    ) {
        let params = parse_word_params(rest);
        let scale = if (self.state.modal_flags & MODAL_INCHES) != 0 {
            25.4
        } else {
            1.0
        };
        let abs_xyz = (self.state.modal_flags & MODAL_ABS_XYZ) != 0;
        let abs_e = (self.state.modal_flags & MODAL_ABS_E) != 0;

        if let Some(f_val) = params.get(b'F')
            && f_val.is_finite()
            && f_val > 0.0
        {
            self.state.feedrate_mm_min = (f_val * scale) as f32;
        }

        let start = [
            self.state.xyz_e[0] as f64,
            self.state.xyz_e[1] as f64,
            self.state.xyz_e[2] as f64,
        ];
        let mut end = start;
        if let Some(x) = params.get(b'X') {
            end[0] = if abs_xyz {
                self.state.origin_xyze[0] as f64 + x * scale
            } else {
                start[0] + x * scale
            };
        }
        if let Some(y) = params.get(b'Y') {
            end[1] = if abs_xyz {
                self.state.origin_xyze[1] as f64 + y * scale
            } else {
                start[1] + y * scale
            };
        }
        if let Some(z) = params.get(b'Z') {
            end[2] = if abs_xyz {
                self.state.origin_xyze[2] as f64 + z * scale
            } else {
                start[2] + z * scale
            };
        }

        let mut delta_e = 0.0_f64;
        if let Some(e) = params.get(b'E') {
            let v = e * scale;
            if abs_e {
                let target_e = self.state.origin_xyze[3] as f64 + v;
                delta_e = target_e - self.state.xyz_e[3] as f64;
                self.state.xyz_e[3] = target_e as f32;
            } else {
                delta_e = v;
                self.state.xyz_e[3] = (self.state.xyz_e[3] as f64 + v) as f32;
            }
        }

        let i_off = params.get(b'I').unwrap_or(0.0) * scale;
        let j_off = params.get(b'J').unwrap_or(0.0) * scale;
        let center = [start[0] + i_off, start[1] + j_off];
        let radius = arc::length(i_off, j_off);
        let angle = arc::radians([start[0], start[1]], [end[0], end[1]], center, ccw);
        let cancel = Cancellation::default();
        let points_opt = arc::plan(radius, angle, end[2] - start[2])
            .filter(|plan| plan.count <= 2048)
            .and_then(|plan| {
                arc::points(plan, start, center, ccw, true, &cancel)
                    .ok()
                    .flatten()
            });

        self.state.xyz_e[0] = end[0] as f32;
        self.state.xyz_e[1] = end[1] as f32;
        self.state.xyz_e[2] = end[2] as f32;

        if delta_e > 0.0 {
            self.state.cum_filament_mm += delta_e;
        }
        let is_extrusion = delta_e > 1e-6;

        if let Some(pts) = points_opt
            && pts.count > 0
        {
            let total_segs = pts.count + 1;
            let seg_e = if is_extrusion {
                delta_e / total_segs as f64
            } else {
                0.0
            };
            let mut prev = [start[0] as f32, start[1] as f32, start[2] as f32];
            for idx in 0..pts.count {
                let next = [pts.x[idx], pts.y[idx], pts.z[idx]];
                let mv = MoveRecord {
                    start_byte,
                    end_byte,
                    start: prev,
                    end: next,
                    delta_e_mm: seg_e,
                    is_extrusion,
                    layer_1based: self.state.layer_1based,
                    logical_tool: self.state.logical_tool,
                    role_id: self.state.role_id,
                    active_object_id: self.state.active_object_id,
                    width_mm: self.state.width_mm,
                    height_mm: self.state.height_mm,
                };
                on_event(&mut self.state, KernelEvent::Move(mv));
                prev = next;
            }
            let final_pt = [end[0] as f32, end[1] as f32, end[2] as f32];
            let mv = MoveRecord {
                start_byte,
                end_byte,
                start: prev,
                end: final_pt,
                delta_e_mm: seg_e,
                is_extrusion,
                layer_1based: self.state.layer_1based,
                logical_tool: self.state.logical_tool,
                role_id: self.state.role_id,
                active_object_id: self.state.active_object_id,
                width_mm: self.state.width_mm,
                height_mm: self.state.height_mm,
            };
            on_event(&mut self.state, KernelEvent::Move(mv));
        } else {
            let mv = MoveRecord {
                start_byte,
                end_byte,
                start: [start[0] as f32, start[1] as f32, start[2] as f32],
                end: [end[0] as f32, end[1] as f32, end[2] as f32],
                delta_e_mm: if is_extrusion { delta_e } else { 0.0 },
                is_extrusion,
                layer_1based: self.state.layer_1based,
                logical_tool: self.state.logical_tool,
                role_id: self.state.role_id,
                active_object_id: self.state.active_object_id,
                width_mm: self.state.width_mm,
                height_mm: self.state.height_mm,
            };
            on_event(&mut self.state, KernelEvent::Move(mv));
        }
    }

    fn parse_exclude_object_define(
        &mut self,
        rest: &[u8],
        on_event: &mut impl FnMut(&mut KinematicState, KernelEvent<'_>),
    ) {
        let Some(name) = extract_kv_value(rest, b"NAME") else {
            return;
        };
        let mut polygon = Vec::new();
        if let Some(poly_str) = extract_kv_value(rest, b"POLYGON") {
            parse_polygon_2d(poly_str, &mut polygon);
        }
        on_event(
            &mut self.state,
            KernelEvent::ExcludeObjectDefine { name, polygon },
        );
    }
}

/// Fixed-size stack map for standard G-code single-letter word parameters (`A`..`Z`).
struct WordParams {
    present: u32,
    values: [f64; 26],
}

impl WordParams {
    #[inline]
    fn get(&self, letter: u8) -> Option<f64> {
        let idx = usize::from(letter.to_ascii_uppercase().wrapping_sub(b'A'));
        if idx < 26 && (self.present & (1u32 << idx)) != 0 {
            Some(self.values[idx])
        } else {
            None
        }
    }
}

fn parse_word_params(bytes: &[u8]) -> WordParams {
    let mut out = WordParams {
        present: 0,
        values: [0.0; 26],
    };
    let mut i = 0;
    while i < bytes.len() {
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let c = bytes[i].to_ascii_uppercase();
        if !c.is_ascii_uppercase() {
            while i < bytes.len() && !bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            continue;
        }
        i += 1;
        let start = i;
        while i < bytes.len() && !bytes[i].is_ascii_whitespace() && !bytes[i].is_ascii_alphabetic()
        {
            i += 1;
        }
        // Handle scientific notation exponent like `1e-5`
        if i < bytes.len() && (bytes[i] == b'e' || bytes[i] == b'E') && i > start {
            i += 1;
            if i < bytes.len() && (bytes[i] == b'+' || bytes[i] == b'-') {
                i += 1;
            }
            while i < bytes.len() && bytes[i].is_ascii_digit() {
                i += 1;
            }
        }
        if i > start
            && let Ok(s) = std::str::from_utf8(&bytes[start..i])
            && let Ok(val) = s.parse::<f64>()
            && val.is_finite()
        {
            let idx = usize::from(c - b'A');
            out.present |= 1u32 << idx;
            out.values[idx] = val;
        }
    }
    out
}

fn trim_ascii(bytes: &[u8]) -> &[u8] {
    let start = bytes
        .iter()
        .position(|b| !matches!(b, b' ' | b'\t' | b'\r' | b'\n'))
        .unwrap_or(bytes.len());
    let end = bytes
        .iter()
        .rposition(|b| !matches!(b, b' ' | b'\t' | b'\r' | b'\n'))
        .map_or(start, |idx| idx + 1);
    &bytes[start..end]
}

fn strip_line_number(stmt: &[u8]) -> &[u8] {
    if stmt.len() > 1 && stmt[0].eq_ignore_ascii_case(&b'N') && stmt[1].is_ascii_digit() {
        let mut i = 1;
        while i < stmt.len() && stmt[i].is_ascii_digit() {
            i += 1;
        }
        trim_ascii(&stmt[i..])
    } else {
        stmt
    }
}

fn strip_ascii_cmd<'a>(stmt: &'a [u8], cmd: &[u8]) -> Option<&'a [u8]> {
    if stmt.len() < cmd.len() {
        return None;
    }
    if !stmt[..cmd.len()].eq_ignore_ascii_case(cmd) {
        return None;
    }
    if stmt.len() == cmd.len() {
        return Some(&[]);
    }
    if matches!(stmt[cmd.len()], b' ' | b'\t') {
        Some(trim_ascii(&stmt[cmd.len()..]))
    } else {
        None
    }
}

fn strip_ascii_prefix_icase<'a>(haystack: &'a [u8], prefix: &[u8]) -> Option<&'a [u8]> {
    if haystack.len() >= prefix.len() && haystack[..prefix.len()].eq_ignore_ascii_case(prefix) {
        Some(&haystack[prefix.len()..])
    } else {
        None
    }
}

fn eq_ascii_icase(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.eq_ignore_ascii_case(b)
}

fn parse_u32_prefix(bytes: &[u8]) -> Option<(u32, &[u8])> {
    let mut i = 0;
    let mut value: u64 = 0;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        value = value
            .saturating_mul(10)
            .saturating_add(u64::from(bytes[i] - b'0'));
        i += 1;
    }
    if i == 0 || value > u64::from(u32::MAX) {
        return None;
    }
    if i < bytes.len() && !matches!(bytes[i], b' ' | b'\t' | b'*') {
        // Reject malformed tokens like `T1A` or `G1.5`.
        return None;
    }
    Some((value as u32, &bytes[i..]))
}

fn parse_f32_ascii(bytes: &[u8]) -> Option<f32> {
    std::str::from_utf8(bytes).ok()?.parse::<f32>().ok()
}

/// Extracts `KEY=VALUE` from a Klipper macro line (`VALUE` runs until whitespace,
/// respecting brackets `[...]` or quotes `"..."`).
fn extract_kv_value<'a>(rest: &'a [u8], key: &[u8]) -> Option<&'a str> {
    let mut i = 0;
    while i < rest.len() {
        while i < rest.len() && rest[i].is_ascii_whitespace() {
            i += 1;
        }
        let token_start = i;
        let mut depth = 0usize;
        let mut in_quotes = false;
        while i < rest.len() {
            let b = rest[i];
            if b == b'"' {
                in_quotes = !in_quotes;
            } else if !in_quotes {
                if b == b'[' {
                    depth += 1;
                } else if b == b']' {
                    depth = depth.saturating_sub(1);
                } else if b.is_ascii_whitespace() && depth == 0 {
                    break;
                }
            }
            i += 1;
        }
        let token = &rest[token_start..i];
        if let Some(eq) = token.iter().position(|&b| b == b'=')
            && token[..eq].eq_ignore_ascii_case(key)
        {
            let mut val = &token[eq + 1..];
            if val.len() >= 2 && val[0] == b'"' && val[val.len() - 1] == b'"' {
                val = &val[1..val.len() - 1];
            }
            return std::str::from_utf8(val).ok();
        }
    }
    None
}

/// Parses `[[x0,y0],[x1,y1],...]` (capped at 64 vertices).
fn parse_polygon_2d(raw: &str, out: &mut Vec<[f32; 2]>) {
    let bytes = raw.as_bytes();
    let mut i = 0;
    while i < bytes.len() && out.len() < 64 {
        if bytes[i] == b'[' {
            i += 1;
            if i < bytes.len() && bytes[i] == b'[' {
                continue;
            }
            let start = i;
            while i < bytes.len() && bytes[i] != b']' {
                i += 1;
            }
            if i < bytes.len() {
                let pair = &raw[start..i];
                if let Some((xs, ys)) = pair.split_once(',')
                    && let (Ok(x), Ok(y)) = (xs.trim().parse::<f32>(), ys.trim().parse::<f32>())
                    && x.is_finite()
                    && y.is_finite()
                {
                    out.push([x, y]);
                }
                i += 1;
            }
        } else {
            i += 1;
        }
    }
}

fn classify_role(role: &[u8]) -> u16 {
    if eq_ascii_icase(role, b"Outer wall") || eq_ascii_icase(role, b"External perimeter") {
        ROLE_OUTER_WALL
    } else if eq_ascii_icase(role, b"Inner wall") || eq_ascii_icase(role, b"Perimeter") {
        ROLE_INNER_WALL
    } else if eq_ascii_icase(role, b"Top surface")
        || eq_ascii_icase(role, b"Top")
        || eq_ascii_icase(role, b"Top solid infill")
    {
        ROLE_TOP
    } else if eq_ascii_icase(role, b"Bottom surface")
        || eq_ascii_icase(role, b"Bottom")
        || eq_ascii_icase(role, b"Bottom solid infill")
    {
        ROLE_BOTTOM
    } else if eq_ascii_icase(role, b"Overhang wall") || eq_ascii_icase(role, b"Overhang perimeter")
    {
        ROLE_OVERHANG
    } else if eq_ascii_icase(role, b"Bridge") || eq_ascii_icase(role, b"Internal Bridge") {
        ROLE_BRIDGE
    } else if eq_ascii_icase(role, b"Support") || eq_ascii_icase(role, b"Support material") {
        ROLE_SUPPORT
    } else if eq_ascii_icase(role, b"Support interface")
        || eq_ascii_icase(role, b"Support material interface")
    {
        ROLE_SUPPORT_INTERFACE
    } else if eq_ascii_icase(role, b"Prime tower") || eq_ascii_icase(role, b"Wipe tower") {
        ROLE_PRIME_TOWER
    } else if eq_ascii_icase(role, b"Sparse infill")
        || eq_ascii_icase(role, b"Internal solid infill")
        || eq_ascii_icase(role, b"Solid infill")
        || eq_ascii_icase(role, b"Infill")
    {
        ROLE_INFILL
    } else if eq_ascii_icase(role, b"Skirt") || eq_ascii_icase(role, b"Brim") {
        ROLE_SKIRT_BRIM
    } else {
        ROLE_CUSTOM
    }
}
