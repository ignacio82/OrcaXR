#!/usr/bin/env bash
# Local pre-push CI parity gate covering the exact checks enforced by
# .github/workflows/ci.yml, deploy-pages.yml, and native-core.yml.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

echo "==> [1/4] Rust fmt & clippy (-D warnings)"
cargo fmt --manifest-path core/Cargo.toml --all --check
cargo clippy --manifest-path core/Cargo.toml --workspace --all-targets --all-features --locked -- -D warnings

echo "==> [2/4] Web quality gate (includes parity:report:check, l10n, size, offline, security)"
npm --prefix web run quality

echo "==> [3/4] native-core.yml contracts & cross-platform vector checks"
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

echo "==> [4/4] Android CI Gradle build, release shrink, androidTest compile, unit tests & lint"
./android/gradlew -p android -Porcaxr.localEngine=none \
  :app:assembleDebug :app:assembleRelease :app:assembleDebugAndroidTest \
  :core-bridge:assembleDebugAndroidTest :core-bridge:testDebugUnitTest \
  :renderer-api:testDebugUnitTest :app:testDebugUnitTest :app:lintDebug \
  :xr-experiment:assembleDebug :xr-experiment:assembleDebugAndroidTest \
  :renderer-scenecore:testDebugUnitTest :xr-experiment:lintDebug :renderer-scenecore:lintDebug \
  --dependency-verification strict --console=plain

echo "=== All local CI parity gates passed ==="
