//! Generated Wave Overhangs metadata (`contracts/wave-overhangs.json`) and
//! zero-allocation project-level `wave_overhangs` resolution matching
//! `web/src/settings/waveOverhangsProject.ts`.
pub mod generated;

use crate::model::{ConfigMap, ProjectState, VolumeRole};
use crate::settings::fields;
use orcaxr_contracts::canonical::Value;

const WAVE_MASTER_KEY_UTF16: [u16; 14] = [
    b'w' as u16,
    b'a' as u16,
    b'v' as u16,
    b'e' as u16,
    b'_' as u16,
    b'o' as u16,
    b'v' as u16,
    b'e' as u16,
    b'r' as u16,
    b'h' as u16,
    b'a' as u16,
    b'n' as u16,
    b'g' as u16,
    b's' as u16,
];

/// A stored boolean as the engine reads it (`1`/`0`, `true`/`false`), or `None` when refused.
pub fn parse_wave_bool(raw: &Value) -> Option<bool> {
    let scalar = match raw {
        Value::Array(items) => {
            if items.len() == 1 {
                &items[0]
            } else {
                return None;
            }
        }
        other => other,
    };
    match scalar {
        Value::Bool(b) => Some(*b),
        Value::Number(n) if *n == 1.0 => Some(true),
        Value::Number(n) if *n == 0.0 => Some(false),
        Value::String(units) => {
            if units.as_slice() == [b'1' as u16]
                || units.as_slice() == [b't' as u16, b'r' as u16, b'u' as u16, b'e' as u16]
            {
                Some(true)
            } else if units.as_slice() == [b'0' as u16]
                || units.as_slice()
                    == [
                        b'f' as u16,
                        b'a' as u16,
                        b'l' as u16,
                        b's' as u16,
                        b'e' as u16,
                    ]
            {
                Some(false)
            } else {
                None
            }
        }
        _ => None,
    }
}

fn resolve_map(config: &ConfigMap, inherited: bool) -> bool {
    fields(config)
        .get(WAVE_MASTER_KEY_UTF16.as_slice())
        .and_then(parse_wave_bool)
        .unwrap_or(inherited)
}

/// Whether any region in `state` slices with `wave_overhangs` enabled
/// (`projectUsesWaveOverhangs` in `web/src/settings/waveOverhangsProject.ts`).
/// When a project has no objects yet, reports the project-level effective flag.
pub fn project_uses_wave_overhangs(state: &ProjectState) -> bool {
    let mut on_project = resolve_map(&state.config, false);
    if let Some(overrides) = state.settings_overrides.as_ref() {
        on_project = resolve_map(overrides, on_project);
    }
    let mut has_any_object = false;
    for plate in state.plates.iter() {
        let on_plate = resolve_map(&plate.config, on_project);
        for object in plate.objects.iter() {
            has_any_object = true;
            let on_object = resolve_map(&object.config, on_plate);
            let mut has_region = false;
            let mut region_enabled = false;
            for volume in object.volumes.iter() {
                if matches!(
                    volume.role,
                    VolumeRole::Model | VolumeRole::ParameterModifier
                ) {
                    has_region = true;
                    if resolve_map(&volume.config, on_object) {
                        region_enabled = true;
                        break;
                    }
                }
            }
            if if has_region {
                region_enabled
            } else {
                on_object
            } {
                return true;
            }
            if object
                .layer_ranges
                .iter()
                .any(|range| resolve_map(&range.config, on_object))
            {
                return true;
            }
        }
    }
    if !has_any_object {
        return on_project;
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_engine_wave_booleans() {
        let s = |t: &str| Value::String(t.encode_utf16().collect());
        assert_eq!(parse_wave_bool(&Value::Bool(true)), Some(true));
        assert_eq!(parse_wave_bool(&Value::Bool(false)), Some(false));
        assert_eq!(parse_wave_bool(&Value::Number(1.0)), Some(true));
        assert_eq!(parse_wave_bool(&Value::Number(0.0)), Some(false));
        assert_eq!(parse_wave_bool(&s("1")), Some(true));
        assert_eq!(parse_wave_bool(&s("true")), Some(true));
        assert_eq!(parse_wave_bool(&s("0")), Some(false));
        assert_eq!(parse_wave_bool(&s("false")), Some(false));
        assert_eq!(parse_wave_bool(&Value::Array(vec![s("1")])), Some(true));
        assert_eq!(parse_wave_bool(&Value::Array(vec![s("1"), s("0")])), None);
        assert_eq!(parse_wave_bool(&s("yes")), None);
    }
}
