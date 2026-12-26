/**
 * The worker side of a project session hosted by the shared Rust core: opens
 * the session from an acknowledged checkpoint, runs each exchange to its
 * reply in order (consuming the commit's effects first), and captures the
 * current state as a checkpoint after every exchange sent before it. The
 * worker serves exactly one incarnation; any failure is reported once and
 * ends it.
 */
import type {
  SessionCheckpoint,
  SessionOpenLimits,
  SessionWorkerReply,
  SessionWorkerRequest,
} from './ProjectSessionWorker';

/** The parts of the project core's WASM module a host uses. */
export interface RustProjectCore {
  readonly ProjectUpload: new (version: number, documentBytes: number, options: Float64Array) => RustProjectUpload;
  readonly ProfileCatalogUpload?: new (
    bytes: number,
    limits: Float64Array,
  ) => {
    append(offset: number, bytes: Uint8Array): void;
    build(collator?: unknown): RustFreed;
    free(): void;
  };
}
interface RustFreed {
  free(): void;
}
interface RustBytes extends RustFreed {
  length(): number;
  read(start: number, count: number): Uint8Array;
}
interface RustProjectUpload extends RustFreed {
  append_document(offset: number, bytes: Uint8Array): void;
  seal_document(): void;
  asset_count(): number;
  begin_asset(position: number): number;
  append_asset(offset: number, bytes: Uint8Array): void;
  finish_asset(): void;
  prepare(): RustFreed;
  open(generation: Float64Array): RustProjectSession;
}
interface RustPrintabilityOverlay extends RustFreed {
  reply(): string;
  bytes(): Uint8Array;
}
interface RustProjectSession extends RustFreed {
  capture_guard(): RustFreed;
  reset_document(guard: RustFreed, document: RustFreed): RustFreed;
  submit(request: string): RustProjectReply | undefined;
  run_next(): RustProjectReply | undefined;
  snapshot(): RustCapturedProject;
  asset(position: number): RustBytes;
  asset_fingerprint(): string;
  audit_printability?(request: string): string;
  audit_printability_with_catalog?(request: string, catalog: RustFreed): string;
  audit_printability_overlay?(request: string): RustPrintabilityOverlay;
  suggest_best_orientations?(request: string): string;
  model_color_usage?(request: string): string;
  support_interface?(request: string): string;
  support_interface_with_catalog?(request: string, catalog: RustFreed): string;
  short_prime_tower?(request: string): string;
  dispose(): void;
}
interface RustProjectReply extends RustFreed {
  wire(): string;
  effects(): RustFreed;
}
interface RustCapturedProject extends RustFreed {
  export_json(maxBytes: number): RustBytes;
  revision(): number;
  hash(): string;
}

/** `contracts/project-host.json`. */
export interface RustHostLayout {
  readonly version: number;
  readonly maxChunkBytes: number;
  readonly options: readonly string[];
}

/** The most document bytes a checkpoint exports. */
const MAX_CHECKPOINT_BYTES = 256 * 1024 * 1024;

/**
 * Returns the worker's message handler. `post` delivers a reply, transferring
 * the listed buffers.
 */
export function hostRustProjectSession(
  core: RustProjectCore,
  layout: RustHostLayout,
  post: (reply: SessionWorkerReply, transfer: Transferable[]) => void,
): (request: SessionWorkerRequest) => void {
  let incarnation: number | undefined;
  let session: RustProjectSession | undefined;
  let loadedCatalog: RustFreed | undefined;
  let failed = false;
  const fail = (message: string) => {
    if (failed) return;
    failed = true;
    try {
      loadedCatalog?.free();
    } catch {
      // ignore
    }
    loadedCatalog = undefined;
    try {
      session?.dispose();
      session?.free();
    } catch {
      // The failure is already being reported.
    }
    session = undefined;
    post({ kind: 'failed', incarnation: incarnation ?? -1, message }, []);
  };
  return (request) => {
    if (failed) return;
    try {
      if (request.kind === 'open') {
        if (session || incarnation !== undefined) return fail('the session is already open');
        incarnation = request.incarnation;
        session = open(core, layout, request.generation, request.limits, request.checkpoint);
        post({ kind: 'opened', incarnation, id: request.id }, []);
        return;
      }
      if (!session || request.incarnation !== incarnation) return fail('a request for another session');
      if (request.kind === 'reset') {
        resetSession(session, core, layout, request.limits, request.checkpoint);
        post({ kind: 'reset', incarnation, id: request.id }, []);
        return;
      }
      if (request.kind === 'exchange') {
        const reply = session.submit(request.text) ?? session.run_next();
        if (!reply) return fail('the session did not answer');
        let text: string;
        try {
          text = reply.wire();
        } catch (error) {
          reply.free();
          throw error;
        }
        // Effects are dispatched before the acknowledgement leaves; taking
        // them consumes the reply.
        reply.effects().free();
        post({ kind: 'exchange', incarnation, id: request.id, text }, []);
        return;
      }
      if (request.kind === 'auditPrintability') {
        if (!session.audit_printability) return fail('audit_printability unavailable in project core');
        const text =
          loadedCatalog && session.audit_printability_with_catalog
            ? session.audit_printability_with_catalog(request.text, loadedCatalog)
            : session.audit_printability(request.text);
        post({ kind: 'auditPrintability', incarnation, id: request.id, text }, []);
        return;
      }
      if (request.kind === 'auditPrintabilityOverlay') {
        if (!session.audit_printability_overlay) return fail('audit_printability_overlay unavailable in project core');
        const overlay = session.audit_printability_overlay(request.text);
        let text: string;
        let bytes: Uint8Array;
        try {
          text = overlay.reply();
          bytes = overlay.bytes();
        } finally {
          overlay.free();
        }
        post({ kind: 'auditPrintabilityOverlay', incarnation, id: request.id, text, bytes }, [bytes.buffer]);
        return;
      }
      if (request.kind === 'suggestBestOrientations') {
        if (!session.suggest_best_orientations) return fail('suggest_best_orientations unavailable in project core');
        const text = session.suggest_best_orientations(request.text);
        post({ kind: 'suggestBestOrientations', incarnation, id: request.id, text }, []);
        return;
      }
      if (request.kind === 'modelColorUsage') {
        if (!session.model_color_usage) return fail('model_color_usage unavailable in project core');
        const text = session.model_color_usage(request.text);
        post({ kind: 'modelColorUsage', incarnation, id: request.id, text }, []);
        return;
      }
      if (request.kind === 'loadCatalog') {
        try {
          if (loadedCatalog) {
            loadedCatalog.free();
            loadedCatalog = undefined;
          }
          if (!core.ProfileCatalogUpload) {
            post({ kind: 'loadCatalog', incarnation, id: request.id, ok: false }, []);
            return;
          }
          const upload = new core.ProfileCatalogUpload(
            request.bytes.byteLength,
            new Float64Array([Math.max(8 << 20, request.bytes.byteLength), 1 << 20, 8 << 20, 64, 64]),
          );
          try {
            for (let offset = 0; offset < request.bytes.byteLength; offset += 65536) {
              upload.append(offset, request.bytes.subarray(offset, offset + 65536));
            }
            const collator = new Intl.Collator('en');
            const decodeUnits = (units: Uint16Array): string => {
              let out = '';
              for (let i = 0; i < units.length; i += 4096) {
                out += String.fromCharCode(...units.subarray(i, i + 4096));
              }
              return out;
            };
            loadedCatalog = upload.build({
              compare: (left: Uint16Array, right: Uint16Array) =>
                collator.compare(decodeUnits(left), decodeUnits(right)),
            });
          } finally {
            upload.free();
          }
          post({ kind: 'loadCatalog', incarnation, id: request.id, ok: true }, []);
        } catch {
          post({ kind: 'loadCatalog', incarnation, id: request.id, ok: false }, []);
        }
        return;
      }
      if (request.kind === 'supportInterface') {
        if (!session.support_interface) return fail('support_interface unavailable in project core');
        const text =
          loadedCatalog && session.support_interface_with_catalog
            ? session.support_interface_with_catalog(request.text, loadedCatalog)
            : session.support_interface(request.text);
        post({ kind: 'supportInterface', incarnation, id: request.id, text }, []);
        return;
      }
      if (request.kind === 'shortPrimeTower') {
        if (!session.short_prime_tower) return fail('short_prime_tower unavailable in project core');
        const text = session.short_prime_tower(request.text);
        post({ kind: 'shortPrimeTower', incarnation, id: request.id, text }, []);
        return;
      }
      const checkpoint = capture(session, layout);
      post(
        { kind: 'checkpoint', incarnation, id: request.id, checkpoint },
        checkpoint.assets.map((bytes) => bytes.buffer),
      );
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    }
  };
}

function buildUpload(
  core: RustProjectCore,
  layout: RustHostLayout,
  limits: SessionOpenLimits,
  checkpoint: SessionCheckpoint,
): RustProjectUpload {
  const document = new TextEncoder().encode(checkpoint.stateJson);
  const options: Record<string, number> = {
    ...limits,
    documentBytes: document.length,
    assets: checkpoint.assets.length,
  };
  const upload = new core.ProjectUpload(
    layout.version,
    document.length,
    Float64Array.from(layout.options.map((name) => options[name])),
  );
  try {
    for (let offset = 0; offset < document.length; offset += layout.maxChunkBytes)
      upload.append_document(offset, document.subarray(offset, offset + layout.maxChunkBytes));
    upload.seal_document();
    if (upload.asset_count() !== checkpoint.assets.length)
      throw new Error('checkpoint assets differ from the document');
    for (const [position, bytes] of checkpoint.assets.entries()) {
      if (upload.begin_asset(position) !== bytes.length) throw new Error('checkpoint asset length differs');
      for (let offset = 0; offset < bytes.length; offset += layout.maxChunkBytes)
        upload.append_asset(offset, bytes.subarray(offset, offset + layout.maxChunkBytes));
      upload.finish_asset();
    }
    return upload;
  } catch (error) {
    upload.free();
    throw error;
  }
}

function open(
  core: RustProjectCore,
  layout: RustHostLayout,
  generation: readonly number[],
  limits: SessionOpenLimits,
  checkpoint: SessionCheckpoint,
): RustProjectSession {
  const upload = buildUpload(core, layout, limits, checkpoint);
  // Opening consumes the upload, whether or not it succeeds.
  return upload.open(Float64Array.from(generation));
}

function resetSession(
  session: RustProjectSession,
  core: RustProjectCore,
  layout: RustHostLayout,
  limits: SessionOpenLimits,
  checkpoint: SessionCheckpoint,
): void {
  const upload = buildUpload(core, layout, limits, checkpoint);
  // prepare() consumes the upload, whether or not it succeeds.
  const document = upload.prepare();
  let guard: RustFreed | undefined;
  let effects: RustFreed | undefined;
  try {
    guard = session.capture_guard();
    effects = session.reset_document(guard, document);
  } finally {
    effects?.free();
    guard?.free();
    document.free();
  }
}

function capture(session: RustProjectSession, layout: RustHostLayout): SessionCheckpoint {
  const read = (bytes: RustBytes) => {
    const out = new Uint8Array(bytes.length());
    for (let offset = 0; offset < out.length; offset += layout.maxChunkBytes)
      out.set(bytes.read(offset, Math.min(layout.maxChunkBytes, out.length - offset)), offset);
    return out;
  };
  const snapshot = session.snapshot();
  try {
    const exported = snapshot.export_json(MAX_CHECKPOINT_BYTES);
    let stateJson: string;
    try {
      stateJson = new TextDecoder('utf-8', { fatal: true }).decode(read(exported));
    } finally {
      exported.free();
    }
    const declared = (JSON.parse(stateJson) as { sourceAssets: readonly unknown[] }).sourceAssets.length;
    const assets = Array.from({ length: declared }, (_, position) => {
      const asset = session.asset(position);
      try {
        return read(asset);
      } finally {
        asset.free();
      }
    });
    return {
      revision: snapshot.revision(),
      semanticHash: snapshot.hash(),
      assetFingerprint: session.asset_fingerprint(),
      stateJson,
      assets,
    };
  } finally {
    snapshot.free();
  }
}
