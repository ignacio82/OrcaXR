/**
 * Native `<dialog>` modal for assigning G-code logical tool slots (`T0..Tn`) to
 * physical printer heads (`Head 1..Head 4`) with live Rust `tool_mapping`
 * validation and live cached Spoolman warning re-evaluation.
 *
 * Follows modern-web-guidance `<dialog>` best practices: `showModal()`,
 * `aria-labelledby`, `overscroll-behavior: contain`, `<form method="dialog">`,
 * and reading/resetting `dialog.returnValue` on close.
 */
import type { MoonrakerFilamentSlot } from '../../printer/MoonrakerFilamentSlots';
import type { GcodeToolUsage, ToolMappingReport } from '../../printer/PrintToolMapping';
import type { ToolHeadMappingEntry } from '../../printer/PrintJobStatus';
import type { PrintWorkflowSpoolmanCheck } from '../../printer/PrintWorkflowController';
import { t } from '../../l10n/t';

export interface HeadAssignmentDialogOptions {
  readonly usage: GcodeToolUsage;
  readonly slots: readonly MoonrakerFilamentSlot[];
  readonly initialMap: readonly ToolHeadMappingEntry[];
  readonly validate: (map: readonly ToolHeadMappingEntry[]) => ToolMappingReport;
  readonly evaluateSpoolman?: (map: readonly ToolHeadMappingEntry[]) => PrintWorkflowSpoolmanCheck | undefined;
}

const DIALOG_STYLE_ID = 'orcaxr-head-assignment-dialog-style';

function ensureDialogStyles(doc: Document): void {
  if (doc.getElementById(DIALOG_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = DIALOG_STYLE_ID;
  style.textContent = `
    dialog.oxr-head-assign-dialog:modal {
      overscroll-behavior: contain;
      max-width: 520px;
      width: calc(100% - 32px);
      max-height: 90vh;
      overflow: auto;
      padding: 20px;
      border-radius: 12px;
      border: 1px solid var(--oxr-color-stroke, #334155);
      background: var(--oxr-color-bg-card, #111827);
      color: var(--oxr-color-text, #f8fafc);
      font: 14px/1.5 system-ui, sans-serif;
    }
    dialog.oxr-head-assign-dialog::backdrop {
      overflow: hidden;
      overscroll-behavior: contain;
      background: rgba(0, 0, 0, 0.65);
    }
  `;
  doc.head.appendChild(style);
}

export function askHeadAssignment(
  options: HeadAssignmentDialogOptions,
  doc: Document = document,
): Promise<readonly ToolHeadMappingEntry[] | null> {
  ensureDialogStyles(doc);
  const dialog = doc.createElement('dialog');
  dialog.className = 'oxr-head-assign-dialog';
  dialog.dataset.headAssignmentDialog = 'true';
  dialog.setAttribute('aria-labelledby', 'orcaxr-head-assign-title');

  const heading = doc.createElement('h1');
  heading.id = 'orcaxr-head-assign-title';
  heading.textContent = t('ui.headAssignmentDialog.title', 'Assign File Materials to Printer Heads');
  heading.style.cssText = 'margin:0 0 12px 0;font-size:16px;';

  const rowsBox = doc.createElement('div');
  rowsBox.style.cssText = 'display:flex;flex-direction:column;gap:8px;margin-bottom:12px;';

  const currentMap = new Map<number, number>();
  for (const tool of options.usage.tools) {
    const found = options.initialMap.find((e) => e.logicalSlot === tool);
    currentMap.set(tool, found ? found.physicalHead : tool);
  }

  const noticesBox = doc.createElement('div');
  noticesBox.dataset.headAssignmentNotices = 'true';
  noticesBox.style.cssText = 'display:flex;flex-direction:column;gap:6px;margin-bottom:12px;';

  const form = doc.createElement('form');
  form.method = 'dialog';
  form.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;';

  const cancelBtn = doc.createElement('button');
  cancelBtn.type = 'submit';
  cancelBtn.value = 'cancel';
  cancelBtn.textContent = t('ui.headAssignmentDialog.cancel', 'Cancel');
  cancelBtn.style.cssText =
    'min-height:40px;padding:8px 14px;border-radius:8px;border:1px solid var(--oxr-stroke,#334155);' +
    'background:var(--oxr-surface,#1e293b);color:inherit;cursor:pointer;';

  const applyBtn = doc.createElement('button');
  applyBtn.type = 'submit';
  applyBtn.value = 'apply';
  applyBtn.dataset.headAssignmentApply = 'true';
  applyBtn.textContent = t('ui.headAssignmentDialog.apply', 'Apply Assignment');
  applyBtn.style.cssText =
    'min-height:40px;padding:8px 14px;border-radius:8px;border:1px solid var(--oxr-color-accent,#38bdf8);' +
    'background:var(--oxr-surface-hover,#0f172a);color:inherit;cursor:pointer;';
  form.append(cancelBtn, applyBtn);

  const buildEntries = (): ToolHeadMappingEntry[] =>
    [...currentMap.entries()]
      .sort(([a], [b]) => a - b)
      .map(([logicalSlot, physicalHead]) => ({ logicalSlot, physicalHead }));

  const refreshValidation = (): void => {
    noticesBox.textContent = '';
    const entries = buildEntries();
    const report = options.validate(entries);
    const spool = options.evaluateSpoolman?.(entries);
    for (const b of report.blockers) {
      const p = doc.createElement('p');
      p.style.cssText =
        'margin:0;padding:8px 10px;border-radius:8px;font-size:12px;' +
        'border:1px solid var(--oxr-danger,#ef4444);background:rgba(239,68,68,0.12);';
      p.textContent = b.message;
      noticesBox.appendChild(p);
    }
    for (const w of report.warnings) {
      const p = doc.createElement('p');
      p.style.cssText =
        'margin:0;padding:8px 10px;border-radius:8px;font-size:12px;' +
        'border:1px solid var(--oxr-warn,#f59e0b);background:rgba(245,158,11,0.12);';
      p.textContent = w.message;
      noticesBox.appendChild(p);
    }
    for (const sw of spool?.warnings ?? []) {
      const p = doc.createElement('p');
      p.style.cssText =
        'margin:0;padding:8px 10px;border-radius:8px;font-size:12px;' +
        'border:1px solid var(--oxr-warn,#f59e0b);background:rgba(245,158,11,0.12);';
      p.textContent = sw.message;
      noticesBox.appendChild(p);
    }
    applyBtn.disabled = report.blockers.length > 0;
    applyBtn.style.opacity = applyBtn.disabled ? '0.5' : '1';
  };

  let firstSelect: HTMLSelectElement | null = null;
  for (const tool of options.usage.tools) {
    const row = doc.createElement('label');
    row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:10px;';
    const mat = options.usage.declaredMaterials[tool] || 'Unknown';
    const col = options.usage.declaredColors[tool] || '';
    const left = doc.createElement('span');
    left.textContent = `T${tool} (${mat}${col ? ` ${col}` : ''})`;
    const select = doc.createElement('select');
    select.dataset.headAssignmentTool = String(tool);
    select.style.cssText =
      'min-height:38px;padding:4px 8px;border-radius:6px;background:var(--oxr-surface,#1e293b);' +
      'color:inherit;border:1px solid var(--oxr-stroke,#334155);';
    for (const slot of options.slots) {
      const opt = doc.createElement('option');
      opt.value = String(slot.slotIndex);
      const status = slot.present === false ? 'Empty' : `${slot.material} ${slot.colorHex}`;
      const nozzle = slot.nozzleDiameterMm !== undefined ? ` (${slot.nozzleDiameterMm.toFixed(2)} mm)` : '';
      opt.textContent = `Head ${slot.slotIndex + 1} - ${status}${nozzle}`;
      if (currentMap.get(tool) === slot.slotIndex) opt.selected = true;
      select.appendChild(opt);
    }
    select.addEventListener('change', () => {
      currentMap.set(tool, Number(select.value));
      refreshValidation();
    });
    if (!firstSelect) {
      firstSelect = select;
      select.autofocus = true;
    }
    row.append(left, select);
    rowsBox.appendChild(row);
  }

  refreshValidation();
  dialog.append(heading, rowsBox, noticesBox, form);
  doc.body.appendChild(dialog);

  return new Promise<readonly ToolHeadMappingEntry[] | null>((resolve) => {
    dialog.addEventListener(
      'close',
      () => {
        const result = dialog.returnValue;
        dialog.returnValue = '';
        dialog.remove();
        resolve(result === 'apply' ? buildEntries() : null);
      },
      { once: true },
    );
    dialog.showModal();
  });
}
