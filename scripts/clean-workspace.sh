#!/usr/bin/env bash
# Reclaim disposable build caches, stale recipe trees, and old test outputs in OrcaXR.
#
# Usage:
#   scripts/clean-workspace.sh [--safe | --deep] [--dry-run]
#
# Modes:
#   --safe (default): Removes disposable intermediates, old diagnostic results,
#                     stale published WASM sets, and Android intermediates/outputs
#                     while preserving android/*/build/generated, SnapmakerOrca
#                     WASM destdir/, and active native-engine packages.
#   --deep:           Everything in --safe plus core/target, core/dist,
#                     tools/native-engine/build, full android/*/build, and
#                     SnapmakerOrca WASM build directories.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MODE="safe"
DRY_RUN=0

while (($# > 0)); do
  case "$1" in
    --safe) MODE="safe" ;;
    --deep) MODE="deep" ;;
    --dry-run|-n) DRY_RUN=1 ;;
    -h|--help)
      sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 2
      ;;
  esac
  shift
done

cd "$REPO_ROOT"

remove_path() {
  local target="$1"
  [ -e "$target" ] || [ -L "$target" ] || return 0
  local size
  size="$(du -sh "$target" 2>/dev/null | awk '{print $1}')"
  if ((DRY_RUN)); then
    printf '[dry-run] would remove %7s  %s\n' "$size" "$target"
  else
    printf 'Removing %7s  %s\n' "$size" "$target"
    chmod -R u+w "$target" 2>/dev/null || true
    rm -rf "$target"
  fi
}

prune_keep_newest() {
  local parent="$1"
  local keep="$2"
  [ -d "$parent" ] || return 0
  local entries=()
  while IFS= read -r entry; do
    [ -n "$entry" ] && entries+=("$entry")
  done < <(
    find "$parent" -mindepth 1 -maxdepth 1 -type d ! -name '.*' -printf '%T@ %p\n' 2>/dev/null \
      | sort -rn \
      | awk '{$1=""; sub(/^ /, ""); print}'
  )
  local count="${#entries[@]}"
  if ((count > keep)); then
    for ((i = keep; i < count; i++)); do
      remove_path "${entries[$i]}"
    done
  fi
}

BEFORE="$(du -sh "$REPO_ROOT" | awk '{print $1}')"
echo "Workspace size before ($MODE${DRY_RUN:+, dry-run}): $BEFORE"

# 1. Retired upstream OrcaSlicer build/cache artifacts
for p in third_party/OrcaSlicer/deps/build-android-* \
         third_party/OrcaSlicer/build-android-* \
         third_party/OrcaSlicer/deps/DL_CACHE; do
  remove_path "$p"
done

# 2. SnapmakerOrca WASM intermediate dep_*-prefix build trees (keep destdir/ in safe mode)
for p in third_party/SnapmakerOrca/deps/build-wasm/dep_*-prefix \
         third_party/SnapmakerOrca/deps/DL_CACHE; do
  remove_path "$p"
done

# 3. Native-engine disposable dep_*-prefix trees, stale recipe hashes, and result dumps
for p in tools/native-engine/build/geometry/*/*/deps/dep_*-prefix \
         tools/native-engine/build/recipes/*/*/deps/dep_*-prefix; do
  remove_path "$p"
done
for cat in recipes geometry engine adapter; do
  prune_keep_newest "tools/native-engine/build/$cat" 1
done
for p in tools/native-engine/results \
         tools/cross-platform/results \
         tools/renderer/results; do
  remove_path "$p"
done

# 4. Regenerable web outputs
remove_path "web/dist"
remove_path "docs/slicer"

# 5. Stale published server WASM sets (retain current + at most 1 previous set)
if [ -d "server/wasm-artifacts/sets" ]; then
  active_set=""
  if [ -L "server/wasm-artifacts/current" ]; then
    active_set="$(basename "$(readlink -f server/wasm-artifacts/current)")"
  fi
  other_sets=()
  while IFS= read -r entry; do
    [ -n "$entry" ] || continue
    if [ "$(basename "$entry")" != "$active_set" ]; then
      other_sets+=("$entry")
    fi
  done < <(
    find "server/wasm-artifacts/sets" -mindepth 1 -maxdepth 1 -type d ! -name '.*' -printf '%T@ %p\n' 2>/dev/null \
      | sort -rn \
      | awk '{$1=""; sub(/^ /, ""); print}'
  )
  if ((${#other_sets[@]} > 1)); then
    for ((i = 1; i < ${#other_sets[@]}; i++)); do
      remove_path "${other_sets[$i]}"
    done
  fi
fi
for p in server/wasm-artifacts/legacy-backup-* server/wasm-dist; do
  remove_path "$p"
done

# 6. Android intermediates/outputs (preserve android/{app,core-bridge}/build/generated in safe mode)
for p in android/app/build/intermediates \
         android/app/build/outputs \
         android/app/build/kotlin \
         android/app/build/tmp \
         android/core-bridge/build/intermediates \
         android/core-bridge/build/outputs \
         android/core-bridge/build/.transforms \
         android/core-bridge/build/kotlin \
         android/core-bridge/build/tmp \
         android/xr-experiment/build \
         android/renderer-api/build \
         android/renderer-filament/build \
         android/renderer-scenecore/build \
         android/.gradle \
         android/.kotlin; do
  remove_path "$p"
done

# 7. Scratch files & Python bytecode caches
for p in web/tmp_3mf web/screenshot.png __pycache__ scripts/__pycache__ \
         tools/cross-platform/__pycache__ tools/native-engine/__pycache__ \
         tools/renderer/__pycache__; do
  remove_path "$p"
done

# 8. Deep mode: full rebuildable C++/Rust/Android/WASM caches
if [ "$MODE" = "deep" ]; then
  remove_path "core/target"
  remove_path "core/dist"
  remove_path "tools/native-engine/build"
  for p in android/*/build android/build; do
    remove_path "$p"
  done
  remove_path "third_party/SnapmakerOrca/build-wasm"
  remove_path "third_party/SnapmakerOrca/deps/build-wasm"
fi

# 9. Git maintenance
if ((DRY_RUN)); then
  echo "[dry-run] would run git worktree prune (SnapmakerOrca) and git gc"
else
  if [ -e "third_party/SnapmakerOrca/.git" ]; then
    git -C third_party/SnapmakerOrca worktree prune || true
  fi
  if [ "$MODE" = "deep" ]; then
    git gc --prune=now --quiet
  else
    git gc --auto --quiet
  fi
fi

AFTER="$(du -sh "$REPO_ROOT" | awk '{print $1}')"
echo "Workspace size after:  $AFTER"
