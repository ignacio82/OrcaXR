//! `PrintJobStatus.ts`: what the machine is doing, projected from the exact
//! Klipper objects Moonraker reports. A full query seeds the model and
//! `notify_status_update` patches merge into it field by field, nested records
//! too (Moonraker sends only what changed); every reading is projected afresh.
//! A field the printer does not report stays absent rather than defaulting,
//! so a surface can tell "not printing" from "not known".
use orcaxr_contracts::{
    CoreError,
    canonical::{JsonLimits, Value, parse_javascript},
    project_intent_types as wire,
};
use std::collections::BTreeMap;

/// The core Klipper objects the v1 model reads (`PRINT_JOB_OBJECTS`).
pub const OBJECTS: [&str; 7] = [
    "webhooks",
    "print_stats",
    "virtual_sdcard",
    "display_status",
    "extruder",
    "heater_bed",
    "exclude_object",
];
/// `PRINT_JOB_QUERY_PATH`.
pub const QUERY_PATH: &str = "/printer/objects/query?webhooks&print_stats&virtual_sdcard&display_status&extruder&heater_bed&exclude_object";
const MAX_EXCLUDE_OBJECTS: usize = 128;
const MAX_EXCLUDE_POLYGON_POINTS: usize = 64;
const EXCLUDE_OBJECT_HINT: &str = "Add [exclude_object] to printer.cfg and enable exclude_object in slicer settings to cancel individual objects mid-print.";
/// Bounds on one reply or event's text. They exceed what the browser
/// transport admits (2 MiB replies, sockets of 1 Mi UTF-16 units), so any
/// message the browser reads is read here too.
pub const LIMITS: JsonLimits = JsonLimits {
    bytes: 4 * 1024 * 1024,
    nodes: 1_000_000,
    depth: 128,
};

type Record = BTreeMap<Vec<u16>, Value>;

fn is_indexed_extruder(name: &str) -> Option<u64> {
    if name == "extruder" {
        return Some(0);
    }
    let suffix = name.strip_prefix("extruder")?;
    if suffix.is_empty() || suffix.starts_with('0') || !suffix.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let idx: u64 = suffix.parse().ok()?;
    (1..=15).contains(&idx).then_some(idx)
}

/// Whether `key` is a tracked Klipper status object (v1 core objects plus
/// extended multi-head, fan, LED, pause-at-layer, motion, and filament sensor objects).
pub fn is_tracked_object(key: &[u16]) -> bool {
    if OBJECTS.iter().any(|o| *key == units(o)) {
        return true;
    }
    let Ok(name) = String::from_utf16(key) else {
        return false;
    };
    if matches!(
        name.as_str(),
        "toolhead"
            | "fan"
            | "gcode_move"
            | "motion_report"
            | "print_task_config"
            | "filament_detect"
            | "bed_mesh"
    ) {
        return true;
    }
    if is_indexed_extruder(&name).is_some() {
        return true;
    }
    let lower = name.to_ascii_lowercase();
    lower.starts_with("led ")
        || lower.starts_with("gcode_macro ")
        || lower.starts_with("filament_switch_sensor ")
        || lower.starts_with("filament_motion_sensor ")
}

/// Build a dynamic `%20`-encoded `/printer/objects/query?...` path from a
/// validated subscription list.
pub fn query_path(entries: &[wire::MoonrakerSubscriptionEntry]) -> String {
    if entries.is_empty() {
        return QUERY_PATH.to_owned();
    }
    let mut parts = Vec::with_capacity(entries.len());
    for entry in entries {
        let encoded_name = crate::moonraker::encode_object_query_name(&entry.name);
        if encoded_name.is_empty() {
            continue;
        }
        match &entry.fields {
            wire::OptionalTextList::Value(fields) if !fields.is_empty() => {
                let joined = fields
                    .iter()
                    .map(|f| String::from_utf16_lossy(f))
                    .collect::<Vec<_>>()
                    .join(",");
                parts.push(format!("{encoded_name}={joined}"));
            }
            _ => parts.push(encoded_name),
        }
    }
    if parts.is_empty() {
        QUERY_PATH.to_owned()
    } else {
        format!("/printer/objects/query?{}", parts.join("&"))
    }
}

/// `PrintJobStatusModel`: accumulated object state and its latest projection.
#[derive(Debug, Clone)]
pub struct JobStatus {
    raw: BTreeMap<Vec<u16>, Record>,
    capabilities: Option<wire::PrinterCapabilities>,
    last_eventtime: Option<f64>,
    last_job_filename: Option<Vec<u16>>,
    last_active_physical_head: Option<u64>,
    current: wire::PrintJobSnapshot,
}
impl Default for JobStatus {
    fn default() -> Self {
        Self {
            raw: BTreeMap::new(),
            capabilities: None,
            last_eventtime: None,
            last_job_filename: None,
            last_active_physical_head: None,
            current: empty(),
        }
    }
}

/// Why a reading was refused; the model is unchanged.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    /// The text is not JSON, or exceeds [`LIMITS`] (the parser's code).
    Json(&'static str),
    /// The host's clock is not a finite number.
    InvalidTime,
}
impl Refusal {
    pub fn code(&self) -> &'static str {
        match self {
            Self::Json(code) => code,
            Self::InvalidTime => "invalid_request",
        }
    }
}

fn units(text: &str) -> Vec<u16> {
    text.encode_utf16().collect()
}
fn empty() -> wire::PrintJobSnapshot {
    let mut last_head = None;
    snapshot(&BTreeMap::new(), None, &mut last_head, 0.0)
}
fn read(text: &str, now: f64) -> Result<Value, Refusal> {
    if !now.is_finite() {
        return Err(Refusal::InvalidTime);
    }
    parse_javascript(text, LIMITS).map_err(|e: CoreError| Refusal::Json(e.code))
}
fn field<'a>(record: Option<&'a Record>, name: &str) -> Option<&'a Value> {
    record.and_then(|r| r.get(&units(name)))
}

impl JobStatus {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn snapshot(&self) -> &wire::PrintJobSnapshot {
        &self.current
    }
    /// Projects Klipper's `exclude_object` state accumulated in this model
    /// (`objects`, `excluded_objects`, `current_object`) with bounded object
    /// and polygon counts.
    pub fn exclude_object(&self) -> wire::ExcludeObjectState {
        exclude_object_from_raw(&self.raw)
    }
    pub fn reset(&mut self) -> &wire::PrintJobSnapshot {
        *self = Self::default();
        &self.current
    }
    /// Store discovered printer capabilities so subsequent WS updates preserve them.
    pub fn set_capabilities(
        &mut self,
        capabilities: Option<wire::PrinterCapabilities>,
    ) -> &wire::PrintJobSnapshot {
        self.capabilities = capabilities;
        self.current = snapshot(
            &self.raw,
            self.capabilities.as_ref(),
            &mut self.last_active_physical_head,
            self.current.updated_at_ms,
        );
        &self.current
    }
    /// Last monotonic Klipper `eventtime` observed (seconds).
    pub fn last_eventtime(&self) -> Option<f64> {
        self.last_eventtime
    }
    /// Projects live telemetry into a self-contained camelCase JSON DTO for
    /// `orcaxr-gcode::twin::TwinSession::advance()` (zero `orcaxr-contracts`
    /// dependency). Returns `None` when no cursor telemetry has arrived yet.
    pub fn live_twin_cursor_json(&self) -> Option<String> {
        let file_position = match self.current.file_position {
            wire::OptionalCounter::Value(v) => Some(v),
            wire::OptionalCounter::Absent(_) => None,
        };
        let live_xyz = parse_point3(field(
            self.raw.get(&units("motion_report")),
            "live_position",
        ));
        let homing_origin =
            parse_point3(field(self.raw.get(&units("gcode_move")), "homing_origin"));
        let active_head = match self.current.active_physical_head {
            wire::OptionalCounter::Value(v) if v <= 15 => Some(v as u16),
            _ => None,
        };
        let eventtime = self.last_eventtime.filter(|t| t.is_finite());
        let speed_factor = match self.current.speed_factor {
            wire::OptionalFinite::Value(v) if v.is_finite() => Some(v),
            _ => None,
        };
        if file_position.is_none() && live_xyz.is_none() && eventtime.is_none() {
            return None;
        }
        let print_state = match self.current.state {
            wire::PrintJobState::Printing => "printing",
            wire::PrintJobState::Paused => "paused",
            wire::PrintJobState::Complete => "complete",
            wire::PrintJobState::Cancelled => "cancelled",
            wire::PrintJobState::Error => "error",
            wire::PrintJobState::Standby => "standby",
            wire::PrintJobState::Unknown => "unknown",
        };
        let mut out = String::with_capacity(256);
        out.push_str("{\"filePosition\":");
        match file_position {
            Some(v) => out.push_str(&v.to_string()),
            None => out.push_str("null"),
        }
        out.push_str(",\"liveXyzMm\":");
        match live_xyz {
            Some([x, y, z]) => {
                out.push('[');
                out.push_str(&format!("{x},{y},{z}"));
                out.push(']');
            }
            None => out.push_str("null"),
        }
        out.push_str(",\"homingOriginXyzMm\":");
        match homing_origin {
            Some([x, y, z]) => {
                out.push('[');
                out.push_str(&format!("{x},{y},{z}"));
                out.push(']');
            }
            None => out.push_str("null"),
        }
        out.push_str(",\"activePhysicalHead\":");
        match active_head {
            Some(h) => out.push_str(&h.to_string()),
            None => out.push_str("null"),
        }
        out.push_str(",\"printState\":\"");
        out.push_str(print_state);
        out.push_str("\",\"eventtime\":");
        match eventtime {
            Some(et) => out.push_str(&format!("{et}")),
            None => out.push_str("null"),
        }
        out.push_str(",\"speedFactor\":");
        match speed_factor {
            Some(sf) => out.push_str(&format!("{sf}")),
            None => out.push_str("null"),
        }
        out.push('}');
        Some(out)
    }
    /// Drop objects that are no longer part of the active subscription profile
    /// (retaining core v1 objects so status never blanks out).
    pub fn prune_unsubscribed(
        &mut self,
        entries: &[wire::MoonrakerSubscriptionEntry],
    ) -> &wire::PrintJobSnapshot {
        self.raw.retain(|key, _| {
            OBJECTS.iter().any(|core| *key == units(core))
                || entries.iter().any(|entry| entry.name == *key)
        });
        self.current = snapshot(
            &self.raw,
            self.capabilities.as_ref(),
            &mut self.last_active_physical_head,
            self.current.updated_at_ms,
        );
        &self.current
    }
    /// Seed from a `/printer/objects/query` result, whose `status` maps each
    /// object: earlier readings are dropped first, so nothing is inherited.
    pub fn apply_query(
        &mut self,
        text: &str,
        now: f64,
    ) -> Result<&wire::PrintJobSnapshot, Refusal> {
        let payload = read(text, now)?;
        Ok(self.apply_query_value(&payload, now))
    }
    /// [`Self::apply_query`] over a reply already parsed; `now` is finite.
    pub(crate) fn apply_query_value(
        &mut self,
        payload: &Value,
        now: f64,
    ) -> &wire::PrintJobSnapshot {
        self.raw.clear();
        self.last_active_physical_head = None;
        self.last_job_filename = None;
        let eventtime = match payload {
            Value::Object(payload) => finite(payload.get(&units("eventtime"))),
            _ => None,
        };
        if let Some(et) = eventtime {
            self.last_eventtime = Some(et);
        }
        let status = match payload {
            Value::Object(payload) => match payload.get(&units("status")) {
                Some(Value::Object(status)) => Some(status),
                _ => None,
            },
            _ => None,
        };
        self.apply_status(status, now)
    }
    /// Non-clearing monotonic-`eventtime`-guarded merge used by
    /// `PrinterSession::read_authoritative` so concurrent 4 Hz WS patches are
    /// never discarded or overwritten by an older HTTP poll reply.
    pub(crate) fn merge_query_value(
        &mut self,
        payload: &Value,
        now: f64,
    ) -> &wire::PrintJobSnapshot {
        let eventtime = match payload {
            Value::Object(payload) => finite(payload.get(&units("eventtime"))),
            _ => None,
        };
        let status = match payload {
            Value::Object(payload) => match payload.get(&units("status")) {
                Some(Value::Object(status)) => Some(status),
                _ => None,
            },
            _ => None,
        };
        let stale = match (eventtime, self.last_eventtime) {
            (Some(qt), Some(lt)) => qt < lt,
            _ => false,
        };
        if stale {
            if let Some(status) = status {
                for (object, value) in status {
                    let Value::Object(patch) = value else {
                        continue;
                    };
                    if is_tracked_object(object) {
                        backfill_missing(self.raw.entry(object.clone()).or_default(), patch);
                    }
                }
            }
            self.current = snapshot(
                &self.raw,
                self.capabilities.as_ref(),
                &mut self.last_active_physical_head,
                now,
            );
            return &self.current;
        }
        if let Some(qt) = eventtime {
            self.last_eventtime = Some(qt);
        }
        self.apply_status(status, now)
    }
    /// Apply one `notify_status_update` params array (`[status, eventtime]`),
    /// or a bare status. `None` when it concerns none of the tracked objects (as an
    /// own key), leaving the model as it was.
    pub fn apply_notification(
        &mut self,
        text: &str,
        now: f64,
    ) -> Result<Option<&wire::PrintJobSnapshot>, Refusal> {
        let params = read(text, now)?;
        Ok(self.apply_notification_value(&params, now))
    }
    /// [`Self::apply_notification`] over params already parsed; `now` is finite.
    pub(crate) fn apply_notification_value(
        &mut self,
        params: &Value,
        now: f64,
    ) -> Option<&wire::PrintJobSnapshot> {
        let (status, eventtime) = match params {
            Value::Array(items) => (items.first(), finite(items.get(1))),
            other => (Some(other), None),
        };
        let Some(Value::Object(status)) = status else {
            return None;
        };
        if !status.keys().any(|key| is_tracked_object(key)) {
            return None;
        }
        if let Some(et) = eventtime {
            self.last_eventtime = Some(et);
        }
        Some(self.apply_status(Some(status), now))
    }
    fn apply_status(&mut self, status: Option<&Record>, now: f64) -> &wire::PrintJobSnapshot {
        // Detect job/filename change and reset job-scoped objects (`exclude_object`,
        // `pause_at_layer`) unless overwritten by this same patch.
        if let Some(status) = status
            && let Some(Value::Object(ps)) = status.get(&units("print_stats"))
            && let Some(Value::String(next_name)) = ps.get(&units("filename"))
        {
            let next_opt = (!next_name.is_empty()).then(|| next_name.clone());
            if next_opt != self.last_job_filename {
                if self.last_job_filename.is_some() {
                    if !status.contains_key(&units("exclude_object")) {
                        self.raw.remove(&units("exclude_object"));
                    }
                    if !status.contains_key(&units("gcode_macro SET_PRINT_STATS_INFO"))
                        && let Some(macro_obj) =
                            self.raw.get_mut(&units("gcode_macro SET_PRINT_STATS_INFO"))
                    {
                        macro_obj.remove(&units("pause_at_layer"));
                    }
                }
                self.last_job_filename = next_opt;
            }
        }
        for (object, value) in status.into_iter().flatten() {
            // Objects the projection never reads would accumulate unobserved.
            let Value::Object(patch) = value else {
                continue;
            };
            if is_tracked_object(object) {
                merge(self.raw.entry(object.clone()).or_default(), patch);
            }
        }
        self.current = snapshot(
            &self.raw,
            self.capabilities.as_ref(),
            &mut self.last_active_physical_head,
            now,
        );
        &self.current
    }
}

/// One patch merged into an accumulated record; nested records (notably
/// `print_stats.info`) merge field by field, so a reported layer keeps the
/// total reported earlier. Every key, `__proto__` included, is data.
fn merge(previous: &mut Record, patch: &Record) {
    for (key, value) in patch {
        match (previous.get_mut(key), value) {
            (Some(Value::Object(existing)), Value::Object(nested)) => merge(existing, nested),
            _ => {
                previous.insert(key.clone(), value.clone());
            }
        }
    }
}

/// Backfill only keys/nested keys absent from `previous` (used when an HTTP
/// query arrives with an `eventtime` older than the latest WebSocket update).
fn backfill_missing(previous: &mut Record, patch: &Record) {
    for (key, value) in patch {
        match (previous.get_mut(key), value) {
            (Some(Value::Object(existing)), Value::Object(nested)) => {
                backfill_missing(existing, nested);
            }
            (Some(_), _) => {}
            (None, _) => {
                previous.insert(key.clone(), value.clone());
            }
        }
    }
}

fn finite(value: Option<&Value>) -> Option<f64> {
    match value {
        Some(Value::Number(n)) if n.is_finite() => Some(*n),
        _ => None,
    }
}
fn optional(value: Option<f64>) -> wire::OptionalFinite {
    match value {
        Some(value) => wire::OptionalFinite::Value(value),
        None => wire::OptionalFinite::Absent(wire::Empty {}),
    }
}
fn text(value: Option<&Value>, allow_empty: bool) -> wire::OptionalText {
    match value {
        Some(Value::String(s)) if allow_empty || !s.is_empty() => {
            wire::OptionalText::Value(s.clone())
        }
        _ => wire::OptionalText::Absent(wire::Empty {}),
    }
}
/// A whole number of at least zero (`positiveInteger`, which admits 0).
fn count(value: Option<&Value>) -> Option<f64> {
    finite(value).filter(|n| n.trunc() == *n && *n >= 0.0)
}
fn temperature(record: Option<&Record>) -> wire::OptionalPrintJobTemperature {
    match finite(field(record, "temperature")) {
        Some(actual_c) => wire::OptionalPrintJobTemperature::Value(wire::PrintJobTemperature {
            actual_c,
            target_c: finite(field(record, "target")).unwrap_or(0.0),
        }),
        None => wire::OptionalPrintJobTemperature::Absent(wire::Empty {}),
    }
}
/// `normalizeState`: the reported state lowercased, `canceled` read as
/// `cancelled`, anything else unknown.
fn state(value: Option<&Value>) -> wire::PrintJobState {
    let lowered = match value {
        Some(Value::String(s)) => String::from_utf16(s)
            .map(|s| s.to_lowercase())
            .unwrap_or_default(),
        _ => String::new(),
    };
    match lowered.as_str() {
        "printing" => wire::PrintJobState::Printing,
        "paused" => wire::PrintJobState::Paused,
        "complete" => wire::PrintJobState::Complete,
        "cancelled" | "canceled" => wire::PrintJobState::Cancelled,
        "error" => wire::PrintJobState::Error,
        "standby" => wire::PrintJobState::Standby,
        _ => wire::PrintJobState::Unknown,
    }
}
/// `isActivePrintState`: running, or holding a job the operator can control.
pub fn is_active(state: wire::PrintJobState) -> bool {
    matches!(
        state,
        wire::PrintJobState::Printing | wire::PrintJobState::Paused
    )
}
/// `estimateRemaining`: file-progress extrapolation, withheld while heat-up
/// and start G-code dominate (2% or less) or once the file is done.
fn remaining(progress: Option<f64>, duration: Option<f64>) -> Option<f64> {
    let (progress, duration) = (progress?, duration?);
    if progress <= 0.02 || progress >= 1.0 || duration <= 0.0 {
        return None;
    }
    let remaining = duration / progress - duration;
    (remaining.is_finite() && remaining >= 0.0).then_some(remaining)
}

fn count_u64(value: Option<&Value>) -> Option<u64> {
    count(value)
        .filter(|n| *n <= 9_007_199_254_740_991.0)
        .map(|n| n as u64)
}
fn optional_counter(value: Option<u64>) -> wire::OptionalCounter {
    match value {
        Some(v) => wire::OptionalCounter::Value(v),
        None => wire::OptionalCounter::Absent(wire::Empty {}),
    }
}
fn normalize_color_rgba(value: Option<&Value>) -> wire::OptionalText {
    let Some(Value::String(raw)) = value else {
        return wire::OptionalText::Absent(wire::Empty {});
    };
    let trimmed = orcaxr_project::js_math::convert::trim_utf16(raw);
    if trimmed.is_empty() {
        return wire::OptionalText::Absent(wire::Empty {});
    }
    if trimmed[0] == u16::from(b'#') {
        return wire::OptionalText::Value(trimmed.to_vec());
    }
    let hex_only = (trimmed.len() == 6 || trimmed.len() == 8)
        && trimmed
            .iter()
            .all(|&u| u < 0x80 && (u as u8).is_ascii_hexdigit());
    if hex_only {
        let mut with_hash = Vec::with_capacity(trimmed.len() + 1);
        with_hash.push(u16::from(b'#'));
        with_hash.extend_from_slice(trimmed);
        wire::OptionalText::Value(with_hash)
    } else {
        wire::OptionalText::Value(trimmed.to_vec())
    }
}
fn normalize_docking(value: Option<&Value>) -> wire::ToolHeadDocking {
    let Some(Value::String(s)) = value else {
        return wire::ToolHeadDocking::Unknown;
    };
    let Ok(text) = String::from_utf16(s) else {
        return wire::ToolHeadDocking::Unknown;
    };
    match text.trim().to_ascii_lowercase().as_str() {
        "activate" | "active" => wire::ToolHeadDocking::Active,
        "parked" | "park" => wire::ToolHeadDocking::Parked,
        _ => wire::ToolHeadDocking::Unknown,
    }
}
fn array_at<'a>(record: Option<&'a Record>, key: &str, index: usize) -> Option<&'a Value> {
    match field(record, key) {
        Some(Value::Array(items)) => items.get(index),
        _ => None,
    }
}
fn parse_tool_map_array(
    value: Option<&Value>,
    head_count: usize,
) -> Option<Vec<wire::ToolHeadMappingEntry>> {
    let Value::Array(items) = value? else {
        return None;
    };
    if items.is_empty() {
        return None;
    }
    let mut out = Vec::new();
    if matches!(items.first(), Some(Value::Array(_))) {
        for item in items.iter().take(32) {
            let Value::Array(pair) = item else {
                continue;
            };
            if pair.len() < 2 {
                continue;
            }
            let (Some(slot), Some(head)) = (count_u64(pair.first()), count_u64(pair.get(1))) else {
                continue;
            };
            if slot <= 63 && head <= 15 {
                out.push(wire::ToolHeadMappingEntry {
                    logical_slot: slot,
                    physical_head: head,
                });
            }
        }
    } else {
        let limit = if head_count > 0 {
            head_count.min(16).min(items.len())
        } else {
            items.len().min(16)
        };
        for (slot, item) in items.iter().take(limit).enumerate() {
            if let Some(head) = count_u64(Some(item))
                && head <= 15
            {
                out.push(wire::ToolHeadMappingEntry {
                    logical_slot: slot as u64,
                    physical_head: head,
                });
            }
        }
    }
    (!out.is_empty()).then_some(out)
}
fn read_cavity_led_on(
    raw: &BTreeMap<Vec<u16>, Record>,
    capabilities: Option<&wire::PrinterCapabilities>,
) -> wire::OptionalFlag {
    let led_name = capabilities
        .and_then(|c| match &c.cavity_led_object {
            wire::OptionalText::Value(v) if !v.is_empty() => Some(v.clone()),
            _ => None,
        })
        .unwrap_or_else(|| units("led cavity_led"));
    let Some(led) = raw.get(&led_name) else {
        return wire::OptionalFlag::Absent(wire::Empty {});
    };
    let Some(Value::Array(pixels)) = field(Some(led), "color_data") else {
        return wire::OptionalFlag::Absent(wire::Empty {});
    };
    let Some(Value::Array(channels)) = pixels.first() else {
        return wire::OptionalFlag::Absent(wire::Empty {});
    };
    let mut saw_number = false;
    let mut on = false;
    for ch in channels {
        if let Value::Number(v) = ch
            && v.is_finite()
        {
            saw_number = true;
            if *v > 0.01 {
                on = true;
            }
        }
    }
    if saw_number {
        wire::OptionalFlag::Value(on)
    } else {
        wire::OptionalFlag::Absent(wire::Empty {})
    }
}
fn read_pause_after_layer(raw: &BTreeMap<Vec<u16>, Record>) -> wire::OptionalCounter {
    let Some(macro_obj) = raw.get(&units("gcode_macro SET_PRINT_STATS_INFO")) else {
        return wire::OptionalCounter::Absent(wire::Empty {});
    };
    let Some(pal) = field(Some(macro_obj), "pause_at_layer") else {
        return wire::OptionalCounter::Absent(wire::Empty {});
    };
    match pal {
        Value::Object(obj) => {
            let enabled = matches!(obj.get(&units("enable")), Some(Value::Bool(true)));
            let raw_layer = count_u64(obj.get(&units("layer")));
            if enabled
                && let Some(layer) = raw_layer
                && layer > 1
                && layer <= 1_000_000
            {
                wire::OptionalCounter::Value(layer - 1)
            } else {
                wire::OptionalCounter::Absent(wire::Empty {})
            }
        }
        Value::Number(_) => match count_u64(Some(pal)) {
            Some(layer) if layer > 1 && layer <= 1_000_000 => {
                wire::OptionalCounter::Value(layer - 1)
            }
            _ => wire::OptionalCounter::Absent(wire::Empty {}),
        },
        _ => wire::OptionalCounter::Absent(wire::Empty {}),
    }
}

/// `projectPrintJobSnapshot`.
fn snapshot(
    raw: &BTreeMap<Vec<u16>, Record>,
    capabilities: Option<&wire::PrinterCapabilities>,
    last_active_physical_head: &mut Option<u64>,
    now: f64,
) -> wire::PrintJobSnapshot {
    let object = |name: &str| raw.get(&units(name));
    let stats = object("print_stats");
    let virtual_sd = object("virtual_sdcard");
    let display = object("display_status");
    let info = match field(stats, "info") {
        Some(Value::Object(info)) => Some(info),
        _ => None,
    };
    let progress =
        finite(field(virtual_sd, "progress")).or_else(|| finite(field(display, "progress")));
    let print_duration = finite(field(stats, "print_duration"));
    let job_state = state(field(stats, "state"));

    // Detect multi-head count from capabilities or observed extruder objects / print_task_config.
    let mut max_head_index: Option<usize> = None;
    let mut has_multi_head_objects = false;
    for key in raw.keys() {
        if let Ok(name) = String::from_utf16(key)
            && let Some(idx) = is_indexed_extruder(&name)
        {
            if idx >= 1 {
                has_multi_head_objects = true;
            }
            let idx = idx as usize;
            max_head_index = Some(max_head_index.map_or(idx, |m| m.max(idx)));
        }
    }
    let ptc = object("print_task_config");
    let fdetect = object("filament_detect");
    if ptc.is_some() {
        has_multi_head_objects = true;
        if let Some(Value::Array(arr)) = field(ptc, "filament_exist")
            && !arr.is_empty()
        {
            let idx = arr.len().min(16) - 1;
            max_head_index = Some(max_head_index.map_or(idx, |m| m.max(idx)));
        }
    }
    if let Some(caps) = capabilities
        && caps.head_count > 1
    {
        has_multi_head_objects = true;
        let idx = (caps.head_count as usize).min(16) - 1;
        max_head_index = Some(max_head_index.map_or(idx, |m| m.max(idx)));
    }

    let head_count = max_head_index.map_or(0, |m| (m + 1).min(16));
    let heads = if has_multi_head_objects && head_count > 0 {
        let mut list = Vec::with_capacity(head_count);
        for i in 0..head_count {
            let ext_name = if i == 0 {
                "extruder".to_owned()
            } else {
                format!("extruder{i}")
            };
            let ext = object(&ext_name);
            let actual_c = optional(finite(field(ext, "temperature")));
            let target_c = optional(finite(field(ext, "target")));
            let docking = normalize_docking(field(ext, "state"));
            let switch_count = optional_counter(count_u64(field(ext, "switch_count")));
            let filament_type = text(array_at(ptc, "filament_type", i), false);
            let color_rgba = normalize_color_rgba(array_at(ptc, "filament_color_rgba", i));

            // Authoritative loaded filament state:
            // 1. print_task_config.filament_exist[i] (authoritative on U1; non-RFID spools report true here)
            // 2. filament_motion_sensor e{i}_filament (if enabled && filament_detected == false -> runout false)
            // 3. fallback filament_detect.state[i] only when filament_exist is absent.
            let motion_sensor_name = format!("filament_motion_sensor e{i}_filament");
            let motion_sensor = object(&motion_sensor_name);
            let motion_detected = motion_sensor.and_then(|ms| {
                let enabled = !matches!(field(Some(ms), "enabled"), Some(Value::Bool(false)));
                match field(Some(ms), "filament_detected") {
                    Some(Value::Bool(false)) if enabled => Some(false),
                    Some(Value::Bool(true)) => Some(true),
                    _ => None,
                }
            });
            let exist_flag = match array_at(ptc, "filament_exist", i) {
                Some(Value::Bool(b)) => Some(*b),
                _ => None,
            };
            let has_filament = match (exist_flag, motion_detected) {
                (Some(false), _) | (_, Some(false)) => wire::OptionalFlag::Value(false),
                (Some(true), _) | (_, Some(true)) => wire::OptionalFlag::Value(true),
                (None, None) => match array_at(fdetect, "state", i) {
                    Some(Value::Number(n)) if n.is_finite() => wire::OptionalFlag::Value(*n > 0.0),
                    Some(Value::Bool(b)) => wire::OptionalFlag::Value(*b),
                    _ => wire::OptionalFlag::Absent(wire::Empty {}),
                },
            };
            list.push(wire::ToolHeadStatus {
                head_index: i as u64,
                actual_c,
                target_c,
                docking,
                switch_count,
                filament_type,
                color_rgba,
                has_filament,
            });
        }
        wire::OptionalToolHeadStatusList::Value(list)
    } else {
        wire::OptionalToolHeadStatusList::Absent(wire::Empty {})
    };

    let active_from_toolhead = field(object("toolhead"), "extruder").and_then(|v| match v {
        Value::String(s) => String::from_utf16(s)
            .ok()
            .and_then(|name| is_indexed_extruder(&name)),
        _ => None,
    });
    let active_from_docking = match &heads {
        wire::OptionalToolHeadStatusList::Value(list) => list
            .iter()
            .find(|h| h.docking == wire::ToolHeadDocking::Active)
            .map(|h| h.head_index),
        wire::OptionalToolHeadStatusList::Absent(_) => None,
    };
    let resolved_head = active_from_toolhead.or(active_from_docking);
    let active_physical_head = if let Some(head) = resolved_head {
        *last_active_physical_head = Some(head);
        wire::OptionalCounter::Value(head)
    } else if is_active(job_state) {
        optional_counter(*last_active_physical_head)
    } else {
        *last_active_physical_head = None;
        wire::OptionalCounter::Absent(wire::Empty {})
    };

    let active_tool_map = {
        let reprint = match field(ptc, "reprint_info") {
            Some(Value::Object(obj)) => Some(obj),
            _ => None,
        };
        let primary = if is_active(job_state) {
            field(ptc, "extruder_map_table").or_else(|| field(reprint, "extruder_map_table"))
        } else {
            field(reprint, "extruder_map_table").or_else(|| field(ptc, "extruder_map_table"))
        };
        match parse_tool_map_array(primary, head_count) {
            Some(map) => wire::OptionalToolHeadMappingList::Value(map),
            None => wire::OptionalToolHeadMappingList::Absent(wire::Empty {}),
        }
    };

    let file_position = optional_counter(count_u64(field(virtual_sd, "file_position")));
    let speed_factor = optional(
        finite(field(object("gcode_move"), "speed_factor")).filter(|s| (0.05..=5.0).contains(s)),
    );
    let fan_speed = optional(finite(field(object("fan"), "speed")).map(|s| s.clamp(0.0, 1.0)));
    let cavity_led_on = read_cavity_led_on(raw, capabilities);
    let pause_after_layer = read_pause_after_layer(raw);

    wire::PrintJobSnapshot {
        state: job_state,
        klippy_state: text(field(object("webhooks"), "state"), true),
        filename: text(field(stats, "filename"), false),
        virtual_sd_active: match field(virtual_sd, "is_active") {
            Some(Value::Bool(active)) => wire::OptionalFlag::Value(*active),
            _ => wire::OptionalFlag::Absent(wire::Empty {}),
        },
        message: text(field(stats, "message"), false),
        progress: optional(progress.map(|p| p.clamp(0.0, 1.0))),
        current_layer: optional(count(field(info, "current_layer"))),
        total_layers: optional(count(field(info, "total_layer"))),
        print_duration_s: optional(print_duration),
        total_duration_s: optional(finite(field(stats, "total_duration"))),
        filament_used_mm: optional(finite(field(stats, "filament_used"))),
        estimated_remaining_s: optional(remaining(progress, print_duration)),
        extruder: temperature(object("extruder")),
        bed: temperature(object("heater_bed")),
        updated_at_ms: now,
        capabilities: match capabilities {
            Some(c) => wire::OptionalPrinterCapabilities::Value(c.clone()),
            None => wire::OptionalPrinterCapabilities::Absent(wire::Empty {}),
        },
        heads,
        file_position,
        active_physical_head,
        speed_factor,
        fan_speed,
        cavity_led_on,
        pause_after_layer,
        active_tool_map,
    }
}

fn parse_point2(value: &Value) -> Option<Vec<f64>> {
    let Value::Array(items) = value else {
        return None;
    };
    if items.len() < 2 {
        return None;
    }
    let (Value::Number(x), Value::Number(y)) = (&items[0], &items[1]) else {
        return None;
    };
    (x.is_finite() && y.is_finite()).then(|| vec![*x, *y])
}

fn parse_point3(value: Option<&Value>) -> Option<[f64; 3]> {
    let Some(Value::Array(items)) = value else {
        return None;
    };
    if items.len() < 3 {
        return None;
    }
    let (Value::Number(x), Value::Number(y), Value::Number(z)) = (&items[0], &items[1], &items[2])
    else {
        return None;
    };
    (x.is_finite() && y.is_finite() && z.is_finite()).then_some([*x, *y, *z])
}

/// Projects Klipper's `exclude_object` status object from a raw status map.
pub(crate) fn exclude_object_from_raw(
    raw: &BTreeMap<Vec<u16>, Record>,
) -> wire::ExcludeObjectState {
    let Some(eo) = raw.get(&units("exclude_object")) else {
        return wire::ExcludeObjectState {
            available: false,
            current_object: wire::OptionalText::Absent(wire::Empty {}),
            hint: wire::OptionalText::Value(units(EXCLUDE_OBJECT_HINT)),
            objects: Vec::new(),
        };
    };
    let current_object = text(field(Some(eo), "current_object"), false);
    let current_name = match &current_object {
        wire::OptionalText::Value(v) => Some(v.as_slice()),
        wire::OptionalText::Absent(_) => None,
    };
    let mut excluded_names: Vec<Vec<u16>> = Vec::new();
    if let Some(Value::Array(items)) = field(Some(eo), "excluded_objects") {
        for item in items.iter().take(MAX_EXCLUDE_OBJECTS) {
            if let Value::String(name) = item
                && !name.is_empty()
                && !excluded_names.contains(name)
            {
                excluded_names.push(name.clone());
            }
        }
    }
    let mut objects = Vec::new();
    if let Some(Value::Array(items)) = field(Some(eo), "objects") {
        for item in items.iter().take(MAX_EXCLUDE_OBJECTS) {
            let Value::Object(obj) = item else {
                continue;
            };
            let Some(Value::String(name)) = obj.get(&units("name")) else {
                continue;
            };
            if name.is_empty() {
                continue;
            }
            let center = match obj.get(&units("center")).and_then(parse_point2) {
                Some(pt) => wire::OptionalExcludeObjectPoint::Value(pt),
                None => wire::OptionalExcludeObjectPoint::Absent(wire::Empty {}),
            };
            let mut polygon = Vec::new();
            if let Some(Value::Array(pts)) = obj.get(&units("polygon")) {
                for pt in pts.iter().take(MAX_EXCLUDE_POLYGON_POINTS) {
                    if let Some(xy) = parse_point2(pt) {
                        polygon.push(xy);
                    }
                }
            }
            let excluded = excluded_names.iter().any(|e| e == name);
            let current = current_name.is_some_and(|c| c == name.as_slice());
            objects.push(wire::ExcludeObjectItem {
                name: name.clone(),
                center,
                polygon,
                excluded,
                current,
            });
        }
    }
    wire::ExcludeObjectState {
        available: true,
        current_object,
        hint: wire::OptionalText::Absent(wire::Empty {}),
        objects,
    }
}

/// Parses a `/printer/objects/query` JSON reply or bare status map directly
/// into `ExcludeObjectState`.
pub fn parse_exclude_object_state(text_json: &str) -> wire::ExcludeObjectState {
    let Ok(payload) = parse_javascript(text_json, LIMITS) else {
        return exclude_object_from_raw(&BTreeMap::new());
    };
    let status_map = match &payload {
        Value::Object(root) => match root.get(&units("status")) {
            Some(Value::Object(s)) => Some(s),
            _ => match root.get(&units("result")) {
                Some(Value::Object(res)) => match res.get(&units("status")) {
                    Some(Value::Object(s)) => Some(s),
                    _ => Some(root),
                },
                _ => Some(root),
            },
        },
        _ => None,
    };
    let mut raw = BTreeMap::new();
    if let Some(status) = status_map
        && let Some(Value::Object(eo)) = status.get(&units("exclude_object"))
    {
        raw.insert(units("exclude_object"), eo.clone());
    }
    exclude_object_from_raw(&raw)
}
