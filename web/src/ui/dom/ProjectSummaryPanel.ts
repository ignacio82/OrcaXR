/**
 * ProjectSummaryPanel — what the Project page says about the project itself.
 *
 * Upstream's Project tab leads with the project rather than with the plates in
 * it: what is on the bed, whether there is unsaved work, and what was open
 * before. This is that card. It reads canonical state and the recent-projects
 * store and renders nothing it was not given — a recent entry with no
 * thumbnail gets no thumbnail, not a placeholder pretending to be one.
 *
 * It invokes nothing itself: opening and saving are registry actions, handed in
 * as callbacks by the composition root, so the Project page cannot become a
 * second file-handling path.
 */
import type { RecentProjectEntry } from '../../project/persistence/recentProjects';
import { t } from '../../l10n/t';

export interface AuxiliarySummaryRow {
  readonly kind: 'folder' | 'file';
  readonly path: string;
  readonly name: string;
  readonly mediaType?: string;
  readonly byteLength: number;
}

export interface ProjectSummarySnapshot {
  /** Instances on the active plate. */
  readonly modelCount: number;
  readonly plateCount: number;
  /** Canonical unsaved-change flag, not a guess from the edit count. */
  readonly dirty: boolean;
  readonly recent: readonly RecentProjectEntry[];
  readonly auxiliaries?: readonly AuxiliarySummaryRow[];
}

export interface DropboxTransferSummary {
  readonly filename: string;
  readonly bytes: number;
  readonly expiresAt: number;
  readonly transferCode: string;
}

export interface ProjectSummaryPort {
  read(): ProjectSummarySnapshot;
  subscribe(listener: () => void): () => void;
  /** Registry-routed. */
  openProject(): void;
  /** Registry-routed. */
  saveProject(): void;
  /** Optional 1-click continuity handoff via paired OrcaXR server (/api/dropbox). */
  sendToDropbox?(): Promise<DropboxTransferSummary>;
  receiveLatestFromDropbox?(): Promise<string>;
  receiveDropboxWithCode?(code: string): Promise<string>;
  /** Registry-routed. */
  importAuxiliary?(): void;
  /** Registry-routed. */
  createAuxiliaryFolder?(): void;
  /** Registry-routed. */
  openAuxiliary?(path: string): void;
  /** Registry-routed. */
  renameAuxiliary?(path: string): void;
  /** Registry-routed. */
  deleteAuxiliary?(path: string): void;
}

const MAX_RECENT_ROWS = 6;

export class ProjectSummaryPanel {
  private root?: HTMLElement;
  private facts?: HTMLElement;
  private dropboxStatus?: HTMLElement;
  private dropboxCopyBtn?: HTMLButtonElement;
  private lastTransferCode?: string;
  private dropboxBusy = false;
  private auxiliariesList?: HTMLElement;
  private recentList?: HTMLElement;
  private unsubscribe?: () => void;

  constructor(
    private readonly container: HTMLElement,
    private readonly port: ProjectSummaryPort,
  ) {}

  mount(): void {
    if (this.root) return;
    const doc = this.container.ownerDocument;

    const root = doc.createElement('div');
    root.dataset.projectSummaryPanel = 'true';
    root.style.cssText = 'display:flex;flex-direction:column;gap:12px;';

    const heading = doc.createElement('h2');
    heading.textContent = t('ui.projectSummaryPanel.project', 'Project');
    heading.style.cssText = 'margin:0;font-size:14px;font-weight:700;';
    root.appendChild(heading);

    const facts = doc.createElement('dl');
    facts.dataset.projectSummaryFacts = 'true';
    facts.style.cssText =
      'display:grid;grid-template-columns:auto 1fr;gap:4px 12px;margin:0;font-size:12.5px;align-items:baseline;';
    root.appendChild(facts);

    const actions = doc.createElement('div');
    actions.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;';
    const open = doc.createElement('button');
    open.type = 'button';
    open.className = 'action-btn';
    open.dataset.projectSummaryOpen = 'true';
    open.style.cssText = 'width:auto;';
    open.textContent = t('ui.projectSummaryPanel.openProject', 'Open project…');
    open.addEventListener('click', () => this.port.openProject());
    const save = doc.createElement('button');
    save.type = 'button';
    save.className = 'action-btn';
    save.dataset.projectSummarySave = 'true';
    save.style.cssText = 'width:auto;';
    save.textContent = t('ui.projectSummaryPanel.saveProject', 'Save project');
    save.addEventListener('click', () => this.port.saveProject());
    actions.append(open, save);
    root.appendChild(actions);

    if (this.port.sendToDropbox || this.port.receiveLatestFromDropbox || this.port.receiveDropboxWithCode) {
      const continuityHeading = doc.createElement('h3');
      continuityHeading.className = 'insp-kicker';
      continuityHeading.textContent = t('ui.projectSummaryPanel.deviceContinuity', 'Device continuity');
      continuityHeading.style.cssText = 'margin:6px 0 0;';
      root.appendChild(continuityHeading);

      const continuityToolbar = doc.createElement('div');
      continuityToolbar.dataset.projectSummaryDropbox = 'true';
      continuityToolbar.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;';

      const dropboxStatus = doc.createElement('div');
      dropboxStatus.dataset.projectSummaryDropboxStatus = 'true';
      dropboxStatus.style.cssText = 'font-size:11.5px;color:var(--oxr-text-muted);display:none;';

      const copyBtn = doc.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'action-btn';
      copyBtn.dataset.projectSummaryDropboxCopy = 'true';
      copyBtn.style.cssText = 'width:auto;display:none;';
      copyBtn.textContent = t('ui.projectSummaryPanel.copyTransferCode', 'Copy transfer code');
      copyBtn.addEventListener('click', () => {
        const code = this.lastTransferCode;
        if (!code) return;
        const nav = doc.defaultView?.navigator;
        if (nav?.clipboard?.writeText) {
          void nav.clipboard.writeText(code).then(
            () => {
              dropboxStatus.textContent = t(
                'ui.projectSummaryPanel.transferCodeCopied',
                'Transfer code copied to clipboard.',
              );
              dropboxStatus.style.display = 'block';
            },
            () => {
              doc.defaultView?.prompt(
                t('ui.projectSummaryPanel.copyTransferCodePrompt', 'Copy this transfer code:'),
                code,
              );
            },
          );
        } else {
          doc.defaultView?.prompt(
            t('ui.projectSummaryPanel.copyTransferCodePrompt', 'Copy this transfer code:'),
            code,
          );
        }
      });

      const showDropboxStatus = (message: string, isError = false) => {
        dropboxStatus.textContent = message;
        dropboxStatus.style.color = isError ? 'var(--oxr-danger, #ef4444)' : 'var(--oxr-text-muted)';
        dropboxStatus.style.display = 'block';
      };

      if (this.port.sendToDropbox) {
        const sendBtn = doc.createElement('button');
        sendBtn.type = 'button';
        sendBtn.className = 'action-btn';
        sendBtn.dataset.projectSummaryDropboxSend = 'true';
        sendBtn.style.cssText = 'width:auto;';
        sendBtn.textContent = t('ui.projectSummaryPanel.sendToDevice', 'Send to device');
        sendBtn.addEventListener('click', () => {
          if (this.dropboxBusy || !this.port.sendToDropbox) return;
          this.dropboxBusy = true;
          sendBtn.disabled = true;
          copyBtn.style.display = 'none';
          showDropboxStatus(t('ui.projectSummaryPanel.sendingToServer', 'Uploading project to server…'));
          void this.port
            .sendToDropbox()
            .then((result) => {
              this.lastTransferCode = result.transferCode;
              const ttlSec = Math.max(1, Math.round((result.expiresAt - Date.now()) / 1000));
              copyBtn.style.display = 'inline-flex';
              showDropboxStatus(
                t(
                  'ui.projectSummaryPanel.sentToServer',
                  'Ready on server: {filename} ({seconds}s). Tap Receive on your device or copy the code.',
                  { filename: result.filename, seconds: String(ttlSec) },
                ),
              );
            })
            .catch((error) => {
              showDropboxStatus((error as Error).message, true);
            })
            .finally(() => {
              this.dropboxBusy = false;
              sendBtn.disabled = false;
            });
        });
        continuityToolbar.appendChild(sendBtn);
      }

      if (this.port.receiveLatestFromDropbox) {
        const receiveBtn = doc.createElement('button');
        receiveBtn.type = 'button';
        receiveBtn.className = 'action-btn';
        receiveBtn.dataset.projectSummaryDropboxReceive = 'true';
        receiveBtn.style.cssText = 'width:auto;';
        receiveBtn.textContent = t('ui.projectSummaryPanel.receiveFromServer', 'Receive from server');
        receiveBtn.addEventListener('click', () => {
          if (this.dropboxBusy || !this.port.receiveLatestFromDropbox) return;
          this.dropboxBusy = true;
          receiveBtn.disabled = true;
          showDropboxStatus(t('ui.projectSummaryPanel.receivingFromServer', 'Checking server dropbox…'));
          void this.port
            .receiveLatestFromDropbox()
            .then((filename) => {
              showDropboxStatus(
                t('ui.projectSummaryPanel.receivedFromServer', 'Received {filename} from server.', { filename }),
              );
            })
            .catch((error) => {
              showDropboxStatus((error as Error).message, true);
            })
            .finally(() => {
              this.dropboxBusy = false;
              receiveBtn.disabled = false;
            });
        });
        continuityToolbar.appendChild(receiveBtn);
      }

      if (this.port.receiveDropboxWithCode) {
        const claimBtn = doc.createElement('button');
        claimBtn.type = 'button';
        claimBtn.className = 'action-btn';
        claimBtn.dataset.projectSummaryDropboxClaim = 'true';
        claimBtn.style.cssText = 'width:auto;';
        claimBtn.textContent = t('ui.projectSummaryPanel.claimCode', 'Claim code…');
        claimBtn.addEventListener('click', () => {
          if (this.dropboxBusy || !this.port.receiveDropboxWithCode) return;
          const entered = doc.defaultView?.prompt(
            t('ui.projectSummaryPanel.claimCodePrompt', 'Paste the transfer code from your other device:'),
            '',
          );
          if (!entered || !entered.trim()) return;
          this.dropboxBusy = true;
          claimBtn.disabled = true;
          showDropboxStatus(t('ui.projectSummaryPanel.receivingFromServer', 'Checking server dropbox…'));
          void this.port
            .receiveDropboxWithCode(entered.trim())
            .then((filename) => {
              showDropboxStatus(
                t('ui.projectSummaryPanel.receivedFromServer', 'Received {filename} from server.', { filename }),
              );
            })
            .catch((error) => {
              showDropboxStatus((error as Error).message, true);
            })
            .finally(() => {
              this.dropboxBusy = false;
              claimBtn.disabled = false;
            });
        });
        continuityToolbar.appendChild(claimBtn);
      }

      continuityToolbar.appendChild(copyBtn);
      root.append(continuityToolbar, dropboxStatus);
      this.dropboxStatus = dropboxStatus;
      this.dropboxCopyBtn = copyBtn;
    }

    const auxHeading = doc.createElement('h3');
    auxHeading.className = 'insp-kicker';
    auxHeading.textContent = t('ui.projectSummaryPanel.auxiliaries', 'Auxiliaries');
    auxHeading.style.cssText = 'margin:6px 0 0;';
    root.appendChild(auxHeading);

    if (this.port.importAuxiliary || this.port.createAuxiliaryFolder) {
      const auxToolbar = doc.createElement('div');
      auxToolbar.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;';
      if (this.port.importAuxiliary) {
        const importBtn = doc.createElement('button');
        importBtn.type = 'button';
        importBtn.className = 'action-btn';
        importBtn.dataset.projectSummaryAuxImport = 'true';
        importBtn.style.cssText = 'width:auto;';
        importBtn.textContent = t('ui.projectSummaryPanel.importAuxiliaryFile', 'Import file…');
        importBtn.addEventListener('click', () => this.port.importAuxiliary?.());
        auxToolbar.appendChild(importBtn);
      }
      if (this.port.createAuxiliaryFolder) {
        const folderBtn = doc.createElement('button');
        folderBtn.type = 'button';
        folderBtn.className = 'action-btn';
        folderBtn.dataset.projectSummaryAuxFolder = 'true';
        folderBtn.style.cssText = 'width:auto;';
        folderBtn.textContent = t('ui.projectSummaryPanel.newAuxiliaryFolder', 'New folder…');
        folderBtn.addEventListener('click', () => this.port.createAuxiliaryFolder?.());
        auxToolbar.appendChild(folderBtn);
      }
      root.appendChild(auxToolbar);
    }

    const auxiliariesList = doc.createElement('ul');
    auxiliariesList.dataset.projectSummaryAuxiliaries = 'true';
    auxiliariesList.style.cssText = 'display:flex;flex-direction:column;gap:6px;margin:0;padding:0;list-style:none;';
    root.appendChild(auxiliariesList);

    const recentHeading = doc.createElement('h3');
    recentHeading.className = 'insp-kicker';
    recentHeading.textContent = t('ui.projectSummaryPanel.recentProjects', 'Recent projects');
    recentHeading.style.cssText = 'margin:6px 0 0;';
    root.appendChild(recentHeading);

    const recentList = doc.createElement('ul');
    recentList.dataset.projectSummaryRecent = 'true';
    recentList.style.cssText = 'display:flex;flex-direction:column;gap:6px;margin:0;padding:0;list-style:none;';
    root.appendChild(recentList);

    this.container.replaceChildren(root);
    this.root = root;
    this.facts = facts;
    this.auxiliariesList = auxiliariesList;
    this.recentList = recentList;

    this.unsubscribe = this.port.subscribe(() => this.refresh());
    this.refresh();
  }

  dispose(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.dropboxStatus = undefined;
    this.dropboxCopyBtn = undefined;
    this.root?.remove();
    this.root = undefined;
  }

  private refresh(): void {
    if (!this.facts || !this.recentList) return;
    const snapshot = this.port.read();
    const doc = this.facts.ownerDocument;

    const rows: readonly (readonly [string, string])[] = [
      [t('ui.projectSummaryPanel.onThisPlate', 'On this plate'), String(snapshot.modelCount)],
      [t('ui.projectSummaryPanel.plates', 'Plates'), String(snapshot.plateCount)],
      [
        t('ui.projectSummaryPanel.unsavedChanges', 'Unsaved changes'),
        snapshot.dirty ? t('ui.projectSummaryPanel.yes', 'Yes') : t('ui.projectSummaryPanel.no', 'No'),
      ],
    ];
    this.facts.replaceChildren();
    for (const [term, value] of rows) {
      const dt = doc.createElement('dt');
      dt.textContent = term;
      dt.style.cssText = 'color:var(--oxr-text-muted);';
      const dd = doc.createElement('dd');
      dd.textContent = value;
      dd.style.cssText = 'margin:0;font-weight:600;';
      this.facts.append(dt, dd);
    }

    if (this.auxiliariesList) {
      this.auxiliariesList.replaceChildren();
      const entries = snapshot.auxiliaries ?? [];
      if (entries.length === 0) {
        const emptyAux = doc.createElement('li');
        emptyAux.textContent = t(
          'ui.projectSummaryPanel.noAuxiliaryAttachmentsYet',
          'No auxiliary attachments yet.',
        );
        emptyAux.style.cssText = 'color:var(--oxr-text-muted);font-size:12px;';
        this.auxiliariesList.appendChild(emptyAux);
      } else {
        for (const entry of entries) {
          const row = doc.createElement('li');
          row.dataset.auxiliaryPath = entry.path;
          row.dataset.auxiliaryKind = entry.kind;
          row.style.cssText =
            'display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px;' +
            'border:1px solid var(--oxr-stroke);border-radius:var(--radius-md);background:var(--oxr-bg-sunken);';
          const info = doc.createElement('div');
          info.style.cssText = 'display:flex;flex-direction:column;min-width:0;flex:1;';
          const title = doc.createElement('span');
          title.textContent = entry.kind === 'folder' ? `${entry.path}/` : entry.path;
          title.style.cssText =
            'font-size:12px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
          const meta = doc.createElement('span');
          meta.textContent =
            entry.kind === 'folder'
              ? t('ui.projectSummaryPanel.auxiliaryFolder', 'Folder')
              : `${entry.byteLength} B${entry.mediaType ? ` · ${entry.mediaType}` : ''}`;
          meta.style.cssText = 'font-size:11px;color:var(--oxr-text-muted);';
          info.append(title, meta);

          const btns = doc.createElement('div');
          btns.style.cssText = 'display:flex;gap:4px;flex-shrink:0;';
          if (entry.kind === 'file' && this.port.openAuxiliary) {
            const openBtn = doc.createElement('button');
            openBtn.type = 'button';
            openBtn.className = 'action-btn';
            openBtn.dataset.auxiliaryAction = 'open';
            openBtn.style.cssText = 'width:auto;padding:2px 6px;font-size:11px;';
            openBtn.textContent = t('ui.projectSummaryPanel.open', 'Open');
            openBtn.addEventListener('click', () => this.port.openAuxiliary?.(entry.path));
            btns.appendChild(openBtn);
          }
          if (this.port.renameAuxiliary) {
            const renameBtn = doc.createElement('button');
            renameBtn.type = 'button';
            renameBtn.className = 'action-btn';
            renameBtn.dataset.auxiliaryAction = 'rename';
            renameBtn.style.cssText = 'width:auto;padding:2px 6px;font-size:11px;';
            renameBtn.textContent = t('ui.projectSummaryPanel.rename', 'Rename');
            renameBtn.addEventListener('click', () => this.port.renameAuxiliary?.(entry.path));
            btns.appendChild(renameBtn);
          }
          if (this.port.deleteAuxiliary) {
            const deleteBtn = doc.createElement('button');
            deleteBtn.type = 'button';
            deleteBtn.className = 'action-btn';
            deleteBtn.dataset.auxiliaryAction = 'delete';
            deleteBtn.style.cssText = 'width:auto;padding:2px 6px;font-size:11px;';
            deleteBtn.textContent = t('ui.projectSummaryPanel.delete', 'Delete');
            deleteBtn.addEventListener('click', () => this.port.deleteAuxiliary?.(entry.path));
            btns.appendChild(deleteBtn);
          }
          row.append(info, btns);
          this.auxiliariesList.appendChild(row);
        }
      }
    }

    this.recentList.replaceChildren();
    const recent = snapshot.recent.slice(0, MAX_RECENT_ROWS);
    if (recent.length === 0) {
      const empty = doc.createElement('li');
      empty.textContent = t('ui.projectSummaryPanel.nothingOpenedOnThisDevice', 'Nothing opened on this device yet.');
      empty.style.cssText = 'color:var(--oxr-text-muted);font-size:12px;';
      this.recentList.appendChild(empty);
      return;
    }
    for (const entry of recent) {
      const item = doc.createElement('li');
      item.dataset.recentProjectId = entry.id;
      item.style.cssText =
        'display:flex;align-items:center;gap:9px;padding:6px;border:1px solid var(--oxr-stroke);' +
        'border-radius:var(--radius-md);background:var(--oxr-bg-sunken);';
      if (entry.thumbnailDataUrl) {
        const thumb = doc.createElement('img');
        thumb.src = entry.thumbnailDataUrl;
        thumb.alt = '';
        thumb.style.cssText =
          'width:34px;height:34px;flex:0 0 34px;object-fit:cover;border-radius:var(--radius-sm);' +
          'border:1px solid var(--oxr-stroke);';
        item.appendChild(thumb);
      }
      const text = doc.createElement('div');
      text.style.cssText = 'display:flex;flex-direction:column;min-width:0;';
      const name = doc.createElement('span');
      name.textContent = entry.name;
      name.style.cssText =
        'font-size:12.5px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
      const meta = doc.createElement('span');
      meta.textContent = describeEntry(entry);
      meta.style.cssText = 'font-size:11px;color:var(--oxr-text-muted);';
      text.append(name, meta);
      item.appendChild(text);
      this.recentList.appendChild(item);
    }
  }
}

/**
 * The facts an entry actually carries, and only those: counts are optional in
 * the store, so an entry that never recorded them says nothing about them
 * rather than reporting zero.
 */
function describeEntry(entry: RecentProjectEntry): string {
  const parts: string[] = [];
  const opened = new Date(entry.openedAt);
  if (!Number.isNaN(opened.getTime())) parts.push(opened.toLocaleString());
  // One message per count, with the plural rule inside it: a `count === 1`
  // branch here would be wrong in every language whose plurals are not English's.
  if (entry.modelCount !== undefined) {
    parts.push(
      t('ui.projectSummaryPanel.modelCount', '{count, plural, one {# model} other {# models}}', {
        count: entry.modelCount,
      }),
    );
  }
  if (entry.plateCount !== undefined) {
    parts.push(
      t('ui.projectSummaryPanel.plateCount', '{count, plural, one {# plate} other {# plates}}', {
        count: entry.plateCount,
      }),
    );
  }
  return parts.join(' · ');
}
