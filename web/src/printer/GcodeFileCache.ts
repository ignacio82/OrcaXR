/**
 * Bounded OPFS LRU cache for printer G-code files (`<= min(256 MiB, 25% free quota)`),
 * isolated outside `ProjectState` and the 512 MiB recovery IndexedDB.
 *
 * Validates freshness via Moonraker `/server/files/metadata` `(size, modifiedMs)`,
 * supports `pin(key)` / `unpin(key)` so active Live Twin files are never evicted,
 * and drops oversized temp files mid-stream so callers seamlessly continue in
 * streaming-only mode.
 */

export const GCODE_CACHE_HARD_CAP_BYTES = 256 * 1024 * 1024;
export const STATIC_PREVIEW_FILE_CAP_BYTES = 64 * 1024 * 1024;

export interface GcodeCacheEntryMeta {
  readonly key: string;
  readonly filename: string;
  readonly sizeBytes: number;
  readonly modifiedMs: number;
  readonly lastAccessMs: number;
}

export interface GcodeCacheStats {
  readonly available: boolean;
  readonly bytes: number;
  readonly entries: number;
}

export interface GcodeCacheStreamWriter {
  /** Whether chunks are still being persisted to OPFS (flips false if cap exceeded mid-stream). */
  readonly persisted: boolean;
  write(chunk: Uint8Array): Promise<void>;
  commit(sizeBytes: number, modifiedMs: number): Promise<boolean>;
  abort(): Promise<void>;
}

const CACHE_DIR = 'orcaxr-gcode-cache';
const INDEX_FILE = 'index.json';

function safeEntryName(key: string): string {
  // Deterministic hex hash + safe suffix to avoid path traversal in OPFS.
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b1;
  for (let i = 0; i < key.length; i += 1) {
    const c = key.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
  }
  return `g_${h1.toString(16).padStart(8, '0')}_${h2.toString(16).padStart(8, '0')}.gcode`;
}

export class GcodeFileCache {
  private readonly pinned = new Map<string, number>();
  private entries = new Map<string, GcodeCacheEntryMeta>();
  private dirPromise: Promise<FileSystemDirectoryHandle | null> | null = null;
  private loaded = false;
  private opfsAvailable = false;

  private async getDir(): Promise<FileSystemDirectoryHandle | null> {
    if (!this.dirPromise) {
      this.dirPromise = (async () => {
        try {
          if (typeof navigator === 'undefined' || !navigator.storage?.getDirectory) return null;
          const root = await navigator.storage.getDirectory();
          const dir = await root.getDirectoryHandle(CACHE_DIR, { create: true });
          this.opfsAvailable = true;
          return dir;
        } catch {
          this.opfsAvailable = false;
          return null;
        }
      })();
    }
    const dir = await this.dirPromise;
    if (dir && !this.loaded) {
      this.loaded = true;
      await this.loadIndex(dir);
    }
    return dir;
  }

  private async loadIndex(dir: FileSystemDirectoryHandle): Promise<void> {
    try {
      const handle = await dir.getFileHandle(INDEX_FILE);
      const file = await handle.getFile();
      const parsed = JSON.parse(await file.text()) as unknown;
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (
            item &&
            typeof item === 'object' &&
            typeof (item as GcodeCacheEntryMeta).key === 'string' &&
            typeof (item as GcodeCacheEntryMeta).sizeBytes === 'number'
          ) {
            const meta = item as GcodeCacheEntryMeta;
            this.entries.set(meta.key, meta);
          }
        }
      }
    } catch {
      // Fresh index.
    }
  }

  private async saveIndex(dir: FileSystemDirectoryHandle): Promise<void> {
    try {
      const handle = await dir.getFileHandle(INDEX_FILE, { create: true });
      const writable = await handle.createWritable();
      await writable.write(JSON.stringify([...this.entries.values()]));
      await writable.close();
    } catch {
      // Best-effort index persistence.
    }
  }

  async effectiveBudgetBytes(): Promise<number> {
    try {
      if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
        const est = await navigator.storage.estimate();
        if (typeof est.quota === 'number' && typeof est.usage === 'number' && est.quota > est.usage) {
          const free = est.quota - est.usage;
          return Math.min(GCODE_CACHE_HARD_CAP_BYTES, Math.floor(free * 0.25));
        }
      }
    } catch {
      // Fall back to hard cap.
    }
    return GCODE_CACHE_HARD_CAP_BYTES;
  }

  stats(): GcodeCacheStats {
    let bytes = 0;
    for (const e of this.entries.values()) bytes += e.sizeBytes;
    return {
      available: this.opfsAvailable,
      bytes,
      entries: this.entries.size,
    };
  }

  pin(key: string): void {
    this.pinned.set(key, (this.pinned.get(key) ?? 0) + 1);
  }

  unpin(key: string): void {
    const count = (this.pinned.get(key) ?? 0) - 1;
    if (count <= 0) this.pinned.delete(key);
    else this.pinned.set(key, count);
  }

  isPinned(key: string): boolean {
    return (this.pinned.get(key) ?? 0) > 0;
  }

  async getFresh(key: string, expectedSizeBytes: number, expectedModifiedMs: number): Promise<File | null> {
    const dir = await this.getDir();
    if (!dir) return null;
    const meta = this.entries.get(key);
    if (!meta || meta.sizeBytes !== expectedSizeBytes || meta.modifiedMs !== expectedModifiedMs) {
      return null;
    }
    try {
      const handle = await dir.getFileHandle(safeEntryName(key));
      const file = await handle.getFile();
      if (file.size !== expectedSizeBytes) {
        await this.remove(key);
        return null;
      }
      this.entries.set(key, { ...meta, lastAccessMs: Date.now() });
      void this.saveIndex(dir);
      return file;
    } catch {
      this.entries.delete(key);
      return null;
    }
  }

  async getAny(key: string): Promise<File | null> {
    const dir = await this.getDir();
    if (!dir) return null;
    const meta = this.entries.get(key);
    if (!meta) return null;
    try {
      const handle = await dir.getFileHandle(safeEntryName(key));
      const file = await handle.getFile();
      this.entries.set(key, { ...meta, lastAccessMs: Date.now() });
      return file;
    } catch {
      this.entries.delete(key);
      return null;
    }
  }

  async remove(key: string): Promise<void> {
    const dir = await this.getDir();
    this.entries.delete(key);
    if (!dir) return;
    try {
      await dir.removeEntry(safeEntryName(key));
    } catch {
      // ignore missing entry
    }
    await this.saveIndex(dir);
  }

  async createStreamingWriter(key: string, filename: string, knownSizeBytes?: number): Promise<GcodeCacheStreamWriter> {
    const dir = await this.getDir();
    const budget = await this.effectiveBudgetBytes();
    if (!dir || budget <= 0 || (knownSizeBytes !== undefined && knownSizeBytes > budget)) {
      return {
        persisted: false,
        write: async () => {},
        commit: async () => false,
        abort: async () => {},
      };
    }

    const tmpName = `${safeEntryName(key)}.tmp_${Date.now().toString(36)}`;
    let writable: FileSystemWritableFileStream | null = null;
    let persisted = false;
    let written = 0;

    try {
      const tmpHandle = await dir.getFileHandle(tmpName, { create: true });
      writable = await tmpHandle.createWritable();
      persisted = true;
    } catch {
      persisted = false;
    }

    const dropTemp = async () => {
      persisted = false;
      const w = writable;
      writable = null;
      if (w) {
        try {
          await w.abort();
        } catch {
          // ignore
        }
      }
      try {
        await dir.removeEntry(tmpName);
      } catch {
        // ignore
      }
    };

    return {
      get persisted() {
        return persisted;
      },
      write: async (chunk: Uint8Array) => {
        if (!persisted || !writable) return;
        written += chunk.byteLength;
        if (written > budget || written > GCODE_CACHE_HARD_CAP_BYTES) {
          // Drop and delete temp file mid-stream; caller continues streaming-only.
          await dropTemp();
          return;
        }
        try {
          await writable.write(chunk as Uint8Array<ArrayBuffer>);
        } catch {
          await dropTemp();
        }
      },
      commit: async (sizeBytes: number, modifiedMs: number) => {
        if (!persisted || !writable) return false;
        try {
          await writable.close();
          writable = null;
          await this.evictFor(dir, written, budget, key);
          const finalName = safeEntryName(key);
          const tmpHandle = await dir.getFileHandle(tmpName);
          const tmpFile = await tmpHandle.getFile();
          const finalHandle = await dir.getFileHandle(finalName, { create: true });
          const finalWritable = await finalHandle.createWritable();
          await finalWritable.write(tmpFile);
          await finalWritable.close();
          try {
            await dir.removeEntry(tmpName);
          } catch {
            // ignore
          }
          this.entries.set(key, {
            key,
            filename,
            sizeBytes: sizeBytes > 0 ? sizeBytes : written,
            modifiedMs,
            lastAccessMs: Date.now(),
          });
          await this.saveIndex(dir);
          return true;
        } catch {
          await dropTemp();
          return false;
        }
      },
      abort: async () => {
        await dropTemp();
      },
    };
  }

  private async evictFor(
    dir: FileSystemDirectoryHandle,
    incomingBytes: number,
    budget: number,
    skipKey: string,
  ): Promise<void> {
    let total = incomingBytes;
    for (const [k, e] of this.entries) {
      if (k !== skipKey) total += e.sizeBytes;
    }
    if (total <= budget) return;
    const candidates = [...this.entries.values()]
      .filter((e) => e.key !== skipKey && !this.isPinned(e.key))
      .sort((a, b) => a.lastAccessMs - b.lastAccessMs);
    for (const victim of candidates) {
      if (total <= budget) break;
      this.entries.delete(victim.key);
      total -= victim.sizeBytes;
      try {
        await dir.removeEntry(safeEntryName(victim.key));
      } catch {
        // ignore
      }
    }
  }
}

export const sharedGcodeFileCache = new GcodeFileCache();
