#!/usr/bin/env bash
# Local pre-push CI parity gate covering the exact checks enforced by
# .github/workflows/ci.yml, deploy-pages.yml, and native-core.yml.
# Pass --quick while iterating to skip the ~10-minute Rust/WASM/JNI replay suite;
# always run without flags before pushing main.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
QUICK=0
if [[ "${1:-}" == "--quick" ]]; then
  QUICK=1
fi

echo "==> [1/8] Rust fmt & clippy (-D warnings)"
cargo fmt --manifest-path core/Cargo.toml --all --check
cargo clippy --manifest-path core/Cargo.toml --workspace --all-targets --all-features --locked -- -D warnings
cargo clippy --manifest-path core/Cargo.toml -p orcaxr-gcode --no-default-features --locked -- -D warnings
cargo test --manifest-path core/Cargo.toml -p orcaxr-gcode --no-default-features --locked

echo "==> [2/8] Web quality gate & dependency audits (ci.yml + deploy-pages.yml)"
npm --prefix web run quality
npm --prefix web audit --include=dev --audit-level=moderate
npm --prefix server audit --include=dev --audit-level=moderate
npm --prefix wasm audit --include=dev --audit-level=moderate
if command -v cargo-audit >/dev/null 2>&1; then
  (cd core && cargo audit)
fi

echo "==> [3/8] Server, WASM slicer artifacts, and maintenance security checks (ci.yml)"
npm --prefix server test
npm --prefix server run test:integration
npm --prefix wasm run test:artifacts
npm --prefix wasm run verify:artifacts
npm --prefix wasm run test:cube
npm --prefix wasm run test:profile
npm --prefix wasm run test:project
npm --prefix wasm run test:painted
npm --prefix wasm run test:painted-prime-tower
npm --prefix wasm run test:fullspectrum
npm --prefix wasm run test:wave
python3 -m unittest scripts/test_maintenance_security.py

echo "==> [4/8] native-core.yml contracts & cross-platform vector checks"
python3 - <<'PY'
import re, subprocess, sys
yml = open(".github/workflows/native-core.yml").read()
m = re.search(r"name: Verify generated contracts and source inventory\n\s+run: \|\n((?:          .+\n)+)", yml)
if not m:
    sys.exit("Could not extract contracts block from .github/workflows/native-core.yml")
cmds = [line.strip() for line in m.group(1).splitlines() if line.strip()]
for cmd in cmds:
    r = subprocess.run(cmd, shell=True)
    if r.returncode != 0:
        sys.exit(f"FAILED contract check: {cmd}")
print(f"All {len(cmds)} native-core.yml contract & vector checks passed.")
PY

echo "==> [5/8] Android CI Gradle build, release shrink, androidTest compile, unit tests, lint & APK verification"
./android/gradlew -p android -Porcaxr.localEngine=none \
  :app:assembleDebug :app:assembleRelease :app:assembleDebugAndroidTest \
  :core-bridge:assembleDebugAndroidTest :core-bridge:testDebugUnitTest \
  :renderer-api:testDebugUnitTest :renderer-filament:testDebugUnitTest :app:testDebugUnitTest :app:lintDebug \
  :xr-experiment:assembleDebug :xr-experiment:assembleDebugAndroidTest \
  :renderer-scenecore:testDebugUnitTest :xr-experiment:lintDebug :renderer-scenecore:lintDebug \
  --dependency-verification strict --console=plain
python3 tools/cross-platform/verify-artifacts.py --apk android/app/build/outputs/apk/debug/app-debug.apk
python3 tools/cross-platform/verify-artifacts.py --apk android/app/build/outputs/apk/release/app-release-unsigned.apk
python3 tools/cross-platform/verify-artifacts.py --apk android/xr-experiment/build/outputs/apk/debug/xr-experiment-debug.apk

if [[ "$QUICK" -eq 0 ]]; then
  echo "==> [6/8] Rust workspace tests & browser WASM provenance/replay suite"
  cargo test --manifest-path core/Cargo.toml --workspace --all-features --locked
  python3 tools/cross-platform/verify-artifacts.py --wasm --project-wasm --printer-wasm --cad-wasm
  node tools/cross-platform/project-wasm-test.mjs
  node tools/cross-platform/printer-wasm-test.mjs
  node --import ./web/node_modules/tsx/dist/loader.mjs tools/cross-platform/differential-replay.mjs
  node --import ./web/node_modules/tsx/dist/loader.mjs tools/cross-platform/session-worker-recovery.mjs
  node tools/cross-platform/project-wasm-browser.mjs
  node tools/cross-platform/wasm-smoke.mjs

  echo "==> [7/8] Android JNI & Kotlin host replay suite"
  cargo build --manifest-path core/Cargo.toml -p orcaxr-android --locked
  python3 tools/cross-platform/build-project-jvm.py
  node --import ./web/node_modules/tsx/dist/loader.mjs tools/cross-platform/test-project-intent-kotlin.mjs
  node --import ./web/node_modules/tsx/dist/loader.mjs tools/cross-platform/test-project-query.mjs --jni
  node tools/cross-platform/project-jni-test.mjs
  node tools/cross-platform/moonraker-client-test.mjs
  node tools/cross-platform/external-slicer-client-test.mjs

  if [[ -r /dev/kvm && -w /dev/kvm && -n "${ANDROID_HOME:-}" ]]; then
    echo "==> [8/8] Android emulator JNI, startup & Filament renderer pixel smoke"
    python3 tools/renderer/emulator-smoke.py
  else
    echo "==> [8/8] Skipping emulator-smoke.py (requires /dev/kvm and ANDROID_HOME)"
  fi
fi

echo "=== All local CI parity gates passed ==="
