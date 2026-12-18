package dev.orcaxr.nativeapp.prepare

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalMinimumInteractiveComponentSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import dev.orcaxr.core.ProjectSettingsOverrideSnapshot
import dev.orcaxr.nativeapp.R
import dev.orcaxr.nativeapp.project.ProjectModel
import dev.orcaxr.nativeapp.shell.ActionTooltip
import dev.orcaxr.nativeapp.theme.LocalOrcaTheme
import dev.orcaxr.nativeapp.theme.OrcaThemes
import dev.orcaxr.nativeapp.ui.studio.StudioBadge
import dev.orcaxr.nativeapp.ui.studio.StudioBadgeTone
import dev.orcaxr.nativeapp.ui.studio.StudioCollapsibleCard
import dev.orcaxr.nativeapp.ui.studio.StudioSelectRow

private val EMPTY_WAVE_STATE: WaveSettingsState by lazy {
    WaveOverhangs.resolve(
        ProjectSettingsOverrideSnapshot(
            inheritedConfigJson = "{}",
            overridesJson = "{}",
            effectiveConfigJson = "{}",
            sourceRevision = 0L,
            sourceHash = "",
        ),
    )
}

/**
 * The Wave Overhangs Card: progressive-disclosure surface backed by the shared
 * contract (`contracts/wave-overhangs.json`) via [WaveOverhangs].
 *
 * Layout when enabled:
 * 1. Master switch + card-level warnings/fixes.
 * 2. 6 static Essential controls (`WaveDisclosureTier.ESSENTIAL`).
 * 3. One collapsed `Advanced` disclosure (with `"N modified"` badge) holding
 *    upstream-ordered groups.
 * 4. Conditional `Compatibility (inactive)` disclosure shown only when an inert
 *    key is overridden or inherited non-default.
 * 5. `About wave overhangs` disclosure.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun WaveOverhangsCard(project: ProjectModel, modifier: Modifier = Modifier) {
    LaunchedEffect(project.view.revision) {
        if (project.waveSettings == null) project.refreshWaveSettings()
    }

    val loaded = project.waveSettings
    val state = loaded ?: EMPTY_WAVE_STATE
    val controlsEnabled = !project.busy && loaded != null

    // Keep operator's expand/collapse choice when toggling OFF; auto-expand when turned ON.
    var expanded by rememberSaveable { mutableStateOf(state.enabled) }
    LaunchedEffect(state.enabled) {
        if (state.enabled) expanded = true
    }

    var advancedOpen by rememberSaveable { mutableStateOf(false) }
    var compatOpen by rememberSaveable { mutableStateOf(false) }
    var openTips by remember { mutableStateOf(emptySet<String>()) }
    var aboutOpen by rememberSaveable { mutableStateOf(false) }

    val minTouch = LocalMinimumInteractiveComponentSize.current
    val compactPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp)

    val subtitle = when {
        !state.enabled -> stringResource(R.string.wave_summary_off)
        state.overrideCount > 0 -> stringResource(R.string.wave_summary_on_overrides, state.overrideCount)
        else -> stringResource(R.string.wave_summary_on)
    }

    val masterOption = state.options.firstOrNull { it.option.key == WaveOverhangs.MASTER_KEY }
    val masterLabel = stringResource(R.string.wave_master_label)
    val masterHelpDesc = stringResource(R.string.wave_option_help, masterLabel)

    StudioCollapsibleCard(
        title = stringResource(R.string.wave_title),
        expanded = expanded,
        onToggle = { expanded = !expanded },
        badge = stringResource(R.string.wave_experimental),
        badgeTone = if (state.enabled) StudioBadgeTone.Accent else StudioBadgeTone.Warn,
        subtitle = subtitle,
        modifier = modifier,
        trailingHeader = if (state.hasOverrides) {
            {
                ActionTooltip(stringResource(R.string.wave_reset_hint)) {
                    TextButton(
                        onClick = project::resetWaveSettings,
                        enabled = controlsEnabled,
                        contentPadding = compactPadding,
                    ) {
                        Text(stringResource(R.string.wave_reset), style = MaterialTheme.typography.labelMedium)
                    }
                }
            }
        } else null,
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            // 1. Master Switch + tooltip toggle + clear override
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = minTouch),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Row(
                        modifier = Modifier
                            .weight(1f)
                            .heightIn(min = minTouch)
                            .toggleable(
                                value = state.enabled,
                                enabled = controlsEnabled,
                                role = Role.Switch,
                                onValueChange = { project.setWaveSetting(WaveOverhangs.MASTER_KEY, it) },
                            ),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Switch(
                            checked = state.enabled,
                            onCheckedChange = null,
                            enabled = controlsEnabled,
                        )
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = masterLabel,
                                style = MaterialTheme.typography.bodyMedium,
                                fontWeight = FontWeight.Medium,
                            )
                            if (masterOption != null) {
                                WaveSourceCaption(masterOption.source)
                            }
                        }
                    }

                    val masterTipOpen = WaveOverhangs.MASTER_KEY in openTips
                    WaveHelpButton(
                        tipOpen = masterTipOpen,
                        contentDescription = masterHelpDesc,
                        onClick = {
                            openTips = if (masterTipOpen) openTips - WaveOverhangs.MASTER_KEY else openTips + WaveOverhangs.MASTER_KEY
                        },
                    )

                    if (masterOption?.source == WaveValueSource.OVERRIDE) {
                        WaveClearButton(
                            enabled = controlsEnabled,
                            onClick = { project.clearWaveSetting(WaveOverhangs.MASTER_KEY) },
                        )
                    }
                }

                AnimatedVisibility(visible = WaveOverhangs.MASTER_KEY in openTips) {
                    Text(
                        text = stringResource(R.string.wave_tip_wave_overhangs),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(start = 4.dp, bottom = 2.dp),
                    )
                }

                if (masterOption != null && masterOption.notes.isNotEmpty()) {
                    WaveNotesList(
                        notes = masterOption.notes,
                        enabled = controlsEnabled,
                        onFix = { fix -> handleNoteFix(project, WaveOverhangs.MASTER_KEY, fix) },
                    )
                }
            }

            // 2. Card-level Notices
            for (notice in state.notices) {
                val isWarn = notice.id == "material-poor" ||
                    notice.id == "detect-overhang-wall-off" ||
                    notice.id == "no-walls" ||
                    notice.id == "spiral-vase" ||
                    notice.id == "unknown-keys" ||
                    notice.id == "nozzle-flow-mismatch" ||
                    notice.id == "mixed-nozzle-bores" ||
                    notice.id == "multi-material-nozzle-temp"
                val noticeText = if (notice.pluralsRes != null) {
                    pluralStringResource(notice.pluralsRes, notice.pluralCount, *notice.formatArgs.toTypedArray())
                } else if (notice.formatArgs.isNotEmpty()) {
                    stringResource(notice.messageRes, *notice.formatArgs.toTypedArray())
                } else {
                    stringResource(notice.messageRes)
                }
                val bgColor = if (isWarn) MaterialTheme.colorScheme.errorContainer else MaterialTheme.colorScheme.secondaryContainer
                val fgColor = if (isWarn) MaterialTheme.colorScheme.onErrorContainer else MaterialTheme.colorScheme.onSecondaryContainer

                Surface(
                    shape = MaterialTheme.shapes.small,
                    color = bgColor,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(
                        modifier = Modifier.padding(10.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(
                            text = noticeText,
                            style = MaterialTheme.typography.bodySmall,
                            color = fgColor,
                        )
                        if (notice.fixId != null) {
                            val fixText = if (notice.fixFormatArgs.isNotEmpty()) {
                                stringResource(
                                    notice.fixRes ?: R.string.wave_notice_turn_on,
                                    *notice.fixFormatArgs.toTypedArray(),
                                )
                            } else {
                                stringResource(notice.fixRes ?: R.string.wave_notice_turn_on)
                            }
                            OutlinedButton(
                                onClick = { project.fixWaveNotice(notice.fixId, notice.fixValue) },
                                enabled = controlsEnabled,
                                contentPadding = compactPadding,
                            ) {
                                Text(
                                    text = fixText,
                                    style = MaterialTheme.typography.labelMedium,
                                )
                            }
                        }
                    }
                }
            }

            // 3. Essential controls + Advanced disclosure + conditional Compatibility footer
            if (state.enabled) {
                val essentialEntries = state.options.filter {
                    it.option.disclosureTier == WaveDisclosureTier.ESSENTIAL && it.applies
                }
                Column(
                    modifier = Modifier.fillMaxWidth(),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    for (optState in essentialEntries) {
                        val key = optState.option.key
                        val tipOpen = key in openTips
                        WaveOptionRow(
                            state = optState,
                            enabled = controlsEnabled,
                            tipOpen = tipOpen,
                            onToggleTip = {
                                openTips = if (tipOpen) openTips - key else openTips + key
                            },
                            onSet = { project.setWaveSetting(key, it) },
                            onStep = { dir -> project.stepWaveSetting(key, dir) },
                            onAuto = { project.setWaveAuto(key) },
                            onCustom = { project.setWaveCustom(key) },
                            onClear = { project.clearWaveSetting(key) },
                            onNoteFix = { fix -> handleNoteFix(project, key, fix) },
                        )
                    }
                }

                // Single collapsed Advanced disclosure
                HorizontalDivider(color = Color(LocalOrcaTheme.current.tokens.color.stroke))
                Column(
                    modifier = Modifier.fillMaxWidth(),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = minTouch)
                            .clickable(role = Role.Button) { advancedOpen = !advancedOpen }
                            .padding(vertical = 2.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(
                            text = if (advancedOpen) "▾" else "▸",
                            style = MaterialTheme.typography.labelLarge,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        Text(
                            text = stringResource(R.string.wave_advanced),
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.weight(1f),
                        )
                        if (state.advancedOverrideCount > 0) {
                            StudioBadge(
                                text = stringResource(R.string.wave_advanced_modified, state.advancedOverrideCount.toString()),
                                tone = StudioBadgeTone.Accent,
                            )
                        }
                    }

                    AnimatedVisibility(visible = advancedOpen) {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(start = 4.dp, bottom = 4.dp),
                            verticalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            for (group in WaveOptionGroup.ALL) {
                                val entries = state.options.filter {
                                    it.option.group === group &&
                                        it.option.disclosureTier == WaveDisclosureTier.ADVANCED &&
                                        it.applies
                                }
                                if (entries.isEmpty()) continue
                                Text(
                                    text = stringResource(group.labelRes),
                                    style = MaterialTheme.typography.labelMedium,
                                    fontWeight = FontWeight.SemiBold,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    modifier = Modifier.padding(top = 4.dp),
                                )
                                for (optState in entries) {
                                    val key = optState.option.key
                                    val tipOpen = key in openTips
                                    WaveOptionRow(
                                        state = optState,
                                        enabled = controlsEnabled,
                                        tipOpen = tipOpen,
                                        onToggleTip = {
                                            openTips = if (tipOpen) openTips - key else openTips + key
                                        },
                                        onSet = { project.setWaveSetting(key, it) },
                                        onStep = { dir -> project.stepWaveSetting(key, dir) },
                                        onAuto = { project.setWaveAuto(key) },
                                        onCustom = { project.setWaveCustom(key) },
                                        onClear = { project.clearWaveSetting(key) },
                                        onNoteFix = { fix -> handleNoteFix(project, key, fix) },
                                    )
                                }
                            }
                        }
                    }
                }

                // Conditional Compatibility footer
                if (state.compatOverrideKeys.isNotEmpty()) {
                    val compatSet = state.compatOverrideKeys.toSet()
                    val compatEntries = state.options.filter {
                        it.option.disclosureTier == WaveDisclosureTier.COMPAT && it.option.key in compatSet
                    }
                    HorizontalDivider(color = Color(LocalOrcaTheme.current.tokens.color.stroke))
                    Column(
                        modifier = Modifier.fillMaxWidth(),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(min = minTouch)
                                .clickable(role = Role.Button) { compatOpen = !compatOpen }
                                .padding(vertical = 2.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Text(
                                text = if (compatOpen) "▾" else "▸",
                                style = MaterialTheme.typography.labelLarge,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                            Text(
                                text = stringResource(R.string.wave_compat),
                                style = MaterialTheme.typography.titleSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                modifier = Modifier.weight(1f),
                            )
                        }
                        AnimatedVisibility(visible = compatOpen) {
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(start = 4.dp, bottom = 4.dp),
                                verticalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                                for (optState in compatEntries) {
                                    val key = optState.option.key
                                    val tipOpen = key in openTips
                                    WaveOptionRow(
                                        state = optState,
                                        enabled = controlsEnabled,
                                        tipOpen = tipOpen,
                                        onToggleTip = {
                                            openTips = if (tipOpen) openTips - key else openTips + key
                                        },
                                        onSet = { project.setWaveSetting(key, it) },
                                        onStep = { dir -> project.stepWaveSetting(key, dir) },
                                        onAuto = { project.setWaveAuto(key) },
                                        onCustom = { project.setWaveCustom(key) },
                                        onClear = { project.clearWaveSetting(key) },
                                        onNoteFix = { fix -> handleNoteFix(project, key, fix) },
                                    )
                                }
                            }
                        }
                    }
                }
            }

            // 4. About section
            HorizontalDivider(color = Color(LocalOrcaTheme.current.tokens.color.stroke))
            Column(modifier = Modifier.fillMaxWidth()) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = minTouch)
                        .clickable(role = Role.Button) { aboutOpen = !aboutOpen },
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Text(
                        text = if (aboutOpen) "▾" else "▸",
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.primary,
                    )
                    Text(
                        text = stringResource(R.string.wave_about),
                        style = MaterialTheme.typography.labelMedium,
                        fontWeight = FontWeight.Medium,
                        color = MaterialTheme.colorScheme.primary,
                    )
                }

                AnimatedVisibility(visible = aboutOpen) {
                    Column(
                        modifier = Modifier.padding(start = 10.dp, top = 4.dp, bottom = 2.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        for (resId in listOf(
                            R.string.wave_about_how,
                            R.string.wave_about_material,
                            R.string.wave_about_span,
                            R.string.wave_about_floor,
                            R.string.wave_about_detection,
                        )) {
                            Text(
                                text = "• " + stringResource(resId),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                            )
                        }
                        Text(
                            text = stringResource(R.string.wave_about_credits, WaveOverhangs.UPSTREAM_RELEASE),
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }
    }
}

private fun handleNoteFix(project: ProjectModel, key: String, fix: WaveNoteFix) {
    when (fix.id) {
        "initialize-corner-taper" -> project.initWaveCornerTaper()
        "use-nozzle-flow" -> project.fixWaveNotice("use-nozzle-flow", fix.value)
        else -> fix.value?.let { project.setWaveSetting(key, it) }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun WaveOptionRow(
    state: WaveOptionState,
    enabled: Boolean,
    tipOpen: Boolean,
    onToggleTip: () -> Unit,
    onSet: (Any) -> Unit,
    onStep: (Int) -> Unit,
    onAuto: () -> Unit,
    onCustom: () -> Unit,
    onClear: () -> Unit,
    onNoteFix: (WaveNoteFix) -> Unit,
) {
    val option = state.option
    val interactive = enabled && !option.inert
    val minTouch = LocalMinimumInteractiveComponentSize.current
    val labelText = stringResource(option.labelRes)
    val labelWithUnit = if (option.unit != null) "$labelText (${option.unit})" else labelText
    val helpDesc = stringResource(R.string.wave_option_help, labelText)

    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        when (option.kind) {
            WaveOptionKind.BOOL -> {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = minTouch),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Row(
                        modifier = Modifier
                            .weight(1f)
                            .heightIn(min = minTouch)
                            .toggleable(
                                value = state.value == true,
                                enabled = interactive,
                                role = Role.Switch,
                                onValueChange = onSet,
                            ),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = labelText,
                                style = MaterialTheme.typography.bodyMedium,
                                color = if (option.inert) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface,
                            )
                            WaveSourceCaption(state.source)
                        }
                        Switch(
                            checked = state.value == true,
                            onCheckedChange = null,
                            enabled = interactive,
                        )
                    }
                    WaveHelpButton(tipOpen = tipOpen, contentDescription = helpDesc, onClick = onToggleTip)
                    if (state.source == WaveValueSource.OVERRIDE) {
                        WaveClearButton(enabled = enabled, onClick = onClear)
                    }
                }
            }

            WaveOptionKind.ENUM -> {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        EnumSelector(
                            label = labelText,
                            value = state.value.toString(),
                            choices = option.choices ?: emptyList(),
                            enabled = interactive,
                            onSelect = onSet,
                        )
                        WaveSourceCaption(state.source)
                    }
                    WaveHelpButton(tipOpen = tipOpen, contentDescription = helpDesc, onClick = onToggleTip)
                    if (state.source == WaveValueSource.OVERRIDE) {
                        WaveClearButton(enabled = enabled, onClick = onClear)
                    }
                }
            }

            WaveOptionKind.INT, WaveOptionKind.FLOAT -> {
                var problem by remember(option.key, state.value) { mutableStateOf<WaveValueProblem?>(null) }

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = labelWithUnit,
                            style = MaterialTheme.typography.bodyMedium,
                            color = if (option.inert) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface,
                        )
                        WaveSourceCaption(state.source)
                    }
                    WaveHelpButton(tipOpen = tipOpen, contentDescription = helpDesc, onClick = onToggleTip)
                    if (state.source == WaveValueSource.OVERRIDE) {
                        WaveClearButton(enabled = enabled, onClick = onClear)
                    }
                }

                // Auto / Normal vs Custom chips for passthrough options
                if (option.passthrough != null) {
                    val isAuto = state.autoMode && problem == null
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        OutlinedButton(
                            onClick = {
                                problem = null
                                onAuto()
                            },
                            enabled = interactive,
                            contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                            colors = if (isAuto) {
                                ButtonDefaults.outlinedButtonColors(
                                    containerColor = MaterialTheme.colorScheme.primaryContainer,
                                    contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
                                )
                            } else {
                                ButtonDefaults.outlinedButtonColors()
                            },
                        ) {
                            Text(
                                text = stringResource(R.string.wave_mode_auto),
                                style = MaterialTheme.typography.labelSmall,
                            )
                        }
                        OutlinedButton(
                            onClick = {
                                problem = null
                                onCustom()
                            },
                            enabled = interactive,
                            contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                            colors = if (!isAuto) {
                                ButtonDefaults.outlinedButtonColors(
                                    containerColor = MaterialTheme.colorScheme.primaryContainer,
                                    contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
                                )
                            } else {
                                ButtonDefaults.outlinedButtonColors()
                            },
                        ) {
                            Text(
                                text = stringResource(R.string.wave_mode_custom),
                                style = MaterialTheme.typography.labelSmall,
                            )
                        }
                    }
                }

                val showNumeric = option.passthrough == null || !state.autoMode || problem != null
                if (showNumeric) {
                    val currentNum = (state.value as? Number)?.toDouble() ?: (option.engineDefault as? Number)?.toDouble() ?: 0.0
                    val canStepDown = interactive && (option.min == null || currentNum > option.min + 1e-9)
                    val canStepUp = interactive && (option.max == null || currentNum < option.max - 1e-9)

                    WaveNumericStepperField(
                        option = option,
                        canonicalText = WaveOverhangs.formatNumber(state.value),
                        enabled = interactive,
                        canStepDown = canStepDown,
                        canStepUp = canStepUp,
                        hasError = problem != null,
                        contentDescription = labelWithUnit,
                        onStep = { direction ->
                            problem = null
                            onStep(direction)
                        },
                        onCommitText = { raw ->
                            val (parsed, validationProblem) = WaveOverhangs.parseAndValidateNumericInput(option, raw)
                            if (validationProblem != null) {
                                problem = validationProblem
                                false
                            } else {
                                problem = null
                                if (parsed != null && parsed != state.value) onSet(parsed)
                                true
                            }
                        },
                        onClearError = { problem = null },
                    )
                }

                val currentProblem = problem
                if (currentProblem != null) {
                    val errorText = if (currentProblem.formatArgs.isNotEmpty()) {
                        stringResource(currentProblem.messageRes, *currentProblem.formatArgs.toTypedArray())
                    } else {
                        stringResource(currentProblem.messageRes)
                    }
                    Text(
                        text = errorText,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.error,
                    )
                }
            }
        }

        AnimatedVisibility(visible = tipOpen) {
            Text(
                text = stringResource(option.tooltipRes),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(start = 2.dp),
            )
        }

        if (state.notes.isNotEmpty()) {
            WaveNotesList(
                notes = state.notes,
                enabled = interactive,
                onFix = onNoteFix,
            )
        }
    }
}

@Composable
private fun WaveSourceCaption(source: WaveValueSource) {
    Text(
        text = stringResource(source.labelRes),
        style = MaterialTheme.typography.labelSmall,
        color = if (source == WaveValueSource.OVERRIDE) {
            MaterialTheme.colorScheme.primary
        } else {
            MaterialTheme.colorScheme.onSurfaceVariant
        },
    )
}

@Composable
private fun WaveHelpButton(
    tipOpen: Boolean,
    contentDescription: String,
    onClick: () -> Unit,
) {
    IconButton(onClick = onClick) {
        Text(
            text = "?",
            style = MaterialTheme.typography.labelMedium,
            fontWeight = FontWeight.Bold,
            color = if (tipOpen) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.semantics { this.contentDescription = contentDescription },
        )
    }
}

@Composable
private fun WaveClearButton(enabled: Boolean, onClick: () -> Unit) {
    ActionTooltip(stringResource(R.string.wave_clear)) {
        IconButton(onClick = onClick, enabled = enabled) {
            Icon(
                painter = painterResource(R.drawable.ic_symbol_undo),
                contentDescription = stringResource(R.string.wave_clear),
                modifier = Modifier.size(18.dp),
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun WaveNotesList(
    notes: List<WaveNote>,
    enabled: Boolean,
    onFix: (WaveNoteFix) -> Unit,
) {
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        for (note in notes) {
            val text = if (note.formatArgs.isNotEmpty()) {
                stringResource(note.messageRes, *note.formatArgs.toTypedArray())
            } else {
                stringResource(note.messageRes)
            }
            val color = if (note.tone == WaveNoteTone.WARN) {
                MaterialTheme.colorScheme.error
            } else {
                MaterialTheme.colorScheme.onSurfaceVariant
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = text,
                    style = MaterialTheme.typography.bodySmall,
                    color = color,
                    modifier = Modifier.weight(1f),
                )
                val fix = note.fix
                if (fix != null) {
                    val fixLabel = if (fix.formatArgs.isNotEmpty()) {
                        stringResource(fix.labelRes, *fix.formatArgs.toTypedArray())
                    } else {
                        stringResource(fix.labelRes)
                    }
                    OutlinedButton(
                        onClick = { onFix(fix) },
                        enabled = enabled,
                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                    ) {
                        Text(fixLabel, style = MaterialTheme.typography.labelSmall)
                    }
                }
            }
        }
    }
}

@Composable
private fun EnumSelector(
    label: String,
    value: String,
    choices: List<String>,
    enabled: Boolean,
    onSelect: (String) -> Unit,
) {
    var expanded by remember { mutableStateOf(false) }
    val minTouch = LocalMinimumInteractiveComponentSize.current

    Box(modifier = Modifier.fillMaxWidth()) {
        StudioSelectRow(
            label = label,
            value = stringResource(WaveOverhangs.choiceLabelRes(value)),
            onClick = { expanded = true },
            enabled = enabled,
        )
        DropdownMenu(
            expanded = expanded,
            onDismissRequest = { expanded = false },
        ) {
            for (choice in choices) {
                DropdownMenuItem(
                    text = {
                        Text(
                            text = stringResource(WaveOverhangs.choiceLabelRes(choice)),
                            fontWeight = if (choice == value) FontWeight.Bold else FontWeight.Normal,
                        )
                    },
                    modifier = Modifier.heightIn(min = minTouch),
                    onClick = {
                        expanded = false
                        if (choice != value) onSelect(choice)
                    },
                )
            }
        }
    }
}

/**
 * Studio-styled numeric stepper + input field for wave-overhang options:
 * - Commits ONLY on IME `Done`, `Enter`, focus loss, or `−`/`+` step button (never per keystroke).
 * - Disables `−`/`+` at engine bounds.
 * - Keeps invalid/out-of-range draft text visible with an inline error so the operator can fix it.
 * - Reverts on `Escape`.
 */
@Composable
private fun WaveNumericStepperField(
    option: WaveOverhangOption,
    canonicalText: String,
    enabled: Boolean,
    canStepDown: Boolean,
    canStepUp: Boolean,
    hasError: Boolean,
    contentDescription: String,
    onStep: (Int) -> Unit,
    onCommitText: (String) -> Boolean,
    onClearError: () -> Unit,
) {
    val tokens = LocalOrcaTheme.current.tokens.color
    val minTouch = LocalMinimumInteractiveComponentSize.current
    val focusManager = LocalFocusManager.current
    var draft by remember(option.key) { mutableStateOf(canonicalText) }
    var focused by remember(option.key) { mutableStateOf(false) }

    LaunchedEffect(canonicalText, focused, hasError) {
        if (!focused && !hasError) {
            draft = canonicalText
        }
    }

    fun submit(clearFocus: Boolean) {
        if (draft.trim() == canonicalText) {
            onClearError()
            draft = canonicalText
        } else {
            onCommitText(draft)
        }
        if (clearFocus) focusManager.clearFocus()
    }

    val borderColor = when {
        hasError -> MaterialTheme.colorScheme.error
        focused -> Color(tokens.accent)
        else -> Color(tokens.strokeStrong)
    }
    val borderWidth = if (focused || hasError) 2.dp else 1.dp

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = minTouch),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        OutlinedButton(
            onClick = {
                focusManager.clearFocus()
                onClearError()
                onStep(-1)
            },
            enabled = canStepDown,
            contentPadding = PaddingValues(0.dp),
            border = BorderStroke(1.dp, Color(tokens.strokeStrong)),
            modifier = Modifier.size(minTouch.coerceAtLeast(40.dp)),
        ) {
            Text("−", style = MaterialTheme.typography.titleMedium)
        }

        BasicTextField(
            value = draft,
            onValueChange = {
                draft = it
                if (hasError) onClearError()
            },
            enabled = enabled,
            singleLine = true,
            textStyle = OrcaThemes.numericStyle.copy(
                color = if (enabled) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.End,
            ),
            cursorBrush = SolidColor(Color(tokens.accent)),
            keyboardOptions = KeyboardOptions(
                keyboardType = if (option.kind == WaveOptionKind.INT) KeyboardType.Number else KeyboardType.Decimal,
                imeAction = ImeAction.Done,
            ),
            keyboardActions = KeyboardActions(onDone = { submit(clearFocus = true) }),
            modifier = Modifier
                .weight(1f)
                .onFocusChanged { state ->
                    val wasFocused = focused
                    focused = state.isFocused
                    if (wasFocused && !state.isFocused) {
                        submit(clearFocus = false)
                    }
                }
                .onPreviewKeyEvent { event ->
                    if (!focused || event.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
                    when (event.key) {
                        Key.Enter, Key.NumPadEnter -> {
                            submit(clearFocus = false)
                            true
                        }
                        Key.Escape -> {
                            draft = canonicalText
                            onClearError()
                            focusManager.clearFocus()
                            true
                        }
                        else -> false
                    }
                }
                .semantics {
                    this.contentDescription = contentDescription
                    this[SemanticsActions.SetText] = androidx.compose.ui.semantics.AccessibilityAction(null) { text ->
                        draft = text.text
                        submit(clearFocus = false)
                        true
                    }
                },
            decorationBox = { innerTextField ->
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 40.dp)
                        .background(
                            if (enabled) Color(tokens.bgSunken) else Color(tokens.surfaceDisabled),
                            MaterialTheme.shapes.small,
                        )
                        .border(borderWidth, borderColor, MaterialTheme.shapes.small)
                        .padding(horizontal = 10.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Box(modifier = Modifier.weight(1f), contentAlignment = Alignment.CenterEnd) {
                        innerTextField()
                    }
                    if (!option.unit.isNullOrBlank()) {
                        Text(
                            text = option.unit,
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            },
        )

        OutlinedButton(
            onClick = {
                focusManager.clearFocus()
                onClearError()
                onStep(1)
            },
            enabled = canStepUp,
            contentPadding = PaddingValues(0.dp),
            border = BorderStroke(1.dp, Color(tokens.strokeStrong)),
            modifier = Modifier.size(minTouch.coerceAtLeast(40.dp)),
        ) {
            Text("+", style = MaterialTheme.typography.titleMedium)
        }
    }
}
