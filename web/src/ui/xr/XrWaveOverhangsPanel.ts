/**
 * XrWaveOverhangsPanel — the Wave overhangs card, in the headset.
 *
 * Mirrors the DOM card's progressive disclosure and shared contract
 * (`contracts/wave-overhangs.json` via `settings/waveOverhangs`):
 * - Master toggle + card-level warnings/fixes + visible inline error banner
 * - 6 static Essential controls
 * - Single collapsible `Advanced` section (default collapsed) with `"N modified"` badge
 * - Conditional `Compatibility (inactive)` footer only when inert keys are present
 * - Collapsible `About wave overhangs` section
 * - `Auto / Normal` vs `Custom` chips on all passthrough options
 * - Explicit inline choice buttons (no misleading dropdown chevron)
 * - Inline `?` help disclosure per row
 */
import { t } from '../../l10n/t';
import {
  WAVE_MASTER_KEY,
  WAVE_OPTION_GROUPS,
  resolveWaveSettings,
  steppedWaveValue,
  waveChoiceLabel,
  waveGroupLabel,
  waveNotices,
  waveOptionNotes,
  waveOptionText,
  waveSourceLabel,
  withWaveAuto,
  withWaveCornerTaperInit,
  withWaveCustom,
  withWaveNoticeFix,
  withWaveValue,
  withoutWaveOverrides,
  withoutWaveValue,
  type WaveOptionState,
  type WaveOptionValue,
  type WaveOverhangOption,
  type WaveOverhangsProjectSnapshot,
  type WaveSettingsState,
} from '../../settings/waveOverhangs';
import { tokens } from '../tokens';
import {
  XR_TYPE,
  createXrColumn,
  createXrHeading,
  createXrIconButton,
  createXrRow,
  createXrTag,
  createXrTextButton,
} from './XrChrome';
import type { XrUiAdapter } from './XrUiAdapter';

const C = tokens.color;

export interface XrWaveOverhangsPanelContext {
  /** `null` before a project exists. */
  readonly snapshot: WaveOverhangsProjectSnapshot | null;
  /** Whether the `Advanced` disclosure is expanded (defaults to `false`). */
  readonly advancedOpen?: boolean;
  /** Whether the `About wave overhangs` disclosure is expanded (defaults to `false`). */
  readonly aboutOpen?: boolean;
  /** Currently expanded row help key, if any. */
  readonly helpKey?: string | null;
  /** Inline validation/commit error banner text, if any. */
  readonly errorMessage?: string | null;
  /** Commit one complete next override map, computed from `snapshot`. */
  onApply(next: Record<string, unknown>): void;
  /** Open the keypad for a numeric option, starting from its current value. */
  onEditValue(option: WaveOverhangOption, current: number): void;
  onToggleAdvanced?(): void;
  onToggleAbout?(): void;
  onToggleHelp?(key: string): void;
  onError?(message: string | null): void;
}

export interface XrWaveOverhangsPanelRender<PanelNode> {
  readonly root: PanelNode;
  /** Option keys in draw order; the automation seam and what the tests read. */
  readonly keys: readonly string[];
}

export function renderXrWaveOverhangsPanel<PanelNode, ImageNode, TextNode>(
  ui: XrUiAdapter<PanelNode, ImageNode, TextNode>,
  root: PanelNode,
  ctx: XrWaveOverhangsPanelContext,
): XrWaveOverhangsPanelRender<PanelNode> {
  const body = createXrColumn(ui, { gap: tokens.space.sm, flexGrow: 1, flexShrink: 1 });
  ui.appendChild(root, body);
  const snapshot = ctx.snapshot;
  if (!snapshot) {
    ui.appendChild(
      body,
      ui.createText(t('ui.xrWaveOverhangs.noProject', 'No project open.'), {
        fontSize: XR_TYPE.dense,
        color: C.textMuted,
      }),
    );
    return { root: body, keys: [] };
  }

  const resolved = resolveWaveSettings(snapshot);
  const busy = snapshot.busy === true;
  const apply = (next: Record<string, unknown>) => {
    ctx.onError?.(null);
    ctx.onApply(next);
  };
  const set = (key: string, value: WaveOptionValue) => {
    let next: Record<string, unknown>;
    try {
      next = withWaveValue(snapshot.overrides, key, value);
    } catch (error) {
      ctx.onError?.(error instanceof Error ? error.message : String(error));
      return;
    }
    apply(next);
  };

  // ---- Heading: badge + Reset -----------------------------------------------
  const head = createXrRow(ui, { gap: tokens.space.sm, flexShrink: 0 });
  ui.appendChild(head, createXrTag(ui, t('ui.xrWaveOverhangs.experimental', 'Experimental'), C.warn));
  ui.appendChild(head, ui.createPanel({ flexGrow: 1 }));
  if (resolved.hasOverrides) {
    ui.appendChild(
      head,
      createXrTextButton(ui, {
        label: t('ui.xrWaveOverhangs.reset', 'Reset'),
        icon: 'undo',
        fontSize: XR_TYPE.caption,
        height: 30,
        paddingX: 10,
        enabled: !busy,
        onClick: () => apply(withoutWaveOverrides(snapshot.overrides)),
      }).root,
    );
  }
  ui.appendChild(body, head);

  // ---- Visible inline error banner -----------------------------------------
  if (ctx.errorMessage) {
    const errCard = createXrRow(ui, {
      gap: tokens.space.sm,
      flexShrink: 0,
      padding: tokens.space.sm,
      cornerRadius: tokens.radius.sm,
      fillColor: C.warnSurface,
    });
    ui.appendChild(
      errCard,
      ui.createText(ctx.errorMessage, { fontSize: XR_TYPE.micro, color: C.danger, flexGrow: 1, flexShrink: 1 }),
    );
    ui.appendChild(
      errCard,
      createXrTextButton(ui, {
        label: t('ui.preview.waveBanner.dismiss', 'Dismiss'),
        fontSize: XR_TYPE.micro,
        height: 26,
        paddingX: 8,
        enabled: true,
        onClick: () => ctx.onError?.(null),
      }).root,
    );
    ui.appendChild(body, errCard);
  }

  const keys: string[] = [];
  const master = resolved.options.find((entry) => entry.option.key === WAVE_MASTER_KEY)!;
  ui.appendChild(body, optionRow(ui, master, resolved, snapshot, busy, set, apply, ctx));
  keys.push(WAVE_MASTER_KEY);

  // ---- Card-level notices ---------------------------------------------------
  for (const notice of waveNotices(resolved, snapshot)) {
    const card = createXrColumn(ui, {
      gap: 4,
      flexShrink: 0,
      padding: tokens.space.sm,
      cornerRadius: tokens.radius.sm,
      fillColor: C.warnSurface,
    });
    ui.appendChild(card, ui.createText(notice.text, { fontSize: XR_TYPE.micro, color: C.text, flexShrink: 1 }));
    const fix = notice.fix;
    if (fix) {
      ui.appendChild(
        card,
        createXrTextButton(ui, {
          label: fix.label,
          fontSize: XR_TYPE.caption,
          height: 30,
          paddingX: 10,
          enabled: !busy,
          onClick: () => apply(withWaveNoticeFix(snapshot.overrides, fix.id, snapshot.inheritedConfig, fix.value)),
        }).root,
      );
    }
    ui.appendChild(body, card);
  }

  if (!resolved.enabled) {
    appendAboutSection(ui, body, ctx);
    return { root: body, keys };
  }

  const list = createXrColumn(ui, { gap: 4, flexGrow: 1, flexShrink: 1, overflow: 'scroll' });
  ui.appendChild(body, list);

  // ---- 1. Essential tier (6 static controls) --------------------------------
  for (const entry of resolved.options) {
    if (entry.option.disclosureTier !== 'essential' || !entry.applies) continue;
    ui.appendChild(list, optionRow(ui, entry, resolved, snapshot, busy, set, apply, ctx));
    keys.push(entry.option.key);
  }

  // ---- 2. Single collapsible Advanced disclosure ----------------------------
  const advLabel =
    resolved.advancedOverrideCount > 0
      ? `${t('ui.xrWaveOverhangs.advanced', 'Advanced')} (${t('ui.xrWaveOverhangs.advancedModified', '{count} modified', { count: resolved.advancedOverrideCount })})`
      : t('ui.xrWaveOverhangs.advanced', 'Advanced');
  const advToggle = createXrTextButton(ui, {
    label: advLabel,
    fontSize: XR_TYPE.caption,
    height: 32,
    paddingX: 10,
    enabled: true,
    onClick: () => ctx.onToggleAdvanced?.(),
  });
  ui.appendChild(list, advToggle.root);

  if (ctx.advancedOpen === true) {
    for (const group of WAVE_OPTION_GROUPS) {
      const entries = resolved.options.filter(
        (entry) => entry.option.group === group && entry.option.disclosureTier === 'advanced' && entry.applies,
      );
      if (entries.length === 0) continue;
      ui.appendChild(list, createXrHeading(ui, waveGroupLabel(group)));
      for (const entry of entries) {
        ui.appendChild(list, optionRow(ui, entry, resolved, snapshot, busy, set, apply, ctx));
        keys.push(entry.option.key);
      }
    }
  }

  // ---- 3. Conditional Compatibility footer ----------------------------------
  if (resolved.compatOverrideKeys.length > 0) {
    const compatKeys = new Set(resolved.compatOverrideKeys);
    ui.appendChild(list, createXrHeading(ui, t('ui.xrWaveOverhangs.compat', 'Compatibility (inactive)')));
    for (const entry of resolved.options) {
      if (entry.option.disclosureTier !== 'compat' || !compatKeys.has(entry.option.key)) continue;
      ui.appendChild(list, optionRow(ui, entry, resolved, snapshot, busy, set, apply, ctx));
      keys.push(entry.option.key);
    }
  }

  // ---- 4. About disclosure --------------------------------------------------
  appendAboutSection(ui, list, ctx);

  return { root: body, keys };
}

function appendAboutSection<PanelNode, ImageNode, TextNode>(
  ui: XrUiAdapter<PanelNode, ImageNode, TextNode>,
  parent: PanelNode,
  ctx: XrWaveOverhangsPanelContext,
): void {
  ui.appendChild(
    parent,
    createXrTextButton(ui, {
      label: t('ui.xrWaveOverhangs.about', 'About wave overhangs'),
      fontSize: XR_TYPE.caption,
      height: 30,
      paddingX: 10,
      enabled: true,
      onClick: () => ctx.onToggleAbout?.(),
    }).root,
  );
  if (ctx.aboutOpen !== true) return;
  const aboutCard = createXrColumn(ui, {
    gap: 4,
    flexShrink: 0,
    padding: tokens.space.sm,
    cornerRadius: tokens.radius.sm,
    fillColor: C.surfaceDisabled,
  });
  for (const line of [
    t(
      'ui.waveOverhangs.about.how',
      'Rings start at the supported edge and spread outward; each one hangs on the ring before it, so the overhang needs nothing underneath.',
    ),
    t(
      'ui.waveOverhangs.about.material',
      'PLA with full part cooling works best; PETG, ABS and PC are much more likely to warp or delaminate.',
    ),
    t(
      'ui.waveOverhangs.about.span',
      'Warping grows with span. Use waves for smaller, self-contained overhangs; spans beyond a few centimetres may still need supports.',
    ),
  ]) {
    ui.appendChild(aboutCard, ui.createText(line, { fontSize: XR_TYPE.micro, color: C.textMuted, flexShrink: 1 }));
  }
  ui.appendChild(parent, aboutCard);
}

/** One option: its label, help toggle, source, guidance, and editor. */
function optionRow<PanelNode, ImageNode, TextNode>(
  ui: XrUiAdapter<PanelNode, ImageNode, TextNode>,
  entry: WaveOptionState,
  resolved: WaveSettingsState,
  snapshot: WaveOverhangsProjectSnapshot,
  busy: boolean,
  set: (key: string, value: WaveOptionValue) => void,
  apply: (next: Record<string, unknown>) => void,
  ctx: XrWaveOverhangsPanelContext,
): PanelNode {
  const { option, value } = entry;
  const overridden = entry.source === 'override';
  const editable = !busy && option.inert !== true;
  const text = waveOptionText(option.key);
  const line = createXrRow(ui, {
    minHeight: 40,
    gap: 6,
    flexShrink: 0,
    paddingLeft: tokens.space.sm,
    paddingRight: tokens.space.sm,
    paddingTop: 4,
    paddingBottom: 4,
    cornerRadius: tokens.radius.sm,
    fillColor: overridden ? C.warnSurface : C.surfaceDisabled,
  });

  const label = createXrColumn(ui, { gap: 2, flexGrow: 1, flexShrink: 1 });
  const labelHeader = createXrRow(ui, { gap: 4, flexShrink: 0 });
  ui.appendChild(
    labelHeader,
    ui.createText(text.label, {
      fontSize: XR_TYPE.caption,
      color: overridden ? C.text : C.textMuted,
    }),
  );
  if (option.key !== WAVE_MASTER_KEY) {
    ui.appendChild(
      labelHeader,
      createXrTextButton(ui, {
        label: '?',
        fontSize: XR_TYPE.micro,
        height: 22,
        paddingX: 6,
        enabled: true,
        onClick: () => ctx.onToggleHelp?.(option.key),
      }).root,
    );
  }
  ui.appendChild(label, labelHeader);
  ui.appendChild(label, ui.createText(waveSourceLabel(entry.source), { fontSize: XR_TYPE.tag, color: C.textMuted }));
  if (ctx.helpKey === option.key) {
    ui.appendChild(label, ui.createText(text.tooltip, { fontSize: XR_TYPE.micro, color: C.text, flexShrink: 1 }));
  }

  for (const note of waveOptionNotes(entry, resolved, snapshot.effectiveConfig, snapshot.activeToolheads)) {
    ui.appendChild(
      label,
      ui.createText(note.text, {
        fontSize: XR_TYPE.micro,
        color: note.tone === 'warn' ? C.warn : C.textMuted,
        flexShrink: 1,
      }),
    );
    const fix = note.fix;
    if (fix) {
      ui.appendChild(
        label,
        createXrTextButton(ui, {
          label: fix.label,
          fontSize: XR_TYPE.caption,
          height: 28,
          paddingX: 8,
          enabled: !busy,
          onClick: () => {
            if (fix.id === 'initialize-corner-taper') {
              apply(withWaveCornerTaperInit(snapshot.overrides, resolved));
            } else if (fix.id === 'use-nozzle-flow' && fix.value !== undefined) {
              apply(withWaveNoticeFix(snapshot.overrides, 'use-nozzle-flow', snapshot.inheritedConfig, fix.value));
            } else if (fix.value !== undefined) {
              set(option.key, fix.value);
            }
          },
        }).root,
      );
    }
  }
  ui.appendChild(line, label);

  switch (option.kind) {
    case 'bool': {
      const on = value === true;
      const toggle = ui.createPanel({
        width: 52,
        height: 30,
        flexShrink: 0,
        cornerRadius: 15,
        padding: 3,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: on ? 'flex-end' : 'flex-start',
        fillColor: on ? C.accent : C.strokeStrong,
        opacity: editable ? 1 : 0.45,
        onClick: () => {
          if (editable) set(option.key, !on);
        },
      });
      ui.appendChild(toggle, ui.createPanel({ width: 24, height: 24, cornerRadius: 12, fillColor: C.text }));
      ui.appendChild(line, toggle);
      break;
    }
    case 'enum': {
      const choicesRow = createXrRow(ui, { width: 'auto', flexShrink: 0, gap: 4 });
      for (const choice of option.choices ?? []) {
        const selected = String(value) === choice;
        const btn = createXrTextButton(ui, {
          label: waveChoiceLabel(option.key, choice),
          fontSize: XR_TYPE.micro,
          height: 30,
          paddingX: 8,
          enabled: editable,
          onClick: () => set(option.key, choice),
        });
        if (selected) ui.setPanelProperties(btn.root, { fillColor: C.accent });
        ui.appendChild(choicesRow, btn.root);
      }
      ui.appendChild(line, choicesRow);
      break;
    }
    default: {
      const current = typeof value === 'number' ? value : Number(option.engineDefault);
      const unit = option.unit ? ` ${option.unit}` : '';
      const controls = createXrRow(ui, { width: 'auto', flexShrink: 0, gap: 5 });

      if (option.passthrough !== undefined) {
        const autoBtn = createXrTextButton(ui, {
          label: t('ui.xrWaveOverhangs.modeAuto', 'Auto / Normal'),
          fontSize: XR_TYPE.micro,
          height: 30,
          paddingX: 8,
          enabled: editable,
          onClick: () => apply(withWaveAuto(snapshot.overrides, snapshot.inheritedConfig, option.key)),
        });
        if (entry.autoMode) ui.setPanelProperties(autoBtn.root, { fillColor: C.accent });
        ui.appendChild(controls, autoBtn.root);

        const customBtn = createXrTextButton(ui, {
          label: t('ui.xrWaveOverhangs.modeCustom', 'Custom'),
          fontSize: XR_TYPE.micro,
          height: 30,
          paddingX: 8,
          enabled: editable,
          onClick: () =>
            apply(withWaveCustom(snapshot.overrides, snapshot.effectiveConfig, option.key, snapshot.activeToolheads)),
        });
        if (!entry.autoMode) ui.setPanelProperties(customBtn.root, { fillColor: C.accent });
        ui.appendChild(controls, customBtn.root);
      }

      if (option.passthrough === undefined || !entry.autoMode) {
        ui.appendChild(
          controls,
          createXrIconButton(ui, {
            icon: 'minus',
            size: 32,
            iconSize: 14,
            enabled: editable && (option.min === undefined || current > option.min),
            onClick: () =>
              set(option.key, steppedWaveValue(entry, -1, snapshot.effectiveConfig, snapshot.activeToolheads)),
          }).root,
        );
        const readout = createXrTextButton(ui, {
          label: `${current}${unit}`,
          fontSize: XR_TYPE.caption,
          height: 32,
          paddingX: 8,
          enabled: editable,
          onClick: () => ctx.onEditValue(option, current),
        });
        ui.setPanelProperties(readout.root, { minWidth: 74, fillColor: C.bgSunken });
        ui.appendChild(controls, readout.root);
        ui.appendChild(
          controls,
          createXrIconButton(ui, {
            icon: 'plus',
            size: 32,
            iconSize: 14,
            enabled: editable && (option.max === undefined || current < option.max),
            onClick: () =>
              set(option.key, steppedWaveValue(entry, 1, snapshot.effectiveConfig, snapshot.activeToolheads)),
          }).root,
        );
      }
      ui.appendChild(line, controls);
      break;
    }
  }

  if (overridden) {
    ui.appendChild(
      line,
      createXrIconButton(ui, {
        icon: 'undo',
        size: 32,
        iconSize: 14,
        label: t('ui.xrWaveOverhangs.clear', 'Use the inherited value'),
        enabled: !busy,
        onClick: () => apply(withoutWaveValue(snapshot.overrides, option.key)),
      }).root,
    );
  }
  return line;
}
