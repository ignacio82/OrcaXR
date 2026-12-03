//! Text embossing against the browser: every cut of a synthetic font (with
//! its refusals) and each cut's mesh bytes answer byte for byte, and the
//! host's stages — new text parts and re-cuts, applied and refused — leave
//! the browser's revision, hash and undo label after every step.
use orcaxr_contracts::{canonical::parse, project_intent_types as wire};
use orcaxr_project::{
    assets::*,
    emboss::{self, PreparedEmboss},
    history::*,
    model::*,
    selection::*,
    session::*,
    validation::*,
};
use serde_json::{Value, json};
use std::collections::BTreeMap;

const NONCE: [u32; 4] = [1, 2, 3, 4];
fn fixture() -> Value {
    serde_json::from_str(include_str!(
        "../../../../testdata/cross-platform/emboss-vectors.json"
    ))
    .unwrap()
}
fn utc() -> impl TimestampPolicy<Error = ()> {
    V8Timestamps::new(
        timestamp::V8IntegerMode::Smi32,
        |local: timestamp::LocalDateTime| Ok::<_, ()>(local.civil_milliseconds()),
    )
}
fn units(v: &Value) -> Vec<u16> {
    v.as_array()
        .unwrap()
        .iter()
        .map(|u| u.as_u64().unwrap() as u16)
        .collect()
}
fn run<P: TimestampPolicy>(
    session: &mut ProjectSession<P>,
    sequence: &mut u64,
    operation: Value,
) -> Value {
    *sequence += 1;
    let request =
        json!({"protocolVersion":1,"generation":NONCE,"requestId":*sequence,"operation":operation});
    let response = match session.submit(&request.to_string()) {
        Submission::Ready(response) => response,
        Submission::Queued { .. } => session.run_next().unwrap(),
    };
    serde_json::from_str::<Value>(response.wire()).unwrap()["result"].clone()
}

fn bytes(asset: &Value) -> Vec<u8> {
    asset["bytes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|b| b.as_u64().unwrap() as u8)
        .collect()
}

fn sha256(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

#[test]
fn embossing_matches_the_browser_over_a_live_session() {
    let f = fixture();
    let state = ProjectState::from_value(parse(f["stateJson"].as_str().unwrap()).unwrap()).unwrap();
    let project = ValidatedProject::new(ProjectData::new(state).unwrap(), &mut utc()).unwrap();
    let mut assets = AssetRepository::new();
    for asset in f["assets"].as_array().unwrap() {
        assets
            .put(
                &parse(asset["descriptorJson"].as_str().unwrap()).unwrap(),
                &bytes(asset),
            )
            .unwrap();
    }
    let mut session = ProjectSession::new(
        project,
        SelectionStore::default(),
        assets,
        utc(),
        HistoryOptions {
            max_entries: 100,
            max_estimated_bytes: 32 * 1024 * 1024,
        },
        NONCE,
    )
    .unwrap();
    session
        .configure_staging(StagingLimits {
            max_resources: 4,
            max_commands: 16,
            max_units: 64_000_000,
            max_asset_bytes: 16_000_000,
        })
        .unwrap();
    let mut sequence = 0;
    assert!(
        run(
            &mut session,
            &mut sequence,
            json!({"hello":{"minProtocolVersion":1,"maxProtocolVersion":1,"projectSchemaVersion":1,"intentVersion":1}})
        )
        .get("welcome")
        .is_some()
    );

    let mut cuts: BTreeMap<String, PreparedEmboss> = BTreeMap::new();
    let mut counts: BTreeMap<String, usize> = BTreeMap::new();
    for (i, step) in f["steps"].as_array().unwrap().iter().enumerate() {
        let name = step["emboss"].as_str().unwrap_or_default().to_owned();
        let kind = if let Some(request) = step["prepare"].as_str() {
            let cut = emboss::prepare(&wire::decode_emboss_request(request).unwrap());
            let reply = wire::encode_emboss_reply(&cut.reply()).unwrap();
            assert_eq!(reply, step["reply"].as_str().unwrap(), "step {i}");
            let kind = match cut.reply() {
                wire::EmbossReply::Prepared(preview) => {
                    let mesh = cut.mesh(0, preview.byte_length).unwrap();
                    assert_eq!(sha256(mesh), step["mesh"].as_str().unwrap(), "step {i}");
                    assert_eq!(
                        step.get("window")
                            .map(|_| sha256(cut.mesh(16, 64).unwrap())),
                        step.get("window").map(|w| w.as_str().unwrap().to_owned()),
                        "step {i}"
                    );
                    assert!(cut.mesh(preview.byte_length, 1).is_err());
                    "prepared"
                }
                wire::EmbossReply::Refused(_) => "refused",
            };
            cuts.insert(name, cut);
            kind.to_owned()
        } else {
            let kind = if let Some(request) = step["stage"].as_str() {
                let request = wire::decode_emboss_stage(request).unwrap();
                let outcome = match session.stage_emboss(&cuts[&name], &request) {
                    Ok(id) => {
                        let result = run(
                            &mut session,
                            &mut sequence,
                            json!({"executeStaged":{"stagedId":id}}),
                        );
                        match (
                            result["acknowledged"]["changed"].as_bool(),
                            result["error"].as_str(),
                        ) {
                            (Some(true), _) => "applied",
                            (Some(false), _) => "unchanged",
                            (None, Some(error)) => error,
                            _ => panic!("step {i}: {result}"),
                        }
                        .to_owned()
                    }
                    Err(wire::SessionError::Stale) => "stale".to_owned(),
                    Err(wire::SessionError::InvalidRequest) => "invalidRequest".to_owned(),
                    Err(wire::SessionError::ResourceLimit) => "resourceLimit".to_owned(),
                    Err(error) => panic!("step {i}: {error:?}"),
                };
                assert_eq!(outcome, step["outcome"].as_str().unwrap(), "step {i}");
                outcome
            } else {
                let direction = step["history"].as_str().unwrap();
                let guard =
                    run(&mut session, &mut sequence, json!({"query":{}}))["acknowledged"]["guard"]
                        .clone();
                let result = run(&mut session, &mut sequence, json!({ direction: guard }));
                assert!(result.get("acknowledged").is_some(), "step {i}: {result}");
                direction.to_owned()
            };
            let snapshot = session.snapshot();
            assert_eq!(
                snapshot.revision(),
                step["revision"].as_u64().unwrap(),
                "step {i}"
            );
            assert_eq!(snapshot.hash(), step["hash"].as_str().unwrap(), "step {i}");
            assert_eq!(
                session
                    .history()
                    .undo_label
                    .map(|label| label.units().to_vec()),
                step["undoLabel"]
                    .as_array()
                    .map(|_| units(&step["undoLabel"])),
                "step {i}"
            );
            kind
        };
        *counts.entry(kind).or_default() += 1;
    }
    assert_eq!(
        counts,
        BTreeMap::from(
            [
                ("prepared", 21),
                ("refused", 8),
                ("applied", 3),
                ("commandFailed", 3),
                ("invalidRequest", 2),
                ("undo", 2),
                ("redo", 1),
            ]
            .map(|(k, v)| (k.to_owned(), v))
        )
    );
}

fn synthetic_sfnt_with_glyphs() -> Vec<u8> {
    // Use a real font already verified by the emboss-font corpus (`emboss-font-vectors.json`).
    let font_fixture: Value = serde_json::from_str(include_str!(
        "../../../../testdata/cross-platform/emboss-font-vectors.json"
    ))
    .unwrap();
    let b64 = font_fixture["fonts"][0]["bytes"].as_str().unwrap();
    let val = |c: u8| -> u32 {
        match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => panic!("base64 {c}"),
        }
        .into()
    };
    let mut out = Vec::new();
    for chunk in b64.trim_end_matches('=').as_bytes().chunks(4) {
        let word = chunk
            .iter()
            .enumerate()
            .fold(0u32, |w, (i, &c)| w | (val(c) << (18 - 6 * i)));
        out.extend(&word.to_be_bytes()[1..chunk.len()]);
    }
    out
}

fn cylinder_asset(radius_mm: f64, half_length_mm: f64, slices: usize) -> (String, Vec<u8>) {
    // Horizontal cylinder along Y: x^2 + z^2 = radius_mm^2, y in [-half_length_mm, +half_length_mm].
    let mut positions: Vec<f64> = Vec::new();
    let mut indices: Vec<u32> = Vec::new();
    for i in 0..=slices {
        let angle = std::f64::consts::TAU * (i as f64 / slices as f64);
        positions.extend_from_slice(&[
            radius_mm * angle.cos(),
            -half_length_mm,
            radius_mm * angle.sin(),
        ]);
        positions.extend_from_slice(&[
            radius_mm * angle.cos(),
            half_length_mm,
            radius_mm * angle.sin(),
        ]);
    }
    for i in 0..slices {
        let a = (i * 2) as u32;
        let b = (i * 2 + 1) as u32;
        let c = ((i + 1) * 2) as u32;
        let d = ((i + 1) * 2 + 1) as u32;
        // Outward winding so top arc (+Z) has +Z normals.
        indices.extend_from_slice(&[a, c, d, a, d, b]);
    }
    let payload = orcaxr_project::mesh::encode(
        orcaxr_project::mesh::EncodeOptions {
            id: orcaxr_project::ids::AssetId::try_from_str("import:asset:cylinder").unwrap(),
            source_filename: None,
            provenance: None,
            metadata_bytes: usize::MAX,
        },
        orcaxr_project::mesh::Coordinates::Float64(&positions),
        Some(&indices),
        orcaxr_project::mesh::Limits {
            asset_bytes: usize::MAX,
            vertices: usize::MAX,
            indices: usize::MAX,
        },
        || false,
    )
    .unwrap();
    let mut desc_bytes = Vec::new();
    payload.descriptor.write_canonical(&mut desc_bytes).unwrap();
    (String::from_utf8(desc_bytes).unwrap(), payload.bytes)
}

#[test]
fn surface_conforming_emboss_is_watertight_on_curved_cylinder() {
    let f = fixture();
    let mut assets = AssetRepository::new();
    for asset in f["assets"].as_array().unwrap() {
        assets
            .put(
                &parse(asset["descriptorJson"].as_str().unwrap()).unwrap(),
                &bytes(asset),
            )
            .unwrap();
    }
    let (cyl_desc_json, cyl_bytes) = cylinder_asset(25.0, 30.0, 64);
    assets
        .put(&parse(&cyl_desc_json).unwrap(), &cyl_bytes)
        .unwrap();

    // Swap first object's model volume assetId to our curved R=25 cylinder.
    let mut cyl_state_val: serde_json::Value =
        serde_json::from_str(f["stateJson"].as_str().unwrap()).unwrap();
    let object_id_units = cyl_state_val["plates"][0]["objects"][0]["id"].clone();
    cyl_state_val["sourceAssets"]
        .as_array_mut()
        .unwrap()
        .push(serde_json::from_str(&cyl_desc_json).unwrap());
    cyl_state_val["plates"][0]["objects"][0]["volumes"][0]["source"]["assetId"] =
        json!("import:asset:cylinder");
    cyl_state_val["plates"][0]["objects"][0]["volumes"][0]["source"]["triangleCount"] = json!(128);
    let cyl_state = ProjectState::from_value(parse(&cyl_state_val.to_string()).unwrap()).unwrap();
    let cyl_project =
        ValidatedProject::new(ProjectData::new(cyl_state).unwrap(), &mut utc()).unwrap();
    let session = ProjectSession::new(
        cyl_project,
        SelectionStore::default(),
        assets,
        utc(),
        HistoryOptions {
            max_entries: 100,
            max_estimated_bytes: 32 * 1024 * 1024,
        },
        NONCE,
    )
    .unwrap();

    let font_read = emboss::font::read(
        &wire::EmbossFontRequest { collection: 0.0 },
        synthetic_sfnt_with_glyphs(),
    );
    let font = font_read.font().expect("fixture font parses");
    let object_id: Vec<u16> = object_id_units.as_str().unwrap().encode_utf16().collect();

    let make_req = |boldness_mm: f64, use_surface: bool, per_glyph: bool, tx: f64| {
        wire::EmbossSessionTextRequest {
            object_id: wire::OptionalId::Value(object_id.clone()),
            exclude_volume_id: wire::OptionalId::Absent(wire::Empty {}),
            transform: wire::OptionalTransform::Value(wire::Transform {
                translation_mm: [tx, 0.0, 0.0].to_vec(),
                rotation: [0.0, 0.0, 0.0, 1.0].to_vec(),
                scale: [1.0, 1.0, 1.0].to_vec(),
            }),
            configuration: wire::EmbossConfiguration {
                text: "AOA".encode_utf16().collect(),
                style_name: "Regular".encode_utf16().collect(),
                font_descriptor: "Test".encode_utf16().collect(),
                font_descriptor_type: "ttf".encode_utf16().collect(),
                font: wire::EmbossFontProperty {
                    char_gap_mm: 1.0,
                    line_gap_mm: 0.0,
                    line_height_mm: 10.0,
                    boldness_mm,
                    skew: 0.0,
                    per_glyph,
                    horizontal: wire::EmbossHorizontalAlign::Center,
                    vertical: wire::EmbossVerticalAlign::Center,
                    collection: 0.0,
                },
                projection: wire::EmbossProjection {
                    depth_mm: 2.0,
                    use_surface,
                },
                family: wire::OptionalText::Absent(wire::Empty {}),
                face_name: wire::OptionalText::Absent(wire::Empty {}),
                style: wire::OptionalText::Absent(wire::Empty {}),
                weight: wire::OptionalText::Absent(wire::Empty {}),
            },
        }
    };

    // 1. Curved useSurface + boldness + perGlyph produces watertight closed solid.
    let curved = session
        .prepare_emboss_text(font, &make_req(0.2, true, true, 0.0))
        .unwrap();
    let wire::EmbossReply::Prepared(preview) = curved.reply() else {
        panic!("expected prepared curved emboss, got {:?}", curved.reply());
    };
    assert_eq!(preview.open_edge_count, 0);
    assert_eq!(preview.coincident_edge_count, 0);
    assert!(preview.triangle_count > 100);

    // 2. Use-surface without perGlyph conforms to curved cylinder Z variation.
    let conformed = session
        .prepare_emboss_text(font, &make_req(0.0, true, false, 0.0))
        .unwrap();
    let wire::EmbossReply::Prepared(conf_prev) = conformed.reply() else {
        panic!("expected conformed emboss, got {:?}", conformed.reply());
    };
    assert_eq!(conf_prev.open_edge_count, 0);
    assert_eq!(conf_prev.coincident_edge_count, 0);
    // Verify conformal Z follows the cylinder curvature (vertices aren't flat at z=0).
    let mesh_bytes = conformed.mesh(0, conf_prev.byte_length).unwrap();
    let float_count = conf_prev.vertex_count as usize * 3;
    let mut min_z = f32::INFINITY;
    let mut max_z = f32::NEG_INFINITY;
    for v_idx in 0..conf_prev.vertex_count as usize {
        let z_off = (v_idx * 3 + 2) * 4;
        if z_off + 4 <= float_count * 4 && z_off + 4 <= mesh_bytes.len() {
            let z = f32::from_le_bytes(mesh_bytes[z_off..z_off + 4].try_into().unwrap());
            min_z = min_z.min(z);
            max_z = max_z.max(z);
        }
    }
    assert!(
        max_z > 24.5 && min_z < 24.5,
        "expected curved Z near R=25mm, got [{min_z}, {max_z}]"
    );

    // 3. Out-of-range boldness > 2.0 mm is refused.
    let bad_bold = session
        .prepare_emboss_text(font, &make_req(2.5, true, false, 0.0))
        .unwrap();
    assert!(matches!(
        bad_bold.reply(),
        wire::EmbossReply::Refused(wire::EmbossRefusal {
            code: wire::EmbossRefusalCode::InvalidConfiguration,
            ..
        })
    ));

    // 4. Text completely outside target silhouette refuses with InvalidConfiguration.
    let off_target = session
        .prepare_emboss_text(font, &make_req(0.0, true, false, 200.0))
        .unwrap();
    assert!(matches!(
        off_target.reply(),
        wire::EmbossReply::Refused(wire::EmbossRefusal {
            code: wire::EmbossRefusalCode::InvalidConfiguration,
            ..
        })
    ));
}
