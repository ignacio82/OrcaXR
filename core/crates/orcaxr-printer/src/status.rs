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

/// The Klipper objects the model reads (`PRINT_JOB_OBJECTS`): the query
/// requests them and a host subscribes to them.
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
pub const QUERY_PATH: &str =
    "/printer/objects/query?webhooks&print_stats&virtual_sdcard&display_status&extruder&heater_bed&exclude_object";
const MAX_EXCLUDE_OBJECTS: usize = 128;
const MAX_EXCLUDE_POLYGON_POINTS: usize = 64;
const EXCLUDE_OBJECT_HINT: &str =
    "Add [exclude_object] to printer.cfg and enable exclude_object in slicer settings to cancel individual objects mid-print.";
/// Bounds on one reply or event's text. They exceed what the browser
/// transport admits (2 MiB replies, sockets of 1 Mi UTF-16 units), so any
/// message the browser reads is read here too.
pub const LIMITS: JsonLimits = JsonLimits {
    bytes: 4 * 1024 * 1024,
    nodes: 1_000_000,
    depth: 128,
};

type Record = BTreeMap<Vec<u16>, Value>;

/// `PrintJobStatusModel`: accumulated object state and its latest projection.
#[derive(Debug, Clone)]
pub struct JobStatus {
    raw: BTreeMap<Vec<u16>, Record>,
    current: wire::PrintJobSnapshot,
}
impl Default for JobStatus {
    fn default() -> Self {
        Self {
            raw: BTreeMap::new(),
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
    snapshot(&BTreeMap::new(), 0.0)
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
        let status = match payload {
            Value::Object(payload) => match payload.get(&units("status")) {
                Some(Value::Object(status)) => Some(status),
                _ => None,
            },
            _ => None,
        };
        self.apply_status(status, now)
    }
    /// Apply one `notify_status_update` params array (`[status, eventtime]`),
    /// or a bare status. `None` when it concerns none of [`OBJECTS`] (as an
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
        let status = match params {
            Value::Array(items) => items.first(),
            other => Some(other),
        };
        let Some(Value::Object(status)) = status else {
            return None;
        };
        if !status
            .keys()
            .any(|key| OBJECTS.iter().any(|o| *key == units(o)))
        {
            return None;
        }
        Some(self.apply_status(Some(status), now))
    }
    fn apply_status(&mut self, status: Option<&Record>, now: f64) -> &wire::PrintJobSnapshot {
        for (object, value) in status.into_iter().flatten() {
            // Objects the projection never reads would accumulate unobserved.
            let Value::Object(patch) = value else {
                continue;
            };
            if OBJECTS.iter().any(|o| *object == units(o)) {
                merge(self.raw.entry(object.clone()).or_default(), patch);
            }
        }
        self.current = snapshot(&self.raw, now);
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

/// `projectPrintJobSnapshot`.
fn snapshot(raw: &BTreeMap<Vec<u16>, Record>, now: f64) -> wire::PrintJobSnapshot {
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
    wire::PrintJobSnapshot {
        state: state(field(stats, "state")),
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

/// Projects Klipper's `exclude_object` status object from a raw status map.
pub(crate) fn exclude_object_from_raw(raw: &BTreeMap<Vec<u16>, Record>) -> wire::ExcludeObjectState {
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
