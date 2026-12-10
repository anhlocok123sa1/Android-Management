package com.sgl.mobile.ui.navigation

import android.net.Uri

sealed interface SglRoute {
    data object Login : SglRoute
    data object Dashboard : SglRoute
    data object Scanner : SglRoute
    data object Lookup : SglRoute
    data class BoxDetail(val mac: String) : SglRoute
}

object SglNavDestinations {
    const val LOGIN = "login"
    const val MAIN_SHELL = "main_shell"
    const val DASHBOARD = "dashboard"
    const val SCANNER = "scanner"
    const val LOOKUP = "lookup"
    const val ARG_MAC = "mac"
    const val BOX_DETAIL_PATTERN = "box_detail/{$ARG_MAC}"

    fun boxDetail(mac: String): String = "box_detail/${Uri.encode(mac)}"
}
