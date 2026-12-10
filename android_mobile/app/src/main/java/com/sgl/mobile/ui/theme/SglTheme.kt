package com.sgl.mobile.ui.theme

import android.app.Activity
import android.content.ContextWrapper
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalView
import androidx.core.view.WindowCompat

val LocalSglPalette = staticCompositionLocalOf { SglDarkPalette }

@Composable
fun SglTheme(
    darkTheme: Boolean = true,
    content: @Composable () -> Unit
) {
    val palette = if (darkTheme) SglDarkPalette else SglLightPalette
    val colorScheme = palette.toMaterialColorScheme()

    val view = LocalView.current
    if (!view.isInEditMode) {
        SideEffect {
            val activity = generateSequence(view.context) { (it as? ContextWrapper)?.baseContext }
                .filterIsInstance<Activity>()
                .firstOrNull()
            val window = activity?.window
            if (window != null) {
                val insetsController = WindowCompat.getInsetsController(window, view)
                insetsController.isAppearanceLightStatusBars = !darkTheme
                insetsController.isAppearanceLightNavigationBars = !darkTheme
            }
        }
    }

    CompositionLocalProvider(LocalSglPalette provides palette) {
        MaterialTheme(
            colorScheme = colorScheme,
            typography = SglTypography,
            content = content
        )
    }
}

private fun SglPalette.toMaterialColorScheme(): ColorScheme = if (isDark) {
    darkColorScheme(
        primary = emerald,
        onPrimary = ctaText,
        primaryContainer = emerald.copy(alpha = 0.16f),
        onPrimaryContainer = emeraldText,
        secondary = cyan,
        onSecondary = ctaText,
        secondaryContainer = cyan.copy(alpha = 0.16f),
        onSecondaryContainer = cyanText,
        tertiary = amber,
        onTertiary = ctaText,
        tertiaryContainer = amber.copy(alpha = 0.16f),
        onTertiaryContainer = amberText,
        background = base,
        onBackground = textPrimary,
        surface = surface,
        onSurface = textPrimary,
        surfaceVariant = elevated,
        onSurfaceVariant = textSecondary,
        surfaceContainerLowest = base,
        surfaceContainerLow = surface,
        surfaceContainer = surface,
        surfaceContainerHigh = elevated,
        surfaceContainerHighest = elevated,
        outline = controlBorder,
        outlineVariant = border,
        error = red,
        onError = Color.White,
        errorContainer = red.copy(alpha = 0.16f),
        onErrorContainer = redText
    )
} else {
    lightColorScheme(
        primary = emerald,
        onPrimary = ctaText,
        primaryContainer = emerald.copy(alpha = 0.12f),
        onPrimaryContainer = emeraldText,
        secondary = cyan,
        onSecondary = ctaText,
        secondaryContainer = cyan.copy(alpha = 0.12f),
        onSecondaryContainer = cyanText,
        tertiary = amber,
        onTertiary = ctaText,
        tertiaryContainer = amber.copy(alpha = 0.12f),
        onTertiaryContainer = amberText,
        background = base,
        onBackground = textPrimary,
        surface = surface,
        onSurface = textPrimary,
        surfaceVariant = elevated,
        onSurfaceVariant = textSecondary,
        surfaceContainerLowest = base,
        surfaceContainerLow = surface,
        surfaceContainer = surface,
        surfaceContainerHigh = elevated,
        surfaceContainerHighest = elevated,
        outline = controlBorder,
        outlineVariant = border,
        error = red,
        onError = ctaText,
        errorContainer = red.copy(alpha = 0.10f),
        onErrorContainer = redText
    )
}
