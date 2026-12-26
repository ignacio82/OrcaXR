// Short Prime Tower (No Sparse Layers) end-to-end slicing verification in the
// pinned Snapmaker OrcaSlicer v2.3.5 WASM engine.
//
// Verifies four deterministic fixtures:
//   A. Snapmaker U1 40 mm PLA+PETG cantilever (ooze_prevention = 1,
//      filament_multitool_ramming = 0, wipe_tower_no_sparse_layers = 1):
//      - single Layer 0 prime tower base & brim (zero mid-air brim on layer 1)
//      - compacted "rib" prime tower height stays well below model height
//      - all mid-print T<n> and PRINT_END execute at Z >= max_model_z + 2.0 mm
//      - zero diagonal/sloped plunges into prime tower (pure-vertical Z drop)
//      - ; ORCAXR_SHORT_PRIME_TOWER_V1 emitted outside HEADER_BLOCK
//   B. Soluble PVA pre-toolchange merge (filament_soluble: ["0", "1"] on U1):
//      - pre-toolchange tower extrusion climbs vertically to >= max_model_z + 2.0
//        before T<n>, returns XY at safe Z, and re-plunges vertically to tower Z
//   C. Elegoo Centauri Carbon SEMM (enable_arc_fitting = 1, wipe_tower_no_sparse_layers = 1):
//      - M6211 / T<n> execute at >= max_model_z + 2.0 mm and XY return travel
//        from rear chute to tower stays at safe Z before pure-vertical plunge
//   D. Off-path equivalence (wipe_tower_no_sparse_layers = 0):
//      - omits ; ORCAXR_SHORT_PRIME_TOWER_V1 and preserves baseline behavior
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { zipSync, strToU8 } from "fflate";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const createSlic3r = (await import(join(here, "dist/slic3r.mjs"))).default;
const catalog = JSON.parse(readFileSync(join(root, "web/public/profiles/catalog.json"), "utf8"));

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

const sm = catalog.Snapmaker;
const u1Machine = flattenPreset(sm, "machine", "Snapmaker U1 (0.4 nozzle)");
const u1Process = flattenPreset(sm, "process", "0.20 Standard @Snapmaker U1 (0.4 nozzle)");
const u1Pla = flattenPreset(sm, "filament", "Snapmaker PLA @U1");
const u1Petg = flattenPreset(sm, "filament", "Snapmaker PETG @U1");

const el = catalog.Elegoo;
const eccMachine = flattenPreset(el, "machine", "Elegoo Centauri Carbon 0.4 nozzle");
const eccProcess = flattenPreset(el, "process", "0.20mm Standard @Elegoo CC 0.4 nozzle");
const eccPla = flattenPreset(el, "filament", "Elegoo PLA @ECC");
const eccPetg = flattenPreset(el, "filament", "Elegoo PETG @ECC");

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

function buildTallCantileverMesh(offsetX = 110, offsetY = 175, height = 40) {
  // Tall L-prism: 10mm pillar to Z=height with a 16mm horizontal shelf at Z=(height-6)..height.
  const shelfBottom = height - 6;
  const profile = [[0, 0], [10, 0], [10, shelfBottom], [26, shelfBottom], [26, height], [0, height]];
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
    <metadata key="name" value="TallCantilever" />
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

const FILAMENT_VECTOR_KEYS = [
  "filament_type",
  "filament_colour",
  "filament_diameter",
  "filament_density",
  "filament_flow_ratio",
  "filament_max_volumetric_speed",
  "filament_is_support",
  "filament_soluble",
  "filament_multitool_ramming",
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

function buildSettings(machine, process, slotPresets, slotCount, overrides) {
  const settings = { ...machine, ...process };
  settings.nozzle_diameter = Array.from({ length: slotCount }, () => "0.4");
  const filled = Array.from({ length: slotCount }, (_, i) => slotPresets[i] ?? slotPresets[0]);
  for (const key of FILAMENT_VECTOR_KEYS) {
    if (!filled.some((p) => p[key] !== undefined)) continue;
    settings[key] = filled.map((p) => {
      const raw = p[key] ?? slotPresets[0][key];
      if (Array.isArray(raw)) return String(raw[0] ?? "");
      if (raw !== undefined && raw !== null) return String(raw);
      return "";
    });
  }
  settings.filament_colour = filled.map((p, i) => p._colour ?? ["#FFFFFF", "#00A2FF", "#E0A800", "#44CC44"][i % 4]);
  return { ...settings, ...overrides };
}

function analyzeShortTowerGcode(gcode, towerRect) {
  const lines = gcode.split("\n");
  let layerIdx = -1;
  let inPrimeTower = false;
  let relPos = false;
  let curX = 0;
  let curY = 0;
  let curZ = 0;
  let maxNonTowerZ = 0;
  let maxTowerZ = 0;
  let layer0TowerExtrusions = 0;
  let inBrim = false;
  let currentBrimMoves = 0;
  const brimLayers = [];
  const lowZMacros = [];
  const diagonalPlunges = [];
  const lowZOutsideTowerTravels = [];
  let toolchangeCount = 0;
  let sawEndPrint = false;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].trim();
    if (raw === ";LAYER_CHANGE" || raw === "; CHANGE_LAYER") {
      layerIdx += 1;
      inPrimeTower = false;
      continue;
    }
    if (raw === "; WIPE_TOWER_END" || raw.startsWith("; printing object ")) {
      inPrimeTower = false;
      continue;
    }
    if (raw.startsWith(";TYPE:") || raw.startsWith("; FEATURE:")) {
      inPrimeTower = /Prime tower/i.test(raw);
      continue;
    }
    if (raw === "; WIPE_TOWER_BRIM_START") {
      inBrim = true;
      currentBrimMoves = 0;
      continue;
    }
    if (raw === "; WIPE_TOWER_BRIM_END") {
      brimLayers.push({ layer: layerIdx, moves: currentBrimMoves });
      inBrim = false;
      continue;
    }
    const semi = raw.indexOf(";");
    const code = (semi >= 0 ? raw.slice(0, semi) : raw).trim();
    if (!code) continue;

    if (code === "G91" || code.startsWith("G91 ")) {
      relPos = true;
      continue;
    }
    if (code === "G90" || code.startsWith("G90 ")) {
      relPos = false;
      continue;
    }

    const head = code.split(/\s+/)[0];
    if (layerIdx >= 1 && (/^T\d+$/.test(head) || head === "M6211" || head === "PRINT_END")) {
      if (/^T\d+$/.test(head)) toolchangeCount += 1;
      if (head === "PRINT_END") sawEndPrint = true;
      if (curZ < maxNonTowerZ + 1.99) {
        lowZMacros.push({ line: i + 1, head, curZ, maxNonTowerZ });
      }
      continue;
    }

    if (head === "G0" || head === "G1" || head === "G2" || head === "G3") {
      const mX = code.match(/\bX(-?(?:\d+\.?\d*|\.\d+))/);
      const mY = code.match(/\bY(-?(?:\d+\.?\d*|\.\d+))/);
      const mZ = code.match(/\bZ(-?(?:\d+\.?\d*|\.\d+))/);
      const mE = code.match(/\bE(-?(?:\d+\.?\d*|\.\d+))/);
      const prevX = curX;
      const prevY = curY;
      const prevZ = curZ;
      if (mX) curX = relPos ? curX + Number(mX[1]) : Number(mX[1]);
      if (mY) curY = relPos ? curY + Number(mY[1]) : Number(mY[1]);
      if (mZ) curZ = relPos ? curZ + Number(mZ[1]) : Number(mZ[1]);
      const extruding = mE && Number(mE[1]) > 0;

      if (layerIdx >= 0 && extruding) {
        if (inBrim) currentBrimMoves += 1;
        if (inPrimeTower) {
          if (layerIdx === 0) layer0TowerExtrusions += 1;
          if (curZ > maxTowerZ) maxTowerZ = curZ;
        } else if (curZ > maxNonTowerZ) {
          maxNonTowerZ = curZ;
        }
      }

      if (layerIdx >= 1 && !relPos) {
        const dz = curZ - prevZ;
        const dxy = Math.hypot(curX - prevX, curY - prevY);
        // Descending > 0.5 mm while moving XY simultaneously is a diagonal plunge.
        if (dz < -0.5 && dxy > 0.5 && curZ < maxNonTowerZ - 0.5) {
          diagonalPlunges.push({ line: i + 1, prevZ, curZ, dxy, code });
        }
        // Horizontal travel well below maxNonTowerZ outside the tower footprint.
        if (
          !extruding &&
          dxy > 1.0 &&
          Math.min(prevZ, curZ) < maxNonTowerZ - 1.0 &&
          !inPrimeTower &&
          towerRect &&
          !(
            curX >= towerRect.xMin - 15 &&
            curX <= towerRect.xMax + 15 &&
            curY >= towerRect.yMin - 15 &&
            curY <= towerRect.yMax + 15 &&
            prevX >= towerRect.xMin - 15 &&
            prevX <= towerRect.xMax + 15 &&
            prevY >= towerRect.yMin - 15 &&
            prevY <= towerRect.yMax + 15
          )
        ) {
          lowZOutsideTowerTravels.push({ line: i + 1, prevX, prevY, curX, curY, prevZ, curZ, maxNonTowerZ });
        }
      }
    }
  }

  return {
    layer0TowerExtrusions,
    brimLayers,
    maxNonTowerZ,
    maxTowerZ,
    toolchangeCount,
    sawEndPrint,
    lowZMacros,
    diagonalPlunges,
    lowZOutsideTowerTravels,
  };
}

console.log("loading pinned Snapmaker OrcaSlicer v2.3.5 WASM module...");
const mod = await createSlic3r({ printErr: () => {} });
console.log("module ready:", mod.versionString());
const maxThreads = Number(process.env.ORCAXR_TBB ?? 4);

async function slice3mf(name, archiveBytes) {
  const path = `/tmp/orcaxr_spt_${name}.3mf`;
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

const u1Cantilever = buildTallCantileverMesh(110, 175, 40);

// ---- Fixture A: Snapmaker U1 40 mm PLA+PETG cantilever ----------------------
{
  const settings = buildSettings(u1Machine, u1Process, [u1Pla, u1Petg], 4, {
    single_extruder_multi_material: "0",
    ooze_prevention: "1",
    filament_multitool_ramming: ["0", "0", "0", "0"],
    enable_support: "1",
    support_type: "normal(auto)",
    support_filament: "0",
    support_interface_filament: "2",
    independent_support_layer_height: "0",
    enable_prime_tower: "1",
    wipe_tower_no_sparse_layers: "1",
    wipe_tower_wall_type: "rib",
    prime_tower_brim_width: "5",
    wipe_tower_x: ["25"],
    wipe_tower_y: ["25"],
    wipe_tower_filament: "1",
  });
  const gcode = await slice3mf("u1_cantilever_short", buildProject3mf(settings, u1Cantilever));
  const headerEnd = gcode.indexOf("; HEADER_BLOCK_END");
  const configStart = gcode.indexOf("; CONFIG_BLOCK_START");
  const markerPos = gcode.indexOf("; ORCAXR_SHORT_PRIME_TOWER_V1 ");
  assert.ok(markerPos > headerEnd && markerPos < configStart, "Provenance marker must sit outside HEADER_BLOCK and before CONFIG_BLOCK_START");
  const stats = analyzeShortTowerGcode(gcode, { xMin: 15, yMin: 15, xMax: 85, yMax: 85 });
  assert.ok(stats.layer0TowerExtrusions > 0, "Layer 0 prime tower base must be printed");
  assert.ok(stats.brimLayers.length >= 1 && stats.brimLayers[0].layer === 0, `Layer 0 must print full prime tower brim (saw: ${JSON.stringify(stats.brimLayers)})`);
  for (let i = 1; i < stats.brimLayers.length; i++) {
    assert.ok(
      stats.brimLayers[i].moves < stats.brimLayers[i - 1].moves,
      `Compacted chamfer brim on layer ${stats.brimLayers[i].layer} must strictly taper below Layer 0 (no second full mid-air brim): ${JSON.stringify(stats.brimLayers)}`,
    );
  }
  assert.ok(stats.maxNonTowerZ >= 39.5, `Expected ~40 mm tall model (got ${stats.maxNonTowerZ})`);
  assert.ok(stats.maxTowerZ < 10.0, `Compacted tower height must stay much shorter than 40 mm model (got ${stats.maxTowerZ})`);
  assert.ok(stats.toolchangeCount >= 1, "Expected at least one mid-print toolchange");
  assert.deepEqual(stats.lowZMacros, [], `Mid-print toolchanges / PRINT_END must run at >= max_model_z + 2.0 mm: ${JSON.stringify(stats.lowZMacros.slice(0, 3))}`);
  assert.deepEqual(stats.diagonalPlunges, [], `Zero diagonal plunges allowed: ${JSON.stringify(stats.diagonalPlunges.slice(0, 3))}`);
  assert.deepEqual(stats.lowZOutsideTowerTravels, [], `Zero low-Z XY travels outside tower: ${JSON.stringify(stats.lowZOutsideTowerTravels.slice(0, 3))}`);
  console.log(`  ✓ Fixture A passed: U1 40 mm cantilever (tower Z=${stats.maxTowerZ.toFixed(2)} mm vs model Z=${stats.maxNonTowerZ.toFixed(2)} mm, ${stats.toolchangeCount} toolchanges)`);
}

// ---- Fixture B: Soluble PVA pre-toolchange merge (filament_soluble: ["0","1"])
{
  const pvaLike = { ...u1Petg, filament_soluble: ["1"], filament_is_support: ["1"] };
  const settings = buildSettings(u1Machine, u1Process, [u1Pla, pvaLike], 4, {
    single_extruder_multi_material: "0",
    ooze_prevention: "1",
    filament_soluble: ["0", "1", "0", "0"],
    enable_support: "1",
    support_type: "normal(auto)",
    support_filament: "0",
    support_interface_filament: "2",
    independent_support_layer_height: "0",
    enable_prime_tower: "1",
    wipe_tower_no_sparse_layers: "1",
    prime_tower_brim_chamfer: "0",
    wipe_tower_x: ["25"],
    wipe_tower_y: ["25"],
    wipe_tower_filament: "1",
  });
  const gcode = await slice3mf("u1_soluble_pva_short", buildProject3mf(settings, u1Cantilever));
  const stats = analyzeShortTowerGcode(gcode, { xMin: 15, yMin: 15, xMax: 85, yMax: 85 });
  assert.ok(stats.layer0TowerExtrusions > 0, "Soluble PVA fixture must print Layer 0 tower");
  assert.deepEqual(
    stats.brimLayers.map((b) => b.layer),
    [0],
    `With prime_tower_brim_chamfer=0, brim must print ONLY on Layer 0 (no mid-air layer 1 brim): ${JSON.stringify(stats.brimLayers)}`,
  );
  assert.ok(stats.toolchangeCount >= 1, "Soluble PVA fixture must toolchange");
  assert.deepEqual(stats.lowZMacros, [], `Soluble PVA toolchanges must lift to >= max_model_z + 2.0 mm: ${JSON.stringify(stats.lowZMacros.slice(0, 3))}`);
  assert.deepEqual(stats.diagonalPlunges, [], `Soluble PVA must have zero diagonal plunges: ${JSON.stringify(stats.diagonalPlunges.slice(0, 3))}`);
  assert.deepEqual(stats.lowZOutsideTowerTravels, [], `Soluble PVA must have zero low-Z XY travels outside tower: ${JSON.stringify(stats.lowZOutsideTowerTravels.slice(0, 3))}`);
  console.log(`  ✓ Fixture B passed: U1 soluble PVA merge (tower Z=${stats.maxTowerZ.toFixed(2)} mm, ${stats.toolchangeCount} toolchanges)`);
}

// ---- Fixture C: Elegoo Centauri Carbon SEMM + arc fitting -------------------
{
  const eccCantilever = buildTallCantileverMesh(100, 35, 30);
  const settings = buildSettings(eccMachine, eccProcess, [eccPla, eccPetg], 2, {
    single_extruder_multi_material: "1",
    enable_arc_fitting: "1",
    enable_support: "1",
    support_type: "normal(auto)",
    support_filament: "0",
    support_interface_filament: "2",
    independent_support_layer_height: "0",
    enable_prime_tower: "1",
    wipe_tower_no_sparse_layers: "1",
    prime_tower_brim_chamfer: "0",
    wipe_tower_x: ["25"],
    wipe_tower_y: ["185"],
    wipe_tower_filament: "1",
  });
  const gcode = await slice3mf("ecc_semm_short", buildProject3mf(settings, eccCantilever));
  const stats = analyzeShortTowerGcode(gcode, { xMin: 15, yMin: 175, xMax: 95, yMax: 245 });
  assert.ok(stats.layer0TowerExtrusions > 0, "Elegoo CC SEMM fixture must print Layer 0 tower");
  assert.ok(stats.toolchangeCount >= 1, "Elegoo CC SEMM fixture must toolchange");
  assert.deepEqual(stats.lowZMacros, [], `Elegoo CC M6211/T<n> must run at >= max_model_z + 2.0 mm: ${JSON.stringify(stats.lowZMacros.slice(0, 3))}`);
  assert.deepEqual(stats.diagonalPlunges, [], `Elegoo CC must have zero diagonal plunges: ${JSON.stringify(stats.diagonalPlunges.slice(0, 3))}`);
  assert.deepEqual(stats.lowZOutsideTowerTravels, [], `Elegoo CC return travel from rear chute must stay at safe Z: ${JSON.stringify(stats.lowZOutsideTowerTravels.slice(0, 3))}`);
  console.log(`  ✓ Fixture C passed: Elegoo CC SEMM + arc fitting (tower Z=${stats.maxTowerZ.toFixed(2)} mm, ${stats.toolchangeCount} toolchanges)`);
}

// ---- Fixture D: Off-path (wipe_tower_no_sparse_layers = 0) ------------------
{
  const settings = buildSettings(u1Machine, u1Process, [u1Pla, u1Petg], 4, {
    single_extruder_multi_material: "0",
    ooze_prevention: "1",
    enable_support: "1",
    support_type: "normal(auto)",
    support_filament: "0",
    support_interface_filament: "2",
    independent_support_layer_height: "0",
    enable_prime_tower: "1",
    wipe_tower_no_sparse_layers: "0",
    wipe_tower_x: ["25"],
    wipe_tower_y: ["25"],
    wipe_tower_filament: "1",
  });
  const gcode = await slice3mf("u1_off_path", buildProject3mf(settings, u1Cantilever));
  assert.ok(!gcode.includes("ORCAXR_SHORT_PRIME_TOWER_V1"), "Off-path (no_sparse_layers = 0) must not emit short-tower marker");
  const stats = analyzeShortTowerGcode(gcode, { xMin: 15, yMin: 15, xMax: 85, yMax: 85 });
  assert.ok(stats.maxTowerZ >= 30.0, `Off-path full-height tower must print sparse layers up to top switch (got ${stats.maxTowerZ})`);
  console.log(`  ✓ Fixture D passed: off-path no_sparse_layers = 0 preserves full-height tower (Z=${stats.maxTowerZ.toFixed(2)} mm)`);
}

console.log("PASS: all 4 Short Prime Tower pinned slic3r.wasm E2E fixtures verified.");
process.exit(0);
