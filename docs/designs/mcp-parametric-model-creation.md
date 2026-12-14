# MCP Parametric Model Creation for OrcaXR

* **Author:** ignacio
* **Status:** Proposed
* **Date:** 2026-12-13

---

## Overview

OrcaXR prepares, inspects, paints, and slices 3D models for Klipper/Moonraker printers—including the 4-head Snapmaker U1 toolchanger and the single-extruder Elegoo Centauri Carbon—across Web, WebXR, Android, and Android XR. OrcaXR's Model Context Protocol (MCP) surfaces let AI agents inspect the workspace, transform and paint existing objects, audit printability, slice plates, and send jobs to printers, but agents have no structured way to create parametric 3D models or import external CAD outputs onto the active build plate.

This design defines MCP model-creation and external-CAD-import tools across OrcaXR's embedded Android MCP server (with tiered access for on-device Gemini Nano and LiteRT Gemma) and browser WebMCP (a browser-to-MCP WebSocket bridge using `@jason.today/webmcp` where `OrcaWebMcpClient` connects a browser tab to a local MCP bridge and `McpToolHost` registers tools). Delivery is staged across standalone prerequisites plus four phases:

* **Prerequisite PRs (Pre-Phase 0):** Independent fixes for existing `McpServer.kt` concurrency/auth/CORS gaps and nozzle-aware thin-wall thresholds in `printability.rs`.
* **Phase 0 (External CAD Bridge):** Sandboxed `model_import` backed by OrcaXR's existing untrusted import and STEP tessellation pipelines plus single-object nozzle-aware printability auditing.
* **Phase 1 (Offline Parametric Core):** A standalone permissively licensed pure-Rust `orcaxr-cad` crate (pinned to Rust `1.94.1`, backed by `larsbrubaker/manifold-rust` gated by a mandatory spike) compiled into a fourth lazy-loaded browser WASM artifact (`core-cad`) in a disposable Web Worker and an in-process single-flight Android JNI worker.
* **Phase 2 (Schema-1 `.3mf` Persistence & Commits):** Inline `ProjectObject::extension_data` recipe persistence, `bodyTag`-keyed multi-volume reconciliation, content-addressed conflict checks, and cross-platform staged commits (`upsertParametricObject` / `detachParametricObject`).
* **Phase 3 (5-Tool MCP Surface & On-Device AI Tiering):** Shared 5-tool MCP registration (`model_draft`, `model_commit`, `model_update_params`, `model_inspect`, `model_import`), human-confirmed override modals, and single-turn parameter editing for on-device Gemini Nano and LiteRT Gemma.

## The Problem

Users and AI agents trying to go from a functional requirement ("make a wall-mount bracket for a 42 mm sensor with M4 countersunk holes and a 2-color label") to a sliced print on a Snapmaker U1 or Centauri Carbon encounter four gaps:

1. **No closed loop between CAD authoring and print constraints.** External CAD tools and external CAD MCP servers (`build123d-mcp`, `solidcraft-cli`, `sculta-mcp`, OpenSCAD) generate geometry without printer or plate constraints: they do not know the active OrcaXR build plate's usable `WorkspaceBed` volume, the printer's loaded filament slots, the active nozzle diameter and line width, or OrcaXR's printability diagnostics (overhangs, thin walls, bed contact). Agents export a static mesh and require manual handoff to discover that a wall is thinner than two extrusion lines or a bracket exceeds the bed.
2. **Offline and standalone XR/mobile workflows have no desktop CAD sidecar.** On Galaxy XR, Android tablets, and browser-only WebXR sessions, users cannot run local Python/OpenCASCADE desktop MCP servers alongside OrcaXR. Without an offline modeling engine compiled into OrcaXR's shared Rust core (`wasm32-unknown-unknown` and Android JNI), standalone XR operators and on-device assistants (Gemini Nano / LiteRT Gemma + voice) are limited to raw primitives (`add_primitive`), planar cuts, and embossing.
3. **Static mesh imports discard parametric intent.** Importing a baked STL or 3MF erases named parameters and feature relationships. When a test print reveals that a screw hole needs +0.2 mm clearance or a wall needs +1 mm thickness, the user or agent must rebuild externally and re-import from scratch—losing plate placement, object transforms, per-volume filament assignments, and per-object process settings, or risking silent loss of manual facet paint.
4. **Existing OrcaXR MCP and printability gaps block automated workflows.**
   * Neither Android MCP nor WebMCP exposes a sandboxed `model_import` tool for external STEP/3MF/STL/OBJ workflows.
   * OrcaXR's existing `printability` analyzer hardcodes thin-feature detection to `1.0 mm` (ignoring active `nozzle_diameter` and `line_width`) and evaluates the entire plate on every call rather than a single candidate model.
   * Android's embedded `McpServer` currently runs an unbounded thread pool with pre-auth unbounded line/header reads, wildcard CORS, and `?token=` query-string authentication, making heavy compute or file-import tools unsafe over LAN without hardening first.
   * On-device Android LLMs (`AICoreEngine` Gemini Nano at 4,096 total / 192 output tokens; `LiteRtEngine` Gemma at 4,096 tokens on `<7 GB` RAM devices, both text-only in single-turn tool-call loops) cannot fit multi-node custom text scripts within 192 output tokens, cannot run multi-turn inspect-then-edit loops, and cannot accept PNG image blocks.

## Goals

* **Ship security and printability prerequisites independently (Pre-Phase 0):** Harden Android `McpServer` connection/pre-auth/CORS/auth limits and make `printability.rs` thin-wall thresholds nozzle- and line-width-aware without waiting on parametric CAD.
* **Unblock external CAD pipelines first (Phase 0):** Expose a sandboxed `model_import` MCP tool (supporting 3MF, STL, OBJ, AMF, ZIP, and host STEP tessellation via OrcaXR's existing untrusted import pipelines) alongside a single-object, nozzle-aware printability audit across Android MCP and WebMCP.
* **Enable offline, deterministic parametric modeling across Web and Android (Phases 1–3):** Allow MCP agents to build functional multi-material 3D-printable parts (2D profiles with exact offsets and fillets, primitives, extrude, cavity-subtraction enclosures, transforms, linear/circular patterns, watertight 3D booleans, and semantic multi-body filament role tags) using a permissively licensed pure-Rust `orcaxr-cad` crate in `core/`.
* **Return printability diagnostics within each draft evaluation:** Expose a compact 5-tool MCP surface (`model_draft`, `model_commit`, `model_update_params`, `model_inspect`, `model_import`) over a canonical typed JSON Operation Graph with inline scalar parameter expressions. Every draft evaluation verifies post-`Float32`-quantization 2-manifold watertightness and returns nozzle-calibrated, feature-attributed printability and clearance diagnostics before committing to the plate.
* **Match tool exposure to model capabilities:** Expose full parametric authoring, parameter edits, and opt-in bounded 2D SVG section/orthographic views to external MCP clients (desktop, IDE, WebMCP), and enable single-turn schema-constrained `model_update_params` and compact text `model_inspect` on Gemini Nano and LiteRT Gemma within their 4,096-token budget by injecting compact parameter context directly into the assistant prompt.
* **Preserve standard `.3mf` interoperability and protect manual edits:** Commit watertight canonical meshes as single undoable plate transactions (`executeStaged`), and store parametric recipes inline in schema-1 `ProjectObject::extension_data` (never in user-mutable `Auxiliaries/` and never in project-global `state.extension_blobs`). Keep baked meshes authoritative on project open without auto-evaluating embedded recipes. Preserve plate placement, transforms, settings, and tagged filament assignments across parameter edits, and require explicit user confirmation before overwriting manual facet paint or destructive mesh edits.
* **Protect existing OrcaXR performance, stability, and bundle budgets:** Keep `core/browser/project` (`orcaxr_core_bg.wasm`) `< 12 MiB` by isolating CAD into a fourth lazy-loaded browser WASM artifact (`core-cad`, `< 4 MiB`, excluded from Workbox precache) in a disposable Web Worker (and a bounded, cooperatively cancellable single-flight worker on Android), enforce hard CPU/memory/triangle/wire limits, and verify same-target bit-exactness plus cross-target geometric equivalence (`<= 1e-4 mm`) across `x86_64`, `wasm32`, and Android `arm64-v8a` (gated by the Phase 1 spike).

## Non-Goals

* **No full mechanical 2D constraint solver or kinematic assembly solver in v1:** Coincident/tangent/parallel sketch constraint solving and multi-part articulated joints are out of scope for v1.
* **No arbitrary 3D curved-edge rolling-ball fillets, variable-radius blends, NURBS surfacing, general concave polyhedral 3D shelling, polyline sweeps, planar mesh chamfers, or bundled TrueType fonts in v1:** Functional brackets, mounts, and enclosures are covered via 2D-first exact fillets/offsets and cavity-subtraction enclosure helpers; parts requiring full B-Rep variable fillets use external CAD tools via `model_import`, and SVG/text/connector operations reuse host OrcaXR tools or wait for v2.
* **No bespoke text CAD DSL as the canonical authoring or storage format:** A custom text grammar consumes scarce prompt tokens in 4,096-token on-device models and adds parser and schema-migration maintenance. Any optional human-readable text projection onto the JSON Operation Graph is deferred out of v1.
* **No free-form CAD authoring or image-based inspection loops on 4k-context text-only on-device models:** Gemini Nano and low-RAM LiteRT Gemma receive `model_update_params` and compact structured text `model_inspect` only.
* **No direct embedding of GPL-3.0 (`wrong-nebula/sculta`) or Rust-1.95 `truck` (`tangency-labs/solidcraft`) code into `core/`:** `core/` remains permissively licensed (MIT, Apache-2.0, BSD-2-Clause, BSD-3-Clause, ISC, Zlib, Unicode-3.0) and pinned to OrcaXR's workspace Rust `1.94.1` toolchain.
* **No auto-evaluation of embedded parametric recipes on `.3mf` open:** Opening a `.3mf` always renders the stored baked canonical mesh.
* **No automatic intent-anchored paint re-projection across changed topology in v1:** Preserving manual facet paint across topology changes via per-face provenance re-projection is deferred to v2; v1 uses content-addressed conflict detection with explicit `fork_new_object`, `detach_parametric`, or human-confirmed `request_override`.
* **No Rust software 3D PNG rasterizer in `orcaxr-cad`:** Structured numeric measurements are primary, with opt-in bounded 2D vector SVG projections (`<= 64 KiB` text). Shaded PNG inspection of committed plate objects uses existing host viewport capture (`capture_viewport_screenshot` on Android; Three.js canvas on Web).

## Open Questions

* **Question 1 (`manifold-rust` Phase 1 Go/No-Go Spike):** Does `larsbrubaker/manifold-rust` (Apache-2.0) pass all five mandatory Phase 1 gates—compilation under pinned Rust `1.94.1` (edition 2024), lazy-loaded `core-cad` `orcaxr_core_bg.wasm` binary size `< 4 MiB`, zero-advisory `cargo-audit` and permissive SPDX license check, same-target bit-exact repeatability plus cross-target geometric/topological equivalence (`<= 1e-4 mm`) across `x86_64`, `wasm32`, and Android `arm64-v8a` with acceptable mobile peak RSS on adversarial 256-instance patterns, and zero manifold failures on a chained coplanar/tangent boolean stress suite—or must Phase 1 pause for the C++ `elalish/manifold` fallback addendum?

## Critical User Journeys (CUJs)

### CUJ 1: External MCP Agent Authors, Audits, Fixes, and Commits a Multi-Material Functional Part

* **Given:** OrcaXR (Web or Android/XR) is open with a Snapmaker U1 profile active (`0.4 mm` nozzle, `0.42 mm` default line width, 4 loaded filaments) and an external MCP client (such as Claude Code or Cursor) is connected.
* **When:** The agent submits a multi-body JSON Operation Graph (a sensor bracket with a 2D-filleted outline, M4 mounting holes, and a raised label body with `bodyTag: "label"` and `filamentRole: "accent"`) via `model_draft`. The response reports a thin-wall warning (`0.60 mm < 0.84 mm` minimum derived from `2.0 * 0.42 mm` line width) attributed to node `"label_rim"`. The agent calls `model_draft` again with `rim_thickness` increased to `1.2 mm`, verifies clearance via `model_inspect` (structured numeric measurements plus an opt-in 2D Z-section SVG), and commits the draft via `model_commit`.
* **Then:** The draft iterations create zero canonical Undo entries and do not invalidate existing plate state. `model_commit` places one watertight, post-`Float32`-verified multi-volume `ProjectObject` onto the build plate as a single undoable transaction, maps `filamentRole: "accent"` via `filament_role_map` to the requested filament slot, stores the recipe inline in `ProjectObject::extension_data`, and leaves the object ready for slicing.

### CUJ 2: Offline Android / XR User Adjusts Fit Tolerance via On-Device Assistant

* **Given:** A user opens a `.3mf` containing a parametric enclosure on an offline Android tablet or Galaxy XR headset with on-device Gemini Nano or LiteRT Gemma enabled, and the parametric enclosure is selected (or is the sole parametric object on the plate).
* **When:** The user asks via voice or chat: *"Widen the screw holes by 0.2 mm and make the wall 3 mm thick."* `OrcaAiAssistant` proactively injects a compact `<= 800`-character summary of the object's declared parameters (`hole_d=4.2 [2..12]`, `wall_t=2.4 [0.8..10]`) into the single-turn prompt, and the model invokes `model_update_params` with `{ "deltas": { "hole_d": 0.2 }, "params": { "wall_t": 3.0 } }`.
* **Then:** The update runs offline inside the bounded Android CAD worker without hitting the network, fits within the single-turn 4,096-token / 192-output-token budget, re-bakes a watertight `Float32` mesh, preserves the object's plate placement, rotation, process settings, and filament assignments, and commits one undoable update that refreshes the 3D/XR viewport.

### CUJ 3: Safe Protection of Manual Facet Paint and Destructive Mesh Edits

* **Given:** A parametric Snapmaker U1 part on the build plate has been manually painted with sparse multi-extruder color paint (or cut with `tool_cut`).
* **When:** An agent or user attempts to re-evaluate the object's parameters (`model_update_params` or `model_commit`) to change its width.
* **Then:** Content-addressed provenance verification detects the non-empty `FacetAnnotations` (or changed mesh digest/`topology_revision`) and refuses the in-place overwrite with a structured conflict report naming the protected edits and offering three explicit policies: `fork_new_object` (keep the painted mesh untouched and add the updated parametric sibling), `detach_parametric` (strip parametric binding while keeping the painted mesh untouched), or `request_override` (open an in-app/XR confirmation modal listing the exact edits to be discarded, with explicit "Overwrite", "Fork as New Object", and "Cancel" user buttons, returning `pending_confirmation` whose settlement is polled via `model_inspect(confirmation_id)`).

### CUJ 4: External Desktop CAD Pipeline Imports a STEP or 3MF Model for Slicing

* **Given:** An engineer or desktop agent builds a complex B-Rep assembly with variable-radius fillets in an external CAD tool (`build123d-mcp`, SolidCraft, or Fusion) and exports a `.step` or `.3mf` file.
* **When:** On Android LAN MCP, the agent streams the file to authenticated `POST /mcp/upload` (`Content-Type: application/octet-stream`, `X-Filename`) to obtain a single-use `upload_handle` and invokes `model_import` (or on WebMCP, supplies a user-granted browser file handle or inline payload under `700 KiB` base64).
* **Then:** OrcaXR routes the payload through its existing untrusted import pipeline (`DropIntake` classification, `ProjectModel`/`ContentProjectDocument` or `ModelImportParser` staging, `orcaxr-archive::models`, and host STEP tessellation via Android `LocalEngineClient.runStepImport` or Web `stepConverter`), commits the imported geometry onto the active plate as a single undoable transaction, returns `classification` (`static_mesh` | `imported_brep_baked` | `parametric_recipe_attached`) and `editable_params: boolean`, and returns an inline single-object nozzle-aware printability audit.

### CUJ 5: Cross-Device `.3mf` Round-Trip and External Slicer Compatibility

* **Given:** A user creates a parametric part in OrcaXR Web, saves the `.3mf` project, and later opens it on Android XR—and also opens a copy in upstream Snapmaker OrcaSlicer.
* **When:** The file is opened on Android XR without triggering a parametric edit; then later a parameter is edited on Android XR. Separately, upstream OrcaSlicer opens and slices the `.3mf`.
* **Then:** Opening on Android XR renders the stored baked canonical mesh without executing the embedded recipe, producing the same canonical project and mesh digests. Upstream OrcaSlicer opens and slices the standard `3D/3dmodel.model` watertight meshes without geometry errors. When a parameter is explicitly edited on Android XR, deterministic evaluation produces geometrically equivalent watertight `Float32` meshes (`<= 1e-4 mm`) across platforms. If an external slicer modified the baked mesh before re-import, content-hash comparison detects the mismatch and keeps the modified mesh authoritative instead of reverting the mesh to the embedded recipe.

## Technical Plan (Architecture)

### 1. Component Architecture and Crate Layering

OrcaXR keeps parametric geometry generation decoupled from canonical project authority (`orcaxr-project`) and archive packaging (`orcaxr-archive`). This separation prevents circular dependencies, keeps the existing browser `core-project` WASM binary (`orcaxr_core_bg.wasm`, `11.29 MiB`) below its hard `12 MiB` ceiling, and isolates untrusted recipe computation from live editing state.

```text
  External MCP Client (IDE / LAN)          On-Device AI (Android: Gemini Nano / Gemma)
         |                                                |
         | JSON-RPC / WebMCP (5 tools)                    | Conditional (update_params, inspect)
         v                                                v
  +-----------------------------------------------------------------------------+
  | Thin MCP Transport Adapters (Static JSON Schemas in contracts/)             |
  |   Web: web/src/mcp/ (OrcaWebMcpClient + McpToolHost + ActionRegistry)       |
  |   Android: android/.../mcp/ (Hardened McpServer + OrcaAiAssistant)          |
  +--------------------------+------------------------------+-------------------+
                             |                              |
             (model_import)  |                              | (draft / update_params / inspect)
                             v                              v
  +------------------------------------+     +----------------------------------+
  | Existing Untrusted Import Pipeline |     | Isolated CAD Execution Worker    |
  |  - DropIntake / ModelImportParser  |     |  Web: Disposable cadEval.worker  |
  |  - orcaxr-archive::models          |     |       (4th lazy WASM: core-cad)  |
  |  - STEP: Android :engine           |     |  Android: Bounded single-flight  |
  |          (runStepImport) / Web     |     |       in-process JNI worker      |
  |          stepConverter             |     |       (CadEngineBridge)          |
  +------------------+-----------------+     +----------------+-----------------+
                     |                                        |
                     |                       +----------------+-----------------+
                     |                       | core/crates/orcaxr-cad           |
                     |                       |  - JSON Operation Graph IR + Expr|
                     |                       |  - manifold-rust (Apache-2.0)    |
                     |                       |  - original_id node provenance   |
                     |                       |  - Manifold-preserving f32 bake  |
                     |                       |  - Numeric witness + Z-slice SVG |
                     |                       +----------------+-----------------+
                     |                                        |
                     |       Raw transferable Float32Array /  |
                     |       Uint32Array / ByteBuffer handoff |
                     v                                        v
  +-----------------------------------------------------------------------------+
  | Canonical Project Authority (Sole Writer + Printability & Mesh Codec Owner) |
  |  - orcaxr-project::mesh::{weld,encode} (canonical indexed-mesh + fnv1a64)   |
  |  - orcaxr-project::printability::audit_candidate_meshes (nozzle + bed)      |
  |  Web: ProjectSessionBridge (TS executeStaged -> supervisor.sync -> WASM)    |
  |  Android: ProjectActor -> orcaxr-android JNI -> orcaxr-project              |
  |  .3mf storage: 3D/3dmodel.model (baked mesh) +                              |
  |                inline ProjectObject::extension_data (parametric-binding)    |
  +-----------------------------------------------------------------------------+
```

**Dependency direction and key OrcaXR boundaries:**

* **`orcaxr-cad`** (new pure-Rust crate, pinned to workspace Rust `1.94.1`, edition 2024, zero dependency on `orcaxr-project`, `orcaxr-archive`, or `orcaxr-contracts`): owns the `serde`-typed JSON Operation Graph evaluator, bounded scalar expression evaluator (`libm` with `default-features = false`), `manifold-rust` adapter, manifold-preserving `f32` quantization and 2-manifold gate, structured numeric measurements, and 2D Z-section SVG projection. Returns raw watertight `(positions: Vec<f32>, indices: Vec<u32>, face_node_ids: Vec<u32>)` buffers per body.
* **No premature `orcaxr-geom-2d` or `orcaxr-mesh-analysis` split:** Existing `orcaxr-project` geometry and printability modules depend on `orcaxr_project::js_math` (OrcaXR's V8 12.4 fdlibm port), `picking`, and `placement`. Keeping canonical indexed-mesh encoding (`mesh/encode.rs`), FNV-1a64 hashing, and single-object nozzle-aware printability (`printability::audit_candidate_meshes`, which directly reads live `WorkspaceBed` bounds and resolved plate settings) inside `orcaxr-project` avoids circular crate dependencies and gives printability a single authority. On Web, `cadEval.worker.ts` hands raw `Float32Array`/`Uint32Array` buffers via zero-copy `Transferable` transfer to `projectSession.worker.ts`; on Android, both crates link into the same `orcaxr-android` native library.
* **`orcaxr-wasm` (`core-cad`):** Adds a fourth independent Cargo feature `cad = ["dep:orcaxr-cad"]` (never enabled under `project`, `gcode`, or `printer`), packaged into `web/public/core-cad/<setId>/orcaxr_core_bg.wasm` with a `< 4 MiB` cap and excluded from Workbox precaching (`web/vite.config.ts` `workbox.globIgnores: '**/core-cad/**'`, `coi-serviceworker.js`, `offline-contract.mjs`). `cadEval.worker.ts` dynamically loads `core-cad` only when parametric tools are invoked.
* **`orcaxr-android` (`CadEngineBridge`):** Links `orcaxr-cad` into the existing JNI library behind `catch_unwind` panic guards and cooperative `AtomicBool` cancel handles, executed on a dedicated single-flight background thread separate from `ProjectActor` (Android's serialized canonical project command actor).

---

### 2. Canonical Parametric IR (`contracts/parametric-recipe.schema.json`)

To support both external MCP clients and 4,096-token on-device LLMs without custom DSL syntax errors, parametric models use a typed, schema-validated JSON Operation Graph. Rust types live in `orcaxr-cad` (`serde`), and a single static JSON Schema (`contracts/parametric-recipe.schema.json`) is published for MCP tool discovery without adding 3-language AST code generation (neither TypeScript nor Kotlin evaluates the CAD AST). Persisted schema-1 JSON uses `camelCase` keys throughout.

**Coordinate and unit invariants (locked globally):**

* Right-handed **Z-up**, **millimeters (`mm`)**, build direction **`+Z`**, bed surface **`Z = 0`**.
* Recipes author geometry in **local Z-up object space**: 2D profiles (`rect_2d`, `circle_2d`) are centered on `(0, 0)` by default, and 3D primitives/builders accept an explicit `anchor` enum (`"bottom_center"` default so geometry rests on `Z = 0`, `"center"`, or `"min_corner"`). `placement_transform` on `model_draft` / `model_commit` sets the plate-space instance placement independently. Conversion to Three.js/WebXR Y-up meters occurs only at the browser viewport projection boundary.

**Recipe structure (schema version 1):**

```json
{
  "schemaVersion": 1,
  "units": "mm",
  "params": {
    "width": { "type": "number", "value": 60.0, "min": 10.0, "max": 250.0, "step": 0.5 },
    "wall": { "type": "number", "value": 2.4, "min": 0.8, "max": 10.0 },
    "clearance": { "type": "number", "value": 0.2, "source": "explicit" },
    "holeD": { "type": "number", "value": 4.2, "min": 2.0, "max": 12.0 }
  },
  "nodes": [
    { "id": "outer2d", "op": "rect_2d", "w": "$width", "h": 40.0, "filletR": 4.0 },
    { "id": "body", "op": "enclosure_cavity", "profile": "outer2d", "height": 20.0, "wall": "$wall", "floor": "$wall" },
    { "id": "hole", "op": "cylinder", "d": "$holeD + $clearance", "h": 10.0, "anchor": "bottom_center" },
    { "id": "holes", "op": "linear_pattern", "target": "hole", "count": 2, "step": ["$width - 16", 0, 0], "centered": true },
    { "id": "finalShell", "op": "boolean_3d", "kind": "difference", "a": "body", "b": "holes" }
  ],
  "outputs": [
    { "bodyTag": "housing", "node": "finalShell", "role": "model", "filamentRole": "primary" }
  ]
}
```

**v1 Operation Vocabulary (14 core operations, field-level contract):**

| Op | Required Fields | Optional Fields & Defaults | Output Kind |
| --- | --- | --- | --- |
| `rect_2d` | `w`, `h` (mm) | `filletR` (`0`), `segments` (`24`, max `128`) | 2D `CrossSection` |
| `circle_2d` | `d` (mm) | `segments` (`32`, max `128`) | 2D `CrossSection` |
| `polygon_2d` | `points` (`[[x,y], ...]`, 3..1024) | — | 2D `CrossSection` |
| `boolean_2d` | `kind` (`union`\|`difference`\|`intersection`), `a`, `b` | — | 2D `CrossSection` |
| `offset_2d` | `target`, `delta` (mm) | `join` (`round`\|`miter`\|`square`, default `round`), `miterLimit` (`2.0`) | 2D `CrossSection` |
| `fillet_2d` | `target`, `radius` (mm) | `segments` (`16`, max `64`) | 2D `CrossSection` |
| `box` | `x`, `y`, `z` (mm) | `anchor` (`bottom_center`) | 3D Solid |
| `cylinder` | `d`, `h` (mm) | `dTop` (`= d`), `segments` (`32`, max `128`), `anchor` (`bottom_center`) | 3D Solid |
| `extrude` | `profile`, `height` (mm) | `divisions` (`1`, max `64`), `twistDeg` (`0`), `scaleTop` (`[1,1]`), `anchor` (`bottom_center`) | 3D Solid |
| `enclosure_cavity` | `profile`, `height`, `wall`, `floor` (mm) | `lipHeight` (`0`), `anchor` (`bottom_center`) | 3D Solid |
| `transform` | `target` | `translate` (`[0,0,0]` mm), `rotateDeg` (`[0,0,0]` XYZ Euler deg), `scale` (`[1,1,1]`) | 3D Solid |
| `linear_pattern` | `target`, `count` (`1..256`), `step` (`[dx,dy,dz]` mm) | `centered` (`false`) | 3D Solid |
| `circular_pattern` | `target`, `count` (`1..256`), `radius` (mm) | `startDeg` (`0`), `sweepDeg` (`360`), `rotateItems` (`true`) | 3D Solid |
| `boolean_3d` | `kind` (`union`\|`difference`\|`intersection`), `a`, `b` | — | 3D Solid |

* **Safe scalar expression grammar:** Numeric scalar fields (and numeric elements of 2D/3D vector literals) accept finite numbers or bounded strings (`<= 256` chars, max AST depth `8`) supporting `$param` references, standard operator precedence (`()` > unary `-` > `* /` > `+ -`), and allowlisted math functions (`min`, `max`, `clamp`, `abs`, `sin`, `cos`, `sqrt`, constant `pi`, angles in degrees for `sin`/`cos`). No loops, recursion, string eval, or I/O. All transcendentals route through `libm` (`default-features = false`). Division by zero or `NaN`/`Inf` fails closed with `expr_non_finite`; syntax or unknown-param errors fail with `expr_invalid`.
* **Print-tolerance defaults:** `model_inspect` exposes read-only recommended fit clearances for the active printer profile (snug/sliding/loose mm). Agents persist chosen values as explicit numbers inside `params` (`source: "explicit"` or `"profile_snapshot"`), so switching printers never mutates existing geometry silently.

---

### 3. Geometry Kernel Pipeline, Determinism, and Post-`Float32` Gate

**Backend strategy (`manifold-rust` + mandatory Phase 1 spike):**

* `orcaxr-cad` wraps `larsbrubaker/manifold-rust` (Apache-2.0, pure Rust) behind an internal `SolidBackend` module boundary (`eval_recipe -> RawBakedBuild`).
* Each node in deterministic topological order receives a 1-based `u32` `original_id` indexing into the recipe's node table. Because `manifold-rust` preserves `original_id` across 3D booleans, every output triangle maps back to its originating `node.id`, enabling feature-attributed printability warnings in v1 and intent-anchored paint re-projection in v2.
* **Fallback stop-gate:** If the Phase 1 spike fails any of the five go/no-go gates in Open Question 1, Phase 1 pauses for a dedicated C++ `elalish/manifold` build/provenance addendum (a separate Emscripten WASM module loaded in `cadEval.worker.ts`, an isolated Android `:cad` service process because C++ aborts cannot be caught in-process by Rust `catch_unwind`, and a `verify-artifacts.py` `libc++_shared.so` allowlist update).

**Bake, determinism, and single-object printability pipeline:**

1. Validate JSON IR against schema and check `EvaluationBudget` (defined once in Non-Functional Requirements), including pre-CSG per-operand caps on Android before entering opaque kernel calls (`max_boolean_operand_triangles = 60_000`, `max_pattern_total_triangles = 120_000`).
2. Evaluate nodes in topological order using `BTreeMap` only (banning `HashMap`/`HashSet` iteration order) and `libm` (`default-features = false`) for all expression and `orcaxr-cad` primitive math, polling the cooperative `AtomicBool` cancel flag between every node and pattern step (`<= 4_096` ops).
3. For each output body (`bodyTag`):
   * Apply manifold-preserving precision cleanup inside `manifold-rust` prior to `Float32` cast, snap vertices deterministically via `BTreeMap` on a `1e-6 mm` grid, and sort vertices/triangles canonically.
   * Run the post-`Float32` 2-manifold audit: assert `open_edges == 0`, `non_manifold_edges == 0`, `degenerate_triangles == 0`, finite coordinates, and `signed_volume_mm3 > 0`. Fail closed with `ParametricDiagnostic` code `f32_quantization_degenerate` (plus failing `node.id` and 3D witness coordinates) if violated.
4. Transfer raw `(positions, indices, face_node_ids)` buffers to `orcaxr-project`, which runs:
   * Canonical `application/vnd.orcaxr.indexed-mesh` encoding and FNV-1a64 digest computation via existing `orcaxr-project/src/mesh/encode.rs`.
   * Single-object nozzle-aware `printability::audit_candidate_meshes` in **plate-transformed print orientation**, checking `WorkspaceBed` bounds and resolved effective settings (`nozzle_diameter` from active extruder / `PhysicalFilament.nozzle_diameter_mm`, default `0.4 mm`; `line_width` resolving `"0"` -> `nozzle_diameter * 1.05`, `"<N>%"` -> `nozzle_diameter * N / 100`, or finite mm; `min_wall_mm = max(2.0 * line_width_mm, 0.45)`). `measure_thin_features` scales its neighbor-cell search radius to `ceil(min_wall_mm / cell_size)` and supplements grid checks with a normal-opposed ray thickness check for single-object CAD drafts so angled/curved rims (such as CUJ 1's `"label_rim"`) are detected and attributed to `node.id` via `face_node_ids`.

**Standard `ParametricDiagnostic` error codes:** `schema_invalid`, `expr_invalid`, `expr_non_finite`, `budget_exceeded`, `cancelled`, `boolean_empty`, `boolean_non_manifold`, `f32_quantization_degenerate`, `draft_expired`, `conflict_detected`, `confirmation_busy`, `step_converter_unavailable`.

---

### 4. Ephemeral Draft Sandbox, Canonical Commit, and Inline Schema-1 `.3mf` Persistence

**Host-held recipe cache + disposable worker mesh cache:**

Instead of a second mutable document store (`model_tx`) or storing `draft_id`s inside a disposable worker that gets killed on idle timeout:

* The host orchestrator (`CadWorkerClient` on Web, `CadEngineBridge` on Android) holds a **globally project-scoped** table of up to `4` active drafts (`<= 64 KiB` canonical JSON recipe each, keyed by 128-bit random `draft_id` bound to client ownership on LAN MCP).
* Baked mesh buffers (`<= 32 MiB` combined LRU) live as a recomputable cache inside the CAD worker. If `cadEval.worker.ts` terminates after its `60 s` idle timeout to reclaim non-shrinking `wasm32` linear memory, the next `model_inspect` or `model_commit` transparently re-evaluates the host-retained recipe (or returns `draft_expired` if evicted by LRU or cleared on `EditorSession.open`, `fresh_project`, or session close).
* Draft iterations never write to `AssetRepository`, never push Undo entries, never trigger IndexedDB autosave, and never invalidate sliced G-code.

**Atomic cross-platform staged commit (`model_commit` / `model_update_params`):**

* On Android, `ProjectActor` commits staged transactions through Rust `orcaxr-project/src/commands/staged.rs`. On Web, `ProjectSessionBridge` (OrcaXR's dual-authority browser coordinator that keeps `projectSession.worker.ts` and `LocalProjectSessionTransport` hash-identical, with `?project-core=typescript` fallback) executes `executeStaged` on `LocalProjectSessionTransport` (TypeScript) first and marks `workerDirty = true`, resyncing the Rust worker via `supervisor.sync`.
* To keep both platforms bit-exact without implementing CAD in TypeScript, define two additive version-1 staged commands in `contracts/project-staging.json` (`upsertParametricObject` carrying `N` pre-baked mesh `StagedAsset`s + inline `extensionData`, and `detachParametricObject`), implemented identically in Rust (`commands/staged.rs`) and TypeScript (`StagedProjectCommands.ts`, `ProjectSessionEndpoint.ts`). Each commit is one atomic Undo step (no Undo coalescing across discrete AI/voice edits) and deduplicates identical baked meshes against `state.source_assets` by FNV-1a64 digest.
* Commits validate targeted preconditions (`plate_id` existence for new objects; target `object_id` and `bakedVolumes` digests for updates) and capture a fresh `LocalGuard` (OrcaXR's project/revision/asset/history staleness guard) immediately before execution; external MCP `model_commit` and `model_update_params` also check caller-supplied `base_revision` to catch concurrent edits.
* Multi-body outputs map to one `ProjectObject` with `N` `ProjectVolume`s (`VolumeRole::Model` for printable bodies; `NegativeVolume` or `ParameterModifier` where requested, honoring `validation/graph.rs` rules that forbid `filament_id` on `NegativeVolume | SupportEnforcer | SupportBlocker`—allowing it on `ParameterModifier`—and forbid `FacetAnnotations` on all non-`Model` roles). If an update switches a volume's role from `Model` to `NegativeVolume`, `upsertParametricObject` clears its `filament_id`.

**Inline Schema-1 `.3mf` persistence (no `Auxiliaries/`, no `state.extension_blobs`):**

* Keep `schemaVersion: 1` (`Metadata/orcaxr/project-v1.json`) and emit complete watertight meshes in standard `3D/3dmodel.model` so older OrcaXR versions and upstream OrcaSlicer / Bambu Studio open and slice projects without schema migration.
* Embed the `<= 64 KiB` canonical JSON recipe **inline** inside `ProjectObject::extension_data` under `https://orcaxr.martinez.fyi/3mf/project/1/parametric-binding` (`Arc`-shared across edits in Rust, mirroring `EmbossTextConfiguration`). This avoids user-mutable `Auxiliaries/` (the 256-entry / 64 MiB user attachment folder in `ProjectScreen`), avoids project-global `state.extension_blobs` (which trigger `Warning::Extensions`, are omitted from `ClipboardData`, and leak on object deletion), and round-trips automatically through both Rust `orcaxr-archive` and browser `Bbs3mfProjectSerializer.ts`.
* Store each volume's stable `bodyTag` in `ProjectVolume::extension_data` (and omit volatile `volumeId` from `bakedVolumes`) so `DuplicateObject`, `ConvertInstanceToObject`, and `PasteObject`—which mint fresh `VolumeId`s while cloning `extension_data`—preserve parametric bindings intact without modifying `lifecycle.rs`.
* Add `parametric-binding` to a drop-on-split list in both Rust `core/crates/orcaxr-project/src/commands/split_objects.rs` and TypeScript `web/src/project/objects/splitToObjectsCommands.ts` so `Split to objects` detaches parametric binding with identical Rust/TS hashes.
* Opening any `.3mf` renders the baked canonical mesh and **never auto-evaluates** embedded recipes. If `kernelVersion` in a reopened file differs from the running `orcaxr-cad`, `model_inspect` emits a non-blocking `kernel_version_changed` notice and keeps the baked mesh authoritative until explicit re-evaluation.

**Content-addressed conflict protection and human confirmation modal:**

`ProjectObject::extension_data["https://orcaxr.martinez.fyi/3mf/project/1/parametric-binding"]` stores:

```json
{
  "schemaVersion": 1,
  "recipeFormatVersion": 1,
  "kernelId": "manifold-rust",
  "kernelVersion": "3.5.x",
  "recipeDigest": "fnv1a64:...",
  "recipe": { "...canonical <= 64 KiB JSON Operation Graph..." },
  "bakedVolumes": [
    {
      "bodyTag": "housing",
      "assetId": "asset_...",
      "assetDigest": "fnv1a64:...",
      "topologyRevision": 1
    }
  ]
}
```

Before any in-place re-evaluation commits:

1. Match each `bakedVolumes` entry by `bodyTag` against live `ProjectVolume::extension_data.bodyTag` and verify `(source.asset_id, asset_digest, topology_revision)` (where `topology_revision` increments on every topology-mutating mesh edit such as cut, repair, or simplify).
2. Verify all 5 sparse `FacetAnnotations` channels (color, support, seam, fuzzy skin, brim) via `cut.rs::collect_painted_triangles` and `annotations.refinement` (adaptive mesh subdivision for fine paint strokes) are empty.
3. Verify no user-added downstream child volumes (such as negative parts, modifiers, or emboss/SVG volumes lacking a parametric `bodyTag`) exist on the object.
4. If any check diverges (including edits made by older OrcaXR builds or external slicers), commit refuses by default (`conflict_detected`) naming affected `bodyTag`s, painted triangle counts, and modified volumes, offering three policies:
   * `conflict_policy: "fork_new_object"`: leaves the edited object untouched and commits the updated parametric model as a new sibling object.
   * `conflict_policy: "detach_parametric"`: strips `parametric-binding` and `bodyTag` while leaving the existing painted/edited mesh untouched (discarding the pending draft).
   * `conflict_policy: "request_override"`: opens an in-app / Android XR / WebXR confirmation modal listing the exact edits to be discarded with explicit user buttons ("Overwrite", "Fork as New Object", "Cancel"), returning `{ "status": "pending_confirmation", "confirmation_id": "..." }`. Safety bounds: max `1` active pending confirmation per project session (`confirmation_busy` on concurrent requests), `60 s` TTL, pinned staged snapshot counted inside the `32 MiB` transient cap so LRU draft eviction cannot drop it, re-verification of `LocalGuard` and `(bakedVolumes, paint_hash)` on user confirmation, read-only status polling via `model_inspect(confirmation_id)` (`pending` | `approved` + `revision` | `forked` + `object_id` | `rejected` | `expired`), and an explicit prohibition on exposing any MCP-callable `answer_*` override tool.

---

### 5. Shared 5-Tool MCP Surface and Tiered On-Device AI

All five MCP tool schemas and error codes are specified in static `contracts/mcp-modeling.schema.json` and wired into Android MCP (`android/.../mcp/tools/ModelingTools.kt`) and WebMCP (`web/src/mcp/ModelingTools.ts`). On Web, mutating tools (`model_import`, `model_commit`, `model_update_params`) route through `ActionRegistry` (OrcaXR's sole UI/automation mutation gateway, with `surface = 'automation'`) while read-only/ephemeral tools (`model_draft`, `model_inspect`) execute directly without adding non-UI entries to `generate-action-catalog.mjs`.

| Tool | Platforms / Tiers | Side Effect | Input Summary (`snake_case` MCP params) | Output Summary |
| --- | --- | --- | --- | --- |
| `model_draft` | External MCP (Android + WebMCP) | Ephemeral (no plate mutation) | `recipe` (JSON Operation Graph), optional `object_id` (update target), optional `plate_id`, optional `placement_transform` (`{ positionMm, rotationDeg, scale }`) | `draft_id`, `base_revision`, post-`f32` manifold metrics, mm bounding box, body list, inline single-object nozzle-aware printability diagnostics mapped to `node.id` |
| `model_commit` | External MCP (Android + WebMCP) | Mutating (1 Undo step via `executeStaged`) | `draft_id`, optional `object_id` (must match draft's `object_id` if set), `base_revision`, optional `placement_transform` (preserved on existing `object_id` unless supplied), optional `filament_role_map` (`Record<string, string>`, fallback `"T1"` on single-extruder), `conflict_policy` (`refuse` \| `fork_new_object` \| `detach_parametric` \| `request_override`) | Committed `object_id`, `volume_ids`, new `revision`, or `conflict_detected` / `pending_confirmation` |
| `model_update_params` | External MCP + **On-device Gemini Nano / LiteRT Gemma** | Mutating (1 Undo step) | Optional `object_id` (required on external MCP; defaults to selected/sole parametric object on-device), `params` (`Record<string, number\|boolean\|string>`) and/or `deltas` (`Record<string, number>`), optional `base_revision` (required on external MCP), `conflict_policy` | Updated metrics, inline printability summary, committed `revision` (or `conflict_detected` / `pending_confirmation`), bounded `<= 400`-token text summary |
| `model_inspect` | External MCP + **On-device (compact JSON only)** | Read-only | One of `draft_id`, `object_id`, or `confirmation_id`; optional `section_z_mm` (`number[]`, max 4 planes); optional `format` (`"json"` default \| `"svg"`) | For `confirmation_id`: settlement state. Otherwise default: compact `<= 400`-token JSON measurements (bounds, volume, clearances, bed contact, printer fit-tolerance defaults, declared `params`, `editable_params`, `node_provenance`, printability defects; inspects stored baked mesh on reopened `.3mf` without auto-eval). Opt-in `svg`: bounded 2D planar Z-section contour SVG (`<= 64 KiB` text via `manifold-rust` `slice()`) |
| `model_import` | External MCP (Phase 0, Android + WebMCP) | Mutating (1 Undo step via existing import staging) | Android: `upload_handle` (from `POST /mcp/upload`) or user-granted `content://` `uri`. WebMCP: user-granted browser file handle or inline base64 `<= 700 KiB` (never raw host paths). Optional `source_units` (`mm` default \| `in` \| `m`, applied only to unitless STL/OBJ), optional `plate_id` | Committed `object_id`, `classification` (`static_mesh` \| `imported_brep_baked` \| `parametric_recipe_attached`), `editable_params`, unit-range warning if `< 1 mm` or exceeding `WorkspaceBed`, inline single-object nozzle-aware printability audit (or `step_converter_unavailable` on Web without `stepConverter`) |

**Tiered on-device AI integration (`OrcaAiAssistant.kt`):**

* `OrcaAiAssistant.query()` runs a single tool-call turn per user prompt. To make CUJ 2 work within `AICoreEngine`'s 4,096-token / 192-output-token budget, `promptWithContext` injects a compact `<= 800`-character summary (`object_id` and `param=value [min..max]`) for the selected or sole parametric object on the active plate (mirroring `buildCompactFilamentContext`).
* Register only `model_update_params` and compact-JSON `model_inspect` in `ASSISTANT_TOOL_NAMES` with `< 140`-character descriptions, and include `model_update_params` in the per-query top-10 tool set only when a parametric object is present/selected (avoiding the `"wall"` keyword collision with `update_print_settings`). On conflict, return a `VoiceParametricConflictHandoff` that opens `ParametricOverrideDialog`.
* Keep `model_draft`, `model_commit`, `model_import`, and SVG outputs exclusive to external MCP clients so authoring tool definitions and large payloads do not consume on-device context.

---

### 6. Prerequisite Security Hardening and Import Transport

To avoid gating live printer-server security fixes on a multi-phase CAD rollout, `McpServer.kt` hardening and nozzle-aware `printability.rs` land first as **Prerequisite PRs (Pre-Phase 0)**:

* **Bounded connection & worker pools (`McpServer.kt`):** Separate long-lived blocking SSE/WebSocket sessions (max `4` concurrent) from short-lived HTTP request workers (fixed pool of `8` workers, strict `10 s` socket read timeout `soTimeout`, max `8 KiB` request line, max `64` headers / `32 KiB` total header bytes, and WebSocket `payloadLen < 0` rejection before array allocation). Add a dedicated CAD admission semaphore bulkhead (max `1` running + `1` queued; return `503 Service Unavailable` + `retry_after_ms` immediately above cap, prioritizing local on-device requests).
* **CORS, Host, and Auth tightening (`McpServer.kt` / `McpAuth.kt`):** Remove wildcard `Access-Control-Allow-Origin: *` unconditionally on both loopback and LAN (including `handleSse:215`), allowing only loopback or user-configured origins, and validate the `Host` header against DNS rebinding. Reject `?token=` query-string authentication immediately with `401 Unauthorized` on all `POST` and `/mcp/upload` routes, requiring `Authorization: Bearer` headers (and document explicit auth handling for browser SSE/WS upgrade clients).
* **Raw binary upload staging (`POST /mcp/upload`):** Accept authenticated `Content-Type: application/octet-stream` with `Content-Length <= 64 MiB` and sanitized `X-Filename` header (avoiding a hand-rolled `multipart/form-data` parser inside raw `ServerSocket` code). Stream bytes directly to private `cacheDir` (max `2` concurrent staged uploads, `128 MiB` aggregate temp disk quota, `300 s` TTL, swept on consumption/expiry/server stop), returning a single-use `upload_handle` consumed by `model_import`.
* **WebMCP outbound size guard (`OrcaWebMcpClient.ts`):** Enforce `MAX_WIRE_MESSAGE_LENGTH = 1_000_000` on outbound `send()` payloads as well as inbound `onmessage` frames so oversized tool replies fail with a clear error rather than saturating the WebSocket bridge.

## Alternatives Considered

### Alternative A: Direct Integration of `wrong-nebula/sculta` into `core/`

* **Pros:** Compact ~1.5 MB native/WASM binary, 4-tool MCP surface (~900 tokens), declarative pipe syntax with semantic selectors, built-in manifold checks, and built-in CPU-only PNG and SVG rendering.
* **Cons:** Licensed under **GPL-3.0-or-later**, imposing copyleft obligations on any linked binary (`core/` WASM and Android APK), whereas OrcaXR isolates AGPLv3 `libslic3r` behind a separate WASM/`:engine` boundary. Its custom pipe DSL consumes scarce tokens on 4,096-token on-device mobile models (`AICoreEngine` / `LiteRtEngine`), and its stateful `tx` document manager creates split-brain authority against OrcaXR's `ProjectSession`.
* **Reason for Rejection:** GPL-3.0 copyleft obligations in `core/` and split-brain session state violate OrcaXR's licensing and single-authority contracts; only clean-room design patterns (compact tool count, manifold validation, structured numeric/SVG inspection) are adopted.

### Alternative B: Direct Integration of `tangency-labs/solidcraft` Crates (`L0`–`L5`) into `core/`

* **Pros:** Permissive **MIT OR Apache-2.0** licensing, layered Rust crate architecture (`L0`–`L5`), parametric feature timeline, 2D constraint-solved sketches, enclosure features, and live session bridging over MCP.
* **Cons:** Production solid modeling currently depends on a panic-guarded fork of `truck` with known boolean and fillet fragility; its replacement kernel (`SolidCore`, a Rust port of NVIDIA SMLib) is not yet feature-complete for end-to-end booleans and fillets; the workspace requires Rust `1.95` while OrcaXR pins Rust `1.94.1`; and its broader command-registry MCP surface adds prompt-token overhead compared to a 5-tool parametric API.
* **Reason for Rejection:** Boolean reliability issues, incomplete `SolidCore` support, the Rust `1.95` toolchain conflict, and higher MCP prompt-token overhead rule out `solidcraft` for v1; only its crate layering and live plate-sync patterns are adopted.

### Alternative C: External CAD MCP Servers Only (No Embedded Modeling Engine)

* **Pros:** Zero new geometry kernel code, zero WASM/APK size growth, and access to desktop CAD tools (`build123d`, `CadQuery`, `SolidCraft`, `OpenSCAD`) via a single `model_import` MCP tool.
* **Cons:** Unavailable on offline Android tablets, Galaxy XR headsets, on-device Gemini Nano / LiteRT Gemma voice assistants, and browser-only WebXR sessions where no local desktop Python/OpenCASCADE sidecar exists. Imported meshes also lose named parameters and live closed-loop access to `WorkspaceBed`, loaded Snapmaker U1 filaments, and in-place re-evaluation.
* **Reason for Rejection:** Partially adopted as Phase 0 `model_import`, but insufficient as the complete solution because OrcaXR requires offline cross-platform parametric editing on standalone XR and mobile devices.

### Alternative D: Clean-Room `f64` 3D Boolean, Fillet, and Shell Kernel Written From Scratch in Rust

* **Pros:** Zero external geometry crate dependencies, full control over topology and licensing, and tailored to 3D printing.
* **Cons:** Writing reliable 3D floating-point mesh booleans (coplanar faces, grazing tangents, chained cuts) alongside arbitrary curved-edge 3D fillets and inward concave polyhedral shells is a multi-year geometry effort with high bug density and `f64 -> f32` watertightness cracks.
* **Reason for Rejection:** Reimplementing manifold 3D booleans duplicates existing Apache-2.0 solvers (`larsbrubaker/manifold-rust`, with C++ `elalish/manifold` as fallback) that preserve `original_id` provenance. 2D profile offsets, 2D fillets, and cavity subtraction cover target brackets, mounts, and enclosures without a custom 3D fillet or shell kernel.

### Alternative E: Bespoke Pipe-Text CAD DSL as Sole Canonical Format

* **Pros:** Compact syntax for large-context LLMs once learned; readable by humans familiar with functional pipe syntax.
* **Cons:** Small on-device models (`AICoreEngine` Gemini Nano at 4,096 total / 192 output tokens; `LiteRtEngine` Gemma at 4,096 tokens) have zero pretraining data on a custom OrcaXR DSL, consume prompt tokens on grammar rules, and produce invalid syntax. Maintaining a custom lexer, parser, formatter, and `.3mf` script migration rules creates permanent compiler debt.
* **Reason for Rejection:** A schema-validated JSON Operation Graph with bounded scalar expressions supports constrained JSON decoding on on-device models and external MCP clients without maintaining a custom lexer, parser, or syntax migration layer.

### Alternative F: Storing Parametric Recipes in `.3mf` `Auxiliaries/` or Project-Global `state.extension_blobs`

* **Pros:** Reuses existing `Auxiliaries/` or archive sidecar blob packaging.
* **Cons:** `Auxiliaries/` (`core/crates/orcaxr-project/src/auxiliaries.rs`) is exposed to users as a mutable attachment folder in `ProjectScreen` (rename/overwrite/delete) with a shared quota (`256` entries / `64 MiB`). Project-global `state.extension_blobs` triggers `Warning::Extensions`, is not captured by `ClipboardData`, and leaks orphaned assets on object deletion/split.
* **Reason for Rejection:** Embedding the `<= 64 KiB` recipe inline inside `Arc`-shared `ProjectObject::extension_data` avoids `Auxiliaries/` mutation, avoids `state.extension_blobs` orphan leaks and clipboard bugs, and round-trips through both Rust and TypeScript `.3mf` serializers without archive format changes.

### Alternative G: Compiling `orcaxr-cad` Into Existing `core-project` WASM Binary

* **Pros:** Single WASM module download and synchronous in-worker access to `ProjectState` without a second Web Worker.
* **Cons:** `core/browser/project` (`orcaxr_core_bg.wasm`) is already `11.29 MiB` (`11,836,965` bytes) against the hard `12 MiB` (`12,582,912` bytes) package gate (`~728 KiB` remaining). Adding CAD compute inside `projectSession.worker.ts` also allows runaway CSG recipes to freeze or crash the canonical project authority and invalidates sibling WASM hashes on every CAD edit.
* **Reason for Rejection:** A fourth lazy-loaded `core-cad` WASM artifact in a dedicated disposable Web Worker preserves startup budgets and canonical authority stability.

### Alternative H: Standalone Rust Software PNG Rasterizer in `orcaxr-cad`

* **Pros:** Produces shaded 3D images even in headless environments without WebGL or Filament.
* **Cons:** Duplicates rendering already provided by `three.js` and `FilamentScene` (Android's Filament 3D renderer), adds software-rendering dependencies and binary size, cannot be consumed by Android's text-only on-device tool loops, risks mobile LMK / permanent `wasm32` heap growth from RGBA+depth buffers, and can exceed WebMCP's `1 MB` frame cap.
* **Reason for Rejection:** Structured numeric measurements are default, with opt-in bounded 2D Z-section SVG projections (`<= 64 KiB` text) from `manifold-rust` `slice()`, while shaded PNG inspection of committed plate objects uses existing host viewport capture (`capture_viewport_screenshot` on Android / Three.js canvas on Web).

### Alternative I: Dedicated Isolated `:cad` Service Process or Reusing `:engine` on Android

* **Pros:** OS-level crash/OOM and `SIGKILL` timeout isolation that protects the Android UI/XR process from runaway native memory allocations.
* **Cons:** A new `:cad` service adds a third JVM/ART process alongside the main app and `:engine` plus AIDL/IPC overhead on every interactive `model_update_params` edit. Reusing `:engine` (`ILocalEngine.aidl`) mixes permissive `orcaxr-cad` into the AGPLv3 `libslic3r`/CGAL/OCCT boundary and blocks CAD drafting whenever a slice or STEP import holds `:engine`'s single-job lock.
* **Reason for Rejection:** An in-process bounded single-flight JNI worker with strict `EvaluationBudget` and per-operand CSG caps, cooperative `AtomicBool` cancellation, and `catch_unwind` keeps interactive latency low for pure-Rust `manifold-rust`, reserving an isolated `:cad` service process strictly as a conditional stop-gate if Phase 1 triggers the C++ `elalish/manifold` fallback.

### Alternative J: Hard Refusal of In-Place Destructive Override Over MCP (UI-Only Override)

* **Pros:** Eliminates pending-confirmation dialog state across Web, Android 2D, and Android XR; zero risk of modal approval fatigue over LAN MCP.
* **Cons:** Forces users actively collaborating with an agent to manually delete old objects after `fork_new_object` or manually re-trigger edits in UI menus when they explicitly want to replace a painted part in place.
* **Reason for Rejection:** Gating `conflict_policy: "request_override"` behind a bounded (max 1, `60 s` TTL) in-app/XR human confirmation modal with read-only `model_inspect(confirmation_id)` polling preserves human-in-the-loop in-place updates while preventing autonomous data loss.

---

## Risks & Mitigations

| Risk / Failure Mode | Blast Radius | Mitigation / Fallback Contract |
| --- | --- | --- |
| **Android in-process CSG hang or native OOM** inside a monolithic `manifold-rust` boolean call (no mid-boolean cancel callback; `handle_alloc_error` aborts process) | Wedges single-flight CAD worker or kills Android UI/XR process | Enforce pre-CSG per-operand caps (`max_boolean_operand_triangles = 60_000`, `max_pattern_total_triangles = 120_000`), single-flight serialization, and CAD semaphore bulkhead; measure peak RSS on adversarial 256-instance patterns in Phase 1 spike and escalate to an isolated `:cad` service process if peak RSS exceeds `128 MiB` or single calls exceed `5 s`. |
| **Phase 1 `manifold-rust` spike fails** (MSRV `1.94.1`, `< 4 MiB` WASM, license, determinism, or coplanar boolean stress corpus) | Blocks Phase 1 pure-Rust CAD backend | Explicit stop-gate: pause Phase 1 for a dedicated C++ `elalish/manifold` addendum (Emscripten WASM module in `cadEval.worker.ts`, isolated Android `:cad` process, `verify-artifacts.py` `libc++_shared.so` allowlist). Never link C++ `elalish/manifold` in-process in the Android UI process. |
| **Web Worker idle/timeout termination destroys in-worker mesh cache** while an agent holds an active `draft_id` | Agent `model_inspect` or `model_commit` fails after idle pause | Retain the 4 lightweight JSON recipes (`<= 64 KiB` each) in the host orchestrator (`CadWorkerClient`) outside the disposable worker; transparently re-evaluate on cache miss after `60 s` idle teardown, returning `draft_expired` only on LRU eviction or project open/reset. |
| **Stale or spammed `pending_confirmation` modals** over LAN MCP | XR modal fatigue or committing override against mutated state | Hard cap of `1` pending confirmation per project session (`confirmation_busy` on concurrent requests), `60 s` TTL, pinned staged snapshot counted within the `32 MiB` transient cap, and mandatory `LocalGuard` + `(bakedVolumes, paint_hash)` re-verification on human tap. |
| **Unbounded CSG memory multiplier** (many output bodies or deeply nested booleans) | OOM in `wasm32` (non-shrinking heap) or Android | Cap `max_output_bodies = 16`, `max_boolean_depth = 16`, `max_intermediate_triangles = 250_000`, `max_output_triangles = 150_000`, and `<= 32 MiB` draft mesh cache; recycle `cadEval.worker.ts` after `60 s` idle to reclaim `wasm32` memory. |
| **Workbox precaching `core-cad` or R8 stripping Android JNI** | Bloats initial browser install or crashes release APKs (`UnsatisfiedLinkError`) | Add `'**/core-cad/**'` to `web/vite.config.ts` `workbox.globIgnores` + `offline-contract.mjs` negative assertion, and add `dev.orcaxr.core.CadEngineBridge` keep rule to `android/core-bridge/consumer-rules.pro`. |

---

## Non-Functional Requirements

### Security & Privacy

* **Untrusted input boundaries:** Both MCP JSON Operation Graphs and embedded `.3mf` parametric recipes are treated as untrusted input. Opening a `.3mf` **never** auto-evaluates embedded recipes. Scalar expressions support only allowlisted arithmetic and math functions with zero filesystem, network, or arbitrary code execution capabilities.
* **Android `McpServer.kt` LAN hardening (Prerequisite PR):** Bounded HTTP pool (`8` workers) separated from bounded SSE/WS sessions (`4` max), strict `10 s` read timeout, `8 KiB` line / `64` header / `32 KiB` header caps, `payloadLen < 0` WebSocket check, CAD admission semaphore bulkhead (`1` running + `1` queued), unconditional removal of wildcard CORS `*` + `Host` validation, immediate `401` rejection of `?token=` on `POST` and `/mcp/upload`, and raw binary `/mcp/upload` streaming to private `cacheDir` (`<= 64 MiB`/file, `128 MiB` total quota, `300 s` TTL).
* **Human-in-the-loop destructive edit gate:** Destructive in-place overwrite of manual facet paint or downstream mesh edits cannot be triggered by an MCP argument alone; it requires explicit user approval through the in-app/XR confirmation modal, with zero MCP-callable `answer_*` bypass tools.
* **Redacted logging:** Never log raw user recipe text, auth tokens, or host file paths in `DiagnosticsRecorder` (Web), `DiagnosticsLog`, or `McpLogBuffer` (Android); log only redacted correlation IDs (`mcp_call_id`, `eval_id`), error codes, and numeric budget metrics.
* **License compliance:** Enforce `tools/cross-platform/check-cad-licenses.py` in CI over `orcaxr-cad` and its transitive Cargo dependencies, permitting only `MIT`, `Apache-2.0`, `BSD-2-Clause`, `BSD-3-Clause`, `ISC`, `Zlib`, and `Unicode-3.0`.

### Performance, Memory, Bundle, and Token Budgets

* **WASM and JS bundle caps:** Existing `core-project` (`orcaxr_core_bg.wasm`) must stay `< 12 MiB` (unchanged). Lazy-loaded `core-cad` (`orcaxr_core_bg.wasm`) must remain `< 4 MiB` and stay excluded from Workbox precaching. Lazy dynamic imports keep the initial `main` JS chunk within `web/scripts/size-check.mjs` (`<= 2.40 MB`); total emitted JS (`jsTotal`, currently `<= 11.05 MB`) includes lazy worker chunks and `wasm-bindgen` glue, so Phase 1 measures remaining `jsTotal` headroom and documents any justified worker-chunk delta.
* **Authoritative `EvaluationBudget` ceilings:** `max_recipe_bytes = 64 KiB`, `max_nodes = 256`, `max_output_bodies = 16`, `max_boolean_depth = 16`, `max_pattern_instances = 256`, `max_curve_segments = 128`, `max_eval_steps = 50_000`, `max_intermediate_triangles = 250_000` (Android pre-CSG operand cap `60_000`, pattern total cap `120_000`), `max_output_triangles = 150_000`, `deadline_ms = 10_000`, cooperative `AtomicBool` cancel polling `<= 4_096` ops.
* **Memory caps:** Host recipe table holds at most `4` drafts (`<= 256 KiB`), worker baked-mesh cache is capped at `<= 32 MiB` globally across all MCP connections (including any pinned `pending_confirmation` snapshot) and purged on open/reset/close. `cadEval.worker.ts` terminates after `60 s` idle to reclaim `wasm32` linear memory.
* **Wire and LLM token caps:** Compact `model_inspect` JSON and `model_update_params` replies target `<= 400` tokens to fit within the 4,096-token context window of Gemini Nano (`192` output tokens) and low-RAM LiteRT Gemma. Opt-in 2D Z-section SVGs are capped at `<= 64 KiB` text, staying below WebMCP's `1,000,000`-byte frame limit (enforced on both inbound and outbound frames) and Android MCP's `4 MiB` payload limit.

### Determinism and Observability

* **Two-tier determinism:** All `orcaxr-cad` expression and primitive math uses `libm` (`default-features = false`) and `BTreeMap` (banning `HashMap`/`HashSet` iteration order). The Phase 1 reference suite must pass (1) strict same-target bit-exact post-`f32` FNV-1a64 repeatability on each target, and (2) cross-target geometric/topological equivalence (`x86_64`, `wasm32-unknown-unknown`, and Android `arm64-v8a`: strict 2-manifoldness, identical diagnostic codes, bounding-box/volume/Hausdorff agreement within `<= 1e-4 mm`).
* **Correlated diagnostics:** Propagate `mcp_call_id` / `eval_id` across MCP handler, CAD worker, and `executeStaged` commit, recording authority mode (`rust-wasm` | `android-jni`), elapsed time (`ms`), `eval_steps_used`, post-`f32` manifold metrics (`open_edges`, `non_manifold_edges`, `signed_volume_mm3`), and structured failure spans (`node.id`, 3D witness coordinates, quantitative repair hints).

### Rollout and Rollback

* **Feature flags and degraded-mode fallback:** Gate browser parametric authoring behind `FeatureInitializationRegistry` (OrcaXR's startup health/feature registry) and `?parametric=off` (and under `?project-core=typescript`, disable parametric authoring and surface a disabled status while preserving baked project open and slice support). Android exposes an equivalent toggle in `McpSettingsDialog.kt`.
* **Backward compatibility:** Persisting baked watertight meshes in standard `3D/3dmodel.model` with `schemaVersion: 1` and inline `ProjectObject::extension_data` allows older OrcaXR versions, IndexedDB recovery rollback, and external slicers to open and slice baked geometry without schema migration (verified in cross-version and upstream OrcaSlicer round-trip tests).

---

## Additional Resources

* [Project contracts](../engineering/project-contracts.md) — Canonical project graph, staging, and `.3mf` persistence rules
* [Large-model contracts](../engineering/large-models.md) — Worker isolation, memory budgets, and zero-copy asset rules
* [Native-core build and evidence](../engineering/native-core.md) — Rust workspace, WASM/JNI packaging, and shared-core provenance rules
* Reference projects studied: [`wrong-nebula/sculta`](https://github.com/wrong-nebula/sculta) (GPL-3.0), [`tangency-labs/solidcraft`](https://github.com/tangency-labs/solidcraft) (MIT/Apache-2.0), [`larsbrubaker/manifold-rust`](https://github.com/larsbrubaker/manifold-rust) (Apache-2.0), [`elalish/manifold`](https://github.com/elalish/manifold) (Apache-2.0)

## Future Improvements

* **Intent-anchored paint re-projection (v2):** Use `manifold-rust`'s `original_id` and local face-frame UVs emitted during bake to re-project sparse multi-extruder filament paint, support painting, and seam lines across parameter edits, surfacing only orphaned strokes whose parent face disappeared.
* **Extended v2 CAD operations:** Add `sweep`, `revolve`, `cone`, `sphere`, `torus`, `hull`, `planar_chamfer`, `smooth`, `connector_feature` (reusing extracted `cut.rs` connector geometry), `svg_2d`, and `text_2d` (using host-supplied Emboss font bytes rather than bundling a TTF in `core-cad`).
* **Native Rust backing for workspace `MeshBooleanCommand`:** Route OrcaXR's existing `mesh_boolean_*` workspace actions asynchronously through the `orcaxr-cad` worker and commit results via `executeStaged` (never linking `orcaxr-cad` into `orcaxr-project`).
* **In-app parameter sliders & optional text projection:** Expose a parameter inspector card (Web DOM, WebXR, Android 2D, Android XR `SpatialInspector`) driven by each parametric object's declared `params` metadata, and optionally add a lossless text-syntax projection onto the JSON Operation Graph if users request text-based authoring.
* **General 3D B-Rep fillet/shell backend:** Evaluate integrating a permissively licensed B-Rep kernel (such as `SolidCore` once its booleans and fillets stabilize) alongside `manifold-rust` for variable-radius 3D rolling-ball fillets and complex concave shelling.

---

## Detailed Implementation Plan

Changes are ordered sequentially across Prerequisite PRs and Phases 0–3 so each milestone is independently verifiable with no unresolved architectural decisions. This section defines file scopes, API boundaries, behavioral contracts, and verification commands; it contains no production code.

### Target Files to Create/Modify

#### Prerequisite PRs (Pre-Phase 0) — `McpServer` Security Hardening and Nozzle-Aware Single-Object Printability

##### 1. `core/crates/orcaxr-project/src/printability.rs` (Modify)
* **Type / Scope:** Rust core printability module.
* **Proposed Changes:** Resolve `nozzle_diameter_mm` (from active extruder / `PhysicalFilament.nozzle_diameter_mm`, default `0.4 mm`) and `line_width_mm` (`"0"` -> `nozzle_diameter_mm * 1.05`, `"<N>%"` -> `nozzle_diameter_mm * N / 100`, or finite mm) in `EffectivePlateSettings`. Replace hardcoded `THIN_FEATURE_MAX_MM = 1.0` with `min_wall_mm = max(2.0 * line_width_mm, 0.45)`, scale `measure_thin_features` neighbor-cell search radius to `ceil(min_wall_mm / cell_size)`, replace `HashMap` with `BTreeMap` in single-object analysis, and add a non-mutating single-object helper `audit_candidate_meshes(state, plate_id, bodies, placement_transform)` checking `WorkspaceBed` bounds, normal-opposed ray wall thickness for angled/curved CAD rims, and optional per-triangle `face_node_ids` attribution. Update existing printability unit tests that assumed `1.0 mm` to pass explicit nozzle/line-width settings.

##### 2. `android/app/src/main/java/dev/orcaxr/nativeapp/mcp/McpServer.kt`, `android/app/src/main/java/dev/orcaxr/nativeapp/mcp/McpAuth.kt`, and `android/app/src/main/java/dev/orcaxr/nativeapp/shell/McpSettingsDialog.kt` (Modify)
* **Type / Scope:** Android embedded MCP server security, concurrency, and binary upload staging.
* **Proposed Changes:** Replace `Executors.newCachedThreadPool` with a fixed-size HTTP request worker pool (`maxWorkers = 8`, `10 s` socket read timeout `soTimeout`, `8 KiB` request-line cap, `64` headers / `32 KiB` total header cap, WebSocket `payloadLen < 0` check) separated from a bounded long-lived SSE/WebSocket session cap (`maxPersistentSessions = 4`, returning `503 Service Unavailable` above cap). Remove wildcard `Access-Control-Allow-Origin: *` unconditionally on loopback and LAN (including `handleSse:215`), restrict CORS to loopback or user-configured origins stored in `McpAuth` (editable in `McpSettingsDialog.kt`), validate the `Host` header, and return `401 Unauthorized` for `?token=` query-string auth on all `POST` and `/mcp/upload` routes (requiring `Authorization: Bearer`). Add authenticated `POST /mcp/upload` accepting raw `Content-Type: application/octet-stream`, `Content-Length <= 64 MiB`, and sanitized `X-Filename` header, streaming directly to private `cacheDir` (max `2` concurrent uploads, `128 MiB` aggregate temp quota, `300 s` TTL, swept on consumption/expiry/server stop) and returning a single-use `upload_handle`.

##### 3. `web/src/mcp/OrcaWebMcpClient.ts` (Modify)
* **Type / Scope:** WebMCP client wire-budget enforcement.
* **Proposed Changes:** Enforce `MAX_WIRE_MESSAGE_LENGTH = 1_000_000` on outbound `send()` serialized JSON payloads (returning a structured `toolResponse` error instead of sending oversized frames over the WebSocket bridge).

##### 4. `android/app/src/test/java/dev/orcaxr/nativeapp/mcp/McpServerTest.kt` and `web/src/mcp/__tests__/webmcp-client.test.ts` (Modify)
* **Type / Scope:** Unit tests for Prerequisite PRs.
* **Proposed Changes:** Verify SSE/WS cap does not starve HTTP workers, `503` backpressure above caps, pre-auth line/header/negative-WS-length rejection, unconditional CORS restriction and `Host` validation, `401` on `?token=` for `POST` and `/mcp/upload`, `/mcp/upload` `64 MiB` cap and `300 s` TTL eviction, outbound `1,000,000`-byte WebMCP guard, and Rust unit tests in `printability.rs` covering `0.4 mm` vs. `0.8 mm` nozzles and `"105%"`/`"0"` `line_width` resolution.

---

#### Phase 0 — External CAD Import Bridge (`model_import`)

##### 5. `contracts/mcp-modeling.schema.json` (Create)
* **Type / Scope:** Static JSON Schema defining the 5 MCP modeling tools (`model_import` active in Phase 0; `model_draft`, `model_commit`, `model_update_params`, `model_inspect` activated in Phase 3) and standard `ParametricDiagnostic` error codes.
* **Proposed Changes:** Publish one static schema loaded by both Android MCP and WebMCP without modifying `tools/cross-platform/generate-contracts.mjs` or `orcaxr-contracts`.

##### 6. `android/app/src/main/java/dev/orcaxr/nativeapp/mcp/tools/ModelingTools.kt`, `android/app/src/main/java/dev/orcaxr/nativeapp/mcp/McpManager.kt`, and `android/app/src/main/java/dev/orcaxr/nativeapp/project/ProjectModel.kt` (Create / Modify)
* **Type / Scope:** Android MCP `model_import` tool and host staging delegation.
* **Proposed Changes:** Register `model_import` accepting `upload_handle` (from `POST /mcp/upload`) or user-granted `content://` `uri` (rejecting raw host paths and inline payloads above `4 MiB`). Use `DropIntake` for format classification, delegate file staging and decoding to `ProjectModel` / `ContentProjectDocument` and `orcaxr-archive::models`, and route `.step`/`.stp` files to `LocalEngineClient.runStepImport`. Return `object_id`, `classification` (`static_mesh` | `imported_brep_baked` | `parametric_recipe_attached`), `editable_params`, unit-range warnings for unitless STL/OBJ (`< 1 mm` or exceeding `WorkspaceBed`), and inline `audit_candidate_meshes` output.

##### 7. `web/src/mcp/ModelingTools.ts`, `web/src/main.ts`, `web/src/actions/groups/projectActions.ts`, `web/src/actions/ActionRegistry.ts`, and `web/src/actions/CapabilityEvidence.ts` (Create / Modify)
* **Type / Scope:** WebMCP `model_import` tool and `ActionRegistry` automation registration.
* **Proposed Changes:** Register `model_import` on `McpToolHost` accepting user-granted browser file handles (staged drop queue / picker) or inline base64 payloads `<= 700 KiB` (conforming to `web/tools/check-import-boundaries.mjs` and `contracts/project-archive.json` archive limits). Route commit mutations through `ActionRegistry` (`surface = 'automation'`) and `web/src/project/import/ModelImportParser.ts` (using its `stepConverter` hook when configured, or returning `step_converter_unavailable` for `.step`/`.stp` when unconfigured). Declare the mutating automation action and parity evidence in `projectActions.ts`, `ActionRegistry.ts`, and `CapabilityEvidence.ts`, then regenerate catalog outputs via `node tools/cross-platform/generate-action-catalog.mjs --write`.

##### 8. `android/app/src/test/java/dev/orcaxr/nativeapp/mcp/ModelingToolsTest.kt` and `web/src/mcp/__tests__/modeling-tools.test.ts` (Create)
* **Type / Scope:** Phase 0 unit tests.
* **Proposed Changes:** Test raw host path rejection, `/mcp/upload` handle consumption, STEP/3MF/STL/OBJ classification, `step_converter_unavailable` on WebMCP, unitless STL/OBJ `< 1 mm` and bed-overflow warnings, and inline nozzle-aware printability responses.

---

#### Phase 1 — `manifold-rust` Spike, `orcaxr-cad`, Lazy `core-cad` WASM, and Android JNI Worker

##### 9. `contracts/parametric-recipe.schema.json` (Create)
* **Type / Scope:** Canonical JSON Schema (version 1) for Z-up millimeter parametric recipes.
* **Proposed Changes:** Specify `params`, `nodes` (the 14 v1 operations in Technical Plan §2), `outputs` (`bodyTag`, `node`, `role`, `filamentRole`), bounded scalar expression grammar, `EvaluationBudget`, and `ParametricDiagnostic` codes.

##### 10. `core/Cargo.toml`, `core/crates/orcaxr-cad/Cargo.toml`, and `core/crates/orcaxr-cad/src/` (`lib.rs`, `ir.rs`, `expr.rs`, `backend.rs`, `manifold_backend.rs`, `bake.rs`, `inspect.rs`, `svg_slice.rs`, `budget.rs`) (Modify / Create)
* **Type / Scope:** Standalone pure-Rust parametric CAD engine crate (zero dependency on `orcaxr-project`, `orcaxr-archive`, or `orcaxr-contracts`; C++ fallback pauses Phase 1 for a dedicated build/provenance addendum).
* **Proposed Changes:**
  * Register `crates/orcaxr-cad` in `core/Cargo.toml` keeping `rust-version = "1.94.1"` and `edition = "2024"`.
  * **Mandatory Phase 1 Go/No-Go Spike (`manifold_backend.rs`):** Pin `larsbrubaker/manifold-rust` (Apache-2.0) and verify all 5 gates in Open Question 1 (Rust `1.94.1`, `core-cad` WASM `< 4 MiB`, `cargo-audit` + license allowlist, two-tier determinism + adversarial 256-instance mobile peak RSS, chained coplanar/tangent boolean corpus).
  * Implement bounded expression evaluator (`expr.rs`, `libm` with `default-features = false`, max `256` chars / depth `8`), deterministic `BTreeMap` DAG evaluator (`ir.rs`, 14 v1 ops, `original_id` `u32` node provenance), and cooperative `AtomicBool` cancel polling (`budget.rs`, enforcing `EvaluationBudget` and Android pre-CSG operand caps).
  * Implement `bake.rs`: manifold-preserving precision cleanup before `f32` cast, deterministic `BTreeMap` snapped vertex welding on `1e-6 mm` grid, canonical vertex/triangle sort, post-`f32` 2-manifold audit (`open_edges == 0 && non_manifold_edges == 0 && signed_volume > 0`), emitting raw `(positions: Vec<f32>, indices: Vec<u32>, face_node_ids: Vec<u32>)` buffers.
  * Implement `inspect.rs` and `svg_slice.rs`: structured numeric measurements (bounds, volume, pairwise clearances, bed contact) and opt-in bounded 2D Z-section contour SVG (`<= 64 KiB` text via `manifold-rust` `slice()`).

##### 11. `core/crates/orcaxr-wasm/Cargo.toml` and `core/crates/orcaxr-wasm/src/{lib,cad}.rs` (Modify / Create)
* **Type / Scope:** Browser WASM export for fourth lazy-loaded `core-cad` binary.
* **Proposed Changes:** Add independent feature `cad = ["dep:orcaxr-cad"]` (never enabled under `project`, `gcode`, or `printer`), widen `pub(crate) fn error` `cfg` in `orcaxr-wasm/src/lib.rs:22` to include `cad`, and export `eval_parametric_draft` and `inspect_parametric_draft` returning packed binary `Float32Array`/`Uint32Array` buffers alongside compact JSON metadata, backed by a bounded `<= 32 MiB` worker-local LRU mesh cache cleared via `clear_drafts`.

##### 12. `tools/cross-platform/build-wasm.py`, `tools/cross-platform/package-browser-core.mjs`, `tools/cross-platform/artifacts.py`, `tools/cross-platform/verify-artifacts.py`, `tools/cross-platform/check-cad-licenses.py`, and `web/package.json` (Modify / Create)
* **Type / Scope:** Cross-platform WASM packaging, provenance verification, and CI license enforcement.
* **Proposed Changes:** Add `--cad` build target to `build-wasm.py` (`core/dist/cad-wasm/`), `kind === "cad"` (`web/public/core-cad/<setId>/orcaxr_core_bg.wasm`, `core/browser/cad/asset.ts`, `< 4 MiB` cap) to `package-browser-core.mjs`, `--cad-wasm` flag to `verify-artifacts.py`, and `cad` verification to `web/package.json` (`core:verify`). Implement per-kind `inputs(kind)` crate/contract closures in `artifacts.py` and `package-browser-core.mjs` (excluding `contracts/{mcp-modeling,parametric-recipe}.schema.json` and `core/crates/orcaxr-cad/` from `computation`/`project`/`printer` closures, noting that shared `core/Cargo.lock` or build-script edits still rebuild all four sets). Add `tools/cross-platform/check-cad-licenses.py` enforcing the permissive SPDX allowlist (`MIT`, `Apache-2.0`, `BSD-2-Clause`, `BSD-3-Clause`, `ISC`, `Zlib`, `Unicode-3.0`) on `orcaxr-cad`'s Cargo metadata closure.

##### 13. `web/vite.config.ts`, `web/public/coi-serviceworker.js`, `web/scripts/offline-contract.mjs`, `web/src/slicer/core/CoreAsset.ts`, `web/src/startup/ApplicationInitialization.ts`, `web/src/cad/cadEval.worker.ts`, and `web/src/cad/CadWorkerClient.ts` (Modify / Create)
* **Type / Scope:** Browser lazy-loaded disposable CAD Web Worker, service-worker precache exclusion, and host recipe cache.
* **Proposed Changes:** Exclude `'**/core-cad/**'` from `workbox.globIgnores` and add an `orcaxr-cad-core` NetworkFirst runtime cache entry in `web/vite.config.ts`, add `CAD_CORE_CACHE` in `coi-serviceworker.js`, add negative precache assertion for `core-cad/` in `offline-contract.mjs`, add `'cad'` / `CAD_CORE_LOAD` to `CoreAsset.ts`, and register the parametric feature in `ApplicationInitialization.ts` (`FeatureInitializationRegistry` + `?parametric=off`). Implement `CadWorkerClient.ts` (holding the 4 lightweight JSON recipes `<= 64 KiB` each, `60 s` idle worker teardown, `10 s` hard `worker.terminate()` deadline, `Transferable` buffer handoff to `projectSession.worker.ts`, and purge on `EditorSession.open` / `fresh_project` / close) and `cadEval.worker.ts`. Measure `web/scripts/size-check.mjs` `jsTotal` headroom and record any justified worker-chunk delta.

##### 14. `core/crates/orcaxr-android/Cargo.toml`, `core/crates/orcaxr-android/src/{lib,cad}.rs`, `android/core-bridge/src/main/java/dev/orcaxr/core/CadEngineBridge.kt`, and `android/core-bridge/consumer-rules.pro` (Modify / Create)
* **Type / Scope:** Android JNI binding, R8 keep rules, and sole in-process single-flight CAD worker.
* **Proposed Changes:** Link `orcaxr-cad` into `orcaxr-android` behind `catch_unwind` panic guards, direct `ByteBuffer` mesh transfer, and cooperative `AtomicBool` cancel handles (`create`/`cancel`/`destroy`). Implement `CadEngineBridge` as the sole single-flight CAD background executor separate from `ProjectActor`, holding the global 4-recipe / `<= 32 MiB` draft cache, CAD admission semaphore bulkhead (max `1` running + `1` queued, local on-device priority), `10 s` deadline cancellation, and draft eviction on project open/reset. Add `-keep class dev.orcaxr.core.CadEngineBridge { *; }` to `android/core-bridge/consumer-rules.pro` so R8 preserves JNI methods in release APKs.

##### 15. `testdata/cross-platform/parametric/` and `tools/cross-platform/parametric-determinism-replay.mjs` (Create)
* **Type / Scope:** Cross-target determinism and stress test corpus.
* **Proposed Changes:** Add golden parametric recipes (enclosures, multi-body brackets, chained coplanar booleans, 2D fillets/offsets, adversarial 256-instance patterns, budget-exceeding resource-exhaustion fixtures, degenerate `f32` collapse cases). The host Node harness asserts same-target bit-exact FNV-1a64 repeatability on `x86_64` and `wasm32` plus geometric/topological equivalence (`<= 1e-4 mm`); `arm64-v8a` equivalence is verified separately via `:core-bridge` instrumented tests on ARM64 hardware or QEMU.

---

#### Phase 2 — Inline Schema-1 `.3mf` Persistence, Conflict Protection, and Cross-Platform Staged Commits

##### 16. `core/crates/orcaxr-project/src/parametric.rs` and `core/crates/orcaxr-project/src/cut.rs` (Create / Modify)
* **Type / Scope:** Kernel-agnostic parametric provenance and conflict checker inside `orcaxr-project`.
* **Proposed Changes:** Widen `cut.rs::collect_painted_triangles` (`line 80`) to `pub(crate)`. Define `PARAMETRIC_BINDING_KEY` (`https://orcaxr.martinez.fyi/3mf/project/1/parametric-binding`) and `PARAMETRIC_BODY_TAG_KEY` (`bodyTag` on `ProjectVolume::extension_data`). Implement content-addressed divergence checking matching live volumes by `(bodyTag, asset_id, asset_digest, topology_revision)`, checking `collect_painted_triangles` and `annotations.refinement`, and detecting user-added non-parametric child volumes.

##### 17. `contracts/project-staging.json`, `tools/cross-platform/generate-project-staging.mjs`, `core/crates/orcaxr-project/src/commands/{mod,staged,split_objects}.rs`, and `core/crates/orcaxr-project/src/lib.rs` (Modify)
* **Type / Scope:** Cross-platform staged command schema and Rust canonical commit/split wiring.
* **Proposed Changes:** Add additive version-1 staged command kinds `upsertParametricObject` (accepting host-injected `ObjectId`, `VolumeId`s, `InstanceId`, `N` baked mesh `StagedAsset`s deduplicated against `state.source_assets`, and inline `parametric-binding` `extension_data`; preserving transforms, plate placement, settings, and `bodyTag`-matched `filament_id`, and clearing `filament_id` if a volume changes from `Model` to `NegativeVolume`) and `detachParametricObject` (stripping `parametric-binding` and `bodyTag` while keeping baked meshes and paint untouched) in `contracts/project-staging.json` and regenerate bindings via `generate-project-staging.mjs`. Update `split_objects.rs` (`SeparateObjectVolumes`) to drop `PARAMETRIC_BINDING_KEY` on `Split to objects`.

##### 18. `web/src/project/StagedProjectCommands.ts`, `web/src/project/ProjectSessionEndpoint.ts`, `web/src/project/LocalProjectSessionTransport.ts`, `web/src/project/ProjectCoreAuthority.ts`, `web/src/project/domain/validation.ts`, and `web/src/project/objects/splitToObjectsCommands.ts` (Modify)
* **Type / Scope:** Browser TypeScript `executeStaged` implementation and split-objects parity.
* **Proposed Changes:** Implement `upsertParametricObject` and `detachParametricObject` in TypeScript (`StagedProjectCommands.ts`, `ProjectSessionEndpoint.ts`, `domain/validation.ts`) consuming pre-baked meshes and inline `extension_data` so `ProjectSessionBridge.executeStaged` maintains exact Rust/TS hash parity on `supervisor.sync`. Mirror the `PARAMETRIC_BINDING_KEY` drop-on-split rule in `splitToObjectsCommands.ts`. Under `?project-core=typescript`, disable parametric authoring actions in `ActionRegistry` with a user-visible reason and record degraded status in `FeatureInitializationRegistry` while preserving open and slice support for baked models.

##### 19. `core/crates/orcaxr-project/tests/parametric_persistence.rs` and `core/crates/orcaxr-archive/tests/parametric_3mf_roundtrip.rs` (Create)
* **Type / Scope:** Rust unit and round-trip persistence tests.
* **Proposed Changes:** Verify inline schema-1 `.3mf` save/reopen (zero automatic recipe evaluation on load, zero `Warning::Extensions`), mismatch detection after external-slicer mesh edits, `DuplicateObject` / `PasteObject` / `ConvertInstanceToObject` binding preservation without `volumeId` breakage, `Split to objects` detach parity, `bodyTag` add/remove/role-change reconciliation (`NegativeVolume` clearing `filament_id`), and refusal on non-empty sparse paint or `tool_cut` edits.

---

#### Phase 3 — 5-Tool MCP Surface, Human Confirmation Modals, and Tiered On-Device AI

##### 20. `android/app/src/main/java/dev/orcaxr/nativeapp/mcp/tools/ModelingTools.kt`, `android/app/src/main/java/dev/orcaxr/nativeapp/mcp/McpContext.kt`, and `android/app/src/main/java/dev/orcaxr/nativeapp/project/ProjectModel.kt` (Modify)
* **Type / Scope:** Android MCP modeling tool suite.
* **Proposed Changes:** Connect `model_draft`, `model_commit`, `model_update_params`, and `model_inspect` to `CadEngineBridge` and `ProjectModel` (with `printability::audit_candidate_meshes`). Propagate `mcp_call_id` / `eval_id` into `McpLogBuffer` and `DiagnosticsLog`, redacting tokens, recipe text, and file paths. Implement the max-1 / `60 s` TTL `request_override` pending-confirmation coordinator polled read-only via `model_inspect(confirmation_id)`.

##### 21. `android/app/src/main/java/dev/orcaxr/nativeapp/project/ParametricOverrideDialog.kt`, `android/app/src/main/java/dev/orcaxr/nativeapp/shell/StudioShell.kt`, `android/app/src/main/java/dev/orcaxr/nativeapp/shell/McpSettingsDialog.kt`, and `contracts/android-strings.json` (Create / Modify)
* **Type / Scope:** Android 2D / Android XR manual confirmation UI, CAD toggle, and localized strings.
* **Proposed Changes:** Add Compose + Android XR spatial confirmation modal listing exact painted channels or modified volumes to be lost on `request_override` with explicit "Overwrite", "Fork as New Object", and "Cancel" actions (re-verifying `LocalGuard` + `(bakedVolumes, paint_hash)` on approval). Add a parametric enable/disable toggle and CAD budget diagnostics display (active draft count, cache bytes, configured limits) in `McpSettingsDialog.kt`. Add all new user-visible strings to `contracts/android-strings.json` and regenerate `values-*/strings.xml`.

##### 22. `android/app/src/main/java/dev/orcaxr/nativeapp/ai/OrcaAiAssistant.kt` (Modify)
* **Type / Scope:** On-device Gemini Nano / LiteRT Gemma single-turn parametric integration.
* **Proposed Changes:** Inject a bounded `<= 800`-character parametric summary (`object_id`, `param=value [min..max]`) for the selected or sole parametric object into `promptWithContext`. Add `model_update_params` and compact-JSON `model_inspect` to `ASSISTANT_TOOL_NAMES`, `TOOL_KEYWORDS`, and `DEFAULT_TOOL_PRIORITY` with `< 140`-character descriptions and `<= 400`-token response truncation (fitting `AICoreEngine.kt`'s `DEFAULT_TOKEN_LIMIT = 4096` / `OUTPUT_TOKEN_RESERVE = 192`). Gate `model_update_params` inclusion on parametric object presence/selection to avoid colliding with `update_print_settings` on `"wall"`, and emit `VoiceParametricConflictHandoff` on paint/mesh conflicts.

##### 23. `web/src/mcp/ModelingTools.ts`, `web/src/ui/dom/ParametricOverrideDialog.ts`, `web/src/ui/xr/XrParametricOverrideDialog.ts`, and `web/src/ui/xr/index.ts` (Modify / Create)
* **Type / Scope:** WebMCP 5-tool parity and Web DOM / WebXR confirmation UI.
* **Proposed Changes:** Register `model_draft`, `model_commit`, `model_update_params`, and `model_inspect` on `McpToolHost` backed by `CadWorkerClient` (routing mutating commits through `ActionRegistry` with `surface = 'automation'`, keeping `model_draft` and `model_inspect` direct). Enforce `<= 64 KiB` Z-section SVG caps. Implement DOM modal (`web/src/ui/dom/ParametricOverrideDialog.ts`) and WebXR dialog (`web/src/ui/xr/XrParametricOverrideDialog.ts`, exported from `web/src/ui/xr/index.ts` so `npm --prefix web run test:xr` covers it) for `conflict_policy: "request_override"`.

##### 24. `android/app/src/test/java/dev/orcaxr/nativeapp/mcp/ModelingToolsTest.kt`, `android/app/src/test/java/dev/orcaxr/nativeapp/ai/OrcaAiAssistantTest.kt`, `web/src/mcp/__tests__/modeling-tools.test.ts`, and `tools/cross-platform/android-parametric-smoke.py` (Modify / Create)
* **Type / Scope:** Cross-platform MCP, on-device AI, and emulator end-to-end test suites.
* **Proposed Changes:** Verify all 5 user journeys plus edge cases: multi-body draft -> thin-wall detection -> fix -> commit; single-turn on-device `model_update_params` prompt injection, token budget, `"wall"` routing, and conflict handoff; paint-conflict refusal -> `fork_new_object`, `detach_parametric`, and `request_override` (max-1 `confirmation_busy`, `60 s` TTL, `model_inspect(confirmation_id)` polling); stale `base_revision` refusal; 5th-draft LRU eviction; `EvaluationBudget` + cancellation cleanup without poisoning subsequent runs; `?parametric=off` and `?project-core=typescript` degradation; `NegativeVolume` rejecting `filamentRole`; and cross-platform `.3mf` save/reopen interchange using shared browser and Android fixtures.

---

#### Documentation and Provenance Updates

##### 25. `GEMINI.md`, `docs/engineering/project-contracts.md`, `docs/engineering/native-core.md`, and `docs/engineering/large-models.md` (Modify)
* **Type / Scope:** Maintained technical context documents (updated in the same commits as code changes).
* **Proposed Changes:** Document `orcaxr-cad`, the fourth lazy-loaded `core-cad` browser WASM artifact (`< 4 MiB` bound) and Workbox exclusion, inline `ProjectObject::extension_data` parametric persistence, `bodyTag`-keyed multi-volume reconciliation, single-object nozzle-aware printability, bounded `McpServer.kt` concurrency/auth/upload limits, and the 5-tool MCP modeling surface with tiered on-device AI boundaries.

---

### Verification Plan

* **Phase 1 Go/No-Go Spike Gate (before locking `manifold-rust`):**
  * Compile `orcaxr-cad` on workspace Rust `1.94.1` for host, `wasm32-unknown-unknown`, `aarch64-linux-android`, and `x86_64-linux-android`.
  * Verify `web/public/core-cad/<setId>/orcaxr_core_bg.wasm` `< 4 MiB` and `web/public/core-project/<setId>/orcaxr_core_bg.wasm` unchanged in hash and `< 12 MiB`.
  * Run `cargo audit` and `python3 tools/cross-platform/check-cad-licenses.py`.
  * Run `node tools/cross-platform/parametric-determinism-replay.mjs` asserting same-target bit-exact `Float32` FNV-1a64 repeatability on `x86_64` and `wasm32` plus geometric/topological equivalence (`<= 1e-4 mm`), and verify `arm64-v8a` equivalence and adversarial 256-instance peak RSS via `:core-bridge` instrumented tests on ARM64 hardware or QEMU.
* **Rust Compilation, Unit, and Persistence Tests:**
  * `cargo test --manifest-path core/Cargo.toml --workspace`
  * `cargo clippy --manifest-path core/Cargo.toml --workspace --all-targets -- -D warnings`
* **Contract, Provenance, and Browser Quality Gates:**
  * Run `node tools/cross-platform/package-browser-core.mjs` for each kind (default, `--printer`, `--project`, `--cad`) and `python3 tools/cross-platform/verify-artifacts.py --wasm --project-wasm --printer-wasm --cad-wasm`.
  * `npm --prefix web run quality` (covers typecheck, `node scripts/run-tests.mjs` including `web/src/mcp/__tests__/modeling-tools.test.ts`, `web/tools/check-import-boundaries.mjs`, `web/scripts/offline-contract.mjs`, and `web/scripts/size-check.mjs`).
  * `npm --prefix web run test:xr` and `npm --prefix web run parity:report:check`.
* **Android Build, Unit, and Emulator Smoke Gates:**
  * `./android/gradlew -p android :core-bridge:testDebugUnitTest :app:testDebugUnitTest --dependency-verification strict --no-daemon --console=plain` (covering `McpServerTest`, `ModelingToolsTest`, and `OrcaAiAssistantTest`).
  * `./android/gradlew -p android :app:assembleRelease --dependency-verification strict --no-daemon --console=plain` (verifying `consumer-rules.pro` preserves `CadEngineBridge` JNI methods).
  * `python3 tools/cross-platform/android-parametric-smoke.py` on a disk-backed `x86_64` emulator (`ANDROID_AVD_HOME` on disk) verifying `model_draft` -> `model_inspect` -> `model_commit`, `model_update_params`, `model_import`, and the manual confirmation modal for painted-part override.
* **Full Repository Gate:**
  * `./scripts/quality.sh` (including development-dependency audits and source secret scan) before closing each phase.

---

<!-- Provenance: Indicates initial structural drafting and Goldfish review resolution via EGM. -->

*Drafted and resolved with Elephant-Goldfish Model (EGM)*
