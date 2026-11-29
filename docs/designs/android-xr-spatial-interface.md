# Android XR Spatial Interface Redesign (`SpatialCockpit` 2.0)

## 1. Objective & Scope

Redesign OrcaXR's native Android XR interface (`dev.orcaxr.nativeapp.xr`) into a multi-panel spatial cockpit built on the official Jetpack XR Compose (`androidx.xr.compose:compose:1.0.0-beta02`) and SceneCore (`androidx.xr.scenecore:scenecore:1.0.0-rc01`) SDKs.

### User-Reported Failures Addressed
1. **Unusable Scrolling & Dragging in Full Space Mode**: Vertical scrolling in `SpatialInspector`, `PrepareScreen`, `ProjectScreen`, and `DeviceScreen`, as well as horizontal dragging in `SpatialPreviewScrubber`, fail on the Samsung Galaxy XR (`SM-I610`).
2. **Severe Panel Overlapping**: In Full Space Mode (`XrSpaceMode.FULL_SPACE`), `SpatialCockpit` renders `SpatialMenuBar`, `SpatialToolRail` (`260.dp`), `SpatialInspector` (`340.dp`), and `SpatialPreviewScrubber` inside a single flat `Box(Modifier.fillMaxSize())` on top of `Work(layout)`. Because the default Android XR window is `1024.dp × 640.dp`, the left rail, right inspector, underlying `PrepareScreen`/`ProjectScreen` `312.dp` sidebar, and `WorkspaceScreen`'s own top strip and bottom tool cards collide and occlude the 3D build plate.
3. **Lack of True Spatial Ergonomics**: Panels cannot be repositioned, resized, or curved around the user in 3D space, and passthrough environment control is unexposed.

### Non-Goals
- Replacing the Filament-based `WorkspaceRenderer` or `PreviewRenderer` with SceneCore `GltfModelEntity` in the production slicer activity (covered separately by the `xr-scenecore-experiment` evaluation track in [`docs/engineering/native-core.md`](../engineering/native-core.md)).
- Changing 2D phone, tablet, foldable, or Android XR Home Space layouts (`Scaffold` + `ShellBar`/`ShellRail`).

---

## 2. Root-Cause Diagnosis

### 2.1 Why Scrolling and Sliders Are Broken (`suppressPointerPassThrough`)

In [`SpatialCockpit.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/xr/ui/SpatialCockpit.kt), every spatial surface is wrapped with `Modifier.suppressPointerPassThrough()`:

```kotlin
private fun Modifier.suppressPointerPassThrough(): Modifier =
    this.pointerInput(Unit) {
        awaitPointerEventScope {
            while (true) {
                val event = awaitPointerEvent() // Defaults to PointerEventPass.Main
                event.changes.forEach { it.consume() }
            }
        }
    }
```

In Jetpack Compose's 3-pass pointer dispatch (`Initial` top-down → `Main` bottom-up → `Final` top-down):
1. `ScrollableNode` (`Modifier.verticalScroll`, `LazyColumn`) and `Slider` use `awaitTouchSlopOrCancellation` on `PointerEventPass.Main`. They **do not consume** the initial `DOWN` event or early `MOVE` events until pointer motion exceeds `touchSlop`.
2. Because `suppressPointerPassThrough()` sits on the parent container and listens on `PointerEventPass.Main`, those unconsumed `DOWN` and pre-slop `MOVE` events bubble up to `suppressPointerPassThrough()`, which immediately calls `it.consume()`.
3. On `PointerEventPass.Final` (and the next frame's `Main` pass), `ScrollableNode` and `Slider` see `change.isConsumed == true` from an ancestor and **immediately cancel the scroll/drag gesture**.

**Fix**: Delete `Modifier.suppressPointerPassThrough()` completely. When panels are hosted as distinct spatial entities (`SpatialPanel` and `SpatialMainPanel`) and `Orbiter`s in a `Subspace`, each panel owns an independent 3D `PanelEntity` window in SceneCore—rays hitting a `SpatialPanel` or `Orbiter` never pass through to the 3D viewport panel behind or beside it.

### 2.2 Why Panels Overlap in Full Space Mode

1. **Missing `androidx.xr.compose` Dependency**: [`android/app/build.gradle.kts`](../../android/app/build.gradle.kts) currently includes `androidx.xr.runtime` and `androidx.xr.scenecore`, but not `androidx.xr.compose:compose`. Consequently, `SpatialCockpit` is a flat 2D `Box` inside the Activity's single `1024.dp × 640.dp` 2D window.
2. **Horizontal Budget Exhaustion**: Within `1024.dp` of width, overlaying `SpatialToolRail` (`260.dp` + `16.dp` margin) on the left and `SpatialInspector` (`340.dp` + `16.dp` margin) on the right leaves only `392.dp` in the center—while `Work(layout)` simultaneously renders a `312.dp` `PrepareScreen` or `ProjectScreen` sidebar at `x = 0..312.dp`, directly underneath `SpatialToolRail`.
3. **Duplicate Chrome in `WorkspaceScreen` and `PreviewScreen`**:
   - `WorkspaceScreen` renders its own top action strip (`StripActions`, `ThemeSwitch`, `ModelToolbar`) and bottom tool cards (`PaintPanel`, `MeasureCard`, `VariableLayerHeightCard`, `CutToolCard`, `BrimEarsCard`, `EmbossCard`, `SvgPartCard`, `layingFlat`), colliding with `SpatialMenuBar` at `TopCenter` and `SpatialToolRail` at `CenterStart`.
   - `PreviewScreen` renders its own `LayerControls` bottom sliders and side panel inside `Work(layout)`, duplicating `SpatialPreviewScrubber` at `BottomCenter`.

---

## 3. Target Spatial Architecture (Jetpack XR SDK)

In Full Space Mode (`xrCapabilities.spaceMode == XrSpaceMode.FULL_SPACE`), OrcaXR transitions from a single 2D window into a **Multi-Panel Spatial Cockpit** arranged along a `SpatialCurvedRow` (`curveRadius = 825.dp`) inside a `Subspace`.

```mermaid
flowchart TD
    MA["MainActivity (setContent)"] -->|"HOME_SPACE / NO_XR"| S2D["2D Adaptive Scaffold (ShellBar / ShellRail + Work)"]
    MA -->|"FULL_SPACE"| SC["SpatialCockpit"]
    SC --> MP_CONTENT["Activity Main Composition (Center Viewport + SnackbarHost + 28 Root Dialogs)"]
    SC --> O_TOP["Top Orbiter (OrbiterPosition.TopCenter, Level2)\nSpatialMenuBar: 5 Area Tabs | Quick Actions | Passthrough | Recenter | Home Space"]
    SC --> O_BOT["Bottom Orbiter (OrbiterPosition.BottomCenter, Level2)\nSpatialViewportHudBar (Camera Presets) OR SpatialPreviewScrubber (Layer / G-code)"]
    SC --> SUB["Subspace (requiredSizeIn: minWidth = 1800.dp, maxWidth = 2800.dp)"]
    SUB --> ROW["SpatialCurvedRow (curveRadius = 825.dp, spacedBy = 20.dp)"]
    ROW --> LP["Left SpatialPanel (360.dp / 440.dp × 640.dp, movable + resizable)\nSpatialLeftDock: Workspace Tools + Active Tool Card | Prepare | Preview | Project | Device List"]
    ROW --> CP["Center SpatialMainPanel (920.dp × 640.dp, movable + resizable)\nHosts Activity Main Window (Filament Build Plate / Toolpath / Active Printer)"]
    ROW --> RP["Right SpatialPanel (400.dp × 640.dp, movable + resizable)\nSpatialInspector: Plates & Objects | Filaments | Scoped Settings"]
```

### 3.1 Spatial Hierarchy & Dimensions

| Spatial Element | Jetpack XR Component | Default Size | Spatial Placement & Modifiers | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| **Cockpit Root** | `Subspace` + `SpatialCurvedRow` | `1800.dp..2800.dp × 640.dp..1200.dp` | `SubspaceModifier.requiredSizeIn(minWidth = 1800.dp, maxWidth = 2800.dp, minHeight = 640.dp, maxHeight = 1200.dp)`, `curveRadius = 825.dp`, `SpatialArrangement.spacedBy(20.dp)` | Overrides `Subspace`'s default `recommendedSizeIfUnbounded()` (~1024–1280dp) so all three panels fit without width clamping, and curves them toward the user. |
| **Top Menu Orbiter** | `Orbiter` | Dynamic width × `72.dp` | `OrbiterPosition.TopCenter(offset = DpVolumeOffset(0.dp, 16.dp, SpatialElevationLevel.Level2))` | Anchored to the Center `SpatialMainPanel`. Hosts `SpatialMenuBar` (`Workspace`, `Prepare`, `Preview`, `Project`, `Device` tabs, `Import`, `Slice`, `Undo`/`Redo`, `Passthrough`, `Recenter`, `Inspector` toggle, `Home Space`). |
| **Left Context Dock** | `SpatialPanel` | `360.dp × 640.dp` (`440.dp × 640.dp` in `Project`) | Left slot in `SpatialCurvedRow`. `SubspaceModifier.requiredWidth(...).requiredHeight(...).movable(enabled = !isToolRailPinned).resizable(maintainAspectRatio = false, minimumSize = DpVolumeSize(300.dp, 460.dp, 0.dp), maximumSize = DpVolumeSize(560.dp, 900.dp, 0.dp), resizePolicy = ResizePolicy.custom(...))` | Dedicated `PanelEntity` for area-specific left controls (`SpatialLeftDock`) across all 5 navigation areas. |
| **Center Viewport Stage** | `SpatialMainPanel` | `920.dp × 640.dp` | Center slot in `SpatialCurvedRow`. `SubspaceModifier.requiredWidth(...).requiredHeight(...).movable(enabled = !isViewportPinned).resizable(maintainAspectRatio = false, minimumSize = DpVolumeSize(640.dp, 480.dp, 0.dp), maximumSize = DpVolumeSize(1400.dp, 960.dp, 0.dp), resizePolicy = ResizePolicy.custom(...))` | Hosts the Activity's main window (`session.scene.mainPanelEntity`) with the Filament 3D `WorkspaceScreen` / `PreviewScreen` / `DeviceScreen`, keeping the `SurfaceView` and all 28 root dialogs alive across `HOME_SPACE <-> FULL_SPACE` transitions. |
| **Bottom HUD / Scrubber Orbiter** | `Orbiter` | `640.dp × 108.dp` (Preview) or `480.dp × 68.dp` (Viewport HUD) | `OrbiterPosition.BottomCenter(offset = DpVolumeOffset(0.dp, -16.dp, SpatialElevationLevel.Level2))` | Anchored to the Center `SpatialMainPanel`. In `Preview`: `SpatialPreviewScrubber` (layer range + move slider + play/pause). In `Workspace`/`Prepare`/`Project`: `SpatialViewportHudBar` (camera presets: Top, Front, Iso, Fit, Perspective/Ortho, Wireframe). |
| **Right Inspector Panel** | `SpatialPanel` | `400.dp × 640.dp` | Right slot in `SpatialCurvedRow`. `SubspaceModifier.requiredWidth(...).requiredHeight(...).movable(enabled = !isInspectorPinned).resizable(maintainAspectRatio = false, minimumSize = DpVolumeSize(320.dp, 460.dp, 0.dp), maximumSize = DpVolumeSize(560.dp, 900.dp, 0.dp), resizePolicy = ResizePolicy.custom(...))` | Dedicated `PanelEntity` for `SpatialInspector` (Plates, Object hierarchy, Filament assignment, Scoped settings). |

### 3.2 Area-Specific Panel Routing (All 5 Navigation Areas)

To guarantee zero duplicate sidebars or overlapping tool cards across all 5 areas in `MainActivity.AREAS`:

| Active Area (`area`) | Left `SpatialPanel` (`SpatialLeftDock`) | Center `SpatialMainPanel` | Right `SpatialPanel` (`SpatialInspector`) | Bottom `Orbiter` |
| :--- | :--- | :--- | :--- | :--- |
| **`R.string.nav_workspace`** (Default startup area) | `SpatialToolRail` (Transform & Slicer tools) + `ActiveWorkspaceToolCard(projectModel)` (all 8 contextual tool panels: `PaintPanel`, `MeasureCard`, `VariableLayerHeightCard`, `CutToolCard`, `BrimEarsCard`, `EmbossCard`, `SvgPartCard`, `layingFlat`) | `WorkspaceScreen(project, chromeMode = WorkspaceChromeMode.SpatialViewport)` | Shown when `showInspector == true` | `SpatialViewportHudBar` (Camera presets & view toggles) |
| **`R.string.nav_prepare`** | Compact tool strip + `ActiveWorkspaceToolCard(projectModel)` + `PrepareScreen(prepare, project, device)` | `WorkspaceScreen(project, chromeMode = WorkspaceChromeMode.SpatialViewport)` | Shown when `showInspector == true` | `SpatialViewportHudBar` |
| **`R.string.nav_preview`** | `PreviewScreen(displayMode = PreviewDisplayMode.ControlsOnly)` (Summary, Legend, Scheme, Line types, G-code search & inspector) | `PreviewScreen(displayMode = PreviewDisplayMode.ViewportOnly)` (3D Toolpath `SurfaceView` + empty-state prompt) | Shown when `showInspector == true` | `SpatialPreviewScrubber` (when `previewModel.loaded`) |
| **`R.string.nav_project`** | `ProjectScreen(project, prepare)` (`440.dp` wide panel for Presets, Calibration, Plate & Object management) | `WorkspaceScreen(project, chromeMode = WorkspaceChromeMode.SpatialViewport)` | Shown when `showInspector == true` | `SpatialViewportHudBar` |
| **`R.string.nav_device`** | `DeviceScreen(device, displayMode = DeviceDisplayMode.PrintersAndDiscoveryOnly)` (Saved printers, Add/Find printers, mDNS proposals) | `DeviceScreen(device, displayMode = DeviceDisplayMode.ActivePrinterOnly)` (Credentials, Status, Files, History, Console, Camera tabs) | Shown when `showInspector == true` | Hidden |

---

## 4. Detailed Component Changes

### 4.1 Phase 1: Dependencies, Manifest & Unified `Session` / Passthrough Adapter

1. **[`android/gradle/libs.versions.toml`](../../android/gradle/libs.versions.toml) & [`android/app/build.gradle.kts`](../../android/app/build.gradle.kts)**:
   - Add `xrCompose = "1.0.0-beta02"` and `androidx-xr-compose = { module = "androidx.xr.compose:compose", version.ref = "xrCompose" }`.
   - Add `implementation(libs.androidx.xr.compose)` to `android/app/build.gradle.kts`.
   - Update [`android/gradle/verification-metadata.xml`](../../android/gradle/verification-metadata.xml) via `./gradlew --write-verification-metadata sha256` so strict SHA-256 verification succeeds.
2. **[`android/app/src/main/AndroidManifest.xml`](../../android/app/src/main/AndroidManifest.xml)**:
   - Add `android:configChanges="orientation|screenSize|screenLayout|smallestScreenSize|uiMode|density"` to `.MainActivity` as required by `SpatialMainPanel` and Jetpack XR space transitions so resizing the main panel or toggling Home/Full Space never crashes or restarts the Activity.
3. **[`XrCapabilityModel.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/xr/XrCapabilityModel.kt) & [`XrCapabilityAdapter.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/xr/XrCapabilityAdapter.kt)**:
   - Add `val supportsPassthroughControl: Boolean = false` and `val passthroughEnabled: Boolean = false` to `XrCapabilityState`.
   - Add `fun setPassthroughEnabled(enabled: Boolean)` to `XrCapabilityAdapter`.
   - Share a single SceneCore `Session` between `SceneCoreXrCapabilityAdapter` and `androidx.xr.compose.platform.ComposeXrOwnerLocals`:
     - `ComposeXrOwnerLocals.getOrCreateSession()` looks up `androidx.xr.compose.R.id.compose_xr_session` on `activity.contentView` (`activity.findViewById<View>(android.R.id.content)`).
     - `SceneCoreXrCapabilityAdapter` checks `contentView.getTag(androidx.xr.compose.R.id.compose_xr_session) as? Session` before calling `Session.create(context = activity)` (using the named `context =` parameter required by Android Lint's `RestrictedApi` check), and writes the created `Session` to both `contentView` and `decorView` with `setTag(androidx.xr.compose.R.id.compose_xr_session, s)` (clearing it in `close()`).
   - Observe `SpatialCapability.PASSTHROUGH_CONTROL in granted` and `session.scene.spatialEnvironment.addPassthroughOpacityChangedListener` to keep `passthroughEnabled` synchronized, and implement `setPassthroughEnabled(enabled)` via `session.scene.spatialEnvironment.preferredPassthroughOpacity = if (enabled) 1.0f else 0.0f`.

### 4.2 Phase 2: Viewport, Preview & Device Chrome Separation

1. **[`WorkspaceScreen.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/workspace/WorkspaceScreen.kt)**:
   - Add `enum class WorkspaceChromeMode { Standard2D, SpatialViewport }`.
   - Update `fun WorkspaceScreen(model: ProjectModel, modifier: Modifier = Modifier, chromeMode: WorkspaceChromeMode = WorkspaceChromeMode.Standard2D)`.
   - In `WorkspaceChromeMode.SpatialViewport`:
     - Hide the 2D top bar (`Row` with `StripActions`/`ThemeSwitch` and `ModelToolbar`), since `SpatialMenuBar` and `SpatialLeftDock` provide those controls.
     - Keep transient top banners (`SimplifyCard` and `CalibrationSessionBanner`) visible at the top of the viewport so mesh simplification and calibration workflows work in XR.
     - Hide the bottom tool card column inside the viewport (since it is hosted in `SpatialLeftDock`).
   - Extract `internal fun ActiveWorkspaceToolCard(model: ProjectModel, modifier: Modifier = Modifier)` rendering all 8 contextual tool panels (`PaintPanel`, `MeasureCard`, `BrimEarsCard`, `EmbossCard`, `SvgPartCard`, `VariableLayerHeightCard`, `CutToolCard`, and the `layingFlat` card) so both `WorkspaceScreen` (`Standard2D`) and `SpatialLeftDock` (`FULL_SPACE`) share the exact same implementation.
2. **[`PreviewScreen.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/preview/PreviewScreen.kt)**:
   - Add `enum class PreviewDisplayMode { Adaptive2D, ViewportOnly, ControlsOnly }`.
   - In `PreviewDisplayMode.ControlsOnly`, do not instantiate `PreviewRenderer` (avoiding an unused Filament engine instance) and render `Controls(..., showLayerSliders = false)` filling the Left `SpatialPanel` (since `SpatialPreviewScrubber` in the Bottom `Orbiter` provides layer/move scrubbing).
   - In `PreviewDisplayMode.ViewportOnly`, render only `Viewport(...)` (the 3D toolpath `SurfaceView` + empty-state message/action).
3. **[`DeviceScreen.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/device/DeviceScreen.kt)**:
   - Add `enum class DeviceDisplayMode { Adaptive2D, PrintersAndDiscoveryOnly, ActivePrinterOnly }`.
   - In `PrintersAndDiscoveryOnly`, render the printer selector list, `Add printer` / `Find printers` buttons, and mDNS discovery proposals in the Left `SpatialPanel`.
   - In `ActivePrinterOnly`, render the active printer's local network permission card, `CredentialFields`, `PrimaryTabRow` (`Status`, `Files`, `History`, `Console`, `Camera`), tab content, and `Remove printer` button in the Center `SpatialMainPanel`.

### 4.3 Phase 3 & Phase 4: Spatial Cockpit, Left Dock, Viewport HUD & Inspector

1. **[`XrSpatialTokens.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/xr/ui/XrSpatialTokens.kt)**:
   - Preserve `MinTouchTarget = 58.dp` and `Modifier.spatialPanel()`.
   - Add `CockpitCurveRadius = 825.dp`, `CockpitPanelSpacing = 20.dp`, `CockpitPanelHeight = 640.dp`, `LeftDockWidth = 360.dp`, `LeftDockProjectWidth = 440.dp`, `CenterViewportWidth = 920.dp`, `RightInspectorWidth = 400.dp`, `OrbiterEdgeOffset = 16.dp`.
2. **[`SpatialMenuBar.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/xr/ui/SpatialMenuBar.kt)**:
   - Add a Passthrough toggle chip/button when `capabilities.supportsPassthroughControl` is true, calling `xrAdapter.setPassthroughEnabled(!capabilities.passthroughEnabled)`.
3. **[`SpatialToolRail.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/xr/ui/SpatialToolRail.kt)**:
   - Add `SpatialLeftDock` composable that fills the Left `SpatialPanel` (`Modifier.fillMaxSize().spatialPanel()`) and routes between `R.string.nav_workspace`, `R.string.nav_prepare`, `R.string.nav_preview`, `R.string.nav_project`, and `R.string.nav_device`, embedding `ActiveWorkspaceToolCard(projectModel)` whenever a workspace tool is active.
4. **[`SpatialPreviewScrubber.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/xr/ui/SpatialPreviewScrubber.kt)**:
   - Add `SpatialViewportHudBar(projectModel: ProjectModel)` for quick 1-tap camera preset selection (`Top`, `Front`, `Right`, `Iso`, `Fit`) and view toggles (`Perspective`, `Wireframe`, `Printable Box`) in the Bottom `Orbiter` when viewing the 3D build plate.
5. **[`SpatialInspector.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/xr/ui/SpatialInspector.kt)**:
   - Update the root `Surface` to use `modifier.fillMaxSize().spatialPanel()` so it adapts fluidly to the resizable Right `SpatialPanel` while keeping its single internal `.verticalScroll(rememberScrollState())` container.
6. **[`SpatialCockpit.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/xr/ui/SpatialCockpit.kt) & [`MainActivity.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/MainActivity.kt)**:
   - Remove `Modifier.suppressPointerPassThrough()`.
   - Render the Center Viewport stage + `SnackbarHost` in the Activity's main composition, attach Top/Bottom `Orbiter`s, and compose `Subspace` + `SpatialCurvedRow` with Left `SpatialPanel`, Center `SpatialMainPanel`, and Right `SpatialPanel`.
   - Use `key(recenterEpoch)` on `SpatialCurvedRow` and `ResizePolicy.custom` state holders so tapping `Recenter` in `SpatialMenuBar` resets both panel poses and panel dimensions to their defaults.

---

## 5. Verification Plan

1. **Automated Unit & Build Checks**:
   - Add [`XrCapabilityModelTest.kt`](../../android/app/src/test/java/dev/orcaxr/nativeapp/xr/XrCapabilityModelTest.kt) testing `XrCapabilityState` defaults, passthrough state transitions, and `NoOpXrCapabilityAdapter` safety.
   - Run `./gradlew :app:testDebugUnitTest :app:assembleDebug` and verify zero compilation errors and green unit tests.
2. **Live Hardware Verification**:
   - Install `app-debug.apk` on the connected **Samsung Galaxy XR (`SM-I610`)** and **Google Pixel Fold**.
   - Verify on Galaxy XR that Full Space Mode arranges the Left Dock, Center Viewport, and Right Inspector in a non-overlapping curved 3D row, vertical scrolling works across all panels, layer/move sliders drag smoothly in `SpatialPreviewScrubber`, passthrough toggles cleanly, and all 5 navigation areas switch without overlapping chrome.
   - Verify on Google Pixel Fold that 2D adaptive `Scaffold` behavior is unchanged.
