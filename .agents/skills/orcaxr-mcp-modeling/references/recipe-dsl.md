# OrcaXR Parametric Recipe IR (Schema v1)

Canonical schema: `contracts/parametric-recipe.schema.json`.
Coordinate system: **Right-handed Z-up in millimeters (`units: "mm"`, `upAxis: "Z"`)**.

## Top-Level Structure

```json
{
  "schemaVersion": 1,
  "name": "My Part",
  "units": "mm",
  "upAxis": "Z",
  "params": {
    "w": { "value": 60, "min": 20, "max": 200, "unit": "mm", "description": "Outer width" },
    "wall": { "value": 2.4, "min": 1.2, "max": 10, "unit": "mm" }
  },
  "nodes": [ ... ],
  "outputs": [
    {
      "bodyTag": "main",
      "node": "final_solid",
      "role": "model",
      "filamentRole": "body"
    }
  ]
}
```

### Parameter Units & Output Roles
- `params.<name>.unit`: `"mm"`, `"deg"`, `"count"`, or `"ratio"`.
- `outputs[].bodyTag`: `^[A-Za-z0-9_\-\.]+$` (1–64 chars). Stable identifier across parameter updates.
- `outputs[].role`: `"model"` (default), `"modifier"`, `"negative_volume"`, `"support_enforcer"`, `"support_blocker"`.
- `outputs[].filamentRole`: optional logical color/material tag (forbidden when `role == "negative_volume"`).

## The 14 Supported Operations

Every node requires `"id"` (`^[A-Za-z0-9_\-\.]+$`) and `"op"`. Nodes form a DAG evaluated in topological order (`additionalProperties: false` on every node).

### 2D Sketch & Profile Operations
1. **`rect_2d`** — `{ id, op: "rect_2d", width, height, center?: true }`
2. **`circle_2d`** — `{ id, op: "circle_2d", radius, segments?: scalar }`
3. **`polygon_2d`** — `{ id, op: "polygon_2d", points: [[x, y], ...] }` (3–256 vertices)
4. **`offset_2d`** — `{ id, op: "offset_2d", input, delta, join?: "round"|"miter"|"bevel"|"square", segments?: scalar }`
5. **`fillet_2d`** — `{ id, op: "fillet_2d", input, radius, segments?: scalar }` (rounds 2D corners; use before `extrude` for clean vertical fillets!)
6. **`boolean_2d`** — `{ id, op: "boolean_2d", mode: "union"|"difference"|"intersection", inputs: [id, ...] }` (2–32 inputs)

### 3D Primitive & Sweep Operations
7. **`box`** — `{ id, op: "box", size: [sx, sy, sz], anchor?: "bottom_center"|"center"|"min_corner" }` (default `"bottom_center"` puts Z in `[0, sz]`, centered in XY)
8. **`cylinder`** — `{ id, op: "cylinder", height, radius, topRadius?: scalar, segments?: scalar, anchor?: "bottom_center"|"center"|"min_corner" }` (use `topRadius` for cones/chamfers/countersinks)
9. **`extrude`** — `{ id, op: "extrude", profile, height, twistDeg?: scalar, scaleTop?: [sx, sy], divisions?: scalar, anchor?: "bottom_center"|"center"|"min_corner" }`

### 3D Transform, Boolean, & Pattern Operations
10. **`transform`** — `{ id, op: "transform", input, translate?: [x, y, z], rotateDeg?: [rx, ry, rz], scale?: [sx, sy, sz] }`
11. **`boolean`** — `{ id, op: "boolean", mode: "union"|"difference"|"intersection", inputs: [id, ...] }` (2–32 inputs; for `"difference"`, inputs[1..] are subtracted from inputs[0])
12. **`linear_pattern`** — `{ id, op: "linear_pattern", input, count, step: [dx, dy, dz] }`
13. **`polar_pattern`** — `{ id, op: "polar_pattern", input, count, angleDeg?: 360, radius?: scalar }`
14. **`mirror`** — `{ id, op: "mirror", input, normal: [nx, ny, nz] }`

## Bounded Scalar Expressions

Any `scalar` field accepts either a JSON number or an arithmetic expression string (max `256` chars, nesting depth `<= 8`, evaluated via deterministic `libm`):
- **Operators:** `+`, `-`, `*`, `/`, `%`, `^` (power), unary `+`/`-`, parentheses `(...)`
- **Constants:** `pi` / `PI`, and any key declared in `params`
- **Functions:**
  - 1-arg: `abs(x)`, `sqrt(x)`, `sin(rad)`, `cos(rad)`, `tan(rad)`, `floor(x)`, `ceil(x)`, `round(x)`
  - 2-arg: `min(a, b)`, `max(a, b)`
  - 3-arg: `clamp(x, lo, hi)`

## Deterministic Resource Budgets

- Serialized recipe JSON: `<= 64 KiB`
- Nodes per recipe: `1..=256`
- Output bodies per recipe: `1..=16`
- Pattern instances per node: bounded to prevent triangle explosions
- Output triangles: watertight, manifold, finite coordinates only (no NaN/Inf, no empty geometry)

## Modeling Tips for Clean 3D Prints

- **Keep `anchor: "bottom_center"`** on base solids so the part naturally rests flat on `Z = 0`.
- **Avoid coplanar boolean faces:** When cutting a through-hole or pocket with `boolean` (`difference`), overshoot the cutter by `0.2–2.0 mm` past top/bottom faces (e.g., `translate: [0, 0, -1]`, `height: "thickness + 2"`) to guarantee clean manifold booleans.
- **2D fillets before extrusion:** Use `rect_2d` -> `fillet_2d` -> `extrude` for smooth rounded vertical walls; use `offset_2d` with negative `delta: "-wall"` to build clean hollow shells/enclosures!
- **Printability:** Prefer walls `>= 1.2 mm` (at least 3 perimeters on a 0.4 mm nozzle) and overhangs `<= 45 deg`. Always review `printability` returned by `model_draft`.

## Tested Example: Rounded Hollow Enclosure with Corner Screw Holes

```json
{
  "schemaVersion": 1,
  "name": "Electronics Enclosure",
  "units": "mm",
  "upAxis": "Z",
  "params": {
    "w": { "value": 80, "min": 30, "max": 200, "unit": "mm" },
    "d": { "value": 55, "min": 30, "max": 200, "unit": "mm" },
    "h": { "value": 24, "min": 10, "max": 120, "unit": "mm" },
    "wall": { "value": 2.4, "min": 1.2, "max": 8, "unit": "mm" },
    "corner_r": { "value": 5, "min": 0.5, "max": 20, "unit": "mm" },
    "hole_r": { "value": 1.7, "min": 1.0, "max": 6, "unit": "mm" }
  },
  "nodes": [
    { "id": "outer_rect", "op": "rect_2d", "width": "w", "height": "d", "center": true },
    { "id": "outer_2d", "op": "fillet_2d", "input": "outer_rect", "radius": "corner_r", "segments": 16 },
    { "id": "outer_body", "op": "extrude", "profile": "outer_2d", "height": "h", "anchor": "bottom_center" },
    { "id": "inner_2d", "op": "offset_2d", "input": "outer_2d", "delta": "-wall", "join": "round", "segments": 16 },
    { "id": "cavity_raw", "op": "extrude", "profile": "inner_2d", "height": "h", "anchor": "bottom_center" },
    { "id": "cavity", "op": "transform", "input": "cavity_raw", "translate": [0, 0, "wall"] },
    { "id": "shell", "op": "boolean", "mode": "difference", "inputs": ["outer_body", "cavity"] },
    { "id": "hole_base", "op": "cylinder", "radius": "hole_r", "height": "wall + 2", "segments": 24, "anchor": "bottom_center" },
    { "id": "hole_q1", "op": "transform", "input": "hole_base", "translate": ["w / 2 - wall - 5", "d / 2 - wall - 5", -1] },
    { "id": "hole_q2", "op": "mirror", "input": "hole_q1", "normal": [1, 0, 0] },
    { "id": "holes_top", "op": "boolean", "mode": "union", "inputs": ["hole_q1", "hole_q2"] },
    { "id": "holes_bot", "op": "mirror", "input": "holes_top", "normal": [0, 1, 0] },
    { "id": "final", "op": "boolean", "mode": "difference", "inputs": ["shell", "holes_top", "holes_bot"] }
  ],
  "outputs": [
    { "bodyTag": "enclosure", "node": "final", "role": "model", "filamentRole": "primary" }
  ]
}
```
