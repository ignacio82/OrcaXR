import { t } from '../../l10n/t';
import { applyIcon } from '../icons';
import {
  WAVE_MASTER_KEY,
  WAVE_OPTION_GROUPS,
  WAVE_OVERHANGS_UPSTREAM,
  WAVE_OVERHANG_OPTIONS,
  resolveWaveSettings,
  waveChoiceLabel,
  waveGroupLabel,
  waveNotices,
  waveOptionNotes,
  waveOptionText,
  waveSourceLabel,
  waveValueProblem,
  withWaveAuto,
  withWaveCornerTaperInit,
  withWaveCustom,
  withWaveNoticeFix,
  withWaveValue,
  withoutWaveOverrides,
  withoutWaveValue,
  type WaveNote,
  type WaveOptionGroupId,
  type WaveOptionState,
  type WaveOptionValue,
  type WaveOverhangOption,
  type WaveOverhangsPort,
  type WaveOverhangsProjectSnapshot,
  type WaveSettingsState,
} from '../../settings/waveOverhangs';

/**
 * The Wave overhangs card: progressive-disclosure surface backed by the shared
 * contract (`contracts/wave-overhangs.json`) via `settings/waveOverhangs`.
 *
 * Mounts its skeleton and option rows once and patches values, visibility,
 * notices, and disabled state in place so keyboard focus and scroll position
 * survive every edit.
 *
 * Layout when enabled:
 * 1. Master switch + card-level warnings/fixes (including nozzle flow mismatch,
 *    mixed bores, multi-material nozzle temp divergence, and scoped overrides).
 * 2. 6 static Essential controls (`disclosureTier === 'essential'`).
 * 3. One collapsed `Advanced` disclosure (with an `"N modified"` badge) holding
 *    the 28 `advanced` controls in upstream `Tab.cpp` group order.
 * 4. A conditional `Compatibility (inactive)` disclosure shown only when an
 *    inert compatibility key is present in overrides or non-default inherited
 *    settings.
 * 5. `About wave overhangs` disclosure.
 */
export type WaveOverhangsPanelState = WaveOverhangsProjectSnapshot;
export type WaveOverhangsPanelAdapter = WaveOverhangsPort;

let panelSeq = 0;

const STYLE = {
  root: 'display:flex;min-width:0;flex-direction:column;gap:8px;color:var(--oxr-color-text);font:12.5px/1.4 var(--font-sans);',
  head: 'display:flex;align-items:center;justify-content:space-between;gap:8px;',
  title: 'margin:0;font-size:13px;font-weight:600;display:flex;align-items:center;gap:6px;',
  badge:
    'font-size:10.5px;font-weight:600;padding:1px 6px;border-radius:var(--oxr-radius-pill);' +
    'background:var(--oxr-color-warn-surface);color:var(--oxr-color-text);',
  modifiedBadge:
    'margin-inline-start:6px;font-size:10.5px;font-weight:600;padding:1px 6px;border-radius:var(--oxr-radius-pill);' +
    'background:var(--oxr-color-warn-surface);color:var(--oxr-color-text);',
  textButton:
    'padding:2px 8px;font-size:11px;border-radius:var(--oxr-radius-sm);border:1px solid var(--oxr-color-stroke);' +
    'background:transparent;color:var(--oxr-color-text);cursor:pointer;',
  chipGroup:
    'display:inline-flex;flex:0 0 auto;border:1px solid var(--oxr-color-stroke);border-radius:var(--oxr-radius-sm);overflow:hidden;',
  chip: 'padding:2px 6px;font-size:10.5px;border:none;background:transparent;color:var(--oxr-color-text-muted);cursor:pointer;',
  chipActive:
    'padding:2px 6px;font-size:10.5px;border:none;background:var(--oxr-color-warn-surface);color:var(--oxr-color-text);font-weight:600;cursor:pointer;',
  notices: 'display:flex;flex-direction:column;gap:6px;',
  notice:
    'display:flex;flex-direction:column;align-items:flex-start;gap:4px;padding:6px 8px;font-size:11.5px;line-height:1.35;' +
    'border-radius:var(--oxr-radius-sm);background:var(--oxr-color-warn-surface);color:var(--oxr-color-text);' +
    'border-inline-start:3px solid var(--oxr-color-warn);',
  section: 'display:flex;flex-direction:column;gap:6px;',
  disclosure: 'border-block-start:1px solid var(--oxr-color-stroke);padding-block-start:4px;',
  summary: 'cursor:pointer;font-weight:600;font-size:12px;padding:4px 0;',
  groupBlock: 'display:flex;flex-direction:column;gap:6px;padding-block:4px 6px;',
  groupHeading:
    'margin:4px 0 0;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.04em;color:var(--oxr-color-text-muted);',
  rows: 'display:flex;flex-direction:column;gap:6px;padding:4px 0 6px;',
  row: 'display:flex;flex-direction:column;gap:2px;',
  labelWrap: 'display:inline-flex;align-items:center;gap:4px;min-width:0;flex:1 1 auto;',
  helpButton:
    'flex:0 0 auto;width:18px;height:18px;padding:0;font-size:10.5px;font-weight:600;line-height:1;' +
    'border-radius:var(--oxr-radius-pill);border:1px solid var(--oxr-color-stroke);' +
    'background:transparent;color:var(--oxr-color-text-muted);cursor:pointer;',
  helpText:
    'margin:2px 0 0;padding:4px 6px;font-size:11px;line-height:1.35;color:var(--oxr-color-text-muted);' +
    'border-radius:var(--oxr-radius-sm);background:var(--oxr-color-bg-sunken);' +
    'border-inline-start:2px solid var(--oxr-color-stroke);',
  number: 'flex:0 1 90px;min-width:64px;text-align:end;',
  select: 'flex:1 1 120px;min-width:0;',
  source: 'flex:0 0 auto;font-size:10.5px;color:var(--oxr-color-text-muted);',
  note: 'margin:0;font-size:11px;line-height:1.35;color:var(--oxr-color-text-muted);',
  warnNote: 'margin:0;font-size:11px;line-height:1.35;color:var(--oxr-color-text);',
  error: 'margin:0;font-size:11px;line-height:1.35;color:var(--oxr-color-danger);',
  iconButton:
    'flex:0 0 auto;width:22px;height:22px;padding:0;border:none;border-radius:var(--oxr-radius-sm);' +
    'background:transparent;color:var(--oxr-color-text-muted);cursor:pointer;',
  about: 'border-block-start:1px solid var(--oxr-color-stroke);padding-block-start:4px;font-size:11.5px;',
  list: 'margin:4px 0;padding-inline-start:18px;display:flex;flex-direction:column;gap:3px;',
} as const;

interface RowRefs {
  readonly option: WaveOverhangOption;
  readonly wrap: HTMLElement;
  readonly labelId: string;
  readonly helpBtn: HTMLButtonElement;
  readonly helpText: HTMLElement;
  readonly autoBtn?: HTMLButtonElement;
  readonly customBtn?: HTMLButtonElement;
  readonly checkbox?: HTMLInputElement;
  readonly select?: HTMLSelectElement;
  readonly numberInput?: HTMLInputElement;
  readonly unitSpan?: HTMLElement;
  readonly sourceSpan: HTMLElement;
  readonly clearBtn: HTMLButtonElement;
  readonly notesWrap: HTMLElement;
  lastNotesSig: string;
}

export class WaveOverhangsPanel {
  private readonly instanceId = ++panelSeq;
  private root?: HTMLElement;
  private unsubscribe?: () => void;
  private state?: WaveOverhangsPanelState;
  private resolved?: WaveSettingsState;
  private readonly openHelp = new Set<string>();
  /** Per-key refusals from the last edit, shown until that key changes. */
  private readonly errors = new Map<string, string>();
  /** The text a refused number field held, kept so the operator can correct it rather than retype it. */
  private readonly drafts = new Map<string, string>();

  // Persistent DOM references (mounted once, patched in place)
  private resetBtn?: HTMLButtonElement;
  private masterCheckbox?: HTMLInputElement;
  private masterSource?: HTMLElement;
  private noticesWrap?: HTMLElement;
  private bodyWrap?: HTMLElement;
  private advancedDetails?: HTMLDetailsElement;
  private advancedBadge?: HTMLElement;
  private readonly groupBlocks = new Map<WaveOptionGroupId, HTMLElement>();
  private compatDetails?: HTMLDetailsElement;
  private readonly rows = new Map<string, RowRefs>();

  constructor(
    private readonly container: HTMLElement,
    private readonly adapter: WaveOverhangsPanelAdapter,
  ) {}

  mount(): void {
    if (this.root) return;
    const root = this.container.ownerDocument.createElement('section');
    root.dataset.waveOverhangsPanel = 'true';
    root.setAttribute('aria-labelledby', `oxr-wave-heading-${this.instanceId}`);
    root.style.cssText = STYLE.root;
    this.buildSkeleton(root);
    this.container.replaceChildren(root);
    this.root = root;
    this.unsubscribe = this.adapter.subscribe?.(() => this.refresh());
    this.refresh();
  }

  refresh(): void {
    if (!this.root) return;
    this.state = this.adapter.getState();
    this.patch();
  }

  dispose(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.root?.remove();
    this.root = undefined;
    this.rows.clear();
    this.groupBlocks.clear();
  }

  // ---- commits ----------------------------------------------------------------

  private commit(next: Record<string, unknown>, clearErrors: readonly string[] = []): void {
    const basis = this.state;
    if (!basis) return;
    for (const key of clearErrors) {
      this.errors.delete(key);
      this.drafts.delete(key);
    }
    try {
      const result = this.adapter.apply(next, basis);
      if (result instanceof Promise) result.catch((error: unknown) => this.adapter.onError?.(error));
    } catch (error) {
      this.adapter.onError?.(error);
    }
  }

  private setValue(key: string, value: WaveOptionValue): void {
    if (!this.state) return;
    try {
      this.commit(withWaveValue(this.state.overrides, key, value), [key]);
    } catch (error) {
      this.errors.set(key, error instanceof Error ? error.message : String(error));
      this.patch();
    }
  }

  private clearValue(key: string): void {
    if (!this.state) return;
    this.commit(withoutWaveValue(this.state.overrides, key), [key]);
  }

  // ---- DOM creation (once on mount) -------------------------------------------

  private el<K extends keyof HTMLElementTagNameMap>(tag: K, css?: string, text?: string): HTMLElementTagNameMap[K] {
    const node = this.container.ownerDocument.createElement(tag);
    if (css) node.style.cssText = css;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  private buildSkeleton(root: HTMLElement): void {
    // 1. Header + Reset
    const head = this.el('div', STYLE.head);
    const heading = this.el('h3', STYLE.title, t('ui.waveOverhangs.title', 'Wave overhangs'));
    heading.id = `oxr-wave-heading-${this.instanceId}`;
    heading.append(this.el('span', STYLE.badge, t('ui.waveOverhangs.experimental', 'Experimental')));
    head.append(heading);

    const reset = this.el('button', STYLE.textButton, t('ui.waveOverhangs.reset', 'Reset'));
    reset.type = 'button';
    reset.dataset.waveAction = 'reset';
    reset.title = t(
      'ui.waveOverhangs.resetHint',
      'Remove every wave-overhang setting this project sets, so the profile and engine defaults apply',
    );
    reset.hidden = true;
    reset.onclick = () => {
      if (!this.state) return;
      this.commit(withoutWaveOverrides(this.state.overrides), [...this.errors.keys(), ...this.drafts.keys()]);
    };
    head.append(reset);
    this.resetBtn = reset;
    root.append(head);

    // 2. Master toggle
    const masterText = waveOptionText(WAVE_MASTER_KEY);
    const masterWrap = this.el('div', STYLE.row);
    const masterLabel = this.el('label');
    masterLabel.className = 'check-row';
    const masterInput = this.el('input');
    masterInput.type = 'checkbox';
    masterInput.dataset.waveEnable = 'true';
    masterInput.onchange = () => this.setValue(WAVE_MASTER_KEY, masterInput.checked);
    masterLabel.append(masterInput, this.el('span', 'font-weight:500;', masterText.label));
    masterWrap.append(masterLabel);
    const masterDesc = this.el('p', STYLE.note, masterText.tooltip);
    masterDesc.id = `oxr-wave-desc-${this.instanceId}`;
    masterInput.setAttribute('aria-describedby', masterDesc.id);
    masterWrap.append(masterDesc);
    const masterSource = this.el('p', STYLE.note);
    masterSource.hidden = true;
    masterWrap.append(masterSource);
    this.masterCheckbox = masterInput;
    this.masterSource = masterSource;
    root.append(masterWrap);

    // 3. Card-level notices container
    const notices = this.el('div', STYLE.notices);
    notices.dataset.waveNotices = 'true';
    notices.hidden = true;
    this.noticesWrap = notices;
    root.append(notices);

    // 4. Body container (visible only when wave_overhangs is enabled)
    const body = this.el('div', STYLE.section);
    body.dataset.waveBody = 'true';
    body.hidden = true;

    // 4a. Essential tier (6 static controls)
    const essentialWrap = this.el('div', STYLE.rows);
    essentialWrap.dataset.waveTier = 'essential';
    for (const option of WAVE_OVERHANG_OPTIONS) {
      if (option.disclosureTier !== 'essential') continue;
      const refs = this.buildRow(option);
      this.rows.set(option.key, refs);
      essentialWrap.append(refs.wrap);
    }
    body.append(essentialWrap);

    // 4b. Single collapsed Advanced disclosure with upstream-ordered groups inside
    const advancedDetails = this.el('details', STYLE.disclosure);
    advancedDetails.dataset.waveAdvanced = 'true';
    advancedDetails.open = false;
    const advSummary = this.el('summary', STYLE.summary, t('ui.waveOverhangs.advanced', 'Advanced'));
    const advBadge = this.el('span', STYLE.modifiedBadge);
    advBadge.dataset.waveAdvancedBadge = 'true';
    advBadge.hidden = true;
    advSummary.append(advBadge);
    advancedDetails.append(advSummary);
    this.advancedDetails = advancedDetails;
    this.advancedBadge = advBadge;

    for (const group of WAVE_OPTION_GROUPS) {
      const groupOptions = WAVE_OVERHANG_OPTIONS.filter(
        (opt) => opt.group === group && opt.disclosureTier === 'advanced',
      );
      if (groupOptions.length === 0) continue;
      const block = this.el('div', STYLE.groupBlock);
      block.dataset.waveGroup = group;
      block.append(this.el('h4', STYLE.groupHeading, waveGroupLabel(group)));
      for (const option of groupOptions) {
        const refs = this.buildRow(option);
        this.rows.set(option.key, refs);
        block.append(refs.wrap);
      }
      this.groupBlocks.set(group, block);
      advancedDetails.append(block);
    }
    body.append(advancedDetails);

    // 4c. Conditional Compatibility (inactive) disclosure
    const compatDetails = this.el('details', STYLE.disclosure);
    compatDetails.dataset.waveCompat = 'true';
    compatDetails.open = false;
    compatDetails.hidden = true;
    compatDetails.append(this.el('summary', STYLE.summary, t('ui.waveOverhangs.compat', 'Compatibility (inactive)')));
    const compatRows = this.el('div', STYLE.rows);
    for (const option of WAVE_OVERHANG_OPTIONS) {
      if (option.disclosureTier !== 'compat') continue;
      const refs = this.buildRow(option);
      this.rows.set(option.key, refs);
      compatRows.append(refs.wrap);
    }
    compatDetails.append(compatRows);
    this.compatDetails = compatDetails;
    body.append(compatDetails);

    this.bodyWrap = body;
    root.append(body);

    // 5. About disclosure (persistent)
    root.append(this.buildAbout());
  }

  private buildRow(option: WaveOverhangOption): RowRefs {
    const text = waveOptionText(option.key);
    const wrap = this.el('div', STYLE.row);
    wrap.dataset.waveKey = option.key;
    wrap.dataset.waveTierItem = option.disclosureTier;

    const row = this.el('div');
    row.className = 'field-row';

    const labelId = `oxr-wave-${option.key}-${this.instanceId}`;
    const labelWrap = this.el('span', STYLE.labelWrap);
    const label = this.el('span', undefined, text.label);
    label.className = 'field-label';
    label.id = labelId;
    labelWrap.append(label);

    const helpId = `${labelId}-help`;
    const helpBtn = this.el('button', STYLE.helpButton, '?');
    helpBtn.type = 'button';
    helpBtn.dataset.waveHelp = option.key;
    helpBtn.setAttribute('aria-label', t('ui.waveOverhangs.helpToggle', 'Help for {label}', { label: text.label }));
    helpBtn.setAttribute('aria-expanded', 'false');
    helpBtn.setAttribute('aria-controls', helpId);
    const helpText = this.el('p', STYLE.helpText, text.tooltip);
    helpText.id = helpId;
    helpText.dataset.waveHelpText = option.key;
    helpText.hidden = true;
    helpBtn.onclick = () => {
      if (this.openHelp.has(option.key)) this.openHelp.delete(option.key);
      else this.openHelp.add(option.key);
      const isOpen = this.openHelp.has(option.key);
      helpBtn.setAttribute('aria-expanded', String(isOpen));
      helpText.hidden = !isOpen;
    };
    labelWrap.append(helpBtn);
    row.append(labelWrap);

    let autoBtn: HTMLButtonElement | undefined;
    let customBtn: HTMLButtonElement | undefined;
    let checkbox: HTMLInputElement | undefined;
    let select: HTMLSelectElement | undefined;
    let numberInput: HTMLInputElement | undefined;
    let unitSpan: HTMLElement | undefined;

    if (option.passthrough !== undefined && (option.kind === 'int' || option.kind === 'float')) {
      const chips = this.el('div', STYLE.chipGroup);
      chips.dataset.waveModeToggle = option.key;
      chips.setAttribute('role', 'group');
      chips.setAttribute('aria-labelledby', labelId);
      autoBtn = this.el('button', STYLE.chip, t('ui.waveOverhangs.modeAuto', 'Auto / Normal'));
      autoBtn.type = 'button';
      autoBtn.dataset.waveMode = 'auto';
      autoBtn.onclick = () => {
        if (!this.state) return;
        this.commit(withWaveAuto(this.state.overrides, this.state.inheritedConfig, option.key), [option.key]);
      };
      customBtn = this.el('button', STYLE.chip, t('ui.waveOverhangs.modeCustom', 'Custom'));
      customBtn.type = 'button';
      customBtn.dataset.waveMode = 'custom';
      customBtn.onclick = () => {
        if (!this.state) return;
        this.commit(
          withWaveCustom(this.state.overrides, this.state.effectiveConfig, option.key, this.state.activeToolheads),
          [option.key],
        );
      };
      chips.append(autoBtn, customBtn);
      row.append(chips);
    }

    if (option.kind === 'bool') {
      checkbox = this.el('input');
      checkbox.type = 'checkbox';
      checkbox.setAttribute('aria-labelledby', labelId);
      checkbox.onchange = () => this.setValue(option.key, checkbox!.checked);
      row.append(checkbox);
    } else if (option.kind === 'enum') {
      select = this.el('select', STYLE.select);
      select.className = 'field-control text-input';
      for (const choice of option.choices ?? []) {
        const item = this.el('option', undefined, waveChoiceLabel(option.key, choice));
        item.value = choice;
        select.append(item);
      }
      select.setAttribute('aria-labelledby', labelId);
      select.onchange = () => this.setValue(option.key, select!.value);
      row.append(select);
    } else {
      numberInput = this.el('input', STYLE.number);
      numberInput.type = 'number';
      numberInput.className = 'field-control text-input';
      numberInput.inputMode = option.kind === 'int' ? 'numeric' : 'decimal';
      if (option.min !== undefined) numberInput.min = String(option.min);
      if (option.max !== undefined) numberInput.max = String(option.max);
      numberInput.step = String(option.step);
      numberInput.setAttribute('aria-labelledby', labelId);
      numberInput.onchange = () => {
        const raw = numberInput!.value.trim();
        const parsed = raw === '' ? NaN : Number(raw);
        const problem = waveValueProblem(option, parsed);
        if (problem) {
          this.errors.set(option.key, problem);
          this.drafts.set(option.key, numberInput!.value);
          this.patch();
          return;
        }
        this.setValue(option.key, parsed);
      };
      row.append(numberInput);
    }

    if (option.unit) {
      unitSpan = this.el('span', undefined, option.unit);
      unitSpan.className = 'field-unit';
      row.append(unitSpan);
    }

    const sourceSpan = this.el('span', STYLE.source);
    row.append(sourceSpan);

    const clearBtn = this.el('button', STYLE.iconButton);
    clearBtn.type = 'button';
    clearBtn.dataset.waveClear = option.key;
    clearBtn.title = t('ui.waveOverhangs.clear', 'Stop setting this here and use the inherited value');
    clearBtn.setAttribute('aria-label', clearBtn.title);
    const glyph = this.el('span');
    glyph.setAttribute('aria-hidden', 'true');
    glyph.style.cssText = 'display:inline-block;width:14px;height:14px;';
    applyIcon(glyph, 'undo');
    clearBtn.append(glyph);
    clearBtn.onclick = () => this.clearValue(option.key);
    clearBtn.hidden = true;
    row.append(clearBtn);

    wrap.append(row);
    wrap.append(helpText);

    const notesWrap = this.el('div', STYLE.row);
    notesWrap.dataset.waveNotes = option.key;
    notesWrap.hidden = true;
    wrap.append(notesWrap);

    return {
      option,
      wrap,
      labelId,
      helpBtn,
      helpText,
      autoBtn,
      customBtn,
      checkbox,
      select,
      numberInput,
      unitSpan,
      sourceSpan,
      clearBtn,
      notesWrap,
      lastNotesSig: '',
    };
  }

  private buildAbout(): HTMLElement {
    const details = this.el('details', STYLE.about);
    details.dataset.waveAbout = 'true';
    details.open = false;
    details.append(this.el('summary', STYLE.summary, t('ui.waveOverhangs.about', 'About wave overhangs')));
    const list = this.el('ul', STYLE.list);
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
      t(
        'ui.waveOverhangs.about.floor',
        'The first one to three layers above the wave often do most of the pulling; slower speed, less flow or more cooling there can make a visible difference.',
      ),
      t(
        'ui.waveOverhangs.about.detection',
        'Which walls count as overhangs is decided by Detect overhang walls and Overhang reverse threshold; there is no angle setting.',
      ),
    ]) {
      list.append(this.el('li', undefined, line));
    }
    details.append(list);
    const credits = this.el(
      'p',
      STYLE.note,
      t(
        'ui.waveOverhangs.about.credits',
        'Engine port of OrcaSlicer-WaveOverhangs {release}. Algorithm: Janis A. Andersons; arc-overhang and PrusaSlicer integration: Steven McCulloch; OrcaSlicer port: Dennis Klappe.',
        { release: WAVE_OVERHANGS_UPSTREAM.release },
      ),
    );
    details.append(credits);
    const link = this.el('a', undefined, t('ui.waveOverhangs.about.link', 'Settings reference and limitations'));
    link.href = `${WAVE_OVERHANGS_UPSTREAM.repository}/blob/main/docs/WAVE_OVERHANG_SETTINGS.md`;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    const linkLine = this.el('p', STYLE.note);
    linkLine.append(link);
    details.append(linkLine);
    return details;
  }

  // ---- in-place patching (preserves focus & scroll) ---------------------------

  private patch(): void {
    const state = this.state;
    if (!this.root || !state) return;
    const resolved = resolveWaveSettings(state);
    this.resolved = resolved;
    const busy = !!state.busy;

    // Reset button
    if (this.resetBtn) {
      this.resetBtn.hidden = !resolved.hasOverrides;
      this.resetBtn.disabled = busy;
    }

    // Master switch
    const master = resolved.options.find((entry) => entry.option.key === WAVE_MASTER_KEY)!;
    if (this.masterCheckbox) {
      this.masterCheckbox.checked = resolved.enabled;
      this.masterCheckbox.disabled = busy;
    }
    if (this.masterSource) {
      if (master.source !== 'default') {
        this.masterSource.hidden = false;
        this.masterSource.textContent = waveSourceLabel(master.source);
      } else {
        this.masterSource.hidden = true;
      }
    }

    // Card-level notices
    this.patchNotices(resolved, state, busy);

    // Body visibility
    if (this.bodyWrap) {
      this.bodyWrap.hidden = !resolved.enabled;
    }

    // Advanced badge
    if (this.advancedBadge) {
      if (resolved.advancedOverrideCount > 0) {
        this.advancedBadge.hidden = false;
        this.advancedBadge.textContent = t('ui.waveOverhangs.advancedModified', '{count} modified', {
          count: resolved.advancedOverrideCount,
        });
      } else {
        this.advancedBadge.hidden = true;
        this.advancedBadge.textContent = '';
      }
    }

    // Compatibility disclosure visibility
    const compatKeySet = new Set(resolved.compatOverrideKeys);
    if (this.compatDetails) {
      this.compatDetails.hidden = !resolved.enabled || compatKeySet.size === 0;
    }

    // Patch every option row in place
    const activeByGroup = new Map<WaveOptionGroupId, number>();
    for (const entry of resolved.options) {
      const refs = this.rows.get(entry.option.key);
      if (!refs) continue;
      const visible =
        entry.option.disclosureTier === 'compat'
          ? resolved.enabled && compatKeySet.has(entry.option.key)
          : entry.applies;
      refs.wrap.hidden = !visible;
      if (visible && entry.option.disclosureTier === 'advanced') {
        activeByGroup.set(entry.option.group, (activeByGroup.get(entry.option.group) ?? 0) + 1);
      }
      this.patchRow(refs, entry, resolved, state, busy);
    }

    // Hide empty group headers inside Advanced
    for (const [group, block] of this.groupBlocks) {
      block.hidden = (activeByGroup.get(group) ?? 0) === 0;
    }
  }

  private patchNotices(resolved: WaveSettingsState, state: WaveOverhangsPanelState, busy: boolean): void {
    const wrap = this.noticesWrap;
    if (!wrap) return;
    const notices = waveNotices(resolved, state);
    wrap.replaceChildren();
    wrap.hidden = notices.length === 0;
    for (const entry of notices) {
      const notice = this.el('div', STYLE.notice);
      notice.dataset.waveNotice = entry.kind;
      notice.setAttribute('role', 'note');
      notice.append(this.el('span', undefined, entry.text));
      const fix = entry.fix;
      if (fix) {
        const button = this.el('button', STYLE.textButton, fix.label);
        button.type = 'button';
        button.dataset.waveAction = fix.id;
        button.disabled = busy;
        button.onclick = () =>
          this.commit(withWaveNoticeFix(state.overrides, fix.id, state.inheritedConfig, fix.value));
        notice.append(button);
      }
      wrap.append(notice);
    }
  }

  private patchRow(
    refs: RowRefs,
    entry: WaveOptionState,
    resolved: WaveSettingsState,
    state: WaveOverhangsPanelState,
    busy: boolean,
  ): void {
    const { option, value } = entry;
    refs.wrap.dataset.waveSource = entry.source;
    const disabled = busy || option.inert === true;

    // Passthrough Auto / Normal vs Custom chips
    const showNumeric =
      option.passthrough === undefined || !entry.autoMode || this.errors.has(option.key) || this.drafts.has(option.key);
    if (refs.autoBtn && refs.customBtn) {
      const isAuto = entry.autoMode && !this.errors.has(option.key);
      refs.autoBtn.setAttribute('aria-pressed', String(isAuto));
      refs.customBtn.setAttribute('aria-pressed', String(!isAuto));
      refs.autoBtn.style.cssText = isAuto ? STYLE.chipActive : STYLE.chip;
      refs.customBtn.style.cssText = !isAuto ? STYLE.chipActive : STYLE.chip;
      refs.autoBtn.disabled = disabled;
      refs.customBtn.disabled = disabled;
    }

    if (refs.checkbox) {
      refs.checkbox.checked = value === true;
      refs.checkbox.disabled = disabled;
    } else if (refs.select) {
      const str = String(value);
      if (refs.select.value !== str) refs.select.value = str;
      refs.select.disabled = disabled;
    } else if (refs.numberInput) {
      const desired = this.drafts.get(option.key) ?? String(value);
      if (refs.numberInput.value !== desired) refs.numberInput.value = desired;
      refs.numberInput.disabled = disabled;
      refs.numberInput.hidden = !showNumeric;
      if (this.errors.has(option.key)) refs.numberInput.setAttribute('aria-invalid', 'true');
      else refs.numberInput.removeAttribute('aria-invalid');
    }

    if (refs.unitSpan) {
      refs.unitSpan.hidden = !showNumeric;
    }

    refs.sourceSpan.textContent = waveSourceLabel(entry.source);
    refs.sourceSpan.dataset.waveSourceLabel = entry.source;

    refs.clearBtn.hidden = entry.source !== 'override';
    refs.clearBtn.disabled = busy;

    // Notes & errors
    const error = this.errors.get(option.key);
    const notes = waveOptionNotes(entry, resolved, state.effectiveConfig, state.activeToolheads);
    const sig = JSON.stringify({
      error: error ?? null,
      busy,
      notes: notes.map((n) => ({
        t: n.tone,
        x: n.text,
        f: n.fix ? `${n.fix.id}:${n.fix.label}:${String(n.fix.value)}` : null,
      })),
    });
    if (sig !== refs.lastNotesSig) {
      refs.lastNotesSig = sig;
      refs.notesWrap.replaceChildren();
      const ids: string[] = [];
      let index = 0;
      if (error) {
        const errEl = this.el('p', STYLE.error, error);
        errEl.id = `${refs.labelId}-note-${index++}`;
        ids.push(errEl.id);
        refs.notesWrap.append(errEl);
      }
      for (const note of notes) {
        const line = this.noteElement(option.key, note, busy);
        line.id = `${refs.labelId}-note-${index++}`;
        ids.push(line.id);
        refs.notesWrap.append(line);
      }
      refs.notesWrap.hidden = ids.length === 0;
      const control = refs.checkbox ?? refs.select ?? refs.numberInput;
      if (control) {
        if (ids.length > 0) control.setAttribute('aria-describedby', ids.join(' '));
        else control.removeAttribute('aria-describedby');
      }
    }
  }

  private noteElement(key: string, note: WaveNote, busy: boolean): HTMLElement {
    const line = this.el('p', note.tone === 'warn' ? STYLE.warnNote : STYLE.note, note.text);
    const fix = note.fix;
    if (fix) {
      const button = this.el('button', STYLE.textButton, fix.label);
      button.type = 'button';
      button.dataset.waveAction = fix.id;
      button.disabled = busy;
      button.style.marginInlineStart = '6px';
      button.onclick = () => {
        if (!this.state || !this.resolved) return;
        if (fix.id === 'initialize-corner-taper') {
          this.commit(withWaveCornerTaperInit(this.state.overrides, this.resolved), [
            'wave_overhang_line_spacing_corner',
            'wave_overhang_corner_taper_distance',
          ]);
        } else if (fix.id === 'use-nozzle-flow' && fix.value !== undefined) {
          this.commit(
            withWaveNoticeFix(this.state.overrides, 'use-nozzle-flow', this.state.inheritedConfig, fix.value),
            [key],
          );
        } else if (fix.value !== undefined) {
          this.setValue(key, fix.value);
        }
      };
      line.append(button);
    }
    return line;
  }
}

export interface WaveOverhangsAdapterOptions {
  workspace: {
    getProjectSettingsOverrideSnapshot(): {
      effectiveConfig: Record<string, unknown>;
      overrides: Record<string, unknown>;
      inheritedConfig: Record<string, unknown>;
      sourceRevision: number;
      sourceHash: string;
    };
    getWavePlateContext?(): {
      readonly activeToolheads: readonly number[];
      readonly hasScopedWaveOverrides: boolean;
    };
    subscribeCanonicalState(listener: () => void): () => void;
  };
  registry: {
    invoke(id: string, surface: string, ctx: unknown, state: unknown, payload: unknown): Promise<boolean>;
  };
  actionCtx: unknown;
  getUiState: () => unknown;
  onErrorMessage?: (message: string) => void;
}

/**
 * The project's wave settings as a {@link WaveOverhangsPort}, committing through
 * the canonical `settings_apply_project` action — the flat card and the headset
 * both use this one.
 */
export function createWaveOverhangsPort(options: WaveOverhangsAdapterOptions): WaveOverhangsPort {
  const { workspace, registry, actionCtx, getUiState, onErrorMessage } = options;
  return {
    getState: () => {
      const snapshot = workspace.getProjectSettingsOverrideSnapshot();
      const plateContext = workspace.getWavePlateContext?.();
      return {
        inheritedConfig: snapshot.inheritedConfig,
        overrides: snapshot.overrides,
        effectiveConfig: snapshot.effectiveConfig,
        ...(plateContext
          ? {
              activeToolheads: plateContext.activeToolheads,
              hasScopedWaveOverrides: plateContext.hasScopedWaveOverrides,
            }
          : {}),
        guard: { sourceRevision: snapshot.sourceRevision, sourceHash: snapshot.sourceHash },
      };
    },
    subscribe: (listener) => workspace.subscribeCanonicalState(listener),
    apply: async (next, basis) => {
      const guard = basis.guard ?? workspace.getProjectSettingsOverrideSnapshot();
      const invoked = await registry.invoke('settings_apply_project', 'dom-inspector', actionCtx, getUiState(), {
        projectSettingsApply: {
          inheritedConfig: basis.inheritedConfig,
          overrides: next,
          sourceRevision: guard.sourceRevision,
          sourceHash: guard.sourceHash,
        },
      });
      if (!invoked) {
        throw new Error(
          t('ui.waveOverhangs.applyUnavailable', 'Project settings cannot be changed in the current workspace state.'),
        );
      }
    },
    onError: (error) => {
      onErrorMessage?.(
        t('app.main.waveOverhangsError', 'Wave overhangs: {reason}', {
          reason: error instanceof Error ? error.message : String(error),
        }),
      );
    },
  };
}

export interface MountWaveOverhangsPanelOptions extends WaveOverhangsAdapterOptions {
  container: HTMLElement;
  /** Share an existing port (the headset's) instead of creating one. */
  port?: WaveOverhangsPort;
}

export function mountWaveOverhangsPanel(options: MountWaveOverhangsPanelOptions): () => void {
  const panel = new WaveOverhangsPanel(options.container, options.port ?? createWaveOverhangsPort(options));
  panel.mount();
  const dispose = () => panel.dispose();
  window.addEventListener('pagehide', dispose, { once: true });
  return dispose;
}
