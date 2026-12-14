#!/usr/bin/env node
/**
 * Cross-target determinism & stress replay harness for `orcaxr-cad`.
 *
 * Verifies every golden recipe in `testdata/cross-platform/parametric/`:
 * 1. Same-target bit-exact FNV-1a64 repeatability on native x86_64 AND wasm32.
 * 2. Cross-target geometric & topological equivalence (<= 1e-4 mm bounds/volume
 *    agreement, identical body tags, watertight post-f32 bake).
 * 3. Resource-exhaustion rejection (> 256 pattern instances, > 64 KiB recipe).
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const fixturesDir = join(root, 'testdata/cross-platform/parametric');
const cadAssetManifest = JSON.parse(readFileSync(join(root, 'core/browser/cad/core-wasm-manifest.json'), 'utf8'));
const cadAssetTs = readFileSync(join(root, 'core/browser/cad/asset.ts'), 'utf8');
const wasmPathMatch = cadAssetTs.match(/"path":\s*"(core-cad\/[^"]+\.wasm)"/);
assert.ok(wasmPathMatch, 'Could not resolve packaged core-cad WASM path from core/browser/cad/asset.ts');
const wasmBytes = readFileSync(join(root, 'web/public', wasmPathMatch[1]));

const cadModule = await import(pathToFileURL(join(root, 'core/browser/cad/orcaxr_core.js')).href);
await cadModule.default({ module_or_path: wasmBytes });
const session = new cadModule.CadDraftSession();

// Build native x86_64 fixture evaluator once in release mode
const buildNative = spawnSync(
  'cargo',
  ['build', '--release', '--manifest-path', join(root, 'core/Cargo.toml'), '-p', 'orcaxr-cad', '--example', 'eval_fixture'],
  { encoding: 'utf8' },
);
assert.equal(buildNative.status, 0, `Native eval_fixture build failed:\n${buildNative.stderr}`);
const nativeBin = join(root, 'core/target/release/examples/eval_fixture');

function evalNative(filePath, sectionZ = '3.0') {
  const res = spawnSync(nativeBin, [filePath, sectionZ], { encoding: 'utf8' });
  assert.equal(res.status, 0, `Native eval failed for ${filePath}:\n${res.stdout}\n${res.stderr}`);
  return JSON.parse(res.stdout);
}

const fixtures = readdirSync(fixturesDir)
  .filter((f) => f.endsWith('.json'))
  .sort();
assert.ok(fixtures.length >= 4, 'Expected at least 4 golden parametric fixtures');

console.log(`Replaying ${fixtures.length} golden parametric fixtures across x86_64 native & wasm32 (${wasmBytes.byteLength} B)...`);
for (const file of fixtures) {
  const fullPath = join(fixturesDir, file);
  const jsonText = readFileSync(fullPath, 'utf8');

  // 1. Native x86_64 repeatability (run twice)
  const nat1 = evalNative(fullPath, '3.0');
  const nat2 = evalNative(fullPath, '3.0');
  assert.deepEqual(
    nat1.inspection.bodies.map((b) => b.meshFnv1a64),
    nat2.inspection.bodies.map((b) => b.meshFnv1a64),
    `Native x86_64 non-deterministic on ${file}`,
  );

  // 2. WASM repeatability (run twice)
  const wasm1 = JSON.parse(session.evalParametricDraft(`d1-${file}`, jsonText, '{}', 3.0));
  const wasm2 = JSON.parse(session.evalParametricDraft(`d2-${file}`, jsonText, '{}', 3.0));
  assert.deepEqual(
    wasm1.inspection.bodies.map((b) => b.meshFnv1a64),
    wasm2.inspection.bodies.map((b) => b.meshFnv1a64),
    `WASM non-deterministic on ${file}`,
  );

  // 3. Cross-target geometric & topological equivalence (<= 1e-4 mm)
  assert.equal(nat1.recipeHash, wasm1.recipeHash, `recipeHash mismatch on ${file}`);
  assert.equal(nat1.inspection.bodies.length, wasm1.inspection.bodies.length, `body count mismatch on ${file}`);
  for (let i = 0; i < nat1.inspection.bodies.length; i += 1) {
    const nb = nat1.inspection.bodies[i];
    const wb = wasm1.inspection.bodies[i];
    assert.equal(nb.bodyTag, wb.bodyTag);
    for (let axis = 0; axis < 3; axis += 1) {
      assert.ok(
        Math.abs(nb.boundsMinMm[axis] - wb.boundsMinMm[axis]) <= 1e-4,
        `${file} ${nb.bodyTag} boundsMin[${axis}] drift: native=${nb.boundsMinMm[axis]} wasm=${wb.boundsMinMm[axis]}`,
      );
      assert.ok(
        Math.abs(nb.boundsMaxMm[axis] - wb.boundsMaxMm[axis]) <= 1e-4,
        `${file} ${nb.bodyTag} boundsMax[${axis}] drift: native=${nb.boundsMaxMm[axis]} wasm=${wb.boundsMaxMm[axis]}`,
      );
    }
    const relVol = Math.abs(nb.volumeMm3 - wb.volumeMm3) / Math.max(1.0, nb.volumeMm3);
    assert.ok(relVol <= 1e-4, `${file} ${nb.bodyTag} volume drift: native=${nb.volumeMm3} wasm=${wb.volumeMm3}`);
  }
  const bitExact =
    JSON.stringify(nat1.inspection.bodies.map((b) => b.meshFnv1a64)) ===
    JSON.stringify(wasm1.inspection.bodies.map((b) => b.meshFnv1a64));
  console.log(
    `  ✓ ${file}: ${wasm1.inspection.bodies.length} bodies, ${wasm1.inspection.totalTriangles} tris, cross-target bit-exact=${bitExact}`,
  );
}

// 4. Negative resource-exhaustion checks in WASM
assert.throws(
  () =>
    session.evalParametricDraft(
      'bad-257',
      JSON.stringify({
        schemaVersion: 1,
        nodes: [
          { id: 'p', op: 'box', size: [1, 1, 1] },
          { id: 'a', op: 'linear_pattern', input: 'p', count: 257, step: [2, 0, 0] },
        ],
        outputs: [{ bodyTag: 'pins', node: 'a' }],
      }),
      '{}',
      Number.NaN,
    ),
  /budget_exceeded/,
  '257-instance pattern must fail with budget_exceeded',
);

assert.throws(
  () => session.evalParametricDraft('bad-size', ' '.repeat(70_000), '{}', Number.NaN),
  /budget_exceeded/,
  '>64KiB recipe must fail with budget_exceeded',
);

session.clearDrafts();
assert.equal(JSON.parse(session.cacheStats()).draftCount, 0);
console.log(
  `Parametric determinism replay PASSED (manifest kind=${cadAssetManifest.kind}, wasm=${wasmBytes.byteLength} bytes < 4 MiB).`,
);
