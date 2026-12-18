/**
 * Wave overhangs — lazy UI presentation layer owning static literal `t(...)`
 * strings, tooltips, notices, and row notes. Pure contract evaluation lives in
 * `waveOverhangsEvaluator.ts` (text-free) backed by `contracts/wave-overhangs.json`.
 */
import { t } from '../l10n/t';
import {
  WAVE_MASTER_KEY,
  WAVE_OPTION_GROUPS,
  WAVE_OVERHANGS_UPSTREAM,
  WAVE_OVERHANG_KEYS,
  WAVE_OVERHANG_OPTIONS,
  WAVE_PRINT_SPEED_GUIDANCE,
  boolOf,
  isWaveOverhangKey,
  parseWaveValue,
  resolveWaveSettings,
  serializeWaveValue,
  steppedWaveValue,
  waveCustomInitialValue,
  waveFlowForNozzle,
  waveGenerationBlockers,
  waveMaterialAssessment,
  waveMaterialAssessmentEntries,
  waveNozzleDiameter,
  waveNozzleDiametersForTools,
  waveNozzleTempSafety,
  waveOption,
  waveValueProblemCode,
  withWaveAuto,
  withWaveBatchOverrides,
  withWaveCornerTaperInit,
  withWaveCustom,
  withWaveTargetOrClear,
  withoutUnknownWaveKeys,
  withoutWaveOverrides,
  withoutWaveValue,
  type ActiveToolNozzle,
  type WaveBatchError,
  type WaveBatchResult,
  type WaveDisclosureTier,
  type WaveGenerationBlocker,
  type WaveMaterialAssessment,
  type WaveMaterialEntry,
  type WaveNozzleTempSafety,
  type WaveOptionGroupId,
  type WaveOptionKind,
  type WaveOptionState,
  type WaveOptionValue,
  type WaveOverhangOption,
  type WaveSettingsSnapshot,
  type WaveSettingsState,
  type WaveValueProblemCode,
  type WaveValueSource,
} from './waveOverhangsEvaluator';
import { hasScopedWaveOverrides, projectUsesWaveOverhangs, type WaveProjectShape } from './waveOverhangsProject';

export {
  WAVE_MASTER_KEY,
  WAVE_OPTION_GROUPS,
  WAVE_OVERHANGS_UPSTREAM,
  WAVE_OVERHANG_KEYS,
  WAVE_OVERHANG_OPTIONS,
  WAVE_PRINT_SPEED_GUIDANCE,
  hasScopedWaveOverrides,
  isWaveOverhangKey,
  parseWaveValue,
  projectUsesWaveOverhangs,
  resolveWaveSettings,
  serializeWaveValue,
  steppedWaveValue,
  waveCustomInitialValue,
  waveFlowForNozzle,
  waveGenerationBlockers,
  waveMaterialAssessment,
  waveMaterialAssessmentEntries,
  waveNozzleDiameter,
  waveNozzleDiametersForTools,
  waveNozzleTempSafety,
  waveOption,
  waveValueProblemCode,
  withWaveAuto,
  withWaveBatchOverrides,
  withWaveCornerTaperInit,
  withWaveCustom,
  withWaveTargetOrClear,
  withoutUnknownWaveKeys,
  withoutWaveOverrides,
  withoutWaveValue,
  type ActiveToolNozzle,
  type WaveBatchError,
  type WaveBatchResult,
  type WaveDisclosureTier,
  type WaveGenerationBlocker,
  type WaveMaterialAssessment,
  type WaveMaterialEntry,
  type WaveNozzleTempSafety,
  type WaveOptionGroupId,
  type WaveOptionKind,
  type WaveOptionState,
  type WaveOptionValue,
  type WaveOverhangOption,
  type WaveProjectShape,
  type WaveSettingsSnapshot,
  type WaveSettingsState,
  type WaveValueProblemCode,
  type WaveValueSource,
};

function own(record: Readonly<Record<string, unknown>>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

/** Localized reason why the engine would refuse `value`, or `undefined` when valid. */
export function waveValueProblem(option: WaveOverhangOption, value: WaveOptionValue): string | undefined {
  const problem = waveValueProblemCode(option, value);
  if (!problem) return undefined;
  switch (problem.code) {
    case 'bool':
      return t('settings.wave.problem.bool', 'Choose on or off.');
    case 'choice':
      return t('settings.wave.problem.choice', 'Choose one of the listed values.');
    case 'number':
      return t('settings.wave.problem.number', 'Enter a number.');
    case 'integer':
      return t('settings.wave.problem.integer', 'Enter a whole number.');
    case 'min':
      return t('settings.wave.problem.min', 'The smallest value the engine accepts is {min}.', { min: problem.min });
    case 'max':
      return t('settings.wave.problem.max', 'The largest value the engine accepts is {max}.', { max: problem.max });
  }
}

export class WaveValueError extends Error {
  override readonly name = 'WaveValueError';
}

export function withWaveValue(
  overrides: Readonly<Record<string, unknown>>,
  key: string,
  value: WaveOptionValue,
): Record<string, unknown> {
  const option = waveOption(key);
  if (!option) throw new WaveValueError(`Unknown wave-overhang option: ${key}`);
  const problem = waveValueProblem(option, value);
  if (problem) throw new WaveValueError(problem);
  return { ...overrides, [key]: serializeWaveValue(option, value) };
}

// ---- what a panel says ------------------------------------------------------

export interface WaveOverhangsProjectSnapshot extends WaveSettingsSnapshot {
  readonly effectiveConfig: Readonly<Record<string, unknown>>;
  readonly guard?: { readonly sourceRevision: number; readonly sourceHash: string };
  readonly busy?: boolean;
}

export interface WaveOverhangsPort {
  getState(): WaveOverhangsProjectSnapshot;
  subscribe?(listener: () => void): () => void;
  apply(next: Record<string, unknown>, basis: WaveOverhangsProjectSnapshot): void | Promise<void>;
  onError?(error: unknown): void;
}

export type WaveNoteTone = 'warn' | 'info';

export type WaveNoteFixId = 'use-nozzle-flow' | 'initialize-corner-taper';

export interface WaveNote {
  readonly tone: WaveNoteTone;
  readonly text: string;
  readonly fix?: { readonly id: WaveNoteFixId; readonly label: string; readonly value?: WaveOptionValue };
}

export type WaveNoticeKind =
  | 'detect-overhang-wall'
  | 'no-walls'
  | 'spiral-vase'
  | 'material'
  | 'material-untested'
  | 'nozzle-flow-mismatch'
  | 'mixed-nozzle-bores'
  | 'multi-material-nozzle-temp'
  | 'scoped-wave-overrides'
  | 'unknown-keys';

export type WaveNoticeFix = 'enable-overhang-detection' | 'remove-unknown' | 'use-nozzle-flow';

export interface WaveNotice {
  readonly kind: WaveNoticeKind;
  readonly text: string;
  readonly fix?: { readonly id: WaveNoticeFix; readonly label: string; readonly value?: WaveOptionValue };
}

export function waveSourceLabel(source: WaveValueSource): string {
  switch (source) {
    case 'override':
      return t('settings.wave.source.override', 'set here');
    case 'inherited':
      return t('settings.wave.source.inherited', 'from profile');
    case 'default':
      return t('settings.wave.source.default', 'engine default');
  }
}

function auxiliaryFanFitted(config: Readonly<Record<string, unknown>>): boolean {
  return boolOf(config.auxiliary_fan, false);
}

export function waveOptionNotes(
  entry: WaveOptionState,
  state: WaveSettingsState,
  effectiveConfig: Readonly<Record<string, unknown>>,
  activeToolheads?: readonly number[],
): readonly WaveNote[] {
  const { option, value } = entry;
  const notes: WaveNote[] = [];
  const text = waveOptionText(option.key);
  if (entry.rejected !== undefined) {
    notes.push({
      tone: 'warn',
      text: t(
        'settings.wave.note.rejected',
        'The stored value “{value}” is not one the engine accepts, so it uses its default instead.',
        { value: entry.rejected },
      ),
    });
  }
  if (option.inert) {
    notes.push({
      tone: 'info',
      text: t('settings.wave.note.inert', 'Has no effect in this engine; kept so profiles that set it still load.'),
    });
  }
  if (option.develop) notes.push({ tone: 'info', text: t('settings.wave.note.develop', 'Developer setting.') });
  if (option.passthrough !== undefined && value === option.passthrough && text.passthroughHint) {
    notes.push({ tone: 'info', text: text.passthroughHint });
  }
  const number = typeof value === 'number' ? value : undefined;
  const valueOf = (key: string) => state.options.find((candidate) => candidate.option.key === key)?.value;
  switch (option.key) {
    case 'support_remaining_areas_after_wave_overhangs':
      if (value === true && !boolOf(effectiveConfig.enable_support, false)) {
        notes.push({
          tone: 'info',
          text: t(
            'settings.wave.note.supportsDisabled',
            'Global supports are currently off, so no extra support structures will be generated unless you enable supports.',
          ),
        });
      }
      break;
    case 'wave_overhang_print_speed':
      if (number !== undefined && number > WAVE_PRINT_SPEED_GUIDANCE.defeatsAbove) {
        notes.push({
          tone: 'warn',
          text: t(
            'settings.wave.note.speedTooFast',
            'Above about {limit} mm/s the rings have no time to set before the next one anchors; {min}–{max} mm/s is the useful range.',
            {
              limit: WAVE_PRINT_SPEED_GUIDANCE.defeatsAbove,
              min: WAVE_PRINT_SPEED_GUIDANCE.usualMin,
              max: WAVE_PRINT_SPEED_GUIDANCE.usualMax,
            },
          ),
        });
      }
      break;
    case 'wave_overhang_flow_mm3_per_mm': {
      const nozzle = waveNozzleDiameter(effectiveConfig, activeToolheads);
      if (nozzle === undefined || number === undefined) break;
      const suggested = waveFlowForNozzle(nozzle);
      if (Math.abs(suggested - number) < 0.005) break;
      notes.push({
        tone: 'info',
        text: t('settings.wave.note.flowForNozzle', 'For this {nozzle} mm nozzle, start at {flow} mm³/mm.', {
          nozzle,
          flow: suggested,
        }),
        fix: {
          id: 'use-nozzle-flow',
          label: t('settings.wave.note.flowUse', 'Use {flow}', { flow: suggested }),
          value: suggested,
        },
      });
      break;
    }
    case 'wave_overhang_line_spacing_corner': {
      const spacing = valueOf('wave_overhang_line_spacing');
      if (number !== undefined && number > 0 && typeof spacing === 'number' && number >= spacing) {
        notes.push({
          tone: 'warn',
          text: t(
            'settings.wave.note.cornerSpacingTooWide',
            'Must be smaller than Line spacing ({spacing} mm) to take effect.',
            { spacing },
          ),
        });
      }
      break;
    }
    case 'wave_overhang_corner_taper_enable': {
      const spacing = valueOf('wave_overhang_line_spacing_corner');
      const distance = valueOf('wave_overhang_corner_taper_distance');
      if (value === true && (spacing === 0 || distance === 0)) {
        notes.push({
          tone: 'warn',
          text: t(
            'settings.wave.note.cornerIncomplete',
            'Corner reinforcement stays off until Corner line spacing and Corner taper distance are both above 0.',
          ),
          fix: {
            id: 'initialize-corner-taper',
            label: t('settings.wave.note.initCornerTaper', 'Set starter values'),
          },
        });
      }
      break;
    }
    case 'wave_overhang_nozzle_temp': {
      if (number !== undefined && number > 0) {
        const safety = waveNozzleTempSafety(effectiveConfig, activeToolheads);
        if (number < safety.minSafeTemp) {
          notes.push({
            tone: 'warn',
            text: t(
              'settings.wave.note.nozzleTempTooLow',
              '{temp} °C is below the safe minimum ({min} °C) for the active filament and risks cold extrusion or a jam.',
              { temp: number, min: safety.minSafeTemp },
            ),
          });
        }
      }
      break;
    }
    case 'wave_overhang_floor_use_hilbert': {
      const floors = valueOf('wave_overhang_floor_layers');
      if (floors === 0) {
        notes.push({
          tone: 'info',
          text: t(
            'settings.wave.note.hilbertDisabledFloorZero',
            'Floor layers is 0, so no floor pattern prints above the wave.',
          ),
        });
      }
      break;
    }
    case 'wave_overhang_floor_hilbert_layers':
    case 'wave_overhang_floor_speed_ramp': {
      const floors = valueOf('wave_overhang_floor_layers');
      if (number !== undefined && typeof floors === 'number' && number > floors) {
        notes.push({
          tone: 'info',
          text: t('settings.wave.note.cappedByFloors', 'Capped at Floor layers ({floors}).', { floors }),
        });
      }
      if (option.key === 'wave_overhang_floor_speed_ramp' && number !== undefined && number > 0) {
        const hilbertEnabled = valueOf('wave_overhang_floor_use_hilbert') === true;
        const floorPrintSpeed = valueOf('wave_overhang_floor_print_speed');
        const floorPerimeterSpeed = valueOf('wave_overhang_floor_perimeter_speed');
        const effectivePrintSpeed = hilbertEnabled && typeof floorPrintSpeed === 'number' ? floorPrintSpeed : 0;
        const effectivePerimSpeed = typeof floorPerimeterSpeed === 'number' ? floorPerimeterSpeed : 0;
        if (effectivePrintSpeed === 0 && effectivePerimSpeed === 0) {
          notes.push({
            tone: 'info',
            text: t(
              'settings.wave.note.nothingToRamp',
              'No floor speed override is active, so there is nothing to ramp back.',
            ),
          });
        }
      }
      break;
    }
    case 'wave_overhang_floor_layers':
      if (number === 0) {
        notes.push({
          tone: 'info',
          text: t(
            'settings.wave.note.floorZero',
            'No solid layers: the layer above the wave goes straight to sparse infill.',
          ),
        });
      }
      break;
    case 'wave_overhang_aux_fan_speed':
    case 'wave_overhang_floor_aux_fan_speed':
      if (number !== undefined && number >= 0 && !auxiliaryFanFitted(effectiveConfig)) {
        notes.push({
          tone: 'warn',
          text: t(
            'settings.wave.note.noAuxFan',
            'This printer has no auxiliary fan enabled, so this setting has no effect.',
          ),
        });
      }
      break;
  }
  return notes;
}

export function waveNotices(state: WaveSettingsState, snapshot: WaveOverhangsProjectSnapshot): readonly WaveNotice[] {
  const notices: WaveNotice[] = [];
  const activeTools = snapshot.activeToolheads;
  if (!state.enabled && snapshot.hasScopedWaveOverrides) {
    notices.push({
      kind: 'scoped-wave-overrides',
      text: t(
        'settings.wave.notice.scopedWaveOverrides',
        'Wave overhangs are enabled at object, part, or height-range scope in this imported project while the project switch is off. Imported values are preserved when slicing.',
      ),
    });
  }
  if (state.enabled) {
    for (const blocker of waveGenerationBlockers(snapshot.effectiveConfig)) {
      switch (blocker) {
        case 'detect-overhang-wall-off':
          notices.push({
            kind: 'detect-overhang-wall',
            text: t(
              'settings.wave.notice.detectOverhangWall',
              'Detect overhang walls is off, so the engine generates no waves at all.',
            ),
            fix: { id: 'enable-overhang-detection', label: t('settings.wave.notice.turnOn', 'Turn it on') },
          });
          break;
        case 'no-walls':
          notices.push({
            kind: 'no-walls',
            text: t(
              'settings.wave.notice.noWalls',
              'Walls is set to 0. Waves are built in the wall pass, so none are generated.',
            ),
          });
          break;
        case 'spiral-vase':
          notices.push({
            kind: 'spiral-vase',
            text: t(
              'settings.wave.notice.spiralVase',
              'Spiral vase is on. It prints no overhang walls, so no waves are generated.',
            ),
          });
          break;
      }
    }
    const materials = waveMaterialAssessment(snapshot.effectiveConfig, activeTools);
    const materialEntries = waveMaterialAssessmentEntries(snapshot.effectiveConfig, activeTools);
    if (materials.poor.length > 0) {
      const tagged =
        activeTools && activeTools.length > 0
          ? materialEntries
              .filter((e) => e.status === 'poor')
              .map((e) => `Toolhead ${e.toolIndex + 1} (${e.material})`)
              .join(', ')
          : materials.poor.join(', ');
      notices.push({
        kind: 'material',
        text: t(
          'settings.wave.notice.materialPoor',
          'Upstream testing found {materials} much more likely to delaminate or warp with wave overhangs: each ring has to set rigid before the next one anchors to it. PLA with full part cooling works best.',
          { materials: tagged },
        ),
      });
    }
    if (materials.untested.length > 0) {
      const tagged =
        activeTools && activeTools.length > 0
          ? materialEntries
              .filter((e) => e.status === 'untested')
              .map((e) => `Toolhead ${e.toolIndex + 1} (${e.material})`)
              .join(', ')
          : materials.untested.join(', ');
      notices.push({
        kind: 'material-untested',
        text: t(
          'settings.wave.notice.materialUntested',
          'Wave overhangs are proven with PLA; {materials} has no reported results yet.',
          { materials: tagged },
        ),
      });
    }
    // Card-level nozzle flow mismatch or mixed nozzle bores
    const nozzles = waveNozzleDiametersForTools(snapshot.effectiveConfig, activeTools);
    if (nozzles.length > 0) {
      const firstBore = nozzles[0]!.nozzleDiameterMm;
      const mixedBores = nozzles.some((n) => Math.abs(n.nozzleDiameterMm - firstBore) > 1e-4);
      if (mixedBores) {
        const detail = nozzles
          .map((n) => `Toolhead ${n.toolIndex + 1}: ${n.nozzleDiameterMm} mm (${n.suggestedFlow} mm³/mm)`)
          .join(', ');
        notices.push({
          kind: 'mixed-nozzle-bores',
          text: t(
            'settings.wave.notice.mixedNozzleBores',
            'Active toolheads use different nozzle diameters ({detail}). Wave flow is a single global setting, so check overhang beads carefully.',
            { detail },
          ),
        });
      } else {
        const currentFlow = state.options.find((o) => o.option.key === 'wave_overhang_flow_mm3_per_mm')?.value;
        const suggested = waveFlowForNozzle(firstBore);
        if (typeof currentFlow === 'number' && Math.abs(suggested - currentFlow) >= 0.005) {
          notices.push({
            kind: 'nozzle-flow-mismatch',
            text: t(
              'settings.wave.notice.nozzleFlowMismatch',
              'Wave flow is {current} mm³/mm, but a {nozzle} mm nozzle normally starts at {flow} mm³/mm.',
              { current: currentFlow, nozzle: firstBore, flow: suggested },
            ),
            fix: {
              id: 'use-nozzle-flow',
              label: t('settings.wave.note.flowUse', 'Use {flow}', { flow: suggested }),
              value: suggested,
            },
          });
        }
      }
    }
    // Multi-material scalar nozzle temperature divergence warning
    const customNozzleTemp = state.options.find((o) => o.option.key === 'wave_overhang_nozzle_temp')?.value;
    if (typeof customNozzleTemp === 'number' && customNozzleTemp > 0) {
      const safety = waveNozzleTempSafety(snapshot.effectiveConfig, activeTools);
      if (safety.divergentMultiMaterial) {
        notices.push({
          kind: 'multi-material-nozzle-temp',
          text: t(
            'settings.wave.notice.multiMaterialNozzleTemp',
            'Wave nozzle temperature ({temp} °C) applies to every wave-printing toolhead, but active toolheads use different filament temperature ranges. Use Auto / Normal to keep each toolhead at its own temperature.',
            { temp: customNozzleTemp },
          ),
        });
      }
    }
  }
  if (state.unknownKeys.length > 0) {
    const removable = state.unknownKeys.some((key) => own(snapshot.overrides, key));
    notices.push({
      kind: 'unknown-keys',
      text: t(
        'settings.wave.notice.unknownKeys',
        '{count, plural, one {# setting} other {# settings}} from another wave-overhang version have no effect in this engine: {keys}.',
        { count: state.unknownKeys.length, keys: state.unknownKeys.join(', ') },
      ),
      ...(removable
        ? { fix: { id: 'remove-unknown' as const, label: t('settings.wave.notice.removeUnknown', 'Remove them') } }
        : {}),
    });
  }
  return notices;
}

export function withWaveNoticeFix(
  overrides: Readonly<Record<string, unknown>>,
  fix: WaveNoticeFix,
  inheritedConfig: Readonly<Record<string, unknown>> = {},
  value?: WaveOptionValue,
): Record<string, unknown> {
  if (fix === 'enable-overhang-detection') return { ...overrides, detect_overhang_wall: '1' };
  if (fix === 'use-nozzle-flow' && value !== undefined) {
    return withWaveTargetOrClear(overrides, inheritedConfig, 'wave_overhang_flow_mm3_per_mm', value);
  }
  return withoutUnknownWaveKeys(overrides);
}

// ---- text -------------------------------------------------------------------

export interface WaveOptionText {
  readonly label: string;
  readonly tooltip: string;
  readonly passthroughHint?: string;
}

export function waveGroupLabel(group: WaveOptionGroupId): string {
  switch (group) {
    case 'general':
      return t('settings.wave.group.general', 'General');
    case 'detection':
      return t('settings.wave.group.detection', 'Detection');
    case 'pattern':
      return t('settings.wave.group.pattern', 'Pattern');
    case 'corner':
      return t('settings.wave.group.corner', 'Corner reinforcement');
    case 'motion':
      return t('settings.wave.group.motion', 'Motion');
    case 'cooling':
      return t('settings.wave.group.cooling', 'Cooling');
    case 'floor':
      return t('settings.wave.group.floor', 'Floor layers');
    case 'debug':
      return t('settings.wave.group.debug', 'Debug');
  }
}

export function waveChoiceLabel(key: string, value: string): string {
  switch (`${key}=${value}`) {
    case 'wave_overhang_pattern=monotonic':
      return t('settings.wave.choice.monotonic', 'Monotonic');
    case 'wave_overhang_pattern=zigzag':
      return t('settings.wave.choice.zigzag', 'Zigzag');
    case 'wave_overhang_pattern=smart':
      return t('settings.wave.choice.smart', 'Smart');
    case 'wave_overhang_seam_mode=alternating':
      return t('settings.wave.choice.alternating', 'Alternating');
    case 'wave_overhang_seam_mode=aligned':
      return t('settings.wave.choice.aligned', 'Aligned');
    case 'wave_overhang_seam_mode=random':
      return t('settings.wave.choice.random', 'Random');
    case 'wave_overhang_spacing_mode=uniform':
      return t('settings.wave.choice.uniform', 'Uniform');
    case 'wave_overhang_spacing_mode=progressive':
      return t('settings.wave.choice.progressive', 'Progressive');
    default:
      return value;
  }
}

export function waveOptionText(key: string): WaveOptionText {
  switch (key) {
    case 'wave_overhangs':
      return {
        label: t('settings.wave.wave_overhangs.label', 'Use wave overhangs (Experimental)'),
        tooltip: t(
          'settings.wave.wave_overhangs.tooltip',
          'Print overhangs as rings that ripple out from the supported edge, each one anchored sideways to the ring before it, so steep and even horizontal overhangs need no support.',
        ),
      };
    case 'wave_overhangs_instead_of_bridges':
      return {
        label: t('settings.wave.instead_of_bridges.label', 'Use wave overhangs instead of bridges'),
        tooltip: t(
          'settings.wave.instead_of_bridges.tooltip',
          'Off: simple flat spans stay ordinary bridges and only concave or holed overhangs get waves. On: every overhang gets waves, and any bridge left in the region (bottom or internal) prints as solid infill instead.',
        ),
      };
    case 'support_remaining_areas_after_wave_overhangs':
      return {
        label: t('settings.wave.support_remaining.label', 'Support unfilled wave overhang areas'),
        tooltip: t(
          'settings.wave.support_remaining.tooltip',
          'When supports are on, generate them only where the waves did not reach. Support enforcers still apply. Off: the support generator ignores wave coverage.',
        ),
      };
    case 'wave_overhang_min_angle':
      return {
        label: t('settings.wave.min_angle.label', 'Min angle'),
        tooltip: t(
          'settings.wave.min_angle.tooltip',
          'Not used by the engine. Which walls become wave candidates is decided by Detect overhang walls and Overhang reverse threshold; there is no angle setting. Kept for profile compatibility.',
        ),
      };
    case 'wave_overhang_min_length':
      return {
        label: t('settings.wave.min_length.label', 'Min length'),
        tooltip: t(
          'settings.wave.min_length.tooltip',
          'Skip overhangs whose outline is shorter than this, so tiny notches and curved corners print normally. 2–5 mm is a common choice.',
        ),
        passthroughHint: t('settings.wave.min_length.passthrough', '0 = wave every overhang'),
      };
    case 'wave_overhang_max_iterations':
      return {
        label: t('settings.wave.max_iterations.label', 'Max iterations'),
        tooltip: t(
          'settings.wave.max_iterations.tooltip',
          'Safety cap on wavefronts per overhang region. The generator stops by itself when it cannot grow further; this bounds print time on very large overhangs.',
        ),
        passthroughHint: t('settings.wave.max_iterations.passthrough', '0 = unlimited'),
      };
    case 'wave_overhang_pattern':
      return {
        label: t('settings.wave.pattern.label', 'Pattern'),
        tooltip: t(
          'settings.wave.pattern.tooltip',
          'Smart starts each line from its better-supported end (best default). Monotonic prints every line separately in one direction: steadiest flow, most travel. Zigzag joins lines into a meander: least travel, but some lines start on the unsupported side.',
        ),
      };
    case 'wave_overhang_seam_mode':
      return {
        label: t('settings.wave.seam_mode.label', 'Seam mode'),
        tooltip: t(
          'settings.wave.seam_mode.tooltip',
          'Not used by the engine: only the retired second generator read it. Ring direction comes from Pattern. Kept for profile compatibility.',
        ),
      };
    case 'wave_overhang_outer_perimeters':
      return {
        label: t('settings.wave.outer_perimeters.label', 'Perimeters'),
        tooltip: t(
          'settings.wave.outer_perimeters.tooltip',
          'Outer walls kept around the overhang; everything inside them becomes wave. Capped at the walls the layer actually prints. 1 is usually enough; 0 is pure wave from the model edge in.',
        ),
      };
    case 'wave_overhang_line_spacing':
      return {
        label: t('settings.wave.line_spacing.label', 'Line spacing'),
        tooltip: t(
          'settings.wave.line_spacing.tooltip',
          'Distance between neighbouring wave rings. Tighter (0.28–0.30) is denser and stronger but slower; wider (0.40–0.50) is faster with visible gaps.',
        ),
      };
    case 'wave_overhang_spacing_mode':
      return {
        label: t('settings.wave.spacing_mode.label', 'Spacing mode'),
        tooltip: t(
          'settings.wave.spacing_mode.tooltip',
          'Not used by the engine: rings are always evenly spaced by Line spacing. Kept for profile compatibility.',
        ),
      };
    case 'wave_overhang_perimeter_overlap':
      return {
        label: t('settings.wave.perimeter_overlap.label', 'Perimeter overlap'),
        tooltip: t(
          'settings.wave.perimeter_overlap.tooltip',
          'Lets the outermost ring reach toward the kept walls. Raise toward 0.2–0.3 if a gap shows between the last ring and the wall; too high prints rings into the wall.',
        ),
      };
    case 'wave_overhang_minimum_width':
      return {
        label: t('settings.wave.minimum_width.label', 'Minimum wave width'),
        tooltip: t(
          'settings.wave.minimum_width.tooltip',
          'Split the wave region at necks narrower than this so fragile branches do not form. 0 disables splitting.',
        ),
        passthroughHint: t('settings.wave.minimum_width.passthrough', '0 = no width split'),
      };
    case 'wave_overhang_min_new_area':
      return {
        label: t('settings.wave.min_new_area.label', 'Min new area'),
        tooltip: t(
          'settings.wave.min_new_area.tooltip',
          'Stop propagating when a new wavefront adds less area than this. Lower keeps waving into tight regions; higher stops earlier. Developer setting.',
        ),
      };
    case 'wave_overhang_flow_mm3_per_mm':
      return {
        label: t('settings.wave.flow.label', 'Wave flow (plastic per mm of line)'),
        tooltip: t(
          'settings.wave.flow.tooltip',
          'Plastic per millimetre of wave line. The bead hangs in air, so layer height does not change it — only the nozzle bore does. 0.15 is calibrated for a 0.4 mm nozzle; scale by the square of the bore for others. Raise if lines look thin or broken, lower if they blob.',
        ),
      };
    case 'wave_overhang_corner_taper_enable':
      return {
        label: t('settings.wave.corner_enable.label', 'Enable corner-aware spacing taper'),
        tooltip: t(
          'settings.wave.corner_enable.tooltip',
          'Pack extra rings near sharp convex corners, where short cantilevered lines curl as they cool. Needs a corner spacing smaller than Line spacing and a taper distance above 0. Note: v0.4.0 keeps full Wave flow across tighter corner spacing, increasing local plastic volume.',
        ),
      };
    case 'wave_overhang_line_spacing_corner':
      return {
        label: t('settings.wave.corner_spacing.label', 'Corner line spacing'),
        tooltip: t(
          'settings.wave.corner_spacing.tooltip',
          'Ring spacing inside the corner zone. Must be smaller than Line spacing for the taper to engage. v0.4.0 keeps full Wave flow here, so very tight spacing adds plastic volume.',
        ),
        passthroughHint: t('settings.wave.corner_spacing.passthrough', '0 = taper off'),
      };
    case 'wave_overhang_corner_taper_distance':
      return {
        label: t('settings.wave.corner_distance.label', 'Corner taper distance'),
        tooltip: t(
          'settings.wave.corner_distance.tooltip',
          'Radius around each detected corner that gets the denser spacing. Larger reinforces more at the cost of print time.',
        ),
        passthroughHint: t('settings.wave.corner_distance.passthrough', '0 = taper off'),
      };
    case 'wave_overhang_corner_angle_threshold':
      return {
        label: t('settings.wave.corner_angle.label', 'Corner angle threshold'),
        tooltip: t(
          'settings.wave.corner_angle.tooltip',
          'A contour vertex counts as a corner when its interior angle is below this. Smaller catches only very sharp corners.',
        ),
      };
    case 'wave_overhang_print_speed':
      return {
        label: t('settings.wave.print_speed.label', 'Print speed'),
        tooltip: t(
          'settings.wave.print_speed.tooltip',
          'Speed of the wave lines. Slow is the point: each ring needs time to cool rigid before the next anchors to it. 1.5–2.5 mm/s is the useful range; above about 5 mm/s defeats the technique.',
        ),
      };
    case 'wave_overhang_perimeter_speed':
      return {
        label: t('settings.wave.perimeter_speed.label', 'Perimeter speed'),
        tooltip: t(
          'settings.wave.perimeter_speed.tooltip',
          'Wall speed on layers that carry wave lines. Walls there anchor onto the cantilevered rings, and full wall speed can pull them loose.',
        ),
        passthroughHint: t('settings.wave.perimeter_speed.passthrough', '0 = normal wall speed'),
      };
    case 'wave_overhang_travel_speed':
      return {
        label: t('settings.wave.travel_speed.label', 'Travel speed'),
        tooltip: t(
          'settings.wave.travel_speed.tooltip',
          'Travel speed between wave lines, including the move into each line.',
        ),
      };
    case 'wave_overhang_end_retract_length':
      return {
        label: t('settings.wave.end_retract.label', 'End-of-line retract'),
        tooltip: t(
          'settings.wave.end_retract.tooltip',
          'Retract this much at the end of every wave line. Lines end in mid-air, and the short hops between them rarely trigger normal retraction, so pressure dribbles a blob. 0.4–0.8 mm is a good start; above 1.5 mm risks under-extrusion on the next line.',
        ),
        passthroughHint: t('settings.wave.end_retract.passthrough', '0 = normal retraction rules'),
      };
    case 'wave_overhang_fan_speed':
      return {
        label: t('settings.wave.fan_speed.label', 'Fan speed'),
        tooltip: t(
          'settings.wave.fan_speed.tooltip',
          'Part-cooling fan forced while wave lines print. Rings benefit hugely from fast cooling; keep 100 % for PLA.',
        ),
      };
    case 'wave_overhang_aux_fan_speed':
      return {
        label: t('settings.wave.aux_fan_speed.label', 'Aux fan speed'),
        tooltip: t(
          'settings.wave.aux_fan_speed.tooltip',
          'Auxiliary (side or chamber) fan forced while wave lines print, for sideways airflow without raising the printhead fan. Needs the printer’s auxiliary fan.',
        ),
        passthroughHint: t('settings.wave.aux_fan_speed.passthrough', '−1 = normal aux fan'),
      };
    case 'wave_overhang_nozzle_temp':
      return {
        label: t('settings.wave.nozzle_temp.label', 'Nozzle temperature'),
        tooltip: t(
          'settings.wave.nozzle_temp.tooltip',
          'Single global hotend temperature applied across all wave-printing toolheads and restored after each wave region. Stay above each active filament’s minimum extrusion temperature; use Auto / Normal on multi-material prints.',
        ),
        passthroughHint: t('settings.wave.nozzle_temp.passthrough', '0 = filament temperature'),
      };
    case 'wave_overhang_min_wave_time':
      return {
        label: t('settings.wave.min_wave_time.label', 'Min wave time'),
        tooltip: t(
          'settings.wave.min_wave_time.tooltip',
          'Pad short wave lines with a G4 dwell so each line solidifies before the next. Note: v0.4.0 pauses mid-air at the wave tip (high values can ooze) and omits G4 dwells from preview ETA.',
        ),
        passthroughHint: t('settings.wave.min_wave_time.passthrough', '0 = no dwell'),
      };
    case 'wave_overhang_min_layer_time':
      return {
        label: t('settings.wave.min_layer_time.label', 'Min layer time'),
        tooltip: t(
          'settings.wave.min_layer_time.tooltip',
          'Pad a wave layer whose wave lines took less than this with a dwell, so the wave bed sets before solid infill lands on it. Targets warping.',
        ),
        passthroughHint: t('settings.wave.min_layer_time.passthrough', '0 = no dwell'),
      };
    case 'wave_overhang_floor_layers':
      return {
        label: t('settings.wave.floor_layers.label', 'Floor layers'),
        tooltip: t(
          'settings.wave.floor_layers.tooltip',
          'Exactly this many solid layers above each wave strip — it replaces bottom shell layers there instead of adding to them. 0 goes straight to sparse infill; 3 or more gives a stiffer cap.',
        ),
      };
    case 'wave_overhang_floor_use_hilbert':
      return {
        label: t('settings.wave.floor_hilbert.label', 'Anti-warp floor pattern (Hilbert curve)'),
        tooltip: t(
          'settings.wave.floor_hilbert.tooltip',
          'Print the floor layers above the wave as a Hilbert curve. Fractal paths leave the least directional shrinkage, which reduces the warping that lifts long cantilevers as the layers above cool.',
        ),
      };
    case 'wave_overhang_floor_hilbert_layers':
      return {
        label: t('settings.wave.floor_hilbert_layers.label', 'Hilbert floor layer count'),
        tooltip: t(
          'settings.wave.floor_hilbert_layers.tooltip',
          'Use the Hilbert curve on only the lowest floor layers, which warp most; the rest keep the normal solid pattern.',
        ),
        passthroughHint: t('settings.wave.floor_hilbert_layers.passthrough', '0 = every floor layer'),
      };
    case 'wave_overhang_floor_hilbert_density':
      return {
        label: t('settings.wave.floor_hilbert_density.label', 'Hilbert floor density'),
        tooltip: t(
          'settings.wave.floor_hilbert_density.tooltip',
          'Density of the Hilbert floor. 100 % matches the research; lower is faster and lighter but backs the wave less. Experimental.',
        ),
      };
    case 'wave_overhang_floor_print_speed':
      return {
        label: t('settings.wave.floor_print_speed.label', 'Hilbert floor print speed'),
        tooltip: t(
          'settings.wave.floor_print_speed.tooltip',
          'Speed of the Hilbert floor lines. Slower lets each line shed heat before its neighbour lands, reducing the stress that drives warping.',
        ),
        passthroughHint: t('settings.wave.floor_print_speed.passthrough', '0 = normal solid infill speed'),
      };
    case 'wave_overhang_floor_perimeter_speed':
      return {
        label: t('settings.wave.floor_perimeter_speed.label', 'Floor perimeter speed'),
        tooltip: t(
          'settings.wave.floor_perimeter_speed.tooltip',
          'Wall speed on the floor layers above the wave. Fast walls landing on the fragile wave shadow make it warp.',
        ),
        passthroughHint: t('settings.wave.floor_perimeter_speed.passthrough', '0 = normal wall speed'),
      };
    case 'wave_overhang_floor_speed_ramp':
      return {
        label: t('settings.wave.floor_speed_ramp.label', 'Floor speed ramp'),
        tooltip: t(
          'settings.wave.floor_speed_ramp.tooltip',
          'Ramp the floor speed overrides back to normal over this many layers instead of snapping at one boundary, spreading the curl across the ramp. Ends at the top floor layer.',
        ),
        passthroughHint: t('settings.wave.floor_speed_ramp.passthrough', '0 = no ramp'),
      };
    case 'wave_overhang_floor_fan_speed':
      return {
        label: t('settings.wave.floor_fan_speed.label', 'Hilbert floor fan speed'),
        tooltip: t(
          'settings.wave.floor_fan_speed.tooltip',
          'Part-cooling fan on the Hilbert floor. Less fan keeps the layer warm longer so stress relaxes before it sets — counter-intuitive, but what the research found.',
        ),
        passthroughHint: t('settings.wave.floor_fan_speed.passthrough', '−1 = normal fan'),
      };
    case 'wave_overhang_floor_aux_fan_speed':
      return {
        label: t('settings.wave.floor_aux_fan_speed.label', 'Hilbert floor aux fan speed'),
        tooltip: t(
          'settings.wave.floor_aux_fan_speed.tooltip',
          'Auxiliary fan on the Hilbert floor; pair with a low printhead fan to keep the layer warm near the nozzle while moving chamber air. Needs the printer’s auxiliary fan.',
        ),
        passthroughHint: t('settings.wave.floor_aux_fan_speed.passthrough', '−1 = normal aux fan'),
      };
    case 'wave_overhang_debug_gcode':
      return {
        label: t('settings.wave.debug_gcode.label', 'Debug g-code'),
        tooltip: t(
          'settings.wave.debug_gcode.tooltip',
          'Mark wave lines with ; WAVE_OVERHANG_START/END comments and record the active settings after the header block. Comments only; no effect on the print.',
        ),
      };
    default:
      return { label: key, tooltip: '' };
  }
}
