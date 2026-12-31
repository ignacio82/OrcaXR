//! Persisted print monitoring alert evaluator (Wave 3, Section 4.2).
//!
//! Pure, clockless state-transition evaluation shared by Android's
//! `PrintMonitorService` / `PrintMonitorWatchdogJobService`, Android XR's
//! in-session monitor, and Web/WebXR in-tab alerts. Persisting
//! `MonitorAlertCheckpoint` across disconnects and OS process kills prevents
//! duplicate alert storms on reconnect while still catching faults, filament
//! runouts, or print completions that occurred while disconnected.

use crate::moonraker::redact_text;
use orcaxr_contracts::project_intent_types as wire;

const MAX_FIRED_KEYS: usize = 32;
const MAX_MESSAGE_UNITS: usize = 512;

fn units(text: &str) -> Vec<u16> {
    text.encode_utf16().collect()
}

fn push_fired_key(keys: &mut Vec<Vec<u16>>, key: Vec<u16>) {
    if keys.contains(&key) {
        return;
    }
    if keys.len() >= MAX_FIRED_KEYS {
        keys.remove(0);
    }
    keys.push(key);
}

fn has_critical_alert_for_epoch(keys: &[Vec<u16>], epoch: u64) -> bool {
    let err_key = units(&format!("e{epoch}:error"));
    let runout_prefix = units(&format!("e{epoch}:out_of_filament:"));
    keys.iter()
        .any(|k| k == &err_key || k.starts_with(&runout_prefix))
}

fn resolve_physical_head(slot: u64, active_tool_map: &[wire::ToolHeadMappingEntry]) -> Option<u64> {
    let phys = active_tool_map
        .iter()
        .rev()
        .find(|entry| entry.logical_slot == slot)
        .map_or(slot, |entry| entry.physical_head);
    (phys <= 15).then_some(phys)
}

fn find_runout_head(
    snapshot: &wire::PrintJobSnapshot,
    used_slots: &[u64],
    active_tool_map: &[wire::ToolHeadMappingEntry],
) -> Option<u64> {
    let wire::OptionalToolHeadStatusList::Value(heads) = &snapshot.heads else {
        return None;
    };
    let effective_map: &[wire::ToolHeadMappingEntry] = if !active_tool_map.is_empty() {
        active_tool_map
    } else if let wire::OptionalToolHeadMappingList::Value(snap_map) = &snapshot.active_tool_map {
        snap_map
    } else {
        &[]
    };

    // Check used logical slots in deterministic order.
    let mut checked_phys = Vec::new();
    for &slot in used_slots {
        let Some(phys) = resolve_physical_head(slot, effective_map) else {
            continue;
        };
        if checked_phys.contains(&phys) {
            continue;
        }
        checked_phys.push(phys);
        if let Some(head) = heads.iter().find(|h| h.head_index == phys)
            && matches!(head.has_filament, wire::OptionalFlag::Value(false))
        {
            return Some(phys);
        }
    }
    None
}

fn redacted_optional(msg: &wire::OptionalText) -> wire::OptionalText {
    match msg {
        wire::OptionalText::Absent(_) => wire::OptionalText::Absent(wire::Empty {}),
        wire::OptionalText::Value(raw) => {
            if raw.is_empty() {
                return wire::OptionalText::Absent(wire::Empty {});
            }
            let mut clean = redact_text(raw, &[]);
            if clean.len() > MAX_MESSAGE_UNITS {
                clean.truncate(MAX_MESSAGE_UNITS);
            }
            if clean.is_empty() {
                wire::OptionalText::Absent(wire::Empty {})
            } else {
                wire::OptionalText::Value(clean)
            }
        }
    }
}

fn runout_message(filename: &[u16], physical_head: u64) -> wire::OptionalText {
    let head_num = physical_head + 1;
    let text = if filename.is_empty() {
        format!("Out of filament (Head {head_num})")
    } else {
        let clean_name = String::from_utf16_lossy(&redact_text(filename, &[]));
        format!("Out of filament — {clean_name} (Head {head_num})")
    };
    let mut out = units(&text);
    if out.len() > MAX_MESSAGE_UNITS {
        out.truncate(MAX_MESSAGE_UNITS);
    }
    wire::OptionalText::Value(out)
}

/// Evaluate the persisted alert checkpoint against a fresh `PrintJobSnapshot`.
///
/// Enforces:
/// 1. `transitionEpoch` increment + `clearAlert = true` whenever the job enters
///    `Printing` from a non-`Printing` state (clearing stale alerts on resume or
///    new job start).
/// 2. Critical-over-status priority (`Error` > `OutOfFilament` > `Finished` > `Paused`),
///    suppressing lower-priority `Paused` status alerts when a critical alert has
///    already fired in the current `transitionEpoch`.
/// 3. Exact deduplication via `firedAlertKeys` (`<= 32`) so reconnects and
///    watchdog wakeups never repeat an already-posted alert.
/// 4. `usedSlots`-only filament runout checking mapped through `activeToolMap`,
///    preventing false alerts from empty unused heads.
pub fn evaluate_alert(request: &wire::PrintAlertEvaluateRequest) -> wire::PrintAlertEvaluateReply {
    let current = &request.current;
    let mut next = request.checkpoint.clone();
    let mut clear_alert = false;

    // Preserve previous state when the fresh snapshot is Unknown (disconnected/transient).
    if current.state == wire::PrintJobState::Unknown {
        return wire::PrintAlertEvaluateReply {
            next_checkpoint: next,
            emit_alert: wire::OptionalPrintAlertEvent::Absent(wire::Empty {}),
            clear_alert: false,
        };
    }

    // Track current filename (adopting it if empty, or resetting fired keys on a brand-new job).
    let current_filename: Vec<u16> = match &current.filename {
        wire::OptionalText::Value(name) if !name.is_empty() => name.clone(),
        _ => Vec::new(),
    };
    let filename_changed = !current_filename.is_empty()
        && !next.job_id_or_filename.is_empty()
        && current_filename != next.job_id_or_filename;
    if !current_filename.is_empty() && (next.job_id_or_filename.is_empty() || filename_changed) {
        next.job_id_or_filename = current_filename.clone();
        if filename_changed {
            next.fired_alert_keys.clear();
            next.transition_epoch = next.transition_epoch.saturating_add(1);
            clear_alert = true;
        }
    }

    // Every transition into Printing from a non-Printing state increments transitionEpoch
    // and clears any active alert notification.
    if current.state == wire::PrintJobState::Printing
        && next.last_known_state != wire::PrintJobState::Printing
    {
        if !filename_changed {
            next.transition_epoch = next.transition_epoch.saturating_add(1);
        }
        clear_alert = true;
    }

    let epoch = next.transition_epoch;
    let filename_for_msg = if !current_filename.is_empty() {
        current_filename.as_slice()
    } else {
        next.job_id_or_filename.as_slice()
    };

    // Determine highest-priority candidate alert.
    let candidate: Option<wire::PrintAlertEvent> = match current.state {
        wire::PrintJobState::Error => Some(wire::PrintAlertEvent {
            kind: wire::PrintAlertKind::Error,
            physical_head: wire::OptionalCounter::Absent(wire::Empty {}),
            dedup_key: units(&format!("e{epoch}:error")),
            message: redacted_optional(&current.message),
        }),
        wire::PrintJobState::Printing | wire::PrintJobState::Paused => {
            if let Some(phys) =
                find_runout_head(current, &request.used_slots, &request.active_tool_map)
            {
                Some(wire::PrintAlertEvent {
                    kind: wire::PrintAlertKind::OutOfFilament,
                    physical_head: wire::OptionalCounter::Value(phys),
                    dedup_key: units(&format!("e{epoch}:out_of_filament:h{phys}")),
                    message: runout_message(filename_for_msg, phys),
                })
            } else if current.state == wire::PrintJobState::Paused
                && !has_critical_alert_for_epoch(&next.fired_alert_keys, epoch)
            {
                Some(wire::PrintAlertEvent {
                    kind: wire::PrintAlertKind::Paused,
                    physical_head: wire::OptionalCounter::Absent(wire::Empty {}),
                    dedup_key: units(&format!("e{epoch}:paused")),
                    message: redacted_optional(&current.message),
                })
            } else {
                None
            }
        }
        wire::PrintJobState::Complete => Some(wire::PrintAlertEvent {
            kind: wire::PrintAlertKind::Finished,
            physical_head: wire::OptionalCounter::Absent(wire::Empty {}),
            dedup_key: units(&format!("e{epoch}:finished")),
            message: redacted_optional(&current.message),
        }),
        wire::PrintJobState::Standby
        | wire::PrintJobState::Cancelled
        | wire::PrintJobState::Unknown => None,
    };

    next.last_known_state = current.state;

    let emit_alert = if let Some(event) = candidate {
        if next.fired_alert_keys.contains(&event.dedup_key) {
            wire::OptionalPrintAlertEvent::Absent(wire::Empty {})
        } else {
            push_fired_key(&mut next.fired_alert_keys, event.dedup_key.clone());
            // Emitting a new alert supersedes clear_alert.
            clear_alert = false;
            wire::OptionalPrintAlertEvent::Value(event)
        }
    } else {
        wire::OptionalPrintAlertEvent::Absent(wire::Empty {})
    };

    wire::PrintAlertEvaluateReply {
        next_checkpoint: next,
        emit_alert,
        clear_alert,
    }
}
