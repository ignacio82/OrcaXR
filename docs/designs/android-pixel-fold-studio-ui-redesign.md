# Pixel Fold-First Native Android Studio UI Redesign

*   **Author:** ignacio
*   **Status:** Proposed
*   **Date:** 2026-12-12

---

## Overview

OrcaXR's native Android application shares its Rust project core (`orcaxr_project` and `orcaxr_printer`), slicing preflight, G-code preview, and Moonraker printer workflows with the web client, while supporting phones, tablets, foldables, ChromeOS laptops (referred to in repo docs as Googlebook), and Samsung Galaxy XR (`SM-I610`) headsets. The application is organized into five product areas: **Workspace** (3D build plate and model editing tools), **Prepare** (profiles, print settings, printability audit, and slicing), **Preview** (sliced G-code toolpath inspection and send/export), **Device** (Moonraker printer discovery, status, camera, and job control), and **Project** (3MF/model file operations, plates, object hierarchy, and transforms).

This design restructures the native Android UI for Pixel Fold first across all four physical states—folded (`~412 dp`), unfolded flat (`~790–840 dp`, `STATE_FLAT`), half-opened book split, and half-opened tabletop split—and all five product areas. First, it replaces wildcard manifest and Gradle task hashing with an explicit shared-core allowlist so Android copy and smoke edits no longer invalidate browser WASM or NDK Rust builds. Next, it generates opaque `studioDark`/`studioLight` palettes, alpha-composited `xrSpatialTheme` tokens, studio radii, type scales, and Material Symbol icons from `web/src/ui/tokens.ts` through `tools/cross-platform/android-tokens.mjs`, paired with system sans and a vendored static `JetBrains Mono` subset (`<= 300 KB`, tabular numerals). Finally, it extracts an invariant `StudioShell` with bottom `ShellBar` navigation across foldable postures, a non-overlapping `StudioHeaderBar`, Material 3 + compact slicer primitives respecting `LocalMinimumInteractiveComponentSize` (preserving Galaxy XR's `58 dp` touch floor), and hoisted `movableContentOf` Filament viewports and panel slots.

---

## The Problem

The current native Android interface combines desktop browser sidebar widths with stock Material 3 form widgets inside narrow split panes. On a Pixel Fold, this produces four structural defects:

1.  **Crushed narrow-panel layouts and excessive vertical form height:**
    *   In Pixel Fold book split (`hingeLeftDp = 390 dp`) and flat expanded windows (`<= 1180 dp`), subtracting an `80 dp` navigation rail plus double `16 dp` outer and inner card margins leaves `~245 dp` of usable card width. Placing multi-word labels and wide stadium-pill `OutlinedButton` controls on single rows compresses text into single-character vertical columns (most visibly `Check Printability` in `PrintabilityCard`).
    *   Stacking `56 dp+` floating-label `OutlinedTextField` controls pushes core print settings off-screen—a 4-head Snapmaker U1 profile picker alone takes `~424 dp`, exceeding a tabletop display half—while experimental sections (`WaveOverhangsCard`, 38 controls) expand by default.
2.  **Weak visual hierarchy and overlapping chrome:**
    *   Flat neutral charcoal surfaces (`#191C1E` / `#24282B`), legacy Android Holo navigation icons (`android.R.drawable.ic_menu_*`), uniform `OutlinedButton` borders, and permanently visible disabled controls (idle `Cancel Slice`, stacked disabled printer commands, and 14 equal-weight buttons in `Project`) provide no visual separation between primary and secondary actions.
    *   Uncoordinated overlays collide: the top-end Printer Monitor trigger in `WorkWithPrinterDrawer` (the wrapper hosting `Work`, the main pane container) covers `WorkspaceScreen`'s `ThemeSwitch` while reusing `ic_symbol_send`.
    *   `FloatingVoiceAssistant` floats over bottom tool cards with failing icon contrast (`~2.6:1`) and hardcoded English strings.
    *   `WorkspaceScreen` sizes its top action strip (`StripActions`) from full window width instead of pane width, displaying desktop `⌘K` shortcut pills and overflowing icon bars inside `~390–450 dp` split panes.
3.  **Foldable posture discontinuity and hinge-math errors:**
    *   Opening a continuous single-panel OLED Pixel Fold completely flat (`STATE_FLAT`) reports `FoldingFeature.isSeparating == false`, dropping a `~790–839 dp` inner display into single-pane `WidthClass.Medium` and hiding the 3D build plate on `Prepare` and `Project`.
    *   When half-opened, dynamic `ShellRail` growth under large font scales or long locales overflows the vertical hinge; tabletop split applies raw window `hingeTopDp` inside inset-padded `Scaffold` content, shifting the horizontal gutter below the physical crease; `Workspace` ignores separating hinges; and folding across `Preview` or `Bar ↔ Rail` composition branches destroys `PreviewScreen`'s Filament GPU `SwapChain` and transient panel scroll state.
4.  **Cross-cutting engineering friction:**
    *   `ProcessSettingsCard` dispatches async Rust session mutations on every typed character.
    *   `PrepareScreen`'s `"Open library"` button (meant to jump to the Virtual Filaments library section, key `"virtual-filaments"`) uses a stale hardcoded item index (`LIBRARY_ITEM = 3`) that scrolls to `PrintabilityCard`.
    *   `DeviceScreen` keeps a redundant `Camera` tab polling beside an active `Viewport.Camera` pane.
    *   `package-browser-core.mjs`, `artifacts.py`, and `android/core-bridge/build.gradle.kts` hash all `contracts/*.json` and `tools/cross-platform/*.py` files into browser WASM manifests and Gradle's `buildRust` task, causing routine Android copy or smoke edits to fail `npm run core:verify` and trigger dual-ABI NDK rebuilds.

---

## Goals

*   **Zero crushed or clipped narrow-panel layouts:** Every card, header, tab strip, and form control across all five product areas renders without single-character wrapping, text clipping, or horizontal overflow down to `245 dp` pane width, verified across all five areas at `1.0x` and `2.0x` font scales under `en-XA` pseudo-locale and `ar-XB` RTL in instrumented tests, plus the existing 20-locale smoke checks.
*   **Complete four-posture Pixel Fold support:**
    *   *Folded (`~412 dp`):* Single-pane layout with bottom `ShellBar`, unified `StudioHeaderBar`, and in-window bottom-anchored Printer Monitor overlay (`Preview` renders its 3D toolpath viewport stacked above controls).
    *   *Unfolded Flat (`~790–840 dp`, `STATE_FLAT`):* Dual-pane layout (`340 dp` collapsible control panel beside the 3D viewport) with bottom `ShellBar`, without altering rigid `600–839 dp` non-foldable tablet behavior or `>= 840 dp` desktop (`ShellRail` + `312 dp` / `356 dp` side panel) geometry.
    *   *Book Split (`hingeLeft = 390 dp`):* Reclaim the `80 dp` side rail via bottom `ShellBar` (using symmetric crease-avoidant spacing) so the left pane spans the inset-adjusted start half with `>= 12 dp` centered crease clearance up to `2.0x` font scale.
    *   *Tabletop Split:* Inset-adjusted symmetric horizontal crease clearance (`>= 12 dp`) with a full-width 3D/camera viewport above the fold, an adaptive 2-column control deck below (when `widthDp >= 600` and `fontScale < 1.5f`), and paused upper viewport occluded by expanded controls while the software keyboard (IME) is visible.
*   **Uninterrupted GPU engine and panel state across same-display posture changes:** Transitioning across `FlatUnfolded ↔ Book ↔ Tabletop ↔ Printer Monitor overlay` while an area remains active maintains `engineEpoch == 1` and `swapChainRecreations == 0` for mounted `Workspace` and `Preview` Filament viewports and preserves transient panel scroll/edit state across all four postures (including Folded).
*   **Zero chrome collisions and clear visual hierarchy:**
    *   Global utility controls (`Save`, `Undo`/`Redo`, `CommandPalette`, unified `AI`/`Voice`, `Printer Monitor`, `ThemeSwitch`, `MCP`—the embedded Android Model Context Protocol server for agent/ADB inspection—and `XR Space`) occupy explicit non-overlapping header slots across three width tiers (`<= 4` visible end slots at `< 560 dp`, remaining utilities inside the overflow menu).
    *   `⌘K` shortcut badges appear only when a hardware keyboard is attached and width/font scale permit.
    *   Primary, secondary, quiet, and destructive actions have distinct visual weight; lifecycle-swapped controls (`Slice` ↔ `Cancel Slice`) swap in place, while prerequisite-blocked actions (`Slice` on empty plate, `Send to Printer` when disconnected) expose touch-accessible refusal feedback backed by `ActionRegistry` (the cross-platform action catalog gateway backed by `AppActions` and `PrepareCommands`) reason metadata.
*   **Single generated theme authority and WCAG 2.2 AA compliance:** Opaque `studioDark` and `studioLight` color tables, monotonic surface container ramps, alpha-over-backdrop `xrSpatialTheme` tokens, studio radii/type ramps, and Material Symbol nav icons flow from `web/src/ui/tokens.ts` through `tools/cross-platform/android-tokens.mjs` (enforced to `>= 4.5:1` text and `>= 3.0:1` UI boundary contrast in `tokens.test.ts` and `OrcaThemeTest.kt`), paired with static vendored `JetBrains Mono` (`<= 300 KB`, `tnum`) in `res/font/`.
*   **Preserve Galaxy XR dark spatial theming and `58 dp` touch floor:** Full Space Mode (`SpatialCockpit`, the Android XR curved multi-panel cockpit, plus all sibling modal dialogs hosted by `MainActivity`) forces dark studio theming and `>= 58 dp` touch targets, verified in automated tests while physical Samsung Galaxy XR (`SM-I610`) visual re-qualification remains gated on device testing.
*   **Observable posture, renderer, and action-gate diagnostics:** `DiagnosticsLog`, `McpLogBuffer`, and MCP `get_ui_state` expose posture/inset/pane metrics, thread-safe `FilamentScene.Metrics` (`engineEpoch`, `swapChainRecreations`), `printer_drawer_open`, boolean/enum voice status, and active-area gated action reasons.
*   **Decoupled Android UI iteration:** Editing `contracts/android-strings.json` or Android emulator smoke scripts no longer invalidates browser WASM provenance manifests (`npm run core:verify`) or Gradle's `buildRust` NDK task.

---

## Non-Goals

*   **Web DOM and WebXR visual redesigns:** Desktop browser `domThemes` (`#191C1E` / `#E9EBEC`) and WebXR surfaces remain unchanged.
*   **Core engine, protocol, or capability-rule changes:** No changes to Rust `orcaxr_project`/`orcaxr_printer` domain logic, JNI serialization, slicing engine behavior, `PrepareCommands` gating rules, or `ActionRegistry` semantics.
*   **Galaxy XR 3D spatial layout redesign:** `SpatialCockpit` curved-row geometry, `SpatialTabletopPreview` (1:1 metric tabletop model preview), and `58 dp` XR ergonomics remain unchanged beyond inheriting forced dark theming, `58 dp` interactive minimums, and generated `xrSpatial` colors.
*   **Live frosted-glass blur over `SurfaceView`:** Compose `Modifier.blur()` cannot blur Filament's Hardware Composer `SurfaceView` layer; 2D/foldable depth uses opaque tonal layers and `1 dp` borders.
*   **Draggable split-pane dividers:** Book and Tabletop splits follow the physical hinge; Unfolded Flat uses a 1-tap panel collapse toggle.
*   **Bundled sans-serif webfonts or Play Services font downloads:** Avoid Cyrillic/CJK fallback mismatches, multi-megabyte APK weight, offline failures, and Gradle strict dependency-verification churn.
*   **Manual edits to generated outputs:** `OrcaTokens.kt`, `values*/orca_colors.xml`, `ic_symbol_*.xml`, `locales_config.xml`, and `values-*/strings.xml` are generated strictly via `android-tokens.mjs` and `android-strings.mjs`.

---

## Open Questions

None.

---

## Critical User Journeys (CUJs)

### CUJ 1: Preparing, Auditing Printability, and Slicing a Model in Pixel Fold Book Split

*   **Given:** A Pixel Fold half-opened in Book split (`~790 dp` wide, centered vertical crease), dark studio theme active, a multi-part 3MF model loaded on Plate 1, and `Prepare` selected.
*   **When:** The operator expands Process Settings, edits `Sparse infill` and `Wall loops`, runs `Check Printability` and `Suggest Best Orientation`, toggles `Heat-Map`, and taps `Slice` (optionally cancelling or letting the slice complete).
*   **Then:**
    *   The left control pane spans the start half with symmetric crease clearance (`>= 12 dp` total gutter) from the right 3D viewport; zero controls cross the physical vertical crease.
    *   `PrintabilityCard` displays its heading and `Check`, `Orient`, and `Heat-Map` controls with zero single-character wrapping or text clipping.
    *   Numeric edits commit on IME `Done` or focus loss (sending one edit per completed value), and tapping `Slice` immediately commits any focused edit before slicing starts.
    *   `Slice` is the sole primary button in the sticky bar (no idle `Cancel Slice`) and swaps in place to a progress bar plus destructive `Cancel Slice` (briefly tap-guarded against accidental double-taps) while slicing runs.

### CUJ 2: Folding and Unfolding Across All Four Postures Without Engine or State Loss

*   **Given:** A user has a sliced 3MF open on `Prepare` or `Preview` on a Pixel Fold with scrolled settings, a dismissed preflight warning, and a custom 3D orbit camera angle.
*   **When:** The user transitions across Folded (`412 dp`) ↔ Unfolded Flat (`~790–840 dp`) ↔ Book ↔ Tabletop (with status bar and software keyboard toggled) and opens/closes the Printer Monitor overlay.
*   **Then:**
    *   Unfolded Flat shows dual-pane controls beside the 3D viewport with a 1-tap collapse toggle to expand the viewport full-width while preserving scroll position and dismissed preflight warnings across collapse/expand.
    *   Tabletop aligns the horizontal split with the physical crease (accounting for status bar, display cutout, and header height), shows a 2-column control deck below when wide enough, and when the keyboard opens pauses the upper viewport and expands the control deck over it so focused inputs stay visible above the keyboard with zero touch bleed-through.
    *   Same-display posture and Printer Monitor overlay transitions keep the active 3D build-plate and toolpath viewports alive without GPU swap-chain teardown; Folded `Preview` keeps its 3D toolpath stacked above controls; Folded `Prepare`/`Project` detaches the hidden 3D surface while retaining panel scroll and local state.

### CUJ 3: Operating Workspace Tools, Utility Chrome, and Printer Monitor Without Collisions

*   **Given:** A Pixel Fold in Folded (`412 dp`) or Unfolded/Book (`~790–840 dp`) posture on `Workspace` without a hardware keyboard attached, and an active Paint or Cut tool card open at the bottom.
*   **When:** The operator uses the top utility bar, opens the Printer Monitor overlay, triggers Voice/AI assistance, switches between dark and light studio themes, and opens the command palette.
*   **Then:**
    *   Zero bounding-box overlaps occur between the top header bar, theme toggle, Printer Monitor trigger, model toolbar, active bottom tool card, and Voice/AI controls; at `412 dp`, header end slots stay capped at `<= 4`, leaving `>= 180 dp` for the project title, while an empty-plate prompt sits inside the viewport without colliding with chrome.
    *   No `⌘K` shortcut pill appears on touch-only configurations; attaching a hardware keyboard displays the badge on wide windows and preserves full `Tab`/`Shift+Tab` keyboard focus rings (`FocusVisibleTheme`, verified by `android-adaptive-smoke.py`'s `> 300` changed focus-pixel gate).
    *   Toggling the theme switches between dark and light studio palettes while keeping the user's saved theme preference intact.

### CUJ 4: Inspecting Toolpaths, Managing Printers, and Handling Prerequisite Blocks

*   **Given:** A finished slice is open in `Preview` and a Moonraker printer is either disconnected or actively printing in `Device` (paired with the live camera pane in Book/Tabletop split).
*   **When:** The operator scrubs Top/Bottom layers, checks send readiness while disconnected, connects to the printer, and switches tabs in `Device` across folded and split postures.
*   **Then:**
    *   Top/Bottom layer sliders stay visible in 2D and foldable `Preview`; layer counts, Z heights, filament weight, duration, and cost align in tabular monospace numerals without horizontal jitter during scrubbing.
    *   When disconnected, `Preview` shows a touch-accessible prerequisite message and a 1-tap `Connect Printer` action instead of a disabled button with hover-only text, while the command palette and MCP diagnostics keep exact refusal reasons.
    *   In `Device` Book/Tabletop split, the redundant `Camera` tab disappears (returning smoothly to `Status` if `Camera` was active), remaining tabs scroll horizontally without clipping, and `Emergency Stop` / `Firmware Restart` stay reachable in a dedicated safety row.

### CUJ 5: Accessibility (`2.0x` Font Scale, `en-XA`, RTL) and Galaxy XR Full Space Safety

*   **Given:** The app runs on (a) a Pixel Fold at `font_scale = 2.0`, `en-XA` pseudo-locale, and `ar-XB` RTL, and (b) a Samsung Galaxy XR (`SM-I610`) headset in Full Space Mode even when Android's 2D system theme is light.
*   **When:** An operator navigates all five product areas via touch, TalkBack, and hardware keyboard (`Tab`), and opens shared panels and modal dialogs in Full Space Mode.
*   **Then:**
    *   On Pixel Fold at `2.0x` / `en-XA` / `ar-XB`, every card header wraps without overlapping bounds, zero controls cross the hinge, zero clickable controls lack accessible labels, interactive targets stay `>= 48 dp`, and Voice/AI controls plus every surface pass WCAG 2.2 AA contrast.
    *   In Galaxy XR Full Space Mode, the curved spatial cockpit and every modal dialog stay dark with `>= 58 dp` hit targets and zero white-card bleed.

---

## Technical Plan (Architecture)

The redesign coordinates six architectural layers rolled out across five independently buildable and testable waves: **Wave 0** decouples shared-core manifests and fixes Prepare library scrolling; **Wave 1** delivers generated studio/XR tokens, static mono font, slicer primitives, and telemetry plumbing; **Wave 2** extracts `StudioShell`, posture math, GPU hoisting, header/voice chrome, and shell smokes; **Wave 3** cuts over all five screens, Wave 3 strings, and remaining emulator smokes; **Wave 4** adds instrumented fold continuity tests and maintained doc updates.

Two architectural decisions anchor the design: (1) bottom `ShellBar` is reused across Folded, `FlatUnfolded`, Book, and Tabletop postures (keeping `ShellRail` on rigid medium tablets and `>= 840 dp` non-foldable desktops), and (2) `XrSpatialTokens.kt` color literals consolidate into `web/src/ui/tokens.ts` and `tools/cross-platform/android-tokens.mjs` under alpha-over-backdrop WCAG 2.2 AA checks.

### System Architecture & Data Flow

```mermaid
flowchart TD
    Tokens["web/src/ui/tokens.ts (domThemes + studioThemes + xrSpatialTheme)"]
    Strings["contracts/android-strings.json + res/values/strings.xml"]
    Icons["web/public/icons/material/*.svg"]
    GenTok["tools/cross-platform/android-tokens.mjs"]
    GenStr["tools/cross-platform/android-strings.mjs"]

    Tokens --> GenTok
    Icons --> GenTok
    Strings --> GenStr

    GenTok --> KtTokens["OrcaTokens.kt + orca_colors.xml + ic_symbol_*.xml"]
    GenStr --> ResStrings["res/values-*/strings.xml + locales_config.xml"]

    KtTokens --> Theme["OrcaTheme + OrcaThemes static styles + LocalMinimumInteractiveComponentSize"]
    KtTokens --> XrTokens["XrSpatialTokens.kt (delegates colors to OrcaTokens.xrSpatial)"]
    ResFont["res/font/jetbrains_mono_*.ttf (<= 300 KB)"] --> Theme

    Theme --> Root["MainActivity Root (dark = inFullSpace || dark; 58 dp in Full Space)"]
    Root --> Shell["StudioShell (2D / Foldable)"]
    XrTokens --> Spatial["SpatialCockpit (XR Full Space)"]
    Root --> Spatial

    Shell --> Header["StudioHeaderBar (3-tier non-overlapping slots)"]
    Shell --> WorkSlot["Single Invariant WorkWithPrinterDrawer Host"]
    Shell --> NavBar["ShellBar (Folded / FlatUnfolded / Book / Tabletop) or ShellRail (Tablet / Desktop)"]

    WorkSlot --> GpuSlots["Hoisted movableContentOf GPU Slots (Workspace, PreviewViewport, Camera)"]
    WorkSlot --> SideSlot["Hoisted movableContentOf SidePanelSlot (SaveableStateHolder + BoxWithConstraints)"]
    SideSlot --> StudioUI["Material 3 + dev.orcaxr.nativeapp.ui.studio Primitives"]
    Spatial --> StudioUI

    Shell --> Diag["DiagnosticsLog + McpLogBuffer + RendererTelemetryHost + MCP get_ui_state"]
    GpuSlots --> Diag
```

### 1. Build & Provenance Decoupling

`tools/cross-platform/package-browser-core.mjs`, `tools/cross-platform/artifacts.py`, and `android/core-bridge/build.gradle.kts` (`buildRust` task inputs) currently glob all `contracts/*.json` (18 files) and all `tools/cross-platform/*.py` files into the input hashes of all three browser WASM bundles (`core/browser`, `core/browser/project`, `core/browser/printer`) and Android's native core build (`core-native-manifest.json`). Because Rust never reads Android UI translations or Android emulator smoke scripts, any Android copy or smoke edit breaks `npm run core:verify` and triggers full dual-ABI NDK rebuilds.

*   **Structural allowlist:** Replace the wildcard `tools/cross-platform/*.py` glob in `package-browser-core.mjs`, `artifacts.py`, and `android/core-bridge/build.gradle.kts` with an explicit 4-script allowlist of the Rust/WASM build and verification scripts (`artifacts.py`, `build-android.py`, `build-wasm.py`, `verify-artifacts.py`)—both hashing scripts fail fast if an allowlisted file is missing—and exclude `contracts/android-strings.json` from the `contracts/*.json` walk (retaining all 17 Rust-consumed contracts plus `core/Cargo.*`, `core/rust-toolchain.toml`, and `core/crates/**/*.{rs,toml}`).
*   **One-time Wave 0 manifest & bundle relocation:** Narrowing `inputs()` changes `setId = sha256(manifestText)` for the three browser WASM sets and Android's `core-native-manifest.json`. Wave 0 runs `python3 tools/cross-platform/build-wasm.py` (default, `--project`, `--printer`), `node tools/cross-platform/package-browser-core.mjs --write` (default, `--project`, `--printer`), and `python3 tools/cross-platform/build-android.py`, replacing stale `<oldSetId>` directories under `web/public/{core,core-project,core-printer}/` and refreshing `android/core-bridge/build/generated/core-native-manifest.json`. Waves 1–4 never touch browser WASM binaries (`> 15 MB`) or re-trigger `buildRust`.

### 2. Single-Source Studio & XR Token Pipeline + Bounded Typography

All Android 2D/foldable studio colors, build-plate skins, studio radii/type scales, and XR spatial colors are defined in `web/src/ui/tokens.ts` and generated by `tools/cross-platform/android-tokens.mjs`, retiring hand-copied color literals in `XrSpatialTokens.kt` while keeping desktop Web DOM `domThemes` unchanged.

#### Opaque Studio Profiles (`studioDark` & `studioLight`)

Because Compose cannot backdrop-blur Filament's `SurfaceView`, `DESIGN.md`'s translucent depth hierarchy is pre-composited into five strictly monotonic opaque surface container tiers (`surfaceContainerLowest..Highest`): ascending luminance in `studioDark` (`#0B1322 < #0C1526 < #111C2F < #17253D < #1D2D47`) and descending luminance in `studioLight` (`#FFFFFF > #F8FAFC > #F2F5F8 > #EBF0F4 > #E4EBF1`, matching Material 3 light tonal elevation).

*   **Single Android token surface (zero dead DOM code):** `web/src/ui/tokens.ts` keeps `domThemes` strictly for Web DOM and adds `studioThemes` using a dedicated `AndroidStudioTheme` interface (`color`, `viewportTop`, `viewportBottom`, `plate`) without unused Web CSS `shadow`/`gradient` strings. `android-tokens.mjs` emits `OrcaTokens.light`, `OrcaTokens.dark`, `OrcaTokens.type`, and `OrcaTokens.RADIUS_XS/SM/MD/LG/XL` directly from `studioThemes`, `studioType`, and `studioRadius`—retiring unused DOM-derived fields and `web/index.html` CSS scraping from `android-tokens.mjs`, preventing a two-palette footgun, and keeping `ShellNavigation.kt`'s `OrcaTokens.type.tab` reference working with zero call-site churn.
*   **WCAG 2.2 AA enforcement:** Every pair in `domContrastPairs` (the existing WCAG 2.2 AA contrast-pair list in `web/src/ui/tokens.ts`) plus `OrcaThemeTest`'s Material pairs clears `>= 4.5:1` text and `>= 3.0:1` UI boundary contrast in `tokens.test.ts` and `OrcaThemeTest.kt`:

| Role | `studioDark` (Opaque ARGB) | `studioLight` (Opaque ARGB) | Material / Usage Role |
| :--- | :--- | :--- | :--- |
| `bg` | `#070D18` | `#EBF0F4` | `ColorScheme.background`, `ColorScheme.surface`, window background (`orca_colors.xml`), dark `surfaceDim` |
| `bgSunken` | `#0B1322` | `#F2F5F8` | Dark `surfaceContainerLowest` / Light `surfaceContainer` — recessed numeric input and log wells |
| `bgChrome` | `#0C1526` | `#F8FAFC` | `surfaceContainerLow` — `StudioHeaderBar`, `ShellBar`, `ShellRail` |
| `bgCard` | `#111C2F` | `#FFFFFF` | Dark `surfaceContainer` / Light `surfaceContainerLowest` & `surfaceBright` — `StudioCollapsibleCard` / `OutlinedCard` fill |
| `bgElevated` | `#17253D` | `#EBF0F4` | `surfaceContainerHigh` — drawers, dialogs, dropdown menus, palette |
| `surface` | `#1D2D47` | `#E4EBF1` | `surfaceVariant`, `surfaceContainerHighest`, dark `surfaceBright` / light `surfaceDim` — tonal buttons, segmented tracks |
| `surfaceHover` / `Active` / `Disabled` | `#243654` / `#2C4164` / `#141F33` | `#D9E3EC` / `#CDDAE5` / `#F1F4F7` | Interactive state fills |
| `selection` | `#12363A` | `#CCE7E3` | `primaryContainer` / `secondaryContainer` — active tool, selected tree row |
| `stroke` / `strokeStrong` | `#243552` / `#7287A6` | `#D5DEE6` / `#667585` | `outlineVariant` `1 dp` dividers / `outline` control boundaries (`>= 3.0:1`) |
| `accent` / `accentSoft` / `accent2` | `#6FD1C6` / `#94E2D6` / `#4DB6AC` | `#007266` / `#009688` / `#00584E` | `primary`, focus rings, `secondary`, `inversePrimary` (`studioLight.accent2` / `studioDark.accentSoft`) |
| `onAccent` | `#070D18` | `#FFFFFF` | `onPrimary`, `onError` (`>= 4.5:1` on `accent`, `accent2`, `danger`) |
| `text` / `textMuted` | `#EEF2F7` / `#9FB0C7` | `#1B2430` / `#4F5E6E` | `onSurface`, `onSurfaceVariant` (`>= 4.5:1` on all surfaces and viewport washes) |
| `danger` / `dangerSurface` | `#F57C7C` / `#3B161E` | `#C33129` / `#FDECEA` | Destructive controls and errors (`>= 4.5:1`) |
| `warn` / `warnSurface` / `ok` | `#FFB86B` / `#382816` / `#5CD68D` | `#975A00` / `#FFF4E5` / `#24743B` | Preflight warnings and readiness badges |
| `viewportTop` / `viewportBottom` | `#121F34` / `#060B14` | `#F3F6F9` / `#CFD8E1` | 3D Filament build-plate vertical wash |
| `plate` (`fill` / `gridMajor` / `gridMinor` / `origin`) | `#18253A` / `#4F6382` / `#31415C` / `#6FD1C6` | `#DDE5ED` / `#7F90A3` / `#A8B6C5` / `#007266` | 3D build-plate skin (`WorkspaceRenderer.dress()` and `PreviewRenderer`) |
| Extrusion roles (`Outer`/`Inner`/`Infill`/`Support`) | `#F25959` / `#40BF73` / `#F2D959` / `#666673` | Unchanged | Semantic toolpath colors (theme-invariant) |

*   **Generated radii & 10-role type scale:** `studioRadius` maps 1-to-1 to Material 3 `Shapes` via `OrcaTokens.RADIUS_XS = 4`, `RADIUS_SM = 6`, `RADIUS_MD = 10`, `RADIUS_LG = 12`, `RADIUS_XL = 12` (dp). `studioType` exports the 10-role `OrcaTypeRamp` with explicit `sizeSp`, `lineHeightSp`, `weight`, and `mono` fields generated into `OrcaTokens.type`:
    *   `pageTitle` (`18/24 sp`, 600) -> Material `display*`, `headline*`, `titleLarge` (7 slots).
    *   `cardHeading` (`14/20 sp`, 600) -> `titleMedium`; `sectionHeading` (`13/18 sp`, 600) -> `titleSmall`.
    *   `body` (`13/18 sp`, 400) -> `bodyLarge`, `bodyMedium`; `note` (`11.5/16 sp`, 400) -> `bodySmall`.
    *   `button` (`13/18 sp`, 600) -> `labelLarge`; `fieldLabel` (`12/16 sp`, 500) -> `labelMedium`; `unit` (`11/14 sp`, 500) -> `labelSmall`.
    *   `tab` (`12/16 sp`, 600, used by `ShellNavigation.kt`) and `code` (`12/16 sp`, 500, `mono = true`, bound to the bundled `JetBrains Mono` `FontFamily`).
*   **Static studio text styles (no extra `CompositionLocal`):** `OrcaThemes` exposes three static styles directly: `OrcaThemes.numericStyle` (`13/18 sp`, 500, `JetBrains Mono`, `fontFeatureSettings = "tnum"`), `OrcaThemes.kickerStyle` (`11/14 sp`, 600, sans, `+0.4 sp` tracking), and `OrcaThemes.compactLabelStyle` (`11.5/15 sp`, 500, sans).
*   **Smoke palette sync:** `android-accessibility-smoke.py` parses `OrcaTokens.light`/`dark` hex constants directly from generated `OrcaTokens.kt` starting in Wave 1.

#### Consolidated `xrSpatialTheme` Profile (Alpha-Over-Backdrop Enforced)

`web/src/ui/tokens.ts` exports a 14-field `XrSpatialTheme` interface using `#rrggbb` for opaque values and `rgba(r,g,b,a)` for translucent values (`mint`, `mintBright`, `mintDeep`, `warn`, `red`, `bgDeep`, `panel`, `panelStrong`, `panelSoft`, `line`, `lineStrong`, `text`, `textMuted`, `textDim`), a two-step `compositeOver(fgRgba, bgHex)` helper (`panelOverBg = compositeOver(panel, bgDeep); fgOverPanel = compositeOver(fg, panelOverBg)`), and `xrSpatialContrastPairs` (`{ fg, bg, backdrop, minRatio }`). `android-tokens.mjs` generates `OrcaXrSpatialPalette` (14 `Long` ARGB properties on `OrcaTokens.xrSpatial`) and `data class OrcaXrContrastPair(val name: String, val fg: Long, val bg: Long, val backdrop: Long, val minRatio: Double)` on `OrcaTokens.xrContrastPairs`:

*   **Retained values:** `mint` (`#79D0C7`), `mintBright` (`#94E2D6`), `mintDeep` (`#4DB6AC`), `warn` (`#FFB86B`), `red` (`#F25C5C`), `bgDeep` (`#000814`), `panel` (`rgba(8,16,30,0.80)` -> `0xCC08101E`), `panelStrong` (`rgba(6,12,24,0.92)` -> `0xEB060C18`), `panelSoft` (`rgba(20,30,48,0.55)` -> `0x8C141E30`), `line` (`rgba(180,200,230,0.10)` -> `0x1AB4C8E6`), `text` (`#EEF2F7`), and `textMuted` (`#93A3B8`).
*   **WCAG 2.2 AA upgrades:** `textDim` moves from `#5C6A82` (`~3.5:1`) to `#7D8FA8` (`5.59–5.86:1` over `panel`/`panelSoft`); `lineStrong` moves from `rgba(180,200,230,0.20)` (`~1.5:1`) to `rgba(180,200,230,0.45)` (`0x73B4C8E6`, `3.12:1` over `panel`/`panelSoft`).
*   **`xrSpatialContrastPairs`:** Enforces `>= 4.5:1` for `text`, `textMuted`, `textDim`, `mint`, `warn`, and `red` over composited `panel`, `panelStrong`, and `panelSoft`; enforces `>= 3.0:1` for `lineStrong` over composited `panel` and `panelSoft`.
*   **Delegation:** `XrSpatialTokens.kt` delegates all 14 color fields to `OrcaTokens.xrSpatial.*` while retaining its geometry constants (`MinTouchTarget = 58.dp`, `CornerRadiusParent = 24.dp`, cockpit dimensions).

#### Generated Material Symbols & Bounded Offline Typography

*   **Material Symbol icons (`AppActionsTest` compatibility):** In `tools/cross-platform/android-tokens.mjs`, `APP_ACTIONS` (228 actions) plus `ANDROID_EXTRA_GLYPHS` (2 Android-only actions: `help_mcp_settings`, `help_ai_assistant`) populate the 230 entries in `OrcaActionGlyphs.actions` locked by `AppActionsTest.kt`, while `symbols` is the deduplicated set of Material SVG names converted into `res/drawable/ic_symbol_*.xml` (alongside one-off UI icons like `icon("search").xr`, which adds the search icon to `symbols` without altering `OrcaActionGlyphs.actions`). Eight of the ten shell/chrome symbols (`grid_view`, `tune`, `layers`, `folder_open`, `videocam`, `chevron_left`, `chevron_right`, `settings`) are already generated. Only `"print"` and `"close"` (already present in `web/public/icons/material/`) are added to a standalone `ANDROID_UI_SYMBOLS` list merged into `symbols`, leaving `ANDROID_EXTRA_GLYPHS` and `OrcaActionGlyphs.actions` untouched.
*   **Bounded static typography:** System `FontFamily.SansSerif` renders prose across all 20 shipped locales (preserving Cyrillic and CJK script metrics). Two static OFL 1.1 `JetBrains Mono` v2.304 subset files (`jetbrains_mono_medium.ttf` weight 500, `jetbrains_mono_semibold.ttf` weight 600, `<= 300 KB` combined) are checked into `android/app/src/main/res/font/` with `LICENSE-JetBrains-Mono.txt`. Subsetting via `pyftsubset` covers Basic Latin + Latin-1 (`U+0020-00FF`), Latin Extended-A/B (`U+0100-024F` for Polish, Czech, Turkish, Hungarian, Lithuanian), Cyrillic (`U+0400-04FF`), General Punctuation (`U+2013-2026`), Currency Symbols (`U+20A0-20CF`), Arrows (`U+2190-21FF`), and Technical Symbols (`U+2300-23FF`). `OrcaTheme.kt` references `R.font.jetbrains_mono_medium` and `R.font.jetbrains_mono_semibold` directly (preventing R8 resource shrinking), runs a one-shot `AtomicBoolean`-guarded `ResourcesCompat.getFont` startup probe inside `OrcaTheme` (falling back to `FontFamily.Monospace` and logging via `DiagnosticsLog.record(...)` if `null`), and `OrcaThemeTest.kt` verifies `.ttf` existence, TrueType header bytes, and `<= 300 KB` combined size on JVM.

### 3. Material 3 + Compact Slicer Component Layer (`dev.orcaxr.nativeapp.ui.studio`)

The UI reuses Material 3 1.4+ (`androidxComposeBom = "2026.03.01"`) wherever standard components fit:

*   **Density & XR ergonomics:** Use Material 3's built-in `LocalMinimumInteractiveComponentSize` (`48.dp` on 2D/foldables; `58.dp` in Galaxy XR Full Space). Because `LocalMinimumInteractiveComponentSize` only pads built-in Material 3 controls automatically, every custom clickable row (`Row(Modifier.toggleable)`, `DropdownMenuItem`, `Tab`, `StudioCollapsibleCard` header, `StudioNumericField`, `StudioSelectRow`) explicitly applies `.heightIn(min = LocalMinimumInteractiveComponentSize.current)`. Card padding is derived directly without an extra `CompositionLocal` (`16.dp` when `LocalMinimumInteractiveComponentSize.current >= 58.dp` or `paneWidthDp >= 420`, else `12.dp`).
*   **Reused Material 3 & Compose primitives:**
    *   `FlowRow` for responsive card headers and responsive 2–3 action bars (using `Modifier.weight(1f)` on wrapped rows, avoiding bespoke row-partitioning code).
    *   `Button` (Primary), `FilledTonalButton` (Secondary), `OutlinedButton` (Tertiary/Destructive with `danger` border/container), `TextButton` (Quiet), all using `shape = MaterialTheme.shapes.small` (`6 dp`) and compact `PaddingValues(horizontal = 12.dp, vertical = 6.dp)`.
    *   `OutlinedCard` with explicit `CardDefaults.outlinedCardColors(containerColor = Color(LocalOrcaTheme.current.tokens.color.bgCard))` (`1 dp` `stroke` border, `10 dp` radius).
    *   `PrimaryScrollableTabRow` for narrow `DeviceScreen` tabs and `SingleChoiceSegmentedButtonRow` / `SegmentedButton` for 2–4 option menus.

#### Studio Slicer Primitives

```kotlin
@Composable fun StudioCollapsibleCard(
    title: String,
    expanded: Boolean,
    onToggle: () -> Unit,
    modifier: Modifier = Modifier,
    badge: String? = null,
    badgeTone: StudioBadgeTone = StudioBadgeTone.Neutral,
    paneWidthDp: Int = 360,
    trailingHeader: (@Composable () -> Unit)? = null,
    content: @Composable ColumnScope.() -> Unit,
)

@Composable fun StudioNumericField(
    label: String,
    value: String,
    onCommit: (String) -> Boolean,
    modifier: Modifier = Modifier,
    unit: String? = null,
    axisTag: Pair<String, Color>? = null,
    contentDescription: String = label,
    enabled: Boolean = true,
)

@Composable fun StudioSelectRow(
    label: String,
    value: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
)

@Composable fun StudioMetricStrip(items: List<Pair<String, String>>, modifier: Modifier = Modifier)
@Composable fun StudioBadge(text: String, tone: StudioBadgeTone, modifier: Modifier = Modifier)

object StudioNumericDraft {
    fun reconcile(draft: String, canonical: String, focused: Boolean): String
    fun commitOrRevert(draft: String, canonical: String, parse: (String) -> Boolean): Pair<String, Boolean>
}
```

| Primitive | Layout Mechanics | Behavioral & Accessibility Contract |
| :--- | :--- | :--- |
| `StudioCollapsibleCard` | `OutlinedCard` (`bgCard` fill) with a `FlowRow` header (chevron, heading semantics, optional `StudioBadge`, optional trailing quiet button; `.heightIn(min = LocalMinimumInteractiveComponentSize.current)`) and `AnimatedVisibility` body. | Prevents single-character wrapping in `PrintabilityCard`, `ProcessSettingsCard`, and `WaveOverhangsCard` at `245 dp` and `2.0x` font scale. |
| `StudioNumericField` | `BasicTextField` whose `decorationBox` renders the recessed `bgSunken` well (`.heightIn(min = 38.dp)` inside `.heightIn(min = LocalMinimumInteractiveComponentSize.current)`—never fixed `38.dp`, so `2.0x` text expands without clipping), `6 dp` radius, `1 dp` `strokeStrong` / `2 dp` `accent` border, optional axis pill, and `OrcaThemes.numericStyle`. | Places its label inside `decorationBox` (preserving the descendant label inside `android.widget.EditText` required by `tools/cross-platform/smoke_ui.py`'s `field(label)` locator) while keeping `unit` outside `EditText` text. Matches `ProjectScreen.kt`'s `InspectorTool` commit contract (leaving `InspectorViews.kt`'s live-draft `TypedField` + `Apply` flow intact): commits on IME `Done`, focus loss (`!isFocused`), `SemanticsActions.SetText`, or hardware `Enter`/`NumPadEnter` (retaining focus/text); consumes `Key.Escape`; exposes `contentDescription` (preserving `android-inspector-smoke.py`); reverts invalid drafts on blur and reconciles unfocused drafts on canonical updates via `StudioNumericDraft`. |
| `StudioSelectRow` | Compact row (`.heightIn(min = LocalMinimumInteractiveComponentSize.current)`, `bgSunken` well, muted label, 1-line ellipsized value, chevron) opening `DropdownMenu` across all widths. | Cuts 4-head `ProfilePickers` height from `~424 dp` to `~260 dp` (`~39%`) while keeping `"Pop-Up Window"` focus behavior (where Android's UI hierarchy exposes dropdown items inside a separate popup window checked by `android-prepare-smoke.py`). |
| `StudioMetricStrip` / `StudioBadge` | `FlowRow` of `OrcaThemes.numericStyle` telemetry items (`2h 14m · 42g · $1.40`) and tonal status pill (`Optimal`, `3 overrides`). | Replaces disabled status-only buttons and aligns numeric readouts during scrubbing. |

*   **Synchronous commit ordering before Slice/Save/Export:** `MainActivity` captures `LocalFocusManager.current` via `SideEffect` inside `setContent`. Before executing `Slice`, `Slice All`, `Save`, or `Export` (from `MainActivity.runAction()` or screen buttons), `focusManager.clearFocus(force = true)` runs so any focused `StudioNumericField` executes its blur commit (invalid drafts revert rather than blocking), then queues the action via `ProjectModel.afterPendingWork(block: () -> Unit)`—a FIFO barrier on `ProjectModel`'s single-threaded `worker` executor that aborts if the queued edit threw an error and otherwise posts `block` to `main`. `PrepareModel.slice()` / `sliceAll()` refreshes against the current `ProjectView` revision before slicing rather than gating on stale Compose `PrepareCommands.Facts` (the immutable snapshot of plate, engine, and preflight state `PrepareScreen` uses to evaluate slice readiness).

### 4. Four-Posture `StudioShell`, Invariant GPU Continuity & Chrome Slots

Extract 2D/foldable shell orchestration from `MainActivity.kt` into `dev.orcaxr.nativeapp.shell.StudioShell`.

#### Complete `(Area × Posture)` Matrix & `ShellLayout` API

`FoldingPosture` stays hardware geometry only; transient UI state (`panelCollapsed`), physical window dimensions/insets, RTL direction, and font scale pass into `ShellLayout.of(...)` so `ShellLayout` owns `RAIL_WIDTH_DP` deduction internally without circular inputs:

```kotlin
sealed interface FoldingPosture {
    data object Flat : FoldingPosture
    data object FlatUnfolded : FoldingPosture
    data class BookHorizontalSplit(val hingeLeftDp: Int, val hingeRightDp: Int) : FoldingPosture
    data class TabletopVerticalSplit(val hingeTopDp: Int, val hingeBottomDp: Int) : FoldingPosture
}

data class ShellLayout(
    val width: WidthClass,
    val navigation: Navigation,
    val viewport: Viewport?,
    val panelWidthDp: Int,
    val posture: FoldingPosture = FoldingPosture.Flat,
    val splitOrientation: SplitOrientation = SplitOrientation.None,
    val hingeSpacerDp: Int = 0,
    val topPaneHeightDp: Int = 0,
    val verticalHingeDp: IntRange? = null,
    val horizontalHingeDp: IntRange? = null,
    val useTwoColumnControls: Boolean = false,
    val canCollapsePanel: Boolean = false,
) {
    companion object {
        const val FLAT_UNFOLDED_MIN_DP = 700
        const val FLAT_UNFOLDED_PANEL_DP = 340
        const val MIN_FOLD_PANEL_DP = 220
        const val MIN_TABLETOP_PANE_DP = 180
        const val MIN_HINGE_SPACER_DP = 12
        fun of(
            widthDp: Int,
            heightDp: Int,
            area: ShellArea,
            posture: FoldingPosture = FoldingPosture.Flat,
            panelCollapsed: Boolean = false,
            leftInsetDp: Int = 0,
            rightInsetDp: Int = 0,
            topInsetDp: Int = 0,
            bottomInsetDp: Int = 0,
            isRtl: Boolean = false,
            fontScale: Float = 1f,
        ): ShellLayout
    }
}
```

| Window / Posture | Detection & Fallback | Navigation | `Workspace` | `Prepare` / `Project` | `Preview` | `Device` |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Folded / Phone** | `widthDp < 600` (or `FlatUnfolded` with `widthDp < 700`) | Bottom `ShellBar` | Full-width 3D (`viewport = null`) | Single pane (`viewport = null`) | Stacked (`viewport = null`, 50%/50%, viewport `>= 200 dp`) | Single pane (`viewport = null`) |
| **Rigid Medium Tablet** | `600..839 dp`, `FoldingFeature == null` | Start `ShellRail` (`min 80 dp`) | Full-width 3D (`null`) | Single pane (`null`) | Stacked (`null`, 50%/50%, viewport `>= 200 dp`) | Single pane (`null`) |
| **Flat Unfolded Foldable** | `FoldingFeature` (`STATE_FLAT`), `widthDp >= 700` | Bottom `ShellBar` | Full-width 3D (`null`) | `340 dp` collapsible panel + `Viewport.Workspace` | `340 dp` collapsible panel + `Viewport.Toolpath` | Full-width single pane (`null`) |
| **Book Split** | `FoldingFeature.isSeparating`, `VERTICAL` | Bottom `ShellBar` (2-zone crease split) | Full-width 3D (`null`, chrome avoids `verticalHingeDp`) | Start pane `>= 220 dp` + `>= 12 dp` gutter + `Viewport.Workspace` | Start pane `>= 220 dp` + `>= 12 dp` gutter + `Viewport.Toolpath` | Start pane `>= 220 dp` + `>= 12 dp` gutter + `Viewport.Camera` |
| **Tabletop Split** | `FoldingFeature.isSeparating`, `HORIZONTAL` | Bottom `ShellBar` (under IME) | Full-width 3D (`null`, chrome avoids `horizontalHingeDp`) | Top `Viewport.Workspace` `>= 180 dp` + `>= 12 dp` gutter + bottom deck | Top `Viewport.Toolpath` + `>= 12 dp` gutter + bottom deck | Top `Viewport.Camera` + `>= 12 dp` gutter + bottom deck |
| **Expanded Desktop / Googlebook** | `widthDp >= 840`, `FoldingFeature == null` | Start `ShellRail` (`min 80 dp`) | Full-width 3D (`null`) | `312 dp` (`<= 1180 dp`) / `356 dp` (`>= 1181 dp`) + `Viewport.Workspace` | `312` / `356 dp` + `Viewport.Toolpath` | Full-width single pane (`null`) |

*   **Symmetric crease padding & minimum-pane fallbacks:**
    *   `topInsetDp` equals `WindowInsets.statusBars.union(WindowInsets.displayCutout).getTop(density) + 48.dp` (`StudioHeaderBar`); `leftInsetDp`/`rightInsetDp` come from physical `displayCutout.union(navigationBars)` left/right insets; `bottomInsetDp` equals bottom nav-bar inset plus `ShellBar` height.
    *   On continuous OLED creases where `rawCrease < MIN_HINGE_SPACER_DP` (`12 dp`), compute `pad = (MIN_HINGE_SPACER_DP - rawCrease).coerceAtLeast(0)` and expand symmetrically (`pad / 2` deducted from start/top, remainder from end/bottom) so `hingeSpacerDp = max(rawCrease, MIN_HINGE_SPACER_DP)` clears both sides of the crease equally.
    *   In `BookHorizontalSplit`, `verticalHingeDp = (hingeLeftDp - leftInsetDp - pad / 2)..(hingeRightDp - leftInsetDp + (pad - pad / 2))` in work-area physical X; LTR start width is `verticalHingeDp.first` and RTL start width is `(workWidthDp - verticalHingeDp.last)`. If either half falls below `MIN_FOLD_PANEL_DP` (`220 dp`), fall back to single-pane (`SplitOrientation.None`, `viewport = null`).
    *   In `TabletopVerticalSplit`, `horizontalHingeDp = (hingeTopDp - topInsetDp - pad / 2)..(hingeBottomDp - topInsetDp + (pad - pad / 2))`, `topPaneHeightDp = horizontalHingeDp.first`, and bottom height is `workHeightDp - horizontalHingeDp.last`. If either half falls below `MIN_TABLETOP_PANE_DP` (`180 dp`), fall back to single-pane. `useTwoColumnControls` is true only when `posture is TabletopVerticalSplit && widthDp >= 600 && fontScale < 1.5f`.
*   **Tabletop and stacked `Preview` IME policy (zero `SwapChain` teardown or touch leak):**
    *   While `WindowInsets.isImeVisible` in Tabletop split or stacked `Preview` (`area == Preview && layout.viewport == null`), `StudioShell` passes `renderActive = false` to `WorkspaceScreen`, `PreviewViewport`, and `CameraTab` (calling `FilamentScene.setActive(false)` and pausing `CameraTab` Moonraker polling).
    *   Inside `MainActivity`'s `imePadding()` work box, the occluded `SurfaceView` is clamped to `min(topPaneHeightDp, availableHeight).coerceAtLeast(1)` (keeping height non-zero so SurfaceFlinger `surfaceDestroyed` does not fire, while never overflowing the IME-shrunk container) and marked `clearAndSetSemantics {}` + `IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS`.
    *   The opaque `SidePanelSlot` expands full-height over it (`zIndex(1f)`) with `.pointerInput(Unit) {}` consuming unhandled touches so drags never orbit the hidden 3D scene and focused inputs satisfy `android-accessibility-smoke.py`'s `above_keyboard()` contract (asserting the focused field sits wholly above the keyboard top edge).
*   **Book `ShellBar` & non-foldable `ShellRail`:**
    *   When `layout.verticalHingeDp != null`, `ShellBar` renders a `LayoutDirection.Ltr` `Row(verticalAlignment = Alignment.CenterVertically)` of `[LeftZone(width = leftWidth), Spacer(width = hingeWidth), RightZone(weight(1f))]` using the symmetrically padded `verticalHingeDp` (`>= 12 dp` spacer). Destinations partition 3+2 in LTR (`[0,1,2] | spacer | [3,4]`) and 2+3 reversed in RTL (`[4,3] | spacer | [2,1,0]`), each zone laid out via existing `NavigationRows.arrange(...)` (which wraps nav items into balanced rows under narrow widths or large font scales) synced to `max(leftHeight, rightHeight)`.
    *   On rigid medium tablets and `>= 840 dp` non-foldables, `ShellRail` keeps its existing `widthIn(min = 80.dp, max = widest.dp)` expansion so `en-XA` and `2.0x` localized labels never clip.
*   **`canCollapsePanel` & saved panel state:** True only when `posture == FlatUnfolded && viewport != null`; `StudioShell` resets `panelCollapsed = false` whenever `posture != FlatUnfolded`. When collapsed, `panelWidthDp = 0` and `sidePanelSlot` is uncomposed (zero `0 dp` clickable nodes) while wrapped in a `SaveableStateHolder` (with `PrepareScreen`'s `hidden` warning set in `rememberSaveable`), preserving scroll and dismissed warnings across collapse/expand.

#### Invariant GPU & State Composition Tree

Rather than writing a bespoke 4-mode custom `MeasurePolicy`, `StudioShell` hoists both the three viewport slots and `sidePanelSlot` via `movableContentOf` (matching existing `MainActivity` slot hoisting) inside a single invariant `WorkWithPrinterDrawer` host and arranges them with standard Compose `Row`, `Column`, and `Box` layouts:

```text
StudioShell (single root — no branching above WorkWithPrinterDrawer)
├── Top: StudioHeaderBar (48 dp unified chrome slots)
├── Middle: Row (invariant composition parent)
│   ├── if (layout.navigation == Rail) ShellRail(...)
│   └── WorkWithPrinterDrawer (single invariant call site)
│       ├── Standard Row / Column / Box posture container hosting hoisted movableContentOf:
│       │   ├── sidePanelSlot     (SaveableStateHolder -> Prepare / Preview ControlsOnly / Device / Project)
│       │   ├── HingeSpacer       (when separating)
│       │   ├── workspaceViewport (hoisted WorkspaceScreen FilamentScene)
│       │   ├── previewViewport   (hoisted internal PreviewViewport FilamentScene)
│       │   └── cameraViewport    (hoisted CameraTab — single polling loop across Book <-> Tabletop)
│       └── OverlaySlot (in-window Printer Monitor overlay / VoiceActivePill — non-overlapping anchors)
└── Bottom: if (layout.navigation == Bar) ShellBar(...)
```

*   **Explicit `layout.viewport == null` dispatch rules:**
    1.  `area == Workspace`: mounts full-width `workspaceViewport(Modifier.fillMaxSize(), chromeMode = WorkspaceChromeMode.Standard2D)`; `sidePanelSlot` is uncomposed.
    2.  `area == Preview` (Folded or Rigid Medium Tablet): stacks `previewViewport` above `sidePanelSlot` (`PreviewScreen(ControlsOnly)`) at `50%/50%` (viewport clamped `>= 200 dp`), applying the IME occlusion overlay above when `isImeVisible`.
    3.  `area in {Prepare, Project, Device}`: mounts full-width `sidePanelSlot`; `workspaceViewport`/`cameraViewport` are detached while `SaveableStateHolder` preserves panel state.
*   **Companion viewport & `PreviewViewport` sharing:**
    *   `WorkspaceScreen` adds `WorkspaceChromeMode.CompanionViewport` (used when hosted beside `Prepare` or `Project`), which suppresses `ModelToolbar` and `ActiveWorkspaceToolCard` (like `SpatialViewport`) while retaining `R.string.workspace_empty` as an `Alignment.TopStart` (`16.dp` start padding) viewport banner so `android-adaptive-smoke.py:250,265` passes in both `Workspace` and split `Prepare`/`Project`.
    *   `PreviewScreen`'s `PreviewRenderer`/`SurfaceView` viewport body is factored into an internal `PreviewViewport(model, modifier, renderActive, overlay)` composable hoisted by `StudioShell` and called by `PreviewScreen(PreviewDisplayMode.ViewportOnly)` in `SpatialCockpit` (where `PreviewDisplayMode` splits 3D `ViewportOnly` from `ControlsOnly` panels, and `overlay` preserves XR's existing quick-action pill unchanged). This ensures `PreviewScreen`'s `ActivityResultLauncher`s (export/save file pickers) and `PrepareCommands.Facts` instantiate only once.
    *   `PreviewScreen` adds `showLayerSliders: Boolean = (displayMode != PreviewDisplayMode.ControlsOnly)`: `SpatialToolRail` (inside `SpatialLeftDock`, the XR left panel that delegates scrubbing to the bottom `SpatialPreviewScrubber` orbiter) keeps default `false`, while `StudioShell` passes `showLayerSliders = true`.
*   **Pane-local measurement:** Every panel and viewport reads its own `BoxWithConstraints` `maxWidth`/`maxHeight`, fixing `WorkspaceScreen`'s window-width bug and `PaintPanel`'s `screenHeightDp * 0.32f` tabletop overflow.

#### Dedicated Non-Overlapping Chrome Slots (`StudioHeaderBar`)

Replaces `WorkWithPrinterDrawer`'s floating `TopEnd` button, `Scaffold.floatingActionButton`, and `WorkspaceScreen`'s overloaded top row with one reserved `48 dp` `StudioHeaderBar`:

*   **Start slot:** Project/plate title (`TextOverflow.Ellipsis`), plus dirty indicator dot and 1-tap panel collapse/expand icon (`ic_symbol_chevron_left` / `ic_symbol_chevron_right`) when `layout.canCollapsePanel`.
*   **End slots (three width tiers preventing crowding):**
    *   **Width `< 560 dp` (`<= 4` `48 dp` slots, `<= 192 dp`, preserving `>= 180 dp` for title):**
        1.  `CommandPalette` search icon (`contentDescription = R.string.palette_open`).
        2.  `VoiceHeaderTrigger` (backed by `VoiceAssistantViewModel`) **when `isModelAvailable`** (tap toggles offline voice; long-press opens `AiAssistantDialog`), OR `Save` when `!isModelAvailable` (keeping `AI Assistant` in overflow and `CommandPalette`).
        3.  Existing `ThemeSwitch()` from `ThemeChoice.kt` (reused without double-wrapping `IconToggleButton` semantics) on `Workspace`, OR `Printer Monitor` trigger (`ic_symbol_videocam` + live status dot) on `Prepare`/`Preview` (hidden on `Device` and `Project`, matching `MainActivity`'s `printer_show_status` gate which permits the monitor trigger only on `Workspace`/`Prepare`/`Preview`).
        4.  Utility overflow menu (`ic_symbol_settings`) containing `Save` (when not inline), `Undo`, `Redo`, `AI Assistant`, `MCP Settings`, `XR Space` (when supported), `Printer Monitor` (on `Workspace`), and a `ThemeSwitch` `DropdownMenuItem` invoking `LocalThemeSwitch.current` (the existing theme-toggle `CompositionLocal` in `ThemeChoice.kt`, on non-`Workspace` areas).
    *   **Width `560–759 dp`:** Shows `Save`, `CommandPalette` (icon only, no `⌘K` pill), `VoiceHeaderTrigger` (always visible; opens `AiAssistantDialog` when `!isModelAvailable`), `Printer Monitor` (when permitted), `ThemeSwitch()`, and overflow (`Undo`, `Redo`, `AI Assistant` when `isModelAvailable`, `MCP Settings`, `XR Space`).
    *   **Width `>= 760 dp`:** Promotes `Undo` and `Redo` inline ahead of overflow (leaving `AI Assistant` when `isModelAvailable`, `MCP Settings`, and `XR Space` in overflow); appends the `JetBrains Mono` `⌘K` badge to `CommandPalette` only when `LocalConfiguration.current.keyboard != Configuration.KEYBOARD_NOKEYS && fontScale < 1.5f`.
*   **Voice/AI styling & `OverlaySlot` concurrency:** `VoiceHeaderTrigger` and `VoiceActivePill` use WCAG-compliant `primary`/`onPrimary` and `errorContainer`/`onErrorContainer` roles, gate pulse animation on `isListening && !LocalReduceMotion.current` (the existing reduced-motion `CompositionLocal` in `MotionPreference.kt`), and route all strings through `res/values/strings.xml` + `contracts/android-strings.json`. Inside `OverlaySlot`, `VoiceActivePill` anchors at `TopCenter` and the in-window Printer Monitor overlay (translucent scrim + bottom-anchored `OutlinedCard` on `< 600 dp`, or trailing `TopEnd` docked `OutlinedCard` on `>= 600 dp`—avoiding Android `ModalBottomSheet` dialog windows so `UiInspector.dumpTree(window.decorView)`, MCP `clickElement`, and `PixelCopy.request(window, ...)` stay intact) anchors away from it (auto-closing `< 600 dp` Printer Monitor if `VoiceActivePill` opens).

#### Galaxy XR Full Space Root Guard

`MainActivity` provides `OrcaTheme(dark = inFullSpace || dark)` and `LocalMinimumInteractiveComponentSize provides (if (inFullSpace) XrSpatialTokens.MinTouchTarget else 48.dp)` at the root above `SpatialCockpit` and all sibling modal dialogs (`CommandPalette`, `SendDialog`, `DeviceConfirmationDialogs`, `AiAssistantDialog`, `McpSettingsDialog`, `PresetLibraryDialog`, `Calibration*Dialog`, `SmartPaintDialog`), while retaining the same providers inside `SpatialCockpit`'s `Orbiter` and `Subspace`/`SpatialPanel` roots.

### 5. Screen-by-Screen Refactors & Three-Tier Action Policy

`AppActions`, `PrepareCommands`, and Rust core remain the sole availability authority under a three-tier surface policy:

1.  **Lifecycle-swapped CTA slots:** `Slice` swaps in place to progress bar + destructive `Cancel Slice` (disabled for a `250 ms` tap-settle guard when `job` begins) while `job != null`; `Slice All Plates` appears beside `Slice` when `plates > 1` or inside a split menu; `Device` print `Pause`/`Resume`/`Cancel` show only during active/paused prints while `Emergency Stop` and `Firmware Restart` stay permanently reachable in a dedicated safety row.
2.  **Prerequisite-blocked primary actions:** `Slice` (on empty plate) and `Send to Printer` (when disconnected) surface touch-accessible inline refusal text and 1-tap unblockers (`Import Model…`, `Connect Printer`) rather than hover-only `ActionTooltip`s on disabled buttons.
3.  **Selection-gated tools & exhaustive discovery:** `ModelToolbar` keeps its selection-gated `Delete` disabled state and hover tooltip (`android-palette-smoke.py`); `CommandPalette` remains the exhaustive catalog displaying every action's `ProjectActionState.reason`.

Per-screen refactors:

*   **Workspace (`WorkspaceScreen.kt`, `WorkspaceToolbar.kt`, `DrawnPartTools.kt`, `BrimEarTool.kt`, `ModelToolOverlays.kt`):**
    *   Move title, `StripActions`, and `ThemeSwitch` into `StudioHeaderBar`; keep `R.string.workspace_empty` as an `Alignment.TopStart` (`16.dp` start padding) viewport banner in `Standard2D` and `CompanionViewport` modes.
    *   Pass `verticalHingeDp`/`horizontalHingeDp` into `WorkspaceScreen`: in Book split, constrain `ModelToolbar`, `SimplifyCard`, `CalibrationSessionBanner`, and `ActiveWorkspaceToolCard` to the wider unobstructed half (start half when symmetric); in Tabletop split, place banners/toolbar above `horizontalHingeDp.first` and `ActiveWorkspaceToolCard` below `horizontalHingeDp.last`.
    *   Cap `ActiveWorkspaceToolCard`/`PaintPanel` height to `0.38f * paneHeightDp` and migrate all 9 tool cards (`PaintPanel`, `LayFlat`, `MeasureCard`, `BrimEarsCard`, `EmbossCard`, `SvgPartCard`, `VariableLayerHeightCard`, `CutToolCard`, `SimplifyCard`) onto `OutlinedCard` (`bgCard`), `FlowRow` headers, and `StudioNumericField`.
*   **Prepare (`PrepareScreen.kt`, `ProcessSettingsCard.kt`, `ProfilePickers.kt`, `WaveOverhangsCard.kt`):**
    *   Compact sticky `Slice` bar; single `Profiles` `StudioCollapsibleCard` using `StudioSelectRow` (`~424 dp` -> `~260 dp`, `~39%` reduction on 4-head Snapmaker U1).
    *   `ProcessSettingsCard` rewritten on `StudioCollapsibleCard`, `FlowRow` headers, `StudioSelectRow`, full-row switches with `.heightIn(min = LocalMinimumInteractiveComponentSize.current)` (removing fixed `100.dp` labels), and 2-up `StudioNumericField` (`Sparse infill` + `Wall loops`).
    *   `PrintabilityCard` using `StudioCollapsibleCard` + `FlowRow` (`Check`, `Orient`, `Heat-Map` toggle with `Modifier.weight(1f)`) + `StudioBadge` for `"Optimal"` and localized `%1$s`/`%2$s`/`%3$s` ICU format placeholders.
    *   `WaveOverhangsCard` defaulting `expanded = state.enabled`; External Slicer (remote LAN slicing server configuration) collapsed into a `Slicing Route` disclosure card displaying `PrepareWords.status(connection)` (the concise external-slicer on/off status text asserted by `android-local-slice-smoke.py` and `android-outputs-smoke.py:193`) in its collapsed header while keeping `PrepareWords.route(connection, state.local)` (the active local-vs-external routing line asserted by `android-local-slice-smoke.py`) visible outside or in the collapsed summary, plus semantic `testTag`/`contentDescription` locators.
    *   Ordered section-key index lookup for `"virtual-filaments"` using `inspectorPanelItemCount(inspector)` (matching `LazyListScope.inspectorPanel`, the shared scoped-settings extension in `InspectorViews.kt`); Tabletop 2-column control deck pairing independent cards inside `LazyColumn` rows above full-width `inspectorPanel`.
*   **Preview (`PreviewScreen.kt`):**
    *   Hoist `PreviewViewport` in `StudioShell` and pass `showLayerSliders = true` to `PreviewScreen(ControlsOnly)`.
    *   In dual-pane mode, trim the floating viewport pill to a corner `JetBrains Mono` layer/Z chip and place `Send to %1$s` / `Re-slice` / `Connect Printer` + `Download` / `Back to Prepare` in `ControlsOnly` via `FlowRow` (`Modifier.weight(1f)`) and `StudioMetricStrip`; use `FlowRow` for `LayerEventsSection`; pair summary and slider cards in Tabletop 2-column rows.
*   **Device (`DeviceScreen.kt`, `DeviceTabs.kt`, `WorkspacePrinterDrawer.kt`, `PrinterMonitorBody.kt`):**
    *   Accept `cameraPaneActive: Boolean`; omit `DeviceTab.Camera` when true (coercing active `Camera` tab to `DeviceTab.Status` and indexing `visibleTabs.indexOf(effectiveTab)`); switch to M3 `PrimaryScrollableTabRow` with `.heightIn(min = LocalMinimumInteractiveComponentSize.current)` on each `Tab`.
    *   Collapse `CredentialFields` behind `Connection & API Key` when `state.apiKey.isNotEmpty() || state.connected`; separate active job buttons from the permanent safety row; localize `"Filter files"`.
    *   Align `WorkspacePrinterDrawer` with `OutlinedCard` (`12 dp`) + `ic_symbol_close`; convert `Connection(...)` in `DeviceScreen.kt` (shared by `DeviceScreen`, `PrinterMonitorBody`, and Galaxy XR's `SpatialPrinterMonitor`) telemetry readouts to `StudioMetricStrip` and `StudioBadge`.
*   **Project (`ProjectScreen.kt`, `InspectorViews.kt`):**
    *   Replace the 14-button `FlowRow` with a 3-action primary row (`R.string.project_import` `"Import Model…"`, `Save`, `Open`) + overflow menu (`New Project`, `Save As`, `Share`, `Export`, `Auxiliaries`).
    *   Keep `"Undo <step>"` / `"Redo <step>"` in a compact history row above the object tree and keep `Edit / Add / View / Help` segments opening their existing `DropdownMenu`s via `SingleChoiceSegmentedButtonRow` (preserving Back-dismissal and menu smokes).
    *   Collapse Dropbox (cloud project sync) transfer controls unless an active transfer receipt exists; replace `InspectorTool`'s 3 `X/Y/Z` `OutlinedTextField`s in `ProjectScreen.kt` with 3-up `StudioNumericField`s (leaving `TypedField`'s live-draft + `Apply` flow in `InspectorViews.kt` intact); replace the 3 inline row `TextButton`s in `AuxiliariesCard` (the 3MF `Auxiliaries/` attachment manager) with a trailing menu.

### 6. Observability, Telemetry & Automation Contracts

*   **Lifecycle-surviving Filament metrics:**
    *   `FilamentScene` (`:renderer-filament`, which cannot import `:app`'s `DiagnosticsLog`) accepts `engineEpoch: Long = 1L` and `onLifecycle: ((String) -> Unit)? = null`, tracks `swapChainRecreations: Long` (starting at `0`, incremented on `onNativeWindowChanged` whenever a prior `SwapChain` existed or detached on the same engine), and publishes an `@Volatile` immutable `Metrics(engineEpoch, swapChainRecreations, frames)` snapshot via `latestMetrics(): Metrics` (separate from `metrics()`'s `requireUi()`).
    *   A lifecycle-surviving `RendererTelemetryHost` owned at `MainActivity`/ViewModel scope (outside `movableContentOf`) holds per-viewport `engineCreations: AtomicLong` counters and `@Volatile latestMetrics` references for `workspace` and `preview`, incrementing `engineCreations` on every `FilamentScene` construction so any accidental subtree recreation sets `engineEpoch >= 2` and fails continuity assertions.
*   **Thread-safe MCP `get_ui_state` & sanitized logging:**
    *   Log `FoldingFeature` / `ShellLayout` transitions and sanitized voice/LLM errors (stripped to error class/code—never raw exception messages that could echo spoken prompts) exclusively via `DiagnosticsLog.record(...)` (never unredacted `DiagnosticsLog.recordError(...)`).
    *   Define Wave 1 `@Volatile` immutable snapshot types (`McpShellLayoutSnapshot(windowWDp, windowHDp, nav, panelWDp, viewport, hingeDp)`, `McpVoiceStatus(available, listening, executing, hasError)`, `McpGatedAction(id, enabled, reason)`) with default-returning properties on `McpContext`, register `"printer_drawer"` in `McpContext.activeDialog`/`dismissActiveDialog()`, and evaluate active-area `gated_actions` (`Workspace`: `delete_selection`, `undo`, `redo`; `Prepare`: `slice_active_plate`, `slice_all_plates`, `cancel_slice`; `Preview`: `send_to_printer`, `export_gcode`; `Device`: `printer_connect`, `printer_pause`, `printer_cancel`; `Project`: `project_save`, `project_import`) on the main thread via `runOnMain` + `CompletableFuture`:

    ```json
    {
      "folding_posture": "book_horizontal_split",
      "shell_layout": { "window_w_dp": 790, "window_h_dp": 700, "nav": "bar", "panel_w_dp": 390, "viewport": "workspace", "hinge_dp": 12 },
      "printer_drawer_open": false,
      "voice_status": { "available": true, "listening": false, "executing": false, "has_error": false },
      "renderer_metrics": {
        "workspace": { "engine_epoch": 1, "swap_chain_recreations": 0, "frames": 120 },
        "preview": { "engine_epoch": 1, "swap_chain_recreations": 0, "frames": 0 }
      },
      "gated_actions": [
        { "id": "slice_active_plate", "enabled": true, "reason": "" }
      ]
    }
    ```

*   **Debug/test semantics inspector & persistence:** Emit `SemanticsProperties.TestTag` and `SemanticsProperties.StateDescription` in `UiInspector.kt` (debug/test inspection only). Keep `SharedPreferences("orcaxr.theme")` (`"light"`/`"dark"`/`null`), `onSaveInstanceState` keys (`"area"`, `"printer_drawer_open"`), `BackHandler` precedence (`printerDrawerOpen` -> dirty-project leave guard), and `PrintSendService` (the background print-upload/status service) and widget intent extras intact.

---

## Alternatives Considered

### Alternative A: Minimal Polish Pass Within Existing Graphite Tokens

*   **Pros:** Zero changes to `web/src/ui/tokens.ts`, `android-tokens.mjs`, `OrcaThemeTest.kt`, or `android-accessibility-smoke.py` RGB checks.
*   **Cons:** Keeps flat neutral charcoal surfaces (`#191C1E` / `#24282B`) with non-monotonic container mapping (`bgCard` darker than `bgElevated`), leaves `XrSpatialTokens.kt` unaudited, and misses `DESIGN.md`'s dark-navy visual hierarchy.
*   **Reason for Rejection:** Trading away monotonic elevation and unified WCAG enforcement does not resolve the flat visual hierarchy defect.

### Alternative B: Apply Raw `DESIGN.md` Translucent `rgba()` Surfaces and Frosted Glass Directly

*   **Pros:** Reuses `DESIGN.md` literals verbatim with translucent panels over the 3D scene.
*   **Cons:** Compose `Modifier.blur()` cannot backdrop-blur Filament's Hardware Composer `SurfaceView`; `DESIGN.md` defines no light theme; raw `text-dim` (`~3.5:1`) and `line-strong` (`~1.5:1`) fail WCAG 2.2 AA.
*   **Reason for Rejection:** Technical impossibility of `SurfaceView` backdrop blur in Compose plus missing light mode and WCAG contrast failures.

### Alternative C: Add a Hand-Coded Android-Only Studio Theme Outside `android-tokens.mjs`

*   **Pros:** Avoids modifying `web/src/ui/tokens.ts` and `tools/cross-platform/android-tokens.mjs`.
*   **Cons:** Creates a third manually maintained palette alongside `OrcaTokens` and `XrSpatialTokens`, bypasses CI WCAG 2.2 AA auditing, and desyncs `values{,-night}/orca_colors.xml`.
*   **Reason for Rejection:** Introduces ongoing multi-theme drift without automated contrast checks.

### Alternative D: Leave `XrSpatialTokens.kt` Colors Untouched and Defer XR Consolidation

*   **Pros:** Zero visual diff to already hardware-qualified Samsung Galaxy XR (`SM-I610`) passthrough panels and avoids alpha-over-backdrop compositing in `android-tokens.mjs`.
*   **Cons:** Leaves `XrSpatialTokens.kt` as an unaudited hand-copied color fork carrying WCAG-failing `#5C6A82` dim text and 20% translucent strokes outside `OrcaThemeTest.kt`.
*   **Reason for Rejection:** Consolidating `XrSpatialTokens.kt` eliminates the last hand-coded token fork and brings every Android surface under one contrast-audited generator.

### Alternative E: Bundle All Three `DESIGN.md` Static Font Families (`Space Grotesk`, `Instrument Sans`, `JetBrains Mono`)

*   **Pros:** Matches the exact tri-font scale written in `DESIGN.md` for English Latin copy.
*   **Cons:** Neither `Space Grotesk` nor `Instrument Sans` covers Cyrillic (`ru`, `uk`) or CJK (`ja`, `ko`, `zh-Hans`, `zh-Hant`) across OrcaXR's 20 shipped locales, causing mid-string fallback baseline shifts while adding `1–2.5 MB` of unshrinkable assets to the APK.
*   **Reason for Rejection:** Multi-script fallback mismatches and multi-megabyte APK weight outweigh replacing system sans; a `<= 300 KB` `JetBrains Mono` subset captures tabular numeric precision without script regression.

### Alternative F: Download Fonts at Runtime via `ui-text-google-fonts` (Play Services)

*   **Pros:** Keeps APK size near zero.
*   **Cons:** Violates OrcaXR's offline-first LAN operation, fails on AOSP builds/emulators/XR headsets lacking Play Services, and adds transitive Maven dependencies against `--dependency-verification strict`.
*   **Reason for Rejection:** Breaks offline guarantees and strict Gradle dependency verification.

### Alternative G: Keep Side `ShellRail` (`64–80 dp`), Integrated Top Switcher, or Posture-Split Switcher in Book/Tabletop

*   **Pros:** A `64 dp` rail keeps `Navigation.Rail` continuity; a top switcher frees bottom vertical height in Tabletop; a posture-split switcher tailors each fold orientation.
*   **Cons:** A left rail in Book split caps the `390 dp` start half to `310–326 dp` and risks hinge overflow at `2.0x` fonts; a top switcher leaves thumb reach and crowds the header at `2.0x` / `en-XA`; a posture-split switcher shifts navigation edges between Book and Tabletop.
*   **Reason for Rejection:** Bottom `ShellBar` reclaims the full `80 dp` rail in Book mode, keeps one consistent thumb zone, and reuses `NavigationRows` reflow across all foldable postures.

### Alternative H: Hide All Disabled Controls Unconditionally Across Every Screen

*   **Pros:** Removes disabled buttons from narrow panels with minimal code.
*   **Cons:** Drops capability-gate explainability backed by Rust `ProjectActionState.reason` and breaks `android-palette-smoke.py` (`ModelToolbar` `Delete` disabled+tooltip assertion) and `android-accessibility-smoke.py` (`Slice` presence on empty project).
*   **Reason for Rejection:** Sacrifices action-gate explainability and breaks existing capability verification smokes.

### Alternative I: Build Bespoke Controls from Raw `Box.clickable` and Unsemantic `BasicTextField`

*   **Pros:** Gives unrestricted pixel control over button and input geometry.
*   **Cons:** Drops Material 3 / Compose semantic parity (`EditText`, `SetText`, `Role`, `StateDescription`, `clickable` flags) and breaks TalkBack, `FocusVisibleTheme` Tab traversal, `smoke_ui.py` locators, and MCP `UiInspector`.
*   **Reason for Rejection:** Compromises accessibility, keyboard navigation, and automated smoke/MCP contracts.

---

## Risks & Mitigations

| Risk / Failure Mode | Impact | Mitigation |
| :--- | :--- | :--- |
| **Physical dual-display handoff triggers OS `SurfaceView` recreation** | Folding a physical Pixel Fold between outer cover screen and inner OLED migrates the window across displays; SurfaceFlinger fires `surfaceDestroyed`/`surfaceCreated` even though `AndroidManifest.xml` already declares `android:configChanges="orientation\|screenSize\|screenLayout\|smallestScreenSize\|uiMode\|density"` (preventing Activity recreation). | Track lifecycle-surviving `engineEpoch` in `RendererTelemetryHost` separately from `swapChainRecreations`; enforce `swapChainRecreations == 0` strictly on same-display transitions (`FlatUnfolded ↔ Book ↔ Tabletop ↔ Overlay`) and verify `engineEpoch == 1` + preserved `OrbitCamera` on physical hardware. |
| **Unblurred `StudioNumericField` races with `Slice`/`Save`/`Export`** | Operator edits `Sparse infill` and taps `Slice` before blurring, causing `setPrintSetting` to lag behind `PrepareModel.slice()` or `FollowSlicing` preflight. | Capture `FocusManager` via `SideEffect`, call `clearFocus(force = true)` before `Slice`/`Slice All`/`Save`/`Export`, chain via `ProjectModel.afterPendingWork` (aborting on mutation failure), and refresh `PrepareModel` against the post-edit `ProjectView` revision before slicing. |
| **Tabletop split + soft keyboard (IME) starvation, touch-through, or `SwapChain` teardown** | Fixed upper viewport + IME leave `< 40 dp` for lower controls (failing `above_keyboard()`); resizing `SurfaceView` to `0.dp` triggers `surfaceDestroyed`; an unshrunk `SurfaceView` overflows `imePadding()` and absorbs touches. | Pause `WorkspaceScreen`, `PreviewViewport`, and `CameraTab` (`renderActive = false`); clamp occluded `SurfaceView` to `min(topPaneHeightDp, availableHeight).coerceAtLeast(1)`; hide its semantics (`clearAndSetSemantics {}` + `IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS`); expand opaque `SidePanelSlot` (`zIndex(1f)`) with `.pointerInput(Unit) {}`. |
| **Galaxy XR light-mode bleed and pre-hardware visual drift** | System light mode would draw `#FFFFFF` cards inside XR panels or sibling `MainActivity` dialogs; upgrading `xrSpatial` `textDim` and `lineStrong` alters qualified `SM-I610` visuals. | Apply `OrcaTheme(dark = inFullSpace \|\| dark)` and `58.dp` `LocalMinimumInteractiveComponentSize` at `MainActivity` root (covering `SpatialCockpit` and all sibling dialogs) plus local `Subspace`/`Orbiter` providers; verify via debug `XrSharedScreenHarnessActivity` + `xr/SpatialUiLayoutTest.kt`; track physical `SM-I610` re-qualification as an open hardware gate. |
| **Bundled `JetBrains Mono` glyph gaps or R8 resource shrinking** | Missing Latin-Ext/currency/punctuation/shortcut glyphs across 20 locales cause silent fallback; `isShrinkResources = true` could strip unreferenced font files in release APKs. | Subset pinned `JetBrains Mono v2.304` covering Latin-1, Latin Extended-A/B (`U+0100-024F`), Cyrillic, Punctuation, Currency, Arrows, and Technical ranges (`<= 300 KB`); reference `R.font.*` directly, run one-shot `ResourcesCompat.getFont` probe, and verify retention in `:app:assembleRelease` via `aapt2 dump resources`. |
| **Wave 0 shared-core allowlist omits a future Rust build script** | A newly added Python script under `tools/cross-platform/` affecting Rust/WASM builds might not be hashed if omitted from the allowlist. | Mirror the 4-script allowlist across `package-browser-core.mjs`, `artifacts.py`, and `android/core-bridge/build.gradle.kts` (hashing fails fast on missing entries) and document the maintenance rule in `docs/engineering/native-core.md`. |
| **Voice session `Activity` leak or speech privacy leak in telemetry** | Holding `LocalContext.current` in a `ViewModel` leaks `MainActivity`; raw voice/LLM exception messages or `partialText` could leak spoken prompts over LAN MCP. | Keep `VoiceAssistantViewModel(application)` as a 1-arg `AndroidViewModel` delegating to pure-Kotlin `VoiceAssistantController` torn down in `onCleared()`; expose only booleans/enums in MCP `voice_status` and log only sanitized error class/code via `DiagnosticsLog.record(...)`. |

---

## Non-Functional Requirements

*   **Performance & Latency:**
    *   Same-display posture, IME, and Printer Monitor overlay transitions maintain `engineEpoch == 1` and `swapChainRecreations == 0` for mounted `Workspace` and `Preview` Filament viewports.
    *   `StudioNumericField` commits on IME `Done`, blur, `Enter`, or `SetText`, eliminating per-keystroke Rust session mutations.
    *   `VoiceHeaderTrigger` stops infinite pulse animations whenever `!isListening || LocalReduceMotion.current`.
*   **APK Footprint & Offline Build Integrity:**
    *   Vendored `res/font/jetbrains_mono_*.ttf` stays `<= 300 KB` combined, adds zero new Maven dependencies (`--dependency-verification strict`), and survives R8 `isShrinkResources = true`.
    *   All Material Symbol icons generate offline from `web/public/icons/material/*.svg` via `android-tokens.mjs`.
*   **Accessibility, Localization & XR Ergonomics:**
    *   Every color pair in `studioDark`, `studioLight`, and alpha-composited `xrSpatialTheme` clears WCAG 2.2 AA (`>= 4.5:1` text, `>= 3.0:1` UI boundaries) in `tokens.test.ts` and `OrcaThemeTest.kt`.
    *   Interactive targets enforce `>= 48 dp` in 2D/foldables and `>= 58 dp` in Galaxy XR Full Space (`LocalMinimumInteractiveComponentSize` + explicit `.heightIn(min = ...)` on non-M3 interactive rows/tabs/menus), pass `FocusVisibleTheme` (`> 300` changed focus pixels on Tab), pass zero-overlap/zero-clipping checks down to `245 dp` at `font_scale = 2.0`, `en-XA`, and `ar-XB` RTL in instrumented tests, and pass the 20-locale smoke checks.
    *   Every new or extracted UI string is authored in `res/values/strings.xml`, registered in `contracts/android-strings.json`, and generated into `res/values-*/strings.xml`.
*   **Security, Privacy & Telemetry Hygiene:**
    *   All diagnostics pass through `DiagnosticsLog.record(...)` with voice/LLM failures stripped to error class/code; MCP `get_ui_state` reads `@Volatile` immutable snapshots and exposes zero credentials, tokens, or speech transcripts.
*   **Phased Rollout, Backward Compatibility & Rollback:**
    *   Execute in five independently buildable, testable, and revertible waves (`Wave 0` through `Wave 4`) with corresponding unit tests, strings, and smoke updates shipped in each wave.
    *   Keep `SharedPreferences("orcaxr.theme")`, `onSaveInstanceState` keys (`"area"`, `"printer_drawer_open"`), `BackHandler` precedence, and `PrintSendService`/widget intent extras intact.
    *   Keep physical Pixel Fold qualification and physical Samsung Galaxy XR (`SM-I610`) visual re-qualification unchecked until verified on real hardware.

---

## Detailed Implementation Plan

All changes execute across five independently buildable waves (`Wave 0` through `Wave 4`). Each entry uses a short logical title followed by repository-relative file paths with normalized per-file actions (`Create`, `Modify`, or `Regenerate`), concise file-level deltas referencing Technical Plan §§1–6, and rationale.

### Target Files to Create/Modify

#### Wave 0 — Provenance Decoupling & Pre-Existing Prepare Index Fix

##### 1. Shared-Core Provenance & Gradle Rust-Build Allowlist

*   **Files:**
    *   `tools/cross-platform/package-browser-core.mjs` (Modify)
    *   `tools/cross-platform/artifacts.py` (Modify)
    *   `android/core-bridge/build.gradle.kts` (Modify)
*   **Type / Scope:** Cross-platform WASM/native provenance scripts and Gradle `buildRust` task inputs.
*   **Proposed Changes:** Narrow `tools/cross-platform/*.py` inputs to the 4 Rust/WASM build/verify scripts (`artifacts.py`, `build-android.py`, `build-wasm.py`, `verify-artifacts.py`) and exclude `contracts/android-strings.json` from `contracts/*.json` per Technical Plan §1.
*   **Rationale:** Decouples Android copy and emulator smokes from browser WASM manifests and NDK Rust rebuilds without maintaining a denylist as new Android scripts are added.

##### 2. One-Time WASM & Android Native Manifest Regeneration

*   **Files:**
    *   `core/browser/{,printer/,project/}core-wasm-manifest.json` (Regenerate)
    *   `core/browser/{,printer/,project/}{asset.ts,orcaxr_core.js,orcaxr_core.d.ts,orcaxr_core_bg.wasm.d.ts,package.json}` (Regenerate)
    *   `web/public/{core,core-printer,core-project}/**` (Regenerate)
    *   `android/core-bridge/build/generated/core-native-manifest.json` (Regenerate)
*   **Type / Scope:** Generated WASM/JNI provenance manifests, browser glue, and content-addressed WASM sets.
*   **Proposed Changes:** Run `build-wasm.py` (default, `--project`, `--printer`), `package-browser-core.mjs --write` (default, `--project`, `--printer`), and `build-android.py` once so new `<setId>` directories replace stale sets and `core:verify` + `verify-artifacts.py` pass.
*   **Rationale:** Completes the one-time provenance migration so Waves 1–4 never touch browser WASM artifacts.

##### 3. Prepare Library Key-Based Scroll Fix

*   **Files:**
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/project/InspectorViews.kt` (Modify — Wave 0 item-count helper; UI cutover in Wave 3)
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/prepare/PrepareScreen.kt` (Modify — Wave 0 scroll fix; UI cutover in Wave 3)
*   **Type / Scope:** Android Compose `PrepareScreen` and shared `InspectorViews` helper.
*   **Proposed Changes:** Add `fun inspectorPanelItemCount(inspector: InspectorModel): Int` matching `settingsItems` and `rangesItems` in `InspectorViews.kt`; replace stale `LIBRARY_ITEM = 3` in `PrepareScreen.kt` with an ordered section-key lookup for `"virtual-filaments"`, logging via `DiagnosticsLog.record(...)` if absent.
*   **Rationale:** Fixes the existing `"Open library"` navigation defect before Wave 3 card restructuring.

#### Wave 1 — Token Pipeline, XR Consolidation, Static Mono Font, Slicer Primitives, Telemetry & Unit Tests

##### 4. Cross-Platform Studio & XR Token Definitions

*   **Files:**
    *   `web/src/ui/tokens.ts` (Modify)
    *   `web/src/ui/__tests__/tokens.test.ts` (Modify)
*   **Type / Scope:** Cross-platform TypeScript token authority and `node --import tsx` unit tests.
*   **Proposed Changes:** Leave `domThemes` unchanged; add `AndroidStudioTheme` `studioThemes`, `studioRadius`, 10-role `studioType` (8 semantic roles covering Material 3's 15 typography slots plus `tab` and `code`), 14-field `xrSpatialTheme`, `compositeOver(...)`, and `xrSpatialContrastPairs` per Technical Plan §2; add WCAG 2.2 AA assertions in `tokens.test.ts`.
*   **Rationale:** Enforces WCAG 2.2 AA across Web DOM, Android studio dark/light, and Android XR from one token file.

##### 5. Android Token & Material Symbol Generator

*   **Files:**
    *   `tools/cross-platform/android-tokens.mjs` (Modify)
*   **Type / Scope:** Cross-platform token & Material Symbol generator (Node.js + `tsx`).
*   **Proposed Changes:** Emit `OrcaTokens.light`, `OrcaTokens.dark`, `OrcaTokens.type`, and `OrcaTokens.RADIUS_XS/SM/MD/LG/XL` directly from `studioThemes`/`studioType`/`studioRadius` (retiring unused DOM tokens and `web/index.html` CSS scraping); add `argbAlpha()` strictly for `xrSpatialTheme` emitting `OrcaTokens.xrSpatial` (`OrcaXrSpatialPalette`) and `OrcaTokens.xrContrastPairs` (`OrcaXrContrastPair`); merge `ANDROID_UI_SYMBOLS = ["print", "close"]` into `symbols` without altering `ANDROID_EXTRA_GLYPHS` or `OrcaActionGlyphs.actions`.
*   **Rationale:** Eliminates dead DOM tokens and CSS scraping while generating all studio/XR tokens and the two missing nav/drawer SVGs.

##### 6. Generated Android Token, Color & Icon Outputs

*   **Files:**
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/theme/OrcaTokens.kt` (Regenerate)
    *   `android/app/src/main/res/values/orca_colors.xml` (Regenerate)
    *   `android/app/src/main/res/values-night/orca_colors.xml` (Regenerate)
    *   `android/app/src/main/res/drawable/ic_symbol_print.xml` (Create)
    *   `android/app/src/main/res/drawable/ic_symbol_close.xml` (Create)
*   **Type / Scope:** Generated Kotlin tokens, window background XMLs, and 2 Material Symbol drawables.
*   **Proposed Changes:** Regenerate via `node --import ./web/node_modules/tsx/dist/loader.mjs tools/cross-platform/android-tokens.mjs --write`.
*   **Rationale:** Synchronizes Android generated outputs with `web/src/ui/tokens.ts` and `web/public/icons/material/`.

##### 7. Vendored Static `JetBrains Mono` Font Subset

*   **Files:**
    *   `android/app/src/main/res/font/jetbrains_mono_medium.ttf` (Create)
    *   `android/app/src/main/res/font/jetbrains_mono_semibold.ttf` (Create)
    *   `android/app/LICENSE-JetBrains-Mono.txt` (Create — module root so AAPT2 does not reject `.txt` inside `res/font/`)
*   **Type / Scope:** Vendored static font assets (OFL 1.1, `JetBrains Mono v2.304`, `<= 300 KB` combined).
*   **Proposed Changes:** Check in reproducible `pyftsubset`-generated font files covering the Unicode ranges in Technical Plan §2 plus OFL license notice.
*   **Rationale:** Supplies offline tabular monospace readouts under `--dependency-verification strict` with zero Gradle dependency changes.

##### 8. Studio Theme Provider, JVM Contrast Tests & Accessibility RGB Sync

*   **Files:**
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/theme/OrcaTheme.kt` (Modify)
    *   `android/app/src/test/java/dev/orcaxr/nativeapp/theme/OrcaThemeTest.kt` (Modify)
    *   `tools/cross-platform/android-accessibility-smoke.py` (Modify — Wave 1 RGB sync; Wave 2/3 updates in Items 16 & 23)
*   **Type / Scope:** Compose Material 3 theme provider, JVM unit test, and accessibility smoke RGB sync.
*   **Proposed Changes:**
    *   Map strictly monotonic `surfaceContainerLowest..Highest`, `surfaceBright`/`surfaceDim`, `inversePrimary`, all 15 `Typography` slots, and all 5 `Shapes` slots from generated `OrcaTokens` per Technical Plan §2.
    *   Bind `OrcaTokens.type.code` and static `OrcaThemes.numericStyle`/`kickerStyle`/`compactLabelStyle` to `R.font.jetbrains_mono_*` with one-shot `AtomicBoolean` `ResourcesCompat.getFont` startup probe.
    *   Update `OrcaThemeTest.kt` for studio/XR WCAG 2.2 AA pairs, monotonicity, and `.ttf` header/`<= 300 KB` checks; update `android-accessibility-smoke.py` to parse `OrcaTokens.light`/`dark` RGB tuples from `OrcaTokens.kt`.
*   **Rationale:** Activates the studio palette and keeps JVM tests and accessibility RGB checks green within Wave 1.

##### 9. Galaxy XR Spatial Token Delegation & Dark/Touch Guard

*   **Files:**
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/xr/ui/XrSpatialTokens.kt` (Modify)
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/xr/ui/SpatialCockpit.kt` (Modify)
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/MainActivity.kt` (Modify — Wave 1 Full Space root theme/touch guard; Wave 2 shell wiring in Item 15)
*   **Type / Scope:** Android XR tokens, Full Space cockpit roots, and `MainActivity` root theme wrapper.
*   **Proposed Changes:** Delegate all 14 color fields in `XrSpatialTokens.kt` to `OrcaTokens.xrSpatial.*`; apply `OrcaTheme(dark = inFullSpace || dark)` and `LocalMinimumInteractiveComponentSize provides (if (inFullSpace) XrSpatialTokens.MinTouchTarget else 48.dp)` at `MainActivity` root (covering sibling modal dialogs) and inside `SpatialCockpit`'s `Orbiter` and `Subspace`/`SpatialPanel` roots.
*   **Rationale:** Retires the hand-coded XR palette fork and prevents light-mode card or dialog bleed in Galaxy XR Full Space Mode.

##### 10. Compact Slicer Primitives & Pure-Kotlin JVM Tests

*   **Files:**
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/ui/studio/StudioCollapsibleCard.kt` (Create)
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/ui/studio/StudioInputs.kt` (Create)
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/ui/studio/StudioLayout.kt` (Create)
    *   `android/app/src/test/java/dev/orcaxr/nativeapp/ui/studio/StudioPrimitivesTest.kt` (Create)
*   **Type / Scope:** Compact Compose slicer primitives and JUnit-only JVM tests.
*   **Proposed Changes:** Implement `StudioCollapsibleCard`, `StudioNumericField`, `StudioSelectRow`, `StudioMetricStrip`, `StudioBadge`, and `StudioNumericDraft` per Technical Plan §3 (explicit `.heightIn(min = LocalMinimumInteractiveComponentSize.current)`, `decorationBox` label, `.heightIn(min = 38.dp)`, `Enter`/`Escape`/`contentDescription` parity for `InspectorTool`). Unit-test `StudioNumericDraft` reconciliation, parsing, and blur-revert logic in `StudioPrimitivesTest.kt`.
*   **Rationale:** Adds missing slicer controls without duplicating Material 3 or `FlowRow`, verified under `:app`'s JUnit-only runner.

##### 11. Filament Telemetry, `RendererTelemetryHost` & Typed MCP Contracts

*   **Files:**
    *   `android/renderer-filament/src/main/java/dev/orcaxr/renderer/filament/FilamentScene.kt` (Modify)
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/mcp/RendererTelemetryHost.kt` (Create)
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/mcp/McpContext.kt` (Modify)
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/mcp/tools/UiTools.kt` (Modify)
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/mcp/UiInspector.kt` (Modify)
*   **Type / Scope:** Filament metrics, lifecycle-surviving epoch host, and embedded MCP/inspector diagnostics.
*   **Proposed Changes:** Add `engineEpoch`, `onLifecycle`, `swapChainRecreations`, and `@Volatile latestMetrics()` to `FilamentScene`; create `RendererTelemetryHost` holding per-viewport `engineCreations: AtomicLong` + `@Volatile latestMetrics`; add Wave 1 `@Volatile` default-returning snapshot properties (`McpShellLayoutSnapshot`, `McpVoiceStatus`, `McpGatedAction`) and `"printer_drawer"` dialog registration to `McpContext`, emit Technical Plan §6 JSON from `UiTools.get_ui_state` (`gated_actions` via `runOnMain`), and emit `TestTag`/`StateDescription` in `UiInspector.kt`.
*   **Rationale:** Supplies thread-safe, false-positive-proof GPU continuity telemetry that compiles without errors in Wave 1 before Wave 2 populates it.

#### Wave 2 — `StudioShell`, Four-Posture Engine, Invariant GPU Hoisting, Unified Voice/Header Chrome & Shell Smokes

##### 12. Voice Controller, 1-Arg `VoiceAssistantViewModel` & JVM Unit Tests

*   **Files:**
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/ai/VoiceAssistantController.kt` (Create)
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/ai/VoiceAssistantViewModel.kt` (Create)
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/ai/FloatingVoiceAssistant.kt` (Modify)
    *   `android/app/src/test/java/dev/orcaxr/nativeapp/ai/VoiceAssistantViewModelTest.kt` (Create)
*   **Type / Scope:** Pure-Kotlin voice controller, 1-arg `AndroidViewModel` wrapper, Compose controls, and JVM JUnit test.
*   **Proposed Changes:** Implement platform-free `VoiceAssistantController` (injected gateway/scope/log callbacks + exception class/code sanitization) unit-tested directly by `VoiceAssistantViewModelTest.kt`; wrap it in a 1-arg `VoiceAssistantViewModel(application: Application)` compatible with `by viewModels()` (calling `controller.close()` in `onCleared()` and binding `DiagnosticsLog::record`); refactor `FloatingVoiceAssistant.kt` into `VoiceHeaderTrigger` and `VoiceActivePill` per Technical Plan §4.
*   **Rationale:** Fixes contrast, idle animation, `Activity` leak, and bottom tool-card collision defects while keeping JVM tests runnable without Robolectric or JNI.

##### 13. Four-Posture `ShellLayout`, Crease-Safe `ShellBar` & Debug/Release `FoldPostureSource`

*   **Files:**
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/shell/ShellLayout.kt` (Modify)
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/shell/NavigationRows.kt` (Modify)
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/shell/ShellNavigation.kt` (Modify)
    *   `android/app/src/debug/java/dev/orcaxr/nativeapp/shell/FoldPostureSource.kt` (Create)
    *   `android/app/src/release/java/dev/orcaxr/nativeapp/shell/FoldPostureSource.kt` (Create)
    *   `android/app/src/test/java/dev/orcaxr/nativeapp/shell/ShellLayoutTest.kt` (Modify)
    *   `android/app/src/test/java/dev/orcaxr/nativeapp/shell/NavigationRowsTest.kt` (Modify)
*   **Type / Scope:** Posture layout calculator, navigation composables, debug/release posture source seam, and JVM unit tests.
*   **Proposed Changes:**
    *   Implement Technical Plan §4 `ShellLayout.of(...)` (symmetric OLED crease padding, `MIN_FOLD_PANEL_DP = 220`, `MIN_TABLETOP_PANE_DP = 180`, physical insets, `isRtl`, `fontScale`).
    *   Implement Book `ShellBar` as `LayoutDirection.Ltr` `Row(LeftZone, Spacer, RightZone)` reusing `NavigationRows.arrange(...)` (`[0,1,2]|[3,4]` LTR; `[4,3]|[2,1,0]` RTL), while keeping `ShellRail`'s `widthIn(min = 80.dp, max = ...)` expansion on non-foldables.
    *   Provide `FoldPostureSource` (`src/release` pass-through `WindowInfoTracker`; `src/debug` override flow for posture, `windowWidthDp`, `windowHeightDp`, insets, `imeVisible`, `fontScale`, `layoutDirection`, `localeTag`) without `BuildConfig.DEBUG`.
    *   Expand `ShellLayoutTest.kt` and `NavigationRowsTest.kt` for all postures, zero-width OLED creases, RTL Book width, and minimum-pane fallbacks.
*   **Rationale:** Fixes unfolded-flat single-pane fallback, symmetric hinge clearance, and tabletop/RTL inset math with immediate JVM test verification.

##### 14. `StudioHeaderBar`, `StudioShell`, Commit Barrier & Minimal Screen Hooks

*   **Files:**
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/shell/StudioHeaderBar.kt` (Create)
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/shell/StudioShell.kt` (Create)
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/project/ProjectModel.kt` (Modify — `afterPendingWork`)
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/prepare/PrepareModel.kt` (Modify — post-edit revision refresh before slicing)
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/workspace/WorkspaceScreen.kt` (Modify — Wave 2 shell hook; full cutover in Wave 3)
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/preview/PreviewScreen.kt` (Modify — Wave 2 `PreviewViewport` & `showLayerSliders`; full cutover in Wave 3)
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/device/DeviceScreen.kt` (Modify — Wave 2 `cameraPaneActive` & `CameraTab` `renderActive`; full cutover in Wave 3)
*   **Type / Scope:** Unified header bar, extracted 2D/foldable shell, commit barrier, and minimal Wave 2 screen hooks.
*   **Proposed Changes:**
    *   Implement 3-tier `StudioHeaderBar` (reusing `ThemeSwitch()`) and `StudioShell` (hoisted `movableContentOf` `sidePanelSlot` + three viewport slots inside standard `Row`/`Column`/`Box` layouts, Tabletop/stacked-`Preview` IME overlay with pointer consumption + occluded semantics hiding + clamped non-zero `SurfaceView`, in-window `OverlaySlot`, debug root override wrapper) per Technical Plan §4.
    *   Add `ProjectModel.afterPendingWork` and `PrepareModel` post-edit revision refresh per Technical Plan §3.
    *   Wire `WorkspaceChromeMode.CompanionViewport`, `TopStart` `R.string.workspace_empty` banner, `PreviewViewport` + `showLayerSliders`, `DeviceScreen(cameraPaneActive)`, `CameraTab(renderActive)`, and `RendererTelemetryHost` hooks across the three screens.
*   **Rationale:** Keeps Wave 2 independently compilable and visually duplicate-free while landing GPU continuity, `Preview` layer sliders, and safe IME occlusion immediately.

##### 15. `MainActivity` Shell Delegation & Telemetry Wiring

*   **Files:**
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/MainActivity.kt` (Modify)
*   **Type / Scope:** Activity composition root.
*   **Proposed Changes:** Replace `android.R.drawable.ic_menu_*` in `AREAS` with `ic_symbol_*`; collect `FoldPostureSource` and physical insets; hoist `VoiceAssistantViewModel` via `by viewModels()` and wire `VoiceHeaderTrigger`/`VoiceActivePill` into `SpatialCockpit.overlayContent`; capture `FocusManager` via `SideEffect` and wire `clearFocus(force = true)` + `ProjectModel.afterPendingWork` into `runAction()`; delegate 2D/foldable body to `StudioShell`; populate `McpContext` `@Volatile` snapshots from `RendererTelemetryHost` and `StudioShell`.
*   **Rationale:** Reduces `MainActivity` to lifecycle/intent/ViewModel wiring while keeping XR voice parity and all persistence contracts intact.

##### 16. Wave 2 Strings & Shell-Dependent Emulator Smoke Updates

*   **Files:**
    *   `android/app/src/main/res/values/strings.xml` (Modify)
    *   `contracts/android-strings.json` (Modify)
    *   `android/app/src/main/res/values-*/strings.xml` (Regenerate)
    *   `android/app/src/main/res/xml/locales_config.xml` (Regenerate)
    *   `tools/cross-platform/android-adaptive-smoke.py` (Modify — Wave 2 `StudioHeaderBar` Tab-cycle & heading anchor; Wave 3 overflow update in Item 23)
    *   `tools/cross-platform/android-accessibility-smoke.py` (Modify — Wave 2 `StudioHeaderBar` collision check; Wave 3 selector updates in Item 23)
*   **Type / Scope:** Wave 2 English base strings, localization contract, generated locale XMLs, and shell-smoke synchronization.
*   **Proposed Changes:** Add Wave 2 base `<string>` entries to `res/values/strings.xml`, register them in `contracts/android-strings.json` (`"english"` array for Android-only shell/voice chrome), and run `android-strings.mjs --write`:

| Resource Name | English Copy | `contracts/android-strings.json` |
| :--- | :--- | :--- |
| `header_collapse_panel` / `header_expand_panel` | `"Collapse panel"` / `"Expand panel"` | `"english"` |
| `header_more_actions` | `"More actions"` | `"english"` |
| `header_printer_monitor` | `"Printer Monitor"` | `"english"` |
| `voice_start` / `voice_stop` / `voice_listening` / `voice_thinking` | `"Start voice assistant"` / `"Stop voice assistant"` / `"Listening…"` / `"Thinking…"` | `"english"` |
| `voice_open_ai_assistant` | `"Open AI Assistant"` | `"english"` |

Update `android-adaptive-smoke.py` (`traverse(...)` Tab-cycle count for `StudioHeaderBar`, anchoring the pane heading check on `"Plates"`/`"Objects"` so `StudioHeaderBar`'s title does not shadow `ProjectScreen`) and add the pairwise chrome bounding-box collision check to `android-accessibility-smoke.py`.
*   **Rationale:** Keeps Wave 2 independently buildable and green across all emulator smokes before Wave 3 starts.

#### Wave 3 — Screen-by-Screen Cutover, Wave 3 Strings & Synchronized Smoke Updates

##### 17. Workspace Toolbar & Tool Cards Cutover

*   **Files:**
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/workspace/WorkspaceScreen.kt` (Modify)
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/workspace/WorkspaceToolbar.kt` (Modify)
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/workspace/DrawnPartTools.kt` (Modify)
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/workspace/BrimEarTool.kt` (Modify)
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/workspace/ModelToolOverlays.kt` (Modify)
*   **Type / Scope:** 3D Workspace toolbar, banners, and all 9 workspace tool cards.
*   **Proposed Changes:** Apply Technical Plan §5 Workspace changes: hinge-aware placement for `ModelToolbar`, `SimplifyCard`, `CalibrationSessionBanner`, and `ActiveWorkspaceToolCard`, `0.38f * paneHeightDp` height cap, and M3 + `ui/studio` migration across all 9 tool cards.
*   **Rationale:** Eliminates Workspace crease crossings and tabletop tool-card clipping across every tool file.

##### 18. Prepare Cards & Slicing Bar Cutover

*   **Files:**
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/prepare/PrepareScreen.kt` (Modify)
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/prepare/ProcessSettingsCard.kt` (Modify)
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/prepare/ProfilePickers.kt` (Modify)
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/prepare/WaveOverhangsCard.kt` (Modify)
*   **Type / Scope:** Prepare area cards and slicing bar.
*   **Proposed Changes:** Apply Technical Plan §5 Prepare changes: `rememberSaveable` `hidden` warnings, sticky lifecycle-swapped `Slice`/`Cancel Slice` (`250 ms` guard), compact `ProfilePickers`, `StudioNumericField` + full-row switches in `ProcessSettingsCard`, `FlowRow` + `StudioBadge` + ICU `%1$s`/`%2$s`/`%3$s` in `PrintabilityCard`, `WaveOverhangsCard` (`expanded = state.enabled`), `Slicing Route` disclosure card keeping `PrepareWords.status(connection)` and `PrepareWords.route(connection, state.local)` visible, and Tabletop 2-column rows above `inspectorPanel`.
*   **Rationale:** Fixes `Check Printability` wrapping, per-keystroke JNI commits, `ProfilePickers` vertical height, and idle `Cancel Slice` clutter.

##### 19. Preview Controls & Telemetry Cutover

*   **Files:**
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/preview/PreviewScreen.kt` (Modify)
*   **Type / Scope:** G-code Preview controls and dual-pane viewport pill.
*   **Proposed Changes:** Apply Technical Plan §5 Preview changes: corner `JetBrains Mono` layer/Z chip in dual-pane mode, `StudioMetricStrip` and `FlowRow` (`Modifier.weight(1f)`) in `ControlsOnly` and `LayerEventsSection`, localized `"Send to %1$s"`, touch-accessible disconnected prompt + `Connect Printer`, and Tabletop paired cards.
*   **Rationale:** Removes duplicate dual-pane controls, fixes narrow-row button crushes, and aligns numeric readouts.

##### 20. Device Tabs, Credentials & Shared Printer Telemetry Cutover

*   **Files:**
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/device/DeviceScreen.kt` (Modify)
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/device/DeviceTabs.kt` (Modify)
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/device/WorkspacePrinterDrawer.kt` (Modify)
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/device/PrinterMonitorBody.kt` (Modify)
*   **Type / Scope:** Device printer management, tabs, shared `Connection(...)` telemetry, and Printer Monitor overlay.
*   **Proposed Changes:** Apply Technical Plan §5 Device changes: omit `DeviceTab.Camera` when `cameraPaneActive`, `PrimaryScrollableTabRow` with `.heightIn(min = LocalMinimumInteractiveComponentSize.current)`, collapsed `CredentialFields` when `state.apiKey.isNotEmpty() || state.connected`, separate active-job vs safety rows, localized `"Filter files"`, `OutlinedCard` (`12 dp`) + `ic_symbol_close` in `WorkspacePrinterDrawer`, and `StudioMetricStrip`/`StudioBadge` in `DeviceScreen.kt`'s `Connection(...)` (preserving XR `SpatialPrinterMonitor` compatibility).
*   **Rationale:** Fixes crushed 5-tab layout, duplicate camera polling, split-transition index crashes, and drawer styling.

##### 21. Project File Bar, Transforms & Auxiliaries Cutover

*   **Files:**
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/project/ProjectScreen.kt` (Modify)
    *   `android/app/src/main/java/dev/orcaxr/nativeapp/project/InspectorViews.kt` (Modify)
*   **Type / Scope:** Project file management, object tree, `InspectorTool` transforms, and scoped settings inspector.
*   **Proposed Changes:** Apply Technical Plan §5 Project changes: 3-action primary bar + overflow, compact `"Undo <step>"`/`"Redo <step>"` row, `SingleChoiceSegmentedButtonRow` opening `Edit / Add / View / Help` `DropdownMenu`s, collapsible Dropbox card, 3-up `StudioNumericField`s in `InspectorTool` (preserving `android-inspector-smoke.py` and leaving `TypedField` live-draft + `Apply` intact), trailing menu in `AuxiliariesCard`, and M3/`ui/studio` card styling in `InspectorViews.kt`.
*   **Rationale:** Brings `Plates` and `Objects` above the fold while preserving existing menu, undo, and inspector automation contracts.

##### 22. Wave 3 Base Strings & 20-Locale Regeneration

*   **Files:**
    *   `android/app/src/main/res/values/strings.xml` (Modify)
    *   `contracts/android-strings.json` (Modify)
    *   `android/app/src/main/res/values-*/strings.xml` (Regenerate)
    *   `android/app/src/main/res/xml/locales_config.xml` (Regenerate)
*   **Type / Scope:** Wave 3 English base strings, localization contract, and generated 20-locale XMLs.
*   **Proposed Changes:** Add Wave 3 base `<string>` entries to `res/values/strings.xml`, register them in `contracts/android-strings.json`, and run `android-strings.mjs --write`:

| Resource Name | English Copy | `contracts/android-strings.json` |
| :--- | :--- | :--- |
| `printability_delta_summary` | `"%1$s · %2$s overhang · %3$s support"` | `"english"` |
| `preview_send_to_printer` | `"Send to %1$s"` | `"english"` |
| `preview_connect_printer_hint` | `"Connect a printer in Device to send G-code."` | `"english"` |
| `device_filter_files` | `"Filter files"` | `"english"` |
| `prepare_slicing_route_title` | `"Slicing Route"` | `"english"` |
| `device_connection_api_key` | `"Connection & API Key"` | `"english"` |

*   **Rationale:** Keeps Wave 3 string registration and 20-locale XMLs synchronized in the wave that consumes them.

##### 23. Emulator E2E Smoke Suite Updates (12 Scripts)

*   **Files:**
    *   `tools/cross-platform/android-accessibility-smoke.py` (Modify)
    *   `tools/cross-platform/android-adaptive-smoke.py` (Modify)
    *   `tools/cross-platform/android-prepare-smoke.py` (Modify)
    *   `tools/cross-platform/android-outputs-smoke.py` (Modify)
    *   `tools/cross-platform/android-palette-smoke.py` (Modify)
    *   `tools/cross-platform/android-device-smoke.py` (Modify)
    *   `tools/cross-platform/android-preview-smoke.py` (Modify)
    *   `tools/cross-platform/android-project-smoke.py` (Modify)
    *   `tools/cross-platform/android-exports-smoke.py` (Modify)
    *   `tools/cross-platform/android-locale-smoke.py` (Modify)
    *   `tools/cross-platform/android-send-smoke.py` (Modify)
    *   `tools/cross-platform/android-edit-smoke.py` (Modify)
*   **Type / Scope:** Emulator E2E smoke test scripts (Python, updated alongside Wave 3 screen changes).
*   **Proposed Changes:**
    *   `android-accessibility-smoke.py`: update `KEYS["Project"]` (the anchor text verified when switching to `Project`) and `page_background()` (the reference element sampled for background RGB) since `New Project` moves into overflow; expand `Slicing Route` before `above_keyboard("Access token ...")`.
    *   `android-adaptive-smoke.py`: keep `480 dp` / `720 dp` / `1280 dp` checks, update line 187 (`New Project` in overflow on phone `Project`), and add Pixel Fold `412 dp` / `790 dp` checks.
    *   `android-prepare-smoke.py`, `android-outputs-smoke.py`, `android-exports-smoke.py`, `android-send-smoke.py`, `android-locale-smoke.py`: expand `Slicing Route` before External Slicer URL/token/Remove checks, replace the vertical alignment check (`abs(top(Delete) - top(Connect)) < 8`) with semantic `testTag`/`contentDescription` lookup, verify `Cancel Slice` appears only while slicing, and open `Project` overflow before locating `project_new` in `android-locale-smoke.py`.
    *   `android-palette-smoke.py`, `android-device-smoke.py`, `android-preview-smoke.py`, `android-project-smoke.py`, `android-edit-smoke.py`: align selectors with `Project` overflow (`Export`, `New Project`), omitted split-mode `Camera` tab, and preserved `Delete` disabled+tooltip check on `ModelToolbar`.
*   **Rationale:** Keeps all 27 emulator smokes in `emulator-smoke.py` passing across Wave 3 screen cutovers (while `android-local-slice-smoke.py` and `android-inspector-smoke.py` pass unchanged).

#### Wave 4 — Instrumented Fold Continuity Verification & Maintained Documentation Updates

##### 24. Instrumented Fold Continuity & Debug XR Shared-Screen Harness

*   **Files:**
    *   `android/app/src/debug/java/dev/orcaxr/nativeapp/XrSharedScreenHarnessActivity.kt` (Create)
    *   `android/app/src/debug/AndroidManifest.xml` (Modify)
    *   `android/app/src/androidTest/java/dev/orcaxr/nativeapp/FoldPostureContinuityDeviceTest.kt` (Create)
*   **Type / Scope:** Android instrumented tests and debug-only harness `Activity` adding no new Gradle dependencies (`ActivityScenario` + debug `FoldPostureSource` + `UiInspector` + `RendererTelemetryHost`).
*   **Proposed Changes:**
    *   Drive `Folded (412 dp)`, `FlatUnfolded (790 dp, collapsed/expanded)`, `BookHorizontalSplit`, `TabletopVerticalSplit` (status bar + IME toggled), and a `245 dp` narrow-pane stress override across all 5 areas at `1.0x`, `2.0x` font scale, `en-XA`, and `ar-XB` via `FoldPostureSource`'s debug `CompositionLocalProvider(LocalDensity, LocalLayoutDirection, LocalConfiguration)` root wrapper.
    *   Assert `engineEpoch == 1` and `swapChainRecreations == 0` on same-display transitions for `Workspace` and `Preview`, zero pairwise header/toolbar/overlay/tool-card collisions, zero hinge crossings, zero single-character button wraps or horizontal clipping across all 5 areas (including `PrintabilityCard`), and `>= 48 dp` hit bounds in 2D.
    *   Launch `XrSharedScreenHarnessActivity` (registered in `src/debug/AndroidManifest.xml`, rendering shared screens and modal dialogs under `OrcaTheme(dark = true)` + `LocalMinimumInteractiveComponentSize provides 58.dp`) to assert dark studio tokens and `>= 58 dp` hit bounds alongside `xr/SpatialUiLayoutTest.kt`.
*   **Rationale:** Verifies posture continuity, narrow-pane layout integrity, collision absence, and 2D/XR touch floors in automated instrumented tests without adding Gradle dependencies.

##### 25. Maintained Design & Engineering Documentation Updates

*   **Files:**
    *   `DESIGN.md` (Modify)
    *   `GEMINI.md` (Modify)
    *   `docs/android-native-rust-plan.md` (Modify)
    *   `docs/engineering/native-core.md` (Modify)
*   **Type / Scope:** Maintained repository design and engineering documentation.
*   **Proposed Changes:** Update `DESIGN.md` with WCAG 2.2 AA `text-dim` (`#7D8FA8`), `line-strong` (`rgba(180, 200, 230, 0.45)`), and opaque 2D/foldable studio layering; update `GEMINI.md`, `docs/android-native-rust-plan.md`, and `docs/engineering/native-core.md` to record generated studio/XR tokens, `StudioShell`, the 4-script shared-core allowlist maintenance rule, and open physical hardware gates for Pixel Fold and Samsung Galaxy XR (`SM-I610`).
*   **Rationale:** Satisfies `GEMINI.md`'s self-update mandate and keeps hardware qualification status accurate.

### Verification Plan

*   **Cross-Platform Token, String & Core Provenance Gates:**
    *   `node web/scripts/run-tests.mjs web/src/ui/__tests__/tokens.test.ts` (WCAG 2.2 AA across `domThemes`, `studioThemes`, and alpha-composited `xrSpatialTheme`).
    *   `node --import ./web/node_modules/tsx/dist/loader.mjs tools/cross-platform/android-tokens.mjs` (check mode: zero drift across `OrcaTokens.kt`, `orca_colors.xml`, and `ic_symbol_*.xml`).
    *   `node --import ./web/node_modules/tsx/dist/loader.mjs tools/cross-platform/android-strings.mjs` (check mode: zero unregistered strings across 20 locales and `locales_config.xml`).
    *   `npm --prefix web run core:verify` and `python3 tools/cross-platform/verify-artifacts.py --wasm --project-wasm --printer-wasm --apk android/app/build/outputs/apk/debug/app-debug.apk` (plus `--apk android/app/build/outputs/apk/release/app-release*.apk` after release assembly) confirming Wave 0 manifest integrity and zero WASM hash drift during Waves 1–4.
    *   `npm --prefix web run quality` (verifies desktop Web DOM and TypeScript checks remain passing after `tokens.ts` additions).
*   **Android Compilation, Release Shrinking & Dependency Verification:**
    *   `./android/gradlew -p android --dependency-verification strict :app:assembleDebug :app:assembleRelease`.
    *   Verify `res/font/jetbrains_mono_medium.ttf` and `jetbrains_mono_semibold.ttf` survive `isShrinkResources = true` and stay `<= 300 KB` combined via `aapt2 dump resources` and `unzip -l android/app/build/outputs/apk/release/app-release*.apk | grep res/font`.
*   **Android JVM Unit Tests:**
    *   `./android/gradlew -p android :app:testDebugUnitTest` — verifying `OrcaThemeTest`, `ShellLayoutTest`, `NavigationRowsTest`, `AppActionsTest`, `LocalizedResourcesTest`, `StudioPrimitivesTest`, `VoiceAssistantViewModelTest`, and `android/app/src/test/java/dev/orcaxr/nativeapp/xr/SpatialUiLayoutTest.kt`.
*   **Android Instrumented & Emulator E2E Suite:**
    *   `./android/gradlew -p android :app:connectedDebugAndroidTest -Pandroid.testInstrumentationRunnerArguments.class=dev.orcaxr.nativeapp.FoldPostureContinuityDeviceTest` (posture continuity, `245 dp` narrow-pane checks across all 5 areas, collision absence, hinge clearance, and `48 dp`/`58 dp` hit bounds).
    *   `python3 tools/cross-platform/emulator-smoke.py` on API 34 and `--api 37` (runs all 27 Android emulator smokes including the 12 scripts updated across Waves 1–3).
*   **Manual Hardware Qualification Gates (Explicitly Open Until Run on Devices):**
    *   Physical Pixel Fold visual, display-handoff, and ergonomic verification across Folded (`412 dp`), `FlatUnfolded`, Book split, and Tabletop split (with IME open) in `studioDark` and `studioLight`, `1.0x` and `2.0x` font scales, during active Filament orbit and slicing.
    *   Physical Samsung Galaxy XR (`SM-I610`) Full Space visual and ergonomic re-qualification for forced dark theming, `58 dp` touch floor, and updated WCAG 2.2 AA `xrSpatial` `textDim`/`lineStrong` tokens.

---

## Additional Resources

*   [DESIGN.md](../../DESIGN.md) — OrcaXR spatial design tokens and typography baseline.
*   [docs/android-native-rust-plan.md](../android-native-rust-plan.md) — Native Android architecture, current status, and hardware qualification gates.
*   [docs/engineering/native-core.md](../engineering/native-core.md) — Android editing, rendering, and verification contracts.
*   [docs/engineering/xr-and-ui.md](../engineering/xr-and-ui.md) — Cross-platform action registry and UI ownership boundaries.

---

## Future Improvements

*   **Web DOM Studio Dark Option:** Evaluate exposing the opaque `studioDark` palette as an optional theme choice in the desktop web shell after Android validation.
*   **Adaptive Multi-Pane Tablet / Googlebook Workspace Inspector:** Add an optional collapsible right-hand object/transform inspector on `>= 1000 dp` unfolded tablets and Googlebook windows when `Workspace` is active.
*   **Custom Multi-Script Display Sans Evaluation:** If a single variable OFL sans font with full Latin-Ext, Cyrillic, and compatible CJK fallback metrics fits within the APK size budget later, evaluate promoting headings from system sans without regressing `2.0x` layout safety.

---

*Drafted with EGM*
