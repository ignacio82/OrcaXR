#!/usr/bin/env node
/**
 * Generates & verifies `testdata/cross-platform/short-prime-tower-vectors.json`
 * containing the adversarial G-code corpus and negative-control corpus for
 * Clearance-Checked "Short Prime Tower (No Sparse Layers)".
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const outPath = resolve(root, 'testdata/cross-platform/short-prime-tower-vectors.json');
const writeMode = process.argv.includes('--write');

const U1_ENVELOPE = {
  bedRectMm: { xMin: 0.5, yMin: 1.0, xMax: 270.5, yMax: 271.0 },
  maxSafeZMm: 266.5,
  shroudExtentsMm: { negX: 28.0, posX: 48.0, negY: 42.0, posY: 35.0 },
  gantryRodClearanceMm: 20.0,
  gantryYBandMm: { negY: 38.0, posY: 45.0 },
  dockMacroSafeZMarginMm: 2.0,
  startPurgeKeepoutsMm: [{ xMin: 0.5, yMin: 1.0, xMax: 150.0, yMax: 6.0 }],
  bedExcludeRectsMm: [],
  expectedTowerRectMm: { xMin: 15.0, yMin: 15.0, xMax: 65.0, yMax: 65.0 },
};

const ECC_ENVELOPE = {
  bedRectMm: { xMin: 0.0, yMin: 0.0, xMax: 256.0, yMax: 256.0 },
  maxSafeZMm: 254.0,
  shroudExtentsMm: { negX: 30.0, posX: 30.0, negY: 35.0, posY: 35.0 },
  gantryRodClearanceMm: 18.0,
  gantryYBandMm: { negY: 35.0, posY: 35.0 },
  dockMacroSafeZMarginMm: 2.0,
  startPurgeKeepoutsMm: [{ xMin: 0.0, yMin: 0.0, xMax: 140.0, yMax: 5.0 }],
  bedExcludeRectsMm: [],
  expectedTowerRectMm: { xMin: 15.0, yMin: 15.0, xMax: 65.0, yMax: 65.0 },
};

const payload = {
  version: 1,
  envelopes: {
    snapmakerU1: U1_ENVELOPE,
    elegooCentauriCarbon: ECC_ENVELOPE,
  },
  adversarial: [
    {
      name: 'diagonal_plunge_collision',
      envelope: 'snapmakerU1',
      expectedStatus: 'blocked',
      expectedMode: 'toolheadShroud',
      gcode:
        'G90\nM83\n;LAYER_CHANGE\n;TYPE:Outer wall\nG1 Z0.25\nG1 X120 Y200\nG1 X140 Y200 E0.5\n' +
        ';LAYER_CHANGE\n;TYPE:Outer wall\nG1 Z40.0\nG1 X120 Y200\nG1 X140 Y200 E0.5\n' +
        'G1 X30 Y30 Z0.45\n',
    },
    {
      name: 'low_z_toolchange_macro',
      envelope: 'snapmakerU1',
      expectedStatus: 'blocked',
      expectedMode: 'opaqueMacroLowZ',
      gcode:
        'G90\nM83\n;LAYER_CHANGE\nG1 Z0.25\nG1 X120 Y200\nG1 X140 Y200 E0.5\n' +
        ';LAYER_CHANGE\nG1 Z40.0\nG1 X120 Y200\nG1 X140 Y200 E0.5\n' +
        'G1 Z42.0\nG1 X30 Y30\nG1 Z2.0\nT1\n',
    },
    {
      name: 'corexy_gantry_collision_across_bed_width',
      envelope: 'snapmakerU1',
      expectedStatus: 'blocked',
      expectedMode: 'gantryRodBand',
      gcode:
        'G90\nM83\n;LAYER_CHANGE\nG1 Z0.25\nG1 X200 Y30\nG1 X220 Y30 E0.5\n' +
        ';LAYER_CHANGE\nG1 Z40.0\nG1 X200 Y30\nG1 X220 Y30 E0.5\n' +
        'G1 Z42.5\nG1 X30 Y30\nG1 Z0.45\n',
    },
    {
      name: 'unknown_opaque_macro_even_at_high_z',
      envelope: 'snapmakerU1',
      expectedStatus: 'blocked',
      expectedMode: 'unknownOpaqueMacro',
      gcode:
        'G90\nM83\n;LAYER_CHANGE\nG1 Z0.25\nG1 X120 Y200\nG1 X140 Y200 E0.5\n' +
        ';LAYER_CHANGE\nG1 Z40.0\nG1 X120 Y200\nG1 X140 Y200 E0.5\n' +
        'G1 Z42.5\nCUSTOM_UNVERIFIED_MACRO\n',
    },
    {
      name: 'missing_layer_markers',
      envelope: 'snapmakerU1',
      expectedStatus: 'blocked',
      expectedMode: 'missingLayerMarkers',
      gcode: 'G90\nM83\nG1 Z0.25\nG1 X120 Y200\nG1 X140 Y200 E0.5\n',
    },
    {
      name: 'g92_xyz_coordinate_shift_forbidden',
      envelope: 'snapmakerU1',
      expectedStatus: 'blocked',
      expectedMode: 'unknownOpaqueMacro',
      gcode: 'G90\nM83\n;LAYER_CHANGE\nG1 Z0.25\nG1 X120 Y200\nG1 X140 Y200 E0.5\nG92 Z0\n',
    },
    {
      name: 'layer_zero_footprint_overlap',
      envelope: 'snapmakerU1',
      expectedStatus: 'blocked',
      expectedMode: 'layerZeroFootprintOverlap',
      gcode:
        'G90\nM83\n;LAYER_CHANGE\n;TYPE:Outer wall\nG1 Z0.25\nG1 X30 Y30\nG1 X40 Y30 E0.5\n' +
        ';TYPE:Prime tower\nG1 X30 Y30\nG1 X40 Y30 E0.5\n; WIPE_TOWER_END\n',
    },
    {
      name: 'unclosed_prime_tower_marker',
      envelope: 'snapmakerU1',
      expectedStatus: 'blocked',
      expectedMode: 'unclosedPrimeTower',
      gcode:
        'G90\nM83\n;LAYER_CHANGE\n;TYPE:Outer wall\nG1 Z0.25\nG1 X120 Y200\nG1 X140 Y200 E0.5\n' +
        ';TYPE:Prime tower\nG1 X30 Y30\nG1 X45 Y30 E0.5\n',
    },
  ],
  negativeControls: [
    {
      name: 'clean_u1_short_tower_sequence_with_stationary_macros',
      envelope: 'snapmakerU1',
      expectedStatus: 'passed',
      gcode:
        'G90\nM83\n;LAYER_CHANGE\n;TYPE:Outer wall\nG1 Z0.25 F3000\nG1 X120 Y200\nG1 X140 Y200 E0.5\n' +
        ';TYPE:Prime tower\nG1 X30 Y30\nG1 X50 Y30 E0.5\n; WIPE_TOWER_END\n' +
        ';LAYER_CHANGE\n;TYPE:Outer wall\nG1 Z40.0 F3000\nG1 X120 Y200\nG1 X140 Y200 E0.5\n' +
        'G1 Z42.0 F3000\nT1\nG90\nG1 Z42.0 F3000\nG1 X30 Y30\nG1 Z.45\nG4 S0\nG92 E0\nM220 B\n' +
        ';TYPE:Prime tower\nG1 X50 Y30 E0.5\n; WIPE_TOWER_END\nM220 R\nG1 Z42.0 F3000\nTIMELAPSE_STOP\nPRINT_END\n',
    },
    {
      name: 'clean_elegoo_cc_semm_with_arc_fitting',
      envelope: 'elegooCentauriCarbon',
      expectedStatus: 'passed',
      gcode:
        'G90\nM83\n;LAYER_CHANGE\n;TYPE:Outer wall\nG1 Z0.20 F3000\nG1 X150 Y180\nG2 X160 Y190 I5 J5 E0.4\n' +
        ';TYPE:Prime tower\nG1 X25 Y25\nG1 X45 Y25 E0.4\n; WIPE_TOWER_END\n' +
        ';LAYER_CHANGE\n;TYPE:Outer wall\nG1 Z30.0 F3000\nG1 X150 Y180\nG1 X160 Y180 E0.4\n' +
        'G1 Z32.5 F3000\nM6211\nT1\nG90\nG1 Z32.5 F3000\nG1 X25 Y25\nG1 Z0.40\n' +
        ';TYPE:Prime tower\nG1 X45 Y25 E0.4\n; WIPE_TOWER_END\nG1 Z32.5 F3000\nM749\n',
    },
  ],
};

const formatted = JSON.stringify(payload, null, 2) + '\n';
if (writeMode) {
  writeFileSync(outPath, formatted, 'utf8');
  console.log(
    `Wrote short-prime-tower-vectors.json (${payload.adversarial.length} adversarial, ${payload.negativeControls.length} negative controls).`,
  );
} else {
  const existing = readFileSync(outPath, 'utf8');
  if (existing !== formatted) {
    console.error('short-prime-tower-vectors.json is out of date; run node tools/cross-platform/short-prime-tower-vectors.mjs --write');
    process.exit(1);
  }
  console.log(
    `Verified short-prime-tower-vectors.json (${payload.adversarial.length} adversarial, ${payload.negativeControls.length} negative controls).`,
  );
}
