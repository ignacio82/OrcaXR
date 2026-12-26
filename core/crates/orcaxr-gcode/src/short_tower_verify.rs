//! Standalone streaming UTF-8 causal 2.5D heightmap & 3-bucket macro verifier
//! (`ShortTowerVerifier`) for Short Prime Tower (No Sparse Layers).
//!
//! Keeps `orcaxr-gcode` free of `orcaxr-contracts` dependencies via self-contained
//! camelCase `serde_json` DTOs matching `contracts/project-intents.json`.
//!
//! Fixed memory budget: ~286 KiB on Snapmaker U1 (`1.0 mm` `non_tower_z` grid +
//! `1D` `row_max_z` ceiling), zero full-file buffering, zero-allocation `&[u8]`
//! line scanning, and O(1) Z-monotonic fast path skipping >99% of moves.
use crate::{Cancellation, arc};
use serde::{Deserialize, Serialize};

const CELL_MM: f64 = 1.0;
const DESCENT_THRESHOLD_MM: f64 = 0.5;
const COLLISION_EPS_MM: f64 = 0.05;
const DEFAULT_LINE_WIDTH_MM: f64 = 0.42;
const EXTRUSION_DILATION_EXTRA_MM: f64 = 0.71;
const LAYER_ZERO_PURGE_MAX_Z_MM: f64 = 1.0;
const TOWER_BOUND_EPS_MM: f64 = 2.0;

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RectDto {
    pub x_min: f64,
    pub y_min: f64,
    pub x_max: f64,
    pub y_max: f64,
}

impl RectDto {
    #[inline]
    fn contains_point(&self, x: f64, y: f64, margin: f64) -> bool {
        x >= self.x_min - margin
            && x <= self.x_max + margin
            && y >= self.y_min - margin
            && y <= self.y_max + margin
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShroudExtentsDto {
    pub neg_x: f64,
    pub pos_x: f64,
    pub neg_y: f64,
    pub pos_y: f64,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GantryYBandDto {
    pub neg_y: f64,
    pub pos_y: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClearanceEnvelopeDto {
    pub bed_rect_mm: RectDto,
    #[serde(default = "default_max_safe_z")]
    pub max_safe_z_mm: f64,
    pub shroud_extents_mm: ShroudExtentsDto,
    pub gantry_rod_clearance_mm: f64,
    pub gantry_y_band_mm: GantryYBandDto,
    pub dock_macro_safe_z_margin_mm: f64,
    #[serde(default)]
    pub start_purge_keepouts_mm: Vec<RectDto>,
    #[serde(default)]
    pub bed_exclude_rects_mm: Vec<RectDto>,
    #[serde(default)]
    pub expected_tower_rect_mm: Option<RectDto>,
}

fn default_max_safe_z() -> f64 {
    266.5
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortTowerVerifyLimits {
    pub max_bytes: usize,
    pub max_lines: u64,
    pub max_grid_cells: usize,
    pub max_samples_per_segment: usize,
}

impl Default for ShortTowerVerifyLimits {
    fn default() -> Self {
        Self {
            max_bytes: 512 * 1024 * 1024,
            max_lines: 20_000_000,
            max_grid_cells: 262_144,
            max_samples_per_segment: 4_096,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum VerificationStatus {
    Passed,
    Blocked,
    Unverifiable,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FailureMode {
    ToolheadShroud,
    GantryRodBand,
    OpaqueMacroLowZ,
    UnknownOpaqueMacro,
    LowZUnknownXy,
    MissingLayerMarkers,
    UnclosedPrimeTower,
    LayerZeroFootprintOverlap,
    BudgetExceeded,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortTowerWitnessDto {
    pub line_number: u64,
    pub failure_mode: FailureMode,
    pub nozzle_xyz_mm: [f64; 3],
    pub obstacle_xyz_mm: [f64; 3],
    pub required_clearance_mm: f64,
    pub actual_clearance_mm: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortTowerVerifyReport {
    pub status: VerificationStatus,
    pub lines_scanned: u64,
    pub bytes_scanned: usize,
    pub max_non_tower_z_mm: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub witness: Option<ShortTowerWitnessDto>,
}

pub struct ShortTowerVerifier {
    envelope: ClearanceEnvelopeDto,
    limits: ShortTowerVerifyLimits,
    cancellation: Cancellation,
    cols: usize,
    rows: usize,
    non_tower_z: Vec<f32>,
    row_max_z: Vec<f32>,
    global_max_non_tower_z: f64,
    line_buf: Vec<u8>,
    bytes_scanned: usize,
    lines_scanned: u64,
    // Modal state
    rel_pos: bool,
    rel_e: bool,
    inch_mode: bool,
    cur_x: f64,
    cur_y: f64,
    cur_z: f64,
    cur_e: f64,
    x_known: bool,
    y_known: bool,
    z_known: bool,
    line_width: f64,
    // Marker & block state
    layer_count: u64,
    saw_in_bed_extrusion: bool,
    in_prime_tower: bool,
    in_thumbnail: bool,
    in_wipe: bool,
    // First failure / unverifiable latch
    status: VerificationStatus,
    witness: Option<ShortTowerWitnessDto>,
}

impl ShortTowerVerifier {
    pub fn from_json(
        envelope_json: &str,
        limits: Option<ShortTowerVerifyLimits>,
        cancellation: Cancellation,
    ) -> Result<Self, String> {
        let envelope: ClearanceEnvelopeDto =
            serde_json::from_str(envelope_json).map_err(|e| format!("invalid envelope: {e}"))?;
        Self::new(envelope, limits.unwrap_or_default(), cancellation)
    }

    pub fn new(
        envelope: ClearanceEnvelopeDto,
        limits: ShortTowerVerifyLimits,
        cancellation: Cancellation,
    ) -> Result<Self, String> {
        let bed = envelope.bed_rect_mm;
        if ![
            bed.x_min,
            bed.y_min,
            bed.x_max,
            bed.y_max,
            envelope.gantry_rod_clearance_mm,
            envelope.dock_macro_safe_z_margin_mm,
        ]
        .iter()
        .all(|v| v.is_finite())
            || bed.x_max <= bed.x_min
            || bed.y_max <= bed.y_min
        {
            return Err("invalid bed_rect_mm or clearance parameters".into());
        }
        let cols = ((bed.x_max - bed.x_min) / CELL_MM).ceil().max(1.0) as usize;
        let rows = ((bed.y_max - bed.y_min) / CELL_MM).ceil().max(1.0) as usize;
        let cells = cols
            .checked_mul(rows)
            .ok_or_else(|| "grid size overflow".to_owned())?;
        if cells > limits.max_grid_cells {
            return Err("grid exceeds max_grid_cells budget".into());
        }
        Ok(Self {
            envelope,
            limits,
            cancellation,
            cols,
            rows,
            non_tower_z: vec![0.0f32; cells],
            row_max_z: vec![0.0f32; rows],
            global_max_non_tower_z: 0.0,
            line_buf: Vec::with_capacity(256),
            bytes_scanned: 0,
            lines_scanned: 0,
            rel_pos: false,
            rel_e: true,
            inch_mode: false,
            cur_x: 0.0,
            cur_y: 0.0,
            cur_z: 0.0,
            cur_e: 0.0,
            x_known: true,
            y_known: true,
            z_known: true,
            line_width: DEFAULT_LINE_WIDTH_MM,
            layer_count: 0,
            saw_in_bed_extrusion: false,
            in_prime_tower: false,
            in_thumbnail: false,
            in_wipe: false,
            status: VerificationStatus::Passed,
            witness: None,
        })
    }

    pub fn push_utf8(&mut self, chunk: &[u8]) {
        if self.status != VerificationStatus::Passed {
            return;
        }
        if self.cancellation.is_cancelled() {
            self.fail(
                VerificationStatus::Unverifiable,
                FailureMode::BudgetExceeded,
                [self.cur_x, self.cur_y, self.cur_z],
                [0.0, 0.0, 0.0],
                0.0,
                0.0,
            );
            return;
        }
        self.bytes_scanned = self.bytes_scanned.saturating_add(chunk.len());
        if self.bytes_scanned > self.limits.max_bytes {
            self.fail(
                VerificationStatus::Unverifiable,
                FailureMode::BudgetExceeded,
                [self.cur_x, self.cur_y, self.cur_z],
                [0.0, 0.0, 0.0],
                0.0,
                0.0,
            );
            return;
        }
        let mut start = 0usize;
        while start < chunk.len() && self.status == VerificationStatus::Passed {
            if let Some(rel_nl) = chunk[start..].iter().position(|&b| b == b'\n') {
                let end = start + rel_nl;
                if self.line_buf.is_empty() {
                    self.process_line(&chunk[start..end]);
                } else {
                    if self.line_buf.len() + (end - start) > 65_536 {
                        self.fail(
                            VerificationStatus::Unverifiable,
                            FailureMode::BudgetExceeded,
                            [self.cur_x, self.cur_y, self.cur_z],
                            [0.0, 0.0, 0.0],
                            0.0,
                            0.0,
                        );
                        return;
                    }
                    self.line_buf.extend_from_slice(&chunk[start..end]);
                    let line = std::mem::take(&mut self.line_buf);
                    self.process_line(&line);
                    self.line_buf = line;
                    self.line_buf.clear();
                }
                start = end + 1;
            } else {
                if self.line_buf.len() + (chunk.len() - start) > 65_536 {
                    self.fail(
                        VerificationStatus::Unverifiable,
                        FailureMode::BudgetExceeded,
                        [self.cur_x, self.cur_y, self.cur_z],
                        [0.0, 0.0, 0.0],
                        0.0,
                        0.0,
                    );
                    return;
                }
                self.line_buf.extend_from_slice(&chunk[start..]);
                break;
            }
        }
    }

    pub fn finish(mut self) -> ShortTowerVerifyReport {
        if self.status == VerificationStatus::Passed && !self.line_buf.is_empty() {
            let line = std::mem::take(&mut self.line_buf);
            self.process_line(&line);
        }
        if self.status == VerificationStatus::Passed && self.layer_count == 0 {
            self.fail(
                VerificationStatus::Blocked,
                FailureMode::MissingLayerMarkers,
                [self.cur_x, self.cur_y, self.cur_z],
                [0.0, 0.0, 0.0],
                1.0,
                0.0,
            );
        }
        if self.status == VerificationStatus::Passed && self.in_prime_tower {
            self.fail(
                VerificationStatus::Blocked,
                FailureMode::UnclosedPrimeTower,
                [self.cur_x, self.cur_y, self.cur_z],
                [0.0, 0.0, 0.0],
                1.0,
                0.0,
            );
        }
        ShortTowerVerifyReport {
            status: self.status,
            lines_scanned: self.lines_scanned,
            bytes_scanned: self.bytes_scanned,
            max_non_tower_z_mm: self.global_max_non_tower_z,
            witness: self.witness,
        }
    }

    pub fn finish_json(self) -> String {
        let report = self.finish();
        serde_json::to_string(&report).unwrap_or_else(|_| {
            r#"{"status":"unverifiable","linesScanned":0,"bytesScanned":0,"maxNonTowerZMm":0.0}"#
                .to_owned()
        })
    }

    fn fail(
        &mut self,
        status: VerificationStatus,
        mode: FailureMode,
        nozzle: [f64; 3],
        obstacle: [f64; 3],
        required: f64,
        actual: f64,
    ) {
        if self.status != VerificationStatus::Passed {
            return;
        }
        self.status = status;
        self.witness = Some(ShortTowerWitnessDto {
            line_number: self.lines_scanned,
            failure_mode: mode,
            nozzle_xyz_mm: nozzle,
            obstacle_xyz_mm: obstacle,
            required_clearance_mm: required,
            actual_clearance_mm: actual,
        });
    }

    fn process_line(&mut self, raw: &[u8]) {
        self.lines_scanned += 1;
        if self.lines_scanned > self.limits.max_lines {
            self.fail(
                VerificationStatus::Unverifiable,
                FailureMode::BudgetExceeded,
                [self.cur_x, self.cur_y, self.cur_z],
                [0.0, 0.0, 0.0],
                0.0,
                0.0,
            );
            return;
        }
        if (self.lines_scanned & 4095) == 0 && self.cancellation.is_cancelled() {
            self.fail(
                VerificationStatus::Unverifiable,
                FailureMode::BudgetExceeded,
                [self.cur_x, self.cur_y, self.cur_z],
                [0.0, 0.0, 0.0],
                0.0,
                0.0,
            );
            return;
        }

        let trimmed = trim_ascii(raw);
        if trimmed.is_empty() {
            return;
        }

        // Skip base64 thumbnail blocks cleanly.
        if self.in_thumbnail {
            if starts_with_ignore_case(trimmed, b"; thumbnail")
                && contains_ignore_case(trimmed, b"end")
            {
                self.in_thumbnail = false;
            }
            return;
        }
        if trimmed[0] == b';' {
            self.process_comment(trimmed);
            return;
        }

        let code = match trimmed.iter().position(|&b| b == b';') {
            Some(idx) => trim_ascii(&trimmed[..idx]),
            None => trimmed,
        };
        if code.is_empty() {
            return;
        }

        // Extract command token (ASCII uppercase comparison without allocation).
        let (head, rest) = split_first_word(code);
        if head.is_empty() {
            return;
        }

        // Motion commands: G0 / G1 / G2 / G3.
        if eq_ascii_upper(head, b"G0")
            || eq_ascii_upper(head, b"G00")
            || eq_ascii_upper(head, b"G1")
            || eq_ascii_upper(head, b"G01")
        {
            self.process_linear(rest);
            return;
        }
        if eq_ascii_upper(head, b"G2")
            || eq_ascii_upper(head, b"G02")
            || eq_ascii_upper(head, b"G3")
            || eq_ascii_upper(head, b"G03")
        {
            let ccw = head.last() == Some(&b'3');
            self.process_arc(rest, ccw);
            return;
        }

        // Modal / coordinate commands.
        if eq_ascii_upper(head, b"G90") {
            self.rel_pos = false;
            return;
        }
        if eq_ascii_upper(head, b"G91") {
            self.rel_pos = true;
            return;
        }
        if eq_ascii_upper(head, b"M82") {
            self.rel_e = false;
            return;
        }
        if eq_ascii_upper(head, b"M83") {
            self.rel_e = true;
            return;
        }
        if eq_ascii_upper(head, b"G20") {
            self.inch_mode = true;
            return;
        }
        if eq_ascii_upper(head, b"G21") {
            self.inch_mode = false;
            return;
        }
        if eq_ascii_upper(head, b"G92") {
            self.process_g92(rest);
            return;
        }

        // Before first in-bed non-purge extrusion (start gcode), allow start setup macros cleanly.
        if !self.saw_in_bed_extrusion {
            return;
        }

        // 3-Bucket Macro Policy (after first in-bed non-purge extrusion).
        if is_stationary_allowlisted(head, rest) {
            return;
        }
        if let Some(mutates_z) = audited_barrier_macro(head) {
            let required_z = self.global_max_non_tower_z + self.envelope.dock_macro_safe_z_margin_mm;
            if !self.z_known || self.cur_z < required_z - COLLISION_EPS_MM {
                self.fail(
                    VerificationStatus::Blocked,
                    FailureMode::OpaqueMacroLowZ,
                    [self.cur_x, self.cur_y, self.cur_z],
                    [self.cur_x, self.cur_y, self.global_max_non_tower_z],
                    required_z,
                    self.cur_z,
                );
                return;
            }
            self.x_known = false;
            self.y_known = false;
            if mutates_z {
                self.z_known = false;
            }
            return;
        }

        // Bucket 3: Unknown / unallowlisted macro unconditionally fails closed.
        self.fail(
            VerificationStatus::Blocked,
            FailureMode::UnknownOpaqueMacro,
            [self.cur_x, self.cur_y, self.cur_z],
            [self.cur_x, self.cur_y, self.global_max_non_tower_z],
            self.global_max_non_tower_z + self.envelope.dock_macro_safe_z_margin_mm,
            self.cur_z,
        );
    }

    fn process_comment(&mut self, trimmed: &[u8]) {
        if starts_with_ignore_case(trimmed, b"; thumbnail")
            && contains_ignore_case(trimmed, b"begin")
        {
            self.in_thumbnail = true;
            return;
        }
        if trimmed == b";LAYER_CHANGE" || trimmed == b"; CHANGE_LAYER" {
            self.layer_count += 1;
            self.in_prime_tower = false;
            return;
        }
        if trimmed == b"; WIPE_TOWER_END"
            || trimmed == b";WIPE_TOWER_END"
            || trimmed.starts_with(b"; printing object ")
        {
            self.in_prime_tower = false;
            return;
        }
        if trimmed == b";WIPE_START" {
            self.in_wipe = true;
            return;
        }
        if trimmed == b";WIPE_END" {
            self.in_wipe = false;
            return;
        }
        if let Some(rest) = trimmed
            .strip_prefix(b";TYPE:")
            .or_else(|| trimmed.strip_prefix(b"; FEATURE:"))
        {
            let tag = trim_ascii(rest);
            self.in_prime_tower = eq_ascii_ignore_case(tag, b"Prime tower");
            return;
        }
        if let Some(rest) = trimmed
            .strip_prefix(b";WIDTH:")
            .or_else(|| trimmed.strip_prefix(b"; LINE_WIDTH:"))
        {
            if let Some(w) = parse_f64_bytes(trim_ascii(rest)) {
                if w.is_finite() && w > 0.05 && w < 5.0 {
                    self.line_width = w;
                }
            }
        }
    }

    fn process_g92(&mut self, rest: &[u8]) {
        let mut has_xyz = false;
        let mut new_e: Option<f64> = None;
        for word in ByteWords::new(rest) {
            let b0 = word[0].to_ascii_uppercase();
            if matches!(b0, b'X' | b'Y' | b'Z') {
                has_xyz = true;
            } else if b0 == b'E' {
                if let Some(v) = parse_f64_bytes(&word[1..]) {
                    new_e = Some(v);
                }
            }
        }
        if has_xyz && self.saw_in_bed_extrusion {
            // Forbid G92 X/Y/Z coordinate spoofing mid-print.
            self.fail(
                VerificationStatus::Blocked,
                FailureMode::UnknownOpaqueMacro,
                [self.cur_x, self.cur_y, self.cur_z],
                [self.cur_x, self.cur_y, self.global_max_non_tower_z],
                self.global_max_non_tower_z + self.envelope.dock_macro_safe_z_margin_mm,
                self.cur_z,
            );
            return;
        }
        if let Some(e) = new_e {
            self.cur_e = e;
        }
    }

    fn process_linear(&mut self, rest: &[u8]) {
        let scale = if self.inch_mode { 25.4 } else { 1.0 };
        let mut x_arg: Option<f64> = None;
        let mut y_arg: Option<f64> = None;
        let mut z_arg: Option<f64> = None;
        let mut e_arg: Option<f64> = None;
        for word in ByteWords::new(rest) {
            if word.len() < 2 {
                continue;
            }
            let axis = word[0].to_ascii_uppercase();
            if !matches!(axis, b'X' | b'Y' | b'Z' | b'E') {
                continue;
            }
            let Some(val) = parse_f64_bytes(&word[1..]) else {
                continue;
            };
            if !val.is_finite() {
                self.fail(
                    VerificationStatus::Unverifiable,
                    FailureMode::BudgetExceeded,
                    [self.cur_x, self.cur_y, self.cur_z],
                    [0.0, 0.0, 0.0],
                    0.0,
                    0.0,
                );
                return;
            }
            match axis {
                b'X' => x_arg = Some(val * scale),
                b'Y' => y_arg = Some(val * scale),
                b'Z' => z_arg = Some(val * scale),
                b'E' => e_arg = Some(val * scale),
                _ => {}
            }
        }

        let start = [self.cur_x, self.cur_y, self.cur_z];
        let mut next = start;
        if let Some(x) = x_arg {
            next[0] = if self.rel_pos { self.cur_x + x } else { x };
            if !self.rel_pos {
                self.x_known = true;
            }
        }
        if let Some(y) = y_arg {
            next[1] = if self.rel_pos { self.cur_y + y } else { y };
            if !self.rel_pos {
                self.y_known = true;
            }
        }
        if let Some(z) = z_arg {
            next[2] = if self.rel_pos { self.cur_z + z } else { z };
            if !self.rel_pos {
                self.z_known = true;
            }
        }

        let delta_e = match e_arg {
            Some(e) if self.rel_e => e,
            Some(e) => {
                let d = e - self.cur_e;
                self.cur_e = e;
                d
            }
            None => 0.0,
        };
        let extruding = delta_e > 1e-6 && !self.in_wipe;

        self.check_and_rasterize_segment(start, next, extruding);
        self.cur_x = next[0];
        self.cur_y = next[1];
        self.cur_z = next[2];
    }

    fn process_arc(&mut self, rest: &[u8], ccw: bool) {
        let scale = if self.inch_mode { 25.4 } else { 1.0 };
        let mut x_arg: Option<f64> = None;
        let mut y_arg: Option<f64> = None;
        let mut z_arg: Option<f64> = None;
        let mut i_arg: f64 = 0.0;
        let mut j_arg: f64 = 0.0;
        let mut e_arg: Option<f64> = None;
        for word in ByteWords::new(rest) {
            if word.len() < 2 {
                continue;
            }
            let axis = word[0].to_ascii_uppercase();
            if !matches!(axis, b'X' | b'Y' | b'Z' | b'I' | b'J' | b'E') {
                continue;
            }
            let Some(val) = parse_f64_bytes(&word[1..]) else {
                continue;
            };
            if !val.is_finite() {
                self.fail(
                    VerificationStatus::Unverifiable,
                    FailureMode::BudgetExceeded,
                    [self.cur_x, self.cur_y, self.cur_z],
                    [0.0, 0.0, 0.0],
                    0.0,
                    0.0,
                );
                return;
            }
            match axis {
                b'X' => x_arg = Some(val * scale),
                b'Y' => y_arg = Some(val * scale),
                b'Z' => z_arg = Some(val * scale),
                b'I' => i_arg = val * scale,
                b'J' => j_arg = val * scale,
                b'E' => e_arg = Some(val * scale),
                _ => {}
            }
        }
        let start = [self.cur_x, self.cur_y, self.cur_z];
        let mut end = start;
        if let Some(x) = x_arg {
            end[0] = if self.rel_pos { self.cur_x + x } else { x };
            if !self.rel_pos {
                self.x_known = true;
            }
        }
        if let Some(y) = y_arg {
            end[1] = if self.rel_pos { self.cur_y + y } else { y };
            if !self.rel_pos {
                self.y_known = true;
            }
        }
        if let Some(z) = z_arg {
            end[2] = if self.rel_pos { self.cur_z + z } else { z };
            if !self.rel_pos {
                self.z_known = true;
            }
        }
        let delta_e = match e_arg {
            Some(e) if self.rel_e => e,
            Some(e) => {
                let d = e - self.cur_e;
                self.cur_e = e;
                d
            }
            None => 0.0,
        };
        let extruding = delta_e > 1e-6 && !self.in_wipe;

        let center = [start[0] + i_arg, start[1] + j_arg];
        let radius = arc::length(i_arg, j_arg);
        if !radius.is_finite() || radius <= 1e-6 {
            self.check_and_rasterize_segment(start, end, extruding);
            self.cur_x = end[0];
            self.cur_y = end[1];
            self.cur_z = end[2];
            return;
        }
        let sweep = arc::radians([start[0], start[1]], [end[0], end[1]], center, ccw);
        let arc_len = radius * sweep;
        let steps = (arc_len / CELL_MM).ceil().max(1.0) as usize;
        if steps > self.limits.max_samples_per_segment {
            self.fail(
                VerificationStatus::Unverifiable,
                FailureMode::BudgetExceeded,
                start,
                end,
                0.0,
                0.0,
            );
            return;
        }
        let start_ang = (start[1] - center[1]).atan2(start[0] - center[0]);
        let mut prev = start;
        for step in 1..=steps {
            let t = step as f64 / steps as f64;
            let ang = if ccw {
                start_ang + sweep * t
            } else {
                start_ang - sweep * t
            };
            let pt = if step == steps {
                end
            } else {
                [
                    center[0] + radius * ang.cos(),
                    center[1] + radius * ang.sin(),
                    start[2] + (end[2] - start[2]) * t,
                ]
            };
            self.check_and_rasterize_segment(prev, pt, extruding);
            if self.status != VerificationStatus::Passed {
                return;
            }
            prev = pt;
        }
        self.cur_x = end[0];
        self.cur_y = end[1];
        self.cur_z = end[2];
    }

    fn is_in_start_purge(&self, x: f64, y: f64, z: f64) -> bool {
        if z > LAYER_ZERO_PURGE_MAX_Z_MM {
            return false;
        }
        if !self.envelope.bed_rect_mm.contains_point(x, y, 0.0) {
            return true;
        }
        self.envelope
            .start_purge_keepouts_mm
            .iter()
            .any(|r| r.contains_point(x, y, 1.0))
    }

    fn is_valid_prime_tower_move(&self, a: [f64; 3], b: [f64; 3]) -> bool {
        if !self.in_prime_tower {
            return false;
        }
        match self.envelope.expected_tower_rect_mm {
            Some(rect) => {
                rect.contains_point(a[0], a[1], TOWER_BOUND_EPS_MM)
                    && rect.contains_point(b[0], b[1], TOWER_BOUND_EPS_MM)
            }
            None => true,
        }
    }

    fn check_and_rasterize_segment(&mut self, start: [f64; 3], end: [f64; 3], extruding: bool) {
        let min_z = start[2].min(end[2]);
        let max_z = start[2].max(end[2]);
        let dxy = ((end[0] - start[0]).powi(2) + (end[1] - start[1]).powi(2)).sqrt();
        let moved_xy = dxy > 1e-6;

        // First in-bed non-purge extrusion triggers rules and rasterization.
        if extruding
            && moved_xy
            && self.layer_count >= 1
            && !self.is_in_start_purge(end[0], end[1], max_z)
        {
            self.saw_in_bed_extrusion = true;
        }

        // Low-Z check with unknown XY/Z after barrier macros.
        if self.saw_in_bed_extrusion
            && self.layer_count > 1
            && min_z < self.global_max_non_tower_z - DESCENT_THRESHOLD_MM
            && (!self.x_known || !self.y_known || !self.z_known)
        {
            self.fail(
                VerificationStatus::Blocked,
                FailureMode::LowZUnknownXy,
                end,
                [self.cur_x, self.cur_y, self.global_max_non_tower_z],
                self.global_max_non_tower_z,
                min_z,
            );
            return;
        }

        // Layer-0 tower-vs-non-tower footprint disjointness check (catches Layer-0 support brims overlapping tower base).
        if self.layer_count == 1
            && extruding
            && moved_xy
            && !self.in_prime_tower
            && !self.is_in_start_purge(end[0], end[1], max_z)
        {
            if let Some(tower_rect) = self.envelope.expected_tower_rect_mm {
                if tower_rect.contains_point(end[0], end[1], 0.0)
                    || tower_rect.contains_point(start[0], start[1], 0.0)
                {
                    self.fail(
                        VerificationStatus::Blocked,
                        FailureMode::LayerZeroFootprintOverlap,
                        end,
                        [
                            (tower_rect.x_min + tower_rect.x_max) * 0.5,
                            (tower_rect.y_min + tower_rect.y_max) * 0.5,
                            max_z,
                        ],
                        0.0,
                        0.0,
                    );
                    return;
                }
            }
        }

        // O(1) Z-monotonic fast path skips spatial sweeps for >99% of moves!
        if self.saw_in_bed_extrusion
            && self.layer_count > 1
            && min_z < self.global_max_non_tower_z - DESCENT_THRESHOLD_MM
        {
            let steps = (dxy / CELL_MM).ceil().max(1.0) as usize;
            if steps > self.limits.max_samples_per_segment {
                self.fail(
                    VerificationStatus::Unverifiable,
                    FailureMode::BudgetExceeded,
                    start,
                    end,
                    0.0,
                    0.0,
                );
                return;
            }
            for s in 0..=steps {
                let t = s as f64 / steps as f64;
                let px = start[0] + (end[0] - start[0]) * t;
                let py = start[1] + (end[1] - start[1]) * t;
                let pz = start[2] + (end[2] - start[2]) * t;
                if pz >= self.global_max_non_tower_z - DESCENT_THRESHOLD_MM {
                    continue;
                }
                self.check_clearance_at(px, py, pz);
                if self.status != VerificationStatus::Passed {
                    return;
                }
            }
        }

        // Rasterize non-tower extrusions into causal heightmap after start purge.
        if extruding
            && moved_xy
            && self.saw_in_bed_extrusion
            && !self.is_valid_prime_tower_move(start, end)
            && !self.is_in_start_purge(end[0], end[1], max_z)
        {
            self.rasterize_extrusion(start, end);
        }
    }

    fn check_clearance_at(&mut self, x: f64, y: f64, z: f64) {
        let bed = self.envelope.bed_rect_mm;

        // Rule 3: Toolhead shroud swept volume.
        let sx0 = x - self.envelope.shroud_extents_mm.neg_x;
        let sx1 = x + self.envelope.shroud_extents_mm.pos_x;
        let sy0 = y - self.envelope.shroud_extents_mm.neg_y;
        let sy1 = y + self.envelope.shroud_extents_mm.pos_y;
        if sx1 > bed.x_min && sx0 < bed.x_max && sy1 > bed.y_min && sy0 < bed.y_max {
            let c0 = (((sx0 - bed.x_min) / CELL_MM).floor() as isize)
                .clamp(0, self.cols as isize - 1) as usize;
            let c1 = (((sx1 - bed.x_min) / CELL_MM).floor() as isize)
                .clamp(0, self.cols as isize - 1) as usize;
            let r0 = (((sy0 - bed.y_min) / CELL_MM).floor() as isize)
                .clamp(0, self.rows as isize - 1) as usize;
            let r1 = (((sy1 - bed.y_min) / CELL_MM).floor() as isize)
                .clamp(0, self.rows as isize - 1) as usize;
            let limit = (z + COLLISION_EPS_MM) as f32;
            for r in r0..=r1 {
                if self.row_max_z[r] <= limit {
                    continue;
                }
                let base = r * self.cols;
                for c in c0..=c1 {
                    let h = self.non_tower_z[base + c];
                    if h > limit {
                        self.fail(
                            VerificationStatus::Blocked,
                            FailureMode::ToolheadShroud,
                            [x, y, z],
                            [
                                bed.x_min + c as f64 + 0.5,
                                bed.y_min + r as f64 + 0.5,
                                h as f64,
                            ],
                            h as f64 - z,
                            0.0,
                        );
                        return;
                    }
                }
            }
        }

        // Rule 4: CoreXY X-gantry beam sweep across full X inside gantry Y-band.
        let gy0 = y - self.envelope.gantry_y_band_mm.neg_y;
        let gy1 = y + self.envelope.gantry_y_band_mm.pos_y;
        if gy1 > bed.y_min && gy0 < bed.y_max {
            let r0 = (((gy0 - bed.y_min) / CELL_MM).floor() as isize)
                .clamp(0, self.rows as isize - 1) as usize;
            let r1 = (((gy1 - bed.y_min) / CELL_MM).floor() as isize)
                .clamp(0, self.rows as isize - 1) as usize;
            let gantry_limit = (z + self.envelope.gantry_rod_clearance_mm + COLLISION_EPS_MM) as f32;
            for r in r0..=r1 {
                let row_h = self.row_max_z[r];
                if row_h > gantry_limit {
                    let base = r * self.cols;
                    let obs_c = (0..self.cols)
                        .find(|&c| self.non_tower_z[base + c] >= row_h - 1e-4)
                        .unwrap_or(0);
                    self.fail(
                        VerificationStatus::Blocked,
                        FailureMode::GantryRodBand,
                        [x, y, z],
                        [
                            bed.x_min + obs_c as f64 + 0.5,
                            bed.y_min + r as f64 + 0.5,
                            row_h as f64,
                        ],
                        row_h as f64 - z,
                        self.envelope.gantry_rod_clearance_mm,
                    );
                    return;
                }
            }
        }
    }

    fn rasterize_extrusion(&mut self, start: [f64; 3], end: [f64; 3]) {
        let bed = self.envelope.bed_rect_mm;
        let dxy = ((end[0] - start[0]).powi(2) + (end[1] - start[1]).powi(2)).sqrt();
        let steps = (dxy / CELL_MM).ceil().max(1.0) as usize;
        if steps > self.limits.max_samples_per_segment {
            self.fail(
                VerificationStatus::Unverifiable,
                FailureMode::BudgetExceeded,
                start,
                end,
                0.0,
                0.0,
            );
            return;
        }
        let dilate = 0.5 * self.line_width + EXTRUSION_DILATION_EXTRA_MM;
        let max_z = start[2].max(end[2]);
        if max_z > self.global_max_non_tower_z {
            self.global_max_non_tower_z = max_z;
        }
        let hz = max_z as f32;
        for s in 0..=steps {
            let t = s as f64 / steps as f64;
            let px = start[0] + (end[0] - start[0]) * t;
            let py = start[1] + (end[1] - start[1]) * t;
            if px + dilate < bed.x_min
                || px - dilate > bed.x_max
                || py + dilate < bed.y_min
                || py - dilate > bed.y_max
            {
                continue;
            }
            let c0 = (((px - dilate - bed.x_min) / CELL_MM).floor() as isize)
                .clamp(0, self.cols as isize - 1) as usize;
            let c1 = (((px + dilate - bed.x_min) / CELL_MM).floor() as isize)
                .clamp(0, self.cols as isize - 1) as usize;
            let r0 = (((py - dilate - bed.y_min) / CELL_MM).floor() as isize)
                .clamp(0, self.rows as isize - 1) as usize;
            let r1 = (((py + dilate - bed.y_min) / CELL_MM).floor() as isize)
                .clamp(0, self.rows as isize - 1) as usize;
            for r in r0..=r1 {
                if hz > self.row_max_z[r] {
                    self.row_max_z[r] = hz;
                }
                let base = r * self.cols;
                for c in c0..=c1 {
                    let idx = base + c;
                    if hz > self.non_tower_z[idx] {
                        self.non_tower_z[idx] = hz;
                    }
                }
            }
        }
    }
}

/// Bucket 1: Stationary non-motion commands allowed at any Z (including WipeTower2 low-Z
/// emissions and bundled end-gcode commands).
fn is_stationary_allowlisted(head: &[u8], rest: &[u8]) -> bool {
    if eq_ascii_upper(head, b"M220") {
        // Allow M220 B / M220 R (backup/restore speed factor emitted by WipeTower2) and S<n>.
        return rest.iter().all(|b| {
            b.is_ascii_whitespace()
                || matches!(
                    b.to_ascii_uppercase(),
                    b'B' | b'R' | b'S' | b'.' | b'-' | b'+' | b'0'..=b'9'
                )
        });
    }
    const ALLOWED: &[&[u8]] = &[
        b"G4",
        b"G04",
        b"G10",
        b"G11",
        b"M73",
        b"M84",
        b"M104",
        b"M106",
        b"M107",
        b"M109",
        b"M140",
        b"M190",
        b"M201",
        b"M203",
        b"M204",
        b"M205",
        b"M221",
        b"M400",
        b"M486",
        b"M566",
        b"M749",
        b"SET_PRESSURE_ADVANCE",
        b"SET_VELOCITY_LIMIT",
        b"SET_PRINT_STATS_INFO",
        b"EXCLUDE_OBJECT_START",
        b"EXCLUDE_OBJECT_END",
        b"EXCLUDE_OBJECT_DEFINE",
        b"TIMELAPSE_TAKE_FRAME",
        b"TIMELAPSE_STOP",
        b"DEFECT_DETECTION_DETECT",
        b"SET_GCODE_OFFSET",
    ];
    ALLOWED.iter().any(|&cmd| eq_ascii_upper(head, cmd))
}

/// Bucket 2: Audited high-Z barrier macros. Returns `Some(mutates_z)` if audited.
fn audited_barrier_macro(head: &[u8]) -> Option<bool> {
    if head.len() >= 2
        && head[0].eq_ignore_ascii_case(&b'T')
        && head[1..].iter().all(u8::is_ascii_digit)
    {
        return Some(false);
    }
    if eq_ascii_upper(head, b"G28") || eq_ascii_upper(head, b"M600") {
        return Some(true);
    }
    if eq_ascii_upper(head, b"M6211")
        || eq_ascii_upper(head, b"PRINT_END")
        || eq_ascii_upper(head, b"SM_PRINT_PREEXTRUDE_FILAMENT")
        || starts_with_ignore_case(head, b"SM_PRINT_")
    {
        return Some(false);
    }
    None
}

// --- Zero-allocation ASCII byte helpers -------------------------------------------------------

#[inline]
fn trim_ascii(mut s: &[u8]) -> &[u8] {
    while let Some(&first) = s.first() {
        if first.is_ascii_whitespace() {
            s = &s[1..];
        } else {
            break;
        }
    }
    while let Some(&last) = s.last() {
        if last.is_ascii_whitespace() {
            s = &s[..s.len() - 1];
        } else {
            break;
        }
    }
    s
}

#[inline]
fn split_first_word(s: &[u8]) -> (&[u8], &[u8]) {
    let s = trim_ascii(s);
    match s.iter().position(u8::is_ascii_whitespace) {
        Some(idx) => (&s[..idx], trim_ascii(&s[idx + 1..])),
        None => (s, &[]),
    }
}

#[inline]
fn eq_ascii_upper(a: &[u8], upper: &[u8]) -> bool {
    a.len() == upper.len()
        && a.iter()
            .zip(upper.iter())
            .all(|(&x, &y)| x.to_ascii_uppercase() == y)
}

#[inline]
fn eq_ascii_ignore_case(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len()
        && a.iter()
            .zip(b.iter())
            .all(|(&x, &y)| x.eq_ignore_ascii_case(&y))
}

#[inline]
fn starts_with_ignore_case(haystack: &[u8], prefix: &[u8]) -> bool {
    haystack.len() >= prefix.len()
        && haystack[..prefix.len()]
            .iter()
            .zip(prefix.iter())
            .all(|(&x, &y)| x.eq_ignore_ascii_case(&y))
}

#[inline]
fn contains_ignore_case(haystack: &[u8], needle: &[u8]) -> bool {
    if needle.is_empty() || needle.len() > haystack.len() {
        return false;
    }
    haystack
        .windows(needle.len())
        .any(|w| eq_ascii_ignore_case(w, needle))
}

struct ByteWords<'a> {
    rest: &'a [u8],
}

impl<'a> ByteWords<'a> {
    fn new(rest: &'a [u8]) -> Self {
        Self { rest }
    }
}

impl<'a> Iterator for ByteWords<'a> {
    type Item = &'a [u8];
    fn next(&mut self) -> Option<Self::Item> {
        let trimmed = trim_ascii(self.rest);
        if trimmed.is_empty() {
            self.rest = &[];
            return None;
        }
        let (head, tail) = split_first_word(trimmed);
        self.rest = tail;
        Some(head)
    }
}

#[inline]
fn parse_f64_bytes(bytes: &[u8]) -> Option<f64> {
    let s = std::str::from_utf8(bytes).ok()?;
    s.parse::<f64>().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn u1_envelope(expected_tower: Option<RectDto>) -> ClearanceEnvelopeDto {
        ClearanceEnvelopeDto {
            bed_rect_mm: RectDto {
                x_min: 0.5,
                y_min: 1.0,
                x_max: 270.5,
                y_max: 271.0,
            },
            max_safe_z_mm: 266.5,
            shroud_extents_mm: ShroudExtentsDto {
                neg_x: 72.5,
                pos_x: 72.5,
                neg_y: 72.5,
                pos_y: 72.5,
            },
            gantry_rod_clearance_mm: 27.5,
            gantry_y_band_mm: GantryYBandDto {
                neg_y: 72.5,
                pos_y: 72.5,
            },
            dock_macro_safe_z_margin_mm: 2.0,
            start_purge_keepouts_mm: vec![RectDto {
                x_min: 85.0,
                y_min: 0.0,
                x_max: 185.0,
                y_max: 6.0,
            }],
            bed_exclude_rects_mm: vec![],
            expected_tower_rect_mm: expected_tower,
        }
    }

    #[test]
    fn passes_clean_u1_short_tower_sequence() {
        let gcode = "\
G90\nM83\n\
;LAYER_CHANGE\n\
;TYPE:Outer wall\n\
G1 Z0.25 F3000\n\
G1 X120 Y200\n\
G1 X140 Y200 E0.5\n\
;TYPE:Prime tower\n\
G1 X30 Y30\n\
G1 X50 Y30 E0.5\n\
; WIPE_TOWER_END\n\
;LAYER_CHANGE\n\
;TYPE:Outer wall\n\
G1 Z40.0 F3000\n\
G1 X120 Y200\n\
G1 X140 Y200 E0.5\n\
G1 Z42.0 F3000\n\
T1\n\
G90\n\
G1 Z42.0 F3000\n\
G1 X30 Y30\n\
G1 Z.45\n\
G4 S0\n\
G92 E0\n\
M220 B\n\
;TYPE:Prime tower\n\
G1 X50 Y30 E0.5\n\
; WIPE_TOWER_END\n\
M220 R\n\
G1 Z42.0 F3000\n\
TIMELAPSE_STOP\n\
PRINT_END\n";
        let mut v = ShortTowerVerifier::new(
            u1_envelope(Some(RectDto {
                x_min: 20.0,
                y_min: 20.0,
                x_max: 70.0,
                y_max: 70.0,
            })),
            ShortTowerVerifyLimits::default(),
            Cancellation::default(),
        )
        .unwrap();
        v.push_utf8(gcode.as_bytes());
        let report = v.finish();
        assert_eq!(report.status, VerificationStatus::Passed, "{report:?}");
    }

    #[test]
    fn blocks_low_z_toolchange_macro() {
        let gcode = "\
G90\nM83\n;LAYER_CHANGE\nG1 Z0.25\nG1 X120 Y200\nG1 X140 Y200 E0.5\n\
;LAYER_CHANGE\nG1 Z40.0\nG1 X120 Y200\nG1 X140 Y200 E0.5\n\
G1 Z42.0\nG1 X30 Y30\nG1 Z2.0\nT1\n";
        let mut v = ShortTowerVerifier::new(
            u1_envelope(None),
            ShortTowerVerifyLimits::default(),
            Cancellation::default(),
        )
        .unwrap();
        v.push_utf8(gcode.as_bytes());
        let report = v.finish();
        assert_eq!(report.status, VerificationStatus::Blocked);
        assert_eq!(
            report.witness.unwrap().failure_mode,
            FailureMode::OpaqueMacroLowZ
        );
    }

    #[test]
    fn blocks_unknown_opaque_macro_even_at_high_z() {
        let gcode = "\
G90\nM83\n;LAYER_CHANGE\nG1 Z0.25\nG1 X120 Y200 E0.5\nG1 X140 Y200 E0.5\n\
;LAYER_CHANGE\nG1 Z40.0\nG1 X120 Y200 E0.5\nG1 X140 Y200 E0.5\n\
G1 Z42.5\nCUSTOM_DANGEROUS_MACRO\n";
        let mut v = ShortTowerVerifier::new(
            u1_envelope(None),
            ShortTowerVerifyLimits::default(),
            Cancellation::default(),
        )
        .unwrap();
        v.push_utf8(gcode.as_bytes());
        let report = v.finish();
        assert_eq!(report.status, VerificationStatus::Blocked);
        assert_eq!(
            report.witness.unwrap().failure_mode,
            FailureMode::UnknownOpaqueMacro
        );
    }

    #[test]
    fn blocks_corexy_gantry_rod_collision_across_bed_width() {
        // Tall part at X=220, Y=40 (180 mm away in X from tower at X=40, Y=40!)
        let gcode = "\
G90\nM83\n;LAYER_CHANGE\nG1 Z0.25\nG1 X220 Y40 E0.5\nG1 X230 Y40 E0.5\n\
;LAYER_CHANGE\nG1 Z40.0\nG1 X220 Y40 E0.5\nG1 X230 Y40 E0.5\n\
G1 Z42.5\nG1 X40 Y40\nG1 Z0.45\n";
        let mut v = ShortTowerVerifier::new(
            u1_envelope(None),
            ShortTowerVerifyLimits::default(),
            Cancellation::default(),
        )
        .unwrap();
        v.push_utf8(gcode.as_bytes());
        let report = v.finish();
        assert_eq!(report.status, VerificationStatus::Blocked);
        assert_eq!(
            report.witness.unwrap().failure_mode,
            FailureMode::GantryRodBand
        );
    }

    #[test]
    fn blocks_missing_layer_markers_and_g92_xyz_and_layer0_overlap() {
        // Missing markers
        let mut v = ShortTowerVerifier::new(
            u1_envelope(None),
            ShortTowerVerifyLimits::default(),
            Cancellation::default(),
        )
        .unwrap();
        v.push_utf8(b"G90\nG1 X10 Y10 Z1.0 E1.0\n");
        let r = v.finish();
        assert_eq!(r.status, VerificationStatus::Blocked);
        assert_eq!(r.witness.unwrap().failure_mode, FailureMode::MissingLayerMarkers);

        // Layer-0 support brim overlapping tower footprint
        let gcode_l0 = "\
G90\nM83\n;LAYER_CHANGE\n;TYPE:Skirt\nG1 Z0.25\nG1 X30 Y30 E0.5\nG1 X35 Y30 E0.5\n";
        let mut v2 = ShortTowerVerifier::new(
            u1_envelope(Some(RectDto {
                x_min: 20.0,
                y_min: 20.0,
                x_max: 70.0,
                y_max: 70.0,
            })),
            ShortTowerVerifyLimits::default(),
            Cancellation::default(),
        )
        .unwrap();
        v2.push_utf8(gcode_l0.as_bytes());
        let r2 = v2.finish();
        assert_eq!(r2.status, VerificationStatus::Blocked);
        assert_eq!(
            r2.witness.unwrap().failure_mode,
            FailureMode::LayerZeroFootprintOverlap
        );
    }
}
