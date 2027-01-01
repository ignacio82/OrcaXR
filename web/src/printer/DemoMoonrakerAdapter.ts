/**
 * Isolated procedural offline Snapmaker U1 adapter (`demo://u1`) backed by
 * `orcaxr-printer::demo::DemoPrinter` via the `core-printer` WASM module.
 *
 * Intercepts `demo://u1` before any OS socket or `fetchLocalNetwork` call,
 * passing internal non-routed sentinel `http://127.0.0.1:1` into the shared
 * printer session without relaxing `moonraker::endpoint`.
 */
import type { MoonrakerSocket, MoonrakerTransportConfig, MoonrakerTransportDependencies } from './MoonrakerTransport';

export const DEMO_U1_IDENTITY = 'demo://u1';
export const DEMO_U1_PRINTER_ID = 'demo://u1';
export const DEMO_U1_PRINTER_NAME = 'Demo Snapmaker U1 (Simulated)';
export const DEMO_U1_SENTINEL_ENDPOINT = 'http://127.0.0.1:1';

export interface RustDemoPrinterHandle {
  http(method: string, path: string, body: string): string;
  cameraJpeg(): Uint8Array;
  wsSend(frameJson: string): string;
  tick(nowMs: number): string;
  gcodeBytes(): Uint8Array;
  free?(): void;
}

export function isDemoEndpoint(endpoint: string | null | undefined): boolean {
  return (endpoint ?? '').trim().toLowerCase() === DEMO_U1_IDENTITY;
}

/**
 * Wraps a `DemoPrinter` WASM instance into in-memory `fetch` + `socketFactory`
 * dependencies for `MoonrakerTransport` / `SharedMoonrakerTransport`.
 */
export class DemoMoonrakerAdapter {
  private disposed = false;
  private readonly sockets = new Set<InMemoryDemoSocket>();
  private tickTimer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly demo: RustDemoPrinterHandle) {}

  get isDisposed(): boolean {
    return this.disposed;
  }

  /** Returns the procedural 4-head 3-piece PLA G-code bytes directly in memory. */
  gcodeBytes(): Uint8Array {
    if (this.disposed) return new Uint8Array(0);
    return this.demo.gcodeBytes();
  }

  /** Returns the synthetic U1 camera monitor JPEG bytes directly in memory. */
  cameraJpeg(): Uint8Array {
    if (this.disposed) return new Uint8Array(0);
    return this.demo.cameraJpeg();
  }

  /** Rewrites a `demo://u1` transport config to the internal non-routed sentinel. */
  rewriteConfig(config: MoonrakerTransportConfig): MoonrakerTransportConfig {
    return {
      ...config,
      endpoint: DEMO_U1_SENTINEL_ENDPOINT,
      enableExtendedCapabilities: true,
    };
  }

  /** Builds in-memory `fetch` and `socketFactory` dependencies with zero real network I/O. */
  dependencies(base?: MoonrakerTransportDependencies): MoonrakerTransportDependencies {
    return {
      ...base,
      fetch: async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        if (this.disposed) {
          return new Response('{}', { status: 503, headers: { 'content-type': 'application/json' } });
        }
        const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        const parsed = new URL(urlStr, DEMO_U1_SENTINEL_ENDPOINT);
        const method = (init?.method ?? 'GET').toUpperCase();
        if (method === 'GET' && parsed.pathname === '/server/files/camera/monitor.jpg') {
          const jpeg = this.demo.cameraJpeg();
          const copy = new Uint8Array(jpeg.byteLength);
          copy.set(jpeg);
          return new Response(copy.buffer, {
            status: 200,
            headers: { 'content-type': 'image/jpeg' },
          });
        }
        const body = typeof init?.body === 'string' ? init.body : '';
        const rawPath = `${parsed.pathname}${parsed.search}`;
        const replyJson = this.demo.http(method, rawPath, body);
        const reply = JSON.parse(replyJson) as {
          status?: number;
          headers?: Record<string, string>;
          body?: string;
        };
        return new Response(reply.body ?? '', {
          status: reply.status ?? 200,
          headers: reply.headers ?? { 'content-type': 'application/json' },
        });
      },
      socketFactory: (): MoonrakerSocket => {
        const sock = new InMemoryDemoSocket(
          (frame) => {
            if (this.disposed) return [];
            const raw = this.demo.wsSend(frame);
            const parsed = JSON.parse(raw) as { frames?: string[] };
            return parsed.frames ?? [];
          },
          () => {
            this.sockets.delete(sock);
            if (this.sockets.size === 0 && this.tickTimer !== null) {
              clearInterval(this.tickTimer);
              this.tickTimer = null;
            }
          },
        );
        this.sockets.add(sock);
        this.ensureTicker();
        return sock;
      },
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.tickTimer !== null) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    for (const sock of [...this.sockets]) {
      sock.close(1000, 'demo_exit');
    }
    this.sockets.clear();
    this.demo.free?.();
  }

  private ensureTicker(): void {
    if (this.tickTimer !== null || this.disposed) return;
    this.tickTimer = setInterval(() => {
      if (this.disposed || this.sockets.size === 0) return;
      const raw = this.demo.tick(Date.now());
      const parsed = JSON.parse(raw) as { frames?: string[] };
      const frames = parsed.frames ?? [];
      for (const frame of frames) {
        for (const sock of this.sockets) {
          sock.deliver(frame);
        }
      }
    }, 250);
  }
}

class InMemoryDemoSocket implements MoonrakerSocket {
  readyState = 0; // CONNECTING
  onopen: ((event: unknown) => void) | null = null;
  onclose: ((event: { readonly code?: number; readonly reason?: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onmessage: ((event: { readonly data: unknown }) => void) | null = null;

  constructor(
    private readonly onSendFrame: (frame: string) => string[],
    private readonly onClosed: () => void,
  ) {
    queueMicrotask(() => {
      if (this.readyState !== 0) return;
      this.readyState = 1; // OPEN
      this.onopen?.({});
    });
  }

  send(data: string): void {
    if (this.readyState !== 1) return;
    const frames = this.onSendFrame(data);
    queueMicrotask(() => {
      for (const frame of frames) {
        this.deliver(frame);
      }
    });
  }

  deliver(frame: string): void {
    if (this.readyState !== 1) return;
    this.onmessage?.({ data: frame });
  }

  close(code = 1000, reason = ''): void {
    if (this.readyState === 3) return;
    this.readyState = 3; // CLOSED
    this.onClosed();
    this.onclose?.({ code, reason });
  }
}
