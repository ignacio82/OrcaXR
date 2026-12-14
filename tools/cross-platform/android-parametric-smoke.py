#!/usr/bin/env python3
"""
End-to-end Android emulator/device smoke test for the 5-tool MCP parametric CAD suite.

Usage:
  python3 tools/cross-platform/android-parametric-smoke.py \
      --token <BEARER_TOKEN> [--port 8765] [--fixture testdata/cross-platform/parametric/sensor-bracket.json]

Exercises over HTTP JSON-RPC + raw binary upload against the running Android OrcaXR app
(forwarded via `adb forward tcp:8765 tcp:8765`):
  1. `model_draft` on the golden sensor-bracket recipe
  2. `model_inspect` (including Z-section SVG <= 64 KiB)
  3. `model_commit` onto the active build plate
  4. `model_update_params` (delta parameter adjustment)
  5. `POST /mcp/upload` + `model_import` (minimal binary STL)
"""

from __future__ import annotations

import argparse
import json
import struct
import sys
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_FIXTURE = ROOT / "testdata" / "cross-platform" / "parametric" / "sensor-bracket.json"


def mcp_call(base_url: str, token: str, tool_name: str, arguments: dict) -> dict:
    payload = json.dumps(
        {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {"name": tool_name, "arguments": arguments},
        }
    ).encode("utf-8")
    req = urllib.request.Request(
        f"{base_url}/mcp/message",
        data=payload,
        method="POST",
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "Host": "127.0.0.1",
        },
    )
    with urllib.request.urlopen(req, timeout=20) as resp:
        body = json.loads(resp.read().decode("utf-8"))
    result = body.get("result") or {}
    if result.get("isError"):
        raise RuntimeError(f"Tool {tool_name} failed: {result}")
    content = result.get("content") or []
    return json.loads(content[0]["text"])


def make_unit_cube_stl() -> bytes:
    header = b"OrcaXR smoke test cube".ljust(80, b"\x00")
    # Single tetrahedron (4 watertight triangles, 10 mm)
    verts = [(0.0, 0.0, 0.0), (10.0, 0.0, 0.0), (0.0, 10.0, 0.0), (0.0, 0.0, 10.0)]
    tris = [(0, 2, 1), (0, 1, 3), (1, 2, 3), (2, 0, 3)]
    out = bytearray(header)
    out.extend(struct.pack("<I", len(tris)))
    for a, b, c in tris:
        out.extend(struct.pack("<3f", 0.0, 0.0, 0.0))
        for idx in (a, b, c):
            out.extend(struct.pack("<3f", *verts[idx]))
        out.extend(struct.pack("<H", 0))
    return bytes(out)


def upload_binary(base_url: str, token: str, filename: str, data: bytes) -> str:
    req = urllib.request.Request(
        f"{base_url}/mcp/upload",
        data=data,
        method="POST",
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/octet-stream",
            "X-Filename": filename,
        },
    )
    with urllib.request.urlopen(req, timeout=20) as resp:
        parsed = json.loads(resp.read().decode("utf-8"))
    return parsed["upload_handle"]


def main() -> int:
    parser = argparse.ArgumentParser(description="Android MCP parametric CAD smoke test")
    parser.add_argument("--token", required=True, help="MCP Bearer token from McpSettingsDialog")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--fixture", type=Path, default=DEFAULT_FIXTURE)
    args = parser.parse_args()

    base_url = f"http://{args.host}:{args.port}"
    recipe = json.loads(args.fixture.read_text(encoding="utf-8"))

    print("1/5 Calling model_draft...")
    draft = mcp_call(base_url, args.token, "model_draft", {"recipe": recipe})
    draft_id = draft["draft_id"]
    print(f"    draft_id={draft_id} elapsed_ms={draft.get('elapsed_ms')}")

    print("2/5 Calling model_inspect with Z-section SVG...")
    inspected = mcp_call(base_url, args.token, "model_inspect", {"draft_id": draft_id, "section_z_mm": 2.0})
    svg = inspected.get("section_svg", "")
    assert svg.startswith("<svg") and len(svg.encode("utf-8")) <= 64 * 1024, "Invalid or oversized SVG"

    print("3/5 Calling model_commit...")
    committed = mcp_call(base_url, args.token, "model_commit", {"draft_id": draft_id})
    object_id = committed["object_id"]
    print(f"    committed object_id={object_id} revision={committed.get('revision')}")

    print("4/5 Calling model_update_params...")
    updated = mcp_call(
        base_url,
        args.token,
        "model_update_params",
        {"object_id": object_id, "deltas": {"h": 2.0}},
    )
    print(f"    updated params={updated.get('params')}")

    print("5/5 Uploading binary STL to POST /mcp/upload and calling model_import...")
    handle = upload_binary(base_url, args.token, "smoke_tetra.stl", make_unit_cube_stl())
    imported = mcp_call(base_url, args.token, "model_import", {"upload_handle": handle})
    print(f"    imported object_ids={imported.get('object_ids')} classification={imported.get('classification')}")

    print("ALL ANDROID PARAMETRIC SMOKE CHECKS PASSED")
    return 0


if __name__ == "__main__":
    sys.exit(main())
