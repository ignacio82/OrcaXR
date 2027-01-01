#![cfg(feature = "full")]

use orcaxr_gcode::{
    plan::LivePrintPlanBuilder,
    twin::TwinSession,
    twin_layout::{
        GHOST_VERTEX_STRIDE, HEADER_BYTES, KIND_EXCLUDE_PRISMS, KIND_GHOST_LINES,
        KIND_RIBBON_CHUNK, MAGIC, OFF_INDEX_COUNT, OFF_KIND, OFF_ORIGIN_MM, OFF_QUANT_SCALE,
        OFF_SEGMENT_COUNT, OFF_VERSION, OFF_VERTEX_COUNT, RIBBON_VERTEX_STRIDE, VERSION, align4,
    },
};
use serde_json::Value;
use std::sync::Arc;

fn sample_gcode() -> Vec<u8> {
    let gcode = concat!(
        "G90\n",
        "M83\n",
        "EXCLUDE_OBJECT_DEFINE NAME=PART_A CENTER=50,50 POLYGON=[[40,40],[60,40],[60,60],[40,60]]\n",
        "EXCLUDE_OBJECT_DEFINE NAME=PART_B CENTER=110,50 POLYGON=[[100,40],[120,40],[120,60],[100,60]]\n",
        ";LAYER_CHANGE\n",
        ";Z:0.2\n",
        ";HEIGHT:0.2\n",
        ";WIDTH:0.42\n",
        "T0\n",
        "EXCLUDE_OBJECT_START NAME=PART_A\n",
        ";TYPE:Outer wall\n",
        "G0 X40 Y40 Z0.2\n",
        "G1 X50 Y40 E0.5\n",
        "G1 X60 Y40 E0.5\n",
        "G1 X60 Y60 E1.0\n",
        "G1 X40 Y60 E1.0\n",
        "G1 X40 Y40 E1.0\n",
        "EXCLUDE_OBJECT_END\n",
        ";LAYER_CHANGE\n",
        ";Z:0.4\n",
        "T1\n",
        "EXCLUDE_OBJECT_START NAME=PART_B\n",
        ";TYPE:Outer wall\n",
        "G0 X100 Y40 Z0.4\n",
        "G1 X120 Y40 E1.0\n",
        "G1 X120 Y60 E1.0\n",
        "G1 X100 Y60 E1.0\n",
        "G1 X100 Y40 E1.0\n",
        "EXCLUDE_OBJECT_END\n",
    );
    gcode.as_bytes().to_vec()
}

fn read_u16(buf: &[u8], off: usize) -> u16 {
    u16::from_le_bytes(buf[off..off + 2].try_into().unwrap())
}
fn read_u32(buf: &[u8], off: usize) -> u32 {
    u32::from_le_bytes(buf[off..off + 4].try_into().unwrap())
}
fn read_f32(buf: &[u8], off: usize) -> f32 {
    f32::from_le_bytes(buf[off..off + 4].try_into().unwrap())
}

#[test]
fn ghost_packet_and_prisms_oxtw_v1_round_trip() {
    let bytes = sample_gcode();
    let mut builder = LivePrintPlanBuilder::new(bytes.len() as u64);
    builder.push(&bytes);
    let plan = Arc::new(builder.finish());

    let ghost = plan.prepare_ghost_packet(0);
    assert!(ghost.len() >= HEADER_BYTES);
    assert_eq!(&ghost[0..4], &MAGIC);
    assert_eq!(read_u16(&ghost, OFF_VERSION), VERSION);
    assert_eq!(read_u16(&ghost, OFF_KIND), KIND_GHOST_LINES);
    let vcount = read_u32(&ghost, OFF_VERTEX_COUNT) as usize;
    let icount = read_u32(&ghost, OFF_INDEX_COUNT) as usize;
    assert!(vcount >= 6);
    assert!(icount >= 4 && icount.is_multiple_of(2));
    assert_eq!(
        ghost.len(),
        HEADER_BYTES + vcount * GHOST_VERTEX_STRIDE + icount * 4
    );
    let origin_x = read_f32(&ghost, OFF_ORIGIN_MM);
    let scale = read_f32(&ghost, OFF_QUANT_SCALE);
    assert!((origin_x - 40.0).abs() < 1e-3);
    assert!((scale - 100.0).abs() < 1e-3);

    // Thinning to <= 4 verts honors max_verts ceiling.
    let thinned = plan.prepare_ghost_packet(4);
    assert!(read_u32(&thinned, OFF_VERTEX_COUNT) <= 4);

    // Exclude prisms packet + double-sided ray picking.
    let prisms = plan.prepare_exclude_prisms_packet();
    assert_eq!(&prisms[0..4], &MAGIC);
    assert_eq!(read_u16(&prisms, OFF_KIND), KIND_EXCLUDE_PRISMS);
    assert!(read_u32(&prisms, OFF_SEGMENT_COUNT) > 0);

    let session = TwinSession::from_plan(plan, r##"{"headColorsRgba":["#FF6B35","#3B9EFF"]}"##)
        .expect("session opens");
    // Ray straight down onto PART_A center (50, 50) from Z = 10.
    assert_eq!(session.pick_prism([50.0, 50.0, 10.0], [0.0, 0.0, -1.0]), 0);
    // Ray straight down onto PART_B center (110, 50) from Z = 10.
    assert_eq!(session.pick_prism([110.0, 50.0, 10.0], [0.0, 0.0, -1.0]), 1);
    // Miss far away.
    assert_eq!(
        session.pick_prism([250.0, 250.0, 10.0], [0.0, 0.0, -1.0]),
        -1
    );
}

#[test]
fn twin_session_pull_loop_tracking_collinear_merge_and_time_machine() {
    let bytes = sample_gcode();
    let mut builder = LivePrintPlanBuilder::new(bytes.len() as u64);
    builder.push(&bytes);
    let plan = Arc::new(builder.finish());

    let palette = r##"{"headColorsRgba":["#111111","#00AAFF"],"activeToolMap":[{"logicalSlot":0,"physicalHead":0},{"logicalSlot":1,"physicalHead":1}]}"##;
    let mut session = TwinSession::from_plan(Arc::clone(&plan), palette).expect("open");

    let cursor1 = format!(
        r#"{{"filePosition":{},"liveXyzMm":[60.0,40.0,0.2],"homingOriginXyzMm":[0.0,0.0,0.0],"activePhysicalHead":0,"printState":"printing","eventtime":100.25,"speedFactor":1.0}}"#,
        bytes.len() / 2
    );
    let step1: Value = serde_json::from_str(&session.advance(&cursor1).unwrap()).unwrap();
    assert_eq!(step1["kind"], "needBytes");
    let start_byte = step1["startByte"].as_u64().unwrap() as usize;
    let len = step1["len"].as_u64().unwrap() as usize;
    session
        .push_window(start_byte as u64, &bytes[start_byte..start_byte + len])
        .unwrap();

    let step2: Value = serde_json::from_str(&session.advance(&cursor1).unwrap()).unwrap();
    assert_eq!(step2["kind"], "ready");
    assert_eq!(step2["delta"]["state"], "printing");
    assert_eq!(step2["delta"]["liveLayer"], 1);
    let dirty = step2["dirtyChunks"].as_array().unwrap();
    assert!(!dirty.is_empty());

    // Verify ribbon chunk binary layout and dark-filament luminance floor + a = 0.
    let chunk_id = dirty[0].as_u64().unwrap() as u32;
    let pkt = session.prepare_ribbon_chunk(chunk_id).unwrap();
    assert_eq!(&pkt[0..4], &MAGIC);
    assert_eq!(read_u16(&pkt, OFF_KIND), KIND_RIBBON_CHUNK);
    let vcount = read_u32(&pkt, OFF_VERTEX_COUNT) as usize;
    let icount = read_u32(&pkt, OFF_INDEX_COUNT) as usize;
    let scount = read_u32(&pkt, OFF_SEGMENT_COUNT) as usize;
    // Two collinear X40->X50->X60 moves merged into 1 segment!
    assert_eq!(scount, 1);
    let idx_padded = align4(icount * 2);
    let obj_padded = align4(scount);
    assert_eq!(
        pkt.len(),
        HEADER_BYTES + vcount * RIBBON_VERTEX_STRIDE + idx_padded + obj_padded + scount * 4
    );
    // Check a == 0 and dark-filament luminance lift on first vertex.
    let rgba_off = HEADER_BYTES + 12;
    assert_eq!(pkt[rgba_off + 3], 0);
    assert!(
        pkt[rgba_off] > 40,
        "dark filament floor should lift #111111"
    );

    // Advance into layer 2 on PART_B with non-zero homing_origin.
    let cursor2 = format!(
        r#"{{"filePosition":{},"liveXyzMm":[121.0,61.0,0.4],"homingOriginXyzMm":[1.0,1.0,0.0],"activePhysicalHead":1,"printState":"printing","eventtime":101.0,"speedFactor":1.0}}"#,
        bytes.len()
    );
    let step3: Value = serde_json::from_str(&session.advance(&cursor2).unwrap()).unwrap();
    // Head changed 0 -> 1 triggers first-class toolchange state first without desync.
    assert_eq!(step3["delta"]["state"], "toolchange");
    let step4: Value = serde_json::from_str(&session.advance(&cursor2).unwrap()).unwrap();
    assert_eq!(step4["delta"]["state"], "printing");
    assert_eq!(step4["delta"]["liveLayer"], 2);

    // Time Machine cutoff at layer 1.
    let cutoff: Value = serde_json::from_str(&session.layer_cutoff(1)).unwrap();
    assert_eq!(cutoff["kind"], "inWindow");
    assert!(cutoff["indexCount"].as_u64().unwrap() > 0);

    // Palette update marks existing chunks dirty.
    session
        .set_palette(r##"{"headColorsRgba":["#FFFFFF","#00FF00"]}"##)
        .unwrap();
    let step5: Value = serde_json::from_str(&session.advance(&cursor2).unwrap()).unwrap();
    assert!(!step5["dirtyChunks"].as_array().unwrap().is_empty());

    // Desync recovery after 8 misses far inside bed bounds.
    let miss_cursor = format!(
        r#"{{"filePosition":{},"liveXyzMm":[75.0,50.0,0.4],"homingOriginXyzMm":[0.0,0.0,0.0],"activePhysicalHead":1,"printState":"printing","eventtime":102.0,"speedFactor":1.0}}"#,
        bytes.len()
    );
    let mut saw_desync = false;
    for _ in 0..9 {
        let r: Value = serde_json::from_str(&session.advance(&miss_cursor).unwrap()).unwrap();
        if r["delta"]["state"] == "desync" {
            saw_desync = true;
            break;
        }
    }
    assert!(
        saw_desync,
        "expected desync after 8 consecutive corridor misses"
    );
}

#[test]
fn twin_exporter_streams_merges_priority_drops_and_emits_oxtw_chunks() {
    use orcaxr_gcode::plan::TwinExporter;

    // Build synthetic multi-role G-code with collinear runs, infill, inner walls, and outer walls.
    let mut gcode = String::from("G90\nM83\n");
    for layer in 0..8 {
        let z = 0.2 * (layer as f32 + 1.0);
        gcode.push_str(&format!(";LAYER_CHANGE\n;Z:{z:.2}\nG0 Z{z:.2}\n"));
        // Outer wall rectangle (priority 0)
        gcode.push_str(";TYPE:Outer wall\n");
        gcode.push_str(&format!("G0 X20 Y20 Z{z:.2}\n"));
        gcode.push_str("G1 X40 Y20 E0.5\nG1 X60 Y20 E0.5\n"); // collinear
        gcode.push_str("G1 X60 Y60 E1.0\nG1 X20 Y60 E1.0\nG1 X20 Y20 E1.0\n");
        // Inner wall zig-zag (priority 1)
        gcode.push_str(";TYPE:Inner wall\n");
        for i in 0..10 {
            let x0 = 22.0 + i as f32 * 3.0;
            let y0 = if i % 2 == 0 { 22.0 } else { 58.0 };
            let y1 = if i % 2 == 0 { 58.0 } else { 22.0 };
            gcode.push_str(&format!(
                "G0 X{x0:.1} Y{y0:.1}\nG1 X{x0:.1} Y{y1:.1} E0.5\n"
            ));
        }
        // Infill zig-zag (priority 2)
        gcode.push_str(";TYPE:Sparse infill\n");
        for i in 0..20 {
            let x0 = 24.0 + i as f32 * 1.5;
            let y0 = if i % 2 == 0 { 24.0 } else { 56.0 };
            let y1 = if i % 2 == 0 { 56.0 } else { 24.0 };
            gcode.push_str(&format!(
                "G0 X{x0:.1} Y{y0:.1}\nG1 X{x0:.1} Y{y1:.1} E0.5\n"
            ));
        }
    }

    // Small cap triggers epsilon doubling -> priority drop (infill, inner wall) -> stride thinning.
    let mut exporter = TwinExporter::new(r##"{"headColorsRgba":["#FF6B35"]}"##, 40).unwrap();
    let bytes = gcode.as_bytes();
    for chunk in bytes.chunks(137) {
        exporter.push(chunk).unwrap();
    }
    let chunk_count = exporter.finish().unwrap();
    assert_eq!(chunk_count, 1);
    assert!(exporter.segment_count() <= 40);
    assert!(exporter.segment_count() > 0);
    assert!(exporter.epsilon_mm() >= 0.05 && exporter.epsilon_mm() <= 1.0);

    let pkt = exporter.prepare_chunk(0).expect("chunk 0 present");
    assert_eq!(&pkt[0..4], &MAGIC);
    assert_eq!(read_u16(&pkt, OFF_KIND), KIND_RIBBON_CHUNK);
    let scount = read_u32(&pkt, OFF_SEGMENT_COUNT) as usize;
    assert_eq!(scount, exporter.segment_count());
    assert!(exporter.prepare_chunk(1).is_none(), "EOF at chunk_count");
}
