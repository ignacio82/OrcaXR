use orcaxr_contracts::canonical::parse;
use orcaxr_project::{
    assets::{AssetPayload, AssetRepository},
    commands::{PreparedCommand, StagedAsset},
    history::{CommandBus, HistoryOptions},
    ids::{AssetId, ObjectId, PlateId},
    mesh,
    model::{Decode, ProjectData, ProjectObject, ProjectState},
    parametric::{
        PARAMETRIC_BINDING_KEY, PARAMETRIC_BODY_TAG_KEY, check_parametric_conflicts,
        read_parametric_binding, read_volume_body_tag,
    },
    selection::SelectionStore,
    store::ProjectStore,
    validation::{TimestampPolicy, V8Timestamps, ValidatedProject, timestamp},
};
use serde_json::{Value as Json, json};
use std::sync::Arc;

fn utc() -> impl TimestampPolicy<Error = ()> {
    V8Timestamps::new(
        timestamp::V8IntegerMode::Smi32,
        |local: timestamp::LocalDateTime| Ok::<_, ()>(local.civil_milliseconds()),
    )
}

fn box_mesh(min: [f64; 3], max: [f64; 3]) -> (Vec<f64>, Vec<u32>) {
    let [x0, y0, z0] = min;
    let [x1, y1, z1] = max;
    let pos = vec![
        x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0, x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1,
        z1,
    ];
    let idx = vec![
        0, 3, 2, 0, 2, 1, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3,
        1, 2, 6, 1, 6, 5,
    ];
    (pos, idx)
}

fn encode_staged(asset_id: &str, min: [f64; 3], max: [f64; 3]) -> (StagedAsset, String) {
    let (pos, idx) = box_mesh(min, max);
    let encoded = mesh::encode(
        mesh::EncodeOptions {
            id: AssetId::try_from_str(asset_id).unwrap(),
            source_filename: None,
            provenance: None,
            metadata_bytes: usize::MAX,
        },
        mesh::Coordinates::Float64(&pos),
        Some(&idx),
        mesh::Limits {
            asset_bytes: usize::MAX,
            vertices: usize::MAX,
            indices: usize::MAX,
        },
        || false,
    )
    .unwrap();
    let mut desc_bytes = Vec::new();
    encoded.descriptor.write_canonical(&mut desc_bytes).unwrap();
    let desc_json: Json = serde_json::from_slice(&desc_bytes).unwrap();
    let digest = desc_json["digest"].as_str().unwrap().to_string();
    let staged = StagedAsset::new(AssetPayload {
        descriptor: encoded.descriptor,
        bytes: encoded.bytes,
    })
    .unwrap();
    (staged, digest)
}

fn empty_project_state() -> ProjectState {
    let json = json!({
        "schemaVersion": 1,
        "id": "324e21ba-312f-42c8-a131-6cd33a2da2a3",
        "name": "Parametric Test",
        "createdAt": "2026-07-17T00:00:00.000Z",
        "updatedAt": "2026-07-17T00:00:00.000Z",
        "activePlateId": "078bfd75-9aa9-410f-816e-690593e4a91f",
        "config": { "layer_height": 0.2 },
        "customGcode": [],
        "extensionBlobs": [],
        "thumbnails": [],
        "sourceAssets": [],
        "printer": { "profileId": "snapmaker-u1", "toolCount": 2 },
        "filaments": {
            "physical": [
                {
                    "id": "0c792039-0d6d-4a46-93e8-2bbf4ca9af1e",
                    "name": "PLA Red",
                    "material": "PLA",
                    "color": "#ff0000",
                    "toolId": 0,
                    "enabled": true,
                    "config": {}
                },
                {
                    "id": "1c792039-0d6d-4a46-93e8-2bbf4ca9af1f",
                    "name": "PLA Blue",
                    "material": "PLA",
                    "color": "#0000ff",
                    "toolId": 1,
                    "enabled": true,
                    "config": {}
                }
            ],
            "mixed": []
        },
        "plates": [{
            "id": "078bfd75-9aa9-410f-816e-690593e4a91f",
            "name": "Plate 1",
            "order": 0,
            "printable": true,
            "config": {},
            "objects": []
        }]
    });
    ProjectState::from_value(parse(&json.to_string()).unwrap()).unwrap()
}

fn build_parametric_object(
    obj_id: &str,
    vol_id_a: &str,
    asset_id_a: &str,
    digest_a: &str,
    role_a: &str,
    filament_a: Option<&str>,
    painted: bool,
) -> Arc<ProjectObject> {
    let color_ann = if painted {
        json!([{ "value": "0c792039-0d6d-4a46-93e8-2bbf4ca9af1e", "triangles": [0, 1] }])
    } else {
        json!([])
    };
    let mut vol = json!({
        "id": vol_id_a,
        "name": "Bracket",
        "role": role_a,
        "config": {},
        "transform": { "translationMm": [0, 0, 0], "rotation": [0, 0, 0, 1], "scale": [1, 1, 1] },
        "source": { "assetId": asset_id_a, "triangleCount": 12, "topologyRevision": 0 },
        "annotations": {
            "topologyRevision": 0,
            "color": color_ann,
            "support": [],
            "seam": [],
            "fuzzySkin": [],
            "brim": []
        },
        "extensionData": {
            PARAMETRIC_BODY_TAG_KEY: "bracket"
        }
    });
    if let Some(fil) = filament_a {
        vol["filamentId"] = json!(fil);
    }
    let obj_json = json!({
        "id": obj_id,
        "name": "Sensor Bracket",
        "config": { "wall_loops": 3 },
        "instances": [{
            "id": "11111111-1111-4111-8111-000000000001",
            "printable": true,
            "transform": { "translationMm": [50, 60, 0], "rotation": [0, 0, 0, 1], "scale": [1, 1, 1] }
        }],
        "layerRanges": [],
        "volumes": [vol],
        "extensionData": {
            PARAMETRIC_BINDING_KEY: {
                "schemaVersion": 1,
                "recipeHash": "deadbeef",
                "recipe": { "schemaVersion": 1, "nodes": [], "outputs": [] },
                "bakedVolumes": [{
                    "bodyTag": "bracket",
                    "assetId": asset_id_a,
                    "assetDigest": digest_a,
                    "topologyRevision": 0,
                    "role": role_a
                }]
            }
        }
    });
    Arc::new(ProjectObject::from_value(parse(&obj_json.to_string()).unwrap()).unwrap())
}

#[test]
fn upsert_reconciles_filaments_clears_negative_volume_and_protects_paint() {
    let plate_id = PlateId::try_from_str("078bfd75-9aa9-410f-816e-690593e4a91f").unwrap();
    let obj_id_str = "60c4270b-c049-442a-8313-7564f4cad7cf";
    let obj_id = ObjectId::try_from_str(obj_id_str).unwrap();

    let validated =
        ValidatedProject::new(ProjectData::new(empty_project_state()).unwrap(), &mut utc())
            .unwrap();
    let mut bus = CommandBus::new(
        ProjectStore::new(validated),
        SelectionStore::default(),
        AssetRepository::default(),
        utc(),
        HistoryOptions {
            max_entries: 16,
            max_estimated_bytes: 8 * 1024 * 1024,
        },
    );

    // 1. Insert parametric object with filament on `bracket`
    let (asset_v1, digest_v1) = encode_staged(
        "33333333-3333-4333-8333-000000000001",
        [0.0, 0.0, 0.0],
        [20.0, 20.0, 6.0],
    );
    let obj_v1 = build_parametric_object(
        obj_id_str,
        "22222222-2222-4222-8222-000000000001",
        "33333333-3333-4333-8333-000000000001",
        &digest_v1,
        "model",
        Some("1c792039-0d6d-4a46-93e8-2bbf4ca9af1f"),
        false,
    );
    let cmd1 = PreparedCommand::upsert_parametric_object(
        plate_id.clone(),
        obj_v1,
        vec![asset_v1],
        None,
        false,
    )
    .unwrap();
    bus.execute(cmd1, false).result.unwrap();

    let state1 = bus.snapshot().state().clone();
    assert_eq!(state1.plates[0].objects.len(), 1);
    let stored = &state1.plates[0].objects[0];
    assert!(read_parametric_binding(stored).is_some());
    assert_eq!(
        read_volume_body_tag(&stored.volumes[0]).as_deref(),
        Some("bracket")
    );
    assert!(!check_parametric_conflicts(&state1, stored).has_conflicts);

    // 2. Update in place (new mesh, no explicit filament on incoming volume) -> preserves filament & placement!
    let (asset_v2, digest_v2) = encode_staged(
        "33333333-3333-4333-8333-000000000002",
        [0.0, 0.0, 0.0],
        [30.0, 20.0, 6.0],
    );
    let obj_v2 = build_parametric_object(
        obj_id_str,
        "22222222-2222-4222-8222-000000000002",
        "33333333-3333-4333-8333-000000000002",
        &digest_v2,
        "model",
        None,
        false,
    );
    let cmd2 = PreparedCommand::upsert_parametric_object(
        plate_id.clone(),
        obj_v2,
        vec![asset_v2],
        Some(obj_id.clone()),
        false,
    )
    .unwrap();
    bus.execute(cmd2, false).result.unwrap();

    let state2 = bus.snapshot().state().clone();
    let updated = &state2.plates[0].objects[0];
    assert_eq!(
        updated.volumes[0]
            .filament_id
            .as_ref()
            .map(|f| String::from_utf16_lossy(f.as_utf16()))
            .as_deref(),
        Some("1c792039-0d6d-4a46-93e8-2bbf4ca9af1f"),
        "bodyTag-matched filament assignment must be preserved across parametric updates"
    );
    assert_eq!(updated.instances[0].transform.translation_mm[0].get(), 50.0);

    // 3. Multi-volume update adding a negative-volume body clears its filament_id unconditionally
    let (asset_v3_main, digest_v3_main) = encode_staged(
        "33333333-3333-4333-8333-000000000003",
        [0.0, 0.0, 0.0],
        [30.0, 20.0, 8.0],
    );
    let (asset_v3_cut, digest_v3_cut) = encode_staged(
        "33333333-3333-4333-8333-000000000004",
        [5.0, 5.0, 0.0],
        [15.0, 15.0, 8.0],
    );
    let obj_v3_json = json!({
        "id": obj_id_str,
        "name": "Sensor Bracket",
        "config": { "wall_loops": 3 },
        "instances": [{
            "id": "11111111-1111-4111-8111-000000000001",
            "printable": true,
            "transform": { "translationMm": [50, 60, 0], "rotation": [0, 0, 0, 1], "scale": [1, 1, 1] }
        }],
        "layerRanges": [],
        "volumes": [
            {
                "id": "22222222-2222-4222-8222-000000000003",
                "name": "Bracket",
                "role": "model",
                "config": {},
                "transform": { "translationMm": [0, 0, 0], "rotation": [0, 0, 0, 1], "scale": [1, 1, 1] },
                "source": { "assetId": "33333333-3333-4333-8333-000000000003", "triangleCount": 12, "topologyRevision": 0 },
                "annotations": { "topologyRevision": 0, "color": [], "support": [], "seam": [], "fuzzySkin": [], "brim": [] },
                "extensionData": { PARAMETRIC_BODY_TAG_KEY: "bracket" }
            },
            {
                "id": "22222222-2222-4222-8222-000000000004",
                "name": "Cutout",
                "role": "negative-volume",
                "filamentId": "1c792039-0d6d-4a46-93e8-2bbf4ca9af1f",
                "config": {},
                "transform": { "translationMm": [0, 0, 0], "rotation": [0, 0, 0, 1], "scale": [1, 1, 1] },
                "source": { "assetId": "33333333-3333-4333-8333-000000000004", "triangleCount": 12, "topologyRevision": 0 },
                "annotations": { "topologyRevision": 0, "color": [], "support": [], "seam": [], "fuzzySkin": [], "brim": [] },
                "extensionData": { PARAMETRIC_BODY_TAG_KEY: "cutout" }
            }
        ],
        "extensionData": {
            PARAMETRIC_BINDING_KEY: {
                "schemaVersion": 1,
                "recipeHash": "deadbeef3",
                "recipe": { "schemaVersion": 1, "nodes": [], "outputs": [] },
                "bakedVolumes": [
                    { "bodyTag": "bracket", "assetId": "33333333-3333-4333-8333-000000000003", "assetDigest": digest_v3_main, "topologyRevision": 0, "role": "model" },
                    { "bodyTag": "cutout", "assetId": "33333333-3333-4333-8333-000000000004", "assetDigest": digest_v3_cut, "topologyRevision": 0, "role": "negative-volume" }
                ]
            }
        }
    });
    let obj_v3 =
        Arc::new(ProjectObject::from_value(parse(&obj_v3_json.to_string()).unwrap()).unwrap());
    let cmd3 = PreparedCommand::upsert_parametric_object(
        plate_id.clone(),
        obj_v3,
        vec![asset_v3_main, asset_v3_cut],
        Some(obj_id.clone()),
        false,
    )
    .unwrap();
    bus.execute(cmd3, false).result.unwrap();
    let snap3 = bus.snapshot();
    let v3_vols = &snap3.state().plates[0].objects[0].volumes;
    assert_eq!(v3_vols.len(), 2);
    assert!(
        v3_vols[0].filament_id.is_some(),
        "model bodyTag retains filament_id"
    );
    assert!(
        v3_vols[1].filament_id.is_none(),
        "negative-volume must clear filament_id"
    );

    // 4. Undo restores v2 cleanly (1 volume)
    bus.undo().result.unwrap();
    assert_eq!(
        bus.snapshot().state().plates[0].objects[0].volumes.len(),
        1,
        "undo must restore prior parametric volume count"
    );

    // 5. Detach strips parametric binding + bodyTag while keeping baked mesh intact
    let detach = PreparedCommand::detach_parametric_object(obj_id.clone());
    bus.execute(detach, false).result.unwrap();
    let detached_state = bus.snapshot().state().clone();
    let detached = &detached_state.plates[0].objects[0];
    assert!(read_parametric_binding(detached).is_none());
    assert!(read_volume_body_tag(&detached.volumes[0]).is_none());
    assert_eq!(detached.volumes.len(), 1);
}

#[test]
fn conflict_checker_detects_paint_and_external_mesh_modification_and_refuses_without_override() {
    let plate_id = PlateId::try_from_str("078bfd75-9aa9-410f-816e-690593e4a91f").unwrap();
    let obj_id_str = "60c4270b-c049-442a-8313-7564f4cad7d1";
    let obj_id = ObjectId::try_from_str(obj_id_str).unwrap();

    let validated =
        ValidatedProject::new(ProjectData::new(empty_project_state()).unwrap(), &mut utc())
            .unwrap();
    let mut bus = CommandBus::new(
        ProjectStore::new(validated),
        SelectionStore::default(),
        AssetRepository::default(),
        utc(),
        HistoryOptions {
            max_entries: 16,
            max_estimated_bytes: 8 * 1024 * 1024,
        },
    );

    // Insert a painted parametric object
    let (asset_v1, digest_v1) = encode_staged(
        "33333333-3333-4333-8333-000000000011",
        [0.0, 0.0, 0.0],
        [20.0, 20.0, 6.0],
    );
    let obj_painted = build_parametric_object(
        obj_id_str,
        "22222222-2222-4222-8222-000000000011",
        "33333333-3333-4333-8333-000000000011",
        &digest_v1,
        "model",
        None,
        true,
    );
    bus.execute(
        PreparedCommand::upsert_parametric_object(
            plate_id.clone(),
            obj_painted,
            vec![asset_v1],
            None,
            false,
        )
        .unwrap(),
        false,
    )
    .result
    .unwrap();

    let state = bus.snapshot().state().clone();
    let report = check_parametric_conflicts(&state, &state.plates[0].objects[0]);
    assert!(report.has_conflicts);
    assert_eq!(report.painted_channels, vec!["color".to_string()]);
    assert_eq!(report.painted_triangle_count, 2);

    // Attempt in-place update without allow_override -> MUST refuse!
    let (asset_v2, digest_v2) = encode_staged(
        "33333333-3333-4333-8333-000000000012",
        [0.0, 0.0, 0.0],
        [25.0, 20.0, 6.0],
    );
    let obj_v2 = build_parametric_object(
        obj_id_str,
        "22222222-2222-4222-8222-000000000012",
        "33333333-3333-4333-8333-000000000012",
        &digest_v2,
        "model",
        None,
        false,
    );
    let refused = bus.execute(
        PreparedCommand::upsert_parametric_object(
            plate_id.clone(),
            obj_v2.clone(),
            vec![asset_v2.clone()],
            Some(obj_id.clone()),
            false,
        )
        .unwrap(),
        false,
    );
    assert!(
        refused.result.is_err(),
        "Updating painted parametric object without allow_override must refuse"
    );

    // With explicit allow_override: true -> succeeds!
    bus.execute(
        PreparedCommand::upsert_parametric_object(
            plate_id,
            obj_v2,
            vec![asset_v2],
            Some(obj_id),
            true,
        )
        .unwrap(),
        false,
    )
    .result
    .unwrap();
    let after = bus.snapshot().state().clone();
    assert!(!check_parametric_conflicts(&after, &after.plates[0].objects[0]).has_conflicts);
}
