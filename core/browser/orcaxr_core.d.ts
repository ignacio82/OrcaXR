/* tslint:disable */
/* eslint-disable */

/**
 * Own in a task worker. wasm-bindgen copies each input chunk and each output
 * packet; callers transfer the resulting owned buffer, never a borrowed view.
 */
export class GcodeSession {
    free(): void;
    [Symbol.dispose](): void;
    append(offset: number, units: Uint16Array): void;
    constructor(version: number, source_units: number, options: string);
    page(start: number, count: number): string;
    seal(): string;
    /**
     * The totals the sealed artifact states and the preview panel's wording
     * of them, as JSON `{summary, text}`.
     */
    summary(): string;
    /**
     * Case-insensitive line search over the sealed source, bounded by `limit`.
     */
    textSearch(query: Uint16Array, limit: number): string;
    /**
     * Readable source lines with the browser viewer's clamping; JSON text is
     * UTF-16 code units. Non-finite or nonpositive counts return no lines.
     */
    textWindow(from: number, count: number): string;
    /**
     * File → Export Toolpaths as OBJ… of the sealed source: the browser's
     * `exportToolpathsToObj` file, whole (the browser holds it whole too).
     */
    toolpathObj(): Uint8Array;
    view(request: string): Uint8Array;
    /**
     * Opt-in Wave Overhangs confirmation scan over the sealed source.
     */
    waveScan(): string;
    whole(): Uint8Array;
    window(first: number, last: number): Uint8Array;
}

/**
 * Streaming single-pass G-code plan builder and query owner for live print telemetry.
 */
export class LivePrintPlan {
    free(): void;
    [Symbol.dispose](): void;
    close(): void;
    finish(): string;
    layerAtFilamentMm(filament_used_mm: number): number;
    constructor(file_size: number);
    prepareExcludePrisms(): Uint8Array;
    prepareGhost(max_verts: number): Uint8Array;
    push(bytes: Uint8Array): void;
    queryLive(file_position: number, print_duration_s: number, progress: number, speed_factor: number, active_tool_map_json: string): string;
}

/**
 * Standalone streaming UTF-8 causal 2.5D heightmap & 3-bucket macro verifier
 * for Short Prime Tower (No Sparse Layers). Callers push <= 64 KiB UTF-8 chunks.
 */
export class ShortTowerVerifier {
    free(): void;
    [Symbol.dispose](): void;
    finish(): string;
    constructor(envelope_json: string);
    pushUtf8(bytes: Uint8Array): void;
}

/**
 * Pure streaming offline ribbon exporter for growth-video generation (Wave 5).
 */
export class TwinExporter {
    free(): void;
    [Symbol.dispose](): void;
    close(): void;
    finish(): number;
    constructor(palette_json: string, max_segments: number);
    push(bytes: Uint8Array): void;
    takeChunk(chunk_index: number): Uint8Array | undefined;
}

/**
 * Windowed Live 3D Print Twin session bound to a shared `Arc<LivePrintPlan>`.
 */
export class TwinSession {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    advance(cursor_json: string): string;
    close(): void;
    static fromPlan(plan: LivePrintPlan, palette_json: string): TwinSession;
    layerCutoff(target_layer: number): string;
    pickPrism(ray_origin: Float32Array, ray_dir: Float32Array): number;
    prepareExcludePrisms(): Uint8Array;
    prepareGhost(max_verts: number): Uint8Array;
    prepareRibbonChunk(chunk_id: number): Uint8Array;
    pushWindow(start_byte: number, chunk: Uint8Array): void;
    setPalette(palette_json: string): void;
}

export function core_info(): string;

export function evaluate(request: string): string;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_gcodesession_free: (a: number, b: number) => void;
    readonly __wbg_liveprintplan_free: (a: number, b: number) => void;
    readonly __wbg_shorttowerverifier_free: (a: number, b: number) => void;
    readonly __wbg_twinexporter_free: (a: number, b: number) => void;
    readonly __wbg_twinsession_free: (a: number, b: number) => void;
    readonly core_info: () => [number, number];
    readonly evaluate: (a: number, b: number) => [number, number];
    readonly gcodesession_append: (a: number, b: number, c: number, d: number) => [number, number];
    readonly gcodesession_new: (a: number, b: number, c: number, d: number) => [number, number, number];
    readonly gcodesession_page: (a: number, b: number, c: number) => [number, number, number, number];
    readonly gcodesession_seal: (a: number) => [number, number, number, number];
    readonly gcodesession_summary: (a: number) => [number, number, number, number];
    readonly gcodesession_textSearch: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly gcodesession_textWindow: (a: number, b: number, c: number) => [number, number, number, number];
    readonly gcodesession_toolpathObj: (a: number) => [number, number, number, number];
    readonly gcodesession_view: (a: number, b: number, c: number) => [number, number, number, number];
    readonly gcodesession_waveScan: (a: number) => [number, number, number, number];
    readonly gcodesession_whole: (a: number) => [number, number, number, number];
    readonly gcodesession_window: (a: number, b: number, c: number) => [number, number, number, number];
    readonly liveprintplan_close: (a: number) => void;
    readonly liveprintplan_finish: (a: number) => [number, number, number, number];
    readonly liveprintplan_layerAtFilamentMm: (a: number, b: number) => [number, number, number];
    readonly liveprintplan_new: (a: number) => [number, number, number];
    readonly liveprintplan_prepareExcludePrisms: (a: number) => [number, number, number, number];
    readonly liveprintplan_prepareGhost: (a: number, b: number) => [number, number, number, number];
    readonly liveprintplan_push: (a: number, b: number, c: number) => [number, number];
    readonly liveprintplan_queryLive: (a: number, b: number, c: number, d: number, e: number, f: number, g: number) => [number, number, number, number];
    readonly shorttowerverifier_finish: (a: number) => [number, number, number, number];
    readonly shorttowerverifier_new: (a: number, b: number) => [number, number, number];
    readonly shorttowerverifier_pushUtf8: (a: number, b: number, c: number) => [number, number];
    readonly twinexporter_close: (a: number) => void;
    readonly twinexporter_finish: (a: number) => [number, number, number];
    readonly twinexporter_new: (a: number, b: number, c: number) => [number, number, number];
    readonly twinexporter_push: (a: number, b: number, c: number) => [number, number];
    readonly twinexporter_takeChunk: (a: number, b: number) => [number, number, number, number];
    readonly twinsession_advance: (a: number, b: number, c: number) => [number, number, number, number];
    readonly twinsession_close: (a: number) => void;
    readonly twinsession_fromPlan: (a: number, b: number, c: number) => [number, number, number];
    readonly twinsession_layerCutoff: (a: number, b: number) => [number, number, number, number];
    readonly twinsession_pickPrism: (a: number, b: number, c: number, d: number, e: number) => [number, number, number];
    readonly twinsession_prepareExcludePrisms: (a: number) => [number, number, number, number];
    readonly twinsession_prepareGhost: (a: number, b: number) => [number, number, number, number];
    readonly twinsession_prepareRibbonChunk: (a: number, b: number) => [number, number, number, number];
    readonly twinsession_pushWindow: (a: number, b: number, c: number, d: number) => [number, number];
    readonly twinsession_setPalette: (a: number, b: number, c: number) => [number, number];
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
