import { normalizeFilamentMaterial, type MoonrakerFilamentSlot } from './MoonrakerFilamentSlots';
import type { ToolHeadMappingEntry } from './PrintJobStatus';

/**
 * Tool indices at or above this are slicer sentinels ("no tool"), not slots.
 * Orca emits `T255` when it parks the toolhead between objects.
 */
const MAX_REAL_TOOL_INDEX = 64;

export interface GcodeToolUsage {
  /** Sorted, unique tool indices the artifact actually selects. */
  readonly tools: readonly number[];
  readonly multiMaterial: boolean;
  /** Per-tool colour declared in the artifact's config block, when present. */
  readonly declaredColors: readonly string[];
  /** Per-tool material declared in the artifact's config block, when present. */
  readonly declaredMaterials: readonly string[];
  /** Per-tool `filament_is_support` flags (`"0"` / `"1"`) declared in G-code, when present. */
  readonly declaredSupportFlags?: readonly string[];
  readonly nozzleDiametersMm?: readonly number[];
  readonly noSparseLayers?: boolean;
  readonly primeTowerToolSlot?: number;
}

export interface ToolMappingNotice {
  readonly code:
    | 'missing-slot'
    | 'material-mismatch'
    | 'color-mismatch'
    | 'slots-unknown'
    | 'nozzle-mismatch'
    | 'nozzle-metadata-unavailable'
    | 'duplicate-head'
    | 'support-mismatch';
  readonly message: string;
  readonly toolIndex?: number;
}

export interface ToolMappingReport {
  /** Sending would print with the wrong or an absent filament. */
  readonly blockers: readonly ToolMappingNotice[];
  /** Worth confirming, but the printer can run the job. */
  readonly warnings: readonly ToolMappingNotice[];
}

/**
 * Read which tools a sliced artifact uses, plus the per-tool filament facts it
 * declares. Both Full-Spectrum and ordinary multi-material projects resolve to
 * physical tool changes by the time G-code exists, so the emitted `T` commands
 * are the authority on what the printer must have loaded.
 */
export function summarizeGcodeToolUsage(gcode: string): GcodeToolUsage {
  const tools = new Set<number>();
  const toolPattern = /^T(\d+)\b/gm;
  for (let match = toolPattern.exec(gcode); match !== null; match = toolPattern.exec(gcode)) {
    const index = Number.parseInt(match[1], 10);
    if (Number.isInteger(index) && index < MAX_REAL_TOOL_INDEX) tools.add(index);
  }

  const declaredColors = declaredList(gcode, 'filament_colour') ?? declaredList(gcode, 'filament_color') ?? [];
  const declaredMaterials = declaredList(gcode, 'filament_type') ?? [];
  const declaredSupportFlags = [...(declaredList(gcode, 'filament_is_support') ?? [])];
  const rawSif = declaredScalar(gcode, 'support_interface_filament');
  if (rawSif !== null) {
    const n = Number.parseInt(rawSif.trim(), 10);
    if (Number.isInteger(n) && n >= 1 && n <= 64) {
      while (declaredSupportFlags.length < n) declaredSupportFlags.push('');
      declaredSupportFlags[n - 1] = '1';
    }
  }
  const rawNozzles = declaredScalar(gcode, 'nozzle_diameter');
  const nozzleDiametersMm = rawNozzles
    ? rawNozzles
        .split(/[,;]/)
        .map((part) => Number(part.trim()))
        .filter((v) => Number.isFinite(v) && v > 0)
        .slice(0, 64)
    : [];
  const rawNoSparse = declaredScalar(gcode, 'wipe_tower_no_sparse_layers')?.trim().toLowerCase();
  const noSparseLayers =
    rawNoSparse === '1' || rawNoSparse === 'true'
      ? true
      : rawNoSparse === '0' || rawNoSparse === 'false'
        ? false
        : undefined;
  const parse1BasedSlot = (raw: string | null): number | undefined => {
    if (raw === null) return undefined;
    const n = Number.parseInt(raw.trim(), 10);
    return Number.isInteger(n) && n >= 1 && n <= 64 ? n - 1 : undefined;
  };
  const primeTowerToolSlot =
    parse1BasedSlot(declaredScalar(gcode, 'wipe_tower_filament')) ??
    parse1BasedSlot(declaredScalar(gcode, 'wipe_tower_extruder'));

  return Object.freeze({
    tools: Object.freeze([...tools].sort((left, right) => left - right)),
    multiMaterial: tools.size > 1,
    declaredColors: Object.freeze(declaredColors),
    declaredMaterials: Object.freeze(declaredMaterials),
    declaredSupportFlags: Object.freeze(declaredSupportFlags),
    ...(nozzleDiametersMm.length > 0 ? { nozzleDiametersMm: Object.freeze(nozzleDiametersMm) } : {}),
    ...(noSparseLayers !== undefined ? { noSparseLayers } : {}),
    ...(primeTowerToolSlot !== undefined ? { primeTowerToolSlot } : {}),
  });
}

/**
 * Compare an artifact's tool usage against what the printer reports as loaded.
 *
 * A tool with no corresponding loaded slot blocks the send outright: starting
 * that print would extrude from an empty position. Material and colour
 * differences are reported as warnings, because only the operator knows whether
 * the spool was swapped without the printer noticing.
 */
export function validateToolMapping(
  usage: GcodeToolUsage,
  slots: readonly MoonrakerFilamentSlot[] | undefined,
): ToolMappingReport {
  const blockers: ToolMappingNotice[] = [];
  const warnings: ToolMappingNotice[] = [];

  if (!slots || slots.length === 0) {
    if (usage.multiMaterial) {
      warnings.push({
        code: 'slots-unknown',
        message: `This artifact uses ${usage.tools.length} tools, but the printer did not report its loaded filaments; verify the slots yourself before printing.`,
      });
    }
    return freezeReport(blockers, warnings);
  }

  const bySlot = new Map(slots.map((slot) => [slot.slotIndex, slot]));
  for (const tool of usage.tools) {
    const slot = bySlot.get(tool);
    if (!slot || slot.present === false) {
      blockers.push({
        code: 'missing-slot',
        toolIndex: tool,
        message: `The artifact prints with tool T${tool}, but the printer reports no filament loaded in slot ${tool + 1}.`,
      });
      continue;
    }
    const material = usage.declaredMaterials[tool];
    // Both sides collapse to a family first: a slot reported as "PLA" and an
    // artifact sliced for "PLA-CF" are compatible, and warning about that would
    // train the operator to click through real mismatches.
    let materialMismatchWarned = false;
    if (material && slot.material && !sameFamily(material, slot.material)) {
      materialMismatchWarned = true;
      warnings.push({
        code: 'material-mismatch',
        toolIndex: tool,
        message: `T${tool} was sliced for ${material}, but slot ${tool + 1} holds ${slot.material}.`,
      });
    }
    const supportFlag = usage.declaredSupportFlags?.[tool];
    if (!materialMismatchWarned && (supportFlag === '1' || supportFlag === '0')) {
      const slotIsSupport = isSupportTaggedSlot(slot);
      const slotDisplay = slot.subType ? `${slot.material} (${slot.subType})` : slot.materialRaw || slot.material;
      if (supportFlag === '1' && !slotIsSupport) {
        warnings.push({
          code: 'material-mismatch',
          toolIndex: tool,
          message: `T${tool} was sliced for a dedicated support filament (${material || 'support'}), but slot ${tool + 1} holds ${slotDisplay}.`,
        });
      } else if (supportFlag === '0' && slotIsSupport) {
        warnings.push({
          code: 'material-mismatch',
          toolIndex: tool,
          message: `T${tool} was sliced for ${material || 'standard filament'}, but slot ${tool + 1} holds support filament (${slotDisplay}).`,
        });
      }
    }
    const color = normalizeColor(usage.declaredColors[tool]);
    const slotColor = normalizeColor(slot.colorHex);
    if (color && slotColor && color !== slotColor) {
      warnings.push({
        code: 'color-mismatch',
        toolIndex: tool,
        message: `T${tool} was sliced as ${color}, but slot ${tool + 1} holds ${slotColor}.`,
      });
    }
  }

  return freezeReport(blockers, warnings);
}

/**
 * Strict 1-to-1 physical head mapping validator matching Rust
 * `orcaxr_printer::tools::assess_tool_head_mapping`.
 */
export function validateToolHeadMapping(
  usage: GcodeToolUsage,
  slots: readonly MoonrakerFilamentSlot[] | undefined,
  toolHeadMap: readonly ToolHeadMappingEntry[] | undefined,
): ToolMappingReport {
  const blockers: ToolMappingNotice[] = [];
  const warnings: ToolMappingNotice[] = [];
  if (usage.tools.length === 0) return freezeReport(blockers, warnings);
  if (!slots || slots.length === 0) {
    warnings.push({
      code: 'slots-unknown',
      message: 'Loaded printer filaments are unknown; verify the spools match before starting.',
    });
    return freezeReport(blockers, warnings);
  }
  const explicit = toolHeadMap ?? [];
  const targetByLogical = new Map<number, number>();
  for (const tool of usage.tools) {
    let phys = tool;
    for (let i = explicit.length - 1; i >= 0; i -= 1) {
      if (explicit[i]!.logicalSlot === tool) {
        phys = explicit[i]!.physicalHead;
        break;
      }
    }
    targetByLogical.set(tool, phys);
  }
  const isRemapped = [...targetByLogical.entries()].some(([l, p]) => l !== p);
  const seenPhys = new Map<number, number>();
  for (const [logical, phys] of targetByLogical) {
    if (!Number.isInteger(logical) || logical < 0 || logical > 3 || !Number.isInteger(phys) || phys < 0 || phys > 3) {
      blockers.push({
        code: 'duplicate-head',
        toolIndex: logical,
        message: `Tool T${logical} maps to an invalid physical head index (${phys + 1}).`,
      });
      continue;
    }
    const existing = seenPhys.get(phys);
    if (existing !== undefined) {
      blockers.push({
        code: 'duplicate-head',
        toolIndex: logical,
        message: `Tools T${existing} and T${logical} cannot both map to Head ${phys + 1}.`,
      });
    } else {
      seenPhys.set(phys, logical);
    }
  }
  const findSlot = (phys: number): MoonrakerFilamentSlot | undefined => {
    for (let i = slots.length - 1; i >= 0; i -= 1) {
      if (slots[i]!.slotIndex === phys) return slots[i];
    }
    return undefined;
  };
  const declaredNozzleFor = (index: number): number | undefined => {
    const list = usage.nozzleDiametersMm;
    if (!list || list.length === 0) return undefined;
    return list[index] ?? list[0];
  };
  const isLogicalSupport = (index: number): boolean => {
    const flag = usage.declaredSupportFlags?.[index];
    if (flag && flag !== '0' && flag.toLowerCase() !== 'false') return true;
    const mat = usage.declaredMaterials[index];
    if (!mat) return false;
    const norm = normalizeFilamentMaterial(mat);
    return norm === 'PVA' || norm === 'BVOH' || norm === 'HIPS' || hasSupportTag(mat);
  };
  for (const [logical, phys] of targetByLogical) {
    const slot = findSlot(phys);
    if (!slot || slot.present === false) {
      blockers.push({
        code: 'missing-slot',
        toolIndex: logical,
        message: `Head ${phys + 1} is empty.`,
      });
      continue;
    }
    const declared = usage.declaredMaterials[logical];
    let materialBlocked = false;
    if (declared && slot.material && !sameFamily(declared, slot.material)) {
      materialBlocked = true;
      blockers.push({
        code: 'material-mismatch',
        toolIndex: logical,
        message: `Head ${phys + 1} holds ${slot.material}; re-slice to change material family.`,
      });
    }
    const declaredNozzle = declaredNozzleFor(logical);
    if (declaredNozzle !== undefined && slot.nozzleDiameterMm !== undefined) {
      if (Math.abs(declaredNozzle - slot.nozzleDiameterMm) > 0.01) {
        blockers.push({
          code: 'nozzle-mismatch',
          toolIndex: logical,
          message: `T${logical} requires a ${declaredNozzle.toFixed(2)} mm nozzle, but Head ${phys + 1} has a ${slot.nozzleDiameterMm.toFixed(2)} mm nozzle.`,
        });
      }
    } else if (slot.nozzleDiameterMm === undefined && isRemapped) {
      blockers.push({
        code: 'nozzle-metadata-unavailable',
        toolIndex: logical,
        message: `Physical nozzle diameter metadata is unavailable for Head ${phys + 1}; non-identity remapping is blocked.`,
      });
    }
    if (!materialBlocked) {
      const logicalSupport = isLogicalSupport(logical);
      const slotSupport = isSupportTaggedSlot(slot);
      if (logicalSupport && !slotSupport) {
        const targetFamily = normalizeFilamentMaterial(declared || slot.material);
        const hasMatchingSupportHead = slots.some(
          (candidate) =>
            candidate.present !== false &&
            isSupportTaggedSlot(candidate) &&
            normalizeFilamentMaterial(candidate.material) === targetFamily,
        );
        if (hasMatchingSupportHead) {
          blockers.push({
            code: 'support-mismatch',
            toolIndex: logical,
            message: `Support tool T${logical} cannot map to non-support Head ${phys + 1} while a matching support head is loaded.`,
          });
        }
      } else if (!logicalSupport && slotSupport) {
        blockers.push({
          code: 'support-mismatch',
          toolIndex: logical,
          message: `Model tool T${logical} cannot map to support filament on Head ${phys + 1}.`,
        });
      }
    }
    const color = normalizeColor(usage.declaredColors[logical]);
    const slotColor = normalizeColor(slot.colorHex);
    if (color && slotColor && color !== slotColor) {
      warnings.push({
        code: 'color-mismatch',
        toolIndex: logical,
        message: `T${logical} was sliced as ${color}, but Head ${phys + 1} holds ${slotColor}.`,
      });
    }
  }
  return freezeReport(blockers, warnings);
}

function declaredScalar(gcode: string, key: string): string | null {
  const pattern = new RegExp(`^;\\s*${key}\\s*=\\s*(.*)$`, 'm');
  const match = pattern.exec(gcode);
  return match ? match[1] : null;
}

function declaredList(gcode: string, key: string): string[] | null {
  // Orca writes its config block as `; key = a;b;c` at the end of the file.
  const raw = declaredScalar(gcode, key);
  if (raw === null) return null;
  return raw
    .split(';')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function sameFamily(left: string, right: string): boolean {
  return normalizeFilamentMaterial(left) === normalizeFilamentMaterial(right);
}

function hasSupportTag(text: string | undefined): boolean {
  if (!text) return false;
  const upper = text.toUpperCase();
  return hasWordToken(upper, 'BREAKAWAY') || hasWordToken(upper, 'SUPPORT') || hasWordToken(upper, 'PLA-S');
}

function hasWordToken(haystack: string, token: string): boolean {
  let from = 0;
  while (from <= haystack.length - token.length) {
    const idx = haystack.indexOf(token, from);
    if (idx < 0) return false;
    const beforeOk = idx === 0 || !isAsciiAlnum(haystack.charCodeAt(idx - 1));
    const afterIdx = idx + token.length;
    const afterOk = afterIdx === haystack.length || !isAsciiAlnum(haystack.charCodeAt(afterIdx));
    if (beforeOk && afterOk) return true;
    from = idx + 1;
  }
  return false;
}

function isAsciiAlnum(code: number): boolean {
  return (code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);
}

function isSupportTaggedSlot(slot: MoonrakerFilamentSlot): boolean {
  if (hasSupportTag(slot.materialRaw) || hasSupportTag(slot.subType)) return true;
  const family = normalizeFilamentMaterial(slot.material);
  return family === 'PVA' || family === 'BVOH' || family === 'HIPS';
}

function normalizeColor(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const hex = value.trim().replace(/^#/, '').toUpperCase();
  if (!/^[0-9A-F]{6}([0-9A-F]{2})?$/.test(hex)) return undefined;
  return `#${hex.slice(0, 6)}`;
}

function freezeReport(blockers: ToolMappingNotice[], warnings: ToolMappingNotice[]): ToolMappingReport {
  return Object.freeze({ blockers: Object.freeze(blockers), warnings: Object.freeze(warnings) });
}
