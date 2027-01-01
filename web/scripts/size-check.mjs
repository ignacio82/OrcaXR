import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';

function resolveHtmlEntryChunk(indexHtml, emittedJs) {
  const sources = [...indexHtml.matchAll(/<script\b[^>]*>/gi)]
    .filter(([tag]) => /\btype\s*=\s*(["'])module\1/i.test(tag))
    .map(([tag]) => /\bsrc\s*=\s*(["'])([^"']+)\1/i.exec(tag)?.[2])
    .filter(Boolean)
    .map((source) => decodeURIComponent(source.split(/[?#]/, 1)[0]));
  assert.equal(sources.length, 1, `Expected exactly one module entry script in index.html, found ${sources.length}.`);
  const source = sources[0];
  assert.match(source, /(?:^|\/)assets\/[^/]+\.js$/, `Unexpected production entry path ${source}.`);
  const name = basename(source);
  const matches = emittedJs.filter((file) => file.name === name);
  assert.equal(matches.length, 1, `Production entry ${name} was not emitted exactly once.`);
  return matches[0];
}

function selfTestEntryResolution() {
  const emitted = [
    { name: 'index-helper.js', bytes: 7_251 },
    { name: 'index-entry.js', bytes: 2_072_668 },
  ];
  assert.equal(
    resolveHtmlEntryChunk('<script type="module" crossorigin src="/assets/index-entry.js"></script>', emitted).name,
    'index-entry.js',
  );
  assert.throws(() => resolveHtmlEntryChunk('<script type="module" src="/assets/missing.js"></script>', emitted));
  assert.throws(() => resolveHtmlEntryChunk('<script type="module" src="../outside.js"></script>', emitted));
}

selfTestEntryResolution();

const dist = resolve(import.meta.dirname, '..', 'dist');
const assets = join(dist, 'assets');
const files = readdirSync(assets).map((name) => ({ name, bytes: statSync(join(assets, name)).size }));
const js = files.filter((file) => extname(file.name) === '.js');
const css = files.filter((file) => extname(file.name) === '.css');
const main = resolveHtmlEntryChunk(readFileSync(join(dist, 'index.html'), 'utf8'), js);

// Raised from 2,350,000 to 2,400,000 on 2026-12-12 after sparse-slot remap and
// filament/print-start updates pushed the main chunk to 2,350,419 bytes (+419 B),
// and Change Model Colors added schema-1 wire codecs, RemapModelColorsCommand,
// model_color_usage, and live Three.js preview overrides while code-splitting
// ChangeModelColorsController and ChangeModelColorsPanel into on-demand chunks.
// Raised from 2,400,000 to 2,500,000 on 2026-12-26 after Easy-Release Support
// Interface and Clearance-Checked Short Prime Tower added generated schema-1
// wire codecs (project-intents.ts), preflight issue composition, controller
// routing, and Three.js clearance-envelope rendering while code-splitting
// SupportInterfacePanel, supportInterfaceCopy, and RustShortTowerVerifier into
// on-demand chunks (main=2,461,595 bytes).
assert.ok(main.bytes <= 2_500_000, `Main chunk ${main.name} is ${main.bytes} bytes (budget 2,500,000).`);
for (const file of js) {
  assert.ok(file.bytes <= 5_200_000, `Chunk ${file.name} is ${file.bytes} bytes (budget 5,200,000).`);
}
const jsTotal = js.reduce((sum, file) => sum + file.bytes, 0);
const cssTotal = css.reduce((sum, file) => sum + file.bytes, 0);
// Roughly 7.2 MB of the total is pinned vendor code — the splat renderer, three,
// uikit, the bundled font, the XR Blocks vision/audio bundles — which no feature
// work can move. The total is a ceiling on that floor, not the regression signal;
// the main-chunk budget above is what actually catches a feature growing the app.
// Raised from 10,000,000 on 2026-08-16 when P6.4 landed with 18 KB of headroom left.
// Raised again from 10,500,000 on 2026-08-25 for the immersive shell redesign,
// which added ~29 KB of spatial UI and moved ~66 KB of it out of the main chunk
// into its own on-demand `immersive` chunk — the main chunk fell 37 KB.
// Raised again from 10,600,000 on 2026-10-08 when canonical admission gained the
// schema-1 shape table generated from the native core (7.5 KB, in the lazily
// loaded serializer chunk; the main chunk did not grow).
// Raised again from 10,650,000 on 2026-10-09 when printer connections moved onto
// the shared core: its transport, session and workflow hosts and the WASM glue
// (45 KB) load on demand in their own chunk; the main chunk grew 6.4 KB for
// choosing between implementations.
// Raised again from 10,700,000 on 2026-10-10 when the G-code preview worker took
// the artifact summary from the shared core: its decoder and generated validators
// add 3.1 KB to the on-demand worker chunk (the main chunk did not grow), which
// left the total 551 bytes over.
// Raised again from 10,750,000 on 2026-11-29 when the shared project core
// worker became the default browser session authority: its on-demand worker
// chunk (projectSession.worker, ~67 KB) and ProjectSessionBridge add ~134 KB
// to total JS while main stays under its 2.35 MB ceiling.
// Raised again from 10,950,000 on 2026-12-12 when Change Model Colors added
// on-demand ChangeModelColorsController/Panel chunks (~22 KB), the XR panel,
// and schema-1 remap codecs/commands/preview overrides (~24 KB).
// Raised again from 11,050,000 on 2026-12-18 when Wave Overhangs Phase 1 added
// on-demand WaveOverhangsPanel (~19 KB), waveOverhangs presets/audit/coupon (~32 KB),
// and XrWaveOverhangsPanel while main stayed under its 2.40 MB ceiling.
// Raised again from 11,150,000 to 11,250,000 on 2026-12-26 for Easy-Release Support
// Interface and Clearance-Checked Short Prime Tower (on-demand SupportInterfacePanel,
// supportInterfaceCopy, RustShortTowerVerifier, XR settings controls, and schema-1
// wire codecs; JS total=11,189,998 bytes).
// Raised from 11,250,000 to 11,450,000 for Wave 1 Snapmaker U1 native controls,
// WebSocket auth, 4-head telemetry, U1 camera monitor fallback, and schema-1 wire codecs.
// Raised from 11,450,000 to 11,700,000 for Phase B Wave 4/5 Live 3D Print Twin,
// offscreen growth video export, and procedural offline Demo U1 on-demand chunks.
assert.ok(jsTotal <= 11_700_000, `JavaScript total is ${jsTotal} bytes (budget 11,700,000).`);
assert.ok(cssTotal <= 200_000, `CSS total is ${cssTotal} bytes (budget 200,000).`);
console.log(`Bundle budgets passed: main=${main.bytes}, JS total=${jsTotal}, CSS total=${cssTotal}.`);
