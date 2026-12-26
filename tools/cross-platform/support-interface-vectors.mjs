// Golden cross-platform test vectors for Easy-Release Support Interface &
// support-aware filament preset matching (checked by Rust, TS, and Kotlin).
// No flags: check mode. `--write`: regenerate testdata/cross-platform/support-interface-vectors.json.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import {
  encodeProjectFilamentPresetMatchRequest,
  decodeProjectFilamentPresetMatchRequest,
  encodeProjectFilamentPresetMatchReply,
  decodeProjectFilamentPresetMatchReply,
  encodeProjectSupportInterfaceRequest,
  decodeProjectSupportInterfaceRequest,
} from "../../contracts/generated/project-intents.ts";

const root = new URL("../../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
assert.ok(process.argv.slice(2).every((v) => v === "--write"));
const write = process.argv.includes("--write");
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const units = (s) => Array.from({ length: s.length }, (_, i) => s.charCodeAt(i));
const optText = (s) => (s === undefined ? { absent: {} } : { value: units(s) });

const CANDIDATES = [
  {
    presetId: units("filament:snapmaker-pla-u1"),
    presetName: units("Snapmaker PLA @U1"),
    material: units("PLA"),
    vendor: optText("Snapmaker"),
    isSupport: false,
    isSoluble: false,
  },
  {
    presetId: units("filament:snapmaker-pla-matte-u1"),
    presetName: units("Snapmaker PLA Matte @U1"),
    material: units("PLA"),
    vendor: optText("Snapmaker"),
    isSupport: false,
    isSoluble: false,
  },
  {
    presetId: units("filament:snapmaker-breakaway-pla-u1"),
    presetName: units("Snapmaker Breakaway Support For PLA @U1"),
    material: units("PLA"),
    vendor: optText("Snapmaker"),
    isSupport: true,
    isSoluble: false,
  },
  {
    presetId: units("filament:snapmaker-petg-u1"),
    presetName: units("Snapmaker PETG @U1"),
    material: units("PETG"),
    vendor: optText("Snapmaker"),
    isSupport: false,
    isSoluble: false,
  },
  {
    presetId: units("filament:generic-pva"),
    presetName: units("Generic PVA"),
    material: units("PVA"),
    vendor: optText("Generic"),
    isSupport: true,
    isSoluble: true,
  },
];

const presetMatchCases = [
  {
    name: "Snapmaker PLA Breakaway matches Breakaway Support For PLA @U1",
    request: encodeProjectFilamentPresetMatchRequest({
      match: {
        candidates: CANDIDATES,
        slot: {
          material: units("PLA"),
          subType: optText("Breakaway"),
          vendor: optText("Snapmaker"),
          materialRaw: optText("PLA Breakaway"),
        },
      },
    }),
    expected: encodeProjectFilamentPresetMatchReply({
      matched: {
        presetId: units("filament:snapmaker-breakaway-pla-u1"),
        vendorMatched: true,
        gradeMatched: true,
      },
    }),
  },
  {
    name: "Support-tagged slot fails closed when only plain PLA candidates exist",
    request: encodeProjectFilamentPresetMatchRequest({
      match: {
        candidates: [CANDIDATES[0], CANDIDATES[1]],
        slot: {
          material: units("PLA"),
          subType: optText("Breakaway"),
          vendor: optText("Snapmaker"),
          materialRaw: optText("PLA Breakaway"),
        },
      },
    }),
    expected: encodeProjectFilamentPresetMatchReply({ unmatched: {} }),
  },
  {
    name: "Plain PLA slot never selects Breakaway Support preset",
    request: encodeProjectFilamentPresetMatchRequest({
      match: {
        candidates: [CANDIDATES[2], CANDIDATES[0]],
        slot: {
          material: units("PLA"),
          subType: optText(undefined),
          vendor: optText("Snapmaker"),
          materialRaw: optText("PLA"),
        },
      },
    }),
    expected: encodeProjectFilamentPresetMatchReply({
      matched: {
        presetId: units("filament:snapmaker-pla-u1"),
        vendorMatched: true,
        gradeMatched: true,
      },
    }),
  },
  {
    name: "Breakaway alias PLA-S agrees with Breakaway Support For PLA @U1",
    request: encodeProjectFilamentPresetMatchRequest({
      agrees: {
        candidate: CANDIDATES[2],
        slot: {
          material: units("PLA"),
          subType: optText("PLA-S"),
          vendor: optText("Snapmaker"),
          materialRaw: optText(undefined),
        },
      },
    }),
    expected: encodeProjectFilamentPresetMatchReply({ agrees: true }),
  },
  {
    name: "Plain PLA preset disagrees with Breakaway-tagged slot",
    request: encodeProjectFilamentPresetMatchRequest({
      agrees: {
        candidate: CANDIDATES[0],
        slot: {
          material: units("PLA"),
          subType: optText("Breakaway"),
          vendor: optText("Snapmaker"),
          materialRaw: optText(undefined),
        },
      },
    }),
    expected: encodeProjectFilamentPresetMatchReply({ agrees: false }),
  },
];

// Validate round-trip codec for all preset match cases & sample SupportInterface requests.
for (const c of presetMatchCases) {
  assert.equal(
    encodeProjectFilamentPresetMatchRequest(decodeProjectFilamentPresetMatchRequest(c.request)),
    c.request,
    c.name,
  );
  assert.equal(
    encodeProjectFilamentPresetMatchReply(decodeProjectFilamentPresetMatchReply(c.expected)),
    c.expected,
    c.name,
  );
}

const sampleRequests = [
  encodeProjectSupportInterfaceRequest({
    evaluate: { plateId: { absent: {} }, externalSlots: [] },
  }),
  encodeProjectSupportInterfaceRequest({
    planApply: {
      plateId: { absent: {} },
      externalSlots: [],
      candidateSlot: { absent: {} },
      polymerFamily: { absent: {} },
      targetObjectId: { absent: {} },
    },
  }),
  encodeProjectSupportInterfaceRequest({
    planClear: { plateId: { absent: {} }, keepStandardSupports: true },
  }),
];
for (const req of sampleRequests) {
  assert.equal(
    encodeProjectSupportInterfaceRequest(decodeProjectSupportInterfaceRequest(req)),
    req,
  );
}

const payload = {
  version: 1,
  sources: {
    "contracts/project-intents.json": sha256(read("contracts/project-intents.json")),
  },
  presetMatchCases,
  sampleRequests,
};

const outUrl = new URL("testdata/cross-platform/support-interface-vectors.json", root);
const encoded = JSON.stringify(payload, null, 2) + "\n";
if (write) {
  writeFileSync(outUrl, encoded, "utf8");
} else {
  const existing = readFileSync(outUrl, "utf8");
  assert.equal(existing, encoded, "testdata/cross-platform/support-interface-vectors.json is stale; run with --write");
}
console.log(
  `support-interface vectors: ${presetMatchCases.length} preset match cases, ${sampleRequests.length} RPC wire codecs`,
);
