//! The generated host archive policy: option decoding refuses malformed input,
//! and limits derived from browser-equivalent budgets accept every Open and Save
//! the production browser accepts, while tight budgets refuse instead of
//! truncating.
#[allow(dead_code)]
#[path = "support/canonical_complete.rs"]
mod complete;
use complete::package_support as support;
use orcaxr_archive::{
    Archive, ZipLimits,
    archive_layout::{ArchiveOptions, MAX_CHUNK_BYTES, VERSION, decode_options},
    open, package,
    policy::{Policy, archive_code, open_code, save_code},
    staged::ArchiveInput,
};
use serde_json::Value;
use std::io::Cursor;

/// The browser's safe-ZIP defaults with budgets for multi-million-facet projects.
fn browser_equivalent() -> ArchiveOptions {
    ArchiveOptions {
        archive_bytes: 1 << 30,
        entries: 4096,
        entry_bytes: 512 << 20,
        total_bytes: 2 << 30,
        vertices: 16_000_000,
        triangles: 16_000_000,
        records: 2_000_000,
        text_units: 64 << 20,
        paint_nodes: 256_000_000,
        assets: 4096,
        asset_bytes: 512 << 20,
        total_asset_bytes: 2 << 30,
        warnings: 1_000_000,
    }
}
fn encode(o: ArchiveOptions) -> Vec<f64> {
    [
        o.archive_bytes,
        o.entries,
        o.entry_bytes,
        o.total_bytes,
        o.vertices,
        o.triangles,
        o.records,
        o.text_units,
        o.paint_nodes,
        o.assets,
        o.asset_bytes,
        o.total_asset_bytes,
        o.warnings,
    ]
    .map(|v| v as f64)
    .to_vec()
}
fn base64(text: &str) -> Vec<u8> {
    let value = |c: u8| match c {
        b'A'..=b'Z' => c - b'A',
        b'a'..=b'z' => c - b'a' + 26,
        b'0'..=b'9' => c - b'0' + 52,
        b'+' => 62,
        _ => 63,
    };
    let bytes: Vec<u8> = text.bytes().filter(|c| *c != b'=').collect();
    let mut out = Vec::new();
    for chunk in bytes.chunks(4) {
        let n = chunk
            .iter()
            .enumerate()
            .fold(0u32, |n, (i, c)| n | u32::from(value(*c)) << (18 - 6 * i));
        out.extend_from_slice(&n.to_be_bytes()[1..chunk.len()]);
    }
    out
}

#[test]
fn options_decode_exactly_and_refuse_malformed_budgets() {
    let valid = encode(browser_equivalent());
    assert_eq!(
        decode_options(VERSION as f64, &valid),
        Some(browser_equivalent())
    );
    assert_eq!(decode_options(VERSION as f64 + 1.0, &valid), None);
    assert_eq!(decode_options(VERSION as f64, &valid[1..]), None);
    for (index, bad) in [
        (0, 0.0),
        (1, 1.5),
        (2, -1.0),
        (3, f64::NAN),
        (4, f64::INFINITY),
        (5, 4_294_967_296.0),
    ] {
        let mut input = valid.clone();
        input[index] = bad;
        assert_eq!(decode_options(VERSION as f64, &input), None, "{index}");
    }
    let mut entry_over_total = valid.clone();
    entry_over_total[2] = entry_over_total[3] + 1.0;
    assert_eq!(decode_options(VERSION as f64, &entry_over_total), None);
    let mut asset_over_total = valid;
    asset_over_total[10] = asset_over_total[11] + 1.0;
    assert_eq!(decode_options(VERSION as f64, &asset_over_total), None);
    assert!(Policy::new(browser_equivalent()).zip().validate().is_ok());
}

#[test]
fn derived_limits_accept_every_browser_open_and_save() {
    let policy = Policy::new(browser_equivalent());
    // Browser refusals are invalid input, never a budget refusal.
    let open_archive = |bytes: Vec<u8>| {
        let archive = Archive::open(Cursor::new(bytes), policy.zip(), || false)
            .map_err(|e| format!("{e:?}"))?;
        open::open(archive, policy.open(), &mut complete::utc(), || false).map_err(|e| {
            assert_ne!(open_code(&e), "resource_limit", "{e:?}");
            format!("{e:?}")
        })
    };
    let mut failures = Vec::new();
    let canonical = complete::corpus();
    for case in canonical["cases"].as_array().unwrap() {
        let accepted = !case["expected"].is_null();
        let result = open_archive(complete::unhex(case["archiveHex"].as_str().unwrap()));
        if result.is_ok() != accepted {
            failures.push(format!("canonical {}: {:?}", case["name"], result.err()));
        }
    }
    let foreign: Value = serde_json::from_str(include_str!(
        "../../../../testdata/cross-platform/foreign-import-vectors.json"
    ))
    .unwrap();
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
    for case in foreign["cases"].as_array().unwrap() {
        let bytes = match &case["archiveBase64"] {
            Value::String(text) => base64(text),
            _ => std::fs::read(root.join(case["archivePath"].as_str().unwrap())).unwrap(),
        };
        let accepted = case["expected"]["accepted"].as_bool().unwrap();
        let result = open_archive(bytes);
        if result.is_ok() != accepted {
            failures.push(format!("foreign {}: {:?}", case["name"], result.err()));
        }
    }
    let sources = support::sources();
    let references = support::references();
    for row in references["cases"].as_array().unwrap() {
        let input = &sources[row["source"].as_str().unwrap()]["cases"]
            [row["index"].as_u64().unwrap() as usize];
        let (project, assets) = support::input(input);
        let result = package::write(
            &project,
            assets,
            &mut Cursor::new(vec![]),
            policy.package(),
            || false,
        );
        if result.is_ok() == row.get("error").is_some() {
            failures.push(format!("save {} {}", row["source"], row["name"]));
        }
        if let Err(e) = result {
            assert_ne!(save_code(e), "resource_limit", "{e:?}");
        }
    }
    assert!(failures.is_empty(), "{failures:#?}");
}

#[test]
fn tight_budgets_refuse_instead_of_truncating() {
    let foreign: Value = serde_json::from_str(include_str!(
        "../../../../testdata/cross-platform/foreign-import-vectors.json"
    ))
    .unwrap();
    let case = foreign["cases"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["name"] == "real/web/public/models/multicolor_hexagon.3mf")
        .unwrap();
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
    let bytes = std::fs::read(root.join(case["archivePath"].as_str().unwrap())).unwrap();
    let base = browser_equivalent();
    for options in [
        ArchiveOptions {
            triangles: 10,
            ..base
        },
        ArchiveOptions {
            vertices: 10,
            ..base
        },
        ArchiveOptions {
            records: 10,
            ..base
        },
        ArchiveOptions {
            entry_bytes: 4096,
            ..base
        },
        ArchiveOptions {
            asset_bytes: 1024,
            ..base
        },
    ] {
        let policy = Policy::new(options);
        let code = match Archive::open(Cursor::new(bytes.clone()), policy.zip(), || false) {
            Err(e) => archive_code(e),
            Ok(archive) => match open::open(archive, policy.open(), &mut complete::utc(), || false)
            {
                Err(e) => open_code(&e),
                Ok(_) => "accepted",
            },
        };
        // Hosts can tell a budget refusal from an invalid archive.
        assert_eq!(code, "resource_limit", "{options:?}");
    }
    // The archive opens with default budgets, so each refusal is the budget's.
    let archive = Archive::open(Cursor::new(bytes), ZipLimits::default(), || false).unwrap();
    assert!(
        open::open(
            archive,
            Policy::new(base).open(),
            &mut complete::utc(),
            || false
        )
        .is_ok()
    );
}

#[test]
fn painted_facets_scale_with_triangles_not_structural_records() {
    let painted_triangles = 3_000usize;
    let mut xml = String::from(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\
         <model unit=\"millimeter\" xmlns=\"http://schemas.microsoft.com/3dmanufacturing/core/2015/02\">\
         <resources><object id=\"1\" type=\"model\"><mesh><vertices>\
         <vertex x=\"0\" y=\"0\" z=\"0\"/><vertex x=\"10\" y=\"0\" z=\"0\"/><vertex x=\"0\" y=\"10\" z=\"0\"/>\
         </vertices><triangles>",
    );
    for _ in 0..painted_triangles {
        xml.push_str("<triangle v1=\"0\" v2=\"1\" v3=\"2\" paint_color=\"4\"/>");
    }
    xml.push_str(
        "</triangles></mesh></object></resources>\
         <build><item objectid=\"1\"/></build></model>",
    );
    let content_types = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\
        <Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\">\
        <Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/>\
        <Default Extension=\"model\" ContentType=\"application/vnd.ms-package.3dmanufacturing-3dmodel+xml\"/>\
        </Types>";
    let rels = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\
        <Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">\
        <Relationship Target=\"/3D/3dmodel.model\" Id=\"rel-1\" Type=\"http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel\"/>\
        </Relationships>";
    let members = [
        orcaxr_archive::write::Member {
            path: "[Content_Types].xml",
            compression: orcaxr_archive::write::Compression::Deflate,
        },
        orcaxr_archive::write::Member {
            path: "_rels/.rels",
            compression: orcaxr_archive::write::Compression::Deflate,
        },
        orcaxr_archive::write::Member {
            path: "3D/3dmodel.model",
            compression: orcaxr_archive::write::Compression::Deflate,
        },
    ];
    let payloads = [content_types.as_bytes(), rels.as_bytes(), xml.as_bytes()];
    let mut cursor = Cursor::new(Vec::new());
    orcaxr_archive::write::archive(
        &mut cursor,
        &members,
        orcaxr_archive::write::Limits::default(),
        |index, sink| sink.write_all(payloads[index]),
        || false,
    )
    .unwrap();
    let bytes = cursor.into_inner();
    let base = browser_equivalent();
    let more_paint_than_records = ArchiveOptions {
        records: 2_000,
        triangles: 10_000,
        paint_nodes: 20_000,
        ..base
    };
    let archive =
        Archive::open(Cursor::new(bytes.clone()), ZipLimits::default(), || false).unwrap();
    let opened = match open::open(
        archive,
        Policy::new(more_paint_than_records).open(),
        &mut complete::utc(),
        || false,
    ) {
        Ok(opened) => opened,
        Err(err) => panic!("painted triangles should not be capped by records budget: {err:?}"),
    };
    let mut saved = Cursor::new(Vec::new());
    package::write(
        opened.project(),
        opened
            .project()
            .state()
            .source_assets
            .iter()
            .filter_map(|d| opened.assets().peek(&d.id)),
        &mut saved,
        Policy::new(more_paint_than_records).package(),
        || false,
    )
    .expect("saving painted mesh with more painted triangles than records should succeed");
    let archive = Archive::open(Cursor::new(bytes), ZipLimits::default(), || false).unwrap();
    let tight_paint = ArchiveOptions {
        paint_nodes: 10,
        ..more_paint_than_records
    };
    let paint_err = match open::open(
        archive,
        Policy::new(tight_paint).open(),
        &mut complete::utc(),
        || false,
    ) {
        Ok(_) => panic!("tight paint_nodes budget should refuse painted archive"),
        Err(err) => err,
    };
    assert_eq!(open_code(&paint_err), "resource_limit");
}

#[test]
fn staged_input_enforces_declared_and_open_ended_lengths() {
    let policy = Policy::new(ArchiveOptions {
        archive_bytes: 10,
        ..browser_equivalent()
    });
    // Declared lengths are reserved up front and must be met exactly.
    for bad in [0, 11] {
        assert_eq!(
            ArchiveInput::new(Some(bad), &policy).unwrap_err(),
            "input_limit"
        );
    }
    let mut exact = ArchiveInput::new(Some(4), &policy).unwrap();
    assert_eq!(exact.append(1, b"x"), Err("invalid_archive_input"));
    assert_eq!(exact.append(0, b"abcde"), Err("invalid_archive_input"));
    assert_eq!(
        exact.append(0, &vec![0; MAX_CHUNK_BYTES + 1]),
        Err("input_limit")
    );
    exact.append(0, b"ab").unwrap();
    // A refused chunk is not consumed; the retry at the same offset succeeds.
    assert_eq!(exact.append(1, b"cd"), Err("invalid_archive_input"));
    assert_eq!(exact.len(), 2);
    let mut retry = ArchiveInput::new(Some(4), &policy).unwrap();
    retry.append(0, b"ab").unwrap();
    assert_eq!(retry.finish(), Err("incomplete_archive"));
    exact.append(2, b"cd").unwrap();
    assert_eq!(exact.finish().unwrap(), b"abcd");
    // Open-ended input grows to the archive budget and needs at least one byte.
    assert_eq!(
        ArchiveInput::new(None, &policy).unwrap().finish(),
        Err("incomplete_archive")
    );
    let mut open = ArchiveInput::new(None, &policy).unwrap();
    open.append(0, b"0123456789").unwrap();
    assert_eq!(open.append(10, b"x"), Err("input_limit"));
    assert_eq!(open.finish().unwrap(), b"0123456789");
}
