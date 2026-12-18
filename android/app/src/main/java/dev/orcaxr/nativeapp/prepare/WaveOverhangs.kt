package dev.orcaxr.nativeapp.prepare

import dev.orcaxr.core.ConfigMapJson
import dev.orcaxr.core.ProjectSettingsOverrideSnapshot
import dev.orcaxr.nativeapp.R
import dev.orcaxr.nativeapp.prepare.generated.WaveContractGroup
import dev.orcaxr.nativeapp.prepare.generated.WaveContractKind
import dev.orcaxr.nativeapp.prepare.generated.WaveContractOption
import dev.orcaxr.nativeapp.prepare.generated.WaveContractTier
import dev.orcaxr.nativeapp.prepare.generated.WaveOverhangsContract
import java.util.Locale
import kotlin.math.abs
import kotlin.math.roundToInt

enum class WaveOptionKind { BOOL, INT, FLOAT, ENUM }

enum class WaveDisclosureTier { HEADER, ESSENTIAL, ADVANCED, COMPAT }

enum class WaveOptionGroup(val labelRes: Int) {
    GENERAL(R.string.wave_group_general),
    DETECTION(R.string.wave_group_detection),
    PATTERN(R.string.wave_group_pattern),
    CORNER(R.string.wave_group_corner),
    MOTION(R.string.wave_group_motion),
    COOLING(R.string.wave_group_cooling),
    FLOOR(R.string.wave_group_floor),
    DEBUG(R.string.wave_group_debug);

    companion object {
        val ALL = entries
        val OPEN_BY_DEFAULT = setOf(GENERAL, PATTERN, MOTION, COOLING, FLOOR)
    }
}

enum class WaveValueSource(val labelRes: Int) {
    OVERRIDE(R.string.wave_source_override),
    INHERITED(R.string.wave_source_inherited),
    DEFAULT(R.string.wave_source_default),
}

enum class WaveNoteTone { WARN, INFO }

data class WaveNoteFix(
    val id: String,
    val labelRes: Int,
    val formatArgs: List<Any> = emptyList(),
    val value: Any? = null,
)

data class WaveNote(
    val tone: WaveNoteTone,
    val messageRes: Int,
    val formatArgs: List<Any> = emptyList(),
    val fix: WaveNoteFix? = null,
)

data class WaveValueProblem(
    val messageRes: Int,
    val formatArgs: List<Any> = emptyList(),
    val code: String = "invalid",
    val min: Double? = null,
    val max: Double? = null,
    val choices: List<String>? = null,
)

data class WaveOverhangOption(
    val key: String,
    val group: WaveOptionGroup,
    val kind: WaveOptionKind,
    val engineDefault: Any,
    val labelRes: Int,
    val tooltipRes: Int,
    val passthroughHintRes: Int? = null,
    val step: Double = 1.0,
    val min: Double? = null,
    val max: Double? = null,
    val unit: String? = null,
    val choices: List<String>? = null,
    val requires: List<String>? = null,
    val inert: Boolean = false,
    val develop: Boolean = false,
    val passthrough: Double? = null,
    val customInitial: Double? = null,
    val disclosureTier: WaveDisclosureTier = WaveDisclosureTier.ADVANCED,
)

data class WaveOptionState(
    val option: WaveOverhangOption,
    val value: Any,
    val source: WaveValueSource,
    val applies: Boolean,
    val autoMode: Boolean = option.passthrough != null && (value as? Number)?.toDouble() == option.passthrough,
    val rejected: String? = null,
    val notes: List<WaveNote> = emptyList(),
)

data class WaveNotice(
    val id: String,
    val messageRes: Int,
    val pluralsRes: Int? = null,
    val pluralCount: Int = 0,
    val formatArgs: List<Any> = emptyList(),
    val fixId: String? = null,
    val fixRes: Int? = null,
    val fixFormatArgs: List<Any> = emptyList(),
    val fixValue: Any? = null,
)

data class WaveMaterialEntry(
    val toolIndex: Int,
    val material: String,
    val family: String,
    val poor: Boolean,
)

data class WaveMaterialAssessment(
    val poor: List<String>,
    val untested: List<String>,
)

data class ActiveToolNozzle(
    val toolIndex: Int,
    val nozzleDiameterMm: Double,
    val suggestedFlow: Double,
)

data class WaveNozzleTempSafety(
    val minSafeTemp: Int,
    val customInitial: Int,
    val divergentMultiMaterial: Boolean,
)

data class WaveBatchError(
    val key: String,
    val code: String,
    val min: Double? = null,
    val max: Double? = null,
    val choices: List<String>? = null,
)

data class WaveBatchResult(
    val ok: Boolean,
    val overrides: Map<String, Any?>? = null,
    val inertWarnings: List<String> = emptyList(),
    val errors: List<WaveBatchError> = emptyList(),
)

data class WaveSettingsState(
    val enabled: Boolean,
    val options: List<WaveOptionState>,
    val hasOverrides: Boolean,
    val overrideCount: Int,
    val unknownKeys: List<String>,
    val notices: List<WaveNotice>,
    val advancedOverrideCount: Int = 0,
    val compatOverrideKeys: List<String> = emptyList(),
)

object WaveOverhangs {
    const val MASTER_KEY = WaveOverhangsContract.MASTER_KEY
    const val UPSTREAM_RELEASE = WaveOverhangsContract.UPSTREAM_RELEASE

    const val SPEED_USUAL_MIN = 1.5
    const val SPEED_USUAL_MAX = 2.5
    const val SPEED_DEFEATS_ABOVE = 5.0

    private val POOR_MATERIAL_FAMILIES = setOf("PETG", "ABS", "PC")

    private val FLOOR_DEPENDENT_KEYS = setOf(
        "wave_overhang_floor_use_hilbert",
        "wave_overhang_floor_hilbert_layers",
        "wave_overhang_floor_hilbert_density",
        "wave_overhang_floor_print_speed",
        "wave_overhang_floor_perimeter_speed",
        "wave_overhang_floor_speed_ramp",
        "wave_overhang_floor_fan_speed",
        "wave_overhang_floor_aux_fan_speed",
    )

    private data class OptionRes(
        val labelRes: Int,
        val tooltipRes: Int,
        val passthroughHintRes: Int? = null,
    )

    private val OPTION_RES: Map<String, OptionRes> = mapOf(
        MASTER_KEY to OptionRes(R.string.wave_master_label, R.string.wave_tip_wave_overhangs),
        "wave_overhangs_instead_of_bridges" to OptionRes(R.string.wave_opt_instead_of_bridges, R.string.wave_tip_instead_of_bridges),
        "support_remaining_areas_after_wave_overhangs" to OptionRes(R.string.wave_opt_support_remaining, R.string.wave_tip_support_remaining),
        "wave_overhang_min_angle" to OptionRes(R.string.wave_opt_min_angle, R.string.wave_tip_min_angle),
        "wave_overhang_min_length" to OptionRes(R.string.wave_opt_min_length, R.string.wave_tip_min_length, R.string.wave_pass_min_length),
        "wave_overhang_max_iterations" to OptionRes(R.string.wave_opt_max_iterations, R.string.wave_tip_max_iterations, R.string.wave_pass_max_iterations),
        "wave_overhang_pattern" to OptionRes(R.string.wave_opt_pattern, R.string.wave_tip_pattern),
        "wave_overhang_seam_mode" to OptionRes(R.string.wave_opt_seam_mode, R.string.wave_tip_seam_mode),
        "wave_overhang_outer_perimeters" to OptionRes(R.string.wave_opt_outer_perimeters, R.string.wave_tip_outer_perimeters),
        "wave_overhang_line_spacing" to OptionRes(R.string.wave_opt_line_spacing, R.string.wave_tip_line_spacing),
        "wave_overhang_spacing_mode" to OptionRes(R.string.wave_opt_spacing_mode, R.string.wave_tip_spacing_mode),
        "wave_overhang_perimeter_overlap" to OptionRes(R.string.wave_opt_perimeter_overlap, R.string.wave_tip_perimeter_overlap),
        "wave_overhang_minimum_width" to OptionRes(R.string.wave_opt_minimum_width, R.string.wave_tip_minimum_width, R.string.wave_pass_minimum_width),
        "wave_overhang_min_new_area" to OptionRes(R.string.wave_opt_min_new_area, R.string.wave_tip_min_new_area),
        "wave_overhang_flow_mm3_per_mm" to OptionRes(R.string.wave_opt_flow, R.string.wave_tip_flow),
        "wave_overhang_corner_taper_enable" to OptionRes(R.string.wave_opt_corner_enable, R.string.wave_tip_corner_enable),
        "wave_overhang_line_spacing_corner" to OptionRes(R.string.wave_opt_corner_spacing, R.string.wave_tip_corner_spacing, R.string.wave_pass_corner_spacing),
        "wave_overhang_corner_taper_distance" to OptionRes(R.string.wave_opt_corner_distance, R.string.wave_tip_corner_distance, R.string.wave_pass_corner_distance),
        "wave_overhang_corner_angle_threshold" to OptionRes(R.string.wave_opt_corner_angle, R.string.wave_tip_corner_angle),
        "wave_overhang_print_speed" to OptionRes(R.string.wave_opt_print_speed, R.string.wave_tip_print_speed),
        "wave_overhang_perimeter_speed" to OptionRes(R.string.wave_opt_perimeter_speed, R.string.wave_tip_perimeter_speed, R.string.wave_pass_perimeter_speed),
        "wave_overhang_travel_speed" to OptionRes(R.string.wave_opt_travel_speed, R.string.wave_tip_travel_speed),
        "wave_overhang_end_retract_length" to OptionRes(R.string.wave_opt_end_retract, R.string.wave_tip_end_retract, R.string.wave_pass_end_retract),
        "wave_overhang_fan_speed" to OptionRes(R.string.wave_opt_fan_speed, R.string.wave_tip_fan_speed),
        "wave_overhang_aux_fan_speed" to OptionRes(R.string.wave_opt_aux_fan_speed, R.string.wave_tip_aux_fan_speed, R.string.wave_pass_aux_fan_speed),
        "wave_overhang_nozzle_temp" to OptionRes(R.string.wave_opt_nozzle_temp, R.string.wave_tip_nozzle_temp, R.string.wave_pass_nozzle_temp),
        "wave_overhang_min_wave_time" to OptionRes(R.string.wave_opt_min_wave_time, R.string.wave_tip_min_wave_time, R.string.wave_pass_min_wave_time),
        "wave_overhang_min_layer_time" to OptionRes(R.string.wave_opt_min_layer_time, R.string.wave_tip_min_layer_time, R.string.wave_pass_min_layer_time),
        "wave_overhang_floor_layers" to OptionRes(R.string.wave_opt_floor_layers, R.string.wave_tip_floor_layers),
        "wave_overhang_floor_use_hilbert" to OptionRes(R.string.wave_opt_floor_hilbert, R.string.wave_tip_floor_hilbert),
        "wave_overhang_floor_hilbert_layers" to OptionRes(R.string.wave_opt_floor_hilbert_layers, R.string.wave_tip_floor_hilbert_layers, R.string.wave_pass_floor_hilbert_layers),
        "wave_overhang_floor_hilbert_density" to OptionRes(R.string.wave_opt_floor_hilbert_density, R.string.wave_tip_floor_hilbert_density),
        "wave_overhang_floor_print_speed" to OptionRes(R.string.wave_opt_floor_print_speed, R.string.wave_tip_floor_print_speed, R.string.wave_pass_floor_print_speed),
        "wave_overhang_floor_perimeter_speed" to OptionRes(R.string.wave_opt_floor_perimeter_speed, R.string.wave_tip_floor_perimeter_speed, R.string.wave_pass_floor_perimeter_speed),
        "wave_overhang_floor_speed_ramp" to OptionRes(R.string.wave_opt_floor_speed_ramp, R.string.wave_tip_floor_speed_ramp, R.string.wave_pass_floor_speed_ramp),
        "wave_overhang_floor_fan_speed" to OptionRes(R.string.wave_opt_floor_fan_speed, R.string.wave_tip_floor_fan_speed, R.string.wave_pass_floor_fan_speed),
        "wave_overhang_floor_aux_fan_speed" to OptionRes(R.string.wave_opt_floor_aux_fan_speed, R.string.wave_tip_floor_aux_fan_speed, R.string.wave_pass_floor_aux_fan_speed),
        "wave_overhang_debug_gcode" to OptionRes(R.string.wave_opt_debug_gcode, R.string.wave_tip_debug_gcode),
    )

    private fun fromContract(c: WaveContractOption): WaveOverhangOption {
        val res = requireNotNull(OPTION_RES[c.key]) { "Missing Android string resources for ${c.key}" }
        return WaveOverhangOption(
            key = c.key,
            group = when (c.group) {
                WaveContractGroup.GENERAL -> WaveOptionGroup.GENERAL
                WaveContractGroup.DETECTION -> WaveOptionGroup.DETECTION
                WaveContractGroup.PATTERN -> WaveOptionGroup.PATTERN
                WaveContractGroup.CORNER -> WaveOptionGroup.CORNER
                WaveContractGroup.MOTION -> WaveOptionGroup.MOTION
                WaveContractGroup.COOLING -> WaveOptionGroup.COOLING
                WaveContractGroup.FLOOR -> WaveOptionGroup.FLOOR
                WaveContractGroup.DEBUG -> WaveOptionGroup.DEBUG
            },
            kind = when (c.kind) {
                WaveContractKind.BOOL -> WaveOptionKind.BOOL
                WaveContractKind.INT -> WaveOptionKind.INT
                WaveContractKind.FLOAT -> WaveOptionKind.FLOAT
                WaveContractKind.ENUM -> WaveOptionKind.ENUM
            },
            engineDefault = c.engineDefault,
            labelRes = res.labelRes,
            tooltipRes = res.tooltipRes,
            passthroughHintRes = res.passthroughHintRes,
            step = c.step,
            min = c.min,
            max = c.max,
            unit = c.unit,
            choices = c.choices.ifEmpty { null },
            requires = c.requires.ifEmpty { null },
            inert = c.inert,
            develop = c.develop,
            passthrough = c.passthrough,
            customInitial = c.customInitial,
            disclosureTier = when (c.disclosureTier) {
                WaveContractTier.HEADER -> WaveDisclosureTier.HEADER
                WaveContractTier.ESSENTIAL -> WaveDisclosureTier.ESSENTIAL
                WaveContractTier.ADVANCED -> WaveDisclosureTier.ADVANCED
                WaveContractTier.COMPAT -> WaveDisclosureTier.COMPAT
            },
        )
    }

    val OPTIONS: List<WaveOverhangOption> = WaveOverhangsContract.OPTIONS.map(::fromContract)
    val OPTIONS_BY_KEY: Map<String, WaveOverhangOption> = OPTIONS.associateBy { it.key }

    fun isWaveOverhangKey(key: String): Boolean =
        key.startsWith("wave_overhang") || key == "support_remaining_areas_after_wave_overhangs"

    fun choiceLabelRes(choice: String): Int = when (choice) {
        "smart" -> R.string.wave_choice_smart
        "monotonic" -> R.string.wave_choice_monotonic
        "zigzag" -> R.string.wave_choice_zigzag
        "alternating" -> R.string.wave_choice_alternating
        "aligned" -> R.string.wave_choice_aligned
        "random" -> R.string.wave_choice_random
        "uniform" -> R.string.wave_choice_uniform
        "progressive" -> R.string.wave_choice_progressive
        else -> R.string.wave_choice_smart
    }

    fun formatNumber(value: Any): String = when (value) {
        is Int -> value.toString()
        is Long -> value.toString()
        is Number -> {
            val d = value.toDouble()
            if (!d.isFinite()) "0"
            else if (d == d.toLong().toDouble()) d.toLong().toString()
            else String.format(Locale.US, "%.6f", d).trimEnd('0').trimEnd('.')
        }
        else -> value.toString()
    }

    fun parseValue(option: WaveOverhangOption, raw: Any?): Any? {
        if (raw == null) return null
        val scalar = if (raw is List<*>) (if (raw.size == 1) raw[0] else null) else raw
        if (scalar == null) return null
        return when (option.kind) {
            WaveOptionKind.BOOL -> when (scalar) {
                is Boolean -> scalar
                1, 1L, "1", "true" -> true
                0, 0L, "0", "false" -> false
                is Double -> when (scalar) {
                    1.0 -> true
                    0.0 -> false
                    else -> null
                }
                else -> null
            }
            WaveOptionKind.INT -> when (scalar) {
                is Int -> scalar
                is Long -> if (scalar in Int.MIN_VALUE..Int.MAX_VALUE) scalar.toInt() else null
                is Number -> {
                    val d = scalar.toDouble()
                    if (d.isFinite() && d == d.toInt().toDouble()) d.toInt() else null
                }
                is String -> {
                    val trimmed = scalar.trim()
                    if (trimmed.isEmpty()) null
                    else {
                        val d = trimmed.toDoubleOrNull()
                        if (d != null && d.isFinite() && d == d.toInt().toDouble()) d.toInt() else null
                    }
                }
                else -> null
            }
            WaveOptionKind.FLOAT -> when (scalar) {
                is Number -> scalar.toDouble().takeIf { it.isFinite() }
                is String -> {
                    val trimmed = scalar.trim()
                    if (trimmed.isEmpty()) null else trimmed.toDoubleOrNull()?.takeIf { it.isFinite() }
                }
                else -> null
            }
            WaveOptionKind.ENUM -> {
                if (scalar is String && option.choices?.contains(scalar) == true) scalar else null
            }
        }
    }

    fun serializeValue(option: WaveOverhangOption, value: Any): String = when (option.kind) {
        WaveOptionKind.BOOL -> if (value == true) "1" else "0"
        WaveOptionKind.INT -> (value as? Number)?.toInt()?.toString() ?: value.toString()
        WaveOptionKind.FLOAT -> formatNumber(value)
        WaveOptionKind.ENUM -> value.toString()
    }

    fun valueProblem(option: WaveOverhangOption, value: Any?): WaveValueProblem? {
        when (option.kind) {
            WaveOptionKind.BOOL -> if (value !is Boolean) return WaveValueProblem(R.string.wave_problem_bool, code = "bool")
            WaveOptionKind.ENUM -> if (value !is String || option.choices?.contains(value) != true) {
                return WaveValueProblem(R.string.wave_problem_choice, code = "choice", choices = option.choices)
            }
            WaveOptionKind.INT -> {
                if (value !is Number) return WaveValueProblem(R.string.wave_problem_number, code = "number")
                val d = value.toDouble()
                if (!d.isFinite()) return WaveValueProblem(R.string.wave_problem_number, code = "number")
                if (d % 1.0 != 0.0) return WaveValueProblem(R.string.wave_problem_integer, code = "integer")
                if (option.min != null && d < option.min) {
                    return WaveValueProblem(R.string.wave_problem_min, listOf(formatNumber(option.min)), code = "min", min = option.min)
                }
                if (option.max != null && d > option.max) {
                    return WaveValueProblem(R.string.wave_problem_max, listOf(formatNumber(option.max)), code = "max", max = option.max)
                }
            }
            WaveOptionKind.FLOAT -> {
                if (value !is Number) return WaveValueProblem(R.string.wave_problem_number, code = "number")
                val d = value.toDouble()
                if (!d.isFinite()) return WaveValueProblem(R.string.wave_problem_number, code = "number")
                if (option.min != null && d < option.min) {
                    return WaveValueProblem(R.string.wave_problem_min, listOf(formatNumber(option.min)), code = "min", min = option.min)
                }
                if (option.max != null && d > option.max) {
                    return WaveValueProblem(R.string.wave_problem_max, listOf(formatNumber(option.max)), code = "max", max = option.max)
                }
            }
        }
        return null
    }

    fun parseAndValidateNumericInput(option: WaveOverhangOption, rawText: String): Pair<Any?, WaveValueProblem?> {
        val trimmed = rawText.trim()
        if (trimmed.isEmpty()) return null to WaveValueProblem(R.string.wave_problem_number, code = "number")
        val parsed = trimmed.toDoubleOrNull()?.takeIf { it.isFinite() }
            ?: return null to WaveValueProblem(R.string.wave_problem_number, code = "number")
        if (option.kind == WaveOptionKind.INT) {
            if (parsed % 1.0 != 0.0) return null to WaveValueProblem(R.string.wave_problem_integer, code = "integer")
            val intVal = parsed.toInt()
            val problem = valueProblem(option, intVal)
            return if (problem == null) intVal to null else null to problem
        }
        val problem = valueProblem(option, parsed)
        return if (problem == null) parsed to null else null to problem
    }

    fun waveValueProblemRes(option: WaveOverhangOption, value: Any): Int? =
        valueProblem(option, value)?.messageRes

    private fun normalizedActiveTools(activeToolheads: List<Int>?): List<Int> {
        if (activeToolheads.isNullOrEmpty()) return listOf(0)
        val unique = activeToolheads.filter { it >= 0 }.distinct().sorted()
        return unique.ifEmpty { listOf(0) }
    }

    private fun extractNumbers(raw: Any?): List<Double> {
        val items: List<Any?> = when (raw) {
            is List<*> -> raw
            is String -> raw.split(';', ',').map(String::trim)
            null -> emptyList()
            else -> listOf(raw)
        }
        return items.mapNotNull { item ->
            val n = when (item) {
                is Number -> item.toDouble()
                is String -> item.trim().takeIf(String::isNotEmpty)?.toDoubleOrNull()
                else -> null
            }
            n?.takeIf { it.isFinite() }
        }
    }

    private fun extractStrings(raw: Any?): List<String> = when (raw) {
        is List<*> -> raw.mapNotNull { (it as? String)?.trim()?.takeIf(String::isNotEmpty) }
        is String -> raw.split(';').map(String::trim).filter(String::isNotEmpty)
        else -> emptyList()
    }

    fun waveFlowForNozzle(nozzleDiameterMm: Double): Double {
        val ratio = nozzleDiameterMm / 0.4
        val raw = (0.15 * ratio * ratio).coerceIn(0.02, 1.5)
        return String.format(Locale.US, "%.2f", raw).toDouble()
    }

    fun waveNozzleDiametersForTools(
        effective: Map<String, Any?>,
        activeToolheads: List<Int>? = null,
    ): List<ActiveToolNozzle> {
        val bores = extractNumbers(effective["nozzle_diameter"]).filter { it > 0.0 }
        if (bores.isEmpty()) return emptyList()
        val tools = normalizedActiveTools(activeToolheads)
        return tools.mapNotNull { tool ->
            val bore = if (bores.size == 1) bores[0] else bores.getOrElse(tool) { bores[0] }
            if (bore > 0.0) ActiveToolNozzle(tool, bore, waveFlowForNozzle(bore)) else null
        }
    }

    fun waveNozzleDiameter(
        effective: Map<String, Any?>,
        activeToolheads: List<Int>? = null,
    ): Double? {
        val entries = waveNozzleDiametersForTools(effective, activeToolheads)
        if (entries.isEmpty()) return null
        val first = entries[0].nozzleDiameterMm
        if (entries.any { abs(it.nozzleDiameterMm - first) > 1e-4 }) return null
        return first
    }

    fun waveMaterialAssessmentEntries(
        effective: Map<String, Any?>,
        activeToolheads: List<Int>? = null,
    ): List<WaveMaterialEntry> {
        val types = extractStrings(effective["filament_type"])
        val indices = if (!activeToolheads.isNullOrEmpty()) normalizedActiveTools(activeToolheads) else types.indices.toList()
        val entries = mutableListOf<WaveMaterialEntry>()
        for (tool in indices) {
            val type = if (types.size == 1) types[0] else types.getOrNull(tool) ?: continue
            val family = type.uppercase(Locale.US).split(Regex("[-+\\s/]")).firstOrNull().orEmpty()
            if (family == "PLA" || family.isEmpty()) continue
            entries.add(WaveMaterialEntry(tool, type, family, family in POOR_MATERIAL_FAMILIES))
        }
        return entries
    }

    fun waveMaterialAssessment(
        effective: Map<String, Any?>,
        activeToolheads: List<Int>? = null,
    ): WaveMaterialAssessment {
        val poor = LinkedHashSet<String>()
        val untested = LinkedHashSet<String>()
        for (entry in waveMaterialAssessmentEntries(effective, activeToolheads)) {
            if (entry.poor) poor.add(entry.material) else untested.add(entry.material)
        }
        return WaveMaterialAssessment(poor = poor.toList(), untested = untested.toList())
    }

    fun waveNozzleTempSafety(
        effective: Map<String, Any?>,
        activeToolheads: List<Int>? = null,
    ): WaveNozzleTempSafety {
        val tools = normalizedActiveTools(activeToolheads)
        val lows = extractNumbers(effective["nozzle_temperature_range_low"]).filter { it > 0.0 }
        val highs = extractNumbers(effective["nozzle_temperature_range_high"]).filter { it > 0.0 }
        val printTemps = extractNumbers(effective["nozzle_temperature"]).filter { it > 0.0 }

        var minSafeTemp = 150
        val activePrintTemps = mutableListOf<Double>()
        val activeLows = mutableListOf<Double>()
        val activeHighs = mutableListOf<Double>()

        for (tool in tools) {
            val low = if (lows.size == 1) lows[0] else lows.getOrNull(tool)
            val high = if (highs.size == 1) highs[0] else highs.getOrNull(tool)
            val pt = if (printTemps.size == 1) printTemps[0] else printTemps.getOrNull(tool)
            if (low != null && low > minSafeTemp) minSafeTemp = low.roundToInt()
            if (low != null) activeLows.add(low)
            if (high != null) activeHighs.add(high)
            if (pt != null) activePrintTemps.add(pt)
        }
        minSafeTemp = minSafeTemp.coerceIn(150, 350)
        val rawInitial = if (activePrintTemps.isNotEmpty()) activePrintTemps.min() - 15.0 else 195.0
        val customInitial = rawInitial.coerceIn(minSafeTemp.toDouble(), 350.0).roundToInt()

        var divergent = false
        if (tools.size >= 2) {
            if (activePrintTemps.size >= 2 && (activePrintTemps.max() - activePrintTemps.min()) > 15.0) {
                divergent = true
            }
            if (activeLows.size >= 2 && activeHighs.size >= 2 && activeLows.max() > activeHighs.min()) {
                divergent = true
            }
        }
        return WaveNozzleTempSafety(minSafeTemp, customInitial, divergent)
    }

    fun customInitialValue(
        option: WaveOverhangOption,
        effective: Map<String, Any?> = emptyMap(),
        activeToolheads: List<Int>? = null,
    ): Any {
        if (option.key == "wave_overhang_nozzle_temp") {
            return waveNozzleTempSafety(effective, activeToolheads).customInitial
        }
        if (option.customInitial != null) {
            return if (option.kind == WaveOptionKind.INT) option.customInitial.roundToInt() else option.customInitial
        }
        if (option.passthrough != null && (option.engineDefault as? Number)?.toDouble() != option.passthrough) {
            return option.engineDefault
        }
        if (option.kind == WaveOptionKind.INT || option.kind == WaveOptionKind.FLOAT) {
            var candidate = maxOf(option.min ?: 0.0, option.step)
            if (option.max != null) candidate = minOf(option.max, candidate)
            return if (option.kind == WaveOptionKind.INT) candidate.roundToInt() else String.format(Locale.US, "%.6f", candidate).toDouble()
        }
        return option.engineDefault
    }

    fun steppedValue(
        state: WaveOptionState,
        direction: Int,
        effective: Map<String, Any?> = emptyMap(),
        activeToolheads: List<Int>? = null,
    ): Any {
        val option = state.option
        val current = state.value
        return when (option.kind) {
            WaveOptionKind.BOOL -> current != true
            WaveOptionKind.ENUM -> {
                val choices = option.choices ?: return option.engineDefault
                val idx = choices.indexOf(current.toString()).coerceAtLeast(0)
                choices[(idx + direction + choices.size) % choices.size]
            }
            WaveOptionKind.INT, WaveOptionKind.FLOAT -> {
                val base = (current as? Number)?.toDouble() ?: (option.engineDefault as Number).toDouble()
                if (option.key == "wave_overhang_nozzle_temp" && base == 0.0 && direction > 0) {
                    return customInitialValue(option, effective, activeToolheads)
                }
                if (option.passthrough == -1.0 && base == -1.0 && direction > 0) {
                    return if (option.kind == WaveOptionKind.INT) 0 else 0.0
                }
                if (option.passthrough == -1.0 && base <= 0.0 && direction < 0) {
                    return if (option.kind == WaveOptionKind.INT) -1 else -1.0
                }
                var next = String.format(Locale.US, "%.6f", base + direction * option.step).toDouble()
                if (option.kind == WaveOptionKind.INT) next = next.roundToInt().toDouble()
                if (option.min != null) next = maxOf(option.min, next)
                if (option.max != null) next = minOf(option.max, next)
                if (option.kind == WaveOptionKind.INT) next.toInt() else next
            }
        }
    }

    private fun boolOf(raw: Any?, fallback: Boolean): Boolean {
        val scalar = if (raw is List<*>) raw.firstOrNull() else raw
        return when (scalar) {
            null -> fallback
            is Boolean -> scalar
            1, 1L, 1.0, "1", "true" -> true
            0, 0L, 0.0, "0", "false" -> false
            else -> fallback
        }
    }

    private fun intOf(raw: Any?, fallback: Int): Int {
        val scalar = if (raw is List<*>) raw.firstOrNull() else raw
        return when (scalar) {
            null -> fallback
            is Number -> scalar.toInt()
            is String -> scalar.trim().toIntOrNull() ?: fallback
            else -> fallback
        }
    }

    private fun formatRejectedRaw(raw: Any?): String = when (raw) {
        is String -> raw
        else -> ConfigMapJson.serializeObject(mapOf("v" to raw)).removePrefix("{\"v\":").removeSuffix("}")
    }

    private data class ResolvedEntry(
        val value: Any,
        val source: WaveValueSource,
        val rejected: String? = null,
    )

    private fun computeOptionNotes(
        option: WaveOverhangOption,
        entry: ResolvedEntry,
        resolvedValues: Map<String, ResolvedEntry>,
        effective: Map<String, Any?>,
        activeToolheads: List<Int>?,
    ): List<WaveNote> {
        val notes = mutableListOf<WaveNote>()
        val value = entry.value
        if (entry.rejected != null) {
            notes.add(WaveNote(WaveNoteTone.WARN, R.string.wave_note_rejected, listOf(entry.rejected)))
        }
        if (option.inert) {
            notes.add(WaveNote(WaveNoteTone.INFO, R.string.wave_note_inert))
        }
        if (option.develop) {
            notes.add(WaveNote(WaveNoteTone.INFO, R.string.wave_note_develop))
        }
        val numVal = (value as? Number)?.toDouble()
        if (option.passthrough != null && numVal != null && numVal == option.passthrough && option.passthroughHintRes != null) {
            notes.add(WaveNote(WaveNoteTone.INFO, option.passthroughHintRes))
        }
        fun numOf(key: String): Double? = (resolvedValues[key]?.value as? Number)?.toDouble()
        when (option.key) {
            "support_remaining_areas_after_wave_overhangs" -> {
                if (value == true && !boolOf(effective["enable_support"], false)) {
                    notes.add(WaveNote(WaveNoteTone.INFO, R.string.wave_note_supports_disabled))
                }
            }
            "wave_overhang_print_speed" -> {
                if (numVal != null && numVal > SPEED_DEFEATS_ABOVE) {
                    notes.add(
                        WaveNote(
                            WaveNoteTone.WARN,
                            R.string.wave_note_speed_too_fast,
                            listOf(
                                formatNumber(SPEED_DEFEATS_ABOVE),
                                formatNumber(SPEED_USUAL_MIN),
                                formatNumber(SPEED_USUAL_MAX),
                            ),
                        ),
                    )
                }
            }
            "wave_overhang_flow_mm3_per_mm" -> {
                val nozzle = waveNozzleDiameter(effective, activeToolheads)
                if (nozzle != null && numVal != null) {
                    val suggested = waveFlowForNozzle(nozzle)
                    if (abs(suggested - numVal) >= 0.005) {
                        val flowStr = formatNumber(suggested)
                        notes.add(
                            WaveNote(
                                tone = WaveNoteTone.INFO,
                                messageRes = R.string.wave_note_flow_for_nozzle,
                                formatArgs = listOf(formatNumber(nozzle), flowStr),
                                fix = WaveNoteFix(
                                    id = "use-nozzle-flow",
                                    labelRes = R.string.wave_note_flow_use,
                                    formatArgs = listOf(flowStr),
                                    value = suggested,
                                ),
                            ),
                        )
                    }
                }
            }
            "wave_overhang_line_spacing_corner" -> {
                val spacing = numOf("wave_overhang_line_spacing")
                if (numVal != null && numVal > 0.0 && spacing != null && numVal >= spacing) {
                    notes.add(
                        WaveNote(
                            WaveNoteTone.WARN,
                            R.string.wave_note_corner_spacing_too_wide,
                            listOf(formatNumber(spacing)),
                        ),
                    )
                }
            }
            "wave_overhang_corner_taper_enable" -> {
                val spacing = numOf("wave_overhang_line_spacing_corner") ?: 0.0
                val distance = numOf("wave_overhang_corner_taper_distance") ?: 0.0
                if (value == true && (spacing == 0.0 || distance == 0.0)) {
                    notes.add(
                        WaveNote(
                            WaveNoteTone.WARN,
                            R.string.wave_note_corner_incomplete,
                            fix = WaveNoteFix(id = "initialize-corner-taper", labelRes = R.string.wave_note_init_corner_taper),
                        ),
                    )
                }
            }
            "wave_overhang_nozzle_temp" -> {
                if (numVal != null && numVal > 0.0) {
                    val safety = waveNozzleTempSafety(effective, activeToolheads)
                    if (numVal < safety.minSafeTemp) {
                        notes.add(
                            WaveNote(
                                WaveNoteTone.WARN,
                                R.string.wave_note_nozzle_temp_too_low,
                                listOf(formatNumber(numVal), safety.minSafeTemp.toString()),
                            ),
                        )
                    }
                }
            }
            "wave_overhang_floor_use_hilbert" -> {
                if (numOf("wave_overhang_floor_layers") == 0.0) {
                    notes.add(WaveNote(WaveNoteTone.INFO, R.string.wave_note_hilbert_disabled_floor_zero))
                }
            }
            "wave_overhang_floor_hilbert_layers", "wave_overhang_floor_speed_ramp" -> {
                val floors = numOf("wave_overhang_floor_layers")
                if (numVal != null && floors != null && numVal > floors) {
                    notes.add(
                        WaveNote(
                            WaveNoteTone.INFO,
                            R.string.wave_note_capped_by_floors,
                            listOf(formatNumber(floors)),
                        ),
                    )
                }
                if (option.key == "wave_overhang_floor_speed_ramp" && numVal != null && numVal > 0.0) {
                    val hilbertOn = resolvedValues["wave_overhang_floor_use_hilbert"]?.value == true
                    val printSpd = if (hilbertOn) (numOf("wave_overhang_floor_print_speed") ?: 0.0) else 0.0
                    val perimSpd = numOf("wave_overhang_floor_perimeter_speed") ?: 0.0
                    if (printSpd == 0.0 && perimSpd == 0.0) {
                        notes.add(WaveNote(WaveNoteTone.INFO, R.string.wave_note_nothing_to_ramp))
                    }
                }
            }
            "wave_overhang_floor_layers" -> {
                if (numVal == 0.0) {
                    notes.add(WaveNote(WaveNoteTone.INFO, R.string.wave_note_floor_zero))
                }
            }
            "wave_overhang_aux_fan_speed", "wave_overhang_floor_aux_fan_speed" -> {
                if (numVal != null && numVal >= 0.0 && !boolOf(effective["auxiliary_fan"], false)) {
                    notes.add(WaveNote(WaveNoteTone.WARN, R.string.wave_note_no_aux_fan))
                }
            }
        }
        return notes
    }

    fun resolve(
        snapshot: ProjectSettingsOverrideSnapshot,
        activeToolheads: List<Int>? = null,
        hasScopedWaveOverrides: Boolean = false,
    ): WaveSettingsState {
        val inherited = MiniJson.parseMap(snapshot.inheritedConfigJson)
        val overrides = MiniJson.parseMap(snapshot.overridesJson)
        val effective = MiniJson.parseMap(snapshot.effectiveConfigJson)

        val resolvedValues = LinkedHashMap<String, ResolvedEntry>(OPTIONS.size)
        for (option in OPTIONS) {
            val entry = when {
                overrides.containsKey(option.key) -> {
                    val raw = overrides[option.key]
                    val parsed = parseValue(option, raw)
                    if (parsed != null) ResolvedEntry(parsed, WaveValueSource.OVERRIDE)
                    else ResolvedEntry(option.engineDefault, WaveValueSource.OVERRIDE, rejected = formatRejectedRaw(raw))
                }
                inherited.containsKey(option.key) -> {
                    val raw = inherited[option.key]
                    val parsed = parseValue(option, raw)
                    if (parsed != null) ResolvedEntry(parsed, WaveValueSource.INHERITED)
                    else ResolvedEntry(option.engineDefault, WaveValueSource.INHERITED, rejected = formatRejectedRaw(raw))
                }
                else -> ResolvedEntry(option.engineDefault, WaveValueSource.DEFAULT)
            }
            resolvedValues[option.key] = entry
        }

        val masterOn = resolvedValues[MASTER_KEY]?.value == true
        val floorZero = (resolvedValues["wave_overhang_floor_layers"]?.value as? Number)?.toDouble() == 0.0

        var advancedOverrideCount = 0
        val compatOverrideKeys = mutableListOf<String>()

        val optionStates = OPTIONS.map { option ->
            val entry = resolvedValues[option.key]!!
            val floorBlocked = floorZero && option.key in FLOOR_DEPENDENT_KEYS
            val applies = option.key == MASTER_KEY || (masterOn && !floorBlocked && (option.requires ?: emptyList()).all {
                resolvedValues[it]?.value == true
            })
            val numVal = (entry.value as? Number)?.toDouble()
            val autoMode = option.passthrough != null && numVal != null && numVal == option.passthrough
            if (option.disclosureTier == WaveDisclosureTier.ADVANCED && (entry.source == WaveValueSource.OVERRIDE || entry.rejected != null)) {
                advancedOverrideCount += 1
            }
            if (option.disclosureTier == WaveDisclosureTier.COMPAT &&
                (entry.source == WaveValueSource.OVERRIDE || (entry.source == WaveValueSource.INHERITED && entry.value != option.engineDefault))
            ) {
                compatOverrideKeys.add(option.key)
            }
            val notes = if (applies || (masterOn && floorZero && option.key == "wave_overhang_floor_use_hilbert")) {
                computeOptionNotes(option, entry, resolvedValues, effective, activeToolheads)
            } else {
                emptyList()
            }
            WaveOptionState(
                option = option,
                value = entry.value,
                source = entry.source,
                applies = applies,
                autoMode = autoMode,
                rejected = entry.rejected,
                notes = notes,
            )
        }

        val allKeys = (inherited.keys + overrides.keys).toSet()
        val waveOverrideKeys = overrides.keys.filter { isWaveOverhangKey(it) }
        val unknownKeys = allKeys.filter { isWaveOverhangKey(it) && !OPTIONS_BY_KEY.containsKey(it) }.sorted()

        val notices = mutableListOf<WaveNotice>()
        if (!masterOn && hasScopedWaveOverrides) {
            notices.add(
                WaveNotice(
                    id = "scoped-wave-overrides",
                    messageRes = R.string.wave_notice_scoped_wave_overrides,
                ),
            )
        }
        if (masterOn) {
            if (!boolOf(effective["detect_overhang_wall"], true)) {
                notices.add(
                    WaveNotice(
                        id = "detect-overhang-wall-off",
                        messageRes = R.string.wave_notice_detect_overhang,
                        fixId = "enable-overhang-detection",
                        fixRes = R.string.wave_notice_turn_on,
                    ),
                )
            }
            if (intOf(effective["wall_loops"], 2) < 1) {
                notices.add(WaveNotice(id = "no-walls", messageRes = R.string.wave_notice_no_walls))
            }
            if (boolOf(effective["spiral_mode"], false)) {
                notices.add(WaveNotice(id = "spiral-vase", messageRes = R.string.wave_notice_spiral_vase))
            }
            val materials = waveMaterialAssessment(effective, activeToolheads)
            val materialEntries = waveMaterialAssessmentEntries(effective, activeToolheads)
            if (materials.poor.isNotEmpty()) {
                val label = if (!activeToolheads.isNullOrEmpty()) {
                    materialEntries.filter { it.poor }.joinToString(", ") { "Toolhead ${it.toolIndex + 1} (${it.material})" }
                } else {
                    materials.poor.joinToString(", ")
                }
                notices.add(WaveNotice(id = "material-poor", messageRes = R.string.wave_notice_material_poor, formatArgs = listOf(label)))
            }
            if (materials.untested.isNotEmpty()) {
                val label = if (!activeToolheads.isNullOrEmpty()) {
                    materialEntries.filter { !it.poor }.joinToString(", ") { "Toolhead ${it.toolIndex + 1} (${it.material})" }
                } else {
                    materials.untested.joinToString(", ")
                }
                notices.add(WaveNotice(id = "material-untested", messageRes = R.string.wave_notice_material_untested, formatArgs = listOf(label)))
            }
            val nozzles = waveNozzleDiametersForTools(effective, activeToolheads)
            if (nozzles.isNotEmpty()) {
                val firstBore = nozzles[0].nozzleDiameterMm
                val mixed = nozzles.any { abs(it.nozzleDiameterMm - firstBore) > 1e-4 }
                if (mixed) {
                    val detail = nozzles.joinToString(", ") {
                        "Toolhead ${it.toolIndex + 1}: ${formatNumber(it.nozzleDiameterMm)} mm (${formatNumber(it.suggestedFlow)} mm³/mm)"
                    }
                    notices.add(
                        WaveNotice(
                            id = "mixed-nozzle-bores",
                            messageRes = R.string.wave_notice_mixed_nozzle_bores,
                            formatArgs = listOf(detail),
                        ),
                    )
                } else {
                    val currentFlow = (resolvedValues["wave_overhang_flow_mm3_per_mm"]?.value as? Number)?.toDouble()
                    val suggested = waveFlowForNozzle(firstBore)
                    if (currentFlow != null && abs(suggested - currentFlow) >= 0.005) {
                        val flowStr = formatNumber(suggested)
                        notices.add(
                            WaveNotice(
                                id = "nozzle-flow-mismatch",
                                messageRes = R.string.wave_notice_nozzle_flow_mismatch,
                                formatArgs = listOf(formatNumber(currentFlow), formatNumber(firstBore), flowStr),
                                fixId = "use-nozzle-flow",
                                fixRes = R.string.wave_note_flow_use,
                                fixFormatArgs = listOf(flowStr),
                                fixValue = suggested,
                            ),
                        )
                    }
                }
            }
            val customTemp = (resolvedValues["wave_overhang_nozzle_temp"]?.value as? Number)?.toDouble()
            if (customTemp != null && customTemp > 0.0) {
                val safety = waveNozzleTempSafety(effective, activeToolheads)
                if (safety.divergentMultiMaterial) {
                    notices.add(
                        WaveNotice(
                            id = "multi-material-nozzle-temp",
                            messageRes = R.string.wave_notice_multi_material_nozzle_temp,
                            formatArgs = listOf(formatNumber(customTemp)),
                        ),
                    )
                }
            }
        }
        if (unknownKeys.isNotEmpty()) {
            val removable = unknownKeys.any { overrides.containsKey(it) }
            notices.add(
                WaveNotice(
                    id = "unknown-keys",
                    messageRes = R.string.wave_notice_remove_unknown,
                    pluralsRes = R.plurals.wave_notice_unknown_keys,
                    pluralCount = unknownKeys.size,
                    formatArgs = listOf(unknownKeys.size.toString(), unknownKeys.joinToString(", ")),
                    fixId = if (removable) "remove-unknown" else null,
                    fixRes = if (removable) R.string.wave_notice_remove_unknown else null,
                ),
            )
        }

        return WaveSettingsState(
            enabled = masterOn,
            options = optionStates,
            hasOverrides = waveOverrideKeys.isNotEmpty(),
            overrideCount = waveOverrideKeys.size,
            unknownKeys = unknownKeys,
            notices = notices,
            advancedOverrideCount = advancedOverrideCount,
            compatOverrideKeys = compatOverrideKeys,
        )
    }

    private fun inheritedResolvedValue(option: WaveOverhangOption, inherited: Map<String, Any?>): Any {
        if (inherited.containsKey(option.key)) {
            parseValue(option, inherited[option.key])?.let { return it }
        }
        return option.engineDefault
    }

    private fun valuesEqual(a: Any, b: Any): Boolean =
        if (a is Number && b is Number) abs(a.toDouble() - b.toDouble()) < 1e-9 else a == b

    fun withTargetOrClear(
        overrides: Map<String, Any?>,
        inherited: Map<String, Any?>,
        key: String,
        targetValue: Any,
    ): Map<String, Any?> {
        val option = OPTIONS_BY_KEY[key] ?: return overrides
        val next = overrides.toMutableMap()
        if (valuesEqual(inheritedResolvedValue(option, inherited), targetValue)) {
            next.remove(key)
        } else {
            next[key] = serializeValue(option, targetValue)
        }
        return next
    }

    fun withAuto(
        overridesJson: String,
        inheritedJson: String,
        key: String,
    ): String {
        val option = OPTIONS_BY_KEY[key] ?: return overridesJson
        val passthrough = option.passthrough ?: return overridesJson
        val target: Any = if (option.kind == WaveOptionKind.INT) passthrough.roundToInt() else passthrough
        val next = withTargetOrClear(MiniJson.parseMap(overridesJson), MiniJson.parseMap(inheritedJson), key, target)
        return MiniJson.serializeMap(next)
    }

    fun withCustom(
        overridesJson: String,
        effectiveJson: String,
        key: String,
        activeToolheads: List<Int>? = null,
    ): String {
        val option = OPTIONS_BY_KEY[key] ?: return overridesJson
        val initial = customInitialValue(option, MiniJson.parseMap(effectiveJson), activeToolheads)
        val map = MiniJson.parseMap(overridesJson).toMutableMap()
        map[key] = serializeValue(option, initial)
        return MiniJson.serializeMap(map)
    }

    fun withCornerTaperInit(overridesJson: String, state: WaveSettingsState): String {
        val spacing = (state.options.find { it.option.key == "wave_overhang_line_spacing" }?.value as? Number)?.toDouble()
            ?.takeIf { it > 0.0 } ?: 0.35
        val cornerSpacing = (kotlin.math.round(spacing * 50.0) / 100.0).coerceIn(0.01, 2.0)
        val map = MiniJson.parseMap(overridesJson).toMutableMap()
        map["wave_overhang_line_spacing_corner"] = formatNumber(cornerSpacing)
        map["wave_overhang_corner_taper_distance"] = "3"
        return MiniJson.serializeMap(map)
    }

    fun withValue(overridesJson: String, key: String, value: Any): String {
        val option = OPTIONS_BY_KEY[key] ?: return overridesJson
        if (valueProblem(option, value) != null) return overridesJson
        val map = MiniJson.parseMap(overridesJson).toMutableMap()
        map[key] = serializeValue(option, value)
        return MiniJson.serializeMap(map)
    }

    fun withoutValue(overridesJson: String, key: String): String {
        val map = MiniJson.parseMap(overridesJson).toMutableMap()
        map.remove(key)
        return MiniJson.serializeMap(map)
    }

    fun withoutOverrides(overridesJson: String): String {
        val map = MiniJson.parseMap(overridesJson).filterKeys { !isWaveOverhangKey(it) }
        return MiniJson.serializeMap(map)
    }

    fun withNoticeFix(
        overridesJson: String,
        fixId: String,
        inheritedJson: String = "{}",
        fixValue: Any? = null,
    ): String {
        val map = MiniJson.parseMap(overridesJson).toMutableMap()
        when (fixId) {
            "enable-overhang-detection" -> map["detect_overhang_wall"] = "1"
            "use-nozzle-flow" -> {
                if (fixValue != null) {
                    return MiniJson.serializeMap(
                        withTargetOrClear(map, MiniJson.parseMap(inheritedJson), "wave_overhang_flow_mm3_per_mm", fixValue),
                    )
                }
            }
            "remove-unknown" -> {
                val toRemove = map.keys.filter { isWaveOverhangKey(it) && !OPTIONS_BY_KEY.containsKey(it) }
                for (k in toRemove) map.remove(k)
            }
        }
        return MiniJson.serializeMap(map)
    }

    fun withBatchOverrides(
        overrides: Map<String, Any?>,
        aliases: Map<String, Any?> = emptyMap(),
        waveOverrides: Map<String, Any?> = emptyMap(),
        resetWaveOverhangs: Boolean = false,
    ): WaveBatchResult {
        val errors = mutableListOf<WaveBatchError>()
        val inertWarnings = mutableListOf<String>()

        for (key in aliases.keys) {
            if (waveOverrides.containsKey(key)) {
                errors.add(WaveBatchError(key, "conflict"))
            }
        }

        val combined = LinkedHashMap<String, Any?>()
        for ((k, v) in aliases) {
            if (!waveOverrides.containsKey(k)) combined[k] = v
        }
        for ((k, v) in waveOverrides) {
            if (!aliases.containsKey(k)) combined[k] = v
        }

        val next = (if (resetWaveOverhangs) overrides.filterKeys { !isWaveOverhangKey(it) } else overrides).toMutableMap()

        for ((key, raw) in combined) {
            val opt = OPTIONS_BY_KEY[key]
            if (opt == null) {
                errors.add(WaveBatchError(key, "unknown"))
                continue
            }
            if (raw == null) {
                next.remove(key)
                continue
            }
            val parsed = parseValue(opt, raw)
            if (parsed == null) {
                val code = when (opt.kind) {
                    WaveOptionKind.ENUM -> "choice"
                    WaveOptionKind.BOOL -> "bool"
                    WaveOptionKind.INT -> "integer"
                    WaveOptionKind.FLOAT -> "number"
                }
                errors.add(WaveBatchError(key, code, opt.min, opt.max, opt.choices))
                continue
            }
            val problem = valueProblem(opt, parsed)
            if (problem != null) {
                errors.add(WaveBatchError(key, problem.code, problem.min, problem.max, problem.choices))
                continue
            }
            next[key] = serializeValue(opt, parsed)
            if (opt.inert) inertWarnings.add(key)
        }

        return if (errors.isNotEmpty()) {
            WaveBatchResult(ok = false, errors = errors)
        } else {
            WaveBatchResult(ok = true, overrides = next, inertWarnings = inertWarnings)
        }
    }
}

internal object MiniJson {
    fun parseMap(text: String): Map<String, Any?> = ConfigMapJson.parseObject(text)
    fun serializeMap(map: Map<String, Any?>): String = ConfigMapJson.serializeObject(map)
}
