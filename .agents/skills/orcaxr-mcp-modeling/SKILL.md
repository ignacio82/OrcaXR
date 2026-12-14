---
name: orcaxr-mcp-modeling
description: >-
  Creates, inspects, updates, imports, arranges, and slices 3D-printable models
  directly in OrcaXR via its embedded Android MCP server or browser WebMCP
  bridge. Use whenever the user asks to design, generate, modify, import,
  inspect, or print a 3D model in OrcaXR (e.g., brackets, enclosures, mounts,
  flanges, adapters, spacers, multi-color parts, or external STEP/3MF/STL/OBJ
  uploads) or asks to interact with the OrcaXR MCP server.
---

# OrcaXR MCP 3D Modeling Workflow

OrcaXR ships a deterministic, watertight Rust parametric CAD engine (`orcaxr-cad` on `manifold-rust`) and a 5-tool MCP modeling suite shared across **OrcaXR Android** (embedded Streamable HTTP MCP server on port `8765`) and **OrcaXR Web** (browser WebMCP bridge).

- Read [references/recipe-dsl.md](./references/recipe-dsl.md) for the exact Schema-1 JSON Operation Graph syntax (14 operations, scalar expressions, multi-body roles, budgets, and working recipes).
- Read [references/mcp-tools.md](./references/mcp-tools.md) for full tool schemas, error codes, raw binary upload flow, and companion workspace/slicing MCP tools.

## 1. Connecting to OrcaXR MCP

### Registered Antigravity MCP Server (`orcaxr-android`, Preferred)
The `orcaxr-android` MCP server is configured in Antigravity via `tools/mcp/adb-mcp-bridge.mjs` (stdio <-> Streamable HTTP `POST /mcp` over ADB forward).
- **Use MCP tools directly:** Call `call_mcp_tool` with `ServerName: "orcaxr-android"` (e.g., `model_draft`, `model_inspect`, `model_commit`, `model_update_params`, `model_import`, `arrange_bed`, `slice_active_plate`, `list_objects`, `list_filaments`).
- **If `orcaxr-android` is not loaded in the current session** or needs manual connection:
  1. Ensure the Android device is connected via USB or Wireless ADB (`adb devices`) and OrcaXR's **MCP Server** toggle is enabled.
  2. Set up loopback forwarding (`adb forward tcp:8766 tcp:8765`) and send JSON-RPC 2.0 requests to `POST http://127.0.0.1:8766/mcp` with `Authorization: Bearer <token>` header (**never** pass `?token=` in query strings; never print or commit tokens).
  3. Over LAN (`http://<device-ip>:8765/mcp`), ensure **Allow LAN connections** is enabled in OrcaXR's **MCP Server** dialog.

### Browser WebMCP Bridge
- Enable WebMCP in OrcaXR Web settings and connect to the local bridge using the session token.
- All 5 modeling tools (`model_draft`, `model_inspect`, `model_commit`, `model_update_params`, `model_import`) share the exact same schemas and error taxonomy as Android MCP.

## 2. Standard Parametric Modeling Loop

Always iterate in an isolated draft first, inspect geometry and printability, and only commit once verified:

1. **Draft (`model_draft`)** — Evaluate a Schema-1 Z-up millimeter JSON Operation Graph without mutating the plate or undo stack.
   - Re-pass `draft_id` on follow-up drafts to iterate cleanly in place (drafts live in a bounded LRU cache of 8 drafts, 15 min TTL).
   - Check returned `measurements` (bounding box, volume, triangle count, watertightness) and `printability` (nozzle-aware overhang ratio, thin walls, bed-fit checks).
2. **Inspect (`model_inspect`)** — Verify fit, clearances, and internal cavities:
   - Pass `draft_id` (or committed `object_id`) and optional `section_z_mm` to get a bounded `<= 64 KiB` 2D Z-slice SVG cross-section.
   - Omit `include_recipe` (default `false`) unless you need to read back the stored recipe JSON.
3. **Commit (`model_commit`)** — Bake the verified draft onto the active plate as one undoable transaction, storing the parametric recipe inline in canonical project metadata (`orcaxr.parametric.v1`, survives `.3mf` save/reopen).
   - Optional: `name`, `filament_role_map` (maps recipe `filamentRole` names to 1-based filament slots or IDs), `placement_transform`.
4. **Parametric Edit (`model_update_params`)** — Adjust dimensions later with absolute `params` and/or relative `deltas` (e.g., `{"height": 2}` to make a part 2 mm taller).
   - If the user has manually painted facets or edited child volumes on the committed object, the tool fails closed with `paint_or_edit_conflict` (`conflict_policy: "refuse"` default).
   - **Never silently destroy user paint:** offer `conflict_policy: "fork_new_object"` (safe default — adds updated copy beside the painted original), `"detach_parametric"` (keeps baked mesh, drops recipe), or `"request_override"` (opens a human-only confirmation modal in OrcaXR; poll via `model_inspect(confirmation_id=...)`).

## 3. Importing External CAD (STEP, 3MF, STL, OBJ, AMF, ZIP)

For complex B-Rep/filleted parts authored externally (e.g., via `build123d` / CadQuery / Fusion / OpenSCAD), **never pass raw host filesystem paths** (rejected with `raw_host_path_forbidden`):

- **Android MCP (recommended for files > 4 MiB or binary files):**
  1. Upload raw bytes to `POST http://<host>:<port>/mcp/upload` with `Authorization: Bearer <token>`, `Content-Type: application/octet-stream`, and `X-Filename: <name>.<ext>` (supports up to `64 MiB`).
  2. Pass the returned single-use `upload_handle` to `model_import`.
- **Small inline payloads:** Pass `filename` + `data_base64` directly to `model_import` (`<= 4 MiB` Android MCP, `<= 700 KiB` WebMCP).

## 4. Arranging, Slicing, and Visual Verification

After committing or importing models onto the plate:
- **Layout:** Call `arrange_bed` (or `get_workspace_summary` / `list_objects`) to prevent collisions and verify positions.
- **Colors / Filaments:** Use `list_filaments` and `remap_filaments` (or `filament_role_map` at commit time) for multi-material prints (e.g., Snapmaker U1 4-head toolchanger).
- **Slice:** Call `slice_active_plate` to run OrcaXR's native `libslic3r` engine and inspect layer count, filament weight, and print time.
- **Verify:** Inspect `model_inspect` measurements/SVGs (and `capture_viewport` if available) before confirming the model is ready to print.
