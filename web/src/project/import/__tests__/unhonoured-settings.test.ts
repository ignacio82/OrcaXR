/**
 * A setting we preserve but do not apply must not arrive silently (P5.3.3, P5.3.4).
 *
 * `use_surface` and `per_glyph` round-trip faithfully and change nothing.
 * Preserving them is right: dropping a setting silently loses someone's work.
 * But arriving with one and saying nothing is its own silent divergence — the
 * operator opens a project whose text is projected onto a curved surface, gets
 * a flat extrusion, and has nothing telling them the geometry is not what the
 * file describes.
 */

import assert from 'node:assert/strict';

import { entityId } from '../../domain/ids';
import { contentDigest } from '../../assets';
import { BbsProjectImportParser } from '../BbsProjectImportParser';
import { Bbs3mfProjectSerializer } from '../../serialization/Bbs3mfProjectSerializer';
import { createProjectFixture } from '../../__tests__/fixtures';
import { cloneProjectState, projectFingerprint } from '../../domain/canonical';
import { buildEmbossedMesh, DEFAULT_EMBOSS_FONT_PROPERTY } from '../../objects/emboss';
import type { EmbossTextConfiguration, GlyphOutline, GlyphOutlineSource } from '../../objects/emboss';
import type { SurfaceTriangle } from '../../objects/extrude';

/** A single square glyph, enough to produce a mesh worth comparing. */
const SQUARE_GLYPH: GlyphOutline = {
  advance: 1000,
  contours: [
    {
      points: [
        [0, 0],
        [1000, 0],
        [1000, 1000],
        [0, 1000],
      ],
    },
  ],
};

function squareFont(): GlyphOutlineSource {
  return { unitsPerEm: 1000, outline: () => SQUARE_GLYPH };
}

function slopedSurface(): readonly SurfaceTriangle[] {
  return [
    [
      [-20, -20, -4],
      [20, -20, 4],
      [20, 20, 4],
    ],
    [
      [-20, -20, -4],
      [20, 20, 4],
      [-20, 20, -4],
    ],
  ];
}

function attachSvg(state: ReturnType<typeof cloneProjectState>): {
  descriptor: ReturnType<typeof createProjectFixture>['asset']['descriptor'];
  bytes: Uint8Array;
} {
  const bytes = new TextEncoder().encode(
    '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>',
  );
  const descriptor = {
    id: entityId<'asset'>('import:test:svg-drawing'),
    kind: 'extension' as const,
    digest: contentDigest(bytes),
    byteLength: bytes.byteLength,
    mediaType: 'image/svg+xml',
  };
  state.sourceAssets.push(descriptor);
  for (const plate of state.plates) {
    for (const object of plate.objects) {
      for (const volume of object.volumes) {
        volume.embossSvg = {
          pathIn3mf: 'Metadata/svg/part-1/logo.svg',
          drawingAssetId: descriptor.id,
          depthMm: 1,
          useSurface: true,
          widthMm: 10,
        };
      }
    }
  }
  return { descriptor, bytes };
}

function embossConfiguration(overrides: Partial<EmbossTextConfiguration> = {}): EmbossTextConfiguration {
  return {
    text: 'A',
    styleName: 'Test',
    fontDescriptor: 'test-descriptor',
    fontDescriptorType: 'test',
    font: DEFAULT_EMBOSS_FONT_PROPERTY,
    projection: { depthMm: 1, useSurface: false },
    ...overrides,
  };
}

let passed = 0;
async function test(name: string, run: () => Promise<void>): Promise<void> {
  await run();
  passed += 1;
  console.log(`  ✓ ${name}`);
}

/** Serialize a fixture, optionally with an unhonoured flag set on a volume. */
async function archive(
  mutate?: (
    state: ReturnType<typeof cloneProjectState>,
  ) => { descriptor: ReturnType<typeof createProjectFixture>['asset']['descriptor']; bytes: Uint8Array } | void,
): Promise<Uint8Array> {
  const fixture = createProjectFixture();
  const state = cloneProjectState(fixture.state);
  const extra = mutate?.(state);
  return (
    await new Bbs3mfProjectSerializer().serialize({
      state,
      assets: [{ descriptor: fixture.asset.descriptor, bytes: fixture.asset.bytes }, ...(extra ? [extra] : [])],
      sourceRevision: 1,
      sourceHash: projectFingerprint(state),
    })
  ).bytes;
}

async function diagnosticsFor(bytes: Uint8Array): Promise<readonly { code: string; message: string }[]> {
  const parsed = await new BbsProjectImportParser().parse({
    mode: 'replace',
    bytes,
    fileName: 'project.3mf',
  } as never);
  return (parsed.diagnostics ?? []) as readonly { code: string; message: string }[];
}

await test('an ordinary project imports with no unhonoured-setting warning', async () => {
  // The control. If this fired on every import the warning would be noise and
  // an operator would learn to ignore the one that matters.
  const diagnostics = await diagnosticsFor(await archive());
  assert.equal(
    diagnostics.some((entry) => entry.code.startsWith('unhonoured-')),
    false,
  );
});

await test('text surface projection and per-glyph settings are honoured without unhonoured warnings', async () => {
  const bytes = await archive((state) => {
    for (const plate of state.plates) {
      for (const object of plate.objects) {
        for (const volume of object.volumes) {
          volume.embossText = embossConfiguration({
            text: 'AB',
            font: { ...DEFAULT_EMBOSS_FONT_PROPERTY, perGlyph: true },
            projection: { depthMm: 1, useSurface: true },
          });
        }
      }
    }
  });
  const diagnostics = await diagnosticsFor(bytes);
  assert.equal(
    diagnostics.some((entry) => entry.code.startsWith('unhonoured-')),
    false,
  );
});

await test('an SVG project that projects onto the surface says the geometry will differ', async () => {
  const bytes = await archive((state) => attachSvg(state));
  const diagnostics = await diagnosticsFor(bytes);
  const notice = diagnostics.find((entry) => entry.code === 'unhonoured-use_surface');
  assert.ok(notice, 'the operator is told, rather than finding out from the print');
  assert.match(notice.message, /extrudes flat/);
  assert.match(notice.message, /differs from what the file describes/);
  assert.doesNotMatch(notice.message, /unsupported|not implemented|roadmap/i);
});

await test('emboss text surface projection changes geometry when sloped surface triangles are provided', async () => {
  const flat = buildEmbossedMesh(embossConfiguration({ projection: { depthMm: 1, useSurface: false } }), squareFont());
  const projected = buildEmbossedMesh(
    embossConfiguration({ projection: { depthMm: 1, useSurface: true } }),
    squareFont(),
    slopedSurface(),
  );
  assert.notDeepEqual(projected.positions, flat.positions);
});

console.log(`\nUnhonoured settings: ${passed} tests passed.`);
