use orcaxr_printer::demo::DemoPrinter;
use serde_json::Value;

#[test]
fn demo_printer_http_ws_tick_gcode_and_jpeg_are_valid() {
    let mut demo = DemoPrinter::new();
    let gcode = demo.gcode_bytes();
    let gcode_text = String::from_utf8(gcode.clone()).expect("UTF-8 G-code");
    assert!(gcode.len() >= 1000 && gcode.len() <= 8192);
    assert!(gcode_text.contains("EXCLUDE_OBJECT_DEFINE NAME=Piece_A"));
    assert!(gcode_text.contains("EXCLUDE_OBJECT_DEFINE NAME=Piece_B"));
    assert!(gcode_text.contains("EXCLUDE_OBJECT_DEFINE NAME=Piece_C"));
    assert!(gcode_text.contains("T3"));

    // Valid JPEG SOI..EOI framing.
    let jpg = demo.camera_jpeg();
    assert!(jpg.len() > 64);
    assert_eq!(&jpg[0..2], &[0xFF, 0xD8]);
    assert_eq!(&jpg[jpg.len() - 2..], &[0xFF, 0xD9]);

    // HTTP endpoints.
    let info: Value = serde_json::from_str(&demo.http("GET", "/server/info", "")).unwrap();
    assert_eq!(info["status"], 200);
    let info_body: Value = serde_json::from_str(info["body"].as_str().unwrap()).unwrap();
    assert_eq!(info_body["result"]["klippy_state"], "ready");

    let list: Value = serde_json::from_str(&demo.http("GET", "/printer/objects/list", "")).unwrap();
    assert_eq!(list["status"], 200);
    assert!(list["body"].as_str().unwrap().contains("print_task_config"));
    assert!(list["body"].as_str().unwrap().contains("led cavity_led"));

    // WebSocket subscribe + U1 control RPC + camera monitor + tick.
    let sub: Value = serde_json::from_str(&demo.ws_send(
        r#"{"jsonrpc":"2.0","id":1,"method":"printer.objects.subscribe","params":{"objects":{"print_stats":null}}}"#,
    ))
    .unwrap();
    let sub_frames = sub["frames"].as_array().unwrap();
    assert!(!sub_frames.is_empty());

    let speed: Value = serde_json::from_str(&demo.ws_send(
        r#"{"jsonrpc":"2.0","id":2,"method":"printer.control.print_speed","params":{"percentage":150}}"#,
    ))
    .unwrap();
    assert!(speed["frames"][0].as_str().unwrap().contains("success"));

    let cam: Value = serde_json::from_str(&demo.ws_send(
        r#"{"jsonrpc":"2.0","id":3,"method":"camera.start_monitor","params":{"domain":"lan","interval":1}}"#,
    ))
    .unwrap();
    assert!(
        cam["frames"][0]
            .as_str()
            .unwrap()
            .contains("/files/camera/monitor.jpg")
    );

    let tick1: Value = serde_json::from_str(&demo.tick(1000.0)).unwrap();
    let tick2: Value = serde_json::from_str(&demo.tick(2000.0)).unwrap();
    assert!(!tick1["frames"].as_array().unwrap().is_empty());
    assert!(!tick2["frames"].as_array().unwrap().is_empty());
    let f1: Value = serde_json::from_str(tick1["frames"][0].as_str().unwrap()).unwrap();
    let f2: Value = serde_json::from_str(tick2["frames"][0].as_str().unwrap()).unwrap();
    let pos1 = f1["params"][0]["virtual_sdcard"]["file_position"]
        .as_u64()
        .unwrap();
    let pos2 = f2["params"][0]["virtual_sdcard"]["file_position"]
        .as_u64()
        .unwrap();
    assert!(pos2 > pos1, "expected file_position to advance on tick");
    assert_eq!(f2["params"][0]["gcode_move"]["speed_factor"], 1.5);

    // Exclude object + cavity LED toggle via gcode script.
    demo.http(
        "POST",
        "/printer/gcode/script",
        r#"{"script":"SET_LED LED=cavity_led WHITE=0\nEXCLUDE_OBJECT NAME=Piece_B"}"#,
    );
    let q: Value = serde_json::from_str(&demo.http("GET", "/printer/objects/query", "")).unwrap();
    let q_body: Value = serde_json::from_str(q["body"].as_str().unwrap()).unwrap();
    assert_eq!(
        q_body["result"]["status"]["led cavity_led"]["color_data"][0][3],
        0.0
    );
    assert_eq!(
        q_body["result"]["status"]["exclude_object"]["excluded_objects"][0],
        "Piece_B"
    );
}
