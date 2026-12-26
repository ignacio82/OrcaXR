import { CORE_BROWSER_ASSET } from '../../../../core/browser/asset';
import { checkCoreHandshake, fetchCoreAsset } from './CoreAsset';
import type { PlateId } from '../../project/domain/ids';
import type { ProjectState } from '../../project/domain/model';
import {
  serializeClearanceEnvelopeDto,
  type ShortPrimeTowerEvaluation,
  type ShortPrimeTowerVerification,
  type ShortTowerFailureMode,
  type ShortTowerWitness,
} from '../../project/objects/shortPrimeTower';
import type { SliceOutputVerifierPort } from '../../project/slicing/types';

type CoreWasmModule = typeof import('../../../../core/browser/orcaxr_core.js');

const CHUNK_BYTES = 65_536;

let coreInitPromise: Promise<CoreWasmModule> | null = null;

async function ensureCoreWasm(): Promise<CoreWasmModule> {
  if (!coreInitPromise) {
    coreInitPromise = (async () => {
      const mod = await import('../../../../core/browser/orcaxr_core.js');
      const base = new URL(import.meta.env.BASE_URL, globalThis.location.origin);
      await fetchCoreAsset(CORE_BROWSER_ASSET.manifest, base);
      const bytes = await fetchCoreAsset(CORE_BROWSER_ASSET.wasm, base);
      await mod.default({ module_or_path: bytes });
      checkCoreHandshake(mod.core_info());
      return mod;
    })().catch((err) => {
      coreInitPromise = null;
      throw err;
    });
  }
  return coreInitPromise;
}

interface RawVerifyReport {
  readonly status?: string;
  readonly witness?: {
    readonly lineNumber?: number;
    readonly failureMode?: string;
    readonly nozzleXyzMm?: readonly [number, number, number];
    readonly obstacleXyzMm?: readonly [number, number, number];
    readonly requiredClearanceMm?: number;
    readonly actualClearanceMm?: number;
  };
}

function parseWitness(raw: RawVerifyReport['witness']): ShortTowerWitness | undefined {
  if (!raw || typeof raw.lineNumber !== 'number' || typeof raw.failureMode !== 'string') return undefined;
  const nozzle = raw.nozzleXyzMm;
  const obstacle = raw.obstacleXyzMm;
  if (
    !Array.isArray(nozzle) ||
    nozzle.length !== 3 ||
    !Array.isArray(obstacle) ||
    obstacle.length !== 3 ||
    typeof raw.requiredClearanceMm !== 'number' ||
    typeof raw.actualClearanceMm !== 'number'
  ) {
    return undefined;
  }
  return Object.freeze({
    lineNumber: raw.lineNumber,
    failureMode: raw.failureMode as ShortTowerFailureMode,
    nozzleXyzMm: Object.freeze([nozzle[0], nozzle[1], nozzle[2]] as const),
    obstacleXyzMm: Object.freeze([obstacle[0], obstacle[1], obstacle[2]] as const),
    requiredClearanceMm: raw.requiredClearanceMm,
    actualClearanceMm: raw.actualClearanceMm,
  });
}

export interface ShortTowerVerifierHost {
  evaluateShortPrimeTower(plateId: PlateId): Promise<ShortPrimeTowerEvaluation>;
}

/**
 * Streams sliced UTF-8 G-code in <= 64 KiB chunks through the Rust `core`
 * WASM `ShortTowerVerifier` before `CanonicalSliceJobCoordinator` publishes
 * the slice result. Fail-closed on any missing envelope, cancellation, or
 * verifier error.
 */
export function createRustShortTowerOutputVerifier(host: ShortTowerVerifierHost): SliceOutputVerifierPort {
  return {
    async verify(input: {
      readonly state: ProjectState;
      readonly plateId: PlateId;
      readonly gcode: Uint8Array;
      readonly outputHash: string;
      readonly signal: AbortSignal;
    }): Promise<ShortPrimeTowerVerification> {
      if (input.signal.aborted) {
        return Object.freeze({
          enabled: true,
          status: 'unverifiable' as const,
          gcodeOutputHash: input.outputHash,
        });
      }
      const evaluation = await host.evaluateShortPrimeTower(input.plateId);
      if (input.signal.aborted || !evaluation.envelope) {
        return Object.freeze({
          enabled: true,
          status: 'unverifiable' as const,
          gcodeOutputHash: input.outputHash,
          ...(evaluation.hardwareProfileLabel ? { hardwareProfileId: evaluation.hardwareProfileLabel } : {}),
        });
      }
      const { ShortTowerVerifier } = await ensureCoreWasm();
      const envelopeJson = serializeClearanceEnvelopeDto(evaluation.envelope);
      const verifier = new ShortTowerVerifier(envelopeJson);
      let finished = false;
      try {
        for (let offset = 0; offset < input.gcode.byteLength; offset += CHUNK_BYTES) {
          if (input.signal.aborted) {
            return Object.freeze({
              enabled: true,
              status: 'unverifiable' as const,
              gcodeOutputHash: input.outputHash,
              ...(evaluation.hardwareProfileLabel ? { hardwareProfileId: evaluation.hardwareProfileLabel } : {}),
            });
          }
          const end = Math.min(offset + CHUNK_BYTES, input.gcode.byteLength);
          verifier.pushUtf8(input.gcode.subarray(offset, end));
        }
        const reportJson = verifier.finish();
        finished = true;
        const parsed = JSON.parse(reportJson) as RawVerifyReport;
        const status: ShortPrimeTowerVerification['status'] =
          parsed.status === 'passed' ? 'passed' : parsed.status === 'blocked' ? 'blocked' : 'unverifiable';
        const witness = parseWitness(parsed.witness);
        return Object.freeze({
          enabled: true,
          status,
          gcodeOutputHash: input.outputHash,
          ...(evaluation.hardwareProfileLabel ? { hardwareProfileId: evaluation.hardwareProfileLabel } : {}),
          ...(witness ? { witness } : {}),
        });
      } catch {
        return Object.freeze({
          enabled: true,
          status: 'unverifiable' as const,
          gcodeOutputHash: input.outputHash,
          ...(evaluation.hardwareProfileLabel ? { hardwareProfileId: evaluation.hardwareProfileLabel } : {}),
        });
      } finally {
        if (!finished) {
          try {
            verifier.free();
          } catch {
            // Already consumed or freed.
          }
        }
      }
    },
  };
}
