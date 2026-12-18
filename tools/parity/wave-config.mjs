// Reconstruct the build's config authority without reading or modifying an
// engine worktree. Clean clones use PinnedSource's existing object-cache fetch.
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PinnedSource, REPOSITORY_ROOT } from "./source.mjs";

export function readWaveConfig() {
  const sourcePath = "src/libslic3r/PrintConfig.cpp";
  const source = new PinnedSource().read(sourcePath);
  const temporary = mkdtempSync(join(tmpdir(), "orcaxr-wave-config-"));
  try {
    const target = join(temporary, sourcePath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, source);
    execFileSync(
      "git",
      ["apply", `--include=${sourcePath}`, "--whitespace=error-all"],
      {
        cwd: temporary,
        input: readFileSync(
          join(REPOSITORY_ROOT, "wasm/patches/snapmaker-fork-wasm-port.diff"),
        ),
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
    return readFileSync(target, "utf8");
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

export function verifyWaveContract() {
  const source = readWaveConfig();
  const contract = JSON.parse(
    readFileSync(join(REPOSITORY_ROOT, "contracts/wave-overhangs.json"), "utf8"),
  );
  if (!Array.isArray(contract.options) || contract.options.length !== 38) {
    throw new Error(`Expected 38 options in contracts/wave-overhangs.json, got ${contract.options?.length}`);
  }
  for (const entry of contract.options) {
    const start = source.indexOf(`def = this->add("${entry.key}"`);
    if (start < 0) throw new Error(`${entry.key} missing from patched PrintConfig.cpp`);
    const end = source.indexOf("def = this->add(", start + 10);
    const body = source.slice(start, end < 0 ? undefined : end);
    const min = body.match(/def->min\s*=\s*([-\d.]+)/)?.[1];
    const max = body.match(/def->max\s*=\s*([-\d.]+)/)?.[1];
    const actualMin = min === undefined ? undefined : Number(min);
    const actualMax = max === undefined ? undefined : Number(max);
    if (actualMin !== entry.min) {
      throw new Error(`${entry.key} min mismatch: PrintConfig.cpp=${actualMin}, contract=${entry.min}`);
    }
    if (actualMax !== entry.max) {
      throw new Error(`${entry.key} max mismatch: PrintConfig.cpp=${actualMax}, contract=${entry.max}`);
    }
    const isDevelop = /def->mode\s*=\s*comDevelop/.test(body);
    if (isDevelop !== (entry.develop === true)) {
      throw new Error(`${entry.key} comDevelop mismatch: PrintConfig.cpp=${isDevelop}, contract=${entry.develop === true}`);
    }
  }
  return contract.options.length;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  if (process.argv.includes("--verify")) {
    const count = verifyWaveContract();
    console.log(`Verified ${count} wave-overhang options in contracts/wave-overhangs.json against patched PrintConfig.cpp`);
  } else {
    process.stdout.write(readWaveConfig());
  }
}
