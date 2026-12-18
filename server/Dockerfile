# ---- Stage 1: build the Snapmaker Orca CLI from source, with OrcaXR patches.
#
# The released 2.3.3/2.3.4 AppImages segfault on every multi-filament
# project-3MF `--slice` run: PartPlate::get_extruders_under_cli →
# expand_plate_extruders → wxGetApp().preset_bundle (null in the headless
# CLI). FullSpectrum/mixed-filament slicing therefore REQUIRES a patched
# from-source build — see patches/0001-cli-safe-expand-plate-extruders.patch.
FROM ubuntu:24.04 AS orca-build

ENV DEBIAN_FRONTEND=noninteractive

# Superset of scripts/linux.d/debian REQUIRED_DEV_PACKAGES for v2.3.5.
# libwebkit2gtk-4.1-dev is load-bearing: without it wxWidgets configures
# WITHOUT webview and the slicer link fails on libwx_gtk3u_webview-3.1.a.
RUN apt-get update && apt-get install -y \
    autoconf build-essential ca-certificates cmake eglexternalplatform-dev \
    extra-cmake-modules file gettext git libcurl4-openssl-dev libdbus-1-dev \
    libglew-dev libgstreamerd-3-dev libgtk-3-dev libmspack-dev libsecret-1-dev \
    libspnav-dev libssl-dev libtool libudev-dev libwebkit2gtk-4.1-dev \
    ninja-build texinfo wget \
    && rm -rf /var/lib/apt/lists/*

# Bump ORCA_VERSION to pick up new Snapmaker releases; keep it pinned (CLI
# flags and profile schemas shift between releases — never track "latest").
ARG ORCA_VERSION=2.3.5
ARG ORCA_COMMIT=761718a5eaf6f52b818af236653f3807d091a613
ARG ORCA_BUILD_JOBS=2
RUN for i in 1 2 3 4 5; do \
      git clone --filter=blob:none --no-checkout https://github.com/Snapmaker/OrcaSlicer.git /orca && break || { echo "git clone retry $i"; rm -rf /orca; sleep 5; }; \
    done \
    && for i in 1 2 3 4 5; do \
      git -C /orca fetch --depth 1 origin "${ORCA_COMMIT}" && break || { echo "git fetch retry $i"; sleep 5; }; \
    done \
    && git -C /orca checkout --detach "${ORCA_COMMIT}" \
    && test "$(git -C /orca rev-parse HEAD)" = "${ORCA_COMMIT}"

WORKDIR /orca

# Dependencies first — they are patch-independent, so iterating on OrcaXR
# patches only rebuilds the (much cheaper) slicer stage below.
RUN nice -n 10 ./build_linux.sh -dr -j "${ORCA_BUILD_JOBS}"

COPY server/patches/ /orca-patches/
RUN git apply --verbose /orca-patches/*.patch && nice -n 10 ./build_linux.sh -sr -j "${ORCA_BUILD_JOBS}"

# Record what this engine actually is, so the server can prove it to a client
# instead of asking to be trusted. The patch digests are part of the identity:
# they are the exact difference between this binary and stock upstream, and a
# client is entitled to see them rather than be told the engine is "official".
RUN set -eu; \
    patches=$(for f in /orca-patches/*.patch; do \
        printf '{"name":"%s","sha256":"%s"},' "$(basename "$f")" "$(sha256sum "$f" | cut -d' ' -f1)"; \
      done | sed 's/,$//'); \
    printf '{"schemaVersion":1,"engine":{"name":"snapmaker-orca","version":"%s","commit":"%s"},"patches":[%s]}' \
      "${ORCA_VERSION}" "${ORCA_COMMIT}" "${patches}" \
      > /orca/build/package/engine-provenance.json

# ---- Stage 2: web-builder — build the production Web UI from source
FROM node:22-slim AS web-builder

ENV PUPPETEER_SKIP_DOWNLOAD=true
WORKDIR /build
COPY wasm/artifact-provenance.json ./wasm/artifact-provenance.json
COPY web/package*.json ./web/
WORKDIR /build/web
RUN npm ci
COPY web/ ./
COPY core/Cargo.toml core/Cargo.lock core/rust-toolchain.toml /build/core/
COPY core/crates/ /build/core/crates/
COPY core/browser/ /build/core/browser/
COPY contracts/ /build/contracts/
COPY tools/cross-platform/ /build/tools/cross-platform/
RUN npm run build

# ---- Stage 3: tailscale — extract official Tailscale daemon and client binaries
FROM tailscale/tailscale:v1.78.1 AS tailscale

# ---- Stage 3b: runtime-wasm — fast all-in-one WASM container (Web UI + WASM Slicer + Wave Overhangs + optional Tailscale)
# Build with `--target runtime-wasm` when running `SLICER_ENGINE=wasm` (supports Wave Overhangs
# without compiling the native C++ CLI). The default final stage below remains the full CLI+WASM image.
FROM node:22-slim AS runtime-wasm

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update && apt-get install -y \
    ca-certificates \
    curl \
    iptables \
    iproute2 \
    util-linux \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Install server dependencies
COPY server/package*.json ./
RUN npm ci --omit=dev

# Stage and verify the complete WASM set before switching the runtime pointer.
COPY wasm/artifact-set.mjs wasm/publish-artifacts.mjs wasm/artifact-provenance.json /wasm/
COPY wasm/dist /tmp/wasm-input
RUN node /wasm/publish-artifacts.mjs /tmp/wasm-input /app/wasm-artifacts /wasm/artifact-provenance.json \
    && rm -rf /tmp/wasm-input

# Copy compiled Web UI static assets and verify front-end/server WASM coherence
COPY --from=web-builder /build/web/dist /app/public
RUN node --input-type=module -e 'import { readArtifactManifest, verifyArtifactSet } from "/wasm/artifact-set.mjs"; \
    verifyArtifactSet("/app/public/slicer", readArtifactManifest("/wasm/artifact-provenance.json"));'
COPY --from=web-builder /build/web/src/slicer/pinnedEngineProvenance.ts /tmp/pinnedEngineProvenance.ts
RUN node -e '\
  const fs = require("fs"); \
  const pinnedTs = fs.readFileSync("/tmp/pinnedEngineProvenance.ts", "utf8"); \
  const wasm = JSON.parse(fs.readFileSync("/wasm/artifact-provenance.json", "utf8")); \
  if (!pinnedTs.includes(wasm.engine.commit)) { \
    throw new Error("COHERENCE FAILURE: Front-end pinned commit differs from WASM provenance."); \
  } \
  for (const digest of Object.values(wasm.outputs)) { \
    if (!pinnedTs.includes(digest)) throw new Error("COHERENCE FAILURE: Front-end WASM digest differs from publication."); \
  } \
  console.log("Coherence check passed: front-end pins match WASM engine provenance."); \
' && rm -f /tmp/pinnedEngineProvenance.ts

# Copy Tailscale binaries
COPY --from=tailscale /usr/local/bin/tailscale /usr/local/bin/tailscale
COPY --from=tailscale /usr/local/bin/tailscaled /usr/local/bin/tailscaled

# Copy server code and entrypoint
COPY server/server.js server/security.mjs server/slice_worker.mjs server/owned-process.mjs server/preset_key_types.json ./
COPY server/entrypoint.sh /app/entrypoint.sh
RUN chmod +x /app/entrypoint.sh

# User and state directories
RUN useradd --create-home --uid 10001 --shell /usr/sbin/nologin orcaxr \
    && mkdir -p /var/lib/tailscale /run/tailscale /home/orcaxr/.orcaxr \
    && chown -R orcaxr:orcaxr /home/orcaxr /var/lib/tailscale /run/tailscale

EXPOSE 3000
ENV PORT=3000
ENV HOST=0.0.0.0
ENV SLICER_ENGINE=wasm
ENV ORCAXR_TRUST=same-origin
ENV ORCAXR_ACCEPT_LAN_EXPOSURE=yes-i-understand
ENV HOME=/home/orcaxr

ENTRYPOINT ["/app/entrypoint.sh"]
CMD ["server.js"]

# ---- Stage 4: runtime — all-in-one OrcaXR container (Web UI + Slicer Server + optional Tailscale)
FROM ubuntu:24.04

ENV DEBIAN_FRONTEND=noninteractive

# Runtime libraries for the GUI-linked CLI binary (run under xvfb), Node, and Tailscale networking.
RUN apt-get update && apt-get install -y \
    ca-certificates \
    curl \
    iptables \
    iproute2 \
    libegl1 \
    libgl1 \
    libglew2.2 \
    libgstreamer-plugins-base1.0-0 \
    libgstreamer1.0-0 \
    libgtk-3-0 \
    libmspack0t64 \
    libosmesa6 \
    libsecret-1-0 \
    libspnav0 \
    libssl-dev \
    libwebkit2gtk-4.1-0 \
    nodejs \
    npm \
    p7zip-full \
    unzip \
    util-linux \
    wget \
    xvfb \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# The assembled app tree (bin/ + resources/) from the source build.
COPY --from=orca-build /orca/build/package /app/orca

# Same entry point name/contract as the old AppImage-based image.
RUN printf '#!/bin/sh\nexport LD_LIBRARY_PATH="/app/orca/bin:${LD_LIBRARY_PATH}"\nexec /app/orca/bin/snapmaker-orca "$@"\n' \
        > /usr/local/bin/orca-slicer && chmod +x /usr/local/bin/orca-slicer

# Complete the provenance manifest with a digest of the binary that will run.
# It is taken here, in the runtime image, from the file the server executes.
RUN set -eu; \
    digest=$(sha256sum /app/orca/bin/snapmaker-orca | cut -d' ' -f1); \
    node -e 'const fs=require("fs");const p="/app/orca/engine-provenance.json";\
      const m=JSON.parse(fs.readFileSync(p,"utf8"));\
      m.binary={path:"/app/orca/bin/snapmaker-orca",sha256:process.argv[1]};\
      fs.writeFileSync(p,JSON.stringify(m));' "$digest"

# Install server dependencies
COPY server/package*.json ./
RUN npm ci --omit=dev

# Stage and verify the complete set before switching the runtime pointer.
# The server's ../wasm module import resolves here in the flattened image layout.
COPY wasm/artifact-set.mjs wasm/publish-artifacts.mjs wasm/artifact-provenance.json /wasm/
COPY wasm/dist /tmp/wasm-input
RUN node /wasm/publish-artifacts.mjs /tmp/wasm-input /app/wasm-artifacts /wasm/artifact-provenance.json \
    && rm -rf /tmp/wasm-input

# Copy compiled Web UI static assets
COPY --from=web-builder /build/web/dist /app/public
RUN node --input-type=module -e 'import { readArtifactManifest, verifyArtifactSet } from "/wasm/artifact-set.mjs"; \
    verifyArtifactSet("/app/public/slicer", readArtifactManifest("/wasm/artifact-provenance.json"));'
COPY --from=web-builder /build/web/src/slicer/pinnedEngineProvenance.ts /tmp/pinnedEngineProvenance.ts

# Build-time coherence check: verify the compiled front-end's engine pin
# matches the image's engine provenance.
RUN node -e '\
  const fs = require("fs"); \
  const prov = JSON.parse(fs.readFileSync("/app/orca/engine-provenance.json", "utf8")); \
  const pinnedTs = fs.readFileSync("/tmp/pinnedEngineProvenance.ts", "utf8"); \
  const wasm = JSON.parse(fs.readFileSync("/wasm/artifact-provenance.json", "utf8")); \
  for (const digest of Object.values(wasm.outputs)) { \
    if (!pinnedTs.includes(digest)) throw new Error("COHERENCE FAILURE: Front-end WASM digest differs from publication."); \
  } \
  if (!pinnedTs.includes(prov.engine.commit)) { \
    console.error("COHERENCE FAILURE: Front-end pinned commit does not match server engine commit."); \
    process.exit(1); \
  } \
  for (const patch of prov.patches) { \
    if (!pinnedTs.includes(patch.sha256)) { \
      console.error("COHERENCE FAILURE: Front-end does not pin patch " + patch.name + " (" + patch.sha256 + ")"); \
      process.exit(1); \
    } \
  } \
  console.log("Coherence check passed: front-end pins match engine provenance."); \
' && rm -f /tmp/pinnedEngineProvenance.ts

RUN node --input-type=module -e 'import { verifyNativeArtifact } from "/wasm/artifact-set.mjs"; \
    verifyNativeArtifact("/app/orca/engine-provenance.json");'

# Copy Tailscale binaries
COPY --from=tailscale /usr/local/bin/tailscale /usr/local/bin/tailscale
COPY --from=tailscale /usr/local/bin/tailscaled /usr/local/bin/tailscaled

# Copy server code and entrypoint
COPY server/server.js server/security.mjs server/slice_worker.mjs server/owned-process.mjs server/preset_key_types.json ./
COPY server/entrypoint.sh /app/entrypoint.sh
RUN chmod +x /app/entrypoint.sh

# User and state directories
RUN useradd --create-home --uid 10001 --shell /usr/sbin/nologin orcaxr \
    && mkdir -p /var/lib/tailscale /run/tailscale /home/orcaxr/.orcaxr \
    && chown -R orcaxr:orcaxr /home/orcaxr /var/lib/tailscale /run/tailscale

EXPOSE 3000
ENV PORT=3000
ENV HOST=0.0.0.0
ENV ORCAXR_TRUST=same-origin
ENV ORCAXR_ACCEPT_LAN_EXPOSURE=yes-i-understand
ENV HOME=/home/orcaxr

ENTRYPOINT ["/app/entrypoint.sh"]
CMD ["server.js"]
