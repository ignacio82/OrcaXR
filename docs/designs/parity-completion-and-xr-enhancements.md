# OrcaXR Parity Completion, Spatial XR Enhancements & Engine v2.3.5 Upgrade

*   **Author:** ignacio
*   **Status:** Approved for Implementation (Consolidated Review Applied)
*   **Date:** 2026-11-11

--------------------------------------------------------------------------------

## Overview

This document specifies a six-track advancement for OrcaXR across the shared Rust core (`core/crates/`), the Web browser slicer (`web/`), the native Android application (`android/`), and the C++ slicing engine (`third_party/SnapmakerOrca`). It addresses the remaining functional gaps between OrcaXR and Snapmaker OrcaSlicer, expands the Android XR Full Space spatial interface with a detachable printer monitor and a 1:1 physical-scale tabletop preview, completes curved-surface embossing and native Android font discovery, adds a deterministic geometry printability analyzer for the on-device voice and Model Context Protocol (MCP) assistant, and upgrades the pinned slicing engine baseline from Snapmaker OrcaSlicer `v2.3.4` to `v2.3.5`.

## The Problem

Although OrcaXR implements 221 of 226 catalog actions on 2D targets (Web DOM and Android Flat) and reports 200 of 226 actions on XR targets (WebXR and Android XR), six concrete limitations remain:

1.  **Incomplete Action Catalog Reporting, Native Camera Auto-Perspective, and `.3mf` Attachment Management**:
    *   In [`web/src/actions/ActionRegistry.ts`](../../web/src/actions/ActionRegistry.ts), `view_perspective_toggle` and `view_auto_perspective` are marked `unavailable` because WebXR's `xb.core.camera` (`ADAPT-14`) owns browser viewport projection. On native Android (`FilamentScene`), `view_perspective_toggle` already executes (`perspectiveOn` in [`ProjectModel.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/project/ProjectModel.kt)), but `view_auto_perspective` is missing and [`tools/parity/release-report.mjs`](../../tools/parity/release-report.mjs) does not credit Android native viewport actions or Android XR's Compose `Subspace` dialogs.
    *   `readAndroidXrActions` in [`tools/parity/release-report.mjs`](../../tools/parity/release-report.mjs) filters out actions carrying WebXR `xr_unsupported_reason` exclusions (such as `send_to_printer`, `add_emboss`, `tool_svg`, `tool_assembly`, `help_search`, `file_export_logs`, and `recreate_model_colors_fullspectrum`), even though Android XR `SpatialCockpit` renders all five navigation screens and Compose `AlertDialog` / SAF document flows inside the 3D `Subspace`.
    *   In [`docs/parity/release-report.json`](../parity/release-report.json), five of the eight absent upstream menu items belong to `AuxiliaryList::on_context_menu` (`Open`, `Import File`, `New Folder`, `Rename`, `Delete`). While `orcaxr-archive` preserves `Auxiliaries/` entries as `ExtensionBlob` records during `.3mf` round trips, users cannot view, attach, create folders in, rename, or remove auxiliary documentation, bills of materials, or reference images in the UI.
2.  **No Persistent Printer Monitoring Panel in Android XR**:
    *   In Android XR Full Space mode, viewing live Moonraker printer telemetry, the camera feed, or job controls (`Pause`, `Resume`, `Cancel`, `Emergency Stop`) requires switching the main cockpit to the `Device` navigation tab, which replaces the 3D build plate in the Center `SpatialMainPanel`. Moreover, [`DeviceModel.fetchFrame`](../../android/app/src/main/java/dev/orcaxr/nativeapp/device/DeviceModel.kt) currently calls blocking `.get()` on camera snapshot requests and decodes full bitmaps without explicit downsampling.
3.  **Lack of 1:1 Physical-Scale Inspection in Passthrough XR**:
    *   When preparing a part on a Samsung Galaxy XR headset in passthrough mode, the model is displayed inside the 2D `SpatialMainPanel` window at an arbitrary camera zoom factor. Operators cannot inspect the part at true 1:1 physical millimeter scale (`1 mm = 0.001 m`) over their physical desk or printer to verify wall clearance, overhang reach, and real-world dimensions before slicing. Simultaneously, uploading an unbounded multi-million-facet mesh to SceneCore risks exhausting headset GPU memory, and calling `CustomMesh.close()` while a `MeshEntity` still references it triggers `libimpress_api_jni.so` `SIGABRT` (`owned_ptr.h:657`) on Galaxy XR.
4.  **Missing Curved-Surface Embossing and System Font Discovery**:
    *   The Emboss Text tool in [`core/crates/orcaxr-project/src/emboss/mod.rs`](../../core/crates/orcaxr-project/src/emboss/mod.rs) and [`web/src/project/objects/emboss.ts`](../../web/src/project/objects/emboss.ts) currently cuts and joins flat planar text meshes. It ignores `useSurface` (projecting glyph vertices onto curved target mesh surfaces), `boldnessMm` (glyph contour offset), and `perGlyph` (orienting each glyph normal along the local surface curvature), and `emboss::prepare_text` does not yet receive the parent object's model triangles. On Android, users must manually pick a `.ttf` or `.ttc` file through the system document picker because `EmbossCard` in [`DrawnPartTools.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/workspace/DrawnPartTools.kt) does not enumerate installed TrueType device fonts from `android.graphics.fonts.SystemFonts`.
5.  **Reactive-Only Voice and MCP Assistant**:
    *   The on-device AI assistant ([`OrcaAiAssistant.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/ai/OrcaAiAssistant.kt), [`AiAssistantDialog.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/shell/AiAssistantDialog.kt)) and embedded MCP tools ([`PrintSettingsTools.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/mcp/tools/PrintSettingsTools.kt)) can inspect and mutate settings (except `layer_height` is missing from [`ProcessSettings.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/prepare/ProcessSettings.kt) / `PrintSettingsTools.kt`), but cannot inspect placed 3D mesh geometry to identify overhang exposure, bed-contact slenderness risks, or long unsupported bridge spans.
6.  **Upstream Engine Drift (`v2.3.4` vs. `v2.3.5`)**:
    *   OrcaXR pins Snapmaker OrcaSlicer `v2.3.4` (`9fd12ffb2b1b80c9fb4c14564754d2ec1573a626`), one release behind upstream tag `v2.3.5` (`761718a5eaf6f52b818af236653f3807d091a613`, tracked in [`docs/parity/upstream-drift.json`](../parity/upstream-drift.json)).

## Goals

*   **G1 — Native Camera Auto-Perspective, Truthful XR Parity Reporting & `.3mf` Auxiliaries**: Implement `view_auto_perspective` on native Android (`FilamentScene`) while preserving WebXR `ADAPT-14` (`xb.core.camera`) exclusions in [`ActionRegistry.ts`](../../web/src/actions/ActionRegistry.ts); update [`release-report.mjs`](../../tools/parity/release-report.mjs) so `androidFlat` and `androidXr` accurately reflect Android native viewport actions and `SpatialCockpit` `Subspace` screens/dialogs; and implement `.3mf` `Auxiliaries/` listing, staged binary import (`<= 64 MiB`, `<= 256` entries), folder creation, rename, read-only export/open, and deletion across `orcaxr-project`, `orcaxr-archive`, Web, and Android, reducing absent upstream menu items from 8 to 3.
*   **G2 — Detachable XR Printer Monitor `SpatialPanel`**: Add a toggleable, movable, and resizable `SpatialPanel` (`440.dp × 520.dp`) in Android XR `SpatialCockpit` composing the existing `Connection` controls, confirmation `AlertDialog`s ([`DeviceScreen.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/device/DeviceScreen.kt)), and `CameraTab` ([`DeviceTabs.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/device/DeviceTabs.kt)) with non-blocking `CompletableFuture.whenComplete` camera frame polling and off-main-thread downsampled bitmap decoding.
*   **G3 — Bounded 1:1 Physical-Scale Tabletop Preview in XR**: Provide a 1:1 physical-scale (`1 mm = 0.001 m`) tabletop preview directly via `:renderer-api` `MeshPacking` and SceneCore `CustomMesh`/`MeshEntity` attached under `session.scene.activitySpace` at metric `1.0f` scale, bounded at `<= 65,536` facets (`75%` selected object / `25%` unselected context via `orcaxr_project::mesh::simplify`) and using SceneCore tombstone teardown to prevent `libimpress_api_jni.so` `SIGABRT`.
*   **G4 — Surface-Conforming Emboss & Android System Fonts**: Implement `boldnessMm` (`[-2.0, 2.0]` mm miter-limited contour offset), `perGlyph` surface-normal alignment, and `useSurface` watertight (`open_edges == 0`) shared cap/wall edge bisection (`<= 2.0 mm`) with raycast projection and `orcaxr_project::js_math` determinism in `orcaxr-project` and `web/src/project/objects/emboss.ts`, plus `SystemFontCatalog.kt` SFNT `glyf` filtering in `EmbossCard`.
*   **G5 — Geometry Printability Audit for Prepare, MCP & Voice**: Implement an $O(N)$ XY Z-interval grid printability analyzer (`evaluate_plate_printability` reusing `placement/mod.rs`'s world-space triangle walker, `< 25 ms` on 250k facets) wired to `ProjectWorkspace.auditPrintability()`, `PrintSettingsTools.kt` (`audit_printability` + `layer_height`), `PrepareScreen.kt` 1-tap remediation chips, and `AiAssistantDialog.kt` / `OrcaAiAssistant.kt`.
*   **G6 — Rebase Slicing Engine to Snapmaker OrcaSlicer `v2.3.5` (`761718a5eaf6f52b818af236653f3807d091a613`)**: Evaluate build-cache readiness and advance the pinned engine commit across `tools/parity/source.mjs`, `tools/parity/extract.mjs` (`744 -> 749`), `tools/parity/dispositions.yaml`, `tools/native-engine/`, `wasm/`, and provenance manifests, or trigger a planned hand-back if an uncached multi-hour dual-ABI C++ superbuild is required.

## Non-Goals

*   **SLA / Resin Slicing Support**: `tool_hollow` and `MenuFactory::create_sla_object_menu` remain out of scope because OrcaXR targets FFF printers (Snapmaker U1 and Elegoo Centauri Carbon).
*   **WebXR `ADAPT-14` Removal**: Browser WebXR viewport projection stays owned by `xb.core.camera`; browser DOM-dialog `xrUnsupportedReason` strings in [`ActionRegistry.ts`](../../web/src/actions/ActionRegistry.ts) remain intact to satisfy [`parity.test.ts`](../../web/src/actions/__tests__/parity.test.ts).
*   **Unbounded High-Polygon SceneCore Editing**: Replacing the primary Filament `WorkspaceRenderer` with SceneCore for full-resolution interactive painting and gizmo manipulation remains out of scope.
*   **Cloud Account or Vendor-Cloud Printer Transport**: Printer communication remains strictly local LAN Moonraker HTTP/WebSocket.

## Open Questions

*   None for Tracks 1–5; every file boundary, schema definition, and SceneCore rc01 constraint has been verified against installed artifacts. Track 6 (`v2.3.5` dual-ABI superbuild) is gated on cached dependency availability during execution.

## Critical User Journeys (CUJs)

### CUJ 1: Managing `.3mf` Auxiliary Attachments and Using Full Actions in XR

*   **Given**: An operator opens a `.3mf` project on Samsung Galaxy XR in Full Space mode or on a 2D phone/foldable/desktop screen.
*   **When**: The operator opens the `Project` area's **Attachments (`Auxiliaries/`)** section, creates a folder, imports a PDF assembly guide via staged asset upload, renames an entry, opens/exports it, and switches to `Workspace` to run `Auto Perspective`, `Emboss Text`, `SVG Part`, or `Send to Printer` inside XR.
*   **Then**: The attachments are stored canonically in `ProjectState.extension_blobs` (`namespace = "urn:orcaxr:preserved-3mf-entry"`, relative paths `"Auxiliaries/..."` without leading `/`) and `extension_data` (`auxiliary-folders`), survive Undo/Redo and `.3mf` Save/Reopen byte-for-byte, and Android XR's `release-report.mjs` truthfully reports `SpatialCockpit` action reachability.

### CUJ 2: Monitoring a Live Print in a Pinned XR Panel While Modeling

*   **Given**: A Snapmaker U1 or Elegoo Centauri Carbon is connected over Moonraker, and the user is in Android XR Full Space mode on `Workspace`.
*   **When**: The user taps **Printer Monitor** in `SpatialMenuBar` and positions the spawned `SpatialPanel` (`440.dp × 520.dp`).
*   **Then**: `SpatialPrinterMonitor` composes `Connection`, shared confirmation `AlertDialog`s, and `CameraTab` inside the movable/resizable `SpatialPanel` while non-blocking `fetchFrame()` updates the camera preview off the main thread. When closed or exiting Full Space, camera frame polling stops cleanly.

### CUJ 3: Inspecting a Part at 1:1 Physical Scale on a Real Desk

*   **Given**: A user has placed one or more models on the build plate in Android XR Full Space with passthrough enabled.
*   **When**: The user taps **1:1 Scale** in `SpatialViewportHudBar` (inside [`SpatialPreviewScrubber.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/xr/ui/SpatialPreviewScrubber.kt)).
*   **Then**: `SpatialTabletopPreview` decimates plate `Model` meshes to `<= 65,536` total facets (`75%` selected object / `25%` context), packs chunks via `:renderer-api`'s `MeshPacking` (`1 mm = 0.001 m`), and attaches `MeshEntity` nodes under `session.scene.activitySpace` at `1.0f` metric scale alongside a physical-dimension wireframe build-volume cage (`<= 2.8 MiB` peak GPU vertex/index buffers, zero temporary `.glb` disk files), freeing superseded meshes via SceneCore tombstone teardown.

### CUJ 4: Embossing Curved Text with Installed Android System Fonts

*   **Given**: A user selects a cylindrical part in `Workspace` on Android or XR and activates **Emboss Text**.
*   **When**: The user picks a TrueType system font (`Roboto-Regular.ttf` auto-selected, or another `glyf`-verified `.ttf`/`.ttc` font) from the built-in dropdown, enables **Follow Surface (`useSurface`)** and/or **Per-Glyph Normal (`perGlyph`)**, sets `Boldness` to `+0.2 mm`, and clicks **Apply**.
*   **Then**: `ProjectSession::prepare_emboss_text` extracts the target object's `VolumeRole::Model` triangles (excluding the active emboss volume on re-cuts), runs miter-limited contour offsetting, bisects shared cap/wall edges (`<= 2.0 mm`, preserving `open_edges == 0`), raycasts glyph vertices onto the surface using `js_math`, and commits a watertight embossed volume.

### CUJ 5: Running a 1-Tap Geometry Printability Audit

*   **Given**: A tall, narrow part (`height = 180 mm`, `bedContactArea = 120 mm²`) with a `62°` cantilevered overhang is placed on the active plate.
*   **When**: The user taps **Check Printability** in `PrepareScreen` or selects the `"Will this print cleanly?"` suggestion chip in `AiAssistantDialog`.
*   **Then**: `evaluate_plate_printability` computes overhang-over-bed area, overhang-over-model area, bed contact area, slenderness ratio, and unsupported bridge spans in `< 100 ms` on a background thread, and renders 1-tap remediation chips (**Enable Tree Supports**, **Enable Brim Ears**, **0.16 mm Layer Height**) alongside `audit_printability` / `layer_height` MCP tool support.

### CUJ 6: Verifying Snapmaker OrcaSlicer `v2.3.5` Engine Upgrades

*   **Given**: Tracks 1–5 are green and dual-ABI C++ dependency/WASM build caches are available (or audited for cold rebuild scope).
*   **When**: The engine pin advances from `v2.3.4` (`9fd12ffb2b1b80c9fb4c14564754d2ec1573a626`) to `v2.3.5` (`761718a5eaf6f52b818af236653f3807d091a613`), including `extract.mjs` (`744 -> 749`), `dispositions.yaml`, WASM, and Android `arm64-v8a`/`x86_64` `libslic3r`.
*   **Then**: `docs/parity/upstream-drift.json` reports zero releases behind, provenance hashes verify across `wasm/artifact-provenance.json` and `web/public/slicer/artifact-provenance.json`, and all 11 canonical native slice fixtures pass.

## Technical Plan (Architecture)

```mermaid
flowchart TD
    subgraph Engine["Track 6: C++ Slicing Engine (v2.3.5)"]
        UP["third_party/SnapmakerOrca @ v2.3.5"] --> WASM_E["Browser & Server WASM Engine"]
        UP --> NATIVE_E["Android Dual-ABI liborcaxr_engine.so"]
        UP --> PARITY_EXT["tools/parity/extract.mjs (744 -> 749 Settings)"]
    end

    subgraph Core["Shared Rust Core (orcaxr-contracts, orcaxr-project, orcaxr-archive)"]
        CAT["Track 1: release-report.mjs Android Flat & XR Rules"]
        AUX["Track 1: Auxiliaries/ (ExtensionBlob + StagedWork)"]
        EMB["Track 4: Emboss Surface Projection (useSurface, boldnessMm, perGlyph)"]
        AUD["Track 5: Printability Analyzer (placement/mod.rs Walker + XY Z-Grid)"]
    end

    subgraph WebApp["Browser & Node Web Slicer (web/)"]
        WEB_SUM["ProjectSummaryPanel + File Actions (Auxiliaries CRUD)"]
        WEB_EMB["objects/emboss.ts + embossExchange.ts"]
    end

    subgraph AndroidApp["Native Android & Jetpack XR (dev.orcaxr.nativeapp)"]
        SC["SpatialCockpit (Subspace + SpatialCurvedRow + SpatialViewportHudBar)"]
        PM["Track 2: SpatialPrinterMonitor (Connection + CameraTab)"]
        TT["Track 3: SpatialTabletopPreview (:renderer-api MeshPacking + SceneCore CustomMesh)"]
        SF["Track 4: SystemFontCatalog (SFNT glyf Filter) in EmbossCard"]
        VA["Track 5: PrepareScreen + PrintSettingsTools MCP + OrcaAiAssistant"]
    end

    Core -->|"WASM"| WebApp
    Core -->|"JNI + ProjectIntents"| AndroidApp
    Engine -->|"Artifact Provenance"| Core
    AUX --> WEB_SUM
    EMB --> WEB_EMB
    AUD --> VA
    EMB --> SF
    SC --> PM
    SC --> TT
```

### Track 1: Action Catalog Truthfulness, `view_auto_perspective`, and `.3mf` `Auxiliaries/`

1.  **Native Android `view_auto_perspective` & Parity Counting (`release-report.mjs`)**:
    *   Keep `view_perspective_toggle` and `view_auto_perspective` in `UNAVAILABLE_REASONS` inside [`ActionRegistry.ts`](../../web/src/actions/ActionRegistry.ts) (`ADAPT-14`: WebXR camera is owned by `xb.core.camera`), and keep WebXR DOM-dialog `xrUnsupportedReason` entries intact so [`parity.test.ts`](../../web/src/actions/__tests__/parity.test.ts) continues passing.
    *   Add `autoPerspectiveOn` state (`Boolean`) and `onViewportOrbitGesture()` alongside `perspectiveOn` in [`ProjectModel.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/project/ProjectModel.kt), wire orbit drags in [`WorkspaceScreen.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/workspace/WorkspaceScreen.kt), register `"view_auto_perspective"` in [`ProjectEditing.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/project/ProjectEditing.kt) (`VIEW_MENU`), [`AppActions.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/shell/AppActions.kt), [`ActionTexts.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/shell/ActionTexts.kt), and [`contracts/android-strings.json`](../../contracts/android-strings.json).
    *   Update [`tools/parity/release-report.mjs`](../../tools/parity/release-report.mjs): define `ANDROID_NATIVE_VIEWPORT_ACTIONS = new Set(["view_perspective_toggle", "view_auto_perspective"])` for `androidFlat` / `androidXr`, and remove WebXR's `if (act.xrExcluded) continue;` filter in `readAndroidXrActions` while marking `Dom*` surfaces hosted inside `SpatialCockpit`'s `SpatialMainPanel` as reachable.
2.  **`.3mf` `Auxiliaries/` Attachment Management**:
    *   Canonical representation uses `ProjectState.extension_blobs` (`namespace = "urn:orcaxr:preserved-3mf-entry"`, `relationships = ["orcaxr:preserve-package-entry"]`), `SourceAssetDescriptor` (`SourceAssetKind::Extension`), and `AssetRepository`. Relative paths match `"Auxiliaries/<subpath>"` with **no leading `/`** and no `..` traversal (matching `validation/graph.rs:443` and `orcaxr_archive::validate_package_path`). Empty folders are persisted in `ProjectState.extension_data["https://orcaxr.martinez.fyi/3mf/project/1/auxiliary-folders"]` as a UTF-16 sorted array.
    *   `contracts/project-intents.json` adds metadata commands `CreateAuxiliaryFolder`, `RenameAuxiliary`, `DeleteAuxiliary` plus `AuxiliariesListReply` / `AuxiliaryEntryView` query types. Binary `ImportAuxiliary` uploads (`<= 64 MiB` total, `<= 256` entries) stream through the existing `StagedWork` / `CapturedCommand::with_assets` pipeline (never inside the `1 MiB` JSON command envelope), and `exportAuxiliary(path)` is a read-only host asset export query (`Open` / `Export`).
    *   Wire the five `auxiliaries_*` actions in [`web/src/actions/groups/file.ts`](../../web/src/actions/groups/file.ts), [`CapabilityEvidence.ts`](../../web/src/actions/CapabilityEvidence.ts) (`ACTION_IDS_BY_PARITY_TASK['P1.3']`), [`ProjectSummaryPanel.ts`](../../web/src/ui/dom/ProjectSummaryPanel.ts), [`tools/parity/surface-map.json`](../../tools/parity/surface-map.json), Android [`ProjectScreen.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/project/ProjectScreen.kt), and [`ProjectWorkspace.kt`](../../android/core-bridge/src/main/java/dev/orcaxr/core/ProjectWorkspace.kt).

### Track 2: Detachable Printer Monitor `SpatialPanel` in Android XR

1.  **Shared Control Reuse & Non-Blocking Camera Polling**:
    *   Mark `Connection(state, model)` and confirmation `AlertDialog` helpers `internal` in [`DeviceScreen.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/device/DeviceScreen.kt).
    *   Update [`DeviceModel.fetchFrame`](../../android/app/src/main/java/dev/orcaxr/nativeapp/device/DeviceModel.kt) to use non-blocking `exchanges().snapshot(camera, mechanism).whenComplete { ... }`, deduplicating in-flight requests and decoding downsampled `Bitmap`s (`inSampleSize`) off the main thread so snapshot polling cannot stall `Emergency Stop` or XR composition.
2.  **`SpatialPrinterMonitor.kt`**:
    *   Compose inside `SpatialCockpit`'s `Subspace` (which already receives `deviceModel: DeviceModel` from [`MainActivity.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/MainActivity.kt)) as a movable, resizable `SpatialPanel` (`440.dp × 520.dp`) containing `Connection`, confirmation dialogs, and `CameraTab(deviceModel)` from [`DeviceTabs.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/device/DeviceTabs.kt), toggled from [`SpatialMenuBar.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/xr/ui/SpatialMenuBar.kt).

### Track 3: 1:1 Physical-Scale Tabletop Preview in Android XR via `:renderer-api` + SceneCore

1.  **Zero-Disk Packed Mesh Pipeline (`TabletopMeshBuilder.kt` + `:renderer-api`)**:
    *   Expose `val scenecoreSession: Session?` and deferred resource teardown on [`XrCapabilityAdapter.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/xr/XrCapabilityAdapter.kt) and depend explicitly on `:renderer-api` in [`android/app/build.gradle.kts`](../../android/app/build.gradle.kts).
    *   Decimate printable `Model` draws when aggregate plate triangles exceed `65,536` (`75%` selected object, `25%` context) using `orcaxr_project::mesh::simplify`.
    *   Bake world-space plate millimeter coordinates per vertex (reversing triangle winding `(a, c, b)` on mirrored negative-determinant transforms because SceneCore `MeshEntity.setScale(Float)` is uniform non-negative), append wireframe bed-plate & height-limit ribbon geometry (`0.8 mm` width), and pack chunks via `:renderer-api` `MeshPacking.chunk` (`1 mm -> 0.001f m` in `RenderSpace`).
2.  **SceneCore Entity Lifecycle (`SpatialTabletopPreview.kt`)**:
    *   Attach `MeshEntity` children under a root `Entity` in `session.scene.activitySpace` at exact `1.0f` metric scale (`1.0f = 1.0 meter`), using tombstone teardown (`entity.setEnabled(false); entity.parent = null`, deferring `CustomMesh`/`MeshBuffer` close until `SceneCoreXrCapabilityAdapter.close()`) to prevent the Galaxy XR `libimpress_api_jni.so` `SIGABRT`.
    *   Pair with a movable `SpatialPanel` (`360.dp × 96.dp`) control badge (`"1:1 Physical Scale"`, bounding dimensions in mm, `Reset Pose`, `Close`) toggled from `SpatialViewportHudBar` in [`SpatialPreviewScrubber.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/xr/ui/SpatialPreviewScrubber.kt).

### Track 4: Surface-Conforming Emboss (`useSurface`, `boldnessMm`, `perGlyph`) & Android `SystemFontCatalog`

1.  **Watertight Surface-Conforming Emboss (`emboss/mod.rs` & `web/src/project/objects/emboss.ts`)**:
    *   Add `ProjectSession::prepare_emboss_text` (exposed to `orcaxr-wasm`, `orcaxr-android`, `embossExchange.ts`, and `ProjectWorkspace.kt`) resolving the target object's `VolumeRole::Model` triangles into object space (excluding `exclude_volume_id` when re-cutting an existing emboss volume).
    *   Enforce `boldnessMm` in `[-2.0, 2.0]` mm using miter-limited (`miter_limit = 2.0`) contour offsetting before triangulation.
    *   Subdivide shared cap and perimeter wall edges (`<= 2.0 mm` step) so front cap, back cap, and side walls share identical seam vertices (`open_edges == 0`). When `useSurface` / `perGlyph` is enabled, raycast along `-Z` onto target triangles, clamp missed silhouette rays to the nearest valid hit depth (failing with `InvalidConfiguration` only if zero rays hit), and use `orcaxr_project::js_math` for all trig/sqrt/rounding.
2.  **Android `SystemFontCatalog.kt` & `DrawnPartTools.kt`**:
    *   Read `< 1 KiB` SFNT headers/table directories via `android.graphics.fonts.SystemFonts.getAvailableFonts()` on `Dispatchers.IO`, requiring a `glyf` table (`0x676C7966`) and rejecting `OTTO` (`0x4F54544F`), `CBDT`, and `CBLC`, preserving `ttcIndex`, sorting by UTF-16 code units, and defaulting to `Roboto-Regular.ttf`.
    *   Expose System Font dropdown, `useSurface`, `boldnessMm`, and `perGlyph` controls in [`DrawnPartModel.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/workspace/DrawnPartModel.kt) and `EmbossCard` ([`DrawnPartTools.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/workspace/DrawnPartTools.kt)).

### Track 5: Deterministic Geometry Printability Audit (`printability.rs`, `PrepareScreen.kt`, MCP & AI)

1.  **Rust Analyzer (`core/crates/orcaxr-project/src/printability.rs`)**:
    *   Reuse `placement/mod.rs`'s world-space `VolumeRole::Model` triangle walker (respecting mirrored negative-determinant winding) and classify facets in a single-pass $O(N)$ `1.0 mm × 1.0 mm` 2D XY Z-interval grid (`< 25 ms` on 250k facets).
    *   Resolve `support_threshold_angle`, `enable_support`, `brim_type`, and `initial_layer_print_height` from effective plate settings inside `ProjectSession` and return `overhangOverBedAreaMm2`, `overhangOverModelAreaMm2`, `bedContactAreaMm2`, `slendernessRatio`, `maxBridgeSpanMm`, and recommended setting actions.
2.  **Android Integration (`ProcessSettings.kt`, `PrintSettingsTools.kt`, `PrepareScreen.kt`, `AiAssistantDialog.kt`, `OrcaAiAssistant.kt`)**:
    *   Add `KEY_LAYER_HEIGHT = "layer_height"` to [`ProcessSettings.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/prepare/ProcessSettings.kt) and [`PrintSettingsTools.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/mcp/tools/PrintSettingsTools.kt), plus the `audit_printability` MCP tool.
    *   Add a **Check Printability** card with 1-tap remediation chips (`Enable Tree Supports`, `Enable Brim Ears`, `0.16 mm Layer Height`) in [`PrepareScreen.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/prepare/PrepareScreen.kt), and wire `"Will this print cleanly?"` in [`AiAssistantDialog.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/shell/AiAssistantDialog.kt) and [`OrcaAiAssistant.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/ai/OrcaAiAssistant.kt).

### Track 6: Snapmaker OrcaSlicer `v2.3.5` Engine Rebase (`761718a5eaf6f52b818af236653f3807d091a613`)

1.  **Pre-Flight & Pin Chain**:
    *   Audit cache state of `tools/native-engine/build-geometry-deps.py` (`recipe_id` hashes `build-dependency-probes.py`'s `PIN`) and `wasm/build_wasm_module_snapmaker.sh`.
    *   When executing the pin bump to `761718a5eaf6f52b818af236653f3807d091a613`, update `tools/parity/source.mjs` (`UPSTREAM_COMMIT`), `tools/parity/extract.mjs` (`744 -> 749`), `tools/parity/dispositions.yaml`, `tools/native-engine/build-dependency-probes.py`, `core/crates/orcaxr-printer/src/diagnostics.rs`, `web/src/project/objects/emboss.ts`, `wasm/artifact-provenance.json`, `web/public/slicer/artifact-provenance.json`, `docs/parity/upstream-drift.json`, and `docs/parity/release-report.json`, and verify all 11 canonical native slice fixtures.

## Alternatives Considered

### Alternative A: Calibrated 1:1 `SpatialPanel` with a Second Filament Viewport for Tabletop Preview

*   **Pros**: Reuses `FilamentScene` shaders and bed grid directly.
*   **Cons**: A `SpatialPanel` is a flat 2D window plane rather than true stereoscopic 3D volume geometry in passthrough space, and creating a second active Filament `Engine` / `SwapChain` contends with the main viewport's GLES context.
*   **Reason for Rejection**: Replaced by `:renderer-api` `MeshPacking` feeding SceneCore `CustomMesh` / `MeshEntity` directly in `activitySpace` at metric `1.0f` scale.

### Alternative B: Writing Temporary `.glb` Files via `SpatialGltfModel`

*   **Pros**: Would delegate glTF parsing to SceneCore's loader if supported by `androidx.xr.compose`.
*   **Cons**: `SpatialGltfModel` does not exist in `androidx.xr.compose:compose:1.0.0-beta02`, `DpVolumeSize` breaks physical millimeter calibration, disk `.glb` serialization adds I/O latency, and uncontrolled teardown risks `libimpress_api_jni.so` `SIGABRT`.
*   **Reason for Rejection**: Direct `:renderer-api` `MeshPacking` + SceneCore `CustomMesh` / `MeshEntity` eliminates disk serialization, guarantees exact `0.001f` m/mm scaling, and reuses `SceneCoreViewport.kt`'s verified tombstone teardown.

### Alternative C: Host-Only File Storage for `.3mf` `Auxiliaries/` Outside the Canonical Project Graph

*   **Pros**: Avoids adding new intent variants to `contracts/project-intents.json` and `orcaxr-project`.
*   **Cons**: Breaks Undo/Redo history, invalidates project state FNV fingerprint guards, and loses auxiliary edits across session recovery or worker restarts.
*   **Reason for Rejection**: Storing `Auxiliaries/` in `ProjectState.extension_blobs`, `extension_data`, and `AssetRepository` preserves Undo/Redo, FNV fingerprints, and lossless `.3mf` round-trips.

### Alternative D: LLM-Only Printability Heuristics Without Geometric Mesh Evaluation

*   **Pros**: Requires no triangle normal or bed-contact computation.
*   **Cons**: An LLM cannot determine overhang angles, cantilevered areas, or bed contact surface area from object names or bounding boxes alone, leading to hallucinated support or brim recommendations.
*   **Reason for Rejection**: Deterministic triangle-level overhang, bed-contact, and bridge-span evaluation backs every UI/MCP/AI recommendation with exact geometry metrics.

--------------------------------------------------------------------------------

## Non-Functional Requirements

*   **Security & Privacy**:
    *   **`.3mf` `Auxiliaries/` Path Validation**: All auxiliary operations must enforce relative paths under `"Auxiliaries/"` (no leading `/`), reject `..`, NULs, control characters, backslashes, and OPC case collisions, and enforce `256` entries and `64 MiB` total payload before staging memory.
    *   **LAN Transport Policy**: `SpatialPrinterMonitor` routes all HTTP/WebSocket and camera snapshot requests through existing `LanTransportPolicy` and `LocalNetworkAccess` permission checks.
*   **Performance & Latency**:
    *   **1:1 Tabletop Preview Memory Ceiling**: Aggregate plate triangles are decimated to `<= 65,536` facets (`<= 2.8 MiB` packed `MeshBuffer` vertex/index payload across `<= 5` `MeshPacking` chunks) with zero temporary disk files and SceneCore tombstone teardown until session close.
    *   **Printability Audit Latency**: Evaluates placed world-space triangles via an $O(N)$ XY Z-interval grid off the main thread (`< 100 ms` target for 250,000 facets).
    *   **Camera Polling Suspension**: `SpatialPrinterMonitor` uses non-blocking `whenComplete` snapshots with off-main-thread downsampled bitmap decode and stops polling immediately when closed or outside `FULL_SPACE`.

## Risks & Mitigations

*   **SceneCore `owned_ptr.h:657` `SIGABRT` on Galaxy XR**: Calling `CustomMesh.close()` while a `MeshEntity` borrows it crashes native Impress (`libimpress_api_jni.so`). *Mitigation*: Reuse [`SceneCoreViewport.kt`](../../android/renderer-scenecore/src/main/java/dev/orcaxr/renderer/scenecore/SceneCoreViewport.kt)'s tombstone teardown (`setEnabled(false); parent = null`, retaining chunks until session close).
*   **SceneCore Uniform Non-Negative Entity Scaling**: `MeshEntity.setScale(Float)` cannot represent non-uniform `[sx, sy, sz]` or mirrored negative-determinant transforms. *Mitigation*: Bake instance transforms into plate-space vertices on `Dispatchers.Default` and reverse winding `(a, c, b)` when `det(transform) < 0`.
*   **Stale Action Catalog Exclusions Breaking WebXR Tests**: Removing WebXR `xrUnsupportedReason` entries in `ActionRegistry.ts` fails [`parity.test.ts`](../../web/src/actions/__tests__/parity.test.ts). *Mitigation*: Keep WebXR exclusions intact in `ActionRegistry.ts` and model Android XR `SpatialCockpit` reachability cleanly inside [`release-report.mjs`](../../tools/parity/release-report.mjs).
*   **Uncached Dual-ABI `v2.3.5` Superbuild Duration**: Bumping `build-dependency-probes.py`'s `PIN` changes `recipe_id` in [`build-geometry-deps.py`](../../tools/native-engine/build-geometry-deps.py), triggering a multi-hour 20-library cross-compile if build caches are cold. *Mitigation*: Isolate Track 6 as the final phase and pre-flight caches before mutating the 35-file `v2.3.4` pin chain.
*   **Large System Font Collections Exhausting Memory**: Android `.ttc` CJK collections can exceed 100 MiB. *Mitigation*: `SystemFontCatalog.kt` reads only the first `< 1 KiB` SFNT/TTC table directory header during enumeration and loads bytes lazily when selected.

--------------------------------------------------------------------------------

## Additional Resources

*   [`GEMINI.md`](../../GEMINI.md) — Canonical technical context and project invariants.
*   [`docs/parity.md`](../parity.md) — Snapmaker OrcaSlicer parity plan and acceptance criteria.
*   [`docs/android-native-rust-plan.md`](../android-native-rust-plan.md) — Native Android, shared Rust, and Phase 8 Android XR implementation plan.
*   [`docs/engineering/native-core.md`](../engineering/native-core.md) — Native core SceneCore Impress tombstone constraints and dual-ABI evidence.
*   [`docs/designs/android-xr-spatial-interface.md`](./android-xr-spatial-interface.md) — `SpatialCockpit` 2.0 multi-panel `Subspace` architecture.

--------------------------------------------------------------------------------

## Detailed Implementation Plan

### Phase 1: Native Camera Auto-Perspective & Truthful Android Parity Reporting

*   **Files**:
    *   [`contracts/android-strings.json`](../../contracts/android-strings.json) & generated `android/app/src/main/res/values*/strings.xml`
    *   [`android/app/src/main/java/dev/orcaxr/nativeapp/project/ProjectModel.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/project/ProjectModel.kt)
    *   [`android/app/src/main/java/dev/orcaxr/nativeapp/project/ProjectEditing.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/project/ProjectEditing.kt)
    *   [`android/app/src/main/java/dev/orcaxr/nativeapp/workspace/WorkspaceScreen.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/workspace/WorkspaceScreen.kt)
    *   [`android/app/src/main/java/dev/orcaxr/nativeapp/shell/AppActions.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/shell/AppActions.kt) & [`ActionTexts.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/shell/ActionTexts.kt)
    *   [`tools/parity/release-report.mjs`](../../tools/parity/release-report.mjs) & [`docs/parity/release-report.json`](../parity/release-report.json)
*   **Changes**:
    *   Add `autoPerspectiveOn` and `onViewportOrbitGesture()` alongside `perspectiveOn` in `ProjectModel.kt`, and handle `"view_auto_perspective"` in `perform()`.
    *   Update `readAndroidXrActions` and `targetClassification` in `tools/parity/release-report.mjs` with `ANDROID_NATIVE_VIEWPORT_ACTIONS` and `SpatialCockpit` `Dom*` panel reachability, keeping `ActionRegistry.ts` WebXR exclusions untouched.
*   **Checkpoint**: Run `node --import ./web/node_modules/tsx/dist/loader.mjs tools/cross-platform/android-strings.mjs --write`, `node tools/parity/release-report.mjs`, and `node tools/parity/test.mjs`.

### Phase 2: `.3mf` `Auxiliaries/` Attachment Management (Rust + Web + Android)

*   **Files**:
    *   [`contracts/project-intents.json`](../../contracts/project-intents.json) & [`tools/cross-platform/generate-project-intents.mjs`](../../tools/cross-platform/generate-project-intents.mjs)
    *   [`core/crates/orcaxr-project/src/auxiliaries.rs`](../../core/crates/orcaxr-project/src/auxiliaries.rs) (Create), [`lib.rs`](../../core/crates/orcaxr-project/src/lib.rs), [`session.rs`](../../core/crates/orcaxr-project/src/session.rs), `commands/`
    *   [`core/crates/orcaxr-wasm/src/project.rs`](../../core/crates/orcaxr-wasm/src/project.rs), [`core/crates/orcaxr-wasm/src/lib.rs`](../../core/crates/orcaxr-wasm/src/lib.rs)
    *   [`core/crates/orcaxr-android/src/project/editor.rs`](../../core/crates/orcaxr-android/src/project/editor.rs), [`bindings.rs`](../../core/crates/orcaxr-android/src/project/bindings.rs), [`core/crates/orcaxr-android/src/lib.rs`](../../core/crates/orcaxr-android/src/lib.rs)
    *   [`web/src/actions/groups/file.ts`](../../web/src/actions/groups/file.ts), [`CapabilityEvidence.ts`](../../web/src/actions/CapabilityEvidence.ts), [`ActionContext.ts`](../../web/src/actions/ActionContext.ts), [`OrcaWorkspace.ts`](../../web/src/workspace/OrcaWorkspace.ts), [`ProjectSummaryPanel.ts`](../../web/src/ui/dom/ProjectSummaryPanel.ts)
    *   [`tools/parity/surface-map.json`](../../tools/parity/surface-map.json)
    *   [`android/core-bridge/src/main/java/dev/orcaxr/core/ProjectWorkspace.kt`](../../android/core-bridge/src/main/java/dev/orcaxr/core/ProjectWorkspace.kt), [`ProjectScreen.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/project/ProjectScreen.kt), [`ProjectModel.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/project/ProjectModel.kt)
*   **Changes**:
    *   Implement relative `"Auxiliaries/<subpath>"` validation, `ExtensionBlob` + `extension_data["...auxiliary-folders"]` persistence, staged binary upload via `StagedWork`, and read-only `auxiliaryOpen(path)` asset export across Rust, Web, and Android.
*   **Checkpoint**: Run `node tools/cross-platform/generate-project-intents.mjs --check`, `node --import ./web/node_modules/tsx/dist/loader.mjs tools/cross-platform/generate-action-catalog.mjs --write`, `cargo test --manifest-path core/Cargo.toml -p orcaxr-project -p orcaxr-archive`, Web test suite, and `node tools/parity/release-report.mjs && node tools/parity/test.mjs` (confirming `absent` menu items drop from `8` to `3`).

### Phase 3: Surface-Conforming Emboss (`useSurface`, `boldnessMm`, `perGlyph`) & Android `SystemFontCatalog`

*   **Files**:
    *   [`core/crates/orcaxr-project/src/emboss/mod.rs`](../../core/crates/orcaxr-project/src/emboss/mod.rs), [`session.rs`](../../core/crates/orcaxr-project/src/session.rs)
    *   [`web/src/project/objects/emboss.ts`](../../web/src/project/objects/emboss.ts) & [`embossExchange.ts`](../../web/src/project/objects/embossExchange.ts)
    *   [`core/crates/orcaxr-wasm/src/project.rs`](../../core/crates/orcaxr-wasm/src/project.rs) & [`core/crates/orcaxr-android/src/project/editor.rs`](../../core/crates/orcaxr-android/src/project/editor.rs)
    *   [`android/app/src/main/java/dev/orcaxr/nativeapp/workspace/SystemFontCatalog.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/workspace/SystemFontCatalog.kt) (Create), [`DrawnPartModel.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/workspace/DrawnPartModel.kt), [`DrawnPartTools.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/workspace/DrawnPartTools.kt)
*   **Changes**:
    *   Plumb parent object `VolumeRole::Model` triangles into `ProjectSession::prepare_emboss_text` (excluding `exclude_volume_id` on re-cuts), add miter-limited `boldnessMm` (`[-2.0, 2.0]`), `perGlyph` frame alignment, shared cap/wall edge subdivision (`<= 2.0 mm`, `open_edges == 0`), ray-miss clamping, and `js_math` determinism.
    *   Create `SystemFontCatalog.kt` with `< 1 KiB` SFNT `glyf` table filtering and integrate into `EmbossCard`.
*   **Checkpoint**: Run Rust `orcaxr-project` emboss unit tests (verifying `open_edges == 0` on curved cylinder emboss) and Android JVM SFNT filter tests.

### Phase 4: Deterministic Geometry Printability Audit (Prepare, MCP & AI)

*   **Files**:
    *   [`contracts/project-intents.json`](../../contracts/project-intents.json) & [`core/crates/orcaxr-project/src/printability.rs`](../../core/crates/orcaxr-project/src/printability.rs) (Create)
    *   [`core/crates/orcaxr-android/src/project/`](../../core/crates/orcaxr-android/src/project/) & [`android/core-bridge/src/main/java/dev/orcaxr/core/ProjectWorkspace.kt`](../../android/core-bridge/src/main/java/dev/orcaxr/core/ProjectWorkspace.kt)
    *   [`android/app/src/main/java/dev/orcaxr/nativeapp/prepare/ProcessSettings.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/prepare/ProcessSettings.kt) & [`PrepareScreen.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/prepare/PrepareScreen.kt)
    *   [`android/app/src/main/java/dev/orcaxr/nativeapp/mcp/tools/PrintSettingsTools.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/mcp/tools/PrintSettingsTools.kt), [`AiAssistantDialog.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/shell/AiAssistantDialog.kt), [`OrcaAiAssistant.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/ai/OrcaAiAssistant.kt)
*   **Changes**:
    *   Build `printability.rs` reusing `placement/mod.rs`'s world-space triangle walker + $O(N)$ `1.0 mm × 1.0 mm` XY Z-interval grid, resolving effective `support_threshold_angle`, `enable_support`, `brim_type`, and `initial_layer_print_height`.
    *   Add `layer_height` to `ProcessSettings.kt` / `PrintSettingsTools.kt`, register `audit_printability` MCP tool, and add `PrepareScreen` / AI suggestion chips & remediation controls.
*   **Checkpoint**: Run `cargo test --manifest-path core/Cargo.toml -p orcaxr-project` printability unit + 250k-facet latency tests (`< 100 ms`).

### Phase 5: Android XR `SpatialPrinterMonitor` & 1:1 `SpatialTabletopPreview`

*   **Files**:
    *   [`android/app/build.gradle.kts`](../../android/app/build.gradle.kts) & [`XrCapabilityAdapter.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/xr/XrCapabilityAdapter.kt)
    *   [`android/app/src/main/java/dev/orcaxr/nativeapp/device/DeviceModel.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/device/DeviceModel.kt) & [`DeviceScreen.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/device/DeviceScreen.kt)
    *   [`android/app/src/main/java/dev/orcaxr/nativeapp/xr/ui/SpatialPrinterMonitor.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/xr/ui/SpatialPrinterMonitor.kt) (Create)
    *   [`android/app/src/main/java/dev/orcaxr/nativeapp/xr/ui/TabletopMeshBuilder.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/xr/ui/TabletopMeshBuilder.kt) (Create) & [`SpatialTabletopPreview.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/xr/ui/SpatialTabletopPreview.kt) (Create)
    *   [`SpatialMenuBar.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/xr/ui/SpatialMenuBar.kt), [`SpatialPreviewScrubber.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/xr/ui/SpatialPreviewScrubber.kt), [`SpatialCockpit.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/xr/ui/SpatialCockpit.kt), [`MainActivity.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/MainActivity.kt)
    *   [`android/app/src/test/java/dev/orcaxr/nativeapp/xr/TabletopMeshBuilderTest.kt`](../../android/app/src/test/java/dev/orcaxr/nativeapp/xr/TabletopMeshBuilderTest.kt) (Create) & [`SpatialUiLayoutTest.kt`](../../android/app/src/test/java/dev/orcaxr/nativeapp/xr/SpatialUiLayoutTest.kt)
*   **Changes**:
    *   Implement non-blocking `whenComplete` camera snapshot decode in `DeviceModel.kt`, mark `Connection` + dialogs `internal` in `DeviceScreen.kt`, and compose `SpatialPrinterMonitor`.
    *   Implement `:renderer-api` `MeshPacking` + SceneCore `CustomMesh` / `MeshEntity` 1:1 preview (`<= 65,536` facets, mirror winding preservation, tombstone teardown).
*   **Checkpoint**: Run `node --import ./web/node_modules/tsx/dist/loader.mjs tools/cross-platform/android-strings.mjs`, `./android/gradlew -p android :app:assembleDebug :app:testDebugUnitTest :app:lintDebug --dependency-verification strict`, and `node tools/cross-platform/generate-action-catalog.mjs`.

### Phase 6: Canonical Docs Sync & Snapmaker OrcaSlicer `v2.3.5` Engine Rebase Evaluation

*   **Files**:
    *   [`GEMINI.md`](../../GEMINI.md), [`docs/android-native-rust-plan.md`](../android-native-rust-plan.md), [`docs/engineering/native-core.md`](../engineering/native-core.md), [`docs/parity.md`](../parity.md)
    *   If `v2.3.5` cache pre-flight clears: `third_party/SnapmakerOrca`, `tools/parity/source.mjs`, `tools/parity/extract.mjs`, `tools/parity/dispositions.yaml`, `tools/native-engine/build-dependency-probes.py`, `core/crates/orcaxr-printer/src/diagnostics.rs`, `web/src/project/objects/emboss.ts`, `wasm/artifact-provenance.json`, `web/public/slicer/artifact-provenance.json`, `docs/parity/upstream-drift.json`, and `docs/parity/release-report.json`.
*   **Checkpoint**:
    *   Run `node tools/parity/release-report.mjs --check && node tools/parity/test.mjs`.
    *   Hardware E2E checks (to be executed separately when a **Samsung Galaxy XR (`SM-I610`)** Full Space headset and **Google Pixel 11 Pro Fold** 2D foldable device are attached via `adb`, keeping hardware/human gates unchecked until verified on device).

## Implementation Status & Verification Gates (2026-11-29)

- [x] **Phase 1–3 (Parity Completion & Auxiliaries)**: Shared Rust/WASM/JNI `Auxiliaries/` attachment CRUD (64 MiB limit), action catalog & parity completion (`231` catalog actions; `117/120` Web DOM, `108/120` WebXR, `118/120` Android Flat/XR upstream menu actions; WebXR `ADAPT-14` exclusions preserved), Web & Android UI wiring.
- [x] **Phase 4 (Deterministic Geometry Printability Analyzer & AI Wiring)**: `orcaxr_project::printability` (verified on 250k+ facet meshes in `< 40 ms` release), WASM/JNI bindings, `ProcessSettings` `layer_height`, `PrepareScreen` `PrintabilityCard` with 1-tap remediation chips, `audit_printability` MCP tool, and `OrcaAiAssistant` deterministic TTS routing.
- [x] **Phase 5 (Android XR `SpatialPrinterMonitor` & 1:1 `SpatialTabletopPreview`)**: Non-blocking `DeviceModel.fetchFrame` with background downsampled `Bitmap` decode, floating `440×520.dp` `SpatialPrinterMonitor`, `TabletopMeshBuilder` (`<= 65_536` triangles, `det < 0` `(a, c, b)` flip, `0.8 mm` wireframe cage ribbons, `:renderer-api` `MeshPacking.chunk`), `SpatialTabletopPreview` (`1.0f` metric scale under `activitySpace`, SceneCore rc01 tombstone teardown, `360×96.dp` control badge), and `SpatialCockpit` / `SpatialMenuBar` / `SpatialPreviewScrubber` integration.
- [x] **Phase 6 (Engine Rebase Evaluation & Artifact/Doc Sync)**: Pre-flight check confirmed `tools/native-engine/.cache` and `tools/native-engine/out` do not exist on this host; retained pinned **Snapmaker OrcaSlicer `v2.3.4` (`9fd12ffb2b1b80c9fb4c14564754d2ec1573a626`)** across all targets and synchronized canonical docs, generated bindings, WASM bundles, JNI libraries, and verification suites.
- [ ] **Physical Samsung Galaxy XR (`SM-I610`) Gate**: Verify floating `SpatialPrinterMonitor` live camera framing and true 1:1 `SpatialTabletopPreview` scale, winding, and Impress tombstone teardown across repeated toggles on device.
- [ ] **Physical Google Pixel 11 Pro Fold & Live Klipper Printer Gate**: Verify `PrintabilityCard`, `Auxiliaries/` attachment round-trips, and live Moonraker print/camera workflows on device.
- [ ] **Human Parity & Security Sign-Off Gates**: 5 human gates remain open in `docs/parity/release-report.json`.

--------------------------------------------------------------------------------

*Drafted and reconciled with EGM*
