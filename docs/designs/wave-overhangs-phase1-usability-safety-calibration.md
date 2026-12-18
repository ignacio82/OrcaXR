# Wave Overhangs Usability, Safety, and Calibration (Phase 1)

*   **Author:** ignacio
*   **Status:** Proposed
*   **Date:** 2026-12-16

--------------------------------------------------------------------------------

## Overview

OrcaXR includes a port of `dennisklappe/OrcaSlicer-WaveOverhangs` v0.4.0 (`f6a901d57cd128c922c81591ceae4fd0b7cc5524`) inside its browser WASM slicer and Android native `libslic3r` engine. Wave Overhangs prints steep and horizontal overhangs as slow, heavily cooled rings expanding sideways from a supported edge into open air, reducing or eliminating physical support structures on compatible PLA parts.

Today, using Wave Overhangs is error-prone and difficult to inspect. Operators face 38 raw engine parameters with hazardous numeric defaults, inconsistent controls across Web DOM, Web XR, Android Compose, and Android MCP (Model Context Protocol), false warnings on multi-toolhead printers such as the Snapmaker U1, no post-slice confirmation that wave paths were emitted, and no structured calibration models to validate physical print quality before modifying C++ slicing logic.

This Phase 1 design addresses these six documented usability, hardware-safety, schema-duplication, diagnostic, and calibration-readiness defects in software—without editing or rebuilding C++ `libslic3r`—and supplies two deterministic test coupons so Phase 2 C++ engine changes are gated by physical Snapmaker U1 print evidence.

## The Problem

Wave Overhangs currently suffers from six software-verifiable failures across OrcaXR's surfaces:

1.  **Hazardous magic-number controls:** Seventeen engine parameters use a `passthrough` sentinel (`0` or `-1` meaning "use the normal printer/filament setting" or "disable this sub-feature", including `wave_overhang_minimum_width = 0` which currently lacks a passthrough marker). Stepping `wave_overhang_nozzle_temp` up once from its `0 °C` default writes `5 °C` (`M104 S5`), a cold-extrusion hazard. Stepping auxiliary or floor fan percentages up from `-1 %` by step `5` produces `4, 9, 14...`, and Android's numeric keyboard omits the minus key (`-`), trapping operators who try to restore `-1`. Corner taper enables without activating until two sibling parameters are raised above `0`, and `Floor layers = 0` means "none" while `Hilbert floor layer count = 0` directly below it means "all".
2.  **Default panel sprawl and cross-surface regressions:**
    *   Enabling Wave Overhangs immediately expands 5 of 8 groups (28 settings) on Web DOM and Android, while Web XR flattens all 38 rows into one list with no tooltips, a cycle button (`Smart ⌄`) disguised as a dropdown, and swallowed validation errors.
    *   Web DOM uses hover-only `title` attributes (inaccessible on touch and keyboard) and calls `replaceChildren()` on every edit, resetting keyboard focus and scroll position.
    *   Android's master help button has an empty TalkBack `contentDescription`, and three inert keys (`wave_overhang_min_angle` by design; `wave_overhang_seam_mode` and `wave_overhang_spacing_mode` left over from a removed upstream generator—stored by the engine but never read) sit inline inside active groups.
    *   The nozzle-bore flow guidance—where `0.15 mm³/mm` is the v0.4.0 baseline plastic volume per millimetre of wave line calibrated for a `0.4 mm` nozzle, scaling as `0.15 × (nozzle / 0.4)²`—is buried inside `Pattern` where operators with `0.6 mm` or `0.8 mm` nozzles miss it.
3.  **Multi-toolhead blind spots on Snapmaker U1 and disconnected printability guidance:** `waveNozzleDiameter` reads only `nozzle_diameter[0]` (0-based engine index `T0`, shown as 1-based `Toolhead 1` in UI) and `waveMaterialAssessment` scans the entire global `filament_type` list. On a 4-head Snapmaker U1 with PLA on Toolhead 1 (`T0`) and PETG on Toolhead 2 (`T1`, unused by the model), pure-PLA prints get false delamination warnings and non-`T0` toolheads get wrong flow guidance. Meanwhile, `orcaxr-project`'s overhang printability audit ignores `wave_overhangs`, continuing to require tree supports even when waves are enabled on compatible PLA.
4.  **Duplicated schema and buggy Android MCP / state synchronization:** The 38-key option table, validation bounds, and guidance logic are hand-duplicated across TypeScript (`waveOverhangs.ts`) and Kotlin (`WaveOverhangs.kt`), while `wasm/test_slice_wave_overhang.mjs` scrapes `waveOverhangs.ts` with a regular expression. On Android, `PrintSettingsTools.kt` exposes only 6 wave keys and silently discards invalid wave arguments without returning an error, `ProcessSettings.withoutOverrides` fails to clear wave keys during `reset_overrides`, and `ProjectModel.kt` never refreshes cached `waveSettings` after initial boot or workspace/MCP mutations.
5.  **Blind post-slice verification:** After slicing, operators cannot tell whether Wave Overhangs emitted paths, which Z layers contain wave lines, or why zero wave lines appeared (for example when `wave_overhangs_instead_of_bridges` is off on a flat span, `wave_overhang_min_length` filtered them out, or `wave_overhang_debug_gcode` was turned off).
6.  **No physical calibration baseline for Snapmaker U1:** Future C++ print-physics improvements (corner-taper flow scaling, moving mid-air `G4` dwells onto supported material, pre-cooling, or U1 presets) cannot be validated in code alone. Operators need deterministic, physically identifiable test coupons ready to slice and print on the Snapmaker U1 before paying a multi-target C++ rebuild cost.

## Goals

*   **Zero C++ engine rebuilds in Phase 1:** Ship all Phase 1 improvements without modifying `wasm/patches/snapmaker-fork-wasm-port.diff`, `slic3r.wasm`, Android native `libslic3r`, or `server/Dockerfile`, preserving exact upstream v0.4.0 defaults on imported `.3mf` projects when wave keys remain unset.
*   **Single machine-verified 38-key contract:** Replace hand-duplicated TS/Kotlin option metadata and regex test scraping with one text-free machine contract (`contracts/wave-overhangs.json`) verified automatically against patched `PrintConfig.cpp` and `wasm/test_slice_wave_overhang.mjs`, keeping localized copy in Web `t(...)` and Android `contracts/android-strings.json`.
*   **Sentinel-safe controls and progressive disclosure across Web DOM, Web XR, and Android:**
    *   Replace raw `0`/`-1` sentinel inputs with explicit `Auto / Normal` vs. `Custom` controls that initialize safe per-material starting values while serializing exact upstream wire values.
    *   Present 6 static essential controls by default with a single collapsed `Advanced` disclosure carrying an active-override count badge, promote non-`0.4 mm` nozzle-flow mismatches to card-level notices, and move the 3 inert keys to a conditional `Compatibility` footer shown only when overridden or inherited non-default.
    *   Fix Web DOM focus preservation and keyboard/touch `?` help disclosures, Web XR tooltips/groups/choice-picker/error-display, Android TalkBack labels, and honest gating for Hilbert (`Floor layers = 0`) and support-remaining (`enable_support = off`) controls.
*   **Accurate Snapmaker U1 multi-toolhead and printability guidance:** Resolve active nozzle diameters, filament families, and minimum safe nozzle temperatures over toolheads actually assigned to printable objects on the active plate (including painted facets, mixed filaments, and single-nozzle AMS/MMU profiles), and suppress redundant tree-support / support-interface remediations for compatible PLA in `core/crates/orcaxr-project/src/printability.rs` when `wave_overhangs` is enabled.
*   **Fail-closed Android MCP wave handling and live state refresh:** Fix silent invalid-input drops, wave reset omission, and stale `ProjectModel.waveSettings` state on Android, and add compact, atomically validated full-key wave support (`wave_overrides` map plus structured diagnostics under `"wave_overhangs_detail"` while preserving `"wave_overhangs": boolean`) without bloating LLM schemas with 38 top-level fields.
*   **Post-slice wave confirmation without changing the 20-role preview format:** Add a single `orcaxr_gcode::Session::wave_scan(&self)` query that checks the 64 KiB trailer first in O(1), displays wave path count and Z layer range (with jump-to-layer and one-click **Speed** preview mode) on Web DOM Preview and Android Preview, or surfaces explicit diagnostics when zero wave paths were emitted or `wave_overhang_debug_gcode` is off.
*   **Deterministic Snapmaker U1 calibration coupons without new CAD FFI:** Provide two watertight parametric test coupons (`screening` and `cantilever`) stored as validated static JSON recipes, evaluated through the existing `core-cad` `evaluate_recipe_json` path, and exposed via the Scene Add menu outside upstream `CalibMode` (OrcaXR's 11 upstream-parity calibration flows locked by `calibration:verify`).

## Non-Goals

*   **C++ `libslic3r` engine edits or rebuilds:** All C++ fixes—including `GCodeProcessor.cpp` (`case '4':` for `G4` dwell timing), multi-region floor handoff, spatial perimeter tagging, non-Hilbert floor speed/fan decoupling, `floor_speed_ramp` formula fixes, complete 38-key `WAVE_OVERHANG_CONFIG` (the engine's debug header block listing active wave parameters) dumps, and unconditional wave markers—are deferred to one batched Phase 2 shared-patch release after Snapmaker U1 calibration prints.
*   **Per-object, per-part, and height-range wave authoring:** Deferred to Phase 2 alongside C++ multi-region floor handoff fixes and provenance-locked `generate-scopes.mjs` overlays, because height-range wave scoping currently erases bottom shells above the wave in C++ and scope validators reject all 38 wave keys outside project scope.
*   **Docker native CLI (`SLIC3R_GUI=ON`, the native desktop/CLI build configuration) wave-overhang port:** External server wave slicing continues using `server/Dockerfile --target runtime-wasm` (`SLICER_ENGINE=wasm`) rather than maintaining a duplicated C++ wave patch in `server/patches/`.
*   **Browser WebMCP `PrintSettingsTools.ts` creation:** Browser WebMCP currently has no `PrintSettingsTools.ts`, while Android's `PrintSettingsTools.kt` owns 12 unrelated process settings (`brim_*`, `support_*`, `layer_height_mm`, etc.) plus `audit_printability`. Creating general Browser WebMCP print-settings tools belongs in its own dedicated PR rather than expanding Phase 1 scope.
*   **Expanding the pinned 20-role G-code preview catalog (`OXGP`, OrcaXR's binary preview packet format, and its `FilamentId = tool * 20 + role` encoding) or Web XR immersive preview banners:** Deferred to Phase 2 once the engine emits unconditional wave markers and authoritative engine wave summary metrics.
*   **Uncalibrated presets or speculative print-physics tuning:** No printer/material wave presets, corner-taper flow scaling, off-tip dwell parking, pre-cool waits, or `wave_overhang_min_angle` activation ship until physical Snapmaker U1 coupon prints prove improvement.
*   **Modifying mirrored vendor profiles or upstream `CalibMode`:** Mirrored profile leaves stay untouched and `calibrationFlows === 11` stays intact.

## Open Questions

None. All Phase 1 architectural decisions are locked into the Technical Plan below:

1.  **Contract consumption:** `contracts/wave-overhangs.json` generates static 38-key metadata tables into TypeScript, Kotlin, and Rust (`SAFE_KEYS`, the allowlist of profile keys safe to pass to the engine without full preset bundles), while TS and Kotlin run synchronous local wave evaluators locked by `testdata/cross-platform/wave-overhang-vectors.json` and consume active-plate toolheads from existing canonical `modelColorUsage` / `filaments::usage`.
2.  **Post-slice wave scan:** One `orcaxr_gcode::Session::wave_scan(&self)` method checks the 64 KiB `CONFIG_BLOCK` trailer first in O(1) and scans the already-sealed `Arc<[u16]>` source with zero extra file copies, leaving `contracts/gcode-metadata.json`, `Index` (the parsed G-code line/layer index), `Checkpoint` (incremental index recovery state), and the 20-role `OXGP` catalog unchanged.
3.  **Calibration coupon entry point:** Two static JSON recipes (`screening` and `cantilever`) evaluated through existing `core-cad` `evaluate_recipe_json` (`CadWorkerClient` / `CadEngineBridge`), exposed in the Scene Add menu (`add_wave_calibration_coupon`, outside `CalibMode`) via `ActionRegistry` (also callable by agents via existing `invoke_action`).

## Critical User Journeys (CUJs)

### CUJ 1: Safe First-Time Setup on a Multi-Toolhead Snapmaker U1

*   **Given:** An operator loads a PLA bracket onto a Snapmaker U1 configured with `0.4 mm` PLA on Toolhead 1 (`T0`), `0.6 mm` PETG on Toolhead 2 (`T1`, unused by the bracket), and `detect_overhang_wall` turned off.
*   **When:** The operator opens Wave Overhangs on Web DOM, Web XR, or Android and turns on `Use wave overhangs`.
*   **Then:**
    *   Only the 6 static essential controls expand; the single `Advanced` disclosure stays collapsed with no inline inert keys and no false PETG delamination warning for idle Toolhead 2.
    *   A top-level notice flags `detect_overhang_wall` off with a one-tap fix; `Support unfilled wave overhang areas` notes when global supports are off.
    *   If the operator assigns the bracket to the `0.6 mm` toolhead, a top-level card notice offers a one-tap nozzle-flow update (`0.34 mm³/mm`) without hunting inside collapsed groups.
    *   If the operator opens `Advanced` and switches `Nozzle temperature` from `Auto / Normal` to `Custom`, it initializes to a safe printing temperature at or above the active filament's `nozzle_temperature_range_low` (never `5 °C`); switching any fan override back to `Auto / Normal` restores `-1` on Android without requiring a minus key.

### CUJ 2: Inspecting an Imported Upstream v0.4.0 `.3mf` Project

*   **Given:** An operator imports an upstream `OrcaSlicer-WaveOverhangs` v0.4.0 `.3mf` project that sets `wave_overhangs = 1`, `wave_overhang_end_retract_length = 0.6`, and inert `wave_overhang_seam_mode = aligned`, leaving the other 35 keys unset.
*   **When:** The operator views the Wave Overhangs panel and slices the plate.
*   **Then:**
    *   Unset keys remain untouched and show `default` as their value source; no hidden preset values are written to overrides.
    *   The collapsed `Advanced` disclosure displays an active-override badge (`1 modified`) so `end_retract_length = 0.6` is not hidden silently, and `seam_mode` appears in a `Compatibility` footer marked inert with a one-tap clear button.
    *   Tapping `Reset` executes one canonical undoable command with an immediate Undo affordance so hidden Advanced overrides can be restored in one step without modal confirmation dialogs.

### CUJ 3: Verifying Wave Generation After Slicing

*   **Given:** An operator enables Wave Overhangs on a model with a flat bridge span while `wave_overhangs_instead_of_bridges` is off (or slices a cantilever shelf with `wave_overhang_debug_gcode` left on vs. turned off).
*   **When:** Slicing completes on Web DOM Preview or Android Preview (or a wave-enabled `.gcode` file is opened directly).
*   **Then:**
    *   On the cantilever shelf (`debug_gcode` on), Preview displays the **Wave Confirmation Banner** showing wave block count and Z layer range (for example, `Z 8.2 mm`), a **Jump to first wave layer** button, and a one-click **View in Speed mode** button where `2 mm/s` wave paths stand out visually.
    *   On the flat bridge span where zero wave paths were emitted, the **Wave Confirmation Banner** warns that zero wave paths were generated and lists the likely causes (`wave_overhangs_instead_of_bridges` off, `wave_overhang_min_length`, or overhang angle).
    *   When `wave_overhang_debug_gcode` is off, the **Wave Confirmation Banner** states that wave markers are disabled rather than claiming zero wave paths were emitted.

### CUJ 4: Configuring Wave Overhangs via Android MCP / On-Device AI

*   **Given:** An AI assistant or automation client calls `get_print_settings` or `update_print_settings` on Android MCP.
*   **When:** The client requests an out-of-range value (for example, `wave_overhang_fan_speed: 150`), passes the same key in both a top-level alias and `wave_overrides`, sets an inert key (`wave_overhang_min_angle: 60`), or calls `reset_overrides: true`.
*   **Then:**
    *   Out-of-range values and alias-vs-map conflicts fail atomically before mutating project state and return structured error details naming the key and valid engine bounds.
    *   Valid wave overrides via `wave_overrides` commit atomically, immediately update Android `ProjectModel.waveSettings`, and return `"wave_overhangs": true` alongside structured diagnostics (blockers, active-toolhead advisories, and `inert_warnings`) under `"wave_overhangs_detail"`.
    *   Calling `reset_overrides: true` clears all wave overrides alongside standard process overrides unless `reset_wave_overhangs: false` is explicitly passed, keeping `total_overrides_count` consistent.

### CUJ 5: Generating and Printing Snapmaker U1 Calibration Coupons

*   **Given:** The operator wants to test physical print quality on a Snapmaker U1 before approving Phase 2 C++ changes.
*   **When:** The operator triggers `Add -> Wave Overhangs Calibration Coupon` (`screening` or `cantilever`) on Web or Android.
*   **Then:**
    *   A watertight, bed-flat parametric test coupon (`screening` with 1 base notch, combining a cantilever shelf, 90° sharp corner, and flat bridge span; or isolated `cantilever` with 2 base notches for single-part thermal A/B testing) is added directly to the active plate without modifying upstream `CalibMode`.
    *   For compatible PLA objects without floating islands when `wave_overhangs` is enabled, the printability audit suppresses redundant `EnableSupports` and `ConfigureSupportInterface` remediations so `ready_to_slice` remains `true` for Snapmaker U1 A/B prints.

## Technical Plan (Architecture)

Phase 1 leaves the C++ `libslic3r` engine (`wasm/patches/snapmaker-fork-wasm-port.diff`, `slic3r.wasm`, Android native `libslic3r`, and Docker `server/`) untouched. Changes live in OrcaXR's machine contracts, build-time codegen, Rust crates (`orcaxr-project`, `orcaxr-gcode`, `orcaxr-wasm`, `orcaxr-android`), Web DOM/XR/Preview, and Android Compose/Preview/MCP layers.

*Convention:* Engine arrays use 0-based toolhead indices (`T0`–`T3`, `nozzle_diameter[0]`); UI labels display 1-based slots (`Toolhead 1`–`Toolhead 4`). `"Provenance"` refers exclusively to binary/artifact manifests (`wasm/artifact-provenance.json`, `pinnedEngineProvenance.ts`); per-option value origin uses `"value source"` (`override`, `inherited`, or `default`).

```mermaid
flowchart TD
  Contract["contracts/wave-overhangs.json (38 keys, bounds, sentinels, tiers)"]
  Parity["tools/parity/wave-config.mjs + wasm/test_slice_wave_overhang.mjs"]
  Gen["tools/cross-platform/generate-wave-overhangs.mjs"]
  CouponsJson["contracts/wave-coupons/*.recipe.json (screening, cantilever)"]

  Contract -->|verified against patched PrintConfig.cpp| Parity
  Contract --> Gen
  CouponsJson --> Gen

  Gen --> RustMeta["orcaxr-project: wave_overhangs/generated.rs + catalog SAFE_KEYS"]
  Gen --> TsMeta["web: waveOverhangsContract.ts + profileKeys.ts + waveCoupons.ts"]
  Gen --> KtMeta["android: WaveOverhangsContract.kt + WaveCoupons.kt"]

  RustMeta --> Printability["orcaxr-project: printability.rs audit_wire (wave-aware PLA suppression)"]
  Usage["Existing modelColorUsage / filaments::usage"] --> Printability
  Usage --> TsEval["web: waveOverhangsEvaluator.ts (text-free, vector-locked)"]
  Usage --> KtEval["android: WaveOverhangs.kt (vector-locked)"]

  TsMeta --> TsEval
  KtMeta --> KtEval
  Vectors["testdata/cross-platform/wave-overhang-vectors.json"] -.->|parity tests| TsEval
  Vectors -.->|parity tests| KtEval

  TsEval <-->|existing SetProjectSettingsOverrides| WebUI["Web DOM (WaveOverhangsPanel) + Web XR (XrWaveOverhangsPanel)"]
  KtEval <-->|existing ProjectWorkspace settings| AndroidUI["Android Compose (WaveOverhangsCard, ProjectModel) + Android MCP"]
  Printability --> WebUI
  Printability --> AndroidUI

  Slicer["Unchanged WASM / Android Native Slicer G-code"] --> GcodeSession["orcaxr-gcode: Session::wave_scan (64 KiB trailer-first O(1) check)"]
  GcodeSession -->|gcodePreview.worker.ts / ?previewCore=typescript fallback| WebPreview["Web DOM Preview Wave Confirmation Banner"]
  GcodeSession -->|public GcodeSession.waveScan()| AndroidPreview["Android Preview Wave Confirmation Banner"]

  TsMeta -->|existing evaluate_recipe_json| WebCad["core-cad WASM (CadWorkerClient) -> Add Menu"]
  KtMeta -->|existing nativeEvaluate| AndroidCad["Android CadEngineBridge -> Add Menu"]
```

### 1. Single Text-Free Machine Contract (`contracts/wave-overhangs.json`)

All 38 engine-defined Wave Overhangs parameters are declared once in `contracts/wave-overhangs.json` (modeled on `contracts/gcode-preview.json`), with zero English labels, tooltips, or sentences:

*   **Declarative option metadata:** Records each option's key, upstream `Tab.cpp` group, type, exact engine default, numeric bounds, step, unit, enum choices, prerequisite keys, inert flag, developer-only flag (`comDevelop` in `PrintConfig.cpp`), `passthrough` sentinel (including `wave_overhang_minimum_width = 0`), static `disclosureTier` (`essential`, `advanced`, or `compat`), and optional numeric `customInitial` for sentinel options needing a non-step starting value. Dynamic per-tool temperature floors are computed in code rather than encoded as JSON formula strings.
*   **Build-time codegen (`tools/cross-platform/generate-wave-overhangs.mjs`):**
    *   Generates static metadata tables for Rust (`orcaxr-project` `WAVE_OVERHANG_KEYS`), TypeScript (`web/src/settings/generated/waveOverhangsContract.ts` consumed by `web/src/slicer/profileKeys.ts` and the TS evaluator), and Kotlin (`WaveOverhangsContract.kt` consumed by `WaveOverhangs.kt`).
    *   Also embeds the two validated static calibration coupon JSON recipes (`contracts/wave-coupons/*.recipe.json`) into generated TS/Kotlin string constants so neither platform needs runtime asset fetching or new CAD FFI exports.
    *   Supports `--write` and `--check` in CI (`scripts/quality.sh` and `web/package.json`) so stale generated outputs fail builds immediately.
*   **Engine truth verification:**
    *   `tools/parity/wave-config.mjs` keeps its default `stdout` output (`readWaveConfig()`, consumed by `waveOverhangs.test.ts`) intact and never skips on clean clones (per `docs/engineering/slicing.md`). Parity verification compares `contracts/wave-overhangs.json` directly against patched `PrintConfig.cpp` (base commit `761718a5eaf6f52b818af236653f3807d091a613` + `wasm/patches/snapmaker-fork-wasm-port.diff`) for keys, defaults, bounds, and `comDevelop`.
    *   `wasm/test_slice_wave_overhang.mjs` loads `contracts/wave-overhangs.json` directly instead of regex-scraping `waveOverhangs.ts`.
*   **Localization separation:** Web keeps static literal `t('settings.wave.*', '...')` calls inside the lazy UI presentation module (`web/src/settings/waveOverhangs.ts`), while Android keeps `R.string.wave_*` / `R.plurals.*` verified verbatim against `web/public/l10n/en.json` via `tools/cross-platform/android-strings.mjs`.

### 2. Synchronous Local Evaluators, Multi-Toolhead Resolution, and Hardware Safety

Rather than adding UI ViewModel wire structs to `contracts/project-intents.json`, push channels, or async stepper queues, Web and Android each run a pure, synchronous evaluator backed by the generated 38-key contract and locked identically by `testdata/cross-platform/wave-overhang-vectors.json`.

*   **Module boundary on Web (`architecture:check` & `size:check`):**
    *   `web/src/settings/generated/waveOverhangsContract.ts` (generated metadata, text-free).
    *   `web/src/settings/waveOverhangsProject.ts` (text-free project/plate predicates in the main bundle).
    *   `web/src/settings/waveOverhangsEvaluator.ts` (text-free resolver and fail-closed mutator, zero `l10n` imports).
    *   `web/src/settings/waveOverhangs.ts` (lazy UI presentation module owning all static literal `t(...)` labels, tooltips, and notice copy).
*   **Active-plate multi-toolhead resolution (Snapmaker U1 fix):**
    *   Reuses existing canonical filament usage (`orcaxr_project::filaments::usage` in Rust, `web/src/project/filaments/colorUsage.ts` on Web, and existing `ProjectWorkspace.modelColorUsage(ModelColorScope.Plate(activePlateId))` on Android) filtered to printable objects on the active plate.
    *   Captures object/volume assignments, painted facets (`annotations.color` / `refinement.color`), `MixedFilament` constituent physical toolheads, and 1-based `wall_filament` inheritance, falling back to `[0]` when no printable objects are placed.
    *   Clamps `nozzle_diameter` lookup to index `0` when `nozzle_diameter.len() == 1` on single-extruder AMS/MMU profiles.
    *   Evaluates `waveMaterialAssessment` over active toolheads only, tagging each warning with its 1-based toolhead slot and material family.
    *   When all active toolheads share one nozzle bore other than `0.4 mm`, promotes a card-level `nozzle-flow-mismatch` notice with a one-tap `use-nozzle-flow` fix; when active toolheads mix nozzle bores (for example, `0.4 mm` + `0.6 mm`), emits a separate advisory `mixed-nozzle-bores` notice listing per-toolhead bores and flows with no single-value one-tap fix.
*   **Sentinel-safe editing, hardware-safe nozzle temperature, and evaluator correctness:**
    *   Every `passthrough` option exposes an `autoMode` boolean derived from `value == passthrough` while serializing exact upstream wire values (`0` or `-1`).
    *   **Dynamic per-tool nozzle-temperature safety:** Derives the minimum safe temperature floor per active tool from `max(150, nozzle_temperature_range_low[tool])` (protecting PETG, ABS/ASA, and PC/PA from cold extrusion). Switching `wave_overhang_nozzle_temp` to `Custom` initializes deterministically from the lowest active filament printing temperature minus `15 °C`, clamped to `[minSafeTemp, 350]` (fallback `195 °C`). Manual input below `minSafeTemp` emits a `nozzle-temp-too-low` warning. Because `wave_overhang_nozzle_temp` is a single global scalar, enabling a custom temperature when active toolheads have disjoint or `> 15 °C` divergent printing temperatures emits a card-level `multi-material-nozzle-temp` warning.
    *   **Uniform sentinel activation and stepping:** Fan (`-1`) and speed (`0`) passthrough controls initialize to safe non-zero defaults (`100 %` / `50 %` fans; `25 mm/s` speeds), while remaining minor `0`-passthrough options fall back uniformly to `engineDefault` (if non-passthrough, such as `minimum_width = 0.7`) or `max(min, step)`. Stepping up from `-1` snaps onto `0, 5, 10...`; stepping down to `passthrough` enters `Auto / Normal`; stepping up `nozzle_temp` from `Auto / Normal` triggers `setCustom`.
    *   **Inherited-value preservation:** Clearing an override in `use-nozzle-flow` or `setAuto` removes the project override key only when `inheritedValue == targetValue`; otherwise it writes `targetValue` explicitly so a non-default inherited preset value is not restored unexpectedly.
    *   **Honest gating and imported-scope awareness:**
        *   Options report `!applies` when the master switch or a prerequisite is off, and `rejected` when a stored value fails engine type or range checks (falling back to `engineDefault` for display while surfacing the invalid raw value).
        *   Any key matching `wave_overhang*` or `support_remaining_areas_after_wave_overhangs` outside the 38 contract keys is flagged as an unknown key (retired generators or older ports).
        *   Disables and annotates `wave_overhang_floor_use_hilbert` and floor sub-options whenever `wave_overhang_floor_layers == 0`.
        *   Annotates `support_remaining_areas_after_wave_overhangs` when `enable_support` is off (`supports-disabled-info`).
        *   Gates `nothing-to-ramp` on `(!hilbertEnabled || floorPrintSpeed == 0) && floorPerimeterSpeed == 0` because v0.4.0 ignores `floor_print_speed` when Hilbert floor is off.
        *   Emits a read-only `scoped-wave-overrides-present` notice when an imported `.3mf` enables `wave_overhangs` at object, part, or height-range scope while project-level `wave_overhangs` is off.
        *   Computes `advancedOverrideCount` and `compatOverrideKeys` so collapsed views never hide active overrides.
    *   **Fail-closed mutations:** Mutations commit through existing canonical settings commands (`SetProjectSettingsOverrides` on Web; `ProjectWorkspace` settings mutations on Android), rejecting unknown keys, type errors, or out-of-range values before committing state.

### 3. Printability Audit Integration (`core/crates/orcaxr-project/src/printability.rs`)

Extend `audit_wire` in `printability.rs` to check resolved `wave_overhangs` on the active plate directly:

*   When `wave_overhangs == true` on the active plate:
    *   For compatible **PLA** objects with zero floating islands, suppress both generic `EnableSupports` and `ConfigureSupportInterface` remediations so `ready_to_slice` remains `true` without conflicting support overrides and with zero wire-protocol schema changes.
    *   Preserve all floating-part and bed-adhesion checks intact.
    *   For **non-PLA** primary filaments (or when `wave_overhangs` is off), keep existing `EnableSupports` and `ConfigureSupportInterface` remediations unchanged.
*   Existing non-wave printability test vectors remain unchanged.

### 4. Cross-Surface UX & Safety Redesign (Web DOM, Web XR, Android Compose)

Web DOM, Web XR, and Android Compose share one consistent hierarchy driven by the same contract rules and platform-native controls:

*   **Progressive hierarchy:**
    1.  **Card header and notices:** Master toggle (`Use wave overhangs`), card-level notices (blocking notices such as `detect_overhang_wall` off, `0` walls, spiral vase; active-toolhead material warnings with 1-based toolhead slot; `nozzle-flow-mismatch` with one-tap fix or `mixed-nozzle-bores` advisory; `multi-material-nozzle-temp` warning; `scoped-wave-overrides-present` read-only notice; and unknown keys), plus a `Reset` button executing one canonical undoable command paired with an Undo toast (no modal confirmation dialogs).
    2.  **Six static essential controls (visible when enabled):** `Use wave overhangs instead of bridges`, `Support unfilled wave overhang areas`, `Wave print speed`, `Wave flow` (paired with plain-language cue `"Plastic per mm of line"`), `Floor layers`, and `Anti-warp floor pattern (Hilbert curve)` (disabled with explanation when `Floor layers = 0`). Making `Wave flow` statically essential eliminates row teleportation and keeps `advancedOverrideCount` unambiguous.
    3.  **Single collapsed `Advanced` disclosure:** Header shows `"Advanced"` plus `"N modified"` badge whenever any hidden Advanced key carries a project override or warning. Inside, options stay grouped in upstream `Tab.cpp` page order (keeping `wave_overhang_min_new_area` in `pattern` with a developer badge) with `Auto / Normal` vs. `Custom` segmented chips for all 17 `passthrough` parameters.
    4.  **Conditional `Compatibility` footer:** Rendered only when an imported project or profile sets one of the 3 inert keys (`wave_overhang_min_angle`, `wave_overhang_seam_mode`, `wave_overhang_spacing_mode`), showing its stored value, why v0.4.0 ignores it, and a one-tap clear button.
*   **Phase 1 tooltip clarifications:** Update tooltips on Web and Android for `wave_overhang_nozzle_temp` (single global scalar across active toolheads + filament minimum temperature floor), `wave_overhang_min_wave_time` (nozzle pauses mid-air at wave tip during `G4` dwell and dwell time is omitted from preview ETA in v0.4.0), and `wave_overhang_corner_taper_enable` / `wave_overhang_line_spacing_corner` (v0.4.0 keeps full wave flow under tighter corner spacing, increasing local plastic volume).
*   **Platform-specific engineering fixes:**
    *   **Web DOM (`WaveOverhangsPanel.ts`):** Static-mount the 38 rows once and update values, notices, badges, and disabled states in place via a `Map<string, RowRefs>` instead of calling `root.replaceChildren()` on every edit, preserving keyboard focus and scroll position; replace hover-only `title` attributes with explicit keyboard/touch `?` disclosure buttons; keep all CSS logical (`direction:check` and `test:pseudo` `en-XA`/`ar-XB`).
    *   **Web XR (`XrWaveOverhangsPanel.ts`):** Render Essential controls open and a single collapsed `Advanced` disclosure (with grouped subsections inside and `"N modified"` badge), inline expandable `?` help row + concise About card, an explicit inline choice selector replacing the misleading `Smart ⌄` direct-mutating button, and visible inline error banner rendering instead of empty `catch` blocks.
    *   **Android Compose (`WaveOverhangsCard.kt`, `ProjectModel.kt`, `ProcessSettings.kt`):** Collapse `Advanced` by default behind one disclosure with `"N modified"` badge; render `Auto / Normal` vs. `Custom` chips on all 17 sentinel rows and disable `−`/`+` steppers at option bounds; supply a real TalkBack `contentDescription` on the master `?` button; preserve or extract `internal object MiniJson` used by `ProcessSettings.kt`; invoke `refreshWaveSettings()` on both initial boot and every workspace mutation in `ProjectModel.kt`; and update `ProcessSettings.withoutOverrides` to clear wave overrides unless explicitly preserved.

### 5. Fail-Closed Android MCP Wave Support (`PrintSettingsTools.kt`)

Android's existing `PrintSettingsTools.kt` is fixed in Phase 1 while Browser WebMCP `PrintSettingsTools.ts` is deferred to its own PR:

*   **Backward-compatible `get_print_settings`:** Preserves `"wave_overhangs": boolean` for existing callers and adds `"wave_overhangs_detail"` containing active overrides, essential resolved values, structured `notices` (codes, active-toolhead advisories, available fixes), and `inert_overrides`.
*   **Compact, atomically validated `update_print_settings`:** Keeps the 6 existing top-level wave keys (`wave_overhangs`, `wave_overhang_pattern`, `wave_overhang_print_speed`, `wave_overhang_flow_mm3_per_mm`, `wave_overhang_floor_layers`, `wave_overhang_floor_use_hilbert`) as aliases, adds a compact `wave_overrides` map (accepting any of the 38 keys with typed values or `null` to clear) and `reset_wave_overhangs: boolean`, and validates the entire wave payload atomically before committing.
*   **Conflict and reset rules:** Passing the same wave key in both a top-level alias and `wave_overrides` fails closed with an explicit conflict error. Unknown keys, type mismatches, or out-of-range values abort the call with structured diagnostics (`key`, `code`, `min`, `max`, `choices`). Valid writes to inert keys succeed with explicit `inert_warnings`. Passing `reset_wave_overhangs: true` with explicit overrides in the same call clears all wave keys first and then applies the supplied overrides; `reset_overrides: true` clears wave overrides unless `reset_wave_overhangs: false` is set. Unrelated non-wave `coerceIn` arguments remain untouched.

### 6. Opt-In Post-Slice Wave Scanner (`orcaxr_gcode::Session::wave_scan`)

Instead of passing up-to-256 MiB contiguous byte arrays across WASM/JNI or adding a separate streaming state machine, wave confirmation reuses the already-bounded `orcaxr_gcode::Session`:

*   **Single session method (`orcaxr-gcode/src/wave_scan.rs` + `session.rs`):**
    *   Adds `Session::wave_scan(&self) -> Result<String, SessionError>` mirroring `Session::summary(&self)` over the session's already-sealed `Arc<[u16]>` source and `Cancellation` token—zero extra file allocations or FFI byte copies.
    *   **64 KiB trailer-first O(1) fast path:** Inspects the final 64 KiB `CONFIG_BLOCK` trailer first (reusing `artifact.rs` trailer helpers) for `; wave_overhangs =` and `; wave_overhang_debug_gcode =`. When `; wave_overhangs = 1` is absent, returns `{ active: false }` immediately without scanning the file body. This guarantees near-zero overhead on non-wave files, eliminates multi-plate gating bugs, and works automatically for directly opened `.gcode` files.
    *   **Accurate body scan when active:** Tracks 1-based layer counter on `;LAYER_CHANGE` and `; CHANGE_LAYER`, Z height on `;Z:<float>`, extrusion state across `M82` (absolute), `M83` (relative), and `G92 E`, and `; WAVE_OVERHANG_START` .. `; WAVE_OVERHANG_END` blocks containing at least one extruding `G1`/`G2`/`G3` move (`delta_e > 0` with `X` or `Y` displacement, ignoring pure unretracts and travel-only blocks).
    *   Never modifies `contracts/gcode-metadata.json`, `contracts/gcode-preview.json`, `Index`, `Checkpoint`, or the 20-role `OXGP` catalog.
*   **Web and Android integration:**
    *   **Web:** Exposed via `orcaxr-wasm` inside `web/src/slicer/gcodePreview.worker.ts` (`RustGcodePreview.ts` / `WorkerGcodePreviewSession.ts`), with a matching pure-TS fallback invoked only under the G-code preview rollback flag (`?previewCore=typescript`).
    *   **Android:** Exposed on public `GcodeSession` in `:core-bridge` (not `internal object GcodeSummary`) and queried by `PreviewModel.kt` after a G-code session seals.
*   **Wave Confirmation Banner (Web DOM Preview & Android Preview):**
    *   Renders a compact, dismissible banner above the layer scrubber whenever `active == true`:
        *   **Markers disabled (`debugMarkersDisabled == true`):** Info state explaining that `wave_overhang_debug_gcode` is off so wave paths cannot be verified in preview.
        *   **Zero waves (`waveBlockCount == 0`):** Warning state (*"0 wave paths generated"*) listing the three common causes (`wave_overhangs_instead_of_bridges` off, `wave_overhang_min_length`, or overhang angle).
        *   **Waves detected (`waveBlockCount > 0`):** Confirmation state (*"`N` wave paths across `K` layers (`Z a–b mm`)"*) with **Jump to first wave layer** (calling Preview's existing layer-selection handler) and **View in Speed mode** (switching the existing preview color mode to `Speed`).
    *   Web XR immersive preview banner rendering is deferred to Phase 2.

### 7. Deterministic Snapmaker U1 Calibration Coupons (2 Static JSON Recipes via Existing `core-cad`)

*   **Two static parametric JSON recipes (`contracts/wave-coupons/`):**
    *   Conform to `contracts/parametric-recipe.schema.json` using existing `box` / `extrude` / `transform` / `boolean` ops, sitting flat on `Z = 0` as watertight 2-manifold meshes with simple geometric base notches (no bespoke CSG font renderer and low boolean depth):
        1.  `screening` (1 base notch): Combined ~15-minute Snapmaker U1 screening coupon pairing a horizontal cantilever shelf, a 90° sharp convex overhang corner, and a flat bridge span on one base.
        2.  `cantilever` (2 base notches): Isolated horizontal cantilever shelf for clean single-part thermal/layer-time A/B tests without multi-feature cooling interference.
    *   Embedded into generated TS/Kotlin string constants by `generate-wave-overhangs.mjs` and evaluated through the existing `evaluate_recipe_json` pipeline (`CadWorkerClient` on Web; `CadEngineBridge` on Android)—requiring zero new `core-cad` WASM or JNI exports.
    *   Committed through canonical model commit as standard parametric `ProjectObject`s (retaining inline `extension_data` recipe persistence so operators can inspect or adjust parameters later).
*   **Single canonical entry point (`add_wave_calibration_coupon`):**
    *   Registered in `ActionRegistry` (`web/src/actions/groups/scene.ts`, `ActionContext.ts`, `CapabilityEvidence.ts` under `P8.3`), the Web/XR Scene Add menu, and Android `ProjectEditing.CALIBRATION_MODELS` (`AppActions`, `ActionTexts.kt`, `tools/cross-platform/android-tokens.mjs` -> `OrcaActionGlyphs.kt`), outside upstream `CalibMode` (`calibrationFlows === 11` unchanged).
    *   Protected by one `ActionRegistry` availability rule that disables the action with a clear reason when `core-cad` is unavailable (`?parametric=off`, `?project-core=typescript`, or offline with uncached lazy `core-cad` WASM).
    *   Agents can invoke coupon creation through existing `invoke_action` (or `model_draft` / `model_commit`) without adding a 6th single-purpose modeling MCP tool.

## Alternatives Considered

### Alternative A: Rust Runtime UI ViewModel Evaluator Over `contracts/project-intents.json`

*   **Pros:** Centralizes runtime evaluation in `orcaxr-project` so Android and standard browser sessions execute one Rust evaluator.
*   **Cons:** Browser rollback (`?project-core=typescript` and `FeatureInitializationRegistry.degrade`, which falls back to TypeScript when a WASM core fails to initialize) still requires a full TypeScript evaluator—so two evaluators remain either way. Shipping a Rust UI ViewModel additionally adds 7 UI-shaped presentation structs into the canonical project command protocol (`contracts/project-intents.json`), new WASM worker and Android JNI RPCs, async loading placeholders (`EMPTY_WAVE_STATE`), and two-hop stale-guard stepper races on rapid clicks.
*   **Reason for Rejection:** Build-time codegen from `contracts/wave-overhangs.json` into TS/Kotlin/Rust plus existing canonical `modelColorUsage` / `filaments::usage` and shared cross-platform vectors (`wave-overhang-vectors.json`) achieves single-contract parity with synchronous local UI, zero protocol pollution, and zero async stepper races.

### Alternative B: Ship C++ `libslic3r` Bugfixes and a Native Docker CLI (`SLIC3R_GUI=ON`) Wave Port in Phase 1

*   **Pros:** Addresses `tag_wave_overhang_perimeters` whole-layer slowdown, non-Hilbert floor overrides, and native Docker CLI parity immediately.
*   **Cons:**
    *   Modifying `wasm/patches/snapmaker-fork-wasm-port.diff` triggers a 6-target rebuild and provenance cascade (Emscripten 6.0.2 WASM, both Android native ABIs at 245 build steps each, the JNI engine adapter, all 11 Android emulator fixture references, and Docker `orca-build`).
    *   Splitting closed `ExtrusionLoop`s is a print-physics change requiring physical test prints; decoupling floor overrides from Hilbert alters existing saved `.3mf` outputs.
    *   `server/Dockerfile` already ships `--target runtime-wasm` (`SLICER_ENGINE=wasm`) with Wave Overhangs support; native CLI compiles `SLIC3R_GUI=ON` (untested against the wave patch), and bumping `cliPatches` (the external CLI patch attestation field in `pinnedEngineProvenance.ts`) rejects existing deployed CLI containers for all prints.
*   **Reason for Rejection:** Phase 1 stays software-verifiable without paying a multi-target C++ rebuild cost before Snapmaker U1 physical prints establish which engine changes improve real parts. All C++ changes batch into one shared-patch Phase 2 release.

### Alternative C: Unlock Per-Object, Per-Part, and Height-Range Wave Authoring in Phase 1 UI Panels

*   **Pros:** Lets operators restrict waves to specific objects or overhang Z-bands immediately.
*   **Cons:** Both `tools/settings-schema/generate-scopes.mjs` and `SetScopedOverridesCommand` reject all 38 wave keys outside project scope. In the current C++ engine, scoping `wave_overhangs` to a height range causes `detect_surfaces_type()` to stamp shadows into the non-wave region above, erasing normal `bottom_shell_layers` while `apply_wave_overhang_floor_layer_authority()` and `Fill.cpp` skip the upper region—dropping sparse infill onto bare wave strands. Adding target pickers inside the three wave panels would also create competing settings surfaces alongside `ScopedSettingsPanel`, `ScopedSettingsStepper`, and `SettingsShell`.
*   **Reason for Rejection:** Unlocking height-range or per-part wave UI before fixing C++ multi-region floor handoff would produce failed prints. Deferred to Phase 2 alongside C++ region isolation, provenance-locked scope overlays, and integration into existing scoped-settings inspectors.

### Alternative D: Add a 21st `"Wave overhang"` Preview Role or Standalone Byte-Array G-Code Scan FFI

*   **Pros:** A 21st role renders wave paths in a dedicated legend color; a standalone byte-array function avoids touching `orcaxr_gcode::Session`.
*   **Cons:** `; WAVE_OVERHANG_START/END` disappear whenever `wave_overhang_debug_gcode = 0`; the 20-role `OXGP` catalog and `FilamentId = tool * 20 + role` encoding are hardcoded across `contracts/gcode-preview.json`, `preview.rs`, `GcodePreviewModel.ts`, and Android JNI; and passing up-to-256 MiB contiguous `bytes` across WASM/JNI breaks `PreviewModel.kt`'s chunked OOM guard.
*   **Reason for Rejection:** `orcaxr_gcode::Session::wave_scan(&self)` reuses the already-bounded `Arc<[u16]>` source with a 64 KiB trailer-first O(1) check, zero extra file copies, and zero changes to `gcode-metadata.json`, `Index`, `Checkpoint`, or the 20-role `OXGP` catalog.

### Alternative E: Expose All 38 Wave Keys as Flat Top-Level MCP Properties or Build Full Browser WebMCP `PrintSettingsTools.ts` in Phase 1

*   **Pros:** Flat properties mirror every engine key at top level; building Browser WebMCP `PrintSettingsTools.ts` now creates immediate cross-platform MCP parity.
*   **Cons:** Thirty-eight flat top-level fields bloat schemas sent to LLMs and on-device voice models (Gemma / Gemini Nano), and Android's `PrintSettingsTools.kt` owns 12 non-wave process settings plus `audit_printability` that are unrelated to Wave Overhangs.
*   **Reason for Rejection:** Fixing Android's existing `PrintSettingsTools.kt` with 6 backward-compatible top-level aliases + compact `wave_overrides` map + `"wave_overhangs_detail"` resolves Android's wave bugs without breaking callers or dragging 12 unrelated settings into Phase 1. Browser WebMCP `PrintSettingsTools.ts` belongs in its own PR.

### Alternative F: Build 6 Embossed Coupons With Custom CSG Font Rendering Across 3 Panels and a 6th MCP Tool (or Inside `CalibMode`)

*   **Pros:** Provides every specialized test geometry upfront and embeds coupon generation inside settings cards and MCP.
*   **Cons:** `web/scripts/generate-calibration-inventory.mjs` (`calibration:verify`) locks `CalibMode` at `calibrationFlows === 11`. Building 6 presets × 3 variants, a custom CSG stroke-font engine (risking `max_boolean_depth = 16`), new `core-cad` WASM/JNI FFI exports, settings-card geometry controls, and a 6th MCP tool adds four layers of plumbing before printing a single U1 test part.
*   **Reason for Rejection:** Two static JSON recipes (`screening` and `cantilever`) with simple base notches, evaluated through existing `evaluate_recipe_json` and exposed in the Scene Add menu (`add_wave_calibration_coupon`), deliver immediate U1 test models with zero new CAD FFI exports and zero MCP schema bloat.

### Alternative G: Move Localized UI Labels, Tooltips, and Guidance Prose Into Rust

*   **Pros:** Co-locates strings with option metadata in `orcaxr-project`.
*   **Cons:** Violates `web/scripts/generate-messages.mjs` (AST-requires static literal `t('id', 'English')` calls), violates `architecture:check` (`web/src/project/` cannot import `src/l10n/`), breaks `tools/cross-platform/android-strings.mjs`, and pushes localized text into the main bundle (`size:check`).
*   **Reason for Rejection:** Machine contracts and Rust crates remain text-free, while Web `t(...)` and Android `R.string.*` own all localized copy.

--------------------------------------------------------------------------------

## Non-Functional Requirements

*   **Bundle Size & Memory Budgets:**
    *   `web/src/settings/waveOverhangsProject.ts` and `web/src/settings/waveOverhangsEvaluator.ts` remain text-free and independent of `web/src/l10n/` so `npm --prefix web run size:check` stays within `main <= 2,400,000` B and `jsTotal <= 11,050,000` B.
    *   Rebuilt browser WASM bundles (`core`, `core-project`, `core-printer`, and untouched `core-cad < 4 MiB`, excluded from Workbox precache; `core-project < 12 MiB`) must pass `npm --prefix web run core:verify` (`package-browser-core.mjs`).
    *   `orcaxr_gcode::Session::wave_scan(&self)` operates over the session's existing sealed `Arc<[u16]>` source with O(1) auxiliary working memory and cooperative `Cancellation` (zero full-file buffer duplication).
*   **Performance & Latency:**
    *   Non-wave G-code files exit `Session::wave_scan(&self)` in O(1) after checking the final 64 KiB `CONFIG_BLOCK` trailer for `; wave_overhangs = 1`.
    *   `WaveOverhangsPanel.ts` mounts the 38 static rows once and updates values, notices, badges, and disabled states in place via `Map<string, RowRefs>`, preserving keyboard focus and scroll position across edits.
    *   Static JSON coupon evaluation completes deterministically within `orcaxr-cad`'s `EvaluationBudget` (node, triangle, memory, and time caps) and never instantiates the ~256 MB C++ WASM slicer.
*   **Localization, Accessibility & RTL:**
    *   All new and modified Web copy uses static literal `t(...)` calls verified by `l10n:verify` and `l10n:sweep`; all CSS uses logical properties verified by `direction:check` and `test:pseudo` (`en-XA` + `ar-XB`).
    *   All Android strings register in `contracts/android-strings.json` and regenerate via `node tools/cross-platform/android-strings.mjs --write`, with non-empty TalkBack `contentDescription` on all icon buttons.
*   **Security, Input Validation & Hardware Safety:**
    *   Web/Android wave mutators and Android MCP `PrintSettingsTools.kt` validate every key against the generated 38-key contract and reject unknown keys, alias-vs-map conflicts, type errors, or out-of-range values atomically—never clamping silently and never silently discarding invalid MCP inputs.
    *   Activating `Custom` on `wave_overhang_nozzle_temp` initializes to a safe printing temperature (`>= max(150, nozzle_temperature_range_low[tool])`) so stepping from `Auto / Normal` cannot emit `M104 S5`. Manual input below that floor displays a `nozzle-temp-too-low` warning.
*   **Rollout, Compatibility & Rollback:**
    *   Leaving C++ `libslic3r`, `wasm/artifact-provenance.json`, `pinnedEngineProvenance.ts` (browser/server engine version attestation), and `server/` unchanged preserves existing browser WASM, Android native engine, and external Docker CLI deployments.
    *   Imported upstream v0.4.0 `.3mf` files retain exact unset engine defaults and identical G-code output when all wave keys remain unset.
    *   Browser `?project-core=typescript`, `?previewCore=typescript`, and `FeatureInitializationRegistry.degrade` continue working via the contract-generated TS evaluator and TS preview wave scanner, locked by shared cross-platform vector tests.
    *   Rebuilt Rust WASM bundles and Android JNI (`liborcaxr_android.so`) must rebuild under pinned Rust `1.94.1` and `wasm-bindgen-cli 0.2.129` and pass `npm --prefix web run core:verify` and `python3 tools/cross-platform/verify-artifacts.py --wasm --project-wasm --printer-wasm --cad-wasm`.

## Risks & Mitigations

| Risk | Impact | Mitigation |
| --- | --- | --- |
| Single global scalar `wave_overhang_nozzle_temp` on multi-material Snapmaker U1 plates (e.g., PLA + PETG) | Cold extrusion/jamming on the hotter filament or overheating/ooze on the cooler filament | Derive `minSafeTemp = max(150, max nozzle_temperature_range_low[tool])` across active toolheads, clamp `customInitial` to `[minSafeTemp, 350]`, and emit a card-level `multi-material-nozzle-temp` warning whenever active toolheads diverge by `> 15 °C` or have disjoint temperature ranges. |
| Behavioral drift between TypeScript (`waveOverhangsEvaluator.ts`) and Kotlin (`WaveOverhangs.kt`) evaluators | Divergent notices, stepping, or validation errors across Web and Android | Generate all 38 option descriptors from one `contracts/wave-overhangs.json` and replay one shared fixture suite (`testdata/cross-platform/wave-overhang-vectors.json`) in both `node:test` and JUnit `:app:testDebugUnitTest`. |
| Memory spikes or UI stalls scanning large (`> 100 MiB`) G-code files in Preview | OOM crash on Android or sluggish Web preview load | Run `Session::wave_scan(&self)` over the session's already-sealed `Arc<[u16]>` source with cooperative `Cancellation` and a 64 KiB trailer-first O(1) check that skips scanning non-wave files completely. |
| `core-cad` unavailable (`?parametric=off`, `?project-core=typescript`, or offline uncached lazy WASM) when triggering calibration coupons | Broken Add menu action or unhandled worker failure | Gate `add_wave_calibration_coupon` with one `ActionRegistry` availability predicate disabling the action with an explicit user-facing reason whenever `core-cad` cannot load. |
| Imported upstream `.3mf` enables `wave_overhangs` at object, part, or height-range scope while project-level is off | Operator sees Wave Overhangs OFF in the card even though slicing runs waves | Detect non-project scoped `wave_overhangs = 1` entries and render a read-only `scoped-wave-overrides-present` card notice while preserving imported values losslessly. |

--------------------------------------------------------------------------------

## Additional Resources

*   [project-contracts.md](../engineering/project-contracts.md) — Wave Overhangs v0.4.0 port contract, localization seam, and RTL gates
*   [slicing.md](../engineering/slicing.md) — Engine provenance, WASM memory budgets, and Android native engine rules
*   [native-core.md](../engineering/native-core.md) — Android `WaveOverhangsCard` and Rust core integration baseline
*   [README-snapmaker.md](../../wasm/patches/README-snapmaker.md) — Snapmaker v2.3.5 + Wave Overhangs v0.4.0 (`f6a901d57cd128c922c81591ceae4fd0b7cc5524`) port details

## Future Improvements

*   **Phase 2 (Batched C++ `libslic3r` Patch — Gated by Snapmaker U1 Coupon Prints):** Fix `GCodeProcessor.cpp` `case '4':` dwell ETA accounting; isolate multi-region floor handoff so per-object/height-range wave scoping becomes safe; decouple non-Hilbert floor overrides and fix `floor_speed_ramp` formulas; emit complete 38-key `WAVE_OVERHANG_CONFIG` and unconditional wave markers; evaluate spatial perimeter slowdown, off-tip dwell parking, pre-cool, corner-taper flow scaling, and U1 presets based strictly on physical coupon results; add the 21st `OXGP` preview role and Web XR preview banner once engine markers are unconditional.
*   **Dedicated Browser WebMCP `PrintSettingsTools.ts` PR:** Implement full process-settings parity (`brim_*`, `support_*`, `layer_height_mm`, `audit_printability`, and wave settings) routed through `ActionRegistry`.
*   **Additional Calibration Coupons:** Add specialized slope (`50°–80°`) or thick-cap floor coupons as pure static JSON files under `contracts/wave-coupons/` if U1 prints of `screening` and `cantilever` show gaps.

--------------------------------------------------------------------------------

## Detailed Implementation Plan

Work is sequenced into five buildable, independently verifiable phases (Phases A–E). Each phase leaves the repository compiling and passing its checkpoint tests before starting the next phase.

### Complete 38-Key Contract Specification (`contracts/wave-overhangs.json`)

Every entry records `key`, `group`, `kind`, `engineDefault`, optional `min`/`max`/`step`/`unit`/`choices`/`requires`/`inert`/`develop`/`passthrough`, static `disclosureTier` (`header | essential | advanced | compat`), and optional numeric `customInitial`.

*   **Tier breakdown (38 keys total):**
    *   **Card header (1):** `wave_overhangs` (`general`).
    *   **Essential — always visible when enabled (6):** `wave_overhangs_instead_of_bridges` (`general`), `support_remaining_areas_after_wave_overhangs` (`general`), `wave_overhang_print_speed` (`motion`), `wave_overhang_flow_mm3_per_mm` (`pattern`), `wave_overhang_floor_layers` (`floor`), `wave_overhang_floor_use_hilbert` (`floor`).
    *   **Compatibility — conditional footer only when overridden or inherited non-default (3):** `wave_overhang_min_angle` (`detection`, `inert: true`), `wave_overhang_seam_mode` (`pattern`, `inert: true`), `wave_overhang_spacing_mode` (`pattern`, `inert: true`).
    *   **Advanced — inside single collapsed `Advanced` disclosure in upstream `Tab.cpp` group order (28):** all remaining keys (`wave_overhang_min_new_area` stays in `pattern` with `develop: true`).
*   **17 `passthrough` keys and `SetCustom` / `Step` rules:**
    *   `wave_overhang_nozzle_temp` (`passthrough: 0`): dynamic in code — `minSafeTemp = max(150, max_{t in active} nozzle_temperature_range_low[t])`; `customInitial = clamp(min_{t in active} nozzle_temperature[t] - 15, minSafeTemp, 350)` (fallback `195 °C`); stepping up from `Auto / Normal` calls `setCustom`; stepping down below `min` or to `0` enters `Auto / Normal`.
    *   Explicit numeric `customInitial` in JSON: `wave_overhang_aux_fan_speed` (`passthrough: -1`, `customInitial: 100`), `wave_overhang_floor_fan_speed` (`passthrough: -1`, `customInitial: 50`), `wave_overhang_floor_aux_fan_speed` (`passthrough: -1`, `customInitial: 50`), `wave_overhang_perimeter_speed` (`passthrough: 0`, `customInitial: 25`), `wave_overhang_floor_print_speed` (`passthrough: 0`, `customInitial: 25`), `wave_overhang_floor_perimeter_speed` (`passthrough: 0`, `customInitial: 25`), `wave_overhang_line_spacing_corner` (`passthrough: 0`, `customInitial: 0.18`), `wave_overhang_corner_taper_distance` (`passthrough: 0`, `customInitial: 3.0`), `wave_overhang_end_retract_length` (`passthrough: 0`, `customInitial: 0.5`).
    *   Uniform fallback for the remaining 7 `0`-passthrough keys (`wave_overhang_min_length`, `wave_overhang_max_iterations`, `wave_overhang_minimum_width`, `wave_overhang_min_wave_time`, `wave_overhang_min_layer_time`, `wave_overhang_floor_hilbert_layers`, `wave_overhang_floor_speed_ramp`): if `engineDefault != passthrough` use `engineDefault` (e.g., `wave_overhang_minimum_width` -> `0.7`), otherwise use `max(min, step)` (e.g., `min_length` -> `0.5`, `max_iterations` -> `10`, `min_wave_time` -> `0.5`, `min_layer_time` -> `1`, `floor_hilbert_layers` -> `1`, `floor_speed_ramp` -> `1`).
    *   Stepping `-1` fans upward from `-1` snaps to `0` (then `5, 10...`); stepping downward from `0` enters `-1` (`Auto / Normal`).

### Phase A: Machine Contract, Static Coupon Recipes, Codegen & Engine Parity

#### A1. `contracts/wave-overhangs.json` (Create)
*   **Scope:** Cross-platform 38-key text-free contract.
*   **Changes:** Declare all 38 options in upstream `Tab.cpp` order per the specification above, recording upstream pin metadata (`dennisklappe/OrcaSlicer-WaveOverhangs`, `v0.4.0`, `f6a901d57cd128c922c81591ceae4fd0b7cc5524`) and zero English UI strings.

#### A2. `contracts/wave-coupons/screening.recipe.json` and `contracts/wave-coupons/cantilever.recipe.json` (Create)
*   **Scope:** Deterministic Snapmaker U1 parametric test coupon recipes (Schema v1, `contracts/parametric-recipe.schema.json`).
*   **Changes:**
    *   `screening.recipe.json` (`56 × 24 × 14 mm`, bed-flat at `Z = 0`, 1 geometric base notch `3 × 2 × 2 mm` on the front edge): 10 mm anchor base + `15 mm` horizontal cantilever shelf at `Z = 8 mm` (`4 mm` thick), a 90° sharp convex `12 × 12 mm` corner overhang at `Z = 8 mm`, and a `15 mm` flat bridge span between two `10 mm` pillars at `Z = 8 mm`.
    *   `cantilever.recipe.json` (`26 × 20 × 12 mm`, bed-flat at `Z = 0`, 2 geometric base notches `3 × 2 × 2 mm` spaced `4 mm` apart on the front edge): single `10 × 20 × 12 mm` anchor pillar with a `15 × 20 × 4 mm` horizontal cantilever shelf at `Z = 8 mm` for isolated single-part thermal/layer-time A/B tests.

#### A3. `tools/cross-platform/generate-wave-overhangs.mjs` (Create), `scripts/quality.sh` and `web/package.json` (Modify)
*   **Scope:** Build-time generator and CI drift check.
*   **Changes:**
    *   Validate `contracts/wave-overhangs.json` (38 keys, valid groups/tiers, `min <= engineDefault <= max`, valid enum defaults) and validate `contracts/wave-coupons/*.recipe.json` against `contracts/parametric-recipe.schema.json`.
    *   Generate:
        *   `core/crates/orcaxr-project/src/settings/wave_overhangs/generated.rs` (sorted `WAVE_OVERHANG_KEYS: &[&str]`).
        *   `web/src/settings/generated/waveOverhangsContract.ts` (frozen 38-option descriptor array + `WAVE_OVERHANG_KEYS`).
        *   `web/src/cad/generated/waveCoupons.ts` (frozen `WAVE_COUPON_RECIPES` JSON string map for `screening` and `cantilever`).
        *   `android/app/src/main/java/dev/orcaxr/nativeapp/prepare/generated/WaveOverhangsContract.kt` (static 38-option descriptor list + `WAVE_OVERHANG_KEYS`).
        *   `android/app/src/main/java/dev/orcaxr/nativeapp/prepare/generated/WaveCoupons.kt` (static `WAVE_COUPON_RECIPES` JSON string map).
    *   Support `--write` and `--check`; wire `--check` into `scripts/quality.sh` and `web/package.json` (`quality`).

#### A4. `tools/parity/wave-config.mjs`, `wasm/test_slice_wave_overhang.mjs`, and `core/crates/orcaxr-cad/tests/wave_coupons.rs` (Modify / Create)
*   **Scope:** Engine truth verification and recipe geometry verification.
*   **Changes:**
    *   Keep `tools/parity/wave-config.mjs` default `stdout` output and `readWaveConfig()` unchanged (no clean-clone skip per `slicing.md`); add an optional `--verify` CLI mode that asserts `contracts/wave-overhangs.json` matches patched `PrintConfig.cpp` (`761718a5eaf6f52b818af236653f3807d091a613` + `wasm/patches/snapmaker-fork-wasm-port.diff`) for keys, `engineDefault`, `min`, `max`, and `comDevelop`.
    *   Update `wasm/test_slice_wave_overhang.mjs` to load `contracts/wave-overhangs.json` directly instead of regex-scraping `waveOverhangs.ts`.
    *   Create `core/crates/orcaxr-cad/tests/wave_coupons.rs` loading both `contracts/wave-coupons/*.recipe.json` files and verifying deterministic evaluation within `EvaluationBudget`, watertight 2-manifold meshes, and `min_z == 0.0`.
*   **Phase A Checkpoint:** `node tools/cross-platform/generate-wave-overhangs.mjs --check`, `node tools/parity/wave-config.mjs --verify`, `npm --prefix wasm run test:wave`, and `cargo test --manifest-path core/Cargo.toml -p orcaxr-cad --test wave_coupons`.

### Phase B: Rust `catalog.rs` / `printability.rs`, Shared Evaluators & Cross-Platform Vectors

#### B1. `core/crates/orcaxr-project/src/settings/wave_overhangs/mod.rs` (Create), `generated.rs` (Generated), `core/crates/orcaxr-project/src/settings/mod.rs`, and `core/crates/orcaxr-project/src/settings/catalog.rs` (Modify)
*   **Scope:** Rust `SAFE_KEYS` integration and active-plate wave config helper.
*   **Changes:**
    *   Export `pub mod wave_overhangs;` in `settings/mod.rs`.
    *   In `catalog.rs`, remove the 38 hand-listed wave string literals from `SAFE_KEYS` and update key lookup to `listed(SAFE_KEYS, key) || listed(wave_overhangs::generated::WAVE_OVERHANG_KEYS, key)` so compile-time `binary_search` over sorted slices stays valid.

#### B2. `core/crates/orcaxr-project/src/printability.rs` (Modify)
*   **Scope:** Wave-aware printability audit (`audit_wire`).
*   **Changes:**
    *   In `audit_wire`, check resolved `wave_overhangs == true` on the active plate directly (not gated on `support_remaining_areas_after_wave_overhangs`).
    *   When `wave_overhangs == true`, suppress both `EnableSupports` and `ConfigureSupportInterface` remediations for compatible PLA objects with zero floating islands (`ready_to_slice` stays `true`, zero protocol schema changes).
    *   Keep existing `EnableSupports` / `ConfigureSupportInterface` remediations unchanged for non-PLA primary filaments, floating parts, and when `wave_overhangs` is off.

#### B3. `web/src/settings/waveOverhangsEvaluator.ts` (Create), `web/src/settings/waveOverhangsProject.ts`, `web/src/settings/waveOverhangs.ts`, and `web/src/slicer/profileKeys.ts` (Modify)
*   **Scope:** Text-free Web evaluator, main-bundle predicates, lazy UI mappers, and `SAFE_KEYS`.
*   **Changes:**
    *   `web/src/slicer/profileKeys.ts`: source the 38 wave keys in `SAFE_KEYS` from `web/src/settings/generated/waveOverhangsContract.ts`.
    *   `web/src/settings/waveOverhangsProject.ts`: remain text-free in the main bundle; add `hasScopedWaveOverrides(project)` detecting non-project (`object`/`part`/`height-range`) `wave_overhangs = 1` overrides on imported `.3mf` files.
    *   `web/src/settings/waveOverhangsEvaluator.ts` (zero `l10n` imports):
        *   Resolve all 38 options (`value`, `source`, `applies`, `rejected`, `autoMode`, `notes`) from `WaveOverhangsContract` + active-plate toolheads derived from `web/src/project/filaments/colorUsage.ts` (printable objects on active plate, painted facets, `MixedFilament` constituents, 1-based `wall_filament`, fallback `[0]`, clamping `nozzle_diameter` to `[0]` when length is `1`).
        *   Compute dynamic per-tool safe nozzle temperature floor `max(150, max nozzle_temperature_range_low[tool])`, `multi-material-nozzle-temp` warning, `nozzle-flow-mismatch` (single non-`0.4 mm` bore) vs. `mixed-nozzle-bores` (mixed bores, no single-value fix), `floor_layers == 0` Hilbert gating, `supports-disabled-info`, `nothing-to-ramp` gated on `(!hilbertEnabled || floorPrintSpeed == 0) && floorPerimeterSpeed == 0`, `scoped-wave-overrides-present`, `advancedOverrideCount`, and `compatOverrideKeys`.
        *   Implement fail-closed mutations (`setValue`, `setAuto`, `setCustom`, `step`, `applyNoticeFix`, `applyNoteFix`, `applyBatchMap`, `clearKey`, `resetAll`) clearing overrides in `setAuto` / `use-nozzle-flow` only when `inheritedValue == targetValue`.
    *   `web/src/settings/waveOverhangs.ts`: refactor to a lazy UI presentation layer mapping symbolic codes/args to static literal `t('settings.wave.*', '...')` labels and updated Phase 1 tooltips (`min_wave_time`, `nozzle_temp`, `corner_taper`).

#### B4. `android/app/src/main/java/dev/orcaxr/nativeapp/prepare/WaveOverhangs.kt` and `testdata/cross-platform/wave-overhang-vectors.json` (Modify / Create)
*   **Scope:** Kotlin evaluator aligned to generated `WaveOverhangsContract.kt` + shared vector parity suite.
*   **Changes:**
    *   Refactor `WaveOverhangs.kt` to consume generated `WaveOverhangsContract.kt`, preserve (or extract to a sibling file) `internal object MiniJson` required by `ProcessSettings.kt`, implement the exact same evaluation/mutation/safety rules as `waveOverhangsEvaluator.ts` (replacing the silent no-op `withValue` return with structured validation errors), and accept `activePlateToolheads` + `hasScopedWaveOverrides` from `ProjectModel`.
    *   Create `testdata/cross-platform/wave-overhang-vectors.json` covering all sentinel `Auto / Normal` <-> `Custom` transitions, dynamic per-tool `nozzle_temperature_range_low` floors (PLA/PETG/ABS), multi-material temp divergence warning, `-1` fan snapping, `inheritedValue != targetValue` clearing, `nothing-to-ramp` with Hilbert off vs. on, active-plate U1 multi-toolhead + AMS single-nozzle + mixed-nozzle resolution, `floor_layers == 0`, `enable_support == false`, `scoped-wave-overrides-present`, unknown/inert keys, and fail-closed batch/conflict errors.
    *   Replay `wave-overhang-vectors.json` in `web/src/settings/__tests__/waveOverhangs.test.ts` (`node:test`) and pure host-JVM `android/app/src/test/java/dev/orcaxr/nativeapp/prepare/WaveOverhangsTest.kt` (JUnit, no JNI required).
*   **Phase B Checkpoint:** `cargo test --manifest-path core/Cargo.toml -p orcaxr-project`, `npm --prefix web test`, `npm --prefix web run architecture:check`, and `./android/gradlew -p android :app:testDebugUnitTest --dependency-verification strict`.

### Phase C: `orcaxr_gcode::Session::wave_scan` & Preview Wave Confirmation Banner

#### C1. `core/crates/orcaxr-gcode/src/wave_scan.rs` (Create), `core/crates/orcaxr-gcode/src/session.rs`, and `core/crates/orcaxr-gcode/src/lib.rs` (Modify)
*   **Scope:** Bounded trailer-first wave scanner on `orcaxr_gcode::Session`.
*   **Changes:**
    *   Implement `wave_scan(source: &[u16], cancel: &Cancellation) -> Result<WaveScanReport, SessionError>` and expose `Session::wave_scan(&self) -> Result<String, SessionError>` mirroring `Session::summary(&self)`.
    *   Inspect the final 64 KiB `CONFIG_BLOCK` trailer first (reusing `artifact.rs` helpers) for `; wave_overhangs =` and `; wave_overhang_debug_gcode =`; return `{ "active": false, ... }` in O(1) when `; wave_overhangs = 1` is absent.
    *   When active and debug markers are enabled, scan `&index.source` tracking 1-based layer count (`;LAYER_CHANGE` and `; CHANGE_LAYER`), Z height (`;Z:<float>`), extrusion mode (`M82` absolute, `M83` relative, `G92 E`), and `; WAVE_OVERHANG_START` .. `; WAVE_OVERHANG_END` blocks containing at least one extruding `G1`/`G2`/`G3` move (`delta_e > 0` with `X` or `Y` motion).
    *   Emit exact JSON schema (`camelCase`): `{ active: boolean, debugMarkersDisabled: boolean, waveBlockCount: number, waveLayerCount: number, firstWaveLayer: number | null, lastWaveLayer: number | null, minWaveZMm: number | null, maxWaveZMm: number | null }`.
    *   Add unit tests in `core/crates/orcaxr-gcode/tests/wave_scan.rs` covering non-wave O(1) fast-path, `M82` vs. `M83` + `G92 E`, pure unretract/travel-only blocks, `; CHANGE_LAYER`, `debug_gcode = 0`, 0-wave blocks, and cancellation.

#### C2. `core/crates/orcaxr-wasm/src/lib.rs`, `core/crates/orcaxr-android/src/gcode.rs`, `android/core-bridge/src/main/java/dev/orcaxr/core/NativeGcode.java`, and `android/core-bridge/src/main/java/dev/orcaxr/core/GcodeSession.kt` (Modify)
*   **Scope:** WASM and Android public `GcodeSession` bindings.
*   **Changes:** Expose `wave_scan()` on the `orcaxr-wasm` G-code session handle and `waveScan(): WaveScanReport` on public `GcodeSession` in `:core-bridge` (backed by `NativeGcode.sessionWaveScan` -> `orcaxr-android/src/gcode.rs`), matching `summary()`.

#### C3. `web/src/slicer/waveGcodeScan.ts` (Create), `web/src/slicer/gcodePreview.worker.ts`, `web/src/slicer/RustGcodePreview.ts`, `web/src/slicer/WorkerGcodePreviewSession.ts`, `web/src/ui/dom/GcodePreviewPanel.ts`, `web/src/ui/dom/PreviewScrubber.ts`, and `web/src/workspace/OrcaWorkspace.ts` (Modify)
*   **Scope:** Web Preview wave scan query and **Wave Confirmation Banner**.
*   **Changes:**
    *   Wire `waveScan()` inside `gcodePreview.worker.ts` / `RustGcodePreview.ts` / `WorkerGcodePreviewSession.ts` (falling back to pure-TS `waveGcodeScan.ts` only when `?previewCore=typescript` is active).
    *   Surface the dismissible **Wave Confirmation Banner** in `GcodePreviewPanel.ts` / `PreviewScrubber.ts` (`OrcaWorkspace.ts`) with **Jump to first wave layer** (calling Preview's existing layer-selection handler) and **View in Speed mode**.
    *   Add `web/src/slicer/__tests__/wave-gcode-scan.test.ts` (`node:test`) verifying TS fallback parity against Rust test fixtures.

#### C4. `android/app/src/main/java/dev/orcaxr/nativeapp/preview/PreviewModel.kt` and `PreviewScreen.kt` (Modify)
*   **Scope:** Android Preview wave scan query and **Wave Confirmation Banner**.
*   **Changes:** Call `session.waveScan()` asynchronously in `PreviewModel.kt` whenever a preview `GcodeSession` seals (covering local slices, external slices, and directly opened `.gcode` files), and render the **Wave Confirmation Banner** in `PreviewScreen.kt` with **Jump to first wave layer** and **View in Speed mode**.
*   **Phase C Checkpoint:** `cargo test --manifest-path core/Cargo.toml -p orcaxr-gcode`, `npm --prefix web test`, and `./android/gradlew -p android :core-bridge:testDebugUnitTest :app:testDebugUnitTest --dependency-verification strict`.

### Phase D: Web DOM, Web XR, Android Compose & Android MCP

#### D1. `web/src/ui/dom/WaveOverhangsPanel.ts` and `web/src/main.ts` (Modify)
*   **Scope:** Web DOM Wave Overhangs card.
*   **Changes:**
    *   Pass `activePlateToolheads` (derived via `colorUsage.ts`) and `hasScopedWaveOverrides` from `web/src/main.ts` into `WaveOverhangsPanel.ts`.
    *   Mount the 38 static rows once and update values, badges, notices, and disabled states in place via `Map<string, RowRefs>` (removing `root.replaceChildren()` rebuilds so focus and scroll persist).
    *   Render 6 static Essential controls, one collapsed `Advanced` disclosure with `"N modified"` badge, conditional `Compatibility` footer, `Auto / Normal` vs. `Custom` segmented chips for all 17 sentinel options, keyboard/touch `?` help disclosures (replacing hover-only `title`), single undoable `Reset` + Undo toast, and logical CSS properties only.
    *   Update `web/src/ui/dom/__tests__/WaveOverhangsPanel.test.ts`.

#### D2. `web/src/ui/xr/XrWaveOverhangsPanel.ts` and `web/src/ui/xr/XrShellState.ts` (Modify)
*   **Scope:** Web XR immersive Wave Overhangs panel.
*   **Changes:** Render 6 static Essential controls + one collapsed `Advanced` disclosure (with grouped subsections and `"N modified"` badge), conditional `Compatibility` footer, inline expandable `?` help + About card, `Auto / Normal` vs. `Custom` chips, explicit inline choice selector (replacing the misleading `Smart ⌄` cycle button), and visible inline error banner (removing empty `catch` blocks). Update `web/src/ui/xr/__tests__/xr-wave-overhangs.test.ts`.

#### D3. `android/app/src/main/java/dev/orcaxr/nativeapp/prepare/WaveOverhangsCard.kt`, `android/app/src/main/java/dev/orcaxr/nativeapp/prepare/ProcessSettings.kt`, and `android/app/src/main/java/dev/orcaxr/nativeapp/project/ProjectModel.kt` (Modify)
*   **Scope:** Android Compose UI, state refresh, and reset alignment.
*   **Changes:**
    *   Update `WaveOverhangsCard.kt` with 6 static Essential controls, one collapsed `Advanced` disclosure + `"N modified"` badge, conditional `Compatibility` footer, `Auto / Normal` vs. `Custom` chips on all 17 sentinel rows, disabled `−`/`+` steppers at bounds, TalkBack `contentDescription` on the master `?` button, and single undoable `Reset` + Undo toast.
    *   In `ProjectModel.kt`, derive `activePlateToolheads` (via existing `workspace.modelColorUsage(ModelColorScope.Plate(activePlateId))` + printable-instance filter + `wall_filament`) and `hasScopedWaveOverrides` (reusing `usesWaveOverhangs` scope inspection), and call `refreshWaveSettings()` on both initial boot and every workspace subscription update so `project.waveSettings` stays current without `EMPTY_WAVE_STATE` staleness.
    *   In `ProcessSettings.kt`, add explicit `includeWave: Boolean = true` to `withoutOverrides` so `reset_overrides` clears wave keys consistently while preserving `MiniJson`.

#### D4. `android/app/src/main/java/dev/orcaxr/nativeapp/mcp/tools/PrintSettingsTools.kt` and `android/app/src/test/java/dev/orcaxr/nativeapp/mcp/PrintSettingsToolsTest.kt` (Modify)
*   **Scope:** Android embedded MCP wave settings tools.
*   **Changes:**
    *   Keep `"wave_overhangs": boolean` in `get_print_settings` and add `"wave_overhangs_detail"` with resolved essential values, active overrides, structured notices/advisories, and `inert_overrides`.
    *   In `update_print_settings`, route all 6 top-level wave aliases, `wave_overrides` map, and `reset_wave_overhangs` through `WaveOverhangs.kt`'s fail-closed batch validator; reject alias-vs-`wave_overrides` key conflicts, unknown keys, type errors, and out-of-range values atomically before committing; emit `inert_warnings` on inert writes; align `reset_overrides: true` with `ProcessSettings.withoutOverrides`; leave unrelated non-wave `coerceIn` args untouched.
    *   Add unit tests in `android/app/src/test/java/dev/orcaxr/nativeapp/mcp/PrintSettingsToolsTest.kt`.
*   **Phase D Checkpoint:** `npm --prefix web test`, `npm --prefix web run direction:check`, `npm --prefix web run test:pseudo`, and `./android/gradlew -p android :app:testDebugUnitTest --dependency-verification strict`.

### Phase E: Calibration Coupon Add Action, Localization, Rebuilt Rust Core Artifacts & Documentation

#### E1. `web/src/actions/ActionContext.ts`, `web/src/actions/groups/scene.ts`, `web/src/actions/CapabilityEvidence.ts`, `core/crates/orcaxr-contracts/src/capabilities/generated.rs`, and `web/src/workspace/OrcaWorkspace.ts` (Modify)
*   **Scope:** Web/XR canonical Scene Add menu action for calibration coupons.
*   **Changes:**
    *   Register `add_wave_calibration_coupon` in `ActionContext.ts`, `scene.ts` (outside `CalibMode`, selecting `screening` or `cantilever`), and `CapabilityEvidence.ts` under `ParityTaskId` `'P8.3'`, gated by one `ActionRegistry` availability check when `core-cad` is disabled (`?parametric=off`, `?project-core=typescript`) or uncached offline.
    *   Regenerate `core/crates/orcaxr-contracts/src/capabilities/generated.rs` via `node tools/cross-platform/generate-action-catalog.mjs --write`.
    *   Evaluate the selected generated JSON string from `web/src/cad/generated/waveCoupons.ts` via existing `CadWorkerClient` (`evaluate_recipe_json`) and commit as a parametric `ProjectObject` in `OrcaWorkspace.ts` (zero new `core-cad` WASM exports).

#### E2. `android/app/src/main/java/dev/orcaxr/nativeapp/project/ProjectEditing.kt`, `ProjectModel.kt`, `shell/AppActions.kt`, `shell/ActionTexts.kt`, `tools/cross-platform/android-tokens.mjs`, `android/app/src/main/java/dev/orcaxr/nativeapp/theme/OrcaActionGlyphs.kt`, `android/app/src/test/java/dev/orcaxr/nativeapp/shell/AppActionsTest.kt`, and `ProjectEditingTest.kt` (Modify)
*   **Scope:** Android Scene Add menu action for calibration coupons.
*   **Changes:**
    *   Add `add_wave_calibration_coupon` to `ProjectEditing.CALIBRATION_MODELS`, `AppActions.kt`, `ActionTexts.kt`, and `APP_ACTIONS` in `tools/cross-platform/android-tokens.mjs`, regenerating `OrcaActionGlyphs.kt` via `node tools/cross-platform/android-tokens.mjs --write` (never hand-edit `OrcaActionGlyphs.kt`).
    *   In `ProjectModel.kt`, evaluate `WaveCoupons.kt`'s `screening` or `cantilever` JSON via existing `CadEngineBridge` (`nativeEvaluate`) and commit via canonical model commit (zero new Android CAD JNI exports).
    *   Update action-count and list assertions in `AppActionsTest.kt` (`231` -> `232`) and `ProjectEditingTest.kt`.

#### E3. Localization & Generated String Files (`contracts/android-strings.json`, `web/src/l10n/generated/*`, `web/public/l10n/*.json`, `android/app/src/main/res/values*/strings.xml`) (Modify)
*   **Scope:** Web L10n and Android string resources.
*   **Changes:** Run `npm --prefix web run l10n:sync`, register new Android wave/coupon/preview strings in `contracts/android-strings.json`, and run `node tools/cross-platform/android-strings.mjs --write`.

#### E4. Maintained Engineering Documentation & Rebuilt Rust Core Artifacts (`GEMINI.md`, `docs/engineering/project-contracts.md`, `docs/engineering/native-core.md`, `docs/engineering/large-models.md`, `core/browser/**`, `web/public/core*/**`, `android/core-bridge/src/main/jniLibs/**`) (Modify)
*   **Scope:** Rebuilt Rust WASM/JNI bundles and self-updated repo documentation.
*   **Changes:**
    *   Rebuild all invalidated Rust WASM modules (`default/gcode`, `--project`, `--printer`, and `--cad` because `orcaxr-contracts/src/capabilities/generated.rs` updates for `add_wave_calibration_coupon`) and package them via `package-browser-core.mjs --write`.
    *   Rebuild Android JNI (`tools/cross-platform/build-android.py`).
    *   Leave C++ `wasm/dist/slic3r.wasm`, `wasm/artifact-provenance.json`, `pinnedEngineProvenance.ts`, and `server/` untouched.
    *   Update `GEMINI.md`, `docs/engineering/project-contracts.md`, `docs/engineering/native-core.md`, and `docs/engineering/large-models.md` in the same commit per `GEMINI.md`'s self-update mandate.

### Verification Plan

*   **Contract, Codegen & Engine Parity Checks:**
    *   `node tools/cross-platform/generate-wave-overhangs.mjs --check`
    *   `node tools/parity/wave-config.mjs --verify`
    *   `node tools/cross-platform/generate-action-catalog.mjs --check`
    *   `node tools/cross-platform/android-tokens.mjs --check`
    *   `npm --prefix wasm run test:wave` (verifies `contracts/wave-overhangs.json` against sliced WASM `CONFIG_BLOCK` with zero C++ rebuild)
    *   `npm --prefix web run calibration:verify` (confirms upstream `CalibMode` remains locked at 11 flows)
*   **Rust Core Builds, Packaging & Tests:**
    *   `cargo test --manifest-path core/Cargo.toml --workspace`
    *   Rebuild all 4 WASM targets under pinned Rust `1.94.1` and `wasm-bindgen-cli 0.2.129`:
        *   `python3 tools/cross-platform/build-wasm.py && node tools/cross-platform/package-browser-core.mjs --write`
        *   `python3 tools/cross-platform/build-wasm.py --project && node tools/cross-platform/package-browser-core.mjs --project --write`
        *   `python3 tools/cross-platform/build-wasm.py --printer && node tools/cross-platform/package-browser-core.mjs --printer --write`
        *   `python3 tools/cross-platform/build-wasm.py --cad && node tools/cross-platform/package-browser-core.mjs --cad --write`
    *   `python3 tools/cross-platform/verify-artifacts.py --wasm --project-wasm --printer-wasm --cad-wasm`
    *   `npm --prefix web run core:verify` (verifies packaged WASM manifests and budgets including `core-cad < 4 MiB` and `core-project < 12 MiB`)
    *   `python3 tools/cross-platform/build-android.py`
*   **Web Build, Unit Tests (`node:test`), Localization, RTL & Security Checks:**
    *   `npm --prefix web run l10n:sync && npm --prefix web run l10n:verify && npm --prefix web run l10n:sweep`
    *   `npm --prefix web run direction:check && npm --prefix web run test:pseudo`
    *   `npm --prefix web run size:check` (`main <= 2,400,000` B, `jsTotal <= 11,050,000` B)
    *   `npm --prefix web run security:check && npm --prefix web run architecture:check` (verifies security lint gates and import boundary rules)
    *   `npm --prefix web test` (covers `wave-overhang-vectors.json` parity, `?previewCore=typescript` wave scan fallback, DOM focus preservation, and XR panel tests)
    *   `npm --prefix web run quality` and `./scripts/quality.sh`
*   **Android Build & Unit Tests:**
    *   `node tools/cross-platform/android-strings.mjs` (check mode takes no flags)
    *   `./android/gradlew -p android :core-bridge:testDebugUnitTest :app:testDebugUnitTest :app:assembleDebug --dependency-verification strict`
    *   *(Emulator gate when modifying `:core-bridge` JNI):* run `:core-bridge` real-JNI instrumentation test verifying `GcodeSession.waveScan()` on an Android emulator via `tools/cross-platform/android-smoke.py`.
*   **Physical Gate for Phase 2 (Post-Implementation):**
    *   Generate `screening` (1 notch) and `cantilever` (2 notches) coupons on the Snapmaker U1 (`0.4 mm` nozzle, PLA, `Textured PEI Plate`), slice with Wave Overhangs enabled, confirm the **Wave Confirmation Banner** reports `waveBlockCount > 0` with the cantilever/bridge Z range (`Z >= 8.0 mm`) and Speed mode highlights `2 mm/s` wave paths, and record physical A/B print results before scoping Phase 2 C++ work.

--------------------------------------------------------------------------------

*Drafted with EGM*
