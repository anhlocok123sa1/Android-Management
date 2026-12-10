package com.sgl.mobile.ui.navigation

import com.sgl.mobile.domain.DeviceStatus

sealed interface NavEvent {
    data object OpenDashboard : NavEvent
    data object OpenScanner : NavEvent
    data object SwitchLookupTab : NavEvent
    data class OpenLookup(
        val status: DeviceStatus? = null,
        val project: String? = null,
        val initialQuery: String = "",
        val focusSearch: Boolean = false
    ) : NavEvent

    data class OpenBoxDetail(val mac: String) : NavEvent
    data object NavigateBack : NavEvent
    data object ReturnToLogin : NavEvent
}
