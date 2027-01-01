# OrcaXR Post-v2.3.4 Architecture Roadmap

*   **Author:** ignacio
*   **Status:** Proposed (Restructured from multi-stage EGM review)
*   **Date:** 2026-11-29

--------------------------------------------------------------------------------

## Overview

This roadmap breaks OrcaXR's post-`v2.3.4` work into **four independent, narrowly scoped tracks** plus an explicit **Deferred & Cut Scope Register**. Each track owns its own specification, dependency boundary, and verification gate so Web authority cutover, C++ slicer currency, shared Rust/printer capabilities, and Android foldable/notification work can land independently without blocking one another.

### Verified Baseline (Calibrated Status)

| Surface / Subsystem | Verified Current State | Open Gates / Limits | Source of Truth |
|---|---|---|---|
| **Snapmaker `v2.3.5` Slicer Core** | Implemented (Track 2): Pinned commit `761718a5eaf6f52b818af236653f3807d091a613`; 4 tracked `server/patches/0001..0004` patches; Emscripten `6.0.2` WASM build (`web/public/slicer/`); `821` schema defs / `814` unique keys / `425` tab placements / `1,628` parity leaves; dual-ABI (`arm64-v8a`, `x86_64`) native Android engine (`2aab37152c5a`) + adapter (`945d406597a3`) verified on 11 `x86_64` emulator fixtures | `docs/parity/release-report.json` sets `"parityClaimPermitted": false` (human/device gates open); `verify-artifacts.py` asserts Android `slicingQualified` status per policy | [`docs/parity.md`](../parity.md), [`contracts/pinned-engine-provenance.json`](../../contracts/pinned-engine-provenance.json) |
| **Upstream Action Coverage** | Web DOM `117/120`, WebXR `108/120`, Android Flat `118/120`, Android XR `118/120`; `245` catalog actions (`23` rules, `16` prerequisites) | 3 upstream actions remain absent (`Check for Process Preset Updates`, SLA `Auto orientation`, SLA `Split`) | [`docs/parity/release-report.json`](../parity/release-report.json) |
| **Browser Project Authority** | Implemented: browser mutates canonical projects via off-thread Rust `orcaxr-project` WASM worker (`projectSession.worker.ts` + `ProjectSessionBridge`), mirrored into TS for Three.js projection and parity, with `?project-core=typescript` opt-out and automatic degraded fallback (`core:verify` includes `--project`) | Physical WebXR headset (`Galaxy XR` / Quest Browser) smoke gate remains `[ ]` | [`CanonicalWorkspaceController.ts`](../../web/src/workspace/CanonicalWorkspaceController.ts), [`ProjectCoreAuthority.ts`](../../web/src/project/ProjectCoreAuthority.ts), [`ProjectSessionWorker.ts`](../../web/src/project/ProjectSessionWorker.ts) |
| **Native Android & Rust Core** | Shared Rust core executes canonical mutations, `printability` (audit, `1:1` risk heat-map bitmasks, top-3 orientation ranking, object-scoped U1 support-interface remediation), `Auxiliaries/`, `gcode`, and `printer` (`exclude_object`, Spoolman pre-flight) over WASM and `492` JNI exports (`NativeProject.java`); Compose shell, Filament viewport (with attribute-1 heat-map swap), external `PlateQueueStore`, and read-only `SpatialTabletopPreview` / `SpatialPrinterMonitor` are built | Emulator smokes pass on API 34/37 x86_64; physical phone/tablet/Galaxy XR/printer gates remain `[ ]`; `SceneCore 1.0.0-rc01` is disqualified for interactive 3D modeling | [`docs/android-native-rust-plan.md`](../android-native-rust-plan.md), [`docs/engineering/native-core.md`](../engineering/native-core.md) |

---

## Baseline Architecture Primer

For readers onboarding to any track spec below:

*   **Shared Rust Workspace (`core/crates/`)**:
    *   `orcaxr-contracts`: Schema-1 canonical JSON AST + `contracts/project-intents.json` wire types and `capabilities/generated.rs` (`generate-action-catalog.mjs`).
    *   `orcaxr-project`: Canonical immutable `ProjectState` (`ProjectData` wraps `Arc<Stored { state, fingerprint }>`), transactional `CommandBus`, `placement::auto_orient`, `printability`, `auxiliaries`, `slicing/{plate.rs, preflight.rs, configuration.rs}`, and `settings/{library.rs, generated.rs}`.
    *   `orcaxr-archive`: Canonical `.3mf` read/write (`ENVELOPE_PATH = "Metadata/orcaxr/project-v1.json"`), BBS metadata/settings import/export, and `Auxiliaries/` attachment preservation.
    *   `orcaxr-gcode`: Streaming binary/text G-code parser, layer/move packet builder (`GcodeSession`), and `artifact::summarize` trailer scanner (per-tool `weight_g`).
    *   `orcaxr-printer`: I/O-free Klipper/Moonraker protocol state (`status.rs`), script safety (`console.rs`), pre-flight checks (`workflow.rs`), tool usage (`tools.rs`), and session lease (`session.rs`).
    *   `orcaxr-wasm` & `orcaxr-android`: Stateless/handle-based FFI bindings producing three browser WASM packages (`core`, `core-project`, `core-printer`) and JNI `liborcaxr_android.so` (`NativeProject.java` -> `bindings.rs` + `project/printer.rs`).
*   **Host Apps & Services**:
    *   **Web (`web/`)**: Vite PWA (`web/vite.config.ts`) + Three.js (`ThreeProjectSurface`) + XRBlocks `0.17.0` / `@pmndrs/uikit` `1.0.74`. Workbox precaches `core` and `core-printer`, excludes `**/core-project/**` (`web/scripts/offline-contract.mjs`), and fetches `slicer/` `NetworkFirst`.
    *   **Android (`android/`)**: `:core-bridge` (Kotlin actors, `ProjectWorkspace`, `DeviceWorkspace`, `LanTransportPolicy`, `AndroidLocalNetwork`, `AndroidPrinterDiscovery`), `:renderer-api` (`MeshPacking`), `:renderer-filament` (`FilamentScene` with attribute `1` `UBYTE4` color buffers and BVH picking), and `:app` (`MainActivity`, `ShellLayout`, `PrepareScreen`, `PreviewScreen`, `DeviceScreen`, `SendFlow`, `PrintSendService`, `PrinterCameraWidgetProvider`, `McpServer`, `DropIntake`, `XrCapabilityAdapter`, `SpatialCockpit`).
    *   **External Slicer Server (`server/`)**: Node/Express slicer service (`server/server.js`, `server/security.mjs`) + Docker container (`server/Dockerfile`) running `v2.3.5` CLI + `0001..0004` patches.
*   **Core Transport Patterns**:
    *   **Paged Binary Mesh Handles (`ProjectMeshPacket`)**: Bounded page-by-page binary transfer from Rust into Filament/Three.js without overflowing ASCII JSON intent budgets (`contracts/project-intents.json` `roots` vs `bulkRoots`).
    *   **Action Catalog Authorship**: Declared in `web/src/actions/groups/*.ts` (`catalog.ts` re-exports groups), gated by `web/src/actions/UiState.ts` + `generate-action-catalog.mjs`'s `FIELDS` allowlist -> `core/crates/orcaxr-contracts/src/capabilities/generated.rs`.

---

## Track Index & Dependency Graph

```mermaid
flowchart LR
    T1["Track 1: Browser Rust Core Cutover"]
    T2["Track 2: Snapmaker v2.3.5 Engine Rebase"]
    T3Core["Track 3 (Rust & Android): Heat-Map, Auto-Orient, U1 Support, Klipper Pre-Flight & External Queue"]
    T3Web["Track 3 (Web UI): PrintabilityCard, Klipper & Queue Surfaces"]
    T4["Track 4: Android Foldable Split, PrintSendService Live Updates & File Continuity"]
    Deferred["Deferred / Cut Register (A3/A4 OpenXR RFC, C1 Weights Gate, D3 Cut)"]

    T1 --> T3Web
    T2 -. independent .-> T3Core
    T3Core --> T3Web
```

| Track | Specification | Primary Scope | Blocking Dependencies |
|---|---|---|---|
| **Track 1 — Browser Rust Core Cutover** | [`browser-rust-core-cutover.md`](browser-rust-core-cutover.md) | Switch `CanonicalWorkspaceController` from sync TS `EditorSession` to async worker-hosted `ProjectSessionSupervisor` (`orcaxr-project` WASM) with `Transferable` zero-copy staging, `NetworkFirst` runtime caching, `?project-core=typescript` rollback, and zero net-new UI features | Implemented on default browser workspace (browser & Chrome E2E verified; physical WebXR device gate open) |
| **Track 2 — Snapmaker `v2.3.5` Engine Rebase** | [`engine-v235-rebase.md`](engine-v235-rebase.md) | Rebase upstream pin (`9fd12ffb` -> `761718a5`), settings schema (`+5` settings, `425` tab placements), WASM/native patches, parity manifests, `server/Dockerfile`, and dual-ABI Android engine | Implemented across Web/WASM, Rust core, server CLI, and dual-ABI Android engine/emulator (physical hardware gates remain `[ ]`) |
| **Track 3 — Printability Heat-Map, Auto-Orient & Klipper Automation** | [`printability-orientation-and-klipper-automation.md`](printability-orientation-and-klipper-automation.md) | Per-instance printability heat-maps (`(plateId, instanceId, volumeId, revision)`), `placement::auto_orient` top-3 ranking, object-scoped U1 support-interface remediation, `orcaxr-printer` `EXCLUDE_OBJECT` + Spoolman pre-flight, and an external unhashed plate-queue ledger outside `ProjectState` | Implemented across Rust core, WASM/JNI (`492` exports), Filament/Android UI, MCP, and Web UI/worker (physical Snapmaker U1 and Elegoo Centauri Carbon hardware gates remain `[ ]`) |
| **Track 4 — Android Foldable Monitoring & File Continuity** | [`android-foldable-monitoring-and-continuity.md`](android-foldable-monitoring-and-continuity.md) | `FoldingFeature.isSeparating` split layout (`androidx.window:window:1.5.1`) with `movableContentOf` `SurfaceView` preservation, extended `PrintSendService` Android 16 Live Updates + synced `LanTransportPolicy`-guarded camera widget, OS Quick Share (`SharedProjects` OPC 3MF MIME) + optional scoped `server/server.js` `/api/dropbox` route | Implemented & verified across Android debug/release (`--dependency-verification strict`), `android-strings.mjs`, and `server/` integration tests (`41/41`); physical Pixel 11 Pro Fold (`yogi`) and Galaxy XR (`SM-I610`) hardware gates remain `[ ]` |
| **Workspace Printer Drawer & Print Energy Estimation** | [`workspace-printer-drawer-energy-and-3mf-dialects.md`](workspace-printer-drawer-energy-and-3mf-dialects.md) | Floating overlay `WorkspacePrinterDrawer` (Web DOM single-subtree reparenting + Android shared `PrinterMonitorBody`, root-hoisted `DeviceConfirmationDialogs`, `DeviceModel.cancelCameraFrame()`, unified `printer_show_status`) and device-local Print Energy Estimator (3-scalar preferences + `GcodePreviewPanel` / `PreviewScreen` summary lines) | Implemented & verified across Web and Android unit/DOM/JVM/lint/build gates; physical Pixel 11 Pro Fold + Snapmaker U1 and Desktop Browser hardware gates remain `[ ]` |
| **Snapmaker U1 Native Controls, Live 3D Print Twin & Monitoring (Waves 1–5)** | [`snapmaker-u1-native-controls-live-twin-and-monitoring.md`](snapmaker-u1-native-controls-live-twin-and-monitoring.md) | Authenticated Moonraker WS + 4-head live controls (`W1`), strict 1-to-1 `MAP_TABLE` head remapping + `LivePrintPlan` + `GcodeFileCache` (`W2`), single `connectedDevice` `PrintMonitorService` + `PrintMonitorWatchdogJobService` + 4-head widget (`W3`, superseding Track 4's `ActivePrintMonitorRepo`/dual-type FGS), `OXTW` v1 `TwinSession` + shared `StudioShell` `toolpathViewport` + Web/XR Live Twin (`W4`), and streaming `TwinExporter` offscreen growth video export + isolated procedural `demo://u1` (`W5`) | Implemented & verified across Rust, 4 browser WASM sets, Web, and Android (`245` catalog actions, `513` project JNI exports); Pre-Wave 1 U1 LAN probe verified; physical U1, Elegoo CC, Pixel Fold & Galaxy XR hardware gates remain `[ ]` |

---

## Deferred & Cut Scope Register

These items from earlier brainstorming were explicitly cut or deferred rather than patched around:

1. **Interactive 6DoF Tabletop Painting, Cut-Plane Dragging & ARCore Physical Bed Overlays (Deferred -> Future OpenXR / Filament `SpatialExternalSurface` RFC)**
   * **Why deferred**: [`docs/engineering/native-core.md`](../engineering/native-core.md#L491-L505) records Galaxy XR qualification disqualifying `androidx.xr.scenecore:scenecore:1.0.0-rc01` `CustomMesh` / `MeshEntity` for interactive 3D modeling, facet painting, clipping planes, and toolpath float colors (`imp::Mesh` `owned_ptr.h:657` `SIGABRT`, inaccessible `Entity.dispose()`, CPM subspace saturation, 40× chunk re-upload penalty, and lack of ray picking/clipping). Maintaining a `128 MiB` tombstone budget alongside `TabletopMeshBuilder.kt` triangle decimation creates unresolvable divergence from canonical `PaintStroke` topology.
   * **Decision**: `SpatialTabletopPreview` remains strictly read-only on `SceneCore 1.0.0-rc01`. Interactive spatial painting, cutting, 1:1 G-code scrubbing/calipers, and AR bed anchoring wait for a dedicated Filament `SpatialExternalSurface` / OpenXR viewport RFC.

2. **On-Device LiteRT Print Failure Vision Monitor (Cut / Parked Pending Validated Weights & Background Polling Design)**
   * **Why cut**: No qualified, permissively licensed `.tflite` failure-detection weights exist yet; `DeviceModel.cameras` updates only when a camera UI panel polls `fetchFrame()`, yielding zero frames in backgrounded or cover-screen operation; and single-frame `224×224` inference has not been benchmarked against real Snapmaker U1 / Elegoo Centauri Carbon camera angles and dark filaments.
   * **Re-entry criteria**: Check in an offline-benchmarked, permissively licensed `.tflite` model with verified license/provenance, define a service-backed low-rate camera snapshot policy (`12 h` thermal/battery budget), and author a separate small spec.

3. **Share-Sheet Direct-URL HTTP Model Downloader (Cut)**
   * **Why cut**: Adding an unauthenticated HTTP downloader inside `DropIntake.kt` violates its pure system-document boundary, introduces redirect-to-LAN/loopback SSRF and tokenized double-fetch risks, and still fails closed on HTML/challenge responses from major model portals.
   * **Replacement**: Users download archives in their browser and share or open the local `content://` document via Android's existing `DropIntake` system intent filters.

4. **Custom `:core-bridge` Plain-HTTP `HMAC(PIN)` ServerSocket Handoff (Replaced)**
   * **Why cut**: Transmitting 6-digit PIN `HMAC-SHA256` inputs and `.3mf` payloads over unencrypted HTTP allows offline millisecond PIN cracking, triggers Mixed-Content and CORS blocks against HTTPS browsers and `server.js` auth middleware, and places raw socket I/O inside `:core-bridge` (which holds Rust/JNI bindings).
   * **Replacement**: Covered in **Track 4** via Android Quick Share (`SharedProjects` `FileProvider`) plus an optional authenticated dropbox route on existing `server/server.js`.

5. **Foreign `.3mf` Dialect Alias Mapping (`Bambu Studio`, `ElegooSlicer`, Upstream `OrcaSlicer`) (Deferred)**
   * **Why deferred**: No audited list of community `.3mf` keys verified to fail against pinned Snapmaker Orca `v2.3.5` `libslic3r` exists yet; adding a cross-language alias table requires extending streaming XML metadata parsing (`read_xml/part.rs`), preserving stripped `project_settings.config` header markers, and rebuilding all three browser WASM bundles plus dual-ABI Android JNI libraries.
   * **Re-entry criteria**: Audit real community `.3mf` archives against pinned `v2.3.5`, document concrete failing keys and retention semantics, and author a dedicated RFC.
