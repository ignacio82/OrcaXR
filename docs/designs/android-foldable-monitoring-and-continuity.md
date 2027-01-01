# Track 4: Android Foldable Dual-Pane UX, Extended `PrintSendService` Monitoring & File Continuity

*   **Author:** ignacio
*   **Status:** Implemented (automated verification passed; physical Pixel 11 Pro Fold & Galaxy XR hardware gates open; Section 4B's `ActivePrintMonitorRepo` / dual-type `PrintSendService` monitoring is superseded by Wave 3's single `connectedDevice` `PrintMonitorService` + `PrinterMonitorCoordinator` + `PrintMonitorWatchdogJobService` in [`snapmaker-u1-native-controls-live-twin-and-monitoring.md`](snapmaker-u1-native-controls-live-twin-and-monitoring.md))
*   **Date:** 2026-11-29 (Implemented 2026-12-02)
*   **Parent Roadmap:** [`roadmap.md`](roadmap.md)

--------------------------------------------------------------------------------

## Overview

Improve Android mobile/foldable ergonomics and local device-to-device continuity for **Google Pixel 11 Pro Fold (`yogi`)** and **Samsung Galaxy XR (`SM-I610`)** using platform standards and existing OrcaXR infrastructure:

1. **Hinge-Aware Foldable Dual-Pane Layout**: Trigger crease-aware horizontal/vertical splits strictly from Jetpack `WindowInfoTracker` (`FoldingFeature.isSeparating`) via pinned `androidx.window:window:1.5.1` ([`verification-metadata.xml#L1201`](../../android/gradle/verification-metadata.xml#L1201)), while wrapping `FilamentScene`'s `SurfaceView` in Compose `movableContentOf` so folding/unfolding preserves GPU buffers.
2. **Extended `PrintSendService` Live Updates & Unified Cover Widget**: Extend existing [`PrintSendService.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/send/PrintSendService.kt) (`connectedDevice|dataSync`, no duplicate `PrintMonitorService`) backed by a service-owned Moonraker status repository to publish Android 16 (`SDK_INT >= 36`) `Notification.ProgressStyle` Live Updates with a direct Pause confirmation deep link, and unify [`PrinterCameraWidgetFetcher.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/widget/PrinterCameraWidgetFetcher.kt) (`LanTransportPolicy.cleartextGuard` + status fetch) to display consistent `progress %, layer, temps, thumbnail, Pause` on the cover screen.
3. **File Continuity**: Use Android Quick Share / system Share Sheet via existing `SharedProjects` `FileProvider` ([`AndroidManifest.xml#L197`](../../android/app/src/main/AndroidManifest.xml#L197)) between Pixel Fold and Galaxy XR, and add an optional authenticated streaming dropbox route on [`server/server.js`](../../server/server.js) for desktop browser <-> Android `.3mf` exchange without custom `ServerSocket` protocols inside `:core-bridge`.

## The Problem

1. **Flat Tablets vs. Unfolded Hinges**: [`ShellLayout.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/shell/ShellLayout.kt#L54-L72) maps `widthDp >= 840` (`Expanded`) to dual-pane (`Prepare`/`Project`/`Preview` alongside `Viewport`) and `Medium` (`600..839 dp`) to single-pane, while [`MainActivity.kt#L931-L968`](../../android/app/src/main/java/dev/orcaxr/nativeapp/MainActivity.kt#L931-L968) lacks hinge-gutter offsets (`hingeBounds`) and puts `DeviceScreen` under `viewport = null`. Splitting purely on `widthDp >= 600` would disrupt flat tablets (`IC-9`), and reparenting `WorkspaceScreen` across layout transitions destroys/rebuilds the Filament `SurfaceView`.
2. **Activity-Scoped Telemetry & Widget Drift**: `DeviceModel` is a `MainActivity` `ViewModel` whose polling pauses when backgrounded; [`PrintSendService.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/send/PrintSendService.kt) already holds Wi-Fi/wake locks with `connectedDevice|dataSync` foreground compliance in [`AndroidManifest.xml#L194-L195`](../../android/app/src/main/AndroidManifest.xml#L194-L195). Creating a separate `PrintMonitorService` (`specialUse`) duplicates FGS plumbing without manifest `<property>` compliance. Separately, [`PrinterCameraWidgetFetcher.kt#L24-L27`](../../android/app/src/main/java/dev/orcaxr/nativeapp/widget/PrinterCameraWidgetFetcher.kt#L24-L27) builds an unguarded `OkHttpClient` and fetches only webcam JPEGs with no Moonraker layer/progress/temp query.
3. **Browser <-> Android Transfer Friction**: `DropIntake.kt` already handles local `content://` shares, and `SharedProjects` `FileProvider` exports read-only `.3mf` projects to Quick Share, but moving a `.3mf` between a desktop browser session and an Android device on the LAN currently requires manual file saving + re-opening. Custom plain-HTTP PIN `ServerSocket` servers inside `:core-bridge` fail security and browser Origin/CORS rules (`server/security.mjs#L366-L429`).

## Goals

*   **G1 — Hinge-Aware Foldable Split (`androidx.window:window:1.5.1`)**: Detect `BookHorizontalSplit` (vertical separating fold) and `TabletopVerticalSplit` (horizontal separating fold) using `FoldingFeature.isSeparating`, leaving flat `widthDp >= 600` devices unaffected and preserving `FilamentScene` GPU state across transitions via `movableContentOf`.
*   **G2 — Extended `PrintSendService` Live Updates & Unified Cover Widget**: Optionally retain `PrintSendService` (`connectedDevice|dataSync`) during active print monitoring via a service-owned Moonraker status repository (`<= 5 s` foreground / `>= 30 s` background adaptive cadence), emit Android 16 `Notification.ProgressStyle` updates with a direct Pause confirmation `PendingIntent`, and update `PrinterCameraWidgetFetcher` + `widget_printer_camera.xml` with `progress %, layer, nozzle/bed temps, thumbnail, Pause`.
*   **G3 — OS Share + Scoped `server/server.js` Continuity**: Wire Quick Share / Share Sheet (`SharedProjects` `FileProvider`) in Android project actions and add an optional short-lived dropbox route on existing `server/server.js` (scoped token, CORS headers, `256 MiB` streaming multipart limit, non-RFC1918 vs LAN policy clarity).

## Non-Goals

*   **Raw `ServerSocket` + `HMAC(PIN)` Server Inside `:core-bridge`**: Cut per [`roadmap.md`](roadmap.md).
*   **Direct HTTP/HTTPS Model Scraper Inside `DropIntake.kt`**: Cut per [`roadmap.md`](roadmap.md).
*   **On-Device LiteRT Camera Failure Inference**: Parked pending qualified `.tflite` weights.

## Critical User Journeys

### CUJ 1 — Unfolded & Tabletop Inspection on Google Pixel 11 Pro Fold (`yogi`)
1. Operator unfolds the Pixel Fold horizontally (`BookHorizontalSplit`, `FoldingFeature.isSeparating`): left pane renders `NavigationRail` + `Prepare`/`Project`/`Device` controls, right pane keeps `WorkspaceScreen` (`FilamentScene` preserved via `movableContentOf` without GL surface recreation), separated by `hingeBounds` width.
2. Operator folds partially horizontally (`TabletopVerticalSplit`): top half displays `WorkspaceScreen` / `CameraTab` viewport; bottom half displays compact transport/scrub controls.
3. On a standard flat tablet (`FoldingFeature == null`), `ShellLayout.kt` uses existing `WidthClass.Medium`/`Expanded` breakpoints unchanged.

### CUJ 2 — Background Lock-Screen & Cover-Screen Monitoring While Printing
1. Operator sends a slice via `PrintSendService` and opts into active print tracking (`"Keep Live Update while printing"`).
2. `PrintSendService` updates `Notification.ProgressStyle` (`SDK_INT >= 36`; classic progress notification on API 31–35) showing `progress %, layer X/Y, nozzle/bed temps, ETA`, and a **Pause** action that launches `MainActivity` with `EXTRA_PAUSE_CONFIRM=true` directly to `DeviceConfirmationDialogs`.
3. On the locked Pixel Fold outer display, the Glance/RemoteViews cover widget (`PrinterCameraWidgetProvider` + `PrinterCameraWidgetFetcher`) refreshes webcam thumbnail, progress, layer, temps, and provides **Pause** and **Refresh** actions.

### CUJ 3 — Project Transfer Across Desktop Browser, Pixel Fold, and Galaxy XR
1. **Pixel Fold -> Galaxy XR**: Operator taps **Share Project**, exporting the `.3mf` read-only via `SharedProjects` `FileProvider` directly to OS Quick Share.
2. **Desktop Browser <-> Android (via `server/server.js`)**: When paired to the local OrcaXR server, user deposits/downloads a temporary `.3mf` transfer via scoped `/api/dropbox/*` multipart streaming protected by explicit token auth and size/TTL limits.

## Technical Plan

### Architecture Changes

1. **4A — Pinned `androidx.window:window:1.5.1` & `ShellLayout.kt` / `MainActivity.kt`**:
   * [`android/gradle/libs.versions.toml`](../../android/gradle/libs.versions.toml) & [`android/app/build.gradle.kts`](../../android/app/build.gradle.kts): Pin `androidxWindow = "1.5.1"` (checksums for `window-1.5.1.aar` and `window-core-1.5.1` already exist in [`android/gradle/verification-metadata.xml#L1201-L1230`](../../android/gradle/verification-metadata.xml#L1201-L1230)).
   * Update [`ShellLayout.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/shell/ShellLayout.kt) to introduce `FoldingPosture`:
     * `Flat` (`FoldingFeature == null` or `!feature.isSeparating`) -> existing `WidthClass` logic untouched.
     * `BookHorizontalSplit(hingeLeftDp, hingeRightDp)` (vertical separating fold) -> left pane accounts for `NavigationRail` + start bounds, hinge spacer (`max(hingeWidthDp, 12.dp)`), right pane renders active viewport (when `area == Device`, left pane shows printer status/controls and right pane shows live `CameraTab` / `WorkspaceScreen`).
     * `TabletopVerticalSplit(hingeTopDp, hingeBottomDp)` (horizontal separating fold) -> top half renders `WorkspaceScreen` / `Toolpath` / `CameraTab` above the fold; bottom half renders compact controls below the fold.
   * In [`MainActivity.kt#L931-L968`](../../android/app/src/main/java/dev/orcaxr/nativeapp/MainActivity.kt#L931-L968), hoist `WorkspaceScreen` inside Compose `remember { movableContentOf { ... } }` so switching between `Flat`, `BookHorizontalSplit`, and `TabletopVerticalSplit` reparents the `AndroidView` (`FilamentScene` `SurfaceView`) without tearing down Filament's `SwapChain` / vertex buffers.

2. **4B — Service-Owned Print Telemetry, `PrintSendService` Live Updates & Unified Cover Widget**:
   * Extract a lightweight application/service-scoped Moonraker status & snapshot poller (`ActivePrintMonitorRepo`) used by both `DeviceModel` (UI open -> fast polling) and [`PrintSendService.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/send/PrintSendService.kt) (post-upload optional `"monitor"` state holding existing `connectedDevice|dataSync` FGS type in [`AndroidManifest.xml#L194-L195`](../../android/app/src/main/AndroidManifest.xml#L194-L195)).
   * Configure adaptive background backoff (`30 s` poll interval while screen off/backgrounded, automatic shutdown within `5 min` of terminal `complete`/`error`/`cancelled` state, explicit battery/wakelock timeout ceiling for up to `12 h` prints).
   * Add `Notification.ProgressStyle` (`Build.VERSION.SDK_INT >= 36`) promoted Live Update builder with segment/tracker indicators (`heating`, `printing`), Pause action `PendingIntent` launching `MainActivity` with `EXTRA_PAUSE_CONFIRM = true` + `EXTRA_PRINTER_ID`, and notification dismissal/toggle setting.
   * Update [`PrinterCameraWidgetFetcher.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/widget/PrinterCameraWidgetFetcher.kt) to construct its HTTP client with `LanTransportPolicy.cleartextGuard` (matching `MoonrakerClient`), query Moonraker `/printer/objects/query?print_stats&virtual_sdcard&display_status&extruder&heater_bed` (using the same Moonraker API key from `AppCredentialVault`), and bind `progress %`, `layer`, `nozzle/bed temps`, `thumbnail`, and `Pause` deep-link intent in [`widget_printer_camera.xml`](../../android/app/src/main/res/layout/widget_printer_camera.xml).

3. **4C — Quick Share & Scoped `server/server.js` Dropbox Route**:
   * Verify Android project **Share** invokes `Intent.ACTION_SEND` (`application/vnd.ms-package.3dmanufacturing-3dpackaging`) backed by `SharedProjects` `FileProvider` so OS Quick Share transfers `.3mf` packages natively between Pixel Fold and Galaxy XR.
   * For desktop browser <-> Android transfers when running OrcaXR's Node server, add optional `POST /api/dropbox` (streaming `multer` up to `config.maxUploadBytes`, issuing single-use short-lived transfer ID + bearer claim token with explicit `ttlMs <= 120_000`) and `GET /api/dropbox/:id` inside [`server/server.js`](../../server/server.js), configured with explicit auth exemption from `ORCAXR_SERVER_TOKEN` when carrying valid transfer claim HMAC/token, separate from `512 KB` `express.json`, and updated `cors()` `allowedHeaders` (`server/server.js#L691`). Keep raw socket listeners out of `:core-bridge`.

### Alternatives Considered

*   **Create Separate `PrintMonitorService` with `FOREGROUND_SERVICE_SPECIAL_USE`**: Duplicates wake/Wi-Fi lock lifecycle and notification management already implemented in `PrintSendService.kt` (`connectedDevice|dataSync`) and triggers extra Play Store `specialUse` declaration justification. Extending `PrintSendService` keeps one clean FGS owner.
*   **Trigger Dual-Pane Split on Arbitrary `widthDp >= 600`**: Breaks standard flat 7–8" tablets (`Medium` single-pane layout) when no physical hinge is present; `FoldingFeature.isSeparating` scopes split geometry accurately to foldable postures.
*   **Custom `:core-bridge` Plain-HTTP `ServerSocket` + 6-Digit `HMAC(PIN)` Transfer**: Exposes `10^6` PIN search space to passive capture, mixes raw TCP/HTTP servers into the JNI bridge crate/module, and gets blocked by `server.js` `Origin`/`cors()` rules and HTTPS Mixed-Content checks.

## Risks & Mitigations

| Risk | Severity | Mitigation |
|---|---|---|
| 12-hour continuous foreground polling drains Pixel Fold battery / prevents doze | High | Release `PARTIAL_WAKE_LOCK` / `WifiLock` after upload finishes unless user enables monitor mode, poll at `>= 30 s` intervals in monitor-only mode (no active camera streaming while screen locked), and auto-stop on terminal printer state |
| `FilamentScene` `SurfaceView` flickers or destroys GL context when folding/unfolding | Medium | Wrap `WorkspaceScreen` inside Compose `movableContentOf` keyed stably across `ShellLayout` posture transitions and verify in `SpatialUiLayoutTest.kt` / emulator fold tests |
| `PrintCameraWidgetFetcher` leaks Moonraker requests over non-LAN routes or crashes on absent fields | Medium | Reuse `LanTransportPolicy.cleartextGuard` and handle absent `print_stats` / `virtual_sdcard` fields identically to `orcaxr-printer::status` |
| Unauthenticated abuse of `server.js` `/api/dropbox` on LAN-exposed server | Medium | Gate endpoint behind explicit opt-in flag (`ORCAXR_DROPBOX=1`), `WindowRateLimiter`, strict `maxUploadBytes` & single-use auto-deleting temp storage, and short 120 s TTL claim tokens |

## Non-Functional Requirements

*   **Power & Cadence**: Widget periodic refresh respects system `AppWidgetProvider` intervals (`manual refresh` immediate); background monitor polling runs `<= 2 requests / min` when screen is locked (`>= 30 s` interval) and releases locks within `30 s` of print completion/cancellation/loss after retry ceiling.
*   **Permissions & L10n**: All user-facing strings (notification channels, Live Update state labels, Pause/share tooltips) live in [`contracts/android-strings.json`](../../contracts/android-strings.json); no `FOREGROUND_SERVICE_SPECIAL_USE` permission is added.

--------------------------------------------------------------------------------

## Detailed Implementation Plan

### Item 1: `androidx.window:window:1.5.1`, Hinge-Aware `ShellLayout` & `movableContentOf`
**Modify**: [`android/gradle/libs.versions.toml`](../../android/gradle/libs.versions.toml), [`android/app/build.gradle.kts`](../../android/app/build.gradle.kts), [`ShellLayout.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/shell/ShellLayout.kt), [`MainActivity.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/MainActivity.kt), [`SpatialUiLayoutTest.kt`](../../android/app/src/test/java/dev/orcaxr/nativeapp/xr/SpatialUiLayoutTest.kt)
*   Add `androidx-window` (`1.5.1`) dependency and verify `--dependency-verification strict` succeeds with zero checksum mismatches against `verification-metadata.xml`.
*   Extend `ShellLayout.kt` with `FoldingPosture` (`Flat`, `BookHorizontalSplit`, `TabletopVerticalSplit` derived only when `FoldingFeature.isSeparating == true`) and wrap `WorkspaceScreen` in `MainActivity.Work` via `movableContentOf`.

### Item 2: Extended `PrintSendService`, `Notification.ProgressStyle` & `PrinterCameraWidgetFetcher`
**Modify / Create**: `ActivePrintMonitorRepo.kt` (**Create**), [`PrintSendService.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/send/PrintSendService.kt), [`DeviceModel.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/device/DeviceModel.kt), [`MainActivity.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/MainActivity.kt), [`PrinterCameraWidgetFetcher.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/widget/PrinterCameraWidgetFetcher.kt), [`widget_printer_camera.xml`](../../android/app/src/main/res/layout/widget_printer_camera.xml), [`contracts/android-strings.json`](../../contracts/android-strings.json), generated `values*/strings.xml`
*   Decouple background Moonraker job status polling into `ActivePrintMonitorRepo`, extend `PrintSendService` for optional post-upload monitoring with `Notification.ProgressStyle` (`SDK_INT >= 36`) and `EXTRA_PAUSE_CONFIRM` handling in `MainActivity.kt`.
*   Add `LanTransportPolicy.cleartextGuard` + Moonraker status fetch + unified `progress %, layer, temps, thumbnail, Pause` fields to `PrinterCameraWidgetFetcher` and `widget_printer_camera.xml`, and sync strings via `node --import ./web/node_modules/tsx/dist/loader.mjs tools/cross-platform/android-strings.mjs --write`.

### Item 3: OS Quick Share Verification & Optional Scoped `server/server.js` Dropbox Route
**Modify**: [`server/server.js`](../../server/server.js), [`server/security.mjs`](../../server/security.mjs), [`server/server.integration.test.mjs`](../../server/server.integration.test.mjs), [`ProjectScreen.kt`](../../android/app/src/main/java/dev/orcaxr/nativeapp/project/ProjectScreen.kt)
*   Verify Share action via `SharedProjects` `FileProvider` MIME type compatibility with Android Quick Share -> Galaxy XR `DropIntake`.
*   Implement opt-in scoped `/api/dropbox` streaming upload/download with TTL + rate-limit + token claim verification and integration tests.

### Verification Plan

*   **Android Contracts, Lint & JVM Tests (Verified 2026-12-02)**:
    *   `node --import ./web/node_modules/tsx/dist/loader.mjs tools/cross-platform/android-strings.mjs` — Passed (`804` of `1376` resources mapped, `19` languages, `0` refused).
    *   `(cd android && ./gradlew :core-bridge:testDebugUnitTest :renderer-api:testDebugUnitTest :app:testDebugUnitTest :app:lintDebug :app:assembleDebug :app:assembleRelease --dependency-verification strict --no-daemon --console=plain)` — Passed (`ShellLayoutTest`, `SpatialUiLayoutTest`, `ActivePrintMonitorRepoTest`, `DropIntakeTest`, zero lint errors, R8 release build + `lintVitalRelease` clean, strict dependency verification against `verification-metadata.xml` including `androidx.window:window:1.5.1`).
    *   `python3 tools/cross-platform/verify-artifacts.py --wasm --project-wasm --printer-wasm --apk android/app/build/outputs/apk/debug/app-debug.apk` and `--apk android/app/build/outputs/apk/release/app-release-unsigned.apk` — Passed (`26` native libraries, both ABIs, source identity, 16 KB alignment).
*   **Server Integration Tests (Verified 2026-12-02)**:
    *   `node --test server/server.unit.test.mjs server/server.integration.test.mjs` — Passed (`41/41`, including opt-in `ORCAXR_DROPBOX=1` single-use scoped claim token, `ORCAXR_SERVER_TOKEN` exemption only for valid active claim, CORS `X-OrcaXR-Dropbox-Token` preflight, TTL auto-delete, and `413 UPLOAD_LIMIT`).
*   **Physical Hardware Qualification Gates (Remain Unchecked Until Executed)**:
    *   - [ ] **Google Pixel 11 Pro Fold (`yogi`)**: Verify `BookHorizontalSplit` / `TabletopVerticalSplit` layout transitions keep `FilamentScene` intact without black frames, `Notification.ProgressStyle` Live Update renders on lock screen and Pause deep-links to confirmation, cover-screen widget displays thumbnail + progress + layer + temps + Pause, and Quick Share delivers `.3mf` to Galaxy XR without error.
    *   - [ ] **Samsung Galaxy XR (`SM-I610`)**: Verify incoming Quick Share `.3mf` launches via `DropIntake` without error, and optional `server/server.js` `/api/dropbox` download opens in browser & XR sessions.
