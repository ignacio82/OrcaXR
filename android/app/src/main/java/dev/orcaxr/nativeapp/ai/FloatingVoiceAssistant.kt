package dev.orcaxr.nativeapp.ai

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalMinimumInteractiveComponentSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import dev.orcaxr.nativeapp.R
import dev.orcaxr.nativeapp.theme.LocalReduceMotion
import kotlinx.coroutines.delay

/**
 * Header-embedded unified Voice/AI trigger backed by [VoiceAssistantViewModel].
 * - When no local LLM is ready (`!state.available`), tapping opens [onOpenFullAssistant].
 * - When ready, tapping toggles offline voice listening and long-pressing opens [onOpenFullAssistant].
 * - Uses WCAG 2.2 AA theme roles (`primary`/`onPrimary`, `errorContainer`/`onErrorContainer`) and
 *   gates pulse animation strictly on `state.listening && !LocalReduceMotion.current`.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun VoiceHeaderTrigger(
    model: VoiceAssistantViewModel,
    onOpenFullAssistant: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val state by model.state.collectAsState()
    val context = LocalContext.current
    val haptics = LocalHapticFeedback.current
    val reduceMotion = LocalReduceMotion.current
    val minTouch = LocalMinimumInteractiveComponentSize.current
    val permissionDeniedText = stringResource(R.string.voice_permission_required)

    val permissionLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.RequestPermission(),
    ) { isGranted ->
        if (isGranted) {
            haptics.performHapticFeedback(HapticFeedbackType.LongPress)
            model.startListening()
        } else {
            model.reportPermissionDenied(permissionDeniedText)
        }
    }

    fun onTap() {
        if (!state.available) {
            onOpenFullAssistant()
            return
        }
        when {
            state.listening -> {
                model.stopListening()
                haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
            }
            state.executing -> onOpenFullAssistant()
            else -> {
                val hasPermission = ContextCompat.checkSelfPermission(
                    context,
                    Manifest.permission.RECORD_AUDIO,
                ) == PackageManager.PERMISSION_GRANTED
                if (hasPermission) {
                    haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                    model.startListening()
                } else {
                    permissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
                }
            }
        }
    }

    val pulseScale = if (state.listening && !reduceMotion) {
        val transition = rememberInfiniteTransition(label = "voicePulse")
        val value by transition.animateFloat(
            initialValue = 1.0f,
            targetValue = 1.12f,
            animationSpec = infiniteRepeatable(
                animation = tween(600),
                repeatMode = RepeatMode.Reverse,
            ),
            label = "voicePulseScale",
        )
        value
    } else {
        1.0f
    }

    val containerColor = when {
        state.listening -> MaterialTheme.colorScheme.errorContainer
        state.executing -> MaterialTheme.colorScheme.secondaryContainer
        state.available -> MaterialTheme.colorScheme.primary
        else -> MaterialTheme.colorScheme.surfaceContainerHighest
    }
    val contentColor = when {
        state.listening -> MaterialTheme.colorScheme.onErrorContainer
        state.executing -> MaterialTheme.colorScheme.onSecondaryContainer
        state.available -> MaterialTheme.colorScheme.onPrimary
        else -> MaterialTheme.colorScheme.onSurface
    }
    val description = when {
        !state.available -> stringResource(R.string.voice_open_ai_assistant)
        state.listening -> stringResource(R.string.voice_stop)
        else -> stringResource(R.string.voice_start)
    }

    Box(
        modifier = modifier
            .size(minTouch)
            .semantics { contentDescription = description }
            .combinedClickable(
                role = Role.Button,
                onClick = ::onTap,
                onLongClick = onOpenFullAssistant,
            ),
        contentAlignment = Alignment.Center,
    ) {
        Surface(
            shape = CircleShape,
            color = containerColor,
            contentColor = contentColor,
            modifier = Modifier
                .size(36.dp)
                .scale(pulseScale),
        ) {
            Box(contentAlignment = Alignment.Center) {
                Icon(
                    painter = painterResource(
                        if (state.available) R.drawable.ic_symbol_mic else R.drawable.ic_symbol_wand_stars,
                    ),
                    contentDescription = null,
                    tint = contentColor,
                    modifier = Modifier.size(20.dp),
                )
            }
        }
    }
}

/**
 * Active-only voice transcription/status pill anchored inside `OverlaySlot` (`TopCenter`)
 * below `StudioHeaderBar`, never overlapping bottom tool cards or the `TopEnd` Printer Monitor.
 */
@Composable
fun VoiceActivePill(
    model: VoiceAssistantViewModel,
    onOpenFullAssistant: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val state by model.state.collectAsState()
    val minTouch = LocalMinimumInteractiveComponentSize.current

    LaunchedEffect(state.outcomeEpoch, state.errorText) {
        if (state.outcomeEpoch > 0L || !state.errorText.isNullOrBlank()) {
            delay(4500)
            model.dismissTransient()
        }
    }

    AnimatedVisibility(
        visible = state.active,
        enter = fadeIn(),
        exit = fadeOut(),
        modifier = modifier,
    ) {
        val isError = state.isErrorOutcome || !state.errorText.isNullOrBlank()
        val bg = when {
            isError -> MaterialTheme.colorScheme.errorContainer
            state.listening -> MaterialTheme.colorScheme.primaryContainer
            state.executing -> MaterialTheme.colorScheme.secondaryContainer
            else -> MaterialTheme.colorScheme.surfaceContainerHigh
        }
        val fg = when {
            isError -> MaterialTheme.colorScheme.onErrorContainer
            state.listening -> MaterialTheme.colorScheme.onPrimaryContainer
            state.executing -> MaterialTheme.colorScheme.onSecondaryContainer
            else -> MaterialTheme.colorScheme.onSurface
        }

        Surface(
            shape = MaterialTheme.shapes.large,
            color = bg,
            contentColor = fg,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            modifier = Modifier.widthIn(min = 160.dp, max = 340.dp),
        ) {
            Row(
                modifier = Modifier.padding(start = 12.dp, end = 4.dp, top = 4.dp, bottom = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (state.executing) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(16.dp),
                        strokeWidth = 2.dp,
                        color = fg,
                    )
                } else if (state.listening) {
                    Box(
                        modifier = Modifier
                            .size(8.dp)
                            .clip(CircleShape)
                            .background(MaterialTheme.colorScheme.error),
                    )
                }

                val displayText = when {
                    state.listening && state.partialText.isNotBlank() -> state.partialText
                    state.listening -> stringResource(R.string.voice_listening)
                    state.executing -> state.statusText ?: stringResource(R.string.voice_thinking)
                    !state.errorText.isNullOrBlank() -> state.errorText.orEmpty()
                    else -> state.statusText.orEmpty()
                }
                Text(
                    text = displayText,
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = FontWeight.Medium,
                    color = fg,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier
                        .weight(1f, fill = false)
                        .heightIn(min = minTouch)
                        .padding(vertical = 8.dp),
                )
                IconButton(
                    onClick = { model.cancelAndDismiss() },
                    modifier = Modifier.size(minTouch),
                ) {
                    Icon(
                        painter = painterResource(R.drawable.ic_symbol_close),
                        contentDescription = stringResource(R.string.voice_dismiss),
                        tint = fg,
                        modifier = Modifier.size(18.dp),
                    )
                }
            }
        }
    }
}
