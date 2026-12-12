# Change Model Colors (Simultaneous Scoped Color Remapping)

* **Author:** ignacio
* **Status:** Proposed
* **Date:** 2026-12-12

--------------------------------------------------------------------------------

## Overview

OrcaXR users import multi-color 3D models or paint models with multiple filaments, then adapt those colors to the spools loaded on their printer (such as a 4-head Snapmaker U1) or test alternate color schemes—including **virtual (mixed) filaments**.

* **Virtual (mixed) filament:** A user- or solver-defined blended color printed on a multi-head printer by alternating or dithering two compatible physical spools loaded in the printer heads. Virtual filaments are unavailable on single-extruder printers (such as the Elegoo Centauri Carbon) or between incompatible materials (such as PLA and PETG).
* **Full-Spectrum matching:** OrcaXR's perceptual color-matching algorithm (CIEDE2000 ΔE) that approximates target model colors using available physical spools or 2-spool blended virtual filaments.

This design defines **Change Model Colors** (`model_remap_colors`): a cross-surface UI backed by a simultaneous, scoped model-assignment remap command (`RemapModelColors`) and a locale-free color-usage snapshot query (`model_color_usage`) across the shared Rust core (`orcaxr-project`), TypeScript runtime, and Kotlin bridge. In normal browser execution, `ProjectSessionBridge` runs commands on the Rust WASM worker and mirrors them in TypeScript (`LocalProjectSessionTransport`) for projection and semantic-hash parity; the same TypeScript implementation also serves as the runtime fallback under `?project-core=typescript` or worker degradation.

Users tap one entry button to open a non-blocking panel beside the 3D model, view only colors used in their chosen scope, stage multiple replacements or swaps across physical spools and virtual filaments, preview changes non-destructively in 3D where supported, and commit all staged changes in one Undo entry. The same engine powers Android voice and MCP (`remap_filaments`) commands.

## The Problem

Changing multiple colors on a model currently fails or requires workarounds across the UI, engine, and voice paths:

1. **No multi-color remapping UI:** `SelectionFilamentBar` assigns a single filament to an entire selection (overwriting multi-color parts rather than remapping per color). No UI lets users inspect a model's active colors, stage multiple replacements or swaps at once, or remap into virtual filaments.
2. **Full-cycle swap corruption in the Android bridge:** `ProjectWorkspace.remapFilaments` emulates swaps sequentially by borrowing an unused filament as a temporary bridge slot. When every available slot participates in a cycle (for example, a 4-color permutation on a 4-head Snapmaker U1 or a 2-color swap on a 2-filament project), no unused bridge exists and the sequential pass collapses colors into one slot. Even when an unused slot exists, the heuristic can pick a filament already painted on the model, a disabled slot, or a virtual filament that triggers a domain refusal.
3. **Virtual filament recipes block physical-to-virtual remapping:** The existing `RemapFilaments` command handles global filament library consolidation, so it also rewrites component references inside `state.filaments.mixed` recipes. Because Snapmaker OrcaSlicer v2.3.5 prohibits nested virtual mixes, remapping a physical color (such as Blue) to a virtual filament fails whenever any existing virtual recipe in the project uses Blue as an ingredient.
4. **Unscoped project mutation and voice/MCP gaps:** The Android voice/MCP tool `remap_filaments` filters out virtual filaments (`!it.mixed`), advertises `scope: "model"` while rewriting every plate in the project, and reports internal command step counts as "scope(s)".
5. **Incomplete and serialization-heavy color inspection:** Android calls `workspace.exportJson().get()` (up to 8 MiB of serialized project JSON) and parses it in Kotlin to determine which colors a model uses, while TypeScript's `extractModelColorUsages` skips `volume.annotations.refinement.color`, missing colors that exist only in subdivided brush-painted facets.
6. **Narrow existing color-recreation dialog:** `RecreateModelColorsDialog` handles only project-wide automated printer matching and cannot be used for manual per-color replacements, swaps, or scoped editing; adding a second unrelated manual dialog would duplicate UI surfaces, localization strings, and spatial panels across Android 2D, Android XR, Web DOM, and WebXR.

## Goals

* **One-tap entry across all target surfaces:** Register a canonical `model_remap_colors` action in `ActionRegistry` accessible from the workspace toolbar, selection bar, Filaments panel (Android 2D, Android XR `SpatialInspector`, Web DOM), WebXR inspector panel, object/plate context menus, and Command Palette.
* **Simultaneous, cycle-safe, scoped remapping in one Undo step:** Remap any combination of 1-to-1 replacements, chains (`A → B`, `B → C`), arbitrary cycles (including full 4-slot rotations), and intentional merges (`A → C`, `B → C`) in a single simultaneous pass over a concrete captured scope (`objects`, `plate`, or `project`), recording one Undo/Redo entry with bit-exact hash parity between Rust WASM and TypeScript.
* **Physical and virtual filament support:** Allow physical spools, existing virtual filaments, and unassigned (`None`) model defaults as sources; allow enabled physical spools, existing enabled virtual filaments, and atomic inline Full-Spectrum mixes (`newMixedFilaments`) as destinations—without mutating `state.filaments.mixed` recipe components or leaving orphan recipes on cancel or no-op.
* **Shared non-blocking UI surface across form factors:** Present active colors in a non-blocking surface reusing existing platform hosts (Android phone non-modal sheet, foldable/tablet `StudioShell` secondary pane, Android XR Right `SpatialInspector` slot, Web DOM docked side panel, and WebXR paged `XrUiAdapter` panel inside `XrImmersiveShell`), including a one-tap **"Auto-match printer colors"** action that pre-fills current-color ΔE2000 matches.
* **Low-overhead, complete color-usage queries:** Replace Android's 8 MiB `exportJson()` scanner and TypeScript's incomplete scanner with one shared, locale-free `model_color_usage(scope)` snapshot query that groups by canonical `Option<FilamentId>`, inspects both whole painted facets and subdivided refinement trees, and runs off the UI and authority thread (the single-threaded project-session owner).
* **Non-destructive 3D preview:** Display live color feedback on Android 2D and Android XR's primary `SpatialMainPanel` (both rendered with Google's Filament 3D renderer via `SceneSync`) and on Web/WebXR (Three.js isolated preview materials and in-place paint overlays) without mutating canonical state or `RenderVolume`, while keeping optional Android XR `SpatialTabletopPreview` commit-only.
* **Voice and MCP parity:** Route Android `remap_filaments` model scopes through `RemapModelColors`, delete the temporary-bridge workaround, expose sanitized compact virtual-filament aliases within on-device LLM token budgets, prevent scope drift during 1–5 s voice inference, and return exact affected counts.
* **Explicit pre-apply warnings:** Display non-color-only badges and warnings before Apply for incompatible material changes (for example, PLA to PETG), lossy multi-to-one merges, multi-instance shared objects, disabled/out-of-range source slots, and untouched plate wipe towers or layer events.

## Non-Goals

* **Per-instance filament overrides:** 3MF and OrcaSlicer bind filaments and facet paint to `ProjectObject`, not individual `Instance` copies. This feature displays a shared-instance banner and directs users to `convertInstanceToObject` when per-copy coloring is needed.
* **Mutating virtual filament recipes, wipe towers, or layer events:** `RemapModelColors` never rewrites `state.filaments.mixed` ingredients (legacy `RemapFilaments` retains global consolidation behavior), never assigns virtual filaments to `plate.wipeTower.filamentId` (prohibited by slicing preflight), and never rewrites `state.customGcode[*].layerEvent` (physical `toolIndex`-only).
* **Replacing `RecreateModelColors` printer-slot adoption:** Adopting unsynced printer spools (`printerSlotsToAdopt`) and recreating preserved pre-sync import colors (`orcaxr:sourceMaterial` / `orcaxr:originalFilamentColors`) remain on the existing `RecreateModelColors` command invoked by `recreate_model_colors_fullspectrum`.
* **Per-tap SceneCore `CustomMesh` rebuilds on Android XR tabletop:** Android XR's `SceneCore 1.0.0-rc01` spatial SDK triggers `SIGABRT` on `CustomMesh.close()` while referenced and leaks `tombstonedChunks` (retired mesh handles kept alive to avoid crashes) on rebuild. Optional `SpatialTabletopPreview` does not rebuild geometry chunks on swatch taps; it refreshes on commit.
* **Bespoke inline custom mix authoring on XR:** XR surfaces pick existing physical/virtual filaments and support one-tap Auto-Match; freeform mix authoring stays in the Virtual Filament Library (accessible on Web DOM and Android 2D).
* **Freehand brush painting or semantic region painting:** Region-level painting remains the responsibility of the Paint Tool and Smart Paint.
* **Persisted file-format or schema version changes:** All persisted data remains Schema-1 canonical JSON and Snapmaker OrcaSlicer v2.3.5 `.3mf` compatible.

## Open Questions

None. All product, scope, renderer, and protocol questions are resolved in the Technical Plan below.

## Critical User Journeys (CUJs)

### CUJ 1: Batch Replacement and Simultaneous Full-Cycle Swap with Live Preview

* **Given:** A multi-color 3D model on the active plate uses 4 physical filaments (T1 Blue, T2 Pink, T3 Yellow, T4 White) across parts and painted facets, including subdivided brush strokes.
* **When:** The user taps **Change Model Colors** from the toolbar or Filaments panel, maps Blue → Pink, taps the inline **`⇄ Swap`** chip so Pink → Blue automatically, maps Yellow → White and White → Yellow, inspects the live 3D preview while orbiting the model, and taps **Apply**.
* **Then:** The non-blocking surface stays beside the model during inspection, displays a `"Previewing unsaved changes"` indicator and a footer summary (`"4 changes · 2 swaps"`), commits all 4 assignments in one simultaneous pass without color collapse, updates both base volumes and subdivided painted facets identically across Rust and TypeScript, and records one Undo entry whose Undo restores the exact prior canonical state hash.

### CUJ 2: Remapping a Physical Color to an Existing or Auto-Matched Virtual Filament

* **Given:** A Snapmaker U1 project has 4 compatible physical PLA spools (T1 Cyan, T2 Magenta, T3 Yellow, T4 White) and an existing virtual filament `M1` ("Lavender", mixed from T1 Cyan + T2 Magenta). The selected model uses T1 Cyan on its body and painted accents.
* **When:** The user opens **Change Model Colors**, maps T1 Cyan → `M1` ("Lavender")—or, on Web DOM / Android 2D, opens the Virtual Filament Library authoring subview to stage a custom Orange mix (`T2 + T3`)—previews the result, and taps **Apply**.
* **Then:** The remap succeeds without triggering the Snapmaker OrcaSlicer v2.3.5 nested-recipe refusal because `M1`'s recipe ingredients (`T1 + T2`) are untouched. Any newly staged virtual mix is deduplicated against existing enabled mixes, checked against the 64-filament engine ceiling, and committed atomically with the remap in one Undo step. Canceling before Apply leaves zero orphan virtual filaments and zero canonical mutations.

### CUJ 3: Scoped Remapping on an Unassigned Monochrome STL or Shared Multi-Instance Object

* **Given:** Plate 1 contains a freshly imported monochrome STL with unassigned filament (`filamentId == None`) alongside a multi-color model that has 3 copies (instances) on Plate 1, while Plate 2 contains another model using the same colors.
* **When:**
  * (a) The user selects the monochrome STL and opens **Change Model Colors**.
  * (b) The user selects 1 copy of the 3-instance model and opens **Change Model Colors**.
* **Then:**
  * (a) The surface defaults to **Selected (1 model)** and displays one localized `"Default (Unassigned)"` source row; selecting T2 Pink assigns `object.filamentId = T2` on Apply without touching Plate 2.
  * (b) The surface defaults to **Selected (1 model)**, displays a `"Shared across 3 copies"` banner explaining that all 3 instances share object colors (with a shortcut to separate copies), and commits changes only to that object—leaving Plate 2 untouched unless the user switches scope to **Whole project**.

### CUJ 4: One-Tap Auto-Match Inside Change Model Colors

* **Given:** A user opens a multi-color model whose current filament colors do not match the 4 spools loaded on a Snapmaker U1 project.
* **When:** The user opens **Change Model Colors**, taps **"Auto-match printer colors"**, reviews the pre-filled physical and synthesized Full-Spectrum virtual-mix rows (with ΔE match badges), overrides one row manually to a preferred physical spool, and taps **Apply**.
* **Then:** Auto-matching populates the draft rows non-destructively (creating zero project recipes until Apply), allows per-row overrides in the same interface, previews the combined result, and commits all chosen assignments and synthesized virtual mixes via `RemapModelColors` in one Undo step. (When adopting unsynced live printer slots or recreating preserved pre-sync import colors is required, `recreate_model_colors_fullspectrum` continues invoking `RecreateModelColors`.)

### CUJ 5: Safe Voice and MCP Color Remapping Including Virtual Filaments

* **Given:** On Android, a project has 4 physical spools plus an enabled virtual filament named `"Sunset Orange"`, and the user has selected one model on Plate 1.
* **When:** The user taps voice input and says *"swap blue and sunset orange"* (or a headless MCP client calls `remap_filaments` with slot numbers, color names, or virtual filament IDs/names).
* **Then:** `VoiceAssistantController` captures the `SessionGuard` and concrete selected `objectIds` at utterance start (preventing drift during 1–5 s on-device inference), resolves physical and virtual aliases through a sanitized ≤400-token view, executes the simultaneous swap via `RemapModelColors`, and reports exact scope totals and disjoint painted-facet counts. If a spoken command is ambiguous, causes a lossy merge, or hits `SessionError.Stale`, the app opens the pre-filled **Change Model Colors** sheet for confirmation instead of committing silently; headless LAN MCP clients receive structured candidate/refusal errors instead of UI navigation.

### CUJ 6: Migrating Off Disabled or Out-of-Range Filaments and Warning on Material Changes

* **Given:** An imported `.3mf` references a disabled filament (including on an object default overridden by child volumes) or Slot 5 on a 4-head printer, and the project has PLA on T1–T3 and PETG on T4.
* **When:** The user opens **Change Model Colors**, sees the disabled source row flagged `"Disabled — choose replacement"`, selects T4 PETG as its destination, and maps two PLA colors onto T2.
* **Then:** Disabled and unavailable sources remain visible (matching slicing preflight) and remappable, while disabled destinations are non-selectable with an explicit reason. Before Apply, the surface displays inline warnings for the PLA → PETG material change and the 2-to-1 lossy color merge, disables Apply when net changes equal zero, and if an external revision change arrives via printer sync or MCP while the panel is open, clears preview, re-queries `model_color_usage`, retains still-valid draft mappings, and waits for user confirmation before applying.

## Technical Plan (Architecture)

### 1. High-Level Architecture & Data Flow

Model color precedence in OrcaXR follows `object < volume < layer range < painted facet` (the highest-precedence assigned layer determines the rendered and sliced filament). All manual remapping, current-color auto-matching, and Voice/MCP model remaps converge onto two additive Schema-1 session boundaries:

1. **Read-only inspection (`model_color_usage`):** Scans a captured immutable `ProjectSnapshot` off the UI and authority thread and returns locale-free graph-scan counts grouped by canonical `Option<FilamentId>`, plus shared-instance counts, remaining filament headroom, and wipe-tower/layer-event cross-reference flags.
2. **Atomic commit (`RemapModelColors`):** Executes one simultaneous, scoped assignment rewrite (plus optional inline `newMixedFilaments`) inside one snapshot validation and Undo step, with bit-exact Rust WASM and TypeScript parity.

While users edit rows in the UI, live 3D visual feedback stays inside a transient renderer preview layer keyed by `(baseRevision, baseHash, scopeObjectIds, previewColorBySource)`—never mutating `ProjectData`, `RenderVolume`, undo history, or recovery state until **Apply**.

```mermaid
flowchart TD
    Act["ActionRegistry (model_remap_colors)"]
    UI["Change Model Colors UI (Android 2D / Android XR / Web DOM / WebXR)"]
    Draft["Headless Draft Controller (ChangeModelColorsController.ts / ChangeModelColorsDraft.kt)"]
    Voice["VoiceAssistantController (Utterance-Start Guard + Ambiguity/Stale Handoff)"]
    MCP["Headless MCP WorkspaceTools.remap_filaments"]

    Usage["model_color_usage(scope) Snapshot Query (Rust JNI / WASM + TS Fallback)"]
    Preview["Transient Renderer Preview (Google Filament SceneSync / Three.js PaintOverlay)"]
    Cmd["RemapModelColors Wire Intent (scope, mappings, newMixedFilaments)"]

    Rust["Rust Core orcaxr-project (Self-Contained RemapModelColors)"]
    TS["TS Runtime LocalProjectSessionTransport (Live Parity Mirror + Fallback)"]
    State["Canonical ProjectState + Single Undo Entry"]

    Act -->|"Opens Surface"| UI
    UI <--> Draft
    Draft --> Usage
    Usage --> Draft
    Draft --> Preview
    Draft -->|"Apply"| Cmd

    Voice -->|"Ambiguous / Lossy / Stale"| Draft
    Voice --> MCP
    MCP --> Usage
    Usage --> MCP
    MCP -->|"Direct Commit (Model Scopes)"| Cmd

    Cmd --> Rust
    Cmd --> TS
    Rust --> State
    TS --> State
    State -->|"Revision Bump Clears Preview"| Preview
```

### 2. Wire Contract & Schema Extensions (`contracts/project-intents.json`)

Both `RemapModelColors` and `model_color_usage` are additive Schema-1 protocol extensions. Legacy `RemapFilaments` (global library consolidation) and `RecreateModelColors` (printer-slot adoption and original-hex recreation) remain intact for backward compatibility with replay corpora.

* **Nesting depth bump:** Increase `maxDepth` and `bulk.maxDepth` in `contracts/project-intents.json` from `12` to `16` (within the generator's `<= 32` ceiling). Because `Id` encodes as `array<Unit>`, wrapping `RemapModelColors` with a `MixedFilamentInput` carrying `fullSpectrum.manualPatternGroups` inside `SessionRequest` reaches depth 13 (depth 14 inside `Batch`). Raising `maxDepth` to `16` reuses `MixedFilamentInput` verbatim with zero duplicate wire types.
* **Dedicated bounded arrays (dependency-ordered):** Do not tighten shared `Ids` (`0..131072`) or `MixedFilamentInputs` (`0..4096`). Define dedicated bounded arrays in topological order before `Command` and after `Counter`/`Fingerprint`:

```text
ModelColorObjectIds:           array[1..512] of Id                  // stays within 131,072-node budget (~22.5k nodes worst case)
ModelColorScope (union):
  objects: ModelColorObjectIds                                      // deduplicated, non-empty concrete ObjectIds
  plate:   PlateScope                                               // { plateId: Id }
  project: Empty                                                    // {}

ModelColorMapping (object):
  sourceFilamentId:      OptionalId                                 // absent = unassigned (None), value = physical or mixed FilamentId
  destinationFilamentId: Id                                         // existing FilamentId or MixedFilamentInput.mixedFilamentId

ModelColorMappings:            array[1..128] of ModelColorMapping
ModelColorMixedFilamentInputs: array[0..16]  of MixedFilamentInput  // reused existing type; joined via mixedFilamentId

RemapModelColors (object):
  scope:             ModelColorScope
  mappings:          ModelColorMappings
  newMixedFilaments: ModelColorMixedFilamentInputs
```

* **Concrete scope invariant:** Callers resolve UI selections (converting viewport `InstanceId`s and volume selections to parent `ObjectId`s) or active plate IDs into concrete `ModelColorScope` targets before queuing. `mutate()` never reads live selection or `activePlateId`, keeping Undo/Redo deterministic.
* **No `None` destinations and no sentinel strings:** `sourceFilamentId` uses `OptionalId` (`absent` vs. `value`) so arbitrary UTF-16 project IDs never collide with a sentinel string. Remapping *to* Unassigned (`None`) is disallowed (`destinationFilamentId` is required `Id`; clearing assignments stays on `SetObjectFilament` / `SetVolumeFilament`).
* **Locale-free `ModelColorUsageRequest` & `ModelColorUsageReply` query roots:** Added using exact existing schema primitives (`OptionalId`, `Counter`, `Flag`, `SourceRevision`, `Fingerprint`). Stripping duplicated catalog strings and English labels keeps a worst-case 128-entry reply around ~7,040 nodes (~30 KiB), well within standard wire limits without `bulkRoots`:

```text
ModelColorUsageRequest (object):
  scope: ModelColorScope

ModelColorUsageEntry (object):
  filamentId:                  OptionalId  // absent = unassigned default
  objectCount:                 Counter     // objects in scope referencing/inheriting this ID
  volumeCount:                 Counter     // model + parameter-modifier volumes referencing/inheriting this ID
  layerRangeCount:             Counter
  paintedFacetCount:           Counter     // whole painted facets + assigned subdivided refinement leaves
  referencedByWipeTower:       Flag        // true if an intersecting plate's wipeTower uses this ID
  referencedByLayerEventCount: Counter     // intersecting plate customGcode events matching filamentId or physical toolIndex

ModelColorUsageEntries:        array[0..128] of ModelColorUsageEntry

ModelColorUsageReply (object):
  revision:                SourceRevision
  hash:                    Fingerprint
  scopeObjectCount:        Counter         // distinct objects in scope
  affectedInstanceCount:   Counter         // total instances across all in-scope objects
  entries:                 ModelColorUsageEntries
  remainingFilamentBudget: Counter         // max(0, 64 - (physical + enabled_mixed))
```

* **Host-side display join & localization:** Each host (Web, Android, Voice/MCP) joins `entry.filamentId` against the snapshot's existing filament options projection (`view.filaments.options` / `VirtualFilamentLibrary`) at matching `revision` to obtain `name`, `color`, `material`, `mixed`, `toolId`, `enabled`, and component recipes, and formats `"Default (Unassigned)"`, disabled/tombstoned status (`enabled == false`), out-of-range tool indices (`toolId >= printer.toolCount`), and component ratios through `web/public/l10n/` and `contracts/android-strings.json`.

### 3. Shared Canonical Engine (Rust Core + TypeScript Parity)

Both `core/crates/orcaxr-project` and `web/src/project/filaments/` implement identical validation, traversal, and ordering logic so `ProjectSessionBridge` (Rust WASM worker mirrored live against `LocalProjectSessionTransport`) preserves bit-exact `FNV-1a64` `semanticHash` and `isNoop` agreement.

#### Prepare-Time vs. Mutate-Time Validation

1. **Caller / Planner Responsibility:** Callers allocate `MixedFilamentInput.mixedFilamentId` via `IdSource` and deduplicate against existing enabled mixed recipes before submitting `RemapModelColors`.
2. **Prepare-time (`prepare`):**
   * Reject empty `mappings`, duplicate `sourceFilamentId` (including duplicate `absent`), self-mapping (`Some(a) → a`), empty or duplicate `objectIds` in `objects` scope, malformed `MixedFilamentInput` records (reusing existing mixed-recipe validation), duplicate `mixedFilamentId` inside `newMixedFilaments`, any `newMixedFilaments` entry with `enabled == false`, or any `newMixedFilaments` entry not referenced by at least one mapping.
   * Assign canonical metadata: `type = "remap-model-colors"`, `class = "RemapModelColorsCommand"`, non-coalescing history entry, and deterministic UTF-16 `label` based on `mappings.len()` at prepare time (`"Change model color"` for 1 mapping, `"Change N model colors"` for `N > 1`).
3. **Mutate-time (`mutate`):**
   * Verify `plateId` exists (`plate` scope) or every `objectId` exists (`objects` scope).
   * Verify every explicit `Some(src)` exists in `state.filaments` via `require` (**disabled/tombstoned sources are allowed** so users can migrate off unavailable spools).
   * **Validate `newMixedFilaments` before `isNoop`:** When `!newMixedFilaments.isEmpty()`, reject any `mixedFilamentId` colliding with existing `state.filaments` (`assert_new_id`), enforce pure-`ProjectState` compatibility (`state.printer.toolCount >= 2` and `inspectFullSpectrumCompatibility`), and enforce `physical.len() + enabled_mixed.len() + newMixedFilaments.len() <= 64` (`PINNED_MAXIMUM_FILAMENT_NUMBER`). Skipping the 64-filament ceiling when `newMixedFilaments` is empty ensures users can still remap colors on over-limit imported `.3mf` files.
   * Verify every `destinationFilamentId` exists (in `state.filaments` or `newMixedFilaments`) and has `enabled == true` (`require_enabled`).
   * **Zero-orphan no-op rule:** Evaluate whether any in-scope assignment changes **before** inserting `newMixedFilaments`. If zero assignments change, return `isNoop == true` (wire `SessionAcknowledgement.changed == false`, mapped to `emptyEffectiveDelta` by host wrappers), insert zero virtual filaments, and push zero Undo entries.

#### Self-Contained Simultaneous Traversal & Shared Scope Helper

To eliminate replay-hash regression risk on legacy `RemapFilaments` and `RecreateModelColors` (which differ on `plate.wipeTower`, `state.filaments.mixed` ingredients, and `orcaxr:sourceMaterial` hex matching), `RemapModelColors` uses its own self-contained scoped simultaneous traversal—sharing only:
* Existing `FacetChannel::remap` / `remapFacetChannelValues` (simultaneous paint remap + automatic homogeneous split collapse), and
* One ~15-line shared helper (`scope_objects` + `object_inherits_unassigned`) invoked by both `model_color_usage` and `RemapModelColors`.

Exact entity rules inside `scope_objects`:
* **Explicit `Some(src)` assignments (preflight-aligned):** Always report in `model_color_usage` and rewrite in `RemapModelColors` across `object.filamentId` (even if all child volumes override it, matching `preflight.ts`), `model` and `parameter-modifier` `volume.filamentId` (rewritten in place without clearing to `None`), `object.layerRanges[*].filamentId`, and `model`-only `volume.annotations.color` + `volume.annotations.refinement.color`.
* **Unassigned (`None`) assignments:** `object_inherits_unassigned(object)` returns true iff `object.filamentId == None` and at least one `model` or `parameter-modifier` volume on `object` has `volume.filamentId == None` (regardless of whether all facets are painted, because base volume assignment still applies to unpainted geometry and export defaults). When `None → dst` is mapped and `object_inherits_unassigned(object)` is true, set `object.filamentId = Some(dst)`.
* **Read-only untouched-volume short-circuit:** Before cloning a `model` volume's `Arc` or calling `FacetChannel::remap` / `remapFacetChannelValues`, scan its `annotations.color` and `annotations.refinement.color` read-only for membership in the source map. Skip untouched volumes (zero allocations/clones, preserving non-canonical imported array order). Delete empty `annotations.refinement.color` and empty `annotations.refinement` identically in Rust and TypeScript.
* **Untouched entities:** `state.filaments.mixed` recipe components, `negative-volume` / `support-enforcer` / `support-blocker` volumes, `plate.wipeTower.filamentId`, `state.customGcode[*].layerEvent`, and `extensionData` (`orcaxr:sourceMaterial`, `orcaxr:originalFilamentColors`).

#### Native `model_color_usage(scope)` Snapshot Query & Transport

* Executes off the UI and authority thread on a captured immutable `ProjectSnapshot` in Rust (JNI + WASM) with a matching TypeScript fallback (`web/src/project/filaments/colorUsage.ts`) when `?project-core=typescript` or `FeatureInitializationRegistry.degrade` is active.
* Returns typed `UsageError` (`EmptyObjectScope`, `UnknownPlate`, `UnknownObject`) mapped consistently across WASM, JNI, and TypeScript.
* Counts `paintedFacetCount` as whole painted facets plus assigned subdivided refinement leaves (`annotations.refinement.color`), and `referencedByLayerEventCount` as intersecting plate `customGcode` events matching `event.filamentId == Some(id)` or (for physical filaments) `event.toolIndex == Some(toolId + 1)`.
* Groups by canonical `Option<FilamentId>` and sorts deterministically: physical tools ascending by `toolId` (ties by UTF-16 ID), mixed recipes ascending by UTF-16 `name` (ties by UTF-16 ID), and `None` (unassigned) last (never `localeCompare`).
* On Android, latest-wins cancellation supersedes rapid scope-toggle queries on the background worker and immediately closes superseded `ProjectSnapshot` handles so queries cannot starve imports or exhaust JNI handles.

### 4. Live Non-Destructive 3D Preview Architecture

Preview never commits speculative commands and never mutates canonical `RenderVolume` wire/JNI deltas. It lives in the view/sync layer keyed by `(baseRevision, baseHash, scopeObjectIds, previewColorBySource: Map<Option<FilamentId>, HexColor>)` and clears automatically on revision drift, cancel, Apply, or surface teardown.

* **On-demand volume binding:** Resolve `volumeId → Option<FilamentId>` once when Change Model Colors enters preview mode (directly from `ProjectState` on Web, and via a lightweight snapshot inspection on Android `SceneSync.setColorRemapPreview`), leaving `RenderVolume` and `RenderFeed::diff` untouched.
* **Android 2D & Android XR `SpatialMainPanel` (Google Filament via `SceneSync` + `ScenePaint` + `FilamentScene`):**
  * `PaintFacets::summary()` already emits `"states"` (`List<Any?>`: `FilamentId` strings on `Channel::Color`, `null` for `Unpainted`, `Boolean` on non-color channels). Parse `states` in `PaintTools.kt` and retain nullable `val stateIds: List<String?>` on `PaintFacetData` (`ScenePaint.kt`).
  * `SceneSync.setColorRemapPreview(revision, scopeObjectIds, volumeFilamentIds, colorBySource)` runs on `"project-scene"` (serialized with `sync()`), updating in-scope volume tints and recomputing `PaintRange` (facet color-update slices) and `PaintLeaves` (subdivided-facet overlay leaves) colors in-place through existing staging budgets without geometry re-uploads.
  * Suspend Printability Heatmap via simple mutual exclusion while color-remap preview is active, restoring it on close.
* **Web & WebXR (Three.js via `ThreeProjectSurface` + `OrcaWorkspace` / `PaintOverlayRegistry`):**
  * Base volumes swap `mesh.material` references to a bounded, disposable `previewMaterials` cache (max 64 entries; never mutating shared hex-cached `filamentMaterials`, never dirtying `assertProjectionCurrent` projection checks).
  * Painted overlays retain `{ stateIndices, stateFilamentIds }` per color overlay inside `PaintOverlayRegistry` so swatch edits rewrite only the existing `geometry.getAttribute('color')` buffer in-place without re-materializing refinement trees.
  * `PlateThumbnailRenderer` ignores or clears transient preview overrides so G-code thumbnails always reflect committed canonical colors.
* **Commit-only items:** `object.layerRanges[*].filamentId` and optional Android XR `SpatialTabletopPreview` (`SceneCore 1.0.0-rc01`, disabled by default) update on **Apply** rather than per swatch tap.

### 5. Cross-Surface UI, Headless Draft State & `ActionRegistry`

#### Canonical Action Registration

* Register `model_remap_colors` ("Change Model Colors") in `ActionRegistry`:
  * `group: 'filament'`, `icon: 'palette'` (existing vendored glyph), `disclosure: 'primary'`, `menuSection: 'filament'`, `context: ['object', 'plate']`, `isEnabled: (s) => s.modelCount > 0`, no `xrUnsupportedReason`, mapped to parity task `'P4.5'` in `CapabilityEvidence.ts`.
  * Constrained to Prepare/Workspace mode (disabled in G-code Preview); opening it yields/cancels active `SceneGestureGuard` modal tools (`tool_cut`, `variable_layer_height`).
  * Entry points: workspace toolbar, contextual selection bar (`SelectionFilamentBar`), Filaments panel (Android 2D `FilamentPanels.kt`, Android XR `SpatialInspector.kt` Tab 1, Web DOM), WebXR inspector panel, object/plate context menus, and Command Palette.
* `recreate_model_colors_fullspectrum` remains registered and continues dispatching `RecreateModelColors` when printer-slot adoption or preserved original-hex recreation is needed (while retiring Android's `exportJson()` scanner and fixing Android's unwired `newMixedFilaments`).

#### Headless Draft State Controllers

Extract one UI-independent draft controller per runtime (`web/src/workspace/ChangeModelColorsController.ts` shared by Web DOM + WebXR; `ChangeModelColorsDraft.kt` shared by Android 2D + Android XR + Voice confirmation handoff) owning:
* Scope resolution (defaults to `Selected (N models)` when objects are selected, `Active plate` when the active plate has models, or `Whole project` when the active plate is empty while another plate has models; hides `Whole project` on 1-plate projects). Switching scope re-queries `model_color_usage`, preserves still-valid draft mappings, and lists any dropped rows. Clicking another object in the viewport keeps an open `Selected` draft pinned to its captured `objectIds` and displays an `"Update to current selection"` chip.
* Row staging, inline **`⇄ Swap`** chip (tapping `⇄ Swap` on row `A → B` sets `B → A`, replacing any prior staged target on `B`), net-no-op Apply disabling, and `"Auto-match printer colors"` current-color ΔE2000 pre-fill.
* Pre-apply warnings (never color-only): swatch + slot/mix badge + material + name; `"Disabled — choose replacement"` for disabled/out-of-range sources; non-selectable disabled destinations with reason; `"Material change: PLA → PETG"` warning; `"N colors will merge into <Target> — undo to separate later"` lossy-merge warning; `"Shared across N copies"` banner when `affectedInstanceCount > scopeObjectCount` (with shortcut to `convertInstanceToObject`); non-blocking wipe-tower and layer-event notices when `referencedByWipeTower` or `referencedByLayerEventCount > 0`.
* `SessionGuard` lifecycle: `"Previewing unsaved changes"` pill with **Reset**, **Cancel**, and **Apply**; camera orbit/zoom allowed freely; tapping Slice or switching plates while dirty prompts `"Apply or discard color changes?"`; `SessionError.Stale` clears preview, re-queries `model_color_usage`, retains still-valid draft rows, and waits for confirmation; `receiptUnavailable` / `unknownOutcome` fail closed without retry (clear preview, re-sync authoritative snapshot, display notice); successful Apply shows a toast/snackbar with a direct **Undo** button.

#### Non-Blocking Host Placement by Form Factor

| Surface | Existing Host & Placement | Interaction & Virtual Mix Scope |
| --- | --- | --- |
| **Android Phone (2D)** | Non-modal anchored sheet (`BottomSheetScaffold` or `StudioShell` `OverlaySlot` `Surface`, never `ModalBottomSheet`) so the top viewport stays orbitable | Scrollable active-color list + inline expandable physical/virtual grid + shortcut/subview to Virtual Filament Library |
| **Android Tablet / Foldable (2D)** | `StudioShell` secondary pane (`sidePanelSlot` across `FlatUnfolded`, `BookHorizontalSplit`, `TabletopVerticalSplit`) preserving hoisted viewport | Same list + inline grid + Virtual Filament Library subview |
| **Android XR (Compose)** | Existing Right `SpatialPanel` (`SpatialInspector` slot in `SpatialCockpit`, no 4th floating `SpatialPanel`) beside live Google Filament `SpatialMainPanel` | 58 mm minimum touch targets; inline expandable physical/virtual grid (no nested `DropdownMenu`s) + Auto-Match |
| **Web Desktop (DOM)** | Docked side panel mounted in `DomShell` side-panel slot (`web/index.html`) | Same list + inline grid + Virtual Filament Library subview |
| **WebXR (XRBlocks 0.17.0 / UIKit 1.0.74)** | Pure `XrUiAdapter` panel (`renderXrChangeModelColorsPanel`) mounted in `XrLayout`'s existing `inspector` (or `sheet`) surface via `XrPanels` + `XrShellState` (no bespoke `UICard`) | Explicit **Prev / Next** paging (3–4 rows/page, zero scroll containers, bundled local icons under CSP), existing physical/virtual filaments + Auto-Match |

### 6. Android Voice & MCP Parity (`WorkspaceTools.kt`, `VoiceAssistantViewModel.kt`, `OrcaAiAssistant.kt`)

* **Headless MCP boundary (`WorkspaceTools.remap_filaments`):** Keep tool name `remap_filaments`, 1-indexed physical slot keys, color-name resolution, and `"palette"` scope (which recolors physical palette display colors via `project.recolorFilament` without rewriting model assignments). Additively extend:
  * `scope` enum: `["model", "selected", "active_plate", "project", "palette"]` (omitted or `"model"` resolves to `selected` if objects are selected, else `active_plate`).
  * `mapping` keys/values accept canonical `FilamentId` (physical or virtual), enabled virtual filament names, and `"unassigned"`/`"none"` (source only), plus optional `allowMerge: boolean` for headless LAN MCP clients.
  * Route model scopes through `ProjectWorkspace.remapModelColors` (deleting `ProjectWorkspace.remapFilaments`'s bridge-slot workaround).
  * Keep `WorkspaceTools.remap_filaments` headless and deterministic: on ambiguous matches or lossy merges without `allowMerge: true`, return a structured candidate/refusal payload rather than triggering UI navigation.
  * Verify `usage.(revision, hash)` matches the committed `SessionGuard` and report exact counts using `scopeObjectCount`, `affectedInstanceCount`, and disjoint `paintedFacetCount` sums (`"Remapped N color(s) across M model(s), K painted facets"`) plus skipped wipe-tower/layer-event hints—zero extra wire RPCs.
* **Sanitized compact LLM context (`≤ 400` tokens):** Update `get_workspace_state` and `OrcaAiAssistant` to include enabled virtual filaments alongside physical slots using compact aliases (`T1..Tn`, `M1..Mm`, top-16 colors ranked by active usage then canonical slot order). Sanitize `.3mf` filament names (printable ASCII only, max 24 chars, wrapped in structured delimiters) before inserting into prompts for on-device `LiteRT-LM` / `Gemini Nano`.
* **Interactive Voice orchestration (`VoiceAssistantViewModel` / `VoiceAssistantController` / `OrcaAiAssistant`):** Capture `(SessionGuard, concreteScope)` when speech starts (preventing scope drift during 1–5 s inference). If a spoken command is ambiguous, causes a lossy merge, or hits `SessionError.Stale`, re-query `model_color_usage`, retain still-valid parsed mappings in `ChangeModelColorsDraft`, and emit a navigation event opening the pre-filled `ChangeModelColorsSheet` for confirmation.

## Alternatives Considered

### Alternative A: Reuse Sequential `RemapFilaments` with Temporary Bridge Slots

* **Pros:** Requires zero changes to `contracts/project-intents.json`, Rust core commands, or TypeScript codecs.
* **Cons:** Corrupts or merges colors on full-slot cycles (such as a 4-color permutation on a Snapmaker U1 or a 2-slot swap on a 2-filament project) because no unused bridge slot exists. Even when an unused slot exists, the heuristic in `ProjectWorkspace.kt` can pick an actively painted, disabled, or virtual filament. `RemapFilaments` is always project-wide and mutates `state.filaments.mixed` ingredients, causing Snapmaker OrcaSlicer v2.3.5 validation to reject physical-to-virtual remaps whenever any virtual recipe uses the source physical spool.
* **Reason for Rejection:** Rejected by author: fails swap correctness, breaks physical-to-virtual remapping, and silently mutates unselected plates.

### Alternative B: Compose Inline Virtual Mix Creation via `Transaction([AddMixedFilament..., RemapModelColors])`

* **Pros:** Reuses `AddMixedFilament` inside an existing `Batch`/`Transaction` without adding `newMixedFilaments` to `RemapModelColors`.
* **Cons:** Both `AddMixedFilament` and `SnapshotFilamentCommand` clone and validate the entire `ProjectState` twice (`isNoop` + `apply`) and charge `canonical_length(previous) + canonical_length(next)` to the 32–64 MiB history cap. Chaining `K` inline mixes plus `RemapModelColors` executes `2*(K+1)` full-graph validations (extrapolating to ~13 s on desktop from the `narwhal.3mf` `1.3 s/commit` fixture for `K=4`, with mobile/Galaxy XR latency unqualified and higher), consumes `K+1` of `RETAINED_SNAPSHOTS = 8` history slots (evicting prior undo entries), grows payload size toward the 131,072-node UTF-16 wire limit, and commits orphaned virtual mixes if the remap matches zero targets.
* **Reason for Rejection:** Rejected by author: `2*(K+1)` full-graph validations, history-slot eviction, and wire-budget growth on large painted models outweigh reusing `AddMixedFilament` over embedding `newMixedFilaments` in `RemapModelColors`.

### Alternative C: Reuse `RecreateModelColors` Directly with Empty `sourceColor: ""`

* **Pros:** Reuses an existing simultaneous many-to-many command that already carries `newMixedFilaments`.
* **Cons:** `RecreateModelColors` is project-wide only, couples to `orcaxr:sourceMaterial` and `orcaxr:originalFilamentColors` hex matching, carries printer-slot adoption fields, and cannot represent `objects`/`plate` scopes or unassigned (`None`) sources without overloading unrelated printer-adoption semantics.
* **Reason for Rejection:** Rejected by author: overloading a printer-adoption and hex-recreation command couples unrelated semantics; keeping `RemapModelColors` self-contained and legacy `RecreateModelColors` intact preserves replay parity and clean scope boundaries.

### Alternative D: Ship Two Competing Manual & Auto-Match Dialogs Without Shared State

* **Pros:** Leaves existing `RecreateModelColorsDialog` UI files untouched on Android and Web.
* **Cons:** Forces users to choose between two overlapping color-mapping tables in the Filaments panel, duplicates localization strings and spatial surfaces, and leaves Android's 8 MiB `exportJson()` scanner and unwired `newMixedFilaments` in place.
* **Reason for Rejection:** Rejected by author: embedding current-color Auto-Match inside Change Model Colors while retaining `RecreateModelColors` only for printer-slot adoption / original-hex recreation removes duplicate manual workflows and retires `exportJson()`.

### Alternative E: Commit-on-Tap with Undo Instead of Non-Destructive Live 3D Preview

* **Pros:** Eliminates transient renderer override code across Android Google Filament (`SceneSync`/`ScenePaint`) and Web Three.js (`ThreeProjectSurface`/`PaintOverlayRegistry`).
* **Cons:** Breaks atomic simultaneous swaps (changing Blue → Pink before Pink → Blue merges both regions on the first tap), pushes an undo entry on every swatch selection, and triggers full-graph validation on every tap.
* **Reason for Rejection:** Rejected by author: non-destructive transient preview on Android 2D, Android XR `SpatialMainPanel`, and Web/WebXR preserves atomic multi-color staging and avoids per-tap full-graph validation.

### Alternative F: Pass Implicit `selectedObjects` / `activePlate` Scope Enums into the Core Command

* **Pros:** Slightly smaller caller glue code because callers pass a tag instead of captured IDs.
* **Cons:** Violates OrcaXR's core determinism invariant: `mutate()` receives only `&mut ProjectState` (never live UI selection), and replaying an implicit-scope command on Undo/Redo after plate or selection changes mutates the wrong objects.
* **Reason for Rejection:** Rejected by author: callers must resolve scope to concrete `objectIds` or `plateId` before submission so queued edits and Undo/Redo are deterministic.

### Alternative G: Defer WebXR Surface via `xrUnsupportedReason` in v1

* **Pros:** Avoids writing a paged `XrUiAdapter` panel under XRBlocks 0.17.0 / `@pmndrs/uikit` 1.0.74.
* **Cons:** Leaves WebXR headset users without the model-color remapping workflow on OrcaXR's primary XR platform.
* **Reason for Rejection:** Rejected by author: mounting a paged `XrUiAdapter` panel inside `XrImmersiveShell` / `XrLayout`'s existing `inspector` surface gives WebXR parity without unsupported scroll primitives or bespoke `UICard` pivots.

### Alternative H: Derive Color Usage Client-Side from `PaintPalette` / `ProjectQuery` Instead of Adding `model_color_usage`

* **Pros:** Avoids adding a new query root to `contracts/project-intents.json` and JNI/WASM bindings.
* **Cons:** `ProjectQuery` excludes sparse paint and refinement arrays (`core/crates/orcaxr-project/src/query/mod.rs`), so Android has no way to discover painted colors without calling `workspace.exportJson()` (8 MiB cap), and duplicating graph + refinement traversal in Kotlin and TypeScript reintroduces drift.
* **Reason for Rejection:** Rejected by author: a single locale-free `model_color_usage` snapshot query eliminates Android's `exportJson()` bottleneck and guarantees identical usage discovery across Rust, Android, and Web.

--------------------------------------------------------------------------------

## Risks & Mitigations

| Risk | Impact | Mitigation |
| --- | --- | --- |
| **Rust WASM vs. TypeScript hash drift** | Divergent `semanticHash` or `isNoop` in `ProjectSessionBridge` degrades the browser into `typescript-fallback`. | Share identical rules (`object_inherits_unassigned`, read-only untouched-volume skip, empty `refinement` cleanup), log bounded parity diagnostics, and gate CI on `project-intent-vectors` and `project-command-vectors` differential replay. |
| **`receiptUnavailable` / `unknownOutcome` post-commit errors** | Retrying blindly after a worker crash or oversized reply can double-swap colors. | Fail closed without automatic retry: clear transient preview, re-sync the authoritative snapshot from the session, and show an explicit recovery notice. |
| **Indirect prompt injection via untrusted `.3mf` filament names** | Crafted filament names in imported `.3mf` files could manipulate on-device `LiteRT-LM` / `Gemini Nano` tool calls. | Sanitize filament names before building the ≤400-token LLM view (strip control/non-ASCII chars, truncate to 24 chars, wrap in structured delimiters); route ambiguous or lossy spoken requests to UI confirmation. |
| **Concurrent `model_color_usage` queries exhausting JNI handles or starving imports** | Rapid scope toggles on Android could crowd the bounded actor (2 prep workers, 32 unsettled ops, 4,096 JNI handles). | Use latest-wins cancellation for superseded queries, close `ProjectSnapshot` handles immediately in `use {}`, and fall back to pure-TS `computeModelColorUsage` on Web if `FeatureInitializationRegistry.degrade` activates mid-session. |
| **Concurrent edits exhausting the 64-filament ceiling while inline mixes are staged** | Applying staged `newMixedFilaments` fails if another source added filaments concurrently. | Capture `SessionGuard` on usage load; handle `SessionError.Stale` by clearing preview, re-querying `model_color_usage`, retaining still-valid rows, and refreshing `remainingFilamentBudget`. |
| **SceneCore `1.0.0-rc01` `CustomMesh.close()` crash/leak on Android XR** | Rebuilding optional `SpatialTabletopPreview` chunks per swatch tap triggers `SIGABRT` or `tombstonedChunks` leaks. | Keep `SpatialTabletopPreview` on commit-only refresh; live XR preview runs on Google Filament `SpatialMainPanel` via `SceneSync`. |

--------------------------------------------------------------------------------

## Non-Functional Requirements

* **Performance & Latency:**
  * `model_color_usage(scope)` runs off the UI and authority thread on a captured immutable `ProjectSnapshot` with zero JSON serialization, targeting `< 50 ms` on models up to 100k triangles and `< 250 ms` on 1.9M-triangle painted meshes (verified on desktop and Android reference hardware during implementation).
  * `RemapModelColors` runs a read-only membership scan (`O(painted_facets + refinement_leaves)`) before cloning any volume `Arc` or rewriting `FacetChannel`, avoiding allocations, clones, and non-canonical array re-sorting for untouched volumes.
  * Live 3D preview updates base volumes within one 60 Hz frame (`< 16 ms`) and updates painted facets in-place on existing `SceneSync` / `PaintOverlayRegistry` buffers within existing staging budgets.
  * On-device voice/MCP workspace context stays within `≤ 400` tokens (`T1..Tn` / `M1..Mm` compact aliases, top 16 active colors) to fit within `LiteRT-LM` / `Gemini Nano` 2k–8k token windows.
* **Wire, Memory & Binary Budgets:**
  * `RemapModelColors` (`objects` max 512, `mappings` max 128, `newMixedFilaments` max 16) and locale-free `ModelColorUsageReply` (max 128 entries) must pass worst-case codec tests within `contracts/project-intents.json` limits (`maxBytes = 1 MiB`, `maxNodes = 131,072`, `maxDepth = 16`).
  * Rebuilt `core/browser/project` WASM must stay under the `< 12 MiB` browser package ceiling (`package-browser-core.mjs --project`).
  * Android JNI libraries (`arm64-v8a`, `x86_64`) must pass `verify-artifacts.py` SHA-256 provenance and 16 KB ELF/ZIP alignment checks.
* **Security & Privacy:**
  * Structured diagnostics (`DiagnosticsLog` on Android, performance marks on Web) record only bounded IDs, counts, timings, surface tags, and terminal outcome codes (`committed`, `emptyEffectiveDelta`, `invalidRequest`, `staleGuard`, `receiptUnavailable`, `unknownOutcome`)—never raw spoken user prompts, project file paths, or unbounded facet arrays.
  * WebXR panel icons use bundled local assets complying with Content Security Policy (CSP).
* **Rollout & Rollback:**
  * Persisted Schema-1 canonical JSON and Snapmaker OrcaSlicer v2.3.5 `.3mf` output remain backward-compatible; older builds can open projects saved after `RemapModelColors` edits.
  * Browser rollout ships updated JS bundles, all three rebuilt browser WASM packages (`core/browser`, `core/browser/printer`, `core/browser/project`), and provenance manifests as one validated versioned set to avoid Workbox `NetworkFirst` stale-WASM mismatch.
  * TypeScript runtime fallback (`?project-core=typescript` and `FeatureInitializationRegistry.degrade`) implements both `RemapModelColors` and `model_color_usage` with bit-exact FNV hash parity, preserving runtime fallback if the Rust WASM worker degrades.
  * Legacy `RemapFilaments`, `RecreateModelColors`, and MCP `remap_filaments` 1-indexed slot and `"palette"` calls remain backward-compatible.

--------------------------------------------------------------------------------

## Additional Resources

* [Project contracts](../engineering/project-contracts.md) — Canonical graph, filament/mixed-recipe rules, history, and paint channels.
* [XR and UI](../engineering/xr-and-ui.md) — `ActionRegistry`, `SelectionFilamentBar`, XRBlocks 0.17.0 / UIKit 1.0.74 paging rules, and 58 mm targets.
* [Large-model contracts](../engineering/large-models.md) — Painted-facet budgets, worker offloading, and renderer upload limits.
* [Native-core build and evidence](../engineering/native-core.md) — JNI build gates, SceneCore `1.0.0-rc01` `CustomMesh.close()` constraint, and provenance verification.
* [Native Android and Rust plan](../android-native-rust-plan.md) — Shared Rust core architecture and Android 2D/XR surface conventions.

## Future Improvements

* **Model-as-Selector direct picking:** Allow tapping or pointing directly at any colored region on the 3D model while **Change Model Colors** is open to highlight and focus that color's source row.
* **Live XR tabletop tinting:** When Android XR SceneCore supports non-rebuilding uniform color tinting without `CustomMesh.close()` `SIGABRT`, wire `SpatialTabletopPreview` into the transient preview callback.
* **GPU palette indirection & `SnapshotFilamentCommand` caching:** If profiling on multi-million-triangle fixtures demonstrates live-preview bandwidth or Apply double-validation bottlenecks, evaluate Three.js `BufferGeometry.groups`, Google Filament palette LUT materials (`opaque.mat`), and single-validation `SnapshotFilamentCommand` caching.
* **Rust ΔE2000 Auto-Match consolidation & WebMCP parity:** Move shared Full-Spectrum ΔE2000 matching into `orcaxr-project` (deleting Kotlin's `ColorMath` copy) and expose `remap_filaments` via WebMCP.

--------------------------------------------------------------------------------

## Detailed Implementation Plan

Implementation is organized into six incremental phases, each ending with a runnable verification checkpoint that leaves the repository green.

### Phase 1: Wire Schema, Codegen & Intent Vectors

#### 1. `contracts/project-intents.json` (Modify)
* **Type / Scope:** Cross-Platform Wire Protocol Schema
* **Proposed Changes:**
  * Bump `maxDepth` and `bulk.maxDepth` from `12` to `16`.
  * Add dependency-ordered definitions before `Command`: `ModelColorObjectIds` (`array[1..512]` of `Id`), `ModelColorScope` (`objects | plate | project`), `ModelColorMapping` (`sourceFilamentId: OptionalId`, `destinationFilamentId: Id`), `ModelColorMappings` (`array[1..128]`), `ModelColorMixedFilamentInputs` (`array[0..16]` of `MixedFilamentInput`), and `RemapModelColors`; add `remapModelColors` to `Command`.
  * Add after `Counter`/`Fingerprint`: `ModelColorUsageRequest`, `ModelColorUsageEntry` (locale-free scan facts using `OptionalId`, `Counter`, `Flag`), `ModelColorUsageEntries` (`array[0..128]`), and `ModelColorUsageReply` (`SourceRevision`, `Fingerprint`, `Counter`, `ModelColorUsageEntries`); add `ModelColorUsageRequest` and `ModelColorUsageReply` to `roots`.
  * Leave `RenderVolume`, shared `Ids`, and shared `MixedFilamentInputs` untouched.

#### 2. `tools/cross-platform/generate-project-intents.mjs` (Modify)
* **Type / Scope:** Contract Code Generator
* **Proposed Changes:** Add `ModelColorUsageRequest` and `ModelColorUsageReply` to the asserted `schema.roots` allowlist so code generation accepts the new query roots.

#### 3. `contracts/generated/project-intents.ts`, `core/crates/orcaxr-contracts/src/project_intent_types.rs`, `android/core-bridge/src/main/java/dev/orcaxr/core/ProjectIntents.kt` (Modify — Generated)
* **Type / Scope:** Generated TS, Rust, and Kotlin Wire Codecs
* **Proposed Changes:** Regenerate via `tools/cross-platform/generate-project-intents.mjs --write` (do not hand-edit) to emit typed wire structs, readers, writers, and budget checks across all three runtimes.

#### 4. `tools/cross-platform/test-project-intent-generator.mjs`, `tools/cross-platform/test-project-intent-kotlin.mjs`, `tools/cross-platform/project-intent-vectors.mjs`, `testdata/cross-platform/project-intent-vectors.json` (Modify)
* **Type / Scope:** Schema & Wire-Budget Vector Suite
* **Proposed Changes:** Add round-trip and worst-case wire-budget tests (`512` objects, `128` mappings, `16` `MixedFilamentInput` entries with non-empty `manualPatternGroups` verifying depth ≤ 16, bytes ≤ 1 MiB, nodes ≤ 131,072, and UTF-16 surrogate/NUL mix names) and regenerate `project-intent-vectors.json`.

* **Phase 1 Checkpoint:**
  * `node tools/cross-platform/generate-project-intents.mjs --write`
  * `node tools/cross-platform/test-project-intent-generator.mjs`
  * `node tools/cross-platform/project-intent-vectors.mjs --write`
  * `node tools/cross-platform/test-project-intent-kotlin.mjs`
  * `cargo test --manifest-path core/Cargo.toml -p orcaxr-contracts`

---

### Phase 2: Rust Core Engine, TypeScript Parity & Command Vectors

#### 5. `core/crates/orcaxr-project/src/filaments/usage.rs` (Create) & `core/crates/orcaxr-project/src/filaments/mod.rs` (Modify)
* **Type / Scope:** Rust Canonical Domain Query & Shared Scope Helper
* **Proposed Changes:**
  * Implement shared helpers `scope_objects` and `object_inherits_unassigned` (`object.filament_id == None` and ≥ 1 `model` or `parameter-modifier` volume has `volume.filament_id == None`).
  * Implement `model_color_usage(state: &ProjectState, scope: &ModelColorScope) -> Result<ModelColorUsageReply, UsageError>` (`EmptyObjectScope`, `UnknownPlate`, `UnknownObject`) scanning all explicit `Some(id)` references (matching slicing preflight) plus unassigned inheritance, whole painted facets, and subdivided `annotations.refinement.color` leaves.
  * Group by `Option<FilamentId>`, sort deterministically (physical by `tool_id` + UTF-16 ID, mixed by UTF-16 `name` + ID, `None` last), and compute `scopeObjectCount`, `affectedInstanceCount`, `remainingFilamentBudget`, `referencedByWipeTower`, and `referencedByLayerEventCount` (matching `filamentId` or physical `toolIndex == toolId + 1`). Export from `filaments/mod.rs`.

#### 6. `core/crates/orcaxr-project/src/commands/filaments.rs`, `core/crates/orcaxr-project/src/commands/mod.rs`, & `core/crates/orcaxr-project/src/session.rs` (Modify)
* **Type / Scope:** Rust Canonical Command Engine & Session Facade
* **Proposed Changes:**
  * Implement self-contained `Op::RemapModelColors` (`type = "remap-model-colors"`, `class = "RemapModelColorsCommand"`, `label` from `mappings.len()`), reusing `scope_objects`, `object_inherits_unassigned`, and `FacetChannel::remap`.
  * Enforce prepare-time validation (non-empty `mappings`, unique sources, no self-maps, unique non-empty `objectIds`, valid enabled referenced `MixedFilamentInput` records) and mutate-time validation (scope targets, explicit sources via `require` allowing disabled, `newMixedFilaments` validation + `assert_new_id` + pure-`ProjectState` compatibility + 64-cap when non-empty **before** `isNoop`, and `require_enabled` on destinations).
  * Apply read-only membership short-circuit on untouched `model` volumes and delete empty `annotations.refinement.color` / `annotations.refinement`. Leave `state.filaments.mixed` ingredients, `negative-volume`/`support-*`, `plate.wipe_tower`, `custom_gcode`, `extension_data`, and legacy `RemapFilaments`/`RecreateModelColors` untouched.
  * Wire `wire::Command::RemapModelColors` in `commands/mod.rs` and add `ProjectSnapshot::model_color_usage` / `ProjectSession::model_color_usage` in `session.rs`.

#### 7. `web/src/project/filaments/colorUsage.ts` (Create) & `web/src/project/filaments/index.ts` (Modify)
* **Type / Scope:** TypeScript Fallback Usage Query
* **Proposed Changes:** Implement `computeModelColorUsage(snapshot, scope)` matching `core/crates/orcaxr-project/src/filaments/usage.rs` output across differential vectors (shared `scopeObjects` + `objectInheritsUnassigned`, `Option<FilamentId>` grouping, subdivided refinement leaf scanning, UTF-16 sorting, `UsageError` parity) for `?project-core=typescript` and `ProjectSessionBridge` degradation.

#### 8. `web/src/project/filaments/commands.ts` & `web/src/project/PreparedProjectCommands.ts` (Modify)
* **Type / Scope:** TypeScript Canonical Command Engine & Parity Mirror
* **Proposed Changes:** Implement `RemapModelColorsCommand` in `commands.ts` mirroring Rust's `Op::RemapModelColors` (validation order, zero-orphan `isNoop`, read-only untouched-volume skip, `remapFacetChannelValues`, empty `refinement` cleanup, UTF-16 label), leaving legacy `RemapFilamentsCommand` and `RecreateModelColorsCommand` intact. Register `remapModelColors` decoding in `PreparedProjectCommands.ts`.

#### 9. `core/crates/orcaxr-project/tests/remap_model_colors.rs` (Create), `web/src/project/filaments/__tests__/remapModelColors.test.ts` (Create), `tools/cross-platform/project-command-vectors.mjs`, & `testdata/cross-platform/project-command-vectors.json` (Modify)
* **Type / Scope:** Rust Core, TS Core & Differential Command Vector Tests
* **Proposed Changes:** Cover 2-swap, 3-cycle, 4-way Snapmaker U1 rotation, chains (`A → B`, `B → C`), `{ None → A, A → B }`, physical → virtual with recipe ingredients untouched, overridden `object.filamentId` reporting/remapping, `parameter-modifier` vs. forbidden roles, subdivided `annotations.refinement.color` collapse, `isNoop` zero-orphan inline mix, 64-filament ceiling (including remapping over-limit projects when `newMixedFilaments` is empty), scope isolation, `model_color_usage` UTF-16 ordering, and Rust-vs-TS differential FNV hash replay.

* **Phase 2 Checkpoint:**
  * `node --import tsx tools/cross-platform/project-command-vectors.mjs --write`
  * `cargo test --manifest-path core/Cargo.toml -p orcaxr-project`
  * `npm --prefix web run test -- remapModelColors`

---

### Phase 3: WASM / JNI Bindings, Session Transport & All-3-Package Builds

#### 10. `core/crates/orcaxr-wasm/src/project.rs` (Modify)
* **Type / Scope:** Browser Rust WASM Bindings
* **Proposed Changes:** Expose `model_color_usage(request_json: &str) -> Result<String, JsValue>` on the WASM project session/snapshot handle returning serialized `ModelColorUsageReply` JSON.

#### 11. `android/core-bridge/src/main/java/dev/orcaxr/core/NativeProject.java` (Modify), `core/crates/orcaxr-android/src/project/bindings.rs` (Modify — Generated), & `core/crates/orcaxr-android/src/project/filaments.rs` (Modify)
* **Type / Scope:** Android Rust JNI Bindings
* **Proposed Changes:** Declare the `static native` `modelColorUsage` entry point in `NativeProject.java`, regenerate `bindings.rs` via `node tools/cross-platform/generate-project-jni.mjs --write`, and implement the off-UI-thread immutable snapshot handler in `filaments.rs`.

#### 12. `web/src/project/ProjectSessionWorker.ts`, `web/src/project/RustProjectSessionHost.ts`, `web/src/project/ProjectCoreAuthority.ts`, & `web/src/workspace/CanonicalWorkspaceController.ts` (Modify)
* **Type / Scope:** Browser Session Transport & Controller Bridge
* **Proposed Changes:**
  * Add `SessionWorkerRequest` / `SessionWorkerReply` union variant `kind: 'modelColorUsage'` and optional WASM binding `model_color_usage?(request: string): string` (matching `audit_printability?`) with automatic TS `computeModelColorUsage` fallback under `?project-core=typescript` or `FeatureInitializationRegistry.degrade`.
  * Add `remapModelColors(scope, mappings, newMixedFilaments)` (translating `SessionAcknowledgement.changed == false` to `emptyEffectiveDelta`) and `getModelColorUsage(scope)` on `CanonicalWorkspaceController`, emitting bounded PII-safe parity diagnostics via the existing `ProjectSessionBridge` logger.

#### 13. `android/core-bridge/src/main/java/dev/orcaxr/core/ProjectSession.kt` & `android/core-bridge/src/main/java/dev/orcaxr/core/ProjectWorkspace.kt` (Modify)
* **Type / Scope:** Android Core Bridge
* **Proposed Changes:**
  * Bind `modelColorUsage(scope)` on `ProjectSnapshot` / `ProjectWorkspace` with latest-wins cancellation and `use {}` snapshot handle cleanup off the authority thread, plus a lightweight `volumeFilamentBindings(scope)` snapshot lookup for live preview.
  * Add `ProjectWorkspace.remapModelColors(scope, mappings, newMixedFilaments)` returning `RemapModelColorsReceipt` (`changed`, `emptyEffectiveDelta`, `revision`).
  * Remove the temporary-bridge-slot cycle workaround in `ProjectWorkspace.remapFilaments` (`ProjectWorkspace.kt:1203-1259`) and delegate directly to `remapModelColors`. Add `"model_remap_colors"` to `MENU_ACTIONS`, `MODEL_TOOL_TOOLBAR_ACTIONS`, and `INSPECTOR_ACTIONS`.

#### 14. `core/browser/*`, `core/browser/printer/*`, `core/browser/project/*`, & `web/public/core*/**` (Modify — Generated)
* **Type / Scope:** Rebuilt Browser WASM Packages & Provenance Manifests
* **Proposed Changes:** Rebuild and package all three browser WASM bundles because modifying `contracts/project-intents.json` drifts all three packages checked by `core:verify`, verifying `core/browser/project` stays `< 12 MiB`.

* **Phase 3 Checkpoint:**
  * `node tools/cross-platform/generate-project-jni.mjs --write`
  * `cargo check --manifest-path core/Cargo.toml -p orcaxr-wasm --no-default-features --features project`
  * `cargo check --manifest-path core/Cargo.toml -p orcaxr-android`
  * `python3 tools/cross-platform/build-wasm.py && python3 tools/cross-platform/build-wasm.py --printer && python3 tools/cross-platform/build-wasm.py --project`
  * `node tools/cross-platform/package-browser-core.mjs --write && node tools/cross-platform/package-browser-core.mjs --printer --write && node tools/cross-platform/package-browser-core.mjs --project --write`

---

### Phase 4: Live Non-Destructive 3D Preview Renderers

#### 15. `android/core-bridge/src/main/java/dev/orcaxr/core/PaintTools.kt`, `android/renderer-api/src/main/java/dev/orcaxr/renderer/ScenePaint.kt`, `android/renderer-api/src/main/java/dev/orcaxr/renderer/SceneSync.kt`, & `android/renderer-filament/src/main/java/dev/orcaxr/renderer/filament/FilamentScene.kt` (Modify)
* **Type / Scope:** Android 2D & Android XR `SpatialMainPanel` Google Filament Live Preview
* **Proposed Changes:**
  * Parse `summary.states` (`List<Any?>`) in `PaintTools.kt` (`PaintFacetsSummary`) and store nullable `val stateIds: List<String?>` on `PaintFacetData` in `ScenePaint.kt` (mapping `state as? String`).
  * Add `SceneSync.setColorRemapPreview(revision, scopeObjectIds, volumeFilamentIds, colorBySource)` and `clearColorRemapPreview()` executing on the `"project-scene"` worker thread to update volume tints and recompute `PaintRange` and `PaintLeaves` colors without geometry re-uploads.
  * In `FilamentScene.kt`, mutually exclude Printability Heatmap while color-remap preview is active, pump color updates through existing staging budgets, and clear automatically on revision drift or surface detach.

#### 16. `web/src/project/surfaces/ThreeProjectSurface.ts`, `web/src/workspace/PaintOverlayRegistry.ts`, & `web/src/workspace/OrcaWorkspace.ts` (Modify)
* **Type / Scope:** Web / WebXR Three.js Live Preview Pipeline
* **Proposed Changes:**
  * Add `setColorRemapPreview(revision, scopeObjectIds, colorBySource)` and `clearColorRemapPreview()` on `ThreeProjectSurface` using a bounded, disposable `previewMaterials` cache (max 64 entries; never mutating shared hex-cached `filamentMaterials`, never dirtying `assertProjectionCurrent`).
  * Extend `PaintOverlayRegistry` and `OrcaWorkspace.buildPaintOverlayGeometry` (`OrcaWorkspace.ts:3792-3818`) to retain `{ stateIndices, stateFilamentIds }` per color overlay so live preview updates the existing `color` `BufferAttribute` in-place without re-materializing refinement trees.
  * Ensure `PlateThumbnailRenderer` ignores or clears transient preview overrides; add `OrcaWorkspace.remapModelColors` and `getModelColorUsage` facade methods.

#### 17. `android/renderer-api/src/test/java/dev/orcaxr/renderer/ScenePaintTest.kt` & `web/src/workspace/__tests__/canonical-async-filaments.test.ts` (Modify)
* **Type / Scope:** Renderer Preview Unit Tests
* **Proposed Changes:** Verify nullable `PaintFacetData.stateIds` (`null` unpainted + non-color `Boolean` channels), `ScenePaint` preview range generation, Three.js `previewMaterials` isolation/disposal, `PaintOverlayRegistry` in-place color re-tint, and revision-bump preview clearing.

* **Phase 4 Checkpoint:**
  * `./android/gradlew -p android :renderer-api:testDebugUnitTest`
  * `npm --prefix web run test -- canonical-async-filaments`

---

### Phase 5: ActionRegistry, Headless Draft Controllers, Localization & Cross-Surface UI

#### 18. `web/src/actions/groups/objects.ts`, `web/src/actions/ActionContext.ts`, `web/src/actions/ActionRegistry.ts`, `web/src/actions/CapabilityEvidence.ts`, `core/crates/orcaxr-contracts/src/capabilities/generated.rs` (Generated), `android/app/src/main/java/dev/orcaxr/nativeapp/theme/OrcaActionGlyphs.kt` (Generated), `android/app/src/main/java/dev/orcaxr/nativeapp/shell/AppActions.kt`, `android/app/src/main/java/dev/orcaxr/nativeapp/shell/ActionTexts.kt`, & `android/app/src/main/java/dev/orcaxr/nativeapp/project/ProjectEditing.kt` (Modify)
* **Type / Scope:** Canonical Action Catalog & Governance
* **Proposed Changes:**
  * Register `model_remap_colors` (`group: 'filament'`, `icon: 'palette'`, `disclosure: 'primary'`, `menuSection: 'filament'`, `context: ['object', 'plate']`, `isEnabled: (s) => s.modelCount > 0`, no `xrUnsupportedReason`, Prepare/Workspace mode only, parity task `'P4.5'` in `CapabilityEvidence.ts`).
  * Regenerate `capabilities/generated.rs` (`generate-action-catalog.mjs --write`) and `theme/OrcaActionGlyphs.kt` (`android-tokens.mjs --write`); hand-edit `AppActions.kt`, `ActionTexts.kt`, and `ProjectEditing.kt` (`PERFORMED` / `TOOLS_MENU`).

#### 19. `web/public/l10n/en.json` (+ locale files), `contracts/android-strings.json`, `android/app/src/main/res/values/strings.xml` (Modify), & `android/app/src/main/res/values-*/strings.xml` + `android/app/src/main/res/xml/locales_config.xml` (Modify — Generated)
* **Type / Scope:** Cross-Platform Localization
* **Proposed Changes:** Add English strings for `model_remap_colors`, `"Default (Unassigned)"`, scope labels, `⇄ Swap`, Auto-Match, merge/material/shared-copy/wipe-tower/layer-event warnings, `"Update to current selection"`, and preview chrome to `web/public/l10n/en.json`, `contracts/android-strings.json`, and base `values/strings.xml`, then sync locales via `npm --prefix web run l10n:sync` and `node tools/cross-platform/android-strings.mjs --write`.

#### 20. `web/src/workspace/ChangeModelColorsController.ts` (Create), `web/src/ui/dom/ChangeModelColorsPanel.ts` (Create), `web/src/ui/dom/SelectionFilamentBar.ts`, `web/src/ui/dom/DomShell.ts`, `web/index.html`, & `web/src/main.ts` (Modify)
* **Type / Scope:** Web Headless Draft Controller & DOM Non-Blocking Side Panel
* **Proposed Changes:**
  * Create `ChangeModelColorsController.ts` encapsulating scope switching, selection-pinning chip, `⇄ Swap`, current-color ΔE2000 Auto-Match, pre-apply warnings, `SessionGuard` stale recovery, fail-closed `receiptUnavailable`/`unknownOutcome` handling, and `RemapModelColors` submission.
  * Create `ChangeModelColorsPanel.ts` mounted in `DomShell` side-panel slot (styles and host container added in `web/index.html`) with physical/virtual swatch picker, Virtual Filament Library subview/shortcut, `"Previewing unsaved changes"` pill, and Undo toast.
  * Add entry button to `SelectionFilamentBar.ts` and `DomShell.ts` toolbar/Filaments panel; wire `main.ts` and `SceneGestureGuard` modal-tool yield.

#### 21. `web/src/ui/xr/XrChangeModelColorsPanel.ts` (Create), `web/src/ui/xr/XrPanels.ts`, `web/src/ui/xr/XrShellState.ts`, & `web/src/ui/xr/XrImmersiveShell.ts` (Modify)
* **Type / Scope:** WebXR Paged `XrUiAdapter` Panel (XRBlocks 0.17.0 / UIKit 1.0.74)
* **Proposed Changes:** Implement pure `renderXrChangeModelColorsPanel(ui: XrUiAdapter<PanelNode, ImageNode, TextNode>, root, ctx)` bound to `ChangeModelColorsController`, mounted inside `XrLayout.ts`'s existing `inspector` (or `sheet`) surface via `XrPanels.ts` and `XrShellState.ts`. Use explicit **Prev / Next** paging (3–4 rows/page, zero scroll containers, 58 mm minimum targets, bundled local icons under CSP) supporting existing physical/virtual filaments, `⇄ Swap`, Auto-Match, live Three.js preview, and Apply/Cancel without introducing any bespoke `UICard` pivot.

#### 22. `android/app/src/main/java/dev/orcaxr/nativeapp/project/ChangeModelColorsDraft.kt` (Create), `android/app/src/main/java/dev/orcaxr/nativeapp/project/ChangeModelColorsSheet.kt` (Create), `android/app/src/main/java/dev/orcaxr/nativeapp/project/RecreateModelColors.kt`, `android/app/src/main/java/dev/orcaxr/nativeapp/project/ProjectModel.kt`, `android/app/src/main/java/dev/orcaxr/nativeapp/project/FilamentPanels.kt`, `android/app/src/main/java/dev/orcaxr/nativeapp/project/ProjectScreen.kt`, `android/app/src/main/java/dev/orcaxr/nativeapp/prepare/PrepareScreen.kt`, `android/app/src/main/java/dev/orcaxr/nativeapp/workspace/WorkspaceToolbar.kt`, `android/app/src/main/java/dev/orcaxr/nativeapp/workspace/WorkspaceScreen.kt`, `android/app/src/main/java/dev/orcaxr/nativeapp/shell/StudioShell.kt`, & `android/app/src/main/java/dev/orcaxr/nativeapp/MainActivity.kt` (Modify)
* **Type / Scope:** Android 2D Headless Draft State, Compose Sheet & Host Wiring
* **Proposed Changes:**
  * Create `ChangeModelColorsDraft.kt` (shared by Android 2D, Android XR, and Voice handoff) and `ChangeModelColorsSheet.kt`.
  * Host `ChangeModelColorsSheet` in a non-modal anchored sheet (`BottomSheetScaffold` or `StudioShell` `OverlaySlot` `Surface`, never `ModalBottomSheet`) on phone and in `StudioShell.kt`'s `sidePanelSlot` across foldable/tablet postures (`FlatUnfolded`, `BookHorizontalSplit`, `TabletopVerticalSplit`), with Undo snackbar via `StudioShell`'s `SnackbarHost`.
  * Update `RecreateModelColors.kt` and `ProjectModel.kt` to consume `modelColorUsage` (deleting `workspace.exportJson().get()` at `ProjectModel.kt:1004` and wiring `newMixedFilaments` at `RecreateModelColors.kt:389`).
  * Add entry buttons to `FilamentPanels.kt` (including `SelectionFilamentBar` composable), `ProjectScreen.kt`, `WorkspaceToolbar.kt`, and `PrepareScreen.kt`; wire `SceneSync.setColorRemapPreview` via `WorkspaceScreen.kt` and `ProjectModel.kt`, and action dispatch in `MainActivity.kt`.

#### 23. `android/app/src/main/java/dev/orcaxr/nativeapp/xr/ui/SpatialInspector.kt`, `android/app/src/main/java/dev/orcaxr/nativeapp/xr/ui/SpatialCockpit.kt`, `android/app/src/main/java/dev/orcaxr/nativeapp/xr/ui/SpatialToolRail.kt`, & `android/app/src/main/java/dev/orcaxr/nativeapp/xr/ui/SpatialTabletopPreview.kt` (Modify)
* **Type / Scope:** Android XR Compose Spatial Surface
* **Proposed Changes:** Host `ChangeModelColorsSheet` inside `SpatialCockpit.kt`'s existing Right `SpatialInspector` slot (58 mm minimum targets, inline expandable swatch grids, no nested `DropdownMenu`s, no 4th floating `SpatialPanel`). Add entry buttons to `SpatialToolRail.kt` and `SpatialInspector.kt` Tab 1. Keep `SpatialTabletopPreview.kt` on commit-only refresh while `SpatialMainPanel` renders live Google Filament preview via `SceneSync`.

#### 24. `web/src/ui/dom/__tests__/ChangeModelColorsPanel.test.ts` (Create), `web/src/ui/xr/__tests__/XrChangeModelColorsPanel.test.ts` (Create), `web/src/actions/__tests__/registry.test.ts` (Modify), & `android/app/src/test/java/dev/orcaxr/nativeapp/project/ChangeModelColorsTest.kt` (Create)
* **Type / Scope:** Cross-Surface UI & ActionRegistry Tests
* **Proposed Changes:** Verify DOM panel interactions, `ChangeModelColorsController` / `ChangeModelColorsDraft` warnings and stale-guard recovery, WebXR paging and `xr-layout.test.ts` zero-overlap compliance, and `ActionRegistry` + `CapabilityEvidence` gates.

* **Phase 5 Checkpoint:**
  * `node tools/cross-platform/generate-action-catalog.mjs --write`
  * `node tools/cross-platform/android-tokens.mjs --write`
  * `npm --prefix web run l10n:sync && node tools/cross-platform/android-strings.mjs --write`
  * `npm --prefix web run test && npm --prefix web run quality`
  * `./android/gradlew -p android :app:testDebugUnitTest`

---

### Phase 6: Voice/MCP Parity, Android JNI Packaging, E2E Gates & Documentation

#### 25. `android/app/src/main/java/dev/orcaxr/nativeapp/mcp/tools/WorkspaceTools.kt`, `android/app/src/main/java/dev/orcaxr/nativeapp/ai/VoiceAssistantViewModel.kt`, `android/app/src/main/java/dev/orcaxr/nativeapp/ai/VoiceAssistantController.kt`, & `android/app/src/main/java/dev/orcaxr/nativeapp/ai/OrcaAiAssistant.kt` (Modify)
* **Type / Scope:** Android Voice & MCP Parity
* **Proposed Changes:**
  * Update `get_workspace_state` (`WorkspaceTools.kt:49`) to include `virtual_filaments` in a sanitized ≤ 400-token alias table (`T1..Tn`, `M1..Mm`, top-16 active colors, printable ASCII max 24 chars).
  * Keep `WorkspaceTools.remap_filaments` headless: preserve `"palette"` (`project.recolorFilament`), extend `scope` with `["model", "selected", "active_plate", "project", "palette"]`, resolve physical/virtual IDs/names/colors and `"unassigned"`/`"none"` sources, route model scopes to `ProjectWorkspace.remapModelColors`, return candidate/refusal payloads for ambiguous or unconfirmed lossy merges (`allowMerge: true`), verify `usage.(revision, hash)` matches the committed guard, and report exact `scopeObjectCount`, `affectedInstanceCount`, and disjoint `paintedFacetCount` sums.
  * In `VoiceAssistantViewModel.kt` and `VoiceAssistantController.kt` (gateway interfaces), capture `(SessionGuard, concreteScope)` at speech start and emit a navigation event opening pre-filled `ChangeModelColorsSheet` via `ChangeModelColorsDraft` when `OrcaAiAssistant` encounters ambiguous, lossy-merge, or `SessionError.Stale` outcomes.

#### 26. `android/app/src/test/java/dev/orcaxr/nativeapp/ai/OrcaAiAssistantTest.kt`, `android/app/src/test/java/dev/orcaxr/nativeapp/mcp/JsonRpcHandlerTest.kt`, & `android/core-bridge/src/androidTest/java/dev/orcaxr/core/ProjectFilamentChecks.kt` (Modify)
* **Type / Scope:** Voice/MCP & Instrumented JNI Tests
* **Proposed Changes:** Test 4-way cycle swaps, virtual filament targeting, sanitized ≤ 400-token LLM context assertion, headless MCP ambiguity/merge refusals, Voice ambiguity/stale sheet handoff, exact disjoint count reporting, and Android emulator JNI replay for `modelColorUsage` and `remapModelColors`.

#### 27. Maintained Documentation (`[GEMINI.md](../../GEMINI.md)`, `[project-contracts.md](../engineering/project-contracts.md)`, `[xr-and-ui.md](../engineering/xr-and-ui.md)`, `[parity.md](../parity.md)`) (Modify)
* **Type / Scope:** Canonical Technical Context & Parity Docs
* **Proposed Changes:** Record `RemapModelColors`, `model_color_usage`, `maxDepth = 16`, Change Model Colors UI / WebXR paged panel, and Voice/MCP parity in the same commit per the `[GEMINI.md](../../GEMINI.md)` self-update mandate.

* **Phase 6 Final Verification Gate:**
  * `python3 tools/cross-platform/build-android.py`
  * `./android/gradlew -p android :renderer-api:testDebugUnitTest :app:testDebugUnitTest :app:assembleDebug`
  * `python3 tools/cross-platform/verify-artifacts.py --wasm --project-wasm --printer-wasm --apk android/app/build/outputs/apk/debug/app-debug.apk`
  * `./android/gradlew -p android :core-bridge:connectedDebugAndroidTest -Pandroid.testInstrumentationRunnerArguments.class=dev.orcaxr.core.ProjectFilamentChecks`
  * `python3 tools/cross-platform/android-filament-smoke.py --serial <adb-serial>`
  * `npm --prefix web run quality` (enforces TypeScript build, `core:verify` across all 3 WASM packages, `l10n:verify`, `l10n:sweep`, `parity:verify`, `parity:drift`, `parity:report:check`, `size:check`)

### Verification Criteria

* **Automated CI Gates:** All 6 verification suites pass (wire schema/depth/node budgets, simultaneous permutations & scope precedence, atomicity/rollback/Undo FNV hash parity, concurrency/stale guards, preview-vs-commit color equivalence, and cross-surface/Voice symmetry), with zero `ProjectSessionBridge` hash divergence or `typescript-fallback` degradation and `OrcaAiAssistantTest` asserting `≤ 400` tokens for the Voice/MCP filament context.
* **Benchmark & Device Gates (Manual / Hardware Verification):** Measure `model_color_usage` latency (`< 50 ms` on ≤ 100k-triangle models, `< 250 ms` on the 1.9M-triangle `narwhal.3mf` fixture) on desktop and Android reference hardware; confirm zero `CustomMesh` chunk rebuilds or `tombstonedChunks` growth on Android XR `SpatialTabletopPreview` during swatch staging.

--------------------------------------------------------------------------------

*Drafted with EGM*
