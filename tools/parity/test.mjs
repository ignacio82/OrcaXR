#!/usr/bin/env node

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  extractEnum,
  findCalls,
  literalString,
  splitTopLevel,
  stripCppComments,
} from "./cpp-scan.mjs";
import {
  buildManifest,
  canonicalJson,
  MANIFEST_PATH,
  readOverlay,
} from "./extract.mjs";
import { PinnedSource, UPSTREAM_COMMIT } from "./source.mjs";
import { verifyManifest } from "./verify.mjs";
import { checkDrift, deltaKeys, parseReleaseRefs } from "./drift.mjs";
import {
  buildReleaseReport,
  findUnrecordedClaims,
  readAndroidXrActions,
  readEvidence,
  readTasks,
} from "./release-report.mjs";

function expectFailure(fn, pattern, message) {
  assert.throws(fn, pattern, message);
}

function scannerTests() {
  const sample = `
        // register("commented", value);
        register("live", nested(1, 2), [] { return "// string"; });
        /* register("also-commented", value); */
    `;
  assert.equal(
    stripCppComments(sample).split("\n").length,
    sample.split("\n").length,
  );
  const calls = findCalls(sample, "register");
  assert.equal(calls.length, 1);
  assert.equal(literalString(calls[0].args[0]), "live");
  assert.deepEqual(splitTopLevel('a, fn(b, c), "d,e"'), [
    "a",
    "fn(b, c)",
    '"d,e"',
  ]);
  const forwardAndDefinition = `
        enum class Mode : unsigned char;
        struct Holder { int ignored; };
        enum class Mode : unsigned char { One, Two, Count };
    `;
  assert.deepEqual(
    extractEnum(forwardAndDefinition, "Mode").values.map(({ name }) => name),
    ["One", "Two", "Count"],
  );
}

function mutationTests(overlay, baseSource) {
  const printConfigPath = "src/libslic3r/PrintConfig.cpp";
  const printConfig = baseSource.read(printConfigPath);
  const settingNeedle = 'def = this->add("printer_technology", coEnum);';
  assert(printConfig.includes(settingNeedle));
  const settingMutation = printConfig.replace(
    settingNeedle,
    `${settingNeedle}\n    def = this->add("__parity_mutation_setting__", coBool);`,
  );
  const mutatedSettingSource = new PinnedSource({
    repository: baseSource.repository,
    overrides: new Map([[printConfigPath, settingMutation]]),
  });
  expectFailure(
    () => buildManifest({ source: mutatedSettingSource, overlay }),
    /registration sanity check|Unmapped upstream parity leaf/,
    "A newly added upstream setting must fail parity verification",
  );

  const mainFramePath = "src/slic3r/GUI/MainFrame.cpp";
  const mainFrame = baseSource.read(mainFramePath);
  const actionMutation =
    `${mainFrame}\nvoid ParityMutation::inject()\n{\n` +
    '    append_menu_item(menu, wxID_ANY, _L("Parity mutation action"), _L("Mutation"), handler);\n}\n';
  const mutatedActionSource = new PinnedSource({
    repository: baseSource.repository,
    overrides: new Map([[mainFramePath, actionMutation]]),
  });
  expectFailure(
    () => buildManifest({ source: mutatedActionSource, overlay }),
    /Unmapped upstream parity leaf/,
    "A newly added upstream action must fail parity verification",
  );

  const duplicateOverlay = {
    ...overlay,
    mappings: [...overlay.mappings, { ...overlay.mappings[0] }],
  };
  expectFailure(
    () => buildManifest({ source: baseSource, overlay: duplicateOverlay }),
    /Duplicate disposition mapping/,
    "Duplicate dispositions must fail verification",
  );

  const staleMappingOverlay = {
    ...overlay,
    mappings: [
      ...overlay.mappings,
      {
        dispositionId: "P0.1",
        id: "menu-action:stale:does-not-exist",
        kind: "task",
      },
    ],
  };
  expectFailure(
    () => buildManifest({ source: baseSource, overlay: staleMappingOverlay }),
    /Stale disposition mapping/,
    "Stale mappings must fail verification",
  );

  const staleSymbolOverlay = structuredClone(overlay);
  staleSymbolOverlay.runtimeItems[0].source.symbol =
    "MainFrame::renamed_symbol";
  expectFailure(
    () => buildManifest({ source: baseSource, overlay: staleSymbolOverlay }),
    /Runtime overlay symbol .* is stale/,
    "Stale reviewed symbols must fail verification",
  );

  const stalePathOverlay = structuredClone(overlay);
  stalePathOverlay.runtimeItems[0].source.path =
    "src/slic3r/GUI/RemovedParitySource.cpp";
  expectFailure(
    () => buildManifest({ source: baseSource, overlay: stalePathOverlay }),
    /Stale or missing upstream source path/,
    "Stale reviewed source paths must fail verification",
  );
}

export function main() {
  scannerTests();
  const overlay = readOverlay();
  const firstSource = new PinnedSource();
  const first = buildManifest({ source: firstSource, overlay });
  const second = buildManifest({ source: new PinnedSource(), overlay });
  assert.equal(
    canonicalJson(first),
    canonicalJson(second),
    "Two consecutive parity generations must be byte-identical",
  );

  const committed = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));
  assert.equal(
    canonicalJson(first),
    canonicalJson(committed),
    "Committed parity manifest must equal a fresh generation",
  );
  verifyManifest({
    manifest: committed,
    overlay,
    source: new PinnedSource(),
    compareGenerated: false,
  });
  mutationTests(overlay, firstSource);
  driftTests();
  releaseReportTests();
  console.log(
    `Parity extractor self-tests passed (${first.counts.total} mapped leaves).`,
  );
}

/**
 * The drift gate, offline.
 *
 * The first version of the auditor reported "0 parity source files changed"
 * for a release that changed seven of them, because extraction had refused the
 * newer commit and the report spelled the resulting absence as a zero. These
 * pin the two behaviours that were wrong: an incomparable inventory must be
 * loud, and a delta must not be able to pass undecided.
 */
function driftTests() {
  const undecided = {
    schemaVersion: 1,
    pinned: { commit: UPSTREAM_COMMIT },
    drift: {
      leaves: { comparable: false },
      sourceFiles: {
        changed: [{ path: "src/libslic3r/PrintConfig.cpp" }],
        removed: [{ path: "src/libslic3r/Gone.cpp" }],
      },
    },
    dispositions: {},
    provenance: {},
  };
  const keys = deltaKeys(undecided.drift);
  assert.deepEqual(
    keys,
    [
      "target",
      "extraction",
      "source:src/libslic3r/PrintConfig.cpp",
      "source:src/libslic3r/Gone.cpp",
    ],
    "an incomparable inventory is a delta of its own, and removals count",
  );
  assert.equal(
    checkDrift(undecided).length,
    keys.length,
    "every delta without a disposition is reported",
  );

  const decided = {
    ...undecided,
    dispositions: Object.fromEntries(
      keys.map((key) => [key, { decision: "hold", rationale: "because" }]),
    ),
  };
  assert.deepEqual(checkDrift(decided), [], "a fully disposed report passes");

  assert.deepEqual(
    checkDrift({
      ...decided,
      dispositions: { ...decided.dispositions, target: { decision: "hold" } },
    }),
    ["Delta target has a disposition without a decision and rationale"],
    "a decision without a rationale is not a disposition",
  );

  assert.equal(
    checkDrift({ ...decided, pinned: { commit: "0".repeat(40) } }).length,
    1,
    "a report audited against another pin is refused",
  );

  assert.equal(
    checkDrift({
      ...decided,
      provenance: {
        engine: { uncommitted: ["web/public/slicer/slic3r.wasm"] },
      },
    }).length,
    1,
    "an artifact that exists only on one disk fails the audit",
  );

  // Release ordering is newest-first, ignores anything that is not a release
  // so a pre-release can never become the comparison target, and reads an
  // annotated tag from its peeled line — the unpeeled sha there is the tag
  // object, and extracting from it would fail with a confusing error far away.
  const releases = parseReleaseRefs(
    [
      `${"a".repeat(40)}\trefs/tags/v2.3.4`,
      `${"b".repeat(40)}\trefs/tags/v2.3.5`,
      `${"c".repeat(40)}\trefs/tags/v2.3.5^{}`,
      `${"d".repeat(40)}\trefs/tags/v2.4.0-rc1`,
      `${"e".repeat(40)}\trefs/tags/nightly`,
      `${"f".repeat(40)}\trefs/tags/v2.10.0`,
      `${"0".repeat(40)}\trefs/heads/main`,
    ].join("\n"),
  );
  assert.deepEqual(
    releases.map((entry) => entry.tag),
    ["v2.10.0", "v2.3.5", "v2.3.4"],
    "releases sort by version rather than lexically, and non-releases are ignored",
  );
  assert.equal(
    releases[1].commit,
    "c".repeat(40),
    "an annotated tag resolves to its peeled commit",
  );
}

/**
 * The release report, offline.
 *
 * Its first run named `P1.1` as complete with no evidence, which `EVID-003`
 * covers plainly — the row writes `P1.1–P1.3` as a range and the parser read it
 * as one opaque token. A false alarm in the section a reviewer is meant to
 * trust most is worse than no report, so the range expansion is pinned here
 * along with the two things the report must never soften.
 */
function releaseReportTests() {
  const plan = [
    "- [x] **P1.1 — Typed project entities.** Body.",
    "- [~] **P8.3 — Calibration generators.** Body.",
    "- [ ] **P12.4 — Hardware qualification.** Body.",
    "",
    "| `EVID-003` | P0.5, P1.1–P1.3 | commit | blob | date | cmd | env | pass | review |",
    "| `EVID-070` | P8.3, P1.5, P0.2 | commit | blob | date | cmd | env | pass | review |",
  ].join("\n");

  const tasks = readTasks(plan);
  assert.deepEqual(
    tasks.map((task) => `${task.id}:${task.state}`),
    ["P1.1:x", "P8.3:~", "P12.4:unstarted"],
    "every checkbox state is read, including unstarted",
  );

  const evidence = readEvidence(plan);
  assert.ok(
    evidence[0].tasks.includes("P1.1") && evidence[0].tasks.includes("P1.3"),
    "a task range covers every task inside it, not just its label",
  );
  assert.ok(
    evidence[0].tasks.includes("P1.2"),
    "including the ones only implied by the range",
  );
  assert.ok(evidence[1].tasks.includes("P8.3"));

  // The integrity guard, exercised rather than only observed passing. Three
  // times this session a generated docs edit failed on a stale anchor while an
  // `&&` chain committed the code anyway, so a commit said "Recorded as
  // EVID-nnn" and nothing was.
  assert.deepEqual(
    findUnrecordedClaims("Recorded as EVID-042\n\nRecorded as EVID-043", [
      "EVID-042",
    ]),
    ["EVID-043"],
    "a claim with no row is reported",
  );
  assert.deepEqual(
    findUnrecordedClaims("Recorded as EVID-042", ["EVID-042", "EVID-099"]),
    [],
    "and a claim that was recorded is not",
  );

  // The integrity guard, exercised rather than only observed passing. Three
  // times this session a generated docs edit failed on a stale anchor while an
  // `&&` chain committed the code anyway, so a commit said "Recorded as
  // EVID-nnn" and nothing was.
  assert.deepEqual(
    findUnrecordedClaims("Recorded as EVID-042\n\nRecorded as EVID-043", [
      "EVID-042",
    ]),
    ["EVID-043"],
    "a claim with no row is reported",
  );
  assert.deepEqual(
    findUnrecordedClaims("Recorded as EVID-042", ["EVID-042", "EVID-099"]),
    [],
    "and a claim that was recorded is not",
  );

  // The two statements the report exists to make, and must not be able to
  // stop making by accident.
  const report = buildReleaseReport();
  assert.equal(
    report.claim.parityClaimPermitted,
    false,
    "the parity claim is never reported as permitted",
  );
  assert.ok(
    report.claim.humanGatesOutstanding.length > 0,
    "and the gates are named individually rather than counted away",
  );
  assert.ok(
    report.claim.humanGatesOutstanding.every((gate) => gate.id && gate.what),
    "each gate says which it is and what it requires",
  );

  // Per-target parity: distinguish web DOM, WebXR, Android flat, and Android XR.
  // An implemented web handler cannot automatically mark Android implemented.
  const t = report.targets?.upstreamMapped?.targets;
  assert.ok(t, "report has target classification for upstream mapped actions");
  assert.equal(t.webDom.supported, 112, "web DOM supports 112 mapped actions");
  assert.equal(t.webXr.supported, 108, "webXR supports 108 mapped actions");
  assert.equal(t.androidFlat.supported, 112, "android flat supports 112 mapped actions");
  assert.equal(t.androidXr.supported, 108, "android XR supports 108 mapped actions");
  assert.equal(
    readAndroidXrActions({ androidXrUiDir: "/nonexistent/xr/ui" }).size,
    0,
    "missing Android XR cockpit surfaces report 0 XR actions",
  );

  const c = report.targets?.catalog?.targets;
  assert.ok(c, "report has target classification for action catalog");
  assert.equal(c.webDom.implemented, 221);
  assert.equal(c.webXr.implemented, 200);
  assert.equal(c.androidFlat.implemented, 221);
  assert.equal(c.androidXr.implemented, 200);
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1])
) {
  try {
    main();
  } catch (error) {
    console.error(`parity test: ${error.stack ?? error.message}`);
    process.exitCode = 1;
  }
}
