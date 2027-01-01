# XRBlocks and application surfaces

Maintained technical context from [GEMINI.md](../../GEMINI.md). Read this
when changing the corresponding area; update it in the same commit as behavior.
Code paths below are relative to the repository root. Historical measurements
are fixture-specific evidence, not device-independent performance guarantees.

Plate controls preserve the asynchronous workspace/registry result so busy and
error feedback follows authoritative acknowledgement. XR desk plate rows capture
the displayed revision and invoke `activate_plate` through the registry; the add
button uses the action's declared XR menu route. Rejected XR invocations report a
bounded status and do not produce an unhandled promise rejection. Canonical
selection removal detaches the transform helper, without a second selection edit
from a late plate acknowledgement.

Object/part renames, printability and placement tools now await canonical session
acknowledgements through their named actions. Numeric inputs consume failures;
late replies do not touch disposed surfaces. DOM transform controls and XR drags
own a bounded asynchronous gesture (one dispatched edit plus the latest pending
pose), and release waits for its final acknowledgement. Canonical projections
continue to own rendered geometry; the local transform helper follows input.
Selection changes, replacement gestures, tool changes, UI capture and disposal
cancel pending poses without rolling back committed ones. XR long-press detection
also tracks requested motion so a delayed receipt cannot mistake a drag for a
stationary hold. New measurement picks survive an older alignment reply.
Numeric transforms and DOM/XR drags now invoke the tool action through explicit
`dom-inspector`, `dom-scene` and `xr-scene` registry routes. Every dispatched pose
rechecks availability and receives the actual command acknowledgement through
the result-bearing invocation API. Ordinary buttons/menus retain the boolean
API and use the same gate. Committing a pose does not reactivate the tool, and a
missing action context refuses the edit. DOM lay-on-face invokes its scene route;
its XR scene interaction remains undeclared. Projection records are reconstructed
on each read: XR drag validity compares stable instance IDs and mounted scene
nodes, never record-object membership. A production select/drag/release regression
exercises that path and its undo; it does not qualify physical-device input.

Selected deletion, plate clearing, cut and instance-to-object conversion now
preserve promises through their existing registry actions. Success feedback waits
for acknowledgement; failures propagate through the registry, including operations
whose changes committed before a reply was lost. Late replies cannot touch disposed
transform helpers or replace a newer selection. Cut updates clipboard availability
when its synchronous copy completes, before waiting for deletion, and performs no
late clipboard UI update. Independent object duplication and plate movement have
async controller APIs; these do not add new UI flows. Clone/add-instance/fill-bed
now preserve acknowledgement and failure through their existing DOM/XR registry
surfaces too. Fill keeps one transaction, including batches above the small wire
limit; reported counts and duplicate summaries belong to the captured operation.
Late successful replies do not refresh disposed surfaces or replace newer selection.
Clipboard paste now follows the same acknowledgement-aware route. Copy retains
immutable object/asset captures; stale/failed paste does not restore bytes outside
the command, and its late reply cannot replace a newer clipboard. The local
controller supports paste after reset when the retained material references remain
valid. Missing/conflicting assets or materials fail without partial publication.
The remaining editing families still need their own migration.

## XRBlocks spatial UI contract (load-bearing)

OrcaXR exact-pins **XRBlocks 0.17.0** and **`@pmndrs/uikit` 1.0.74** in
both `web/package.json` and `web/package-lock.json`. Treat the installed XRBlocks
types/source and `web/node_modules/xrblocks/src/addons/uiblocks/SKILL.md` as
the API authority for that version. Then use the version-matched samples and
the official [Spatial UI](https://xrblocks.github.io/docs/manual/UI/),
[UIBlocks](https://xrblocks.github.io/docs/manual/UIBlocks/),
[Inputs](https://xrblocks.github.io/docs/manual/Inputs/), and
[Simulator](https://xrblocks.github.io/docs/manual/Simulator/) manuals for
intent. Generic `@pmndrs/uikit` knowledge and unversioned snippets come last.
The high-level docs already disagree with 0.17.0 on constructors, defaults,
color parsing, and behavior property names, so never guess an API. On upgrade, inspect the new
types/source, rerun XR interaction/performance tests, and update this section.

Choose one UI system for each physical panel:

- Use the core `View` family for simple standalone surfaces: `Panel`,
  `SpatialPanel`, `Grid`/`Row`/`Col`, `ImageView`, `TextView`, pagers,
  scrolling text, and the virtual keyboard. Core views use relative `x`/`y` in
  roughly `[-0.5, 0.5]`, fractional `width`/`height`, scene-depth render order,
  and a centered largest-square local coordinate system exposed through
  `aspectRatio`, `rangeX`, and `rangeY`. Let the parent run
  `updateLayoutsBFS()` after structural/layout changes.
- Use the `uiblocks` addon for production application cards that need nested
  flex layout, padding/gaps, strokes, gradients, rounded corners, shadows,
  images, icons, or rich interaction. **Never mix core `Panel`/`SpatialPanel`
  children with `UIPanel`/`UICard` children on the same physical surface.** A
  core pager or keyboard must be its own spatial panel.

Core `TextButton`/`IconButton` use `onTriggered` across mouse, controller, and
pinch. The separate `xrblocks/addons/virtualkeyboard/Keyboard.js` panel exposes
`onTextChanged`, `onEnterPressed`, and `setText`; its 1.0 m × 0.555 m default at
`(0, 1.2, -1)` is a starting pose to requalify for OrcaXR, not a fixed layout.

UIBlocks initialization is all-or-nothing: call `options.enableUI()`, call
`options.uikit.enable(uikit)`, and set
`xb.core.input.raycaster.sortFunction = raycastSortFunction` during script
initialization. Missing any one commonly produces visible but non-interactive
UI. `UICore.createCard()` registers the card and adds it to the owning script;
do not add it to the scene a second time. `unregister()` and `clear()` remove
and dispose cards, so use them only when destruction is intended.

Build each independently positioned spatial surface as **one `UICard` pivot**
with nested `UIPanel`s; do not make every visual section a separate card.
Always specify the card's physical `sizeX`/`sizeY` in metres and `pixelSize` in
metres per layout pixel—0.17.0 defaults differ from published guidance. Set an
explicit flex direction, alignment, padding/gap, and child sizing; use
`width: 'auto'` plus `alignItems: 'center'` for centered shrink-wrapped content
when appropriate. Do not use large Z offsets for hierarchy: use stroke/shadow/
contrast and only a tiny measured offset (about 0.001 m) to resolve real
z-fighting.

Use the exact 0.17.0 construction and mutation APIs:

- `new UIPanel(options)`, `new UIText(text, options)`,
  `new UIIcon(iconName, options)`, and `new UIImage(src, options)`.
- There is no built-in button class. Compose a `UIPanel` with text/icon,
  `onClick`, and explicit default/hover/pressed/disabled/selected/focus states.
  The pinned callback is `() => void`; do not depend on returning a boolean to
  consume an event.
- Change live state with signal-aware methods such as `setFillColor`,
  `setStrokeColor`, `setStrokeWidth`, `setCornerRadius`, `setProperties`,
  `setText`, and `setColor`. Direct assignments such as `.fillColor`, `.color`,
  or `.opacity` are neither the typed nor reliably reactive API.
- Product composites must construct `UIPanel`/`UIImage` and mutate their signals through the
  exact-typed `XrUiAdapter`; do not reintroduce `Record<string, unknown>` constructor bags or casts
  in workspace presentation code. Handles invalidate callbacks before their owning card tears down.
- UIBlocks uses `fillColor`, `strokeWidth`, `strokeColor`, and `cornerRadius`,
  not CSS-like `backgroundColor`, `borderWidth`, `borderColor`, or
  `borderRadius`. Prefer portable `#RRGGBB` plus explicit opacity; use alpha hex
  only where the pinned parser is covered by a test. Avoid `rgba()`/`hsla()`.
- `UIIcon` loads Material Symbols from a CDN in 0.17.0. Core product UI must
  instead use bundled, pure-white SVGs through `UIImage` (or a verified local
  icon wrapper) so icons work offline, under CSP, and without runtime tracking
  or layout shifts.

The 0.17.0 behavior names and units are exact: `HeadLeashBehavior` takes
`offset: THREE.Vector3` plus optional `posLerp`/`rotLerp`; `BillboardBehavior`
takes `mode: 'cylindrical' | 'spherical'` and optional `lerpFactor`;
`ManipulationBehavior` takes `draggable`, `faceCamera`,
`manipulationMargin`/`manipulationCornerRadius` in layout pixels;
`ObjectAnchorBehavior` takes a target, pose mode, and offsets; and
`ToggleAnimationBehavior` takes scale animations plus duration in seconds.
Properties seen in older examples such as `constrainToCameraY`, `distance`,
`heightOffset`, or `lerpSpeed` are invalid for the pinned version. Use gentle
head leash only for user-critical HUDs, cylindrical billboard for stable
world panels, and a deliberate header/frame as the manipulation grab target.
Do not combine pose anchoring with billboarding, or head leash with another
rotation-owning behavior; they write the same transform each frame.

Design for spatial comfort and inclusion, not a flat desktop UI in 3D:

- Derive placement from `xb.user.height`, `xb.user.panelDistance`, and the
  safe-space radius. Keep primary controls around eye/chest height and within
  comfortable arm/ray reach; start body text near 20–28 layout px at roughly
  1.5–1.75 m only as a testable baseline, never as a universal constant.
- Use a small token system for `pixelSize`, type scale, spacing, corner shape,
  depth, and a restrained palette. Passthrough surfaces need sufficiently
  opaque text backplates, contrast at both ends of every gradient, and
  stroke/shadow separation. Never communicate state by color alone.
- Keep motion short and purposeful (about 0.2 s is a starting point), provide
  visible hover/press/selection feedback, avoid repeated head-locked motion,
  and add OrcaXR-owned reduced-motion behavior because XRBlocks does not supply
  the product policy.
- Every flow must work with simulator mouse, tracked-controller rays, hands,
  and Android XR gaze/select where available. Validate hit ordering, occlusion,
  scroll/pager behavior, modal focus, cancel/back, destructive confirmation,
  tooltips, text entry, and the virtual keyboard on a real headset. XRBlocks'
  simulator abstracts input but does **not** emulate the WebXR API.
- UIBlocks has no stable semantic buttons, fields, dialogs, focus order, ARIA/
  screen-reader bridge, or proven XR scrolling primitive. OrcaXR must own those
  composites and metadata, keep a complete accessible DOM counterpart, and use
  paging/search/disclosure until scrolling is proven with ray and hand input.
  Never use `window.prompt()` in XR or cycle an unknown choice on each pinch;
  open an explicit labelled list/dialog with confirm, cancel, and keyboard.

`UICard` is itself an XRBlocks script. The scene `ScriptsManager` is the sole
per-frame update owner; never restore a manual `UICard.update()` loop. Core is
the sole scene-gesture dispatcher; do not add another `selectstart`/`selectend`
manipulation path. The only native `XRSession` `select` exception is
`OrcaWorkspace`'s synchronous file-picker activation listener; it is lifecycle-
disposed and must never manipulate the scene. Its idempotent `dispose()` also
removes the sole capability subscription, window/canvas/XR listeners, controls,
cards, and owned GPU resources. A gesture starting beneath any `UICard` stays
suppressed through release for that controller; controllers remain independent.
XRBlocks' recursive raycaster does not honor `Object3D.visible`: each application
card prunes ray traversal while hidden, and uses UIKit `display: 'none'` so child
shader layers also stop participating in hand-touch bounds work. Hidden scripts
still need measured update costs; visibility alone does not unregister them.
Menu and keyboard transitions redraw their overlay, preserving the cockpit's
nodes and any other controller's held target. The menu bar remains mounted across
canonical refreshes unless its section labels change. Dropdown placement resolves
the current title node: a detached title reports an origin-relative pose and can
put the menu behind the operator. Inspector changes redraw the inspector and
overlay; ordinary status changes update existing nodes.
P10.10 still requires counters, repeated lifecycle leak checks, and Galaxy XR qualification.


## Web UI UX gotchas

- **Adopting a printer's filaments must move the bound preset, not just canonical state.** On a catalog-driven profile the *filament preset* bound to each head is what declares the material preflight checks a slice against (`ProfilePreflightConstraints` reads `filament_type` from `target.filamentProfiles[toolId]`), and `applyLiveSlicingConfiguration` rebuilds canonical filaments from the live palette plus those presets. A sync that wrote only canonical `material`/`config.filament_type` therefore produced two contradictory answers — the machine's own PLA came back as "PLA is not supported on tool 1" — and the next profile touch reverted the sync outright. `adoptPrinterFilamentPresets` re-points each reported tool at a compatible preset that declares that material and adopts the reported colour into the palette; a material with no compatible preset for the active printer/process is named in the status rather than silently left mismatched. An imported project is exempt: its embedded filament configuration is its own preflight authority. **Which preset it moves to is decided by vendor, type, and grade together** (`src/slicer/filamentPresetMatch.ts`). The machine reports three separate facts — `filament_vendor`, `filament_type`, `filament_sub_type` — and only the type is a slicer material; matching on the type alone took whichever preset the corpus listed first, which is how four heads of Snapmaker PLA Matte came back as four rows of Generic PLA. The grade is **not** a config key anywhere upstream: it lives only in the preset name, so it is parsed back out of the name *word-wise* — a prefix test reads `Snapmaker PLA-CF`'s grade as `-CF` and would offer carbon fibre as though it were plain PLA. Ranking is vendor, then exact grade (an unreported grade prefers the plain preset over any grade), then shortest name, so corpus order never decides. A preset that contradicts nothing the machine reported is kept: an unreported grade must not drag a deliberate Silk choice back to the plain preset. `filament_vendor` is deliberately **not** in `SAFE_KEYS` — it reaches the matcher as `SlicerProfile.filamentVendor`, so what a slice consumes is unchanged. Adoption stays operator-triggered (Sync Filaments From Printer): connecting must not silently rewrite a deliberately different spool choice, least of all mid-send.

- **The XR tool rail is the toolbar, whole, and every button is labelled.** It
  draws every `xr-toolbar` action in `XR_RAIL_GROUPS` order — three columns of
  58 mm targets in a 0.21 m rail — and anything no group claims is appended
  under "More", so a new toolbar action reaches the rail without an edit and the
  failure mode is an untidy rail rather than a missing tool. Two earlier rails
  were wrong in opposite directions: one mirrored the desktop toolbar and
  overflowed to the floor at 64 px per tile, the other allowed seven ids and
  pushed three of the four `PAINT_TOOL_CHANNELS` two presses further away than
  the fourth. **Icon-only is not an option**: at 0.9 m an unlabelled glyph is
  ~1.5° of arc and "seam paint" and "fuzzy skin" are indistinguishable. The
  active tool's own bounded numbers and the filament palette are drawn on the
  rail beside it, not in a panel three presses away. `tool_face_detector`
  (Auto-Orient), `tool_cut` (`cut_configure`, `cut_apply`, `cut_cancel`), and
  `variable_layer_height` are XR-reachable on `xr-toolbar`/`xr-inspector` across
  both WebXR (`XrToolRail.ts`) and Android XR (`SpatialToolRail.kt`), with inline
  bounded controls (plane Z height, cut-to-objects/parts, place-on-cut, keep
  upper/lower, adaptive quality, smooth radius) and `SceneGestureGuard` modal
  blocking during active cut/layer-height sessions; `tool_hollow` remains
  explicitly `unavailable` because `GLGizmoHollow` is SLA-only in pinned
  Snapmaker OrcaSlicer `v2.3.5`. On Android XR, `SpatialCockpit` arranges four
  ergonomic spatial anchors (`SpatialMenuBar`, `SpatialToolRail`, 3-tab
  `SpatialInspector`, `SpatialPreviewScrubber`, plus an optional `modalSheet`)
  with `suppressPointerPassThrough()` and a `58.dp` touch/pinch floor. Hidden
  cards are not automatically free; avoid rebuilding them and use the measured
  single-owner lifecycle in the XRBlocks contract above rather than a manual
  `UICard.update` loop.

- **A layer's height comes from its extrusions, not from the maximum Z in the layer.** `GcodeInspectionModel.buildLayerIndex` used to take the max Z over every record, so a retraction Z-hop on a travel overstated the layer by the hop (a 3.45 mm layer reported 3.85 mm) and anything authored against it landed at a height the printer never prints at. Related: an event marker (`;PAUSE_PRINT`, `;CUSTOM_GCODE`) is emitted *before* the Z move that follows a layer change, so the record's own Z belongs to the previous layer — locate events by `tick.layer` and read that layer's Z, never `tick.zMm`.
- **Layer events must be projected into `Metadata/custom_gcode_per_layer.xml` or they never reach the slicer.** `state.customGcode` entries with a `layerEvent` are written by `bbsCore.ts` (and Rust `orcaxr-archive`) with the engine's own numeric `type` codes (`ColorChange`=0, `PausePrint`=1, `ToolChange`=2, `Template`=3, `Custom`=4) plus the legacy `gcode` attribute pre-2.3 readers key off, and read back on import (including legacy plateless `<custom_gcodes_per_layer>` files, which map to plate 1). Store the event's `top_z`, never a layer index — the engine resolves the height against the layers it produced, and a layer-height change would otherwise silently move the event. Plate `<mode>` is emitted as `MultiAsSingle` when any `ToolChange` event is present (or when `ColorChange` targets a single-extruder plate on a multi-filament printer), `SingleExtruder` for 1-filament `ColorChange` plates, and `MultiExtruder` otherwise so `libslic3r`'s `ToolOrdering` honors both `ToolChange` layer filament swaps and `ColorChange` events. Plate-level `ToolChange`/`ColorChange` bands are also projected via `RenderPlate.colorBands` (up to 32 Z-bands with resolved `filamentId`) to render live horizontal colour bands (and live color-remap previews) in both the Android Filament and Web Three.js workspace viewports, and are discovered and atomically remapped by Change Model Colors (`model_color_usage` / `RemapModelColorsCommand`) and Recreate Model Colors across `project`, `plate`, and full-plate `objects` scopes (while partial-plate object selections leave plate-wide events untouched and surface `referencedByLayerEventCount`).
- **BBS `project_settings.config` is string-valued, and its filament options are vectors — both are load-bearing.** `ConfigBase::load_from_json` accepts strings and arrays of strings only: one numeric element (we used to write `nozzle_diameter` as numbers) makes the engine drop that option entirely and fall back to its default. Worse, `num_extruders` comes from `filament_diameter.size()`, and `region_config_from_model_volume` clamps every per-object `extruder` above that count back to 1 — so a scalar `filament_diameter` turns a correctly assigned multicolor plate into a silent single-tool print with no error anywhere. `web/src/project/serialization/bbsCore.ts` therefore stringifies every value and expands every key in `FILAMENT_VECTOR_KEYS` (ported from the pinned `Preset::filament_options()`) to one entry per physical filament. Symptom to recognize: the saved 3MF has `extruder=2` on the object, the slice succeeds, and the G-code contains only `T0`.
- **Unnamed tool slots inherit the chosen filament.** `PresetGraph.resolveSelection` fills a slot the request never named from slot 0 unless the printer declares a per-slot `default_filament_profile`. Without that, a four-tool U1 came up as PLA + three Generic ABS, and the first two-colour slice failed on the engine's "large difference of temperature" check before any of the multicolor path ran.
- **The Emscripten build emits the full `CONFIG_BLOCK` again.** The old `#ifdef __EMSCRIPTEN__` skip of `append_full_config` predated `fixup_enum_keys_map()`; with it in place the dump is safe, and without it web artifacts carried no `filament_colour`/`filament_type`, which the send-time mapping and G-code re-import both need. Rebuild path: edit the fork tree, `ninja -C third_party/SnapmakerOrca/build-wasm libslic3r`, `wasm/build_wasm_module_snapmaker.sh`, copy `wasm/dist/*` to `web/public/slicer/`, refresh `wasm/artifact-provenance.json` (with its adjacent copies) and the pin in `web/src/slicer/pinnedEngineProvenance.ts`, then regenerate `wasm/patches/snapmaker-fork-wasm-port.diff` commit-to-commit (see [slicing](slicing.md)).
- **A setting is not editable at every scope, and the scopes do not layer the way the UI nests them.** `tools/settings-schema/generate-scopes.mjs` reads the rules from the pinned engine into `web/src/settings/generated/settingScopes.ts`: a plate may override exactly eight keys, an object 242, a part 123, a height range 124, and a project the whole FFF option universe. `region_config_from_model_volume` applies the object's config, then the part's, then the height range's — so **a height range outranks the part it cuts through**, the opposite of the visual nesting. Use `npm --prefix web run settings:scopes` to regenerate and `settings:verify` (which runs `--check`) in gates; never hand-edit the generated table. Storing a key at a scope the engine does not read it from is not a weaker setting, it is a value with no effect, so authoring refuses it while reading preserves it (a plate's `locked`, an imported object's `extruder`) to keep 3MF round-trips lossless.
- **A viewport click selects an *instance*, and a filament assignment resolves it to the object.** Upstream has no
  per-copy filament — every copy of a `ModelObject` prints from that object's assignment — so
  `getFilamentAssignmentSnapshot` normalises an `instance` ref to its owning object before resolving scope. Without
  that, clicking a model in the 3D view produced "0 assignable scopes" and the whole click-then-pick flow was dead.
  Normalising at the snapshot boundary (not in the command) is what also collapses a multi-copy selection into the one
  scope it really is. A `plate` ref stays unassignable.
- **`SelectionFilamentBar` is a second surface for `objects_assign_filament`, never a second assignment path.** The
  viewport bar and the inspector's `FilamentAssignmentSelector` read the same revision-guarded snapshot and invoke the
  same registry action; the bar simply drops the confirming press, because "make this one blue" is not a deliberation.
  The XR half lives on the Device page's profile rows (`refreshXrSelectionFilaments`) and goes through the same
  action on `xr-inspector`. If a third surface is ever needed, give it the snapshot and the action — do not add a command.
- **Multi-extruder filament selectors:** When the selected printer profile has multiple extruders (e.g., Snapmaker U1), the UI generates individual filament dropdowns for each extruder head (H-1, H-2, etc.). The global `sel-filament` dropdown MUST be hidden in this state (`display: 'none'`) to avoid redundancy and user confusion. Do not reintroduce a visible global filament dropdown alongside the per-head dropdowns.
- **Deleting extra (`A-n`) physical filament slots uses `RemovePhysicalFilament` (`Command::RemovePhysicalFilament`).** Unlike `UpdatePrinter` (which replaces the entire physical filament list and regenerates filament IDs), `RemovePhysicalFilament` removes a single physical slot while preserving every surviving physical filament's exact ID, re-indexing `toolId`s `0..N-2`, shifting surviving `layerEvent.toolIndex`, clamping `printer.toolCount`, trimming `filament_colour`/`extruder_colour`/`filament_type`, and atomically remapping all references (objects, volumes, layer ranges, paint, wipe tower, layer events, and mixed recipes) when `replacementFilamentId` is supplied. On Android, `Del` is active on extra `A-n` slots in both authored and catalog-profile modes whenever more than one slot exists: unused slots delete immediately, while in-use slots open `RemoveFilamentDialog` pre-selecting the closest ΔE2000 available head. On Web, `removeAuxiliaryFilamentSlot` routes through the same canonical command (auto-selecting the closest ΔE2000 head when in use).
- **Clearance-Checked Short Prime Tower UI & 3D Envelope:** Web DOM (`SupportInterfacePanel.ts` + `shortPrimeTowerCopy.ts`), WebXR (`XrSettingsPanel.ts`), Android 2D/Foldable (`ProcessSettingsCard.kt` + `ShortPrimeTowerSection.kt`), and Android XR (`SpatialInspector.kt`, `58.dp` target floor) expose the synchronized **"Short Prime Tower (No Sparse Layers)"** switch, Easy-Release shortcut chip, 3-part unavailable diagnostic card, CUJ 4 preflight actions (`autoPlaceShortTower`, `disableShortTower`, `reveal`), and CUJ 5 post-slice verification recovery actions (**Try Another Corner & Re-Slice**, **Show Collision**, **Use Full-Height Prime Tower**). Both Three.js (`OrcaWorkspace.ts::rebuildWipeTowerGhost`) and Filament (`WipeTowerGhost.kt`) render `WipeTowerGhost.shortTowerEnvelope` (shroud wireframe, CoreXY gantry Y-band, and collision witness marker). All UI strings avoid middle-dot `·` so pseudo-localization round-trips cleanly.
- **The web profile corpus is a verified pinned overlay, not an editable copy.** `npm --prefix web run profiles:verify` requires `third_party/SnapmakerOrca` HEAD `761718a5eaf6f52b818af236653f3807d091a613`, proves every same-path Snapmaker/Elegoo profile byte-identical to that Git tree, checks the imported inheritance closure, SHA-256-locks OrcaXR-only target adaptations in `web/scripts/profile-overlays.lock.json`, and verifies deterministic `catalog.json` ordering. Use `profiles:sync` deliberately after reviewing source/profile changes; never hand-edit a mirrored leaf or describe the local Elegoo adaptations as upstream-pinned. The calibration catalog is likewise generated from exact pinned Git blobs: use `calibration:verify` in normal gates and `calibration:sync` only after reviewing upstream source/resource or local-binding changes; never hand-edit its generated JSON. **What ships is the vendor bundle's registered set, not the whole upstream directory:** `resources/profiles/<Vendor>.json`'s `machine_list` / `process_list` / `filament_list` is the authority on which leaves the official slicer actually shows — the tree also holds unregistered ` copy`/`_old`/experiment leaves that must stay out. Every Snapmaker U1 and Elegoo CC leaf that bundle registers is now vendored, so the picker matches the official slicer per nozzle. Preset compatibility is **nozzle-scoped by exact `compatible_printers` lists**: a filament preset named `@U1 0.6 nozzle` reaches only the 0.6 mm machine, so adding a process preset for a nozzle whose filament family is missing leaves that variant listed-but-unsliceable and raises `no-compatible-filament` errors in `ProfileCatalog.diagnostics`. Add the whole nozzle family or none of it; `profile-loader.test.ts` holds the corpus to zero error diagnostics.
21. **`normalize_fdm()` crashes with a null-deref when traversing the component graph if no options are set.** Patch `0076-normalize-fdm-null-deref.patch` fixes this for the server backend.


- Bounded preview windows expose Previous/Next moves in the inspector, viewport
  scrubber and XR scrubber through `preview_configure`. Keep XR narrowing/paging
  controls visible for a retained session even when its current window has no
  drawable moves or lacks mode metadata; otherwise an empty chunk strands the
  viewer. UI mode follows a loading or retained inspection session, independently
  of drawable geometry. Reselecting Preview preserves pending parsing; Prepare
  cancels it through the registry in DOM and XR. Closing a standalone preview
  requires neither a loaded model nor a published slice, while export/send keep
  their exact artifact prerequisites. Closing the session hides the surface;
  canonical invalidation also clears retained, non-drawable slice previews.
- **Floating Workspace Printer Drawer (`WorkspacePrinterDrawer`) reuses single-owner printer surfaces via `printer_show_status`.** On Web DOM, `WorkspacePrinterDrawer.ts` reparents the single existing `#printer-camera-host` and `#printer-job-host` subtrees from `#page-device` into a trailing-edge overlay (`pointer-events: auto`, logical CSS properties) on `prepare`/`preview` and restores them to `#page-device` on close, tab switch (`WorkspaceViews.subscribe`), `pagehide`, or `SurfaceLifecycle` disposal so only one `PrinterCameraPanel` instance and `AbortController` exist. On Android 2D/Foldable, `PrinterMonitorBody` (shared with `SpatialPrinterMonitor`) renders inside a floating `Alignment.TopEnd` overlay in `MainActivity.WorkWithPrinterDrawer` without reparenting `Work(...)` / `FilamentScene` / `PreviewRenderer`; `DeviceConfirmationDialogs` is hosted once at `MainActivity` root beside `SendDialog`; `DeviceModel.cancelCameraFrame()` (`CameraFetchCoordinator`) cancels in-flight Direct and Transport camera snapshots immediately from `CameraTab` `DisposableEffect` and `ON_PAUSE`.
- **Wall-clock estimated print finish time stays in host presentation helpers (`PrintFinishTime.ts` / `PrintFinishTime.kt`) so `orcaxr-printer::summary` remains timezone- and locale-independent.** Finish estimates appear across Web (`PrintJobPanel`, `PrinterStatusBar`) and Android (`DeviceScreen` / `WorkspacePrinterDrawer` / `SpatialPrinterMonitor` via `Connection` and `PrintSendService` Live Updates) only while `state == printing`, `!stale`, `elapsed >= 60 s`, and `0.01 <= progress < 1.0`, honoring local timezone and 12/24-hour clock preference with `Tomorrow` and multi-day date rollovers.
- **Change Model Colors (`model_remap_colors`) cross-surface UI & live non-destructive preview:** Registered under `group: 'filament'`, `disclosure: 'toolbar'`, `menuSection: 'tools'`, `context: ['object']`, enabled when `modelCount > 0 && mode === 'prepare'`, supported across Web DOM, WebXR, Android 2D, and Android XR. Headless controllers (`ChangeModelColorsController.ts` on Web, `ChangeModelColorsDraft.kt` on Android) drive non-blocking surfaces: Web DOM mounts `ChangeModelColorsPanel` in `#change-model-colors-host`; WebXR renders pure `XrChangeModelColorsPanel` (`XrUiAdapter`, explicit Prev/Next paging, 3 rows/page, zero scroll containers, ≥ 58 mm hit targets) inside `XrLayout`'s existing `inspector` surface (`'change-colors'`); Android hosts `ChangeModelColorsSheet` in `StudioShell`'s `sidePanelSlot` on foldable/tablet postures, in `OverlaySlot` (non-modal, no full-screen scrim) on phones, and inside `SpatialCockpit`'s Right `SpatialInspector` slot on Android XR (`SpatialTabletopPreview` stays commit-only while `SpatialMainPanel` renders live Filament preview). Live 3D preview uses bounded disposable `previewMaterials` (max 64) + in-place `PaintOverlayRegistry` vertex re-tinting on Three.js (never mutating `filamentMaterials`, `assertProjectionCurrent`, or `PlateThumbnailRenderer`) and `SceneSync.setColorRemapPreview` + `ScenePaint` nullable `stateIds` on `"project-scene"` on Android (mutually exclusive with Printability Heatmap in `FilamentScene`). Android MCP `remap_filaments` stays headless (`model`/`selected`/`active_plate`/`project`/`palette`, `allowMerge`, exact disjoint counts, sanitized ≤ 400-token `virtual_filaments` aliases) while `VoiceAssistantController` hands off ambiguity/lossy-merge/stale outcomes to pre-filled `ChangeModelColorsSheet`.
- **Easy-Release Support Interface (`support_interface_apply` / `support_interface_clear`) cross-surface UI & explicit spool adoption:** Registered under `group: 'slice'`, `disclosure: 'inspector'`, surfaces `['dom', 'xr', 'android']` (`support_interface_clear` stays always enabled so `UnsupportedHardwareConflict` can always be cleared). Passive Moonraker slot snapshots evaluate candidates read-only without mutating `ProjectState`; clicking Easy-Release or a printer spool chip runs a coalesced `2500 ms` click-time verification fetch (checked against printer-session generation) and executes the Rust-planned atomic batch (prepending catalog-attested `SyncPhysicalFilaments` for an operator-clicked unsynced printer spool so Undo reverts the spool adoption + support settings + prime tower in one step). Web DOM mounts `SupportInterfacePanel` (`#support-interface-host` inside `#card-process`, logical RTL CSS, plain-language copy with zero raw `libslic3r` keys); WebXR renders the shared Quick Supports 3-mode section inside `XrSettingsPanel`; Android shares `SupportInterfaceSection` across 2D/foldable `ProcessSettingsCard` and Android XR `SpatialInspector` (`XrSpatialTokens.MinTouchTarget`), and blocks pre-slice on active `Conflict` with one-click repair buttons (`Fix now`, `Disable raft`, `Disable wave overhangs`, `Switch to Standard`).
- **Live 3D Print Twin, Growth Video Export & Offline Demo U1 cross-surface UX (Waves 4–5):**
  - Android generalizes `PreviewViewport`/`PreviewRenderer` into `ToolpathViewport`/`ToolpathRenderer` (`ToolpathViewportMode { Preview, LiveTwin }`, `setMode()` detaching inactive layers + `engine.flushAndWait()`) and hoists `toolpathViewport = movableContentOf(...)` in `StudioShell` across all 4 fold postures (keeping compact `Flat` `nav_device && liveTwinActive` inside a single unbranched `Column` across IME changes). `SpatialCockpit` swaps `SpatialMainPanel` into Live Twin with a bottom `Orbiter` Time Machine scrubber and tears down on tab switch; `SpatialTabletopPreview` stays strictly read-only.
  - Web renders `LiveTwinSurface.ts` as a Three.js sibling layer over the shared `WebGLRenderer` (256-entry sRGB -> linear LUT with `a = 1.0`, bed-centered `Rx(-90°) * S(0.001) * T(-bedCenterXMm, -bedCenterYMm, 0)`, `raycast = () => {}` preserved on static toolpaths) and `XrLiveTwin.ts` on WebXR at 1:1 metric scale.
  - `preview_export_growth_video` (`INSPECTOR_MIRRORED`, `xrUnsupportedReason` on WebXR, `AppActions.PREVIEW` routed directly to `PreviewModel` on Android) exports portrait 30 fps growth videos (`1072×1344` / `720×896`) via Android 12+ `ToolpathVideoExporter` (`MediaStore` `Movies/OrcaXR` + Share Sheet) and Web `ToolpathVideoExport.ts` (`MediaRecorder` MP4/WebM).
  - `printer_try_demo` (`INSPECTOR_MIRRORED`, `demoMode` flag gating `send_to_printer` and `printer_toggle_follow`) displays a persistent `DEMO MODE (Simulated U1)` banner with an **Exit Demo** button across Web DOM (`PrinterStatusBar`), WebXR (`XrDeviceWorkspace`), Android 2D/Foldable (`DeviceScreen`), and Android XR (`SpatialPrinterMonitor`).
