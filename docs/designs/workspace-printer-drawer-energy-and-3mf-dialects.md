# Workspace Printer Drawer & Print Energy Estimation

*   **Author:** ignacio
*   **Status:** Implemented (Physical Hardware Qualification Gates Open)
*   **Date:** 2026-12-03

--------------------------------------------------------------------------------

## Overview

This design adds two independent, application-layer capabilities to OrcaXR on top of the pinned Snapmaker OrcaSlicer `v2.3.5` engine (`761718a5eaf6f52b818af236653f3807d091a613`) with zero changes to Rust crates, browser WebAssembly bundles, Android JNI native libraries, or the canonical schema-1 project format:

1. **Workspace Printer Drawer (Web DOM & Android 2D/Foldable)**: A toggleable floating overlay drawer reachable from Workspace, Prepare, and Preview without leaving the 3D scene, matching the live-monitoring role that `SpatialPrinterMonitor` already fills in Android XR Full Space (the immersive multi-panel Android XR mode).
2. **Device-Local Print Energy Estimator (Web & Android)**: Explicit electrical energy estimation (`kWh` and electricity cost from user-configured average print wattage and utility rate) added alongside OrcaXR's existing G-code duration and filament cost summary in both Web (`GcodePreviewPanel`) and Android (`PreviewState` / `PreviewScreen`).

Two larger tracks remain out of scope for this document so UI and local-preference work can ship and roll back without engine or core-archive churn:
*   The Snapmaker Orca `v2.4.2` engine rebase (tracked separately in [upstream-drift.json](../parity/upstream-drift.json), `+30` `PrintConfig` settings).
*   Foreign `.3mf` dialect alias mapping (`Bambu Studio`, `ElegooSlicer`, upstream `OrcaSlicer`), deferred to its own RFC pending an empirical audit of community `.3mf` files against pinned `v2.3.5` `libslic3r`.

## The Problem

1. **Context Switching During Active Prints**: In Android XR Full Space, operators can toggle `SpatialPrinterMonitor` (`android/app/src/main/java/dev/orcaxr/nativeapp/xr/ui/SpatialPrinterMonitor.kt`) to watch live camera frames, temperatures, print progress, and Pause/Resume/Cancel controls beside the build plate. On Android 2D/Foldable, checking the camera, pausing a print, or excluding a failed Klipper object requires leaving Workspace, Prepare, or Preview for the `Device` tab. On Web DOM, `PrinterStatusBar` (`web/src/ui/dom/PrinterStatusBar.ts`, parity `P9.7`) displays status and hold-to-confirm controls over the viewport, but viewing live camera frames and Klipper `EXCLUDE_OBJECT` controls still requires switching to the `Device` tab. In addition, Android's `DeviceModel.fetchFrame()` currently dispatches camera snapshot requests without a cancellation handle, so closing a camera view leaves an in-flight HTTP request occupying one of Snapmaker U1's two concurrent host slots (`maxRequestsPerHost = 2`).
2. **Missing Energy Cost Visibility & Android Preview Summary Gap**: Rust `orcaxr-gcode::artifact` already decodes `estimated_seconds` and unitless `total_cost` from G-code trailers into `GcodeArtifactSummary`, but neither Web (`GcodePreviewPanel`) nor Android (`PreviewScreen`) models electrical energy consumption (`kWh` and electricity cost) for multi-hour heated-bed/chamber prints on the Snapmaker U1 or Elegoo Centauri Carbon. On Android, `PreviewModel.statement()` discards the numeric `GcodeArtifactSummary` and retains only formatted `GcodeArtifactText` strings, so `PreviewScreen` cannot compute or display numeric energy estimates alongside print duration and filament cost.

## Goals

*   **G1 — Single-Owner Workspace Printer Drawer**: Provide a toggleable floating overlay printer drawer on Web DOM and Android 2D/Foldable that displays live camera frames, printer status/temperatures/progress, Pause/Resume/Cancel controls, and Klipper `EXCLUDE_OBJECT` by reusing the existing `PrinterSessionSwitch` / `DeviceModel` owner, the existing `printer_show_status` action, and one shared monitor/confirmation surface—with zero duplicate polling loops and prompt cancellation of in-flight camera frame requests when hidden.
*   **G2 — Explicitly Labeled Print Energy Estimation**: Compute estimated print energy (`kWh`) and electricity cost from device-local wattage and utility-rate preferences (`averageWatts`, `costPerKwh`, `currencyCode`), mark unconfigured values as unavailable instead of substituting defaults, and display filament cost and estimated electricity on separate summary lines in both Web and Android slice previews.

## Non-Goals

*   **Snapmaker Orca `v2.4.2` Engine Rebase**: Excluded; tracked in [upstream-drift.json](../parity/upstream-drift.json) for a dedicated engine-rebase specification.
*   **Foreign `.3mf` Dialect Mapping**: Deferred to a separate RFC until an empirical audit of community Bambu Studio, ElegooSlicer, and upstream OrcaSlicer `.3mf` files identifies concrete keys that fail under pinned `v2.3.5`.
*   **Vendor Cloud or Account Integrations**: No Snapmaker Cloud, Bambu Cloud, or remote relay login; printer traffic stays LAN-only over Klipper/Moonraker.
*   **Smart-Plug Telemetry / Measured Power Metering**: Energy estimation uses explicit user-configured wattage assumptions, not Moonraker `power`, Tasmota, or Shelly live wattmeter integrations.
*   **Filament Slot Sync Inside the Monitoring Drawer**: Querying and syncing Snapmaker U1 filament slots stays owned by the existing `printer_inspect_filaments` action (`DeviceModel.queryFilamentSlots()`), avoiding extra Moonraker RPC traffic inside the live monitoring drawer.
*   **Project/Sidecar Schema Changes**: Energy preferences live only in local browser/app storage and never enter `ProjectState` (the canonical document graph), `semanticHash` (the project content hash), `PrinterDirectory` (saved printer connection records), or published slice sidecar metadata.

## Open Questions

None. Key design decisions (floating overlay presentation at all 2D/foldable widths, single-instance camera and confirmation ownership, and 3-scalar device-local energy preferences without currency-combined totals) are resolved and reflected below.

## Critical User Journeys (CUJs)

### CUJ 1: Monitor and Intervene Without Leaving the 3D Workspace (Web DOM & Android 2D/Foldable)

*   **Given**: The operator is editing, preparing, or previewing a plate on desktop Web or an Android phone/foldable/tablet while a connected Snapmaker U1 or Elegoo Centauri Carbon is printing.
*   **When**: The operator activates the **Printer Status / Drawer** toggle from the Workspace/Prepare/Preview controls or Command Palette.
*   **Then**: A floating overlay drawer opens at the trailing edge of the viewport showing live camera frames, nozzle/bed temperatures, progress %, Pause/Resume/Cancel controls, and Klipper `EXCLUDE_OBJECT` buttons; tapping Pause, Cancel, or Exclude opens one confirmation dialog; closing the drawer, pressing Android Back, switching to `Device` or `Project`, or backgrounding the app/tab stops camera polling and cancels in-flight snapshot requests while leaving the 3D viewport and toolpath preview intact.

### CUJ 2: Inspect Filament Cost and Estimated Electricity Before Sending a Long Print

*   **Given**: The operator has configured an average printer wattage (e.g., `180 W` via the Snapmaker U1 quick-fill button or custom entry) and an electricity rate (e.g., `0.18 USD/kWh`) in local preferences, and has opened or sliced G-code containing print duration and filament usage.
*   **When**: The operator views the G-code preview summary on Web or Android.
*   **Then**: The summary displays filament cost (when reported in the G-code summary) and a separate estimated electricity line clearly labeled with the assumed wattage (e.g., `Est. 0.45 kWh · 0.08 USD (@ 180 W)`). Editing wattage or rate updates the displayed figures without re-slicing. When wattage or utility rate is unset, the energy or electricity-cost field displays unavailable with a button to configure local energy preferences rather than substituting a default value.

## Technical Plan (Architecture)

Both capabilities live inside isolated UI and local-preference boundaries with zero cross-feature coupling and zero changes to Rust crates, WASM bundles, Android JNI libraries, or the canonical project graph.

```mermaid
flowchart LR
    subgraph s1["1. Workspace Printer Drawer"]
        Trigger["Shell & Status Bar Toggle (printer_show_status)"]
        Overlay["Floating Edge Overlay Drawer"]
        Owner["Single Printer Owner (PrinterSessionSwitch / DeviceModel)"]
        Trigger --> Overlay
        Overlay --> Owner
    end

    subgraph s2["2. Print Energy Estimator"]
        Prefs["Device-Local Preferences (averageWatts, costPerKwh, currencyCode)"]
        Gcode["Verified G-code Summary (estimatedSeconds, totalCost)"]
        Calc["Pure UI Estimator (TS and Kotlin)"]
        Prefs --> Calc
        Gcode --> Calc
    end
```

### 1. Floating Overlay Workspace Printer Drawer (Web DOM & Android 2D/Foldable)

*   **Shared Architectural Decisions**:
    *   **Single Catalog Action (`printer_show_status`)**: Both Web (`web/src/actions/groups/advanced.ts`, parity `P9.7`) and Android (`AppActions.PRINTER`) already register `printer_show_status` across menus, Command Palette, icons, and localized labels. Reusing `printer_show_status` keeps one cross-platform action gateway with zero action-catalog or Rust-contract churn.
    *   **Floating Edge Overlay at All 2D/Foldable Widths**: Rendering the drawer as a trailing-edge floating overlay sheet avoids reparenting Android's `Work(...)` / `PreviewScreen` (preserving both `FilamentScene`—the Google Filament 3D renderer viewport—and `PreviewRenderer` GPU surfaces across open/close transitions), avoids narrow `404 dp` viewports on `1200 dp` three-column layouts, and avoids reflowing Web's full-window WebGL canvas or colliding with `#preview-scrubber-host`.
    *   **Auto-Close on Non-Scene Views**: Navigating to `Device`, `Project`, or Android XR Full Space resets `drawerOpen = false` so a hidden drawer never reappears unexpectedly when returning to Workspace, Prepare, or Preview.
*   **Web DOM Architecture**:
    *   **Single-Subtree Reparenting (Zero Duplicate Pollers)**: Instead of instantiating a second `PrinterCameraPanel` or `PrintJobPanel` against `PrinterSessionSwitch` / `PrinterSessionController` (the live browser printer session owner), `WorkspacePrinterDrawer` reparents the existing camera and print-job DOM subtrees from `#page-device` into the overlay drawer when open and restores them to `#page-device` on close, tab change, or `SurfaceLifecycle` (Web panel mount/teardown manager) disposal. At most one `PrinterCameraPanel` instance and one `AbortController` exist at any time, preventing competing snapshot requests or late `<img>` error callbacks.
    *   **Visibility & Tab Lifecycle**: `WorkspaceViews` exposes a tab-change subscription so camera visibility is gated strictly on `(activeTab === 'prepare' || activeTab === 'preview') && drawerOpen && !document.hidden && !bfcacheHidden` (for the drawer) or `activeTab === 'device' && !document.hidden && !bfcacheHidden` (for the Device tab). Hiding the drawer, switching tabs, or receiving `visibilitychange`/`pagehide` cancels in-flight fetches via the existing `AbortController` and clears the poll timer within one event-loop callback.
    *   **Entry Points & Pointer Isolation**: `PrinterStatusBar` adds a drawer toggle button beside `Details`, and `printer_show_status` toggles the drawer alongside the glanceable bar. The overlay container sets `pointer-events: auto` and uses logical CSS properties (`inset-inline-end`, `border-inline-start`) per `direction-contract.mjs` so pointer input and scrolling never leak into `OrbitControls`.
*   **Android 2D/Foldable Architecture**:
    *   **Shared Body & Root-Hoisted Confirmation Dialogs**: Extract the scrollable monitoring body (`CameraTab(model)`, `Connection(state, model)`, and `model.message` card) from `SpatialPrinterMonitor.kt` into a shared `PrinterMonitorBody` composable in `device/` reused by both `SpatialPrinterMonitor` (XR Full Space) and `WorkspacePrinterDrawer` (2D/Foldable). Hoist `DeviceConfirmationDialogs(device, device.state)` once to `MainActivity` root beside `SendDialog`, eliminating per-surface `renderConfirmationDialogs` guard flags across `DeviceScreen`, `SpatialPrinterMonitor`, and `WorkspacePrinterDrawer`.
    *   **In-Flight Snapshot Cancellation**: Extend `DeviceModel` with `cancelCameraFrame()` that cancels the active snapshot `CompletableFuture` (and underlying HTTP call), increments a camera-fetch generation counter so late bitmap decodes/callbacks are discarded, and clears the `fetching` lock. `CameraTab` invokes `model.cancelCameraFrame()` inside `DisposableEffect` (`onDispose`) and `Lifecycle.Event.ON_PAUSE`.
    *   **Reachability & Interaction Boundaries**: Mount a shell-level toggle button in `MainActivity` over the work area whenever `area` is `Workspace`, `Prepare`, or `Preview` and `!inFullSpace` (so it remains reachable on Compact/Medium phones where `WorkspaceScreen` is not composed in `Prepare`/`Preview`), dispatching `printer_show_status` through `MainActivity.runAction`. Render `WorkspacePrinterDrawer` as a trailing-edge overlay inside the existing work `Box` with bottom padding clearing the `FloatingVoiceAssistant` FAB, and wire `BackHandler(enabled = printerDrawerOpen)` to dismiss the drawer before unsaved-project navigation.

### 2. Device-Local Print Energy Estimator (Web & Android)

*   **Device-Local Storage Boundary**:
    *   Stored outside `ProjectState`, `semanticHash`, `PrinterDirectory`, and slice sidecars using three scalar fields:
        ```text
        EnergyCostPreferences:
          averageWatts: number | null   // finite > 0; null when unset
          costPerKwh: number | null     // finite > 0; null when unset
          currencyCode: string | null   // trimmed 1..8 printable non-whitespace chars (e.g. "USD", "EUR"); null when unset
        ```
    *   The rate editor UI provides two one-click quick-fill buttons (`Snapmaker U1 — 180 W`, `Elegoo Centauri Carbon — 160 W`) that populate `averageWatts` when selected by the operator; no wattage is silently assumed before configuration.
    *   **Web**: Persisted in `localStorage` under `'orcaxr.energyCost.v1'` registered in `PREFERENCE_KEYS` inside `web/src/settings/Preferences.ts`, so `exportPreferences`, `importPreferences`, and `resetPreferences` include it automatically. Both load and `importPreferences` validate finite-positive numeric bounds, currency format, and reject non-plain objects or prototype-polluting keys (`__proto__`, `constructor`, `prototype`), falling back to all-`null` defaults without throwing when storage is unavailable or corrupted.
    *   **Android**: Persisted in private `SharedPreferences` (`"orcaxr_energy_cost"`) via `EnergyCostPreferences`, applying the same finite-positive and currency validation on load and save.
*   **Pure Calculation & Display Contract**:
    ```text
    Input:
      durationSeconds: number | null    // from GcodeArtifactSummary.estimatedSeconds
      prefs: EnergyCostPreferences

    Output (EnergyCostEstimate):
      assumedWatts: number | null       // prefs.averageWatts (if finite > 0)
      energyKwh: number | null          // null unless durationSeconds is finite >= 0 and assumedWatts != null;
                                        // otherwise (durationSeconds / 3600) * (assumedWatts / 1000)
      energyCost: number | null         // null unless energyKwh != null, costPerKwh is finite > 0, and currencyCode != null;
                                        // otherwise energyKwh * costPerKwh
      currencyCode: string | null       // prefs.currencyCode when energyCost != null
    ```
    *   `durationSeconds == 0` with valid `assumedWatts` yields `0.00 kWh` (and `0.00 <currency>` when rate/currency are set); negative, `NaN`, or infinite durations yield `null`.
    *   Both Web (`GcodePreviewPanel`) and Android (`PreviewScreen`, reading `GcodeArtifactSummary` retained on `PreviewState` by `PreviewModel`) display two separate lines when applicable:
        1. **Filament cost** (when `GcodeArtifactSummary.totalCost` is present; displayed unitless as reported by the G-code file).
        2. **Estimated electricity** (formatted to 2 decimal places for `kWh` and cost, always labeled `"Est."` with `"@ <watts> W"`, e.g., `Est. 0.45 kWh · 0.08 USD (@ 180 W)`, or an unavailable prompt with an `"Energy rate…"` button when wattage or rate/currency is unset).

## Alternatives Considered

### Alternative A: Bundle the Snapmaker Orca `v2.4.2` Engine Rebase or Foreign `.3mf` Dialect Mapping Into This Design

*   **Pros**: Delivers engine updates or third-party `.3mf` alias translation alongside the monitoring drawer and energy estimator.
*   **Cons**: The `v2.4.2` rebase modifies 4 patches in `server/patches/`, `+30` `PrintConfig` registrations, Emscripten WASM, Docker CLI, and dual-ABI Android engine artifacts ([upstream-drift.json](../parity/upstream-drift.json)). Foreign `.3mf` dialect mapping lacks an audited list of failing keys against pinned `v2.3.5`, requires extending streaming XML (`read_xml/part.rs`) and metadata parsers, and forces rebuilding all three browser WASM bundles plus dual-ABI Android JNI libraries. Bundling either track couples high-risk engine/core-archive work to low-risk UI and local-preference features.
*   **Reason for Rejection**: Keeping this design scoped to pure UI and device-local preferences eliminates all Rust, WASM, and Android JNI rebuilds and lets both deferred tracks maintain independent evidence gates and rollback boundaries.

### Alternative B: Adaptive Docked End Column on Wide Windows Plus Floating Sheet on Narrow/Foldable Windows

*   **Pros**: Avoids covering the right edge of the build plate on very wide desktop monitors.
*   **Cons**: On Android at `1200 dp` in `Prepare`/`Preview`, `ShellRail` (`80 dp`) + start sidebar (`356 dp`) + docked drawer (`360 dp`) consume `796 dp`, leaving only `404 dp` for the viewport; switching `Work(...)` between a docked `Row` and a floating `Box` risks destroying `PreviewScreen`'s internal `PreviewRenderer` `SurfaceView`; on Web, docking a column beside `#viewport` collides with `#preview-scrubber-host` without recentering the full-window WebGL camera frustum.
*   **Reason for Rejection**: A single trailing-edge floating overlay sheet works identically across Compact, Medium, Expanded, foldable split, and desktop windows with zero `ShellLayout` matrix complexity, zero `SurfaceView` teardown, and zero WebGL canvas reflow.

### Alternative C: Dedicated Moonraker Connection / Second `PrinterCameraPanel` Instance Owned by the Drawer

*   **Pros**: Decouples drawer components from `DeviceModel`, `DeviceScreen`, and `#page-device`.
*   **Cons**: Opening a second Moonraker client or mounting a second `PrinterCameraPanel` against Snapmaker U1 (`maxRequestsPerHost = 2` to prevent Tornado thread starvation) risks competing snapshot fetches, stale `reportFrameError` races, and double-mounted confirmation dialogs.
*   **Reason for Rejection**: Reusing the single `PrinterSessionSwitch` / `DeviceModel` owner, reparenting the single Web camera/job DOM subtrees, and hoisting `DeviceConfirmationDialogs` once to `MainActivity` root enforces one connection, one camera poller, and one confirmation gateway.

### Alternative D: Store Wattage in `PrinterDirectory`, Per-Profile Maps (`printerWattsByProfile`), or Slice Sidecars, and Thread `filamentCurrency` for Combined Totals

*   **Pros**: Associates wattage with saved physical printers or nozzle profiles and attempts a single combined filament + electricity total.
*   **Cons**: Keying by `PrinterDirectory` fails when slicing offline before pairing a printer; keying by exact nozzle-scoped profile name (`Snapmaker U1 0.4 nozzle` vs `0.6 nozzle`) breaks on nozzle switches, custom presets, and external `.gcode` files; G-code file summaries (`GcodeArtifactSummary`) carry `totalCost` with no currency unit, so combined totals would silently disappear on external `.gcode` files and require cross-layer currency threading on live slices.
*   **Reason for Rejection**: Three scalar device-local preferences (`averageWatts`, `costPerKwh`, `currencyCode`) with two one-click quick-fill buttons and separate filament/electricity summary lines work identically for freshly sliced plates and externally opened `.gcode` files without touching `ProjectState`, `PrinterDirectory`, or slice sidecars.

## Risks & Mitigations

*   **Risk 1 — Snapmaker U1 Connection Starvation (`maxRequestsPerHost = 2`) From Uncancelled Camera Snapshots**: If closing the drawer or backgrounding Android leaves an HTTP snapshot active, half of the printer's request budget stays blocked until timeout.
    *   *Mitigation*: Implement `DeviceModel.cancelCameraFrame()` with a generation counter triggered from `CameraTab` `DisposableEffect` (`onDispose`) and `ON_PAUSE`; on Web, reparent one `PrinterCameraPanel` subtree and abort via its `AbortController` on drawer close, tab switch, `visibilitychange`, and `pagehide`.
*   **Risk 2 — Double-Mounted Destructive Confirmation Dialogs**: Showing Pause/Cancel/Exclude controls in both `DeviceScreen` and the workspace drawer risks mounting two `DeviceConfirmationDialogs` simultaneously.
    *   *Mitigation*: Hoist `DeviceConfirmationDialogs(device, device.state)` once to `MainActivity` root beside `SendDialog` and remove all per-surface `DeviceConfirmationDialogs` calls and boolean guard flags.
*   **Risk 3 — Corrupted or Untrusted Web Preference Imports (`importPreferences`)**: `Preferences.ts` writes imported JSON strings into `localStorage`; malformed JSON, non-finite numbers, negative wattage/rates, or prototype keys (`__proto__`, `constructor`) could poison the estimator.
    *   *Mitigation*: Register `'orcaxr.energyCost.v1'` in `PREFERENCE_KEYS` and run strict schema validation on both storage read and `importPreferences` write, discarding invalid fields and falling back to `null` defaults without throwing.
*   **Risk 4 — Operators Misreading Assumed Wattage as Measured Power Telemetry**: Displaying electricity cost without context could imply live smart-plug measurement.
    *   *Mitigation*: Never assume a default wattage before operator configuration, always prefix output with `"Est."` and `"@ <watts> W"`, and display an explicit unavailable prompt when wattage or rate/currency is unset.
*   **Risk 5 — Android Back Navigation or FAB Overlap With the Floating Drawer**: On compact screens, an open overlay could cover `FloatingVoiceAssistant` or fail to intercept Back before triggering unsaved-project leave.
    *   *Mitigation*: Register `BackHandler(enabled = printerDrawerOpen) { printerDrawerOpen = false }` before the project-leave handler and reserve bottom padding above the FAB.

## Non-Functional Requirements

*   **Security & Privacy**:
    *   The Workspace Printer Drawer uses only existing `LanTransportPolicy.cleartextGuard`, `LocalNetworkAccess`, `AppCredentialVault`, and `fetchLocalNetwork` paths; it adds no new network permissions, endpoints, or credential stores.
    *   Energy preferences stay device-local and are never transmitted to printers, external slicer servers, or exported `.3mf` projects.
*   **Performance & Lifecycle**:
    *   Closing the drawer, switching to `Device` or `Project`, or backgrounding the app/tab aborts in-flight camera snapshot requests and clears poll timers within one event-loop or lifecycle callback.
    *   Opening or closing the Android floating overlay leaves `Work(...)`, `FilamentScene`, and `PreviewScreen` in their existing composition slot, so neither `FilamentScene` nor `PreviewRenderer` recreates its `SurfaceView` across drawer transitions.
    *   Energy estimation is `O(1)` arithmetic per summary render.
*   **Rollout & Rollback**:
    *   Slice A and Slice B are independently shippable and revertible without schema migration: reverting Slice A restores tab-only camera/job monitoring; clearing `'orcaxr.energyCost.v1'` / `orcaxr_energy_cost` restores duration and filament cost summaries only.

## Detailed Implementation Plan

Changes are split into two independent delivery slices (Slice A: Floating Overlay Workspace Printer Drawer; Slice B: Device-Local Print Energy Estimator). Each slice ends with its own localization sync and verification checkpoint so it can be built, tested, and committed independently.

### Target Files to Create/Modify

#### Slice A — Floating Overlay Workspace Printer Drawer (Web DOM & Android 2D/Foldable)

##### 1. `web/src/ui/dom/WorkspaceViews.ts` (Modify)
*   **Type / Scope**: Web Tab Router
*   **Proposed Changes**: Add a lightweight `subscribe(listener: (active: WorkspaceViewId) => void): () => void` hook invoked on `activate(...)` so `WorkspacePrinterDrawer` and `PrinterCameraPanelHost` observe transitions between `'prepare'`, `'preview'`, `'device'`, and `'project'`.

##### 2. `web/src/ui/dom/WorkspacePrinterDrawer.ts` (Create)
*   **Type / Scope**: Web DOM Floating Overlay Drawer
*   **Proposed Changes**: Implement the trailing-edge floating overlay drawer (`position: absolute; inset-inline-end: 12px; pointer-events: auto;`, using logical CSS properties per `web/scripts/direction-contract.mjs`). Provide `setOpen(open: boolean)`, `isOpen(): boolean`, `toggle()`, and `dispose()`. When opened, reparent the single existing camera (`#printer-camera-host`) and print-job (`#printer-job-host`) DOM subtrees from `#page-device` into the drawer body; when closed, when `WorkspaceViews` leaves `'prepare'`/`'preview'` (`'device'` or `'project'`), or on `dispose()`, set `open = false`, restore both subtrees to `#page-device`, and notify camera visibility subscribers so `PrinterCameraPanel` synchronously aborts in-flight fetches via `AbortSignal` and clears its poll timer.

##### 3. `web/src/ui/dom/PrinterStatusBar.ts` (Modify)
*   **Type / Scope**: Web DOM Viewport Status Bar
*   **Proposed Changes**: Add an optional `toggleDrawer?(): void` callback on `PrinterStatusBarPort` and render a Drawer toggle button beside the existing `Details` button so operators watching live print status over the build plate can open the floating camera/job drawer directly from `Prepare` or `Preview`.

##### 4. `web/src/workspace/OrcaWorkspace.ts` (Modify)
*   **Type / Scope**: Web Action Delegate
*   **Proposed Changes**: Extend `togglePrinterStatusBar()` (invoked by existing action `printer_show_status` via `web/src/actions/ActionContext.ts`) or expose the workspace drawer toggle callback so invoking `printer_show_status` toggles `WorkspacePrinterDrawer` on scene tabs (`'prepare'`, `'preview'`) without registering a redundant action ID.

##### 5. `web/src/main.ts` (Modify)
*   **Type / Scope**: Web Composition Root
*   **Proposed Changes**: Mount `WorkspacePrinterDrawer` inside `SurfaceLifecycle` wired to `WorkspaceViews`, `PrinterSessionSwitch` / `PrinterSessionController`, `#printer-camera-host`, `#printer-job-host`, and `PrinterStatusBarPort.toggleDrawer`. Update `PrinterCameraPanelHost.isVisible()` and `subscribeVisibility()` to account for drawer open state on scene tabs, `#page-device` visibility on `'device'`, `document.hidden`, and BFCache `pagehide`/`pageshow`.

##### 6. `web/index.html` (Modify)
*   **Type / Scope**: Web Layout Stylesheet & Mount Host
*   **Proposed Changes**: Add the overlay drawer container element and logical-property CSS rules (`inset-inline-end`, `border-inline-start`, `pointer-events: auto`, responsive max-width) ensuring zero physical directional properties (`direction:check`) and no interference with `#preview-scrubber-host` or `OrbitControls`.

##### 7. `web/src/ui/dom/__tests__/workspace-printer-drawer.test.ts` (Create)
*   **Type / Scope**: Web Unit & Lifecycle Test (`jsdom`)
*   **Proposed Changes**: Using `jsdom`, verify opening/closing via `printer_show_status` / `PrinterStatusBar`, DOM reparenting of the single `#printer-camera-host` and `#printer-job-host` subtrees back to `#page-device`, auto-close on switching `WorkspaceViews` to `'device'` or `'project'`, synchronous `AbortSignal` cancellation of in-flight camera fetches on close/tab switch/`visibilitychange`/`pagehide`, and complete listener removal, timer clearing, and DOM teardown on `dispose()`.

##### 8. `android/app/src/main/java/dev/orcaxr/nativeapp/device/DeviceModel.kt` (Modify)
*   **Type / Scope**: Android Printer ViewModel
*   **Proposed Changes**: Store the active snapshot `CompletableFuture` (and cancelable request handle) alongside an `AtomicLong` `cameraFetchGeneration` counter. Add `fun cancelCameraFrame()` that increments `cameraFetchGeneration`, cancels the active snapshot future, and resets `fetching` so late bitmap decodes/callbacks are discarded without mutating `cameras` or advancing `route`.

##### 9. `android/app/src/main/java/dev/orcaxr/nativeapp/device/DeviceTabs.kt` (Modify)
*   **Type / Scope**: Android Camera Composable
*   **Proposed Changes**: In `CameraTab(model)`, call `model.cancelCameraFrame()` inside `DisposableEffect` (`onDispose`) and on `Lifecycle.Event.ON_PAUSE` so closing the drawer, leaving `Device`, or backgrounding the app cancels in-flight snapshot requests immediately.

##### 10. `android/app/src/main/java/dev/orcaxr/nativeapp/device/PrinterMonitorBody.kt` (Create)
*   **Type / Scope**: Shared Android Printer Monitor Composable
*   **Proposed Changes**: Extract the scrollable printer body (`CameraTab(model)` when connected, `Connection(state, model)` including Pause/Resume/Cancel and `ExcludeObjectSection`, empty-printer prompt, and `model.message` card) currently inline in `SpatialPrinterMonitor.kt` so both XR Full Space and 2D/Foldable share one implementation.

##### 11. `android/app/src/main/java/dev/orcaxr/nativeapp/device/WorkspacePrinterDrawer.kt` (Create)
*   **Type / Scope**: Android 2D/Foldable Floating Overlay Composable
*   **Proposed Changes**: Render an elevated floating overlay `Surface` (`widthIn(max = 400.dp)`) with printer-name header, close button, and `PrinterMonitorBody(model, state)`. Contains zero `DeviceConfirmationDialogs` calls (dialogs live once at `MainActivity` root).

##### 12. `android/app/src/main/java/dev/orcaxr/nativeapp/xr/ui/SpatialPrinterMonitor.kt` (Modify)
*   **Type / Scope**: Android XR Full Space Monitor Composable
*   **Proposed Changes**: Delegate its scrollable body to `PrinterMonitorBody(model, state)` and remove its `renderConfirmationDialogs` parameter and `DeviceConfirmationDialogs(model, state)` call now that dialogs are hosted once at `MainActivity` root.

##### 13. `android/app/src/main/java/dev/orcaxr/nativeapp/device/DeviceScreen.kt` (Modify)
*   **Type / Scope**: Android Device Screen Composable
*   **Proposed Changes**: Remove the leaf `DeviceConfirmationDialogs(model, state)` call from `DeviceScreen` (keeping the internal `DeviceConfirmationDialogs` composable definition for `MainActivity` root).

##### 14. `android/app/src/main/java/dev/orcaxr/nativeapp/MainActivity.kt` (Modify)
*   **Type / Scope**: Android Composition Root & Action Router
*   **Proposed Changes**:
    *   Hoist `DeviceConfirmationDialogs(device, device.state)` once at root beside `SendDialog`.
    *   Add `printerDrawerOpen` UI state (saved via `rememberSaveable` or `onSaveInstanceState`, auto-reset to `false` when `area == R.string.nav_device || area == R.string.nav_project || inFullSpace`).
    *   Handle `"printer_show_status"` inside `runAction(id)` (toggling `printerDrawerOpen` when in `Workspace`/`Prepare`/`Preview` and `!inFullSpace`) and `actionState(action)`.
    *   Add a compact trailing-top toggle chip/icon button over the work `Box` (visible when `area != R.string.nav_device && area != R.string.nav_project && !inFullSpace`, so it is reachable in `Workspace`, `Prepare`, and `Preview` on Compact, Medium, Expanded, and foldable postures) that invokes `runAction("printer_show_status")`.
    *   Render `WorkspacePrinterDrawer` at `Alignment.TopEnd` inside the existing work `Box` with bottom padding clearing `FloatingVoiceAssistant`, keeping `Work(...)` in its exact existing composition slot so neither `FilamentScene` nor `PreviewScreen`'s `PreviewRenderer` recreates its `SurfaceView`.
    *   Add `BackHandler(enabled = printerDrawerOpen) { printerDrawerOpen = false }` ahead of the unsaved-project back handler.

##### 15. `android/app/src/test/java/dev/orcaxr/nativeapp/device/DeviceModelCameraCancelTest.kt` (Create)
*   **Type / Scope**: Android JVM Unit Test
*   **Proposed Changes**: Verify `DeviceModel.cancelCameraFrame()` cancels an in-flight snapshot future, releases `fetching`, and discards late frame completions via `cameraFetchGeneration` without mutating `cameras` or advancing `route`.

##### 16. Slice A Localization & Strings Sync (Phase A Checkpoint)
*   **Hand-Modified Inputs**:
    *   `android/app/src/main/res/values/strings.xml` (add drawer header/toggle/close strings)
    *   `contracts/android-strings.json` (add matching translation entries)
*   **Regenerated Outputs**:
    *   `web/public/l10n/*.json` & `web/src/l10n/generated/*` via `npm --prefix web run l10n:sync`
    *   `android/app/src/main/res/values-*/strings.xml` & `android/app/src/main/res/xml/locales_config.xml` via `node --import ./web/node_modules/tsx/dist/loader.mjs tools/cross-platform/android-strings.mjs --write`
*   **Checkpoint Gate**: Run Web `l10n:verify`, `l10n:sweep`, `direction:check`, `lint`, `typecheck`, `node web/scripts/run-tests.mjs workspace-printer-drawer.test.ts catalogs.test.ts`, and Android `:app:testDebugUnitTest :app:lintDebug` before starting Slice B.

---

#### Slice B — Device-Local Print Energy Estimator (Web & Android)

##### 17. `web/src/settings/Preferences.ts` (Modify)
*   **Type / Scope**: Web Device-Local Preferences Store
*   **Proposed Changes**: Add `'orcaxr.energyCost.v1'` to `PREFERENCE_KEYS`. Add typed `readEnergyCostPreferences()`, `writeEnergyCostPreferences(prefs)`, and change-notification emission (reusing/extending `subscribePreferenceChanges` so edits, `importPreferences`, and `resetPreferences` notify listeners). Sanitize parsed JSON on both read and `importPreferences` (plain object check rejecting `__proto__`/`constructor`/`prototype`, finite `> 0` bounds on `averageWatts` and `costPerKwh`, trimmed 1–8 char printable non-whitespace `currencyCode`, non-throwing fallback to all-`null` defaults on storage error or corrupt JSON).

##### 18. `web/src/slicer/EnergyCostEstimator.ts` (Create)
*   **Type / Scope**: Pure Web Energy Estimator
*   **Proposed Changes**: Implement `computeEnergyCostEstimate(durationSeconds, prefs)` and export the two reference quick-fill presets (`Snapmaker U1: 180 W`, `Elegoo Centauri Carbon: 160 W`). Handle `durationSeconds == 0` -> `0 kWh`, negative/non-finite/null durations -> `null`, and `energyCost == null` whenever `costPerKwh` or `currencyCode` is unset.

##### 19. `web/src/ui/dom/GcodePreviewPanel.ts` (Modify)
*   **Type / Scope**: Web G-code Summary UI
*   **Proposed Changes**: Extend `renderSummary(...)` to display filament cost (when `summary.totalCost != null`) and a separate estimated electricity line (`Est. X.XX kWh`, plus `Y.YY <CUR> (@ <W> W)` when rate and currency are configured, or an unavailable prompt when unset). Add an inline `"Energy rate…"` popover with quick-fill buttons (`180 W — U1`, `160 W — Centauri Carbon`), custom wattage, rate per kWh, and currency inputs bound to `Preferences.ts` so changes refresh the summary immediately without re-slicing.

##### 20. `web/src/slicer/__tests__/energy-cost-estimator.test.ts` (Create)
*   **Type / Scope**: Web Unit Test
*   **Proposed Changes**: Cover valid `kWh` and electricity-cost math, `durationSeconds == 0`, negative/`NaN`/`Infinity` rejection, missing wattage/rate/currency null outputs, and `Preferences.ts` read/write/`importPreferences` sanitization (including prototype-key and invalid-JSON rejection) and `resetPreferences` clearing.

##### 21. `web/src/ui/dom/__tests__/gcode-preview-energy.test.ts` (Create)
*   **Type / Scope**: Web DOM Unit Test (`jsdom`)
*   **Proposed Changes**: Verify `GcodePreviewPanel` renders filament cost and estimated electricity on separate lines, shows unavailable prompt when unset, updates displayed figures via the inline `"Energy rate…"` popover without re-slicing, and updates on `resetPreferences()`.

##### 22. `android/app/src/main/java/dev/orcaxr/nativeapp/preview/EnergyCostEstimator.kt` (Create)
*   **Type / Scope**: Pure Android JVM Energy Estimator
*   **Proposed Changes**: Implement `EnergyCostPreferencesData`, `EnergyCostEstimate`, `EnergyWattagePreset` (`Snapmaker U1: 180 W`, `Elegoo Centauri Carbon: 160 W`), and `computeEnergyCostEstimate(durationSeconds, prefs)` matching the Web nullability, finite-positive, and zero-duration contract.

##### 23. `android/app/src/main/java/dev/orcaxr/nativeapp/preview/EnergyCostPreferences.kt` (Create)
*   **Type / Scope**: Android Device-Local Preferences Store
*   **Proposed Changes**: Back `EnergyCostPreferencesData` with private `SharedPreferences("orcaxr_energy_cost", Context.MODE_PRIVATE)` outside `ProjectState` and `PrinterDirectory`, exposing validated load/save/clear helpers.

##### 24. `android/app/src/main/java/dev/orcaxr/nativeapp/preview/PreviewModel.kt` (Modify)
*   **Type / Scope**: Android Preview ViewModel
*   **Proposed Changes**: Update `statement(opened: GcodeSession)` to retain `GcodeArtifactSummary?` alongside `GcodeArtifactText?` on `PreviewState` (instead of discarding `it.summary`), giving `PreviewScreen` direct access to Rust-parsed `estimatedSeconds` and `totalCost`.

##### 25. `android/app/src/main/java/dev/orcaxr/nativeapp/preview/PreviewScreen.kt` (Modify)
*   **Type / Scope**: Android Preview Summary UI
*   **Proposed Changes**: Inside `Summary(...)`, display filament cost (when `summary.totalCost != null`) and a separate estimated electricity line (`Est. X.XX kWh · Y.YY <CUR> (@ <W> W)` or unavailable prompt), plus an `"Energy rate…"` `AlertDialog` with quick-fill buttons (`Snapmaker U1 — 180 W`, `Elegoo Centauri Carbon — 160 W`), wattage, rate, and currency fields persisted to `EnergyCostPreferences`.

##### 26. `android/app/src/test/java/dev/orcaxr/nativeapp/preview/EnergyCostEstimatorTest.kt` (Create)
*   **Type / Scope**: Android JVM Unit Test
*   **Proposed Changes**: Verify `computeEnergyCostEstimate` across valid durations, `0` seconds, negative/`NaN`/`Infinity` rejection, missing wattage/rate/currency nullability, and 2-decimal display formatting matching the Web estimator cases.

##### 27. Slice B Localization & Strings Sync (Phase B Checkpoint)
*   **Hand-Modified Inputs**:
    *   `android/app/src/main/res/values/strings.xml` (add energy summary and rate dialog strings)
    *   `contracts/android-strings.json` (add matching translation entries)
*   **Regenerated Outputs**:
    *   `web/public/l10n/*.json` & `web/src/l10n/generated/*` via `npm --prefix web run l10n:sync`
    *   `android/app/src/main/res/values-*/strings.xml` & `android/app/src/main/res/xml/locales_config.xml` via `node --import ./web/node_modules/tsx/dist/loader.mjs tools/cross-platform/android-strings.mjs --write`

---

#### Maintained Topic Documentation Updates (Same Commit Per `GEMINI.md`)

##### 28. `docs/engineering/xr-and-ui.md` (Modify)
*   **Rationale**: Document the floating overlay Workspace Printer Drawer, Web DOM subtree reparenting via `printer_show_status`, Android shared `PrinterMonitorBody`, root-hoisted `DeviceConfirmationDialogs`, and `DeviceModel.cancelCameraFrame()`.

##### 29. `docs/engineering/runtime-and-deployment.md` (Modify)
*   **Rationale**: Document `'orcaxr.energyCost.v1'` in `PREFERENCE_KEYS` and Android `orcaxr_energy_cost` device-local storage outside `ProjectState` and slice sidecars.

##### 30. `docs/designs/roadmap.md` (Modify)
*   **Rationale**: Record completion status of Slices A & B and note Foreign `.3mf` Dialect Mapping as deferred pending community `.3mf` audit against pinned `v2.3.5`.

---

### Verification Plan

*   **Web Tests, Lint, Formatting, Direction, L10n, Parity & Build**:
    *   `npm --prefix web run format:check && npm --prefix web run direction:check && npm --prefix web run icons:verify`
    *   `npm --prefix web run l10n:verify && npm --prefix web run l10n:sweep && npm --prefix web run test:l10n`
    *   `npm --prefix web run security:check && npm --prefix web run architecture:check && npm --prefix web run parity:verify`
    *   `npm --prefix web run lint && npm --prefix web run typecheck`
    *   `node web/scripts/run-tests.mjs workspace-printer-drawer.test.ts energy-cost-estimator.test.ts gcode-preview-energy.test.ts catalogs.test.ts`
    *   `npm --prefix web run test:unit && npm --prefix web run test:settings && npm --prefix web run test:integration`
    *   `npm --prefix web run build && npm --prefix web run offline:check && npm --prefix web run size:check`
*   **Android Strings, JVM Tests, Lint & Strict Builds**:
    *   `node --import ./web/node_modules/tsx/dist/loader.mjs tools/cross-platform/android-strings.mjs`
    *   `(cd android && ./gradlew :app:testDebugUnitTest :app:lintDebug :app:assembleDebug :app:assembleRelease --dependency-verification strict --no-daemon --console=plain)`
*   **Physical Hardware Qualification Gates (Remain Unchecked Until Executed)**:
    - [ ] **Google Pixel 11 Pro Fold + Snapmaker U1**: Open and close the floating Workspace Printer Drawer in folded, unfolded (`BookHorizontalSplit`), and tabletop (`TabletopVerticalSplit`) postures across Workspace, Prepare, and Preview; verify zero viewport reset or black-frame reload on `FilamentScene` and `PreviewScreen`, zero camera HTTP requests logged after closing the drawer or backgrounding the app, single confirmation dialog on Pause / `EXCLUDE_OBJECT`, Back dismissal of the drawer before unsaved-project exit, and Preview energy numbers matching manual `(durationSeconds / 3600) * (watts / 1000) * rate` arithmetic.
    - [ ] **Desktop Browser + Snapmaker U1**: Toggle the floating Workspace Printer Drawer via `printer_show_status` and `PrinterStatusBar` on `Prepare` and `Preview`; verify camera frames stream while open, DevTools Network shows active snapshot fetch aborted on close / switching to `Device` or `Project` / hiding tab, `#printer-camera-host` and `#printer-job-host` return cleanly to `Device`, and `GcodePreviewPanel` updates estimated `kWh` and electricity cost live via `"Energy rate…"` without re-slicing.

--------------------------------------------------------------------------------

*Drafted with EGM*
