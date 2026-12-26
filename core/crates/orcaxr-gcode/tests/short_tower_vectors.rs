//! Cross-platform golden vector replay for `orcaxr_gcode::short_tower_verify::ShortTowerVerifier`.

use orcaxr_gcode::short_tower_verify::ShortTowerVerifier;
use orcaxr_gcode::Cancellation;
use serde_json::Value;

#[test]
fn replays_golden_adversarial_and_negative_control_vectors() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../..");
    let text = std::fs::read_to_string(
        root.join("testdata/cross-platform/short-prime-tower-vectors.json"),
    )
    .expect("golden vectors file");
    let doc: Value = serde_json::from_str(&text).expect("valid json");
    let envelopes = doc["envelopes"].as_object().expect("envelopes object");

    for case in doc["adversarial"].as_array().expect("adversarial array") {
        let name = case["name"].as_str().unwrap();
        let env_name = case["envelope"].as_str().unwrap();
        let env_json = serde_json::to_string(&envelopes[env_name]).unwrap();
        let gcode = case["gcode"].as_str().unwrap();
        let expected_status = case["expectedStatus"].as_str().unwrap();
        let expected_mode = case["expectedMode"].as_str().unwrap();

        let mut verifier = ShortTowerVerifier::from_json(
            &env_json,
            None,
            Cancellation::default(),
        )
        .unwrap_or_else(|e| panic!("case {name}: invalid envelope: {e}"));
        // Push in tiny odd chunks to stress streaming UTF-8 line boundaries.
        for chunk in gcode.as_bytes().chunks(13) {
            verifier.push_utf8(chunk);
        }
        let report_json = verifier.finish_json();
        let report: Value = serde_json::from_str(&report_json).unwrap();
        assert_eq!(
            report["status"].as_str().unwrap(),
            expected_status,
            "case {name}: unexpected status in {report_json}"
        );
        assert_eq!(
            report["witness"]["failureMode"].as_str().unwrap(),
            expected_mode,
            "case {name}: unexpected failureMode in {report_json}"
        );
    }

    for case in doc["negativeControls"].as_array().expect("negativeControls") {
        let name = case["name"].as_str().unwrap();
        let env_name = case["envelope"].as_str().unwrap();
        let env_json = serde_json::to_string(&envelopes[env_name]).unwrap();
        let gcode = case["gcode"].as_str().unwrap();
        let expected_status = case["expectedStatus"].as_str().unwrap();

        let mut verifier = ShortTowerVerifier::from_json(
            &env_json,
            None,
            Cancellation::default(),
        )
        .unwrap_or_else(|e| panic!("case {name}: invalid envelope: {e}"));
        for chunk in gcode.as_bytes().chunks(19) {
            verifier.push_utf8(chunk);
        }
        let report_json = verifier.finish_json();
        let report: Value = serde_json::from_str(&report_json).unwrap();
        assert_eq!(
            report["status"].as_str().unwrap(),
            expected_status,
            "case {name}: false positive in {report_json}"
        );
    }
    let _ = Cancellation::default();
}
