#![recursion_limit = "256"]

#[allow(dead_code)]
#[path = "support/canonical_complete.rs"]
mod support;

use orcaxr_archive::{Archive, ZipLimits, canonical::CanonicalArchiveSource, package};
use orcaxr_contracts::canonical::parse;
use orcaxr_project::{
    assets::{AssetLease, AssetPayload},
    ids::AssetId,
    mesh,
    model::{Decode, ProjectData, ProjectState},
    parametric::{
        PARAMETRIC_BINDING_KEY, PARAMETRIC_BODY_TAG_KEY, check_parametric_conflicts,
        read_parametric_binding, read_volume_body_tag,
    },
    validation::{TimestampPolicy, V8Timestamps, ValidatedProject, timestamp},
};
use serde_json::{Value as Json, json};
use std::io::Cursor;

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

#[test]
fn inline_parametric_binding_roundtrips_through_3mf_without_extension_warnings() {
    let (pos, idx) = box_mesh([0.0, 0.0, 0.0], [40.0, 20.0, 8.0]);
    let asset_id = AssetId::try_from_str("33333333-3333-4333-8333-000000000099").unwrap();
    let encoded = mesh::encode(
        mesh::EncodeOptions {
            id: asset_id,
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

    let state_json = json!({
        "schemaVersion": 1,
        "id": "324e21ba-312f-42c8-a131-6cd33a2da2a3",
        "name": "Parametric 3MF Roundtrip",
        "createdAt": "2026-07-17T00:00:00.000Z",
        "updatedAt": "2026-07-17T00:00:00.000Z",
        "activePlateId": "078bfd75-9aa9-410f-816e-690593e4a91f",
        "config": { "layer_height": 0.2 },
        "customGcode": [],
        "extensionBlobs": [],
        "thumbnails": [],
        "sourceAssets": [desc_json],
        "printer": { "profileId": "snapmaker-u1", "toolCount": 1 },
        "filaments": {
            "physical": [{
                "id": "0c792039-0d6d-4a46-93e8-2bbf4ca9af1e",
                "name": "PLA",
                "material": "PLA",
                "color": "#ff0000",
                "toolId": 0,
                "enabled": true,
                "config": {}
            }],
            "mixed": []
        },
        "plates": [{
            "id": "078bfd75-9aa9-410f-816e-690593e4a91f",
            "name": "Plate 1",
            "order": 0,
            "printable": true,
            "config": {},
            "objects": [{
                "id": "60c4270b-c049-442a-8313-7564f4cad7cf",
                "name": "Parametric Box",
                "filamentId": "0c792039-0d6d-4a46-93e8-2bbf4ca9af1e",
                "config": {},
                "instances": [{
                    "id": "11111111-1111-4111-8111-000000000001",
                    "printable": true,
                    "transform": { "translationMm": [50, 50, 0], "rotation": [0, 0, 0, 1], "scale": [1, 1, 1] }
                }],
                "layerRanges": [],
                "volumes": [{
                    "id": "22222222-2222-4222-8222-000000000001",
                    "name": "Body",
                    "role": "model",
                    "config": {},
                    "transform": { "translationMm": [0, 0, 0], "rotation": [0, 0, 0, 1], "scale": [1, 1, 1] },
                    "source": { "assetId": "33333333-3333-4333-8333-000000000099", "triangleCount": 12, "topologyRevision": 0 },
                    "annotations": {
                        "topologyRevision": 0,
                        "color": [],
                        "support": [],
                        "seam": [],
                        "fuzzySkin": [],
                        "brim": []
                    },
                    "extensionData": {
                        PARAMETRIC_BODY_TAG_KEY: "main"
                    }
                }],
                "extensionData": {
                    PARAMETRIC_BINDING_KEY: {
                        "schemaVersion": 1,
                        "recipeHash": "cafebabe",
                        "recipe": {
                            "schemaVersion": 1,
                            "units": "mm",
                            "upAxis": "Z",
                            "nodes": [{ "id": "b", "op": "box", "size": [40, 20, 8] }],
                            "outputs": [{ "bodyTag": "main", "node": "b" }]
                        },
                        "bakedVolumes": [{
                            "bodyTag": "main",
                            "assetId": "33333333-3333-4333-8333-000000000099",
                            "assetDigest": digest,
                            "topologyRevision": 0,
                            "role": "model"
                        }]
                    }
                }
            }]
        }]
    });

    let state = ProjectState::from_value(parse(&state_json.to_string()).unwrap()).unwrap();
    let project = ValidatedProject::new(ProjectData::new(state).unwrap(), &mut utc()).unwrap();
    let lease = AssetLease::from_payload(AssetPayload {
        descriptor: encoded.descriptor,
        bytes: encoded.bytes,
    })
    .unwrap();

    let mut output = Cursor::new(Vec::new());
    let receipt = package::write(
        &project,
        vec![lease],
        &mut output,
        support::package_support::limits(),
        || false,
    )
    .expect("3MF write must succeed");
    assert!(
        !receipt
            .warnings
            .iter()
            .any(|w| matches!(w, package::Warning::Extensions)),
        "Inline ProjectObject::extension_data must produce zero Warning::Extensions"
    );

    // Reopen .3mf archive without running any CAD evaluator
    output.set_position(0);
    let archive = Archive::open(output, ZipLimits::default(), || false).unwrap();
    let decoded =
        CanonicalArchiveSource::decode(archive, support::input_limits(), &mut utc(), || false)
            .unwrap()
            .complete(support::limits(), &mut utc(), || false)
            .unwrap();

    let reopened = decoded.project().state();
    assert_eq!(reopened.plates[0].objects.len(), 1);
    let obj = &reopened.plates[0].objects[0];
    let binding =
        read_parametric_binding(obj).expect("parametric binding must survive 3MF roundtrip");
    assert_eq!(binding.recipe_hash, "cafebabe");
    assert_eq!(
        read_volume_body_tag(&obj.volumes[0]).as_deref(),
        Some("main")
    );
    assert!(
        !check_parametric_conflicts(reopened, obj).has_conflicts,
        "Unmodified round-tripped parametric object must have zero conflicts"
    );
}
