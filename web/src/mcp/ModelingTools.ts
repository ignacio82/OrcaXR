import type { ActionContext } from '../actions/ActionContext';
import type { ActionRegistry, ExternalModelImportOutcome } from '../actions/ActionRegistry';
import { CadEvalError, type CadDraftSummary, type CadWorkerClient } from '../cad/CadWorkerClient';
import type { ParametricOverrideConflictView, ParametricOverrideDecision } from '../ui/dom/ParametricOverrideDialog';
import type { McpToolArguments, McpToolHost } from './McpToolHost';

/**
 * Maximum decoded inline base64 payload for browser WebMCP `model_import`
 * (`700 KiB`, staying safely below WebMCP's 1 MB frame ceiling after base64 + JSON).
 */
export const MAX_WEBMCP_INLINE_IMPORT_BYTES = 700 * 1024;
export const MAX_PARAMETRIC_SVG_BYTES = 64 * 1024;
export const PARAMETRIC_CONFIRMATION_TTL_MS = 60_000;

export interface StagedBrowserFile {
  readonly filename: string;
  readonly bytes: Uint8Array;
}

export interface WebParametricConflictInfo {
  readonly hasConflicts: boolean;
  readonly paintedChannels: readonly string[];
  readonly paintedTriangleCount: number;
  readonly modifiedBodyTags: readonly string[];
  readonly missingBodyTags: readonly string[];
  readonly addedNonParametricVolumes: readonly string[];
  readonly paintHash: string;
}

export interface WebCommittedParametricObject {
  readonly objectId: string;
  readonly name: string;
  readonly revision: number;
  readonly recipeJson: string;
  readonly params: Readonly<Record<string, number>>;
  readonly paramBounds: Readonly<Record<string, { readonly min?: number; readonly max?: number }>>;
  readonly conflict: WebParametricConflictInfo;
  readonly inspection?: Record<string, unknown>;
}

export interface WebCommitDraftOutcome {
  readonly objectId: string;
  readonly revision: number;
  readonly forked?: boolean;
  readonly detached?: boolean;
}

export interface PendingWebOverrideConfirmation {
  readonly confirmationId: string;
  readonly objectId: string;
  readonly objectName: string;
  readonly draftId: string;
  readonly conflict: WebParametricConflictInfo;
  readonly expectedRevision?: number;
  readonly createdAtMs: number;
  readonly status: 'pending' | 'approved_overwrite' | 'approved_fork' | 'declined' | 'expired' | 'stale';
  readonly resultObjectId?: string;
}

export interface WebParametricBackend {
  isParametricEnabled(): boolean;
  disabledReason?(): string | undefined;
  currentRevision(): number;
  evaluateDraft(
    draftId: string,
    recipeJson: string,
    paramsOverride?: Readonly<Record<string, number>> | null,
    sectionZMm?: number | null,
  ): Promise<CadDraftSummary>;
  inspectDraft(draftId: string, sectionZMm?: number | null): Promise<CadDraftSummary>;
  getDraftRecipeJson(draftId: string): string | undefined;
  findParametricObject(objectId?: string): WebCommittedParametricObject | undefined;
  commitDraft(options: {
    readonly draftId: string;
    readonly name?: string;
    readonly targetObjectId?: string;
    readonly allowOverride: boolean;
    readonly filamentRoleMap?: Readonly<Record<string, string>>;
  }): Promise<WebCommitDraftOutcome>;
  detachParametricObject(objectId: string): Promise<WebCommitDraftOutcome>;
  auditDraftPrintability(summary: CadDraftSummary, targetPlateId?: string): Record<string, unknown>;
  clearDrafts?(): void;
}

export interface ModelingToolsOptions {
  /** Optional lookup of user-granted staged browser file handles by handle ID. */
  readonly resolveStagedFile?: (handleId: string) => Promise<StagedBrowserFile | null> | StagedBrowserFile | null;
  /** Optional parametric backend (backed by `CadWorkerClient` in production, fakeable in tests). */
  readonly parametricBackend?: WebParametricBackend;
  /** Optional override coordinator (defaults to one per `registerModelingTools` call). */
  readonly overrideCoordinator?: WebParametricOverrideCoordinator;
  /** Optional human UI callback invoked when `request_override` opens a confirmation modal. */
  readonly onRequestHumanOverride?: (
    pending: ParametricOverrideConflictView,
    signal: AbortSignal,
  ) => Promise<ParametricOverrideDecision>;
}

const SUPPORTED_EXTENSIONS = new Set(['stl', 'obj', 'amf', 'amfz', 'zip', 'step', 'stp', '3mf']);

/**
 * Checks browser URL query flags (`?parametric=off` and `?project-core=typescript`)
 * that disable parametric CAD authoring while keeping baked project open/slice intact.
 */
export function isParametricDisabledByQuery(search: string): { readonly disabled: boolean; readonly reason?: string } {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const paramFlag = params.get('parametric')?.toLowerCase();
  if (paramFlag === 'off' || paramFlag === '0' || paramFlag === 'false') {
    return { disabled: true, reason: 'Parametric CAD authoring disabled via ?parametric=off.' };
  }
  const coreFlag = params.get('project-core')?.toLowerCase();
  if (coreFlag === 'typescript' || coreFlag === 'ts') {
    return {
      disabled: true,
      reason: 'Parametric CAD authoring is disabled under ?project-core=typescript rollback.',
    };
  }
  return { disabled: false };
}

export function isForbiddenRawHostPath(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  return (
    trimmed.startsWith('/') ||
    trimmed.startsWith('\\') ||
    /^file:/i.test(trimmed) ||
    trimmed.includes('..') ||
    /^[A-Za-z]:[\\/]/.test(trimmed)
  );
}

export function extractExtension(filename: string): string {
  const base = filename.split('/').pop()?.split('\\').pop() ?? filename;
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return '';
  return base.slice(dot + 1).toLowerCase();
}

export function computeUnitRangeWarnings(
  extension: string,
  outcome: Pick<
    ExternalModelImportOutcome,
    'minDimensionMm' | 'maxDimensionMm' | 'bedWidthMm' | 'bedDepthMm' | 'bedHeightMm'
  >,
): string[] {
  const warnings: string[] = [];
  const isUnitless = extension === 'stl' || extension === 'obj';
  if (
    isUnitless &&
    outcome.maxDimensionMm !== undefined &&
    outcome.maxDimensionMm > 0 &&
    outcome.maxDimensionMm < 1.0
  ) {
    warnings.push(
      `Unitless ${extension.toUpperCase()} geometry is smaller than 1 mm (max dimension ${outcome.maxDimensionMm.toFixed(3)} mm); check if source units were meters or inches.`,
    );
  }
  const maxBed = Math.max(outcome.bedWidthMm, outcome.bedDepthMm, outcome.bedHeightMm ?? 0);
  if (outcome.maxDimensionMm !== undefined && maxBed > 0 && outcome.maxDimensionMm > maxBed + 0.05) {
    warnings.push(
      `Imported model dimension (${outcome.maxDimensionMm.toFixed(1)} mm) exceeds build volume (${Math.round(outcome.bedWidthMm)}x${Math.round(outcome.bedDepthMm)} mm).`,
    );
  }
  if (
    isUnitless &&
    outcome.minDimensionMm !== undefined &&
    outcome.minDimensionMm > 0 &&
    outcome.minDimensionMm < 0.2
  ) {
    warnings.push(
      `Unitless ${extension.toUpperCase()} contains sub-0.2 mm feature thickness (${outcome.minDimensionMm.toFixed(3)} mm).`,
    );
  }
  return warnings;
}

/**
 * Enforces max-1 pending human override confirmation per browser session with a `60 s` TTL,
 * read-only polling via `model_inspect(confirmation_id)`, and mandatory revision + `paintHash`
 * re-verification on human UI click. Zero MCP-callable approval bypass exists.
 */
export class WebParametricOverrideCoordinator {
  private readonly clockMs: () => number;
  private readonly ttlMs: number;
  private active: PendingWebOverrideConfirmation | null = null;
  private activeAbort: AbortController | null = null;
  private readonly settled = new Map<string, PendingWebOverrideConfirmation>();

  constructor(options: { readonly clockMs?: () => number; readonly ttlMs?: number } = {}) {
    this.clockMs = options.clockMs ?? (() => Date.now());
    this.ttlMs = options.ttlMs ?? PARAMETRIC_CONFIRMATION_TTL_MS;
  }

  currentPending(): PendingWebOverrideConfirmation | null {
    this.expireIfNeeded();
    return this.active;
  }

  request(input: {
    readonly objectId: string;
    readonly objectName: string;
    readonly draftId: string;
    readonly conflict: WebParametricConflictInfo;
    readonly expectedRevision?: number;
  }): { readonly pending: PendingWebOverrideConfirmation; readonly signal: AbortSignal } | null {
    this.expireIfNeeded();
    if (this.active !== null) return null;
    const confirmationId =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `conf-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
    const pending: PendingWebOverrideConfirmation = {
      confirmationId,
      objectId: input.objectId,
      objectName: input.objectName,
      draftId: input.draftId,
      conflict: input.conflict,
      expectedRevision: input.expectedRevision,
      createdAtMs: this.clockMs(),
      status: 'pending',
    };
    const controller = new AbortController();
    this.active = pending;
    this.activeAbort = controller;
    return { pending, signal: controller.signal };
  }

  pollReadOnly(confirmationId: string): PendingWebOverrideConfirmation | undefined {
    this.expireIfNeeded();
    if (this.active && this.active.confirmationId === confirmationId) {
      return this.active;
    }
    return this.settled.get(confirmationId);
  }

  async resolveFromHumanUi(
    confirmationId: string,
    decision: ParametricOverrideDecision,
    currentRevision: number | undefined,
    currentPaintHash: string | undefined,
    executor: (
      pending: PendingWebOverrideConfirmation,
      choice: 'overwrite' | 'fork_new_object',
    ) => Promise<string | undefined>,
  ): Promise<PendingWebOverrideConfirmation | null> {
    this.expireIfNeeded();
    const cur = this.active;
    if (!cur || cur.confirmationId !== confirmationId) return null;
    this.active = null;
    this.activeAbort = null;

    let finalState: PendingWebOverrideConfirmation;
    if (decision === 'cancel') {
      finalState = { ...cur, status: 'declined' };
    } else {
      const revisionDrifted =
        cur.expectedRevision !== undefined && currentRevision !== undefined && cur.expectedRevision !== currentRevision;
      const hashDrifted =
        cur.conflict.paintHash.length > 0 &&
        currentPaintHash !== undefined &&
        cur.conflict.paintHash !== currentPaintHash;
      if (revisionDrifted || hashDrifted) {
        finalState = { ...cur, status: 'stale' };
      } else {
        const resultObjectId = await executor(cur, decision);
        finalState = {
          ...cur,
          status: decision === 'overwrite' ? 'approved_overwrite' : 'approved_fork',
          resultObjectId,
        };
      }
    }

    this.recordSettled(finalState);
    return finalState;
  }

  clear(): void {
    this.activeAbort?.abort();
    this.activeAbort = null;
    this.active = null;
    this.settled.clear();
  }

  private expireIfNeeded(): void {
    if (!this.active) return;
    if (this.clockMs() - this.active.createdAtMs > this.ttlMs) {
      const expired: PendingWebOverrideConfirmation = { ...this.active, status: 'expired' };
      this.active = null;
      this.activeAbort?.abort();
      this.activeAbort = null;
      this.recordSettled(expired);
    }
  }

  private recordSettled(entry: PendingWebOverrideConfirmation): void {
    this.settled.delete(entry.confirmationId);
    while (this.settled.size >= 8) {
      const oldest = this.settled.keys().next().value;
      if (oldest === undefined) break;
      this.settled.delete(oldest);
    }
    this.settled.set(entry.confirmationId, entry);
  }
}

export function createCadWorkerParametricBackend(options: {
  readonly client: CadWorkerClient;
  readonly isEnabled?: () => boolean;
  readonly disabledReason?: () => string | undefined;
  readonly getBedMm?: () => { readonly widthMm: number; readonly depthMm: number; readonly heightMm: number };
  readonly onCommit?: (input: {
    readonly objectId: string;
    readonly name: string;
    readonly targetObjectId?: string;
    readonly allowOverride: boolean;
    readonly summary: CadDraftSummary;
    readonly recipeJson: string;
    readonly filamentRoleMap?: Readonly<Record<string, string>>;
  }) => Promise<number | void> | number | void;
  readonly onDetach?: (objectId: string) => Promise<number | void> | number | void;
}): WebParametricBackend {
  const committed = new Map<string, WebCommittedParametricObject>();
  let revision = 1;

  return {
    isParametricEnabled: () => (options.isEnabled ? options.isEnabled() : true),
    disabledReason: () => options.disabledReason?.(),
    currentRevision: () => revision,
    async evaluateDraft(draftId, recipeJson, paramsOverride, sectionZMm) {
      return options.client.evalDraft(draftId, recipeJson, paramsOverride, sectionZMm);
    },
    async inspectDraft(draftId, sectionZMm) {
      return options.client.inspectDraft(draftId, sectionZMm);
    },
    getDraftRecipeJson(draftId) {
      return options.client.getRecipe(draftId)?.recipeJson;
    },
    findParametricObject(objectId) {
      if (objectId) return committed.get(objectId);
      if (committed.size === 1) return committed.values().next().value;
      return undefined;
    },
    async commitDraft({ draftId, name, targetObjectId, allowOverride, filamentRoleMap }) {
      const rec = options.client.getRecipe(draftId);
      if (!rec) {
        throw new CadEvalError('draft_expired', `Draft ${draftId} is expired or unknown.`);
      }
      const recipeObj = JSON.parse(rec.recipeJson) as Record<string, unknown>;
      const id =
        targetObjectId ??
        (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `param-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`);
      const displayName = name ?? (typeof recipeObj.name === 'string' ? recipeObj.name : 'Parametric Model');
      const hookedRev = await options.onCommit?.({
        objectId: id,
        name: displayName,
        targetObjectId,
        allowOverride,
        summary: rec.summary,
        recipeJson: rec.recipeJson,
        filamentRoleMap,
      });
      revision = typeof hookedRev === 'number' ? hookedRev : revision + 1;
      committed.set(id, {
        objectId: id,
        name: displayName,
        revision,
        recipeJson: rec.recipeJson,
        params: rec.summary.resolvedParams,
        paramBounds: extractParamBounds(recipeObj),
        conflict: {
          hasConflicts: false,
          paintedChannels: [],
          paintedTriangleCount: 0,
          modifiedBodyTags: [],
          missingBodyTags: [],
          addedNonParametricVolumes: [],
          paintHash: '',
        },
        inspection: rec.summary.inspection as unknown as Record<string, unknown>,
      });
      return { objectId: id, revision, forked: !targetObjectId };
    },
    async detachParametricObject(objectId) {
      const hookedRev = await options.onDetach?.(objectId);
      revision = typeof hookedRev === 'number' ? hookedRev : revision + 1;
      committed.delete(objectId);
      return { objectId, revision, detached: true };
    },
    auditDraftPrintability(summary) {
      const bed = options.getBedMm?.() ?? { widthMm: 250, depthMm: 250, heightMm: 250 };
      const [sx, sy, sz] = summary.inspection.sizeMm;
      const fits = sx <= bed.widthMm + 0.05 && sy <= bed.depthMm + 0.05 && sz <= bed.heightMm + 0.05;
      return {
        fits_build_volume: fits,
        bed_width_mm: bed.widthMm,
        bed_depth_mm: bed.depthMm,
        bed_height_mm: bed.heightMm,
        thin_wall_threshold_mm: 0.84,
      };
    },
    clearDrafts() {
      options.client.clearDrafts();
      committed.clear();
    },
  };
}

function extractParamBounds(
  recipeObj: Record<string, unknown>,
): Record<string, { readonly min?: number; readonly max?: number }> {
  const params = recipeObj.params;
  if (!params || typeof params !== 'object' || Array.isArray(params)) return {};
  const out: Record<string, { readonly min?: number; readonly max?: number }> = {};
  for (const [k, raw] of Object.entries(params as Record<string, unknown>)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const def = raw as Record<string, unknown>;
    out[k] = {
      min: typeof def.min === 'number' && Number.isFinite(def.min) ? def.min : undefined,
      max: typeof def.max === 'number' && Number.isFinite(def.max) ? def.max : undefined,
    };
  }
  return out;
}

function diagnosticError(code: string, message: string, details?: Record<string, unknown>) {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(details ? { error: code, message, details } : { error: code, message }),
      },
    ],
    isError: true,
  };
}

function textJson(payload: Record<string, unknown>) {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(payload),
      },
    ],
  };
}

function decodeBase64Strict(input: string): Uint8Array | null {
  const clean = input.replace(/\s+/g, '');
  if (clean.length === 0 || clean.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(clean)) {
    return null;
  }
  try {
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

function asFiniteNumberMap(raw: unknown): Record<string, number> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'number' && Number.isFinite(v)) {
      out[k] = v;
    }
  }
  return out;
}

function asStringMap(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'string' && v.length > 0) out[k] = v;
  }
  return out;
}

function enforceSvgByteBudget(svg: string | null | undefined): string | undefined {
  if (typeof svg !== 'string' || svg.length === 0) return undefined;
  if (new TextEncoder().encode(svg).byteLength > MAX_PARAMETRIC_SVG_BYTES) return undefined;
  return svg;
}

export function registerModelingTools(
  mcp: McpToolHost,
  registry: ActionRegistry,
  actionContext: ActionContext,
  options: ModelingToolsOptions = {},
): void {
  const overrides = options.overrideCoordinator ?? new WebParametricOverrideCoordinator();
  const parametric = options.parametricBackend;

  mcp.registerTool(
    'model_import',
    'Import an external 3D model (STEP, 3MF, STL, OBJ, AMF, ZIP) onto the active plate via a staged browser file handle or inline base64 payload (<= 700 KiB).',
    {
      type: 'object',
      properties: {
        uri: {
          type: 'string',
          description: 'User-granted staged browser file handle ID. Raw host paths are forbidden.',
        },
        filename: {
          type: 'string',
          description: 'Bare filename with extension (e.g. bracket.step, part.stl, model.3mf).',
        },
        data_base64: {
          type: 'string',
          description: 'Inline base64 payload (<= 700 KiB decoded).',
        },
        target_plate_id: {
          type: 'string',
          description: 'Optional target plate ID; defaults to the active plate.',
        },
      },
      additionalProperties: false,
    },
    async function (args: McpToolArguments) {
      const uri = typeof args.uri === 'string' && args.uri.trim().length > 0 ? args.uri.trim() : undefined;
      const dataBase64 =
        typeof args.data_base64 === 'string' && args.data_base64.trim().length > 0
          ? args.data_base64.trim()
          : undefined;
      const filenameArg =
        typeof args.filename === 'string' && args.filename.trim().length > 0 ? args.filename.trim() : undefined;
      const targetPlateId =
        typeof args.target_plate_id === 'string' && args.target_plate_id.trim().length > 0
          ? args.target_plate_id.trim()
          : undefined;

      if (uri && isForbiddenRawHostPath(uri)) {
        return diagnosticError(
          'raw_host_path_forbidden',
          'Raw host filesystem paths are forbidden; use a staged browser file handle or inline base64 payload.',
        );
      }
      if (filenameArg && (filenameArg.includes('/') || filenameArg.includes('\\') || filenameArg.includes('..'))) {
        return diagnosticError('raw_host_path_forbidden', 'filename must be a bare basename without path separators.');
      }

      const sourceCount = Number(Boolean(uri)) + Number(Boolean(dataBase64));
      if (sourceCount !== 1) {
        return diagnosticError('invalid_recipe', 'Provide exactly one of uri (staged browser handle) or data_base64.');
      }

      let bytes: Uint8Array;
      let filename: string;
      if (uri) {
        const staged = options.resolveStagedFile ? await options.resolveStagedFile(uri) : null;
        if (!staged) {
          return diagnosticError(
            'invalid_upload_handle',
            'Browser file handle is unknown or has not been granted by the user.',
          );
        }
        bytes = staged.bytes;
        filename = filenameArg ?? staged.filename;
      } else {
        if (!filenameArg) {
          return diagnosticError('invalid_recipe', 'filename is required when supplying inline data_base64.');
        }
        const estimatedBytes = Math.floor((dataBase64!.length * 3) / 4);
        if (estimatedBytes > MAX_WEBMCP_INLINE_IMPORT_BYTES) {
          return diagnosticError(
            'payload_too_large',
            `Inline payload exceeds ${MAX_WEBMCP_INLINE_IMPORT_BYTES} bytes (700 KiB WebMCP limit); stage larger files in the browser drop queue.`,
          );
        }
        const decoded = decodeBase64Strict(dataBase64!);
        if (!decoded) {
          return diagnosticError('invalid_recipe', 'data_base64 is not valid base64.');
        }
        if (decoded.byteLength > MAX_WEBMCP_INLINE_IMPORT_BYTES) {
          return diagnosticError(
            'payload_too_large',
            `Inline payload exceeds ${MAX_WEBMCP_INLINE_IMPORT_BYTES} bytes (700 KiB WebMCP limit).`,
          );
        }
        bytes = decoded;
        filename = filenameArg;
      }

      const ext = extractExtension(filename);
      if (!SUPPORTED_EXTENSIONS.has(ext)) {
        return diagnosticError('unsupported_format', `Unsupported model format for ${filename}.`);
      }

      let outcome: ExternalModelImportOutcome | undefined;
      const state = actionContext.ui.get();
      const availability = registry.availability('model_import_external', 'automation', state);
      if (availability.state !== 'enabled') {
        return diagnosticError('unsupported_format', availability.reason);
      }

      try {
        const invoked = await registry.invoke('model_import_external', 'automation', actionContext, state, {
          externalModelImport: {
            filename,
            bytes,
            targetPlateId,
            onOutcome: (result) => {
              outcome = result;
            },
          },
        });
        if (!invoked || !outcome) {
          return diagnosticError('unsupported_format', 'External model import did not complete.');
        }
      } catch (error) {
        const code = (error as { code?: string } | null)?.code;
        if (code === 'step_converter_unavailable') {
          return diagnosticError(
            'step_converter_unavailable',
            error instanceof Error ? error.message : 'STEP converter is not configured in this browser session.',
          );
        }
        return diagnosticError(
          'unsupported_format',
          error instanceof Error ? error.message : 'External model import failed.',
        );
      }

      const warnings = [...computeUnitRangeWarnings(ext, outcome), ...outcome.notices];
      return textJson({
        status: 'imported',
        filename,
        object_id: outcome.objectIds[0] ?? null,
        object_ids: outcome.objectIds,
        classification: outcome.classification,
        editable_params: outcome.editableParams,
        warnings,
        printability: outcome.printability ?? null,
      });
    },
  );

  if (!parametric) return;

  async function handleConflictPolicy(
    policy: string,
    existing: WebCommittedParametricObject,
    draftId: string,
    name: string | undefined,
    filamentRoleMap: Readonly<Record<string, string>>,
  ) {
    if (policy === 'fork_new_object') {
      const outcome = await parametric!.commitDraft({
        draftId,
        name: `${name ?? existing.name} (Fork)`,
        targetObjectId: undefined,
        allowOverride: false,
        filamentRoleMap,
      });
      return textJson({
        status: 'forked',
        object_id: outcome.objectId,
        source_object_id: existing.objectId,
        revision: outcome.revision,
      });
    }
    if (policy === 'detach_parametric') {
      const outcome = await parametric!.detachParametricObject(existing.objectId);
      return textJson({
        status: 'detached',
        object_id: outcome.objectId,
        revision: outcome.revision,
      });
    }
    if (policy === 'request_override') {
      const opened = overrides.request({
        objectId: existing.objectId,
        objectName: existing.name,
        draftId,
        conflict: existing.conflict,
        expectedRevision: existing.revision,
      });
      if (!opened) {
        return diagnosticError(
          'confirmation_busy',
          'Another parametric override confirmation is already open; wait for the user or poll its confirmation_id.',
        );
      }
      if (options.onRequestHumanOverride) {
        const view: ParametricOverrideConflictView = {
          confirmationId: opened.pending.confirmationId,
          objectId: existing.objectId,
          objectName: existing.name,
          paintedChannels: existing.conflict.paintedChannels,
          paintedTriangleCount: existing.conflict.paintedTriangleCount,
          modifiedBodyTags: existing.conflict.modifiedBodyTags,
          addedNonParametricVolumes: existing.conflict.addedNonParametricVolumes,
        };
        void options.onRequestHumanOverride(view, opened.signal).then(async (decision) => {
          const latest = parametric!.findParametricObject(existing.objectId);
          await overrides.resolveFromHumanUi(
            opened.pending.confirmationId,
            decision,
            parametric!.currentRevision(),
            latest?.conflict.paintHash,
            async (req, choice) => {
              const out = await parametric!.commitDraft({
                draftId: req.draftId,
                name: choice === 'overwrite' ? req.objectName : `${req.objectName} (Fork)`,
                targetObjectId: choice === 'overwrite' ? req.objectId : undefined,
                allowOverride: choice === 'overwrite',
                filamentRoleMap,
              });
              return out.objectId;
            },
          );
        });
      }
      return textJson({
        status: 'pending_confirmation',
        confirmation_id: opened.pending.confirmationId,
        object_id: existing.objectId,
        expires_in_seconds: Math.round(PARAMETRIC_CONFIRMATION_TTL_MS / 1000),
        painted_channels: existing.conflict.paintedChannels,
        painted_triangle_count: existing.conflict.paintedTriangleCount,
        modified_body_tags: existing.conflict.modifiedBodyTags,
      });
    }
    return diagnosticError(
      'paint_or_edit_conflict',
      `Object ${existing.objectId} has protected manual paint or mesh edits; choose conflict_policy=fork_new_object, detach_parametric, or request_override.`,
      {
        object_id: existing.objectId,
        painted_channels: existing.conflict.paintedChannels,
        painted_triangle_count: existing.conflict.paintedTriangleCount,
        modified_body_tags: existing.conflict.modifiedBodyTags,
        options: ['fork_new_object', 'detach_parametric', 'request_override'],
      },
    );
  }

  mcp.registerTool(
    'model_draft',
    'Evaluate a Z-up mm JSON Operation Graph parametric recipe in isolation without mutating the plate or undo stack.',
    {
      type: 'object',
      properties: {
        recipe: { type: 'object', description: 'Schema-1 parametric recipe JSON object.' },
        params: { type: 'object', description: 'Optional numeric parameter overrides.' },
        draft_id: { type: 'string', description: 'Optional existing draft_id to update.' },
        target_plate_id: { type: 'string', description: 'Optional target plate ID for printability audit.' },
      },
      required: ['recipe'],
      additionalProperties: false,
    },
    async function (args: McpToolArguments) {
      if (!parametric.isParametricEnabled()) {
        return diagnosticError(
          'parametric_disabled',
          parametric.disabledReason?.() ?? 'Parametric CAD authoring is disabled in this session.',
        );
      }
      if (!args.recipe || typeof args.recipe !== 'object' || Array.isArray(args.recipe)) {
        return diagnosticError('invalid_recipe', 'recipe must be a JSON object.');
      }
      const recipeJson = JSON.stringify(args.recipe);
      const paramsOverride = asFiniteNumberMap(args.params);
      const evalId =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID().slice(0, 8)
          : Math.random().toString(16).slice(2, 10);
      const draftId =
        typeof args.draft_id === 'string' && args.draft_id.trim().length > 0 ? args.draft_id.trim() : `draft-${evalId}`;
      const targetPlateId =
        typeof args.target_plate_id === 'string' && args.target_plate_id.trim().length > 0
          ? args.target_plate_id.trim()
          : undefined;
      try {
        const t0 = performance.now();
        const summary = await parametric.evaluateDraft(draftId, recipeJson, paramsOverride, null);
        const elapsedMs = Math.round(performance.now() - t0);
        const printability = parametric.auditDraftPrintability(summary, targetPlateId);
        return textJson({
          status: 'draft_ready',
          draft_id: draftId,
          eval_id: evalId,
          authority: 'browser-wasm',
          elapsed_ms: elapsedMs,
          recipe_hash: summary.recipeHash,
          resolved_params: summary.resolvedParams,
          inspection: summary.inspection,
          printability,
        });
      } catch (error) {
        if (error instanceof CadEvalError) {
          return diagnosticError(error.code, error.message, error.details);
        }
        return diagnosticError('invalid_recipe', error instanceof Error ? error.message : 'CAD evaluation failed.');
      }
    },
  );

  mcp.registerTool(
    'model_commit',
    'Commit an evaluated parametric draft onto the active plate as one undoable transaction.',
    {
      type: 'object',
      properties: {
        draft_id: { type: 'string', description: 'Draft ID returned by model_draft.' },
        name: { type: 'string', description: 'Optional display name.' },
        target_object_id: { type: 'string', description: 'Existing parametric object ID to update in place.' },
        base_revision: { type: 'integer', description: 'Expected project revision guard.' },
        conflict_policy: {
          type: 'string',
          enum: ['refuse', 'fork_new_object', 'detach_parametric', 'request_override'],
        },
        filament_role_map: { type: 'object', description: 'Optional map of filamentRole -> filamentId.' },
      },
      required: ['draft_id'],
      additionalProperties: false,
    },
    async function (args: McpToolArguments) {
      if (!parametric.isParametricEnabled()) {
        return diagnosticError(
          'parametric_disabled',
          parametric.disabledReason?.() ?? 'Parametric CAD authoring is disabled in this session.',
        );
      }
      const draftId = typeof args.draft_id === 'string' ? args.draft_id.trim() : '';
      if (!draftId) {
        return diagnosticError('invalid_recipe', 'draft_id is required.');
      }
      if (!parametric.getDraftRecipeJson(draftId)) {
        return diagnosticError('draft_expired', `Draft ${draftId} is expired or unknown.`);
      }
      const baseRevision = typeof args.base_revision === 'number' ? args.base_revision : undefined;
      if (baseRevision !== undefined && baseRevision !== parametric.currentRevision()) {
        return diagnosticError(
          'base_revision_mismatch',
          `Project revision changed (expected ${baseRevision}, actual ${parametric.currentRevision()}).`,
          { expected_revision: baseRevision, actual_revision: parametric.currentRevision() },
        );
      }
      const targetObjectId =
        typeof args.target_object_id === 'string' && args.target_object_id.trim().length > 0
          ? args.target_object_id.trim()
          : undefined;
      const name = typeof args.name === 'string' && args.name.trim().length > 0 ? args.name.trim() : undefined;
      const policy = typeof args.conflict_policy === 'string' ? args.conflict_policy : 'refuse';
      const filamentRoleMap = asStringMap(args.filament_role_map);

      if (targetObjectId) {
        const existing = parametric.findParametricObject(targetObjectId);
        if (existing && existing.conflict.hasConflicts) {
          return handleConflictPolicy(policy, existing, draftId, name, filamentRoleMap);
        }
      }

      try {
        const outcome = await parametric.commitDraft({
          draftId,
          name,
          targetObjectId,
          allowOverride: false,
          filamentRoleMap,
        });
        return textJson({
          status: 'committed',
          object_id: outcome.objectId,
          revision: outcome.revision,
          classification: 'parametric_recipe_attached',
          editable_params: true,
        });
      } catch (error) {
        if (error instanceof CadEvalError) {
          return diagnosticError(error.code, error.message, error.details);
        }
        return diagnosticError('invalid_recipe', error instanceof Error ? error.message : 'Commit failed.');
      }
    },
  );

  mcp.registerTool(
    'model_update_params',
    'Adjust named numeric parameters (params or deltas) on a parametric model and re-bake watertight geometry.',
    {
      type: 'object',
      properties: {
        object_id: { type: 'string', description: 'Optional target parametric object ID.' },
        params: { type: 'object', description: 'Absolute parameter values (mm / deg / count).' },
        deltas: { type: 'object', description: 'Relative parameter deltas.' },
        base_revision: { type: 'integer', description: 'Expected project revision guard.' },
        conflict_policy: {
          type: 'string',
          enum: ['refuse', 'fork_new_object', 'detach_parametric', 'request_override'],
        },
      },
      additionalProperties: false,
    },
    async function (args: McpToolArguments) {
      if (!parametric.isParametricEnabled()) {
        return diagnosticError(
          'parametric_disabled',
          parametric.disabledReason?.() ?? 'Parametric CAD authoring is disabled in this session.',
        );
      }
      const objectId =
        typeof args.object_id === 'string' && args.object_id.trim().length > 0 ? args.object_id.trim() : undefined;
      const existing = parametric.findParametricObject(objectId);
      if (!existing) {
        return diagnosticError('invalid_recipe', 'No matching parametric object found on the active plate.');
      }
      const baseRevision = typeof args.base_revision === 'number' ? args.base_revision : undefined;
      if (baseRevision !== undefined && baseRevision !== existing.revision) {
        return diagnosticError(
          'base_revision_mismatch',
          `Object revision mismatch (expected ${baseRevision}, actual ${existing.revision}).`,
          { expected_revision: baseRevision, actual_revision: existing.revision },
        );
      }
      const absParams = asFiniteNumberMap(args.params) ?? {};
      const deltaParams = asFiniteNumberMap(args.deltas) ?? {};
      if (Object.keys(absParams).length === 0 && Object.keys(deltaParams).length === 0) {
        return diagnosticError('invalid_recipe', 'Provide params and/or deltas to update.');
      }

      const merged: Record<string, number> = { ...existing.params };
      for (const [k, v] of Object.entries(absParams)) {
        if (!(k in existing.params) && !(k in existing.paramBounds)) {
          return diagnosticError('param_out_of_range', `Unknown parameter '${k}'.`);
        }
        merged[k] = v;
      }
      for (const [k, d] of Object.entries(deltaParams)) {
        if (!(k in existing.params)) {
          return diagnosticError('param_out_of_range', `Unknown parameter '${k}' for delta.`);
        }
        merged[k] = existing.params[k] + d;
      }
      for (const [k, v] of Object.entries(merged)) {
        const bounds = existing.paramBounds[k];
        if (!bounds) continue;
        if (bounds.min !== undefined && v < bounds.min) {
          return diagnosticError('param_out_of_range', `Parameter '${k}' (${v}) is below minimum ${bounds.min}.`);
        }
        if (bounds.max !== undefined && v > bounds.max) {
          return diagnosticError('param_out_of_range', `Parameter '${k}' (${v}) exceeds maximum ${bounds.max}.`);
        }
      }

      const draftId = `upd-${existing.objectId}-${Date.now()}`;
      try {
        await parametric.evaluateDraft(draftId, existing.recipeJson, merged, null);
      } catch (error) {
        if (error instanceof CadEvalError) {
          return diagnosticError(error.code, error.message, error.details);
        }
        return diagnosticError('invalid_recipe', error instanceof Error ? error.message : 'Parameter re-bake failed.');
      }

      const policy = typeof args.conflict_policy === 'string' ? args.conflict_policy : 'refuse';
      if (existing.conflict.hasConflicts) {
        return handleConflictPolicy(policy, existing, draftId, existing.name, {});
      }

      const outcome = await parametric.commitDraft({
        draftId,
        name: existing.name,
        targetObjectId: existing.objectId,
        allowOverride: false,
      });
      return textJson({
        status: 'updated',
        object_id: outcome.objectId,
        revision: outcome.revision,
        params: merged,
      });
    },
  );

  mcp.registerTool(
    'model_inspect',
    'Inspect dimensions, pairwise clearances, Z-section SVG (<= 64 KiB), or poll a pending confirmation_id.',
    {
      type: 'object',
      properties: {
        draft_id: { type: 'string', description: 'Draft ID to inspect.' },
        object_id: { type: 'string', description: 'Committed parametric object ID to inspect.' },
        confirmation_id: { type: 'string', description: 'Read-only status check for a request_override confirmation.' },
        section_z_mm: { type: 'number', description: 'Optional Z height (mm) for a 2D SVG cross-section.' },
        include_recipe: { type: 'boolean', description: 'Include full recipe JSON (default false).' },
      },
      additionalProperties: false,
    },
    async function (args: McpToolArguments) {
      const confirmationId =
        typeof args.confirmation_id === 'string' && args.confirmation_id.trim().length > 0
          ? args.confirmation_id.trim()
          : undefined;
      if (confirmationId) {
        const status = overrides.pollReadOnly(confirmationId);
        if (!status) {
          return diagnosticError('invalid_recipe', `Unknown or expired confirmation_id: ${confirmationId}`);
        }
        return textJson({
          kind: 'confirmation_status',
          confirmation_id: status.confirmationId,
          status: status.status,
          object_id: status.objectId,
          result_object_id: status.resultObjectId ?? null,
        });
      }

      const draftId =
        typeof args.draft_id === 'string' && args.draft_id.trim().length > 0 ? args.draft_id.trim() : undefined;
      const objectId =
        typeof args.object_id === 'string' && args.object_id.trim().length > 0 ? args.object_id.trim() : undefined;
      const sectionZ =
        typeof args.section_z_mm === 'number' && Number.isFinite(args.section_z_mm) ? args.section_z_mm : null;
      const includeRecipe = args.include_recipe === true;

      if (draftId) {
        try {
          const summary = await parametric.inspectDraft(draftId, sectionZ);
          const svg = enforceSvgByteBudget(summary.sectionSvg);
          const resp: Record<string, unknown> = {
            kind: 'draft',
            draft_id: draftId,
            params: summary.resolvedParams,
            inspection: summary.inspection,
          };
          if (svg) resp.section_svg = svg;
          if (includeRecipe) {
            const raw = parametric.getDraftRecipeJson(draftId);
            if (raw) resp.recipe = JSON.parse(raw);
          }
          return textJson(resp);
        } catch (error) {
          if (error instanceof CadEvalError) {
            return diagnosticError(error.code, error.message, error.details);
          }
          return diagnosticError('draft_expired', error instanceof Error ? error.message : 'Draft inspect failed.');
        }
      }

      const committed = parametric.findParametricObject(objectId);
      if (!committed) {
        return diagnosticError('invalid_recipe', 'Specify draft_id, object_id, or confirmation_id.');
      }
      const resp: Record<string, unknown> = {
        kind: 'committed_object',
        object_id: committed.objectId,
        name: committed.name,
        revision: committed.revision,
        params: committed.params,
        has_conflicts: committed.conflict.hasConflicts,
        inspection: committed.inspection ?? null,
      };
      if (includeRecipe) resp.recipe = JSON.parse(committed.recipeJson);
      return textJson(resp);
    },
  );
}
