import type {
  ProjectBatchWire,
  ProjectGenerationWire,
  ProjectIntentWire,
  ProjectSessionGuardWire,
} from '../../../contracts/generated/project-intents';
import type { AsyncSessionGuard } from './AsyncEditorSession';
import { AsyncSessionError } from './AsyncEditorSession';
import { LocalProjectSessionTransport, type TransportAcknowledgement } from './LocalProjectSessionTransport';
import {
  ProjectSessionClientError,
  type ProjectSessionCompletion,
  type ProjectSessionOperation,
  sessionText,
} from './ProjectSessionClient';
import {
  ProjectSessionSupervisor,
  SessionWorkerFailure,
  type SessionCheckpoint,
  type SessionOpenLimits,
  type SessionWorkerPort,
} from './ProjectSessionWorker';
import type { ProjectStagingLimits, ProjectStagingUsage, StagedProjectWork } from './StagedProjectCommands';

export const PROJECT_CORE_PREFERENCE = 'orcaxr.projectCore';

export type ProjectCoreChoice = 'rust' | 'typescript';
export type ProjectCoreAuthority = 'rust-wasm' | 'typescript-fallback' | 'typescript-forced';

export interface ProjectCoreStatus {
  readonly authority: ProjectCoreAuthority;
  readonly fallbackReason?: string;
}

export const DEFAULT_BROWSER_SESSION_LIMITS: SessionOpenLimits = Object.freeze({
  documentNodes: 1_000_000,
  documentTextUnits: 2_000_000,
  numberBytes: 1024,
  depth: 128,
  assetBytes: 256 * 1024 * 1024,
  totalAssetBytes: 512 * 1024 * 1024,
  historyEntries: 100,
  historyBytes: 64 * 1024 * 1024,
});

/** Explicit `?project-core=typescript` or stored preference selects TS; anything else defaults to Rust WASM. */
export function projectCoreChoice(search: string, stored: string | null): ProjectCoreChoice {
  const asked = new URLSearchParams(search).get('project-core') ?? stored;
  return asked === 'typescript' ? 'typescript' : 'rust';
}

export interface ProjectBridgeHost {
  readonly captureCheckpoint: () => SessionCheckpoint;
  readonly isLocalGuardCurrent: (guard: AsyncSessionGuard) => boolean;
}

/**
 * Routes canonical mutations through either an off-thread Rust WASM
 * `ProjectSessionSupervisor` or the in-process TypeScript `EditorSession`
 * while preserving `LocalProjectSessionTransport` method signatures.
 */
export class ProjectSessionBridge {
  private readonly statusListeners = new Set<(status: ProjectCoreStatus) => void>();
  private statusValue: ProjectCoreStatus = Object.freeze({ authority: 'typescript-forced' });
  private supervisor?: ProjectSessionSupervisor;
  private host?: ProjectBridgeHost;
  private rustGuard?: ProjectSessionGuardWire;
  private workerDirty = false;
  private applyingMirror = false;
  private rustHistoryDepth = 0;
  private rustRedoDepth = 0;
  private disposed = false;
  private chain: Promise<unknown> = Promise.resolve();
  private fallbackCallback?: (reason: string) => void;
  private adoptGeneration = 0;

  constructor(private readonly local: LocalProjectSessionTransport) {}

  get status(): ProjectCoreStatus {
    return this.statusValue;
  }

  subscribeStatus(listener: (status: ProjectCoreStatus) => void): () => void {
    this.statusListeners.add(listener);
    listener(this.statusValue);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  setForcedTypescript(): void {
    this.adoptGeneration += 1;
    this.teardownWorker();
    this.setStatus({ authority: 'typescript-forced' });
  }

  markFallback(reason: string): void {
    this.adoptGeneration += 1;
    this.teardownWorker();
    this.setStatus({ authority: 'typescript-fallback', fallbackReason: reason });
  }

  notifyExternalMutation(): void {
    if (this.applyingMirror || this.disposed) return;
    if (this.supervisor) {
      this.workerDirty = true;
      this.rustHistoryDepth = 0;
      this.rustRedoDepth = 0;
    }
  }

  /** Attach and start the Rust WASM worker from the live canonical state. */
  async adoptWorker(
    supervisor: ProjectSessionSupervisor,
    host: ProjectBridgeHost,
    onFallback?: (reason: string) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const attempt = ++this.adoptGeneration;
    return this.enqueue(async () => {
      if (this.disposed || this.adoptGeneration !== attempt || signal?.aborted) {
        supervisor.dispose();
        throw new AsyncSessionError(this.disposed ? 'disposed' : 'cancelled');
      }
      this.teardownWorker();
      this.fallbackCallback = onFallback;
      const checkpoint = host.captureCheckpoint();
      try {
        await supervisor.start(checkpoint, { takeOwnership: true });
        if (this.disposed || this.adoptGeneration !== attempt || signal?.aborted) {
          throw new AsyncSessionError(this.disposed ? 'disposed' : 'cancelled');
        }
        const receipt = await this.submitSupervisor(supervisor, { query: {} }, signal);
        const rustGuard = receipt.acknowledged.guard;
        if (
          sessionText(rustGuard.semanticHash) !== checkpoint.semanticHash ||
          sessionText(rustGuard.assetFingerprint) !== checkpoint.assetFingerprint
        ) {
          throw new Error('The shared project core state did not match the workspace snapshot.');
        }
        if (this.disposed || this.adoptGeneration !== attempt || signal?.aborted) {
          throw new AsyncSessionError(this.disposed ? 'disposed' : 'cancelled');
        }
        this.supervisor = supervisor;
        this.host = host;
        this.rustGuard = rustGuard;
        this.workerDirty = false;
        this.rustHistoryDepth = 0;
        this.rustRedoDepth = 0;
        this.setStatus({ authority: 'rust-wasm' });
      } catch (error) {
        supervisor.dispose();
        if (!this.disposed && this.adoptGeneration === attempt) {
          const reason = errorMessage(error, 'The shared project core failed to start.');
          this.teardownWorker();
          this.setStatus({ authority: 'typescript-fallback', fallbackReason: reason });
        }
        throw error;
      }
    });
  }

  executeIntent(
    intent: ProjectIntentWire,
    options: { readonly guard?: AsyncSessionGuard; readonly signal?: AbortSignal } = {},
  ): Promise<TransportAcknowledgement<void>> {
    if (!this.isRustActive()) return this.local.executeIntent(intent, options);
    return this.enqueue(async () => {
      this.assertRequestReady(options.guard, options.signal);
      if (!(await this.readyForRust())) return this.local.executeIntent(intent, options);
      const rustGuard = this.rustGuard!;
      const receipt = await this.runWire(
        () => ({ execute: { guard: rustGuard, intent } }),
        () => this.local.executeIntent(intent, options),
        options.signal,
      );
      if (receipt.rustChanged) {
        this.rustHistoryDepth += 1;
        this.rustRedoDepth = 0;
      }
      return receipt.mirror;
    });
  }

  transactionIntents(
    batch: ProjectBatchWire,
    options: { readonly guard?: AsyncSessionGuard } = {},
  ): Promise<TransportAcknowledgement<void>> {
    if (!this.isRustActive()) return this.local.transactionIntents(batch, options);
    return this.enqueue(async () => {
      this.assertRequestReady(options.guard);
      if (!(await this.readyForRust())) return this.local.transactionIntents(batch, options);
      const rustGuard = this.rustGuard!;
      const receipt = await this.runWire(
        () => ({ transaction: { guard: rustGuard, batch } }),
        () => this.local.transactionIntents(batch, options),
      );
      if (receipt.rustChanged) {
        this.rustHistoryDepth += 1;
        this.rustRedoDepth = 0;
      }
      return receipt.mirror;
    });
  }

  undo(options: { readonly guard?: AsyncSessionGuard } = {}): Promise<TransportAcknowledgement<boolean>> {
    return this.runHistoryStep('undo', options);
  }

  redo(options: { readonly guard?: AsyncSessionGuard } = {}): Promise<TransportAcknowledgement<boolean>> {
    return this.runHistoryStep('redo', options);
  }

  query(): Promise<TransportAcknowledgement<void>> {
    if (!this.isRustActive()) return this.local.query();
    return this.enqueue(async () => {
      if (!(await this.readyForRust())) return this.local.query();
      const receipt = await this.runWire(
        () => ({ query: {} }),
        () => this.local.query(),
      );
      return receipt.mirror;
    });
  }

  /**
   * Queries distinct model color usage on the off-thread Rust WASM authority when active.
   * Returns `undefined` when running on TypeScript (`?project-core=typescript` or degraded),
   * signaling the caller to use `computeModelColorUsage`.
   */
  modelColorUsage(requestJson: string): Promise<string | undefined> {
    if (!this.isRustActive()) return Promise.resolve(undefined);
    return this.enqueue(async () => {
      if (!(await this.readyForRust())) return undefined;
      try {
        return await this.supervisor!.modelColorUsage(requestJson);
      } catch (error) {
        if (error instanceof SessionWorkerFailure) {
          this.triggerFallback(error.message);
          return undefined;
        }
        throw error;
      }
    });
  }

  /**
   * Single tagged Easy-Release Support Interface RPC on the Rust WASM authority.
   * Returns `undefined` under `?project-core=typescript` or degraded fallback
   * (matching `auditPrintability`).
   */
  supportInterface(requestJson: string): Promise<string | undefined> {
    if (!this.isRustActive()) return Promise.resolve(undefined);
    return this.enqueue(async () => {
      if (!(await this.readyForRust())) return undefined;
      try {
        return await this.supervisor!.supportInterface(requestJson);
      } catch (error) {
        if (error instanceof SessionWorkerFailure) {
          this.triggerFallback(error.message);
          return undefined;
        }
        throw error;
      }
    });
  }

  /**
   * Clearance-checked Short Prime Tower (No Sparse Layers) RPC on the Rust WASM
   * authority. Returns `undefined` under `?project-core=typescript` or degraded
   * fallback so callers fail closed with `unavailableTypescriptFallback`.
   */
  shortPrimeTower(requestJson: string): Promise<string | undefined> {
    if (!this.isRustActive()) return Promise.resolve(undefined);
    return this.enqueue(async () => {
      if (!(await this.readyForRust())) return undefined;
      try {
        return await this.supervisor!.shortPrimeTower(requestJson);
      } catch (error) {
        if (error instanceof SessionWorkerFailure) {
          this.triggerFallback(error.message);
          return undefined;
        }
        throw error;
      }
    });
  }

  loadCatalog(bytes: Uint8Array): Promise<boolean> {
    if (!this.isRustActive()) return Promise.resolve(false);
    return this.enqueue(async () => {
      if (!(await this.readyForRust())) return false;
      try {
        return await this.supervisor!.loadCatalog(bytes);
      } catch {
        return false;
      }
    });
  }

  configureStaging(limits: ProjectStagingLimits): void {
    this.local.configureStaging(limits);
  }

  stagingUsage(): ProjectStagingUsage {
    return this.local.stagingUsage();
  }

  executeStaged(
    work: StagedProjectWork,
    options: { readonly guard: AsyncSessionGuard; readonly signal?: AbortSignal },
  ): Promise<TransportAcknowledgement<void>> {
    if (!this.isRustActive()) return this.local.executeStaged(work, options);
    return this.enqueue(async () => {
      const ack = await this.local.executeStaged(work, options);
      if (this.supervisor) {
        this.workerDirty = true;
        this.rustHistoryDepth = 0;
        this.rustRedoDepth = 0;
      }
      return ack;
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.teardownWorker();
    this.local.dispose();
  }

  private isRustActive(): boolean {
    return !this.disposed && this.statusValue.authority === 'rust-wasm' && this.supervisor !== undefined;
  }

  private enqueue<T>(run: () => Promise<T>): Promise<T> {
    const next = this.chain.then(run, run);
    this.chain = next.catch(() => undefined);
    return next;
  }

  private assertRequestReady(guard?: AsyncSessionGuard, signal?: AbortSignal): void {
    if (signal?.aborted) throw new AsyncSessionError('cancelled');
    if (guard && this.host && !this.host.isLocalGuardCurrent(guard)) {
      throw new AsyncSessionError('stale');
    }
  }

  private runHistoryStep(
    kind: 'undo' | 'redo',
    options: { readonly guard?: AsyncSessionGuard },
  ): Promise<TransportAcknowledgement<boolean>> {
    const runLocal = () => (kind === 'undo' ? this.local.undo(options) : this.local.redo(options));
    if (!this.isRustActive()) return runLocal();
    return this.enqueue(async () => {
      this.assertRequestReady(options.guard);
      if (!this.isRustActive()) return runLocal();
      const available = kind === 'undo' ? this.rustHistoryDepth : this.rustRedoDepth;
      if (this.workerDirty || available === 0) {
        const result = await runLocal();
        this.workerDirty = true;
        this.rustHistoryDepth = 0;
        this.rustRedoDepth = 0;
        return result;
      }
      const rustGuard = this.rustGuard!;
      const receipt = await this.runWire(() => (kind === 'undo' ? { undo: rustGuard } : { redo: rustGuard }), runLocal);
      if (receipt.rustChanged) {
        if (kind === 'undo' && this.rustHistoryDepth > 0) {
          this.rustHistoryDepth -= 1;
          this.rustRedoDepth += 1;
        } else if (kind === 'redo' && this.rustRedoDepth > 0) {
          this.rustRedoDepth -= 1;
          this.rustHistoryDepth += 1;
        }
      }
      return receipt.mirror;
    });
  }

  private async readyForRust(): Promise<boolean> {
    if (!this.isRustActive() || !this.supervisor || !this.host) return false;
    if (!this.workerDirty && this.rustGuard) return true;
    try {
      const checkpoint = this.host.captureCheckpoint();
      await this.supervisor.sync(checkpoint, { takeOwnership: true });
      const query = await this.submitSupervisor(this.supervisor, { query: {} });
      this.rustGuard = query.acknowledged.guard;
      this.workerDirty = false;
      this.rustHistoryDepth = 0;
      this.rustRedoDepth = 0;
      return true;
    } catch (error) {
      const reason = errorMessage(error, 'The shared project worker lost synchronization.');
      this.triggerFallback(reason);
      return false;
    }
  }

  private async runWire<T>(
    operation: () => ProjectSessionOperation,
    runLocal: () => Promise<TransportAcknowledgement<T>>,
    signal?: AbortSignal,
  ): Promise<{ readonly mirror: TransportAcknowledgement<T>; readonly rustChanged: boolean }> {
    const supervisor = this.supervisor!;
    let completion: Extract<ProjectSessionCompletion, { readonly acknowledged: unknown }>;
    try {
      completion = await this.submitSupervisor(supervisor, operation(), signal);
    } catch (error) {
      if (error instanceof ProjectSessionClientError && error.code === 'commandFailed') {
        this.applyingMirror = true;
        let mirror: TransportAcknowledgement<T>;
        try {
          mirror = await runLocal();
        } finally {
          this.applyingMirror = false;
        }
        this.triggerFallback('The shared project core rejected an operation accepted by TypeScript.');
        return { mirror, rustChanged: false };
      }
      if (
        error instanceof SessionWorkerFailure ||
        (error instanceof ProjectSessionClientError && error.code === 'outcomeUnknown')
      ) {
        this.triggerFallback(error.message);
        throw error;
      }
      throw mapClientError(error);
    }
    this.rustGuard = completion.acknowledged.guard;
    let mirror: TransportAcknowledgement<T>;
    this.applyingMirror = true;
    try {
      mirror = await runLocal();
    } finally {
      this.applyingMirror = false;
    }
    const rustHash = sessionText(completion.acknowledged.guard.semanticHash);
    const rustAssets = sessionText(completion.acknowledged.guard.assetFingerprint);
    if (mirror.guard.project.semanticHash !== rustHash || mirror.guard.project.assetFingerprint !== rustAssets) {
      this.triggerFallback('The shared project core diverged from the workspace mirror.');
    }
    return { mirror, rustChanged: completion.acknowledged.changed };
  }

  private async submitSupervisor(
    supervisor: ProjectSessionSupervisor,
    operation: ProjectSessionOperation,
    signal?: AbortSignal,
  ): Promise<Extract<ProjectSessionCompletion, { readonly acknowledged: unknown }>> {
    const ticket = supervisor.submit(operation);
    const cancel = () => {
      void ticket.cancel().catch(() => undefined);
    };
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) cancel();
    try {
      const completion = await ticket.result;
      if (!('acknowledged' in completion)) {
        throw new Error('The shared project worker did not return an acknowledgement.');
      }
      return completion;
    } finally {
      signal?.removeEventListener('abort', cancel);
    }
  }

  private triggerFallback(reason: string): void {
    this.markFallback(reason);
    this.fallbackCallback?.(reason);
  }

  private teardownWorker(): void {
    this.supervisor?.dispose();
    this.supervisor = undefined;
    this.rustGuard = undefined;
    this.workerDirty = false;
    this.rustHistoryDepth = 0;
    this.rustRedoDepth = 0;
  }

  private setStatus(next: ProjectCoreStatus): void {
    const frozen = Object.freeze(next);
    this.statusValue = frozen;
    for (const listener of this.statusListeners) {
      listener(frozen);
    }
  }
}

function mapClientError(error: unknown): unknown {
  if (error instanceof ProjectSessionClientError) {
    if (error.code === 'invalidRequest') return new AsyncSessionError('invalid-request');
    if (error.code === 'stale' || error.code === 'disposed' || error.code === 'cancelled' || error.code === 'busy') {
      return new AsyncSessionError(error.code);
    }
  }
  return error;
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.trim() ? error.message : fallback;
}

export function randomGenerationWord(): ProjectGenerationWire {
  const words = new Uint32Array(4);
  globalThis.crypto.getRandomValues(words);
  return [words[0], words[1], words[2], words[3]];
}

export type { SessionWorkerPort };
