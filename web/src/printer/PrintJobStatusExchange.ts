/**
 * The print job snapshot over the hosts' shared contract (`PrintJobSnapshot`):
 * absent fields stay absent, text keeps every UTF-16 unit. The Rust core
 * projects the same snapshot from the same replies and events
 * (`orcaxr_printer::status`).
 */
import type {
  ProjectOptionalFiniteWire,
  ProjectOptionalPrintJobTemperatureWire,
  ProjectOptionalTextWire,
  ProjectPrintJobSnapshotWire,
} from '../../../contracts/generated/project-intents';
import type { PrintJobSnapshot, PrintJobTemperature } from './PrintJobStatus';

const absent = { absent: {} } as const;
const units = (text: string): number[] => Array.from({ length: text.length }, (_, i) => text.charCodeAt(i));
const text = (value: string | undefined): ProjectOptionalTextWire =>
  value === undefined ? absent : { value: units(value) };
const finite = (value: number | undefined): ProjectOptionalFiniteWire => (value === undefined ? absent : { value });
const temperature = (value: PrintJobTemperature | undefined): ProjectOptionalPrintJobTemperatureWire =>
  value === undefined ? absent : { value: { actualC: value.actualC, targetC: value.targetC } };

export function printJobSnapshotWire(snapshot: PrintJobSnapshot): ProjectPrintJobSnapshotWire {
  return {
    state: snapshot.state,
    klippyState: text(snapshot.klippyState),
    filename: text(snapshot.filename),
    virtualSdActive: snapshot.virtualSdActive === undefined ? absent : { value: snapshot.virtualSdActive },
    message: text(snapshot.message),
    progress: finite(snapshot.progress),
    currentLayer: finite(snapshot.currentLayer),
    totalLayers: finite(snapshot.totalLayers),
    printDurationS: finite(snapshot.printDurationS),
    totalDurationS: finite(snapshot.totalDurationS),
    filamentUsedMm: finite(snapshot.filamentUsedMm),
    estimatedRemainingS: finite(snapshot.estimatedRemainingS),
    extruder: temperature(snapshot.extruder),
    bed: temperature(snapshot.bed),
    updatedAtMs: snapshot.updatedAtMs,
    capabilities: snapshot.capabilities
      ? {
          value: {
            headCount: snapshot.capabilities.headCount,
            hasMultiHead: snapshot.capabilities.hasMultiHead,
            hasU1ControlRpc: snapshot.capabilities.hasU1ControlRpc,
            hasU1StartParameters: snapshot.capabilities.hasU1StartParameters,
            hasPauseAtLayer: snapshot.capabilities.hasPauseAtLayer,
            cavityLedObject: text(snapshot.capabilities.cavityLedObject),
            hasMotionReport: snapshot.capabilities.hasMotionReport,
            hasU1CameraMonitor: snapshot.capabilities.hasU1CameraMonitor,
            u1FirmwareTooOld: snapshot.capabilities.u1FirmwareTooOld,
          },
        }
      : absent,
    heads: snapshot.heads
      ? {
          value: snapshot.heads.map((h) => ({
            headIndex: h.headIndex,
            actualC: finite(h.actualC),
            targetC: finite(h.targetC),
            docking: h.docking,
            switchCount: h.switchCount === undefined ? absent : { value: h.switchCount },
            filamentType: text(h.filamentType),
            colorRgba: text(h.colorRgba),
            hasFilament: h.hasFilament === undefined ? absent : { value: h.hasFilament },
          })),
        }
      : absent,
    filePosition: snapshot.filePosition === undefined ? absent : { value: snapshot.filePosition },
    activePhysicalHead: snapshot.activePhysicalHead === undefined ? absent : { value: snapshot.activePhysicalHead },
    speedFactor: finite(snapshot.speedFactor),
    fanSpeed: finite(snapshot.fanSpeed),
    cavityLedOn: snapshot.cavityLedOn === undefined ? absent : { value: snapshot.cavityLedOn },
    pauseAfterLayer: snapshot.pauseAfterLayer === undefined ? absent : { value: snapshot.pauseAfterLayer },
    activeToolMap: snapshot.activeToolMap
      ? {
          value: snapshot.activeToolMap.map((entry) => ({
            logicalSlot: entry.logicalSlot,
            physicalHead: entry.physicalHead,
          })),
        }
      : absent,
  };
}
