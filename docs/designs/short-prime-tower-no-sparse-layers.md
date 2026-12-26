# One-Click Clearance-Checked "Short Prime Tower (No Sparse Layers)"

*   **Author:** ignacio
*   **Status:** Draft
*   **Date:** 2026-12-25

--------------------------------------------------------------------------------

## Overview

Multi-material 3D prints often switch filaments on only a small fraction of their layers—for example, a tall PLA part that uses PETG or breakaway material for a single Easy-Release Support Interface under an upper overhang. By default, OrcaSlicer builds a full-height prime tower on every layer up to the final material switch, printing empty "sparse" layers that waste filament and print time.

Enabling `wipe_tower_no_sparse_layers` skips those empty layers so the prime tower grows only on layers that switch materials. On tall prints where fewer than 10–15% of layers switch materials, skipping hollow sparse walls cuts prime-tower height and sparse-layer extrusion roughly in proportion to the skipped layer count (excluding the fixed Layer 0 base and brim). Because the tower stays much shorter than the printed parts, the printer must drop the Z axis down to the tower height later in the print. Without safe toolpath sequencing and overhead clearance checks, that descent drives the printhead or X-gantry through tall parts on the bed.

This design adds a one-click, fail-closed **"Short Prime Tower (No Sparse Layers)"** control across OrcaXR's Web (DOM and WebXR), Android (2D and XR), MCP, and Voice surfaces for **Snapmaker U1** and **Elegoo Centauri Carbon**. Snapmaker U1 pairs it with Easy-Release Support Interface and manual multi-material prints; Elegoo Centauri Carbon receives protection for manual or imported single-extruder multi-material (SEMM) prints even though Easy-Release Support Interface remains U1-only. When a clear edge exists on the active plate, one click relocates the prime tower and enables the per-plate override in a single undoable step. When clearance, printer kinematics, print mode, engine patch capability, or sliced supports cannot be verified clear against the printer's clearance envelope, OrcaXR blocks activation, slicing, or G-code publication with structured diagnostics and single-action recovery choices.

--------------------------------------------------------------------------------

## The Problem

Users cannot safely enable `wipe_tower_no_sparse_layers` in OrcaXR today for four verified reasons:

1.  **Pinned engine Z-plunge and low-Z toolchange defects (`761718a5`):** Source inspection and browser slicing on OrcaXR's pinned Snapmaker OrcaSlicer `v2.3.5` engine confirmed seven distinct defects under `wipe_tower_no_sparse_layers = 1` that collectively affect Snapmaker U1 and Elegoo Centauri Carbon:
    *   On **Snapmaker U1** (where process presets enable `ooze_prevention = 1` and presets such as `Snapmaker PLA @U1` set `filament_multitool_ramming = 0`), toolchange emission drops Z to the low tower height *while still over the printed model* and *before* invoking toolchange G-code. Because U1's `change_filament_gcode` lifts only a relative `1.5 mm` (`G91; G1 Z1.5; G90`) before docking via `T<next>` and `SM_PRINT_PREEXTRUDE_FILAMENT`, the toolhead and gantry sweep across the bed at `Z = compacted_tower_z + 1.5 mm` through tall printed parts.
    *   U1's relative `G91; G1 Z1.5; G90` also triggers a Z-tracking parser bug (`get_last_z_from_gcode`) that misreads the relative `Z1.5` as absolute `Z = 1.5 mm`, corrupting writer Z state so a subsequent `Z = 1.5 mm` move can be silently elided.
    *   On **Elegoo Centauri Carbon**, `change_filament_gcode` lifts above `max_layer_z` and runs `M6211; T<next>` at the rear chute, but the engine then drops Z down to tower height *at the chute* before emitting the XY return travel to the tower—dragging the nozzle horizontally across the bed at low Z.
    *   On **both printers** (both non-Bambu Lab machines), the empty-tower check omits the Layer 0 exemption used by toolchanges, skipping Layer 0 (and its brim and solid base) whenever Layer 0 has no toolchange.
    *   Conversely, the wipe-tower generator's first-layer brim check fires a second time on compacted tower layer 1 whenever Layer 0 had no toolchange, extruding a `5 mm` brim in mid-air at `Z = 0.45 mm`.
    *   The wipe-tower generator computes default `"rib"` walls, `"cone"` walls, and brim chamfers from uncompacted full model height rather than compacted tower height.
    *   Final purge drops Z at model XY and exits at low Z before `PRINT_END`, compacted Z tracking omits `z_offset` and can double-advance on realigned toolchanges, and post-tower wiping is disabled whenever `z != current_z`.
2.  **Zero upstream clearance checking and unreliable profile metadata:** Upstream `libslic3r` performs no clearance check for `wipe_tower_no_sparse_layers`. Snapmaker U1 leaves `printer_structure` unset in the profile catalog, leaves `bed_exclude_area` at `["0x0"]` (missing its front start purge line; its rear toolchanger dock lies outside the printable bed at `Y > 271 mm` and is reached only during `T<next>`), and inherits an unverified generic `140 mm` lid clearance. On CoreXY machines, when the nozzle drops below tall parts by more than the gantry rod clearance (`27.5 mm` on U1; `36.0 mm` on Elegoo Centauri Carbon), the X-gantry beam sweeps the **entire X width** of the build plate inside the tower's Y-band.
3.  **Post-slice emergent obstacles (`tree(auto)` supports and brims):** Snapmaker U1 defaults to `support_type = "tree(auto)"`. Tree trunks and brims do not exist before slicing and can lean outward into the tower clearance zone depending on overhang height and branch angle after a plate passed pre-slice mesh checks. Checking only pre-slice geometry—or checking only at Send-to-Printer while allowing unsafe `.gcode` download and `.3mf` export—leaves a physical crash gap.
4.  **Multi-plate and UX friction:** `wipe_tower_no_sparse_layers` is project-scoped in desktop OrcaSlicer, so enabling it on a clear Plate 1 would affect a crowded Plate 2. A disabled toggle at the default corner provides no automatic relocation when moving the tower to another edge clears the gantry path.

--------------------------------------------------------------------------------

## Goals

*   **One-Click Clearance-Checked Activation:** Provide two idempotent actions in OrcaXR's central command registry (`ActionRegistry`)—one to relocate the tower and enable short-tower mode in a single undoable step, and one to disable it—surfaced as **"Short Prime Tower (No Sparse Layers)"** (indexed for `"no sparse layers"` and `"wipe_tower_no_sparse_layers"` in search and MCP).
*   **Per-Plate Isolation with Fail-Closed `.3mf` Export:** Store an optional per-plate override that inherits the project setting when unset, projects the active plate's effective value during single-plate slicing, preserves dual-core state-hash parity between the Rust project core and TypeScript fallback mirror, and writes `"0"` (logical-AND across plates with wipe towers enabled) to the global `.3mf` settings block with a compatibility warning whenever enabled plates disagree.
*   **Safe Engine Toolpaths Across All Supported Slicers:** Patch pinned Snapmaker OrcaSlicer `v2.3.5` to enforce high-Z toolchanges (`max_z + 2.0 mm` before toolchange and end-print macros), forced absolute Z restores after relative toolchange lifts, pure-vertical tower plunges and climbs (including soluble `PVA`/`BVOH` pre-toolchange merges), single Layer 0 base/brim generation, post-tower wipe-then-retract, and compacted wall geometry. Keep off-path output (`wipe_tower_no_sparse_layers = 0`) byte-identical after stripping timestamp/header comments across Browser WASM, Android native, and attested External Server CLI builds.
*   **Single Shared Rust Clearance Authority:** Consolidate conservative short-tower footprint bounds, height-stratified CoreXY clearance over a single bounded `1.0 mm` max-Z heightfield and 1D Y-row ceiling vector, asymmetric-ready hardware clearance parameters, and live drift diagnostics in shared Rust wired into both Web and Android slice preflight.
*   **Mandatory Slice-Admission Verification:** Run a standalone streaming UTF-8 causal 2.5D heightmap and 3-bucket macro verifier inline before publishing any slice where short prime tower is enabled, blocking unsafe publication, download, export, and Moonraker upload and binding the verdict to the G-code output hash.
*   **Target Printer Coverage & Fail-Closed Boundaries:** Support **Snapmaker U1** and **Elegoo Centauri Carbon** via an allowlisted CoreXY kinematic table. Fail closed on unallowlisted or custom printers, customized mid-print G-code hooks, plates exceeding the safe-Z height ceiling, degraded TypeScript fallback mode (`?project-core=typescript`), unpatched external CLI servers, and imported `.3mf` projects arriving with `wipe_tower_no_sparse_layers = 1` on unsafe plates.
*   **Actionable Diagnostics & Easy-Release Integration:** Preserve structural tower filament when paired with Easy-Release Support Interface, display a synchronized shortcut chip inside Easy-Release settings, show a progressive-disclosure 3D clearance envelope on hover, drag, unavailable inspection, or collision reveal, and keep unavailable states interactive across touch, XR, and Voice with offending part names and millimeter deficits.

--------------------------------------------------------------------------------

## Non-Goals

*   **FullSpectrum (`MixedFilament` / `dithering_local_z_infill` / Local-Z):** Hard-blocked in preflight (OrcaXR's virtual pigment-mixing feature switches tools on nearly every layer and its Local-Z path bypasses compacted tower Z).
*   **Incompatible Print Modes:** `print_sequence == "by object"`, `spiral_mode == 1`, `timelapse_type == "smooth"`, adaptive/variable layer heights, `single_extruder_multi_material_priming == 1`, non-zero `extruder_offset`, `raft_layers > 0`, `independent_support_layer_height == 1` when supports are enabled, and multi-layer draft shields or tall skirts (`skirt_loops > 0 && skirt_height > 1`) are hard-blocked in preflight.
*   **Pre-Slice Support-Blocker Injection:** Deferred from v1 (see Alternative H and Future Improvements); v1 relies on overhang-aware tower placement plus mandatory post-slice verification.
*   **Post-Slice Support Ghost Persistence:** Deferred from v1; blocked slices render the 3D violation witness marker rather than persisting stale support meshes across layout edits.
*   **Unallowlisted Third-Party or Non-CoreXY Printers:** Bed-slingers, deltas, and custom machines without measured kinematic envelopes fail closed in v1.
*   **Sidecar-Less / Third-Party Imported `.gcode` Verification:** Deferred from v1 (see Future Improvements). Scoping the causal verifier strictly to OrcaXR-sliced plates where short prime tower is enabled avoids false-blocking ordinary single-material imported `.gcode` uploads and avoids requiring out-of-band printer identification.
*   **Piecewise / Bounded-Lag Sparse Layers:** Inserting sparse catch-up layers only across specific tall-part Z intervals is deferred beyond v1.
*   **TypeScript Clearance Math Duplication or a 5th WASM Package:** Clearance planning stays in the existing Rust project core (`core-project`) and causal G-code verification stays in the existing Rust G-code core (`core`); degraded TypeScript mode fails closed rather than duplicating geometry math.
*   **New Standalone MCP Tools or Custom Voice Grammars:** Expose capability and structured diagnostics through existing `ActionRegistry`, settings, and slice/print workflow surfaces.
*   **Closing Physical Hardware Qualification Without Machine Runs:** Real-machine measurement and dry-run qualification on Snapmaker U1 and Elegoo Centauri Carbon remain outside CI scope (see Hardware Qualification Gate in Non-Functional Requirements).

--------------------------------------------------------------------------------

## Open Questions

None. All architectural choices for v1 are resolved; physical hardware measurements and dry-run tests are tracked as an explicit release gate in [Non-Functional Requirements](#non-functional-requirements) and [Verification Plan](#verification-plan).

--------------------------------------------------------------------------------

## Critical User Journeys (CUJs)

### CUJ 1: One-Click Safe Enablement with Automatic Tower Relocation (Snapmaker U1 + Easy-Release Support Interface)

*   **Given:** A Snapmaker U1 plate (`270×270 mm`, bed `Y = 1..271 mm`) holds a `60 mm` tall PLA model in the rear half (`Y = 160..240 mm`) with an upper overhang using Easy-Release Support Interface (PETG interface on layers 240–252, structural PLA locked as the prime tower filament). The default prime tower sits in the rear Y-band beside the tall model, while the front-left corner Y-band (`Y = 6..129 mm`) is clear of parts taller than `26.5 mm`.
*   **When:** The user activates **"Short Prime Tower (No Sparse Layers)"** in the Prime Tower panel or activates the synchronized shortcut chip inside Easy-Release Support Interface.
*   **Then:**
    1.  The Rust clearance planner evaluates the `1.0 mm` mesh heightfield against the Snapmaker U1 CoreXY clearance envelope, respects the front start purge line (`X = 85..185 mm, Y = 0..6 mm`), and picks a front-left corner placement.
    2.  A single atomic undoable command batch relocates the prime tower (preserving structural tower filament), enables the plate's short-tower override, and sets `independent_support_layer_height` to `"0"` if supports are enabled and it was unset or enabled.
    3.  Pressing **Undo** reverts the tower position, the short-tower override, and any companion setting change together in one step.
    4.  On **Slice**, patched `libslic3r` emits a single Layer 0 base and brim, compacted `"rib"` layers, and high-Z (`max_z + 2.0 mm`) toolchanges; the streaming verifier confirms causal 2.5D and macro clearance before publishing G-code.
    5.  If Easy-Release Support Interface is applied on a crowded plate where short-tower clearance fails, Easy-Release still succeeds and preserves structural tower filament while the synchronized shortcut chip stays interactive and shows `"Needs Room"` or `"Blocked"`.

### CUJ 2: Geometrically Impossible Plate (Fail-Closed with Actionable Diagnostics)

*   **Given:** A Snapmaker U1 plate contains two `80 mm` tall parts spanning both the front and rear Y-bands (or a tall centered part exceeding the v1 conservative symmetric clearance strip) so no legal tower position keeps the overhead X-gantry clear.
*   **When:** The user views or activates **"Short Prime Tower (No Sparse Layers)"** on Web DOM, Android 2D touch, WebXR/Android XR, or via Voice/MCP.
*   **Then:**
    1.  Activation is blocked (never silently enabled and never left as a non-interactive disabled control).
    2.  Activating or querying the control opens a 3-part layout: headline, 1-line cause naming offending part(s) (for example, `"Bracket_A (80 mm) blocks overhead gantry path — needs 18 mm more clearance"`), and single-action guidance. It also highlights the 3D clearance envelope and safe-height ceiling plane in the viewport and returns structured JSON diagnostics (`reasonCode`, `plateId`, `blockingObjectIds`, `clearanceDeficitMm`) to MCP and Voice callers.

### CUJ 3: Multi-Plate Project Isolation

*   **Given:** A 2-plate project on Snapmaker U1 has a clear Plate 1 (two materials) and a densely packed Plate 2 (tall parts across the whole bed).
*   **When:** The user enables **"Short Prime Tower (No Sparse Layers)"** on Plate 1, slices Plate 1, slices Plate 2, and saves the project as `.3mf`.
*   **Then:**
    1.  Plate 1 enables its per-plate short-tower override and slices with a short prime tower.
    2.  Plate 2 leaves its override unset (resolving to `false`), is unaffected by Plate 1, and slices with a standard full-height tower.
    3.  Saving the `.3mf` preserves both per-plate states in the OrcaXR extension, writes `"0"` (fail-closed logical-AND across plates with wipe towers enabled) to global `Metadata/project_settings.config` so desktop OrcaSlicer does not enable `wipe_tower_no_sparse_layers` on Plate 2, and emits a compatibility warning.

### CUJ 4: Live Layout Edit Breaks Clearance After Enabling

*   **Given:** Plate 1 has **"Short Prime Tower (No Sparse Layers)"** enabled and verified.
*   **When:** The user scales a short part from `20 mm` to `55 mm` inside the tower's gantry Y-band, or drags a tall part or the prime tower into the clearance envelope.
*   **Then:**
    1.  During tower drag, the host translates the 3D clearance envelope visually at frame rate with high-contrast boundary strokes, a safe-height ceiling indicator, and live clearance feedback (never relying on color alone).
    2.  On commit (or debounced pose update), the Rust evaluator transitions status to `enabledBlocked` or `enabledNeedsRelocation` and shows a non-modal status badge (`"Short Prime Tower Blocked — Clearance Lost"`) naming the offending part and distance; the plate's short-tower override is not silently disabled.
    3.  Attempting to **Slice** blocks at preflight with single-action recovery options: **Auto-Move Tower** (when another clear edge exists), **Show Collision**, or **Switch to Full-Height Tower**.

### CUJ 5: Post-Slice `tree(auto)` Support Intrusion Caught at Slice Admission

*   **Given:** A plate passes pre-slice checks with `support_type = "tree(auto)"`, but an unavoidable overhang forces a sliced tree branch or brim into the toolhead shroud envelope or above-`H_rod` gantry Y-band.
*   **When:** Slicing finishes in Browser WASM, Android native `libslic3r`, or an attested External CLI Server.
*   **Then:**
    1.  The streaming G-code verifier catches the collision inline at slice-result admission before publication.
    2.  G-code publication, `.gcode` download, `.3mf` slice export, and Moonraker print send are all blocked (non-retryable), and the verdict records `status: "blocked"` with witness coordinates (`nozzleXyzMm`, `obstacleXyzMm`, `failureMode`).
    3.  The UI highlights the clearance envelope and 3D violation witness marker and offers two single-action recovery choices: **Try Another Corner & Re-Slice** (appending the blocked corner to `excludedCorners`, up to 4 corners, so retries cannot ping-pong between two blocked corners; if no clear corner remains, focusing the tower gizmo) or **Use Full-Height Prime Tower**.

### CUJ 6: Imported `.3mf`, Unallowlisted Printer, Degraded Fallback, or Unpatched External CLI Server

*   **Given:** A user opens a foreign desktop `.3mf` that already has `wipe_tower_no_sparse_layers = 1` on a crowded plate, switches to an unallowlisted custom printer, edits one of the 9 guarded G-code hooks, runs in `?project-core=typescript` fallback mode, or targets an external CLI server that does not attest the patched engine manifest.
*   **When:** The user inspects the plate or tries to slice.
*   **Then:**
    1.  Opening the foreign `.3mf` preserves authored settings untouched (no silent mutation on load), while live preflight flags the specific blocker and blocks slicing until the user approves an explicit repair action.
    2.  Unallowlisted printers, edited G-code hooks, degraded TypeScript fallback, and unpatched external CLI servers all fail closed with distinct reason codes and messages rather than misreporting a bed-space error.
    3.  Standard prints where `wipe_tower_no_sparse_layers` is disabled (`effective_no_sparse_layers == false`) continue slicing and uploading normally without invoking the short-tower verifier.

### CUJ 7: Elegoo Centauri Carbon SEMM Multi-Material Print with Arc Fitting

*   **Given:** An Elegoo Centauri Carbon (`256×256 mm`, SEMM, `enable_arc_fitting = 1`, `bed_exclude_area = [246..256 × 0..20 mm]`, shroud radius `68.0 mm`, gantry rod clearance `36.0 mm`) plate holds a `70 mm` tall multi-color part in the front half (`Y = 10..115 mm`), clear of the rear gantry band.
*   **When:** The user enables **"Short Prime Tower (No Sparse Layers)"** and slices.
*   **Then:**
    1.  Auto-placement respects the front-right bed exclude rectangle and start purge/PA lines (`X = 0..180 mm, Y = 0..6 mm`; `X = 0..6 mm, Y = 0..102 mm`) and places the tower in the rear half.
    2.  Patched `libslic3r` keeps Z at `max_z + 2.0 mm` across `M6211; T<next>` and throughout the XY return travel from the rear chute to the tower before plunging vertically onto the tower.
    3.  The streaming G-code verifier parses both linear (`G0`/`G1`) and arc (`G2`/`G3`) moves and confirms macro-safe Z and 2.5D clearance before publishing the printable G-code.

--------------------------------------------------------------------------------

## Technical Plan (Architecture)

### System Data Flow & Trust Boundaries

The architecture keeps **all clearance geometry, auto-placement, preflight gating, and slicer-independent G-code verification in shared Rust** (`orcaxr-project` and `orcaxr-gcode`). C++ changes in pinned Snapmaker OrcaSlicer `v2.3.5` stay printer-envelope-agnostic and fix only safe Z-sequencing, Layer 0 preservation, and compacted tower wall geometry.

```text
+-------------------------------------------------------------------------+
| Web DOM / WebXR (UIKit 1.0.74) / Android 2D & XR / Existing MCP & Voice |
|   (2 ActionRegistry actions; TS fallback fails closed)                  |
+------------------------------------+------------------------------------+
                                     | Wire commands & queries (orcaxr-contracts)
                                     v
+-------------------------------------------------------------------------+
| orcaxr-project (Shared Rust Authority: core-project WASM + Android JNI) |
|  1. Optional per-plate no_sparse_layers override (mirrored in TS)       |
|  2. Allowlisted CoreXY Kinematic Table (U1, Elegoo CC; 9-hook policy)   |
|  3. Conservative Short-Tower Footprint + Single 1.0 mm Max-Z Heightfield|
|  4. Perimeter + 0/90 deg Auto-Placer (excludedCorners + overhang score) |
|  5. Shared Preflight Policy (composed into Web & Android preflight)     |
|  6. Symmetric BBS .3mf export (single-plate effective; multi-plate AND) |
+------------------------------------+------------------------------------+
                                     | Single-plate 3MF + Pinned Engine Check
                                     | (safe-no-sparse-tower across WASM/CLI/JNI)
                                     v
+-------------------------------------------------------------------------+
| Patched libslic3r v2.3.5 (Browser WASM / Android Native / Attested CLI) |
|  - Off path (no_sparse_layers == 0): timestamp-normalized byte-identical|
|  - On path: 3-branch safe Z-sequencing (max_z + 2.0 mm before macros &  |
|    end-print), forced Z restore after G90, pure-vertical plunge/climb,  |
|    single Layer 0 base/brim, compacted walls, provenance marker         |
+------------------------------------+------------------------------------+
                                     | Raw UTF-8 G-code Stream (only when enabled)
                                     v
+-------------------------------------------------------------------------+
| orcaxr-gcode::ShortTowerVerifier (Standalone Streaming UTF-8 Gate)      |
|  - Zero-alloc &[u8] scanner + arc math + G90/G91/M82/M83/G92            |
|  - 1.0 mm causal heightmap + 1D gantry Y-vec (~286 KiB fixed buffers)   |
|  - O(1) Z-monotonic fast path; 3-bucket macro policy (+2.0 mm barrier,  |
|    unknown macros fail closed); 0.5 mm descent trigger; Layer-0 check   |
|  - Verdict bound to SlicePlateResult (Web) / binding.gcodeOutputHash    |
|    in orcaxr.slice-output sidecar (Android)                             |
+-------------------+---------------------------------+-------------------+
                    | status == "passed"              | status != "passed"
                    v                                 v
        Publish / Preview / Download /      Non-retryable block on publish,
        Export / Moonraker Print Send       download, export, and send;
                                            3D witness + 2 recovery actions
```

### 1. Canonical Data Model, Per-Plate Scope & `.3mf` Serialization

*   **Schema-1 Optional Field:** OrcaXR's persisted project graph (`Schema-1`) gains an optional boolean `no_sparse_layers` (`noSparseLayers` in JSON/TypeScript) on the per-plate wipe-tower record. Mirroring this field in TypeScript keeps dual-core `semanticHash` parity (the FNV-1a state hash compared between Rust `core-project` and TypeScript `LocalProjectSessionTransport`) identical across all three states (`undefined`, `false`, `true`).
*   **Three-State Patch Semantics (`PatchFlag`):** Updating a plate's wipe tower uses a three-state patch (`keep`, `clear`, `value: bool`) matching OrcaXR's existing patch union pattern. Legacy callers (such as dragging the tower or Easy-Release placement) send `keep` so they never overwrite an existing short-tower setting; disabling sends `value: false` (explicitly overriding an inherited project `"1"`); clearing resets to `None` (inherit).
*   **Effective Resolution & Back-Compat:**
    ```text
    effective_no_sparse_layers(state, plate) =
        plate.wipe_tower.and_then(|t| t.no_sparse_layers)
            .unwrap_or_else(|| truthy_flag(state.config["wipe_tower_no_sparse_layers"]))
    ```
    *   `None` inherits project `state.config["wipe_tower_no_sparse_layers"]`, preserving imported foreign `.3mf` files verbatim on load without mutating authored state.
    *   Duplicating a plate clones its wipe-tower override automatically.
*   **Symmetric Fail-Closed BBS `.3mf` Serialization:**
    *   Single-plate slice projection writes plate 0's effective `wipe_tower_no_sparse_layers` (`"1"` or `"0"`) into global `Metadata/project_settings.config`.
    *   On multi-plate saves, "enabled plates" means plates with `plate.wipe_tower.enabled == true`. Both Rust and TypeScript serializers write `"1"` to global `Metadata/project_settings.config` if and only if at least one plate has its wipe tower enabled and every such plate resolves to `effective_no_sparse_layers == true`. Otherwise both serializers explicitly write `"0"` (never returning early and leaving a stale `"1"` from `state.config`) and emit a compatibility warning whenever enabled plates disagree, while preserving per-plate overrides in the OrcaXR extension.
    *   `wipe_tower_no_sparse_layers` remains strictly in OrcaXR's generated project-scope key list (`PROJECT_KEYS`, generated from pinned OrcaSlicer definitions); `plate.config` does not store it and scope tables are never hand-edited.

### 2. Allowlisted CoreXY Kinematic Table, Conservative Footprint & Single Heightfield Planner

*   **Rust-Owned Short-Tower Footprint:** Keep conservative short-tower footprint math solely in shared Rust (zero TypeScript clearance math duplication). Account for: (a) applying `cone_angle_margin` only when `wipe_tower_wall_type == "cone"` (never on Snapmaker U1's default `"rib"`), (b) conservative depth from `prime_volume`/`flush_volumes_matrix` and active tool count, (c) `wtwRib` squaring (`align_ceil(sqrt(depth * width), perimeter_width)`) plus diagonal ear protrusion (`wipe_tower_rib_width` and `wipe_tower_extra_rib_length`) and `prime_tower_brim_width`, and (d) `wipe_tower_rotation_angle` (`R(alpha) * local_rect + origin`) in both clearance checks and the 3D tower ghost.
*   **Allowlisted Per-Printer Kinematic Table (`ClearanceEnvelope`):** Never gate CoreXY clearance on `printer_structure == "corexy"` (Snapmaker U1 leaves `printer_structure` unset in the catalog). Match canonical `printer_model` / bundled machine preset lineage **and** validate that `printable_area` fits inside `bed_rect_mm`, `printable_height` does not exceed the allowlisted height, and `gcode_flavor == "klipper"` (preventing spoofed `printer_model` strings on foreign `.3mf` files from passing). Parameterize `ClearanceEnvelope` from v1 with asymmetric directional fields so physical caliper measurements replace conservative symmetric defaults with zero schema churn:

    | Parameter | Snapmaker U1 (`0.2/0.4/0.6/0.8`) | Elegoo Centauri Carbon (`0.2/0.4/0.6/0.8`) |
    | --- | --- | --- |
    | `bed_rect_mm` (`[x0, y0, x1, y1]`) | `[0.5, 1.0, 270.5, 271.0]` | `[0.0, 0.0, 256.0, 256.0]` |
    | `max_safe_z_mm` (preflight ceiling before `z_offset`) | `266.5` (`270.05 - 2.0` safe-Z `- 1.5` U1 relative lift) | `254.0` (`256.0 - 2.0` safe-Z) |
    | `shroud_extents_mm` (`[-x, +x, -y, +y]`) | `[72.5, 72.5, 72.5, 72.5]` (conservative symmetric pending measurement) | `[68.0, 68.0, 68.0, 68.0]` (from `extruder_clearance_max_radius`, pending measurement) |
    | `gantry_rod_clearance_mm` (`H_rod`) | `27.5` | `36.0` |
    | `gantry_y_band_mm` (`[-y, +y]`) | `[72.5, 72.5]` (pending measurement) | `[68.0, 68.0]` (pending measurement) |
    | `dock_macro_safe_z_margin_mm` | `2.0` | `2.0` |
    | `start_purge_keepouts_mm` | `[[85.0, 0.0, 185.0, 6.0]]` | `[[0.0, 0.0, 180.0, 6.0], [0.0, 0.0, 6.0, 102.0]]` |
    | `bed_exclude_rects_mm` | `[]` (rear tool dock sits outside bed at `Y > 271 mm`) | `[[246.0, 0.0, 256.0, 20.0]]` |
    | `custom_gcode_policy` | All 9 guarded G-code hooks match generated bundled U1 hash set; `state.custom_gcode` empty | All 9 guarded G-code hooks match generated bundled Elegoo CC hash set; `state.custom_gcode` empty |

    *   **Fail-Closed Hook & Printer Policy:** Unallowlisted or mismatched printer specs return `unavailableUnverifiedPrinter`. Pre-slice validation checks all **9 G-code hooks** (`machine_start_gcode`, `machine_end_gcode`, `change_filament_gcode`, `before_layer_change_gcode`, `layer_change_gcode`, `filament_start_gcode`, `filament_end_gcode`, `time_lapse_gcode`, `change_extrusion_role_gcode`) against a **generated per-printer hash set** derived from bundled machine (`0.2/0.4/0.6/0.8` nozzles, whitespace-normalized) and filament presets, and requires empty `state.custom_gcode`. Any divergence returns `unavailableCustomToolchangeGcode`.
*   **Single `1.0 mm` Max-Z Heightfield Engine:**
    *   Rasterize printable `Model` volumes (excluding support blockers/enforcers/negative parts) into one bounded `1.0 mm × 1.0 mm` plate-space max-Z grid plus a `1D` Y-row max-Z vector (`row_max_z`) using OrcaXR's deterministic V8-exact math layer (`js_math`) and shared mesh-decode/transform helpers.
    *   **Layer-0-Only Brim & Skirt Dilation:** When object brim, manual brim ears, or a 1-layer skirt are enabled, dilate only the Layer-0 bed-contact footprint outward by `brim_width + brim_object_gap` (or skirt offset) at height `initial_layer_print_height`. This expands Tier 1 local clearance without falsely widening tall upper geometry into Tier 2's overhead gantry band.
    *   **Interactive Drag Behavior:** During tower drag, hosts translate the 3D clearance envelope visually in O(1) without a custom drag-session protocol, then evaluate on commit or debounced pose. If profiling shows repeated evaluations on the same static plate need acceleration, `ProjectSession` may keep an internal self-invalidating single-entry `(plate_id, geometry_hash)` cache.
    *   **Two-Tier Clearance Rules (`z_margin = 1.0 mm`, rotated tower footprint `T = [tx0, ty0, tx1, ty1]`):**
        1.  **Bed, Keep-Outs & Max-Z Ceiling:** `T` stays strictly inside `bed_rect_mm`, disjoint from `bed_exclude_rects_mm` and `start_purge_keepouts_mm`, and the plate's maximum printable height satisfies `plate_max_z <= max_safe_z_mm - max(0.0, z_offset)`.
        2.  **Tier 1 — Local Toolhead Shroud Box:** No occupied model/brim cell (`height > 0`) may intersect `[tx0 - shroud_neg_x - 1.0, ty0 - shroud_neg_y - 1.0, tx1 + shroud_pos_x + 1.0, ty1 + shroud_pos_y + 1.0]`.
        3.  **Tier 2 — CoreXY Full-X Gantry Beam Sweep:** Across the full X span `[bed.min_x, bed.max_x]` and `y ∈ [ty0 - gantry_neg_y, ty1 + gantry_pos_y]`, every cell must satisfy `row_max_z[y] <= gantry_rod_clearance_mm - z_margin`. Parts below `gantry_rod_clearance_mm - z_margin` remain legal underneath the gantry outside Tier 1.
*   **Auto-Placement Solver:**
    *   Compute feasible Y-intervals where `row_max_z[y] <= gantry_rod_clearance_mm - z_margin`, then sweep legal `(x, y)` coordinates along bed edges (`5.0 mm` steps + exact corners) at `0°` and `90°` rotations while skipping any corners listed in `excludedCorners` (up to 4 corners for CUJ 5 retry stability).
    *   Rank feasible candidates lexicographically in `5.0 mm` quantized buckets (`floor(metric_mm / 5.0)` so minor millimeter noise does not override secondary criteria): (1) minimum Tier 1 shroud clearance, (2) minimum Tier 2 gantry Y-margin, (3) minimum distance to downward overhang cells (facets whose downward normal angle from horizontal is less than `support_threshold_angle`, defaulting to `45°`, i.e., `nz < -cos(threshold_rad)` at `Z > initial_layer_print_height`), and (4) current-corner preference / deterministic back-left tie-breaker.
    *   Preserve existing `WipeTowerState.filament_id` so Easy-Release Support Interface keeps structural filament on the outer tower shell.
*   **Shared Precondition Policy & Two-Stage Wire API:**
    *   Share one precondition validator across preflight, Easy-Release, and short-tower planning: hard-block FullSpectrum, `print_sequence == "by object"`, `spiral_mode == 1`, `timelapse_type == "smooth"`, adaptive/variable layer heights, `use_relative_e_distances == 0` (compacted tower prime moves rely on relative extrusion deltas so skipped layers do not desynchronize E-axis state), `single_extruder_multi_material_priming == 1`, non-zero `extruder_offset`, `raft_layers > 0`, multi-layer skirts (`skirt_loops > 0 && skirt_height > 1`), draft shields (`draft_shield != "disabled"`), and plates using `< 2` physical filaments. Enforce `independent_support_layer_height == 0` **only when supports are enabled** at Project or Object scope, and have `planEnable` atomically write `independent_support_layer_height = "0"` when needed so default U1 and Elegoo Centauri Carbon profiles enable cleanly.
    *   Expose a two-stage request/reply interface (`evaluate`, `planEnable`, `planDisable`) guarded by revision and state-hash checks (`SettingsGuard`). `evaluate` distinguishes pre-enable states (`available`, `availableWithRelocation`, `blocked`) from post-enable drift states (`enabledSafe`, `enabledNeedsRelocation`, `enabledBlocked`) and unavailable states (`notNeededSingleMaterial`, `unavailableUnverifiedPrinter`, `unavailableCustomToolchangeGcode`, `unavailableIncompatibleMode`). `planEnable` and `planDisable` return an atomic single-undo command batch.
    *   Compose short-tower preflight inside the existing async slice preflight port on Web (failing closed in `?project-core=typescript`) and inside native Rust preflight on Android, keeping all new preflight issue codes silent when `effective_no_sparse_layers == false` so existing preflight golden vectors stay unchanged.

### 3. Scoped C++ Engine Patch (Pinned Snapmaker OrcaSlicer `v2.3.5`)

All C++ changes are envelope-agnostic and gated on `wipe_tower_no_sparse_layers` so **`wipe_tower_no_sparse_layers == 0` emits timestamp-normalized byte-identical G-code** to OrcaXR's current pinned engine build across all 11 canonical reference fixtures ([native-slice-fixtures.md](../engineering/native-slice-fixtures.md)) and Wave Overhangs.

*   **Uniform High-Z Safe Margin (`+2.0 mm`) & Forced Z Restore:** Whenever `wipe_tower_no_sparse_layers` is active, compute `safe_z = max(current_z, max_layer_z) + 2.0 mm`, clear pending layer-change Z lifts, and enforce vertical-only Z plunges and climbs inside the tower footprint (suppressing diagonal/spiral `Auto Lift` transitions on tower entry/exit and verifying `ooze_prevention` never drops Z below `safe_z`). Fix/bypass relative-Z misparsing in `get_last_z_from_gcode` under `no_sparse_layers` and force absolute Z emission after `G90` on every post-toolchange Z move so relative toolchange lifts cannot corrupt tracked writer Z.
*   **3-Branch Toolchange Sequencing:**
    1.  **No toolchange or final purge:** Travel XY to tower at `safe_z`, plunge vertically to tower `z`, extrude, perform post-tower wipe then retract, and climb vertically back to `safe_z`.
    2.  **Toolchange without pre-toolchange tower extrusion:** Detect actual `E > 0` extrusion preceding the toolchange placeholder (never relying on `single_extruder_multi_material`, which misclassifies Elegoo Centauri Carbon). Lift to `safe_z`, execute the toolchange hook strictly at `safe_z`, travel XY back to the tower at `safe_z`, plunge vertically to tower `z`, extrude prime/wipe, wipe then retract, and climb vertically to `safe_z`.
    3.  **Toolchange with pre-toolchange tower extrusion (ramming or soluble `PVA`/`BVOH` merged layer finishes):** Travel XY to tower at `safe_z`, plunge vertically to `z`, emit pre-toolchange extrusions, climb vertically back to `safe_z` (syncing writer Z before the toolchange hook), execute the toolchange hook at `safe_z`, travel XY back to tower at `safe_z`, plunge vertically to `z`, emit post-toolchange extrusions, wipe then retract, and climb back to `safe_z`.
*   **Single Layer 0 Base/Brim, Monotonic Z & Safe Finalize:** Preserve Layer 0 base/brim on non-Bambu Lab printers (which already handle Layer 0 separately and remain unallowlisted in v1); gate first-layer brim generation strictly on actual Layer 0 so compacted layer 1 never prints a second mid-air brim when Layer 0 had no toolchange; advance compacted Z monotonically at most once per layer with `z_offset`; skip empty final plunges and lift to `Z >= max(current_z, max_layer_z) + 2.0 mm` before end-print G-code even when the final plunge is skipped.
*   **Compacted Wall & Chamfer Geometry:** Compute `"rib"` walls (clamping against height inversion), `"cone"` walls, and brim chamfers from compacted tower height and printed tower layer count.
*   **Provenance Marker Outside `HEADER_BLOCK`:** Emit a single-line comment `; ORCAXR_SHORT_PRIME_TOWER_V1 transitions=<N> compacted_z=<Z>` immediately before `; CONFIG_BLOCK_START` (never inside `; HEADER_BLOCK_START ... ; HEADER_BLOCK_END`, which Snapmaker U1 firmware rejects as `"Invalid gcode"`), omitted when `wipe_tower_no_sparse_layers == 0`.
*   **Three-Target Build & Pinned Provenance:** Ship identical C++ patch hunks in the external CLI patch set (pinned alongside `0001–0004` in `cliPatches`) and the browser/Android WASM port diff (verified by a mechanical hunk-equivalence check). Add `'safe-no-sparse-tower'` to both `features.wasm` and `features.cli` in the pinned engine provenance manifest, and bind Android local `:engine` builds to the same pinned diff and provenance manifest so static capability checks stay uniform across all three engines with zero attestation wire breaks.

### 4. Standalone Streaming UTF-8 Causal 2.5D Verifier & Admission Gate

Ship **one** standalone streaming UTF-8 verifier (`ShortTowerVerifier`) in `orcaxr-gcode` that runs **strictly when `effective_no_sparse_layers == true`**, leaving the preview parser untouched and keeping `orcaxr-gcode` free of `orcaxr-contracts` dependencies via a self-contained numeric JSON `ClearanceEnvelope` DTO (including `expectedTowerRectMm`).

*   **Zero-Allocation `&[u8]` Scanner & Exact Tag Matching:** Scan raw UTF-8 byte slices line-by-line (skipping `; thumbnail` base64 blocks), reuse `orcaxr-gcode`'s pure `f64` arc math for `G2`/`G3`, and track modal state (`G90`/`G91`, `M82`/`M83`, `G92`, `G20`/`G21`, `G10`/`G11`). Match both `libslic3r` compatible tags (`;LAYER_CHANGE`, `;TYPE:Prime tower`, no space after `;`) and BBL tags (`; CHANGE_LAYER`, `; FEATURE: Prime tower`), plus `;WIPE_START`..`;WIPE_END`.
*   **Layer-0 Boundary, Bounded Exemptions & Fail-Closed Markers:** Trigger causal heightmap rasterization and verification rules from the first in-bed non-purge extrusion (excluding only `Z <= 1.0 mm` inside `start_purge_keepouts_mm`), recognizing that `;LAYER_CHANGE` #1 precedes Layer 0 itself. Bound `;TYPE:Prime tower` exemptions strictly to moves inside `expectedTowerRectMm`. Fail closed if layer markers are absent (`missingLayerMarkers`), if a `;TYPE:Prime tower` block is never closed before non-tower moves (`unclosedPrimeTower`), or if any Layer-0 non-tower extrusion (including support brims) overlaps `expectedTowerRectMm` (`layerZeroFootprintOverlap`).
*   **Bounded Spatial Structures (`< 2 MiB` RAM budget):**
    *   `1.0 mm` fine causal heightmap `non_tower_z` over `bed_rect_mm` (`~285 KiB` on U1, hard cap `262,144` cells), rasterizing post-Layer-0 non-tower extrusions dilated by `0.5 * line_width + 0.71 mm`.
    *   `1D` Y-row max-Z vector `row_max_z` (`~1.1 KiB`; combined fixed buffers `~286 KiB`, no coarse pyramid needed because the O(1) Z-monotonic fast path skips >99% of moves).
    *   O(1) Z-monotonic fast path skipping spatial checks whenever `min(z_start, z_end) >= global_max_non_tower_z - 0.5 mm`.
    *   Out-of-`bed_rect_mm` coordinates: Layer-0 start-purge extrusions outside `bed_rect_mm` are ignored without expanding grid memory; post-Layer-0 travels outside `bed_rect_mm` still test the portion of their shroud box and gantry Y-band overlapping in-bed cells.
*   **Five Fail-Closed Verification Rules:**
    1.  **3-Bucket Macro Safe-Z Barrier (after first in-bed non-purge extrusion):**
        *   *Stationary Allowlist:* Standard non-motion modal, extrusion, speed, fan, temperature, status, object-exclusion, and in-place frame commands (`M73`, `M82`/`M83`/`M84`, `M104`/`M106`/`M107`/`M109`/`M140`/`M190`, `M201`/`M203`/`M204`/`M205`/`M220 B`/`M220 R`/`M221`/`M400`/`M486`/`M566`, `M749`, `G4`, `G10`/`G11`, `G20`/`G21`, `G90`/`G91`, `G92 E...` — **forbidding `G92 X/Y/Z`** — `SET_PRESSURE_ADVANCE`, `SET_VELOCITY_LIMIT`, `SET_PRINT_STATS_INFO`, `EXCLUDE_OBJECT_*`, `TIMELAPSE_TAKE_FRAME`, `TIMELAPSE_STOP`, `DEFECT_DETECTION_DETECT`).
        *   *Audited High-Z Barrier Macros:* `T<n>`, `SM_PRINT_PREEXTRUDE_FILAMENT` (and audited bundled `SM_PRINT_*`), `M6211`, `PRINT_END`, `G28`, `M600`. Require `current_z >= global_max_non_tower_z + 2.0 mm`, mark `x_known = false` and `y_known = false` independently until explicit absolute XY moves restore them (descending while either axis is unknown fails closed with `lowZUnknownXy`), and mark `z_known = false` on Z-mutating macros (`G28`, `M600`) until an explicit absolute Z move restores it.
        *   *Unknown Macros:* Any unrecognized macro or `G92 X/Y/Z` unconditionally fails closed (`unknownOpaqueMacro`).
    2.  **Layer-0 Footprint Disjointness:** Non-tower extrusions on Layer 0 (outside `start_purge_keepouts_mm`) must not overlap `expectedTowerRectMm` (`layerZeroFootprintOverlap`).
    3.  **Toolhead Shroud Swept Volume:** On any segment or arc dipping below `global_max_non_tower_z - 0.5 mm` after Layer 0 (avoiding false positives on `0.20 mm` support top-Z distances and scarf seams), sample at `<= 1.0 mm` intervals (capped at `4,096` samples/segment → `unverifiable`) and assert every non-tower cell inside the asymmetric `shroud_extents_mm` box satisfies `non_tower_z <= z_sample + 0.05 mm`.
    4.  **CoreXY X-Gantry Beam Sweep:** At each low-Z sample, assert `max(row_max_z[y]) <= z_sample + gantry_rod_clearance_mm + 0.05 mm` across `y ∈ [y_s - gantry_neg_y, y_s + gantry_pos_y]`.
    5.  **Budget, Marker & Cancellation Fail-Closed:** Missing markers, unclosed prime-tower tags, exceeding byte/line/sample limits, or cooperative cancellation yield `status: "blocked"` or `status: "unverifiable"` (treated identically as a hard block).
*   **Web & Android Admission Boundaries:**
    *   **Web:** Stream sliced G-code in `<= 64 KiB` UTF-8 chunks through `ShortTowerVerifier` inline inside the slice coordinator (only when `effective_no_sparse_layers == true`) before publishing `SlicePlateResult`. Attach the hash-bound `shortPrimeTowerVerification` record to `SlicePlateResult`, treat failure as non-retryable, and enforce it before `.gcode` download, sliced `.3mf` export, and Moonraker upload.
    *   **Android:** Tee the post-thumbnail `.gcode` stream into `ShortTowerVerifier` inline before writing the `orcaxr.slice-output` sidecar (only when `effective_no_sparse_layers == true`). Store optional `shortPrimeTowerVerification` bound to `binding.gcodeOutputHash` (asserting hash equality during sidecar validation; older v1 sidecars omitting the field remain valid only when `no_sparse_layers` was not enabled). Pass the verified receipt into the shared print workflow before Moonraker upload so `orcaxr-printer` stays decoupled from `orcaxr-gcode`.

### 5. Cross-Platform UX, ActionRegistry & Progressive 3D Visualization

*   **ActionRegistry (2 Idempotent Actions):** Register `short_prime_tower_apply` (enable + auto-place/relocate) and `short_prime_tower_disable` in the slice action group without expanding `CanonicalUiFacts` (the shared boolean fact struct gating toolbar/menu availability). Web DOM, WebXR (non-scrolling panel layout), Android 2D, Android XR (`58.dp` touch target floor), and existing MCP/Voice dispatchers invoke these two actions.
*   **UI Surfaces & Easy-Release Shortcut:** Place the primary toggle in Prime Tower controls (**"Short Prime Tower (No Sparse Layers)"**, searchable via `"no sparse layers"` and `"wipe_tower_no_sparse_layers"`) plus a synchronized shortcut chip inside Easy-Release Support Interface showing live state (`Off / On / Needs Room / Blocked / Unavailable`). Enforce a 3-part alert layout (headline, 1-line cause with part name and millimeter deficit, single-action recovery).
*   **Progressive-Disclosure 3D Clearance Envelope:** Extend the wipe-tower ghost projection with an optional clearance envelope (shroud box, above-`H_rod` gantry Y-band box, safe-height ceiling plane, and optional witness marker populated from slice-admission `firstViolation`). Render in Three.js, Android Filament, and Android XR SceneCore **only** during tower hover/drag, tall-part drag (`max_z > H_rod`) while enabled, unavailable inspection, or collision reveal—using hatched wireframes, high-contrast strokes, and collision icons rather than color alone.
*   **Degraded TypeScript Fallback (`?project-core=typescript`):** Fails closed in the Web adapter with `"Unavailable in TypeScript fallback mode — Rust safety engine required"` and blocks slicing any plate where `effective_no_sparse_layers == true`.

--------------------------------------------------------------------------------

## Risks & Mitigations

| Risk | Category | Impact | Mitigation |
| --- | --- | --- | --- |
| **Unmeasured shroud & gantry dimensions** | Physical safety & usability | Conservative symmetric `72.5 mm` (U1) / `68.0 mm` (Elegoo Centauri Carbon) bounds leave only a `24 mm` (U1) / `20 mm` (Elegoo CC) centered tall-part Y-strip in v1, blocking tall centered prints until real measurements arrive; conversely, any underestimated offset risks physical collision. | Keep bounds conservative until measured; parameterize `ClearanceEnvelope` with asymmetric extents in v1 so caliper measurements drop in with zero schema churn; track physical measurement and dry-run tests as an explicit release gate. |
| **Part edge warping or curling** | Physical safety | Curled overhang corners rising `> 1.0 mm` above modeled `height(x, y)` could enter the `gantry_rod_clearance_mm` envelope. | Enforce `1.0 mm` vertical safety margin (`z_margin`) in preflight and `+2.0 mm` safe-Z lift before barrier macros; verify on real hardware dry-runs. |
| **Near-max-height prints hitting Z ceiling** | Physical safety & reliability | Lifting to `max_layer_z + 2.0 mm` plus U1's relative `1.5 mm` hook lift exceeds `printable_height` on near-max-height prints, triggering Klipper `Move out of range` aborts. | Enforce a preflight max-Z ceiling (`max_safe_z_mm - max(0, z_offset)`: `266.5 mm` U1 / `254.0 mm` Elegoo Centauri Carbon). |
| **Cold-tower delamination on sparse prints** | Print quality | After 30+ minutes without sparse layers, the tower top cools and alternating PLA/PETG layers can shear off. | Preserve primary structural tower filament on the outer rib shell when paired with Easy-Release Support Interface; fix compacted `"rib"` walls and single Layer 0 brim/base adhesion. |
| **Adversarial or malformed G-code DoS** | Security & stability | Crafted `.gcode` files with huge-radius `G2`/`G3` arcs or millions of micro-travels could stall WASM/Android workers or exhaust memory. | Bound `non_tower_z` to `262,144` cells, cap per-segment/arc sampling at `4,096` samples, poll cooperative `Cancellation`, and fail closed as `status: "unverifiable"` on any cap hit. |
| **Custom G-code hooks or unknown macros** | Physical safety | User-edited G-code hooks or unknown Klipper macros can inject unverified XY/Z moves. | Validate all 9 G-code hooks against generated bundled per-printer hash sets and require empty `state.custom_gcode`, backed by `ShortTowerVerifier`'s 3-bucket macro barrier (where unknown macros fail closed). |
| **External CLI downgrade or spoofing** | Supply chain / safety | Unpatched CLI containers or forged headers could serve crashing low-Z toolchanges. | Pin `0005` in `cliPatches` with cryptographic SHA-256 attestation before granting `'safe-no-sparse-tower'`, and run `ShortTowerVerifier` inline on every enabled short-tower slice regardless of engine route. |
| **Dual-core `semanticHash` drift** | Reliability | Divergent Rust vs. TypeScript state for `WipeTowerState.noSparseLayers` triggers fallback to `?project-core=typescript`, disabling Short Prime Tower. | Mirror `noSparseLayers` in TS model/validation/commands/fingerprinting and enforce dual-core `semanticHash` parity tests for `undefined`, `false`, and `true`. |

--------------------------------------------------------------------------------

## Alternatives Considered

### Alternative A: Pure-Rust Post-Slice G-code Rewriter Intermediary (Zero C++ Patch)

*   **Pros:** Avoids rebuilding and re-pinning Browser WASM, Android native `libslic3r`, and External CLI Docker images; keeps all sequencing logic inside shared Rust.
*   **Cons:** Unpatched `libslic3r` skips Layer 0 on Snapmaker U1 and Elegoo Centauri Carbon whenever Layer 0 has no toolchange, omitting the tower's solid base and brim before any G-code rewriter can run, and extrudes a mid-air brim on layer 1. Rewriting raw G-code around `ooze_prevention` XY hops, `G91`/`G90` modal switches, retractions, pressure advance, and Klipper macros is fragile and desynchronizes preview toolpaths and print-time/filament statistics.
*   **Reason for Rejection:** Cannot restore missing Layer 0 bed adhesion or compacted wall geometry without corrupting slicer state; a scoped C++ bugfix paired with an independent Rust verifier preserves Layer 0 adhesion, compacted wall stability, and toolpath/statistics consistency.

### Alternative B: Pre-Slice Bounding-Box Clearance Only (No Post-Slice G-code Verifier)

*   **Pros:** Zero post-slice CPU/memory overhead; no changes in `orcaxr-gcode` or slice sidecars.
*   **Cons:** Snapmaker U1 defaults to `support_type = "tree(auto)"`, whose trunks and brims do not exist before slicing and can lean into the clearance zone. Pre-slice checks also cannot catch unpatched external engines or unsafe macro Z-levels in emitted G-code.
*   **Reason for Rejection:** Fails open on emergent tree supports and unpatched engines, violating the fail-closed physical safety requirement.

### Alternative C: O(1)-Memory Macro & Tower-AABB Scanner Only (No 2.5D Heightmap in `orcaxr-gcode`)

*   **Pros:** Smaller code footprint (~250 LOC) and O(1) memory; catches low-Z `T<n>` toolchanges and plunges outside the tower rectangle.
*   **Cons:** Blind to `tree(auto)` support branches and brims that grow inside the toolhead shroud box or above-`H_rod` CoreXY gantry Y-band during slicing.
*   **Reason for Rejection:** A bounded `1.0 mm` streaming causal heightmap with a `1D` gantry Y-row vector uses `~286 KiB` of fixed RAM and is budgeted at `< 150 ms` per `100 MiB` G-code while catching actual extruded tree supports and brims.

### Alternative D: Run the Causal Verifier Only at Send-to-Printer (Allowing Unsafe Slice Publication)

*   **Pros:** Keeps Web and Android slice coordinators untouched; only gates Moonraker uploads.
*   **Cons:** Allows an unsafe sliced plate to be published, previewed as valid, downloaded as `.gcode`, exported in `.3mf`, copied to USB, or consumed via MCP without running verification.
*   **Reason for Rejection:** Leaves a fail-open path for downloads, USB transfers, and exports; verification must gate slice-result admission itself.

### Alternative E: Strictly Project-Scoped `wipe_tower_no_sparse_layers` (No Per-Plate Override)

*   **Pros:** Zero Schema-1 changes to `WipeTowerState` and no mixed-plate export warning when opening `.3mf` files in desktop OrcaSlicer.
*   **Cons:** Clearance is a per-plate geometric property. On a multi-plate project where Plate 1 is clear and Plate 2 is crowded, a project-only flag forces users to either disable short prime towers across the entire project or split plates into separate files.
*   **Reason for Rejection:** A per-plate optional override (inheriting `state.config` when unset and writing fail-closed `"0"` to global `project_settings.config` on mixed multi-plate saves) isolates plates during single-plate slicing while preserving imported `.3mf` defaults.

### Alternative F: Auto-Disable `rib` and `cone` Stabilization Walls Instead of Fixing `WipeTower2.cpp`

*   **Pros:** Shrinks the C++ patch by ~25 lines by forcing rectangular brim-only towers whenever `no_sparse_layers = 1`.
*   **Cons:** Both Snapmaker U1 and Elegoo Centauri Carbon default to `wipe_tower_wall_type = "rib"` (and U1 sets `wipe_tower_cone_angle = "15"`). Disabling stabilization walls reduces tower tip-over stability on mid-height multi-change prints and silently overrides vendor and user profile settings.
*   **Reason for Rejection:** Because a C++ patch is already required for Layer 0 adhesion and safe Z-sequencing, fixing compacted height indexing in `WipeTower2.cpp` preserves default tower stability without overriding profile settings.

### Alternative G: Snapmaker U1 Only in v1 (Excluding Elegoo Centauri Carbon)

*   **Pros:** Smaller initial test matrix (no SEMM `M6211` chute return path, `G2`/`G3` arc fitting, or `bed_exclude_area` validation in v1).
*   **Cons:** Both target printers in OrcaXR are CoreXY and both suffer confirmed `GCode.cpp` crash bugs under `wipe_tower_no_sparse_layers = 1`; deferring Elegoo Centauri Carbon would leave one of OrcaXR's two target printers unprotected and delay validating arc-fitted G-code in `ShortTowerVerifier`.
*   **Reason for Rejection:** Supporting both Snapmaker U1 and Elegoo Centauri Carbon in v1 covers both multi-head toolchanger and SEMM architectures while failing closed on unallowlisted printers.

### Alternative H: Pre-Slice Transient Support-Blocker Injection (in `plate.rs` or `TreeModelVolumes.cpp`)

*   **Pros:** Attempts to steer `tree(auto)` trunks around the tower clearance zone before slicing finishes.
*   **Cons:** Injecting synthetic `.3mf` blocker meshes breaks plate-export purity, cannot represent sheared inverse transforms on rotated non-uniformly scaled instances, forces `N×` multi-instance object splitting inside Browser WASM's `256 MiB` heap, and is bypassed by Web's TypeScript projection. Moving clearance polygons into C++ breaks on multi-instance object-local coordinates and duplicates CoreXY kinematic tables inside C++. Both approaches can silently suppress required support under nearby model overhangs.
*   **Reason for Rejection:** Deferred from v1 to avoid multi-instance OOM, transform shear corruption, C++ kinematic duplication, and unsupported-overhang regressions; overhang-aware auto-placement plus independent post-slice verification provide fail-closed protection with simpler boundaries.

### Alternative I: Trust `printer_structure == "corexy"` and Profile JSON Clearance Fields Directly

*   **Pros:** Enables the feature automatically for arbitrary custom or third-party CoreXY profiles without maintaining an allowlist.
*   **Cons:** Snapmaker U1 leaves `printer_structure` unset, leaves `bed_exclude_area = ["0x0"]` (omitting its start purge line), and inherits an unverified `140 mm` lid clearance; upstream `libslic3r` also treats `extruder_clearance_radius` inconsistently as a diameter vs. radius.
*   **Reason for Rejection:** Fails open on missing or ambiguous hardware metadata and misses Snapmaker U1; an allowlisted per-printer kinematic table in Rust fails closed.

### Alternative J: Always-On 3D Keep-Out Overlay Across Renderers

*   **Pros:** Clearance zones remain constantly visible without hover or drag interaction.
*   **Cons:** Clutters WebXR and Android XR passthrough viewports, obscures model geometry, and causes stereo occlusion discomfort.
*   **Reason for Rejection:** Progressive disclosure extending the wipe-tower ghost (shown only on hover, drag, unavailable inspection, or collision reveal) preserves viewport clarity across Three.js, Filament, and SceneCore.

### Alternative K: Refactor `orcaxr-gcode::Parser` into a Shared Visitor & Expose `Session::verify_short_tower`

*   **Pros:** Reuses one parse pass during interactive preview indexing.
*   **Cons:** `orcaxr-gcode::Session` buffers the entire file as `Vec<u16>` (`200 MiB` for a `100 MiB` G-code, violating the `< 2 MiB` admission heap budget), `Parser` is a 1,264-line UTF-16 preview indexer coupled to checkpoints/columns, and Android native slicing streams `.gcode` files from disk without creating a `Session`.
*   **Reason for Rejection:** One standalone streaming UTF-8 `ShortTowerVerifier` reusing pure `arc` math meets the `< 2 MiB` budget across both Web and Android without risking preview parser regressions.

### Alternative L: Add `optionalCliPatches` Dynamic Attestation for Older `0001–0004` CLI Containers

*   **Pros:** Lets un-rebuilt `0001–0004` Docker CLI servers keep slicing standard prints during a rolling upgrade while refusing only short-tower slices.
*   **Cons:** Breaks the security contract asserting exact set equality between `server/patches/*.patch` and `cliPatches`, and requires widening 8 attestation DTOs/policies across Web, Rust, and Android solely for a transient rolling-upgrade window even though `0005` is byte-identical on the off-path.
*   **Reason for Rejection:** Pinning `0005` directly in `cliPatches` preserves OrcaXR's static single-patch-set attestation model and zero wire churn across external slicer contracts.

--------------------------------------------------------------------------------

## Non-Functional Requirements

*   **Physical Safety & Fail-Closed Invariant:** Every boundary—pre-slice planner, engine provenance attestation, slice-admission causal 2.5D verifier, TypeScript fallback, and Moonraker upload—fails closed on missing data, unallowlisted printer profiles, customized G-code hooks, unknown macros, or budget truncation. No bypass flag exists in standard UI or MCP flows.
*   **Performance & Memory Budgets:**
    *   *Pre-slice drag pacing:* Visual envelope translation runs in O(1) per frame during tower drags; evaluation on commit or debounced pose targets `< 100 ms` on a 2M-facet plate (`<= 8 MiB` transient peak), with an optional single-entry `(plate_id, geometry_hash)` cache if profiling warrants `< 0.2 ms` repeat evaluations.
    *   *Post-slice `ShortTowerVerifier`:* Budgeted at `< 2 MiB` heap (`~286 KiB` fixed buffers on U1: `~285 KiB` fine heightmap + `~1.1 KiB` gantry vector) and `< 150 ms` per `100 MiB` G-code in release builds (measured separately on host x86_64 and Android ARM64), with periodic `Cancellation` polling and zero second full-file G-code allocation.
    *   *WASM package & bundle budgets:* Zero new WASM packages; `core`, `core-project`, and `core-printer` stay within `size:check` and `offline:check` limits (`core-cad` is untouched).
*   **Observability & Incident Triage:** Emit structured span timings (`short_tower.pre_plan`, `short_tower.slice`, `short_tower.gcode_verify`), `reasonCode` + witness coordinates on every block, the `shortPrimeTowerVerification` record bound to `binding.gcodeOutputHash`, and the single-line `; ORCAXR_SHORT_PRIME_TOWER_V1` comment outside `HEADER_BLOCK`.
*   **Rollout, Backward Compatibility & Rollback:**
    *   Schema-1 `.3mf` additive compatibility: `no_sparse_layers` is optional (`None` inherits project `state.config`); `orcaxr.slice-output` `shortPrimeTowerVerification` is optional (older v1 sidecars omitting it remain valid when `no_sparse_layers` was not enabled).
    *   Pinning `0005` in `cliPatches` requires updating the external CLI Docker image together with the client release; older unpatched CLI containers fail attestation cleanly rather than silently serving unsafe G-code.
    *   Preserves timestamp-normalized byte-identical G-code on the off-path (`wipe_tower_no_sparse_layers == 0`) across all 11 canonical reference fixtures and Wave Overhangs tests; rollback removes the UI actions and capability flag without breaking saved projects.
*   **Hardware Qualification Gate:** Physical measurement of asymmetric shroud extents `(-X, +X, -Y, +Y)`, gantry rod height `H_rod`, and Snapmaker U1 / Elegoo Centauri Carbon dock/chute corridors—plus physical dry-run (filament unloaded / air-print) and multi-material print tests—must pass on real machines before removing the hardware-qualification notice.

--------------------------------------------------------------------------------

## Additional Resources

*   [OrcaSlicer Wiki — Prime Tower (`wipe_tower_no_sparse_layers`)](https://www.orcaslicer.com/wiki/print_settings/multimaterial/multimaterial_settings_prime_tower.html)
*   [Project contracts](../engineering/project-contracts.md)
*   [Current slicing constraints](../engineering/slicing.md), [Canonical slice fixtures](../engineering/native-slice-fixtures.md), and [Snapmaker build notes](../../wasm/patches/README-snapmaker.md)
*   [XR and UI](../engineering/xr-and-ui.md) and [Large-model contracts](../engineering/large-models.md)
*   [Native Android and Rust plan](../android-native-rust-plan.md) and [Native-core build and evidence](../engineering/native-core.md)
*   [Easy-Release Support Interface design](./easy-release-support-interface.md)

--------------------------------------------------------------------------------

## Future Improvements

*   **Measured Asymmetric Shroud & Directional Gantry Envelopes:** Populate `shroud_extents_mm` and `gantry_y_band_mm` with physically measured per-axis values for Snapmaker U1 and Elegoo Centauri Carbon once collected, reclaiming centered bed space with zero schema changes.
*   **Sidecar-Less Imported `.gcode` Verification:** Add opt-in or header-triggered scanning of third-party `.gcode` files targeting connected allowlisted printers once Moonraker-to-`ClearanceEnvelope` identification is plumbed cleanly without regressing single-material uploads.
*   **Opt-In Tree-Support Avoidance Steering:** If real-world multi-material prints experience frequent post-slice `tree(auto)` rejections, add an explicit opt-in world-space avoidance mask that warns if any overhang loses support.
*   **Piecewise Bounded-Lag Sparse Layers:** Insert minimal sparse catch-up layers only across specific Z intervals where an obstacle approaches `gantry_rod_clearance_mm`, enabling partial filament savings on crowded tall plates.
*   **Additional Allowlisted CoreXY Printers:** Extend the kinematic table to future Klipper + Moonraker target printers once physical shroud, gantry, and toolchange macro envelopes are measured and tested.

--------------------------------------------------------------------------------

## Detailed Implementation Plan

### Wire Contract Definitions (`contracts/project-intents.json`)

All enum literals MUST be strict camelCase (`/^[a-z][a-zA-Z0-9]*$/`, enforced by `tools/cross-platform/generate-project-intents.mjs:401–402`), and every referenced type MUST be declared above its first consumer:

1.  **Next to `PatchFinite` / `PatchId` / `PatchText` (`L364–387`):**
    ```text
    PatchFlag = union { keep: Empty, clear: Empty, value: Flag }
    ```
2.  **In `WipeTowerInput` (`L1015`):** add `noSparseLayers: PatchFlag`.
3.  **In `PreflightCode` (`L1536`):** append `"wipeTowerShortClearanceConflict"`, `"wipeTowerShortUnverifiedPrinter"`, `"wipeTowerShortIncompatibleMode"`, `"wipeTowerShortCustomGcode"`, `"wipeTowerShortEngineUnsupported"`.
4.  **In `PreflightActionId` (`L1576`):** append `"autoPlaceShortTower"` and `"disableShortTower"` (reuse existing `"reveal"` for Show Collision).
5.  **Between `WipeTowerRect` (`L3640`) and `WipeTowerGhost` (`L3738`), then add `shortTowerEnvelope: OptionalShortTowerEnvelope` to `WipeTowerGhost`:**
    ```text
    ShortTowerExtents           = object { negX: Finite, posX: Finite, negY: Finite, posY: Finite }
    GantryYBand                 = object { negY: Finite, posY: Finite }
    WipeTowerRectList           = array<WipeTowerRect>(0..8)
    ClearanceEnvelope           = object {
        bedRectMm: WipeTowerRect,
        maxSafeZMm: Finite,
        shroudExtentsMm: ShortTowerExtents,
        gantryRodClearanceMm: Finite,
        gantryYBandMm: GantryYBand,
        dockMacroSafeZMarginMm: Finite,
        startPurgeKeepoutsMm: WipeTowerRectList,
        bedExcludeRectsMm: WipeTowerRectList,
        expectedTowerRectMm: OptionalWipeTowerRect
    }
    OptionalClearanceEnvelope   = union { absent: Empty, value: ClearanceEnvelope }
    ShortTowerFailureMode       = enum(
        "toolheadShroud" | "gantryRodBand" | "opaqueMacroLowZ" |
        "unknownOpaqueMacro" | "lowZUnknownXy" | "missingLayerMarkers" |
        "unclosedPrimeTower" | "layerZeroFootprintOverlap" | "budgetExceeded"
    )
    ShortTowerWitness           = object {
        lineNumber: Counter,
        failureMode: ShortTowerFailureMode,
        nozzleXyzMm: Vector,
        obstacleXyzMm: Vector,
        requiredClearanceMm: Finite,
        actualClearanceMm: Finite
    }
    OptionalShortTowerWitness   = union { absent: Empty, value: ShortTowerWitness }
    ShortTowerEnvelope          = object {
        shroudBoxMm: WipeTowerRect,
        gantryBandBoxMm: WipeTowerRect,
        safeHeightCeilingMm: Finite,
        witness: OptionalShortTowerWitness
    }
    OptionalShortTowerEnvelope  = union { absent: Empty, value: ShortTowerEnvelope }
    ```
6.  **Above `PrintWorkflowIntent` (`L5615`) and in `PrintSubmissionErrorCode` (`L5745`):**
    ```text
    ShortTowerVerificationStatus        = enum("passed" | "blocked" | "unverifiable")
    ShortPrimeTowerVerification         = object {
        enabled: Flag,
        status: ShortTowerVerificationStatus,
        gcodeOutputHash: EditText,
        hardwareProfileId: OptionalText,
        witness: OptionalShortTowerWitness
    }
    OptionalShortPrimeTowerVerification = union { absent: Empty, value: ShortPrimeTowerVerification }
    ```
    Add `shortPrimeTowerVerification: OptionalShortPrimeTowerVerification` to `PrintWorkflowIntent` (`L5615`) and append `"shortPrimeTowerBlocked"` to `PrintSubmissionErrorCode` (`L5745`).
7.  **Next to `SupportInterfaceRequest` (`L8269`), registering `ShortPrimeTowerRequest` and `ShortPrimeTowerReply` in `schema.roots`, `bulkRoots` (the list of top-level contract roots permitted larger bulk wire budgets), and `tools/cross-platform/generate-project-intents.mjs` (`L54–353` hardcoded `roots`):**
    ```text
    WipeTowerBiasList                   = array<WipeTowerBiasName>(0..4)
    ShortPrimeTowerBlockingIds          = array<Id>(0..64)
    ShortPrimeTowerBatchCommands        = array<Command>(1..8)
    ShortPrimeTowerStatus               = enum(
        "available" | "availableWithRelocation" | "enabledSafe" |
        "enabledNeedsRelocation" | "enabledBlocked" | "blocked" |
        "notNeededSingleMaterial" | "unavailableUnverifiedPrinter" |
        "unavailableCustomToolchangeGcode" | "unavailableIncompatibleMode"
    )
    ShortPrimeTowerEvaluateRequest      = object { plateId: Id, excludedCorners: WipeTowerBiasList }
    ShortPrimeTowerPlanEnableRequest    = object { plateId: Id, excludedCorners: WipeTowerBiasList, guard: SettingsGuard }
    ShortPrimeTowerPlanDisableRequest   = object { plateId: Id, guard: SettingsGuard }
    ShortPrimeTowerRequest              = union {
        evaluate: ShortPrimeTowerEvaluateRequest,
        planEnable: ShortPrimeTowerPlanEnableRequest,
        planDisable: ShortPrimeTowerPlanDisableRequest
    }
    ShortPrimeTowerEvaluation           = object {
        status: ShortPrimeTowerStatus,
        reasonCode: OptionalText,
        plateId: Id,
        blockingObjectIds: ShortPrimeTowerBlockingIds,
        clearanceDeficitMm: OptionalFinite,
        suggestedPositionMm: OptionalPlanarPosition,
        suggestedRotationDeg: OptionalFinite,
        hardwareProfileLabel: OptionalText,
        envelope: OptionalClearanceEnvelope
    }
    ShortPrimeTowerPlannedReply         = object {
        evaluation: ShortPrimeTowerEvaluation,
        commands: ShortPrimeTowerBatchCommands,
        undoLabel: Label
    }
    ShortPrimeTowerRefusedReply         = object {
        code: EditText,
        evaluation: ShortPrimeTowerEvaluation
    }
    ShortPrimeTowerReply                = union {
        evaluation: ShortPrimeTowerEvaluation,
        plan: ShortPrimeTowerPlannedReply,
        refused: ShortPrimeTowerRefusedReply
    }
    ```
    *(Note: `unavailableTypescriptFallback` is Web-adapter-only and does not appear in shared Rust/Kotlin contracts.)*

### Target Files to Create/Modify

#### Phase 0: Pinned Engine C++ Patch, Multi-Target Builds & Provenance Pin

##### 1. `server/patches/0005-safe-no-sparse-prime-tower.patch` (Create)
*   **Type / Scope:** C++ Engine Patch (Pinned Snapmaker OrcaSlicer `v2.3.5`, commit `761718a5eaf6f52b818af236653f3807d091a613`)
*   **Proposed Changes:**
    *   `src/libslic3r/GCode.hpp` & `src/libslic3r/GCode.cpp`:
        *   Guard all changes behind `gcodegen.config().wipe_tower_no_sparse_layers.value` so `wipe_tower_no_sparse_layers = 0` emits timestamp-normalized byte-identical G-code (per `docs/engineering/native-slice-fixtures.md:70–72`).
        *   In `WipeTowerIntegration::append_tcr2` (`L739–828`) and `append_tcr` (`L468–487`), compute `const double safe_z = std::max(current_z, double(gcodegen.m_max_layer_z)) + 2.0;`, clear `m_need_change_layer_lift_z`, suppress sloped/spiral `Auto Lift` across tower plunges/climbs, verify `ooze_prevention` never lowers Z below `safe_z`, and execute 3-branch sequencing:
            1.  `!needs_toolchange || new_extruder_id < 0`: travel XY to tower at `safe_z`, plunge vertically to `z`, extrude, wipe-then-retract on tower top (matching `GCode.cpp:1185–1193`, no mid-air unretract), and climb vertically to `safe_z`.
            2.  `needs_toolchange && !has_actual_pre_tc_extrusion` (detecting actual `E > 0` before `[change_filament_gcode]` rather than `single_extruder_multi_material`): lift to `safe_z`, run `set_extruder(new_extruder_id, safe_z)` at `safe_z`, force absolute Z after `G90` (`force = true`), allow `WipeTower2.cpp:2025` XY return at `safe_z`, plunge vertically via `[deretraction_from_wipe_tower_generator]` to `z`, extrude, wipe-then-retract, and climb to `safe_z`.
            3.  `needs_toolchange && has_actual_pre_tc_extrusion` (ramming or soluble `PVA`/`BVOH` `idx == -1` merged `finish_layer_tcr`): travel XY at `safe_z`, plunge to `z`, emit pre-`[change_filament_gcode]` prefix, climb vertically to `safe_z` updating `m_writer` position *before* calling `set_extruder(new_extruder_id, safe_z)`, force absolute Z after `G90`, emit XY return at `safe_z`, plunge to `z`, emit suffix, wipe-then-retract, and climb to `safe_z`.
        *   In `GCode.cpp:8941` (`get_last_z_from_gcode`), fix or bypass relative-Z parsing under `no_sparse_layers` (tracking `G91`/`G90` so `G91; G1 Z1.5; G90` is never treated as absolute `Z = 1.5 mm`) and pass `force = true` on every post-`set_extruder` Z move.
        *   In `WipeTowerIntegration::is_empty_wipe_tower_gcode` (`L1280`), add `&& m_layer_idx != 0` on `!gcodegen.is_BBL_Printer()` to match `tool_change` (`L1224`) and preserve Layer 0 base/brim.
        *   Replace `m_tool_change_idx == 0` Z-advance with monotonic `m_last_compacted_layer_idx != m_layer_idx` (`GCode.hpp`), adding `gcodegen.config().z_offset.value` on the first compacted layer.
        *   In `WipeTowerIntegration::finalize` (`L1301–1311`), skip empty final plunges and lift to `Z >= std::max(current_z, double(gcodegen.m_max_layer_z)) + 2.0` before `machine_end_gcode` (`PRINT_END`), even when the final plunge is skipped.
        *   Track `m_compacted_transitions` and `m_last_wipe_tower_print_z` on `WipeTowerIntegration` and emit `; ORCAXR_SHORT_PRIME_TOWER_V1 transitions=%u compacted_z=%.3f` inside `GCode::do_export` immediately before `; CONFIG_BLOCK_START` (outside `HEADER_BLOCK`; omitted when `wipe_tower_no_sparse_layers = 0`).
    *   `src/libslic3r/GCode/WipeTower2.hpp` & `src/libslic3r/GCode/WipeTower2.cpp`:
        *   Fix `WipeTower2.cpp:2215` / `2087` so first-layer brim generation runs strictly on `is_first_layer()` (removing `|| (m_num_tool_changes <= 1 && m_no_sparse_layers)`, which printed a second `5 mm` brim in mid-air on compacted layer 1 when Layer 0 had no toolchange).
        *   Precompute `m_compacted_wipe_tower_height` and `m_compacted_layer_idx`.
        *   Update `generate_rib_polygon` (`L2895–2903`, clamping `max_height - cur_height >= 0.f` to prevent `std::abs()` flare), `generate_support_cone_wall` (`L2999–3006`), `get_wipe_tower_cone_base`, and `prime_tower_brim_chamfer` (`L2314`) to use compacted height/index when `m_no_sparse_layers` is true. Avoid `size_t` underflow (`v.size() - 1` into signed `int`/`coord_t`) on wasm32.

##### 2. `wasm/patches/snapmaker-fork-wasm-port.diff` & `wasm/verify_artifacts.mjs` (Modify)
*   **Type / Scope:** Browser WASM & Android Native Shared Patch + Hunk Equivalence Check
*   **Proposed Changes:** Apply commit-to-commit C++ hunks from `0005-safe-no-sparse-prime-tower.patch` into `wasm/patches/snapmaker-fork-wasm-port.diff` (which `tools/native-engine/build-engine.py` filters via `--include=src/libslic3r/*` into Android `:engine` builds). Add a mechanical hunk-equivalence check in `wasm/verify_artifacts.mjs` asserting that `WipeTowerIntegration`/`WipeTower2`/`get_last_z_from_gcode` hunks in `snapmaker-fork-wasm-port.diff` match `server/patches/0005-safe-no-sparse-prime-tower.patch`.

##### 3. `wasm/artifact-provenance.json`, `wasm/dist/slic3r.{mjs,wasm}`, `web/public/slicer/{slic3r.mjs, slic3r.wasm, artifact-provenance.json}` (Modify — Generated)
*   **Type / Scope:** Published Browser/Node WASM Engine Artifacts
*   **Proposed Changes:** Rebuild with Emscripten `6.0.2` (`wasm/build_wasm_module_snapmaker.sh`), update `wasm/artifact-provenance.json` (`aggregateSha256` and `outputs`), copy `wasm/dist/{slic3r.mjs,slic3r.wasm}` + `wasm/artifact-provenance.json` into `web/public/slicer/`, and validate with `npm --prefix wasm run verify:artifacts` (using `wasm/publish-artifacts.mjs` only for `server/wasm-artifacts` deployment sets).

##### 4. `web/src/slicer/pinnedEngineProvenance.ts`, `contracts/pinned-engine-provenance.json`, `tools/cross-platform/external-slicer-vectors.mjs` (Modify)
*   **Type / Scope:** Pinned Engine Provenance & Capability Registration
*   **Proposed Changes:** Update WASM artifact SHA-256 digests, pin `0005-safe-no-sparse-prime-tower.patch` (filename + SHA-256) in `cliPatches` alongside `0001–0004`, add `'safe-no-sparse-tower'` to both `features.wasm` and `features.cli`, and update `tools/cross-platform/external-slicer-vectors.mjs`. Android local `:engine` builds from the same pinned diff and manifest and exposes `'safe-no-sparse-tower'` once built with `0005`.

##### 5. `wasm/test_slice_short_prime_tower.mjs` (Create), `tools/native-engine/{generate-slice-fixtures.mjs, slice-reference.mjs}`, `wasm/package.json`, `scripts/quality.sh` (Modify)
*   **Type / Scope:** Pinned `slic3r.wasm` & Android Native Emulator E2E Regression Suite
*   **Proposed Changes:**
    *   Create `wasm/test_slice_short_prime_tower.mjs` with four deterministic fixtures:
        *   *(a) Snapmaker U1 `40 mm` PLA+PETG cantilever (`ooze_prevention = 1`, `filament_multitool_ramming = 0`):* assert single Layer 0 brim/base (zero mid-air brim on layer 1), compacted `"rib"` height `<= expected_compacted_height + 0.5 mm`, all `T<next>` and `PRINT_END` at `Z >= max_model_z + 2.0 mm`, forced absolute Z after `G90`, vertical plunges/climbs, and `; ORCAXR_SHORT_PRIME_TOWER_V1` outside `HEADER_BLOCK`.
        *   *(b) Soluble PVA pre-toolchange merge (`filament_soluble: ["0", "1"]` on 2-tool U1 config):* assert pre-toolchange tower extrusion at `z`, vertical climb to `>= max_model_z + 2.0 mm` before `T<next>`, XY return at safe Z, and vertical re-plunge to `z`.
        *   *(c) Elegoo Centauri Carbon SEMM (`enable_arc_fitting = 1`):* assert `M6211; T<next>` return travel stays at `>= max_model_z + 2.0 mm` until over the tower.
        *   *(d) Off-path equivalence (`wipe_tower_no_sparse_layers = 0`):* assert timestamp-normalized byte-identical G-code against the unpatched baseline.
    *   Add a 12th canonical short-prime-tower fixture (`u1-short-prime-tower`, Snapmaker U1 `0.4 mm`, PLA + PETG cantilever, `wipe_tower_no_sparse_layers = "1"`) to `tools/native-engine/generate-slice-fixtures.mjs` and add its ID to `expectedCases` in `tools/native-engine/slice-reference.mjs` (`L50–52`). Wire `test:short-prime-tower` into `wasm/package.json` and `scripts/quality.sh`.

---

#### Phase 1: Shared Rust Model, Contracts, Archive Serialization, Clearance Planner, Causal Verifier & Dual-Core TS Mirror

##### 6. `core/crates/orcaxr-project/src/model/mod.rs`, `core/crates/orcaxr-project/src/commands/project_plate.rs`, `core/crates/orcaxr-project/src/session.rs` (Modify)
*   **Type / Scope:** Canonical Rust Project Schema, Plate Command & Session Entrypoint
*   **Proposed Changes:** Append `no_sparse_layers=>"noSparseLayers":Option<bool>` to the **single-line** `record!(WipeTowerState {...});` declaration in `model/mod.rs` (required by `generate-project-shape.mjs` regex). Update `PlateWipeTower::is_noop`/`apply` in `project_plate.rs` to resolve `PatchFlag` (`Keep` preserves existing `no_sparse_layers`, `Clear` sets `None`, `Value(b)` sets `Some(b)`). Expose `short_prime_tower` query/planner on `session.rs`.

##### 7. `web/src/project/domain/model.ts`, `web/src/project/domain/validation.ts`, `web/src/project/commands.ts`, `web/src/project/PreparedProjectCommands.ts`, `web/src/project/objects/wipeTowerExchange.ts`, `web/src/actions/groups/slice.ts`, `web/src/actions/CapabilityEvidence.ts` (Modify)
*   **Type / Scope:** Dual-Core TypeScript Schema Mirror & Action Registration
*   **Proposed Changes:** Add `readonly noSparseLayers?: boolean` to TS `WipeTowerState`, validate it in `validation.ts`, and resolve `PatchFlag` in `SetPlateWipeTowerCommand` (`commands.ts`), `PreparedProjectCommands.ts`, and `wipeTowerExchange.ts` for Rust-vs-TS `semanticHash` parity. Declare `short_prime_tower_apply` (`icon: 'slice_group'`) and `short_prime_tower_disable` (`icon: 'layers_edit'`) (`group: 'slice'`, `disclosure: 'inspector'`, `isEnabled: (s) => s.modelCount > 0`, zero new `CanonicalUiFacts` fields) in `web/src/actions/groups/slice.ts` and map both under `P5.5` in `CapabilityEvidence.ts`.

##### 8. `contracts/project-intents.json`, `tools/cross-platform/generate-project-intents.mjs`, `tools/parity/test.mjs` (Modify) + Generated Outputs `core/crates/orcaxr-contracts/src/project_intent_types.rs`, `core/crates/orcaxr-contracts/src/capabilities/generated.rs`, `contracts/generated/project-shape.ts`, `contracts/generated/project-intents.ts`, `android/core-bridge/src/main/java/dev/orcaxr/core/ProjectIntents.kt`, `testdata/cross-platform/action-capability-vectors.json` (Regenerate)
*   **Type / Scope:** Cross-Platform Wire Schemas & Action Catalog Codegen
*   **Proposed Changes:** Apply the wire definitions specified above in `contracts/project-intents.json`, register `ShortPrimeTowerRequest` and `ShortPrimeTowerReply` in `tools/cross-platform/generate-project-intents.mjs` (`L54–353`), update action counts in `tools/parity/test.mjs` (`L381–384`), and regenerate all Rust, TypeScript, and Kotlin contract files via `generate-project-intents.mjs --write`, `generate-project-shape.mjs --write`, `generate-action-catalog.mjs --write`, and `action-capability-vectors.mjs --write`.

##### 9. `core/crates/orcaxr-archive/src/bbs/model/settings/mod.rs`, `core/crates/orcaxr-archive/src/text.rs`, `web/src/project/serialization/bbsCore.ts` (Modify)
*   **Type / Scope:** Symmetric Rust & TypeScript BBS `.3mf` Serialization
*   **Proposed Changes:** In `wipe_towers(...)` across both serializers, project effective `no_sparse_layers` into `Metadata/project_settings.config` for single-plate slices. On multi-plate saves, compute logical-AND across plates with `plate.wipe_tower.enabled == true`: write `"1"` iff `enabled_wipe_tower_plates > 0` and all have `effective_no_sparse_layers == true`, else explicitly write `"0"` (never leaving a stale `"1"` in `state.config`) and emit `Warning::WipeTowerNoSparseLayers` (handling the new variant in `core/crates/orcaxr-archive/src/text.rs`). Preserve `no_sparse_layers: None` on foreign BBS `.3mf` import.

##### 10. `core/crates/orcaxr-project/src/placement/wipe_tower.rs`, `web/src/project/objects/wipeTowerPlacement.ts`, `web/src/project/objects/wipeTowerGhost.ts` (Modify)
*   **Type / Scope:** Shared Tower Footprint Guard, Rotation Fix & Ghost Envelope Projection
*   **Proposed Changes:** Apply `cone_angle_margin` only when `wipe_tower_wall_type == "cone"` across Rust and TS parity mirrors; fix `90°` rotation origin shift (`R(alpha) * local_rect + origin`) in `check_wipe_tower` and `WipeTowerGhost`; extend `WipeTowerGhost` with optional `shortTowerEnvelope` (including `witness`). Keep short-tower conservative `wtwRib`/purge-depth math strictly in Rust `short_tower.rs` (no TS clearance math duplication).

##### 11. `tools/cross-platform/generate-short-tower-hooks.mjs` (Create), `core/crates/orcaxr-project/src/placement/short_tower_hooks_generated.rs` (Create — Generated), `core/crates/orcaxr-project/src/placement/short_tower.rs` (Create), `core/crates/orcaxr-project/src/placement/mod.rs` (Modify)
*   **Type / Scope:** Generated 9-Hook Hash Table, Allowlisted CoreXY Kinematic Table, Single `1.0 mm` Heightfield & Auto-Placement Solver
*   **Proposed Changes:**
    *   Generate per-printer whitespace-normalized SHA-256 hash sets from `web/public/profiles/` covering all 9 guarded hooks (`machine_start_gcode`, `machine_end_gcode`, `change_filament_gcode`, `before_layer_change_gcode`, `layer_change_gcode`, `filament_start_gcode`, `filament_end_gcode`, `time_lapse_gcode`, `change_extrusion_role_gcode`) across all `0.2/0.4/0.6/0.8` nozzle and bundled filament presets, verified by a workspace CI check.
    *   Implement the allowlisted per-printer kinematic table (Snapmaker U1, Elegoo Centauri Carbon; asymmetric `shroud_extents_mm`/`gantry_y_band_mm`, `max_safe_z_mm`, plus `printable_area`/`printable_height`/`gcode_flavor == "klipper"` verification on foreign `.3mf`s).
    *   Compute conservative short-tower footprint bounds (`wtwRib` squaring `align_ceil(sqrt(depth * width), perimeter_width)` + diagonal ear protrusion + brim + rotation).
    *   Implement the single `1.0 mm` max-Z heightfield + `row_max_z` engine filtered to `VolumeRole::Model` (with Layer-0-only brim/brim-ears/1-layer-skirt dilation, reusing shared mesh-decode/TRS helpers in `orcaxr-project` and reading `SAFE_KEYS` / pinned `libslic3r` fallback defaults for `brim_width`, `brim_type`, `brim_object_gap`, `skirt_loops`, `skirt_height`, `draft_shield`, `wipe_tower_rib_width`, `independent_support_layer_height`, and `raft_layers`).
    *   Implement feasible-Y-band perimeter + `0°`/`90°` auto-placement honoring `excludedCorners` (up to 4) with `5.0 mm` quantized bucket scoring (Tier 1 shroud → Tier 2 gantry Y-margin → downward overhang distance using `support_threshold_angle` horizontal-angle trig → current-corner/back-left tie-breaker), preserving `WipeTowerState.filament_id`.
    *   Implement `short_prime_tower_wire` (`Evaluate`, `PlanEnable`, `PlanDisable` writing `PatchFlag::Value(false)`) returning atomic single-undo command batches under `SettingsGuard`.

##### 12. `core/crates/orcaxr-project/src/slicing/{preflight.rs, report.rs}`, `core/crates/orcaxr-project/src/supports/interface.rs`, `web/src/project/slicing/preflight.ts` (Modify)
*   **Type / Scope:** Shared Wipe-Tower Precondition Policy & Preflight Issue Codes
*   **Proposed Changes:** Extract `check_shared_wipe_tower_preconditions` shared across `preflight.rs`, `supports/interface.rs`, and `placement/short_tower.rs` (including `single_extruder_multi_material_priming`, non-zero `extruder_offset`, `raft_layers > 0`, `max_safe_z_mm`, `independent_support_layer_height` gated on supports enabled, and `skirt_height > 1` gated on `skirt_loops > 0`). Add the 5 silent-when-off `PreflightCode` variants and 2 CUJ 4 `PreflightActionId` variants (`autoPlaceShortTower`, `disableShortTower`) in `preflight.rs`, `slicing/report.rs:238–252` (exhaustive match), and TS `SlicePreflightCode` (`preflight.ts`). Update `supports::interface` to preserve `no_sparse_layers` (`PatchFlag::Keep`) and honor 3D clearance on enabled plates.

##### 13. `core/crates/orcaxr-project/src/slicing/sidecar.rs` (Modify)
*   **Type / Scope:** Android `orcaxr.slice-output` Sidecar & Binding Validation
*   **Proposed Changes:** Add optional `shortPrimeTowerVerification` to `orcaxr.slice-output` v1 in `sidecar.rs`. Assert `shortPrimeTowerVerification.gcodeOutputHash == binding.gcodeOutputHash` whenever present; keep older v1 sidecars omitting the field valid only when `no_sparse_layers` was not enabled.

##### 14. `core/crates/orcaxr-gcode/src/short_tower_verify.rs` (Create) & `core/crates/orcaxr-gcode/src/lib.rs` (Modify)
*   **Type / Scope:** Standalone Streaming UTF-8 Causal 2.5D Heightmap & 3-Bucket Macro Verifier
*   **Proposed Changes:**
    *   Implement `ShortTowerVerifier::new(envelope_json: &str, limits: ShortTowerVerifyLimits)`, `push_utf8(&mut self, bytes: &[u8])`, and `finish(self)`.
    *   Define self-contained UTF-8 `serde_json` DTOs (matching camelCase `ClearanceEnvelope` keys including `expectedTowerRectMm`) and `ShortTowerVerifyLimits` defaults (`max_bytes = 512 MiB`, `max_lines = 20_000_000`, `max_grid_cells = 262_144`, `max_samples_per_segment = 4_096`).
    *   Implement a zero-allocation `&[u8]` line scanner (skipping `; thumbnail` base64 blocks), reuse `arc.rs` `f64` math for `G2`/`G3`, match both compatible (`;LAYER_CHANGE`, `;TYPE:Prime tower`) and BBL (`; CHANGE_LAYER`, `; FEATURE: Prime tower`) markers plus `;WIPE_START`..`;WIPE_END`, and track `G90`/`G91`, `M82`/`M83`, `G92`, `G20`/`G21`, `G10`/`G11`.
    *   Maintain `1.0 mm` fine heightmap `non_tower_z` (`~285 KiB` on U1, dilated `+0.5 * line_width + 0.71 mm`), `1D` `row_max_z` (`~1.1 KiB`), and O(1) Z-monotonic fast path.
    *   Enforce all 5 fail-closed rules: 3-bucket macro safe-Z barrier (`+2.0 mm`, `WipeTower2` + bundled end-G-code stationary commands, `G92 X/Y/Z` forbidden, independent `x_known`/`y_known` + `z_known` invalidation on `G28`/`M600`, unknown macros → `unknownOpaqueMacro`), bounded `;TYPE:Prime tower` inside `expectedTowerRectMm`, Layer-0 footprint disjointness (`layerZeroFootprintOverlap`), `0.5 mm` descent threshold for shroud/gantry checks, missing/unclosed marker checks, per-segment sample cap, and cooperative `Cancellation` → `unverifiable`.

##### 15. `core/crates/orcaxr-printer/src/workflow.rs` (Modify)
*   **Type / Scope:** Print Job Upload Policy Gate
*   **Proposed Changes:** Enforce optional `short_prime_tower_verification` on `PrintWorkflowIntent` (keeping `orcaxr-printer` free of `orcaxr-gcode`), returning `PrintSubmissionErrorCode::ShortPrimeTowerBlocked` whenever `enabled && (status != Passed || gcode_output_hash != output_hash)`.

---

#### Phase 2: WASM & Android JNI Bridges + Cross-Platform Packaging

##### 16. `core/crates/orcaxr-wasm/src/project.rs` & `core/crates/orcaxr-wasm/src/lib.rs` (Modify)
*   **Type / Scope:** Browser WASM Bindings (`core-project` & `core`)
*   **Proposed Changes:** Export `short_prime_tower` on `ProjectSession` (`project.rs`) and streaming `ShortTowerVerifier` (`new`, `pushUtf8`, `finish`) on `core` (`lib.rs`, accepting `<= 64 KiB` UTF-8 chunks). Zero new WASM packages; `orcaxr-cad` is untouched.

##### 17. `core/crates/orcaxr-android/src/project/{mod.rs, placement.rs, bindings.rs}` (Modify / Regenerate via `generate-project-jni.mjs --write`), `core/crates/orcaxr-android/src/gcode.rs` (Modify), `android/core-bridge/src/main/java/dev/orcaxr/core/{NativeProject.java, NativeGcode.java, ProjectWorkspace.kt, ProjectSession.kt, ProjectActor.kt, SliceSidecars.kt, PrintWorkflow.kt}` (Modify), `web/public/coi-serviceworker.js` (Modify) + Generated Outputs `core/browser/{core,project,printer}/**`, `web/public/{core,core-project,core-printer}/**` (Regenerate)
*   **Type / Scope:** Android JNI Bindings, Typed Kotlin Wrappers & COI Cache Bump
*   **Proposed Changes:** Expose `short_prime_tower` on `ProjectWorkspace.kt`/`ProjectSession.kt`/`ProjectActor.kt` (regenerating `bindings.rs`, adding `short_prime_tower_apply`/`short_prime_tower_disable` to `ProjectWorkspace.kt` action list) and streaming `ShortTowerVerifier` (`shortTowerVerifyOpen`, `shortTowerVerifyPush`, `shortTowerVerifyFinish`, `shortTowerVerifyClose`, `shortTowerVerifyCancel`) on `NativeGcode.java`/`gcode.rs`. Rebuild the 3 touched browser WASM packages (`core`, `core-project`, `core-printer`; skip `core-cad`) and Android JNI `.so` libraries. Bump `SHELL_CACHE` (`shell-v4` → `shell-v5`), `SLICER_CACHE` (`slicer-v1` → `slicer-v2`), and `PROJECT_CORE_CACHE` (`project-core-v1` → `project-core-v2`) in `web/public/coi-serviceworker.js` (leaving `CAD_CORE_CACHE` at `cad-core-v1`) so service-worker activation evicts stale precached and offline fallback bundles, verified by `offline-contract.mjs`.

---

#### Phase 3: Web Session, Slice Admission, DOM/WebXR UI, MCP/Voice & Localization

##### 18. `web/src/project/objects/shortPrimeTower.ts` (Create) & `web/src/project/{ProjectCoreAuthority.ts, ProjectSessionWorker.ts, projectSession.worker.ts, RustProjectSessionHost.ts, LocalProjectSessionTransport.ts}` (Modify)
*   **Type / Scope:** Web Domain Adapter & Worker Transport
*   **Proposed Changes:** Add domain-pure wire adapter `shortPrimeTower.ts`; wire `short_prime_tower` through `projectSession.worker.ts`, `ProjectSessionWorker.ts`, `RustProjectSessionHost.ts`, and `ProjectCoreAuthority.ts`. In the Web adapter (`ProjectCoreAuthority.ts` / `LocalProjectSessionTransport.ts`), return the Web-only `unavailableTypescriptFallback` status under `?project-core=typescript` and refuse slicing plates with `effective_no_sparse_layers == true`.

##### 19. `web/src/project/slicing/{SliceJobCoordinator.ts, types.ts}`, `web/src/slicer/CanonicalSlicerClientRoute.ts`, `web/src/printer/{SharedPrintWorkflow.ts, PrintJobSubmission.ts, PrintWorkflowController.ts}` (Modify)
*   **Type / Scope:** Web Preflight Composition, Inline Slice-Admission Gate & Upload Enforcement
*   **Proposed Changes:** Compose `core-project` WASM short-tower preflight inside Web's existing `CanonicalSlicePreflightPort` implementation (no separate preflight port on `CanonicalSliceJobCoordinator`). Define domain-pure `SliceOutputVerifierPort` and non-retryable `ShortPrimeTowerVerificationError` (`retryable: false`); run streaming `ShortTowerVerifier` (`core` WASM, feeding `<= 64 KiB` UTF-8 chunks) inline inside `CanonicalSliceJobCoordinator` **only when `effective_no_sparse_layers == true`** before publishing `SlicePlateResult`. Enforce `'safe-no-sparse-tower'` in `CanonicalSlicerClientRoute.ts` before external CLI dispatch. Attach `shortPrimeTowerVerification` (bound to `gcodeOutputHash`) to `SlicePlateResult` (`types.ts`), enforce it before `.gcode` download and sliced `.3mf` export, and forward it through `SharedPrintWorkflow.ts`, `PrintJobSubmission.ts`, and `PrintWorkflowController.ts` into `PrintWorkflowIntent`.

##### 20. `web/src/actions/ActionContext.ts`, `web/src/workspace/{CanonicalWorkspaceController.ts, OrcaWorkspace.ts}`, `web/src/mcp/WorkspaceTools.ts`, `web/src/features/VoiceCommands.ts`, `web/src/main.ts` (Modify)
*   **Type / Scope:** Action Handlers, Live Drift, Witness Plumbing, MCP/Voice & Three.js Envelope
*   **Proposed Changes:** Wire `short_prime_tower_apply` and `short_prime_tower_disable` in `ActionContext.ts`, `CanonicalWorkspaceController.ts`, `WorkspaceTools.ts` (returning structured JSON rejection payloads), `VoiceCommands.ts`, and `main.ts`. Store any slice-admission `firstViolation` witness per `(plateId, projectRevision)` in `CanonicalWorkspaceController.ts` and pass it into `WipeTowerGhost.shortTowerEnvelope.witness` for `OrcaWorkspace.ts::rebuildWipeTowerGhost` to render progressively in Three.js (translating visually in O(1) during tower drags). Surface live drift status badges and CUJ 4/5 recovery actions (**Auto-Move Tower**, **Try Another Corner & Re-Slice**, **Show Collision**, **Use Full-Height Prime Tower**) in the workspace UI controllers.

##### 21. `web/src/ui/shortPrimeTowerCopy.ts` (Create) & `web/src/ui/dom/{SupportInterfacePanel.ts, SlicePreflightPanel.ts, mountSettingsEditors.ts}`, `web/src/ui/xr/{XrSettingsPanel.ts, XrImmersiveShell.ts}`, `web/public/l10n/*.json` + Generated `web/src/l10n/*` (Modify / Regenerate)
*   **Type / Scope:** Web DOM, WebXR UIKit & Localization
*   **Proposed Changes:** Add **"Short Prime Tower (No Sparse Layers)"** control in Prime Tower settings (indexed for `"no sparse layers"` and `"wipe_tower_no_sparse_layers"`), interactive unavailable diagnostic panel (3-part layout: headline, 1-line cause with part name and mm deficit, single-action recovery), CUJ 4 `autoPlaceShortTower` / `disableShortTower` / `reveal` preflight buttons in `SlicePreflightPanel.ts`, synchronized shortcut chip in `SupportInterfacePanel.ts`, and non-scrolling WebXR panel layout (`XrUiAdapter`). Avoid middle-dot `·` in UI strings (pseudo-localization uses `·` as padding and strips it in `unpseudo()`) and sync `web/public/l10n/*.json` + `web/src/l10n/*` via `l10n:sync`.

---

#### Phase 4: Android 2D/XR UI, Slice Admission, MCP/Voice & Localization

##### 22. `android/app/src/main/java/dev/orcaxr/nativeapp/prepare/ShortPrimeTowerSection.kt` (Create) & `SupportInterfaceSection.kt`, `ProcessSettings.kt`, `ProcessSettingsCard.kt`, `PrepareModel.kt`, `SliceOutputs.kt` (Modify)
*   **Type / Scope:** Android Prepare UI & Inline Slice-Admission Gate
*   **Proposed Changes:** Build Compose **"Short Prime Tower (No Sparse Layers)"** control, synchronized Easy-Release shortcut chip, and CUJ 4 preflight card actions (`autoPlaceShortTower`, `disableShortTower`, `reveal`) with 3-part layout and `58.dp` XR touch target floor. Inside `PrepareModel.kt`, enforce `ExternalSlicerPolicy.supports(resolved.engine, "safe-no-sparse-tower")` before external dispatch. When `effective_no_sparse_layers == true`, tee the post-thumbnail `.gcode` stream into `ShortTowerVerifier` (with `shortTowerVerifyClose`/`Cancel` in `finally`) inline *before* calling `SliceOutputs.writeSidecar` or publishing download/send handles, storing any `firstViolation` witness for the 3D ghost and surfacing the two single-action recovery buttons on block.

##### 23. `android/app/src/main/java/dev/orcaxr/nativeapp/workspace/WipeTowerGhost.kt`, `android/app/src/main/java/dev/orcaxr/nativeapp/xr/ui/{SpatialInspector.kt, SpatialTabletopPreview.kt}`, `android/app/src/main/java/dev/orcaxr/nativeapp/device/DeviceModel.kt`, `android/app/src/main/java/dev/orcaxr/nativeapp/send/SendFlow.kt` (Modify)
*   **Type / Scope:** Android Filament/SceneCore Envelope & Print Send Gate
*   **Proposed Changes:** Project `WipeTowerGhost.shortTowerEnvelope` (including `witness`) in Filament (`WipeTowerGhost.kt`, decomposed into existing `MarkerShape.box`, `boxEdges`, and `squareOutline` primitives) and in Android XR SceneCore (`SpatialTabletopPreview.kt`, unlit `CustomMesh` batch). Enforce `shortPrimeTowerVerification.status == "passed"` (bound to `binding.gcodeOutputHash`) inside `DeviceModel.kt` and `SendFlow.kt` before Moonraker upload whenever `shortPrimeTowerVerification.enabled == true`.

##### 24. `android/app/src/main/java/dev/orcaxr/nativeapp/project/ProjectModel.kt`, `shell/{AppActions.kt, ActionTexts.kt}`, `android/app/src/test/java/dev/orcaxr/nativeapp/shell/AppActionsTest.kt`, `tools/cross-platform/android-tokens.mjs`, `mcp/tools/{PrintSettingsTools.kt, SliceTools.kt}`, `android/app/src/main/res/values/strings.xml`, `contracts/android-strings.json` (Modify) + Generated `android/app/src/main/res/values-*/strings.xml`, `android/app/src/main/java/dev/orcaxr/nativeapp/theme/OrcaActionGlyphs.kt` (Regenerate)
*   **Type / Scope:** Android Actions, Structured MCP/Voice Responses & Strings
*   **Proposed Changes:** Register `short_prime_tower_apply` and `short_prime_tower_disable` in `ProjectModel.kt`, `AppActions.kt`, `ActionTexts.kt`, `tools/cross-platform/android-tokens.mjs` (`APP_ACTIONS`), and update `AppActionsTest.kt` (`234` → `236`). Return structured rejection payloads (`reasonCode`, `plateId`, `blockingObjectIds`, `clearanceDeficitMm`, `suggestedPositionMm`) in `PrintSettingsTools.kt` and `SliceTools.kt`. Update `strings.xml` and `contracts/android-strings.json`, and regenerate locale catalogs and action glyphs via `node tools/cross-platform/android-strings.mjs --write` and `node tools/cross-platform/android-tokens.mjs --write`.

---

#### Phase 5: Cross-Platform Tests, Golden Vectors & Maintained Documentation

##### 25. `tools/cross-platform/short-prime-tower-vectors.mjs` (Create), `testdata/cross-platform/short-prime-tower-vectors.json` (Create — Generated), `tools/cross-platform/{wipe-tower-vectors.mjs, project-wasm-test.mjs}`, `testdata/cross-platform/wipe-tower-vectors.json`, `web/package.json` (Modify / Regenerate)
*   **Type / Scope:** Cross-Host Determinism & Adversarial Golden Vectors
*   **Proposed Changes:** Generate golden JSON vectors (`testdata/cross-platform/short-prime-tower-vectors.json`) wired into `web/package.json` (`settings:verify`) and consumed by Rust workspace tests, Browser WASM (`project-wasm-test.mjs`), and Android `:core-bridge` JNI unit tests.
    *   *Adversarial G-code corpus:* diagonal `G1 X Y Z` plunge, low-Z `T<n>` / `SM_PRINT_PREEXTRUDE_FILAMENT` / `M6211` / `PRINT_END`, CoreXY gantry collision at `|X_part - X_tower| = 180 mm`, helical `G2`/`G3` collision, `G91` relative Z-drop, `G92 X/Y/Z` coordinate shift, `G28`/`M600` missing post-macro Z restore (`z_known = false`), unknown opaque macro (`unknownOpaqueMacro`), missing `;LAYER_CHANGE` (`missingLayerMarkers`), unclosed `;TYPE:Prime tower` (`unclosedPrimeTower`), Layer-0 support brim overlapping tower base (`layerZeroFootprintOverlap`), and `4,096`-sample DoS cap (`unverifiable`).
    *   *Negative-control corpus (zero false positives on enabled short-tower slices):* patched Snapmaker U1 short-tower slice (`WipeTower2` low-Z `G4 S0`/`G92 E0`/`M220 B`/`M220 R`, `Auto Lift`, `TIMELAPSE_TAKE_FRAME`, `TIMELAPSE_STOP`, `DEFECT_DETECTION_DETECT`, `0.20 mm` support top-Z, scarf seams, ironing, wipe-while-retracting) and patched Elegoo Centauri Carbon SEMM short-tower slice (`enable_arc_fitting = 1`, `M749`).

##### 26. `core/crates/orcaxr-gcode/tests/short_tower_bench.rs` (Create), `core/crates/orcaxr-project/tests/short_tower_bench.rs` (Create), `web/src/project/__tests__/short-prime-tower.test.ts` (Create), `web/src/ui/dom/__tests__/ShortPrimeTowerPanel.test.ts` (Create), `android/app/src/test/java/dev/orcaxr/nativeapp/prepare/ShortPrimeTowerTest.kt` (Create)
*   **Type / Scope:** Release Benchmarks & Web / Android Unit / UI / Fallback Tests
*   **Proposed Changes:** Add `orcaxr-gcode/tests/short_tower_bench.rs` (`--release` ignored benchmark verifying `< 2 MiB` heap and `< 150 ms` on a `100 MiB` G-code stream) and `orcaxr-project/tests/short_tower_bench.rs` (`--release` ignored benchmark measuring 2M-facet heightfield planning `< 100 ms` and cached evaluation `< 0.2 ms`). Test Rust WASM vs. TS `semanticHash` parity for `noSparseLayers` (`undefined`, `false`, `true`), `PatchFlag` `keep`/`clear`/`value`, single-step atomic Undo/Redo, multi-plate fail-closed `"0"` BBS export (including stale `"1"` overwrite), degraded `?project-core=typescript` refusal, foreign `.3mf` import preservation and printer-spec spoofing guards, pinned `0001–0005` CLI attestation, `excludedCorners` multi-retry termination, and Android Compose / MCP structured refusals.

##### 27. `GEMINI.md`, `docs/engineering/{project-contracts.md, slicing.md, xr-and-ui.md, native-core.md}` (Modify) & `docs/parity.md` (Regenerate via `tools/parity/`)
*   **Type / Scope:** Maintained Architecture & Parity Documentation
*   **Proposed Changes:** Update canonical contracts, engine patch notes, XR/UI surface notes, native-core evidence, and `GEMINI.md` (keeping it under ~500 lines) in the same commit as code changes; regenerate `docs/parity.md` via `tools/parity/`, keeping real-machine Snapmaker U1 and Elegoo Centauri Carbon hardware qualification gates unchecked until physical measurements and dry-run prints pass.

---

### Verification Plan

*   **Engine C++ Build, Provenance & Fixtures:**
    *   After completing Phase 0 #3's Emscripten `6.0.2` rebuild and artifact copy, pass `npm --prefix wasm run verify:artifacts`, `npm --prefix web run security:check`, `npm --prefix web run parity:artifacts`, `npm --prefix wasm run test:wave`, `npm --prefix wasm run test:support-interface`, and `npm --prefix wasm run test:short-prime-tower`.
    *   Regenerate reference manifests (`tools/native-engine/generate-slice-fixtures.mjs` + `tools/native-engine/slice-reference.mjs`), verify timestamp-normalized byte-identical output on all 11 existing fixtures with `wipe_tower_no_sparse_layers = 0`, rebuild both Android native ABIs (`tools/native-engine/build-engine.py` + `tools/native-engine/build-engine-adapter.py`), and pass `tools/native-engine/test-engine-package.py`, `tools/native-engine/test-engine-adapter.py`, and `tools/native-engine/emulator-slices.py` (probe and `--adapter` modes) including the 12th `u1-short-prime-tower` fixture.
    *   Verify Docker CLI build (`server/Dockerfile` with pinned `0005-safe-no-sparse-prime-tower.patch`) and run `node tools/cross-platform/external-slicer-vectors.mjs` + `npm --prefix web run parity:verify`.
*   **Rust Core Compilation, Unit Tests & Release Benchmarks:**
    *   `cargo test --manifest-path core/Cargo.toml --workspace` covering `orcaxr-project`, `orcaxr-archive`, `orcaxr-gcode`, `orcaxr-printer`, and `orcaxr-contracts` (including the generated 9-hook `web/public/profiles/` template-hash CI assertion).
    *   `cargo test --release --manifest-path core/Cargo.toml -p orcaxr-gcode --test short_tower_bench -- --ignored --nocapture` verifying `< 2 MiB` heap and `< 150 ms` on a `100 MiB` G-code stream (measured on host x86_64 and Android ARM64 separately).
    *   `cargo test --release --manifest-path core/Cargo.toml -p orcaxr-project --test short_tower_bench -- --ignored --nocapture` verifying 2M-facet heightfield planning `< 100 ms`.
*   **Cross-Platform 3-Package WASM, JNI & Golden Vector Parity:**
    *   Build and package the 3 modified browser WASM bundles (`core-cad` unchanged):
        *   `python3 tools/cross-platform/build-wasm.py && node tools/cross-platform/package-browser-core.mjs --write`
        *   `python3 tools/cross-platform/build-wasm.py --project && node tools/cross-platform/package-browser-core.mjs --project --write`
        *   `python3 tools/cross-platform/build-wasm.py --printer && node tools/cross-platform/package-browser-core.mjs --printer --write`
    *   Rebuild Android JNI (`python3 tools/cross-platform/build-android.py`), verify artifacts (`python3 tools/cross-platform/verify-artifacts.py --wasm --project-wasm --printer-wasm --cad-wasm`), and run `npm --prefix web run core:verify`, `node tools/cross-platform/project-wasm-test.mjs`, and `node tools/cross-platform/short-prime-tower-vectors.mjs`.
*   **Web Typecheck, Lint, Localization, Bundle Size & Tests:**
    *   `npm --prefix web run l10n:verify && npm --prefix web run l10n:sweep && npm --prefix web run settings:verify && npm --prefix web run architecture:check && npm --prefix web run typecheck && npm --prefix web run lint && npm --prefix web run format:check && npm --prefix web run size:check && npm --prefix web run offline:check` plus full `./scripts/quality.sh`.
*   **Android Gradle Tests:**
    *   `./android/gradlew -p android :core-bridge:testDebugUnitTest :app:testDebugUnitTest --dependency-verification strict` (plus 4 KiB and 16 KiB page-size emulator instrumentation checks for `:core-bridge`).
*   **Required Safety Test Matrix:**
    *   Every fail-closed predicate must have dedicated positive and negative unit/golden tests: allowlist lookup (U1, Elegoo Centauri Carbon, unknown printer, spoofed `printable_area`/`gcode_flavor`), max-Z ceiling (`266.5 mm` U1 / `254.0 mm` Elegoo CC), all 9 G-code hooks + `state.custom_gcode`, Tier 1 shroud box, Tier 2 full-X gantry band, Layer-0-only brim dilation, all incompatible print modes (including `single_extruder_multi_material_priming`, `extruder_offset`, `raft_layers`, `independent_support_layer_height` with supports on/off, and `skirt_loops = 0`), 3-bucket macro barrier (`WipeTower2` stationary commands, `G92 X/Y/Z` forbidden, independent `x_known`/`y_known` + `z_known` invalidation, unknown macro → `unknownOpaqueMacro`), exact `;LAYER_CHANGE`/`;TYPE:Prime tower` + `expectedTowerRectMm` bound + Layer-0 disjointness, `0.5 mm` descent threshold, per-segment `4,096`-sample DoS cap (`unverifiable`), `?project-core=typescript` refusal, and pinned `0001–0005` CLI attestation.
*   **Explicitly Open Physical Hardware Qualification Gate (Not Closed by CI):**
    *   [ ] Measure physical printhead shroud extents `(-X, +X, -Y, +Y)`, gantry rod clearance `H_rod`, and dock/chute corridors on real **Snapmaker U1** and **Elegoo Centauri Carbon** printers.
    *   [ ] Complete physical dry-run (filament unloaded / air-print + camera verification) and real multi-material short-prime-tower print qualification on both printers before removing the hardware-qualification notice.

--------------------------------------------------------------------------------

*Drafted with EGM*
