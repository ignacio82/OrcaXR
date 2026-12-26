import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  decodeProjectFilamentPresetMatchReply,
  decodeProjectFilamentPresetMatchRequest,
} from '../../../../contracts/generated/project-intents';
import {
  filamentPresetAgreesWithSlot,
  matchFilamentPreset,
  type FilamentPresetCandidate,
  type ReportedFilamentSlot,
} from '../filamentPresetMatch';

const text = (units: readonly number[]): string => String.fromCharCode(...units);
const optText = (v: { readonly value: readonly number[] } | { readonly absent: object }): string | undefined =>
  'value' in v ? text(v.value) : undefined;

const vectors = JSON.parse(
  readFileSync(new URL('../../../../testdata/cross-platform/support-interface-vectors.json', import.meta.url), 'utf8'),
) as {
  readonly presetMatchCases: readonly {
    readonly name: string;
    readonly request: string;
    readonly expected: string;
  }[];
};

let passed = 0;
for (const entry of vectors.presetMatchCases) {
  const req = decodeProjectFilamentPresetMatchRequest(entry.request);
  const expected = decodeProjectFilamentPresetMatchReply(entry.expected);
  if ('match' in req) {
    const candidates: FilamentPresetCandidate[] = req.match.candidates.map((c) => ({
      presetId: text(c.presetId),
      presetName: text(c.presetName),
      material: text(c.material),
      vendor: optText(c.vendor),
      isSupport: c.isSupport,
      isSoluble: c.isSoluble,
    }));
    const slot: ReportedFilamentSlot = {
      material: text(req.match.slot.material),
      subType: optText(req.match.slot.subType),
      vendor: optText(req.match.slot.vendor),
      materialRaw: optText(req.match.slot.materialRaw),
    };
    const actual = matchFilamentPreset(candidates, slot);
    if ('unmatched' in expected) {
      assert.equal(actual, undefined, entry.name);
    } else if ('matched' in expected) {
      assert.ok(actual, entry.name);
      assert.equal(actual.presetId, text(expected.matched.presetId), entry.name);
      assert.equal(actual.vendorMatched, expected.matched.vendorMatched, entry.name);
      assert.equal(actual.gradeMatched, expected.matched.gradeMatched, entry.name);
    }
  } else if ('agrees' in req) {
    const c = req.agrees.candidate;
    const candidate: FilamentPresetCandidate = {
      presetId: text(c.presetId),
      presetName: text(c.presetName),
      material: text(c.material),
      vendor: optText(c.vendor),
      isSupport: c.isSupport,
      isSoluble: c.isSoluble,
    };
    const slot: ReportedFilamentSlot = {
      material: text(req.agrees.slot.material),
      subType: optText(req.agrees.slot.subType),
      vendor: optText(req.agrees.slot.vendor),
      materialRaw: optText(req.agrees.slot.materialRaw),
    };
    const actual = filamentPresetAgreesWithSlot(candidate, slot);
    assert.ok('agrees' in expected, entry.name);
    assert.equal(actual, expected.agrees, entry.name);
  }
  passed += 1;
  console.log(`  ✓ ${entry.name}`);
}

console.log(`\nSupport-aware filament preset matcher: ${passed} golden tests passed.`);
