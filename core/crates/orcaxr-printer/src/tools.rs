//! `PrintToolMapping.ts` and `MoonrakerFilamentSlots.ts`: which tools a sliced
//! artifact selects and the per-tool filament it declares, what the printer
//! reports as loaded, and whether sending would print with a wrong or absent
//! filament.
//!
//! The browser runs two regular expressions over the whole G-code string;
//! [`ToolUsageScanner`] runs the same patterns over the artifact's bytes as
//! they arrive, decoded as `TextDecoder` decodes them, so a host never holds
//! the program as text. `/^T(\d+)\b/gm` counts a tool at a line start when its
//! digits are followed by a non-word character or the end, below the sentinel
//! 64; `^;\s*key\s*=\s*(.*)$` (multiline, first match) takes a configuration
//! line, where `\s` also crosses line ends.
use crate::status::LIMITS;
use orcaxr_contracts::{
    canonical::{Value, parse_javascript},
    project_intent_types as wire,
};
use orcaxr_gcode::utf8::Utf8Decoder;
use orcaxr_project::js_math::convert::{is_space, number_to_string, trim_utf16};
use std::collections::BTreeSet;

/// Tool indices at or above this are slicer sentinels (`T255` parks the head).
const MAX_REAL_TOOL_INDEX: u64 = 64;
/// Maximum supported physical extruder heads (`0..=15`).
const MAX_PHYSICAL_HEAD_INDEX: u16 = 15;
/// Slots a printer may report.
const MAX_FILAMENT_SLOTS: usize = 32;
/// The Snapmaker extension query that reports loaded filaments.
pub const SLOTS_QUERY_PATH: &str = "/printer/objects/query?print_task_config=&filament_detect=";
/// Extended slots query including per-head nozzle diameter from Klipper extruder objects.
pub const EXTENDED_SLOTS_QUERY_PATH: &str = "/printer/objects/query?print_task_config=&filament_detect=&extruder=nozzle_diameter&extruder1=nozzle_diameter&extruder2=nozzle_diameter&extruder3=nozzle_diameter";

/// Validated 0-based logical G-code tool slot (`0..=63`, e.g., `T0`–`T3`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct LogicalToolSlot(u16);

impl LogicalToolSlot {
    pub fn new(index: u64) -> Option<Self> {
        (index < MAX_REAL_TOOL_INDEX).then_some(Self(index as u16))
    }
    pub fn index(self) -> u16 {
        self.0
    }
}

/// Validated 0-based physical printer head index (`0..=15`, e.g., `extruder`..`extruder3`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct PhysicalHeadIndex(u16);

impl PhysicalHeadIndex {
    pub fn new(index: u64) -> Option<Self> {
        (index <= u64::from(MAX_PHYSICAL_HEAD_INDEX)).then_some(Self(index as u16))
    }
    pub fn index(self) -> u16 {
        self.0
    }
}

/// Validates and converts a wire `ToolHeadMappingEntry` into typed domain indices.
pub fn parse_tool_head_entry(
    entry: &wire::ToolHeadMappingEntry,
) -> Option<(LogicalToolSlot, PhysicalHeadIndex)> {
    Some((
        LogicalToolSlot::new(entry.logical_slot)?,
        PhysicalHeadIndex::new(entry.physical_head)?,
    ))
}

fn units(text: &str) -> Vec<u16> {
    text.encode_utf16().collect()
}
fn cat(parts: &[&[u16]]) -> Vec<u16> {
    parts.concat()
}
fn terminator(unit: u16) -> bool {
    matches!(unit, 0x0a | 0x0d | 0x2028 | 0x2029)
}
fn space(unit: u16) -> bool {
    char::from_u32(u32::from(unit)).is_some_and(is_space)
}
fn word(unit: u16) -> bool {
    matches!(unit, 0x30..=0x39 | 0x41..=0x5a | 0x61..=0x7a | 0x5f)
}

/// One `^;\s*key\s*=\s*(.*)$` search: at most one attempt is ever alive,
/// since a line-start `;` either fails it or (after `=`) begins its capture.
#[derive(Debug, Clone)]
enum Declaration {
    Idle,
    BeforeKey,
    Key(usize),
    BeforeEquals,
    AfterEquals,
    Capturing(Vec<u16>),
    Found(Vec<u16>),
}
#[derive(Debug, Clone)]
struct Matcher {
    key: Vec<u16>,
    state: Declaration,
}
impl Matcher {
    fn new(key: &str) -> Self {
        Self {
            key: units(key),
            state: Declaration::Idle,
        }
    }
    fn feed(&mut self, unit: u16, line_start: bool) {
        use Declaration::*;
        let next = match std::mem::replace(&mut self.state, Idle) {
            Found(capture) => Found(capture),
            Capturing(mut capture) => {
                if terminator(unit) {
                    Found(capture)
                } else {
                    capture.push(unit);
                    Capturing(capture)
                }
            }
            AfterEquals if space(unit) => AfterEquals,
            AfterEquals => Capturing(vec![unit]),
            BeforeKey if space(unit) => BeforeKey,
            BeforeKey if unit == self.key[0] => Key(1),
            Key(i) if unit == self.key[i] => {
                if i + 1 == self.key.len() {
                    BeforeEquals
                } else {
                    Key(i + 1)
                }
            }
            BeforeEquals if space(unit) => BeforeEquals,
            BeforeEquals if unit == u16::from(b'=') => AfterEquals,
            _ => Idle,
        };
        self.state = match next {
            Idle if line_start && unit == u16::from(b';') => BeforeKey,
            other => other,
        };
    }
    fn finish(self) -> Option<Vec<u16>> {
        match self.state {
            Declaration::Found(capture) | Declaration::Capturing(capture) => Some(capture),
            Declaration::AfterEquals => Some(Vec::new()),
            _ => None,
        }
    }
}

/// `summarizeGcodeToolUsage`, streamed.
#[derive(Debug)]
pub struct ToolUsageScanner {
    decoder: Utf8Decoder,
    line_start: bool,
    /// Inside `T<digits>` at a line start: the value so far (capped).
    tool: Option<Option<u64>>,
    tools: BTreeSet<u64>,
    colour: Matcher,
    color: Matcher,
    material: Matcher,
    support_flag: Matcher,
    nozzle_diameter: Matcher,
    support_interface_filament: Matcher,
    wipe_tower_no_sparse_layers: Matcher,
    wipe_tower_filament: Matcher,
    wipe_tower_extruder: Matcher,
}
impl Default for ToolUsageScanner {
    fn default() -> Self {
        Self {
            decoder: Utf8Decoder::new(),
            line_start: true,
            tool: None,
            tools: BTreeSet::new(),
            colour: Matcher::new("filament_colour"),
            color: Matcher::new("filament_color"),
            material: Matcher::new("filament_type"),
            support_flag: Matcher::new("filament_is_support"),
            nozzle_diameter: Matcher::new("nozzle_diameter"),
            support_interface_filament: Matcher::new("support_interface_filament"),
            wipe_tower_no_sparse_layers: Matcher::new("wipe_tower_no_sparse_layers"),
            wipe_tower_filament: Matcher::new("wipe_tower_filament"),
            wipe_tower_extruder: Matcher::new("wipe_tower_extruder"),
        }
    }
}
impl ToolUsageScanner {
    pub fn new() -> Self {
        Self::default()
    }
    /// The next bytes of the artifact.
    pub fn append(&mut self, bytes: &[u8]) {
        let mut text = Vec::with_capacity(bytes.len());
        self.decoder.decode(bytes, false, &mut text);
        self.scan(&text);
    }
    fn scan(&mut self, text: &[u16]) {
        for &unit in text {
            if let Some(digits) = self.tool {
                if (0x30..=0x39).contains(&unit) {
                    let digit = u64::from(unit - 0x30);
                    let value = digits.unwrap_or(0).saturating_mul(10).saturating_add(digit);
                    self.tool = Some(Some(value.min(MAX_REAL_TOOL_INDEX)));
                } else {
                    self.end_tool(!word(unit));
                }
            } else if self.line_start && unit == u16::from(b'T') {
                self.tool = Some(None);
            }
            for matcher in [
                &mut self.colour,
                &mut self.color,
                &mut self.material,
                &mut self.support_flag,
                &mut self.nozzle_diameter,
                &mut self.support_interface_filament,
                &mut self.wipe_tower_no_sparse_layers,
                &mut self.wipe_tower_filament,
                &mut self.wipe_tower_extruder,
            ] {
                matcher.feed(unit, self.line_start);
            }
            self.line_start = terminator(unit);
        }
    }
    fn end_tool(&mut self, boundary: bool) {
        if let Some(Some(value)) = self.tool.take()
            && boundary
            && value < MAX_REAL_TOOL_INDEX
        {
            self.tools.insert(value);
        }
    }
    /// The artifact ended: its usage.
    pub fn finish(mut self) -> wire::GcodeToolUsage {
        let mut rest = Vec::new();
        self.decoder.decode(&[], true, &mut rest);
        self.scan(&rest);
        self.end_tool(true);
        let list = |capture: Option<Vec<u16>>| -> Vec<Vec<u16>> {
            capture
                .map(|c| {
                    c.split(|u| *u == u16::from(b';'))
                        .map(|entry| trim_utf16(entry).to_vec())
                        .filter(|entry| !entry.is_empty())
                        .collect()
                })
                .unwrap_or_default()
        };
        let colors = self.colour.finish().or_else(|| self.color.finish());
        let mut declared_support_flags = list(self.support_flag.finish());
        if let Some(raw_sif) = self.support_interface_filament.finish() {
            let trimmed = String::from_utf16_lossy(trim_utf16(&raw_sif));
            if let Ok(n) = trimmed.parse::<usize>()
                && (1..=64).contains(&n)
            {
                if declared_support_flags.len() < n {
                    declared_support_flags.resize_with(n, Vec::new);
                }
                declared_support_flags[n - 1] = units("1");
            }
        }
        let nozzle_diameters_mm = self
            .nozzle_diameter
            .finish()
            .map(|capture| {
                let text = String::from_utf16_lossy(&capture);
                text.split([',', ';'])
                    .filter_map(|part| {
                        let v = part.trim().parse::<f64>().ok()?;
                        (v.is_finite() && v > 0.0).then_some(v)
                    })
                    .take(64)
                    .collect::<Vec<f64>>()
            })
            .filter(|v| !v.is_empty())
            .map_or(
                wire::OptionalFiniteList::Absent(wire::Empty {}),
                wire::OptionalFiniteList::Value,
            );
        let no_sparse_layers = self
            .wipe_tower_no_sparse_layers
            .finish()
            .and_then(|capture| {
                let s = String::from_utf16_lossy(trim_utf16(&capture)).to_ascii_lowercase();
                match s.as_str() {
                    "1" | "true" => Some(true),
                    "0" | "false" => Some(false),
                    _ => None,
                }
            })
            .map_or(
                wire::OptionalFlag::Absent(wire::Empty {}),
                wire::OptionalFlag::Value,
            );
        let parse_1based_slot = |capture: Option<Vec<u16>>| -> Option<u64> {
            let raw = capture?;
            let s = String::from_utf16_lossy(trim_utf16(&raw));
            let n = s.parse::<u64>().ok()?;
            ((1..=64).contains(&n)).then_some(n - 1)
        };
        let prime_tower_tool_slot = parse_1based_slot(self.wipe_tower_filament.finish())
            .or_else(|| parse_1based_slot(self.wipe_tower_extruder.finish()))
            .map_or(
                wire::OptionalCounter::Absent(wire::Empty {}),
                wire::OptionalCounter::Value,
            );
        wire::GcodeToolUsage {
            multi_material: self.tools.len() > 1,
            tools: self.tools.into_iter().collect(),
            declared_colors: list(colors),
            declared_materials: list(self.material.finish()),
            declared_support_flags,
            nozzle_diameters_mm,
            no_sparse_layers,
            prime_tower_tool_slot,
        }
    }
}

/// `String.prototype.toUpperCase` over UTF-16: full case mapping per code
/// point (`ß` → `SS`, `ﬀ` → `FF`); lone surrogates pass through.
fn upper(text: &[u16]) -> Vec<u16> {
    let mut out = Vec::with_capacity(text.len());
    for decoded in char::decode_utf16(text.iter().copied()) {
        match decoded {
            Ok(c) => {
                for u in c.to_uppercase() {
                    out.extend_from_slice(u.encode_utf16(&mut [0; 2]));
                }
            }
            Err(lone) => out.push(lone.unpaired_surrogate()),
        }
    }
    out
}
/// `safeLabel`: control characters dropped by code point, trimmed, then the
/// first 128 UTF-16 units (a pair may be split, as `slice` splits it).
fn safe_label(text: &[u16]) -> Vec<u16> {
    let kept: Vec<u16> = text
        .iter()
        .copied()
        .filter(|&u| u > 0x1f && u != 0x7f)
        .collect();
    let trimmed = trim_utf16(&kept);
    trimmed[..trimmed.len().min(128)].to_vec()
}
/// `normalizeFilamentMaterial`: the family a printer and the slicer agree on.
pub fn normalize_material(text: &[u16]) -> Vec<u16> {
    let material = upper(&safe_label(text));
    for known in [
        "PETG", "PLA", "ABS", "ASA", "TPU", "PC", "PVA", "BVOH", "HIPS",
    ] {
        if material.starts_with(&units(known)) {
            return units(known);
        }
    }
    if material.starts_with(&units("PA")) {
        return units("PA");
    }
    if material.is_empty() {
        units("UNKNOWN")
    } else {
        material
    }
}

fn is_ascii_alnum(u: u16) -> bool {
    matches!(u, 0x30..=0x39 | 0x41..=0x5a | 0x61..=0x7a)
}

fn has_word_token(haystack: &[u16], token: &[u16]) -> bool {
    if token.is_empty() || haystack.len() < token.len() {
        return false;
    }
    for idx in 0..=haystack.len() - token.len() {
        if &haystack[idx..idx + token.len()] == token {
            let before_ok = idx == 0 || !is_ascii_alnum(haystack[idx - 1]);
            let after_idx = idx + token.len();
            let after_ok = after_idx == haystack.len() || !is_ascii_alnum(haystack[after_idx]);
            if before_ok && after_ok {
                return true;
            }
        }
    }
    false
}

fn has_support_tag(text: &[u16]) -> bool {
    if text.is_empty() {
        return false;
    }
    let up = upper(text);
    has_word_token(&up, &units("BREAKAWAY"))
        || has_word_token(&up, &units("SUPPORT"))
        || has_word_token(&up, &units("PLA-S"))
}

fn is_support_tagged_slot(slot: &wire::MoonrakerFilamentSlot) -> bool {
    if let wire::OptionalText::Value(raw) = &slot.material_raw
        && has_support_tag(raw)
    {
        return true;
    }
    if let wire::OptionalText::Value(sub) = &slot.sub_type
        && has_support_tag(sub)
    {
        return true;
    }
    let family = normalize_material(&slot.material);
    family == units("PVA") || family == units("BVOH") || family == units("HIPS")
}
/// `normalizedColor`: the first six hex digits, else white.
fn slot_color(text: &[u16]) -> Vec<u16> {
    let trimmed = trim_utf16(text);
    let raw = trimmed.strip_prefix(&[u16::from(b'#')]).unwrap_or(trimmed);
    let hex = raw.len() >= 6
        && raw[..6]
            .iter()
            .all(|&u| (u as u8 as u16 == u) && (u as u8).is_ascii_hexdigit());
    let digits = if hex {
        raw[..6].to_vec()
    } else {
        units("FFFFFF")
    };
    [vec![u16::from(b'#')], upper(&digits)].concat()
}
/// `normalizeColor` (mapping): six or eight hex digits after uppercasing,
/// reported as the first six.
fn mapping_color(text: &[u16]) -> Option<Vec<u16>> {
    if text.is_empty() {
        return None;
    }
    let trimmed = trim_utf16(text);
    let hex = upper(trimmed.strip_prefix(&[u16::from(b'#')]).unwrap_or(trimmed));
    let valid =
        matches!(hex.len(), 6 | 8) && hex.iter().all(|&u| matches!(u, 0x30..=0x39 | 0x41..=0x46));
    valid.then(|| [vec![u16::from(b'#')], hex[..6].to_vec()].concat())
}

fn field<'a>(value: Option<&'a Value>, name: &str) -> Option<&'a Value> {
    match value {
        Some(Value::Object(fields)) => fields.get(&units(name)),
        _ => None,
    }
}
fn record(value: Option<&Value>) -> Option<&Value> {
    value.filter(|v| matches!(v, Value::Object(_)))
}
fn scalars(value: Option<&Value>) -> Option<&[Value]> {
    match value {
        Some(Value::Array(items)) if items.len() <= MAX_FILAMENT_SLOTS * 4 => Some(items),
        _ => None,
    }
}
/// `stringLikeArray`: every entry a string or number, read as `String`.
fn string_like(value: Option<&Value>) -> Option<Vec<Vec<u16>>> {
    scalars(value)?
        .iter()
        .map(|entry| match entry {
            Value::String(s) => Some(s.clone()),
            Value::Number(n) => Some(units(&number_to_string(*n))),
            _ => None,
        })
        .collect()
}
fn loaded(value: &Value) -> bool {
    match value {
        Value::Bool(b) => *b,
        Value::Number(n) => *n == 1.0,
        Value::String(s) => *s == units("1") || *s == units("true"),
        _ => false,
    }
}

/// `parseMoonrakerFilamentSlots` over the query's reply text.
pub fn filament_slots(text: &str) -> wire::FilamentSlotsReply {
    match parse_javascript(text, LIMITS) {
        Ok(result) => filament_slots_of(&result),
        Err(_) => wire::FilamentSlotsReply::InvalidResponse(wire::Empty {}),
    }
}
pub(crate) fn filament_slots_of(result: &Value) -> wire::FilamentSlotsReply {
    let status = record(field(Some(result), "status"));
    let config = record(field(status, "print_task_config"));
    let Some(colors) = config.and_then(|c| string_like(field(Some(c), "filament_color_rgba")))
    else {
        return wire::FilamentSlotsReply::InvalidResponse(wire::Empty {});
    };
    let types = string_like(field(config, "filament_type"));
    let sub_types = string_like(field(config, "filament_sub_type"));
    let vendors = string_like(field(config, "filament_vendor"));
    let exists = scalars(field(config, "filament_exist"));
    let detect_state = scalars(field(record(field(status, "filament_detect")), "state"));
    let at = |list: &Option<Vec<Vec<u16>>>, i: usize| {
        list.as_ref()
            .and_then(|l| l.get(i))
            .cloned()
            .unwrap_or_default()
    };
    let extruder_nozzle = |index: usize| -> wire::OptionalFinite {
        let key = if index == 0 {
            "extruder".to_owned()
        } else {
            format!("extruder{index}")
        };
        let ext = record(field(status, &key));
        match field(ext, "nozzle_diameter") {
            Some(Value::Number(n)) if n.is_finite() && *n > 0.0 => wire::OptionalFinite::Value(*n),
            _ => wire::OptionalFinite::Absent(wire::Empty {}),
        }
    };
    let mut slots = Vec::new();
    for index in 0..colors.len().min(MAX_FILAMENT_SLOTS) {
        let present = if let Some(e) = exists
            && index < e.len()
        {
            wire::OptionalFlag::Value(loaded(&e[index]))
        } else if let Some(d) = detect_state
            && index < d.len()
        {
            wire::OptionalFlag::Value(loaded(&d[index]))
        } else {
            wire::OptionalFlag::Absent(wire::Empty {})
        };
        let raw_material = safe_label(&at(&types, index));
        let sub_type = safe_label(&at(&sub_types, index));
        slots.push(wire::MoonrakerFilamentSlot {
            slot_index: index as u64,
            color_hex: slot_color(&colors[index]),
            material: normalize_material(&at(&types, index)),
            material_raw: if raw_material.is_empty() {
                wire::OptionalText::Absent(wire::Empty {})
            } else {
                wire::OptionalText::Value(raw_material)
            },
            sub_type: if sub_type.is_empty() {
                wire::OptionalText::Absent(wire::Empty {})
            } else {
                wire::OptionalText::Value(sub_type)
            },
            vendor: safe_label(&at(&vendors, index)),
            present,
            nozzle_diameter_mm: extruder_nozzle(index),
        });
    }
    wire::FilamentSlotsReply::Slots(slots)
}

fn slot_is_present(slot: &wire::MoonrakerFilamentSlot) -> bool {
    slot.present != wire::OptionalFlag::Value(false)
}

fn is_logical_support_tool(usage: &wire::GcodeToolUsage, logical: usize) -> bool {
    if usage
        .declared_support_flags
        .get(logical)
        .is_some_and(|f| f.as_slice() == units("1").as_slice())
    {
        return true;
    }
    if let Some(mat) = usage.declared_materials.get(logical) {
        let fam = normalize_material(mat);
        if fam == units("PVA") || fam == units("BVOH") || fam == units("HIPS") {
            return true;
        }
    }
    false
}

fn declared_nozzle_for(usage: &wire::GcodeToolUsage, logical: usize) -> Option<f64> {
    let wire::OptionalFiniteList::Value(list) = &usage.nozzle_diameters_mm else {
        return None;
    };
    list.get(logical)
        .copied()
        .or_else(|| (list.len() == 1).then(|| list[0]))
        .filter(|v| v.is_finite() && *v > 0.0)
}

/// Strict one-to-one Snapmaker U1 tool-to-head validation (`u1Strict == true`).
fn assess_tool_head_mapping(
    request: &wire::ToolMappingRequest,
    slots: &[wire::MoonrakerFilamentSlot],
) -> wire::ToolMappingReport {
    let usage = &request.usage;
    let mut blockers = Vec::new();
    let mut warnings = Vec::new();
    let notice = |code, message: Vec<u16>, tool: Option<u64>| wire::ToolMappingNotice {
        code,
        message,
        tool_index: match tool {
            Some(t) => wire::OptionalCounter::Value(t),
            None => wire::OptionalCounter::Absent(wire::Empty {}),
        },
    };

    // Build effective logical -> physical map for every used tool.
    let explicit = match &request.tool_head_map {
        wire::OptionalToolHeadMappingList::Value(entries) => entries.as_slice(),
        wire::OptionalToolHeadMappingList::Absent(_) => &[],
    };
    let mut target_by_logical: std::collections::BTreeMap<u64, u64> =
        std::collections::BTreeMap::new();
    for &tool in &usage.tools {
        let phys = explicit
            .iter()
            .rev()
            .find(|e| e.logical_slot == tool)
            .map(|e| e.physical_head)
            .unwrap_or(tool);
        target_by_logical.insert(tool, phys);
    }
    let is_remapped = target_by_logical.iter().any(|(&l, &p)| l != p);

    // 1. One-to-one mapping check across used logical slots.
    let mut seen_phys: std::collections::BTreeMap<u64, u64> = std::collections::BTreeMap::new();
    for (&logical, &phys) in &target_by_logical {
        if LogicalToolSlot::new(logical).is_none() || PhysicalHeadIndex::new(phys).is_none() {
            blockers.push(notice(
                wire::ToolMappingNoticeCode::DuplicateHead,
                units(&format!(
                    "Tool T{logical} maps to an invalid physical head index ({}).",
                    phys + 1
                )),
                Some(logical),
            ));
            continue;
        }
        if let Some(&first_logical) = seen_phys.get(&phys) {
            blockers.push(notice(
                wire::ToolMappingNoticeCode::DuplicateHead,
                units(&format!(
                    "Tools T{first_logical} and T{logical} cannot both map to Head {}.",
                    phys + 1
                )),
                Some(logical),
            ));
        } else {
            seen_phys.insert(phys, logical);
        }
    }

    let find_slot = |phys: u64| slots.iter().rev().find(|s| s.slot_index == phys);

    // 2–6. Per-tool physical head checks.
    for (&logical, &phys) in &target_by_logical {
        let Some(slot) = find_slot(phys) else {
            blockers.push(notice(
                wire::ToolMappingNoticeCode::MissingSlot,
                units(&format!("Head {} is empty.", phys + 1)),
                Some(logical),
            ));
            continue;
        };
        if !slot_is_present(slot) {
            blockers.push(notice(
                wire::ToolMappingNoticeCode::MissingSlot,
                units(&format!("Head {} is empty.", phys + 1)),
                Some(logical),
            ));
            continue;
        }

        // 3. Material family check (blocker in u1Strict).
        let declared = usage.declared_materials.get(logical as usize);
        let mut material_blocked = false;
        if let Some(material) = declared.filter(|m| !m.is_empty())
            && !slot.material.is_empty()
            && normalize_material(material) != normalize_material(&slot.material)
        {
            material_blocked = true;
            blockers.push(notice(
                wire::ToolMappingNoticeCode::MaterialMismatch,
                cat(&[
                    &units(&format!("Head {} holds ", phys + 1)),
                    &slot.material,
                    &units("; re-slice to change material family."),
                ]),
                Some(logical),
            ));
        }

        // 4. Nozzle diameter check (<= 0.01 mm tolerance; fail closed on non-identity if metadata missing).
        let declared_nozzle = declared_nozzle_for(usage, logical as usize);
        match (declared_nozzle, &slot.nozzle_diameter_mm) {
            (Some(want), wire::OptionalFinite::Value(have)) if (want - *have).abs() > 0.01 => {
                blockers.push(notice(
                    wire::ToolMappingNoticeCode::NozzleMismatch,
                    units(&format!(
                        "T{logical} requires a {want:.2} mm nozzle, but Head {} has a {have:.2} mm nozzle.",
                        phys + 1
                    )),
                    Some(logical),
                ));
            }
            (_, wire::OptionalFinite::Absent(_)) if is_remapped => {
                blockers.push(notice(
                    wire::ToolMappingNoticeCode::NozzleMetadataUnavailable,
                    units(&format!(
                        "Physical nozzle diameter metadata is unavailable for Head {}; non-identity remapping is blocked.",
                        phys + 1
                    )),
                    Some(logical),
                ));
            }
            _ => {}
        }

        // 5. Bidirectional support-interface isolation.
        if !material_blocked {
            let logical_support = is_logical_support_tool(usage, logical as usize);
            let slot_support = is_support_tagged_slot(slot);
            if logical_support && !slot_support {
                let target_family = declared
                    .filter(|m| !m.is_empty())
                    .map(|m| normalize_material(m))
                    .unwrap_or_else(|| normalize_material(&slot.material));
                let has_matching_support_head = slots.iter().any(|candidate| {
                    slot_is_present(candidate)
                        && is_support_tagged_slot(candidate)
                        && normalize_material(&candidate.material) == target_family
                });
                if has_matching_support_head {
                    blockers.push(notice(
                        wire::ToolMappingNoticeCode::SupportMismatch,
                        units(&format!(
                            "Support tool T{logical} cannot map to non-support Head {} while a matching support head is loaded.",
                            phys + 1
                        )),
                        Some(logical),
                    ));
                }
            } else if !logical_support && slot_support {
                blockers.push(notice(
                    wire::ToolMappingNoticeCode::SupportMismatch,
                    units(&format!(
                        "Model tool T{logical} cannot map to support filament on Head {}.",
                        phys + 1
                    )),
                    Some(logical),
                ));
            }
        }

        // 6. Color difference (informational warning only, never blocks).
        let color = usage
            .declared_colors
            .get(logical as usize)
            .and_then(|c| mapping_color(c));
        let slot_color = mapping_color(&slot.color_hex);
        if let (Some(color), Some(slot_color)) = (color, slot_color)
            && color != slot_color
        {
            warnings.push(notice(
                wire::ToolMappingNoticeCode::ColorMismatch,
                cat(&[
                    &units(&format!("T{logical} was sliced as ")),
                    &color,
                    &units(&format!(", but Head {} holds ", phys + 1)),
                    &slot_color,
                    &units("."),
                ]),
                Some(logical),
            ));
        }
    }

    // 5c. Short Prime Tower isolation (`no_sparse_layers == true`).
    if usage.no_sparse_layers == wire::OptionalFlag::Value(true) {
        let tower_logical = match usage.prime_tower_tool_slot {
            wire::OptionalCounter::Value(slot) => Some(slot),
            wire::OptionalCounter::Absent(_) => usage
                .tools
                .iter()
                .copied()
                .find(|&tool| !is_logical_support_tool(usage, tool as usize)),
        };
        if let Some(tower_tool) = tower_logical
            && let Some(&phys) = target_by_logical.get(&tower_tool)
        {
            let ok = find_slot(phys).is_some_and(|slot| {
                let mat_ok = usage
                    .declared_materials
                    .get(tower_tool as usize)
                    .filter(|m| !m.is_empty())
                    .is_none_or(|m| {
                        slot.material.is_empty()
                            || normalize_material(m) == normalize_material(&slot.material)
                    });
                slot_is_present(slot) && mat_ok && !is_support_tagged_slot(slot)
            });
            if !ok {
                blockers.push(notice(
                    wire::ToolMappingNoticeCode::SupportMismatch,
                    units(&format!(
                        "Short Prime Tower tool T{tower_tool} must map to a loaded, matching-material, non-support head (Head {} is invalid).",
                        phys + 1
                    )),
                    Some(tower_tool),
                ));
            }
        }
    }

    wire::ToolMappingReport { blockers, warnings }
}

/// `validateToolMapping`: a tool with no loaded slot blocks the send; a
/// material family or colour difference is a warning, since only the operator
/// knows whether a spool was swapped unnoticed.
pub fn mapping(request: &wire::ToolMappingRequest) -> wire::ToolMappingReport {
    let usage = &request.usage;
    let mut blockers = Vec::new();
    let mut warnings = Vec::new();
    let notice = |code, message: Vec<u16>, tool: Option<u64>| wire::ToolMappingNotice {
        code,
        message,
        tool_index: match tool {
            Some(t) => wire::OptionalCounter::Value(t),
            None => wire::OptionalCounter::Absent(wire::Empty {}),
        },
    };
    let slots = match &request.slots {
        wire::OptionalMoonrakerFilamentSlots::Value(slots) if !slots.is_empty() => slots,
        _ => {
            if usage.multi_material {
                warnings.push(notice(
                    wire::ToolMappingNoticeCode::SlotsUnknown,
                    units(&format!(
                        "This artifact uses {} tools, but the printer did not report its loaded filaments; verify the slots yourself before printing.",
                        usage.tools.len()
                    )),
                    None,
                ));
            }
            return wire::ToolMappingReport { blockers, warnings };
        }
    };
    if request.u1_strict == wire::OptionalFlag::Value(true) {
        return assess_tool_head_mapping(request, slots);
    }
    for &tool in &usage.tools {
        // `new Map(...)`: the last slot reported for an index wins.
        let Some(slot) = slots
            .iter()
            .rev()
            .find(|s| s.slot_index == tool)
            .filter(|s| slot_is_present(s))
        else {
            blockers.push(notice(
                wire::ToolMappingNoticeCode::MissingSlot,
                units(&format!(
                    "The artifact prints with tool T{tool}, but the printer reports no filament loaded in slot {}.",
                    tool + 1
                )),
                Some(tool),
            ));
            continue;
        };
        let declared = usage.declared_materials.get(tool as usize);
        let mut material_mismatch_warned = false;
        if let Some(material) = declared.filter(|m| !m.is_empty())
            && !slot.material.is_empty()
            && normalize_material(material) != normalize_material(&slot.material)
        {
            material_mismatch_warned = true;
            warnings.push(notice(
                wire::ToolMappingNoticeCode::MaterialMismatch,
                cat(&[
                    &units(&format!("T{tool} was sliced for ")),
                    material,
                    &units(&format!(", but slot {} holds ", tool + 1)),
                    &slot.material,
                    &units("."),
                ]),
                Some(tool),
            ));
        }
        let support_flag = usage.declared_support_flags.get(tool as usize);
        let flag_is_one = support_flag.is_some_and(|f| f.as_slice() == units("1").as_slice());
        let flag_is_zero = support_flag.is_some_and(|f| f.as_slice() == units("0").as_slice());
        if !material_mismatch_warned && (flag_is_one || flag_is_zero) {
            let slot_is_support = is_support_tagged_slot(slot);
            let slot_display = match &slot.sub_type {
                wire::OptionalText::Value(sub) if !sub.is_empty() => {
                    cat(&[&slot.material, &units(" ("), sub, &units(")")])
                }
                _ => match &slot.material_raw {
                    wire::OptionalText::Value(raw) if !raw.is_empty() => raw.clone(),
                    _ => slot.material.clone(),
                },
            };
            if flag_is_one && !slot_is_support {
                let mat_label = declared
                    .filter(|m| !m.is_empty())
                    .cloned()
                    .unwrap_or_else(|| units("support"));
                warnings.push(notice(
                    wire::ToolMappingNoticeCode::MaterialMismatch,
                    cat(&[
                        &units(&format!(
                            "T{tool} was sliced for a dedicated support filament ("
                        )),
                        &mat_label,
                        &units(&format!("), but slot {} holds ", tool + 1)),
                        &slot_display,
                        &units("."),
                    ]),
                    Some(tool),
                ));
            } else if flag_is_zero && slot_is_support {
                let mat_label = declared
                    .filter(|m| !m.is_empty())
                    .cloned()
                    .unwrap_or_else(|| units("standard filament"));
                warnings.push(notice(
                    wire::ToolMappingNoticeCode::MaterialMismatch,
                    cat(&[
                        &units(&format!("T{tool} was sliced for ")),
                        &mat_label,
                        &units(&format!(", but slot {} holds support filament (", tool + 1)),
                        &slot_display,
                        &units(")."),
                    ]),
                    Some(tool),
                ));
            }
        }
        let color = usage
            .declared_colors
            .get(tool as usize)
            .and_then(|c| mapping_color(c));
        let slot_color = mapping_color(&slot.color_hex);
        if let (Some(color), Some(slot_color)) = (color, slot_color)
            && color != slot_color
        {
            warnings.push(notice(
                wire::ToolMappingNoticeCode::ColorMismatch,
                cat(&[
                    &units(&format!("T{tool} was sliced as ")),
                    &color,
                    &units(&format!(", but slot {} holds ", tool + 1)),
                    &slot_color,
                    &units("."),
                ]),
                Some(tool),
            ));
        }
    }
    wire::ToolMappingReport { blockers, warnings }
}

const MAX_SPOOLMAN_SPOOLS: usize = 512;
const DEFAULT_SPOOLMAN_SAFETY_MARGIN: f64 = 1.10;

/// Extracts per-tool filament weights (`weight_g`) from a sliced G-code
/// artifact using `orcaxr_gcode::artifact::summarize`.
pub fn artifact_tool_weights(bytes: &[u8]) -> Vec<wire::ToolWeight> {
    let summary = orcaxr_gcode::artifact::summarize(bytes);
    let mut weights = Vec::new();
    for entry in summary.per_tool.into_iter().take(64) {
        if let Some(weight_g) = entry.weight_g
            && weight_g.is_finite()
            && weight_g > 0.0
        {
            weights.push(wire::ToolWeight {
                tool_index: u64::from(entry.tool_index),
                weight_g,
            });
        }
    }
    weights
}

fn value_u64(value: Option<&Value>) -> Option<u64> {
    match value {
        Some(Value::Number(n)) if n.is_finite() && *n >= 0.0 && n.trunc() == *n => Some(*n as u64),
        _ => None,
    }
}

fn value_f64_nonneg(value: Option<&Value>) -> Option<f64> {
    match value {
        Some(Value::Number(n)) if n.is_finite() && *n >= 0.0 => Some(*n),
        _ => None,
    }
}

fn value_string_units(value: Option<&Value>) -> Option<Vec<u16>> {
    match value {
        Some(Value::String(s)) if !s.is_empty() => Some(s.clone()),
        _ => None,
    }
}

/// Parses Moonraker's `/server/spoolman/status` and `/server/spoolman/proxy`
/// (`GET /v1/spool?allow_archived=false`) JSON payloads into `SpoolmanInventory`.
pub fn parse_spoolman_inventory(status_text: &str, spools_text: &str) -> wire::SpoolmanInventory {
    let status_val = parse_javascript(status_text, LIMITS).ok();
    let spools_val = parse_javascript(spools_text, LIMITS).ok();
    parse_spoolman_inventory_values(status_val.as_ref(), spools_val.as_ref())
}

pub(crate) fn parse_spoolman_inventory_values(
    status_val: Option<&Value>,
    spools_val: Option<&Value>,
) -> wire::SpoolmanInventory {
    let status_rec =
        status_val.and_then(|v| record(field(Some(v), "result")).or_else(|| record(Some(v))));
    let connected = status_rec
        .and_then(|r| match field(Some(r), "spoolman_connected") {
            Some(Value::Bool(b)) => Some(*b),
            _ => None,
        })
        .unwrap_or(false);
    let active_spool_id = status_rec
        .and_then(|r| value_u64(field(Some(r), "spool_id")))
        .map_or(
            wire::OptionalCounter::Absent(wire::Empty {}),
            wire::OptionalCounter::Value,
        );

    let raw_list = spools_val.and_then(|v| match v {
        Value::Array(items) => Some(items.as_slice()),
        Value::Object(_) => {
            let inner = field(Some(v), "result").unwrap_or(v);
            match inner {
                Value::Array(items) => Some(items.as_slice()),
                Value::Object(_) => match field(Some(inner), "response") {
                    Some(Value::Array(items)) => Some(items.as_slice()),
                    _ => None,
                },
                _ => None,
            }
        }
        _ => None,
    });

    let mut spools = Vec::new();
    if let Some(items) = raw_list {
        for item in items.iter().take(MAX_SPOOLMAN_SPOOLS) {
            let Some(rec) = record(Some(item)) else {
                continue;
            };
            let Some(id) = value_u64(field(Some(rec), "id")) else {
                continue;
            };
            let remaining_weight_g =
                value_f64_nonneg(field(Some(rec), "remaining_weight")).unwrap_or(0.0);
            let archived = matches!(field(Some(rec), "archived"), Some(Value::Bool(true)));
            let filament = record(field(Some(rec), "filament"));
            let material = filament
                .and_then(|f| value_string_units(field(Some(f), "material")))
                .map(|m| safe_label(&m))
                .unwrap_or_default();
            let raw_name = filament
                .and_then(|f| value_string_units(field(Some(f), "name")))
                .or_else(|| value_string_units(field(Some(rec), "name")))
                .map(|n| safe_label(&n))
                .unwrap_or_else(|| units(&format!("Spool #{id}")));
            let color_hex = filament
                .and_then(|f| value_string_units(field(Some(f), "color_hex")))
                .map(|c| slot_color(&c))
                .unwrap_or_else(|| units("#888888"));
            spools.push(wire::SpoolmanSpool {
                id,
                name: raw_name,
                material,
                color_hex,
                remaining_weight_g,
                archived,
            });
        }
    }
    let available = connected || !spools.is_empty();
    wire::SpoolmanInventory {
        available,
        active_spool_id,
        spools,
    }
}

/// Evaluates per-tool G-code filament weights against Spoolman inventory and
/// local head-to-spool bindings. Emits warning-only notices; sets
/// `requires_confirmation = true` when any head has a filament deficit.
pub fn evaluate_spoolman(request: &wire::SpoolmanCheckRequest) -> wire::SpoolmanCheckReply {
    if !request.inventory.available {
        return wire::SpoolmanCheckReply {
            warnings: Vec::new(),
            requires_confirmation: false,
        };
    }
    let margin = if request.safety_margin.is_finite() && request.safety_margin >= 1.0 {
        request.safety_margin
    } else {
        DEFAULT_SPOOLMAN_SAFETY_MARGIN
    };
    let active_spool_id = match request.inventory.active_spool_id {
        wire::OptionalCounter::Value(id) => Some(id),
        wire::OptionalCounter::Absent(_) => None,
    };
    let multi_head = request.extruder_count > 1;
    let head_map = match &request.tool_head_map {
        wire::OptionalToolHeadMappingList::Value(entries) => entries.as_slice(),
        wire::OptionalToolHeadMappingList::Absent(_) => &[],
    };
    let mut warnings = Vec::new();
    for tw in request.tool_weights.iter().take(64) {
        if !tw.weight_g.is_finite() || tw.weight_g <= 0.0 {
            continue;
        }
        let target_head = head_map
            .iter()
            .rev()
            .find(|e| e.logical_slot == tw.tool_index)
            .map(|e| e.physical_head)
            .unwrap_or(tw.tool_index);
        let required_weight_g = tw.weight_g * margin;
        let head_num = target_head.saturating_add(1);
        let bound_id = request
            .bindings
            .iter()
            .find(|b| b.tool_index == target_head)
            .map(|b| b.spool_id)
            .or_else(|| (!multi_head).then_some(active_spool_id).flatten());
        let Some(spool_id) = bound_id else {
            warnings.push(wire::SpoolmanWarning {
                kind: wire::SpoolmanWarningKind::UnmappedHead,
                tool_index: target_head,
                spool_id: wire::OptionalCounter::Absent(wire::Empty {}),
                spool_name: wire::OptionalText::Absent(wire::Empty {}),
                material: wire::OptionalText::Absent(wire::Empty {}),
                required_weight_g,
                remaining_weight_g: wire::OptionalFinite::Absent(wire::Empty {}),
                message: units(&format!(
                    "Spool unmapped for Head {head_num} ({:.1} g needed).",
                    tw.weight_g
                )),
            });
            continue;
        };
        let Some(spool) = request.inventory.spools.iter().find(|s| s.id == spool_id) else {
            warnings.push(wire::SpoolmanWarning {
                kind: wire::SpoolmanWarningKind::MissingSpool,
                tool_index: target_head,
                spool_id: wire::OptionalCounter::Value(spool_id),
                spool_name: wire::OptionalText::Absent(wire::Empty {}),
                material: wire::OptionalText::Absent(wire::Empty {}),
                required_weight_g,
                remaining_weight_g: wire::OptionalFinite::Absent(wire::Empty {}),
                message: units(&format!(
                    "Head {head_num} is mapped to Spool #{spool_id}, which was not found in Spoolman."
                )),
            });
            continue;
        };
        let spool_name_str = String::from_utf16_lossy(&spool.name);
        if spool.archived {
            warnings.push(wire::SpoolmanWarning {
                kind: wire::SpoolmanWarningKind::ArchivedSpool,
                tool_index: target_head,
                spool_id: wire::OptionalCounter::Value(spool.id),
                spool_name: wire::OptionalText::Value(spool.name.clone()),
                material: if spool.material.is_empty() {
                    wire::OptionalText::Absent(wire::Empty {})
                } else {
                    wire::OptionalText::Value(spool.material.clone())
                },
                required_weight_g,
                remaining_weight_g: wire::OptionalFinite::Value(spool.remaining_weight_g),
                message: units(&format!(
                    "Head {head_num} is mapped to archived Spool #{} ({spool_name_str}).",
                    spool.id
                )),
            });
        }
        if required_weight_g > spool.remaining_weight_g {
            let margin_pct = ((margin - 1.0) * 100.0).round() as u64;
            warnings.push(wire::SpoolmanWarning {
                kind: wire::SpoolmanWarningKind::Deficit,
                tool_index: target_head,
                spool_id: wire::OptionalCounter::Value(spool.id),
                spool_name: wire::OptionalText::Value(spool.name.clone()),
                material: if spool.material.is_empty() {
                    wire::OptionalText::Absent(wire::Empty {})
                } else {
                    wire::OptionalText::Value(spool.material.clone())
                },
                required_weight_g,
                remaining_weight_g: wire::OptionalFinite::Value(spool.remaining_weight_g),
                message: units(&format!(
                    "Head {head_num} (Spool #{} {spool_name_str}) needs {:.1} g (+{margin_pct}% margin: {required_weight_g:.1} g) but only {:.1} g remains.",
                    spool.id, tw.weight_g, spool.remaining_weight_g
                )),
            });
        }
    }
    let requires_confirmation = warnings
        .iter()
        .any(|w| w.kind == wire::SpoolmanWarningKind::Deficit);
    wire::SpoolmanCheckReply {
        warnings,
        requires_confirmation,
    }
}
