# Track 2: Snapmaker OrcaSlicer `v2.3.5` Engine Rebase

*   **Author:** ignacio
*   **Status:** Implemented (automated Web/WASM, Rust, server CLI container, and dual-ABI Android engine/emulator gates verified; physical hardware gates remain open)
*   **Date:** 2026-11-29
*   **Parent Roadmap:** [`roadmap.md`](roadmap.md)

--------------------------------------------------------------------------------

## Overview

Rebase OrcaXR's pinned slicing engine, WASM/native C++ patch sets, parity manifests, generated settings schemas, and pre-built binaries from Snapmaker OrcaSlicer **`v2.3.4`** (`9fd12ffb2b1b80c9fb4c14564754d2ec1573a626`) to **`v2.3.5`** (`761718a5eaf6f52b818af236653f3807d091a613`). Because engine provenance is isolated across versioned manifests and patch files, this rebase executes completely independently of feature tracks.

## The Problem

1. **Upstream Version Lag**: OrcaXR pins `v2.3.4`, while [`docs/parity/upstream-drift.json`](../parity/upstream-drift.json) already records upstream tag `v2.3.5` (`761718a5eaf6f52b818af236653f3807d091a613`).
2. **Known `v2.3.5` Extractor Delta**: As recorded in `docs/parity/upstream-drift.json`, `tools/parity/extract.mjs` currently refuses `v2.3.5` because `src/libslic3r/PrintConfig.cpp` grows from `744` to `749` literal registrations (`+5` settings: `filament_colour_mode`, `filament_is_high_temperature`, `filament_multi_colors`, `filament_tower_ironing_area`, `wipe_tower_wall_gap`; `0` removed/renamed), `src/slic3r/GUI/Tab.cpp` adds `+2` placements (`424 -> 426`), and `GUI_App.cpp`/`Plater.cpp` add `filamentsync` desktop wiring with `0` menu or format-filter removals.
3. **Multi-File Provenance Coupling**: Advancing the engine commit requires atomic updates across parity scripts, settings extractors, Rust constants (`orcaxr-project` `settings/library.rs`, `orcaxr-archive` BBS defaults), TypeScript provenance modules, server container/patches, Emscripten `6.0.2` WASM artifacts, and dual-ABI Android native engine packages — without relying on an uncommitted `third_party/SnapmakerOrca` worktree.

## Goals

*   **G1 — Pre-Flight Read-Only Diff Verification**: Run `tools/parity/drift.mjs --audit` against `761718a5eaf6f52b818af236653f3807d091a613` and confirm exact `PrintConfig.cpp`, `Tab.cpp`, and `FullSpectrum` / G-code processor patch applicability before mutating source pins.
*   **G2 — Atomic Engine & Schema Pin Migration**: Advance `9fd12ffb2b1b80c9fb4c14564754d2ec1573a626` -> `761718a5eaf6f52b818af236653f3807d091a613` (`2.3.4 -> 2.3.5`) across parity tooling, settings generators, Rust/TS provenance constants, `contracts/pinned-engine-provenance.json`, `server/Dockerfile`, and `server/patches/0001..0004`.
*   **G3 — Clean Engine Rebuild & Cross-Platform Verification**: Re-export `wasm/patches/snapmaker-fork-wasm-port.diff`, rebuild Emscripten `6.0.2` browser/server WASM (`wasm/dist/`, `web/public/slicer/`, `server/wasm-artifacts/`), rebuild dual-ABI (`arm64-v8a`, `x86_64`) native Android engine packages + TBB probes, and re-baseline canonical slice oracles if G-code output changes intentionally.

## Non-Goals

*   **Bundling Unrelated App Features**: No new XR/Foldable/Klipper product features land inside the engine rebase commit.
*   **Implementing Desktop `filamentsync` GUI Before Engine Support**: Any decision on exposing the `5` new `v2.3.5` settings in Web/Android settings panels follows upstream `dispositions.yaml` dispositions after schema regeneration; new settings must never appear in UI unless honored by the pinned engine.

## Critical User Journeys

### CUJ 1 — Clean Deterministic Rebase & Parity Check
1. Engineer runs read-only drift audit against commit `761718a5eaf6f52b818af236653f3807d091a613` from fetched Git objects (never dirty worktree files).
2. Engineer rebases WASM (`wasm/patches/`) and CLI (`server/patches/`) patches onto a temporary `v2.3.5` branch without conflicts, exports commit-to-commit diffs, updates pinned commit constants, and regenerates parity + settings schemas (`generate.mjs`, `generate-scopes.mjs`, `extract.mjs`).
3. Browser WASM, Node server CLI container, and Android dual-ABI native engine slices match oracle outputs and pass all provenance/drift checks.

## Technical Plan

### Complete Pin & Provenance Surface

All occurrences of commit `9fd12ffb2b1b80c9fb4c14564754d2ec1573a626` and version `2.3.4` verified across tracked files must update together:

1. **Parity & Drift Tooling (`tools/parity/`)**:
   * [`tools/parity/source.mjs`](../../tools/parity/source.mjs) (`UPSTREAM_COMMIT`)
   * [`tools/parity/extract.mjs`](../../tools/parity/extract.mjs) (`MANIFEST_PATH` -> `snapmaker-v2.3.5.json` or updated manifest filename, plus literal `PrintConfig.cpp` check `744 -> 749`)
   * [`tools/parity/drift.mjs`](../../tools/parity/drift.mjs), [`tools/parity/dispositions.yaml`](../../tools/parity/dispositions.yaml), [`tools/parity/surface-map.json`](../../tools/parity/surface-map.json)
   * [`docs/parity/snapmaker-v2.3.4.json`](../parity/snapmaker-v2.3.4.json) -> regenerated `v2.3.5` manifest, [`docs/parity/upstream-drift.json`](../parity/upstream-drift.json), [`docs/parity/release-report.json`](../parity/release-report.json)
2. **Settings, Presets & Calibration Generators**:
   * [`tools/settings-schema/source-parser.mjs`](../../tools/settings-schema/source-parser.mjs) (`commit` check)
   * [`tools/settings-schema/generate.mjs`](../../tools/settings-schema/generate.mjs) & [`generate-scopes.mjs`](../../tools/settings-schema/generate-scopes.mjs) (regenerating [`web/src/settings/generated/engine-options.schema.json`](../../web/src/settings/generated/engine-options.schema.json), `settingScopes.ts`, `types.ts`, and `core/crates/orcaxr-project/src/settings/{generated.rs, options/generated.rs, editor/full_spectrum.rs}`)
   * [`core/crates/orcaxr-project/src/settings/library.rs`](../../core/crates/orcaxr-project/src/settings/library.rs) (`ENGINE_COMMIT` — read by `orcaxr-printer/src/diagnostics.rs`)
   * [`core/crates/orcaxr-archive/src/bbs/model/settings/mod.rs`](../../core/crates/orcaxr-archive/src/bbs/model/settings/mod.rs) (`("version", "2.3.4") -> "2.3.5"` when authoring canonical BBS configs)
   * [`web/src/settings/presets/PresetGraph.ts`](../../web/src/settings/presets/PresetGraph.ts), [`web/src/features/calibrationInventory.ts`](../../web/src/features/calibrationInventory.ts) (`PINNED_CALIBRATION_COMMIT`), `contracts/calibration-definitions.json`, `web/src/features/generated/calibration-inventory.json`, `web/src/l10n/generated/catalog-manifest.json`, `web/src/project/filaments/fullSpectrumRecipe.ts`
3. **Slicer Provenance, Patches & Binaries**:
   * [`wasm/artifact-set.mjs`](../../wasm/artifact-set.mjs), [`wasm/patches/snapmaker-fork-wasm-port.diff`](../../wasm/patches/snapmaker-fork-wasm-port.diff), [`wasm/artifact-provenance.json`](../../wasm/artifact-provenance.json), [`wasm/dist/`](../../wasm/dist/), [`web/public/slicer/`](../../web/public/slicer/), [`server/wasm-artifacts/`](../../server/wasm-artifacts/) (`npm --prefix wasm run publish:server`)
   * [`contracts/pinned-engine-provenance.json`](../../contracts/pinned-engine-provenance.json) & [`web/src/slicer/pinnedEngineProvenance.ts`](../../web/src/slicer/pinnedEngineProvenance.ts)
   * [`server/Dockerfile`](../../server/Dockerfile) (`ARG ORCA_VERSION=2.3.5`, `ARG ORCA_COMMIT=761718a5...`) & [`server/patches/`](../../server/patches/) (`0001-cli-safe-expand-plate-extruders.patch` through `0004-cli-safe-plate-name-texture.patch`)
   * [`tools/native-engine/build-dependency-probes.py`](../../tools/native-engine/build-dependency-probes.py) (`PIN`), `tools/native-engine/{build-geometry-deps.py, build-engine.py, build-engine-adapter.py}` recipes/patches & exports
   * Test assertions referencing commit/version: `core/crates/orcaxr-project/tests/slice_sidecar.rs`, `server/{server.unit.test.mjs, native-container-smoke.mjs}`, `tools/cross-platform/slice-output-replay.mjs`, `web/src/...` unit tests
4. **Canonical References & Maintained Docs**:
   * [`tools/parity-oracles/`](../../tools/parity-oracles/), `docs/engineering/native-slice-fixtures.md`, `GEMINI.md`, `docs/engineering/slicing.md`, `docs/parity.md`

### Alternatives Considered

*   **Adopt `5` New `v2.3.5` Settings on Top of `v2.3.4` Binaries**: UI would advertise `v2.3.5` parameters (`filament_tower_ironing_area`, `wipe_tower_wall_gap`, etc.) ignored by the `v2.3.4` engine, violating `docs/parity.md` truthfulness guarantees.
*   **Couple `v2.3.5` Rebase Behind Unrelated App Features**: Unnecessarily delays upstream bug fixes and complicates bisection when product work touches unrelated layers.

## Risks & Mitigations

| Risk | Severity | Mitigation |
|---|---|---|
| Multi-hour uncached dual-ABI C++ `deps` + `libslic3r` rebuild fails mid-run or triggers thermal throttling | High | Run `build-dependency-probes.py` and `build-geometry-deps.py` first (`--jobs 2` / `nice -n 10`), verify each ABI package (`--verify-only`) before proceeding |
| `0001..0004` CLI patches or `snapmaker-fork-wasm-port.diff` conflict with `v2.3.5` `PrintConfig.cpp` / `Plater.cpp` changes | Medium | Audit diffs upfront via `tools/parity/drift.mjs --audit`; commit patch rebases inside isolated fork branch before exporting `format-patch` / commit-to-commit diff |
| `v2.3.5` alters G-code output on the `11` native slice fixtures or parity oracles | Medium | Diff WASM vs server CLI vs native Android adapter on the same fixture inputs first; only regenerate oracle references after confirming upstream `v2.3.5` semantic delta |
| Partial binary copy leaves `wasm/dist/`, `web/public/slicer/`, `server/wasm-artifacts/`, and APK manifests out of sync | High | Publish through scripted `npm --prefix wasm` and Gradle `bundleEngine --export` targets, then verify all copies with `verify:artifacts` + `verify-artifacts.py` |

## Non-Functional Requirements

*   **Reproducibility**: Zero reliance on uncommitted files in `third_party/SnapmakerOrca`; every patch applies from clean tracked patch files onto commit `761718a5eaf6f52b818af236653f3807d091a613`.
*   **Toolchain Pins**: Emscripten `6.0.2` exact (`slic3r.mjs` glue match), NDK `29.0.14206865`, 16 KB ELF load & ZIP page alignment across `arm64-v8a` and `x86_64`.

--------------------------------------------------------------------------------

## Detailed Implementation Plan

### Item 1: Pre-Flight Upstream Drift Verification & Settings Schema Sync
**Modify**: [`tools/parity/source.mjs`](../../tools/parity/source.mjs), [`tools/parity/extract.mjs`](../../tools/parity/extract.mjs), [`tools/parity/drift.mjs`](../../tools/parity/drift.mjs), [`tools/parity/dispositions.yaml`](../../tools/parity/dispositions.yaml), [`tools/parity/surface-map.json`](../../tools/parity/surface-map.json), `tools/settings-schema/*`, generated settings files
*   Run `node tools/parity/drift.mjs --audit` and record the disposition for the `5` new `PrintConfig` settings and `2` `Tab.cpp` placements.
*   Advance `UPSTREAM_COMMIT` to `761718a5eaf6f52b818af236653f3807d091a613`, update `PrintConfig` expected literal count (`744 -> 749`), regenerate `docs/parity/snapmaker-v2.3.5.json` (`--write` / `npm --prefix web run parity:extract`), regenerate settings schema & Rust `generated.rs` (`node tools/settings-schema/generate.mjs` + `generate-scopes.mjs`), and update `library.rs` (`ENGINE_COMMIT`) and `bbs/model/settings/mod.rs`.

### Item 2: Rebase WASM & CLI Patches, Rebuild Emscripten `6.0.2` WASM & Server Docker Image
**Modify**: [`wasm/patches/snapmaker-fork-wasm-port.diff`](../../wasm/patches/snapmaker-fork-wasm-port.diff), [`wasm/artifact-set.mjs`](../../wasm/artifact-set.mjs), [`wasm/artifact-provenance.json`](../../wasm/artifact-provenance.json), [`wasm/dist/`](../../wasm/dist/), [`web/public/slicer/`](../../web/public/slicer/), [`server/wasm-artifacts/`](../../server/wasm-artifacts/), [`server/patches/`](../../server/patches/), [`server/Dockerfile`](../../server/Dockerfile), [`contracts/pinned-engine-provenance.json`](../../contracts/pinned-engine-provenance.json), [`web/src/slicer/pinnedEngineProvenance.ts`](../../web/src/slicer/pinnedEngineProvenance.ts)
*   Rebase the WASM port commits in fork history (regenerating `snapmaker-fork-wasm-port.diff` commit-to-commit) and rebuild with Emscripten `6.0.2`.
*   Rebase `server/patches/0001..0004`, update `server/Dockerfile`, rebuild server container, and publish `wasm/dist/`, `web/public/slicer/`, and `server/wasm-artifacts/` (`npm --prefix wasm run publish:server`) as one validated provenance set.

### Item 3: Rebuild Dual-ABI Native Android Engine, Adapter, Oracles & Maintained Docs
**Modify**: `tools/native-engine/*`, `tools/parity-oracles/*`, calibration/l10n provenance manifests, `GEMINI.md`, `docs/engineering/slicing.md`, `docs/engineering/native-core.md`, `docs/parity.md`
*   Update native-engine commit/recipe pins and rebuild dependency probes, geometry deps, dual-ABI `libslic3r`, and `liborcaxr_engine.so` adapter (`arm64-v8a` + `x86_64`).
*   Build debug APK with packaged `v2.3.5` engine, update parity oracle fixtures if intentional G-code deltas occurred, and update all maintained engineering docs (`GEMINI.md`, `slicing.md`, `parity.md`) in the same commit.

### Verification Plan

*   **Engine, Parity & Settings Checks**:
    *   `npm --prefix wasm run verify:artifacts`
    *   `node tools/parity/verify.mjs && node tools/parity/test.mjs && node tools/parity/extract.mjs --check && node tools/parity/drift.mjs --check && node tools/parity/release-report.mjs --check`
    *   `npm --prefix web run settings:verify && npm --prefix web run parity:oracles`
    *   `npm --prefix web run typecheck && npm --prefix web run lint && npm --prefix web run test:slice && npm --prefix web run test:integration`
    *   `node server/server.unit.test.mjs && node server/server.integration.test.mjs`
*   **Native Android Engine, Probe & APK Verification**:
    *   `python3 tools/native-engine/build-dependency-probes.py --verify-only && python3 tools/native-engine/test-dependency-package.py`
    *   `python3 tools/native-engine/build-engine.py --verify-only`
    *   `python3 tools/native-engine/build-engine-adapter.py --export android/app/build/generated/engine`
    *   `node --import ./web/node_modules/tsx/dist/loader.mjs tools/native-engine/generate-slice-fixtures.mjs` -> `node tools/native-engine/slice-reference.mjs <generated-manifest-path>`
    *   `python3 tools/native-engine/emulator-slices.py <generated-manifest-path> <reference-manifest-path> --adapter` (all `11` canonical fixtures)
    *   `(cd android && ./gradlew assembleDebug lintDebug testDebugUnitTest --dependency-verification strict)`
    *   `python3 tools/cross-platform/verify-artifacts.py --wasm --project-wasm --printer-wasm --apk android/app/build/outputs/apk/debug/app-debug.apk` (confirming `manifest["slicingQualified"]` policy aligns with qualified state)
*   **Verified Automated Gates (`2026-11-29`, Snapmaker OrcaSlicer `v2.3.5` / `761718a5eaf6f52b818af236653f3807d091a613`)**:
    *   Emscripten `6.0.2` WASM build (`slic3r.mjs` `b90d06cc...`, `slic3r.wasm` `9312e372...`), published to `wasm/dist/`, `web/public/slicer/`, `server/wasm-artifacts/`, and `server/wasm-dist/`; `verify:artifacts`, `test:artifacts` (7/7), `test:cube`, `test:profile`, `test:project`, `test:painted`, `test:painted-prime-tower`, and `test:wave` (17/17) passed.
    *   Parity manifest `docs/parity/snapmaker-v2.3.5.json` (`1,628` leaves, `17` exact blobs), settings schema (`821` defs, `814` unique keys, `425` tab placements, `27` `coStrings` / `178` PrintConfig vector defs, `100` `FILAMENT_VECTOR_KEYS`), pinned profiles (`248` mirrors + `106` locked local adaptations, `354` catalog profiles), calibration inventory, l10n (`1,493` messages / `19` locales), parity oracles (`11` artifacts), and all cross-platform vectors passed.
    *   Rust workspace (`cargo test --workspace --all-features --locked`), all 3 browser WASM bundles (`8318e9e840f0`, `5292203f9e06`, `94288bc60cf2`), dual-ABI Rust JNI (`arm64-v8a` + `x86_64`), JVM JNI debug/release (`project-jni-test.mjs`), `moonraker-client-test.mjs`, `external-slicer-client-test.mjs`, `differential-replay.mjs` (`24,000` steps), `project-wasm-browser.mjs`, and `wasm-smoke.mjs` passed.
    *   Web `quality` gates (`core:verify`, `security:check`, `icons:verify`, `architecture:check`, `direction:check`, `settings:verify`, `calibration:verify`, `l10n:verify`, `l10n:sweep`, `parity:oracles`, `parity:verify`, `typecheck`, `lint`, `test:unit` 319/319, `test:project`, `test:integration`, `test:settings`, `test:l10n`, `test:xr`, `test:slice` 14/14, `bench:preview`, `build`, `offline:check`, `size:check`, Chrome E2E, `test:a11y`, `test:pseudo`) passed.
    *   Server `npm --prefix server test` (58/58), `test:deployment`, `server/Dockerfile` clean build (`orcaxr-slicer:v235-verify`), `test:native:container`, and `test:deployment:container` (`http` + `https`) passed.
    *   Dual-ABI Android native dependency probes (`5a7212a68ca1`, `emulator-probe.py` 3/3), geometry superbuild (`71f70a0d0e25`), `libslic3r` (`2aab37152c5a`), JNI adapter (`945d406597a3`), 11 canonical `v2.3.5` WASM reference fixtures (`5,703,316` bytes, `855c58af...` / `c22d3071...`) and `emulator-slices.py --adapter` (`11/11` passed), full Gradle debug/release/test/lint (`--dependency-verification strict`), and `verify-artifacts.py --apk` (`26` native libraries, 16 KB aligned, local engine verified) passed.
*   **Physical Hardware Qualification Gates (Remain Unchecked Until Executed)**:
    *   - [ ] **Samsung Galaxy XR (`SM-I610`) & Google Pixel 11 Pro Fold (`yogi`)**: Slice canonical `11` fixtures locally with the `v2.3.5` dual-ABI APK and confirm matching G-code semantics against server CLI / Web WASM.
    *   - [ ] **Live Snapmaker U1 & Elegoo Centauri Carbon**: Run verification print sliced by `v2.3.5` WASM/native engine.
