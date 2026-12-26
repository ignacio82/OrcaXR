# Current engine constraints

Maintained technical context from [GEMINI.md](../../GEMINI.md).
The production source is Snapmaker v2.3.5; retired Android implementation
notes live in [the historical archive](../historical/android-slicer-notes.md).
Code paths below are relative to the repository root.

## Upstream slicer strategy

- **Parity/production base:** Snapmaker OrcaSlicer v2.3.5, exact commit
  `761718a5eaf6f52b818af236653f3807d091a613`. Browser WASM, Node/WASM,
  native server CLI, parity extraction, and oracles must name this same revision.
- `third_party/SnapmakerOrca` is a developer source checkout. Truth tooling reads
  exact Git blobs at the pinned commit and never trusts its dirty worktree.
  The wave-overhang settings test reconstructs `PrintConfig.cpp` from that blob
  plus the tracked WASM port patch in a temporary directory. It does not skip on
  clean clones or use an unrelated local wave-port version as its authority.
- `wasm/artifact-provenance.json` records the engine revision, aggregate build-
  input hash, output hashes, and the only tracked published copies:
  `wasm/dist` and `web/public/slicer`. `npm --prefix wasm run verify:artifacts`
  fails on source/patch or copy drift. A hash match proves provenance consistency,
  not a clean source rebuild; the manual container source-build gate remains.
- Build the engine with **Emscripten 6.0.2** exactly: the published `slic3r.mjs`
  glue is byte-identical to its output, so a rebuild that leaves the glue unchanged
  used the right toolchain. Commit engine edits in the fork and regenerate
  `wasm/patches/snapmaker-fork-wasm-port.diff` commit-to-commit, never from the
  worktree. A republished engine updates the canonical manifest, its adjacent
  copies in `wasm/dist` and `web/public/slicer`, and the hash literal in
  `web/src/slicer/pinnedEngineProvenance.ts` together (`security:check` fails on
  a stale pin). Full recipe: `wasm/patches/README-snapmaker.md`.
- The old upstream-v2.3.2 Android submodule/patch history in the linked archive is retained only
  for the retired native-Android implementation. It is not the web parity source
  and must not drive new browser/server behavior.


## Native Android dependency feasibility

The current-engine dependency harness is `tools/native-engine/`. It starts from
exact commit `761718a5eaf6f52b818af236653f3807d091a613` in a fresh detached
worktree, applies the tracked Android dependency patch with index checks, and
compares the resulting diff with that patch before reuse. The developer checkout
is read only. A clean runner can fetch the same commit into an owned bare cache.
Recipe fingerprints include the build script, patch and probe sources; different
recipes get separate source/build directories. The shared archive cache validates
SHA-256 before use, refuses corrupt entries, and bounds new downloads. A file lock
serializes builds and protects readers from incomplete packages.

**The dependency harness builds TBB and allocator/task probes.** The separate
full-engine candidate below passes clean builds for both ABIs and eleven x86_64
fixture comparisons against the published browser engine. Neither harness revives the retired
Android engine or changes browser/server engine provenance. Do not run
`scripts/build_native.sh` for this target: that script resets and patches the
retired upstream-v2.3.2 checkout. The new engine must preserve the current
configuration, project and output identities through its eventual adapter.

The selected source recipe uses oneTBB **2021.5.0**, archive SHA-256
`83ea786c964a384dd72534f9854b419716f412f9d43c0be88d41874763e7bb47`.
NDK **29.0.14206865** actually reports **Clang 21.0.0** in this installation;
older historical notes calling that NDK Clang 19 are not current toolchain
identity. Both targets use API 31 and `c++_shared`. The local clean builds used
CMake 4.2.3 and Ninja 1.13.2; the probe project requires CMake 3.22 or newer.

The clean build established these required port changes:

- The dependency superbuild unconditionally requires desktop OpenGL/GLEW before
  configuration can complete. Its Android branch omits desktop OpenGL/GLFW/
  OpenCSG/wxWidgets targets, while retaining the geometry dependency graph.
- Every nested CMake build receives the chosen ABI, API level and STL. Otherwise
  the NDK toolchain can choose its default ABI/API independently of the parent.
  The target install prefix is added to `CMAKE_FIND_ROOT_PATH`; host library
  lookup is not enabled with `BOTH`. Nested CMake compiler jobs have an explicit
  cap independent of upstream recipes overwriting `NPROC`.
- TBB's legacy NDK libc++ copy path no longer exists. The patch uses the pinned
  toolchain's sysroot and `CMAKE_LIBRARY_ARCHITECTURE` instead.
- oneTBB explicitly warns that its static runtime is unsupported. This candidate
  builds shared `libtbb.so` and `libtbbmalloc.so`. It leaves the real allocator and
  parallel algorithms intact; no libc allocator wrapper or serial TBB shim is
  installed.
- NDK linking rejects absent exact private-symbol entries in TBB's allocator
  version script. Those optional private names become local wildcard patterns;
  the public exports and the linker's undefined-symbol/version checks remain
  enforced. The glibc-specific malloc-interposition proxy is excluded on Android;
  libslic3r's dependency contract links the allocator explicitly.

The engine's other dependencies are **not qualified by this probe**. The separate
geometry dependency build described below covers the full selected graph. Current libslic3r
sources include OpenSSL MD5 support; network I/O belongs in platform adapters, so
do not blindly bring the old desktop curl/TLS stack into the native engine. Do not
invoke the entire upstream `deps` target and assume every recipe honors the CMake
job cap: unported recipes use independent `make -j` commands. The probe harness
explicitly builds `dep_TBB`.

Run with `ANDROID_HOME` set:

```sh
python3 tools/native-engine/build-dependency-probes.py
python3 tools/native-engine/build-dependency-probes.py --verify-only
python3 tools/native-engine/test-dependency-package.py
python3 tools/native-engine/emulator-probe.py
```

The default build is sequential across arm64-v8a and x86_64, with one compiler
job and `nice -n 10`. `--abi` selects an initial ABI; `--jobs` allows an explicit
1–4 compiler cap. Each package contains the probe executable, both TBB shared
libraries, the pinned NDK libc++ shared library and a manifest. Verification
checks source/recipe/compiler identities, every file hash and length, ELF machine
and 16 KB load alignment, absence of build-directory runtime paths, and closure
of all non-platform `DT_NEEDED` dependencies. Packages remain ignored build
artifacts. They are not APKs or release distributions.

The native probe uses the actual TBB C API and C++ task runtime. Each process
runs 16 rounds of 512 allocations/reallocations with byte-pattern checks, frees
those blocks on separate native threads, checks 20 aligned allocations across
64/4,096/16,384/65,536-byte alignments, and exercises nested task-group/parallel-for
and parallel-reduce work on 1,000,003 items. Its four-thread cap belongs only to
this synthetic probe; it must not become a libslic3r scheduling policy. The
historical engine task graphs could deadlock under inappropriate thread caps.

The emulator runner refuses an occupied port, owns a fresh API 34 x86_64 emulator
on port 5586, verifies hashes of all four files after copying them to a unique
test directory, and executes the probe three times. It records the exact
package-manifest identity and runner hash, then terminates only its own emulator.
No physical device is used. A verified ELF alignment does not prove loading on
a 16 KB device, and x86_64 runtime success does not prove the historical arm64
allocator or painted-segmentation problems are absent.

Local evidence on 2026-10-05:

- Clean builds and package verification pass for both ABIs: eight ELF files in
  total, including the two executables. Reuse verification also passes.
- Seven tests mutate real packages and reject wrong ABI, 4 KB ELF alignment,
  byte drift, missing/extra libraries, incorrect metadata/recipe and a deliberately
  changed `DT_NEEDED` library even when its new file hash agrees with the manifest.
- Three native emulator processes report TBB interface **12050**, **4,096-byte**
  pages and all allocator/task checks passing. Their observed elapsed durations
  were 575.87 ms, 1351.15 ms, 788.90 ms. These are diagnostic runs, not device performance budgets.
- Recipe identity: `2297578ae071ee09c7f8b88947d439cd506c00e03db1e3040147f58445ab3837`.
  Executed package-manifest SHA-256: `0a6be9ff8dc242d34aff9d8012b2e037ffea23525572f06564c64afadd8787da`.

A repeat recipe build initially waited on a duplicate GitHub download. That
build eventually completed; the waiting runner rejected the package after the
build script changed its recipe identity. The revised shared-cache build and
runtime run passed from fresh source/build directories. No running build was
mistaken for a completed one, and source hashes or test requirements were not
relaxed to work around the fetch delay.

The native CI workflow now includes these dependency builds, package mutation
tests and emulator checks as a separate job, with manifests/reports retained as
artifacts. Local results do not claim a completed hosted CI run. The full-engine
build and fixture comparison have separate evidence below. The JNI/process
adapter, ARM64 execution, 16 KB device loading and supervised XR/printer
qualification remain open. A dependency probe alone cannot close Phase 2.

### Geometry dependency port in progress

`tools/native-engine/build-geometry-deps.py` extends source assembly with the
tracked geometry and Android crypto patches. It computes the expected source
tree from the pin and patches in an independent Git index, rejecting both
unstaged and staged changes or unexpected source files. The intended build
report binds the selected target subset, ABI/API/compiler, source tree, recipe,
installed-file digest and native-library identities. Static archives are checked
member by member for the target ABI; shared libraries use the existing ELF checks.
This is development tooling, not an engine artifact or APK. Complete clean builds
now pass for x86_64 and ARM64; the separate fixture harness supplies x86_64 engine
execution evidence. Production and physical-device qualification remain pending.

Initial isolated arm64 builds on 2026-10-05 completed GMP, MPFR, Boost, CGAL,
ZLIB, Cereal, Qhull, NLopt, libnoise, Expat, PNG, JPEG, FreeType, TBB, Blosc and
OpenEXR. OpenVDB then compiled after enabling the Clang syntax patch already in
the pinned source tree. OpenCV configuration required disabling both Android
sample-project and sample-example targets; its compilation, OCCT and OpenSSL
also completed. The installed tree contains 98 checked libraries with 8,206
target object members. These exploratory results are not a clean rebuild of the
final versioned recipe, x86_64 evidence or a native slice.

The GMP/MPFR port forwards Clang's exact Android API target and LLVM binutils to
Autotools, selects the Android host triple and bounds `make` concurrency. Archive
patches use their own Git root instead of resolving paths against an enclosing
engine worktree. The port preserves these dependencies' pinned versions and
algorithms. Six source/archive guard tests use a real engine worktree and NDK
object, including staged source drift, mixed-ABI archives and escaping symlinks.

The Android-only crypto recipe selects OpenSSL **3.5.9**, from the supported
3.5 LTS line, using its official Android Configure target and API 31. The release
archive's published SHA-256 is
`603f5602e2eef00d77fbd429d34dcd5822bb301757a1bc9cdb24c670f1eb859a`;
the downloaded archive agrees, and the initial arm64 build passes. Runtime
validation remains pending. The NDK legacy toolchain sets `CMAKE_SYSTEM_VERSION`
to **1**, not the Android API. Passing it to OpenSSL selected a nonexistent
API-1 compiler. The corrected recipe uses `ANDROID_PLATFORM_LEVEL`, checked
against Clang's target, and the actual configure/build uses API **31**. The
recipe installs static development libraries without apps or loadable modules;
the eventual engine must link only needed libcrypto objects. It changes no
browser/server dependency. Sources: [current OpenSSL releases](https://openssl-library.org/source/)
and [3.5.9 Android build notes](https://github.com/openssl/openssl/blob/openssl-3.5.9/NOTES-ANDROID.md).

### Native fixture adapter in progress

The separate `build-engine.py` candidate selects the existing shared libslic3r
C++ patch, the current server's FullSpectrum statistics guard and a tracked
Android CMake patch. Its shared-patch filter excludes the WASM CMake changes
before including the remaining libslic3r files; Git applies the first matching
filter. The native build keeps real geometry/image/CAD dependencies, the wave
sources and the tested TBB runtime. It excludes the desktop executable, GUI,
MQTT and curl. Clean compilation and linking complete all 245 build steps for
each ABI. Both packages pass ABI, 16 KB load-alignment, absence-of-RPATH and
dependency-closure checks. ARM64 execution remains unverified. The versioned
packager retains the original build artifact and strips unneeded symbols from
the executable copied to a device, then hashes and verifies that actual copy.

OpenVDB discovery initially tried to execute the Android `vdb_print` binary on
the Linux host and then inferred an ABI. The Android patch now reads the exact
ABI from its installed generated `openvdb/version.h` instead. It must not use a
host executable or silently guess an incompatible dependency ABI.

The current-source initialization audit found that `Print` leaves its printer
mode and Eigen plate origin uninitialized, as does `FakeWipeTower` for its
scalars and Eigen vectors. A separate Android runtime patch supplies explicit
non-Bambu/zero defaults, keeping setters authoritative. The internal constructor
probe uses actual engine types over four initial byte patterns; the final clean
x86_64 Android package passes all four. The retired wipe-tower layer-counter patch is not
reused: the active current path assigns the counter before reading it, and the
earlier planning call is compiled out. The retired nullable multi-extruder helper
is absent from this pin. Patch order, filters and dependency/build/runtime roles
are recorded separately from published browser/server provenance.

The internal CLI consumes the same BBS loading entry point and full-config
normalization as the published project route, with owned imported metadata and
bounded stage/progress errors. The BBS loader stages embedded configuration in
`Model`'s backup directory even without `LoadAuxiliary`; Android's unwritable
default temporary path initially left the mesh loaded with generic settings.
The adapter now binds that staging directory to the owned job and refuses an
empty loaded configuration. It passes a warning object to engine validation,
whose current implementation has paths that dereference it.

Static print-config initialization logs before `main()`. Redirecting stdout
inside `main()` therefore cannot isolate a JSON protocol. The adapter creates
an exclusive, non-symlink private result file and flushes it only after the
print has been destroyed. The runner accepts it only after successful process
exit, regular-file and 4 KiB length checks. It retains at most 64 KiB per local
diagnostic stream, separately from the result, including on parsing or process
failure. It rejects post-processing commands. Output
remains a private fixture file; this is not a JNI adapter, application service,
statistics publisher or editable project model. Package verification binds
engine/source/dependency identities, every ELF and its dependency closure, and
resources copied from the exact prepared source.

`emulator-slices.py` is the execution harness. It validates the
[eleven canonical references](native-slice-fixtures.md), verifies an x86_64
package and hashes of device copies, owns a fresh API 34 emulator, and compares
actual G-code with the existing independent oracle's unchanged tolerances.
Its metadata preflight and nine reference/process/protocol guard tests pass,
including changed reference bytes, recipe identities, bounded noisy output,
malformed JSON, indirect/oversized result files, forced termination and a
surviving child after its process-group leader exits. Its emulator evidence
must remain distinct from APK,
arm64, 16 KB loading, large-painted-model and physical-device qualification.

Local development evidence on 2026-10-05:

- The x86_64 clean geometry recipe completes all 20 dependency targets. Its
  installed tree has 27,835 entries, 97 checked libraries and 8,246 target
  object members. Tree SHA-256 is
  `2041e9c2aa1766223d6b362395db74da79326fbe6ed3d5fd5df0f5ee712f4bec`.
- The ARM64 clean geometry recipe also completes all 20 targets. Its installed
  tree has 27,836 entries, 98 checked libraries and 8,206 target object members.
  Tree SHA-256 is
  `a09da139c3bb78cb7f2b53d708a40c8b4a273bd54d9cff66e30814d4f4b576a7`.
  Captured recipe inputs still match after the build. Verified cleanup of completed
  x86_64 dependency intermediates reclaimed 4,725,417,463 bytes while preserving
  the source, installed tree, manifest and downloads.
- After the adapter fixes, the final clean recipe completes all 245 engine
  steps for each ABI. Source and recipe hashes remain unchanged throughout both
  builds and the subsequent qualification run. Recipe identity is
  `4afd1b587aed07d77e9094eb38d2bb95b123ee8998400a70b16674848737ad8b`;
  prepared source tree is `a829c939769b5636851beafcf0f96da3b556a61a`.
  Dependency reuse verifies the full installed tree and source identity, allowing
  obsolete compiler objects to be removed without accepting an incomplete installation.
- Seven package mutation tests pass independently for each ABI, rejecting changed
  executable bytes, resource drift even with an updated hash, symlinks, missing or
  extra libraries, unresolved runtime dependencies and false provenance/qualification.
  The packaged x86_64 executable is 13,211,024 bytes; ARM64 is 11,972,304 bytes.
  Package-manifest SHA-256 values are
  `103d5b8ebed81300184c8c7bfaa09a2a1792a20b3e34e1756463a54a355ae939` (x86_64) and
  `99a5ef8c615bc9f3a94a6a35bb36d2296449ce7251adf395280214243cecc910` (ARM64).
- The official runner executes the clean x86_64 package on an owned API 34
  emulator with 4,096-byte pages. All four constructor patterns and all eleven
  fixture comparisons pass using the original oracle and unchanged tolerances.
  G-code outputs total 5,707,502 bytes. The final report is
  `tools/native-engine/results/slices-206a7fd52b994d5788dc720a0dfc2dec/manifest.json`,
  SHA-256 `a4fc76dc65727549d8050ac879149d54310cf278c9ef6895843402c1b4cc9ada`.
  Evidence is published only after the owned emulator and its jobs have stopped.
  This supersedes the earlier incremental diagnostic for this fixture corpus;
  application slicing on ARM64 is verified on physical Galaxy XR via `FullWorkflowDeviceTest` and `LocalEngineServiceTest`, while standalone CLI fixture runner comparisons for ARM64 remain open.

Reproduce after creating the [fixture and reference manifests](native-slice-fixtures.md):

```sh
python3 tools/native-engine/build-engine.py --abi x86_64 --abi arm64-v8a --jobs 1
python3 tools/native-engine/build-engine.py --abi x86_64 --abi arm64-v8a --verify-only
python3 tools/native-engine/test-geometry-inputs.py
python3 tools/native-engine/test-engine-package.py --abi x86_64
python3 tools/native-engine/test-engine-package.py --abi arm64-v8a
python3 tools/native-engine/test-slice-runner.py "$fixture_manifest" "$reference_manifest"
python3 tools/native-engine/emulator-slices.py "$fixture_manifest" "$reference_manifest"
# The application adapter over that verified engine build, and the same fixtures through its entry point:
python3 tools/native-engine/build-engine-adapter.py
python3 tools/native-engine/test-engine-adapter.py --abi x86_64
python3 tools/native-engine/test-engine-adapter.py --abi arm64-v8a
python3 tools/native-engine/emulator-slices.py --adapter "$fixture_manifest" "$reference_manifest"
```

Set both manifest variables to the generated files for the same captured corpus.
The runner checks their identities and source inputs; a directory name alone is
not sufficient evidence. Build products and private comparison logs remain ignored.

The separate `native-engine.yml` workflow declares fresh builds for both ABIs,
geometry/package guard tests and an x86_64 emulator comparison against newly
captured published-engine references. Its Linux build-tool wheels are version-
and SHA-256-pinned. It runs on relevant engine/recipe changes or explicit dispatch;
the existing faster native/core gates remain. A workflow declaration is not a
completed hosted CI run.

The application's JNI adapter and engine process now exist
([Android local slicing](native-core.md#android-local-slicing)):
`build-engine-adapter.py` compiles only the adapter against this recipe's
verified build (never rebuilding libslic3r), and `emulator-slices.py --adapter`
reruns these fixtures through the adapter's C entry point — the one its JNI
layer calls — with a fixture driver; that run, the app's emulator smoke,
broader engine capability and a large-model corpus, ARM64 execution, 16 KB
runtime loading, dependency security/support review and physical-device
qualification remain required. The fixture comparison does not close the
engine or release exit gates.

### Safe No-Sparse-Layers Prime Tower Patch (`0005-safe-no-sparse-prime-tower.patch`)

- Pinned directly in `PINNED_ENGINE_PROVENANCE.cliPatches` alongside `0001–0004`
  and mirrored commit-for-commit into `wasm/patches/snapmaker-fork-wasm-port.diff`
  (hunk-equivalence checked mechanically in `wasm/verify_artifacts.mjs`), exposing
  capability `'safe-no-sparse-tower'` on both `wasm` and `cli` engines.
- Strictly guarded behind `wipe_tower_no_sparse_layers` so off-path slicing
  (`wipe_tower_no_sparse_layers = 0`) emits timestamp-normalized byte-identical
  G-code.
- Fixes `WipeTowerIntegration::append_tcr2`/`append_tcr` with 3-branch safe-Z
  sequencing (`safe_z = max(current_z, m_max_layer_z) + 2.0`), `G91`/`G90`
  relative-Z guard in `get_last_z_from_gcode`, Layer-0 exemption in
  `is_empty_wipe_tower_gcode`, monotonic `m_last_compacted_layer_idx`, safe lift
  in `finalize()`, single Layer-0 brim (`is_first_layer()`) and compacted
  rib/cone/chamfer heights in `WipeTower2`, plus `; ORCAXR_SHORT_PRIME_TOWER_V1`
  marker before `; CONFIG_BLOCK_START`.
- Verified by `npm --prefix wasm run test:short-prime-tower` (4 deterministic
  fixtures covering U1 cantilever, soluble PVA merge, Elegoo CC SEMM + arc
  fitting, and off-path byte equivalence) and 12th native fixture
  `u1-short-prime-tower`.


8. **3MF loader dispatch is BBS-leaning and breaks on Prusa / MakerWorld files.** Use `Model::read_from_archive` which sniffs Prusa-vs-BBS. In browser imports, official BBS multi-plate membership lives in `Metadata/model_settings.config` as `(object_id, instance_id)` pairs; core `<build>` transforms use the global 1.2×-bed plate grid, so resolve exact membership and `printable_area` or fail closed, then subtract the source origin. Canonical transforms stay plate-local; only standard BBS export re-adds that virtual origin. Never guess from thumbnails or spatial clusters. Production-extension `p:path` IDs are model-part-local: key references by normalized package path plus ID, permit external paths only from the root model, recursively compose same-part child components including repeats, and reject missing/conflicting paths or IDs, traversal, cycles, depth over 64, and expansion over 16,384 nodes. Do not preserve original split `.model` members: the generated flattened core absorbs them, so keeping them stores the geometry twice and leaves a stale copy behind (see the large-model section). Remove `p:path` from that generated core, and let the relationship projection drop the now-dangling targets. A read-only `MarbleRunTube_V7.3mf` smoke resolved 26 external parts into 5 plates/28 objects/29 volumes/28 instances and passed in-memory canonical save/reopen; this is headless evidence, not official GUI qualification. Do not add a blanket affine-shear rejection: that real Orca archive contains such build matrices, while arbitrary shear remains an explicit residual of the canonical TRS projection.

19. **PrintConfig collection delimiters are type-dependent.** Every `coStrings`
    option uses `;`; every other vector option uses `,`. A comma-joined color
    list parses as one color and can silently shrink the engine's filament
    count—the trigger for patch 0075 (see 19d). Web's shared
    `web/src/settings/configSerialization.ts` classifier is used by ConfigIO
    and ProfileLoader; its 27 unique `coStrings` keys are checked against all
    178 generated PrintConfig vector definitions; direct overrides follow it too.

19b. **`coord_t` is `int64_t` but `size_t` is 32-bit on wasm32 — `some_vector.size() - 1` assigned to a `coord_t` underflows to `+4294967295`, not `-1`.** This is the WASM slicer's #1 crash class: `SkeletalTrapezoidation::interpolate` (Arachne) did `for (coord_t next_inset_idx = left.toolpath_locations.size() - 1; next_inset_idx >= 0; …)`. When `left` is an empty beading (thin feature → `bead_count 0` → `compute()` returns empty vectors), `0u - 1` is a 32-bit `0xFFFFFFFF` that **zero-extends** into the signed 64-bit `coord_t` as `+4294967295`, so the loop runs and indexes `toolpath_locations[4294967295]` → `RuntimeError: memory access out of bounds` inside `propagateBeadingsDownward`. On 64-bit builds `size_t` is 64-bit so `0-1` → `-1` and the loop is skipped — which is why native Android/desktop never hit it while the WASM slicer crashed on essentially **every** model with a thin region (3DBenchy, logos). Fix: `coord_t(v.size()) - 1` (cast to signed before subtracting). Shipped as `patches/0074-arachne-32bit-size-underflow-oob.patch`. **When auditing the WASM port for crashes, grep for `.size() - 1` / `.size()-1` feeding a signed `coord_t`/`int` index and any other 32-bit-vs-64-bit width assumptions.** **ENGINE SWITCH (2026-07-05): the WASM slicer now builds from the Snapmaker fork** — `third_party/SnapmakerOrca` (gitignored clone of Snapmaker/OrcaSlicer v2.3.5, FullSpectrum-native since 2.3.3), the SAME source the external slicer container's CLI builds, so web and CLI G-code match at the source level. After editing a libslic3r `.cpp`: `ninja -C third_party/SnapmakerOrca/build-wasm libslic3r`, then relink via `wasm/build_wasm_module_snapmaker.sh`, publish only `wasm/dist/{slic3r.mjs,slic3r.wasm}` and `web/public/slicer/`, and run `npm --prefix wasm run verify:artifacts`; the server image copies `wasm/dist` and `web/dist/slicer` is generated by the web build. Full from-clean rebuild recipe + working-tree snapshot: `wasm/patches/README-snapmaker.md` + `snapmaker-fork-wasm-port.diff` (Emscripten gates, Arachne 0074 fix, `init_filament_option_keys()` ctor fix, `normalize_fdm` null-guard, `append_full_config` gate — the fork shares those bugs with upstream; the 0075 BBS multi-extruder OOB family does NOT exist in the fork's older ToolOrdering). The old upstream-v2.3.2 port (patches 0001-0075 + `wasm/build_wasm_module.sh`) is the retired Android implementation, not the current native baseline; its wasm build assets were reclaimed by `build_native.sh`'s clean (`wasm/patches/wasm-port-tracked-changes.diff` snapshots it if ever needed again). **FullSpectrum project slicing is LIVE in the web engine**: `startSliceProject` + `SlicerClient.sliceProject` slice a loaded FS 3MF as-authored (embedded mixed_filament_definitions, per-part virtual extruders) — PeggyPalette produces 294 layers / 296 tool changes / T0-T3 in ~43 s (Node) and in-browser. `OrcaWorkspace.sliceNow` now captures the live canonical state, serializes the active plate to BBS 3MF through `CanonicalWorkspaceSlicer`, and publishes only a revision/project-hash/asset-hash guarded browser-WASM result. Scene-baked STL and immutable raw-source fallbacks were deleted; configured external slicing requires independently verified engine-provenance attestation on the captured connection generation.

19c. **Do NOT precache the slicer WASM in the PWA service worker — serve `/slicer/` NetworkFirst.** `web/vite.config.ts`'s VitePWA once raised `maximumFileSizeToCacheInBytes` to 20 MB specifically to precache the ~16 MB `slic3r.wasm` cache-first. That pins a stale engine: after a libslic3r fix rebuilds the wasm, the browser's SW keeps serving the OLD binary, so a slice **hangs forever with no progress and no error** on the outdated module (verified 2026-07-03 — node + a headless-browser slice of the fresh wasm both completed in ~13–17 s while the user's SW-controlled session hung). Fix in place: `workbox.globIgnores: ['**/slicer/**']` + a `NetworkFirst` `runtimeCaching` route for `/slicer/` (fresh when online, cached fallback for offline XR). **Gotcha within the gotcha:** in dev (`npm run dev`) VitePWA registers no SW, and dev serves the wasm with `Cache-Control: no-cache`, so dev itself is always fresh — BUT a SW registered by a *prior* `vite preview`/prod visit on the **same localhost origin** keeps controlling the page and serving stale cache, and the dev server won't replace it. If a web slice hangs at 0 % with a fixed wasm on disk, suspect a stale SW first: DevTools → Application → Service Workers → Unregister + Clear storage, then reload (on Galaxy XR Chrome: clear site data / `chrome://serviceworker-internals`). Validate SW behaviour against `vite preview` (which serves `sw.js`), not dev.

19e. **Instantiating the WASM engine costs ~256 MB and ten Web Workers, so nothing may instantiate it speculatively.** The build fixes `-sINITIAL_MEMORY=268435456` and `-sPTHREAD_POOL_SIZE=10`, and the emitted glue preallocates the whole pool inside `addOnPreRun` — so `factory()` does not resolve until a 256 MB **shared** heap is committed and ten Web Workers have loaded the module. Measured cold in Node (no renderer, no scene, no worker realms): **43 MB RSS → 244 MB in 149 ms.** In a browser, add the ten worker realms, and add a *second* full instance whenever a FullSpectrum project slices, because `sliceWorker.ts` builds its own — ~512 MB and ~22 workers in one renderer. `OrcaWorkspace.warmSlicerAfterFirstModel` used to call `slicer.load()` 1.2 s after **every** model import, which put that spike in the renderer already holding the freshly imported model, for an instance the primary (worker) slice route never even uses. Symptom: *"sometimes when I load a model the tab reloads and the model does not load"* — a renderer OOM-kill, which Chrome for Android answers by reloading the tab, discarding the unsaved model. The fix is `SlicerClient.prefetchEngine()`: the ~15 MB download is what actually made a first Slice feel slow, and it warms for free (stream the body, drain it a chunk at a time to commit it to cache, retain nothing, commit no heap). **Never warm an Emscripten module by instantiating it** — warm its bytes. Pinned by `src/slicer/__tests__/engine-prefetch.test.ts`. Note `INITIAL_MEMORY` cannot be lowered from JS: the wasm's imported-memory declaration carries `min=4096 pages`, so a smaller `WebAssembly.Memory` fails to link — changing it means a relink (which needs `third_party/SnapmakerOrca/build-wasm/libslic3r/libslic3r.a`, reclaimed by the last clean). Do NOT shrink `PTHREAD_POOL_SIZE` without device testing either: `sliceProjectSync` blocks the worker thread for the whole slice, so a pool too small to cover every thread libslic3r wants cannot grow and **deadlocks** rather than degrading.

20. **Plate `curr_bed_type` falls back to `default_bed_type`.** In upstream OrcaSlicer (`Plater.cpp:2818` / `PartPlate.cpp`), the UI synchronizes each plate's bed type (`curr_bed_type`) to the printer preset's `default_bed_type`. Machine presets (e.g. Snapmaker U1, Elegoo Centauri) define `default_bed_type` (e.g. `"Textured PEI Plate"`), but omit `curr_bed_type`. When slicing without an explicit plate `curr_bed_type` override, `DynamicPrintConfig::full_print_config()`'s fallback default is `btPC` ("Cool Plate", 35°C for PLA). On printers with textured PEI beds, slicing with Cool Plate yields 35°C bed temperatures and suppresses auto-brim (`brim_width` 0 mm vs 5 mm), resulting in immediate first-layer adhesion failure and spaghetti. In OrcaXR, `Authoring::new` (`orcaxr-archive`), `engine_adapter.cpp` (Android native engine), and `wasm/slic3r_wasm.cpp` (browser WASM engine) synchronize `curr_bed_type` from `default_bed_type` when `curr_bed_type` is absent from the project and plate overrides.
