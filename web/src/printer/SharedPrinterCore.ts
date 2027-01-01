/**
 * The printer core (`core/browser/printer`): the shared Rust printer policy as
 * WASM. Loaded once, on demand, in its own chunk; its bytes are verified
 * (length, SHA-256, then the core handshake) before anything runs, and both
 * service workers precache them with the application, so a printer on the LAN
 * stays reachable offline.
 */
import initialize, * as printerWasm from '../../../core/browser/printer/orcaxr_core.js';
import { CORE_PRINTER_ASSET } from '../../../core/browser/printer/asset';
import { checkCoreHandshake, fetchCoreAsset } from '../slicer/core/CoreAsset';
import type {
  MoonrakerConnection,
  MoonrakerTransportConfig,
  MoonrakerTransportDependencies,
} from './MoonrakerTransport';
import { SharedMoonrakerTransport } from './SharedMoonrakerTransport';
import type {
  PrinterSelection,
  PrinterSession as PrinterSessionApi,
  PrinterSessionTransport,
} from './PrinterSessionController';
import { SharedPrinterSession } from './SharedPrinterSession';
import type { PrintWorkflow as PrintWorkflowApi, PrintWorkflowDependencies } from './PrintWorkflowController';
import { SharedPrintWorkflow } from './SharedPrintWorkflow';
import { DemoMoonrakerAdapter, type RustDemoPrinterHandle } from './DemoMoonrakerAdapter';

/** Makes connections that run on the loaded core. */
export type SharedConnectionFactory = (
  config: MoonrakerTransportConfig,
  dependencies?: MoonrakerTransportDependencies,
) => MoonrakerConnection;

/** What runs on the loaded printer core: connections, sessions and send workflows. */
export interface SharedPrinterRuntime {
  readonly connection: SharedConnectionFactory;
  session<T extends PrinterSessionTransport>(createTransport: (selection: PrinterSelection) => T): PrinterSessionApi<T>;
  workflow(dependencies: PrintWorkflowDependencies): PrintWorkflowApi;
  evaluateAlert(requestJson: string): string;
  createDemoPrinter(): RustDemoPrinterHandle;
  createDemoConnection(
    config: MoonrakerTransportConfig,
    dependencies?: MoonrakerTransportDependencies,
  ): { readonly adapter: DemoMoonrakerAdapter; readonly connection: MoonrakerConnection };
}

const PRINTER = { maxBytes: 3 * 1024 * 1024, component: 'printer' } as const;

export async function loadPrinterCore(
  base = new URL(import.meta.env.BASE_URL, globalThis.location.origin),
  fetcher: typeof fetch = fetch,
): Promise<SharedPrinterRuntime> {
  await fetchCoreAsset(CORE_PRINTER_ASSET.manifest, base, fetcher, PRINTER);
  const bytes = await fetchCoreAsset(CORE_PRINTER_ASSET.wasm, base, fetcher, PRINTER);
  await initialize({ module_or_path: bytes });
  checkCoreHandshake(printerWasm.core_info(), 'printer');
  const core = {
    MoonrakerTransport: printerWasm.MoonrakerTransport,
    moonraker_endpoint: printerWasm.moonraker_endpoint,
    PrinterSession: printerWasm.PrinterSession,
    PrintWorkflow: printerWasm.PrintWorkflow,
  };
  const evaluateAlertFn = (printerWasm as unknown as { printer_evaluate_alert?: (req: string) => string })
    .printer_evaluate_alert;
  const DemoPrinterCtor = (printerWasm as unknown as { DemoPrinter?: new () => RustDemoPrinterHandle }).DemoPrinter;
  return {
    connection: (config, dependencies) => new SharedMoonrakerTransport(core, config, dependencies),
    session: (createTransport) => new SharedPrinterSession(core, createTransport),
    workflow: (dependencies) => new SharedPrintWorkflow(core, dependencies),
    evaluateAlert: (requestJson) => {
      if (typeof evaluateAlertFn !== 'function') {
        throw new Error('printer_evaluate_alert is unavailable in this printer core build.');
      }
      return evaluateAlertFn(requestJson);
    },
    createDemoPrinter: () => {
      if (typeof DemoPrinterCtor !== 'function') {
        throw new Error('DemoPrinter is unavailable in this printer core build.');
      }
      return new DemoPrinterCtor();
    },
    createDemoConnection: (config, dependencies) => {
      if (typeof DemoPrinterCtor !== 'function') {
        throw new Error('DemoPrinter is unavailable in this printer core build.');
      }
      const adapter = new DemoMoonrakerAdapter(new DemoPrinterCtor());
      const connection = new SharedMoonrakerTransport(
        core,
        adapter.rewriteConfig(config),
        adapter.dependencies(dependencies),
      );
      return { adapter, connection };
    },
  };
}
