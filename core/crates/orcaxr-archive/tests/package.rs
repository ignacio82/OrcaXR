#[path = "support/package.rs"]
mod support;
#[path = "support/package_warnings.rs"]
mod warning_text;
use orcaxr_archive::{Archive, ZipLimits, package};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, io::Cursor};
#[test]
fn complete_packages_match_all_independent_browser_members_and_refusals() {
    let sources = support::sources();
    let references = support::references();
    let mut mismatches = vec![];
    let mut accepted = 0;
    let mut refused = 0;
    for row in references["cases"].as_array().unwrap() {
        let input = &sources[row["source"].as_str().unwrap()]["cases"]
            [row["index"].as_u64().unwrap() as usize];
        let (project, assets) = support::input(input);
        let mut output = Cursor::new(vec![]);
        let result = package::write(&project, assets, &mut output, support::limits(), || false);
        if row.get("error").is_some() {
            refused += 1;
            if result.is_ok() {
                mismatches.push(format!(
                    "{} {}: native accepted browser refusal",
                    row["source"], row["name"]
                ));
            }
            continue;
        }
        let receipt = match result {
            Ok(r) => r,
            Err(e) => {
                mismatches.push(format!("{} {}: {e:?}", row["source"], row["name"]));
                continue;
            }
        };
        assert_eq!(receipt.zip.bytes, output.get_ref().len() as u64);
        let warnings = warning_text::render(project.state(), &receipt.warnings);
        let expected_warnings = warning_text::expected(project.state(), &row["warnings"]);
        if warnings != expected_warnings {
            mismatches.push(format!(
                "{} {}: warning inventory differs: {} native, {} browser",
                row["source"],
                row["name"],
                warnings.len(),
                expected_warnings.len()
            ));
        }
        let mut archive = Archive::open(output, ZipLimits::default(), || false).unwrap();
        let expected: BTreeMap<_, _> = row["members"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| (v["path"].as_str().unwrap(), v))
            .collect();
        if archive.entries().len() != expected.len() {
            mismatches.push(format!("{}: member count", row["name"]));
            continue;
        }
        for i in 0..archive.entries().len() {
            let path = archive.entries()[i].path().to_owned();
            let mut bytes = vec![];
            archive.read_entry(i, &mut bytes, || false).unwrap();
            let Some(want) = expected.get(path.as_str()) else {
                mismatches.push(format!("{}: unexpected {path}", row["name"]));
                continue;
            };
            if bytes.len() as u64 != want["bytes"].as_u64().unwrap()
                || format!("{:x}", Sha256::digest(&bytes)) != want["sha256"].as_str().unwrap()
            {
                mismatches.push(format!(
                    "{} {}: member differs: {path}",
                    row["source"], row["name"]
                ));
            }
        }
        accepted += 1;
    }
    assert!(
        mismatches.is_empty(),
        "{} mismatches:\n{}",
        mismatches.len(),
        mismatches.join("\n")
    );
    assert_eq!(
        accepted + refused,
        references["cases"].as_array().unwrap().len()
    );
}

#[test]
fn auxiliaries_files_and_empty_folders_round_trip_through_3mf_package() {
    use orcaxr_archive::canonical::{CanonicalArchiveSource, CompleteLimits};
    use orcaxr_contracts::project_intent_types as wire;
    use orcaxr_project::{
        assets::AssetRepository,
        auxiliaries::{MAX_AUXILIARY_TOTAL_BYTES, export_auxiliary, list_auxiliaries},
        export::ExportCapture,
        history::HistoryOptions,
        ingress::{ProjectInputLimits, json::JsonLimits},
        selection::SelectionStore,
        session::{ProjectSession, StagingLimits, Submission},
        validation::{TimestampPolicy, V8Timestamps, timestamp},
    };
    use serde_json::{Value as Json, json};

    fn utf16(text: &str) -> Vec<u16> {
        text.encode_utf16().collect()
    }
    fn utc() -> impl TimestampPolicy<Error = ()> {
        V8Timestamps::new(
            timestamp::V8IntegerMode::Smi32,
            |v: timestamp::LocalDateTime| Ok(v.civil_milliseconds()),
        )
    }
    const NONCE: [u32; 4] = [0, 1, 2147483648, 4294967295];
    fn run<P: TimestampPolicy>(session: &mut ProjectSession<P>, seq: &mut u64, op: Json) -> Json {
        *seq += 1;
        let sub = session.submit(
            &json!({"protocolVersion":1,"generation":NONCE,"requestId":seq,"operation":op})
                .to_string(),
        );
        let resp = match sub {
            Submission::Ready(r) => r,
            Submission::Queued { .. } => session.run_next().unwrap(),
        };
        serde_json::from_str::<Json>(resp.wire()).unwrap()["result"].clone()
    }

    let sources = support::sources();
    let references = support::references();
    let first = references["cases"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r.get("error").is_none())
        .unwrap();
    let row = &sources[first["source"].as_str().unwrap()]["cases"]
        [first["index"].as_u64().unwrap() as usize];
    let (project, leases) = support::input(row);
    let mut repo = AssetRepository::new();
    for lease in leases {
        repo.put_lease(&lease).unwrap();
    }
    let mut session = ProjectSession::new(
        project,
        SelectionStore::default(),
        repo,
        utc(),
        HistoryOptions::default(),
        NONCE,
    )
    .unwrap();
    session
        .configure_staging(StagingLimits {
            max_resources: 4,
            max_commands: 16,
            max_units: 64_000_000,
            max_asset_bytes: MAX_AUXILIARY_TOTAL_BYTES,
        })
        .unwrap();

    let mut seq = 0u64;
    let hello = run(
        &mut session,
        &mut seq,
        json!({"hello":{"minProtocolVersion":1,"maxProtocolVersion":1,"projectSchemaVersion":1,"intentVersion":1}}),
    );
    assert!(hello.get("welcome").is_some(), "hello failed: {hello}");
    let query = run(&mut session, &mut seq, json!({"query":{}}));
    let guard = query["acknowledged"]["guard"].clone();

    let create_folder = run(
        &mut session,
        &mut seq,
        json!({
            "execute": {
                "guard": guard,
                "intent": {
                    "version": 1,
                    "command": {
                        "createAuxiliaryFolder": {
                            "path": utf16("Auxiliaries/EmptyDir")
                        }
                    }
                }
            }
        }),
    );
    assert!(
        create_folder.get("acknowledged").is_some(),
        "create folder failed: {create_folder}"
    );

    let guide_bytes = b"%PDF-1.4\nAuxiliaries guide payload\n".to_vec();
    let staged_id = session
        .stage_auxiliary(
            &wire::AuxiliaryStageRequest {
                path: utf16("Auxiliaries/Docs/Guide.pdf"),
                media_type: wire::OptionalText::Absent(wire::Empty {}),
                asset_id: wire::OptionalId::Absent(wire::Empty {}),
                label: wire::OptionalText::Absent(wire::Empty {}),
            },
            guide_bytes.clone(),
        )
        .unwrap();
    let import_res = run(
        &mut session,
        &mut seq,
        json!({"executeStaged":{"stagedId":staged_id}}),
    );
    assert!(
        import_res.get("acknowledged").is_some(),
        "stage import failed: {import_res}"
    );

    let capture = ExportCapture::new(&session, &session.capture_guard().unwrap()).unwrap();
    let export_leases: Vec<_> = (0..capture.asset_count())
        .map(|i| capture.asset(i).unwrap())
        .collect();
    let mut output = Cursor::new(vec![]);
    package::write(
        capture.project().project(),
        export_leases,
        &mut output,
        support::limits(),
        || false,
    )
    .unwrap();

    let zip_bytes = output.into_inner();
    let mut archive = Archive::open(Cursor::new(zip_bytes.clone()), ZipLimits::default(), || {
        false
    })
    .unwrap();
    let guide_idx = (0..archive.entries().len())
        .find(|&i| archive.entries()[i].path() == "Auxiliaries/Docs/Guide.pdf")
        .expect("Auxiliaries/Docs/Guide.pdf missing from 3MF zip");
    let mut archived_bytes = vec![];
    archive
        .read_entry(guide_idx, &mut archived_bytes, || false)
        .unwrap();
    assert_eq!(archived_bytes, guide_bytes);

    let p = support::limits();
    let input_limits = ProjectInputLimits {
        document: JsonLimits {
            max_bytes: 8 << 20,
            max_nodes: 1 << 20,
            max_text_units: 8 << 20,
            max_number_bytes: 1024,
            max_depth: 128,
        },
        max_assets: 4096,
        max_asset_bytes: 16 << 20,
        max_total_asset_bytes: 32 << 20,
    };
    let complete_limits = CompleteLimits {
        records: p.records,
        text_units: p.text_units,
        assets: 4096,
        asset_bytes: p.asset_bytes,
        total_asset_bytes: p.total_asset_bytes,
        warnings: p.warnings,
        regenerated_bytes: 128 << 20,
        model: p.model,
        metadata: p.metadata,
        settings: p.settings,
        opc: p.opc,
    };
    let reopen_archive =
        Archive::open(Cursor::new(zip_bytes), ZipLimits::default(), || false).unwrap();
    let completed =
        CanonicalArchiveSource::decode(reopen_archive, input_limits, &mut utc(), || false)
            .unwrap()
            .complete(complete_limits, &mut utc(), || false)
            .unwrap();
    let mut reopen_repo = AssetRepository::new();
    for desc in completed.project().state().source_assets.iter() {
        reopen_repo
            .put_lease(&completed.asset(&desc.id).unwrap())
            .unwrap();
    }
    let listed = list_auxiliaries(completed.project().state(), &reopen_repo);
    assert_eq!(listed.file_count, 1);
    assert_eq!(listed.total_bytes, guide_bytes.len() as u64);
    let paths: Vec<_> = listed.entries.iter().map(|e| e.path.clone()).collect();
    assert!(paths.contains(&utf16("Auxiliaries/EmptyDir")));
    assert!(paths.contains(&utf16("Auxiliaries/Docs")));
    assert!(paths.contains(&utf16("Auxiliaries/Docs/Guide.pdf")));
    assert_eq!(
        export_auxiliary(
            completed.project().state(),
            &reopen_repo,
            &wire::AuxiliaryExportRequest {
                path: utf16("Auxiliaries/Docs/Guide.pdf"),
            },
        )
        .unwrap(),
        guide_bytes
    );
}
