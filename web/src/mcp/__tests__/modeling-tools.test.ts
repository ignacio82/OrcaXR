import assert from 'node:assert/strict';
import { ActionContext } from '../../actions/ActionContext';
import type { ExternalModelImportInvocation, ExternalModelImportOutcome } from '../../actions/ActionRegistry';
import { buildRegistry } from '../../actions/catalog';
import { UiState } from '../../actions/UiState';
import type { OrcaWorkspace } from '../../workspace/OrcaWorkspace';
import type { McpToolHandler, McpToolHost, McpToolInputSchema } from '../McpToolHost';
import {
  createCadWorkerParametricBackend,
  isParametricDisabledByQuery,
  MAX_PARAMETRIC_SVG_BYTES,
  MAX_WEBMCP_INLINE_IMPORT_BYTES,
  registerModelingTools,
  WebParametricOverrideCoordinator,
  type WebCommittedParametricObject,
  type WebParametricBackend,
} from '../ModelingTools';
import { CadEvalError, CadWorkerClient, type CadDraftSummary, type CadWorkerLike } from '../../cad/CadWorkerClient';

class FakeToolHost implements McpToolHost {
  readonly tools = new Map<string, { description: string; inputSchema: McpToolInputSchema; handler: McpToolHandler }>();

  registerTool(name: string, description: string, inputSchema: McpToolInputSchema, handler: McpToolHandler): void {
    this.tools.set(name, { description, inputSchema, handler });
  }

  async call(
    name: string,
    args: Record<string, unknown>,
  ): Promise<{ isError?: boolean; json: Record<string, unknown> }> {
    const tool = this.tools.get(name);
    assert.ok(tool, `tool ${name} should be registered`);
    const result = (await tool.handler(args)) as { content: Array<{ text: string }>; isError?: boolean };
    return { isError: result.isError, json: JSON.parse(result.content[0].text) as Record<string, unknown> };
  }
}

function makeHarness(
  onImport: (req: ExternalModelImportInvocation) => Promise<ExternalModelImportOutcome>,
  stagedFiles: Record<string, { filename: string; bytes: Uint8Array }> = {},
) {
  const registry = buildRegistry();
  const ui = new UiState();
  const fakeWorkspace = {
    importExternalModelForAutomation: onImport,
  } as unknown as OrcaWorkspace;
  const actionContext = new ActionContext(fakeWorkspace, ui, registry);
  const host = new FakeToolHost();
  registerModelingTools(host, registry, actionContext, {
    resolveStagedFile: (id) => stagedFiles[id] ?? null,
  });
  return { host, registry, ui };
}

// 1. Rejects raw host paths, path traversal, and > 700 KiB inline payloads
{
  const { host } = makeHarness(async () => {
    throw new Error('should not invoke import');
  });

  const rawPath = await host.call('model_import', { uri: '/etc/passwd' });
  assert.equal(rawPath.isError, true);
  assert.equal(rawPath.json.error, 'raw_host_path_forbidden');

  const fileUri = await host.call('model_import', { uri: 'file:///Users/a/part.stl' });
  assert.equal(fileUri.isError, true);
  assert.equal(fileUri.json.error, 'raw_host_path_forbidden');

  const traversal = await host.call('model_import', {
    filename: '../part.stl',
    data_base64: btoa('solid x'),
  });
  assert.equal(traversal.isError, true);
  assert.equal(traversal.json.error, 'raw_host_path_forbidden');

  const oversized = await host.call('model_import', {
    filename: 'big.stl',
    data_base64: 'A'.repeat(Math.ceil(((MAX_WEBMCP_INLINE_IMPORT_BYTES + 64) * 4) / 3)),
  });
  assert.equal(oversized.isError, true);
  assert.equal(oversized.json.error, 'payload_too_large');
}

// 2. Routes STEP through ActionRegistry and surfaces step_converter_unavailable cleanly
{
  const { host } = makeHarness(async () => {
    const err = new Error('STEP requires a native converter');
    (err as Error & { code?: string }).code = 'step_converter_unavailable';
    throw err;
  });

  const reply = await host.call('model_import', {
    filename: 'bracket.step',
    data_base64: btoa('ISO-10303-21;\nEND-ISO-10303-21;\n'),
  });
  assert.equal(reply.isError, true);
  assert.equal(reply.json.error, 'step_converter_unavailable');
}

// 3. Imports staged browser file handle, classifies, emits unitless STL < 1 mm and bed-overflow warnings
{
  let importedName = '';
  const { host } = makeHarness(
    async (req) => {
      importedName = req.filename;
      return {
        objectIds: ['obj-stl-1'],
        classification: 'static_mesh',
        editableParams: false,
        maxDimensionMm: 0.4,
        minDimensionMm: 0.1,
        bedWidthMm: 250,
        bedDepthMm: 250,
        bedHeightMm: 250,
        notices: [],
        printability: { fits_build_volume: true },
      };
    },
    {
      'staged-1': {
        filename: 'tiny_meter_part.stl',
        bytes: new TextEncoder().encode('solid x\nendsolid x\n'),
      },
    },
  );

  const reply = await host.call('model_import', { uri: 'staged-1' });
  assert.equal(reply.isError, undefined);
  assert.equal(importedName, 'tiny_meter_part.stl');
  assert.equal(reply.json.status, 'imported');
  assert.equal(reply.json.object_id, 'obj-stl-1');
  assert.equal(reply.json.classification, 'static_mesh');
  assert.equal(reply.json.editable_params, false);
  const warnings = reply.json.warnings as string[];
  assert.ok(
    warnings.some((w) => w.includes('smaller than 1 mm')),
    `expected <1mm warning, got ${warnings}`,
  );
}

// 4. Bed overflow warning for oversized unitless OBJ
{
  const { host } = makeHarness(async () => ({
    objectIds: ['obj-huge-1'],
    classification: 'static_mesh',
    editableParams: false,
    maxDimensionMm: 450,
    minDimensionMm: 2.0,
    bedWidthMm: 250,
    bedDepthMm: 250,
    bedHeightMm: 250,
    notices: [],
    printability: { fits_build_volume: false },
  }));

  const reply = await host.call('model_import', {
    filename: 'huge.obj',
    data_base64: btoa('v 0 0 0\nv 450 0 0\nv 0 450 0\nf 1 2 3\n'),
  });
  assert.equal(reply.isError, undefined);
  const warnings = reply.json.warnings as string[];
  assert.ok(
    warnings.some((w) => w.includes('exceeds build volume')),
    `expected bed overflow warning, got ${warnings}`,
  );
}

// 5. Query-flag degradation (?parametric=off and ?project-core=typescript)
{
  assert.equal(isParametricDisabledByQuery('').disabled, false);
  assert.equal(isParametricDisabledByQuery('?parametric=off').disabled, true);
  assert.equal(isParametricDisabledByQuery('?project-core=typescript').disabled, true);
}

// 6. Full 5-tool WebMCP parametric suite: draft -> LRU eviction -> inspect (SVG cap) -> commit -> update -> conflicts -> override TTL & staleness
{
  let nowMs = 5_000;
  const overrides = new WebParametricOverrideCoordinator({ clockMs: () => nowMs, ttlMs: 60_000 });
  const fakeWorker: CadWorkerLike = {
    onmessage: null,
    onerror: null,
    postMessage(req) {
      if (req.kind === 'eval' || req.kind === 'inspect') {
        const summary: CadDraftSummary = {
          draftId: req.draftId,
          recipeHash: `hash-${req.draftId}`,
          resolvedParams: { width: 40, wall: 2.5 },
          nodeIdTable: ['base'],
          inspection: {
            boundsMinMm: [0, 0, 0],
            boundsMaxMm: [40, 30, 20],
            sizeMm: [40, 30, 20],
            totalVolumeMm3: 24000,
            totalTriangles: 12,
            totalBedContactAreaMm2: 1200,
            bodies: [],
            pairwiseClearances: [],
          },
          evalStepsUsed: 2,
          sectionSvg:
            req.sectionZMm !== null && req.sectionZMm !== undefined
              ? '<svg viewBox="0 0 10 10"><path d="M0 0L10 10"/></svg>'
              : null,
        };
        queueMicrotask(() => {
          this.onmessage?.({ data: { id: req.id, kind: 'json', text: JSON.stringify(summary) } } as MessageEvent);
        });
      }
    },
    terminate() {},
  };
  const cadClient = new CadWorkerClient({ workerFactory: () => fakeWorker, idleTeardownMs: 0 });
  let parametricEnabled = true;
  const liveBackend = createCadWorkerParametricBackend({
    client: cadClient,
    isEnabled: () => parametricEnabled,
    disabledReason: () => 'Disabled via ?parametric=off',
  });

  const registry = buildRegistry();
  const ui = new UiState();
  const actionContext = new ActionContext({} as unknown as OrcaWorkspace, ui, registry);
  const host = new FakeToolHost();
  registerModelingTools(host, registry, actionContext, {
    parametricBackend: liveBackend,
    overrideCoordinator: overrides,
  });

  const sampleRecipe = {
    schemaVersion: 1,
    name: 'Web Bracket',
    params: {
      width: { default: 40, min: 10, max: 120 },
      wall: { default: 2.5, min: 1.0, max: 10.0 },
    },
    nodes: [{ id: 'base', op: 'box', size: ['width', 30, 20] }],
    outputs: [{ bodyTag: 'body', node: 'base' }],
  };

  // Evaluate 5 distinct drafts -> 1st draft evicted by 4-draft LRU -> model_commit returns draft_expired
  for (let i = 1; i <= 5; i += 1) {
    const res = await host.call('model_draft', { recipe: sampleRecipe, draft_id: `d-${i}` });
    assert.equal(res.isError, undefined);
    assert.equal(res.json.authority, 'browser-wasm');
  }
  const evictedCommit = await host.call('model_commit', { draft_id: 'd-1' });
  assert.equal(evictedCommit.isError, true);
  assert.equal(evictedCommit.json.error, 'draft_expired');

  // Inspect active draft with Z-section SVG
  const inspected = await host.call('model_inspect', { draft_id: 'd-5', section_z_mm: 4.0 });
  assert.equal(inspected.isError, undefined);
  assert.ok(String(inspected.json.section_svg).startsWith('<svg'));

  // Commit active draft
  const committed = await host.call('model_commit', { draft_id: 'd-5', base_revision: 1 });
  assert.equal(committed.isError, undefined);
  const objId = String(committed.json.object_id);

  // Disabled gate returns parametric_disabled
  parametricEnabled = false;
  const disabledDraft = await host.call('model_draft', { recipe: sampleRecipe });
  assert.equal(disabledDraft.isError, true);
  assert.equal(disabledDraft.json.error, 'parametric_disabled');
  parametricEnabled = true;

  // Conflict policy + override coordinator (max-1, 60 s TTL, SVG > 64 KiB stripping, stale paintHash)
  let conflictRev = 5;
  let committedObj: WebCommittedParametricObject | undefined = {
    objectId: objId,
    name: 'Painted Bracket',
    revision: conflictRev,
    recipeJson: JSON.stringify(sampleRecipe),
    params: { width: 40, wall: 2.5 },
    paramBounds: { width: { min: 10, max: 120 }, wall: { min: 1, max: 10 } },
    conflict: {
      hasConflicts: true,
      paintedChannels: ['color', 'seam'],
      paintedTriangleCount: 22,
      modifiedBodyTags: [],
      missingBodyTags: [],
      addedNonParametricVolumes: [],
      paintHash: 'paint-h1',
    },
  };
  const conflictBackend: WebParametricBackend = {
    isParametricEnabled: () => true,
    currentRevision: () => conflictRev,
    async evaluateDraft(draftId) {
      return {
        draftId,
        recipeHash: 'h',
        resolvedParams: { width: 40, wall: 3.5 },
        nodeIdTable: ['base'],
        inspection: {
          boundsMinMm: [0, 0, 0],
          boundsMaxMm: [40, 30, 20],
          sizeMm: [40, 30, 20],
          totalVolumeMm3: 24000,
          totalTriangles: 12,
          totalBedContactAreaMm2: 1200,
          bodies: [],
          pairwiseClearances: [],
        },
        evalStepsUsed: 2,
        sectionSvg: '<svg>' + 'x'.repeat(MAX_PARAMETRIC_SVG_BYTES + 200) + '</svg>',
      };
    },
    async inspectDraft(draftId) {
      return this.evaluateDraft(draftId, '{}');
    },
    getDraftRecipeJson: () => JSON.stringify(sampleRecipe),
    findParametricObject: () => committedObj,
    async commitDraft({ targetObjectId }) {
      conflictRev += 1;
      return { objectId: targetObjectId ?? 'forked-1', revision: conflictRev };
    },
    async detachParametricObject(id) {
      committedObj = undefined;
      conflictRev += 1;
      return { objectId: id, revision: conflictRev, detached: true };
    },
    auditDraftPrintability: () => ({ fits_build_volume: true }),
  };

  const host2 = new FakeToolHost();
  registerModelingTools(host2, registry, actionContext, {
    parametricBackend: conflictBackend,
    overrideCoordinator: overrides,
  });

  // Oversized SVG (> 64 KiB) omitted cleanly
  const bigSvgInspect = await host2.call('model_inspect', { draft_id: 'any', section_z_mm: 2 });
  assert.equal(bigSvgInspect.isError, undefined);
  assert.equal(bigSvgInspect.json.section_svg, undefined);

  // Refuse on conflict
  const refused = await host2.call('model_update_params', { object_id: objId, deltas: { wall: 1 } });
  assert.equal(refused.isError, true);
  assert.equal(refused.json.error, 'paint_or_edit_conflict');

  // Fork succeeds
  const forked = await host2.call('model_update_params', {
    object_id: objId,
    deltas: { wall: 1 },
    conflict_policy: 'fork_new_object',
  });
  assert.equal(forked.isError, undefined);
  assert.equal(forked.json.status, 'forked');

  // request_override -> max-1 busy -> read-only poll -> stale paintHash rejection -> TTL expiry
  const req1 = await host2.call('model_update_params', {
    object_id: objId,
    deltas: { wall: 1 },
    conflict_policy: 'request_override',
  });
  assert.equal(req1.isError, undefined);
  const confId = String(req1.json.confirmation_id);

  const reqBusy = await host2.call('model_update_params', {
    object_id: objId,
    deltas: { wall: 1 },
    conflict_policy: 'request_override',
  });
  assert.equal(reqBusy.isError, true);
  assert.equal(reqBusy.json.error, 'confirmation_busy');

  const pollPending = await host2.call('model_inspect', { confirmation_id: confId });
  assert.equal(pollPending.json.status, 'pending');

  const staleResolved = await overrides.resolveFromHumanUi(
    confId,
    'overwrite',
    conflictRev,
    'paint-h2-drifted',
    async () => objId,
  );
  assert.equal(staleResolved?.status, 'stale');

  // Request again and advance clock past 60 s TTL
  const reqTtl = await host2.call('model_update_params', {
    object_id: objId,
    deltas: { wall: 1 },
    conflict_policy: 'request_override',
  });
  const confTtl = String(reqTtl.json.confirmation_id);
  nowMs += 61_000;
  const pollExpired = await host2.call('model_inspect', { confirmation_id: confTtl });
  assert.equal(pollExpired.json.status, 'expired');

  // Explicit detach_parametric
  const detached = await host2.call('model_update_params', {
    object_id: objId,
    deltas: { wall: 1 },
    conflict_policy: 'detach_parametric',
  });
  assert.equal(detached.isError, undefined);
  assert.equal(detached.json.status, 'detached');
  assert.ok(CadEvalError);
  cadClient.dispose();
}

console.log('modeling-tools tests passed');
