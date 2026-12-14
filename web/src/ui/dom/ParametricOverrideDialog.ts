/**
 * Accessible DOM modal dialog presented when a WebMCP tool invokes
 * `conflict_policy: "request_override"` on a parametric object with
 * protected facet paint or manual mesh edits.
 *
 * Shows the exact edits that would be discarded and offers three explicit
 * human choices: "Overwrite", "Fork as New Object", and "Cancel".
 */

import { t } from '../../l10n/t';

export type ParametricOverrideDecision = 'overwrite' | 'fork_new_object' | 'cancel';

export interface ParametricOverrideConflictView {
  readonly confirmationId: string;
  readonly objectId: string;
  readonly objectName: string;
  readonly paintedChannels: readonly string[];
  readonly paintedTriangleCount: number;
  readonly modifiedBodyTags: readonly string[];
  readonly addedNonParametricVolumes: readonly string[];
}

export function askParametricOverrideDecision(
  pending: ParametricOverrideConflictView,
  signal?: AbortSignal,
): Promise<ParametricOverrideDecision> {
  if (signal?.aborted) return Promise.resolve('cancel');
  return new Promise((resolve) => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const overlay = document.createElement('div');
    overlay.dataset.parametricOverrideDialog = 'true';
    overlay.style.cssText =
      'position:fixed;inset:0;z-index:11200;background:#000b;display:flex;align-items:center;justify-content:center;padding:20px;';

    const dialog = document.createElement('section');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'parametric-override-title');
    dialog.setAttribute('aria-describedby', 'parametric-override-detail');
    dialog.style.cssText =
      'max-width:540px;width:100%;background:var(--oxr-color-bg-card);color:var(--oxr-color-text);border:1px solid var(--oxr-color-stroke);border-radius:12px;padding:20px;font:14px/1.5 system-ui,sans-serif;';

    const title = document.createElement('h2');
    title.id = 'parametric-override-title';
    title.textContent = t('dialog.parametricOverride.title', 'Confirm Parametric Overwrite');
    title.style.cssText = 'margin:0 0 8px 0;font-size:18px;';

    const detail = document.createElement('p');
    detail.id = 'parametric-override-detail';
    detail.textContent = t(
      'dialog.parametricOverride.detail',
      'Updating "{name}" in place will discard manual edits on the baked mesh:',
      { name: pending.objectName },
    );
    detail.style.cssText = 'margin:0 0 10px 0;';

    const list = document.createElement('ul');
    list.style.cssText = 'margin:0 0 12px 18px;padding:0;';
    if (pending.paintedChannels.length > 0) {
      const li = document.createElement('li');
      li.textContent = t('dialog.parametricOverride.paintedChannels', 'Painted channels: {channels} ({count} facets)', {
        channels: pending.paintedChannels.join(', '),
        count: pending.paintedTriangleCount,
      });
      list.append(li);
    }
    if (pending.modifiedBodyTags.length > 0) {
      const li = document.createElement('li');
      li.textContent = t('dialog.parametricOverride.modifiedBodies', 'Modified bodies: {bodies}', {
        bodies: pending.modifiedBodyTags.join(', '),
      });
      list.append(li);
    }
    if (pending.addedNonParametricVolumes.length > 0) {
      const li = document.createElement('li');
      li.textContent = t('dialog.parametricOverride.addedParts', 'Added child parts: {parts}', {
        parts: pending.addedNonParametricVolumes.join(', '),
      });
      list.append(li);
    }

    const note = document.createElement('p');
    note.textContent = t(
      'dialog.parametricOverride.forkHint',
      'Choose "Fork as New Object" to keep your painted mesh untouched and add the updated model beside it.',
    );
    note.style.cssText = 'margin:0 0 16px 0;opacity:0.85;font-size:13px;';

    const actions = document.createElement('div');
    actions.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end;';

    let settled = false;
    const finish = (decision: ParametricOverrideDecision) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      document.removeEventListener('keydown', onKeyDown, true);
      overlay.remove();
      previousFocus?.focus();
      resolve(decision);
    };
    const onAbort = () => finish('cancel');

    const choices: readonly { id: ParametricOverrideDecision; label: string; style: string }[] = [
      {
        id: 'cancel',
        label: t('dialog.parametricOverride.cancel', 'Cancel'),
        style: 'min-height:44px;padding:10px 14px;',
      },
      {
        id: 'fork_new_object',
        label: t('dialog.parametricOverride.fork', 'Fork as New Object'),
        style: 'min-height:44px;padding:10px 14px;',
      },
      {
        id: 'overwrite',
        label: t('dialog.parametricOverride.overwrite', 'Overwrite'),
        style:
          'min-height:44px;padding:10px 14px;background:var(--oxr-color-danger,#c62828);color:#fff;border:none;border-radius:6px;',
      },
    ];

    const buttons = choices.map((choice) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.parametricOverrideChoice = choice.id;
      button.textContent = choice.label;
      button.style.cssText = choice.style;
      button.onclick = () => finish(choice.id);
      actions.append(button);
      return button;
    });

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        finish('cancel');
      } else if (event.key === 'Tab') {
        event.preventDefault();
        const idx = buttons.findIndex((btn) => btn === document.activeElement);
        const next =
          idx < 0
            ? event.shiftKey
              ? buttons.length - 1
              : 0
            : (idx + (event.shiftKey ? buttons.length - 1 : 1)) % buttons.length;
        buttons[next]?.focus();
      }
    };

    dialog.append(title, detail);
    if (list.childElementCount > 0) dialog.append(list);
    dialog.append(note, actions);
    overlay.append(dialog);
    document.body.append(overlay);
    document.addEventListener('keydown', onKeyDown, true);
    signal?.addEventListener('abort', onAbort, { once: true });
    buttons[0]?.focus();
  });
}
