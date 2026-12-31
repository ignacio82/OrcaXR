import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const root = new URL("../../", import.meta.url);
const schema = JSON.parse(
  readFileSync(new URL("contracts/project-intents.json", root)),
);
const exact = (value, keys) =>
  assert.deepEqual(Object.keys(value).sort(), [...keys].sort());
exact(schema, [
  "schemaVersion",
  "version",
  "sessionVersion",
  "maxBytes",
  "maxNodes",
  "maxDepth",
  "description",
  "definitions",
  "roots",
  "bulk",
  "bulkRoots",
]);
assert.equal(schema.schemaVersion, 1);
assert.equal(typeof schema.description, "string");
for (const key of [
  "version",
  "sessionVersion",
  "maxBytes",
  "maxNodes",
  "maxDepth",
])
  assert.ok(
    Number.isSafeInteger(schema[key]) &&
      schema[key] > 0 &&
      schema[key] <= 0x7fffffff,
  );
assert.ok(schema.maxDepth <= 32);
// The bulk tier: roots that carry a printer's replies decoded (listings,
// metadata, pages) validate under larger bounds than commands do.
exact(schema.bulk, ["maxBytes", "maxNodes", "maxDepth"]);
for (const key of ["maxBytes", "maxNodes", "maxDepth"])
  assert.ok(
    Number.isSafeInteger(schema.bulk[key]) &&
      schema.bulk[key] >= schema[key] &&
      schema.bulk[key] <= 0x7fffffff,
  );
assert.ok(schema.bulk.maxDepth <= 32);
assert.ok(Array.isArray(schema.bulkRoots));
assert.equal(new Set(schema.bulkRoots).size, schema.bulkRoots.length);
for (const name of schema.bulkRoots) assert.ok(schema.roots.includes(name), name);
assert.deepEqual(schema.roots, [
  "Intent",
  "Batch",
  "SessionRequest",
  "SessionReply",
  "PreflightRequest",
  "PreflightSummary",
  "PreflightIssue",
  "PreflightOmission",
  "PreflightEntity",
  "CatalogProfile",
  "CatalogConfig",
  "CatalogDiagnostic",
  "CatalogPreset",
  "CatalogSelectionRequest",
  "CatalogSelection",
  "CatalogTargetRequest",
  "CatalogPreflightTarget",
  "LibraryIssue",
  "LibraryOutcome",
  "LibraryOperation",
  "LibraryInventory",
  "LibraryView",
  "LibraryCustomPreset",
  "LibraryBaseRequest",
  "LibraryBases",
  "LibraryUpdatePlan",
  "LibraryCoerceRequest",
  "LibraryCoercedValue",
  "LibraryFormatRequest",
  "LibraryFormattedValue",
  "EditorCreate",
  "EditorQuery",
  "EditorField",
  "EditorFieldState",
  "EditorComparison",
  "EditorEdit",
  "EditorEditResult",
  "EditorCommitResult",
  "EditorStepRequest",
  "EditorStep",
  "EditorRow",
  "EditorRowsRequest",
  "EditorRuleRequest",
  "EditorRules",
  "EditorFieldRef",
  "SettingsTargetPageRequest",
  "SettingsTargetPage",
  "SettingsTargetRequest",
  "SettingsSnapshotResult",
  "SettingsExplainRequest",
  "SettingsExplainResult",
  "SettingsSessionRequest",
  "PaintPaletteRequest",
  "PaintPalette",
  "CapabilityRequest",
  "CapabilityPage",
  "RenderRequest",
  "RenderPage",
  "FacetRegionRequest",
  "FacetRegionReply",
  "PaintStrokeOpen",
  "PaintStrokeSample",
  "PaintStrokeSampleReply",
  "PaintStrokeOverlayRequest",
  "PaintStrokeOverlay",
  "PaintOverlayRequest",
  "PaintOverlaySummary",
  "PickSceneRequest",
  "PickRay",
  "PickReply",
  "PlacementRequest",
  "PlacementReply",
  "ArrangeRequest",
  "ArrangeReply",
  "BedFillRequest",
  "BedFillReply",
  "WipeTowerRequest",
  "WipeTowerReply",
  "WipeTowerGhostRequest",
  "WipeTowerGhostReply",
  "VolumeSplitRequest",
  "VolumeSplitReply",
  "VolumeSplitStage",
  "PlanarCutRequest",
  "PlanarCutReply",
  "PlanarCutStage",
  "VolumeSimplifyRequest",
  "VolumeSimplifyReply",
  "VolumeSimplifyStage",
  "MeasureVolumeRequest",
  "MeasureVolumeReply",
  "MeasureFeatureRequest",
  "MeasureFeatureReply",
  "MeasureRequest",
  "MeasureReply",
  "BrimEarDetectRequest",
  "BrimEarDetectReply",
  "BrimEarStrandedRequest",
  "BrimEarStrandedReply",
  "BrimEarViewRequest",
  "BrimEarViewReply",
  "EmbossRequest",
  "EmbossReply",
  "EmbossStage",
  "EmbossFontRequest",
  "EmbossFontReply",
  "EmbossGlyphsRequest",
  "EmbossGlyphsReply",
  "EmbossTextRequest",
  "SvgPartRequest",
  "SvgPartReply",
  "SvgPartStage",
  "SvgDrawingReply",
  "DrawnPartRequest",
  "DrawnPartReply",
  "MeshPacketRequest",
  "MeshPacketReply",
  "AssemblyPair",
  "AssemblyAvailabilityReply",
  "AssemblyAlignmentRequest",
  "AssemblyAlignmentReply",
  "ExplosionRequest",
  "ExplosionReply",
  "ObjectTreeRequest",
  "ObjectTreeReply",
  "PrintJobSnapshot",
  "PrintJobAvailabilityRequest",
  "PrintJobCommandDescriptors",
  "PrintJobCommandCheckRequest",
  "PrintJobCommandPlan",
  "PrintJobCommandFailureRequest",
  "PrintJobCommandRefusal",
  "PrinterStatusRequest",
  "PrinterStatusSummary",
  "GuardedPrinterActionsRequest",
  "GuardedPrinterActions",
  "GuardedPrinterAction",
  "HoldToConfirmState",
  "HoldToConfirmRelease",
  "GcodeToolUsage",
  "FilamentSlotsReply",
  "ToolMappingRequest",
  "ToolMappingReport",
  "PrinterCapabilityReport",
  "OptionalTextList",
  "PrintStartOptions",
  "PrintPreparationPlanRequest",
  "PrintPreparationPlan",
  "PrintPreparationStep",
  "PrinterSend",
  "PrintReadiness",
  "PrintReadinessFailure",
  "PrinterText",
  "TransportFailure",
  "PrintFileIdentityReply",
  "PrintWorkflowIntent",
  "PrintWorkflowOutcome",
  "PrintWorkflowStep",
  "PrintWorkflowEffect",
  "PrinterSelection",
  "ConnectionSignal",
  "PrintJobIntentReply",
  "PrintJobConfirmReply",
  "PrinterSessionLease",
  "PrinterSessionLeaseReply",
  "PrinterSessionOutcome",
  "PrinterSessionStep",
  "PrintJobExecuteRequest",
  "PrinterSessionView",
  "PrinterSessionEffect",
  "MoonrakerEndpointRequest",
  "MoonrakerEndpointReply",
  "MoonrakerPathRequest",
  "MoonrakerPathReply",
  "MoonrakerCredentialCheck",
  "MoonrakerCredentialReply",
  "MoonrakerErrorResponse",
  "MoonrakerTransportFault",
  "MoonrakerHandshakeRequest",
  "MoonrakerHandshakeReply",
  "MoonrakerReconnectPolicyInput",
  "MoonrakerReconnectPolicyReply",
  "MoonrakerReconnectDelayRequest",
  "MoonrakerObjectSubscription",
  "MoonrakerSubscriptionReply",
  "MoonrakerMethodCheck",
  "MoonrakerCheckReply",
  "MoonrakerTransportConfig",
  "MoonrakerTransportReply",
  "MoonrakerConnectionState",
  "MoonrakerRequest",
  "MoonrakerRecoveryRequest",
  "MoonrakerTransportStep",
  "MoonrakerTransportOutcome",
  "MoonrakerTransportOutput",
  "MoonrakerTaskResult",
  "MoonrakerCredentials",
  "MoonrakerLog",
  "OptionalMoonrakerTransportFault",
  "MoonrakerTransportStepReply",
  "PrinterStorageOperation",
  "PrinterStoragePlan",
  "PrinterStorageFinish",
  "PrinterStorageResult",
  "OptionalText",
  "PrintHistoryOperation",
  "PrintHistoryPlan",
  "PrintHistoryFinish",
  "PrintHistoryResult",
  "PrintHistoryJob",
  "PrintHistoryJobView",
  "OptionalPrintHistoryTotals",
  "PrintHistoryPageShape",
  "PrintHistoryPageView",
  "GcodeAssessRequest",
  "GcodeAssessment",
  "ConsoleOperation",
  "ConsolePlan",
  "ConsoleFinish",
  "ConsoleResult",
  "MacroInvocationRequest",
  "MacroInvocation",
  "ConsoleLineRequest",
  "ConsoleLine",
  "ConsoleNotificationRequest",
  "OptionalConsoleLine",
  "ConsoleRecentRequest",
  "TextList",
  "CameraListRequest",
  "CameraListFinish",
  "CameraListResult",
  "PrinterCamera",
  "CameraSnapshotRequest",
  "CameraSnapshotPlan",
  "CameraSnapshotFinish",
  "CameraFailure",
  "CameraMechanismsRequest",
  "CameraMechanisms",
  "CameraDescribeRequest",
  "CameraFrameRequest",
  "OptionalPrinterReplyText",
  "PrinterDirectory",
  "PrinterDirectoryReply",
  "PrinterDirectoryAdd",
  "PrinterDirectoryUpdate",
  "PrinterDirectorySelect",
  "PrinterDirectoryAdopt",
  "RememberedCredentials",
  "ExternalSlicerEndpointRequest",
  "ExternalSlicerEndpoint",
  "ExternalSlicerAttestationPlan",
  "ExternalSlicerReply",
  "ExternalSlicerAttestation",
  "ExternalSlicerPlan",
  "ExternalSlicerJobRequest",
  "ExternalSlicerSubmitRead",
  "ExternalSlicerSubmission",
  "ExternalSlicerPollRead",
  "ExternalSlicerPollStep",
  "ExternalSlicerCancelRead",
  "ExternalSlicerCancelStep",
  "ExternalSlicerArtifactRead",
  "ExternalSlicerArtifact",
  "ExternalSlicerDownloadRead",
  "ExternalSlicerDownloadStep",
  "CalibrationDefinitionsRequest",
  "CalibrationDefinitionsReply",
  "CalibrationFormRequest",
  "CalibrationFormReply",
  "CalibrationInstructionsRequest",
  "CalibrationInstructionsReply",
  "CalibrationHistoryRequest",
  "CalibrationHistoryReply",
  "CalibrationApplyRequest",
  "CalibrationApplyReply",
  "AuxiliariesListReply",
  "AuxiliaryStageRequest",
  "AuxiliaryExportRequest",
  "EmbossSessionTextRequest",
  "PrintabilityAuditRequest",
  "PrintabilityReport",
  "PrintabilityRiskOverlayRequest",
  "PrintabilityRiskOverlayReply",
  "BestOrientationRequest",
  "BestOrientationReply",
  "ExcludeObjectState",
  "ExcludeObjectCommandRequest",
  "ExcludeObjectCommandPlan",
  "ToolWeights",
  "SpoolmanInventory",
  "SpoolmanCheckRequest",
  "SpoolmanCheckReply",
  "ModelColorUsageRequest",
  "ModelColorUsageReply",
  "SupportInterfaceRequest",
  "SupportInterfaceReply",
  "FilamentPresetMatchRequest",
  "FilamentPresetMatchReply",
  "ShortPrimeTowerRequest",
  "ShortPrimeTowerReply",
  "MoonrakerRpcRequest",
  "MoonrakerRpcReply",
  "MoonrakerTransportSessionPolicy",
  "SubscriptionProfile",
  "LiveMachineControlCommand",
  "PrintWorkflowStoredIntent",
  "ToolHeadMappingList",
  "OptionalSpoolmanCheckReply",
  "MonitorAlertCheckpoint",
  "PrintAlertEvaluateRequest",
  "PrintAlertEvaluateReply",
]);
const definitions = schema.definitions;
const known = new Set();
for (const [name, shape] of Object.entries(definitions)) {
  assert.match(name, /^[A-Z][A-Za-z]+$/);
  if (
    shape.kind === "number" ||
    shape.kind === "integer" ||
    shape.kind === "wholeNumber" ||
    shape.kind === "array"
  ) {
    exact(
      shape,
      shape.kind === "array"
        ? ["kind", "items", "min", "max"]
        : ["kind", "min", "max"],
    );
    assert.ok(
      (shape.kind === "number" ? Number.isFinite(shape.min) : shape.kind === "wholeNumber"
        ? Number.isInteger(shape.min)
        : Number.isSafeInteger(shape.min)) &&
        (shape.kind === "number" || shape.min >= 0) &&
        (shape.kind === "number" ? Number.isFinite(shape.max) : shape.kind === "wholeNumber"
          ? Number.isInteger(shape.max)
          : Number.isSafeInteger(shape.max)) &&
        shape.max >= shape.min,
    );
    if (shape.kind === "array") {
      assert.ok(known.has(shape.items));
      // Past the default node budget only where bulk roots alone reach it.
      assert.ok(shape.max <= schema.bulk.maxNodes);
    }
  } else if (shape.kind === "object" || shape.kind === "union") {
    const key = shape.kind === "object" ? "fields" : "variants";
    exact(shape, ["kind", key]);
    if (shape.kind === "union") assert.ok(Object.keys(shape[key]).length > 0);
    for (const [field, type] of Object.entries(shape[key])) {
      assert.match(field, /^[a-z][A-Za-z0-9]*$/);
      assert.ok(!["constructor", "prototype", "__proto__"].includes(field));
      assert.ok(known.has(type));
    }
  } else if (shape.kind === "enum") {
    exact(shape, ["kind", "values"]);
    assert.ok(
      Array.isArray(shape.values) &&
        shape.values.length > 0 &&
        new Set(shape.values).size === shape.values.length,
    );
    for (const value of shape.values)
      assert.match(value, /^[a-z][a-zA-Z0-9]*$/);
  } else {
    assert.equal(shape.kind, "boolean");
    exact(shape, ["kind"]);
  }
  known.add(name);
}
for (const name of schema.roots) assert.ok(known.has(name));
{
  // A root decoded under the default bounds reaches no array larger than
  // they admit.
  const seen = new Set();
  const visit = (name) => {
    if (seen.has(name)) return;
    seen.add(name);
    const shape = schema.definitions[name];
    if (!shape) return;
    if (shape.kind === "array") {
      assert.ok(shape.max <= schema.maxNodes, `${name} exceeds the default tier`);
      visit(shape.items);
    } else if (shape.kind === "object") Object.values(shape.fields).forEach(visit);
    else if (shape.kind === "union") Object.values(shape.variants).forEach(visit);
  };
  for (const name of schema.roots) if (!schema.bulkRoots.includes(name)) visit(name);
}
assert.deepEqual(definitions.Version, {
  kind: "integer",
  min: schema.version,
  max: schema.version,
});
assert.deepEqual(definitions.SessionVersion, {
  kind: "integer",
  min: schema.sessionVersion,
  max: schema.sessionVersion,
});
const header =
  "// Generated by tools/cross-platform/generate-project-intents.mjs. Do not edit.\n";
const snake = (value) =>
  value.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase()).replace(/^_/, "");
const floating = (value) =>
  /[.e]/i.test(String(value)) ? String(value) : `${value}.0`;
const title = (value) => value[0].toUpperCase() + value.slice(1);
const constants = {
  VERSION: schema.version,
  SESSION_VERSION: schema.sessionVersion,
  MAX_BYTES: schema.maxBytes,
  MAX_NODES: schema.maxNodes,
  MAX_DEPTH: schema.maxDepth,
};
let ts =
  header +
  "import { captureIntent, parseIntentJson, type IntentShape } from '../runtime/project-intents';\n";
for (const [key, value] of Object.entries(constants))
  ts += `export const PROJECT_INTENT_${key} = ${value};\n`;
ts += `const limits = ${JSON.stringify({ maxBytes: schema.maxBytes, maxNodes: schema.maxNodes, maxDepth: schema.maxDepth })};\n`;
ts += `const bulkLimits = ${JSON.stringify(schema.bulk)};\n`;
ts += `const shapes = ${JSON.stringify(definitions, null, 2)} as const satisfies Readonly<Record<string,IntentShape>>;\n`;
let rust =
  header +
  "use serde::Serialize;\nuse serde_json::Value;\nuse super::project_intents::{InvalidIntent, fields, integer, whole_number, number, list};\n";
let kt =
  header +
  "package dev.orcaxr.core\n\nobject ProjectIntents {\n";
for (const [key, value] of Object.entries(constants)) {
  rust += `pub const ${key}: usize = ${value};\n`;
  kt += `    const val ${key} = ${value}\n`;
}
rust += `/// The bulk tier's bounds, for roots carrying a printer's replies decoded.\npub const BULK: super::project_intents::Limits = super::project_intents::Limits { bytes: ${schema.bulk.maxBytes}, nodes: ${schema.bulk.maxNodes}, depth: ${schema.bulk.maxDepth} };\n`;
kt += `    /** The bulk tier's bounds, for roots carrying a printer's replies decoded. */\n    internal val BULK = ProjectIntentLimits(${schema.bulk.maxBytes}, ${schema.bulk.maxNodes}, ${schema.bulk.maxDepth})\n`;
const ktType = (name, qualified = false) => {
  const s = definitions[name];
  if (s.kind === "wholeNumber" || s.kind === "number") return "Double";
  return s.kind === "integer"
    ? s.max <= 65535
      ? "Int"
      : "Long"
    : s.kind === "boolean"
      ? "Boolean"
      : s.kind === "array"
        ? `List<${ktType(s.items, qualified)}>`
        : qualified
          ? `ProjectIntents.${name}`
          : name;
};
const ktString = (value) => JSON.stringify(value).replaceAll("$", "\\$");
for (const [name, shape] of Object.entries(definitions)) {
  const type = `Project${name}Wire`;
  if (
    shape.kind === "number" ||
    shape.kind === "integer" ||
    shape.kind === "wholeNumber" ||
    shape.kind === "boolean" ||
    shape.kind === "array"
  ) {
    ts += `export type ${type} = ${["integer", "wholeNumber", "number"].includes(shape.kind) ? "number" : shape.kind === "boolean" ? "boolean" : `readonly Project${shape.items}Wire[]`};\n`;
    rust += `pub type ${name} = ${["wholeNumber", "number"].includes(shape.kind) ? "f64" : shape.kind === "integer" ? (shape.max <= 65535 ? "u16" : "u64") : shape.kind === "boolean" ? "bool" : `Vec<${shape.items}>`};\n`;
  } else if (shape.kind === "object") {
    ts += `export interface ${type} {${Object.entries(shape.fields)
      .map(([key, type]) => `readonly ${key}: Project${type}Wire;`)
      .join("")}}\n`;
    rust += `#[derive(Debug, Clone, PartialEq, Serialize)]\n#[serde(rename_all="camelCase")]\npub struct ${name} {${Object.entries(
      shape.fields,
    )
      .map(([key, type]) => `pub ${snake(key)}: ${type},`)
      .join("")}}\n`;
    kt +=
      Object.keys(shape.fields).length === 0
        ? `    data object ${name}\n`
        : `    data class ${name}(${Object.entries(shape.fields)
            .map(([key, type]) => `val ${key}: ${ktType(type)}`)
            .join(", ")})\n`;
  } else if (shape.kind === "enum") {
    ts += `export type ${type} = ${shape.values.map((v) => JSON.stringify(v)).join(" | ")};\n`;
    rust += `#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]\n#[serde(rename_all="camelCase")]\npub enum ${name} {${shape.values.map(title).join(",")}}\n`;
    kt += `    enum class ${name} {${shape.values.map(title).join(",")}}\n`;
  } else {
    ts += `export type ${type} = ${Object.entries(shape.variants)
      .map(([key, type]) => `{readonly ${key}:Project${type}Wire}`)
      .join(" | ")};\n`;
    rust += `#[derive(Debug, Clone, PartialEq, Serialize)]\n#[serde(rename_all="camelCase")]\npub enum ${name} {${Object.entries(
      shape.variants,
    )
      .map(([key, type]) => `${title(key)}(${type}),`)
      .join("")}}\n`;
    kt += `    sealed interface ${name} {\n${Object.entries(shape.variants)
      .map(
        ([key, type]) =>
          `        data class ${title(key)}(val value: ${ktType(type, true)}) : ${name}`,
      )
      .join("\n")}\n    }\n`;
  }
  rust += `fn read_${snake(name)}(v:&Value)->Result<${name},InvalidIntent> {\n`;
  kt += `    private fun read${name}(v: Any): ${ktType(name)} {\n`;
  if (shape.kind === "number") {
    rust += `number(v,${floating(shape.min)},${floating(shape.max)})\n`;
    kt += `        return ProjectIntentJson.number(v, ${floating(shape.min)}, ${floating(shape.max)})\n`;
  } else if (shape.kind === "wholeNumber") {
    rust += `whole_number(v,${floating(shape.min)},${floating(shape.max)})\n`;
    kt += `        return ProjectIntentJson.wholeNumber(v, ${floating(shape.min)}, ${floating(shape.max)})\n`;
  } else if (shape.kind === "integer") {
    rust += `Ok(integer(v,${shape.min},${shape.max})? as ${name})\n`;
    kt += `        return ProjectIntentJson.integer(v, ${shape.min}L, ${shape.max}L)${shape.max <= 65535 ? ".toInt()" : ""}\n`;
  } else if (shape.kind === "enum") {
    rust += `match v.as_str() {${shape.values.map((v) => `Some(${JSON.stringify(v)})=>Ok(${name}::${title(v)}),`).join("")}_=>Err(InvalidIntent)}\n`;
    kt += `        return when(v) {${shape.values.map((v) => `${ktString(v)} -> ${name}.${title(v)};`).join("")} else -> throw InvalidProjectIntent()}\n`;
  } else if (shape.kind === "boolean") {
    rust += "v.as_bool().ok_or(InvalidIntent)\n";
    kt += "        return v as? Boolean ?: throw InvalidProjectIntent()\n";
  } else if (shape.kind === "array") {
    rust += `list(v,${shape.min},${shape.max})?.iter().map(read_${snake(shape.items)}).collect()\n`;
    kt += `        val array = ProjectIntentJson.list(v, ${shape.min}, ${shape.max})\n        return List(array.length()) { read${shape.items}(array.get(it)) }\n`;
  } else {
    const entries = Object.entries(
      shape.kind === "object" ? shape.fields : shape.variants,
    );
    rust += `let ${entries.length ? "object" : "_object"}=fields(v,&${JSON.stringify(entries.map(([key]) => key))},${shape.kind === "union"})?;\n`;
    kt += `        val obj = ProjectIntentJson.fields(v, setOf(${entries.map(([key]) => ktString(key)).join(", ")}), ${shape.kind === "union"})\n`;
    if (shape.kind === "object") {
      rust += `Ok(${name}{${entries.map(([key, type]) => `${snake(key)}:read_${snake(type)}(&object[${JSON.stringify(key)}])?,`).join("")}})\n`;
      kt += `        return ${name}${entries.length ? `(${entries.map(([key, type]) => `read${type}(obj.get(${ktString(key)}))`).join(", ")})` : ""}\n`;
    } else {
      rust += `let (key,value)=object.iter().next().ok_or(InvalidIntent)?;\nmatch key.as_str() {${entries.map(([key, type]) => `${JSON.stringify(key)}=>Ok(${name}::${title(key)}(read_${snake(type)}(value)?)),`).join("")}_=>Err(InvalidIntent)}\n`;
      kt += `        return when(val key = obj.keys().next()) {\n${entries.map(([key, type]) => `            ${ktString(key)} -> ${name}.${title(key)}(read${type}(obj.get(key)))`).join("\n")}\n            else -> throw InvalidProjectIntent()\n        }\n`;
    }
  }
  rust += "}\n";
  kt += "    }\n";
  kt += `    private fun write${name}(w: ProjectIntentWriter, v: ${ktType(name)}) {\n`;
  if (shape.kind === "number")
    kt += `        w.number(v, ${floating(shape.min)}, ${floating(shape.max)})\n`;
  else if (shape.kind === "wholeNumber")
    kt += `        w.wholeNumber(v, ${floating(shape.min)}, ${floating(shape.max)})\n`;
  else if (shape.kind === "integer")
    kt += `        w.integer(v.toLong(), ${shape.min}L, ${shape.max}L)\n`;
  else if (shape.kind === "enum")
    kt += `        w.literal(when(v) {${shape.values.map((v) => `${name}.${title(v)} -> ${ktString(v)};`).join("")}})\n`;
  else if (shape.kind === "boolean") kt += "        w.boolean(v)\n";
  else if (shape.kind === "array")
    kt += `        w.array(v, ${shape.min}, ${shape.max}) { write${shape.items}(w, it) }\n`;
  else if (shape.kind === "object")
    kt += `        w.obj {\n${Object.entries(shape.fields)
      .map(
        ([key, type]) =>
          `            w.field(${ktString(key)}) { write${type}(w, v.${key}) }`,
      )
      .join("\n")}\n        }\n`;
  else
    kt += `        w.obj { when(v) {\n${Object.entries(shape.variants)
      .map(
        ([key, type]) =>
          `            is ${name}.${title(key)} -> w.field(${ktString(key)}) { write${type}(w, v.value) }`,
      )
      .join("\n")}\n        } }\n`;
  kt += "    }\n";
}
for (const name of schema.roots) {
  const bulk = schema.bulkRoots.includes(name);
  const tsLimits = bulk ? "bulkLimits" : "limits";
  ts += `export function captureProject${name}(value:unknown):Project${name}Wire { return captureIntent(${JSON.stringify(name)},value,shapes,${tsLimits}) as Project${name}Wire; }\n`;
  ts += `export function decodeProject${name}(text:string):Project${name}Wire { return captureProject${name}(parseIntentJson(text,${tsLimits})); }\n`;
  ts += `export function encodeProject${name}(value:Project${name}Wire):string { return JSON.stringify(captureProject${name}(value)); }\n`;
  if (bulk) {
    rust += `pub fn decode_${snake(name)}(text:&str)->Result<${name},InvalidIntent> {read_${snake(name)}(&super::project_intents::parse_bounded(text,&BULK)?)}\n`;
    rust += `pub fn encode_${snake(name)}(value:&${name})->Result<String,InvalidIntent> {let text=super::project_intents::encode_bounded(value,&BULK)?; decode_${snake(name)}(&text)?; Ok(text)}\n`;
    kt += `    fun decode${name}(text: String): ${ktType(name)} = read${name}(ProjectIntentJson.parse(text, BULK))\n`;
    kt += `    fun encode${name}(value: ${ktType(name)}): String = ProjectIntentWriter(BULK).also { write${name}(it, value) }.finish()\n`;
  } else {
    rust += `pub fn decode_${snake(name)}(text:&str)->Result<${name},InvalidIntent> {read_${snake(name)}(&super::project_intents::parse(text)?)}\n`;
    rust += `pub fn encode_${snake(name)}(value:&${name})->Result<String,InvalidIntent> {let text=super::project_intents::encode(value)?; decode_${snake(name)}(&text)?; Ok(text)}\n`;
    kt += `    fun decode${name}(text: String): ${ktType(name)} = read${name}(ProjectIntentJson.parse(text))\n`;
    kt += `    fun encode${name}(value: ${ktType(name)}): String = ProjectIntentWriter().also { write${name}(it, value) }.finish()\n`;
  }
}
kt += "}\n";
// Every helper must be used. Unreachable definitions indicate schema drift.
for (const name of Object.keys(definitions)) {
  if (!schema.roots.includes(name))
    assert.ok(
      Object.values(definitions).some(
        (s) =>
          s.items === name ||
          Object.values(s.fields ?? s.variants ?? {}).includes(name),
      ),
      `Unreachable ${name}`,
    );
}
// File input avoids bounded subprocess-pipe capacity for a growing schema.
const formatDirectory = mkdtempSync(join(tmpdir(), "orcaxr-project-intents-"));
let formattedRust;
try {
  const path = join(formatDirectory, "bindings.rs");
  writeFileSync(path, rust);
  const formatted = spawnSync("rustfmt", ["+1.94.1", "--edition", "2024", path], {
    stdio: "inherit", timeout: 30000,
  });
  assert.equal(formatted.status, 0, formatted.error?.message);
  formattedRust = readFileSync(path, "utf8");
} finally {
  rmSync(formatDirectory, { recursive: true, force: true });
}
for (const [path, content] of [
  ["contracts/generated/project-intents.ts", ts],
  [
    "core/crates/orcaxr-contracts/src/project_intent_types.rs",
    formattedRust,
  ],
  ["android/core-bridge/src/main/java/dev/orcaxr/core/ProjectIntents.kt", kt],
]) {
  const target = new URL(path, root);
  if (process.argv.includes("--write")) writeFileSync(target, content);
  else
    assert.equal(
      readFileSync(target, "utf8"),
      content,
      `${path} needs regeneration`,
    );
}
console.log("Project intent bindings agree with the shared schema.");
