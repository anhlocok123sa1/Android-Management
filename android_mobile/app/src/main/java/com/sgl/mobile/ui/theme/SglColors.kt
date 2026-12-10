package com.sgl.mobile.ui.theme

import androidx.compose.runtime.Immutable
import androidx.compose.ui.graphics.Color
import com.sgl.mobile.domain.DeviceStatus

@Immutable
data class SglPalette(
    val isDark: Boolean,
    val base: Color,
    val surface: Color,
    val elevated: Color,
    val input: Color,
    val border: Color,
    val controlBorder: Color,
    val textPrimary: Color,
    val textSecondary: Color,
    val textMuted: Color,
    val emerald: Color,
    val emeraldText: Color,
    val cyan: Color,
    val cyanText: Color,
    val amber: Color,
    val amberText: Color,
    val red: Color,
    val redText: Color,
    val ctaText: Color
)

val SglDarkPalette = SglPalette(
    isDark = true,
    base = Color(0xFF090D12),
    surface = Color(0xFF111822),
    elevated = Color(0xFF17202E),
    input = Color(0xFF0B1017),
    border = Color(0xFF1E293B),
    controlBorder = Color(0xFF334155),
    textPrimary = Color(0xFFF1F5F9),
    textSecondary = Color(0xFF94A3B8),
    textMuted = Color(0xFF64748B),
    emerald = Color(0xFF10B981),
    emeraldText = Color(0xFF34D399),
    cyan = Color(0xFF06B6D4),
    cyanText = Color(0xFF22D3EE),
    amber = Color(0xFFF59E0B),
    amberText = Color(0xFFFBBF24),
    red = Color(0xFFEF4444),
    redText = Color(0xFFF87171),
    ctaText = Color(0xFF041610)
)

val SglLightPalette = SglPalette(
    isDark = false,
    base = Color(0xFFF4F7FA),
    surface = Color(0xFFFFFFFF),
    elevated = Color(0xFFF1F5F9),
    input = Color(0xFFFFFFFF),
    border = Color(0xFFE2E8F0),
    controlBorder = Color(0xFFCBD5E1),
    textPrimary = Color(0xFF0F172A),
    textSecondary = Color(0xFF475569),
    textMuted = Color(0xFF64748B),
    emerald = Color(0xFF059669),
    emeraldText = Color(0xFF047857),
    cyan = Color(0xFF0284C7),
    cyanText = Color(0xFF0369A1),
    amber = Color(0xFFD97706),
    amberText = Color(0xFFB45309),
    red = Color(0xFFDC2626),
    redText = Color(0xFFB91C1C),
    ctaText = Color(0xFFFFFFFF)
)

@Immutable
data class DeviceStatusStyle(
    val accentColor: Color,
    val textColor: Color,
    val label: String
)

fun DeviceStatus.toStyle(palette: SglPalette): DeviceStatusStyle = when (this) {
    DeviceStatus.ONLINE -> DeviceStatusStyle(
        accentColor = palette.emerald,
        textColor = palette.emeraldText,
        label = "ONLINE"
    )
    DeviceStatus.BUSY -> DeviceStatusStyle(
        accentColor = palette.amber,
        textColor = palette.amberText,
        label = "BUSY"
    )
    DeviceStatus.OFFLINE -> DeviceStatusStyle(
        accentColor = palette.red,
        textColor = palette.redText,
        label = "OFFLINE"
    )
}
