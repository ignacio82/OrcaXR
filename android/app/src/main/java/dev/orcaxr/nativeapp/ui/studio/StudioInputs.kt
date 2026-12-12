package dev.orcaxr.nativeapp.ui.studio

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.LocalMinimumInteractiveComponentSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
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
import androidx.compose.ui.input.pointer.PointerIcon
import androidx.compose.ui.input.pointer.pointerHoverIcon
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import dev.orcaxr.nativeapp.theme.LocalOrcaTheme
import dev.orcaxr.nativeapp.theme.OrcaThemes

/** Pure-Kotlin draft reconciliation and commit/revert helpers unit-tested on JVM. */
object StudioNumericDraft {
    /** Reconciles an unfocused local draft with an updated canonical [canonical] string. */
    fun reconcile(draft: String, canonical: String, focused: Boolean): String =
        if (focused) draft else canonical

    /**
     * Attempts to commit [draft] through [parse]. Returns `(resultingText, committed)`:
     * when [draft] trims to empty or [parse] rejects it, reverts to [canonical].
     */
    fun commitOrRevert(
        draft: String,
        canonical: String,
        parse: (String) -> Boolean,
    ): Pair<String, Boolean> {
        val trimmed = draft.trim()
        if (trimmed.isEmpty()) return canonical to false
        return if (parse(trimmed)) trimmed to true else canonical to false
    }
}

/**
 * Recessed tabular numeric input well (`bgSunken`, `.heightIn(min = 38.dp)` inside
 * `LocalMinimumInteractiveComponentSize`). Places its label inside `BasicTextField`'s
 * `decorationBox` so `smoke_ui.py`'s `field(label)` locator matches the `EditText`
 * descendant node, while keeping any [unit] outside the editable text value.
 *
 * Commits on IME `Done`, focus loss, `SemanticsActions.SetText`, or hardware
 * `Enter`/`NumPadEnter` (retaining focus and text for `android-inspector-smoke.py`);
 * consumes `Key.Escape` while focused; reverts invalid drafts on blur.
 */
@Composable
fun StudioNumericField(
    label: String,
    value: String,
    onCommit: (String) -> Boolean,
    modifier: Modifier = Modifier,
    unit: String? = null,
    axisTag: Pair<String, Color>? = null,
    contentDescription: String = label,
    enabled: Boolean = true,
    resetKey: Any? = null,
) {
    val tokens = LocalOrcaTheme.current.tokens.color
    val minTouch = LocalMinimumInteractiveComponentSize.current
    val focusManager = LocalFocusManager.current
    var draft by remember { mutableStateOf(value) }
    var focused by remember { mutableStateOf(false) }

    LaunchedEffect(value, focused, resetKey) {
        draft = StudioNumericDraft.reconcile(draft, value, focused)
    }

    fun submit(clearFocus: Boolean) {
        val (next, _) = StudioNumericDraft.commitOrRevert(draft, value, onCommit)
        draft = next
        if (clearFocus) focusManager.clearFocus()
    }

    val borderColor = if (focused) Color(tokens.accent) else Color(tokens.strokeStrong)
    val borderWidth = if (focused) 2.dp else 1.dp

    Row(
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = minTouch),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        BasicTextField(
            value = draft,
            onValueChange = { draft = it },
            enabled = enabled,
            singleLine = true,
            textStyle = OrcaThemes.numericStyle.copy(color = MaterialTheme.colorScheme.onSurface),
            cursorBrush = SolidColor(Color(tokens.accent)),
            keyboardOptions = KeyboardOptions(
                keyboardType = KeyboardType.Decimal,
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
                            draft = value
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
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(min = 38.dp)
                        .background(Color(tokens.bgSunken), MaterialTheme.shapes.small)
                        .border(borderWidth, borderColor, MaterialTheme.shapes.small)
                        .padding(horizontal = 10.dp, vertical = 5.dp),
                    verticalArrangement = Arrangement.spacedBy(1.dp, Alignment.CenterVertically),
                ) {
                    Text(
                        text = label,
                        style = OrcaThemes.compactLabelStyle,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        if (axisTag != null) {
                            Surface(
                                color = axisTag.second.copy(alpha = 0.2f),
                                shape = MaterialTheme.shapes.extraSmall,
                            ) {
                                Text(
                                    text = axisTag.first,
                                    style = MaterialTheme.typography.labelSmall,
                                    fontWeight = FontWeight.Bold,
                                    color = axisTag.second,
                                    modifier = Modifier.padding(horizontal = 4.dp, vertical = 1.dp),
                                )
                            }
                        }
                        Box(modifier = Modifier.weight(1f)) {
                            innerTextField()
                        }
                    }
                }
            },
        )
        if (!unit.isNullOrBlank()) {
            Text(
                text = unit,
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

/**
 * Compact selector row (`bgSunken` well, muted label, 1-line ellipsized value, chevron)
 * sized to `LocalMinimumInteractiveComponentSize` for opening a `DropdownMenu`.
 */
@Composable
fun StudioSelectRow(
    label: String,
    value: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    val tokens = LocalOrcaTheme.current.tokens.color
    val minTouch = LocalMinimumInteractiveComponentSize.current
    val fill = if (enabled) Color(tokens.bgSunken) else Color(tokens.surfaceDisabled)

    Row(
        modifier = modifier
            .fillMaxWidth()
            .heightIn(min = minTouch)
            .background(fill, MaterialTheme.shapes.small)
            .border(1.dp, Color(tokens.strokeStrong), MaterialTheme.shapes.small)
            .pointerHoverIcon(if (enabled) PointerIcon.Hand else PointerIcon.Default)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
            Text(
                text = label,
                style = OrcaThemes.compactLabelStyle,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = value,
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        Text(
            text = "▾",
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}
