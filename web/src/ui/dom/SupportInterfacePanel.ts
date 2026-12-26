/**
 * Quick Supports — Easy-Release Support Interface panel (`#support-interface-host`
 * inside `#card-process`).
 *
 * Uses only logical CSS properties for RTL compatibility and plain-language
 * localized copy (zero raw `libslic3r` setting keys).
 */
import { t } from '../../l10n/t';
import type { ShortPrimeTowerPort } from '../../project/objects/shortPrimeTower';
import type { SupportInterfacePolymerGroup, SupportInterfacePort } from '../../project/supports/supportInterface';
import { describeShortTowerWitness, summarizeShortPrimeTowerUi } from '../shortPrimeTowerCopy';
import {
  hasActionableSupportCandidate,
  supportInterfaceActiveMode,
  supportInterfaceConflictActionLabel,
  supportInterfaceDiagnosticText,
  supportInterfaceRemovalLabel,
  supportInterfaceSourceBadge,
  supportInterfaceSubtitle,
  type SupportMode,
} from '../supportInterfaceCopy';

export {
  hasActionableSupportCandidate,
  supportInterfaceActiveMode,
  supportInterfaceConflictActionLabel,
  supportInterfaceDiagnosticText,
  supportInterfaceRemovalLabel,
  supportInterfaceSourceBadge,
  supportInterfaceSubtitle,
  type SupportMode,
};

const STYLE = {
  root:
    'display:flex;min-width:0;flex-direction:column;gap:8px;padding:8px 10px;' +
    'border:1px solid var(--oxr-color-stroke);border-radius:var(--oxr-radius-sm);' +
    'background:var(--oxr-color-surface);color:var(--oxr-color-text);font:12.5px/1.4 var(--font-sans);',
  head: 'display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;',
  title: 'margin:0;font-size:12.5px;font-weight:600;display:flex;align-items:center;gap:6px;',
  badge:
    'font-size:10.5px;font-weight:600;padding:1px 6px;border-radius:var(--oxr-radius-pill);' +
    'background:var(--oxr-color-warn-surface);color:var(--oxr-color-text);',
  subtitle: 'margin:0;font-size:11.5px;color:var(--oxr-color-text-muted);line-height:1.35;',
  modes:
    'display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:4px;' +
    'padding:2px;border-radius:var(--oxr-radius-sm);border:1px solid var(--oxr-color-stroke);' +
    'background:var(--oxr-color-bg-sunken,transparent);',
  modeBtn:
    'padding:5px 6px;font-size:11.5px;font-weight:500;border:none;border-radius:var(--oxr-radius-sm);' +
    'background:transparent;color:var(--oxr-color-text-muted);cursor:pointer;text-align:center;',
  modeBtnActive:
    'padding:5px 6px;font-size:11.5px;font-weight:600;border:none;border-radius:var(--oxr-radius-sm);' +
    'background:var(--oxr-color-accent,#2f7cf6);color:var(--oxr-color-on-accent,#fff);cursor:pointer;text-align:center;',
  modeBtnDisabled:
    'padding:5px 6px;font-size:11.5px;font-weight:500;border:none;border-radius:var(--oxr-radius-sm);' +
    'background:transparent;color:var(--oxr-color-text-muted);opacity:0.45;cursor:not-allowed;text-align:center;',
  groups: 'display:flex;flex-direction:column;gap:6px;',
  groupRow: 'display:flex;flex-direction:column;gap:4px;',
  groupHeader: 'font-size:11px;font-weight:600;color:var(--oxr-color-text-muted);',
  chips: 'display:flex;flex-wrap:wrap;gap:6px;',
  chip:
    'display:inline-flex;align-items:center;gap:5px;padding:4px 8px;font-size:11.5px;' +
    'border-radius:var(--oxr-radius-pill);border:1px solid var(--oxr-color-stroke);' +
    'background:transparent;color:var(--oxr-color-text);cursor:pointer;max-width:100%;',
  chipActive:
    'display:inline-flex;align-items:center;gap:5px;padding:4px 8px;font-size:11.5px;font-weight:600;' +
    'border-radius:var(--oxr-radius-pill);border:1px solid var(--oxr-color-accent,#2f7cf6);' +
    'background:var(--oxr-color-warn-surface);color:var(--oxr-color-text);cursor:pointer;max-width:100%;',
  chipDisabled:
    'display:inline-flex;align-items:center;gap:5px;padding:4px 8px;font-size:11.5px;' +
    'border-radius:var(--oxr-radius-pill);border:1px dashed var(--oxr-color-stroke);' +
    'background:transparent;color:var(--oxr-color-text-muted);opacity:0.65;cursor:not-allowed;max-width:100%;',
  tag:
    'font-size:10px;padding:1px 5px;border-radius:var(--oxr-radius-pill);' +
    'background:var(--oxr-color-bg-sunken,rgba(255,255,255,0.08));color:var(--oxr-color-text-muted);',
  notices: 'display:flex;flex-direction:column;gap:6px;',
  warning:
    'display:flex;flex-direction:column;align-items:flex-start;gap:4px;padding:6px 8px;font-size:11.5px;' +
    'line-height:1.35;border-radius:var(--oxr-radius-sm);background:var(--oxr-color-warn-surface);' +
    'color:var(--oxr-color-text);border-inline-start:3px solid var(--oxr-color-warn);',
  conflict:
    'display:flex;flex-direction:column;align-items:flex-start;gap:6px;padding:6px 8px;font-size:11.5px;' +
    'line-height:1.35;border-radius:var(--oxr-radius-sm);background:var(--oxr-color-warn-surface);' +
    'color:var(--oxr-color-text);border-inline-start:3px solid var(--oxr-color-danger);',
  actions: 'display:flex;flex-wrap:wrap;gap:6px;',
  actionBtn:
    'padding:3px 8px;font-size:11px;font-weight:600;border-radius:var(--oxr-radius-sm);' +
    'border:1px solid var(--oxr-color-stroke);background:transparent;color:var(--oxr-color-text);cursor:pointer;',
} as const;

export class SupportInterfacePanel {
  private readonly root: HTMLDivElement;
  private unsubscribe?: () => void;
  private unsubscribeShortTower?: () => void;
  private mounted = false;

  constructor(
    private readonly host: HTMLElement,
    private readonly port: SupportInterfacePort,
    private readonly shortPrimeTower?: ShortPrimeTowerPort,
  ) {
    this.root = document.createElement('div');
    this.root.dataset.supportInterfacePanel = 'true';
    this.root.style.cssText = STYLE.root;
  }

  mount(): void {
    if (this.mounted) return;
    this.mounted = true;
    this.host.replaceChildren(this.root);
    this.unsubscribe = this.port.subscribe(() => this.render());
    this.unsubscribeShortTower = this.shortPrimeTower?.subscribe(() => this.render());
    this.render();
    void this.port.refresh();
    void this.shortPrimeTower?.refresh();
  }

  dispose(): void {
    if (!this.mounted) return;
    this.mounted = false;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.unsubscribeShortTower?.();
    this.unsubscribeShortTower = undefined;
    this.root.remove();
  }

  render(): void {
    const report = this.port.getReport();
    const busy = this.port.isBusy();
    const mode = supportInterfaceActiveMode(report, this.port.isStandardSupportsEnabled());
    const canApplyInterface =
      !busy &&
      report.status !== 'emptyPlate' &&
      report.status !== 'unavailable' &&
      (mode === 'interface' || hasActionableSupportCandidate(report));

    this.root.dataset.supportStatus = report.status;
    this.root.replaceChildren();

    // Header
    const head = document.createElement('div');
    head.style.cssText = STYLE.head;
    const title = document.createElement('h3');
    title.style.cssText = STYLE.title;
    title.textContent = t('ui.supportInterface.title', 'Quick Supports');
    head.appendChild(title);
    if (report.customized) {
      const customBadge = document.createElement('span');
      customBadge.style.cssText = STYLE.badge;
      customBadge.dataset.supportCustomized = 'true';
      customBadge.textContent = t('ui.supportInterface.customized', 'Customized');
      head.appendChild(customBadge);
    }
    this.root.appendChild(head);

    // 3-mode radio group
    const radioGroup = document.createElement('div');
    radioGroup.style.cssText = STYLE.modes;
    radioGroup.setAttribute('role', 'radiogroup');
    radioGroup.setAttribute('aria-label', t('ui.supportInterface.modeAria', 'Support mode'));

    const modes: ReadonlyArray<{
      readonly id: SupportMode;
      readonly label: string;
      readonly disabled: boolean;
      readonly onSelect: () => void;
    }> = [
      {
        id: 'off',
        label: t('ui.supportInterface.modeOff', 'Off'),
        disabled: busy,
        onSelect: () => {
          void this.port.setSupportsOff();
        },
      },
      {
        id: 'standard',
        label: t('ui.supportInterface.modeStandard', 'Standard'),
        disabled: busy,
        onSelect: () => {
          void this.port.setStandardSupports();
        },
      },
      {
        id: 'interface',
        label: t('ui.supportInterface.modeEasyRelease', 'Easy-Release'),
        disabled: !canApplyInterface,
        onSelect: () => {
          void this.port.applyEasyRelease();
        },
      },
    ];

    const buttons: HTMLButtonElement[] = [];
    for (const entry of modes) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.supportMode = entry.id;
      btn.setAttribute('role', 'radio');
      const selected = mode === entry.id;
      btn.setAttribute('aria-checked', selected ? 'true' : 'false');
      btn.tabIndex = selected ? 0 : -1;
      btn.disabled = entry.disabled;
      btn.style.cssText = entry.disabled ? STYLE.modeBtnDisabled : selected ? STYLE.modeBtnActive : STYLE.modeBtn;
      btn.textContent = entry.label;
      btn.addEventListener('click', () => {
        if (!entry.disabled) entry.onSelect();
      });
      buttons.push(btn);
      radioGroup.appendChild(btn);
    }

    radioGroup.addEventListener('keydown', (event) => {
      const isNext = event.key === 'ArrowRight' || event.key === 'ArrowDown';
      const isPrev = event.key === 'ArrowLeft' || event.key === 'ArrowUp';
      if (!isNext && !isPrev) return;
      const current = buttons.findIndex((b) => b === document.activeElement);
      if (current < 0) return;
      event.preventDefault();
      const step = isNext ? 1 : -1;
      for (let offset = 1; offset <= buttons.length; offset++) {
        const nextIdx = (current + step * offset + buttons.length) % buttons.length;
        const nextBtn = buttons[nextIdx];
        if (nextBtn && !nextBtn.disabled) {
          nextBtn.focus();
          nextBtn.click();
          break;
        }
      }
    });
    this.root.appendChild(radioGroup);

    // Subtitle
    const subtitle = document.createElement('p');
    subtitle.style.cssText = STYLE.subtitle;
    subtitle.textContent = supportInterfaceSubtitle(report, mode);
    this.root.appendChild(subtitle);

    // Candidate chips / polymer groups
    if (report.groups.length > 0 && report.status !== 'emptyPlate') {
      const groupsWrap = document.createElement('div');
      groupsWrap.style.cssText = STYLE.groups;
      const showGroupHeaders = report.groups.length > 1;
      for (const group of report.groups) {
        groupsWrap.appendChild(this.renderPolymerGroup(group, showGroupHeaders, busy));
      }
      this.root.appendChild(groupsWrap);
    }

    // Skipped painted / mixed objects notice
    if (report.skippedObjects.length > 0) {
      const skippedNotice = document.createElement('div');
      skippedNotice.style.cssText = STYLE.warning;
      skippedNotice.dataset.supportSkipped = String(report.skippedObjects.length);
      skippedNotice.textContent = t(
        'ui.supportInterface.skippedObjects',
        '{count} multi-material or painted object(s) on this plate were skipped to preserve their material assignments.',
        { count: String(report.skippedObjects.length) },
      );
      this.root.appendChild(skippedNotice);
    }

    // Partial coverage repair banner (only when eligibleUncoveredCount > 0)
    if (report.status === 'partial' && report.eligibleUncoveredCount > 0) {
      const partialBanner = document.createElement('div');
      partialBanner.style.cssText = STYLE.warning;
      partialBanner.dataset.supportPartialAction = 'true';
      const msg = document.createElement('span');
      msg.textContent = t(
        'ui.supportInterface.partialUncovered',
        '{count} compatible object(s) on this plate do not use the easy-release interface yet.',
        { count: String(report.eligibleUncoveredCount) },
      );
      partialBanner.appendChild(msg);
      const applyRemaining = document.createElement('button');
      applyRemaining.type = 'button';
      applyRemaining.style.cssText = STYLE.actionBtn;
      applyRemaining.disabled = busy;
      applyRemaining.textContent = t('ui.supportInterface.applyRemaining', 'Apply to remaining parts');
      applyRemaining.addEventListener('click', () => {
        void this.port.applyEasyRelease();
      });
      partialBanner.appendChild(applyRemaining);
      this.root.appendChild(partialBanner);
    }

    // Conflicts & advisories
    if (report.conflicts.length > 0 || report.warnings.length > 0) {
      const notices = document.createElement('div');
      notices.style.cssText = STYLE.notices;
      notices.setAttribute('aria-live', 'polite');

      for (const conflict of report.conflicts) {
        const box = document.createElement('div');
        box.style.cssText = STYLE.conflict;
        box.dataset.supportConflict = conflict.code;
        const msg = document.createElement('span');
        msg.textContent = supportInterfaceDiagnosticText(conflict);
        box.appendChild(msg);

        const actions = document.createElement('div');
        actions.style.cssText = STYLE.actions;
        const fixBtn = document.createElement('button');
        fixBtn.type = 'button';
        fixBtn.style.cssText = STYLE.actionBtn;
        fixBtn.dataset.supportFix = conflict.code;
        fixBtn.disabled = busy;
        fixBtn.textContent = supportInterfaceConflictActionLabel(conflict.code);
        fixBtn.addEventListener('click', () => {
          void this.port.fixConflict(conflict.code);
        });
        actions.appendChild(fixBtn);

        if (conflict.code !== 'UnsupportedHardwareConflict') {
          const stdBtn = document.createElement('button');
          stdBtn.type = 'button';
          stdBtn.style.cssText = STYLE.actionBtn;
          stdBtn.disabled = busy;
          stdBtn.textContent = t('ui.supportInterface.actionSwitchStandard', 'Switch to Standard');
          stdBtn.addEventListener('click', () => {
            void this.port.setStandardSupports();
          });
          actions.appendChild(stdBtn);
        }
        box.appendChild(actions);
        notices.appendChild(box);
      }

      for (const warning of report.warnings) {
        const box = document.createElement('div');
        box.style.cssText = STYLE.warning;
        box.dataset.supportWarning = warning.code;
        box.textContent = supportInterfaceDiagnosticText(warning);
        notices.appendChild(box);
      }

      this.root.appendChild(notices);
    }

    if (this.shortPrimeTower) {
      this.root.appendChild(this.renderShortPrimeTowerSection(this.shortPrimeTower, mode === 'interface'));
    }
  }

  private renderShortPrimeTowerSection(port: ShortPrimeTowerPort, easyReleaseActive: boolean): HTMLDivElement {
    const evaluation = port.getEvaluation();
    const failure = port.getLastVerificationFailure();
    const busy = port.isBusy();

    const section = document.createElement('div');
    section.dataset.shortPrimeTowerPanel = 'true';
    section.dataset.searchTerms = 'no sparse layers wipe_tower_no_sparse_layers short prime tower';
    section.style.cssText =
      'display:flex;flex-direction:column;gap:6px;margin-top:4px;padding-top:8px;' +
      'border-top:1px solid var(--oxr-color-stroke);';

    const head = document.createElement('div');
    head.style.cssText = STYLE.head;
    const title = document.createElement('h4');
    title.style.cssText = 'margin:0;font-size:12px;font-weight:600;display:flex;align-items:center;gap:6px;';
    title.textContent = t('ui.shortPrimeTower.title', 'Short Prime Tower (No Sparse Layers)');
    head.appendChild(title);

    if (!evaluation) {
      section.appendChild(head);
      const loading = document.createElement('p');
      loading.style.cssText = STYLE.subtitle;
      loading.textContent = t('ui.shortPrimeTower.checking', 'Checking build-plate clearance...');
      section.appendChild(loading);
      return section;
    }

    const blockingId = evaluation.blockingObjectIds[0];
    const blockingLabel = blockingId ? port.getBlockingObjectLabel(blockingId) : undefined;
    const summary = summarizeShortPrimeTowerUi(evaluation, blockingLabel);
    section.dataset.shortPrimeTowerStatus = evaluation.status;

    if (summary.badge) {
      const badge = document.createElement('span');
      badge.style.cssText = STYLE.badge;
      badge.dataset.shortPrimeTowerBadge = evaluation.status;
      badge.textContent = summary.badge;
      head.appendChild(badge);
    }

    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.dataset.shortPrimeTowerToggle = 'true';
    toggle.setAttribute('role', 'switch');
    toggle.setAttribute('aria-checked', summary.isEnabled ? 'true' : 'false');
    const toggleDisabled = busy || (!summary.isEnabled && !summary.canToggleOn);
    toggle.disabled = toggleDisabled;
    toggle.style.cssText = toggleDisabled
      ? STYLE.modeBtnDisabled
      : summary.isEnabled
        ? STYLE.modeBtnActive
        : STYLE.actionBtn;
    toggle.textContent = summary.isEnabled
      ? t('ui.shortPrimeTower.toggleOn', 'On')
      : t('ui.shortPrimeTower.toggleOff', 'Off');
    toggle.addEventListener('click', () => {
      if (toggleDisabled) return;
      if (summary.isEnabled) {
        void port.disable();
      } else {
        void port.enable();
      }
    });
    head.appendChild(toggle);
    section.appendChild(head);

    if (easyReleaseActive && !summary.isEnabled && summary.canToggleOn) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.dataset.shortPrimeTowerShortcutChip = 'true';
      chip.disabled = busy;
      chip.style.cssText = STYLE.chip;
      chip.textContent = t('ui.shortPrimeTower.shortcutChip', 'Save filament with Short Prime Tower');
      chip.addEventListener('click', () => {
        if (!busy) void port.enable();
      });
      section.appendChild(chip);
    }

    // 3-part diagnostic card (headline, 1-line cause, single-action recovery)
    const diag = document.createElement('div');
    diag.dataset.shortPrimeTowerDiagnostic = evaluation.status;
    diag.style.cssText = summary.needsAction ? STYLE.conflict : summary.isEnabled ? STYLE.subtitle : STYLE.warning;

    const headline = document.createElement('strong');
    headline.style.cssText = 'font-size:11.5px;display:block;';
    headline.textContent = summary.headline;
    diag.appendChild(headline);

    const cause = document.createElement('span');
    cause.textContent = summary.cause;
    diag.appendChild(cause);

    if (summary.actionKind !== 'none' && summary.actionLabel) {
      const actions = document.createElement('div');
      actions.style.cssText = STYLE.actions;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.shortPrimeTowerAction = summary.actionKind;
      btn.disabled = busy;
      btn.style.cssText = STYLE.actionBtn;
      btn.textContent = summary.actionLabel;
      btn.addEventListener('click', () => {
        if (busy) return;
        if (summary.actionKind === 'disable') {
          void port.disable();
        } else {
          void port.enable();
        }
      });
      actions.appendChild(btn);
      if (blockingId) {
        const showBtn = document.createElement('button');
        showBtn.type = 'button';
        showBtn.dataset.shortPrimeTowerShowCollision = 'true';
        showBtn.disabled = busy;
        showBtn.style.cssText = STYLE.actionBtn;
        showBtn.textContent = t('ui.shortPrimeTower.actionShowCollision', 'Show Collision');
        showBtn.addEventListener('click', () => port.showCollision());
        actions.appendChild(showBtn);
      }
      diag.appendChild(actions);
    }
    section.appendChild(diag);

    // CUJ 5 post-slice verification failure recovery banner
    if (failure && failure.status !== 'passed') {
      const failBox = document.createElement('div');
      failBox.dataset.shortPrimeTowerVerifyBlocked = failure.status;
      failBox.style.cssText = STYLE.conflict;
      const failHead = document.createElement('strong');
      failHead.style.cssText = 'font-size:11.5px;';
      failHead.textContent = t(
        'ui.shortPrimeTower.verifyBlockedHeadline',
        'Short Prime Tower slice blocked by collision check',
      );
      failBox.appendChild(failHead);

      const failCause = document.createElement('span');
      failCause.textContent = failure.witness
        ? describeShortTowerWitness(failure.witness)
        : t(
            'ui.shortPrimeTower.verifyBlockedUnverifiable',
            'The generated toolpaths could not be verified clear of models during low-Z tower moves.',
          );
      failBox.appendChild(failCause);

      const failActions = document.createElement('div');
      failActions.style.cssText = STYLE.actions;

      const retryBtn = document.createElement('button');
      retryBtn.type = 'button';
      retryBtn.dataset.shortPrimeTowerRetryCorner = 'true';
      retryBtn.disabled = busy;
      retryBtn.style.cssText = STYLE.actionBtn;
      retryBtn.textContent = t('ui.shortPrimeTower.actionRetryCorner', 'Try Another Corner & Re-Slice');
      retryBtn.addEventListener('click', () => {
        if (!busy) void port.retryAnotherCornerAndReslice();
      });
      failActions.appendChild(retryBtn);

      if (failure.witness) {
        const showBtn = document.createElement('button');
        showBtn.type = 'button';
        showBtn.dataset.shortPrimeTowerWitnessFocus = 'true';
        showBtn.disabled = busy;
        showBtn.style.cssText = STYLE.actionBtn;
        showBtn.textContent = t('ui.shortPrimeTower.actionShowCollision', 'Show Collision');
        showBtn.addEventListener('click', () => port.showCollision());
        failActions.appendChild(showBtn);
      }

      const fullBtn = document.createElement('button');
      fullBtn.type = 'button';
      fullBtn.dataset.shortPrimeTowerFallbackFull = 'true';
      fullBtn.disabled = busy;
      fullBtn.style.cssText = STYLE.actionBtn;
      fullBtn.textContent = t('ui.shortPrimeTower.actionUseFullHeight', 'Use Full-Height Prime Tower');
      fullBtn.addEventListener('click', () => {
        if (!busy) void port.disable();
      });
      failActions.appendChild(fullBtn);

      failBox.appendChild(failActions);
      section.appendChild(failBox);
    }

    return section;
  }

  private renderPolymerGroup(group: SupportInterfacePolymerGroup, showHeader: boolean, busy: boolean): HTMLDivElement {
    const wrap = document.createElement('div');
    wrap.style.cssText = STYLE.groupRow;
    wrap.dataset.supportPolymerGroup = group.polymerFamily;

    if (showHeader) {
      const header = document.createElement('div');
      header.style.cssText = STYLE.groupHeader;
      header.textContent = t('ui.supportInterface.polymerGroupHeader', '{material} parts ({count})', {
        material: group.polymerFamily,
        count: String(group.objectIds.length),
      });
      wrap.appendChild(header);
    }

    const chips = document.createElement('div');
    chips.style.cssText = STYLE.chips;
    for (const candidate of group.candidates) {
      const blocked =
        Boolean(candidate.blockedReasonCode) || (candidate.source === 'printerUnsynced' && !candidate.adoptable);
      const isSelected = group.activeSlot === candidate.slot;
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.dataset.supportCandidateSlot = String(candidate.slot);
      chip.disabled = busy || blocked;
      chip.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
      chip.style.cssText = blocked ? STYLE.chipDisabled : isSelected ? STYLE.chipActive : STYLE.chip;

      const name = document.createElement('span');
      name.textContent = t('ui.supportInterface.candidateLabel', 'Head {head} - {name}', {
        head: String(candidate.slot),
        name: candidate.displayName,
      });
      chip.appendChild(name);

      const removal = document.createElement('span');
      removal.style.cssText = STYLE.tag;
      removal.textContent = supportInterfaceRemovalLabel(candidate.removalMethod);
      chip.appendChild(removal);

      const source = document.createElement('span');
      source.style.cssText = STYLE.tag;
      source.textContent = supportInterfaceSourceBadge(candidate);
      chip.appendChild(source);

      if (candidate.blockedReasonCode) {
        chip.title = supportInterfaceDiagnosticText({
          code: candidate.blockedReasonCode,
          severity: 'warning',
          objectIds: [],
        });
      }

      chip.addEventListener('click', () => {
        if (busy || blocked) return;
        void this.port.applyEasyRelease({
          candidateSlot: candidate.slot,
          polymerFamily: group.polymerFamily,
        });
      });
      chips.appendChild(chip);
    }
    wrap.appendChild(chips);
    return wrap;
  }
}
