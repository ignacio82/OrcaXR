"""Common source and tool identities for shared-core artifacts (not slicer artifacts)."""
from pathlib import Path
import hashlib
import json
import subprocess

ROOT = Path(__file__).resolve().parents[2]


def sha256(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


CORE_BUILD_SCRIPTS = (
    "tools/cross-platform/artifacts.py",
    "tools/cross-platform/build-android.py",
    "tools/cross-platform/build-wasm.py",
    "tools/cross-platform/verify-artifacts.py",
)

CAD_ONLY_CONTRACTS = (
    "contracts/mcp-modeling.schema.json",
    "contracts/parametric-recipe.schema.json",
)


def inputs(kind=None):
    """Per-kind source closure so CAD edits do not churn project/printer/gcode sets."""
    files = [
        *[ROOT / "core" / name for name in ("Cargo.toml", "Cargo.lock", "rust-toolchain.toml")],
        *[ROOT / script for script in CORE_BUILD_SCRIPTS],
    ]
    if kind == "browser-cad-wasm":
        for crate in ("orcaxr-cad", "orcaxr-contracts", "orcaxr-wasm"):
            for pattern in ("*.rs", "*.toml"):
                files.extend((ROOT / "core/crates" / crate).rglob(pattern))
        for contract in ("contracts/parametric-recipe.schema.json",):
            target = ROOT / contract
            if target.exists():
                files.append(target)
    else:
        exclude_cad_crate = kind in ("browser-wasm", "browser-project-wasm", "browser-printer-wasm")
        for directory, patterns in [
            ("core/crates", ("*.rs", "*.toml")),
            ("contracts", ("*.json",)),
        ]:
            for pattern in patterns:
                for path in (ROOT / directory).rglob(pattern):
                    rel = path.relative_to(ROOT).as_posix()
                    if rel == "contracts/android-strings.json":
                        continue
                    if exclude_cad_crate and (
                        rel.startswith("core/crates/orcaxr-cad/") or rel in CAD_ONLY_CONTRACTS
                    ):
                        continue
                    files.append(path)
    return {str(path.relative_to(ROOT)): sha256(path) for path in sorted(set(files))}


def tool_version(*command):
    return subprocess.check_output(command, cwd=ROOT / "core", text=True).strip()


def manifest(kind):
    return {
        "schemaVersion": 1,
        "kind": kind,
        "rustc": tool_version("rustc", "--version"),
        "cargo": tool_version("cargo", "--version"),
        "inputs": inputs(kind),
        "outputs": {},
    }


def write_manifest(path, value):
    path.write_text(json.dumps(value, indent=2, sort_keys=True) + "\n")
