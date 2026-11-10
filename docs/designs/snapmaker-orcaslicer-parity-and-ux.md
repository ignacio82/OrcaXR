# Snapmaker OrcaSlicer Full Feature Parity and Cross-Device UX

*   **Author:** ignacio
*   **Status:** Approved
*   **Date:** 2026-11-10

--------------------------------------------------------------------------------

## Overview

OrcaXR is a 3D printing slicer built around the Snapmaker OrcaSlicer `v2.3.4` (`libslic3r`) slicing engine (pinned at commit `9fd12ffb2b1b80c9fb4c14564754d2ec1573a626`) for two primary FFF printers: the Snapmaker U1 (4-head toolchanger with FullSpectrum color mixing) and the Elegoo Centauri Carbon. It runs across four client targets backed by a shared Rust domain and archive core: Web DOM, WebXR (via XRBlocks `0.17.0`), native Android Flat (phones, tablets, foldables, and Googlebook via Jetpack Compose and Filament `1.77.1`), and native Android XR (Samsung Galaxy XR in Home Space and Full Space).

This design defines how OrcaXR closes the remaining FFF functional gaps against Snapmaker OrcaSlicer `v2.3.4` while structuring the user interface so that both first-time operators and experienced print engineers can complete preparation, multi-material painting, calibration, slicing, toolpath inspection, and printer management on flat touchscreens, desktop pointers, and spatial headsets within bounded interaction counts and zero dead-end controls.

## The Problem

Users of Snapmaker U1 and Elegoo Centauri Carbon printers currently face three obstacles when moving between desktop Snapmaker OrcaSlicer and OrcaXR on web, Android, and XR devices:

1.  **Feature and Action Registration Gaps Across Target Surfaces**: Upstream Snapmaker OrcaSlicer `v2.3.4` exposes 1,622 tracked items across 13 feature families, including 809 unique runtime engine settings across 21 tabs and 93 groups, 162 menu items (115 mapped to actions), and specialized preparation tools. In OrcaXR's current release report (`docs/parity/release-report.json`), Web DOM exposes 219 of 226 catalog actions (111 of 115 upstream menu actions), WebXR exposes 198 of 226 (107 of 115 menu actions), Android Flat reports 155 of 226 in `ActionTexts.LABELS` (`153` catalog actions in `AppActions.PERFORMED` plus `2` non-catalog help entries, covering 97 of 115 menu actions), and Android XR reports 0 of 226 in automated parity tooling despite having a spatial cockpit implementation. Specifically:
    *   FFF model preparation tools including planar Cut (`tool_cut` with keep/place options and dowel/plug/snap connectors) and automatic flat-face orientation (`tool_face_detector`) are currently marked `Status::Unavailable`, while interactive on-canvas Variable Layer Height Z-profile curve dragging lacks conflict diagnostics against `layer_config_ranges`, organic tree supports, and multi-object prime towers (`P5.3`, `P5.9`).
    *   Many workflows already implemented in Android's `ProjectModel.kt` and `InspectorModel`—including FullSpectrum virtual filament editing and remapping (`filament_virtual_mutate`, `filament_remap`), height-range modifier creation (`add_height_range`), volume role conversion (`objects_convert_volume_role`), object renaming and filament assignment (`objects_rename`, `objects_assign_filament`), mesh simplification preview/apply/cancel (`simplify_preview`, `simplify_apply`, `simplify_cancel`), brim-ear configuration (`brim_ears_configure`, `brim_ears_remove`), and standalone G-code file opening (`view_open_gcode`)—are omitted from `AppActions.PERFORMED` and `ActionTexts.LABELS`.
    *   In `web/src/settings/generated/engine-options.schema.json`, `420` of `424` literal placements (`417` unique keys) have exact definition bindings (`4` ambiguous duplicate-owner keys: `chamber_temperature`, `outer_wall_acceleration`, `retract_lift_above`, `retract_lift_below`), while `26` dynamic placements, `4` custom widgets (`"filament_ramming_parameters"`, `"compatible_printers"`, `"compatible_prints"`, and `"printable_area"`), and parent-child dependency predicates remain `"unresolved-fail-closed"` or `"unresolved-unenforced"`.

2.  **Tension Between Desktop Feature Density and Mobile/Spatial Usability**: Snapmaker OrcaSlicer was designed for desktop monitors with mouse-button chords, dense multi-column settings tabs, and deep right-click context menus. Translating all 1,622 upstream items directly onto a phone screen or an XR headset with 58 mm minimum target sizes crowds the 3D build plate and forces users to scroll through hundreds of parameters to start a print. Conversely, stripping out controls to keep panels compact leaves Android XR's `SpatialToolRail` (currently hardcoded to 19 buttons with `"edit_cut"` miswired in place of `"tool_cut"` and no inline tool parameters) and `SpatialInspector` (currently limited to plate selection and object printability toggles with 6 hardcoded English strings) unable to complete multi-part, multi-filament, or scoped-setting workflows inside Full Space.

3.  **Unverified End-to-End Parity Gates**: In `docs/parity.md`, 97 of 107 parity tasks remain in partial (`[~]`) state and 5 tasks remain unstarted (`P5.3` interactive gizmos, `P8.6` supervised calibration prints, `P12.2` independent matrix review, `P12.4` target printer firmware qualification, and `P12.5` release/security sign-off). Without closing these functional and verification gaps, users cannot rely on OrcaXR as a complete replacement for the desktop slicer.

**Proposed Solution Summary**: Complete the remaining FFF preparation and schema capabilities in the shared Rust core and expose them across Web DOM, WebXR, Android Flat, and Android XR through the unified capability registry and a 4-anchor progressive-disclosure UX architecture. This architecture separates primary print-preparation flows (<= 5 top-level interactions with inline contextual tool controls) from advanced engineering controls (tiered Simple/Advanced/Develop settings, searchable command palette, and a 3-tab spatial inspector) so every upstream FFF outcome is reachable on every supported device while preserving >= 75% unobstructed 3D viewport area on compact screens and headsets.

## Goals

*   **100% FFF User-Outcome Parity with Snapmaker OrcaSlicer `v2.3.4`**: Every FFF preparation, FullSpectrum mixing, multi-channel painting, calibration, slicing, G-code preview, and Moonraker printer workflow in commit `9fd12ffb2b1b80c9fb4c14564754d2ec1573a626` is either implemented end-to-end or paired with a documented, outcome-equivalent platform adaptation across Web DOM, WebXR, Android Flat, and Android XR.
*   **Close the Android Flat Registration Gap and Android XR Parity Gap**: Register and route all implemented FFF catalog actions in `AppActions.kt`, `ActionTexts.kt`, `OrcaActionGlyphs.kt`, and `ProjectModel.kt` (retaining intentional `Status::Unavailable` exclusions such as SLA-only `tool_hollow`, `ADAPT-14` orthographic toggles, and `help_config_folder`), and update `tools/parity/release-report.mjs` to audit per-surface Android XR action reachability.
*   **Complete Missing FFF Geometry and Preparation Gizmos (`P5.3`, `P5.6`, `P5.9`)**: Deliver planar Cut (`tool_cut` with keep/place options and dowel/plug/snap connectors), Auto-Orient (`tool_face_detector` as a placement planner), Variable Layer Height conflict diagnostics and bounded interactive Z-profile scrubbing (`P5.9`), and OpenCASCADE STEP (`.step`/`.stp`) CAD import via the Android `:engine` service and external engine server (`P5.6`).
*   **Complete Settings Schema Predicates and Scoped Authoring (`P6.1`–`P6.2`)**: Resolve the 4 duplicate-owner literal bindings (`chamber_temperature`, `outer_wall_acceleration`, `retract_lift_above`, `retract_lift_below`), bind the 4 custom widgets (`"filament_ramming_parameters"`, `"compatible_printers"`, `"compatible_prints"`, `"printable_area"`) and 26 dynamic placements, and enforce parent-child enablement predicates across Project, Plate (8 keys), Object (242 keys), Part (123 keys), and Height Range (124 keys) scopes.
*   **Progressive-Disclosure UX for Touch and Spatial Ergonomics**:
    *   **Primary Workflow Budget**: A user can import a model, assign filaments, auto-orient/arrange, slice, preview layers, and send to a printer in at most 5 top-level interactions on phone, tablet, desktop, or XR headset without opening advanced settings dialogs.
    *   **Inline Contextual Tool Controls**: Selecting an active modal tool on Android Flat, Android XR (`SpatialToolRail`), or WebXR (`XrToolRail`) reveals that tool's primary numeric parameters and filament selector inline inside the tool rail or active tool card without starving horizontal viewport width on `< 1200.dp` displays or violating WebXR's single-`UICard` pivot contract.
    *   **Spatial Ergonomic Compliance**: Maintain a 58 mm (`58.dp`) physical target floor with visible text labels on all XR controls, block pointer/ray pass-through beneath all spatial panels, eliminate all hardcoded English strings in `SpatialInspector.kt`, and enforce WCAG 2.2 AA contrast and screen-reader/TalkBack semantics across all four targets.
*   **Performance and Responsiveness**: Sustain 60 Hz (16.7 ms frame budget) on flat viewports and the target headset's native refresh budget in XR, with p95 gesture-to-preview latency under 50 ms and p95 command completion under 250 ms on reference fixtures.

## Non-Goals

*   **SLA / Resin Printing Support (`tool_hollow`)**: Upstream SLA menus (`MenuFactory::create_sla_object_menu::Auto orientation`, `Split`) and the SLA hollowing gizmo (`GLGizmoHollow` / `tool_hollow`) remain excluded and classified as `Status::Unavailable` per `docs/parity.md` (`P5.3`) because OrcaXR targets FFF printers (Snapmaker U1 and Elegoo Centauri Carbon), where interior density and wall thickness are controlled by FFF infill and wall loops.
*   **Native PCVR / Desktop OpenXR**: Native desktop VR (SteamVR/OpenXR on Windows/Linux PCs) is out of scope; XR support targets WebXR browsers and native Android XR headsets (such as Samsung Galaxy XR).
*   **Proprietary Vendor Cloud, USB Serial, or SD-Card Reader Drivers**: Printer discovery, file transfer, telemetry, and control operate strictly over local-network Moonraker HTTP/WebSocket APIs and standards-based file exports.
*   **Pixel-for-Pixel wxWidgets Desktop Cloning**: OrcaXR matches user outcomes, BambuStudio / OrcaSlicer 3MF (`BBS 3MF`) package round-trip compatibility, and slicing output rather than copying desktop wxWidgets window chrome, multi-button mouse chords, or OS file-explorer trees (`AuxiliaryList` folder management, `Show Configuration Folder`).

## Open Questions

*   **Design Token Reconciliation**: Locking the WCAG 2.2 AA-verified tokens in `web/src/ui/tokens.ts` and generated `OrcaTokens.kt` supersedes and reconciles the open token review item in `docs/android-native-rust-plan.md`.

## Critical User Journeys (CUJs)

### CUJ 1: First-Time Single-Tap Print Preparation on Phone and Tablet (Android Flat / Web Mobile)

*   **Given**: A user opens OrcaXR on an Android phone or tablet with a Snapmaker U1 or Elegoo Centauri Carbon configured on the local network.
*   **When**: The user imports a `.3mf` or `.stl` file, taps **Auto-Orient** (`tool_face_detector`) and **Arrange** (`arrange_all`) from the primary toolbar, selects a filament slot on the selection bar, taps **Slice**, scrubs the generated 3D toolpath layer slider, and taps **Send to Printer**.
*   **Then**: The model is rotated onto the flat hull face that minimizes overhanging area above the profile's support threshold angle and dropped to `z = 0`, packed within the plate's printable bounds and wipe-tower clearance, sliced in the `:engine` process (or browser WASM worker) with time/weight estimates, previewed at 60 Hz, and uploaded to Moonraker with Screen Wake Lock / Foreground Service protection in <= 5 top-level interactions without opening the 809-key settings tree.

### CUJ 2: Full-Space Multi-Material Painting and Tool Editing on Android XR / WebXR

*   **Given**: A user wearing a Samsung Galaxy XR headset enters Full Space with a multi-part model on a Snapmaker U1 4-head profile.
*   **When**: The user pinches a part in the central 3D viewport, selects **Color Paint** (`tool_paint`) or **Planar Cut** (`tool_cut`) on the left `SpatialToolRail`, adjusts brush radius or cut plane Z height and connectors on the inline contextual controls inside the rail, assigns a FullSpectrum virtual filament from the right `SpatialInspector`, and triggers **Slice** from the top `SpatialMenuBar`.
*   **Then**: All controls present >= 58 mm (`58.dp`) physical targets with text labels; root pointer/ray consumers on all spatial panels prevent pointer pass-through to the 3D scene; the cut or painted geometry updates canonical state with full Undo/Redo support; and the bottom `SpatialPreviewScrubber` displays the multi-tool G-code toolpaths by filament, line type, or speed.

### CUJ 3: Power-User Scoped Overrides, Variable Layer Height, and Calibration

*   **Given**: An experienced user needs to tune print quality for a mechanical part with overhangs and tight tolerances.
*   **When**: The user switches the settings mode selector from **Simple** to **Advanced**, adds a **Height Range Modifier** (`add_height_range`) or adjusts the **Variable Layer Height** Z-profile curve (`variable_layer_height`), overrides infill and support parameters on a specific sub-volume, or runs a **Flow Rate / Pressure Advance Calibration** (`calib_flow_pass1`, `calib_pressure_advance`) and records the winning value into a custom preset.
*   **Then**: The scoped settings resolver applies upstream precedence (`Object < Part < Height Range`), rejects unsupported scope keys while preserving imported 3MF keys, highlights modified settings with one-tap reset buttons, and saves the project to a `BBS 3MF` archive that preserves all canonical geometry, paint channels, filament recipes, scoped overrides, and unknown package members on round-trip reopen in Snapmaker OrcaSlicer `v2.3.4`.

## Technical Plan (Architecture)

### 1. System Architecture and Data Flow

OrcaXR enforces a single canonical project authority in the shared Rust core (`core/crates/orcaxr-project`, `orcaxr-archive`, `orcaxr-gcode`, `orcaxr-printer`, and `orcaxr-contracts`). All four UI targets (Web DOM, WebXR, Android Flat, and Android XR) are thin projection and intent-submission adapters. UI surfaces never mutate mesh buffers, object trees, or slicer configurations directly; they submit bounded JSON command intents (with UTF-16 code-unit arrays for text) over the session transport (`ProjectSession` on Android via JNI, `ProjectSessionSupervisor` on Web via WASM worker) and render immutable state receipts and binary mesh/toolpath packets. On Android, `Filament 1.77.1 on OpenGL ES 3.2` renders the interactive 3D bed in flat layouts and Android XR Home Space while Full Space pairs Jetpack XR SceneCore spatial UI panels with spatial surface / OpenXR model rendering.

```text
+---------------------------------------------------------------------------------------------------+
|                                   PRESENTATION & INPUT SURFACES                                   |
|                                                                                                   |
|  +-----------------------+  +-----------------------+  +-------------------+  +----------------+  |
|  |     Android Flat      |  |      Android XR       |  |      Web DOM      |  |     WebXR      |  |
|  |  (Compose + Filament) |  | (SceneCore Panels +   |  | (HTML/TS + Three) |  | (XRBlocks 0.17 |  |
|  |                       |  |  SpatialCockpit +     |  |                   |  |  Single UICard |  |
|  | - Compact Bottom Bar  |  |  Filament/Spatial Bed)|  | - DomShell        |  |  + Three Bed)  |  |
|  | - Expanded Split Dock |  | - SpatialMenuBar      |  | - ObjectsPanel    |  | - XrMenuBar    |  |
|  | - Contextual Tool Bar |  | - SpatialToolRail     |  | - Generated       |  | - XrToolRail   |  |
|  | - 3-Tab Inspector     |  |   (Inline Controls)   |  |   SettingsPanel   |  |   (Inline Ctx) |  |
|  | - Modal Wizard Sheet  |  | - 3-Tab SpatialInsp.  |  | - Tool Overlays   |  | - XrPanels     |  |
|  +-----------+-----------+  +-----------+-----------+  +---------+---------+  +--------+-------+  |
|              |                          |                        |                     |          |
|              +-------------+------------+                        +----------+----------+          |
|                            |                                                |                     |
|                            v                                                v                     |
|               +-------------------------+                      +-------------------------+        |
|               |   Android Core Bridge   |                      |   Web Session Facade    |        |
|               | (ProjectModel / Kotlin  |                      | (ActionRegistry /       |        |
|               |  Actor / JNI Bridge)    |                      |  Worker Supervisor)     |        |
|               +------------+------------+                      +------------+------------+        |
+----------------------------|------------------------------------------------|---------------------+
                             | Guarded Protocol Intents (UTF-16 JSON)         |
                             | + Binary Mesh / Toolpath Packets               |
                             v                                                v
+---------------------------------------------------------------------------------------------------+
|                                  SHARED RUST COMPUTATION & DOMAIN CORE                            |
|                                                                                                   |
|  +---------------------------------------------------------------------------------------------+  |
|  | orcaxr-contracts: Generated Action Catalog (226 ids), Setting Scopes (809 keys), Schemas    |  |
|  +---------------------------------------------------------------------------------------------+  |
|  | orcaxr-project:                                                                             |  |
|  | - ValidatedProject Graph, Monotonic Store Revisions, Transactional Command Bus & Undo/Redo  |  |
|  | - Object / Volume / Instance / LayerRange Tree & ConfigView / Scoped Settings + Predicates  |  |
|  | - FullSpectrum Virtual Filaments (Ratio, Cycle, Match, Gradient) & Remap/Merge Transactions |  |
|  | - Preparation Tools: Planar Cut + ModelPart/NegativeVolume Connectors (cut.rs),             |  |
|  |   Auto-Orient Placement Planner (placement/mod.rs), Brim Ears, Emboss/SVG, Assembly         |  |
|  | - Variable Layer Height Z-Profile Adjust/Smooth/Adaptive & Conflict Guard (layer_heights.rs)|  |
|  | - 5-Channel Facet Paint + Smart Paint Proposal Validation & Projection (smart_paint.rs)     |  |
|  | - 11 Calibration Workflows, Line Compiler & Tamper-Evident History Ledger (calibration.rs)  |  |
|  +---------------------------------------------------------------------------------------------+  |
|  | orcaxr-archive: Signature-First Intake, BBS 3MF Open/Save, STL/OBJ/AMF/ZIP, STEP Staging    |  |
|  +---------------------------------------------------------------------------------------------+  |
|  | orcaxr-gcode: Streaming Parser, Layer Index, Bounded Window Projection, Text Search         |  |
|  +---------------------------------------------------------------------------------------------+  |
|  | orcaxr-printer: Typed Moonraker HTTP/WebSocket Policy, Filament Preset Sync, Upload Guard   |  |
|  +---------------------------------------------------------------------------------------------+  |
+----------------------------+------------------------------------------------+---------------------+
                             |                                                |
                             v                                                v
+----------------------------------------------------+  +-------------------------------------------+
|       ANDROID ISOLATED `:engine` PROCESS           |  |      WEB WASM & EXTERNAL ENGINE WORKERS   |
|  (LocalEngineService.kt / ILocalEngine.aidl)       |  |                                           |
|  - liborcaxr_engine.so (Snapmaker v2.3.4)          |  |  - slic3r.wasm (Snapmaker v2.3.4 FFF)     |
|  - FFF Slicing + Plate Previews + Sidecars         |  |  - External Server (`server/server.js`    |
|  - ADMesh Repair (`startRepair`)                   |  |    with native OCCT CLI for remote        |
|  - CGAL Mesh Booleans (`startBoolean`)             |  |    slicing & `.step`/`.stp` tessellation) |
|  - OCCT STEP Tessellation (`startStepImport`)      |  |                                           |
+----------------------------------------------------+  +-------------------------------------------+
```

### 2. Closing Missing Model Preparation and Geometry Gizmos (`P5.3`, `P5.6`, `P5.9`)

#### 2.1 Planar Cut Tool with Connectors (`tool_cut`)
*   **Domain Module (`core/crates/orcaxr-project/src/cut.rs`)**:
    *   Operates on `(state: &ProjectState, assets: &AssetRepository, ...)` using session-owned preparation (`SessionPool`) and commits via `StagedWork` / `CapturedCommand` through `CommandBus` (`CommandContext<'_, P>`), never bypassing the command bus to mutate `ProjectStore` directly or serializing mesh buffers into JSON wire intents.
    *   Defines `CutPlaneSpec` (object/instance target, plane Z height and normal vector in `js_math` IEEE-754 arithmetic, keep-upper flag, keep-lower flag, place-on-cut-face flags, and split-to-objects vs. split-to-parts mode) and `CutConnectorSpec` (type: `Plug` | `Dowel` | `Snap`, shape: `Circle` | `Triangle` | `Square` | `Hexagon`, depth mm, size mm, radial/axial tolerance mm, and 2D anchor positions on the cut plane).
    *   Executes triangle-plane clipping using `orcaxr_project::js_math`, chains intersection segments into closed 2D contour loops on the cut plane, triangulates planar end-caps via deterministic ear-clipping, and materializes `CutConnectorSpec` without requiring a 3D CSG kernel in `orcaxr-project`: male plugs are emitted as `VolumeRole::ModelPart` child volumes (`drawn.rs` parametric primitive generator) and female sockets/dowel cavities are emitted as `VolumeRole::NegativeVolume` child volumes on the receiving split part/object.
    *   Pages cut-contour preview segments through the binary overlay packet channel (`MAX_PAGE = 16 MiB`) and commits an atomic `CutObject` command on the command bus that increments `topologyRevision`, clears invalidated facet paint after user confirmation when painted facets are bisected, and records a single undo entry.

#### 2.2 Auto-Orient Flat-Face Detector (`tool_face_detector`)
*   **Placement Planner (`core/crates/orcaxr-project/src/placement/mod.rs`)**:
    *   Extends the existing placement planner (`placement::plan` / `lay_on_face` / `bounds_with`) with `PlacementRequest::AutoOrient { instance_ids }` rather than creating a separate command or module.
    *   Evaluates composite instance-scaled `ModelPart` meshes (`state: &ProjectState, assets: &AssetRepository`), pre-filters outer convex-hull / coplanar facet clusters to bound work on 2,000,000-facet models, scores candidate bottom normals by base contact area, overhanging surface area above the active profile's support threshold angle, and center-of-mass height, and returns a `wire::PlacementPlan` containing each instance's rotation quaternion and `z = 0` bed-drop translation.
    *   Commits through the existing `SetInstanceTransforms` command so auto-orienting one or multiple selected instances is a single undoable step across Web DOM, WebXR, Android Flat, and Android XR.

#### 2.3 Interactive Variable Layer Height Conflict Guards and Z-Profile Scrubbing (`P5.9`)
*   **Conflict Enforcement & Reuse (`core/crates/orcaxr-project/src/layer_heights.rs`)**:
    *   Reuses the existing `layer_heights::adjust` (`Action::{Increase, Decrease, Reduce, Smooth}`), `layer_heights::smooth`, `layer_heights::adaptive`, `layer_heights::reset`, and `LayerHeightCommand` (`AdjustLayerHeightProfile` in `commands/layer_heights.rs`).
    *   Adds `check_layer_height_conflicts(state: &ProjectState, object_id: &ObjectId) -> Vec<LayerHeightConflict>` to detect and report conflicts when organic tree support is enabled, when multiple objects on a plate have incompatible prime-tower layer profiles, or when an edit band overlaps height intervals owned by `layer_config_ranges`.
    *   Connects interactive pointer/touch/ray Z-profile scrubbing in `VariableLayerHeightCard` (`ModelToolOverlays.kt` on Android Flat), `SpatialToolRail.kt` (Android XR), and Web DOM/WebXR (`XrToolRail.ts`) to `AdjustLayerHeightProfile` using a bounded gesture loop (at most one in-flight edit and one latest pending stroke, coalesced by `gesture_id`).

#### 2.4 STEP (`.step` / `.stp`) CAD Import via `:engine` and External Engine Server (`P5.6`)
*   **Android (`:engine` OCCT Tessellation)**:
    *   Extends `tools/native-engine/adapter/engine_adapter.h`, `engine_adapter.cpp`, `engine_jni.cpp`, and `ILocalEngine.aidl` with `orcaxr_step_request` and `boolean startStepImport(String jobId, long inputBytes, String inputSha256, double linearDeflection, double angularDeflection, IBinder owner)`.
    *   `orcaxr_engine_step_import` verifies the staged input file in `noBackupFilesDir/jobs/<jobId>` via `verify_input` (`O_NOFOLLOW` + SHA-256), invokes upstream `Slic3r::load_step` (`OCCT` `TKSTEP`/`TKXSBase`/`TKMesh`, already linked in `liborcaxr_engine.so`), checks the adapter's internal `cancel_requested` atomic flag, and writes a bounded binary mesh output (`MAX_MESH_BYTES = 512 MiB`) with SHA-256 digest verification for transactional admission through `orcaxr_archive::models` (`importPrepareGeometry`).
*   **Web (`web/src/project/import/formats/index.ts` & `ModelImportParser.ts`)**:
    *   Because `Format/STEP.cpp` and OCCT are excluded from the Emscripten WASM build (`wasm/patches/snapmaker-fork-wasm-port.diff`), Web `.step`/`.stp` intake routes through the configured external engine server (`P5.6`) inside `web/src/project/import/formats/index.ts` and `ModelImportParser.ts`, feeding the resulting binary mesh buffer into `orcaxr_archive::models` (`importPrepareGeometry`), or reports a clear capability diagnostic when no external engine server is configured.

### 3. Complete Engine Settings Schema, Predicates, and Android Action Parity (`P3`, `P6.1`, `P6.2`)

#### 3.1 Option Schema & Predicate Evaluation (`tools/settings-schema/` & `orcaxr_project::settings`)
*   Updates `tools/settings-schema/gui-source-parser.mjs` and `source-parser.mjs` to resolve the 4 ambiguous duplicate-owner literal placements (`chamber_temperature`, `outer_wall_acceleration`, `retract_lift_above`, `retract_lift_below`), bind the 4 `create_line_with_widget` custom widgets (`"filament_ramming_parameters"`, `"compatible_printers"`, `"compatible_prints"`, and `"printable_area"`) and 26 dynamic placements, and emit parent-child enablement predicate metadata into `web/src/settings/generated/engine-options.schema.json`.
*   Extends `core/crates/orcaxr-project/src/settings/options/mod.rs`, `settings/editor/panel.rs` (`dependency_enabled`), and `settings/editor/fields.rs` (`assess_support`) over `ConfigView<'a>` and `scoped::Target::LayerRange` so dependent settings disabled by a parent toggle expose their controlling key and reset-to-inherited state across Web and Android.

#### 3.2 Closing the Android Catalog Registration & Routing Gap (`AppActions.kt` & `ProjectModel.kt`)
*   Updates `AppActions.kt`, `ActionTexts.kt` (`LABELS` and `HINTS`), `OrcaActionGlyphs.kt`, `ProjectEditing.kt`, and `ProjectModel.kt` to register and route all implemented FFF catalog actions:
    *   **Existing ViewModel Capabilities Newly Registered in `AppActions` / `ActionTexts`**: `filament_virtual_mutate`, `filament_remap`, `add_height_range`, `objects_convert_volume_role`, `objects_rename`, `objects_assign_filament`, `objects_select`, `objects_reveal`, `objects_edit_layer_range`, `layer_event_mutate`, `simplify_preview`, `simplify_apply`, `simplify_cancel`, `brim_ears_configure`, `brim_ears_remove`, `emboss_configure`, `svg_configure`, `measure_clear`, `paint_configure`, `paint_erase_all`, `paint_select_filament_1`..`9`, `activate_plate`, `rename_plate`, `reorder_plates`, `set_plate_printable`, `settings_apply_project`, `settings_apply_scoped`, `preview_configure`, `toggle_preview`, `view_open_gcode`, `file_open_gcode`, `file_import_config`, `file_import_zip`, `file_open_recent`, `file_recover_project`, `file_download_recovery`, `file_discard_recovery`, `help_startup_recovery`, `load_model_from_path`, `scan_network`, `printer_test_connection`, `printer_pause_print`, `printer_resume_print`, `printer_cancel_print`, `printer_emergency_stop`, `printer_firmware_restart`, `printer_browse_storage`, `printer_print_stored_file`, `printer_rename_stored_file`, `printer_download_stored_file`, `printer_delete_stored_file`, `printer_console_send`, `printer_run_macro`, `printer_list_macros`, `printer_show_status`, `printer_view_history`, and `view_webcam`.
    *   **Newly Implemented FFF Domain Actions**: `tool_cut` and `tool_face_detector`.
    *   **Intentional FFF-Excluded / `Status::Unavailable` Actions**: `tool_hollow` (SLA-only), `view_perspective_toggle` and `view_auto_perspective` (`ADAPT-14`), `view_show_gcode_window`, and `help_config_folder` (`ADAPT-01`/`ADAPT-06`) have localized labels and unavailability reasons in `ActionTexts.kt` while remaining excluded from `AppActions.PERFORMED`.

#### 3.3 Design Token Contrast Lock (`web/src/ui/tokens.ts` & `OrcaTokens.kt`)
*   Locks the WCAG 2.2 AA-verified color tokens in `web/src/ui/tokens.ts` and generated `android/app/src/main/java/dev/orcaxr/nativeapp/theme/OrcaTokens.kt` (`node tools/cross-platform/android-tokens.mjs --write`) as the single design authority across all four targets.

### 4. Progressive-Disclosure UX and 4-Anchor Spatial Cockpit (`P10`)

To make all FFF actions and 809 settings usable on both touchscreens and headsets while preserving central viewport area, OrcaXR uses a **4-Anchor Progressive-Disclosure Architecture**:

```text
+-----------------------------------------------------------------------------------+
| [Workspace] [Prepare] [Preview] [Device] [Project]    [Save] [Undo] [Redo] [/] [O]|  <- 1. Top Menu Bar
+------------------------+---------------------------------------+------------------+
| 2. Tool Rail           |                                       | 3. Right 3-Tab   |
| +--------------------+ |                                       |    Inspector     |
| | Transform          | |                                       | [Objects|Fil|Set]|
| |  Move          (G) | |                                       | ---------------- |
| |  Rotate        (R) | |                                       | Plates (2)   [+] |
| |  Scale         (S) | |           CENTRAL 3D BED              | [Plate 1] [Pl 2] |
| |  Lay Flat          | |              VIEWPORT                 | ---------------- |
| |  Auto-Orient       | |          (Filament / Three)           | > Helmet.3mf  [v]|
| |  Cut (Plane)       | |                                       |   - Visor (H2)   |
| |   [Inline Ctx Bar] | |                                       |   - Range 0-12mm |
| | Paint (5 channels) | |                                       | ---------------- |
| | Mesh & Plate       | |                                       | [Slice]   [Send] |
| +--------------------+ |                                       |                  |
+------------------------+---------------------------------------+------------------+
|         4. Bottom Preview Layer/Move Scrubber (Active in Preview Mode)            |
+-----------------------------------------------------------------------------------+
```

#### 4.1 Dynamic Tool Rail with Inline Contextual Controls (`SpatialToolRail.kt`, `WorkspaceToolbar.kt`, `XrToolRail.ts`)
*   Replaces the hardcoded 19-action list in `SpatialToolRail.kt` with a catalog-driven group layout (`Transform`, `Paint`, `Mesh`, `Plate`, plus `More`) matching `XrToolRail.ts`, fixing `"edit_cut"` -> `"tool_cut"` and adding `"tool_face_detector"` and `"tool_svg"` in `SpatialToolRail.kt` and fixing `"tool_emboss"` -> `"add_emboss"` in `XrToolRail.ts`. Every `xr-toolbar` action renders with a >= 58 mm (`58.dp`) target, icon glyph, and localized text label.
*   To respect WebXR's single-`UICard` pivot contract (`docs/engineering/xr-and-ui.md`) and prevent horizontal viewport starvation on `< 1200.dp` Android XR / tablet viewports, active-tool contextual controls (brush size, filament swatches, cut plane Z stepper, connector toggles, VLH action buttons, brim-ear radius, explosion factor) render **inline inside the tool rail card** (`drawContextual` in `XrToolRail.ts` and an inline expandable section in `SpatialToolRail.kt`).

#### 4.2 3-Tab Right Inspector (`SpatialInspector.kt`, `InspectorPanels.kt`)
*   Upgrades `SpatialInspector.kt` from a read-only object/plate list into a 3-tab spatial inspector:
    *   **Tab 1 — `Objects & Plates`**: Plate chips with Add/Duplicate/Delete/Printable controls, hierarchical Object/Volume/Instance/Height-Range rows, inline filament badge and printability toggle, and contextual actions (`Rename`, `Convert Role`, `Add Height Range`, `Split`, `Clone`, `Delete`).
    *   **Tab 2 — `Filaments & FullSpectrum`**: Per-head physical filament preset pickers (`H-1`..`H-4`), `Sync Filaments From Printer`, and FullSpectrum virtual filament actions (`filament_virtual_mutate`, `filament_remap`, `recreate_model_colors`).
    *   **Tab 3 — `Scoped Settings`**: Quick access to Settings mode (`Simple` / `Advanced` / `Develop`), scope overrides (`settings_apply_project`, `settings_apply_scoped`), and preset library actions.
*   Replaces all 6 hardcoded English literals in `SpatialInspector.kt` (plate count header, object count header, empty-object placeholder, add-plate button label, default item fallback label, and toggle-printability accessibility description) with localized string resources generated from `contracts/android-strings.json`.

#### 4.3 Modal Wizard Sheet & Pointer Pass-Through Suppression (`SpatialCockpit.kt`, `SceneGestureGuard.ts`)
*   Adds an explicit root `pointerInput` consumption modifier on `SpatialToolRail`, `SpatialInspector`, `SpatialMenuBar`, `SpatialPreviewScrubber`, and modal wizard sheets in `SpatialCockpit.kt` so touches and rays on panel padding or headers never pass through to `FilamentScene`.
*   Extends `SceneToolMode` in `web/src/ui/xr/SceneGestureGuard.ts` to include `'cut'` and `'vlh'` so active planar-cut and variable-layer-height drags suppress conflicting scene gestures.

#### 4.4 Adaptive Android Flat Layouts (`WorkspaceScreen.kt`, `ModelToolOverlays.kt`)
*   Adds `CutToolCard` in `ModelToolOverlays.kt` (plane Z height, normal tilt, keep-upper/keep-lower toggles, place-on-cut-face toggles, split-to-objects vs. split-to-parts toggle, and Plug/Dowel/Snap connector controls) and enhances `VariableLayerHeightCard` with interactive Z-profile curve dragging and conflict banner diagnostics.

### 5. Per-Surface Android XR Parity Auditing (`tools/parity/release-report.mjs`)

*   Updates `tools/parity/release-report.mjs` to replace the stubbed Android XR target evaluation with `readAndroidXrActions()`.
*   `readAndroidXrActions()` verifies that an action is:
    1. Registered in `AppActions.PERFORMED` with a localized label in `ActionTexts.LABELS`,
    2. Not marked `xrExcluded` (`xr_unsupported_reason.is_some()`) or `Status::Unavailable` in `core/crates/orcaxr-contracts/src/capabilities/generated.rs`, and
    3. Reachable on its declared XR surface (`Surface::XrToolbar` -> `SpatialToolRail.kt`, `Surface::XrMenu` / `Surface::XrPrimary` -> `SpatialMenuBar.kt`, `Surface::XrInspector` / `Surface::XrContext` -> `SpatialInspector.kt`, `Surface::CommandPalette` -> `SpatialCockpit.kt`).

## Alternatives Considered

### Alternative A: Pure-Rust B-Rep STEP Parser and Triangulator Inside `orcaxr-archive`

*   **Pros**: Provides a single shared Rust implementation across Web WASM and Android JNI without invoking C++ OpenCASCADE (`OCCT`).
*   **Cons**: Existing pure-Rust STEP/NURBS crates do not match upstream OpenCASCADE's B-rep sewing, fillet trimming, and healing tolerances on industrial CAD files, and compiling a B-rep kernel into `orcaxr-archive` threatens the 12 MiB `project-wasm` bundle size ceiling enforced by `package-browser-core.mjs`.
*   **Reason for Rejection**: Insufficient geometric parity with upstream Snapmaker OrcaSlicer `v2.3.4` OpenCASCADE on complex STEP assemblies and excessive binary size pressure on the 12 MiB browser core WASM bundle.

### Alternative B: Separate Browser `step_occt.wasm` Worker Compilation

*   **Pros**: Allows browser-only offline `.step`/`.stp` tessellation without an external server.
*   **Cons**: `wasm/patches/snapmaker-fork-wasm-port.diff` explicitly excludes `Format/STEP.cpp` and OpenCASCADE from the Emscripten build; maintaining a second ~15–25 MiB Emscripten OCCT WASM build duplicates C++ build infrastructure when Android `:engine` and the native server CLI already link `TKSTEP`, `TKXSBase`, and `TKMesh`.
*   **Reason for Rejection**: Violates codebase reuse by duplicating OpenCASCADE build pipelines when `:engine` (on Android) and the external engine server (on Web, per `docs/parity.md` `P5.6`) already compile and link upstream `Slic3r::load_step`.

### Alternative C: Multi-Window Detachable Floating Spatial Panels per Feature Domain

*   **Pros**: Lets power users in Android XR Full Space, WebXR, and large tablets float separate simultaneous panels for the Object Tree, FullSpectrum Mixer, Process Settings, Active Tool Parameters, and Calibration wizards.
*   **Cons**: Increases GPU overdraw and raycast hit-testing overhead across multiple concurrent spatial cards when viewing 2,000,000-facet meshes, occludes the central 3D build plate in passthrough XR, and cannot share a unified layout mental model with compact phone screens.
*   **Reason for Rejection**: Unbounded floating panels degrade frame-time stability on large meshes, increase raycast occlusion in XR, and fragment the layout architecture between mobile and spatial targets.

### Alternative D: Minimal 6-Button Toolbar with Command-Palette-First Access for Secondary Tools

*   **Pros**: Maximizes unobstructed 3D viewport area and keeps permanent UI chrome minimal across phones and headsets.
*   **Cons**: Hides model preparation gizmos (`tool_cut`, `tool_face_detector`, `add_emboss`, `tool_svg`, `tool_brim_ears`, `variable_layer_height`) behind text search, forcing headset users to invoke the virtual keyboard (`Keyboard.js` / Android IME) for routine modeling operations and obscuring available tools from new users.
*   **Reason for Rejection**: Degrades visual discoverability of preparation tools and forces high-friction virtual keyboard typing in XR headsets.

### Alternative E: Jetpack XR SceneCore Mesh Entities for the Interactive 3D Build Plate

*   **Pros**: Uses a single Jetpack XR SceneCore scene graph for both 2D spatial panels and 3D build-plate geometry.
*   **Cons**: As documented in `docs/engineering/native-core.md`, although the SceneCore `rc01` prototype uses the same `MeshPacking` budget (`16,384` facets / `983,040` bytes per call), `CustomMesh` is immutable (`1,966,080`-byte two-chunk replacement for a `4,096`-facet paint stroke vs. Filament's `49,152`-byte color subrange upload), crashes with `SIGABRT` in `libimpress_api_jni.so` (`owned_ptr.h:657`) on `CustomMesh.close()`, cannot dispose replaced `MeshEntity` instances (`Entity.dispose()` restricted), saturates CPM split-engine subspaces (`246` entities for `2M` facets), and lacks ray picking, clipping planes, and float toolpath colors.
*   **Reason for Rejection**: Empirical qualification on Samsung Galaxy XR (`SM-I610`) demonstrated that SceneCore `rc01` cannot sustain low-latency 5-channel facet painting, disposal, and picking on 2,000,000-facet fixtures; the hybrid architecture (SceneCore spatial UI panels + Filament/OpenXR interactive 3D viewport) is required.

--------------------------------------------------------------------------------

## Risks & Mitigations

*   **Single-Slot `:engine` Contention and Android 15+ Foreground Service Quotas**:
    *   *Risk*: `LocalEngineService.kt` enforces a single active job slot (`if (running != null) return false`) and runs under `FOREGROUND_SERVICE_TYPE_DATA_SYNC`, which is subject to Android 15+ (API 35–37) timeout and background-start restrictions. Starting a STEP import while a slice, repair, or boolean operation is running will reject the request.
    *   *Mitigation*: `ProjectWorkspace.kt` serializes `:engine` job submissions through the workspace actor, surfaces an explicit busy-engine refusal if a slice or repair is already running, and reuses `LocalEngineClient.kt`'s existing owner-binder `linkToDeath` and `10,000 ms` cancellation escalation deadline (`process.killProcess` on the isolated `:engine` process) so hung OCCT jobs never exhaust foreground service quota.
*   **Multi-Solid STEP Assembly Memory and Complexity Ceilings**:
    *   *Risk*: Industrial STEP assemblies can tessellate into thousands of B-rep solids or exceed memory budgets inside `:engine`.
    *   *Mitigation*: `orcaxr_engine_step_import` enforces `verify_input` (`MAX_INPUT_BYTES = 512 MiB`, `O_NOFOLLOW`, SHA-256), caps output at `MAX_MESH_BYTES = 512 MiB` and `MAX_STEP_SOLIDS = 2,048`, polls `cancel_requested` between solids, and streams welded binary STL/mesh output into `orcaxr_archive::models` admission budgets.
*   **Non-Manifold / Degenerate Planar Cut Topologies and Connector Placement**:
    *   *Risk*: Cutting non-manifold meshes or placing connector sockets thicker than thin-walled cross-sections can produce open contours or self-intersecting parts.
    *   *Mitigation*: `cut.rs` validates that the cut plane intersects the target's bounding box, chains closed contour loops with deterministic fallback for open/self-touching boundaries, validates that each `CutConnectorSpec` footprint lies strictly inside the closed cut polygon cross-section before admission, and emits connector sockets as `VolumeRole::NegativeVolume` child volumes so `libslic3r`'s Clipper/winding-number slicing pipeline resolves cavities cleanly at slice time.

--------------------------------------------------------------------------------

## Non-Functional Requirements

*   **Performance & Latency**:
    *   **Frame Rate**: Sustain 60 Hz (16.7 ms frame budget) on Android Flat and Web DOM viewports, and meet the native refresh budget on Samsung Galaxy XR in Full Space.
    *   **Interaction Latency**: p95 gesture-to-visible-preview latency <= 50 ms for gizmo drags, paint strokes, and Z-profile scrubbing; p95 command completion <= 250 ms for transforms and scoped setting edits on the 2,000,000-facet reference fixture.
    *   **Memory & Bundle Ceilings**: Browser `project-wasm` bundle must remain <= 12 MiB (`package-browser-core.mjs`). Native mesh upload staging remains bounded at <= 983,040 bytes in flight, and 20 repeated open/edit/slice/preview/close cycles must return to baseline memory without leaking native handles or worker threads.
    *   **Cancellation**: UI acknowledges slice, STEP import, boolean, or repair cancellation within 100 ms, using `LocalEngineClient.kt`'s 10-second cancellation escalation deadline for terminating an unresponsive `:engine` process.
*   **Security & Privacy**:
    *   **Process Isolation**: All native C++ execution (`libslic3r`, OpenCASCADE STEP tessellation, ADMesh repair, CGAL booleans) runs in the unexported `:engine` service process (`LocalEngineService.kt`) using owner-token-guarded private staging directories (`noBackupFilesDir/jobs/<id>`), protecting the editor process and unsaved user documents from native crashes or hostile geometry inputs.
    *   **Network & AI Consent**: Printer communication uses local-network Moonraker HTTP/WebSocket with Android Keystore credential storage (`ACCESS_LOCAL_NETWORK`). Smart Paint and external slicer/STEP server requests require explicit per-provider payload consent and never gate offline startup.
*   **Accessibility & Localization**:
    *   **WCAG 2.2 AA & Spatial Ergonomics**: All four targets enforce WCAG 2.2 AA contrast ratios (`tokens.ts` / `OrcaTokens.kt`), keyboard focus restoration, screen-reader/TalkBack semantics, reduced-motion overrides (`OrcaMotionScope`), and >= 58 mm (`58.dp`) labelled physical targets in XR (`XrSpatialTokens.MinTouchTarget`).
    *   **19-Locale Completeness**: Zero hardcoded UI strings in Kotlin or TypeScript; all user-facing strings originate from `contracts/android-strings.json` and web locale catalogs across 19 languages plus pseudo-locales (`en-XA`, `ar-XB`).
*   **Rollout & Rollback**:
    *   Retain the TypeScript session fallback adapter and previous compatible APK/WASM artifacts for one full release qualification cycle. Preserve unknown 3MF metadata fields and future-schema recovery snapshots without data loss across downgrades.

--------------------------------------------------------------------------------

### Additional Resources

*   [OrcaXR ↔ Snapmaker OrcaSlicer Parity Plan](file:///home/ignacio/OrcaXR/docs/parity.md)
*   [Native Android and Shared Rust Implementation Plan](file:///home/ignacio/OrcaXR/docs/android-native-rust-plan.md)
*   [XRBlocks and Application Surfaces Contract](file:///home/ignacio/OrcaXR/docs/engineering/xr-and-ui.md)
*   [Native-Core Build and Evidence](file:///home/ignacio/OrcaXR/docs/engineering/native-core.md)
*   [Project Contracts](file:///home/ignacio/OrcaXR/docs/engineering/project-contracts.md)
*   [Snapmaker OrcaSlicer `v2.3.4` (`9fd12ffb2b1b80c9fb4c14564754d2ec1573a626`)](https://github.com/Snapmaker/OrcaSlicer/tree/9fd12ffb2b1b80c9fb4c14564754d2ec1573a626)

### Future Improvements

*   **Display / Audio Smart Glasses Companion (`M7`)**: Build a separate lightweight companion package for display/audio glasses that connects to the host device to show live Moonraker print progress, layer completion, thermal alerts, and one-tap handoff into the full OrcaXR editor without projecting a full 3D slicer viewport onto glasses hardware.
*   **Device System Font Enumeration on Android (`SystemFonts`)**: Extend the Emboss Text tool (`add_emboss`) on Android to enumerate installed system fonts via `android.graphics.fonts.SystemFonts` alongside user-picked `.ttf`/`.otf` files.
*   **Rotation-Aware 2D Irregular Polygon Nesting (`P5.5`)**: Upgrade `arrange_all` from deterministic bounding-box shelf packing to concave Minkowski/NFP rotational nesting while preserving the deterministic seed and exclusion-zone invariants.

--------------------------------------------------------------------------------

## Detailed Implementation Plan

### Execution Phases & Checkpoints

*   **Phase 1 — Protocol Intents, Settings Schema, Design Tokens & Localization Codegen** (Target Items 1–4)
    *   *Checkpoint*: `node tools/cross-platform/generate-project-intents.mjs && node tools/cross-platform/android-strings.mjs && node tools/cross-platform/android-tokens.mjs && npm --prefix web run settings:verify`
*   **Phase 2 — Shared Rust Domain & Archive Core (`orcaxr-project`, `orcaxr-archive`)** (Target Items 5–9)
    *   *Checkpoint*: `cargo +1.94.1 test --manifest-path core/Cargo.toml --workspace --all-features --locked`
*   **Phase 3 — Native `:engine` STEP Tessellation & Web STEP / Gizmo Action Wiring** (Target Items 10–12)
    *   *Checkpoint*: `node tools/cross-platform/generate-action-catalog.mjs && npm --prefix web test`
*   **Phase 4 — Rust JNI/WASM Bindings, Android Action Parity & 4-Anchor Spatial Cockpit UX** (Target Items 13–17)
    *   *Checkpoint*: `./android/gradlew -p android :app:testDebugUnitTest :core-bridge:testDebugUnitTest :renderer-api:testDebugUnitTest`
*   **Phase 5 — Honest Android XR Parity Auditing, End-to-End Verification & Canonical Docs** (Target Items 18–20)
    *   *Checkpoint*: `npm --prefix web run parity:report:check && npm --prefix web run build`

### Target Files to Create/Modify

#### 1. `contracts/project-intents.json`, `contracts/generated/project-intents.ts`, `core/crates/orcaxr-contracts/src/project_intent_types.rs`, and `android/core-bridge/src/main/java/dev/orcaxr/core/ProjectIntents.kt` ([Modify])

*   **Type / Scope**: Cross-Platform Protocol Schema and Generated Types
*   **Proposed Changes**:
    *   **What**:
        *   Add `PlacementAutoOrient` (`{ kind: "autoOrient", instanceIds: IdList (1..256) }`) to the `PlacementRequest` union in `contracts/project-intents.json`.
        *   Add `CutConnectorSpec` (`{ kind: "plug" | "dowel" | "snap", shape: "circle" | "triangle" | "square" | "hexagon", depthMm: number (0.5..100.0), sizeMm: number (1.0..100.0), toleranceMm: number (0.0..2.0), offsetXMm: number (-500.0..500.0), offsetYMm: number (-500.0..500.0) }`, max 32 connectors) and `CutPlaneSpec` (`{ instanceId: Id, zMm: number (0.01..1000.0), normalX: number (-1.0..1.0), normalY: number (-1.0..1.0), normalZ: number (-1.0..1.0), keepUpper: boolean, keepLower: boolean, placeUpperOnCut: boolean, placeLowerOnCut: boolean, splitToParts: boolean, confirmClearPaint: boolean, connectors: CutConnectorSpec[] }`).
        *   Run `node tools/cross-platform/generate-project-intents.mjs --write` to update `contracts/generated/project-intents.ts`, `core/crates/orcaxr-contracts/src/project_intent_types.rs`, and `android/core-bridge/src/main/java/dev/orcaxr/core/ProjectIntents.kt`.
    *   **Why**: Keeps all wire payloads strictly within `maxBytes: 1048576` and `maxNodes: 131072` while providing identical generated types across TypeScript, Rust, and Kotlin.

#### 2. `contracts/android-strings.json`, `android/app/src/main/res/values/strings.xml`, `android/app/src/main/res/values-*/strings.xml`, and `web/public/l10n/*.json` ([Modify])

*   **Type / Scope**: Localization Source Catalog and Generated Android/Web Resources
*   **Proposed Changes**:
    *   **What**:
        *   Add string keys across all 19 locales and 2 pseudo-locales (`en-XA`, `ar-XB`) for the Planar Cut tool (`cut_plane_z`, `cut_mode_objects`, `cut_mode_parts`, `cut_keep_upper`, `cut_keep_lower`, `cut_place_on_cut`, `cut_connector_add`, `cut_connector_plug`, `cut_connector_dowel`, `cut_connector_snap`), Auto-Orient (`tool_face_detector`), and the 3-tab `SpatialInspector` headers and replacements for all 6 hardcoded English literals in `SpatialInspector.kt`: `"Plates (${plates.size})"` (`xr_inspector_plates_header`), `"Objects (${rows.size})"` (`xr_inspector_objects_header`), `"No objects in project"` (`xr_inspector_no_objects`), `"Add plate"` (`xr_inspector_add_plate`), `"Item"` (`xr_inspector_item_fallback`), and `"Toggle printability"` (`xr_inspector_toggle_printability`), plus tab labels (`xr_inspector_tab_objects`, `xr_inspector_tab_filaments`, `xr_inspector_tab_settings`).
        *   Run `node tools/cross-platform/android-strings.mjs --write`.
    *   **Why**: Eliminates all hardcoded English string literals in `SpatialInspector.kt` and supplies localized strings across all 19 locales.

#### 3. `tools/settings-schema/gui-source-parser.mjs`, `tools/settings-schema/source-parser.mjs`, and `web/src/settings/generated/engine-options.schema.json` ([Modify])

*   **Type / Scope**: Node.js Settings Schema Extractor and Generated Schema
*   **Proposed Changes**:
    *   **What**: Resolve the 4 ambiguous duplicate-owner literal placements (`chamber_temperature`, `outer_wall_acceleration`, `retract_lift_above`, `retract_lift_below`), bind the 4 `create_line_with_widget` custom widgets (`"filament_ramming_parameters"`, `"compatible_printers"`, `"compatible_prints"`, `"printable_area"`) and 26 dynamic placements, and emit parent-child enablement predicate metadata into `web/src/settings/generated/engine-options.schema.json`.
    *   **Why**: Completes `P6.1` schema extraction and predicate metadata against pinned Snapmaker OrcaSlicer `v2.3.4`.

#### 4. `tools/cross-platform/android-tokens.mjs`, `android/app/src/main/java/dev/orcaxr/nativeapp/theme/OrcaTokens.kt`, `android/app/src/main/java/dev/orcaxr/nativeapp/theme/OrcaActionGlyphs.kt`, and `android/app/src/main/res/drawable/ic_symbol_*.xml` ([Modify])

*   **Type / Scope**: Design Tokens and Action Icon Glyph Mapping
*   **Proposed Changes**:
    *   **What**: Ensure every catalog action registered in `AppActions.kt` and `ActionTexts.kt` has a mapped drawable symbol in `OrcaActionGlyphs.kt` and `tools/cross-platform/android-tokens.mjs`, and run `node tools/cross-platform/android-tokens.mjs --write`.
    *   **Why**: Satisfies `AppActionsTest.kt`'s assertion that every action in `ActionTexts.LABELS` resolves a non-null icon resource in `OrcaActionGlyphs.forAction`.

#### 5. `core/crates/orcaxr-project/src/placement/mod.rs` ([Modify])

*   **Type / Scope**: Shared Rust Placement Planner
*   **Proposed Changes**:
    *   **What**: Implement `auto_orient(state: &ProjectState, assets: &AssetRepository, ids: &[Vec<u16>]) -> Result<Vec<(InstanceId, Pose)>, Refusal>` and wire `wire::PlacementRequest::AutoOrient` in `placement::plan`. Pre-filter coplanar outer hull normals across composite instance-scaled `ModelPart` volumes, score candidate bottom normals using `js_math` by contact area, overhang area above the support threshold angle, and center-of-mass height, and compute the resulting pose via `lay_on_face` and `bounds_with` (`z = 0` bed drop).
    *   **Why**: Implements `tool_face_detector` (`Auto Rotate` / `Auto Face Orientation`) as a deterministic placement plan that commits through `SetInstanceTransforms`.

#### 6. `core/crates/orcaxr-project/src/cut.rs` ([Create]), `core/crates/orcaxr-project/src/lib.rs`, and `core/crates/orcaxr-project/src/commands/topology.rs` ([Modify])

*   **Type / Scope**: Shared Rust Planar Cut Module and Topology Command
*   **Proposed Changes**:
    *   **What**: Implement `preview_planar_cut(state: &ProjectState, assets: &AssetRepository, spec: &CutPlaneSpec) -> Result<CutPreview, CutRefusal>` and staged `prepare_planar_cut(state: &ProjectState, assets: &AssetRepository, spec: &CutPlaneSpec) -> Result<PreparedPlanarCut, CutRefusal>` in `cut.rs`, using `js_math` triangle-plane clipping, closed 2D loop chaining, deterministic ear-clipping cap triangulation, and connector generation (`VolumeRole::ModelPart` for plugs and `VolumeRole::NegativeVolume` for dowel/socket cavities via `drawn.rs`). Commit via `CommandBus` (`commands/topology.rs`) with `topologyRevision` increment, facet-paint confirmation check, and atomic Undo/Redo rollback.
    *   **Why**: Delivers `tool_cut` (`P5.3.1`) across Web WASM and Android JNI within canonical staging and command-bus boundaries.

#### 7. `core/crates/orcaxr-project/src/layer_heights.rs` and `core/crates/orcaxr-project/src/commands/layer_heights.rs` ([Modify])

*   **Type / Scope**: Shared Rust Variable Layer Height Module
*   **Proposed Changes**:
    *   **What**: Add `check_layer_height_conflicts(state: &ProjectState, object_id: &ObjectId) -> Vec<LayerHeightConflict>` in `layer_heights.rs` (checking `layer_config_ranges` interval overlaps, organic tree support conflicts, and multi-object prime-tower profile conflicts) and enforce `layer_config_ranges` interval protection inside `layer_heights::adjust`.
    *   **Why**: Completes `P5.9` conflict detection while reusing existing `layer_heights::adjust` and `LayerHeightCommand::adjust`.

#### 8. `core/crates/orcaxr-project/src/settings/mod.rs`, `core/crates/orcaxr-project/src/settings/options/mod.rs`, `core/crates/orcaxr-project/src/settings/editor/panel.rs`, and `core/crates/orcaxr-project/src/settings/editor/fields.rs` ([Modify])

*   **Type / Scope**: Shared Rust Settings Resolution and Editor Availability
*   **Proposed Changes**:
    *   **What**: Extend `settings/options/mod.rs`, `settings/editor/panel.rs` (`dependency_enabled`), and `settings/editor/fields.rs` (`assess_support`) to evaluate parent-child enablement predicates and expose controlling parent keys (`disabled_by_key`) and reset-to-inherited availability across `ConfigView<'a>` and `scoped::Target::LayerRange`.
    *   **Why**: Enforces parent-child setting dependencies and inheritance indicators identically in Web and Android inspectors (`P6.1`–`P6.2`).

#### 9. `core/crates/orcaxr-archive/src/models/mod.rs` and `core/crates/orcaxr-archive/src/models/stage.rs` ([Modify])

*   **Type / Scope**: Shared Rust Model Intake and Staging
*   **Proposed Changes**:
    *   **What**: Ensure tessellated STEP solid meshes produced by `:engine` (`orcaxr_engine_step_import`) or the external server pass through `models` staging (`importPrepareGeometry`) with deterministic vertex welding, millimeter bounds validation, part-name disambiguation, and asset-budget enforcement.
    *   **Why**: Preserves canonical asset invariants and hostile-input bounds for `.step`/`.stp` imports (`P5.6`).

#### 10. `tools/native-engine/adapter/engine_adapter.h`, `tools/native-engine/adapter/engine_adapter.cpp`, `tools/native-engine/adapter/engine_jni.cpp`, and `tools/native-engine/build-engine-adapter.py` ([Modify])

*   **Type / Scope**: C++ Native Engine Adapter (`liborcaxr_engine.so`)
*   **Proposed Changes**:
    *   **What**: Declare `orcaxr_step_request` (`job_directory`, `input_path`, `input_bytes`, `input_sha256`, `linear_deflection`, `angular_deflection`) and `int orcaxr_engine_step_import(const orcaxr_step_request* request, char* result, size_t capacity)` in `engine_adapter.h`. Implement `orcaxr_engine_step_import` in `engine_adapter.cpp` using `verify_input` (`O_NOFOLLOW` + SHA-256), `Slic3r::load_step` (`OCCT`), `cancel_requested` atomic polling, and bounded binary STL output (`MAX_MESH_BYTES = 512 MiB`) with output SHA-256 digest reporting, and expose the JNI entry point in `engine_jni.cpp`.
    *   **Why**: Executes C++ OpenCASCADE STEP tessellation inside the isolated Android `:engine` process.

#### 11. `android/app/src/main/aidl/dev/orcaxr/nativeapp/engine/ILocalEngine.aidl`, `android/app/src/main/java/dev/orcaxr/nativeapp/engine/NativeEngine.kt`, `android/app/src/main/java/dev/orcaxr/nativeapp/engine/LocalEngineService.kt`, and `android/app/src/main/java/dev/orcaxr/nativeapp/engine/LocalEngineClient.kt` ([Modify])

*   **Type / Scope**: Android `:engine` Process IPC and Lifecycle
*   **Proposed Changes**:
    *   **What**: Add `boolean startStepImport(String jobId, long inputBytes, String inputSha256, double linearDeflection, double angularDeflection, IBinder owner)` to `ILocalEngine.aidl`, bind the JNI call in `NativeEngine.kt`, and wire job staging, `owner.linkToDeath`, and 10-second cancellation escalation in `LocalEngineService.kt` and `LocalEngineClient.kt`.
    *   **Why**: Enables standalone offline STEP CAD imports on Android phones, tablets, Googlebooks, and Galaxy XR headsets inside the isolated `:engine` process.

#### 12. `web/src/actions/groups/gizmos.ts`, `web/src/actions/ActionRegistry.ts`, `web/src/project/import/formats/index.ts`, `web/src/project/import/ModelImportParser.ts`, `web/src/ui/xr/XrToolRail.ts`, `web/src/ui/xr/SceneGestureGuard.ts`, and `core/crates/orcaxr-contracts/src/capabilities/generated.rs` ([Modify])

*   **Type / Scope**: Web Action Catalog, STEP Import Routing, WebXR Tool Rail, and Generated Rust Catalog
*   **Proposed Changes**:
    *   **What**:
        *   Remove `'tool_face_detector'` from `UNAVAILABLE_TOOL_IDS` in `web/src/actions/groups/gizmos.ts` (keeping `'tool_hollow'` in `UNAVAILABLE_TOOL_IDS` with an explicit FFF-non-applicable reason in `ActionRegistry.ts`), add `context: ['object', 'plate']` to `tool_face_detector`, and remove `tool_cut` and `tool_face_detector` from `UNAVAILABLE_REASONS` / `CANONICAL_CUTOVER_GATED_REASONS` in `web/src/actions/ActionRegistry.ts`.
        *   Route `.step`/`.stp` files in `web/src/project/import/formats/index.ts` and `web/src/project/import/ModelImportParser.ts` through the external engine server when configured, feeding the resulting mesh into `importPrepareGeometry`.
        *   Fix `'tool_emboss'` -> `'add_emboss'` in `web/src/ui/xr/XrToolRail.ts` and add `'cut'` and `'vlh'` to `SceneToolMode` in `web/src/ui/xr/SceneGestureGuard.ts`.
        *   Run `node tools/cross-platform/generate-action-catalog.mjs --write` to update `core/crates/orcaxr-contracts/src/capabilities/generated.rs`.
    *   **Why**: Activates `tool_cut` and `tool_face_detector` across Web DOM, WebXR, and the generated Rust capability catalog while keeping `tool_hollow` accurately classified as SLA-only `Unavailable`.

#### 13. `core/crates/orcaxr-android/src/project/mod.rs`, `core/crates/orcaxr-wasm/src/project.rs`, `android/core-bridge/src/main/java/dev/orcaxr/core/NativeProject.java`, `android/core-bridge/src/main/java/dev/orcaxr/core/ProjectModelTools.kt`, and `android/core-bridge/src/main/java/dev/orcaxr/core/ProjectWorkspace.kt` ([Modify])

*   **Type / Scope**: Rust JNI/WASM Session Bindings and Android Core Bridge
*   **Proposed Changes**:
    *   **What**: Expose planar cut preview/commit, auto-orient placement planning, and VLH conflict inspection across `orcaxr-android/src/project/mod.rs`, `orcaxr-wasm/src/project.rs`, `NativeProject.java`, `ProjectModelTools.kt`, and `ProjectWorkspace.kt`.
    *   **Why**: Connects the shared Rust domain routines to both Web WASM workers and Android Jetpack Compose ViewModels.

#### 14. `android/app/src/main/java/dev/orcaxr/nativeapp/shell/AppActions.kt`, `android/app/src/main/java/dev/orcaxr/nativeapp/shell/ActionTexts.kt`, `android/app/src/main/java/dev/orcaxr/nativeapp/project/ProjectEditing.kt`, and `android/app/src/main/java/dev/orcaxr/nativeapp/project/ProjectModel.kt` ([Modify])

*   **Type / Scope**: Android Action Catalog and ViewModel Dispatcher
*   **Proposed Changes**:
    *   **What**: Register all 71 missing catalog labels/hints in `ActionTexts.LABELS` and `ActionTexts.HINTS`, add all implemented FFF catalog action IDs to `AppActions.PERFORMED`, and wire their handlers in `ProjectEditing.kt` and `ProjectModel.perform(id)`.
    *   **Why**: Closes the Android catalog parity gap against Web DOM (`221/226` FFF actions implemented, `112/115` upstream menu actions).

#### 15. `android/app/src/main/java/dev/orcaxr/nativeapp/MainActivity.kt`, `android/app/src/main/java/dev/orcaxr/nativeapp/workspace/ModelToolOverlays.kt`, `android/app/src/main/java/dev/orcaxr/nativeapp/workspace/WorkspaceScreen.kt`, `android/app/src/main/java/dev/orcaxr/nativeapp/workspace/WorkspaceToolbar.kt`, and `android/app/src/main/java/dev/orcaxr/nativeapp/project/InspectorPanels.kt` ([Modify])

*   **Type / Scope**: Android Flat Compose UI
*   **Proposed Changes**:
    *   **What**: Add `CutToolCard` in `ModelToolOverlays.kt`, add interactive Z-profile curve dragging and conflict banner display to `VariableLayerHeightCard`, and wire `tool_cut` and `tool_face_detector` into `WorkspaceToolbar.kt`, `WorkspaceScreen.kt`, `InspectorPanels.kt`, and `MainActivity.kt`.
    *   **Why**: Exposes the new preparation tools and progressive-disclosure layout on Android Flat phones, tablets, foldables, and Googlebook.

#### 16. `android/app/src/main/java/dev/orcaxr/nativeapp/xr/ui/SpatialCockpit.kt`, `android/app/src/main/java/dev/orcaxr/nativeapp/xr/ui/SpatialToolRail.kt`, `android/app/src/main/java/dev/orcaxr/nativeapp/xr/ui/SpatialInspector.kt`, and `android/app/src/main/java/dev/orcaxr/nativeapp/xr/ui/SpatialMenuBar.kt` ([Modify])

*   **Type / Scope**: Android XR Full Space Compose UI
*   **Proposed Changes**:
    *   **What**:
        *   Make `SpatialToolRail.kt` catalog-driven (`Transform`, `Paint`, `Mesh`, `Plate`, `More`) with >= `58.dp` labelled buttons, fix `"edit_cut"` -> `"tool_cut"`, add `"tool_face_detector"` and `"tool_svg"`, and render inline active-tool controls inside the rail card.
        *   Upgrade `SpatialInspector.kt` to a 3-tab spatial inspector (`Objects & Plates`, `Filaments & FullSpectrum`, `Scoped Settings`) and replace all 6 hardcoded English strings with `stringResource(...)` calls.
        *   Add root `pointerInput` pass-through suppression on all spatial overlays and a centered modal wizard sheet slot in `SpatialCockpit.kt`.
    *   **Why**: Completes the 4-Anchor Spatial Cockpit UX on Android XR without horizontal viewport starvation or unlocalized strings.

#### 17. `tools/parity/release-report.mjs` and `docs/parity/release-report.json` ([Modify])

*   **Type / Scope**: Automated Parity Auditing and Release Report
*   **Proposed Changes**:
    *   **What**: Implement `readAndroidXrActions()` in `tools/parity/release-report.mjs` verifying per-surface reachability across `SpatialToolRail.kt`, `SpatialMenuBar.kt`, `SpatialInspector.kt`, and `SpatialCockpit.kt` against `AppActions.PERFORMED`, `ActionTexts.LABELS`, and `generated.rs`, and regenerate `docs/parity/release-report.json` via `node tools/parity/release-report.mjs --write`.
    *   **Why**: Makes automated parity reporting truthful for Android XR alongside Web DOM, WebXR, and Android Flat.

#### 18. `core/crates/orcaxr-project/tests/prep_tools_parity.rs` ([Create]) and `android/app/src/test/java/dev/orcaxr/nativeapp/shell/AppActionsTest.kt` ([Modify])

*   **Type / Scope**: Rust Integration Tests and Android JVM Unit Tests
*   **Proposed Changes**:
    *   **What**:
        *   Create `core/crates/orcaxr-project/tests/prep_tools_parity.rs` testing: (1) Planar Cut happy paths (horizontal & tilted cuts, split-to-objects vs. split-to-parts, Plug/Dowel/Snap connectors materialized as `ModelPart`/`NegativeVolume` volumes, Undo/Redo round-trip) and edge cases (cut plane missing AABB refusal, connector footprint exceeding cross-section refusal, painted-facet bisection requiring `confirmClearPaint`); (2) Auto-Orient happy paths (overhanging L-bracket orienting onto largest flat support-free face with `z = 0` drop, multi-instance batch orient Undo/Redo) and edge cases (degenerate/empty selection refusal); (3) Variable Layer Height conflict detection (`layer_config_ranges` overlap protection, organic tree support conflict, multi-object prime-tower conflict); and (4) Settings dependency predicates (`dependency_enabled` and `disabled_by_key`).
        *   Update `android/app/src/test/java/dev/orcaxr/nativeapp/shell/AppActionsTest.kt` to assert full catalog label/hint/glyph coverage and FFF `PERFORMED` parity.
    *   **Why**: Verifies all newly implemented domain and UI parity requirements with deterministic unit and integration tests.

#### 19. `GEMINI.md`, `docs/parity.md`, `docs/android-native-rust-plan.md`, `docs/engineering/native-core.md`, and `docs/engineering/xr-and-ui.md` ([Modify])

*   **Type / Scope**: Canonical Engineering and Parity Documentation
*   **Proposed Changes**:
    *   **What**: Update task checkboxes, evidence ledger rows (`EVID-*`), capability counts, and architectural notes in the same commits as the implementation changes.
    *   **Why**: Required by the repository self-update mandate in `GEMINI.md` so canonical documentation never drifts from code.

### Verification Plan

*   **Compilation/Build**:
    *   Rust Workspace: `cargo +1.94.1 build --manifest-path core/Cargo.toml --workspace --all-targets --all-features --locked`
    *   Browser WASM Cores: `python3 tools/cross-platform/build-wasm.py && python3 tools/cross-platform/build-wasm.py --project && python3 tools/cross-platform/build-wasm.py --printer && node tools/cross-platform/package-browser-core.mjs --write && node tools/cross-platform/package-browser-core.mjs --project --write && node tools/cross-platform/package-browser-core.mjs --printer --write`
    *   Android Native Libraries & APKs: `python3 tools/cross-platform/build-android.py && python3 tools/native-engine/build-engine-adapter.py --export android/app/build/generated/engine && ./android/gradlew -p android :app:assembleDebug :app:assembleRelease :app:assembleDebugAndroidTest :core-bridge:assembleDebugAndroidTest --dependency-verification strict --no-daemon --console=plain`
    *   Web Bundle: `npm --prefix web run build`
*   **Unit Tests**:
    *   Rust Core & Archive Tests: `cargo +1.94.1 test --manifest-path core/Cargo.toml --workspace --all-features --locked` and `cargo +1.94.1 test --manifest-path core/Cargo.toml -p orcaxr-archive --release --locked`
    *   Android JVM Unit Tests: `./android/gradlew -p android :app:testDebugUnitTest :core-bridge:testDebugUnitTest :renderer-api:testDebugUnitTest`
    *   Web & Server Unit Tests: `npm --prefix web test` and `npm --prefix server test`
*   **Static Analysis & Linting**:
    *   Rust Format & Clippy: `cargo +1.94.1 fmt --manifest-path core/Cargo.toml --all -- --check` and `cargo +1.94.1 clippy --manifest-path core/Cargo.toml --workspace --all-targets --all-features --locked -- -D warnings`
    *   Android Lint & Artifact Verification: `./android/gradlew -p android :app:lintDebug` and `python3 tools/cross-platform/verify-artifacts.py --wasm --project-wasm --printer-wasm --apk android/app/build/outputs/apk/debug/app-debug.apk`
    *   Schema & Parity Checks: `npm --prefix web run settings:verify && npm --prefix web run profiles:verify && npm --prefix web run calibration:verify && npm --prefix web run parity:report:check`
*   **Test Coverage Requirement**:
    *   All FFF-applicable upstream `v2.3.4` actions in `generated.rs` mapped and verified across `webDom`, `webXr`, `androidFlat`, and `androidXr` in `docs/parity/release-report.json`; zero unlocalized strings across 19 locales; zero error diagnostics in `ProfileCatalog.diagnostics`.
*   **E2E/Integration**:
    *   Repository Gate: `./scripts/quality.sh`
    *   Dual-ABI Android Emulator Suites: `python3 tools/cross-platform/emulator-smoke.py` (API 34, 4 KB pages) and `python3 tools/cross-platform/emulator-smoke.py --api 37 --pages 16` (API 37, 16 KB pages)
    *   Physical Device & Hardware Gates: Connected workflow and XR cockpit verification on Samsung Galaxy XR (`SM-I610`), ARM64 phone/tablet, Googlebook, and supervised print qualification on Snapmaker U1 and Elegoo Centauri Carbon.

--------------------------------------------------------------------------------

<!-- Provenance: Indicates initial structural drafting via EGM. -->

*Drafted with EGM*
