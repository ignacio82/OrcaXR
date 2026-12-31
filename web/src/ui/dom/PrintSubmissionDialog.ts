import { t } from '../../l10n/t';
import type { PrintStartOptionId } from '../../printer/PrintStartOptions';
import type { ToolHeadMappingEntry } from '../../printer/PrintJobStatus';
import type { ToolMappingReport } from '../../printer/PrintToolMapping';
import { printOverwriteLabel } from '../PrintSubmissionLabels';
import type {
  PrintWorkflowConfirmation,
  PrintWorkflowDecision,
  PrintWorkflowSpoolmanCheck,
} from '../../printer/PrintWorkflowController';
import { askHeadAssignment } from './HeadAssignmentDialog';

export type PrintSubmissionDialogInput = PrintWorkflowConfirmation;
export type PrintSubmissionDecision = PrintWorkflowDecision;

export interface PrintSubmissionDialogHooks {
  readonly validateHeadMap?: (map: readonly ToolHeadMappingEntry[]) => ToolMappingReport;
  readonly evaluateSpoolman?: (map: readonly ToolHeadMappingEntry[]) => PrintWorkflowSpoolmanCheck | undefined;
  readonly onFetchFileToRemap?: (filename: string) => void;
}

/**
 * Confirm exactly what is about to be sent, and whether the printer should
 * start it.
 *
 * Uploading and printing are two separate buttons rather than one action with a
 * checkbox, because starting a print moves a real machine: it has to be the
 * thing the operator clicked. A tool-mapping blocker disables starting while
 * still allowing the file to be stored, and replacing an existing file is an
 * explicit opt-in — otherwise the send picks an unused name.
 */
export function askPrintSubmission(
  input: PrintSubmissionDialogInput,
  signal?: AbortSignal,
  hooks?: PrintSubmissionDialogHooks,
): Promise<PrintSubmissionDecision> {
  if (signal?.aborted) return Promise.resolve({ choice: 'cancel' });
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const overlay = document.createElement('div');
  overlay.dataset.printSubmissionDialog = 'true';
  overlay.style.cssText =
    'position:fixed;inset:0;z-index:10000;background:#000b;display:flex;align-items:center;' +
    'justify-content:center;padding:20px;box-sizing:border-box;';

  const dialog = document.createElement('div');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'orcaxr-print-send-title');
  dialog.setAttribute('aria-describedby', 'orcaxr-print-send-body');
  dialog.style.cssText =
    'max-width:560px;width:100%;background:var(--oxr-color-bg-card);color:var(--oxr-color-text);' +
    'border:1px solid var(--oxr-color-stroke);border-radius:12px;padding:20px;' +
    'font:14px/1.5 system-ui,sans-serif;display:flex;flex-direction:column;gap:14px;' +
    'max-height:90vh;overflow:auto;';

  const title = document.createElement('h2');
  title.id = 'orcaxr-print-send-title';
  title.textContent =
    input.mode === 'stored'
      ? t('ui.printSubmissionDialog.startStoredFile', 'Start stored file')
      : t('ui.printSubmissionDialog.sendToPrinter', 'Send to printer');
  title.style.cssText = 'margin:0;font-size:16px;';

  const body = document.createElement('div');
  body.id = 'orcaxr-print-send-body';
  body.style.cssText = 'display:flex;flex-direction:column;gap:6px;';
  const facts: [string, string][] = [
    ['Printer', `${input.endpointLabel} — ${input.printerStateLabel}`],
    ['Plate', input.plateName],
    ['File', `${input.filename} (${formatBytes(input.byteLength)})`],
    ['Filaments', input.toolSummary],
  ];
  let fileDetail: HTMLElement | undefined;
  for (const [label, value] of facts) {
    const row = document.createElement('p');
    row.style.cssText = 'margin:0;display:flex;gap:10px;';
    const term = document.createElement('span');
    term.textContent = label;
    term.style.cssText = 'opacity:0.7;min-width:70px;';
    const detail = document.createElement('span');
    detail.textContent = value;
    if (label === 'File') fileDetail = detail;
    detail.style.cssText = 'min-width:0;overflow-wrap:anywhere;';
    row.append(term, detail);
    body.append(row);
  }

  let activeToolHeadMap: readonly ToolHeadMappingEntry[] | undefined = input.toolHeadMap;
  let activeMappingBlockers: readonly string[] = input.mappingBlockers ?? [];
  let activeMappingWarnings: readonly string[] = input.warnings;
  let activeSpoolmanWarnings: readonly string[] = input.spoolmanWarnings ?? [];
  let activeRequiresSpoolmanAck = Boolean(input.requiresSpoolmanConfirmation);

  const notices = document.createElement('div');
  notices.style.cssText = 'display:flex;flex-direction:column;gap:6px;';

  let spoolmanAckInput: HTMLInputElement | undefined;
  const renderNotices = () => {
    notices.textContent = '';
    for (const message of input.blockers) notices.append(notice(message, true));
    for (const message of activeMappingBlockers) notices.append(notice(message, true));
    for (const message of activeMappingWarnings) notices.append(notice(message, false));
    for (const message of activeSpoolmanWarnings) notices.append(notice(message, false));
    if (activeRequiresSpoolmanAck) {
      const spoolmanAckRow = document.createElement('label');
      spoolmanAckRow.dataset.spoolmanAck = 'true';
      spoolmanAckRow.style.cssText = 'display:flex;gap:8px;align-items:center;cursor:pointer;';
      const prevChecked = spoolmanAckInput?.checked ?? false;
      spoolmanAckInput = document.createElement('input');
      spoolmanAckInput.type = 'checkbox';
      spoolmanAckInput.checked = prevChecked;
      spoolmanAckInput.onchange = () => updateStartButtonState();
      const ackText = document.createElement('span');
      ackText.textContent = t(
        'ui.printSubmissionDialog.spoolmanDeficitAck',
        'Start print despite Spoolman filament deficit warning',
      );
      spoolmanAckRow.append(spoolmanAckInput, ackText);
      notices.append(spoolmanAckRow);
    } else {
      spoolmanAckInput = undefined;
    }
  };
  renderNotices();

  // Optional Wave 2 head-assignment controls (or Fetch File to Remap on unscanned stored files).
  const headAssignRow = document.createElement('div');
  headAssignRow.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;align-items:center;';
  if (input.usage && input.slots && input.slots.length > 0 && hooks?.validateHeadMap) {
    const assignBtn = document.createElement('button');
    assignBtn.type = 'button';
    assignBtn.dataset.printSubmissionAssignHeads = 'true';
    assignBtn.textContent = t('ui.printSubmissionDialog.assignHeads', 'Assign File Materials to Printer Heads');
    assignBtn.style.cssText =
      'min-height:40px;padding:8px 12px;border-radius:8px;cursor:pointer;color:inherit;' +
      'border:1px solid var(--oxr-stroke);background:var(--oxr-surface);';
    assignBtn.onclick = async () => {
      const updated = await askHeadAssignment({
        usage: input.usage!,
        slots: input.slots!,
        initialMap: activeToolHeadMap ?? [],
        validate: hooks.validateHeadMap!,
        evaluateSpoolman: hooks.evaluateSpoolman,
      });
      if (!updated) return;
      activeToolHeadMap = updated;
      const rep = hooks.validateHeadMap!(updated);
      activeMappingBlockers = rep.blockers.map((b) => b.message);
      activeMappingWarnings = rep.warnings.map((w) => w.message);
      const spool = hooks.evaluateSpoolman?.(updated);
      if (spool) {
        activeSpoolmanWarnings = spool.warnings.map((w) => w.message);
        activeRequiresSpoolmanAck = spool.requiresConfirmation;
      }
      renderNotices();
      updateStartButtonState();
    };
    headAssignRow.append(assignBtn);
  } else if (input.mode === 'stored' && !input.usage && hooks?.onFetchFileToRemap) {
    const fetchBtn = document.createElement('button');
    fetchBtn.type = 'button';
    fetchBtn.dataset.printSubmissionFetchToRemap = 'true';
    fetchBtn.textContent = t('ui.printSubmissionDialog.fetchFileToRemap', 'Fetch File to Remap');
    fetchBtn.style.cssText =
      'min-height:40px;padding:8px 12px;border-radius:8px;cursor:pointer;color:inherit;' +
      'border:1px solid var(--oxr-stroke);background:var(--oxr-surface);';
    fetchBtn.onclick = () => {
      hooks.onFetchFileToRemap!(input.filename);
      finish({ choice: 'cancel' });
    };
    headAssignRow.append(fetchBtn);
  }

  // What the machine can do around this print. Unavailable entries stay on
  // screen, disabled, carrying the printer's own reason: "this printer has no
  // timelapse component" is a useful thing to learn, and hiding it would leave
  // an operator wondering where an option they know from the desktop went.
  const optionInputs = new Map<PrintStartOptionId, HTMLInputElement>();
  const optionsBox = document.createElement('fieldset');
  optionsBox.dataset.printSubmissionOptions = 'true';
  optionsBox.style.cssText =
    'margin:0;padding:10px 12px;border:1px solid var(--oxr-stroke);border-radius:8px;' +
    'display:flex;flex-direction:column;gap:8px;';
  if ((input.startOptions?.length ?? 0) > 0) {
    const legend = document.createElement('legend');
    legend.textContent = t('ui.printSubmissionDialog.beforePrinting', 'Before printing');
    legend.style.cssText = 'padding:0 4px;opacity:0.7;font-size:12px;';
    optionsBox.append(legend);
    for (const option of input.startOptions ?? []) {
      const row = document.createElement('label');
      row.dataset.printSubmissionOption = option.id;
      row.style.cssText =
        `display:flex;gap:8px;align-items:flex-start;cursor:${option.available ? 'pointer' : 'not-allowed'};` +
        `opacity:${option.available ? '1' : '0.55'};`;
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = option.available && option.defaultEnabled;
      box.disabled = !option.available;
      box.dataset.printSubmissionOptionInput = option.id;
      box.style.cssText = 'margin-top:3px;';
      const text = document.createElement('span');
      const label = document.createElement('span');
      label.textContent = option.label;
      const why = document.createElement('span');
      // Available: what it will do. Unavailable: why it cannot.
      why.textContent = option.available ? option.detail : option.reason;
      why.style.cssText = 'display:block;opacity:0.7;font-size:12px;';
      text.append(label, why);
      row.append(box, text);
      row.title = option.reason;
      optionsBox.append(row);
      optionInputs.set(option.id, box);
    }
  }
  const chosenOptions = (): readonly PrintStartOptionId[] =>
    [...optionInputs].filter(([, box]) => box.checked && !box.disabled).map(([id]) => id);

  const overwriteLabel = document.createElement('label');
  overwriteLabel.style.cssText = 'display:flex;gap:8px;align-items:center;cursor:pointer;';
  const overwrite = document.createElement('input');
  overwrite.type = 'checkbox';
  overwrite.id = 'orcaxr-print-send-overwrite';
  overwrite.dataset.printSubmissionOverwrite = 'true';
  overwrite.checked = false;
  overwrite.disabled = !input.overwrite.allowed;
  overwrite.onchange = () => {
    if (fileDetail)
      fileDetail.textContent = `${overwrite.checked && !overwrite.disabled ? input.overwrite.filename : input.filename} (${formatBytes(input.byteLength)})`;
  };
  const overwriteText = document.createElement('span');
  overwriteText.textContent = printOverwriteLabel(input.overwrite);
  overwriteText.style.cssText = 'min-width:0;overflow-wrap:anywhere;';
  overwriteLabel.append(overwrite, overwriteText);

  const actions = document.createElement('div');
  actions.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end;';

  const buttons: HTMLButtonElement[] = [];
  const make = (
    label: string,
    choice: 'upload' | 'upload-and-print' | 'cancel',
    primary: boolean,
    hint: string,
  ): HTMLButtonElement => {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.printSubmissionChoice = choice;
    button.textContent = label;
    button.title = hint;
    button.style.cssText =
      'min-height:44px;padding:10px 14px;border-radius:8px;cursor:pointer;color:inherit;' +
      `border:1px solid ${primary ? 'var(--oxr-color-accent,var(--oxr-accent))' : 'var(--oxr-stroke)'};` +
      `background:${primary ? 'var(--oxr-surface-hover)' : 'var(--oxr-surface)'};`;
    button.onclick = () =>
      finish(
        choice === 'cancel'
          ? { choice }
          : {
              choice,
              overwrite: overwrite.checked && !overwrite.disabled,
              startOptions: chosenOptions(),
              ...(activeToolHeadMap ? { toolHeadMap: activeToolHeadMap } : {}),
            },
      );
    buttons.push(button);
    return button;
  };

  const startButton = make(
    input.mode === 'stored' ? 'Start print' : 'Upload and start print',
    'upload-and-print',
    input.mode === 'stored',
    input.mode === 'stored'
      ? 'Start the confirmed file already stored on this printer'
      : 'Store the file and immediately start printing it',
  );
  const updateStartButtonState = () => {
    const blocked = input.blockers.length > 0 || activeMappingBlockers.length > 0;
    const needsSpoolAck = Boolean(activeRequiresSpoolmanAck && !spoolmanAckInput?.checked);
    startButton.disabled = blocked || needsSpoolAck;
    startButton.style.opacity = startButton.disabled ? '0.5' : '1';
    startButton.style.cursor = startButton.disabled ? 'not-allowed' : 'pointer';
    if (blocked) {
      startButton.title = t(
        'ui.printSubmissionDialog.resolveTheFilamentMappingProblems',
        'Resolve the filament mapping problems above before starting this print',
      );
    } else if (needsSpoolAck) {
      startButton.title = t(
        'ui.printSubmissionDialog.confirmSpoolmanDeficit',
        'Confirm the Spoolman filament deficit warning before starting this print',
      );
    }
  };
  if (spoolmanAckInput) {
    spoolmanAckInput.onchange = updateStartButtonState;
  }
  updateStartButtonState();
  actions.append(startButton);
  if (input.mode !== 'stored')
    actions.append(make('Upload only', 'upload', true, 'Store the file without starting a print'));
  actions.append(make('Cancel', 'cancel', false, 'Send nothing'));

  dialog.append(title, body, notices);
  if (headAssignRow.childElementCount > 0) dialog.append(headAssignRow);
  if ((input.startOptions?.length ?? 0) > 0) dialog.append(optionsBox);
  if (input.mode !== 'stored') dialog.append(overwriteLabel);
  dialog.append(actions);
  overlay.append(dialog);

  let settle: (decision: PrintSubmissionDecision) => void = () => {};
  let finished = false;
  const finish = (decision: PrintSubmissionDecision) => {
    if (finished) return;
    finished = true;
    signal?.removeEventListener('abort', onAbort);
    document.removeEventListener('keydown', onKeyDown, true);
    overlay.remove();
    previousFocus?.focus?.();
    settle(decision);
  };
  const onAbort = () => finish({ choice: 'cancel' });
  const focusable = (): HTMLElement[] =>
    [...optionInputs.values(), ...(input.mode === 'stored' ? [] : [overwrite]), ...buttons].filter(
      (button) => !button.disabled,
    );
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      finish({ choice: 'cancel' });
      return;
    }
    if (event.key !== 'Tab') return;
    const stops = focusable();
    if (stops.length === 0) return;
    const index = stops.findIndex((stop) => stop === document.activeElement);
    const next = event.shiftKey ? (index <= 0 ? stops.length - 1 : index - 1) : (index + 1) % stops.length;
    event.preventDefault();
    stops[next].focus();
  };

  document.addEventListener('keydown', onKeyDown, true);
  document.body.appendChild(overlay);
  // Focus the least destructive enabled action, never "start printing".
  (
    buttons.find(
      (button) => button.dataset.printSubmissionChoice === (input.mode === 'stored' ? 'cancel' : 'upload'),
    ) ?? buttons[0]
  )?.focus();
  return new Promise<PrintSubmissionDecision>((resolve) => {
    settle = resolve;
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function notice(message: string, blocking: boolean): HTMLElement {
  const element = document.createElement('p');
  element.dataset.printSubmissionNotice = blocking ? 'blocker' : 'warning';
  element.textContent = message;
  element.style.cssText =
    'margin:0;padding:8px 10px;border-radius:8px;' +
    `border:1px solid ${blocking ? 'rgba(255,107,107,0.55)' : 'rgba(255,193,87,0.45)'};` +
    `background:rgba(${blocking ? '255,107,107' : '255,193,87'},0.12);`;
  return element;
}

function formatBytes(byteLength: number): string {
  if (byteLength < 1024) return `${byteLength} B`;
  if (byteLength < 1024 * 1024) return `${(byteLength / 1024).toFixed(0)} KB`;
  return `${(byteLength / (1024 * 1024)).toFixed(1)} MB`;
}
