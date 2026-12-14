#!/usr/bin/env python3
"""
Enforces the permissive SPDX license allowlist across `orcaxr-cad` and all of
its transitive runtime Cargo dependencies (zero GPL/AGPL/LGPL/MPL contamination).
"""
import json
import subprocess
import sys
from pathlib import Path

ALLOWED_SPDX = {
    "MIT",
    "Apache-2.0",
    "BSD-2-Clause",
    "BSD-3-Clause",
    "ISC",
    "Zlib",
    "Unicode-3.0",
    "0BSD",
    "BSL-1.0",
}

REPO_ROOT = Path(__file__).resolve().parents[2]
MANIFEST = REPO_ROOT / "core" / "Cargo.toml"


def expr_is_permissive(expr: str) -> bool:
    """Evaluate a simple SPDX expression (OR / AND / parentheses / WITH exceptions)."""
    if not expr or not expr.strip():
        return False
    # Normalize "Apache-2.0 WITH LLVM-exception" -> "Apache-2.0"
    cleaned = expr.replace("(", " ( ").replace(")", " ) ")
    # Split OR clauses at top level: any fully-allowed OR branch suffices
    or_branches = []
    depth = 0
    buf = []
    tokens = cleaned.split()
    i = 0
    while i < len(tokens):
        tok = tokens[i]
        if tok == "(":
            depth += 1
            buf.append(tok)
        elif tok == ")":
            depth -= 1
            buf.append(tok)
        elif tok == "OR" and depth == 0:
            or_branches.append(" ".join(buf))
            buf = []
        else:
            buf.append(tok)
        i += 1
    if buf:
        or_branches.append(" ".join(buf))

    if len(or_branches) > 1:
        return any(expr_is_permissive(branch) for branch in or_branches)

    branch = or_branches[0].strip()
    if branch.startswith("(") and branch.endswith(")"):
        return expr_is_permissive(branch[1:-1])

    # Split AND clauses at top level: every AND branch must be allowed
    and_parts = []
    depth = 0
    buf = []
    for tok in branch.split():
        if tok == "(":
            depth += 1
            buf.append(tok)
        elif tok == ")":
            depth -= 1
            buf.append(tok)
        elif tok == "AND" and depth == 0:
            and_parts.append(" ".join(buf))
            buf = []
        else:
            buf.append(tok)
    if buf:
        and_parts.append(" ".join(buf))

    if len(and_parts) > 1:
        return all(expr_is_permissive(part) for part in and_parts)

    atom = and_parts[0].strip()
    if " WITH " in atom:
        atom = atom.split(" WITH ", 1)[0].strip()
    if "/" in atom:
        # Legacy Cargo slash syntax (e.g. "MIT/Apache-2.0") means OR
        return any(expr_is_permissive(p.strip()) for p in atom.split("/"))
    return atom in ALLOWED_SPDX


def main() -> int:
    proc = subprocess.run(
        ["cargo", "metadata", "--manifest-path", str(MANIFEST), "--format-version", "1"],
        check=True,
        capture_output=True,
        text=True,
    )
    meta = json.loads(proc.stdout)
    packages = {pkg["id"]: pkg for pkg in meta["packages"]}
    resolve = meta["resolve"]
    nodes = {node["id"]: node for node in resolve["nodes"]}

    cad_ids = [pkg["id"] for pkg in meta["packages"] if pkg["name"] == "orcaxr-cad"]
    if not cad_ids:
        print("ERROR: orcaxr-cad not found in core workspace metadata", file=sys.stderr)
        return 1

    # Traverse ONLY normal (non-dev) dependencies of orcaxr-cad
    visited = set()
    stack = list(cad_ids)
    while stack:
        pid = stack.pop()
        if pid in visited:
            continue
        visited.add(pid)
        node = nodes.get(pid)
        if not node:
            continue
        for dep in node.get("deps", []):
            dep_kinds = dep.get("dep_kinds", [])
            is_runtime_or_build = (not dep_kinds) or any(
                dk.get("kind") in (None, "build") for dk in dep_kinds
            )
            if is_runtime_or_build:
                stack.append(dep["pkg"])

    failures = []
    checked = []
    for pid in sorted(visited):
        pkg = packages[pid]
        name = pkg["name"]
        version = pkg["version"]
        if name == "orcaxr-cad":
            continue
        # Ensure orcaxr-cad never depends on orcaxr-project/archive/contracts
        if name in ("orcaxr-project", "orcaxr-archive", "orcaxr-contracts", "orcaxr-gcode", "orcaxr-printer"):
            failures.append(f"{name} {version}: forbidden workspace dependency from orcaxr-cad")
            continue
        lic = pkg.get("license") or ""
        checked.append((name, version, lic))
        if not expr_is_permissive(lic):
            failures.append(f"{name} {version}: disallowed license `{lic}`")

    if failures:
        print("orcaxr-cad license/boundary check FAILED:", file=sys.stderr)
        for f in failures:
            print(f"  - {f}", file=sys.stderr)
        return 1

    print(f"orcaxr-cad license check PASSED ({len(checked)} transitive dependencies verified):")
    for name, version, lic in checked:
        print(f"  ✓ {name} {version} ({lic})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
