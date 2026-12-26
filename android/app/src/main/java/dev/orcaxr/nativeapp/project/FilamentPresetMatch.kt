package dev.orcaxr.nativeapp.project

import dev.orcaxr.core.FilamentPresetMatcher
import dev.orcaxr.core.ProjectIntents

/**
 * Binds a printer's reported filament slot to the filament preset that actually
 * describes it, delegating to Rust `orcaxr_project::settings::catalog` via JNI
 * (`FilamentPresetMatcher.evaluate`) with an exact pure-JVM fallback for host
 * unit tests that run without loading `liborcaxr_core.so`.
 */
data class ReportedFilamentSlot(
    val material: String,
    val subType: String? = null,
    val vendor: String? = null,
    val materialRaw: String? = null,
)

data class FilamentPresetCandidate(
    val presetId: String,
    val presetName: String,
    val material: String,
    val vendor: String? = null,
    val isSupport: Boolean = false,
    val isSoluble: Boolean = false,
)

data class FilamentPresetMatch(
    val presetId: String,
    val vendorMatched: Boolean,
    val gradeMatched: Boolean,
)

object FilamentPresetMatching {
    private fun units(value: String): List<Int> = List(value.length) { value[it].code }
    private fun optUnits(value: String?): ProjectIntents.OptionalText =
        if (value != null) ProjectIntents.OptionalText.Value(units(value)) else ProjectIntents.OptionalText.Absent(ProjectIntents.Empty)
    private fun text(units: List<Int>): String = String(CharArray(units.size) { units[it].toChar() })

    private fun toWire(candidate: FilamentPresetCandidate): ProjectIntents.FilamentPresetMatchCandidate =
        ProjectIntents.FilamentPresetMatchCandidate(
            presetId = units(candidate.presetId),
            presetName = units(candidate.presetName),
            material = units(candidate.material),
            vendor = optUnits(candidate.vendor),
            isSupport = candidate.isSupport,
            isSoluble = candidate.isSoluble,
        )

    private fun toWire(slot: ReportedFilamentSlot): ProjectIntents.FilamentPresetMatchSlot =
        ProjectIntents.FilamentPresetMatchSlot(
            material = units(slot.material),
            subType = optUnits(slot.subType),
            vendor = optUnits(slot.vendor),
            materialRaw = optUnits(slot.materialRaw),
        )

    fun fold(value: String?): String =
        (value ?: "").lowercase().filter { it.isLetterOrDigit() }

    fun words(value: String): List<String> =
        value.split("\\s+".toRegex()).filter { it.isNotEmpty() }

    fun presetHead(presetName: String): String =
        presetName.split("@")[0].trim()

    fun filamentPresetVendor(candidate: FilamentPresetCandidate): String {
        val declared = candidate.vendor?.trim()
        if (!declared.isNullOrEmpty()) return declared
        return words(presetHead(candidate.presetName)).firstOrNull().orEmpty()
    }

    fun filamentPresetGrade(candidate: FilamentPresetCandidate): String {
        var remaining = words(presetHead(candidate.presetName))
        val vendor = words(filamentPresetVendor(candidate))
        if (vendor.isNotEmpty() && vendor.size <= remaining.size && vendor.indices.all { fold(remaining[it]) == fold(vendor[it]) }) {
            remaining = remaining.drop(vendor.size)
        }
        if (remaining.isNotEmpty() && fold(remaining[0]) == fold(candidate.material)) {
            remaining = remaining.drop(1)
        }
        return remaining.joinToString(" ")
    }

    private fun containsWordPhraseCi(haystack: String, phrase: String): Boolean {
        val h = haystack.lowercase()
        val p = phrase.lowercase()
        if (p.isEmpty()) return false
        var start = 0
        while (start < h.length) {
            val idx = h.indexOf(p, start)
            if (idx < 0) return false
            val beforeOk = idx == 0 || !h[idx - 1].isLetterOrDigit()
            val afterIdx = idx + p.length
            val afterOk = afterIdx >= h.length || !h[afterIdx].isLetterOrDigit()
            if (beforeOk && afterOk) return true
            start = idx + 1
        }
        return false
    }

    private fun isBreakawaySupportText(value: String?): Boolean {
        val trimmed = value?.trim().orEmpty()
        if (trimmed.isEmpty()) return false
        return containsWordPhraseCi(trimmed, "breakaway") ||
            containsWordPhraseCi(trimmed, "support for pla") ||
            containsWordPhraseCi(trimmed, "support w") ||
            containsWordPhraseCi(trimmed, "pla-s") ||
            containsWordPhraseCi(trimmed, "pla s")
    }

    private fun isSupportSlotTagged(slot: ReportedFilamentSlot): Boolean {
        val fields = listOfNotNull(slot.subType, slot.materialRaw, slot.material)
        return fields.any { field ->
            isBreakawaySupportText(field) ||
                containsWordPhraseCi(field, "support") ||
                containsWordPhraseCi(field, "soluble")
        }
    }

    private fun isSupportPreset(candidate: FilamentPresetCandidate): Boolean =
        candidate.isSupport || candidate.isSoluble || isBreakawaySupportText(candidate.presetName)

    private fun canonicalSupportGrade(grade: String, candidateName: String? = null): String {
        if (isBreakawaySupportText(grade) || isBreakawaySupportText(candidateName)) return "breakaway"
        return fold(grade)
    }

    fun materialMatches(candidate: FilamentPresetCandidate, slot: ReportedFilamentSlot): Boolean {
        val wanted = fold(slot.material)
        return wanted.isNotEmpty() && fold(candidate.material) == wanted
    }

    fun filamentPresetAgreesWithSlot(candidate: FilamentPresetCandidate, slot: ReportedFilamentSlot): Boolean {
        try {
            val reply = FilamentPresetMatcher.evaluate(
                ProjectIntents.FilamentPresetMatchRequest.Agrees(
                    ProjectIntents.FilamentPresetAgreesLookup(toWire(candidate), toWire(slot)),
                ),
            )
            if (reply is ProjectIntents.FilamentPresetMatchReply.Agrees) return reply.value
        } catch (_: LinkageError) {
            // Pure-JVM unit tests without native JNI library fall through to the exact mirror below.
        }
        return fallbackAgrees(candidate, slot)
    }

    fun matchFilamentPreset(
        candidates: List<FilamentPresetCandidate>,
        slot: ReportedFilamentSlot,
    ): FilamentPresetMatch? {
        try {
            val reply = FilamentPresetMatcher.evaluate(
                ProjectIntents.FilamentPresetMatchRequest.Match(
                    ProjectIntents.FilamentPresetMatchLookup(candidates.map(::toWire), toWire(slot)),
                ),
            )
            return when (reply) {
                is ProjectIntents.FilamentPresetMatchReply.Matched -> FilamentPresetMatch(
                    presetId = text(reply.value.presetId),
                    vendorMatched = reply.value.vendorMatched,
                    gradeMatched = reply.value.gradeMatched,
                )
                is ProjectIntents.FilamentPresetMatchReply.Unmatched -> null
                is ProjectIntents.FilamentPresetMatchReply.Agrees -> null
            }
        } catch (_: LinkageError) {
            // Pure-JVM unit tests without native JNI library fall through to the exact mirror below.
        }
        return fallbackMatch(candidates, slot)
    }

    private fun fallbackAgrees(candidate: FilamentPresetCandidate, slot: ReportedFilamentSlot): Boolean {
        if (!materialMatches(candidate, slot)) return false
        val slotSupport = isSupportSlotTagged(slot)
        val presetSupport = isSupportPreset(candidate)
        if (slotSupport != presetSupport) return false
        val vendor = fold(slot.vendor)
        if (vendor.isNotEmpty() && fold(filamentPresetVendor(candidate)) != vendor) return false
        val grade = fold(slot.subType)
        if (grade.isNotEmpty()) {
            val wantedCanonical = canonicalSupportGrade(slot.subType.orEmpty())
            val presetCanonical = canonicalSupportGrade(filamentPresetGrade(candidate), candidate.presetName)
            if (presetCanonical != wantedCanonical) return false
        }
        return true
    }

    private fun shorterName(a: String, b: String): Boolean =
        if (a.length != b.length) a.length < b.length else a < b

    private fun fallbackMatch(
        candidates: List<FilamentPresetCandidate>,
        slot: ReportedFilamentSlot,
    ): FilamentPresetMatch? {
        val wantedVendor = fold(slot.vendor)
        val wantedGrade = fold(slot.subType)
        val wantedCanonical = canonicalSupportGrade(slot.subType.orEmpty())
        val slotSupport = isSupportSlotTagged(slot)
        var best: FilamentPresetCandidate? = null
        var bestScore = -1
        var bestVendor = false
        var bestGrade = false

        for (candidate in candidates) {
            if (!materialMatches(candidate, slot)) continue
            val presetSupport = isSupportPreset(candidate)
            if (slotSupport && !presetSupport) continue
            if (!slotSupport && presetSupport) continue
            val vendorMatched = wantedVendor.isNotEmpty() && fold(filamentPresetVendor(candidate)) == wantedVendor
            val rawGrade = filamentPresetGrade(candidate)
            val presetGrade = fold(rawGrade)
            val gradeMatched = if (slotSupport) {
                wantedCanonical.isNotEmpty() && canonicalSupportGrade(rawGrade, candidate.presetName) == wantedCanonical
            } else {
                presetGrade == wantedGrade
            }
            val score = (if (vendorMatched) 8 else 0) + (if (gradeMatched) 4 else 0) + (if (presetGrade.isEmpty()) 1 else 0)
            if (best == null || score > bestScore || (score == bestScore && shorterName(candidate.presetName, best.presetName))) {
                best = candidate
                bestScore = score
                bestVendor = vendorMatched
                bestGrade = gradeMatched
            }
        }
        return best?.let { FilamentPresetMatch(it.presetId, bestVendor, bestGrade) }
    }
}
