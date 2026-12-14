import type { CadWorkerReply, CadWorkerRequest, TransferredBodyBuffers } from './cadEval.worker';

export const MAX_HOST_RECIPES = 4;
export const MAX_RECIPE_BYTES = 64 * 1024;
export const DEFAULT_IDLE_TEARDOWN_MS = 60_000;
export const DEFAULT_EVAL_DEADLINE_MS = 10_000;

export interface CadBodySummary {
  readonly bodyTag: string;
  readonly node: string;
  readonly role: 'model' | 'modifier' | 'negative_volume' | 'support_enforcer' | 'support_blocker';
  readonly filamentRole?: string;
  readonly vertexCount: number;
  readonly triangleCount: number;
  readonly boundsMinMm: readonly [number, number, number];
  readonly boundsMaxMm: readonly [number, number, number];
  readonly sizeMm: readonly [number, number, number];
  readonly volumeMm3: number;
  readonly surfaceAreaMm2: number;
  readonly bedContactAreaMm2: number;
  readonly meshFnv1a64: string;
}

export interface CadInspectionReport {
  readonly boundsMinMm: readonly [number, number, number];
  readonly boundsMaxMm: readonly [number, number, number];
  readonly sizeMm: readonly [number, number, number];
  readonly totalVolumeMm3: number;
  readonly totalTriangles: number;
  readonly totalBedContactAreaMm2: number;
  readonly bodies: readonly CadBodySummary[];
  readonly pairwiseClearances: readonly {
    readonly bodyA: string;
    readonly bodyB: string;
    readonly minGapMm: number;
  }[];
}

export interface CadDraftSummary {
  readonly draftId: string;
  readonly recipeHash: string;
  readonly resolvedParams: Readonly<Record<string, number>>;
  readonly nodeIdTable: readonly string[];
  readonly inspection: CadInspectionReport;
  readonly evalStepsUsed: number;
  readonly sectionSvg?: string | null;
}

export interface HostRecipeRecord {
  readonly draftId: string;
  readonly recipeJson: string;
  readonly paramsJson: string;
  readonly summary: CadDraftSummary;
}

export interface CadWorkerLike {
  onmessage: ((event: MessageEvent<CadWorkerReply>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  postMessage(message: CadWorkerRequest): void;
  terminate(): void;
}

export interface CadWorkerClientOptions {
  readonly workerFactory?: () => CadWorkerLike;
  readonly idleTeardownMs?: number;
  readonly evalDeadlineMs?: number;
}

export class CadEvalError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'CadEvalError';
  }
}

function parseWorkerError(raw: string): CadEvalError {
  if (raw === 'draft_expired' || raw === 'budget_exceeded' || raw === 'cancelled') {
    return new CadEvalError(raw, raw);
  }
  try {
    const parsed = JSON.parse(raw) as {
      code?: string;
      message?: string;
      nodeId?: string;
      witnessMm?: number[];
      hint?: string;
    };
    if (parsed && typeof parsed.code === 'string' && typeof parsed.message === 'string') {
      return new CadEvalError(parsed.code, parsed.message, {
        ...(parsed.nodeId ? { nodeId: parsed.nodeId } : {}),
        ...(parsed.witnessMm ? { witnessMm: parsed.witnessMm } : {}),
        ...(parsed.hint ? { hint: parsed.hint } : {}),
      });
    }
  } catch {
    // Plain text error
  }
  return new CadEvalError('invalid_recipe', raw);
}

/**
 * Host-side orchestrator for the disposable `cadEval.worker.ts` (`core-cad` WASM).
 *
 * - Retains up to 4 lightweight JSON recipes (`<= 64 KiB` each) in host memory so
 *   `60 s` idle worker teardown transparently re-evaluates on demand without
 *   falsely expiring active drafts.
 * - Enforces a hard `10 s` evaluation deadline via `worker.terminate()`.
 * - Purges all recipes and tears down the worker on `clearDrafts()` (open/reset/close).
 */
export class CadWorkerClient {
  private readonly workerFactory: () => CadWorkerLike;
  private readonly idleTeardownMs: number;
  private readonly evalDeadlineMs: number;
  private readonly hostRecipes = new Map<string, HostRecipeRecord>();
  private worker: CadWorkerLike | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private nextRequestId = 1;
  private chain: Promise<unknown> = Promise.resolve();
  private disposed = false;

  constructor(options: CadWorkerClientOptions = {}) {
    this.workerFactory =
      options.workerFactory ?? (() => new Worker(new URL('./cadEval.worker.ts', import.meta.url), { type: 'module' }));
    this.idleTeardownMs = options.idleTeardownMs ?? DEFAULT_IDLE_TEARDOWN_MS;
    this.evalDeadlineMs = options.evalDeadlineMs ?? DEFAULT_EVAL_DEADLINE_MS;
  }

  get activeDraftCount(): number {
    return this.hostRecipes.size;
  }

  getRecipe(draftId: string): HostRecipeRecord | undefined {
    return this.hostRecipes.get(draftId);
  }

  async evalDraft(
    draftId: string,
    recipeJson: string,
    paramsOverride?: Readonly<Record<string, number>> | null,
    sectionZMm?: number | null,
  ): Promise<CadDraftSummary> {
    if (this.disposed) throw new CadEvalError('cancelled', 'CAD worker client is disposed.');
    if (new TextEncoder().encode(recipeJson).byteLength > MAX_RECIPE_BYTES) {
      throw new CadEvalError('budget_exceeded', `Recipe exceeds ${MAX_RECIPE_BYTES} bytes.`);
    }
    const paramsJson = paramsOverride && Object.keys(paramsOverride).length > 0 ? JSON.stringify(paramsOverride) : '{}';
    const summary = await this.enqueue(async () => {
      const reply = await this.sendToWorker({
        kind: 'eval',
        id: this.nextRequestId++,
        draftId,
        recipeJson,
        paramsJson,
        sectionZMm: sectionZMm ?? null,
      });
      if (reply.kind !== 'json') throw new CadEvalError('invalid_recipe', 'Unexpected CAD worker reply.');
      return JSON.parse(reply.text) as CadDraftSummary;
    });

    // Update host LRU recipe table (max 4 entries)
    this.hostRecipes.delete(draftId);
    while (this.hostRecipes.size >= MAX_HOST_RECIPES) {
      const oldestKey = this.hostRecipes.keys().next().value;
      if (oldestKey === undefined) break;
      this.hostRecipes.delete(oldestKey);
    }
    this.hostRecipes.set(draftId, { draftId, recipeJson, paramsJson, summary });
    return summary;
  }

  async inspectDraft(draftId: string, sectionZMm?: number | null): Promise<CadDraftSummary> {
    const record = this.hostRecipes.get(draftId);
    if (!record) {
      throw new CadEvalError('draft_expired', `Draft ${draftId} was evicted or cleared.`);
    }
    if ((sectionZMm === null || sectionZMm === undefined) && !this.worker) {
      return record.summary;
    }
    return this.enqueue(async () => {
      try {
        const reply = await this.sendToWorker({
          kind: 'inspect',
          id: this.nextRequestId++,
          draftId,
          sectionZMm: sectionZMm ?? null,
        });
        if (reply.kind !== 'json') throw new CadEvalError('invalid_recipe', 'Unexpected CAD worker reply.');
        return JSON.parse(reply.text) as CadDraftSummary;
      } catch (error) {
        if (error instanceof CadEvalError && error.code === 'draft_expired') {
          // Transparently re-evaluate from host-held recipe after 60 s idle teardown
          const reeval = await this.sendToWorker({
            kind: 'eval',
            id: this.nextRequestId++,
            draftId,
            recipeJson: record.recipeJson,
            paramsJson: record.paramsJson,
            sectionZMm: sectionZMm ?? null,
          });
          if (reeval.kind !== 'json') throw new CadEvalError('invalid_recipe', 'Unexpected CAD worker reply.');
          return JSON.parse(reeval.text) as CadDraftSummary;
        }
        throw error;
      }
    });
  }

  async extractDraftBodies(
    draftId: string,
  ): Promise<{ readonly record: HostRecipeRecord; readonly bodies: readonly TransferredBodyBuffers[] }> {
    const record = this.hostRecipes.get(draftId);
    if (!record) {
      throw new CadEvalError('draft_expired', `Draft ${draftId} was evicted or cleared.`);
    }
    const bodyCount = record.summary.inspection.bodies.length;
    const bodies = await this.enqueue(async () => {
      const tryExtract = async (): Promise<readonly TransferredBodyBuffers[]> => {
        const reply = await this.sendToWorker({
          kind: 'extract',
          id: this.nextRequestId++,
          draftId,
          bodyCount,
        });
        if (reply.kind !== 'bodies') throw new CadEvalError('invalid_recipe', 'Unexpected CAD worker reply.');
        return reply.bodies;
      };
      try {
        return await tryExtract();
      } catch (error) {
        if (error instanceof CadEvalError && error.code === 'draft_expired') {
          await this.sendToWorker({
            kind: 'eval',
            id: this.nextRequestId++,
            draftId,
            recipeJson: record.recipeJson,
            paramsJson: record.paramsJson,
            sectionZMm: null,
          });
          return await tryExtract();
        }
        throw error;
      }
    });
    return { record, bodies };
  }

  clearDrafts(): void {
    this.hostRecipes.clear();
    this.teardownWorker();
  }

  dispose(): void {
    this.disposed = true;
    this.clearDrafts();
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.chain.then(task, task);
    this.chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private ensureWorker(): CadWorkerLike {
    this.clearIdleTimer();
    if (!this.worker) {
      this.worker = this.workerFactory();
    }
    return this.worker;
  }

  private scheduleIdleTeardown(): void {
    this.clearIdleTimer();
    if (this.idleTeardownMs <= 0) return;
    this.idleTimer = setTimeout(() => {
      this.teardownWorker();
    }, this.idleTeardownMs);
  }

  private clearIdleTimer(): void {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private teardownWorker(): void {
    this.clearIdleTimer();
    if (this.worker) {
      this.worker.onmessage = null;
      this.worker.onerror = null;
      this.worker.terminate();
      this.worker = null;
    }
  }

  private sendToWorker(request: CadWorkerRequest): Promise<CadWorkerReply> {
    const worker = this.ensureWorker();
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        // Hard kill runaway WASM worker on deadline
        this.teardownWorker();
        reject(new CadEvalError('budget_exceeded', `CAD evaluation exceeded ${this.evalDeadlineMs} ms deadline.`));
      }, this.evalDeadlineMs);

      const finish = (cb: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (this.worker === worker) {
          worker.onmessage = null;
          worker.onerror = null;
          this.scheduleIdleTeardown();
        }
        cb();
      };

      worker.onmessage = (event) => {
        const reply = event.data;
        if (!reply || reply.id !== request.id) return;
        finish(() => {
          if (reply.kind === 'error') {
            reject(parseWorkerError(reply.message));
          } else {
            resolve(reply);
          }
        });
      };

      worker.onerror = (event) => {
        finish(() => {
          this.teardownWorker();
          reject(new CadEvalError('cancelled', event.message || 'CAD worker crashed.'));
        });
      };

      worker.postMessage(request);
    });
  }
}
