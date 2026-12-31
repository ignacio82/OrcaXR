/**
 * Tool usage, filament slots and tool mapping over the hosts' shared contract
 * (`PrintToolMapping.ts`, `MoonrakerFilamentSlots.ts`). Every answer comes
 * from the production functions; the Rust core answers the same requests
 * (`orcaxr_printer::tools`), scanning an artifact's bytes as they arrive.
 */
import type {
  ProjectFilamentSlotsReplyWire,
  ProjectGcodeToolUsageWire,
  ProjectMoonrakerFilamentSlotWire,
  ProjectToolMappingNoticeWire,
  ProjectToolMappingReportWire,
  ProjectToolMappingRequestWire,
} from '../../../contracts/generated/project-intents';
import { parseMoonrakerFilamentSlots, type MoonrakerFilamentSlot } from './MoonrakerFilamentSlots';
import { MoonrakerTransportError } from './MoonrakerTypes';
import {
  summarizeGcodeToolUsage,
  validateToolHeadMapping,
  validateToolMapping,
  type GcodeToolUsage,
  type ToolMappingNotice,
} from './PrintToolMapping';

const absent = { absent: {} } as const;
const units = (text: string): number[] => Array.from({ length: text.length }, (_, i) => text.charCodeAt(i));
const fromUnits = (value: readonly number[]): string => String.fromCharCode(...value);

const NOTICES = {
  'missing-slot': 'missingSlot',
  'material-mismatch': 'materialMismatch',
  'color-mismatch': 'colorMismatch',
  'slots-unknown': 'slotsUnknown',
  'nozzle-mismatch': 'nozzleMismatch',
  'nozzle-metadata-unavailable': 'nozzleMetadataUnavailable',
  'duplicate-head': 'duplicateHead',
  'support-mismatch': 'supportMismatch',
} as const satisfies Record<ToolMappingNotice['code'], string>;

export function toolUsageWire(usage: GcodeToolUsage): ProjectGcodeToolUsageWire {
  return {
    tools: [...usage.tools],
    multiMaterial: usage.multiMaterial,
    declaredColors: usage.declaredColors.map(units),
    declaredMaterials: usage.declaredMaterials.map(units),
    declaredSupportFlags: (usage.declaredSupportFlags ?? []).map(units),
    nozzleDiametersMm:
      usage.nozzleDiametersMm && usage.nozzleDiametersMm.length > 0 ? { value: [...usage.nozzleDiametersMm] } : absent,
    noSparseLayers: usage.noSparseLayers === undefined ? absent : { value: usage.noSparseLayers },
    primeTowerToolSlot: usage.primeTowerToolSlot === undefined ? absent : { value: usage.primeTowerToolSlot },
  };
}
export function toolUsageFromWire(wire: ProjectGcodeToolUsageWire): GcodeToolUsage {
  return {
    tools: [...wire.tools],
    multiMaterial: wire.multiMaterial,
    declaredColors: wire.declaredColors.map(fromUnits),
    declaredMaterials: wire.declaredMaterials.map(fromUnits),
    declaredSupportFlags: wire.declaredSupportFlags.map(fromUnits),
    ...('value' in wire.nozzleDiametersMm ? { nozzleDiametersMm: [...wire.nozzleDiametersMm.value] } : {}),
    ...('value' in wire.noSparseLayers ? { noSparseLayers: wire.noSparseLayers.value } : {}),
    ...('value' in wire.primeTowerToolSlot ? { primeTowerToolSlot: wire.primeTowerToolSlot.value } : {}),
  };
}
export function slotWire(slot: MoonrakerFilamentSlot): ProjectMoonrakerFilamentSlotWire {
  return {
    slotIndex: slot.slotIndex,
    colorHex: units(slot.colorHex),
    material: units(slot.material),
    materialRaw: slot.materialRaw === undefined ? absent : { value: units(slot.materialRaw) },
    subType: slot.subType === undefined ? absent : { value: units(slot.subType) },
    vendor: units(slot.vendor),
    present: slot.present === undefined ? absent : { value: slot.present },
    nozzleDiameterMm: slot.nozzleDiameterMm === undefined ? absent : { value: slot.nozzleDiameterMm },
  };
}
export function slotFromWire(wire: ProjectMoonrakerFilamentSlotWire): MoonrakerFilamentSlot {
  return {
    slotIndex: wire.slotIndex,
    colorHex: fromUnits(wire.colorHex),
    material: fromUnits(wire.material),
    ...('value' in wire.materialRaw ? { materialRaw: fromUnits(wire.materialRaw.value) } : {}),
    ...('value' in wire.subType ? { subType: fromUnits(wire.subType.value) } : {}),
    vendor: fromUnits(wire.vendor),
    ...('value' in wire.present ? { present: wire.present.value } : {}),
    ...('value' in wire.nozzleDiameterMm ? { nozzleDiameterMm: wire.nozzleDiameterMm.value } : {}),
  };
}
function noticeWire(notice: ToolMappingNotice): ProjectToolMappingNoticeWire {
  return {
    code: NOTICES[notice.code],
    message: units(notice.message),
    toolIndex: notice.toolIndex === undefined ? absent : { value: notice.toolIndex },
  };
}

/** The usage of an artifact's text, decoded as the browser decodes it. */
export function answerToolUsage(gcode: string): ProjectGcodeToolUsageWire {
  return toolUsageWire(summarizeGcodeToolUsage(gcode));
}

/** The loaded slots a Snapmaker query reply reports, or that it is unusable. */
export function answerFilamentSlots(reply: unknown): ProjectFilamentSlotsReplyWire {
  try {
    return { slots: parseMoonrakerFilamentSlots(reply).map(slotWire) };
  } catch (error) {
    if (error instanceof MoonrakerTransportError && error.code === 'invalid_response') return { invalidResponse: {} };
    throw error;
  }
}

export function answerToolMapping(request: ProjectToolMappingRequestWire): ProjectToolMappingReportWire {
  const usage = toolUsageFromWire(request.usage);
  const slots = 'value' in request.slots ? request.slots.value.map(slotFromWire) : undefined;
  const u1Strict = 'value' in request.u1Strict ? request.u1Strict.value : false;
  const toolHeadMap = 'value' in request.toolHeadMap ? request.toolHeadMap.value : undefined;
  const report =
    u1Strict || toolHeadMap !== undefined
      ? validateToolHeadMapping(usage, slots, toolHeadMap)
      : validateToolMapping(usage, slots);
  return { blockers: report.blockers.map(noticeWire), warnings: report.warnings.map(noticeWire) };
}
