# Track 3: Printability Heat-Map, Auto-Orient Ranking, U1 Support-Interface Remediation, Klipper Pre-Flight & External Plate Ledger

*   **Author:** ignacio
*   **Status:** Implemented (Automated verification complete; physical Snapmaker U1 and Elegoo Centauri Carbon hardware gates remain open)
*   **Date:** 2026-12-02
*   **Parent Roadmap:** [`roadmap.md`](roadmap.md)

--------------------------------------------------------------------------------

## Overview

Extend OrcaXR's deterministic Rust analysis and Moonraker printer safety pipeline across five cohesive capabilities explicitly partitioned between `orcaxr-project`, `orcaxr-printer`, Android (`:core-bridge`, `:renderer-filament`, `:app`), and post-Track-1 Web UI:

1. **Per-Instance 3D Printability Heat-Map**: Export `1`-byte-per-facet risk bitmasks from `orcaxr-project` keyed by `(plateId, instanceId, volumeId, revision)` and render them in `FilamentScene` (`UBYTE4` vertex attribute `1` swap, reconciled with `"view_show_overhang"`) and Three.js.
2. **Multi-Candidate Best Orientation**: Extract the existing face-normal clustering helper from `placement::auto_orient` (`tool_face_detector`) to pre-score candidate rotations analytically and audit only the top survivors with `printability.rs`'s standard `1.0 mm` grid off the actor thread.
3. **Object-Scoped U1 Multi-Material Support-Interface Remediation**: Evaluate compatible loaded filaments from `ProjectState.filaments.physical`, expand `contracts/project-intents.json` + `generate-project-intents.mjs` for multi-key overrides without unsupported `map` types, and apply 6 support-interface keys at `object_id` scope alongside wipe-tower and nozzle/bed thermal checks.
4. **Klipper `EXCLUDE_OBJECT` & `orcaxr-printer` Spoolman Pre-Flight**: Author `exclude_object = 1` defaults in slice configuration materialization (never inside read-only `slicing/preflight.rs`), validate and confirm exclusions through `orcaxr-printer` (`status.rs`, `control.rs`, `console.rs`), and run Spoolman mass vs remaining-spool checks inside `orcaxr_printer::workflow::Sending::run` (`read_facts`) fed by `orcaxr_gcode::artifact` per-tool grams.
5. **External Multi-Plate Print Queue Ledger**: Track multi-plate run state (`Queued`, `Printing`, `Completed`, `Failed`) in an external local/device ledger keyed by `(projectId, plateId, slicedGcodeSha256)` — strictly outside `ProjectState`, `CommandBus`, and `semanticHash` so print progress never invalidates pre-sliced plates or pollutes CAD undo history.

## The Problem

1. **Heat-Map Volume Aliasing & Re-Upload Cost**: `orcaxr_project::printability` evaluates geometry **per instance** in plate space (`audit_wire` skips degenerate triangles `double_area <= 1e-9`), whereas naive keying by `volumeId` collides when rotated instances share a volume in `FilamentScene`, and naive re-meshing violates `< 16 ms` toggle latency.
2. **Risk of Duplicating `placement::auto_orient`**: [`placement/mod.rs`](../../core/crates/orcaxr-project/src/placement/mod.rs#L729-L958) already implements coplanar normal clustering (`dot >= 0.998`), overhang/contact/COM scoring, and `lay_on_face`. Building a separate solver with a `2.0 mm` grid breaks [`printability.rs`](../../core/crates/orcaxr-project/src/printability.rs)'s `1 cell = 1.0 mm` bridge span calculation and adds duplicate MCP/UI surfaces.
3. **Wire Schema & Scope Precedence Gaps for Multi-Material Remediation**: `tools/cross-platform/generate-project-intents.mjs` enforces a hardcoded `schema.roots` list, requires lowerCamelCase enum variants, permits no `map` type, and [`contracts/project-intents.json`](../../contracts/project-intents.json#L7657-L7666) defines `PrintabilityRemediation` with scalar `settingKey`/`recommendedValue` fields consumed by [`PrintSettingsTools.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/mcp/tools/PrintSettingsTools.kt). Meanwhile, project-scope overrides silently lose to `object > part > height range` settings on mixed plates.
4. **Preflight Purity, 4-Head Spoolman Mapping & Queue Slice Invalidation**: [`slicing/preflight.rs`](../../core/crates/orcaxr-project/src/slicing/preflight.rs#L1-L6) is strictly read-only; Moonraker `/server/spoolman/status` exposes only one `active_spool_id` without native 4-head lane mapping; `orcaxr-printer/src/tools.rs` lacks `weight_g`; and storing runtime `plateQueue` inside canonical `ProjectState` (`Metadata/orcaxr/project-v1.json`) bumps `ProjectRevision` and immediately invalidates pre-sliced Plates 2–3 in [`SendFlow.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/send/SendFlow.kt#L24-L25) and [`PrepareScreen.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/prepare/PrepareScreen.kt#L239).

## Goals

*   **G1 — Per-Instance `1:1` Heat-Map & `< 16 ms` Attribute Swap**: Emit exact `1`-byte/facet bitmasks (padded `0x00` for degenerate/non-Model facets) via paged binary handles and swap `UBYTE4` vertex attribute `1` on `FilamentScene` without mutating canonical `Geometry.colors`.
*   **G2 — Analytic Pre-Score + `1.0 mm` Top-K Auto-Orient**: Reuse a `pub(crate)` clustering helper from `placement::auto_orient` and audit only top 3–4 candidates off-actor under `< 500 ms` on 100k-facet meshes.
*   **G3 — Safe U1 Support-Interface Remediation**: Recommend/apply the 6 support-interface keys at `object_id` scope using `ProjectState.filaments.physical`, wipe-tower activation, and nozzle/bed temperature validation.
*   **G4 — Guarded Klipper `EXCLUDE_OBJECT` & `workflow.rs` Spoolman Warnings**: Extend `orcaxr-printer` (`status.rs`, `control.rs`, `workflow.rs`, `tools.rs`) with object exclusion and multi-tool spool warnings via existing `PendingConfirmation` and `SendDialogView`.
*   **G5 — Non-Invalidating Multi-Plate Queue Ledger**: Track plate queue execution externally so `Slice All Plates` caches survive Plate 1 -> Plate 2 handoffs.

## Non-Goals

*   **Modifying SceneCore `1.0.0-rc01` Tabletop Painting / AR Overlays**: Remains deferred per [`roadmap.md`](roadmap.md).
*   **Shipping Web UI Panels Inside Track 1**: Web `PrintabilityCard`, heat-map, Best Orientation, and Klipper panels wire up against `ProjectSessionSupervisor` only after Track 1 ([`browser-rust-core-cutover.md`](browser-rust-core-cutover.md)) lands.
*   **Post-Slice Arbitrary Toolhead Reassignment**: Reassigning filaments to incompatible temperatures/offsets after slicing requires re-slicing rather than bypassing slicer safety.

## Critical User Journeys

### CUJ 1 — Inspect Overhang Risk Heat-Map & Apply Top Orientation Candidate
1. User opens `PrintabilityCard` ([`PrepareScreen.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/prepare/PrepareScreen.kt#L534)) and runs audit (or triggers `"view_show_overhang"`).
2. `FilamentScene` toggles risk coloring in `< 16 ms` (measured at 250k facets) per object instance without reloading positions/indices or losing canonical painted colors.
3. User clicks **Suggest Best Orientation**, compares up to 3 deduplicated candidates (`supportReductionPercent`, `bedContactGainMm2`, `heightDeltaMm`), and applies Candidate 1 as an undoable placement command (`AutoOrient` / `Rotate`).

### CUJ 2 — Object-Scoped U1 Dissimilar Support Interface Remediation
1. Plate contains a PLA model (`Slot 0`) and loaded PETG (`Slot 1`) in `ProjectState.filaments.physical`.
2. Printability detects overhang risk above threshold (`overhang_over_bed_area_mm2 > 25.0 mm²` or `severe_overhang_percent >= 5.0%`) and surfaces `configureSupportInterface` carrying `extruderSlot = 2` (`1`-based `0`-indexed `Slot 1 + 1`), normalized material check, thermal check, wipe-tower requirement, and the `6` support-interface setting overrides.
3. User clicks **Apply** in `PrintabilityCard` (or confirms via `PrintSettingsTools`), writing overrides at `object_id` scope so height/part overrides do not silently suppress them.

### CUJ 3 — Pre-Flight Spoolman Deficit Warning & Live `EXCLUDE_OBJECT`
1. User taps **Send to Printer**. `orcaxr_printer::workflow::Sending::run` (`read_facts`) reads tool weights from `PrintJobArtifacts` (`orcaxr_gcode::artifact`) alongside Moonraker Spoolman inventory and configured lane-to-spool bindings.
2. When `estimated_g * 1.10 > remaining_g`, `PrintWorkflowConfirmation.warnings` warns without blocking **Upload only**, and requires explicit warning acknowledgement in `SendDialog` to enable **Upload and start print**.
3. During printing on Klipper (`exclude_object` active), user selects a detached object in `DeviceScreen` (confirmed list + optional 2D polygon map), confirms via `DeviceConfirmationDialogs`, and `control.rs`/`console.rs` validates object membership and sanitization before sending `EXCLUDE_OBJECT NAME=...`.

### CUJ 4 — Multi-Plate Queue Without Invalidating Cached Slices
1. User slices Plate 1, Plate 2, and Plate 3 of a multi-plate `.3mf`, tagging them queued in the external plate queue ledger.
2. Plate 1 completes (`PrintJobSnapshot` transitions `printing -> complete`); external ledger marks Plate 1 `Completed` using `(projectId, plateId, slicedGcodeSha256)`. `ProjectState`, `ProjectRevision`, and `semanticHash` remain unchanged, so Plate 2's pre-sliced G-code stays valid for immediate send.

## Technical Plan

### Architecture & Contract Changes

1. **Intent Schema & Generator Updates ([`contracts/project-intents.json`](../../contracts/project-intents.json), [`tools/cross-platform/generate-project-intents.mjs`](../../tools/cross-platform/generate-project-intents.mjs))**:
   * Update BOTH `contracts/project-intents.json` (`"roots"`, `"bulkRoots"`) and `generate-project-intents.mjs`'s hardcoded `assert.deepEqual(schema.roots, [...])` (`#L54-L336`).
   * Keep `PrintabilityRemediationKind` lowerCamelCase (`configureSupportInterface`, `#L385`). Replace scalar-only `PrintabilityRemediation` with either a backward-compatible optional `overrides: PrintabilitySettingOverrides` array (`PrintabilitySettingOverride { settingKey: EditText, value: EditText }`) + `extruderSlot: OptionalExtruderSlot`, or a schema `union` (`ScalarSetting` | `ConfigureSupportInterface`) — **never** `"kind": "map"` (`#L341-L390` forbids `map`).
   * Put bounded large arrays (such as `ExcludeObjectState` polygon vertices, capped at `<= 128` objects × `<= 64` `[x, y]` points, and `BestOrientationReply`) under `"bulkRoots"` when exceeding standard `maxNodes` bounds, and stream large per-facet heat-map bytes over paged binary handles (`ProjectMeshPacket` pattern).
   * Exact new schemas: `PrintabilityRiskOverlayRequest` / `Reply` (keyed by `(plateId, instanceId, volumeId, revision)` + handle ID / refusal), `BestOrientationRequest` / `Reply` (top 3 `OrientationCandidate`s + baseline metrics), `ExcludeObjectCommand` (`printerEpoch`, `jobFilename`, `objectName`), `SpoolmanInventory` (`SpoolmanSpool`), and extended `PrintWorkflowConfirmation` warning fields.

2. **3A — Per-Instance `1:1` Printability Heat-Map (`orcaxr-project`, `FilamentScene`, JNI/WASM)**:
   * [`core/crates/orcaxr-project/src/printability.rs`](../../core/crates/orcaxr-project/src/printability.rs): Emit `1` byte per mesh facet (`vol.indices.len() / 3`), writing `0x00` for skipped degenerate facets (`double_area <= 1e-9`) and non-`Model` roles, keyed per `(plateId, instanceId, volumeId, revision)` alongside facet count validation.
   * Bitmask color precedence (highest severity wins when multiple bits set): `SevereOverhang (0x02)` > `Floating (0x10)` > `ThinFeature (0x08)` > `Overhang (0x01)` > `LongBridge (0x04)`. Note canonical naming (`thin_feature`, area/percent/`max_bridge_span_mm` rather than raw bridge counts).
   * Android JNI handle: Register `PrintabilityOverlay` in [`core/crates/orcaxr-android/src/project/mod.rs`](../../core/crates/orcaxr-android/src/project/mod.rs) (`enum Record`) and declare JNI readers on [`NativeProject.java`](../../android/core-bridge/src/main/java/dev/orcaxr/core/NativeProject.java) -> regenerate `bindings.rs` via `node tools/cross-platform/generate-project-jni.mjs --write`.
   * [`FilamentScene.kt`](../../android/renderer-filament/src/main/java/dev/orcaxr/renderer/filament/FilamentScene.kt): Store canonical vertex/facet paint in `Geometry.colors: IntArray?`. When heat-map mode (`RenderOverlayMode.PrintabilityHeatmap`, unified with `"view_show_overhang"` in [`ProjectModel.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/project/ProjectModel.kt) and [`AppActions.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/shell/AppActions.kt)) is active, upload overlay colors directly into `Chunk` vertex buffer attribute `1` (`UBYTE4`, partial chunk updates `setBufferAt`) — if two instances share one `volumeId` with differing per-instance masks, instantiate separate `RenderGeometry` entries per distinct `(volumeId, maskHash)`. Restore canonical colors via `Geometry.colors` without re-uploading positions/indices.

3. **3B — Multi-Candidate Best Orientation Reusing `placement::auto_orient`**:
   * Extract a `pub(crate)` coplanar-normal clustering and analytic scoring helper (`dot >= 0.998`, top planar clusters + fixed `[±X, ±Y, ±Z]` cardinal axes) from [`core/crates/orcaxr-project/src/placement/mod.rs`](../../core/crates/orcaxr-project/src/placement/mod.rs#L729-L958) (already backing `"tool_face_detector"`).
   * Rank candidates analytically in `O(N)` first (handling multi-volume `VolumeRole::Model` merging, refusing/guarding negative-determinant mirrors & non-uniform scale, and composing rather than dropping yaw invariance around `+Z`), deduplicating candidates whose rotated `+Z` directions agree (`dot >= 0.999` after centering XY & `minZ = 0`), then execute unmodified `1.0 mm`-grid `printability::audit_wire` **only on the top 3–4 survivors** plus the current baseline orientation (off-actor on `Dispatchers.Default` with immutable snapshot + `AssetLease`).
   * Define explicit zero-denominator fallbacks (`supportReductionPercent = 0` if baseline overhang is `0`; omit or tag `"Already optimal"` when candidate delta is `0`) and warn when reorientation invalidates existing `LayerRange` height modifiers.

4. **3C — Object-Scoped U1 Multi-Material Support-Interface Remediation**:
   * Resolve candidate materials directly from `ProjectState.filaments.physical` (`syncPhysicalFilaments`) — keeping `printability.rs` free of live Moonraker socket state.
   * Normalize material family names (`PLA`, `PLA+` -> `PLA`; `PETG`, `PETG-CF` -> `PETG`; `ABS`, `ASA`, `HIPS`, `PVA`, `BVOH`), match asymmetric **model primary -> breakaway interface** pairs (`PLA` -> `PETG`, `PETG` -> `PLA`, `ABS/ASA` -> `HIPS`, `PLA` -> `PVA/BVOH`), verify bed temperature & nozzle temperature range compatibility between pair materials, and verify `extruder_count >= 2` from active printer machine config.
   * Apply all `6` overrides at **`object_id` scope** (`object > part > height range` engine precedence): `support_interface_filament` (`1`-based extruder index = `slot_index + 1`), `support_interface_pattern = "rectilinear"`, `support_top_z_distance = "0"`, `support_bottom_z_distance = "0"`, `support_interface_spacing = "0"`, `support_interface_top_layers = "2"`, plus enabling plate wipe-tower readiness when multi-tool support is active. Update [`PrintSettingsTools.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/mcp/tools/PrintSettingsTools.kt#L260-L268) and `PrepareModel` to commit multi-key remediations atomically.

5. **3D — Klipper `EXCLUDE_OBJECT` & `orcaxr-printer::workflow` Spoolman Pre-Flight**:
   * **Slice Authoring (`exclude_object = 1`)**: Materialize `exclude_object = 1` default in [`core/crates/orcaxr-project/src/slicing/plate.rs`](../../core/crates/orcaxr-project/src/slicing/plate.rs#L179) (`plate_print_overrides`) / [`core/crates/orcaxr-archive/src/bbs/model/settings/mod.rs`](../../core/crates/orcaxr-archive/src/bbs/model/settings/mod.rs) when resolved machine `gcode_flavor == "klipper"` and neither object/plate/project config explicitly sets `exclude_object = 0`. Never mutate config inside read-only [`slicing/preflight.rs`](../../core/crates/orcaxr-project/src/slicing/preflight.rs#L1-L6). Record any expected G-code delta against the `11` canonical fixtures in [`native-slice-fixtures.md`](../engineering/native-slice-fixtures.md).
   * **Printer Exclusion (`orcaxr-printer`)**: Expand `status::OBJECTS` (`status.rs:16`, `[&str; 7]` adding `"exclude_object"`) and `QUERY_PATH`. Route exclusion via `control.rs`/`console.rs`, checking `[exclude_object]` availability in printer objects list (emitting an actionable hint if `[exclude_object]` or `[file_manager] enable_object_processing` is unconfigured), strict active-object set membership, strict Jinja/quote/newline rejection on G-code `EXCLUDE_OBJECT NAME=...`, and `PrinterSessionLease` (`epoch`) binding. Wire through [`core/crates/orcaxr-android/src/project/printer.rs`](../../core/crates/orcaxr-android/src/project/printer.rs), [`NativeProject.java`](../../android/core-bridge/src/main/java/dev/orcaxr/core/NativeProject.java), `core-bridge` wrappers (`PrinterExchanges.kt`, `PrinterSessionClient.kt`, `PrintWorkflowClient.kt`), and [`DeviceScreen.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/device/DeviceScreen.kt#L245) (`DeviceConfirmationDialogs` + extended `PendingConfirmation` carrying `(printerEpoch, jobFilename, objectName)`), starting with a clean selectable object list + optional 2D bed polygon preview.
   * **Spoolman Check (`orcaxr-printer::workflow` & `orcaxr-gcode`)**: Expose `ArtifactSummary.per_tool[].weight_g` (`orcaxr-gcode/src/artifact.rs`) through `ToolUsageScanner` / `PrintJobArtifacts` (`orcaxr-printer/src/tools.rs`, which already depends on `orcaxr-gcode`). Extend `workflow.rs::read_facts` to query Moonraker Spoolman `/server/spoolman/status` and `/api/v1/spool?allow_archived=false` when Spoolman component is present, using explicit per-toolhead lane-to-spool bindings stored in printer/AMS config (`Tool 0..N` -> `spool_id`, falling back to `active_spool_id` on single-head printers like Elegoo Centauri Carbon). Emit typed deficit warnings (`estimated_g * 1.10 > remaining_g`) in `PrintWorkflowConfirmation.warnings`, keeping **Upload only** enabled in `SendDialog` while gating **Upload and start print** behind explicit warning confirmation.

6. **3E — External Multi-Plate Print Queue Ledger**:
   * Do **NOT** modify `ProjectState`, `CommandBus`, `ENVELOPE_PATH`, or `semanticHash`.
   * Store plate run status (`Queued`, `Printing`, `Completed`, `Failed`, `lastJobId`, `lastPrinterId`, `updatedAtEpochMs`) in a local app/device JSON store (`PlateQueueStore` in `:app`, or optional unhashed auxiliary sidecar only if archive portability is explicitly added later) keyed by `(projectId, plateId, slicedGcodeSha256)`.
   * Clean up orphaned entries when plates are deleted/re-sliced without touching `ProjectRevision` (`SendGuard.current` in [`SendFlow.kt#L24-L25`](../../android/app/src/main/java/dev/orcaxr/nativeapp/send/SendFlow.kt#L24-L25) stays invariant).

7. **Post-Track-1 Web UI Integration**:
   * Once Track 1 finishes, expose Heat-Map toggle (`view_show_overhang` / `PrintabilityCard`), Orientation suggestions, Klipper `EXCLUDE_OBJECT` list/map, Spoolman warnings in `PrintSubmissionDialog.ts`, and external queue badges via [`web/src/actions/groups/*.ts`](../../web/src/actions/groups/view.ts), [`web/src/actions/UiState.ts`](../../web/src/actions/UiState.ts), `generate-action-catalog.mjs --write` (updated `FIELDS` allowlist -> `core/crates/orcaxr-contracts/src/capabilities/generated.rs`), and `npm --prefix web run l10n:sync`.

### Alternatives Considered

*   **Store `plateQueue` Inside Canonical `ProjectState` (`Metadata/orcaxr/project-v1.json`)**: Incrementing `ProjectRevision` and `semanticHash` on print completion immediately invalidates pre-sliced `Slice All Plates` outputs (`SendGuard.current`), marks clean projects dirty, and mixes live shop-floor telemetry with CAD undo history.
*   **Build Separate `rank_orientations` Solver Ignoring `placement::auto_orient`**: Duplicates normal clustering and triangle walking while altering bridge cell math (`2.0 mm` vs `1.0 mm`). Extending existing `placement::auto_orient` + selective top-3 `audit_wire` avoids solver drift and cuts runtime cost.
*   **Implement Spoolman Deficit Math in Kotlin `SendFlow.kt` & Web `PrintSubmissionDialog.ts`**: Splits workflow safety authority across UI hosts instead of keeping it tested once inside Rust `orcaxr_printer::workflow`.

## Risks & Mitigations

| Risk | Severity | Mitigation |
|---|---|---|
| Per-instance `FilamentScene` heat-map toggling exceeds `16 ms` on shared-volume indexed meshes at 250k facets | High | Pre-allocate/swap compact `UBYTE4` attribute `1` buffers directly per `16,384`-facet chunk; split `Geometry` instances lazily when instance masks differ; verify timing in an opt-in `:renderer-filament` benchmark test |
| Snapmaker U1 multi-head Spoolman binding lacks native Moonraker multi-extruder endpoint | High | Store explicit local `toolIndex -> spoolId` mapping on `DeviceModel` / printer prefs (editable before send), gracefully warning `'Spool unmapped for Head N'` rather than silently trusting single `active_spool_id` |
| Enabling `exclude_object = 1` automatically changes `v2.3.4` canonical slice fixture outputs | Medium | Author `exclude_object = 1` via `plate_print_overrides` / machine profile defaults while leaving explicit fixture overrides intact; verify `slice-reference.mjs` / `parity:oracles` before landing |
| New `ExcludeObjectState` polygon arrays exceed stateless JSON node/byte bounds | Medium | Place under `bulkRoots` (`generate-project-intents.mjs`), cap polygons (`<= 128` objects × `<= 64` vertices), and test decoder boundary rejections |

## Non-Functional Requirements

*   **Latency**: 250k-facet printability audit + `1`-byte/facet mask export stays `< 100 ms` on release `wasm32` / Android ARM64; `< 16 ms` heat-map attribute swap in `FilamentScene`; `< 500 ms` top-3 orientation ranking on 100k facets (`opt-in` perf assertion env flag in CI to avoid shared-runner flakes).
*   **Localization & Catalog Parity**: Register all new Android UI strings in [`contracts/android-strings.json`](../../contracts/android-strings.json) and Web messages before running verification scripts.

--------------------------------------------------------------------------------

## Detailed Implementation Plan

### Item 1: Contracts, Generators & Rust Core (`orcaxr-contracts`, `orcaxr-project`, `orcaxr-archive`)
**Modify**: [`contracts/project-intents.json`](../../contracts/project-intents.json), [`tools/cross-platform/generate-project-intents.mjs`](../../tools/cross-platform/generate-project-intents.mjs), [`core/crates/orcaxr-contracts/src/project_intent_types.rs`](../../core/crates/orcaxr-contracts/src/project_intent_types.rs), [`core/crates/orcaxr-project/src/printability.rs`](../../core/crates/orcaxr-project/src/printability.rs), [`core/crates/orcaxr-project/src/placement/mod.rs`](../../core/crates/orcaxr-project/src/placement/mod.rs), [`core/crates/orcaxr-project/src/slicing/plate.rs`](../../core/crates/orcaxr-project/src/slicing/plate.rs), [`core/crates/orcaxr-archive/src/bbs/model/settings/mod.rs`](../../core/crates/orcaxr-archive/src/bbs/model/settings/mod.rs)
*   Add contract types (`bulkRoots` for polygon lists, lowerCamelCase `configureSupportInterface` + array of overrides, `1:1` per-instance overlay metadata) and synchronize `generate-project-intents.mjs` (`schema.roots`).
*   Extract `pub(crate)` normal clustering in `placement/mod.rs`, add analytic + top-3 `audit_wire` orientation ranking, emit `1`-byte/facet bitmasks in `printability.rs`, enforce object-scoped U1 support-interface remediation rules, and author Klipper `exclude_object = 1` defaults in `plate.rs` / `settings/mod.rs`.

### Item 2: Printer Safety & Per-Toolhead Mass (`orcaxr-printer`, `orcaxr-gcode`)
**Modify**: [`core/crates/orcaxr-gcode/src/artifact.rs`](../../core/crates/orcaxr-gcode/src/artifact.rs), [`core/crates/orcaxr-printer/src/tools.rs`](../../core/crates/orcaxr-printer/src/tools.rs), [`core/crates/orcaxr-printer/src/status.rs`](../../core/crates/orcaxr-printer/src/status.rs), [`core/crates/orcaxr-printer/src/control.rs`](../../core/crates/orcaxr-printer/src/control.rs), [`core/crates/orcaxr-printer/src/console.rs`](../../core/crates/orcaxr-printer/src/console.rs), [`core/crates/orcaxr-printer/src/workflow.rs`](../../core/crates/orcaxr-printer/src/workflow.rs)
*   Propagate per-tool `weight_g` through `PrintJobArtifacts` / `ToolUsageScanner`; decode `exclude_object` status (`OBJECTS: [&str; 7]`); add guarded `EXCLUDE_OBJECT` validation bound to `PrinterSessionLease`; add Spoolman deficit checks in `workflow::read_facts`.

### Item 3: JNI, WASM, `:core-bridge`, Filament Heat-Map, Android UI & External Queue Ledger
**Modify / Create**: [`core/crates/orcaxr-wasm/src/project.rs`](../../core/crates/orcaxr-wasm/src/project.rs), [`core/crates/orcaxr-android/src/project/mod.rs`](../../core/crates/orcaxr-android/src/project/mod.rs), [`core/crates/orcaxr-android/src/project/printer.rs`](../../core/crates/orcaxr-android/src/project/printer.rs), [`core/crates/orcaxr-android/src/project/bindings.rs`](../../core/crates/orcaxr-android/src/project/bindings.rs), [`NativeProject.java`](../../android/core-bridge/src/main/java/dev/orcaxr/core/NativeProject.java), `tools/cross-platform/generate-project-jni.mjs`, [`FilamentScene.kt`](../../android/renderer-filament/src/main/java/dev/orcaxr/renderer/filament/FilamentScene.kt), [`ProjectModel.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/project/ProjectModel.kt), [`PrepareModel.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/prepare/PrepareModel.kt), [`PrepareScreen.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/prepare/PrepareScreen.kt), [`PrintSettingsTools.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/mcp/tools/PrintSettingsTools.kt), [`OrcaAiAssistant.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/ai/OrcaAiAssistant.kt), [`DeviceModel.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/device/DeviceModel.kt), [`DeviceScreen.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/device/DeviceScreen.kt), [`SendFlow.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/send/SendFlow.kt), [`SendDialog.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/send/SendDialog.kt), [`SpatialPrinterMonitor.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/xr/ui/SpatialPrinterMonitor.kt), `PlateQueueStore.kt` (**Create**), [`contracts/android-strings.json`](../../contracts/android-strings.json)
*   Expose WASM/JNI endpoints, implement Filament `UBYTE4` attribute swap (`RenderOverlayMode` + `"view_show_overhang"`), wire Best Orientation + U1 support chips in `PrintabilityCard` / MCP / AI, add `EXCLUDE_OBJECT` list + `DeviceConfirmationDialogs` + Spoolman confirmation in `SendDialog`, and implement external `PlateQueueStore` keyed by `(projectId, plateId, slicedGcodeSha256)`.

### Item 4: Post-Track-1 Web Surfaces & Action Catalog Regeneration
**Modify / Create**: [`web/src/actions/groups/view.ts`](../../web/src/actions/groups/view.ts), [`web/src/actions/UiState.ts`](../../web/src/actions/UiState.ts), [`tools/cross-platform/generate-action-catalog.mjs`](../../tools/cross-platform/generate-action-catalog.mjs), [`core/crates/orcaxr-contracts/src/capabilities/generated.rs`](../../core/crates/orcaxr-contracts/src/capabilities/generated.rs), `web/src/ui/dom/PrintabilityCard.ts` (**Create**), `web/src/ui/dom/{PrintSubmissionDialog.ts, PrintJobConfirmDialog.ts, PrintJobPanel.ts}` (plus L10n `web/src/l10n/` & `web/public/l10n/`)
*   Expose Heat-Map, Best Orientation, Support Remediation, Klipper exclusion, Spoolman warnings, and external browser queue badges after Track 1 lands; regenerate `generated.rs` and run `npm --prefix web run l10n:sync`.

### Verification Plan

*   **Rust Core & Vectors** (Verified):
    *   - [x] `(cd core && CARGO_INCREMENTAL=0 RUSTFLAGS="-C debuginfo=0" cargo test --workspace --all-features --locked --jobs 4)` — full workspace passed including Track 3A/3B/3C `printability` (9 tests) and Track 3D `klipper_automation` (2 tests) + all 17 `orcaxr-printer` vector suites.
    *   - [x] `(cd core && ORCAXR_PERF_ASSERTS=1 cargo test --release -p orcaxr-project --test printability)` — all 9 tests passed in `0.05 s` (250k-facet audit `< 100 ms`).
    *   - [x] `node tools/cross-platform/generate-project-intents.mjs && node tools/cross-platform/generate-project-jni.mjs` (`492` project JNI exports verified).
    *   - [x] Host JVM JNI + Moonraker + external slicer client tests (`project-jni-test.mjs`, `moonraker-client-test.mjs`, `external-slicer-client-test.mjs`).
*   **WASM & Web** (Verified):
    *   - [x] `build-wasm.py` + `package-browser-core.mjs --write` for all 3 cores (`computation` `467eec459895`, `project` `f729def9ed5c`, `printer` `a3d62e553d14`).
    *   - [x] `npm --prefix web run core:verify`, `security:check`, `settings:verify`, `l10n:verify`, `l10n:sweep`, `typecheck`, `lint`, `test:project`, `test:integration`, `build`, `offline:check`, `size:check`, `project-wasm-test.mjs`, `printer-wasm-test.mjs`, `plate-queue-store.test.ts`, `print-job-status.test.ts`, and `catalogs.test.ts`.
    *   - [x] `node --import ./web/node_modules/tsx/dist/loader.mjs tools/cross-platform/android-strings.mjs` (`804` mapped browser resources across 19 languages, `0` refused).
*   **Android** (Verified):
    *   - [x] `build-android.py` (dual-ABI `arm64-v8a` + `x86_64`), `./gradlew :renderer-api:testDebugUnitTest :app:testDebugUnitTest :app:lintDebug :app:assembleDebug --dependency-verification strict`, and `verify-artifacts.py --wasm --project-wasm --printer-wasm --apk android/app/build/outputs/apk/debug/app-debug.apk` (`26` native libraries, 16 KB alignment verified).
    *   - [x] `PrintabilityHeatmapTest` (`:renderer-api`) verifies strict highest-severity precedence, shared-volume instance `maskHash` splitting, canonical color restoration, and 250k-facet chunk packing budget; `PlateQueueStoreTest` (`:app`) verifies external ledger persistence and `ProjectRevision` / `SendGuard.current` invariance.
*   **Physical Hardware Qualification Gates (Remain Unchecked Until Executed)**:
    *   - [ ] **Snapmaker U1**: Live multi-part plate `EXCLUDE_OBJECT` cancellation, PLA + PETG `object_id`-scoped `0 mm` support-interface test print, 4-head Spoolman deficit warning check, and 2-plate queue run without Plate 2 slice invalidation.
    *   - [ ] **Elegoo Centauri Carbon**: Live single-extruder Spoolman warning check and Klipper `EXCLUDE_OBJECT` cancellation.
