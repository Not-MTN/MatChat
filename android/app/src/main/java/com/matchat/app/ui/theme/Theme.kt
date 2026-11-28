package com.matchat.app.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp

/*
 * MatChat identity, native: the brand blue (#2f9bff) and deep navy surface
 * (#0b1220) the web product uses, expressed as a Material 3 scheme. Light and
 * dark are first-class; the app follows the system by default and Settings can
 * pin either.
 */

val BrandBlue = Color(0xFF2F9BFF)
val BrandBlueDark = Color(0xFF1B77DB)
val NavySurface = Color(0xFF0B1220)
val NavyPanel = Color(0xFF111B2E)
val NavyLine = Color(0xFF1E2B42)
val InkLight = Color(0xFFEAF1FB)

private val DarkScheme = darkColorScheme(
    primary = BrandBlue,
    onPrimary = Color.White,
    primaryContainer = BrandBlueDark,
    onPrimaryContainer = Color.White,
    secondary = Color(0xFF8FB9E8),
    onSecondary = NavySurface,
    background = NavySurface,
    onBackground = InkLight,
    surface = NavySurface,
    onSurface = InkLight,
    surfaceVariant = NavyPanel,
    onSurfaceVariant = Color(0xFFA8B7CC),
    outline = NavyLine,
    error = Color(0xFFFF6B6B),
)

private val LightScheme = lightColorScheme(
    primary = BrandBlueDark,
    onPrimary = Color.White,
    primaryContainer = Color(0xFFD7E9FF),
    onPrimaryContainer = Color(0xFF0A2A4A),
    secondary = Color(0xFF3E6FA3),
    onSecondary = Color.White,
    background = Color(0xFFF7FAFF),
    onBackground = Color(0xFF101A2B),
    surface = Color(0xFFF7FAFF),
    onSurface = Color(0xFF101A2B),
    surfaceVariant = Color(0xFFEAF1FA),
    onSurfaceVariant = Color(0xFF4A5B72),
    outline = Color(0xFFC9D6E6),
    error = Color(0xFFC43B3B),
)

private val AppTypography = Typography(
    titleLarge = TextStyle(fontWeight = FontWeight.SemiBold, fontSize = 21.sp, letterSpacing = (-0.2).sp),
    titleMedium = TextStyle(fontWeight = FontWeight.SemiBold, fontSize = 17.sp),
    bodyLarge = TextStyle(fontSize = 16.sp, lineHeight = 22.sp),
    bodyMedium = TextStyle(fontSize = 14.5.sp, lineHeight = 20.sp),
    labelLarge = TextStyle(fontWeight = FontWeight.SemiBold, fontSize = 14.sp),
    labelSmall = TextStyle(fontSize = 11.5.sp, letterSpacing = 0.2.sp),
)

@Composable
fun MatchatTheme(
    darkTheme: Boolean = isSystemInDarkTheme(),
    content: @Composable () -> Unit,
) {
    MaterialTheme(
        colorScheme = if (darkTheme) DarkScheme else LightScheme,
        typography = AppTypography,
        content = content,
    )
}
