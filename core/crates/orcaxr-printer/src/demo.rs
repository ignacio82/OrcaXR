//! Pure, I/O-free procedural offline Snapmaker U1 simulator (`DemoPrinter`).
//!
//! Emits schema-compatible Moonraker HTTP replies, WebSocket JSON-RPC replies
//! and `notify_status_update` frames, `~1.5 KiB` of procedural 4-head 3-piece
//! PLA G-code with `EXCLUDE_OBJECT_DEFINE`/`START`/`END`, and a valid baseline
//! JPEG frame via [`DemoPrinter::camera_jpeg`] without touching OS sockets,
//! credentials, or disk caches.
use orcaxr_contracts::canonical::{Value, parse};
use orcaxr_project::js_math::convert::json_stringify;

const DEMO_FILENAME: &str = "demo_u1_4head_3piece.gcode";
const DEMO_JOB_ID: &str = "demo-u1-job-0001";
const HEAD_COLORS: [&str; 4] = ["FF6B35FF", "3B9EFFFF", "22C55EFF", "EC4899FF"];
const HEAD_TYPES: [&str; 4] = ["PLA", "PLA", "PLA", "PLA"];

#[derive(Debug, Clone)]
struct DemoWaypoint {
    byte_offset: u64,
    xyz: [f64; 3],
    tool: usize,
    layer: u32,
    object_name: &'static str,
    filament_mm: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum DemoState {
    Printing,
    Paused,
    Cancelled,
    Error,
}

impl DemoState {
    fn as_str(self) -> &'static str {
        match self {
            Self::Printing => "printing",
            Self::Paused => "paused",
            Self::Cancelled => "cancelled",
            Self::Error => "error",
        }
    }
}

/// Pure procedural Snapmaker U1 simulator for offline Demo Mode (`demo://u1`).
pub struct DemoPrinter {
    gcode: Vec<u8>,
    waypoints: Vec<DemoWaypoint>,
    cursor_idx: usize,
    state: DemoState,
    speed_factor: f64,
    fan_speed: f64,
    cavity_led_on: bool,
    pause_after_layer: Option<u32>,
    head_targets: [f64; 4],
    head_temps: [f64; 4],
    bed_target: f64,
    bed_temp: f64,
    switch_counts: [u64; 4],
    filament_exist: [bool; 4],
    excluded_objects: Vec<String>,
    tool_map: [u32; 4],
    last_tick_ms: Option<f64>,
    print_duration_s: f64,
    eventtime: f64,
    camera_monitor_active: bool,
    subscribed: bool,
}

impl Default for DemoPrinter {
    fn default() -> Self {
        Self::new()
    }
}

impl DemoPrinter {
    pub fn new() -> Self {
        let (gcode, waypoints) = build_procedural_gcode();
        Self {
            gcode,
            waypoints,
            cursor_idx: 2,
            state: DemoState::Printing,
            speed_factor: 1.0,
            fan_speed: 0.65,
            cavity_led_on: true,
            pause_after_layer: None,
            head_targets: [215.0, 210.0, 210.0, 205.0],
            head_temps: [215.0, 195.0, 185.0, 180.0],
            bed_target: 60.0,
            bed_temp: 60.0,
            switch_counts: [4, 3, 2, 2],
            filament_exist: [true, true, true, true],
            excluded_objects: Vec::new(),
            tool_map: [0, 1, 2, 3],
            last_tick_ms: None,
            print_duration_s: 42.0,
            eventtime: 1000.0,
            camera_monitor_active: false,
            subscribed: false,
        }
    }

    pub fn gcode_bytes(&self) -> Vec<u8> {
        self.gcode.clone()
    }

    /// Generates a deterministic, valid baseline JFIF JPEG frame (`32x24`) over
    /// dedicated binary FFI so no raw bytes cross UTF-8 JSON.
    pub fn camera_jpeg(&self) -> Vec<u8> {
        let luma = if self.cavity_led_on { 152u8 } else { 58u8 };
        let accent = match self.current_waypoint().tool {
            0 => (168u8, 96u8, 178u8),
            1 => (144u8, 176u8, 92u8),
            2 => (152u8, 98u8, 102u8),
            _ => (150u8, 146u8, 172u8),
        };
        encode_demo_jpeg_32x24(luma, accent)
    }

    /// Handles a simulated Moonraker HTTP request and returns UTF-8 JSON
    /// `{"status":u16,"headers":{...},"body":"..."}`.
    pub fn http(&mut self, method: &str, path: &str, body: &str) -> String {
        let clean_path = path.split('?').next().unwrap_or(path);
        let upper = method.to_ascii_uppercase();
        let (status, content_type, resp_body) = match (upper.as_str(), clean_path) {
            ("GET", "/server/info") => (
                200u16,
                "application/json",
                r#"{"result":{"klippy_connected":true,"klippy_state":"ready","components":["klippy_connection","application","websockets","internal_transport","dbus_manager","database","file_manager","klippy_apis","machine","shell_command","data_store","proc_stats","job_state","job_queue","history","http_client","announcements","webcam","extensions","octoprint_compat","update_manager","snapmaker"],"failed_components":[],"registered_directories":["config","logs","gcodes","config_examples","docs"],"warnings":[],"websocket_count":1,"moonraker_version":"v1.6.0-demo","missing_klippy_requirements":[],"api_version":[1,5,0],"api_version_string":"1.5.0"}}"#.to_string(),
            ),
            ("GET", "/printer/info") => (
                200,
                "application/json",
                r#"{"result":{"state":"ready","state_message":"Printer is ready (Demo U1)","hostname":"snapmaker-u1-demo","software_version":"1.6.0.267-demo","cpu_info":"Simulated ARM64"}}"#.to_string(),
            ),
            ("GET", "/printer/objects/list") => (
                200,
                "application/json",
                format!(r#"{{"result":{{"objects":{}}}}}"#, self.objects_list_json()),
            ),
            ("GET", "/printer/objects/query") | ("POST", "/printer/objects/query") => (
                200,
                "application/json",
                format!(
                    r#"{{"result":{{"eventtime":{:.3},"status":{}}}}}"#,
                    self.eventtime,
                    self.status_object_json()
                ),
            ),
            ("GET", "/printer/gcode/help") => (
                200,
                "application/json",
                r#"{"result":{"SDCARD_PRINT_FILE_WITH_PARAMETERS":"Start print with head map","SET_PRINT_STATS_INFO":"Set print stats and pause_at_layer","EXCLUDE_OBJECT":"Exclude object during print","SET_LED":"Set LED color/brightness","PAUSE":"Pause current print","RESUME":"Resume current print","CANCEL_PRINT":"Cancel current print"}}"#.to_string(),
            ),
            ("GET", "/server/webcams/list") => (
                200,
                "application/json",
                r#"{"result":{"webcams":[]}}"#.to_string(),
            ),
            ("GET", "/server/files/list") => (
                200,
                "application/json",
                format!(
                    r#"{{"result":[{{"path":{},"modified":1735689600.0,"size":{},"permissions":"rw"}}]}}"#,
                    json_str(DEMO_FILENAME),
                    self.gcode.len()
                ),
            ),
            ("GET", "/server/files/directory") => (
                200,
                "application/json",
                format!(
                    r#"{{"result":{{"dirs":[],"files":[{{"modified":1735689600.0,"size":{},"permissions":"rw","path":{}}}],"disk_usage":{{"total":1073741824,"used":65536,"free":1073676288}},"root_info":{{"name":"gcodes","permissions":"rw"}}}}}}"#,
                    self.gcode.len(),
                    json_str(DEMO_FILENAME)
                ),
            ),
            ("GET", "/server/files/metadata") => (
                200,
                "application/json",
                self.file_metadata_json(),
            ),
            ("GET", p) if p.starts_with("/server/files/gcodes/") => (
                200,
                "text/plain",
                String::from_utf8_lossy(&self.gcode).into_owned(),
            ),
            ("HEAD", "/server/files/camera/monitor.jpg") => (
                200,
                "image/jpeg",
                String::new(),
            ),
            ("GET", "/server/history/list") => (
                200,
                "application/json",
                format!(
                    r#"{{"result":{{"count":1,"jobs":[{{"job_id":{},"exists":true,"end_time":1735689000.0,"filament_used":520.0,"filename":{},"metadata":{{"layer_count":8,"filament_weight_total":1.56,"filament_total":520.0}},"print_duration":310.0,"status":"completed","start_time":1735688690.0,"total_duration":320.0}}]}}}}"#,
                    json_str(DEMO_JOB_ID),
                    json_str(DEMO_FILENAME)
                ),
            ),
            ("GET", "/server/history/totals") => (
                200,
                "application/json",
                r#"{"result":{"job_totals":{"total_jobs":1,"total_time":320.0,"total_print_time":310.0,"total_filament_used":520.0,"longest_job":320.0,"longest_print":310.0}}}"#.to_string(),
            ),
            ("POST", "/printer/gcode/script") => {
                let script = extract_json_string(body, "script")
                    .or_else(|| extract_query_param(path, "script"))
                    .unwrap_or_default();
                self.apply_gcode_script(&script);
                (200, "application/json", r#"{"result":"ok"}"#.to_string())
            }
            ("POST", "/printer/print/pause") => {
                if self.state == DemoState::Printing {
                    self.state = DemoState::Paused;
                }
                (200, "application/json", r#"{"result":"ok"}"#.to_string())
            }
            ("POST", "/printer/print/resume") => {
                if self.state == DemoState::Paused {
                    self.state = DemoState::Printing;
                }
                (200, "application/json", r#"{"result":"ok"}"#.to_string())
            }
            ("POST", "/printer/print/cancel") => {
                self.state = DemoState::Cancelled;
                (200, "application/json", r#"{"result":"ok"}"#.to_string())
            }
            ("POST", "/printer/emergency_stop") => {
                self.state = DemoState::Error;
                self.head_targets = [0.0; 4];
                self.bed_target = 0.0;
                (200, "application/json", r#"{"result":"ok"}"#.to_string())
            }
            ("POST", "/printer/firmware_restart") => {
                self.state = DemoState::Printing;
                self.cursor_idx = 0;
                self.excluded_objects.clear();
                self.head_targets = [215.0, 210.0, 210.0, 205.0];
                self.bed_target = 60.0;
                (200, "application/json", r#"{"result":"ok"}"#.to_string())
            }
            _ => (
                404,
                "application/json",
                format!(
                    r#"{{"error":{{"code":404,"message":"Demo U1 route not found: {}"}}}}"#,
                    clean_path.replace('"', "")
                ),
            ),
        };

        format!(
            r#"{{"status":{status},"headers":{{"content-type":{}}},"body":{}}}"#,
            json_str(content_type),
            json_str(&resp_body)
        )
    }

    /// Handles an incoming WebSocket JSON-RPC request frame and returns
    /// `{"frames":["..."]}`.
    pub fn ws_send(&mut self, frame_json: &str) -> String {
        let Ok(Value::Object(map)) = parse(frame_json) else {
            return r#"{"frames":[]}"#.to_string();
        };
        let id_raw = map
            .get(&utf16("id"))
            .map(format_json_id)
            .unwrap_or_else(|| "1".to_string());
        let method = match map.get(&utf16("method")) {
            Some(Value::String(s)) => String::from_utf16_lossy(s),
            _ => return r#"{"frames":[]}"#.to_string(),
        };
        let params = map.get(&utf16("params"));

        let mut frames: Vec<String> = Vec::new();
        let result_json = match method.as_str() {
            "server.connection.identify" => r#"{"connection_id":1001}"#.to_string(),
            "server.info" => r#"{"klippy_connected":true,"klippy_state":"ready","components":["klippy_connection","file_manager","klippy_apis","machine","history","webcam","snapmaker"],"moonraker_version":"v1.6.0-demo"}"#.to_string(),
            "printer.objects.list" => format!(r#"{{"objects":{}}}"#, self.objects_list_json()),
            "printer.objects.subscribe" => {
                self.subscribed = true;
                format!(
                    r#"{{"eventtime":{:.3},"status":{}}}"#,
                    self.eventtime,
                    self.status_object_json()
                )
            }
            "printer.objects.query" => format!(
                r#"{{"eventtime":{:.3},"status":{}}}"#,
                self.eventtime,
                self.status_object_json()
            ),
            "printer.control.print_speed" => {
                if let Some(pct) = obj_num(params, "percentage") {
                    self.speed_factor = (pct / 100.0).clamp(0.1, 3.0);
                }
                r#"{"state":"success"}"#.to_string()
            }
            "printer.control.main_fan" => {
                if let Some(spd) = obj_num(params, "speed") {
                    self.fan_speed = (spd / 100.0).clamp(0.0, 1.0);
                }
                r#"{"state":"success"}"#.to_string()
            }
            "printer.control.extruder_temp" => {
                let idx = obj_num(params, "index").unwrap_or(0.0) as usize;
                let temp = obj_num(params, "temp").unwrap_or(0.0);
                if idx < 4 {
                    self.head_targets[idx] = if temp <= 0.0 { 0.0 } else { temp.clamp(30.0, 300.0) };
                }
                r#"{"state":"success"}"#.to_string()
            }
            "printer.control.bed_temp" => {
                let temp = obj_num(params, "temp").unwrap_or(0.0);
                self.bed_target = if temp <= 0.0 { 0.0 } else { temp.clamp(30.0, 100.0) };
                r#"{"state":"success"}"#.to_string()
            }
            "camera.start_monitor" => {
                self.camera_monitor_active = true;
                r#"{"state":"success","url":"/files/camera/monitor.jpg"}"#.to_string()
            }
            "camera.stop_monitor" => {
                self.camera_monitor_active = false;
                r#"{"state":"success"}"#.to_string()
            }
            "printer.gcode.script" => {
                if let Some(script) = obj_str(params, "script") {
                    self.apply_gcode_script(&script);
                }
                r#""ok""#.to_string()
            }
            "printer.print.pause" => {
                if self.state == DemoState::Printing {
                    self.state = DemoState::Paused;
                }
                r#""ok""#.to_string()
            }
            "printer.print.resume" => {
                if self.state == DemoState::Paused {
                    self.state = DemoState::Printing;
                }
                r#""ok""#.to_string()
            }
            "printer.print.cancel" => {
                self.state = DemoState::Cancelled;
                r#""ok""#.to_string()
            }
            "printer.emergency_stop" => {
                self.state = DemoState::Error;
                r#""ok""#.to_string()
            }
            _ => {
                let err_frame = format!(
                    r#"{{"jsonrpc":"2.0","id":{id_raw},"error":{{"code":-32601,"message":"Method not found"}}}}"#
                );
                return encode_frames(&[err_frame]);
            }
        };

        frames.push(format!(
            r#"{{"jsonrpc":"2.0","id":{id_raw},"result":{result_json}}}"#
        ));
        if self.subscribed && method.starts_with("printer.") {
            frames.push(self.notify_status_frame());
        }
        encode_frames(&frames)
    }

    /// Advances simulated print progress, head temperatures, and live XYZ
    /// motion along the procedural G-code waypoints, emitting a
    /// `notify_status_update` frame in `{"frames":["..."]}`.
    pub fn tick(&mut self, now_ms: f64) -> String {
        let dt_s = match self.last_tick_ms {
            Some(prev) if now_ms.is_finite() && now_ms > prev => {
                ((now_ms - prev) / 1000.0).min(5.0)
            }
            _ => 0.25,
        };
        if now_ms.is_finite() {
            self.last_tick_ms = Some(now_ms);
        }
        self.eventtime += dt_s;

        // Smoothly move actual temperatures toward targets.
        for i in 0..4 {
            let delta = self.head_targets[i] - self.head_temps[i];
            self.head_temps[i] += delta.clamp(-dt_s * 12.0, dt_s * 12.0);
        }
        let bed_delta = self.bed_target - self.bed_temp;
        self.bed_temp += bed_delta.clamp(-dt_s * 4.0, dt_s * 4.0);

        if self.state == DemoState::Printing && !self.waypoints.is_empty() {
            self.print_duration_s += dt_s * self.speed_factor;
            let prev_tool = self.current_waypoint().tool;
            let prev_layer = self.current_waypoint().layer;
            let step = ((dt_s * 2.0 * self.speed_factor).round() as usize).max(1);
            let mut next_idx = self.cursor_idx + step;
            if next_idx >= self.waypoints.len() {
                // Seamlessly loop demo print so operators can explore continuously.
                next_idx = 0;
                self.excluded_objects.clear();
            }
            // Skip waypoints belonging to excluded objects.
            let mut guard = 0usize;
            while guard < self.waypoints.len()
                && self
                    .excluded_objects
                    .iter()
                    .any(|ex| ex == self.waypoints[next_idx].object_name)
            {
                next_idx = (next_idx + 1) % self.waypoints.len();
                guard += 1;
            }
            self.cursor_idx = next_idx;
            let cur = self.current_waypoint().clone();
            if cur.tool != prev_tool && cur.tool < 4 {
                self.switch_counts[cur.tool] += 1;
            }
            if let Some(pause_layer) = self.pause_after_layer
                && cur.layer > pause_layer
                && prev_layer <= pause_layer
            {
                self.state = DemoState::Paused;
                self.pause_after_layer = None;
            }
        }

        if !self.subscribed {
            return r#"{"frames":[]}"#.to_string();
        }
        encode_frames(&[self.notify_status_frame()])
    }

    fn current_waypoint(&self) -> &DemoWaypoint {
        &self.waypoints[self.cursor_idx.min(self.waypoints.len().saturating_sub(1))]
    }

    fn apply_gcode_script(&mut self, script: &str) {
        for raw_line in script.lines() {
            let line = raw_line.trim();
            let upper = line.to_ascii_uppercase();
            if upper.starts_with("SET_LED") && upper.contains("CAVITY_LED") {
                if let Some(w) = extract_kv_f64(&upper, "WHITE=") {
                    self.cavity_led_on = w > 0.0;
                }
            } else if upper.starts_with("SET_PRINT_STATS_INFO") {
                if let Some(layer) = extract_kv_f64(&upper, "PAUSE_AT_LAYER=") {
                    let v = layer.round() as i64;
                    self.pause_after_layer = if v > 0 { Some(v as u32) } else { None };
                } else if upper.contains("PAUSE_AT_LAYER=0") {
                    self.pause_after_layer = None;
                }
            } else if upper.starts_with("EXCLUDE_OBJECT") && !upper.starts_with("EXCLUDE_OBJECT_") {
                if let Some(name) = extract_kv_token(line, "NAME=")
                    && !self.excluded_objects.iter().any(|e| e == &name)
                {
                    self.excluded_objects.push(name);
                }
            } else if upper.starts_with("M220") {
                if let Some(s) = extract_letter_f64(&upper, 'S') {
                    self.speed_factor = (s / 100.0).clamp(0.1, 3.0);
                }
            } else if upper.starts_with("M106") {
                if let Some(s) = extract_letter_f64(&upper, 'S') {
                    self.fan_speed = (s / 255.0).clamp(0.0, 1.0);
                }
            } else if upper.starts_with("M107") {
                self.fan_speed = 0.0;
            } else if upper.starts_with("M104") || upper.starts_with("M109") {
                let t = extract_letter_f64(&upper, 'T').unwrap_or(0.0) as usize;
                if let Some(s) = extract_letter_f64(&upper, 'S')
                    && t < 4
                {
                    self.head_targets[t] = if s <= 0.0 { 0.0 } else { s.clamp(30.0, 300.0) };
                }
            } else if upper.starts_with("M140") || upper.starts_with("M190") {
                if let Some(s) = extract_letter_f64(&upper, 'S') {
                    self.bed_target = if s <= 0.0 { 0.0 } else { s.clamp(30.0, 100.0) };
                }
            } else if upper.starts_with("SDCARD_PRINT_FILE") {
                self.state = DemoState::Printing;
                self.cursor_idx = 0;
                self.excluded_objects.clear();
            }
        }
    }

    fn objects_list_json(&self) -> &'static str {
        r#"["extruder","extruder1","extruder2","extruder3","heater_bed","fan","fan_generic e1_fan","fan_generic e2_fan","fan_generic e3_fan","print_stats","virtual_sdcard","display_status","toolhead","gcode_move","motion_report","exclude_object","print_task_config","filament_detect","filament_motion_sensor e0_filament","filament_motion_sensor e1_filament","filament_motion_sensor e2_filament","filament_motion_sensor e3_filament","led cavity_led","gcode_macro SET_PRINT_STATS_INFO"]"#
    }

    fn status_object_json(&self) -> String {
        let wp = self.current_waypoint();
        let active_head = self.tool_map[wp.tool.min(3)] as usize;
        let active_extruder = if active_head == 0 {
            "extruder".to_string()
        } else {
            format!("extruder{active_head}")
        };
        let progress = if self.gcode.is_empty() {
            0.0
        } else {
            (wp.byte_offset as f64 / self.gcode.len() as f64).clamp(0.0, 1.0)
        };
        let led_val = if self.cavity_led_on { 1.0 } else { 0.0 };
        let pause_enable = self.pause_after_layer.is_some();
        let pause_layer = self.pause_after_layer.unwrap_or(0);
        let excluded_json = self
            .excluded_objects
            .iter()
            .map(|n| json_str(n))
            .collect::<Vec<_>>()
            .join(",");

        let mut ext_parts = Vec::with_capacity(4);
        for i in 0..4 {
            let key = if i == 0 {
                "extruder".to_string()
            } else {
                format!("extruder{i}")
            };
            let docking = if i == active_head {
                "ACTIVATE"
            } else {
                "PARKED"
            };
            ext_parts.push(format!(
                r#""{key}":{{"temperature":{:.1},"target":{:.1},"state":"{docking}","switch_count":{},"nozzle_diameter":0.4,"nozzle_volume_type":"standard","extruder_index":{i}}}"#,
                self.head_temps[i], self.head_targets[i], self.switch_counts[i]
            ));
        }

        let mut flat_map = Vec::with_capacity(32);
        for i in 0..32usize {
            flat_map.push(self.tool_map[i % 4].to_string());
        }

        format!(
            r#"{{{},"heater_bed":{{"temperature":{:.1},"target":{:.1}}},"fan":{{"speed":{:.3}}},"fan_generic e1_fan":{{"speed":{:.3}}},"fan_generic e2_fan":{{"speed":{:.3}}},"fan_generic e3_fan":{{"speed":{:.3}}},"print_stats":{{"filename":{},"total_duration":{:.1},"print_duration":{:.1},"filament_used":{:.2},"state":"{}","message":"","info":{{"total_layer":8,"current_layer":{}}}}},"virtual_sdcard":{{"file_path":{},"progress":{:.4},"is_active":{},"file_position":{},"file_size":{}}},"display_status":{{"progress":{:.4},"message":"Demo U1"}},"toolhead":{{"extruder":"{active_extruder}","position":[{:.3},{:.3},{:.3},0.0],"axis_minimum":[0.0,0.0,0.0,0.0],"axis_maximum":[270.0,335.0,270.0,0.0]}},"gcode_move":{{"speed_factor":{:.3},"homing_origin":[0.0,0.0,0.0,0.0],"gcode_position":[{:.3},{:.3},{:.3},0.0]}},"motion_report":{{"live_position":[{:.3},{:.3},{:.3},0.0]}},"exclude_object":{{"objects":[{{"name":"Piece_A","center":[85.0,135.0],"polygon":[[65.0,115.0],[105.0,115.0],[105.0,155.0],[65.0,155.0]]}},{{"name":"Piece_B","center":[135.0,135.0],"polygon":[[115.0,115.0],[155.0,115.0],[155.0,155.0],[115.0,155.0]]}},{{"name":"Piece_C","center":[185.0,135.0],"polygon":[[165.0,115.0],[205.0,115.0],[205.0,155.0],[165.0,155.0]]}}],"excluded_objects":[{excluded_json}],"current_object":{}}},"print_task_config":{{"filament_exist":[{},{},{},{}],"filament_type":[{},{},{},{}],"filament_color_rgba":[{},{},{},{}],"extruder_map_table":[{}]}},"filament_motion_sensor e0_filament":{{"filament_detected":{}}},"filament_motion_sensor e1_filament":{{"filament_detected":{}}},"filament_motion_sensor e2_filament":{{"filament_detected":{}}},"filament_motion_sensor e3_filament":{{"filament_detected":{}}},"led cavity_led":{{"color_data":[[0.0,0.0,0.0,{led_val:.1}]]}},"gcode_macro SET_PRINT_STATS_INFO":{{"pause_at_layer":{{"enable":{pause_enable},"layer":{pause_layer},"call":"PAUSE"}}}}}}"#,
            ext_parts.join(","),
            self.bed_temp,
            self.bed_target,
            self.fan_speed,
            self.fan_speed,
            self.fan_speed,
            self.fan_speed,
            json_str(DEMO_FILENAME),
            self.print_duration_s + 10.0,
            self.print_duration_s,
            wp.filament_mm,
            self.state.as_str(),
            wp.layer,
            json_str(DEMO_FILENAME),
            progress,
            self.state == DemoState::Printing || self.state == DemoState::Paused,
            wp.byte_offset,
            self.gcode.len(),
            progress,
            wp.xyz[0],
            wp.xyz[1],
            wp.xyz[2],
            self.speed_factor,
            wp.xyz[0],
            wp.xyz[1],
            wp.xyz[2],
            wp.xyz[0],
            wp.xyz[1],
            wp.xyz[2],
            json_str(wp.object_name),
            self.filament_exist[0],
            self.filament_exist[1],
            self.filament_exist[2],
            self.filament_exist[3],
            json_str(HEAD_TYPES[0]),
            json_str(HEAD_TYPES[1]),
            json_str(HEAD_TYPES[2]),
            json_str(HEAD_TYPES[3]),
            json_str(HEAD_COLORS[0]),
            json_str(HEAD_COLORS[1]),
            json_str(HEAD_COLORS[2]),
            json_str(HEAD_COLORS[3]),
            flat_map.join(","),
            self.filament_exist[0],
            self.filament_exist[1],
            self.filament_exist[2],
            self.filament_exist[3],
        )
    }

    fn file_metadata_json(&self) -> String {
        format!(
            r##"{{"result":{{"filename":{},"size":{},"modified":1735689600.0,"slicer":"OrcaSlicer","layer_count":8,"layer_height":0.2,"first_layer_height":0.2,"estimated_time":310,"filament_total":520.0,"filament_weight_total":1.56,"filament_weights":[0.54,0.42,0.33,0.27],"filament_type":"PLA;PLA;PLA;PLA","filament_colors":["#FF6B35","#3B9EFF","#22C55E","#EC4899"],"nozzle_diameter":0.4,"nozzle_diameters":[0.4,0.4,0.4,0.4],"gcode_start_byte":0,"gcode_end_byte":{},"job_id":{}}}}}"##,
            json_str(DEMO_FILENAME),
            self.gcode.len(),
            self.gcode.len(),
            json_str(DEMO_JOB_ID),
        )
    }

    fn notify_status_frame(&self) -> String {
        format!(
            r#"{{"jsonrpc":"2.0","method":"notify_status_update","params":[{},{:.3}]}}"#,
            self.status_object_json(),
            self.eventtime
        )
    }
}

fn build_procedural_gcode() -> (Vec<u8>, Vec<DemoWaypoint>) {
    let mut out = String::with_capacity(2048);
    let mut waypoints = Vec::new();
    out.push_str("; generated by OrcaSlicer Demo U1\n");
    out.push_str("; total layer number: 8\n");
    out.push_str("; layer_height = 0.2\n");
    out.push_str("; first_layer_height = 0.2\n");
    out.push_str("; nozzle_diameter = 0.4,0.4,0.4,0.4\n");
    out.push_str("; filament_type = PLA;PLA;PLA;PLA\n");
    out.push_str("; filament_colour = #FF6B35;#3B9EFF;#22C55E;#EC4899\n");
    out.push_str("; filament used [mm] = 180.0, 140.0, 110.0, 90.0\n");
    out.push_str("; filament used [g] = 0.54, 0.42, 0.33, 0.27\n");
    out.push_str("EXCLUDE_OBJECT_DEFINE NAME=Piece_A CENTER=85,135 POLYGON=[[65,115],[105,115],[105,155],[65,155]]\n");
    out.push_str("EXCLUDE_OBJECT_DEFINE NAME=Piece_B CENTER=135,135 POLYGON=[[115,115],[155,115],[155,155],[115,155]]\n");
    out.push_str("EXCLUDE_OBJECT_DEFINE NAME=Piece_C CENTER=185,135 POLYGON=[[165,115],[205,115],[205,155],[165,155]]\n");
    out.push_str("G90\nM83\n");

    let pieces: [(&'static str, f64, f64, usize); 3] = [
        ("Piece_A", 68.0, 118.0, 0),
        ("Piece_B", 118.0, 118.0, 1),
        ("Piece_C", 168.0, 118.0, 2),
    ];
    let mut cum_e = 0.0_f64;

    for layer in 1u32..=8u32 {
        let z = 0.2 * f64::from(layer);
        let pct = ((layer - 1) * 100) / 8;
        let rem_min = (8 - layer + 1) * 2;
        out.push_str(&format!(
            ";LAYER_CHANGE\n;Z:{z:.2}\nM73 P{pct} R{rem_min}\n"
        ));
        out.push_str(&format!("G0 Z{z:.2} F6000\n"));

        for (piece_idx, &(name, x0, y0, base_tool)) in pieces.iter().enumerate() {
            // Rotate accent tool T3 on upper layers for 4-head demonstration.
            let tool = if layer >= 5 && piece_idx == ((layer as usize) % 3) {
                3
            } else {
                base_tool
            };
            let x1 = x0 + 34.0;
            let y1 = y0 + 34.0;
            out.push_str(&format!("T{tool}\n"));
            out.push_str(&format!("EXCLUDE_OBJECT_START NAME={name}\n"));
            out.push_str(";TYPE:Outer wall\n");
            out.push_str(&format!("G0 X{x0:.2} Y{y0:.2} Z{z:.2} F6000\n"));
            let corners = [[x1, y0], [x1, y1], [x0, y1], [x0, y0]];
            for corner in corners {
                cum_e += 2.2;
                out.push_str(&format!(
                    "G1 X{:.2} Y{:.2} E2.200 F2400\n",
                    corner[0], corner[1]
                ));
                waypoints.push(DemoWaypoint {
                    byte_offset: out.len() as u64,
                    xyz: [corner[0], corner[1], z],
                    tool,
                    layer,
                    object_name: name,
                    filament_mm: cum_e,
                });
            }
            out.push_str(&format!("EXCLUDE_OBJECT_END NAME={name}\n"));
        }
    }
    out.push_str("M73 P100 R0\n");
    (out.into_bytes(), waypoints)
}

fn encode_frames(frames: &[String]) -> String {
    let items = frames
        .iter()
        .map(|f| json_str(f))
        .collect::<Vec<_>>()
        .join(",");
    format!(r#"{{"frames":[{items}]}}"#)
}

fn json_str(s: &str) -> String {
    let val = Value::String(s.encode_utf16().collect());
    String::from_utf16_lossy(&json_stringify(&val))
}

fn utf16(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

fn format_json_id(value: &Value) -> String {
    match value {
        Value::Number(n) => format!("{}", *n as i64),
        Value::String(s) => String::from_utf16_lossy(&json_stringify(&Value::String(s.clone()))),
        _ => "1".to_string(),
    }
}

fn obj_num(params: Option<&Value>, key: &str) -> Option<f64> {
    match params {
        Some(Value::Object(map)) => match map.get(&utf16(key)) {
            Some(Value::Number(n)) if n.is_finite() => Some(*n),
            _ => None,
        },
        _ => None,
    }
}

fn obj_str(params: Option<&Value>, key: &str) -> Option<String> {
    match params {
        Some(Value::Object(map)) => match map.get(&utf16(key)) {
            Some(Value::String(s)) => Some(String::from_utf16_lossy(s)),
            _ => None,
        },
        _ => None,
    }
}

fn extract_json_string(body: &str, key: &str) -> Option<String> {
    let Ok(val) = parse(body) else {
        return None;
    };
    obj_str(Some(&val), key)
}

fn extract_query_param(path: &str, key: &str) -> Option<String> {
    let query = path.split_once('?')?.1;
    let prefix = format!("{key}=");
    for pair in query.split('&') {
        if let Some(rest) = pair.strip_prefix(&prefix) {
            return Some(rest.replace("%20", " ").replace('+', " "));
        }
    }
    None
}

fn extract_kv_f64(upper: &str, prefix: &str) -> Option<f64> {
    let pos = upper.find(prefix)?;
    let rest = &upper[pos + prefix.len()..];
    let tok = rest.split_whitespace().next()?;
    tok.parse::<f64>().ok()
}

fn extract_kv_token(line: &str, prefix: &str) -> Option<String> {
    let upper = line.to_ascii_uppercase();
    let pos = upper.find(prefix)?;
    let rest = &line[pos + prefix.len()..];
    let tok = rest.split_whitespace().next()?.trim_matches('"');
    (!tok.is_empty()).then(|| tok.to_string())
}

fn extract_letter_f64(upper: &str, letter: char) -> Option<f64> {
    for tok in upper.split_whitespace().skip(1) {
        if let Some(rest) = tok.strip_prefix(letter)
            && let Ok(val) = rest.parse::<f64>()
        {
            return Some(val);
        }
    }
    None
}

// --- Minimal Deterministic Baseline JFIF JPEG Encoder (32x24, 4:4:4 YCbCr) ---

struct BitWriter {
    out: Vec<u8>,
    buf: u32,
    bits: u32,
}

impl BitWriter {
    fn new() -> Self {
        Self {
            out: Vec::with_capacity(512),
            buf: 0,
            bits: 0,
        }
    }

    fn write_bits(&mut self, code: u16, len: u8) {
        self.buf = (self.buf << u32::from(len)) | u32::from(code);
        self.bits += u32::from(len);
        while self.bits >= 8 {
            self.bits -= 8;
            let byte = ((self.buf >> self.bits) & 0xFF) as u8;
            self.out.push(byte);
            if byte == 0xFF {
                self.out.push(0x00);
            }
        }
    }

    fn flush(&mut self) {
        if self.bits > 0 {
            let pad = (8 - self.bits) as u8;
            self.write_bits((1u16 << pad) - 1, pad);
        }
    }
}

/// Encodes a deterministic 32×24 baseline JFIF JPEG (`4×3` 8×8 DC-only MCUs)
/// showing the simulated Snapmaker U1 bed illumination and active head indicator.
fn encode_demo_jpeg_32x24(bg_y: u8, accent_ycbcr: (u8, u8, u8)) -> Vec<u8> {
    const W: u16 = 32;
    const H: u16 = 24;
    let mut jpg = Vec::with_capacity(768);
    // SOI
    jpg.extend_from_slice(&[0xFF, 0xD8]);
    // APP0 JFIF
    jpg.extend_from_slice(&[
        0xFF, 0xE0, 0x00, 0x10, b'J', b'F', b'I', b'F', 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00,
        0x01, 0x00, 0x00,
    ]);
    // DQT (table 0, all 16s)
    jpg.extend_from_slice(&[0xFF, 0xDB, 0x00, 0x43, 0x00]);
    jpg.extend_from_slice(&[16u8; 64]);
    // SOF0 (8-bit, 32x24, 3 components 4:4:4)
    jpg.extend_from_slice(&[
        0xFF,
        0xC0,
        0x00,
        0x11,
        0x08,
        (H >> 8) as u8,
        (H & 0xFF) as u8,
        (W >> 8) as u8,
        (W & 0xFF) as u8,
        0x03,
        0x01,
        0x11,
        0x00,
        0x02,
        0x11,
        0x00,
        0x03,
        0x11,
        0x00,
    ]);
    // DHT DC table 0: symbols 0..=8 with simple codes
    // Length counts: 1 symbol of len 1 (0), 1 of len 2 (1), 1 of len 3 (2), ..., 1 of len 9 (8)
    jpg.extend_from_slice(&[
        0xFF, 0xC4, 0x00, 0x1C, 0x00, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3,
        4, 5, 6, 7, 8,
    ]);
    // DHT AC table 0: EOB (0x00) at code `0` (len 1)
    jpg.extend_from_slice(&[
        0xFF, 0xC4, 0x00, 0x14, 0x10, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x00,
    ]);
    // SOS
    jpg.extend_from_slice(&[
        0xFF, 0xDA, 0x00, 0x0C, 0x03, 0x01, 0x00, 0x02, 0x00, 0x03, 0x00, 0x00, 0x3F, 0x00,
    ]);

    let mut bw = BitWriter::new();
    let mut prev_dc = [0i32; 3];
    for my in 0..3 {
        for mx in 0..4 {
            let (y, cb, cr) = if my == 1 && (mx == 1 || mx == 2) {
                accent_ycbcr
            } else {
                (bg_y, 128u8, 128u8)
            };
            let vals = [y, cb, cr];
            for c in 0..3 {
                // Constant 8x8 block -> DC coeff = (val - 128) * 8 / quant(16) = (val - 128) / 2
                let dc = (i32::from(vals[c]) - 128) / 2;
                let diff = dc - prev_dc[c];
                prev_dc[c] = dc;
                write_dc_diff(&mut bw, diff);
                // AC EOB: code 0, len 1
                bw.write_bits(0, 1);
            }
        }
    }
    bw.flush();
    jpg.extend_from_slice(&bw.out);
    // EOI
    jpg.extend_from_slice(&[0xFF, 0xD9]);
    jpg
}

fn write_dc_diff(bw: &mut BitWriter, diff: i32) {
    let abs = diff.unsigned_abs();
    let cat = if abs == 0 {
        0u8
    } else {
        (32 - abs.leading_zeros()) as u8
    }
    .min(8);
    // Canonical codes for bits=[1,1,1,1,1,1,1,1,1]: symbol k has code ((1 << (k+1)) - 2) of length k+1
    let code = ((1u16 << (cat + 1)) - 2) >> 1;
    // Wait: k=0 -> len 1, code 0b0; k=1 -> len 2, code 0b10; k=2 -> len 3, code 0b110; ...
    let _ = code;
    let huff_code = if cat == 0 {
        0u16
    } else {
        ((1u16 << cat) - 1) << 1
    };
    bw.write_bits(huff_code, cat + 1);
    if cat > 0 {
        let bits = if diff > 0 {
            diff as u16
        } else {
            ((1i32 << cat) - 1 + diff) as u16
        };
        bw.write_bits(bits, cat);
    }
}
