package com.sgl.mobile.data

import android.content.SharedPreferences

/**
 * Persists dark/light UI mode preference, defaulting to Dark Mode (`true`).
 */
class ThemePreferenceStore(private val prefs: SharedPreferences) {

    fun isDarkTheme(): Boolean = prefs.getBoolean(KEY_DARK_THEME, true)

    fun setDarkTheme(isDark: Boolean) {
        prefs.edit().putBoolean(KEY_DARK_THEME, isDark).apply()
    }

    private companion object {
        const val KEY_DARK_THEME = "sgl_dark_theme"
    }
}
