// Commit a verified Rust WASM/glue pair so normal web builds need no Rust SDK.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  readFileSync,
  readdirSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const read = (path) => readFileSync(resolve(root, path));
const json = (path) => JSON.parse(read(path));
const walk = (directory) =>
  readdirSync(resolve(root, directory), { withFileTypes: true }).flatMap(
    (entry) =>
      entry.isDirectory()
        ? walk(`${directory}/${entry.name}`)
        : [`${directory}/${entry.name}`],
  );
const CORE_BUILD_SCRIPTS = [
  "tools/cross-platform/artifacts.py",
  "tools/cross-platform/build-android.py",
  "tools/cross-platform/build-wasm.py",
  "tools/cross-platform/verify-artifacts.py",
];
const CAD_ONLY_CONTRACTS = new Set([
  "contracts/mcp-modeling.schema.json",
  "contracts/parametric-recipe.schema.json",
]);
function inputs(kind) {
  let paths;
  if (kind === "cad") {
    paths = [
      "core/Cargo.toml",
      "core/Cargo.lock",
      "core/rust-toolchain.toml",
      ...["orcaxr-cad", "orcaxr-contracts", "orcaxr-wasm"].flatMap((crate) =>
        walk(`core/crates/${crate}`).filter((p) => /\.(rs|toml)$/.test(p)),
      ),
      "contracts/parametric-recipe.schema.json",
      ...CORE_BUILD_SCRIPTS,
    ];
  } else {
    paths = [
      "core/Cargo.toml",
      "core/Cargo.lock",
      "core/rust-toolchain.toml",
      ...walk("core/crates").filter(
        (p) => /\.(rs|toml)$/.test(p) && !p.startsWith("core/crates/orcaxr-cad/"),
      ),
      ...walk("contracts").filter(
        (p) =>
          p.endsWith(".json") &&
          p !== "contracts/android-strings.json" &&
          !CAD_ONLY_CONTRACTS.has(p),
      ),
      ...CORE_BUILD_SCRIPTS,
    ];
  }
  return Object.fromEntries(
    [...new Set(paths)].sort().map((p) => [p, hash(read(p))]),
  );
}
const writing = process.argv.includes("--write");
// Four packages: the computation core (G-code preview, the default
// features), the project core, the printer core, and the lazy-loaded CAD core,
// each selecting only its own feature.
const kind = process.argv.includes("--project")
  ? "project"
  : process.argv.includes("--printer")
    ? "printer"
    : process.argv.includes("--cad")
      ? "cad"
      : "computation";
const set = {
  computation: {
    browserRoot: "core/browser",
    distRoot: "core/dist/wasm",
    manifestKind: "browser-wasm",
    features: ["gcode"],
    publicPrefix: "core",
    constant: "CORE_BROWSER_ASSET",
  },
  project: {
    browserRoot: "core/browser/project",
    distRoot: "core/dist/project-wasm",
    manifestKind: "browser-project-wasm",
    features: ["project"],
    publicPrefix: "core-project",
    constant: "CORE_PROJECT_ASSET",
  },
  printer: {
    browserRoot: "core/browser/printer",
    distRoot: "core/dist/printer-wasm",
    manifestKind: "browser-printer-wasm",
    features: ["printer"],
    publicPrefix: "core-printer",
    constant: "CORE_PRINTER_ASSET",
  },
  cad: {
    browserRoot: "core/browser/cad",
    distRoot: "core/dist/cad-wasm",
    manifestKind: "browser-cad-wasm",
    features: ["cad"],
    publicPrefix: "core-cad",
    constant: "CORE_CAD_ASSET",
  },
}[kind];
const { browserRoot, distRoot, publicPrefix } = set;
const manifest = json(
  writing
    ? `${distRoot}/core-wasm-manifest.json`
    : `${browserRoot}/core-wasm-manifest.json`,
);
assert.equal(manifest.schemaVersion, 1);
assert.equal(manifest.kind, set.manifestKind);
assert.deepEqual(manifest.features, set.features);
assert.equal(manifest.defaultFeatures, kind === "computation");
assert.deepEqual(
  manifest.inputs,
  inputs(kind),
  "Shared core source drift; rebuild then package --write",
);
const names = [
  "orcaxr_core.js",
  "orcaxr_core.d.ts",
  "orcaxr_core_bg.wasm",
  "orcaxr_core_bg.wasm.d.ts",
];
assert.deepEqual(Object.keys(manifest.outputs).sort(), names.toSorted());
const manifestText = JSON.stringify(manifest, null, 2) + "\n";
const setId = hash(manifestText);
const publicRoot = `web/public/${publicPrefix}/${setId}`;
const sourceRoot = writing ? distRoot : browserRoot;
const bytes = Object.fromEntries(
  names.map((name) => {
    const path =
      !writing && name.endsWith(".wasm")
        ? `${publicRoot}/${name}`
        : `${sourceRoot}/${name}`;
    const data = read(path);
    assert.equal(
      hash(data),
      manifest.outputs[name],
      `Mismatched core artifact: ${name}`,
    );
    return [name, data];
  }),
);
// 2026-10-09: raised from 8 MiB. The project core now carries the printer
// policy too, including WHATWG URL parsing (`url`, with ICU4X IDNA, so an
// internationalized printer hostname normalizes as the browser's does). The
// set measured 8,029,290 bytes before the printer workflow port and 8,544,870
// with the transport policy; the unicode-rs IDNA backend measured larger
// (8,672,103) and an ASCII-only one still exceeded the old bound (8,412,458).
// The printer core measured 1,619,901 bytes when it was split out
// (2026-10-09); its bound keeps the project core's growth out of it.
// 2026-10-11: the project core's bound raised from 10 MiB. It measured
// 10,407,445 bytes with painting, mixed filaments and the model tools, and
// 10,688,693 once the settings panels and height-range editor, the command
// palette's search and the slice outputs (thumbnails, slice plans, the
// repeatable download) moved into it — growth spread over the shared
// modules the browser now runs (settings 367 KB, slicing 247 KB of code),
// not one dependency. Full LTO saved under 1 KB; a size-optimized build
// would slow the archive, mesh and paint paths, so the bound moves instead.
// 2026-12-26: raised from 12 MiB to 14 MiB after Easy-Release Support
// Interface and Clearance-Checked Short Prime Tower (1.0 mm heightfield,
// 9-hook table, auto-placement, and wire contracts) brought the set to
// 12,654,483 bytes while keeping -O3 performance on mesh/heightfield paths.
assert.ok(
  bytes["orcaxr_core_bg.wasm"].length <
    (kind === "printer" ? 3 : kind === "cad" ? 4 : kind === "project" ? 14 : 10) *
      1024 *
      1024,
  `Core executable exceeds its package bound (${bytes["orcaxr_core_bg.wasm"].length} bytes)`,
);
const asset = {
  setId,
  manifest: {
    path: `${publicPrefix}/${setId}/core-wasm-manifest.json`,
    sha256: setId,
    bytes: Buffer.byteLength(manifestText),
  },
  wasm: {
    path: `${publicPrefix}/${setId}/orcaxr_core_bg.wasm`,
    sha256: manifest.outputs["orcaxr_core_bg.wasm"],
    bytes: bytes["orcaxr_core_bg.wasm"].length,
  },
};
const products = {
  [`${browserRoot}/package.json`]: '{"private":true,"type":"module"}\n',
  [`${browserRoot}/core-wasm-manifest.json`]: manifestText,
  [`${browserRoot}/asset.ts`]:
    `// Generated by tools/cross-platform/package-browser-core.mjs. Do not edit.\nexport const ${set.constant} = ` +
    JSON.stringify(asset, null, 2) +
    " as const;\n",
  [`${publicRoot}/core-wasm-manifest.json`]: manifestText,
  [`${publicRoot}/orcaxr_core_bg.wasm`]: bytes["orcaxr_core_bg.wasm"],
  ...Object.fromEntries(
    names
      .filter((name) => !name.endsWith(".wasm"))
      .map((name) => [`${browserRoot}/${name}`, bytes[name]]),
  ),
};
for (const [path, expected] of Object.entries(products)) {
  const file = resolve(root, path);
  assert.ok(relative(root, file) === path);
  if (writing) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, expected);
  } else
    assert.deepEqual(
      read(path),
      Buffer.from(expected),
      `Packaged core drift: ${path}`,
    );
}
const publicParent = resolve(root, `web/public/${publicPrefix}`);
const staleSets = readdirSync(publicParent, { withFileTypes: true })
  .filter(
    (entry) =>
      entry.isDirectory() &&
      /^[0-9a-f]{64}$/.test(entry.name) &&
      entry.name !== setId,
  )
  .map((entry) => entry.name)
  .sort();
if (writing) {
  for (const stale of staleSets) {
    rmSync(resolve(publicParent, stale), { recursive: true, force: true });
  }
  if (staleSets.length > 0) {
    console.log(
      `Pruned ${staleSets.length} stale ${kind} browser core set(s) under web/public/${publicPrefix}`,
    );
  }
} else {
  assert.deepEqual(
    staleSets,
    [],
    `Stale ${kind} browser core set(s) under web/public/${publicPrefix}: ${staleSets.join(", ")}; run package-browser-core.mjs --write`,
  );
}
console.log(
  `Verified ${kind} browser core set ${setId.slice(0, 12)} (${asset.wasm.bytes} WASM bytes)`,
);
