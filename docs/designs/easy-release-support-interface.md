# Easy-Release Support Interface

*   **Author:** ignacio
*   **Status:** Proposed
*   **Date:** 2026-12-25

---

## Overview

In fused-filament 3D printing, printing both a model and its support contact layers from the same plastic fuses the support to overhangs, leaving scarred surfaces and hard-to-break residue. Printing the support body in the model's plastic while switching only the contact interface layers to a dedicated support filament (`Snapmaker Breakaway Support For PLA @U1`, `PVA`, `BVOH`, `HIPS`) or a mutually non-bonding plastic (`PLA ↔ PETG`) allows `0 mm` vertical-gap contact so overhangs separate with minimal scarring. The [Bambu Lab Wiki mutual-support guide](https://wiki.bambulab.com/en/filament-acc/filament/h2d-pla-and-petg-mutual-support) documents this interface-only approach for `PLA Basic` and `PETG HF / PETG Basic`.

This document specifies **Easy-Release Support Interface**: a one-click capability across OrcaXR (Web DOM, WebXR, Android 2D/Foldable, Android XR, Printability Audit, `ActionRegistry`, and Android MCP/Voice) backed by one pure Rust planner in `core/crates/orcaxr-project` against the pinned Snapmaker OrcaSlicer v2.3.5 engine (`761718a5eaf6f52b818af236653f3807d091a613`) with zero C++ `libslic3r` rebuilds. Phase 1 automates independent multi-head toolchangers (Snapmaker U1, `nozzle_diameter.len() >= 2 && single_extruder_multi_material == "0"`). It fails closed for authoring on all non-toolchanger hardware (including single-spool Elegoo Centauri Carbon and imported single-extruder multi-material `.3mf` projects) while detecting zero-gap weld conflicts and keeping one-click clearing (`support_interface_clear`) enabled.

## The Problem

Configuring multi-material support interfaces manually in a slicer requires coordinating 12 coupled slicer settings across project scope, object scope, filament assignments, and wipe-tower placement. Today in OrcaXR, operators face five usability and hardware-safety failures:

1.  **No direct support-interface control across surfaces:** On Android, [ProcessSettingsCard.kt](../../android/app/src/main/java/dev/orcaxr/nativeapp/prepare/ProcessSettingsCard.kt) exposes only `Enable support`, `Support type`, `Support style`, and `On build plate only`; Android XR's [SpatialInspector.kt](../../android/app/src/main/java/dev/orcaxr/nativeapp/xr/ui/SpatialInspector.kt) exposes only `Enable support`. Web DOM Process Settings (`#card-process`) and WebXR (`XrSettingsPanel.ts`) have no Quick Supports section, and [PrintabilityCard.ts](../../web/src/ui/dom/PrintabilityCard.ts) is not mounted in the Web UI.
2.  **Incomplete and defective `ConfigureSupportInterface` audit logic:** OrcaXR's Printability Audit ([printability.rs](../../core/crates/orcaxr-project/src/printability.rs)) suggests support interfaces only when an object exceeds fixed overhang thresholds, and has three defects in its current implementation:
    *   Omitting `filament_is_support` and `filament_soluble` from the `SAFE_KEYS` profile-flattening allowlist in Rust and TypeScript strips dedicated-support metadata. Because [Snapmaker Breakaway Support For PLA @U1.json](../../web/public/profiles/Snapmaker/filament/Snapmaker%20Breakaway%20Support%20For%20PLA%20%40U1.json) declares `"filament_type": ["PLA"]` with `filament_is_support = "1"` and `filament_soluble = "0"`, `printability.rs` misclassifies Breakaway Support as plain PLA—rejecting it for PLA prints and risking pairing it with PETG.
    *   It omits `support_filament = 0`, `support_interface_bottom_layers = 2`, `support_bottom_interface_spacing = 0`, and `independent_support_layer_height = 0` (which upstream Snapmaker OrcaSlicer disables so `0 mm` interface layers align with model layers), and emits `rectilinear` instead of `rectilinear_interlaced`.
    *   It inspects only `object.filament_id` or the first model volume, missing painted facets, multi-volume parts, layer ranges, and mixed-color filament recipes (`MixedFilament`, OrcaXR's virtual multi-filament color-mixing records).
3.  **Hardware and print-failure hazards in naive automation:**
    *   **Wipe-tower delamination:** Snapmaker U1's default process sets `wipe_tower_filament = 0`. For non-soluble plastics (PLA, PETG, Breakaway Support), `libslic3r` alternates non-bonding walls in the wipe tower (engine key `enable_prime_tower`), splitting the tower mid-print and exposing the interface plastic to the model's bed temperature on layer 0.
    *   **Thermal cloning, Breakaway downgrade, and untagged spools on live sync:** Syncing a Moonraker spool without an attested catalog filament preset (a bundled profile carrying verified `presetId`, `presetHash`, temperatures, cooling, and nozzle diameter) lets BBS 3MF export backfill missing thermal keys from index 0 (`T0` / Head 1)—printing PETG at PLA's `220 °C` (cold jam) or PVA at PETG's `250 °C` (charred clog)—while failing profile attestation. In addition, `filamentPresetMatch.ts` currently scores plain `Snapmaker PLA @U1` above `Snapmaker Breakaway Support For PLA @U1` when matching `PLA` + `Breakaway`, silently welding `0 mm` supports. Separately, Moonraker slot parsing defaults empty `filament_type` values to `"PLA"` and drops `BVOH` / `HIPS` / Breakaway qualifiers.
    *   **Sparse tool-slot overflow and 1-filament U1 reopen downgrade:** Projects with sparse physical tool lists (such as `[T0, T2]` after syncing Heads 1 and 3 from Moonraker) assign `filamentSlots`, `<basematerials>`, and `filament_*` vectors densely by array position in BBS 3MF export—causing `support_interface_filament = "3"` to overflow and clamp to Head 1, or routing `T2` objects into an empty bay. Saving a 1-filament Snapmaker U1 project also overwrites `nozzle_diameter` to length 1, misclassifying the reopened U1 project as single-extruder.
    *   **Bed-temperature zero sentinel:** Bundled Snapmaker profiles (`fdm_filament_common.json`) use `textured_plate_temp = "0"` as an unset sentinel, and `Snapmaker PETG @U1` overrides only `hot_plate_temp` (`75–80 °C`), causing naive bed-temp readers to evaluate PETG at `0 °C` and falsely reject PLA↔PETG on Snapmaker U1.
4.  **Non-atomic mutations, multi-plate leaks, and lifecycle blind spots:**
    *   `CommandBus::execute_batch` fails on step 2 when composing `SetProjectSettingsOverrides` and `SetScopedOverrides` because step 1 increments `ProjectStore::revision`, invalidating step 2's mid-batch `SettingsGuard` check. Android's `applyPrintabilityRemediation` works around this with two separate undo entries and drops wipe-tower errors.
    *   Writing `enable_prime_tower = "1"` at Project scope leaks an unvalidated prime tower onto non-interface plates during single-plate slicing because BBS 3MF export does not clear `enable_prime_tower` when a plate's `wipeTower.enabled` is `false`.
    *   Slice preflight (`collect_used_filaments`) ignores `support_filament` and `support_interface_filament`, and `RemovePhysicalFilament` does not report or update 1-based support slot references.
5.  **Ambiguous mode switches and unsafe clear behavior:**
    *   A binary switch cannot distinguish `Partial` plate coverage from part-welding `Conflict` states (`0 mm` Z-distance paired with same-polymer supports after an edit or printer switch).
    *   Deleting overrides on clear fails to disengage `0 mm` settings already defined in an imported `.3mf` file's `settings_base_config`.

## Goals

*   **Zero C++ `libslic3r` rebuilds:** Operate strictly on pinned Snapmaker OrcaSlicer v2.3.5 (`761718a5eaf6f52b818af236653f3807d091a613`) settings without editing `wasm/patches/` or rebuilding `slic3r.wasm`, Android native `:engine`, or Docker CLI binaries.
*   **Single Rust planner and catalog-matcher authority:** Consolidate material taxonomy, hardware classification, polymer discovery, thermal/nozzle checks, support-aware catalog preset matching, settings planning, and drift evaluation into `core/crates/orcaxr-project`, replacing the inline support-interface planner in `printability.rs`.
*   **Accurate dedicated-support and mutual-pair matching:** Preserve `filament_is_support` and `filament_soluble` in `SAFE_KEYS` (Rust and TypeScript). Rank compatible dedicated support filaments (`BreakawayForPla`, `PVA`, `BVOH`, `HIPS`) ahead of `PLA ↔ PETG`, hard-block `PETG Matte` on PLA, and surface non-blocking advisories for other excluded variants, drying, chamber venting, and `<= 0.25 mm` / mixed nozzles.
*   **Interface-only slicing output with thermal, wipe-tower, and export guards:** Keep support bases in the model plastic (`support_filament = 0`) and write the zero-gap top and bottom interface bundle defined in Technical Plan §4. Bind `wipe_tower_filament` to a cohesive model filament, validate wipe-tower clearance, bed keep-out areas, cone angle, and engine preconditions before commit, and unify sparse-to-dense `tool_id + 1` slot projection plus `filament.config` precedence at BBS 3MF export.
*   **Atomic single-step adoption, Undo, and safe stateless Clear:** Passively observe connected Moonraker slots without mutating opened projects; compute catalog adoptability pre-click; fix `CommandBus::execute_batch` so catalog-attested `SyncPhysicalFilaments`, settings overrides, and wipe-tower updates commit in one atomic transaction with single-step Undo/Redo; and provide stateless Clear (`keepStandardSupports: boolean`) with complete imported-`.3mf` base-config reset guards.
*   **Explicit 3-mode control, six-state health, and preflight/Send parity:** Replace binary `Enable support` in Quick Supports with a 3-mode selector (`Off` / `Standard` / `Easy-Release Interface`) backed by a six-state derived status (`EmptyPlate`, `Unavailable`, `Off`, `Active`, `Partial`, `Conflict`), `collect_used_filaments` support-slot parity, and Send-time spool-swap verification in `validateToolMapping`.
*   **Cross-surface consistency and diagnosability:** Wire controls and diagnostics across Web DOM (`#card-process`), WebXR (`XrSettingsPanel`), Android 2D/Foldable (`ProcessSettingsCard` and `PrepareScreen`), Android XR (`SpatialInspector`), `ActionRegistry` + `CapabilityEvidence`, and Android MCP/Voice (via `update_print_settings` with host-enforced confirmation handoff and sanitized logs).

## Non-Goals

*   **C++ `libslic3r` engine changes or binary rebuilds:** Modifying `wasm/patches/` or rebuilding WASM, Android native `:engine`, or Docker CLI binaries is out of scope.
*   **Phase 1 single-extruder multi-material (SEMM / AMS / MMU) automation or flush-matrix heuristics:** OrcaXR currently targets Snapmaker U1 (4-head toolchanger) and Elegoo Centauri Carbon (single-spool). Phase 1 classifies all non-toolchanger machines as `UnsupportedHardware` (`Unavailable` for authoring, `UnsupportedHardwareConflict` when active `0 mm` interface overrides exist, with `support_interface_clear` enabled) and fixes the 1-nozzle `nozzle_diameter` BBS 3MF export bug. SEMM flush-matrix authoring and purge analysis belong to Phase 2.
*   **Persisted `.3mf` restore journal or schema version bump:** Slicing truth remains strictly standard `libslic3r` keys (`Schema-1`, OrcaXR's `.3mf` envelope schema). Immediate restoration of prior custom overrides uses canonical Undo; later switches to `Standard` or `Off` use stateless Clear.
*   **Full-structure alternate-material supports:** Printing the entire support body in the alternate plastic is excluded due to toolchange overhead, waste, and build-plate adhesion conflicts.
*   **Inline custom filament-profile picker across surfaces:** When an unsynced Moonraker spool has no matching attested catalog preset, Phase 1 surfaces it as un-adoptable upfront and fails closed rather than building a 4-surface custom profile picker.
*   **Speculative print-physics overrides:** Do not auto-modify uncalibrated `support_interface_speed`, `support_interface_line_width`, filament nozzle temperatures, or `filament_max_volumetric_speed` before supervised Snapmaker U1 test prints exist.
*   **Duplicating planner or clear policy in TypeScript or Kotlin:** Hosts execute Rust-planned lists of existing atomic commands; `?project-core=typescript` reports planner unavailable (matching `auditPrintability`) while executing standard batched commands for `semanticHash` parity.
*   **Standalone Web Printability dashboard, `PrintabilityCard.ts` edits, or Browser WebMCP print-settings tools:** Web exposes Quick Supports in `#card-process` and `XrSettingsPanel` plus pre-slice conflict banners; unmounted `web/src/ui/dom/PrintabilityCard.ts` and Browser WebMCP print-settings tools remain out of scope.

## Open Questions

None. Resolved architectural decisions (Phase 1 independent multi-head scope, composable `CommandBus::execute_batch` + catalog-attested `SyncPhysicalFilaments` single-step transactions, unified `tool_id + 1` BBS 3MF export projection, stateless Clear without `.3mf` journaling, and zero `CanonicalUiFacts` additions) are specified in [Technical Plan](#technical-plan-architecture) and [Alternatives Considered](#alternatives-considered).

## Critical User Journeys (CUJs)

### CUJ 1: One-Click Setup on Snapmaker U1 with an Unsynced Loaded Spool

*   **Given:** An operator opens a single-plate PLA model on a 4-head Snapmaker U1 (`single_extruder_multi_material = "0"`). The project currently lists only Head 1 (PLA). The connected Snapmaker U1 reports via Moonraker that Head 2 holds PETG and Head 3 holds `Snapmaker Breakaway Support For PLA @U1` (neither added to the project yet).
*   **When:** The operator opens Quick Supports on Web DOM, WebXR, Android 2D, or Android XR (`SpatialInspector`) and selects **Easy-Release Interface**.
*   **Then:**
    *   Before click, the planner pre-resolves catalog adoptability for both printer spools, ranks Head 3 (`Snapmaker Breakaway Support For PLA @U1 · Peel-off`) ahead of Head 2 (`PETG · Peel-off`), labels it `On printer · Head 3 (adds to project)`, and notes that a wipe tower will be added.
    *   Clicking runs one bounded, coalesced Moonraker verification fetch (`2500 ms` timeout), preflights wipe-tower clearance and engine preconditions using virtual target Head 3, resolves the attested `Snapmaker Breakaway Support For PLA @U1` preset (`filament_is_support = "1"`, verified temperatures/cooling, never downgrading to plain PLA), and commits `[SyncPhysicalFilaments(Head 3), SetProjectSettingsOverrides, SetPlateWipeTower]` in **one atomic `Transaction`**.
    *   An inline spool chip (`Head 3 · Breakaway Support ⌄`) switches to Head 2 (`PETG`) in one tap, and pressing **Undo** once restores the prior settings, wipe-tower state, and filament roster (re-syncing host pickers via `SlicingProfiles.follow`) with no leftover overrides.

### CUJ 2: Mixed-Polymer Plate Fallback and Multi-Polymer Single-Mesh Skip

*   **Given:** A Snapmaker U1 plate holds three parts: Part A (PLA), Part B (PETG), and Part C (a single mesh painted with both PLA and PETG facets). Heads 1 and 2 hold PLA and PETG; no shared BVOH spool is loaded.
*   **When:** The operator selects **Easy-Release Interface** from Quick Supports or Printability Audit.
*   **Then:**
    *   The planner writes project-only `independent_support_layer_height = "0"` at Project scope and per-object overrides in one atomic batch: Part A gets Head 2 (PETG) interface and Part B gets Head 1 (PLA) interface.
    *   Part C is skipped because neither PLA nor PETG releases from both halves of the mesh; the wipe tower binds deterministically to the largest-volume model filament with a mixed-plate cohesion notice.
    *   The UI shows **Partial** status (`Applied per part: 2 of 3 parts — 1 skipped`) naming Part C (*"Part C uses both PLA and PETG, so neither can act as a release layer. Load BVOH to support it."*), and hides `Apply to remaining parts` because `eligibleUncoveredCount == 0`.

### CUJ 3: Non-Toolchanger Refusal and Imported `.3mf` Conflict Recovery

*   **Given:** (a) An operator selects the single-spool Elegoo Centauri Carbon (`single_extruder_multi_material = "1"`, 1 nozzle), OR (b) an operator opens an imported single-extruder multi-material (SEMM) `.3mf` project with active `0 mm` PLA/PETG support interfaces.
*   **When:** The operator inspects Quick Supports, Command Palette, or Android MCP/Voice.
*   **Then:**
    *   In case (a), Quick Supports displays `Unavailable` with a plain-language reason (*"One-click easy-release support interfaces require an independent multi-toolhead printer."*), and MCP/Voice returns a structured refusal.
    *   In case (b), one-click authoring stays `Unavailable`, **but** live health evaluation elevates status to **Conflict** (`UnsupportedHardwareConflict`), surfaces the hardware hazard at edit time and Printability Audit, and keeps **Switch to Standard** (`support_interface_clear`) enabled so the operator can disengage `0 mm` supports in one click.

### CUJ 4: Stateless Switch to Standard or Off (Including Imported `.3mf` Projects)

*   **Given:** (a) Easy-Release Interface is active on a multi-color plate (which already requires a wipe tower for painted colors), OR (b) an operator opens an imported `.3mf` file whose `settings_base_config` already defines `support_interface_filament = 2`, `support_top_z_distance = 0`, `support_interface_spacing = 0`, and `enable_prime_tower = 1`.
*   **When:** The operator switches the 3-mode selector from **Easy-Release Interface** to **Standard** or **Off**.
*   **Then:**
    *   Switching to **Standard** commits a Rust-planned atomic batch (`keepStandardSupports = true`): removes managed interface overrides, keeps `enable_support = "1"`, preserves the wipe tower in case (a) (disabling it only on plates with `<= 1` non-support filament), retains previously adopted spools in the project roster, and displays *"Support interface cleared. Standard supports remain on — Undo to revert."*
    *   Switching to **Off** commits a Rust-planned atomic batch (`keepStandardSupports = false`): removes `0 mm` interface overrides and sets `enable_support = "0"` so re-enabling supports later cannot silently weld at `0 mm`.
    *   In case (b), because inherited `settings_base_config` sets zero-gap keys, Clear emits explicit safe reset overrides (`support_interface_filament = "0"`, `support_top_z_distance` and `support_bottom_z_distance` = `max(0.2, effective_layer_height)`, `support_interface_spacing = "0.5"`, `support_bottom_interface_spacing = "0.5"`, `independent_support_layer_height = "1"`, and `enable_prime_tower = "0"` when disabling the tower).

### CUJ 5: Live Drift Detection, Fixed-Bay Disabling, Send-Time Spool Verification, and Voice Confirmation

*   **Given:** Easy-Release Interface is active on a Snapmaker U1 PLA plate using Head 3 (`Breakaway Support`), with Head 2 empty or holding PETG. Afterward, one of the following occurs:
    *   (a) The operator disables unused Head 2 via fixed-bay toggle (`SetFilamentEnabled(false)`).
    *   (b) The operator reassigns Head 3 in the project to PLA or `PETG Matte`, or sets `support_interface_top_layers = "0"`.
    *   (c) The operator adds a PETG object to the Project-scoped PLA plate.
    *   (d) The operator switches the printer profile to Elegoo Centauri Carbon.
    *   (e) The operator physically swaps Head 3 on the connected U1 before clicking Send.
    *   (f) The operator asks Android Voice *"make supports easier to remove"* when the best candidate is an unsynced Moonraker spool.
*   **When:** Any of those mutations, Send-time tool-mapping validation, or Voice requests run.
*   **Then:**
    *   In (a), disabling Head 2 leaves Head 3 at `tool_id = 2` (`Head 3`) untouched.
    *   In (b)–(d), status immediately moves to **Conflict** with one-click **Fix now** (reassign or Project-to-Object demotion) and **Switch to Standard** (`support_interface_clear`, unlocked even on Elegoo Centauri Carbon).
    *   In (e), Send-time `validateToolMapping` flags the physical Breakaway/material mismatch against live Moonraker slots before transferring G-code.
    *   In (f), Android Voice routes to `update_print_settings` and triggers a host-enforced confirmation handoff (`VoiceHandoff.SupportInterface`) before adopting any unsynced printer spool, speaking back the chosen head, removal method, wipe-tower notice, and skipped parts.

---

## Technical Plan (Architecture)

One pure Rust planner in `core/crates/orcaxr-project` is the sole decision authority across Quick Supports, Printability Audit, pre-slice conflict checks, `ActionRegistry`, and Android MCP/Voice.

### Terminology, Indexing, and Core Model Conventions

*   **Indexing:** Engine vectors (`filament_type`, `nozzle_diameter`), `PhysicalFilament.tool_id`, and `MoonrakerFilamentSlot.slotIndex` are **0-based** (`0..N-1`, toolheads `T0–T3`). Slicer config keys (`support_interface_filament`, `support_filament`, `wipe_tower_filament`), UI labels (`Head 1–4`), `SupportInterfacePlanReport` `activeSlot` / `candidateSlot`, `selectedHead` telemetry, and Android MCP `support_interface_slot` are **1-based** (`1..N`, with `"0"` meaning same as model / auto). Domain `plate.wipeTower.filamentId` is an internal filament `Id` (`Option<FilamentId>`, unset = `None`), mapped to 1-based `wipe_tower_filament` at BBS 3MF export.
*   **Prose terms:** Use **wipe tower** in prose (engine key `enable_prime_tower`) and **Project scope** (UI label: Global) vs. **Object scope**.
*   **Dual-core & 3-layer config model:** OrcaXR's browser session runs the Rust project core in a worker (`ProjectSessionWorker.ts` / `RustProjectSessionHost.ts`) while mirroring commands into the TypeScript bus (`LocalProjectSessionTransport`) to verify identical `semanticHash` (canonical FNV-1a fingerprint of admitted `ProjectState`) and support `?project-core=typescript` fallback. Every project holds immutable `settings_base_config` (from catalog profile or imported `.3mf`, where `authored == true` marks an imported `.3mf` whose settings stay authored as imported rather than rebound to bundled presets), mutable `settings_overrides`, and derived `state.config = merge(settings_base_config, settings_overrides)` (enforced by `validation/graph.rs`).
*   **Shared contracts:** `wire::MoonrakerFilamentSlot` lives in `orcaxr-contracts::project_intent_types` (imported by both `orcaxr-project` and `orcaxr-printer`), so `orcaxr-project` consumes passive Moonraker slots directly without inverting the crate DAG.

```mermaid
flowchart TD
  Intents["contracts/project-intents.json (MoonrakerFilamentSlot, PrinterSlot, SupportInterface RPC)"]
  Catalog["orcaxr-project::settings::catalog (SAFE_KEYS + support-aware preset matcher)"]
  Printer["Moonraker Slots (DeviceModel / Web Printer Session)"]

  Planner["orcaxr-project::supports::interface (pure evaluator + batch planner)"]
  Audit["orcaxr-project::printability (ConfigureSupportInterface)"]
  Preflight["slicing::preflight (pure offline) + RemovePhysicalFilament"]
  SendCheck["orcaxr-printer::tools::validateToolMapping (Send-time swap check)"]
  Session["ProjectSession + CommandBus::execute_batch (WASM/TS hash parity)"]
  Export["BBS 3MF Export (bbsCore.ts + orcaxr-archive: tool_id+1 slots + filament.config)"]
  Bridge["WASM / JNI Bridges (1 tagged supportInterface RPC)"]

  WebUI["Web DOM #card-process + WebXR XrSettingsPanel + Pre-Slice Banner"]
  AndroidUI["Android ProcessSettingsCard + PrepareScreen + XR SpatialInspector"]
  McpVoice["Android MCP update_print_settings + Voice OrcaAiAssistant"]

  Intents --> Session
  Intents --> Bridge
  Session -->|"ProjectState snapshot"| Planner
  Catalog -->|"SAFE_KEYS + preset match"| Planner
  Printer -->|"Passive MoonrakerFilamentSlot"| Planner
  Printer -->|"Click verify (2500ms) / Send check"| SendCheck

  Audit -->|"Delegates support-interface plan"| Planner
  Planner --> Bridge
  Audit --> Bridge
  Bridge -->|"SupportInterfacePlanReport / Command Batch"| WebUI
  Bridge -->|"SupportInterfacePlanReport / Command Batch"| AndroidUI
  Bridge -->|"SupportInterfacePlanReport / Command Batch"| McpVoice

  WebUI -->|"ActionRegistry → Transaction / executeStaged"| Session
  AndroidUI -->|"ActionRegistry → Transaction / executeStaged"| Session
  McpVoice -->|"Host VoiceHandoff + ActionRegistry"| Session
  Session --> Preflight
  Session --> Export
  Export --> SendCheck
```

### 1. Module Boundaries, `SAFE_KEYS`, Wire Contracts, and `ActionRegistry`

*   **Static policy inside Rust (`core/crates/orcaxr-project/src/supports/interface.rs`):** Embed material compatibility tables, thermal tiers, Bambu Lab Wiki variant lists, and managed key sets directly as static Rust data (no single-consumer JSON codegen). Validate every managed key and enum value (`rectilinear_interlaced`, `"by object"`, etc.) against `web/src/settings/generated/engine-options.schema.json` in a unit test.
*   **`SAFE_KEYS` preservation (`core/crates/orcaxr-project/src/settings/catalog.rs` and `web/src/slicer/profileKeys.ts`):** Insert `filament_is_support` and `filament_soluble` in strict ASCII sorted order (required by `catalog.rs`'s `binary_search`). Verify pinned `libslic3r` deserialization of both keys and the six managed support keys not listed in `SAFE_KEYS` (`independent_support_layer_height`, `support_filament`, `support_interface_filament`, `support_bottom_interface_spacing`, `support_interface_pattern`, `support_style`) in WASM and Android `:engine` slicing tests.
*   **Minimal wire DTOs in `contracts/project-intents.json`:**
    *   Reuse existing `MoonrakerFilamentSlot` (adding `materialRaw: OptionalText`).
    *   Reuse existing `PrintabilityRemediation.targetObjectId` and `extruderSlot`. Add `externalSlots: MoonrakerFilamentSlots` (optional/empty default) to `PrintabilityAuditRequest`.
    *   Extend existing `PrinterSlot` (inside `SyncPhysicalFilaments`) with optional catalog-attested fields (`presetId: OptionalText`, `presetHash: OptionalText`, `nozzleDiameterMm: OptionalFinite`, `config: OptionalJsonText`).
    *   Add one tagged session query root (`SupportInterfaceRequest` / `SupportInterfaceReply`) using exact `contracts/project-intents.json` primitives (`EditText`, `OptionalText`, `Id`, `OptionalId`, `Counter`, `OptionalCounter`, `OptionalFinite`, `Flag`, bounded arrays with `maxItems`):

```text
// Existing types extended in contracts/project-intents.json
MoonrakerFilamentSlot += { materialRaw: OptionalText }
PrinterSlot           += { presetId: OptionalText, presetHash: OptionalText,
                           nozzleDiameterMm: OptionalFinite, config: OptionalJsonText }
PrintabilityAuditRequest += { externalSlots: MoonrakerFilamentSlots } // max 64

// New bounded wire types for 1 tagged session RPC (no new Command variants needed)
enum SupportInterfaceStatus     = EmptyPlate | Unavailable | Off | Active | Partial | Conflict
enum MachineSupportCapability   = MultiHeadToolchanger | UnsupportedHardware
enum SupportInterfaceScope      = Project | PerObject
enum SupportRemovalMethod       = PeelOff | WaterSoluble | SolventSoluble
enum SupportCandidateSource     = InProject | PrinterUnsynced

SupportInterfaceCandidate {
  slot: Counter,                  // 1-based toolhead (tool_id + 1)
  filamentId: OptionalId,         // present when InProject
  source: SupportCandidateSource,
  adoptable: Flag,                // false when PrinterUnsynced lacks an attested catalog preset
  matchedPresetId: OptionalText,  // catalog preset ID resolved by Rust catalog matcher
  materialFamily: EditText,       // e.g. "BreakawayForPla", "PETG", "PVA"
  displayName: EditText,          // safe_label-sanitized name
  removalMethod: SupportRemovalMethod,
  priority: Counter,              // 1 = dedicated support, 2 = mutual pair
  blockedReasonCode: OptionalText
}

SupportInterfacePolymerGroup {
  polymerFamily: EditText,
  activeSlot: OptionalCounter,    // 1-based active support_interface_filament
  objectIds: IdList,              // max 2048
  candidates: SupportInterfaceCandidateList // max 64
}

SupportInterfaceSkippedObject {
  objectId: Id,
  reasonCode: EditText,
  polymers: LabelList             // max 16
}

SupportInterfaceDiagnostic {
  code: EditText,
  severity: EditText,             // "warning" | "conflict" | "blocker"
  targetSlot: OptionalCounter,    // 1-based
  objectIds: IdList               // max 2048
}

SupportInterfacePlanReport {
  status: SupportInterfaceStatus,
  customized: Flag,
  scope: OptionalSupportInterfaceScope,
  hardwareClass: MachineSupportCapability,
  groups: SupportInterfacePolymerGroupList, // max 16 (single-polymer plate = 1 group)
  skippedObjects: SupportInterfaceSkippedObjectList, // max 2048
  eligibleUncoveredCount: Counter,
  warnings: SupportInterfaceDiagnosticList, // max 64
  conflicts: SupportInterfaceDiagnosticList, // max 64
  impactCodes: LabelList,         // max 32
  wipeTowerClearanceMm: OptionalFinite // absent on Evaluate, computed on PlanApply
}

// Tagged single bridge RPC (schema.roots)
union SupportInterfaceRequest =
  | Evaluate  { plateId: OptionalId, externalSlots: MoonrakerFilamentSlots }
  | PlanApply { plateId: OptionalId, externalSlots: MoonrakerFilamentSlots,
                candidateSlot: OptionalCounter, // 1-based override
                polymerFamily: OptionalText,    // mixed-plate group selector
                targetObjectId: OptionalId }    // Printability per-object target
  | PlanClear { plateId: OptionalId, keepStandardSupports: Flag }

union SupportInterfaceReply =
  | Evaluated { report: SupportInterfacePlanReport }
  | Planned   { report: SupportInterfacePlanReport,
                commands: SupportInterfaceBatchCommands, // existing Command list, max 2048
                undoLabel: Label,
                requiresPrinterConfirm: Flag,
                confirmSlot: OptionalCounter,            // 1-based
                confirmPresetName: OptionalText }
  | Refused   { report: SupportInterfacePlanReport, reasonCode: EditText }
```

*   **`ActionRegistry` without `CanonicalUiFacts` bloat:** Add **zero** new fields to `CanonicalUiFacts` (`capabilities.rs:39–50`). Register two actions in `web/src/actions/groups/slice.ts`, `ActionContext.ts`, `ActionRegistry.ts`, `CapabilityEvidence.ts` (OrcaXR's parity evidence registry, under `ACTION_IDS_BY_PARITY_TASK['P6.2']` — Support & Printability parity), `ProjectWorkspace.INSPECTOR_ACTIONS`, and Android `AppActions.PANELS`:
    *   `support_interface_apply` (`icon: 'support_paint'`, `disclosure: 'inspector'`, `isEnabled: (s) => s.modelCount > 0`, optional `{ candidateSlot?: number; polymerFamily?: string; targetObjectId?: string }` on `ActionInvocation`; returns a domain refusal on `UnsupportedHardware` or all-non-printable plates while UI surfaces `report.status`).
    *   `support_interface_clear` (`icon: 'layers_edit'`, `disclosure: 'inspector'`, `isEnabled: () => true`, optional `{ keepStandardSupports?: boolean }` defaulting `true`; always enabled for `Conflict` recovery and safely no-ops when supports are already off).

### 2. Hardware Classifier and BBS 3MF Export Boundary Fixes

Phase 1 uses a two-way hardware classifier:

1.  **`MultiHeadToolchanger`:** `nozzle_diameter.len() >= 2 && single_extruder_multi_material == "0"` (Snapmaker U1). Eligible for Phase 1 one-click authoring; independent nozzles skip single-nozzle temperature-delta limits.
2.  **`UnsupportedHardware`:** All other machines—including Elegoo Centauri Carbon (`single_extruder_multi_material = "1"`, 1 nozzle) and imported SEMM `.3mf` files. Marks authoring `Unavailable` when inactive, or elevates to `Conflict` (`UnsupportedHardwareConflict`) if active `0 mm` interface settings exist, keeping `support_interface_clear` enabled.

**Four BBS 3MF Export Boundary Fixes (`web/src/project/serialization/bbsCore.ts`, `core/crates/orcaxr-archive/src/bbs/model/mod.rs`, and `core/crates/orcaxr-archive/src/bbs/model/settings/mod.rs`):**

1.  **Unified sparse-to-dense `tool_id + 1` slot projection:** On `MultiHeadToolchanger`, map every physical filament `f` to 1-based BBS slot `f.tool_id + 1` across `0..=max_tool_id` in **all** BBS outputs—`filamentSlots` / `Authoring::slots`, `materialRows` / `Authoring::materials` (`<basematerials>`), `model_settings.config` `extruder`, `paint_color`, `layerRanges`, `layerEvents`, `wipe_tower_filament`, `mixed_filament_definitions` (enabled `MixedFilament`s start at `max_tool_id + 2`), and `project_settings.config` `filament_*` vectors. Populate unused intermediate bays by cloning safe non-zero thermal, diameter, and density scalars from the first enabled physical filament (marked inert on OrcaXR envelope metadata so canonical reopen does not materialize phantom slots; foreign reopen preserves valid `libslic3r` geometry).
2.  **Per-filament `filament.config` precedence:** Update `applyFilamentVectors` (`bbsCore.ts`) and `filament_vectors` (`settings/mod.rs`) so explicit per-filament `filament.config[key]` entries always override `state.config[key]` at that filament's index even when `state.config[key]` is already a full-length array, preserving `validation/graph.rs`'s `state.config == merge(settings_base_config, settings_overrides)` invariant.
3.  **Machine-length and 1-nozzle `nozzle_diameter` preservation:** On `MultiHeadToolchanger`, export `nozzle_diameter` with length `max(base_nozzle_len, max_tool_id + 1)` so saving and reopening a 1-filament Snapmaker U1 project never downgrades `nozzle_diameter` to length 1. When `single_extruder_multi_material == "1"`, export `nozzle_diameter` as a 1-element vector (`[firstNozzle]`) instead of expanding to `physical.len()`.
4.  **Explicit `enable_prime_tower = false` and multi-plate `wipe_tower_filament` advisory:** When no plate in the exported/projected state has `plate.wipeTower.enabled == true`, explicitly emit `enable_prime_tower = "0"` in `project_settings.config` (preventing inherited `enable_prime_tower = "1"` from leaking onto non-interface plates). When a multi-plate `.3mf` export has distinct `wipeTower.filamentId` values across enabled plates, emit a non-blocking advisory noting that per-plate slicing isolates each tower while multi-plate `.3mf` carries one project-wide `wipe_tower_filament`.

### 3. Material Taxonomy, Verified Thermal Rules, Single-Authority Catalog Matching, and Polymer Discovery

*   **Moonraker slot parsing (`web/src/printer/MoonrakerFilamentSlots.ts`, `core/crates/orcaxr-printer/src/tools.rs`, `web/src/printer/PrintToolMappingExchange.ts`, `web/src/printer/PrintToolMapping.ts`):**
    *   Map empty or whitespace-only `filament_type` strings to `"UNKNOWN"` (preserving unrecognized non-empty strings such as `"PC"`, `"PCTG"`, and `"Breakaway Support"` in uppercase without family remapping).
    *   Populate `materialRaw` alongside the normalized family so raw qualifiers (`Breakaway`, `PLA-S`, `Support`, `Matte`) are preserved.
    *   Add `"BVOH"` and `"HIPS"` to the recognized family prefix table, and extend Send-time `validateToolMapping` to flag `"UNKNOWN"` slots and Breakaway/support-tag mismatches (`materialRaw` / `filament_is_support`) between sliced G-code headers and live Moonraker spools.
*   **Ordered support-material classification tree (evaluated top-to-bottom per slot):**
    1.  `BVOH` (`family == BVOH`): Priority 1, `WaterSoluble`, compatible with `{PLA, PETG}`.
    2.  `PVA` (`family == PVA`): Priority 1, `WaterSoluble`, compatible with `{PLA}`. *(Note: `Generic PVA`, `Generic BVOH`, and `Snapmaker PVA @J1` set `filament_soluble = "1"`, whereas Snapmaker's `fdm_filament_pva.json` inherits `filament_soluble = "0"`, so family matching precedes flag checks.)*
    3.  `HIPS` (`family == HIPS`): Priority 1, `SolventSoluble`, compatible with `{ABS, ASA}`.
    4.  `BreakawayForPla` (`(filament_is_support == "1" && family == PLA)` OR word-boundary `"BREAKAWAY"` / `"SUPPORT FOR PLA"` / `"PLA-S"` in `presetId`, `name`, `materialRaw`, or `subType`): Priority 1, `PeelOff`, compatible **only** with `{PLA}` (never `PETG`, `ABS`, or `ASA`).
    5.  `GenericSoluble` (`filament_soluble == "1"` without `PVA`/`BVOH` family): Priority 1, `WaterSoluble`, compatible with `{PLA}`.
    6.  `DedicatedSupportUnknownTarget` (`filament_is_support == "1"` and `filament_soluble == "0"` with non-PLA `filament_type`, e.g., imported `"Support for PLA/PETG"`): parse explicit target polymers from name/notes if unambiguous, otherwise fail closed with a non-blocking advisory rather than silently dropping.
    7.  Mutual non-bonding pairs (`PLA ↔ PETG`): Priority 2, `PeelOff`. Hard-block `(Petg, Matte)` (word-boundary `MATTE` in `subType`, `presetId`, `materialRaw`, or `name` when `family == PETG`). Emit non-blocking `VariantAdvisory` warnings for other variants excluded by the Bambu Lab Wiki (`PLA Matte`, `PLA Silk`, `PLA-CF`, `PETG Translucent`, `PETG-CF`) without blocking selection.
    *   Tie-break deterministically: Priority 1 > Priority 2 > `InProject` > adoptable `PrinterUnsynced` > lowest 0-based `tool_id`.
*   **Single-authority support-aware catalog preset matching (`orcaxr-project::settings::catalog`):**
    *   Implement canonical `match_filament_preset` and `filament_preset_agrees_with_slot` once in Rust `catalog.rs` (sharing the support-tag classifier with `supports::interface`). Carry `is_support` and `is_soluble` on preset candidates and apply support-grade alias equivalence (`Breakaway` / `PLA-S` / `Support for PLA` / `Support`) in both functions so `Snapmaker Breakaway Support For PLA @U1` never downgrades to plain `PLA` and never re-matches on sync.
    *   Pass `Option<&ProfileCatalog>` into `evaluate_support_interface` so `PrinterUnsynced` slots compute `adoptable` and `matchedPresetId` **pre-click** (resolving against bundled catalog profiles matching `printer_model`/`nozzle_diameter`, including on `authored == true` `.3mf` projects when an exact compatible catalog preset exists, or marking `adoptable = false` with an upfront reason so un-adoptable spools never outrank adoptable candidates).
    *   Kotlin `SlicingProfiles.kt` calls this Rust matcher via JNI (retiring duplicate matching logic in `FilamentPresetMatch.kt`), and `web/src/slicer/filamentPresetMatch.ts` stays aligned via shared golden vector tests for `?project-core=typescript`.
*   **Verified thermal and nozzle compatibility rules:**
    *   **Pinned `libslic3r` temperature tiers (`Print::check_multi_filaments_compatibility`):** `LowTemp` = `{PLA, PVA, BVOH, BreakawayForPla, GenericSoluble}`; `HighLowCompatible` = `{PETG, HIPS}`; `HighTemp` = `{ABS, ASA, PC, PA}`. Hard-reject any pair combining `LowTemp` and `HighTemp`.
    *   **Bed-temperature resolution and range check:** Resolve the active `curr_bed_type` key (`textured_plate_temp`, `hot_plate_temp`, `eng_plate_temp`, `cool_plate_temp`, `supertack_plate_temp`), treating numeric values `<= 0` as unset (handling Snapmaker U1's `textured_plate_temp = "0"` sentinel on `Snapmaker PLA @U1` and `Snapmaker PETG @U1`). Fall back in order: `hot_plate_temp` → `bed_temperature` → family defaults (`PLA: 60`, `PETG: 75`, `ABS/ASA/HIPS: 100`, `PVA/BVOH: 60`). Accept a pair when `[m_bed - 10, m_bed + 10]` and `[i_bed - 10, i_bed + 10]` overlap or are separated by at most `15 °C` (equivalently, `|m_bed - i_bed| <= 35 °C`, passing stock Snapmaker U1 `PLA` `55–65 °C` + `PETG` `75–80 °C`).
    *   **Bidirectional bed/chamber venting advisory (non-blocking):** Because `libslic3r` heats the bed to `max(model_bed_temp, interface_bed_temp)` across used extruders, emit a venting/drying advisory whenever `max(model_bed_temp, interface_bed_temp) > min(model_vitrification, interface_vitrification)` — catching both Scenario A (PETG model + PLA interface) and Scenario B (PLA model on an `75–80 °C` PETG bed).
    *   **Nozzle warnings (non-blocking):** Warn when either the active model head or interface head has `nozzle_diameter <= 0.25 mm` or `abs(model_nozzle - interface_nozzle) > 1e-4 mm`.
*   **Full per-object polymer aggregation:** Reuse `core/crates/orcaxr-project/src/filaments/usage.rs` (mirrored in `web/src/project/filaments/colorUsage.ts`) statelessly over `&ProjectState` across `object.filament_id`, all `Model` and `ParameterModifier` volumes, `annotations.color`, `annotations.refinement.color`, `layer_ranges`, plate `ColorChange`/`ToolChange` events, and `MixedFilament` component expansion. Same-polymer mixes collapse to one family; multi-polymer single meshes qualify only when a shared compatible support filament (`BVOH` for PLA+PETG) is available.

### 4. Evaluation vs. Planning Split, Scope Selection, Managed Bundle, and Cohesive Wipe Tower

*   **Stateless metadata evaluation vs. click-time planning:**
    *   `evaluate_support_interface(state, catalog, plate_id, external_slots)` runs statelessly on snapshot updates over metadata and sparse painted-filament assignments (`wipe_tower_clearance_mm: None`, target `< 1 ms` on a reference 10-object painted plate with zero mesh vertex decoding).
    *   `plan_apply_support_interface(state, assets, catalog, plate_id, external_slots, candidate_slot, polymer_family, target_object_id)` runs **on click** with `&AssetRepository`, invoking `placement::wipe_tower` to compute `wipe_tower_clearance_mm` and validate placement before committing.
*   **Scope selection (Project vs. Object):**
    *   Project-only `MANAGED_PROJECT_KEYS` (`independent_support_layer_height = "0"`) always writes to `SettingScope::Project`. (`enable_prime_tower` is NOT written to Project overrides; `plate.wipeTower.enabled` is the sole prime-tower authority, eliminating multi-plate leaks.)
    *   `MANAGED_INTERFACE_KEYS` writes to `SettingScope::Project` only when every printable object across **all non-empty plates** shares one polymer family (and no `targetObjectId` / `polymerFamily` override restricts scope), clearing shadowed lower-scope interface keys on those objects.
    *   When the active plate mixes incompatible polymers or another non-empty plate uses a different polymer family, `MANAGED_INTERFACE_KEYS` writes to `SettingScope::Object` on each eligible printable object of the active plate. On a Project-scoped plate where a second polymer is added later, **Fix now** atomically demotes Project-scope `MANAGED_INTERFACE_KEYS` into per-object overrides across affected plates in one batch.
*   **Managed settings bundle (interface-only):**
    *   `MANAGED_PROJECT_KEYS`: `"independent_support_layer_height": "0"`.
    *   `MANAGED_INTERFACE_KEYS` (Project or Object scope): `"enable_support": "1"` (preserving existing `support_type`/`support_style`, with a non-blocking `ManualSupportNoEnforcersAdvisory` if `normal(manual)`/`tree(manual)` has zero enforcers), `"support_filament": "0"`, `"support_interface_filament": "<1-based tool_id + 1>"`, `"support_top_z_distance": "0"`, `"support_bottom_z_distance": "0"`, `"support_interface_spacing": "0"`, `"support_bottom_interface_spacing": "0"`, `"support_interface_top_layers": "2"`, `"support_interface_bottom_layers": "2"`, `"support_interface_pattern": "rectilinear_interlaced"`.
*   **Cohesive wipe tower and blocking engine preconditions:**
    *   Set `plate.wipeTower.filamentId` to the cohesive model filament ID (never unset / exported `"0"`). On mixed-polymer plates (CUJ 2), select the model filament with the largest total object bounding-box volume (lowest `tool_id` tie-break) and emit an explicit mixed-plate cohesion advisory.
    *   Preserve an already-enabled user-positioned `plate.wipeTower` (updating `filamentId` only if unset); otherwise call `placement::wipe_tower` (extended in Rust and TypeScript to expand the footprint by `wipe_tower_cone_angle`, reject corners intersecting `bed_exclude_area`, and return `clearance_mm`, refusing `clearance_mm < 0`).
    *   **Engine preconditions (checked pre-commit AND promoted to `Conflict` on post-apply drift):** Resolve `spiral_mode` and `print_sequence` at effective **Plate scope** (`generated.rs:570–572`); block/conflict if `use_relative_e_distances == "0"`, `print_sequence == "by object"` (space, verified against pinned v2.3.5 `Snapmaker U1 (0.4 nozzle).json:38`) on a multi-object plate, `spiral_mode == "1"`, objects have mismatched `layer_height` / `raft_layers`, or **any** printable object has a non-empty `layer_height_profile` or `layer_ranges` overriding `layer_height`.
    *   **Raft and Wave Overhangs conflicts:** `raft_layers > 0` (Project or Object scope, `RaftWeldConflict`) and `wave_overhangs == "1"` (`WaveOverhangsConflict`) act as pre-commit blockers when applying from `Off` and elevate to `Conflict` whenever active zero-gap interface settings exist. Their one-click resolutions (`Disable raft`, `Disable wave overhangs`) call OrcaXR's existing single-key `setPrintSetting` (`raft_layers = "0"` / `wave_overhangs = "0"`), requiring zero new actions.

### 5. Composable Atomic Transactions (`CommandBus::execute_batch`) and Stateless Clear

*   **Root fix in `CommandBus::execute_batch` (`history.rs` and `web/src/project/history/command.ts` / `commandBus.ts`):**
    *   Capture `batch_entry_snapshot` on `CommandContext` at the start of `execute_batch` / `CompositeProjectCommand`, and have `SetProjectSettingsOverrides` and `SetScopedOverrides` validate their initial `SettingsGuard` against `batch_entry_snapshot.unwrap_or(current_snapshot)` (preserving exact redo divergence checks).
    *   This eliminates any need for bespoke support-interface command executors: Rust's `plan_apply` and `plan_clear` emit plain lists of existing wire commands (`SyncPhysicalFilaments` [optional], `SetProjectSettingsOverrides`, `SetScopedOverrides`, `SetPlateWipeTower`), executed atomically via `SessionOperation::Transaction` (or `executeStaged` when `commands.len() > 64`), guaranteeing identical `semanticHash` across Rust and TypeScript.
*   **Single-step click-time adoption and Undo (when `candidate.source == PrinterUnsynced`):**
    1.  Clicking an unsynced candidate runs one bounded, coalesced Moonraker verification fetch (`2500 ms` timeout, `AbortSignal`, printer-session-generation checked).
    2.  `plan_apply_support_interface` preflights wipe-tower clearance and engine preconditions **first** (treating the candidate's `tool_id` as a virtual slot), resolves the attested catalog preset via `catalog::match_filament_preset`, and prepends a single `SyncPhysicalFilaments` command (carrying `presetId`, `presetHash`, `nozzleDiameterMm`, and `config` on `PrinterSlot`) to the **same** atomic batch.
    3.  Because adoption, settings overrides, and wipe-tower placement commit in one `Transaction` / `executeStaged` batch under one `SettingsGuard`, a failed precondition leaves zero partial mutation, and pressing **Undo** once reverts all three cleanly (with `SlicingProfiles.follow(slots)` and Web snapshot listeners re-syncing host pickers).
*   **Stateless Clear (`plan_clear_support_interface(state, plate_id, keep_standard_supports)`):**
    1.  When no active support-interface overrides or imported base-config interface keys exist, returns an empty no-op batch (never turning `enable_support` ON on an already-off project).
    2.  When active at Project scope, clears Project-scope managed keys across the project (surfacing a clear note in multi-plate UI); when active at Object scope, clears managed object overrides on the active plate.
    3.  **Complete imported-`.3mf` base-config reset guard:** Whenever inherited `settings_base_config` sets any zero-gap/interface key, emits explicit safe reset overrides: `support_interface_filament = "0"`, `support_top_z_distance` and `support_bottom_z_distance` = `max(0.2, effective_layer_height)` (formatted to 2 decimals), `support_interface_spacing = "0.5"`, `support_bottom_interface_spacing = "0.5"`, `independent_support_layer_height = "1"`, and `enable_prime_tower = "0"` when disabling the plate's tower.
    4.  Sets `enable_support = "1"` when `keep_standard_supports == true` and supports were enabled, or `enable_support = "0"` when `keep_standard_supports == false`.
    5.  Disables `plate.wipeTower` on affected plates only when the plate drops to `<= 1` non-support filament (retaining previously adopted spools; canonical **Undo** reverts both).

### 6. Six-State Derived Health, Preflight Parity, and Fixed-Bay Filament Lifecycle

*   **3-mode control and six-state derived status (strict precedence `Conflict > Partial > Active > Off / Unavailable / EmptyPlate`):**
    *   In Quick Supports, a 3-mode selector (**Off** / **Standard** / **Easy-Release Interface**) replaces the binary `Enable support` switch (`ProcessSettings.withoutOverrides` / `Reset overrides` remains separate, using the same `execute_batch` mechanism to clear project + managed object overrides without forcing `enable_support = "1"`).

| Condition / State | Exact Predicate | UI / Action Behavior |
| :--- | :--- | :--- |
| `EmptyPlate` | Zero printable (`printable == true`) instances on active plate | Neutral prompt; `support_interface_apply` returns domain refusal |
| `Unavailable` | `UnsupportedHardware` (with no active zero-gap interface) OR `MultiHeadToolchanger` with zero compatible candidates | Disabled selector option with plain-language reason |
| `Off` | Supports disabled, or standard same-material supports active with `support_interface_filament == "0"` and non-zero Z-gap | Standard/Off active; selecting Easy-Release triggers `support_interface_apply` |
| `Active` | All eligible printable objects on active plate covered with valid `support_interface_filament > 0`, `support_top_z_distance == 0` (and `support_bottom_z_distance == 0`), `support_interface_top_layers >= 1`, and zero conflicts. `customized = true` if layers in `{1, 3}` or `>= 4` (with thin/thick advisory) or non-weld-critical keys (`support_interface_pattern`) differ from defaults. | Shows active spool chip(s) and advisories |
| `Partial` | Subset of active-plate objects covered and zero conflicts | Shows coverage summary; shows `Apply to remaining parts` only when `eligibleUncoveredCount > 0` |
| `Conflict` | Any active zero-gap interface (`top_z == 0` or `bottom_z == 0` with `enable_support == "1"`) combined with: `SamePolymerZeroGap` (same polymer or incompatible material/temperature tier, including cross-plate Project-scope mismatch), `ZeroInterfaceLayersWeld` (`support_interface_top_layers == 0` with `top_z == 0`, or `bottom_layers == 0` with `bottom_z == 0`), `BondingVariantHazard` (`PETG Matte` on PLA), `DanglingSupportSlot` (slot absent or disabled), `UnsupportedHardwareConflict`, `PrimeTowerPreconditionConflict` (`use_relative_e_distances == "0"`, `print_sequence == "by object"`, `spiral_mode == "1"`, mismatched/variable layer height), `RaftWeldConflict` (`raft_layers > 0`), or `WaveOverhangsConflict` (`wave_overhangs == "1"`) | Immediate inline banner + Printability Audit `ready_to_slice = false` + pre-slice escalation with one-click `Fix now`, `Disable raft`, `Disable wave overhangs`, or `Switch to Standard` (`support_interface_clear`) |

*   **Pure offline Slice preflight (`preflight.rs` and `preflight.ts`) and Send-time swap check (`validateToolMapping`):**
    *   Extend `collect_used_filaments(state, plate)` in both Rust and TypeScript (locked by `slice-preflight-vectors.json`) to evaluate effective `enable_support` **per printable object**, resolve 1-based `support_filament` and `support_interface_filament` (`> 0`) strictly via `tool_id == s - 1` on `MultiHeadToolchanger` (never positional fallback), and emit a blocking preflight error (`DanglingSupportFilamentSlot` / `FilamentToolOutOfRange`) whenever an active support slot has no enabled physical filament.
    *   Keep Slice preflight 100% pure and network-free; catch physical spool swaps at **Send** time via `validateToolMapping` (`orcaxr-printer/src/tools.rs` and `PrintToolMapping.ts`).
*   **Filament removal and fixed-bay lifecycle (`filaments/usage.rs`, `colorUsage.ts`, `commands/filaments.rs`, `web/src/project/filaments/commands.ts`, `slicing/choices.rs`):**
    *   Preserve `RemovePhysicalFilament`'s single compaction contract: report active `support_filament` / `support_interface_filament` references as in-use; when `replacementFilamentId` is physical, remap 1-based references to `replacement.tool_id + 1`; when `clearSupportReferences == true` (or `replacementFilamentId` is a `MixedFilament`), write `"0"` (keeping existing Z-distance so `SamePolymerZeroGap` prompts repair); decrement surviving indices strictly `> removed_index` by `1`.
    *   Use OrcaXR's existing `SetFilamentEnabled(enabled = false)` command whenever disabling a fixed toolhead bay on `MultiHeadToolchanger` without shifting higher physical `tool_id`s.
    *   Fix `layer_event_filament_id` (`filaments/usage.rs:286`) to disable positional `.get(slot - 1)` fallback on sparse toolchangers, and fix `project_slots` (`slicing/choices.rs:467`) so `SlicingProfiles.follow` preserves sparse `tool_id`s instead of re-compacting them.

### 7. Cross-Surface Wiring, Printability Unification, and Observability

*   **Printability Audit unification (`core/crates/orcaxr-project/src/printability.rs`):** Remove the duplicated inline support-interface planner in `printability.rs` (sharing `effective_extruder_count` and `object_has_support_interface_configured`), accept optional `externalSlots` on `PrintabilityAuditRequest`, delegate `ConfigureSupportInterface` to `supports::interface` (preserving overhang thresholds and the Wave Overhangs PLA suppression check), and surface any `supports::interface` `Conflict` in `audit_wire` so `ready_to_slice` is `false`. Clicking `ConfigureSupportInterface` dispatches `support_interface_apply` with the remediation's existing `targetObjectId` and 1-based `extruderSlot`.
*   **Shared UI copy and ergonomics:** Title the section **Easy-Release Support Interface** (3-mode selector options: **Off** / **Standard** / **Easy-Release Interface**) with subtitle *"Uses a second filament only where supports touch the model"*, removal tag (`Peel-off`, `Water-soluble`, `Solvent-soluble`), source badge (`In project` vs. `On printer · Head N (adds to project)`), immediate apply using the top-ranked adoptable candidate paired with an inline spool chip (or grouped per-polymer rows from `report.groups` on mixed plates), and upfront wipe-tower/thermal advisories.
*   **Web DOM and WebXR:**
    *   Expose the single tagged `supportInterface` RPC across `orcaxr-wasm`, `ProjectSessionWorker.ts`, `RustProjectSessionHost.ts`, and `ProjectCoreAuthority.ts` (`?project-core=typescript` reports planner unavailable).
    *   Mount `SupportInterfacePanel.ts` inside `#card-process` (`#support-interface-host` in `web/index.html`) via `OrcaWorkspace.ts` / `main.ts`, and render the same Quick Supports section inside the existing WebXR Settings panel (`XrSettingsPanel.ts` via `XrImmersiveShell.ts` — avoiding a 5th top-level XR panel). Author English copy in `web/public/l10n/en.json` and localized plain-language translations across all locale catalogs.
*   **Android 2D/Foldable and Android XR:**
    *   Forward read-only `MoonrakerFilamentSlot` snapshots from `DeviceModel` into `ProjectModel` via `MainActivity.kt` without mutating `ProjectState`; back `ProjectModel`'s Compose `supportInterfaceReport` state with the tagged `supportInterface` JNI call through `ProjectWorkspace.kt` and `ProjectActor.kt`.
    *   Mount the 3-mode selector, inline spool chip(s), advisories, and conflict repair banners in `ProcessSettingsCard.kt` and `SpatialInspector.kt` (meeting `XrSpatialTokens.MinTouchTarget`, replacing the old binary `Enable support` switch).
    *   Update `ProcessSettings.kt`, `PrepareScreen.kt`, and `PrepareModel.kt` so `ConfigureSupportInterface` dispatches `support_interface_apply` and surfaces wipe-tower placement errors instead of swallowing them.
*   **Android MCP and Voice (`PrintSettingsTools.kt`, `OrcaAiAssistant.kt`, `VoiceAssistantController.kt`, `VoiceAssistantViewModel.kt`, `AiAssistantDialog.kt`):**
    *   Include `easy_release_support` (`SupportInterfacePlanReport`) in `get_print_settings` and `audit_printability`.
    *   Extend existing mutating tool `update_print_settings` with optional `easy_release_support: "off" | "standard" | "interface"` and 1-based `support_interface_slot: integer` (matching `wave-overhangs-phase1-usability-safety-calibration.md` — avoiding 27th-tool eviction under `MAX_TOOLS_PER_QUERY = 10`). Add all-lowercase natural-speech triggers to `update_print_settings`'s `TOOL_KEYWORDS`.
    *   **Host-enforced confirmation handoff:** Collapse `AssistantResponse`'s nullable handoff fields into a sealed `VoiceHandoff` (`ColorRemap`, `ParametricConflict`, `SupportInterface`). When `easy_release_support == "interface"` requires adopting an unsynced Moonraker spool, `update_print_settings` returns a structured `confirmation_required` payload without mutating; `OrcaAiAssistant` converts it into `VoiceHandoff.SupportInterface` (with `safe_label`-sanitized Moonraker strings: length-bounded and control-character-stripped). The Android host (`MainActivity.kt` / `AiAssistantDialog.kt` via `VoiceAssistantController.kt` and `VoiceAssistantViewModel.kt`) displays the confirmation sheet and commits the planned batch only upon operator confirmation; external non-Voice MCP clients receive the structured refusal explaining that unsynced printer spools require host UI confirmation or prior `sync_printer_filaments`.
*   **Observability:** Emit sanitized structured events (`support_interface.plan`, `.apply`, `.clear`, `.drift_detected`, `.slot_adopt_failed`) carrying `plateId`, `sourceRevision`, `scope`, `selectedHead` (1-based head number), `adoptedFromPrinter`, `warningCodes`, `conflictCodes`, and `outcome` into Android `DiagnosticsLog.kt`, Web `DiagnosticsBundle.ts`, and MCP responses.

---

## Alternatives Considered

### Alternative A: Print Entire Support Structures (Base + Interface) in the Alternate Material

*   **Pros:** Simple two-material mental model without separating support base from interface layers.
*   **Cons:** Triggers a toolchange on nearly every layer, increasing print time and waste, and places the alternate plastic on the build plate (causing bed-adhesion conflicts such as PLA base on an `80 °C` PETG bed).
*   **Reason for Rejection:** Keeping `support_filament = 0` and switching only `support_interface_filament` achieves `0 mm` overhang release while avoiding layer-0 bed-adhesion conflicts and excess toolchanges.

### Alternative B: Include SEMM Flush-Matrix Authoring or Purge Heuristics in Phase 1

*   **Pros:** Automates `flush_volumes_matrix` and `flush_into_*` on imported AMS/MMU `.3mf` projects immediately.
*   **Cons:** OrcaXR targets zero SEMM printers today, so purge thresholds cannot be physically verified; implementing SEMM safely requires `PrintConfig.cpp` overlays, `N×N` / `2N` matrix compaction, dynamic `flush_multiplier` scaling, and object-scoped `flush_into_*` sweeps.
*   **Reason for Rejection:** Failing closed on all non-toolchanger hardware (`UnsupportedHardware` / `UnsupportedHardwareConflict`) while keeping `support_interface_clear` enabled and fixing the 1-nozzle `nozzle_diameter` export bug avoids shipping unverified SEMM heuristics.

### Alternative C: Embed Bespoke Compound Commands (`ApplySupportInterfacePlan` / `ClearSupportInterfacePlan`) or Separate Two-Step Host Adoption

*   **Pros:** Leaves `CommandBus::execute_batch` untouched.
*   **Cons:** Two-step adoption (`adoptPrinterFilaments` followed by `ApplySupportInterfacePlan`) breaks single-step Undo, leaves half-mutated rosters on precondition failure, truncates sparse `[T0, T2]` heads in dense `live_configuration`, and silently no-ops on `authored == true` `.3mf` files. Conversely, embedding filament insertion inside a custom compound command duplicates filament, settings, and wipe-tower rollback across Rust and TypeScript.
*   **Reason for Rejection:** Fixing `CommandBus::execute_batch` (`batch_entry_snapshot`) and prepending catalog-attested `SyncPhysicalFilaments` to existing `SetProjectSettingsOverrides` / `SetScopedOverrides` / `SetPlateWipeTower` commands inside one `Transaction` / `executeStaged` batch eliminates all five defects with zero new command executors.

### Alternative D: Persist a Per-Key / Per-Object Restore Journal in `extension_data["orcaxr:supportInterfaceRestore"]`

*   **Pros:** Remembers a prior custom Z-distance (e.g., `0.16 mm`) across save/reopen and a later switch to `Standard`.
*   **Cons:** Introduces `4096`-byte overflow on mixed-polymer plates, multi-plate clobbering, untrusted-`.3mf` key-injection surface, stale overrides restored after profile switches, and ID pruning across Rust and TypeScript.
*   **Reason for Rejection:** Canonical Undo already restores prior settings losslessly with zero byte cap; later switches to `Standard` or `Off` are safer with stateless Clear plus complete imported-`.3mf` base-config reset guards.

### Alternative E: Always Write Per-Object Overrides on Every Plate

*   **Pros:** Prevents adding a second polymer to a single-polymer plate from inheriting a mismatched Project-scope interface filament.
*   **Cons:** Clutters every object on single-polymer projects with per-object overrides and prevents newly added same-polymer parts from inheriting the setting.
*   **Reason for Rejection:** Writing `MANAGED_INTERFACE_KEYS` at Project scope when all non-empty plates share one polymer family, falling back to Object scope on mixed-polymer projects, and catching later polymer additions via live `Conflict` + one-click Project-to-Object demotion preserves clean defaults without weld risk.

### Alternative F: Overload `RemovePhysicalFilament` with Fixed-Bay Tombstone Behavior

*   **Pros:** Uses one command for both slot deletion and fixed-bay clearing.
*   **Cons:** Contradicts `RemovePhysicalFilament`'s documented compaction contract (`docs/engineering/xr-and-ui.md:244`), trips `validation/graph.rs` (`tool-out-of-range`) when `tool_count` shrinks, desynchronizes `trim_config_slot`, and duplicates existing `SetFilamentEnabled`.
*   **Reason for Rejection:** Keeping `RemovePhysicalFilament`'s single compaction contract (with support-slot reference handling) and using existing `SetFilamentEnabled(false)` for fixed-bay tombstones preserves graph invariants cleanly.

### Alternative G: Add Feature Flags (`hasMultiMaterialHardware`) to `CanonicalUiFacts` or Add a 27th MCP Tool

*   **Pros:** Encodes hardware gating directly in `ActionRegistry` rules and separates MCP support-interface calls from `update_print_settings`.
*   **Cons:** Pollutes the 8-field `CanonicalUiFacts` / `WorkspaceFacts` wire contract across 8 files for one action (which still cannot reflect spool availability), and forces a 27th MCP tool to compete for `OrcaAiAssistant.kt`'s `MAX_TOOLS_PER_QUERY = 10` budget.
*   **Reason for Rejection:** Gating `support_interface_apply` on existing `s.modelCount > 0` (with `SupportInterfacePlanReport` driving UI availability) and folding Easy-Release parameters into `update_print_settings` eliminate both sources of cross-platform bloat.

### Alternative H: Separate `contracts/support-interface.json` + Build-Time Codegen Script

*   **Pros:** Mirrors `contracts/wave-overhangs.json`.
*   **Cons:** Support-interface policy tables are consumed solely by `orcaxr-project`, so adding a schema, generator, generated file, and CI check adds four maintenance artifacts with zero cross-language reuse.
*   **Reason for Rejection:** Storing static tables in `supports/interface.rs` and unit-testing every key/enum against `engine-options.schema.json` achieves identical verification without extra codegen.

### Alternative I: Keep `printability.rs` Support-Interface Logic Separate or Add a 5th Built-In WebXR Panel

*   **Pros:** Leaves `printability.rs` and `XrSettingsPanel.ts` untouched.
*   **Cons:** Retains two diverging planners and crowds the WebXR top-level inspector strip for a single 3-mode control (contrary to Web DOM `#card-process` and Android XR `SpatialInspector` Tab 2).
*   **Reason for Rejection:** Delegating `printability.rs` to `supports::interface` and mounting Quick Supports inside existing `XrSettingsPanel.ts` enforce one planner authority and consistent cross-surface ergonomics.

---

## Risks & Mitigations

| Risk | Impact | Mitigation |
| :--- | :--- | :--- |
| Support-tagged Moonraker spool downgraded to plain PLA during preset match | `0 mm` supports weld to the model | Single Rust support-aware matcher (`catalog.rs`) restricts support-tagged slots to `filament_is_support == "1"` / `filament_soluble == "1"` leaves, applies Breakaway alias equivalence in `filament_preset_agrees_with_slot`, and fails closed when unmatched (unit-tested and vector-locked). |
| Physical spool swap on printer between setup and printing | Wrong plastic printed at `0 mm` Z-gap or wrong nozzle temperature | Extend Send-time `validateToolMapping` (`orcaxr-printer/src/tools.rs` and `PrintToolMapping.ts`) to flag `"UNKNOWN"` slots and Breakaway/material mismatches against live Moonraker spools before G-code transfer, keeping local Slice preflight pure and offline. |
| Async Moonraker TOCTOU race on click | Adopting a stale spool or mutating after project/printer changed | Bind click-time verification fetch (`2500 ms` timeout) to `AbortSignal` + printer-session generation, and guard final batch commit with `SettingsGuard { sourceRevision, sourceHash }`. |
| Voice/MCP prompt injection or unauthorized printer-spool adoption | Unintended printer spool mutation or prompt hijacking | Sanitize all Moonraker strings with `safe_label` (length-bounded, control-char stripped) and enforce operator confirmation strictly in the Android host via `VoiceHandoff.SupportInterface` (never an LLM boolean). |
| Large multi-plate / high-object-count scalability limits | Exceeding wire command-batch caps (`64` small-wire commands) or `project-intents.json` payload ceilings | Enforce explicit `maxItems` bounds (`groups <= 16`, `candidates <= 64`, `objectIds <= 2048`, `commands <= 2048`), cap sparse-to-dense BBS export at `max_tool_id < 64`, automatically route batches `> 64` commands through `executeStaged`, and keep `evaluate_support_interface` stateless (`< 1 ms` on a reference 10-object painted plate). |
| Stock Snapmaker U1 thermal/variant edge cases & mixed-plate single `wipe_tower_filament` | Bed heat creep on PLA (`75–80 °C` PETG bed), variant adhesion issues, or mixed-plate tower adhesion compromise | Hard-block `PETG Matte`; emit bidirectional bed/vitrification venting, variant, drying, and `<= 0.25 mm` / mixed-nozzle advisories; bind mixed-plate wipe tower to largest-volume model filament with upfront notice; gate future speed/line-width overrides behind supervised Snapmaker U1 prints. |

---

## Non-Functional Requirements

*   **Hardware & Thermal Safety:** Never adopt a Moonraker spool without an attested catalog filament preset containing verified temperatures, cooling, and nozzle metadata (fail closed if unmatched). Never auto-select `"UNKNOWN"` Moonraker spools. Always enforce cohesive `wipe_tower_filament`, unified `tool_id + 1` BBS 3MF export projection, machine-length `nozzle_diameter` preservation, and pre-slice `0 mm` weld checks.
*   **Performance & Scalability:** Target `< 1 ms` per snapshot evaluation for stateless `evaluate_support_interface` on a reference 10-object plate with painted facets (zero mesh vertex decoding). Defer mesh-bound `placement::wipe_tower` computation to click-time `PlanApply`. Enforce `maxItems` wire bounds (`<= 2048` objects/commands, `max_tool_id < 64`), route batches `> 64` commands via `executeStaged`, and bound click-time Moonraker verification fetches to `2500 ms` with no background HTTP polling loop.
*   **Localization, Accessibility, & RTL:** Keep `orcaxr-project` text-free (emit machine status/warning/conflict codes and typed parameters). Author English source strings in `web/public/l10n/en.json` and Android `values/strings.xml`, with localized plain-language translations across `web/public/l10n/*.json` and `contracts/android-strings.json`. Meet keyboard navigation, TalkBack `contentDescription`, `XrSpatialTokens.MinTouchTarget`, and RTL (`direction:check`) requirements.
*   **Security & Privacy:** Log only sanitized 1-based `selectedHead`, material families, revision counters, warning/conflict codes, and outcomes in `DiagnosticsLog` / `DiagnosticsBundle` / MCP responses—never credentials, raw URLs, or unbounded filenames. Enforce Voice confirmation in the Android host (`VoiceHandoff.SupportInterface`) within `OrcaAiAssistant.kt`'s `MAX_TOOLS_PER_QUERY = 10` ceiling.
*   **Backward Compatibility & Rollback:** Zero `.3mf` schema version changes; standard `libslic3r` keys remain sole slicing truth so third-party slicers round-trip projects without schema errors or dropped settings. Both Rust (`orcaxr-project`) and the TypeScript fallback bus (`LocalProjectSessionTransport`) execute the batched standard commands with identical `semanticHash` outputs across apply, undo, and redo.

---

## Additional Resources

*   [Bambu Lab Wiki: Printing guide for using PLA Basic and PETG HF/PETG Basic for support](https://wiki.bambulab.com/en/filament-acc/filament/h2d-pla-and-petg-mutual-support)
*   Pinned Snapmaker OrcaSlicer v2.3.5 (`761718a5eaf6f52b818af236653f3807d091a613`): `src/slic3r/GUI/Tab.cpp`, `src/libslic3r/PrintConfig.cpp`, `src/libslic3r/Print.cpp`, `src/libslic3r/GCode.cpp`, `src/libslic3r/Slicing.cpp`, `src/libslic3r/GCode/WipeTower2.cpp`.
*   OrcaXR engineering docs: [project-contracts.md](../engineering/project-contracts.md), [xr-and-ui.md](../engineering/xr-and-ui.md), [native-core.md](../engineering/native-core.md), [runtime-and-deployment.md](../engineering/runtime-and-deployment.md), [parity.md](../parity.md).
*   Related design pattern: [wave-overhangs-phase1-usability-safety-calibration.md](./wave-overhangs-phase1-usability-safety-calibration.md).

## Future Improvements

*   **Phase 2 Single-Extruder Multi-Material (SEMM / AMS / MMU) automation:** Once OrcaXR targets a physically qualified AMS/MMU printer, add SEMM classification, `flush_volumes_matrix` authoring, and object-scope `flush_into_*` sweeps.
*   **Live Moonraker WebSocket spool-change push:** Subscribe to Moonraker `filament_detect` / `print_task_config` WebSocket notifications when exposed by firmware so physical spool swaps surface immediate `Conflict` banners before Send.
*   **Custom user filament profile picker for unmatched specialty spools:** Allow creating or selecting custom non-catalog profiles inline for third-party specialty support filaments.
*   **Physical Snapmaker U1 calibration prints:** Run supervised Snapmaker U1 test coupons validating `Snapmaker Breakaway Support For PLA @U1` vs. `Snapmaker PETG @U1` / `PETG HF` release force, surface finish, and whether interface speed or `0.2 mm` line-width tuning improves overhang quality.

---

## Detailed Implementation Plan

Work is partitioned into five incremental, buildable phases (**Phase 0** through **Phase 4**). Every phase leaves the workspace compiling and passing its phase checkpoint across all modified targets.

### Phase 0: Foundational Data Integrity, `SAFE_KEYS`, Moonraker Parsing, BBS 3MF Export, and Preflight Fixes

Fixes profile-flattening allowlist omissions, Moonraker slot parsing, BBS 3MF slot projection, `enable_prime_tower` multi-plate leakage, and preflight/filament-removal gaps before adding Easy-Release automation.

#### 1. `core/crates/orcaxr-project/src/settings/catalog.rs` ([Modify]), `web/src/slicer/profileKeys.ts` ([Modify]), `tools/cross-platform/preset-catalog-vectors.mjs` ([Modify]), and `testdata/cross-platform/preset-catalog-vectors.json` ([Generated])
*   **Type / Scope**: Profile Flattening Allowlist (`SAFE_KEYS`, Rust & TypeScript)
*   **Proposed Changes**: Insert `filament_is_support` and `filament_soluble` into `SAFE_KEYS` in strict ASCII sorted order (required by `catalog.rs`'s `binary_search`), keeping Rust and TypeScript membership identical. Regenerate `testdata/cross-platform/preset-catalog-vectors.json` via `node tools/cross-platform/preset-catalog-vectors.mjs --write`.

#### 2. `contracts/project-intents.json` ([Modify]), `contracts/generated/project-intents.ts` ([Generated]), `core/crates/orcaxr-contracts/src/project_intent_types.rs` ([Generated]), and `android/core-bridge/src/main/java/dev/orcaxr/core/ProjectIntents.kt` ([Generated])
*   **Type / Scope**: Moonraker Slot, Catalog-Attested `PrinterSlot`, and Support-Clear Wire Extensions
*   **Proposed Changes**:
    *   Add `materialRaw: OptionalText` to `MoonrakerFilamentSlot`.
    *   Add optional catalog-attested fields (`presetId: OptionalText`, `presetHash: OptionalText`, `nozzleDiameterMm: OptionalFinite`, `config: OptionalJsonText`) to `PrinterSlot` (used by `SyncPhysicalFilaments`).
    *   Add `clearSupportReferences: Flag` (default `false`) to `RemovePhysicalFilament` (or optional variant preserving existing wire compatibility).
    *   Regenerate the three codec files via `node tools/cross-platform/generate-project-intents.mjs --write`.

#### 3. `web/src/printer/MoonrakerFilamentSlots.ts` ([Modify]), `web/src/printer/PrintToolMappingExchange.ts` ([Modify]), `web/src/printer/PrintToolMapping.ts` ([Modify]), `core/crates/orcaxr-printer/src/tools.rs` ([Modify]), `tools/cross-platform/printer-tools-vectors.mjs` ([Modify]), `testdata/cross-platform/printer-tools-vectors.json` ([Generated]), and `web/src/printer/__tests__/moonraker-filament-slots.test.ts` ([Modify])
*   **Type / Scope**: Moonraker Slot Parsing and Send-Time `validateToolMapping` (Rust & TypeScript)
*   **Proposed Changes**:
    *   In `MoonrakerFilamentSlots.ts` and `tools.rs`: map empty or whitespace-only `filament_type` strings to `"UNKNOWN"` (preserving unrecognized non-empty strings such as `"PC"`, `"PCTG"`, and `"Breakaway Support"` in uppercase without family remapping), populate `materialRaw`, and add `"BVOH"` and `"HIPS"` to the recognized family prefix table.
    *   In `PrintToolMappingExchange.ts`, `PrintToolMapping.ts`, and `tools.rs`: pass `materialRaw` through wire conversion, report an explicit unidentified-spool warning for `"UNKNOWN"` slots, and extend Send-time `validateToolMapping` to flag Breakaway/support-tag qualifier mismatches (`materialRaw` / `filament_is_support`) between sliced G-code headers and live Moonraker spools.
    *   Update `printer-tools-vectors.mjs` with `materialRaw` payloads, regenerate `printer-tools-vectors.json` (`node tools/cross-platform/printer-tools-vectors.mjs --write`), and update `moonraker-filament-slots.test.ts`.

#### 4. `web/src/project/serialization/bbsCore.ts` ([Modify]), `core/crates/orcaxr-archive/src/bbs/model/mod.rs` ([Modify]), and `core/crates/orcaxr-archive/src/bbs/model/settings/mod.rs` ([Modify])
*   **Type / Scope**: BBS 3MF Export Slot Projection, `filament.config` Precedence, and `enable_prime_tower` Isolation (Rust & TypeScript)
*   **Proposed Changes**:
    *   On `MultiHeadToolchanger`, map every physical filament `f` to 1-based slot `f.tool_id + 1` across `0..=max_tool_id` (`max_tool_id < 64`) in **all** BBS outputs: `filamentSlots`/`Authoring::slots`, `materialRows`/`Authoring::materials`, `model_settings.config`, `paint_color`, `layerRanges`, `layerEvents`, `wipe_tower_filament`, `mixed` physical indices (enabled `MixedFilament`s start at `max_tool_id + 2`), and `project_settings.config` `filament_*` vectors. Populate unused intermediate bays by cloning non-zero thermal/diameter/density scalars from the first enabled physical filament (without inserting placeholder entries into `ProjectState`).
    *   Fix `applyFilamentVectors` (`bbsCore.ts`) and `filament_vectors` (`settings/mod.rs`) so per-filament `filament.config[key]` entries override `state.config[key]` at that filament's index even when `state.config[key]` is already a full-length array.
    *   On `MultiHeadToolchanger`, preserve `nozzle_diameter` length `max(base_nozzle_len, max_tool_id + 1)` so saving and reopening a 1-filament Snapmaker U1 `.3mf` retains its multi-head classification. When `single_extruder_multi_material == "1"`, serialize `nozzle_diameter` as a 1-element vector (`[firstNozzle]`).
    *   Explicitly emit `enable_prime_tower = "0"` in `project_settings.config` whenever no exported/projected plate enables `plate.wipeTower`, and emit a non-blocking warning when multiple enabled plates carry distinct `wipeTower.filamentId` values.

#### 5. `core/crates/orcaxr-project/src/slicing/preflight.rs` ([Modify]), `web/src/project/slicing/preflight.ts` ([Modify]), `core/crates/orcaxr-project/src/filaments/usage.rs` ([Modify]), `web/src/project/filaments/colorUsage.ts` ([Modify]), `core/crates/orcaxr-project/src/commands/filaments.rs` ([Modify]), `web/src/project/filaments/commands.ts` ([Modify]), `core/crates/orcaxr-project/src/slicing/choices.rs` ([Modify]), `tools/cross-platform/slice-preflight-vectors.mjs` ([Modify]), and `testdata/cross-platform/slice-preflight-vectors.json` ([Generated])
*   **Type / Scope**: Preflight Support-Slot Parity, Sparse-Slot Safety, and `RemovePhysicalFilament` / `SyncPhysicalFilaments` Updates (Rust & TypeScript)
*   **Proposed Changes**:
    *   Extend `collect_used_filaments(state, plate)` in `preflight.rs` and `preflight.ts` to evaluate effective `enable_support` per printable object, resolve 1-based `support_filament` and `support_interface_filament` (`> 0`) strictly via `tool_id == s - 1` on `MultiHeadToolchanger`, and emit a blocking preflight error when an active support slot has no enabled physical filament. Regenerate `slice-preflight-vectors.json` (`node tools/cross-platform/slice-preflight-vectors.mjs --write`).
    *   Extend `filaments/usage.rs` and `colorUsage.ts` to report active `support_filament` and `support_interface_filament` references as in-use, and disable `layer_event_filament_id`'s positional `.get(slot - 1)` fallback (`usage.rs:286`) on sparse toolchangers.
    *   Keep `RemovePhysicalFilament`'s single compaction contract: when deleting a slot referenced by `support_filament` or `support_interface_filament`, remap to `replacement.tool_id + 1` (if physical), clear to `"0"` (if `clearSupportReferences == true` or `replacement` is a `MixedFilament`, keeping existing Z-distance so `SamePolymerZeroGap` prompts repair), or refuse with an in-use error; decrement surviving indices greater than the removed slot index by `1`.
    *   Update `SyncPhysicalFilaments` (`commands/filaments.rs` and `web/src/project/filaments/commands.ts`) to persist optional catalog-attested fields (`presetId`, `presetHash`, `nozzleDiameterMm`, `config`) from `PrinterSlot` when inserting or updating a physical filament, and update `project_slots` (`slicing/choices.rs:467`) to preserve sparse `tool_id`s across `SlicingProfiles.follow`.

*   **Phase 0 Checkpoint**:
    *   `cargo test --manifest-path core/Cargo.toml --workspace`
    *   `node tools/cross-platform/generate-project-intents.mjs --check`
    *   `node tools/cross-platform/preset-catalog-vectors.mjs && node tools/cross-platform/printer-tools-vectors.mjs && node tools/cross-platform/slice-preflight-vectors.mjs`
    *   `npm --prefix web run test -- moonraker preflight bbs filament`

---

### Phase 1: Composable Batch Guard Fix, Rust Planner & Catalog Matcher, Wipe-Tower Guards, and Printability Unification

Fixes `CommandBus::execute_batch` in Rust and TypeScript so standard commands compose atomically with zero bespoke compound command executors, builds the unified Rust planner and catalog matcher, and delegates `printability.rs`.

#### 6. `core/crates/orcaxr-project/src/history.rs` ([Modify]), `core/crates/orcaxr-project/src/commands/settings_overrides.rs` ([Modify]), `core/crates/orcaxr-project/src/commands/scoped_overrides.rs` ([Modify]), `web/src/project/history/command.ts` ([Modify]), `web/src/project/history/commandBus.ts` ([Modify]), `web/src/project/settingsOverrides.ts` ([Modify]), and `web/src/project/scopedOverrides.ts` ([Modify])
*   **Type / Scope**: Composable `SettingsGuard` Verification Inside `CommandBus::execute_batch` (Rust & TypeScript)
*   **Proposed Changes**:
    *   Capture `batch_entry_snapshot` (`batchEntrySnapshot`) on `CommandContext` at the start of `CommandBus::execute_batch` (`history.rs`) and `CompositeProjectCommand` execution (`commandBus.ts`).
    *   Validate initial `SettingsGuard` checks in `SetProjectSettingsOverrides` and `SetScopedOverrides` against `batch_entry_snapshot.unwrap_or(current_snapshot)` (keeping exact redo divergence checks intact).
    *   Add unit tests in Rust and TypeScript verifying `[SyncPhysicalFilaments, SetProjectSettingsOverrides, SetScopedOverrides, SetPlateWipeTower]` commits atomically with identical `semanticHash` across apply, single-step undo, and redo.

#### 7. `contracts/project-intents.json` ([Modify]), `tools/cross-platform/generate-project-intents.mjs` ([Modify]), `contracts/generated/project-intents.ts` ([Generated]), `core/crates/orcaxr-contracts/src/project_intent_types.rs` ([Generated]), and `android/core-bridge/src/main/java/dev/orcaxr/core/ProjectIntents.kt` ([Generated])
*   **Type / Scope**: Support-Interface Tagged RPC DTOs and `PrintabilityAuditRequest` Extension
*   **Proposed Changes**:
    *   Add the bounded wire types defined in Technical Plan §1 (`SupportInterfaceStatus`, `MachineSupportCapability`, `SupportInterfaceScope`, `SupportRemovalMethod`, `SupportCandidateSource`, `SupportInterfaceCandidate`, `SupportInterfacePolymerGroup`, `SupportInterfaceSkippedObject`, `SupportInterfaceDiagnostic`, `SupportInterfacePlanReport`, `SupportInterfaceRequest`, and `SupportInterfaceReply`), and add `externalSlots: MoonrakerFilamentSlots` to `PrintabilityAuditRequest`.
    *   Add `SupportInterfaceRequest` and `SupportInterfaceReply` to `schema.roots` and `generate-project-intents.mjs`, and regenerate all three codec files.

#### 8. `core/crates/orcaxr-project/src/placement/wipe_tower.rs` ([Modify]), `web/src/project/objects/wipeTowerPlacement.ts` ([Modify]), `tools/cross-platform/wipe-tower-vectors.mjs` ([Modify]), and `testdata/cross-platform/wipe-tower-vectors.json` ([Generated])
*   **Type / Scope**: Wipe-Tower Keep-Out and Cone-Angle Validation (Rust & TypeScript)
*   **Proposed Changes**: Expand base footprint by `wipe_tower_cone_angle` (using plate max model height), reject candidate corners intersecting `bed_exclude_area`, and return explicit `clearance_mm` so `plan_apply_support_interface` rejects `clearance_mm < 0`. Add cone-angle, `bed_exclude_area`, and negative-clearance cases to `wipe-tower-vectors.mjs` and regenerate `wipe-tower-vectors.json`.

#### 9. `core/crates/orcaxr-project/src/settings/catalog.rs` ([Modify]), `core/crates/orcaxr-project/src/supports/mod.rs` ([Create]), `core/crates/orcaxr-project/src/supports/interface.rs` ([Create]), `core/crates/orcaxr-project/src/lib.rs` ([Modify]), and `core/crates/orcaxr-project/src/session.rs` ([Modify])
*   **Type / Scope**: Single Rust Planner, Static Policy, and Support-Aware Catalog Preset Matcher (`orcaxr-project`)
*   **Proposed Changes**:
    *   In `settings/catalog.rs`: add support-aware `match_filament_preset` and `filament_preset_agrees_with_slot` inspecting `filament_is_support` / `filament_soluble` and Breakaway grade aliases, prohibiting fallback from a support-tagged slot to plain `PLA`.
    *   In `lib.rs` and `supports/mod.rs`: export `pub mod supports;` and planner entry points (`evaluate_support_interface`, `plan_apply_support_interface`, `plan_clear_support_interface`).
    *   In `supports/interface.rs`:
        *   Embed static policy tables (Priority 1 dedicated supports, Priority 2 `PLA ↔ PETG` with `PETG Matte` hard block and variant advisories, `LowTemp`/`HighLowCompatible`/`HighTemp` tiers, bed-temp `<= 0` unset fallback and `|m_bed - i_bed| <= 35 °C` check, bidirectional `max(bed) > min(vitrification)` venting advisory, `<= 0.25 mm` and mixed-nozzle warnings, `MANAGED_PROJECT_KEYS`, and `MANAGED_INTERFACE_KEYS`).
        *   Implement 2-way hardware classification (`MultiHeadToolchanger` vs. `UnsupportedHardware`), stateless `filaments::usage`-based polymer discovery, metadata-only `evaluate_support_interface` (`wipe_tower_clearance_mm: None`, pre-computing `adoptable` and `matchedPresetId` via `catalog`), click-time `plan_apply_support_interface` (with `&AssetRepository`, cohesive `wipe_tower_filament` selection, Project vs. Object split, Project-to-Object demotion, Plate-scope `spiral_mode` / `"by object"` and variable-layer-height blockers, `RaftWeldConflict` / `WaveOverhangsConflict` / `ZeroInterfaceLayersWeld`, and optional prepended catalog-attested `SyncPhysicalFilaments` command), and stateless `plan_clear_support_interface` (complete layer-height-aware imported-`.3mf` base-config reset guard; no-op when already off).
    *   In `session.rs`: expose the single tagged `support_interface(request: SupportInterfaceRequest) -> SupportInterfaceReply` session query.

#### 10. `core/crates/orcaxr-project/src/printability.rs` ([Modify])
*   **Type / Scope**: Printability Audit Unification (`orcaxr-project`)
*   **Proposed Changes**: Remove duplicated inline `MaterialFamily`, `is_compatible_interface_pair`, `thermal_ranges_compatible`, and `object_primary_filament` helpers (sharing `effective_extruder_count` and `object_has_support_interface_configured`). Accept `request.external_slots`, delegate `ConfigureSupportInterface` to `supports::interface` (preserving overhang thresholds and the Wave Overhangs PLA suppression check), reuse existing `targetObjectId` / `extruderSlot` / `requiresWipeTower` (setting `overrides = []`), and surface any `supports::interface` `Conflict` in `audit_wire` so `ready_to_slice = false`.

#### 11. `core/crates/orcaxr-project/tests/support_interface.rs` ([Create]), `core/crates/orcaxr-project/tests/printability.rs` ([Modify]), `tools/cross-platform/support-interface-vectors.mjs` ([Create]), and `testdata/cross-platform/support-interface-vectors.json` ([Create])
*   **Type / Scope**: Core Rust Unit Tests, Schema Verification, and Golden Vectors
*   **Proposed Changes**:
    *   Add a unit test validating all static policy keys and enum values (`rectilinear_interlaced`, `"by object"`, etc.) in `supports/interface.rs` against `web/src/settings/generated/engine-options.schema.json`.
    *   Add golden vector tests (following sibling `*-vectors.mjs` no-flag check / `--write` convention) covering Breakaway priority, `PVA`/`BVOH`/`HIPS`, `DedicatedSupportUnknownTarget`, `PLA ↔ PETG`, `PETG Matte` hard block, material-variant / bidirectional-venting / nozzle advisories, `textured_plate_temp = "0"` unset fallback, Elegoo Centauri Carbon `UnsupportedHardware` classification, imported non-toolchanger `UnsupportedHardwareConflict`, multi-plate Project vs. Object split, Project-to-Object demotion, painted/`MixedFilament` meshes, `wipe_tower` `clearance_mm < 0` / `bed_exclude_area` / cone angle, `"by object"` / `spiral_mode` / variable-layer-height / `ZeroInterfaceLayersWeld` / `RaftWeldConflict` / `WaveOverhangsConflict`, stateless Clear (`keepStandardSupports` true/false + imported `.3mf` base-config overrides + already-off no-op), single-step Undo across `SyncPhysicalFilaments` + overrides + wipe tower, and a 10-object painted benchmark asserting `< 1 ms` evaluation.
    *   Update `core/crates/orcaxr-project/tests/printability.rs` to assert delegated `ConfigureSupportInterface` behavior, `Conflict` → `ready_to_slice = false`, and preserved Wave Overhangs PLA suppression.

*   **Phase 1 Checkpoint**:
    *   `cargo test --manifest-path core/Cargo.toml --workspace`
    *   `node tools/cross-platform/generate-project-intents.mjs --check`
    *   `node tools/cross-platform/wipe-tower-vectors.mjs && node tools/cross-platform/support-interface-vectors.mjs`
    *   `npm --prefix web run test -- settingsOverrides scopedOverrides commandBus`

---

### Phase 2: Action Declarations, Single Tagged WASM / JNI Bridge, and Packaged Core Artifacts

Declares the two actions *before* running `generate-action-catalog.mjs`, exports the single tagged `supportInterface` RPC across browser WASM and Android JNI, and rebuilds all four browser WASM modules and Android native `.so` libraries in clean dependency order (avoiding Phase 2→3 build/parity deadlocks).

#### 12. `web/src/actions/ActionRegistry.ts` ([Modify]), `web/src/actions/ActionContext.ts` ([Modify]), `web/src/actions/groups/slice.ts` ([Modify]), `web/src/actions/CapabilityEvidence.ts` ([Modify]), `core/crates/orcaxr-contracts/src/capabilities/generated.rs` ([Generated]), `testdata/cross-platform/action-capability-vectors.json` ([Generated]), and `docs/parity.md` ([Generated])
*   **Type / Scope**: Action Catalog Declarations and Parity Evidence (Zero `CanonicalUiFacts` Additions)
*   **Proposed Changes**:
    *   In `ActionRegistry.ts` and `ActionContext.ts`: add optional `{ candidateSlot?: number; polymerFamily?: string; targetObjectId?: string; keepStandardSupports?: boolean }` to `ActionInvocation` and corresponding handler signatures on `ActionContext`.
    *   In `groups/slice.ts` and `CapabilityEvidence.ts`: declare `support_interface_apply` (`group: 'slice'`, `label`, `hint`, `icon: 'support_paint'`, `disclosure: 'inspector'`, `surfaces: ['dom', 'xr', 'android']`, `isEnabled: (s) => s.modelCount > 0`) and `support_interface_clear` (`group: 'slice'`, `label`, `hint`, `icon: 'layers_edit'`, `disclosure: 'inspector'`, `surfaces: ['dom', 'xr', 'android']`, `isEnabled: () => true`), and add both to `ACTION_IDS_BY_PARITY_TASK['P6.2']`.
    *   Regenerate `capabilities/generated.rs` (`node tools/cross-platform/generate-action-catalog.mjs --write`), `action-capability-vectors.json` (`node tools/cross-platform/action-capability-vectors.mjs --write`), and `docs/parity.md` (`npm --prefix web run parity:report`).

#### 13. `core/crates/orcaxr-wasm/src/project.rs` ([Modify]), `web/src/project/ProjectSessionWorker.ts` ([Modify]), `web/src/project/RustProjectSessionHost.ts` ([Modify]), `web/src/project/ProjectCoreAuthority.ts` ([Modify]), and `web/src/project/PreparedProjectCommands.ts` ([Modify])
*   **Type / Scope**: Browser WASM Bridge and Prepared Command Wiring
*   **Proposed Changes**:
    *   `orcaxr-wasm/src/project.rs`: export `support_interface(request_json)` and `match_filament_preset(...)`.
    *   `ProjectSessionWorker.ts`, `RustProjectSessionHost.ts`, and `ProjectCoreAuthority.ts`: route the single tagged `supportInterface` request/reply (returning planner-unavailable status under `?project-core=typescript`, matching `auditPrintability`).
    *   `PreparedProjectCommands.ts`: pass the new optional `PrinterSlot` catalog fields and `RemovePhysicalFilament.clearSupportReferences` flag through prepared-intent validation and dispatch.

#### 14. `core/crates/orcaxr-android/src/project/mod.rs` ([Modify]), `android/core-bridge/src/main/java/dev/orcaxr/core/NativeProject.java` ([Modify]), `core/crates/orcaxr-android/src/project/bindings.rs` ([Generated]), `android/core-bridge/src/main/java/dev/orcaxr/core/ProjectActor.kt` ([Modify]), and `android/core-bridge/src/main/java/dev/orcaxr/core/ProjectWorkspace.kt` ([Modify])
*   **Type / Scope**: Android JNI and Core-Bridge Actor
*   **Proposed Changes**:
    *   In `NativeProject.java` (hand-edited input to `generate-project-jni.mjs`): add `static native String supportInterface(long handle, String requestJson);` and `static native String matchFilamentPreset(long catalogHandle, String requestJson);`.
    *   In `orcaxr-android/src/project/mod.rs`: implement both JNI bindings; regenerate `bindings.rs` via `node tools/cross-platform/generate-project-jni.mjs --write`.
    *   In `ProjectActor.kt` and `ProjectWorkspace.kt`: expose `suspend` `supportInterface(request)` API (matching existing `auditPrintability`), add `"support_interface_apply"` and `"support_interface_clear"` to `ProjectWorkspace.INSPECTOR_ACTIONS`, and support executing Rust-planned command batches via existing `executeTransaction` / `executeStaged`.

#### 15. Packaged Core Artifacts (`core/browser/**`, `web/public/core*/**`, `android/core-bridge/build/generated/jniLibs/**`, `android/core-bridge/build/generated/core-native-manifest.json`) ([Generated])
*   **Type / Scope**: Rebuilt 4-Target Browser WASM and Android JNI Libraries
*   **Proposed Changes**: Rebuild all four browser WASM modules (default/gcode, `--project`, `--printer`, `--cad`) because `orcaxr-contracts` and `contracts/project-intents.json` hash into all four manifests, package browser artifacts, and build Android JNI libraries via `build-android.py`.

*   **Phase 2 Checkpoint**:
    *   `python3 tools/cross-platform/build-wasm.py && python3 tools/cross-platform/build-wasm.py --project && python3 tools/cross-platform/build-wasm.py --printer && python3 tools/cross-platform/build-wasm.py --cad`
    *   `node tools/cross-platform/package-browser-core.mjs --write && node tools/cross-platform/package-browser-core.mjs --project --write && node tools/cross-platform/package-browser-core.mjs --printer --write && node tools/cross-platform/package-browser-core.mjs --cad --write`
    *   `python3 tools/cross-platform/verify-artifacts.py --wasm --project-wasm --printer-wasm --cad-wasm`
    *   `npm --prefix web run core:verify && node tools/cross-platform/project-wasm-test.mjs`
    *   `node tools/cross-platform/generate-project-jni.mjs --check && node tools/cross-platform/generate-action-catalog.mjs --check && node tools/cross-platform/action-capability-vectors.mjs`
    *   `python3 tools/cross-platform/build-android.py && ./android/gradlew -p android :core-bridge:testDebugUnitTest --dependency-verification strict`

---

### Phase 3: Web Preset Matching Parity, Workspace Wiring, DOM `#card-process`, WebXR `XrSettingsPanel`, and Localization

Wires the browser UI and action layer across support-aware preset matching, DOM Quick Supports, WebXR Settings panel, pre-slice conflict banners, and localized catalogs.

#### 16. `web/src/slicer/filamentPresetMatch.ts` ([Modify]) and `web/src/slicer/__tests__/filament-preset-match.test.ts` ([Create])
*   **Type / Scope**: Support-Aware Preset Matcher Parity (`?project-core=typescript`, TypeScript)
*   **Proposed Changes**: Extend `FilamentPresetCandidate` (`isSupport?: boolean`, `isSoluble?: boolean`) and `ReportedFilamentSlot` (`materialRaw?: string`), update `matchFilamentPreset` and `filamentPresetAgreesWithSlot` to match Rust `catalog.rs` (prohibiting support-tagged slots from falling back to plain `PLA` and applying Breakaway grade-alias equivalence), and verify against shared golden cases in `filament-preset-match.test.ts`.

#### 17. `web/src/workspace/OrcaWorkspace.ts` ([Modify]), `web/src/workspace/CanonicalWorkspaceController.ts` ([Modify]), `web/src/diagnostics/DiagnosticsBundle.ts` ([Modify]), and `web/src/main.ts` ([Modify])
*   **Type / Scope**: Web Action Handlers, Click-Time Verification, and Diagnostics
*   **Proposed Changes**:
    *   `OrcaWorkspace.ts`, `CanonicalWorkspaceController.ts`, and `main.ts`: define `SupportInterfacePort`, feed passive `MoonrakerFilamentSlot` snapshots into `evaluate`, implement click-time `2500 ms` coalesced verification fetch (`AbortSignal` + printer-session-generation check) before executing the Rust-planned atomic `Transaction` / `executeStaged` batch, surface `Conflict` banners in the pre-slice flow inside `OrcaWorkspace.ts`, and populate `isSupport`/`isSoluble` when constructing `FilamentPresetCandidate` lists.
    *   `DiagnosticsBundle.ts`: log sanitized `support_interface.*` events with 1-based `selectedHead`.

#### 18. `web/src/ui/dom/SupportInterfacePanel.ts` ([Create]), `web/src/ui/dom/mountSettingsEditors.ts` ([Modify]), `web/index.html` ([Modify]), `web/src/ui/xr/XrSettingsPanel.ts` ([Modify]), `web/src/ui/xr/XrImmersiveShell.ts` ([Modify]), `web/public/l10n/*.json` ([Modify]), and `web/src/l10n/generated/*` ([Generated])
*   **Type / Scope**: Web DOM, WebXR UI Surfaces, & Localization
*   **Proposed Changes**:
    *   `web/index.html`, `mountSettingsEditors.ts`, and `SupportInterfacePanel.ts`: add `#support-interface-host` inside `#card-process` (`#card-body-process`) and mount `SupportInterfacePanel` via `SettingsEditorsOptions.supportInterfaceHost` (rendering the 3-mode selector, subtitle, removal tag, source badge, inline candidate chip / mixed-plate `groups` rows, advisories, and `Partial`/`Conflict` repair buttons).
    *   `XrSettingsPanel.ts` and `XrImmersiveShell.ts`: render the Quick Supports **Easy-Release Support Interface** section directly inside `renderXrSettingsPanel` (passing `SupportInterfacePort` via `XrSettingsPanelContext`, matching Android XR `SpatialInspector` Tab 2 and preserving `xrInspectorPanels` order).
    *   `web/public/l10n/*.json` and `web/src/l10n/generated/*`: add plain-language user-facing strings (no raw `libslic3r` keys) to `en.json` and localized translations to all remaining locale catalogs, then regenerate tables via `npm --prefix web run l10n:sync`.

#### 19. `web/src/project/__tests__/support-interface-batch.test.ts` ([Create]), `web/src/ui/dom/__tests__/SupportInterfacePanel.test.ts` ([Create]), and `web/src/ui/xr/__tests__/xr-support-interface.test.ts` ([Create])
*   **Type / Scope**: Web Unit and Hash-Parity Tests
*   **Proposed Changes**: Verify WASM/TS `semanticHash` parity across batched apply (including `SyncPhysicalFilaments`), clear (`keepStandardSupports` true/false), single-step undo, and redo; verify DOM and WebXR Settings rendering across all six statuses, keyboard accessibility, and RTL layout.

*   **Phase 3 Checkpoint**:
    *   `npm --prefix web run l10n:sync && npm --prefix web run l10n:verify && npm --prefix web run l10n:sweep`
    *   `npm --prefix web run direction:check && npm --prefix web run size:check`
    *   `npm --prefix web run parity:report && npm --prefix web run quality`

---

### Phase 4: Android 2D/Foldable, Android XR, MCP/Voice, Pinned `slic3r.wasm` E2E Slicing, and Maintained Docs

Completes Android UI, XR, MCP/Voice, pinned `slic3r.wasm` end-to-end slicing verification, CI wiring, and maintained repository docs.

#### 20. `android/app/src/main/res/values/strings.xml` ([Modify]), `contracts/android-strings.json` ([Modify]), `android/app/src/main/res/values-*/strings.xml` ([Generated]), `tools/cross-platform/android-tokens.mjs` ([Modify]), and `android/app/src/main/java/dev/orcaxr/nativeapp/theme/OrcaActionGlyphs.kt` ([Generated])
*   **Type / Scope**: Android Localized Strings and Action Icon Tokens
*   **Proposed Changes**: Add plain-language Easy-Release Support Interface labels, removal-method tags, source badges, conflict/warning copy, Voice handoff prompts, and TalkBack `contentDescription` strings to `values/strings.xml` (English source) and `contracts/android-strings.json` (all locales), regenerating `values-*/strings.xml` via `node tools/cross-platform/android-strings.mjs --write`. Register `support_interface_apply` (`support_paint`) and `support_interface_clear` (`layers_edit`) in `APP_ACTIONS` inside `android-tokens.mjs` and regenerate `OrcaActionGlyphs.kt` via `node tools/cross-platform/android-tokens.mjs --write`.

#### 21. Android App UI, Profiles, XR, and Diagnostics ([Modify]):
*   `android/app/src/main/java/dev/orcaxr/nativeapp/MainActivity.kt`
*   `android/app/src/main/java/dev/orcaxr/nativeapp/device/DeviceModel.kt`
*   `android/app/src/main/java/dev/orcaxr/nativeapp/project/ProjectModel.kt`
*   `android/app/src/main/java/dev/orcaxr/nativeapp/project/SlicingProfiles.kt`
*   `android/app/src/main/java/dev/orcaxr/nativeapp/project/FilamentPresetMatch.kt`
*   `android/app/src/main/java/dev/orcaxr/nativeapp/prepare/ProcessSettings.kt`
*   `android/app/src/main/java/dev/orcaxr/nativeapp/prepare/ProcessSettingsCard.kt`
*   `android/app/src/main/java/dev/orcaxr/nativeapp/prepare/PrepareScreen.kt`
*   `android/app/src/main/java/dev/orcaxr/nativeapp/prepare/PrepareModel.kt`
*   `android/app/src/main/java/dev/orcaxr/nativeapp/xr/ui/SpatialInspector.kt`
*   `android/app/src/main/java/dev/orcaxr/nativeapp/shell/AppActions.kt`
*   `android/app/src/main/java/dev/orcaxr/nativeapp/shell/ActionTexts.kt`
*   `android/app/src/main/java/dev/orcaxr/nativeapp/exports/DiagnosticsLog.kt`
*   **Type / Scope**: Android 2D/Foldable, Android XR, and Diagnostics Wiring
*   **Proposed Changes**:
    *   `MainActivity.kt` and `DeviceModel.kt`: forward read-only `MoonrakerFilamentSlot` snapshots into `ProjectModel` without mutating `ProjectState`; dispatch `support_interface_apply` / `support_interface_clear` and host the `VoiceHandoff.SupportInterface` confirmation dialog.
    *   `SlicingProfiles.kt` and `FilamentPresetMatch.kt`: delegate support-aware preset matching to Rust `matchFilamentPreset` via `ProjectWorkspace` (retiring duplicate matcher heuristics in `FilamentPresetMatch.kt`), pass `isSupport`/`isSoluble`, and keep `SlicingProfiles.follow(slots)` synchronized on commit and Undo.
    *   `ProjectModel.kt` and `PrepareModel.kt`: expose Compose `var supportInterfaceReport by mutableStateOf<SupportInterfacePlanReport>(...)`, run click-time `2500 ms` coalesced verification fetch + Rust-planned atomic transaction (replacing the two-step `applyPrintabilityRemediation` path and unchecked `autoPlaceWipeTower` call), surface placement/plan failures to `PrepareModel.kt`, and wire atomic `Reset overrides` via `execute_batch`.
    *   `ProcessSettings.kt`, `ProcessSettingsCard.kt`, `PrepareScreen.kt`, and `SpatialInspector.kt`: add all managed keys to `PROCESS_SETTING_KEYS`, replace the binary `Enable support` switch in both `ProcessSettingsCard.kt` and `SpatialInspector.kt` (using `XrSpatialTokens.MinTouchTarget`) with the 3-mode selector, inline candidate chip(s), advisories, and conflict repair banners, and route `PrepareScreen.kt` `ConfigureSupportInterface` cards through `support_interface_apply`.
    *   `AppActions.kt`, `ActionTexts.kt`, and `DiagnosticsLog.kt`: add both actions to `AppActions.PANELS`, add labels/hints, and log sanitized `support_interface.*` events with 1-based `selectedHead`.

#### 22. Android MCP Server and Voice Assistant ([Modify]):
*   `android/app/src/main/java/dev/orcaxr/nativeapp/mcp/tools/PrintSettingsTools.kt`
*   `android/app/src/main/java/dev/orcaxr/nativeapp/ai/OrcaAiAssistant.kt`
*   `android/app/src/main/java/dev/orcaxr/nativeapp/ai/VoiceAssistantController.kt`
*   `android/app/src/main/java/dev/orcaxr/nativeapp/ai/VoiceAssistantViewModel.kt`
*   `android/app/src/main/java/dev/orcaxr/nativeapp/shell/AiAssistantDialog.kt`
*   **Type / Scope**: Android MCP Tools and Host-Enforced Voice Confirmation
*   **Proposed Changes**:
    *   `PrintSettingsTools.kt`: embed `easy_release_support` (`SupportInterfacePlanReport`) in `get_print_settings` and `audit_printability`; extend mutating tool `update_print_settings` with optional `easy_release_support: "off" | "standard" | "interface"` and 1-based `support_interface_slot: integer`, checking `ProjectWorkspace` action availability on `ProjectModel` and returning a structured `confirmation_required` payload (without mutating) whenever adopting an unsynced printer spool is required.
    *   `OrcaAiAssistant.kt`, `VoiceAssistantController.kt`, `VoiceAssistantViewModel.kt`, and `AiAssistantDialog.kt`: add all-lowercase natural-speech triggers (`"easier to remove"`, `"easy release"`, `"easy-release"`, `"removable support"`, `"peel off"`, `"breakaway"`, `"support interface"`, `"dissolvable"`, `"soluble"`, `"pva"`, `"bvoh"`, `"hips"`, `"petg interface"`, `"pla interface"`) to `update_print_settings`'s `TOOL_KEYWORDS`; collapse `AssistantResponse`'s nullable handoffs into sealed `VoiceHandoff` (`ColorRemap`, `ParametricConflict`, `SupportInterface`) with `safe_label`-sanitized Moonraker strings; wire `VoiceHandoff.SupportInterface` confirmation dialogs across `VoiceAssistantController.kt`, `VoiceAssistantViewModel.kt`, `MainActivity.kt`, and `AiAssistantDialog.kt`.

#### 23. `wasm/test_slice_support_interface.mjs` ([Create]), `android/app/src/test/java/dev/orcaxr/nativeapp/project/FilamentPresetMatchTest.kt` ([Modify]), `android/app/src/test/java/dev/orcaxr/nativeapp/shell/AppActionsTest.kt` ([Modify]), `android/app/src/test/java/dev/orcaxr/nativeapp/prepare/ProcessSettingsTest.kt` ([Modify]), `android/app/src/test/java/dev/orcaxr/nativeapp/mcp/PrintSettingsToolsTest.kt` ([Modify]), `android/app/src/test/java/dev/orcaxr/nativeapp/ai/OrcaAiAssistantTest.kt` ([Modify]), `web/package.json` ([Modify]), `wasm/package.json` ([Modify]), and `scripts/quality.sh` ([Modify])
*   **Type / Scope**: Pinned `slic3r.wasm` E2E Slicing Tests, Android Unit Tests, and CI Wiring
*   **Proposed Changes**:
    *   `wasm/test_slice_support_interface.mjs`: slice Snapmaker U1 (`single_extruder_multi_material = "0"`) test fixtures through pinned `slic3r.wasm` covering (a) PLA model + `Snapmaker Breakaway Support For PLA @U1` (`filament_is_support = "1"` and all 6 managed support keys verified) and (b) PLA model + `Snapmaker PETG @U1` on sparse `[T0, T2]` heads — asserting emitted G-code contains `T0` and `T2` interface toolchanges, `0 mm` Z-gap, `rectilinear_interlaced`, cohesive `wipe_tower_filament` on tool `T0`, and distinct `M104`/`M109` temperatures (verifying no Slot 0 temperature cloning), plus a 2-plate test confirming `enable_prime_tower = "0"` on non-interface Plate 2.
    *   Update `FilamentPresetMatchTest.kt` (Breakaway priority, alias agreement, fail-closed unmatched), `AppActionsTest.kt` (registered action count `232` → `234`), `ProcessSettingsTest.kt` (3-mode reset and managed key coverage), `PrintSettingsToolsTest.kt` (`update_print_settings` Easy-Release apply, clear, and unsynced-spool handoff), and `OrcaAiAssistantTest.kt` (verify `"make supports easier to remove"` selects `update_print_settings` both with and without `hasParametricContext = true` and emits `VoiceHandoff.SupportInterface`).
    *   Wire `node tools/cross-platform/support-interface-vectors.mjs` and `node wasm/test_slice_support_interface.mjs` into `web/package.json`, `wasm/package.json`, and `scripts/quality.sh`.

#### 24. Maintained Documentation (`docs/engineering/project-contracts.md`, `docs/engineering/xr-and-ui.md`, `docs/engineering/native-core.md`, `GEMINI.md`) ([Modify]) and `docs/parity.md` ([Generated])
*   **Type / Scope**: Canonical Repository Docs (`GEMINI.md` self-update mandate)
*   **Proposed Changes**: Document `SAFE_KEYS` additions (`filament_is_support`, `filament_soluble`), `CommandBus::execute_batch` `batch_entry_snapshot` semantics, unified `tool_id + 1` BBS 3MF export projection + `filament.config` precedence + explicit `enable_prime_tower = "0"` isolation, `collect_used_filaments` and `RemovePhysicalFilament` support-slot rules, explicit operator-clicked single-slot adoption via `SyncPhysicalFilaments` in `xr-and-ui.md`, Web DOM / WebXR `XrSettingsPanel` / Android JNI / XR / MCP / Voice wiring in `native-core.md`, regenerated `docs/parity.md`, and record the `SAFE_KEYS`, sparse-to-dense 3MF export, and batch-entry `SettingsGuard` invariants in `GEMINI.md`.

*   **Phase 4 Checkpoint**:
    *   `node tools/cross-platform/android-strings.mjs && node tools/cross-platform/android-tokens.mjs`
    *   `./android/gradlew -p android :core-bridge:testDebugUnitTest :app:testDebugUnitTest --dependency-verification strict`
    *   `node wasm/test_slice_support_interface.mjs && npm --prefix wasm run verify:artifacts`
    *   `npm --prefix web run parity:report:check && ./scripts/quality.sh`

---

### Verification Plan

*   **Build & Regeneration Prerequisites**:
    *   `node tools/cross-platform/generate-project-intents.mjs --write`
    *   `node tools/cross-platform/generate-action-catalog.mjs --write && node tools/cross-platform/generate-project-jni.mjs --write`
    *   `node tools/cross-platform/preset-catalog-vectors.mjs --write && node tools/cross-platform/printer-tools-vectors.mjs --write && node tools/cross-platform/slice-preflight-vectors.mjs --write && node tools/cross-platform/wipe-tower-vectors.mjs --write && node tools/cross-platform/support-interface-vectors.mjs --write && node tools/cross-platform/action-capability-vectors.mjs --write`
    *   `python3 tools/cross-platform/build-wasm.py && python3 tools/cross-platform/build-wasm.py --project && python3 tools/cross-platform/build-wasm.py --printer && python3 tools/cross-platform/build-wasm.py --cad`
    *   `node tools/cross-platform/package-browser-core.mjs --write && node tools/cross-platform/package-browser-core.mjs --project --write && node tools/cross-platform/package-browser-core.mjs --printer --write && node tools/cross-platform/package-browser-core.mjs --cad --write`
    *   `npm --prefix web run l10n:sync && node tools/cross-platform/android-strings.mjs --write && node tools/cross-platform/android-tokens.mjs --write && npm --prefix web run parity:report`
    *   `python3 tools/cross-platform/build-android.py`
*   **Read-Only Verification Gates**:
    *   `node tools/cross-platform/generate-project-intents.mjs --check && node tools/cross-platform/generate-action-catalog.mjs --check && node tools/cross-platform/generate-project-jni.mjs --check`
    *   `node tools/cross-platform/preset-catalog-vectors.mjs && node tools/cross-platform/printer-tools-vectors.mjs && node tools/cross-platform/slice-preflight-vectors.mjs && node tools/cross-platform/wipe-tower-vectors.mjs && node tools/cross-platform/support-interface-vectors.mjs && node tools/cross-platform/action-capability-vectors.mjs`
    *   `node tools/cross-platform/android-strings.mjs && node tools/cross-platform/android-tokens.mjs`
    *   `npm --prefix web run settings:verify && npm --prefix web run l10n:verify && npm --prefix web run l10n:sweep && npm --prefix web run direction:check && npm --prefix web run size:check`
    *   `cargo test --manifest-path core/Cargo.toml --workspace`
    *   `python3 tools/cross-platform/verify-artifacts.py --wasm --project-wasm --printer-wasm --cad-wasm`
    *   `npm --prefix web run core:verify && node tools/cross-platform/project-wasm-test.mjs`
    *   `node wasm/test_slice_support_interface.mjs && npm --prefix wasm run verify:artifacts`
    *   `npm --prefix web run quality && npm --prefix web run parity:report:check`
    *   `./android/gradlew -p android :core-bridge:testDebugUnitTest :app:testDebugUnitTest --dependency-verification strict`
    *   `python3 tools/cross-platform/android-settings-smoke.py --serial <adb-serial>` and `python3 tools/cross-platform/android-prepare-smoke.py --serial <adb-serial>` (Android regression smoke gates on disk-backed AVD)
    *   `./scripts/quality.sh` (full repository gate exiting `0`)
*   **Manual / Hardware Qualification Gates (Tracked Separately, Kept Unchecked Until Verified on Hardware)**:
    *   Supervised Snapmaker U1 test prints validating PLA + `Snapmaker Breakaway Support For PLA @U1` and PLA + `Snapmaker PETG @U1` / `PETG HF` overhang separation, wipe-tower integrity, and thermal stability.
    *   Supervised Galaxy XR / Android XR spatial interaction verification for `SpatialInspector` 3-mode controls and `XrSpatialTokens.MinTouchTarget` ergonomics.

---

<!-- Provenance: Indicates initial structural drafting via EGM. -->

*Drafted with EGM*
