// The Android app's design tokens, generated from web/src/ui/tokens.ts:
// the Android 2D/foldable studio themes (`studioThemes`), studio radii
// (`studioRadius`), 10-role type ramp (`studioType`), alpha-over-backdrop XR
// spatial palette (`xrSpatialTheme`, `xrSpatialContrastPairs`), shared spacing,
// families and motion (`tokens`), WCAG AA contrast pairs (`domContrastPairs`),
// the theme switch's icon (web/public/icons/material), and the glyphs of the
// catalogue actions the app shows (web/src/actions through web/src/ui/icons.ts).
// Check mode by default; `--write` regenerates.
//
// Outputs:
//   android/app/src/main/java/dev/orcaxr/nativeapp/theme/OrcaTokens.kt
//     studio light/dark colour roles, viewport wash, plate, radii, spacing,
//     type ramp, families, motion, contrast pairs, and xrSpatial palette;
//   android/app/src/main/res/values{,-night}/orca_colors.xml
//     the window's background before Compose draws, per system theme;
//   android/app/src/main/res/drawable/ic_theme_dark.xml
//     the theme switch icon (`dark_mode` Material symbol);
//   android/app/src/main/java/dev/orcaxr/nativeapp/theme/OrcaActionGlyphs.kt
//   android/app/src/main/res/drawable/ic_symbol_*.xml
//     action glyphs + UI-only shell symbols (`ANDROID_UI_SYMBOLS`).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import {
  CONTRAST_MINIMUM,
  domContrastPairs,
  studioRadius,
  studioThemes,
  studioType,
  tokens,
  xrSpatialContrastPairs,
  xrSpatialTheme,
} from "../../web/src/ui/tokens.ts";
import { buildRegistry } from "../../web/src/actions/catalog.ts";
import { ariaShortcutValue } from "../../web/src/actions/ShortcutCatalog.ts";
import { hasIcon, icon } from "../../web/src/ui/icons.ts";
import { shortcutHint } from "../../web/src/ui/dom/DomShell.ts";

const root = new URL("../../", import.meta.url);
const at = (relative) => new URL(relative, root);
const read = (relative) => readFileSync(at(relative), "utf8");

const arguments_ = process.argv.slice(2);
const write = arguments_.includes("--write");
const unknown = arguments_.filter((argument) => argument !== "--write");
if (unknown.length > 0)
  throw new Error(`Unknown arguments: ${unknown.join(", ")}`);

const GENERATOR = "tools/cross-platform/android-tokens.mjs";
const KOTLIN =
  "android/app/src/main/java/dev/orcaxr/nativeapp/theme/OrcaTokens.kt";
const RES = "android/app/src/main/res";
const ICON = "web/public/icons/material/dark_mode.svg";
const GLYPHS =
  "android/app/src/main/java/dev/orcaxr/nativeapp/theme/OrcaActionGlyphs.kt";
const SYMBOLS = "web/public/icons/material";

// The catalogue actions the app performs and shows with a glyph (generated in
// catalogue order). `AppActionsTest` holds the app's own list to this one.
const APP_ACTIONS = [
  "file_recover_project", "file_download_recovery", "file_discard_recovery", "file_new_project", "file_open_project",
  "file_open_recent", "file_import_model", "file_import_config", "file_import_zip", "file_save_project",
  "file_save_project_as", "file_export_gcode", "file_export_all_plates", "file_export_stl", "file_export_all_stls",
  "file_export_3mf", "file_export_config", "file_export_obj", "file_open_gcode", "file_export_logs",
  "edit_undo", "edit_redo", "edit_cut", "edit_copy", "edit_paste",
  "edit_duplicate", "edit_delete_selected", "edit_delete_all", "edit_select_all", "edit_deselect_all",
  "objects_select", "objects_rename", "objects_reveal", "objects_assign_filament", "filament_remap", "model_remap_colors",
  "objects_convert_volume_role", "layer_event_mutate", "objects_edit_layer_range", "view_camera_default", "view_camera_top",
  "view_camera_front", "view_camera_left", "view_camera_right", "view_camera_rear", "view_camera_bottom",
  "view_perspective_toggle", "view_auto_perspective", "view_show_labels", "view_show_overhang", "view_show_wireframe", "view_show_navigator",
  "view_show_outline", "view_show_printable_box", "load_model_from_path", "tool_move", "tool_rotate",
  "tool_scale", "tool_lay_on_face", "tool_paint", "add_instance", "instance_to_object",
  "fill_bed_with_instances", "mirror_x", "mirror_y", "mirror_z", "reset_rotation",
  "reset_scale", "center_on_plate", "toggle_printable", "scale_to_fit_volume", "drop_to_bed",
  "delete_models", "add_handy_model", "add_primitive_cube", "add_primitive_cylinder", "add_primitive_sphere",
  "add_primitive_cone", "add_primitive_disc", "add_primitive_torus", "add_calibration_tower", "add_calibration_cube", "add_wave_calibration_coupon",
  "repair_model", "simplify_model", "simplify_preview", "simplify_apply", "simplify_cancel",
  "mesh_boolean_union", "add_plate", "activate_plate", "delete_plate", "rename_plate",
  "reorder_plates", "set_plate_printable", "mesh_boolean_subtract", "paint_select_filament_1", "paint_select_filament_2",
  "paint_select_filament_3", "paint_select_filament_4", "paint_select_filament_5", "paint_select_filament_6", "paint_select_filament_7",
  "paint_select_filament_8", "paint_select_filament_9", "paint_configure", "paint_smart_configure", "paint_smart_request",
  "paint_smart_apply", "paint_smart_cancel", "paint_erase_all", "mesh_boolean_intersection", "arrange_all",
  "duplicate_plate", "split_to_objects", "split_to_parts", "tool_cut", "tool_support_paint",
  "tool_seam_paint", "tool_fuzzy_skin", "tool_smart_paint", "tool_smart_paint_image", "tool_brim_ears",
  "brim_ears_configure", "brim_ears_remove", "brim_ears_auto", "brim_ears_clear", "add_emboss",
  "emboss_load_font", "emboss_configure", "emboss_apply", "tool_measure", "measure_clear",
  "tool_assembly", "assembly_explode", "assembly_align", "tool_face_detector", "tool_svg",
  "svg_load_drawing", "svg_configure", "svg_apply", "add_modifier", "add_support_enforcer",
  "add_support_blocker", "add_height_range", "set_negative_part", "variable_layer_height", "slice_active_plate",
  "slice_all_plates", "slice_cancel", "toggle_preview", "save_gcode_to_downloads", "save_all_plate_gcode",
  "view_open_gcode", "preview_configure", "preview_export_growth_video", "send_to_printer", "calib_temperature", "calib_flow_pass1",
  "calib_flow_pass2", "calib_flow_yolo", "calib_flow_yolo_perfectionist", "calib_pressure_advance", "calib_retraction",
  "calib_max_flow", "calib_vfa", "calib_tolerance", "calib_junction_deviation", "calib_input_shaping_frequency",
  "calib_input_shaping_damping", "calib_view_history", "calib_record_result", "calib_compare_results", "calib_rerun_result",
  "calib_apply_result", "calib_delete_result", "calib_choose", "calib_configure", "calib_reset_parameters",
  "calib_place_geometry", "calib_sweep_export", "calib_session_discard", "calib_session_keep", "calib_export_history",
  "filament_virtual_mutate", "settings_apply_project", "settings_apply_scoped", "add_magnet", "auto_place_wipe",
  "support_interface_apply", "support_interface_clear",
  "short_prime_tower_apply", "short_prime_tower_disable",
  "scan_network", "printer_test_connection", "printer_inspect_filaments", "printer_pause_print", "printer_resume_print",
  "printer_cancel_print", "printer_emergency_stop", "printer_firmware_restart", "printer_toggle_light", "printer_pause_after_layer", "printer_toggle_follow", "printer_open_live_twin", "printer_try_demo", "printer_browse_storage", "printer_print_stored_file", "printer_preview_stored_file",
  "printer_rename_stored_file", "printer_download_stored_file", "printer_delete_stored_file", "printer_console_send", "printer_run_macro",
  "printer_list_macros", "printer_show_status", "printer_view_history", "view_webcam", "recreate_model_colors_fullspectrum",
  "presets_install_printer", "presets_create_custom", "presets_update_custom", "presets_delete_custom", "presets_export_bundle",
  "presets_import_bundle", "help_startup_recovery", "help_setup_wizard", "help_search", "help_shortcuts",
  "help_tutorial", "help_docs", "help_report_bug", "help_tip_of_day", "help_check_updates",
  "help_language", "help_about",
  "auxiliaries_open", "auxiliaries_import", "auxiliaries_new_folder", "auxiliaries_rename", "auxiliaries_delete",
];

const ANDROID_EXTRA_GLYPHS = [
  { id: "help_mcp_settings", symbol: "deployed_code" },
  { id: "help_ai_assistant", symbol: "wand_stars" },
];

// Standalone Android shell/chrome Material symbols merged into drawable
// generation without mutating `OrcaActionGlyphs.actions` (locked to 230 entries).
const ANDROID_UI_SYMBOLS = ["print", "close"];

const problems = [];
const problem = (message) => problems.push(message);

// ---- colours -------------------------------------------------------------

/** `#rrggbb` (opaque) as a Kotlin ARGB Long literal. */
function argb(hex, where) {
  const match = /^#([0-9a-fA-F]{6})$/.exec(hex);
  if (!match) {
    problem(`${where}: ${hex} is not an opaque #rrggbb colour`);
    return "0xFF000000";
  }
  return `0xFF${match[1].toUpperCase()}`;
}

/** `#rrggbb` or `rgba(r, g, b, a)` (strictly for `xrSpatialTheme`) as a Kotlin ARGB Long literal. */
function argbAlpha(value, where) {
  const hex = /^#([0-9a-fA-F]{6})$/.exec(value);
  if (hex) return `0xFF${hex[1].toUpperCase()}`;
  const rgba =
    /^rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([0-9.]+)\s*\)$/.exec(value);
  if (!rgba) {
    problem(`${where}: ${value} is not #rrggbb or rgba(r,g,b,a)`);
    return "0xFF000000";
  }
  const [r, g, b] = [Number(rgba[1]), Number(rgba[2]), Number(rgba[3])];
  const a = Math.round(Number(rgba[4]) * 255);
  if ([r, g, b, a].some((c) => c < 0 || c > 255)) {
    problem(`${where}: channel out of 0..255 range in ${value}`);
    return "0xFF000000";
  }
  const h2 = (n) => n.toString(16).toUpperCase().padStart(2, "0");
  return `0x${h2(a)}${h2(r)}${h2(g)}${h2(b)}`;
}

const ROLES = Object.keys(studioThemes.light.color);
for (const name of Object.keys(studioThemes))
  if (
    JSON.stringify(Object.keys(studioThemes[name].color)) !==
    JSON.stringify(ROLES)
  )
    problem(`studioThemes.${name}.color does not have light's roles in order`);

const TEXT_ROLE_NAMES = [
  "pageTitle",
  "cardHeading",
  "sectionHeading",
  "body",
  "note",
  "button",
  "tab",
  "fieldLabel",
  "unit",
  "code",
];

// ---- families --------------------------------------------------------------

/** The families Android ships, by the CSS names a stack can give them. */
const ANDROID_FAMILIES = new Map([
  ["roboto", "SANS"],
  ["sans-serif", "SANS"],
  ["system-ui", "SANS"],
  ["ui-sans-serif", "SANS"],
  ["ui-monospace", "MONO"],
  ["monospace", "MONO"],
  ["serif", "SERIF"],
  ["ui-serif", "SERIF"],
]);

function family(stack, where) {
  for (const entry of stack.split(",")) {
    const name = entry
      .trim()
      .replace(/^['"]|['"]$/g, "")
      .toLowerCase();
    const found = ANDROID_FAMILIES.get(name);
    if (found) return found;
  }
  problem(`${where}: no family of '${stack}' ships with Android`);
  return "SANS";
}

// ---- motion ----------------------------------------------------------------

function millis(duration, where) {
  const match = /^(\d+(?:\.\d+)?)(m?s)$/.exec(duration);
  if (!match) {
    problem(`${where}: ${duration} is not a CSS duration`);
    return 0;
  }
  return Math.round(Number(match[1]) * (match[2] === "s" ? 1000 : 1));
}

function bezier(easing) {
  const match =
    /^cubic-bezier\(\s*([\d.]+),\s*([\d.]+),\s*([\d.]+),\s*([\d.]+)\s*\)$/.exec(
      easing,
    );
  if (!match) {
    problem(`tokens.motion.ease: ${easing} is not a cubic-bezier()`);
    return [0, 0, 1, 1];
  }
  return match.slice(1).map(Number);
}

// ---- the icon --------------------------------------------------------------

/** A single-path Material symbol (viewBox `0 -960 960 960`) as a vector drawable. */
function vectorDrawable(path) {
  const svg = read(path);
  const viewBox = /viewBox="0 -960 960 960"/.test(svg);
  const paths = [...svg.matchAll(/<path d="([^"]+)"\/>/g)];
  if (!viewBox || paths.length !== 1) {
    problem(`${path} is not a single-path Material symbol on the 960 grid`);
    return "";
  }
  return `<?xml version="1.0" encoding="utf-8"?>
<!-- Generated by ${GENERATOR} from ${path}. Do not edit. -->
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="960"
    android:viewportHeight="960"
    android:autoMirrored="false">
    <group android:translateY="960">
        <path
            android:fillColor="#FF000000"
            android:pathData="${paths[0][1]}" />
    </group>
</vector>
`;
}

/** Each action the app shows, in catalogue order, with its symbol and menu shortcut. */
function actionGlyphs() {
  const catalogue = buildRegistry().allSource();
  const known = new Set(catalogue.map((action) => action.id));
  for (const id of APP_ACTIONS)
    if (!known.has(id)) problem(`${id} is not a catalogue action`);
  if (new Set(APP_ACTIONS).size !== APP_ACTIONS.length)
    problem("APP_ACTIONS repeats an action");
  return [
    ...catalogue
      .filter((action) => APP_ACTIONS.includes(action.id))
      .map((action) => {
        if (!hasIcon(action.icon))
          problem(`${action.id}'s icon ${action.icon} has no glyph`);
        const shortcuts = ariaShortcutValue(action.shortcuts);
        return {
          id: action.id,
          symbol: icon(action.icon).xr,
          shortcut: shortcuts ? shortcutHint(shortcuts) : undefined,
        };
      }),
    ...ANDROID_EXTRA_GLYPHS,
  ];
}

const resource = (symbol) => `ic_symbol_${symbol}`;

function renderGlyphs(glyphs) {
  const entries = glyphs
    .map(
      (g) =>
        `        "${g.id}" to OrcaActionGlyph(R.drawable.${resource(g.symbol)}${g.shortcut ? `, ${JSON.stringify(g.shortcut)}` : ""}),`,
    )
    .join("\n");
  return `// Generated by ${GENERATOR} from web/src/actions, web/src/ui/icons.ts and web/src/ui/dom/DomShell.ts. Do not edit.
package dev.orcaxr.nativeapp.theme

import dev.orcaxr.nativeapp.R

/** An action as the browser's shells draw it: its Material symbol, and the shortcut its menus print. */
data class OrcaActionGlyph(val icon: Int, val shortcut: String? = null)

object OrcaActionGlyphs {
    /** The catalogue actions the app shows, in catalogue order. */
    val actions: Map<String, OrcaActionGlyph> = linkedMapOf(
${entries}
    )

    /** The browser's search symbol, on the command palette's trigger. */
    val search: Int = R.drawable.${resource(icon("search").xr)}
}
`;
}

// ---- Kotlin ----------------------------------------------------------------

const float = (value) => {
  const text = String(value);
  return `${text.includes(".") ? text : `${text}.0`}f`;
};

function palette(name) {
  const theme = studioThemes[name];
  const colours = ROLES.map(
    (role) =>
      `            ${role} = ${argb(theme.color[role], `studioThemes.${name}.color.${role}`)},`,
  ).join("\n");
  const plate = theme.plate;
  return `    val ${name} = OrcaThemeTokens(
        color = OrcaPalette(
${colours}
        ),
        viewportTop = ${argb(theme.viewportTop, `studioThemes.${name}.viewportTop`)},
        viewportBottom = ${argb(theme.viewportBottom, `studioThemes.${name}.viewportBottom`)},
        plate = OrcaPlate(
            fill = ${argb(plate.fill, `studioThemes.${name}.plate.fill`)},
            gridMajor = ${argb(plate.gridMajor, `studioThemes.${name}.plate.gridMajor`)},
            gridMinor = ${argb(plate.gridMinor, `studioThemes.${name}.plate.gridMinor`)},
            origin = ${argb(plate.origin, `studioThemes.${name}.plate.origin`)},
        ),
    )`;
}

function renderKotlin() {
  const roles = TEXT_ROLE_NAMES.map((name) => {
    const role = studioType[name];
    if (!role) {
      problem(`studioType is missing required text role '${name}'`);
      return { name, sizeSp: 13, weight: 400, lineHeightSp: 18, mono: false, doc: "" };
    }
    return { name, ...role };
  });
  const [x1, y1, x2, y2] = bezier(tokens.motion.ease);
  const fields = ROLES.map((role) => `    val ${role}: Long,`).join("\n");
  const lookup = ROLES.map((role) => `        "${role}" -> ${role}`).join("\n");
  const typeFields = roles
    .map(
      (role) => `    /** ${role.doc} */\n    val ${role.name}: OrcaTextRole,`,
    )
    .join("\n");
  const typeValues = roles
    .map(
      (role) =>
        `        ${role.name} = OrcaTextRole(${float(role.sizeSp)}, ${role.weight}, ${float(role.lineHeightSp)}${role.mono ? ", mono = true" : ""}),`,
    )
    .join("\n");
  const pairs = domContrastPairs
    .map(
      (pair) =>
        `        OrcaContrastPair("${pair.fg}", "${pair.bg}", OrcaContrastUse.${pair.use.toUpperCase()}),`,
    )
    .join("\n");
  const xrKeys = Object.keys(xrSpatialTheme);
  const xrFields = xrKeys.map((key) => `    val ${key}: Long,`).join("\n");
  const xrValues = xrKeys
    .map(
      (key) =>
        `        ${key} = ${argbAlpha(xrSpatialTheme[key], `xrSpatialTheme.${key}`)},`,
    )
    .join("\n");
  const xrPairs = xrSpatialContrastPairs
    .map(
      (pair) =>
        `        OrcaXrContrastPair(${JSON.stringify(pair.name)}, ${argbAlpha(xrSpatialTheme[pair.fg], `xr.${pair.fg}`)}, ${argbAlpha(xrSpatialTheme[pair.bg], `xr.${pair.bg}`)}, ${argbAlpha(xrSpatialTheme[pair.backdrop], `xr.${pair.backdrop}`)}, ${pair.minRatio.toFixed(1)}),`,
    )
    .join("\n");

  return `// Generated by ${GENERATOR} from web/src/ui/tokens.ts. Do not edit.
package dev.orcaxr.nativeapp.theme

/** One studio theme's colour roles (\`ColorTable\`, web/src/ui/tokens.ts) as opaque ARGB. */
data class OrcaPalette(
${fields}
) {
    /** The role named [name], as tokens.ts names it. */
    fun role(name: String): Long = when (name) {
${lookup}
        else -> throw IllegalArgumentException("No colour role \${name}")
    }
}

/** The build plate skin (\`AndroidStudioTheme.plate\`). */
data class OrcaPlate(val fill: Long, val gridMajor: Long, val gridMinor: Long, val origin: Long)

/** One Android studio theme: its colours, viewport vertical wash, and build plate. */
data class OrcaThemeTokens(
    val color: OrcaPalette,
    val viewportTop: Long,
    val viewportBottom: Long,
    val plate: OrcaPlate,
)

/** Android XR Full Space spatial palette (\`xrSpatialTheme\`, web/src/ui/tokens.ts) as ARGB. */
data class OrcaXrSpatialPalette(
${xrFields}
)

/** An alpha-over-backdrop WCAG 2.2 AA contrast pair for Android XR (\`xrSpatialContrastPairs\`). */
data class OrcaXrContrastPair(
    val name: String,
    val fg: Long,
    val bg: Long,
    val backdrop: Long,
    val minRatio: Double,
)

/** A text role: size in sp, weight, line height in sp, and mono flag. */
data class OrcaTextRole(val sizeSp: Float, val weight: Int, val lineHeightSp: Float?, val mono: Boolean = false)

/** The Android studio 10-role text ramp (\`studioType\`). */
data class OrcaTypeRamp(
${typeFields}
)

/** The family a CSS stack resolves to on Android: the first in the stack the system ships. */
enum class OrcaFamily { SANS, MONO, SERIF }

/** What a contrast pair carries, with WCAG 2.2 AA's minimum for it (\`CONTRAST_MINIMUM\`). */
enum class OrcaContrastUse(val minimum: Double) { TEXT(${CONTRAST_MINIMUM.text}), UI(${CONTRAST_MINIMUM.ui}.0) }

/** A foreground role drawn on a background role (\`domContrastPairs\`). */
data class OrcaContrastPair(val fg: String, val bg: String, val use: OrcaContrastUse)

object OrcaTokens {
${palette("light")}

${palette("dark")}

    val xrSpatial = OrcaXrSpatialPalette(
${xrValues}
    )

    val xrContrastPairs = listOf(
${xrPairs}
    )

    /** Studio corner radii in dp (\`studioRadius\`, mapped 1-to-1 to Material 3 Shapes). */
    const val RADIUS_XS = ${studioRadius.extraSmall}
    const val RADIUS_SM = ${studioRadius.small}
    const val RADIUS_MD = ${studioRadius.medium}
    const val RADIUS_LG = ${studioRadius.large}
    const val RADIUS_XL = ${studioRadius.extraLarge}

    /** Spacing in dp (\`tokens.space\`). */
    const val SPACE_XS = ${tokens.space.xs}
    const val SPACE_SM = ${tokens.space.sm}
    const val SPACE_MD = ${tokens.space.md}
    const val SPACE_LG = ${tokens.space.lg}
    const val SPACE_XL = ${tokens.space.xl}

    val type = OrcaTypeRamp(
${typeValues}
    )

    /** \`tokens.font.sans\` and \`tokens.font.mono\` on Android. */
    val sans = OrcaFamily.${family(tokens.font.sans, "tokens.font.sans")}
    val mono = OrcaFamily.${family(tokens.font.mono, "tokens.font.mono")}

    /** \`tokens.motion\`: durations in ms and the easing's cubic-bezier control points. */
    const val MOTION_FAST_MS = ${millis(tokens.motion.durFast, "tokens.motion.durFast")}
    const val MOTION_BASE_MS = ${millis(tokens.motion.durBase, "tokens.motion.durBase")}
    const val MOTION_SLOW_MS = ${millis(tokens.motion.durSlow, "tokens.motion.durSlow")}
    val ease = floatArrayOf(${[x1, y1, x2, y2].map(float).join(", ")})

    /** Every role pair held to WCAG AA in both studio themes. */
    val contrastPairs = listOf(
${pairs}
    )
}
`;
}

function renderColours(name) {
  const theme = studioThemes[name];
  return `<?xml version="1.0" encoding="utf-8"?>
<!-- Generated by ${GENERATOR} from web/src/ui/tokens.ts. Do not edit.
     The window's background before Compose draws: the ${name} studio theme's window (bg). -->
<resources>
    <color name="orca_window">#${argb(theme.color.bg, `studioThemes.${name}.bg`).slice(2)}</color>
</resources>
`;
}

// ---- write or check --------------------------------------------------------

const glyphs = actionGlyphs();
const symbols = [
  ...new Set([
    ...glyphs.map((g) => g.symbol),
    icon("search").xr,
    ...ANDROID_UI_SYMBOLS,
  ]),
].sort();
const outputs = new Map([
  [KOTLIN, renderKotlin()],
  [`${RES}/values/orca_colors.xml`, renderColours("light")],
  [`${RES}/values-night/orca_colors.xml`, renderColours("dark")],
  [`${RES}/drawable/ic_theme_dark.xml`, vectorDrawable(ICON)],
  [GLYPHS, renderGlyphs(glyphs)],
  ...symbols.map((symbol) => [
    `${RES}/drawable/${resource(symbol)}.xml`,
    vectorDrawable(`${SYMBOLS}/${symbol}.svg`),
  ]),
]);
if (problems.length > 0) {
  console.error(
    `Android tokens cannot follow tokens.ts:\n${problems.map((line) => `  ${line}`).join("\n")}`,
  );
  process.exit(1);
}
if (write) {
  for (const [path, content] of outputs) {
    mkdirSync(new URL(".", at(path)), { recursive: true });
    writeFileSync(at(path), content);
  }
} else {
  const stale = [...outputs]
    .filter(
      ([path, content]) => !existsSync(at(path)) || read(path) !== content,
    )
    .map(([path]) => path);
  if (stale.length > 0) {
    console.error(
      `Generated Android tokens are stale; run \`node --import ./web/node_modules/tsx/dist/loader.mjs ${GENERATOR} --write\`:\n${stale.map((line) => `  ${line}`).join("\n")}`,
    );
    process.exit(1);
  }
}
console.log(
  `Android tokens: ${ROLES.length} colour roles in ${Object.keys(studioThemes).length} studio themes, ` +
    `${Object.keys(xrSpatialTheme).length} XR spatial colours, ${TEXT_ROLE_NAMES.length} text roles, ` +
    `${domContrastPairs.length} studio + ${xrSpatialContrastPairs.length} XR contrast pairs, ` +
    `${glyphs.length} action glyphs in ${symbols.length} symbols.`,
);
