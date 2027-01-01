/**
 * Dynamically imported Live 3D Print Twin controller for Web DOM & WebXR.
 *
 * Shares `LivePrintPlanController`'s dedicated live-printer worker (`v4` protocol),
 * manages the bounded `<= 16`-job `localStorage` exclusion stop-layer LRU journal,
 * drives the 4 Hz `NeedBytes` pull loop, and projects read-only status for WebMCP
 * `get_live_twin_status` and `Diagnostics.Printer.liveTwinMode`.
 */
import type * as THREE from 'three';
import type { LivePrintPlanController, LivePrintPlanSummary } from '../../printer/LivePrintPlanController';
import { LiveTwinSurface, type MotionSample } from './LiveTwinSurface';

const JOURNAL_KEY = 'orcaxr.liveTwin.exclusionJournal.v1';
const MAX_JOURNAL_JOBS = 16;

export interface LiveTwinPieceStatus {
  readonly id: number;
  readonly name: string;
  readonly excluded: boolean;
  readonly stopLayer: number;
}

export interface LiveTwinStatusSnapshot {
  readonly active: boolean;
  readonly mode: 'off' | 'live' | 'timeMachine';
  readonly liveLayer: number;
  readonly totalLayers: number;
  readonly targetLayer: number;
  readonly activePhysicalHead: number | null;
  readonly trackerState: 'printing' | 'toolchange' | 'paused' | 'error' | 'complete' | 'desync';
  readonly excludedObjects: readonly string[];
  readonly selectedPiece: LiveTwinPieceStatus | null;
  readonly preWindowTruncated: boolean;
  readonly lowerLayersSimplified: boolean;
  readonly warning: string | null;
}

export interface LiveTwinControllerOptions {
  readonly parent: THREE.Object3D;
  readonly planController: LivePrintPlanController;
  readonly getCursorJson: () => string | null;
  readonly readSlice: (startByte: number, length: number) => Promise<ArrayBuffer>;
  readonly getPaletteJson: () => string;
  readonly getHeadTelemetry: () => { readonly tempC: number; readonly headCount: number; readonly activeHead: number };
  readonly isDemoMode?: () => boolean;
  readonly onStateChange?: (state: LiveTwinStatusSnapshot) => void;
}

interface JournalRecord {
  readonly key: string;
  readonly stops: Record<string, number>;
}

function loadExclusionJournal(jobKey: string): Record<string, number> {
  try {
    const raw = globalThis.localStorage?.getItem(JOURNAL_KEY);
    if (!raw) return {};
    const list = JSON.parse(raw) as JournalRecord[];
    return list.find((r) => r.key === jobKey)?.stops ?? {};
  } catch {
    return {};
  }
}

function recordExclusionJournal(jobKey: string, objectName: string, stopLayer: number): void {
  if (!jobKey || !objectName || stopLayer <= 0) return;
  try {
    const raw = globalThis.localStorage?.getItem(JOURNAL_KEY);
    const list: JournalRecord[] = raw ? (JSON.parse(raw) as JournalRecord[]) : [];
    const existing = list.find((r) => r.key === jobKey);
    const stops = { ...(existing?.stops ?? {}), [objectName]: stopLayer };
    const next = [...list.filter((r) => r.key !== jobKey), { key: jobKey, stops }].slice(-MAX_JOURNAL_JOBS);
    globalThis.localStorage?.setItem(JOURNAL_KEY, JSON.stringify(next));
  } catch {
    // Storage quota or private browsing; non-fatal.
  }
}

export class LiveTwinController {
  readonly surface: LiveTwinSurface;
  private sessionId: number | null = null;
  private jobKey = '';
  private pieces: LiveTwinPieceStatus[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private advancing = false;
  private state: LiveTwinStatusSnapshot = {
    active: false,
    mode: 'off',
    liveLayer: 1,
    totalLayers: 1,
    targetLayer: 1,
    activePhysicalHead: null,
    trackerState: 'printing',
    excludedObjects: [],
    selectedPiece: null,
    preWindowTruncated: false,
    lowerLayersSimplified: false,
    warning: null,
  };

  constructor(private readonly options: LiveTwinControllerOptions) {
    this.surface = new LiveTwinSurface(options.parent);
  }

  getStatus(): LiveTwinStatusSnapshot {
    return this.state;
  }

  /** Opens a Live Twin session on an already-finished `planId` in the shared worker. */
  async open(
    planId: number,
    summary: LivePrintPlanSummary,
    jobKey: string,
    bedCenterXMm = 135,
    bedCenterYMm = 135,
    worldScale = 1,
    excludedNames: readonly string[] = [],
  ): Promise<void> {
    await this.close();
    this.jobKey = jobKey;
    this.surface.setBedConfig(bedCenterXMm, bedCenterYMm, worldScale);
    this.surface.setLayerZMm(summary.layerZMm);

    const sessionId = await this.options.planController.openTwinSession(planId, this.options.getPaletteJson());
    this.sessionId = sessionId;

    const journal = this.options.isDemoMode?.() ? {} : loadExclusionJournal(jobKey);
    const excludedSet = new Set(excludedNames);
    this.pieces = summary.objects.map((o) => {
      const excluded = excludedSet.has(o.name);
      const stopLayer = journal[o.name] ?? 0;
      if (excluded) this.surface.exclusion.setExcluded(o.id, true, stopLayer);
      return { id: o.id, name: o.name, excluded, stopLayer };
    });

    const ghost = await this.options.planController.getTwinPacket(sessionId, 'ghost', { maxVerts: 0 });
    if (ghost) this.surface.uploadGhostPacket(ghost);
    const prisms = await this.options.planController.getTwinPacket(sessionId, 'prisms');
    if (prisms) this.surface.uploadExcludePrisms(prisms);
    this.surface.applyExclusionMask();
    this.surface.setVisible(true);

    this.setState({
      active: true,
      mode: 'live',
      liveLayer: 1,
      totalLayers: Math.max(1, summary.totalLayers),
      targetLayer: 1,
      activePhysicalHead: null,
      trackerState: 'printing',
      excludedObjects: this.pieces.filter((p) => p.excluded).map((p) => p.name),
      selectedPiece: null,
      preWindowTruncated: false,
      lowerLayersSimplified: false,
      warning: null,
    });

    this.timer = setInterval(() => void this.tick(), 250);
    void this.tick();
  }

  async close(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    const id = this.sessionId;
    this.sessionId = null;
    this.surface.setVisible(false);
    this.surface.clearGeometry();
    if (id !== null) {
      await this.options.planController.closeTwinSession(id);
    }
    this.setState({
      ...this.state,
      active: false,
      mode: 'off',
      selectedPiece: null,
      preWindowTruncated: false,
      lowerLayersSimplified: false,
      warning: null,
    });
  }

  /** Called every WebGL/XR animation frame to interpolate the nozzle and toolheads with zero Worker round trips. */
  stepFrame(nowS = performance.now() / 1e3): void {
    if (!this.state.active || this.state.mode === 'timeMachine') return;
    const t = this.options.getHeadTelemetry();
    this.surface.stepFrame(t.tempC, t.headCount, t.activeHead, nowS);
  }

  async scrubToLayer(targetLayer: number): Promise<void> {
    if (this.sessionId === null) return;
    const clamped = Math.min(this.state.totalLayers, Math.max(1, Math.round(targetLayer)));
    if (clamped > this.state.liveLayer) {
      const zMm = this.surface.exclusion ? null : null;
      void zMm;
      this.surface.applyTimeMachine({
        cutoffChunkId: null,
        cutoffIndexCount: 0,
        preWindowOnly: false,
        ghostClipZMm: clamped * 0.2,
        slicePlaneZMm: clamped * 0.2,
      });
      this.setState({ ...this.state, mode: 'timeMachine', targetLayer: clamped, preWindowTruncated: false });
      return;
    }
    const raw = await this.options.planController.layerCutoffTwinSession(this.sessionId, clamped);
    const parsed = JSON.parse(raw) as
      { kind: 'inWindow'; chunkId: number; indexCount: number } | { kind: 'preWindow'; zMm: number };
    if (parsed.kind === 'preWindow') {
      this.surface.applyTimeMachine({
        cutoffChunkId: null,
        cutoffIndexCount: 0,
        preWindowOnly: true,
        ghostClipZMm: parsed.zMm,
        slicePlaneZMm: parsed.zMm,
      });
      this.setState({ ...this.state, mode: 'timeMachine', targetLayer: clamped, preWindowTruncated: true });
    } else {
      this.surface.applyTimeMachine({
        cutoffChunkId: parsed.chunkId,
        cutoffIndexCount: parsed.indexCount,
        preWindowOnly: false,
        ghostClipZMm: null,
        slicePlaneZMm: null,
      });
      this.setState({ ...this.state, mode: 'timeMachine', targetLayer: clamped, preWindowTruncated: false });
    }
  }

  returnToLive(): void {
    this.surface.timeline.reset();
    this.surface.applyTimeMachine({
      cutoffChunkId: null,
      cutoffIndexCount: 0,
      preWindowOnly: false,
      ghostClipZMm: null,
      slicePlaneZMm: null,
    });
    this.setState({
      ...this.state,
      mode: 'live',
      targetLayer: this.state.liveLayer,
      preWindowTruncated: false,
    });
  }

  async pickRay(ray: THREE.Ray): Promise<LiveTwinPieceStatus | null> {
    if (this.sessionId === null) return null;
    const { originMm, dirMm } = this.surface.worldRayToPrinterMm(ray);
    const objId = await this.options.planController.pickTwinPrism(this.sessionId, originMm, dirMm);
    const piece = objId >= 0 ? (this.pieces.find((p) => p.id === objId) ?? null) : null;
    this.setState({ ...this.state, selectedPiece: piece });
    return piece;
  }

  recordConfirmedExclusion(objectName: string): void {
    const stopLayer = Math.max(1, this.state.liveLayer);
    if (!this.options.isDemoMode?.()) {
      recordExclusionJournal(this.jobKey, objectName, stopLayer);
    }
    this.pieces = this.pieces.map((p) => (p.name === objectName ? { ...p, excluded: true, stopLayer } : p));
    const hit = this.pieces.find((p) => p.name === objectName);
    if (hit) {
      this.surface.exclusion.setExcluded(hit.id, true, stopLayer);
      this.surface.applyExclusionMask();
    }
    this.setState({
      ...this.state,
      excludedObjects: this.pieces.filter((p) => p.excluded).map((p) => p.name),
      selectedPiece: this.state.selectedPiece?.name === objectName ? (hit ?? null) : this.state.selectedPiece,
    });
  }

  private async tick(): Promise<void> {
    if (this.advancing || this.sessionId === null) return;
    const cursorJson = this.options.getCursorJson();
    if (!cursorJson) return;
    this.advancing = true;
    try {
      const sid = this.sessionId;
      let pulls = 0;
      let ready: {
        delta: MotionSample;
        dirtyChunks: number[];
        evictedChunks: number[];
      } | null = null;
      while (pulls < 8 && this.sessionId === sid) {
        const res = await this.options.planController.advanceTwinSession(sid, cursorJson);
        const parsed = JSON.parse(res) as
          | { kind: 'needBytes'; startByte: number; len: number }
          | { kind: 'ready'; delta: MotionSample; dirtyChunks: number[]; evictedChunks: number[] };
        if (parsed.kind === 'needBytes') {
          const buf = await this.options.readSlice(parsed.startByte, parsed.len);
          await this.options.planController.pushTwinWindow(sid, parsed.startByte, buf);
          pulls += 1;
          continue;
        }
        ready = parsed;
        break;
      }
      if (!ready || this.sessionId !== sid) return;
      this.surface.timeline.push(ready.delta);
      for (const ev of ready.evictedChunks) this.surface.evictRibbonChunk(ev);
      for (const dirty of ready.dirtyChunks) {
        const pkt = await this.options.planController.getTwinPacket(sid, 'ribbonChunk', { chunkId: dirty });
        if (pkt && this.sessionId === sid) this.surface.uploadRibbonChunk(pkt);
      }
      this.setState({
        ...this.state,
        liveLayer: Math.max(1, ready.delta.liveLayer),
        targetLayer: this.state.mode === 'timeMachine' ? this.state.targetLayer : Math.max(1, ready.delta.liveLayer),
        activePhysicalHead: ready.delta.activePhysicalHead >= 0 ? ready.delta.activePhysicalHead : null,
        trackerState: ready.delta.state as LiveTwinStatusSnapshot['trackerState'],
        lowerLayersSimplified: this.state.lowerLayersSimplified || ready.evictedChunks.length > 0,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.setState({ ...this.state, warning: msg });
    } finally {
      this.advancing = false;
    }
  }

  private setState(next: LiveTwinStatusSnapshot): void {
    this.state = next;
    this.options.onStateChange?.(next);
  }

  dispose(): void {
    void this.close();
    this.surface.dispose();
  }
}

export interface LiveTwinOpenBundle {
  readonly controller: LiveTwinController;
  readonly planController: LivePrintPlanController;
  readonly planId: number;
  readonly blob: Blob;
}

/**
 * Feeds `fileBlob` in 256 KiB slices into `LivePrintPlanController` and opens
 * `LiveTwinController` inside the lazy Live Twin chunk (keeping `main.ts` lean).
 */
export async function openLiveTwinBundle(args: {
  fileBlob: Blob;
  existingPlanCtrl: LivePrintPlanController | null;
  existingController: LiveTwinController | null;
  parent: THREE.Object3D;
  jobKey: string;
  scale: number;
  getCursorJson: () => string | null;
  getPaletteJson: () => string;
  getHeadTelemetry: () => { tempC: number; headCount: number; activeHead: number };
  onStateChange: (state: LiveTwinStatusSnapshot) => void;
}): Promise<LiveTwinOpenBundle> {
  const { LivePrintPlanController: PlanCtrlCtor } = await import('../../printer/LivePrintPlanController');
  const planController = args.existingPlanCtrl ?? new PlanCtrlCtor();
  const planId = await planController.openPlan(args.fileBlob.size);
  const chunkBytes = 256 * 1024;
  for (let off = 0; off < args.fileBlob.size; off += chunkBytes) {
    const slice = await args.fileBlob.slice(off, Math.min(args.fileBlob.size, off + chunkBytes)).arrayBuffer();
    await planController.pushChunk(planId, new Uint8Array(slice), true);
  }
  const summary = await planController.finishPlan(planId);
  let activeBlob: Blob | null = args.fileBlob;
  const controller =
    args.existingController ??
    new LiveTwinController({
      parent: args.parent,
      planController,
      getCursorJson: args.getCursorJson,
      readSlice: async (startByte, len) =>
        activeBlob ? activeBlob.slice(startByte, startByte + len).arrayBuffer() : new ArrayBuffer(0),
      getPaletteJson: args.getPaletteJson,
      getHeadTelemetry: args.getHeadTelemetry,
      onStateChange: args.onStateChange,
    });
  activeBlob = args.fileBlob;
  await controller.open(planId, summary, args.jobKey, 135, 135, args.scale);
  return { controller, planController, planId, blob: args.fileBlob };
}
