/** Retained per-overlay paint state lookup for O(painted triangles) in-place color-remap preview. */
export interface PaintOverlayColorMeta {
  readonly objectId?: string;
  readonly stateIndices: readonly number[];
  readonly stateFilamentIds: readonly (string | null)[];
  readonly baseColors: readonly string[];
}

/** Per-render-display ownership for derived paint overlays. */
export class PaintOverlayRegistry<Display extends object, Identity, Overlay, Meta = PaintOverlayColorMeta> {
  private readonly records = new Map<Display, { identity: Identity; overlay: Overlay; meta?: Meta }>();

  get(display: Display): Overlay | undefined {
    return this.records.get(display)?.overlay;
  }

  identityFor(display: Display): Identity | undefined {
    return this.records.get(display)?.identity;
  }

  metaFor(display: Display): Meta | undefined {
    return this.records.get(display)?.meta;
  }

  set(display: Display, identity: Identity, overlay: Overlay, meta?: Meta): void {
    this.records.set(display, { identity, overlay, ...(meta !== undefined ? { meta } : {}) });
  }

  setMeta(display: Display, meta: Meta | undefined): void {
    const existing = this.records.get(display);
    if (!existing) return;
    existing.meta = meta;
  }

  delete(display: Display): boolean {
    return this.records.delete(display);
  }

  entries(): IterableIterator<[Display, { identity: Identity; overlay: Overlay; meta?: Meta }]> {
    return this.records.entries();
  }

  prune(liveDisplays: ReadonlySet<Display>, dispose: (overlay: Overlay) => void): number {
    let removed = 0;
    for (const [display, record] of [...this.records]) {
      if (liveDisplays.has(display)) continue;
      this.records.delete(display);
      dispose(record.overlay);
      removed += 1;
    }
    return removed;
  }

  clear(dispose: (overlay: Overlay) => void): void {
    for (const { overlay } of this.records.values()) dispose(overlay);
    this.records.clear();
  }

  get size(): number {
    return this.records.size;
  }
}
