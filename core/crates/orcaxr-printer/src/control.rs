//! `PrintJobControl.ts` and the action half of `PrinterStatusSummary.ts`:
//! which lifecycle commands the printer's reported state allows, what sending
//! one does or why it is refused, the sentence a failed send reports, the
//! guarded actions a compact surface offers, and the hold-to-confirm gesture.
//! Availability comes from the machine's reported state, never from what this
//! client last asked for.
use crate::status::is_active;
use orcaxr_contracts::project_intent_types as wire;

pub use wire::PrintJobCommand as Command;

/// Every command, in the order surfaces list them.
pub const COMMANDS: [Command; 5] = [
    Command::Pause,
    Command::Resume,
    Command::Cancel,
    Command::EmergencyStop,
    Command::FirmwareRestart,
];

fn units(text: &str) -> Vec<u16> {
    text.encode_utf16().collect()
}
fn optional(text: Option<Vec<u16>>) -> wire::OptionalText {
    match text {
        Some(text) => wire::OptionalText::Value(text),
        None => wire::OptionalText::Absent(wire::Empty {}),
    }
}
fn read(text: &wire::OptionalText) -> Option<&[u16]> {
    match text {
        wire::OptionalText::Value(text) => Some(text),
        wire::OptionalText::Absent(_) => None,
    }
}

/// The Moonraker endpoint each command posts to.
pub fn path(command: Command) -> &'static str {
    match command {
        Command::Pause => "/printer/print/pause",
        Command::Resume => "/printer/print/resume",
        Command::Cancel => "/printer/print/cancel",
        Command::EmergencyStop => "/printer/emergency_stop",
        Command::FirmwareRestart => "/printer/firmware_restart",
    }
}
pub fn label(command: Command) -> &'static str {
    match command {
        Command::Pause => "Pause print",
        Command::Resume => "Resume print",
        Command::Cancel => "Cancel print",
        Command::EmergencyStop => "Emergency stop",
        Command::FirmwareRestart => "Restart firmware",
    }
}
/// The browser's command name (`emergency-stop`, …).
fn name(command: Command) -> &'static str {
    match command {
        Command::Pause => "pause",
        Command::Resume => "resume",
        Command::Cancel => "cancel",
        Command::EmergencyStop => "emergency-stop",
        Command::FirmwareRestart => "firmware-restart",
    }
}
/// Moving a real machine in a way the operator cannot undo.
pub fn destructive(command: Command) -> bool {
    !matches!(command, Command::Pause | Command::Resume)
}
/// `isPrinterRecoveryCommand`: reachable without a successful status query.
pub fn recovery(command: Command) -> bool {
    matches!(command, Command::EmergencyStop | Command::FirmwareRestart)
}
/// `PRINTER_HOLD_MS`: long enough that a brush past a controller ray cannot
/// complete one, short enough not to fight someone watching a print fail.
pub fn hold_ms(command: Command) -> u64 {
    match command {
        Command::Pause | Command::Resume => 0,
        Command::Cancel | Command::FirmwareRestart => 800,
        Command::EmergencyStop => 1200,
    }
}
fn confirmation(command: Command) -> Option<&'static str> {
    match command {
        Command::Cancel => Some("Keep holding to stop this print. It cannot be resumed."),
        Command::EmergencyStop => {
            Some("Keep holding to halt the printer. Klipper then needs a firmware restart.")
        }
        Command::FirmwareRestart => Some("Keep holding to restart the firmware."),
        Command::Pause | Command::Resume => None,
    }
}
fn state_name(state: wire::PrintJobState) -> &'static str {
    match state {
        wire::PrintJobState::Standby => "standby",
        wire::PrintJobState::Printing => "printing",
        wire::PrintJobState::Paused => "paused",
        wire::PrintJobState::Complete => "complete",
        wire::PrintJobState::Cancelled => "cancelled",
        wire::PrintJobState::Error => "error",
        wire::PrintJobState::Unknown => "unknown",
    }
}

/// `printJobCommandAvailability`.
pub fn availability(
    observed: Option<&wire::PrintJobSnapshot>,
) -> Vec<wire::PrintJobCommandDescriptor> {
    let describe =
        |command: Command, allowed: bool, reason: Vec<u16>| wire::PrintJobCommandDescriptor {
            command,
            label: units(label(command)),
            destructive: destructive(command),
            allowed,
            reason: optional((!allowed).then_some(reason)),
        };
    let Some(snapshot) = observed.filter(|s| s.state != wire::PrintJobState::Unknown) else {
        let reason = units("The printer has not reported a job state yet.");
        // A machine whose state is unreadable is exactly when a hard stop
        // must still be offered.
        return COMMANDS
            .iter()
            .map(|&c| describe(c, recovery(c), reason.clone()))
            .collect();
    };
    let klippy = read(&snapshot.klippy_state);
    let ready = klippy.is_some_and(|k| *k == units("ready"));
    // A template literal spells an absent state `undefined`.
    let not_ready = [
        units("Klipper reports \""),
        klippy.map_or_else(|| units("undefined"), <[u16]>::to_vec),
        units("\"; it must be ready first."),
    ]
    .concat();
    let busy = units(&format!("The printer is {}.", state_name(snapshot.state)));
    let reason = if ready { busy } else { not_ready };
    let state = snapshot.state;
    vec![
        describe(
            Command::Pause,
            ready && state == wire::PrintJobState::Printing,
            reason.clone(),
        ),
        describe(
            Command::Resume,
            ready && state == wire::PrintJobState::Paused,
            reason.clone(),
        ),
        describe(Command::Cancel, ready && is_active(state), reason),
        describe(Command::EmergencyStop, true, Vec::new()),
        describe(Command::FirmwareRestart, true, Vec::new()),
    ]
}

/// What `executePrintJobCommand` sends for a command, or its refusal: the
/// reported state must allow it, and an expected file must still be the one
/// running (a stale panel never pauses a job started after it was drawn).
pub fn plan(request: &wire::PrintJobCommandCheckRequest) -> wire::PrintJobCommandPlan {
    let observed = match &request.observed {
        wire::OptionalPrintJobSnapshot::Value(snapshot) => Some(snapshot),
        wire::OptionalPrintJobSnapshot::Absent(_) => None,
    };
    let command = request.command;
    let descriptor = availability(observed)
        .into_iter()
        .find(|d| d.command == command)
        .expect("every command is described");
    if !descriptor.allowed {
        let reason = read(&descriptor.reason).map_or_else(
            || units("the printer state does not allow it."),
            <[u16]>::to_vec,
        );
        return refused(
            wire::PrintJobCommandErrorCode::NotAllowed,
            [units(label(command)), units(" is not available: "), reason].concat(),
        );
    }
    if let Some(expected) = read(&request.expected_filename) {
        let running = observed.and_then(|s| read(&s.filename));
        if running != Some(expected) {
            return refused(
                wire::PrintJobCommandErrorCode::JobChanged,
                [
                    units("The printer is running \""),
                    running.map_or_else(|| units("an unknown file"), <[u16]>::to_vec),
                    units("\", not \""),
                    expected.to_vec(),
                    units("\"; nothing was sent."),
                ]
                .concat(),
            );
        }
    }
    wire::PrintJobCommandPlan::Send(wire::PrintJobCommandSend {
        path: units(path(command)),
        // Every lifecycle command is a POST; Moonraker answers a GET with 405.
        method: units("POST"),
        operation: units(&format!("print_{}", name(command).replacen('-', "_", 1))),
    })
}
fn refused(code: wire::PrintJobCommandErrorCode, message: Vec<u16>) -> wire::PrintJobCommandPlan {
    wire::PrintJobCommandPlan::Refused(wire::PrintJobCommandRefusal { code, message })
}

/// Moonraker's own error code (`invalid_endpoint`, …) as the transport names it.
pub fn moonraker_code(code: wire::MoonrakerErrorCode) -> &'static str {
    use wire::MoonrakerErrorCode as C;
    match code {
        C::InvalidEndpoint => "invalid_endpoint",
        C::InvalidCredentials => "invalid_credentials",
        C::InvalidState => "invalid_state",
        C::InvalidRequest => "invalid_request",
        C::Cancelled => "cancelled",
        C::Timeout => "timeout",
        C::Network => "network",
        C::AuthRequired => "auth_required",
        C::Forbidden => "forbidden",
        C::HttpError => "http_error",
        C::InvalidResponse => "invalid_response",
        C::ProtocolError => "protocol_error",
        C::VersionUnsupported => "version_unsupported",
        C::WebsocketUnavailable => "websocket_unavailable",
        C::WebsocketFailed => "websocket_failed",
        C::HeartbeatTimeout => "heartbeat_timeout",
        C::ReconnectExhausted => "reconnect_exhausted",
    }
}

/// `MoonrakerTransportError`'s message for each code.
pub fn moonraker_message(code: wire::MoonrakerErrorCode) -> &'static str {
    use wire::MoonrakerErrorCode as C;
    match code {
        C::InvalidEndpoint => "The Moonraker endpoint is invalid or unsafe.",
        C::InvalidCredentials => "The Moonraker credentials are invalid.",
        C::InvalidState => "The Moonraker operation is not valid in the current connection state.",
        C::InvalidRequest => "The Moonraker operation was given an invalid argument.",
        C::Cancelled => "The Moonraker operation was cancelled.",
        C::Timeout => "The Moonraker operation timed out.",
        C::Network => "Moonraker could not be reached.",
        C::AuthRequired => "Moonraker requires authentication.",
        C::Forbidden => "Moonraker rejected the authenticated request.",
        C::HttpError => "Moonraker returned an HTTP error.",
        C::InvalidResponse => "Moonraker returned an invalid response.",
        C::ProtocolError => "Moonraker returned a protocol error.",
        C::VersionUnsupported => "The Moonraker API version is not supported.",
        C::WebsocketUnavailable => "WebSocket support is unavailable in this browser.",
        C::WebsocketFailed => "The Moonraker WebSocket connection failed.",
        C::HeartbeatTimeout => "The Moonraker WebSocket heartbeat timed out.",
        C::ReconnectExhausted => "Moonraker reconnection attempts were exhausted.",
    }
}

/// The sentence a send reports when the transport fails it, or when the
/// operator cancelled it in flight.
pub fn failure(request: &wire::PrintJobCommandFailureRequest) -> wire::PrintJobCommandRefusal {
    let label = label(request.command);
    if request.cancelled {
        return wire::PrintJobCommandRefusal {
            code: wire::PrintJobCommandErrorCode::Cancelled,
            message: units(&format!("{label} cancelled.")),
        };
    }
    let cause = match request.transport_code {
        wire::OptionalMoonrakerErrorCode::Value(code) => moonraker_code(code),
        wire::OptionalMoonrakerErrorCode::Absent(_) => "request failed",
    };
    wire::PrintJobCommandRefusal {
        code: wire::PrintJobCommandErrorCode::RequestFailed,
        message: units(&format!("{label} failed ({cause}).")),
    }
}

/// `guardedPrinterActions`: what the printer permits, as a compact surface may
/// offer it. A stale reading holds back ordinary commands; recovery commands
/// never depend on a successful status query.
pub fn guarded(request: &wire::GuardedPrinterActionsRequest) -> Vec<wire::GuardedPrinterAction> {
    let stale_reason = read(&request.stale_reason).map_or_else(
        || units("The printer cannot confirm its state right now, so commands are held back."),
        <[u16]>::to_vec,
    );
    request
        .descriptors
        .iter()
        .map(|d| {
            let held_back = request.stale && !recovery(d.command);
            let reason = if held_back {
                Some(stale_reason.clone())
            } else {
                // An empty reason is no reason.
                read(&d.reason)
                    .filter(|r| !r.is_empty())
                    .map(<[u16]>::to_vec)
            };
            wire::GuardedPrinterAction {
                command: d.command,
                label: d.label.clone(),
                enabled: d.allowed && (!request.stale || recovery(d.command)),
                reason: optional(reason),
                hold_ms: hold_ms(d.command),
                confirmation: optional(confirmation(d.command).map(units)),
                destructive: d.destructive,
            }
        })
        .collect()
}

/// `HoldToConfirm`: a press, then a release at least the action's hold later,
/// fires it; an early release fires nothing; a zero hold fires on release.
/// Each call takes the host's clock once (the browser's reads it as needed).
#[derive(Debug, Clone, Default)]
pub struct HoldToConfirm {
    holding: Option<(Command, f64, u64)>,
}
impl HoldToConfirm {
    pub fn new() -> Self {
        Self::default()
    }
    /// Begin a hold on an enabled action; a disabled one changes nothing.
    pub fn press(
        &mut self,
        action: &wire::GuardedPrinterAction,
        now: f64,
    ) -> wire::HoldToConfirmState {
        if action.enabled {
            self.holding = Some((action.command, now, action.hold_ms));
        }
        self.poll(now)
    }
    /// The hold so far, for a ring or a bar.
    pub fn poll(&self, now: f64) -> wire::HoldToConfirmState {
        match self.holding {
            Some((command, started, required)) => wire::HoldToConfirmState {
                phase: wire::HoldToConfirmPhase::Holding,
                progress: if required == 0 {
                    1.0
                } else {
                    ((now - started) / required as f64).clamp(0.0, 1.0)
                },
                command: wire::OptionalPrintJobCommand::Value(command),
            },
            None => idle(),
        }
    }
    /// End the gesture: the command to run, or none when held too briefly.
    pub fn release(&mut self, now: f64) -> wire::HoldToConfirmRelease {
        let Some((command, started, required)) = self.holding.take() else {
            return wire::HoldToConfirmRelease {
                command: wire::OptionalPrintJobCommand::Absent(wire::Empty {}),
                state: idle(),
            };
        };
        if now - started >= required as f64 {
            wire::HoldToConfirmRelease {
                command: wire::OptionalPrintJobCommand::Value(command),
                state: wire::HoldToConfirmState {
                    phase: wire::HoldToConfirmPhase::Fired,
                    progress: 1.0,
                    command: wire::OptionalPrintJobCommand::Absent(wire::Empty {}),
                },
            }
        } else {
            wire::HoldToConfirmRelease {
                command: wire::OptionalPrintJobCommand::Absent(wire::Empty {}),
                state: idle(),
            }
        }
    }
    /// Abandon the gesture: a pointer that left the control, a lost ray.
    pub fn cancel(&mut self) -> wire::HoldToConfirmState {
        self.holding = None;
        idle()
    }
}
fn idle() -> wire::HoldToConfirmState {
    wire::HoldToConfirmState {
        phase: wire::HoldToConfirmPhase::Idle,
        progress: 0.0,
        command: wire::OptionalPrintJobCommand::Absent(wire::Empty {}),
    }
}

fn is_safe_exclude_object_name(name: &[u16]) -> bool {
    if name.is_empty() || name.len() > 256 {
        return false;
    }
    for &u in name {
        // Strict printable ASCII subset with no whitespace, quotes, Jinja braces/percent,
        // comment semicolons/hashes, or backslash/control characters.
        if u <= 0x20 || u >= 0x7f {
            return false;
        }
        let b = u as u8;
        if matches!(b, b'"' | b'\'' | b';' | b'\\' | b'{' | b'}' | b'%' | b'#') {
            return false;
        }
    }
    true
}

/// Validates and plans a guarded Klipper `EXCLUDE_OBJECT NAME=...` command.
/// Enforces active print state, `[exclude_object]` availability, matching job
/// filename, strict name sanitization (preventing newline/Jinja/quote injection),
/// and strict membership in the active non-excluded object list.
pub fn plan_exclude_object(
    request: &wire::ExcludeObjectCommandRequest,
) -> wire::ExcludeObjectCommandPlan {
    let refuse = |code: wire::PrintJobCommandErrorCode, msg: &str| {
        wire::ExcludeObjectCommandPlan::Refused(wire::PrintJobCommandRefusal {
            code,
            message: units(msg),
        })
    };
    if matches!(request.busy, wire::OptionalFlag::Value(true)) {
        return refuse(
            wire::PrintJobCommandErrorCode::Busy,
            "An exclude-object command is already pending; wait for it to finish.",
        );
    }
    if !request.active {
        return refuse(
            wire::PrintJobCommandErrorCode::NotAllowed,
            "Cannot exclude an object when no print job is active.",
        );
    }
    if !request.observed_state.available {
        let msg = match &request.observed_state.hint {
            wire::OptionalText::Value(hint) if !hint.is_empty() => {
                return wire::ExcludeObjectCommandPlan::Refused(wire::PrintJobCommandRefusal {
                    code: wire::PrintJobCommandErrorCode::NotAllowed,
                    message: hint.clone(),
                });
            }
            _ => "Klipper [exclude_object] is not enabled on this printer.",
        };
        return refuse(wire::PrintJobCommandErrorCode::NotAllowed, msg);
    }
    let Some(expected_file) = read(&request.job_filename).filter(|f| !f.is_empty()) else {
        return refuse(
            wire::PrintJobCommandErrorCode::IdentityUnavailable,
            "Active job filename is unknown; cannot safely exclude an object.",
        );
    };
    let observed_file = read(&request.observed_filename);
    if observed_file != Some(expected_file) {
        return refuse(
            wire::PrintJobCommandErrorCode::JobChanged,
            "Active print job changed before object exclusion was confirmed.",
        );
    }
    if !is_safe_exclude_object_name(&request.object_name) {
        return refuse(
            wire::PrintJobCommandErrorCode::NotAllowed,
            "Object name contains unsafe or unsupported characters for EXCLUDE_OBJECT.",
        );
    }
    let Some(item) = request
        .observed_state
        .objects
        .iter()
        .find(|obj| obj.name == request.object_name)
    else {
        return refuse(
            wire::PrintJobCommandErrorCode::NotAllowed,
            "Object is not present in the active print job's exclude_object list.",
        );
    };
    if item.excluded {
        return refuse(
            wire::PrintJobCommandErrorCode::NotAllowed,
            "Object is already excluded from this print.",
        );
    }
    let remaining_active = request
        .observed_state
        .objects
        .iter()
        .filter(|obj| !obj.excluded)
        .count();
    if remaining_active <= 1 {
        return refuse(
            wire::PrintJobCommandErrorCode::NotAllowed,
            "Cannot exclude the last remaining object. Cancel the print instead.",
        );
    }
    let name_ascii = String::from_utf16_lossy(&request.object_name);
    let gcode = format!("EXCLUDE_OBJECT NAME={name_ascii}");
    let encoded_str = orcaxr_project::js_math::convert::encode_uri_component(&units(&gcode))
        .unwrap_or_else(|_| gcode.clone());
    let path = format!("/printer/gcode/script?script={encoded_str}");
    wire::ExcludeObjectCommandPlan::Send(wire::ExcludeObjectCommandSend {
        path: units(&path),
        method: units("POST"),
        operation: units("excludeObject"),
        gcode: units(&gcode),
        object_name: request.object_name.clone(),
        printer_epoch: request.printer_epoch,
        job_filename: expected_file.to_vec(),
    })
}

/// Planned wire dispatch for one non-blocking live machine control adjustment.
#[derive(Debug, Clone)]
pub enum LiveControlAction {
    Rpc {
        request: wire::MoonrakerRpcRequest,
        fallback_gcode: wire::PrinterSend,
    },
    Gcode(wire::PrinterSend),
}

fn gcode_send(script: &str, operation: &str) -> wire::PrinterSend {
    let encoded = orcaxr_project::js_math::convert::encode_uri_component(&units(script))
        .unwrap_or_else(|_| script.to_owned());
    wire::PrinterSend {
        path: units(&format!("/printer/gcode/script?script={encoded}")),
        method: units("POST"),
        operation: units(operation),
        timeout_ms: wire::OptionalFinite::Absent(wire::Empty {}),
        json_body: wire::OptionalPrinterJsonText::Absent(wire::Empty {}),
    }
}

/// Validate bounds and plan a non-blocking live machine control adjustment
/// (U1 WebSocket RPC with immediate Klipper G-code fallback, or direct Klipper
/// G-code for LED / Pause After Layer / non-U1 printers).
pub fn plan_live_control(
    command: &wire::LiveMachineControlCommand,
    capabilities: Option<&wire::PrinterCapabilities>,
    snapshot: Option<&wire::PrintJobSnapshot>,
    use_u1_rpc: bool,
) -> Result<LiveControlAction, wire::PrintJobCommandRefusal> {
    let refuse = |code: wire::PrintJobCommandErrorCode, msg: &str| {
        Err(wire::PrintJobCommandRefusal {
            code,
            message: units(msg),
        })
    };
    let ready = snapshot
        .and_then(|s| read(&s.klippy_state))
        .is_some_and(|k| k == units("ready"));
    if !ready {
        return refuse(
            wire::PrintJobCommandErrorCode::NotAllowed,
            "Klipper must be ready before applying live machine controls.",
        );
    }
    match command {
        wire::LiveMachineControlCommand::SetSpeedPercent(pct) => {
            if !pct.is_finite() || !(10.0..=300.0).contains(pct) {
                return refuse(
                    wire::PrintJobCommandErrorCode::NotAllowed,
                    "Print speed must be between 10% and 300%.",
                );
            }
            let value = pct.round() as u64;
            let fallback = gcode_send(&format!("M220 S{value}"), "live_speed");
            if use_u1_rpc {
                Ok(LiveControlAction::Rpc {
                    request: wire::MoonrakerRpcRequest {
                        method: units("printer.control.print_speed"),
                        params_json: units(&format!("{{\"percentage\":{value}}}")),
                        timeout_ms: wire::OptionalFinite::Absent(wire::Empty {}),
                    },
                    fallback_gcode: fallback,
                })
            } else {
                Ok(LiveControlAction::Gcode(fallback))
            }
        }
        wire::LiveMachineControlCommand::SetFanPercent(pct) => {
            if !pct.is_finite() || !(0.0..=100.0).contains(pct) {
                return refuse(
                    wire::PrintJobCommandErrorCode::NotAllowed,
                    "Part fan speed must be between 0% and 100%.",
                );
            }
            let value = pct.round() as u64;
            let pwm = ((value as f64 / 100.0) * 255.0).round() as u64;
            let fallback = gcode_send(&format!("M106 S{pwm}"), "live_fan");
            if use_u1_rpc {
                Ok(LiveControlAction::Rpc {
                    request: wire::MoonrakerRpcRequest {
                        method: units("printer.control.main_fan"),
                        params_json: units(&format!("{{\"speed\":{value}}}")),
                        timeout_ms: wire::OptionalFinite::Absent(wire::Empty {}),
                    },
                    fallback_gcode: fallback,
                })
            } else {
                Ok(LiveControlAction::Gcode(fallback))
            }
        }
        wire::LiveMachineControlCommand::SetHeadTemp(setpoint) => {
            let max_heads = capabilities.map_or(1, |c| c.head_count.max(1));
            if setpoint.head_index >= max_heads || setpoint.head_index > 15 {
                return refuse(
                    wire::PrintJobCommandErrorCode::NotAllowed,
                    "Selected toolhead is not present on this printer.",
                );
            }
            let temp = setpoint.target_c;
            let temp_valid = temp.is_finite() && (temp == 0.0 || (30.0..=300.0).contains(&temp));
            if !temp_valid {
                return refuse(
                    wire::PrintJobCommandErrorCode::NotAllowed,
                    "Toolhead temperature must be 0 °C (off) or between 30 °C and 300 °C.",
                );
            }
            let rounded = temp.round() as u64;
            let heater = if setpoint.head_index == 0 {
                "extruder".to_owned()
            } else {
                format!("extruder{}", setpoint.head_index)
            };
            let fallback = gcode_send(
                &format!("SET_HEATER_TEMPERATURE HEATER={heater} TARGET={rounded}"),
                "live_head_temp",
            );
            if use_u1_rpc {
                Ok(LiveControlAction::Rpc {
                    request: wire::MoonrakerRpcRequest {
                        method: units("printer.control.extruder_temp"),
                        params_json: units(&format!(
                            "{{\"temp\":{rounded},\"index\":{},\"map\":0}}",
                            setpoint.head_index
                        )),
                        timeout_ms: wire::OptionalFinite::Absent(wire::Empty {}),
                    },
                    fallback_gcode: fallback,
                })
            } else {
                Ok(LiveControlAction::Gcode(fallback))
            }
        }
        wire::LiveMachineControlCommand::SetBedTemp(temp) => {
            let valid = temp.is_finite() && (*temp == 0.0 || (30.0..=100.0).contains(temp));
            if !valid {
                return refuse(
                    wire::PrintJobCommandErrorCode::NotAllowed,
                    "Bed temperature must be 0 °C (off) or between 30 °C and 100 °C.",
                );
            }
            let rounded = temp.round() as u64;
            let fallback = gcode_send(
                &format!("SET_HEATER_TEMPERATURE HEATER=heater_bed TARGET={rounded}"),
                "live_bed_temp",
            );
            if use_u1_rpc {
                Ok(LiveControlAction::Rpc {
                    request: wire::MoonrakerRpcRequest {
                        method: units("printer.control.bed_temp"),
                        params_json: units(&format!("{{\"temp\":{rounded}}}")),
                        timeout_ms: wire::OptionalFinite::Absent(wire::Empty {}),
                    },
                    fallback_gcode: fallback,
                })
            } else {
                Ok(LiveControlAction::Gcode(fallback))
            }
        }
        wire::LiveMachineControlCommand::SetCavityLight(on) => {
            let led_object = capabilities
                .and_then(|c| read(&c.cavity_led_object))
                .filter(|v| !v.is_empty());
            let Some(led_object) = led_object else {
                return refuse(
                    wire::PrintJobCommandErrorCode::NotAllowed,
                    "This printer does not advertise a controllable chamber LED.",
                );
            };
            let led_full = String::from_utf16_lossy(led_object);
            let led_name = led_full
                .strip_prefix("led ")
                .or_else(|| led_full.strip_prefix("LED "))
                .unwrap_or(&led_full);
            let led_units = units(led_name);
            if !crate::moonraker::is_safe_macro_param_value(&led_units) {
                return refuse(
                    wire::PrintJobCommandErrorCode::NotAllowed,
                    "Chamber LED name is not a safe Klipper macro parameter.",
                );
            }
            let level = if *on { 1 } else { 0 };
            Ok(LiveControlAction::Gcode(gcode_send(
                &format!("SET_LED LED={led_name} WHITE={level}"),
                "live_cavity_led",
            )))
        }
        wire::LiveMachineControlCommand::SetPauseAfterLayer(target) => {
            if !capabilities.is_some_and(|c| c.has_pause_at_layer) {
                return refuse(
                    wire::PrintJobCommandErrorCode::NotAllowed,
                    "This printer does not advertise SET_PAUSE_AT_LAYER.",
                );
            }
            match target {
                wire::OptionalCounter::Absent(_) => Ok(LiveControlAction::Gcode(gcode_send(
                    "SET_PAUSE_AT_LAYER ENABLE=0",
                    "live_pause_after_layer",
                ))),
                wire::OptionalCounter::Value(after_layer) => {
                    if *after_layer < 1 || *after_layer > 999_999 {
                        return refuse(
                            wire::PrintJobCommandErrorCode::NotAllowed,
                            "Target layer must be between 1 and 999999.",
                        );
                    }
                    let Some(snap) = snapshot.filter(|s| is_active(s.state)) else {
                        return refuse(
                            wire::PrintJobCommandErrorCode::NotAllowed,
                            "Pause after layer requires an active print.",
                        );
                    };
                    let current = match snap.current_layer {
                        wire::OptionalFinite::Value(c) if c.is_finite() && c >= 0.0 => c as u64,
                        _ => {
                            return refuse(
                                wire::PrintJobCommandErrorCode::NotAllowed,
                                "Current layer is not yet reported by the printer.",
                            );
                        }
                    };
                    if *after_layer <= current {
                        return refuse(
                            wire::PrintJobCommandErrorCode::NotAllowed,
                            "Choose a future layer strictly greater than the current layer.",
                        );
                    }
                    if let wire::OptionalFinite::Value(total) = snap.total_layers
                        && total.is_finite()
                        && total > 0.0
                        && *after_layer >= total as u64
                    {
                        return refuse(
                            wire::PrintJobCommandErrorCode::NotAllowed,
                            "Choose a layer before the final layer of the print.",
                        );
                    }
                    let klipper_layer = after_layer + 1;
                    Ok(LiveControlAction::Gcode(gcode_send(
                        &format!("SET_PAUSE_AT_LAYER ENABLE=1 LAYER={klipper_layer}"),
                        "live_pause_after_layer",
                    )))
                }
            }
        }
    }
}
