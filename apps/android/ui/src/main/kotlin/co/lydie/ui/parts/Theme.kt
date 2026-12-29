package co.lydie.ui.parts

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.material3.Typography
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.sp
import co.lydie.design.Ink
import co.lydie.design.ThemeColor

private val LocalDark = staticCompositionLocalOf { false }

val ThemeColor.now: Color
    @Composable @ReadOnlyComposable
    get() = on(LocalDark.current)

// Material's sizes without the space it puts between the letters of small text, which the web and the iPhone do not have.
private val letters = Typography().run {
    fun TextStyle.plain() = copy(letterSpacing = 0.sp)
    copy(
        titleMedium = titleMedium.plain(), titleSmall = titleSmall.plain(), bodyLarge = bodyLarge.plain(), bodyMedium = bodyMedium.plain(),
        bodySmall = bodySmall.plain(), labelLarge = labelLarge.plain(), labelMedium = labelMedium.plain(), labelSmall = labelSmall.plain(),
    )
}

// Material's controls in the web's colours.
@Composable
fun LydieTheme(isDark: Boolean = isSystemInDarkTheme(), content: @Composable () -> Unit) {
    val colors = remember(isDark) {
        fun ink(color: ThemeColor) = color.on(isDark)
        val (surface, elevated, text) = listOf(Ink.surface, Ink.elevated, Ink.text).map(::ink)
        (if (isDark) darkColorScheme() else lightColorScheme()).copy(
            primary = text, onPrimary = surface, primaryContainer = text, onPrimaryContainer = surface, inversePrimary = surface,
            secondary = ink(Ink.secondary), onSecondary = surface, secondaryContainer = ink(Ink.rowSelected), onSecondaryContainer = text,
            tertiary = text, onTertiary = surface, tertiaryContainer = ink(Ink.rowSelected), onTertiaryContainer = text,
            background = surface, onBackground = text, surface = surface, onSurface = text, onSurfaceVariant = ink(Ink.secondary),
            surfaceVariant = ink(Ink.rowSelected), surfaceTint = surface, surfaceBright = elevated, surfaceDim = surface,
            surfaceContainerLowest = surface, surfaceContainerLow = elevated, surfaceContainer = elevated, surfaceContainerHigh = elevated,
            surfaceContainerHighest = ink(Ink.rowSelected), inverseSurface = text, inverseOnSurface = surface,
            error = ink(Ink.danger), onError = surface, outline = ink(Ink.outline), outlineVariant = ink(Ink.border),
        )
    }
    CompositionLocalProvider(LocalDark provides isDark) { MaterialTheme(colors, typography = letters, content = content) }
}
