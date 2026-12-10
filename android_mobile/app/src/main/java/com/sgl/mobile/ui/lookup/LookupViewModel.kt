package com.sgl.mobile.ui.lookup

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.sgl.mobile.data.SglRepository
import com.sgl.mobile.domain.Device
import com.sgl.mobile.domain.DeviceSearchFilter
import com.sgl.mobile.domain.DeviceStatus
import com.sgl.mobile.domain.SglNormalizer
import com.sgl.mobile.ui.navigation.LookupNavPreset
import com.sgl.mobile.ui.navigation.NavEvent
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.launch

data class LookupUiState(
    val query: String = "",
    val statusFilter: DeviceStatus? = null,
    val projectFilter: String? = null,
    val availableProjects: List<String> = emptyList(),
    val filteredDevices: List<Device> = emptyList(),
    val totalDevices: Int = 0,
    val isOfflineStale: Boolean = false,
    val syncedAtLocalMs: Long? = null,
    val isRefreshing: Boolean = false,
    val lastError: String? = null,
    val nowEpochMs: Long = 0L
)

class LookupViewModel(
    private val repository: SglRepository,
    private val clockMs: () -> Long = System::currentTimeMillis
) : ViewModel() {

    private var currentQuery: String = ""
    private var currentStatusFilter: DeviceStatus? = null
    private var currentProjectFilter: String? = null
    private var isRefreshInFlight: Boolean = false

    private val _uiState = MutableStateFlow(buildUiState())
    val uiState: StateFlow<LookupUiState> = _uiState.asStateFlow()

    private val _events = Channel<NavEvent>(Channel.BUFFERED)
    val events: Flow<NavEvent> = _events.receiveAsFlow()

    init {
        viewModelScope.launch {
            repository.devicesState.collect {
                recomputeState()
            }
        }
    }

    fun applyPreset(preset: LookupNavPreset?) {
        if (preset == null) return
        currentQuery = preset.initialQuery
        currentStatusFilter = preset.status
        currentProjectFilter = preset.project?.takeIf { it.isNotBlank() }
        recomputeState()
    }

    fun onQueryChange(q: String) {
        if (currentQuery == q) return
        currentQuery = q
        recomputeState()
    }

    fun onStatusSelect(s: DeviceStatus?) {
        if (currentStatusFilter == s) return
        currentStatusFilter = s
        recomputeState()
    }

    fun onProjectSelect(p: String?) {
        val normalizedProject = p?.takeIf { it.isNotBlank() }
        if (currentProjectFilter == normalizedProject) return
        currentProjectFilter = normalizedProject
        recomputeState()
    }

    fun clearAllFilters() {
        currentQuery = ""
        currentStatusFilter = null
        currentProjectFilter = null
        recomputeState()
    }

    fun onDeviceClick(device: Device) {
        repository.recordRecentView(device)
        emitNavEvent(NavEvent.OpenBoxDetail(device.mac))
    }

    fun onRefresh() {
        if (isRefreshInFlight) return
        isRefreshInFlight = true
        recomputeState()
        viewModelScope.launch {
            try {
                repository.refreshFull()
            } finally {
                isRefreshInFlight = false
                recomputeState()
            }
        }
    }

    fun onTickHeartbeatEvaluation() {
        recomputeState()
    }

    private fun recomputeState() {
        _uiState.value = buildUiState()
    }

    private fun buildUiState(): LookupUiState {
        val snapshot = repository.devicesState.value
        val nowMs = clockMs()
        val projects = snapshot.devices
            .map { it.project.ifBlank { DEFAULT_WAREHOUSE_PROJECT } }
            .distinct()
            .sortedWith(
                compareBy<String> { SglNormalizer.foldVietnameseAccents(it) }
                    .thenBy(String.CASE_INSENSITIVE_ORDER) { it }
            )
        val filtered = DeviceSearchFilter.filter(
            devices = snapshot.devices,
            query = currentQuery,
            statusFilter = currentStatusFilter,
            projectFilter = currentProjectFilter,
            nowEpochMs = nowMs
        )
        return LookupUiState(
            query = currentQuery,
            statusFilter = currentStatusFilter,
            projectFilter = currentProjectFilter,
            availableProjects = projects,
            filteredDevices = filtered,
            totalDevices = snapshot.devices.size,
            isOfflineStale = snapshot.isOfflineStale,
            syncedAtLocalMs = snapshot.syncedAtLocalMs,
            isRefreshing = isRefreshInFlight,
            lastError = snapshot.lastError,
            nowEpochMs = nowMs
        )
    }

    private fun emitNavEvent(event: NavEvent) {
        if (!_events.trySend(event).isSuccess) {
            viewModelScope.launch {
                _events.send(event)
            }
        }
    }

    private companion object {
        const val DEFAULT_WAREHOUSE_PROJECT = "Kho thiết bị"
    }
}
