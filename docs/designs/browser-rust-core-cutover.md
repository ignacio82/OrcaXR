# Track 1: Browser `orcaxr-project` WASM Authority Cutover

*   **Author:** ignacio
*   **Status:** Implemented (Browser & Headless Chrome Verified; Physical WebXR Device Gate Open)
*   **Date:** 2026-11-29
*   **Parent Roadmap:** [`roadmap.md`](roadmap.md)

--------------------------------------------------------------------------------

## Overview

Switch OrcaXR's default browser workspace editing authority from the in-process TypeScript command bus (`LocalProjectSessionTransport` -> `EditorSession`) to the off-thread Rust `orcaxr-project` WebAssembly session hosted by `ProjectSessionSupervisor` ([`ProjectSessionWorker.ts`](../../web/src/project/ProjectSessionWorker.ts)). The TypeScript bus stays intact behind `?project-core=typescript` as an automatic startup fallback and remains imported by `tools/cross-platform/*-vectors.mjs` as the differential oracle. Zero net-new Web UI feature panels are bundled into this cutover so runtime, memory, and offline regressions are isolated.

## The Problem

1. **Split Default Authority**: Native Android routes every canonical project edit through Rust `orcaxr-project` (`ProjectWorkspace.kt`), while the browser still runs the TypeScript `EditorSession` by default ([`CanonicalWorkspaceController.ts`](../../web/src/workspace/CanonicalWorkspaceController.ts)).
2. **Missing Worker Entrypoint & Sync Assumptions**: `ProjectSessionWorker.ts` defines supervision primitives (`SessionWorkerChannel`, `ProjectSessionSupervisor`), but no production `Worker` entrypoint instantiates `orcaxr-wasm` (`core/browser/project/orcaxr_core.js` + `CORE_PROJECT_ASSET`), and `CanonicalWorkspaceController.ts` / `ThreeProjectSurface` rely on synchronous local replies.
3. **Transfer Memory Duplication & Cache Policy**:
   * `SessionWorkerChannel.open` ([`ProjectSessionWorker.ts#L112-L125`](../../web/src/project/ProjectSessionWorker.ts#L112-L125)) calls `bytes.slice()` on every asset array before transferring `assets.map((bytes) => bytes.buffer)`, duplicating multi-megabyte mesh payloads alongside the `11,504,595`-byte (`10.97 MiB`) project WASM module (leaving ~`1.03 MiB` headroom under [`package-browser-core.mjs#L124`](../../tools/cross-platform/package-browser-core.mjs#L124)'s `12 MiB` ceiling).
   * [`web/vite.config.ts#L81-L83`](../../web/vite.config.ts#L81-L83) already excludes `**/core-project/**` from Workbox precache (enforced by [`offline-contract.mjs#L22`](../../web/scripts/offline-contract.mjs#L22)), so offline PWA launches after cutover fail to load the Rust worker unless `NetworkFirst` runtime caching and explicit fallback signaling exist.
   * `web/package.json#L56` `core:verify` checks only `computation` and `--printer`, omitting `--project`.

## Goals

*   **G1 — Isolated Off-Thread Rust Default**: Route default browser workspace mutations through a dedicated `projectSession.worker.ts` running `core/browser/project/` WASM under `ProjectSessionSupervisor`.
*   **G2 — Preserved Rollback & Differential Oracle**: Retain `?project-core=typescript` explicit opt-out and automatic one-shot startup fallback on Worker/WASM init failure, keeping the TypeScript bus untouched as an independent oracle and displaying an explicit degraded-mode banner whenever fallback is active.
*   **G3 — Bounded Zero-Copy Transfer & Offline Runtime Caching**: Avoid duplicate retaining copies during asset transfer into the Worker (transferring owned detached buffers on single-owner import/staging when safe, or explicitly bounding retained checkpoints), add `NetworkFirst` runtime caching for `core-project/*`, and add `--project` to `npm --prefix web run core:verify`.

## Non-Goals

*   **Deleting the TypeScript Command Bus**: Remains required for rollback and `*-vectors.mjs` parity tests.
*   **Shipping New Feature UI**: `PrintabilityCard` (Web), 3D heat-map overlays, Best Orientation UI, Klipper `EXCLUDE_OBJECT` maps, Spoolman dialogs, and plate queues ship separately under Track 3 after this cutover stabilizes.
*   **Precaching `core-project/` in First-Install Bundle**: Keep initial download size lean by serving `core-project/` via `NetworkFirst` runtime cache + idle background prefetch rather than static precache.

## Critical User Journeys

### CUJ 1 — Online Startup on Rust Worker Authority
1. User opens OrcaXR in a desktop or WebXR browser with default URL parameters.
2. Boot starts loading core shell + async `projectSession.worker.ts` without blocking initial paint (`NetworkFirst` fetches `core-project/<setId>/orcaxr_core_bg.wasm` and verifies SHA-256 against [`core/browser/project/asset.ts`](../../core/browser/project/asset.ts)).
3. User imports a `.3mf`/`.stl`, translates an object, undoes, saves, and slices through `ProjectSessionSupervisor` with unchanged `revision` and `semanticHash` semantics.

### CUJ 2 — Worker Crash or Offline Missing Cache Rollback
1. On a browser environment where WebAssembly streaming fails or an offline launch runs before `core-project/` was cached online, `ProjectSessionSupervisor` terminates the failed worker without discarding unsaved document state.
2. Workspace falls back to TypeScript `EditorSession` (matching `?project-core=typescript` semantics) and displays a non-blocking status banner stating that browser Rust-core mode fell back to the legacy TypeScript session.

## Technical Plan

### Architecture Changes

```text
Main Thread (UI + ThreeProjectSurface)
  └── CanonicalWorkspaceController
        ├── Default: AsyncSessionBridge ──▶ ProjectSessionSupervisor ──▶ projectSession.worker.ts
        │                                       (incarnation + generation)      └── core/browser/project/ (WASM)
        └── Fallback / ?project-core=typescript: LocalProjectSessionTransport ──▶ TypeScript EditorSession
```

1. **Concrete Worker Entrypoint (`web/src/project/projectSession.worker.ts`)**:
   * Loads `core/browser/project/orcaxr_core.js` and instantiates `CORE_PROJECT_ASSET.wasm.path` (`web/vite.config.ts` keeps it modular alongside existing preview/import workers in `web/tools/shared-preview-worker.ts`).
   * Implements the `SessionWorkerRequest` / `SessionWorkerReply` protocol (`open`, `exchange`, `checkpoint`, `failed`) matching [`ProjectSessionWorker.ts`](../../web/src/project/ProjectSessionWorker.ts).
2. **Controller Authority Switch & Sync-to-Async Refactor (`CanonicalWorkspaceController.ts`)**:
   * Audit and convert remaining synchronous command/projection call sites in `CanonicalWorkspaceController.ts` and `OrcaWorkspace.ts` to await `AsyncSessionBridge` acknowledgements (preserving stale-revision/generation cancellation rules).
   * Expose explicit `coreAuthority: 'rust-wasm' | 'typescript-fallback' | 'typescript-forced'` state in `WorkspaceStatus` so UI renders an accessible banner when running in fallback mode rather than failing silently.
   * Keep `?project-core=typescript` URL parameter forcing `LocalProjectSessionTransport`.
3. **Asset Transfer & `12 MiB` WASM Headroom Guard**:
   * Avoid redundant cloning on large initial opens by transferring single-owner staged `ArrayBuffer`s (`Transferable`) when the main-thread caller no longer retains raw bytes, falling back to `bytes.slice()` only when checkpoint retention requires a second copy.
   * Audit `orcaxr-wasm` project feature flags in `core/crates/orcaxr-wasm/Cargo.toml` so `core/browser/project/orcaxr_core_bg.wasm` (`11,504,595` B currently vs `12,582,912` B limit) stays well under ceiling.
4. **Offline Caching & Packaging Contract**:
   * Add a Workbox `runtimeCaching` `NetworkFirst` rule (`cacheName: 'orcaxr-project-core'`) in `web/vite.config.ts` for `/core-project/` requests (`cacheableResponse: { statuses: [0, 200] }`), matching the `/slicer/` pattern ([`vite.config.ts#L115-L120`](../../web/vite.config.ts#L115-L120)).
   * Update `web/public/coi-serviceworker.js` static shell cache handling and [`web/scripts/offline-contract.mjs`](../../web/scripts/offline-contract.mjs) to assert `core-project/` remains excluded from first-install preview precache while its runtime `NetworkFirst` route is configured.
   * Update `web/package.json` `"core:verify"` to verify default, `--project`, and `--printer`:
     `node ../tools/cross-platform/package-browser-core.mjs && node ../tools/cross-platform/package-browser-core.mjs --project && node ../tools/cross-platform/package-browser-core.mjs --printer`.

### Alternatives Considered

*   **Opt-In `?project-core=rust` Beta Flag Only**: Leaves Web and Android diverged in production and delays uncovering async worker / Three.js lifecycle bugs under real browser use. Keeping `?project-core=typescript` + automatic fallback provides safety while unifying default execution.
*   **Hard Cutover Deleting the TypeScript Bus**: Breaks `tools/cross-platform/*-vectors.mjs` differential testing and removes zero-downtime fallback if a browser blocks WASM workers.
*   **Precaching `core-project/` Static Bundle at Install**: Adds ~`11.5 MB` to initial PWA install alongside the preview core and fails `web/scripts/offline-contract.mjs#L22` preview separation guarantees; `NetworkFirst` + idle prefetch preserves lean first load and offline repeat sessions.

## Risks & Mitigations

| Risk | Severity | Mitigation |
|---|---|---|
| Synchronous callers in `ThreeProjectSurface` / UI race with async worker replies | High | Convert remaining sync callers to promise-queued `ProjectSessionSupervisor` transactions gated by generation + monotonic revision; test rapid edit/undo/open sequences in headless Chrome |
| Dual WASM (`libslic3r` + `orcaxr-project`) + cloned asset buffers OOM mobile browsers | High | Use `Transferable` zero-copy staging for one-owner import buffers, run `asset-rollback.benchmark.ts` + `startup-smoke.mjs` memory checks, and auto-evict stale checkpoints |
| `core/browser/project/orcaxr_core_bg.wasm` exceeds `12 MiB` ceiling (`~1.03 MiB` headroom today) | Medium | Isolate this cutover without new Rust modules; monitor `size:check` and `package-browser-core.mjs --project` in CI |
| Offline cold launch before online cache warm fails silently | Medium | Serve `core-project/*` `NetworkFirst`, idle-prefetch after boot, fall back to TS on miss, and display a visible degraded-mode banner |

## Non-Functional Requirements

*   **Startup & Parity**: Idle prefetch does not block initial workspace paint; every mutation committed under `ProjectSessionSupervisor` passes the same `testdata/cross-platform/` vector corpus as Android Rust and TS.
*   **WASM Binary Budget**: `core/browser/project/orcaxr_core_bg.wasm` stays `< 12,582,912` bytes (`12 MiB`) enforced by [`package-browser-core.mjs`](../../tools/cross-platform/package-browser-core.mjs#L124).

--------------------------------------------------------------------------------

## Detailed Implementation Plan

### Item 1: Concrete Worker Script & Asset Transfer Optimization
**Modify / Create**: `web/src/project/projectSession.worker.ts` (**Create**), [`web/src/project/ProjectSessionWorker.ts`](../../web/src/project/ProjectSessionWorker.ts), [`web/src/workspace/CanonicalWorkspaceController.ts`](../../web/src/workspace/CanonicalWorkspaceController.ts)
*   Implement `projectSession.worker.ts` bootstrapping `orcaxr-wasm` project module (`core/browser/project/orcaxr_core.js`) with SHA-256 manifest verification (`CORE_PROJECT_ASSET`), strict incarnation matching, and `consume`-safe WASM session handling (never calling `.free()` after consumed `open`/`effects`).
*   Update `SessionWorkerChannel.open` to avoid unnecessary `.slice()` copies when caller explicitly hands over single-owner buffers.

### Item 2: `CanonicalWorkspaceController` Default Routing, Fallback UI & PWA Policy
**Modify**: [`web/src/workspace/CanonicalWorkspaceController.ts`](../../web/src/workspace/CanonicalWorkspaceController.ts), [`web/src/workspace/OrcaWorkspace.ts`](../../web/src/workspace/OrcaWorkspace.ts), [`web/src/ui/dom/StartupStatus.ts`](../../web/src/ui/dom/StartupStatus.ts), [`web/vite.config.ts`](../../web/vite.config.ts), [`web/public/coi-serviceworker.js`](../../web/public/coi-serviceworker.js), [`web/scripts/offline-contract.mjs`](../../web/scripts/offline-contract.mjs), [`web/package.json`](../../web/package.json)
*   Switch default authority selection to Rust worker while honoring `?project-core=typescript`; catch worker/WASM boot errors once per launch, fall back to `LocalProjectSessionTransport`, and surface degraded status in `StartupStatus.ts`.
*   Add `NetworkFirst` runtime caching for `/core-project/` in `vite.config.ts`, update `offline-contract.mjs` checks, and add `--project` to `web/package.json` `core:verify`.

### Item 3: Unit, Mocked Worker & Headless Browser E2E Verification
**Modify / Create**: `web/src/project/__tests__/projectSessionSupervisor.test.ts` (**Create** or extend existing worker tests), [`web/scripts/startup-smoke.mjs`](../../web/scripts/startup-smoke.mjs), [`web/scripts/offline-smoke.mjs`](../../web/scripts/offline-smoke.mjs)
*   Add Node unit tests covering mocked worker crashes during in-flight exchange (`unknown outcome`, checkpoint recovery), generation/incarnation mismatch rejection, and `Transferable` buffer handling.
*   Verify Puppeteer browser tests (`startup-smoke.mjs`, `offline-smoke.mjs`) pass under default Rust WASM mode, `?project-core=typescript`, and simulated worker init failure fallback.

### Verification Status (Recorded 2026-11-29)

*   **Cross-Platform Core & Packaging**:
    *   `npm --prefix web run core:verify`: Verified `computation` (`c8f18f33b873`, `625328` B), `--printer` (`7ba0cac530e5`, `1945302` B), and `--project` (`b4130ce1ac51`, `11504595` B).
    *   `node --import ./web/node_modules/tsx/dist/loader.mjs tools/cross-platform/session-worker-recovery.mjs`: Passed (`states: 20, recoveries: 20, unknownOutcomes: 60, acknowledged: 60`).
*   **Unit, Authority & Bundle Gates (`web/`)**:
    *   `ProjectSessionBridge` implemented in `web/src/project/ProjectCoreAuthority.ts` alongside `projectSession.worker.ts`, `ProjectCoreBrowserWorker.ts`, `ProjectSessionWorker.ts` (`sync` / `reset`), `RustProjectSessionHost.ts` (`prepare` / `capture_guard` / `reset_document`), `FeatureInitializationRegistry.degrade`, and `NetworkFirst` `orcaxr-project-core` / `PROJECT_CORE_CACHE` rules.
    *   `npm run typecheck`, `npm run lint`, `npm run architecture:check`, `npm run security:check`, `npm run l10n:verify`, `npm run l10n:sweep`, `npm run build`, `npm run offline:check`, `npm run size:check` (`main=2324513` / `2350000` budget; `JS total=10861966` / `10950000` raised lazy ceiling): Passed.
    *   `npm run test:project` (`115/115` files + `bench:assets`), `npm run test:integration` (`5/5` files), and `npm run test:unit` (`319/319` files, including `session-supervisor.test.ts` `6/6`, `project/project-core-authority.test.ts` `4/4`, and `workspace/project-core-authority.test.ts` `1/1` against packaged `core/browser/project` WASM): Passed.
    *   Headless Chrome (`startup-smoke.mjs`, `offline-smoke.mjs`, `static-core-preview-smoke.mjs`, `e2e-smoke.mjs`): Passed default `rust-wasm`, `?project-core=typescript` opt-out (`0` `/core-project/` requests), simulated `503` degraded fallback + Retry recovery back to `rust-wasm`, offline reload on cached `rust-wasm`, and full E2E production journey under `rust-wasm`.
*   **Headset / Device Smoke Gates (Remain Unchecked Until Executed)**:
    *   - [ ] **WebXR Browser (`Galaxy XR` / Quest Browser)**: Verify default Rust worker session load, `.3mf` import/edit/undo/save, and WebXR startup latency without worker OOM.
