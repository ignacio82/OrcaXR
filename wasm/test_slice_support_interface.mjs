// Easy-Release Support Interface end-to-end slicing verification in the pinned
// Snapmaker OrcaSlicer v2.3.5 WASM engine (no C++ rebuilds).
//
// Verifies three Snapmaker U1 (single_extruder_multi_material = "0") fixtures:
//   1. PLA model + Snapmaker Breakaway Support For PLA @U1 (verifies catalog
//      flattening carries filament_is_support = "1", all 6 managed Easy-Release
//      keys apply cleanly, and T0/T1 toolchanges + zero Z-gap + interlaced
//      interface emit in G-code).
//   2. PLA model (T0) + Snapmaker PETG @U1 (T2) on sparse [T0, T2] heads
//      (verifies T0 and T2 toolchanges with no T1 extrusion, 0 mm Z-gap,
//      rectilinear_interlaced, cohesive wipe_tower_filament = 1 on T0, and
//      distinct M104/M109 temperatures proving zero Slot 0 temp cloning).
//   3. Non-interface Plate 2 with explicit enable_prime_tower = "0" (verifies
//      zero prime tower extrusion and single-tool T0 isolation).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { zipSync, strToU8 } from "fflate";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const createSlic3r = (await import(join(here, "dist/slic3r.mjs"))).default;
const catalog = JSON.parse(readFileSync(join(root, "web/public/profiles/catalog.json"), "utf8"));

// ---- catalog preset inheritance flattening -----------------------------------

function flattenPreset(vendorBuckets, kind, name) {
  const byName = new Map((vendorBuckets[kind] ?? []).map((p) => [p.name, p]));
  const chain = [];
  const seen = new Set();
  let cursor = name;
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const node = byName.get(cursor);
    if (!node) throw new Error(`Missing ${kind} preset: ${cursor}`);
    chain.push(node);
    cursor = typeof node.inherits === "string" && node.inherits.trim() ? node.inherits.trim() : null;
  }
  const merged = {};
  for (const node of chain.reverse()) {
    for (const [key, value] of Object.entries(node)) {
      if (key === "inherits" || key === "instantiation" || key === "type" || key === "name" || key === "from") continue;
      merged[key] = value;
    }
  }
  return merged;
}

function scalarOf(value, fallback) {
  if (Array.isArray(value)) return value.length > 0 ? String(value[0]) : fallback;
  if (value !== undefined && value !== null) return String(value);
  return fallback;
}

const sm = catalog.Snapmaker;
const u1Machine = flattenPreset(sm, "machine", "Snapmaker U1 (0.4 nozzle)");
const u1Process = flattenPreset(sm, "process", "0.20 Standard @Snapmaker U1 (0.4 nozzle)");
const plaPreset = flattenPreset(sm, "filament", "Snapmaker PLA @U1");
const breakawayPreset = flattenPreset(sm, "filament", "Snapmaker Breakaway Support For PLA @U1");
const petgPreset = flattenPreset(sm, "filament", "Snapmaker PETG @U1");

assert.equal(
  scalarOf(breakawayPreset.filament_is_support, "0"),
  "1",
  "Snapmaker Breakaway Support For PLA @U1 must declare filament_is_support = 1",
);
assert.equal(
  scalarOf(u1Machine.single_extruder_multi_material, "0"),
  "0",
  "Snapmaker U1 must be an independent multi-head toolchanger (SEMM = 0)",
);

// ---- overhanging cantilever prism geometry -----------------------------------

function triangulate(points) {
  const index = points.map((_, i) => i);
  const area2 = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const inside = (p, a, b, c) => area2(a, b, p) > 0 && area2(b, c, p) > 0 && area2(c, a, p) > 0;
  const triangles = [];
  while (index.length > 3) {
    let clipped = false;
    for (let i = 0; i < index.length; i++) {
      const [ia, ib, ic] = [
        index[(i + index.length - 1) % index.length],
        index[i],
        index[(i + 1) % index.length],
      ];
      const [a, b, c] = [points[ia], points[ib], points[ic]];
      if (area2(a, b, c) <= 0) continue;
      if (index.some((j) => j !== ia && j !== ib && j !== ic && inside(points[j], a, b, c))) continue;
      triangles.push([ia, ib, ic]);
      index.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) throw new Error("polygon is not simple CCW");
  }
  triangles.push(index);
  return triangles;
}

function buildCantileverMesh(offsetX = 110, offsetY = 110) {
  // L-prism: 10mm pillar + 16mm horizontal shelf at Z=8..12mm (pure overhang needing support interface)
  const profile = [[0, 0], [10, 0], [10, 8], [26, 8], [26, 12], [0, 12]];
  const depth = 16;
  const vertices = [];
  const triangles = [];
  const vertKey = new Map();
  const addVert = (x, y, z) => {
    const key = `${x},${y},${z}`;
    const existing = vertKey.get(key);
    if (existing !== undefined) return existing;
    const idx = vertices.length;
    vertices.push([x + offsetX, y + offsetY, z]);
    vertKey.set(key, idx);
    return idx;
  };
  const at = ([x, z], y) => addVert(x, y, z);
  for (let i = 0; i < profile.length; i++) {
    const a = profile[i];
    const b = profile[(i + 1) % profile.length];
    triangles.push([at(a, 0), at(b, 0), at(b, depth)]);
    triangles.push([at(a, 0), at(b, depth), at(a, depth)]);
  }
  for (const [i, j, k] of triangulate(profile)) {
    triangles.push([at(profile[i], 0), at(profile[k], 0), at(profile[j], 0)]);
    triangles.push([at(profile[i], depth), at(profile[j], depth), at(profile[k], depth)]);
  }
  return { vertices, triangles };
}

function buildProject3mf(projectSettings, mesh) {
  const verticesXml = mesh.vertices
    .map(([x, y, z]) => `          <vertex x="${x}" y="${y}" z="${z}" />`)
    .join("\n");
  const trianglesXml = mesh.triangles
    .map(([v1, v2, v3]) => `          <triangle v1="${v1}" v2="${v2}" v3="${v3}" />`)
    .join("\n");

  const modelXml = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
  <metadata name="Application">OrcaSlicer-2.3.5</metadata>
  <resources>
    <object id="1" type="model">
      <mesh>
        <vertices>
${verticesXml}
        </vertices>
        <triangles>
${trianglesXml}
        </triangles>
      </mesh>
    </object>
  </resources>
  <build>
    <item objectid="1" transform="1 0 0 0 1 0 0 0 1 0 0 0" printable="1" />
  </build>
</model>`;

  const modelSettingsXml = `<?xml version="1.0" encoding="UTF-8"?>
<config>
  <object id="1">
    <metadata key="name" value="OverhangCantilever" />
    <metadata key="extruder" value="1" />
    <part id="1" subtype="normal_part">
      <metadata key="name" value="Body" />
      <metadata key="extruder" value="1" />
    </part>
  </object>
  <plate>
    <metadata key="plater_id" value="1" />
    <metadata key="plater_name" value="Plate 1" />
    <model_instance>
      <metadata key="object_id" value="1" />
      <metadata key="instance_id" value="0" />
    </model_instance>
  </plate>
</config>`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml" />
  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml" />
  <Default Extension="config" ContentType="text/plain" />
</Types>`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel" />
</Relationships>`;

  return zipSync(
    {
      "[Content_Types].xml": strToU8(contentTypesXml),
      "_rels/.rels": strToU8(relsXml),
      "3D/3dmodel.model": strToU8(modelXml),
      "Metadata/model_settings.config": strToU8(modelSettingsXml),
      "Metadata/project_settings.config": strToU8(JSON.stringify(projectSettings, null, 2)),
    },
    { level: 1 },
  );
}

// Per-filament vector keys flattened cleanly across slot presets
const FILAMENT_VECTOR_KEYS = [
  "filament_type",
  "filament_colour",
  "filament_diameter",
  "filament_density",
  "filament_flow_ratio",
  "filament_max_volumetric_speed",
  "filament_is_support",
  "filament_soluble",
  "nozzle_temperature",
  "nozzle_temperature_initial_layer",
  "nozzle_temperature_range_low",
  "nozzle_temperature_range_high",
  "textured_plate_temp",
  "textured_plate_temp_initial_layer",
  "hot_plate_temp",
  "hot_plate_temp_initial_layer",
  "cool_plate_temp",
  "cool_plate_temp_initial_layer",
  "eng_plate_temp",
  "eng_plate_temp_initial_layer",
  "filament_vitrification_temperature",
  "fan_min_speed",
  "fan_max_speed",
  "overhang_fan_speed",
];

function buildU1Settings(slotPresets, overrides) {
  const settings = { ...u1Machine, ...u1Process };
  const slotCount = Math.max(4, slotPresets.length);
  const nozzles = Array.from({ length: slotCount }, () => "0.4");
  settings.nozzle_diameter = nozzles;
  settings.single_extruder_multi_material = "0";
  settings.wipe_tower_x = ["220"];
  settings.wipe_tower_y = ["220"];

  const filled = Array.from({ length: slotCount }, (_, i) => slotPresets[i] ?? slotPresets[0]);
  for (const key of FILAMENT_VECTOR_KEYS) {
    const anyDefined = filled.some((p) => p[key] !== undefined);
    if (!anyDefined) continue;
    settings[key] = filled.map((p) => {
      const raw = p[key] ?? slotPresets[0][key];
      if (Array.isArray(raw)) return String(raw[0] ?? "");
      if (raw !== undefined && raw !== null) return String(raw);
      return "";
    });
  }
  settings.filament_colour = filled.map((p, i) => p._colour ?? ["#FFFFFF", "#E0A800", "#00A2FF", "#44CC44"][i % 4]);
  return { ...settings, ...overrides };
}

// ---- slice runner ------------------------------------------------------------

console.log("loading pinned Snapmaker OrcaSlicer v2.3.5 WASM module...");
const mod = await createSlic3r({ printErr: () => {} });
console.log("module ready:", mod.versionString());
const maxThreads = Number(process.env.ORCAXR_TBB ?? 4);

async function slice3mf(name, archiveBytes) {
  const path = `/tmp/orcaxr_support_${name}.3mf`;
  mod.FS.writeFile(path, archiveBytes);
  const t0 = Date.now();
  mod.startSliceProject(path, maxThreads, "{}");
  const gcode = await new Promise((resolve, reject) => {
    const timer = setInterval(() => {
      const out = mod.pollSlice();
      if (!out) return;
      clearInterval(timer);
      if (out.startsWith("ORCAXR_ERROR:")) reject(new Error(out.slice(0, 600)));
      else resolve(out);
    }, 100);
  });
  console.log(`  sliced ${name} in ${((Date.now() - t0) / 1000).toFixed(1)}s (${gcode.length} bytes)`);
  return gcode;
}

const cantilever = buildCantileverMesh();

// ---- Fixture A: PLA (T0) + Snapmaker Breakaway Support For PLA @U1 (T1) ------
{
  const settings = buildU1Settings(
    [
      { ...plaPreset, _colour: "#FFFFFF" },
      { ...breakawayPreset, _colour: "#FFDD44" },
    ],
    {
      enable_support: "1",
      support_type: "normal(auto)",
      support_filament: "0",
      support_interface_filament: "2",
      support_top_z_distance: "0",
      support_bottom_z_distance: "0",
      support_interface_top_layers: "2",
      support_interface_bottom_layers: "2",
      support_interface_pattern: "rectilinear_interlaced",
      support_interface_spacing: "0",
      enable_prime_tower: "1",
      wipe_tower_filament: "1",
    },
  );
  const gcode = await slice3mf("pla_breakaway", buildProject3mf(settings, cantilever));
  const tools = new Set(gcode.match(/^T\d+$/gm) ?? []);
  assert.ok(tools.has("T0"), "Breakaway fixture must use T0 (PLA model)");
  assert.ok(tools.has("T1"), "Breakaway fixture must toolchange to T1 (Breakaway interface)");
  assert.ok(gcode.includes("; support_top_z_distance = 0"), "must emit 0 mm top Z-gap");
  assert.ok(gcode.includes("; support_bottom_z_distance = 0"), "must emit 0 mm bottom Z-gap");
  assert.ok(gcode.includes("; support_interface_top_layers = 2"), "must emit 2 top interface layers");
  assert.ok(gcode.includes("; support_interface_bottom_layers = 2"), "must emit 2 bottom interface layers");
  assert.ok(
    gcode.includes("; support_interface_pattern = rectilinear_interlaced"),
    "must emit rectilinear_interlaced pattern",
  );
  assert.ok(gcode.includes("; support_interface_spacing = 0"), "must emit 0 mm interface spacing");
  assert.ok(gcode.includes("; support_interface_filament = 2"), "must bind interface to slot 2 (T1)");
  assert.ok(gcode.includes("; wipe_tower_filament = 1"), "must keep cohesive wipe tower on slot 1 (T0)");
  console.log("  ✓ Fixture A passed: PLA + Snapmaker Breakaway Support For PLA @U1");
}

// ---- Fixture B: Sparse [T0, T2] PLA (220°C) + Snapmaker PETG @U1 (250°C) -----
{
  const pla220 = { ...plaPreset, nozzle_temperature: ["220"], nozzle_temperature_initial_layer: ["220"], _colour: "#FFFFFF" };
  const petg250 = { ...petgPreset, nozzle_temperature: ["250"], nozzle_temperature_initial_layer: ["250"], _colour: "#00A2FF" };
  const settings = buildU1Settings(
    [
      pla220,
      pla220, // unused intermediate bay T1 (cloned thermal/diameter scalars from T0, never extruded)
      petg250,
    ],
    {
      enable_support: "1",
      support_type: "normal(auto)",
      support_filament: "0",
      support_interface_filament: "3",
      support_top_z_distance: "0",
      support_bottom_z_distance: "0",
      support_interface_top_layers: "2",
      support_interface_bottom_layers: "2",
      support_interface_pattern: "rectilinear_interlaced",
      support_interface_spacing: "0",
      enable_prime_tower: "1",
      wipe_tower_filament: "1",
    },
  );
  const gcode = await slice3mf("pla_petg_sparse_t0_t2", buildProject3mf(settings, cantilever));
  const tools = new Set(gcode.match(/^T\d+$/gm) ?? []);
  assert.ok(tools.has("T0"), "Sparse fixture must use T0 (PLA model)");
  assert.ok(tools.has("T2"), "Sparse fixture must toolchange to T2 (PETG interface)");
  assert.ok(!tools.has("T1"), "Unused intermediate bay T1 must never be extruded");
  assert.ok(gcode.includes("; support_interface_filament = 3"), "must bind interface to 1-based slot 3 (T2)");
  assert.ok(gcode.includes("; wipe_tower_filament = 1"), "must keep cohesive wipe tower on T0");
  assert.ok(gcode.includes("; support_top_z_distance = 0"), "must emit 0 mm Z-gap");
  assert.ok(
    gcode.includes("; support_interface_pattern = rectilinear_interlaced"),
    "must emit rectilinear_interlaced",
  );
  const temps = new Set([...gcode.matchAll(/^M10[49]\b[^\n]*S(\d+)/gm)].map((m) => Number(m[1])));
  assert.ok(temps.has(220), `G-code must emit PLA 220°C M104/M109 (saw: ${[...temps].join(",")})`);
  assert.ok(temps.has(250), `G-code must emit PETG 250°C M104/M109 without Slot 0 temp cloning (saw: ${[...temps].join(",")})`);
  console.log("  ✓ Fixture B passed: sparse [T0, T2] PLA + Snapmaker PETG @U1 with distinct 220°C/250°C temps");
}

// ---- Fixture C: Non-interface Plate 2 with explicit enable_prime_tower = "0" --
{
  const settings = buildU1Settings(
    [
      { ...plaPreset, _colour: "#FFFFFF" },
      { ...petgPreset, _colour: "#00A2FF" },
    ],
    {
      enable_support: "0",
      support_interface_filament: "0",
      enable_prime_tower: "0",
    },
  );
  const gcode = await slice3mf("plate2_no_prime_tower", buildProject3mf(settings, cantilever));
  const tools = new Set(gcode.match(/^T\d+$/gm) ?? []);
  assert.ok(tools.has("T0"), "Plate 2 must use T0");
  assert.ok(!tools.has("T1"), "Plate 2 without interface must not switch to T1");
  assert.ok(gcode.includes("; enable_prime_tower = 0"), "Plate 2 must keep enable_prime_tower = 0");
  assert.ok(!/;TYPE:Prime tower/i.test(gcode), "Plate 2 must not emit prime tower extrusion");
  console.log("  ✓ Fixture C passed: Plate 2 enable_prime_tower = 0 isolation");
}

console.log("PASS: all 3 Easy-Release Support Interface pinned slic3r.wasm E2E fixtures verified.");
process.exit(0);
