<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/images/logo-light.png" />
    <img alt="OrcaXR" src="docs/images/logo-light.png" width="420" />
  </picture>
</p>

# OrcaXR

**OrcaXR** is an XR-first 3D printing slicer built around **OrcaSlicer's `libslic3r` engine** (Snapmaker Orca v2.3.5) and a **shared Rust core**, running natively on **Android** (phones, tablets, foldables, and **Android XR** such as Samsung Galaxy XR) and in the **browser / WebXR**.

- **[Launch OrcaXR Web App](https://orcaxr.martinez.fyi/slicer/)** — run directly in your browser or WebXR headset with zero installation.
- **[Download Latest Android APK](https://github.com/ignacio82/OrcaXR/releases/latest)** — native Android 12+ (API 31+) app with on-device native `libslic3r` slicing (ARM64 & x86_64).

## ⚠️ DISCLAIMER: USE AT YOUR OWN RISK

**OrcaXR is experimental software in an Alpha state.** 3D printing involves high temperatures, moving parts, and potential fire hazards. Slicing errors or unexpected G-code generation may occur. Always verify generated G-code before printing, and never leave your printer unattended.

## Highlights

- **Web, WebXR & Native Android from One Shared Rust Core**: Project graph, `.3mf` / `.stl` / `.obj` / `.amf` import & export, slice preflight, settings resolution, G-code parsing/preview, and Moonraker protocol logic live in shared Rust crates compiled to both **Browser WASM** and **Android JNI**.
- **On-Device Slicing Everywhere**:
  - **Browser**: Offline-capable PWA powered by WebAssembly `libslic3r`, plus an optional self-hosted Docker server for native CLI slicing on massive models beyond WASM's 4 GB limit.
  - **Native Android**: Jetpack Compose + Filament 3D viewport + Jetpack XR Compose/SceneCore with bundled native **ARM64 & x86_64 `libslic3r`** — slice right on your phone, foldable, tablet, or Galaxy XR headset.
- **Built for Klipper + Moonraker Printers**: First-class profiles and workflows for the **Snapmaker U1** (4-head toolchanger, including FullSpectrum mixed filaments) and **Elegoo Centauri Carbon** (single-extruder).
- **Live Printer Monitoring Without Leaving Your Workspace**:
  - **Floating Workspace Printer Drawer** on both Web and Android: live webcam, job progress, nozzle/bed temperatures, **wall-clock estimated finish time**, and pause/resume/cancel controls right over the 3D scene.
  - **Android 16 Live Updates & Cover/Home Widgets**: Track active prints from the lock screen, notification shade, or cover screen.
- **Smart Slicing & Cost Tools**:
  - **Single-Extruder Sparse-Slot Auto-Remap**: Slice a plate from a multi-color `.3mf` that uses only one non-zero filament slot on a single-extruder printer (like the Elegoo Centauri Carbon) — OrcaXR remaps it to `T0` while preserving all temperatures, color, material, flow, and volumetric speed without altering your multi-plate project.
  - **Device-Local Print Energy Cost Estimator**: Configure your local electricity rate and printer wattage profile to see estimated kWh and energy cost alongside filament usage in the G-code preview.
  - **Full Canonical Multi-Plate Editing**: Multi-plate layout, transforms, adaptive facet painting (color, support, seam, fuzzy skin, brim ears), height ranges, text/SVG emboss, wipe tower, and lossless `.3mf` round-trips.
  - **MCP Parametric 3D Modeling & External CAD Import**: Connect AI agents (Claude, Codex, Antigravity) via **WebMCP** or the **embedded Android MCP server** to import external CAD (`STEP`, `3MF`, `STL`, `OBJ`, `AMF`, `ZIP`) or author and iterate on multi-body parametric models directly inside OrcaXR — powered by a deterministic pure-Rust **`orcaxr-cad`** engine (`manifold-rust`, lazy-loaded browser WASM & native Android JNI), inline `.3mf` parametric persistence, paint/mesh conflict protection with human confirmation modals, and on-device voice/AI parameter tuning.
  - **Powered by XRBlocks**: Spatial WebXR interactions and UI powered by [XRBlocks](https://xrblocks.github.io/).

## Getting Started

### Web & WebXR

Visit **[https://orcaxr.martinez.fyi/slicer/](https://orcaxr.martinez.fyi/slicer/)** in a modern desktop/mobile browser or WebXR headset.

### Native Android (Phones, Tablets, Foldables & Android XR)

1. Download the latest APK from **[GitHub Releases](https://github.com/ignacio82/OrcaXR/releases/latest)** (`minSdk 31` / Android 12+, supports `arm64-v8a` and `x86_64`).
2. Install the APK on your Android device or Android XR headset (enable "Install unknown apps" if prompted).
3. Open a `.3mf` or `.stl` model, choose your printer profile (Snapmaker U1 or Elegoo Centauri Carbon), slice locally on-device (or via an external OrcaXR server), preview the G-code, and send directly over LAN to Moonraker.

### Connecting to a Klipper / Moonraker Printer (Snapmaker U1, Elegoo Centauri Carbon)

- **Native Android**: Enter your printer's local Moonraker URL (for example `http://192.168.1.50` or `http://printer.local:7125`) in the **Device** tab.
- **Web App (Chrome 142+)**: Chrome can grant the hosted HTTPS app Local Network Access to a printer's HTTP Moonraker endpoint:
  1. In Moonraker's `[authorization]` section, add the OrcaXR page's exact origin to `cors_domains` and restart Moonraker. For the hosted app, that origin is `https://orcaxr.martinez.fyi`.
  2. In OrcaXR, enter the full local URL, such as `http://192.168.1.50` or `http://printer.local:7125`.
  3. Approve the browser's Local Network Access prompt.

HTTP leaves printer status, API keys, webcam frames, and uploaded G-code unencrypted, so only use it on a trusted LAN. Browsers without Local Network Access support—or users who deny permission—still need a trusted HTTPS endpoint or reverse proxy.

For the Snapmaker U1, the [extended firmware](https://github.com/paxx12-snapmaker-u1/SnapmakerU1-Extended-Firmware) can provide an HTTPS fallback through Tailscale. Join the browser or headset and printer to the same tailnet, enable Tailscale, then SSH into the printer as root and run:

```bash
tailscale serve --bg http://127.0.0.1:80
```

Enter the resulting address in OrcaXR, for example `https://lava.taild5c213.ts.net`.

The Device page can remember printer API keys and slicer tokens in browser local storage (optional, enabled by default, not encrypted by OrcaXR, readable on the same origin). Turning remembrance off or choosing **Forget Saved Credentials** erases saved copies. AI keys stay in tab memory only.

Printer maintenance scripts require an explicit SSH host and account:

```bash
python3 fix-moonraker.py --host printer.local --username root
```

They use keys or your SSH agent and require an already verified `known_hosts` entry. Verify the printer's host-key fingerprint through a trusted channel before adding it with your normal SSH client. `--known-hosts` selects another verified file; `--identity` selects a private key. If the printer requires a password, add `--password` to use OpenSSH's hidden terminal prompt. The scripts never embed, store, or log authentication credentials.

### MCP Parametric Modeling & External CAD Import

OrcaXR exposes a 5-tool Model Context Protocol (MCP) modeling suite across both the **Web App (WebMCP)** and the **Native Android App (embedded loopback/LAN MCP server)**:

- **`model_import`**: Import `STEP`, `3MF`, `STL`, `OBJ`, `AMF`, or `ZIP` models via raw binary `POST /mcp/upload` (Android), user-granted `content://` / staged browser handles, or bounded inline base64 payloads, with automatic unitless STL/OBJ scale checks and printability audits.
- **`model_draft` / `model_inspect`**: Evaluate Z-up mm schema-1 parametric JSON operation graphs (`contracts/parametric-recipe.schema.json`) in isolation using deterministic `manifold-rust` CSG, returning watertight mesh metrics, pairwise clearances, nozzle-aware printability checks, and `<= 64 KiB` 2D Z-section SVGs.
- **`model_commit` / `model_update_params`**: Commit multi-body parametric parts onto the active build plate as one undoable step, persisting recipes inline inside `.3mf` (`ProjectObject::extension_data`) without auto-evaluating on load. Re-baking preserves plate placement, transforms, settings, and `bodyTag`-matched filament assignments while protecting manual facet paint and mesh edits behind explicit conflict policies (`refuse`, `fork_new_object`, `detach_parametric`, or human confirmation via `request_override`).
- **On-Device Android AI**: Adjust named parameters on parametric models by voice or chat via Gemini Nano / LiteRT Gemma with automatic priority admission and conflict handoff.

### Self-Hosting / All-in-One Container (Docker)

OrcaXR can be self-hosted as an all-in-one container that packages the full Web UI, the native Snapmaker Orca CLI engine, the WASM engine, and optional Tailscale HTTPS support:

```bash
docker compose -f server/docker-compose.yml up -d
```

- **Web UI & Slicing**: Navigate to `http://localhost:3000`. The browser UI discovers and verifies the container’s native CLI slicer automatically. Both the Web app and Native Android app can also offload large models to this external slicer.
- **Same-Origin Trust**: Slicing from the served UI is authorized automatically without requiring bearer tokens. Non-browser API clients use a token supplied through `ORCAXR_SERVER_TOKEN_FILE` or `ORCAXR_SERVER_TOKEN`. Loopback-only same-origin deployments can also generate a persistent token in `~/.orcaxr/server-token`.

Generated server tokens are stored with owner-only permissions. Startup logs name the protected file only; they never print its value. Keep token files out of shared diagnostics and use `ORCAXR_SERVER_TOKEN_FILE` for managed deployments.

To add HTTPS through the optional Tailscale sidecar, supply `TS_AUTHKEY` through your process environment or secret manager, then enable its Compose profile:

```bash
docker compose -f server/docker-compose.yml --profile tailscale up -d --build
```

Enable HTTPS certificates in your tailnet and open the node's Serve URL from another authenticated tailnet device. The sidecar uses userspace networking, shares OrcaXR's network namespace, and forwards to `127.0.0.1:3000`. Its whole `server/tailscale/` configuration directory is mounted so Serve detects updates, as required by the [Tailscale Docker configuration](https://tailscale.com/docs/features/containers/docker/docker-params). No host networking, TUN device, or added network capability is needed.

**The Tailscale profile adds access; it does not remove LAN access.** Base Compose still publishes `0.0.0.0:3000`, with its explicit LAN-exposure acknowledgment. For a tailnet-only deployment, bind the published port to `127.0.0.1:3000:3000` and keep the container's listener reachable by its loopback proxy. LAN mode requires a trusted local network; HTTPS is required for WebXR and service workers.

`ORCAXR_TRUSTED_PROXY=loopback` accepts forwarded protocol and Tailscale identity only from the actual loopback socket peer, never from `X-Forwarded-For` or a client-supplied IP.

### Engine Artifact Publication & Verification

Every required or present deployment copy must contain both engine files and its adjacent `artifact-provenance.json`. Verification checks schema, pinned source, build-input identity, expected filenames, and actual SHA-256 hashes.

```bash
npm --prefix wasm run verify:artifacts
npm --prefix wasm run publish:server
```

Run `npm --prefix server run test:deployment` after building the web app to test cold HTTP LAN and local HTTPS proxy loads, complete precaching, simulated slicing, and API limits through Express. After building the image, run `npm --prefix server run test:deployment:container` for the same checks against its packaged UI and server.

### Slicer Job Recovery and Cancellation

`POST /slice?async=1` returns a job ID. `GET /jobs/:id` reports status and, after completion, `completedAt` and `expiresAt` timestamps. Completed G-code can be downloaded repeatedly from `GET /jobs/:id/gcode` for ten minutes by default (`ORCAXR_JOB_TTL_MS`). `DELETE /jobs/:id` cancels active work or releases a terminal result; cancellation terminates the owned process group before releasing the worker slot (keep Compose's `init: true` or `docker run --init` on Linux).

### Release Order and Browser Rollback

The [audit evidence](docs/audit-remediation-status.md) records the tested image and outstanding release gates. Deploy additive server API changes before publishing browser updates, and retain IndexedDB during browser rollbacks (see [project recovery](docs/project-recovery.md)).

## Project Status

- **Web & WebXR App**: Active Development (Alpha) — hosted at [orcaxr.martinez.fyi/slicer/](https://orcaxr.martinez.fyi/slicer/).
- **Native Android & Android XR App**: Active Development (Alpha) — installable APKs published on [GitHub Releases](https://github.com/ignacio82/OrcaXR/releases/latest) (on-device native `libslic3r` + shared Rust core + Filament 3D viewport + Android XR support).
- **External Slicer Server (Docker)**: Active Development — native Snapmaker Orca v2.3.5 CLI + WASM fallback.

## Contributing

Contributions are always welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) and feel free to open issues or pull requests.

## License

OrcaXR is licensed under the [GNU Affero General Public License v3.0](https://www.gnu.org/licenses/agpl-3.0.html). See [NOTICE.md](NOTICE.md) for source and third-party attributions.

---
*Built with ❤️ for the future of spatial making.*
