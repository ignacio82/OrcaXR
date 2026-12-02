/**
 * External multi-plate batch queue ledger (`localStorage`-backed).
 *
 * Strictly stored outside canonical `ProjectState`, `CommandBus`, and
 * `semanticHash`, keyed by `(projectId, plateId, slicedGcodeSha256)`.
 * Transitioning plate queue statuses never alters project revisions,
 * dirty flags, or slice-send guards.
 */
export type PlateQueueStatus = 'queued' | 'printing' | 'completed' | 'failed';

export interface PlateQueueEntry {
  readonly projectId: string;
  readonly plateId: string;
  readonly plateName: string;
  readonly slicedGcodeSha256: string;
  readonly status: PlateQueueStatus;
  readonly lastJobId?: string;
  readonly lastPrinterId?: string;
  readonly updatedAtEpochMs: number;
}

export interface PlateQueueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const STORAGE_KEY = 'orcaxr:plate-queue-ledger:v1';

export class PlateQueueStore {
  private readonly entries = new Map<string, PlateQueueEntry>();

  constructor(
    private readonly storage: PlateQueueStorage | undefined = typeof globalThis.localStorage !== 'undefined'
      ? globalThis.localStorage
      : undefined,
    private readonly clock: () => number = () => Date.now(),
  ) {
    this.load();
  }

  private static keyOf(projectId: string, plateId: string, slicedGcodeSha256: string): string {
    return `${projectId}\u0001${plateId}\u0001${slicedGcodeSha256}`;
  }

  entriesForProject(projectId: string): readonly PlateQueueEntry[] {
    return [...this.entries.values()].filter((e) => e.projectId === projectId);
  }

  statusFor(projectId: string, plateId: string, slicedGcodeSha256: string): PlateQueueEntry | undefined {
    return this.entries.get(PlateQueueStore.keyOf(projectId, plateId, slicedGcodeSha256));
  }

  enqueue(projectId: string, plateId: string, plateName: string, slicedGcodeSha256: string): PlateQueueEntry {
    const entry: PlateQueueEntry = Object.freeze({
      projectId,
      plateId,
      plateName,
      slicedGcodeSha256,
      status: 'queued',
      updatedAtEpochMs: this.clock(),
    });
    this.entries.set(PlateQueueStore.keyOf(projectId, plateId, slicedGcodeSha256), entry);
    this.persist();
    return entry;
  }

  markPrinting(
    projectId: string,
    plateId: string,
    plateName: string,
    slicedGcodeSha256: string,
    jobId?: string,
    printerId?: string,
  ): PlateQueueEntry {
    const entry: PlateQueueEntry = Object.freeze({
      projectId,
      plateId,
      plateName,
      slicedGcodeSha256,
      status: 'printing',
      ...(jobId ? { lastJobId: jobId } : {}),
      ...(printerId ? { lastPrinterId: printerId } : {}),
      updatedAtEpochMs: this.clock(),
    });
    this.entries.set(PlateQueueStore.keyOf(projectId, plateId, slicedGcodeSha256), entry);
    this.persist();
    return entry;
  }

  onPrinterJobState(
    printerId: string | undefined,
    filename: string | undefined,
    state: 'complete' | 'cancelled' | 'error' | string,
  ): PlateQueueEntry | undefined {
    const terminal: PlateQueueStatus | undefined =
      state === 'complete' ? 'completed' : state === 'cancelled' || state === 'error' ? 'failed' : undefined;
    if (!terminal) return undefined;

    let transitionedProject: string | undefined;
    for (const [key, entry] of this.entries.entries()) {
      if (entry.status !== 'printing') continue;
      const printerOk = !printerId || !entry.lastPrinterId || entry.lastPrinterId === printerId;
      const fileOk = !filename || !entry.lastJobId || entry.lastJobId === filename;
      if (printerOk && fileOk) {
        this.entries.set(key, Object.freeze({ ...entry, status: terminal, updatedAtEpochMs: this.clock() }));
        transitionedProject = entry.projectId;
      }
    }
    if (!transitionedProject) return undefined;
    this.persist();
    return [...this.entries.values()].find((e) => e.projectId === transitionedProject && e.status === 'queued');
  }

  remove(projectId: string, plateId: string, slicedGcodeSha256: string): boolean {
    const ok = this.entries.delete(PlateQueueStore.keyOf(projectId, plateId, slicedGcodeSha256));
    if (ok) this.persist();
    return ok;
  }

  private load(): void {
    this.entries.clear();
    if (!this.storage) return;
    try {
      const raw = this.storage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return;
      for (const item of parsed) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        if (
          typeof rec.projectId !== 'string' ||
          typeof rec.plateId !== 'string' ||
          typeof rec.slicedGcodeSha256 !== 'string'
        ) {
          continue;
        }
        const status =
          rec.status === 'queued' || rec.status === 'printing' || rec.status === 'completed' || rec.status === 'failed'
            ? rec.status
            : 'queued';
        const entry: PlateQueueEntry = Object.freeze({
          projectId: rec.projectId,
          plateId: rec.plateId,
          plateName: typeof rec.plateName === 'string' ? rec.plateName : rec.plateId,
          slicedGcodeSha256: rec.slicedGcodeSha256,
          status,
          ...(typeof rec.lastJobId === 'string' && rec.lastJobId ? { lastJobId: rec.lastJobId } : {}),
          ...(typeof rec.lastPrinterId === 'string' && rec.lastPrinterId ? { lastPrinterId: rec.lastPrinterId } : {}),
          updatedAtEpochMs: typeof rec.updatedAtEpochMs === 'number' ? rec.updatedAtEpochMs : 0,
        });
        this.entries.set(PlateQueueStore.keyOf(entry.projectId, entry.plateId, entry.slicedGcodeSha256), entry);
      }
    } catch {
      // Corrupt external ledger never breaks project load.
    }
  }

  private persist(): void {
    if (!this.storage) return;
    try {
      this.storage.setItem(STORAGE_KEY, JSON.stringify([...this.entries.values()]));
    } catch {
      // Storage quota errors remain non-fatal.
    }
  }
}
