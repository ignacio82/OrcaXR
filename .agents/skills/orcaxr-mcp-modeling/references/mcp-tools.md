# OrcaXR MCP Modeling Tool Reference

Canonical schema: `contracts/mcp-modeling.schema.json`.

## 1. `model_draft`
Evaluate a parametric recipe in isolation without mutating the plate or undo stack.

- **Required:** `recipe` (Schema-1 object)
- **Optional:**
  - `params`: `{ "<name>": <number> }` overrides applied on top of `recipe.params`
  - `draft_id`: existing draft ID to replace/iterate in place
  - `placement_transform`: `{ translation_mm?: [x,y,z], rotation_deg?: [rx,ry,rz] }`
  - `target_plate_id`: plate ID used for nozzle/bed printability evaluation
- **Returns:** `draft_id`, `recipe_hash`, `eval_ms`, `bodies` (per-body bounding box, triangle count, volume, watertight status), and `printability` (nozzle-aware overhang/thin-wall/bed-fit audit).

## 2. `model_inspect`
Read compact measurements and/or an optional 2D cross-section SVG for a draft, committed object, or pending human override modal.

- **Optional (pass one target):**
  - `draft_id`: inspect an uncommitted draft
  - `object_id`: inspect a committed parametric object
  - `confirmation_id`: poll status of a pending `request_override` human confirmation (`pending`, `overwrite`, `fork_new_object`, `declined`, `expired`)
- **Optional views:**
  - `section_z_mm`: Z plane in mm to emit a bounded `<= 64 KiB` 2D cross-section SVG
  - `include_recipe`: `boolean` (default `false`; set `true` only when reading back the stored recipe)

## 3. `model_commit`
Commit an evaluated draft onto the active plate as one undoable transaction, storing the recipe inline in canonical project metadata (`orcaxr.parametric.v1`).

- **Required:** `draft_id`
- **Optional:**
  - `name`: display name for the new object
  - `target_object_id`: update an existing parametric object in place
  - `base_revision`: optimistic concurrency revision guard
  - `conflict_policy`: `"refuse"` (default) | `"fork_new_object"` | `"detach_parametric"` | `"request_override"`
  - `filament_role_map`: `{ "<filamentRole>": <1-based slot int or filament ID string> }`
  - `placement_transform`: `{ translation_mm?: [x,y,z], rotation_deg?: [rx,ry,rz] }`

## 4. `model_update_params`
Update parameters on an already-committed parametric object and re-bake watertight geometry in one undoable transaction.

- **Optional:**
  - `object_id`: target parametric object ID (can be omitted if exactly one parametric object is selected or is the sole parametric object on the plate)
  - `params`: `{ "<name>": <number> }` absolute parameter values
  - `deltas`: `{ "<name>": <number> }` relative deltas added to current values (applied before `params` if both given)
  - `base_revision`: expected project revision guard
  - `conflict_policy`: `"refuse"` (default) | `"fork_new_object"` | `"detach_parametric"` | `"request_override"`

## 5. `model_import` (+ `POST /mcp/upload`)
Import an external 3D file (`STEP`, `STP`, `3MF`, `STL`, `OBJ`, `AMF`, `ZIP`) onto the active plate.

- **Input source (pick one):**
  - `upload_handle`: single-use handle returned by `POST /mcp/upload` (Android MCP)
  - `uri`: user-granted `content://` URI (Android) or staged browser file handle ID (WebMCP). **Raw host paths are forbidden (`raw_host_path_forbidden`).**
  - `data_base64` + `filename`: inline base64 (`<= 4 MiB` Android MCP, `<= 700 KiB` WebMCP)
- **Optional:** `filename`, `placement_transform` (`translation_mm`, `rotation_deg`, `scale`), `target_plate_id`.

### Android Raw Binary Upload (`POST /mcp/upload`)
```bash
curl -sS -X POST "http://127.0.0.1:8766/mcp/upload" \
  -H "Authorization: Bearer $ORCAXR_MCP_TOKEN" \
  -H "Content-Type: application/octet-stream" \
  -H "X-Filename: bracket.stl" \
  --data-binary @bracket.stl
# Returns: { "upload_handle": "...", "filename": "bracket.stl", "size_bytes": 12345 }
```

## Diagnostic Error Codes

| Code | Meaning / Recovery |
| --- | --- |
| `invalid_recipe` | Schema violation or unknown node reference; inspect message & node ID |
| `expression_error` | Bad syntax, unknown param, unsupported function, or non-finite result |
| `budget_exceeded` | Recipe > 64 KiB, > 256 nodes, or geometry exceeds triangle/instance cap |
| `non_manifold_output` | Boolean produced non-watertight mesh; eliminate coplanar overlaps |
| `empty_geometry` | Subtraction removed entire solid or degenerate dimensions |
| `draft_expired` | Draft evicted from 8-slot / 15-min LRU; re-run `model_draft` |
| `base_revision_mismatch` | Plate changed since read; re-inspect and retry |
| `paint_or_edit_conflict` | Object has manual paint/edits; ask user or use `fork_new_object` / `request_override` |
| `confirmation_busy` / `expired` / `declined` | `request_override` modal state |
| `raw_host_path_forbidden` | Use `POST /mcp/upload` + `upload_handle` or inline `data_base64` |
| `payload_too_large` | Switch from inline base64 to `POST /mcp/upload` |
| `step_converter_unavailable` | STEP conversion unavailable in this runtime; export as 3MF/STL |
| `parametric_disabled` | Parametric engine disabled via feature flag/query |

## Companion OrcaXR MCP Tools (Full Print Workflow)

Use `tools/list` to confirm exact schemas on the connected instance. Common follow-up tools include:
- **Inspect workspace:** `get_workspace_summary`, `list_objects`, `list_plates`, `list_filaments`
- **Arrange & transform:** `arrange_bed`, `move_object`, `rotate_object`, `scale_object`, `drop_to_bed`, `center_on_plate`, `delete_object`
- **Multi-color & settings:** `remap_filaments`, `set_object_filament`, `get_print_settings`, `set_print_settings`
- **Slice & print:** `slice_active_plate`, `get_slice_summary`, `get_printer_status`, `send_to_printer`
