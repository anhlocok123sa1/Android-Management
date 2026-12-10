package com.sgl.mobile.ui.dashboard

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.sgl.mobile.data.SglRepository
import com.sgl.mobile.domain.DeviceStatus
import com.sgl.mobile.domain.ProjectHealthAggregator
import com.sgl.mobile.domain.ProjectHealthSummary
import com.sgl.mobile.ui.navigation.NavEvent
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch

data class DashboardUiState(
    val overall: ProjectHealthSummary = ProjectHealthSummary(
        project = ALL_PROJECTS_LABEL,
        total = 0,
        online = 0,
        busy = 0,
        offline = 0
    ),
    val projects: List<ProjectHealthSummary> = emptyList(),
    val syncedAtLocalMs: Long? = null,
    val isOfflineStale: Boolean = false,
    val lastError: String? = null,
    val isRefreshing: Boolean = false,
    val isInitialLoading: Boolean = false,
    val username: String = ""
) {
    private companion object {
        const val ALL_PROJECTS_LABEL = "Tất cả"
    }
}

class DashboardViewModel(
    private val repository: SglRepository,
    private val clockMs: () -> Long = System::currentTimeMillis
) : ViewModel() {

    private var hasStartedInitialLoad = false
    private var isInitialLoadInFlight = false
    private var isRefreshInFlight = false
    private var isLifecycleSyncInFlight = false
    private var isFullResumeRefreshInFlight = false

    private val _uiState = MutableStateFlow(
        buildUiState(isRefreshing = false, isInitialLoading = false)
    )
    val uiState: StateFlow<DashboardUiState> = _uiState.asStateFlow()

    private val _events = Channel<NavEvent>(Channel.BUFFERED)
    val events: Flow<NavEvent> = _events.receiveAsFlow()

    init {
        viewModelScope.launch {
            repository.devicesState.collect {
                recomputeState()
            }
        }
        viewModelScope.launch {
            repository.currentSession.collect {
                recomputeState()
            }
        }
    }

    fun loadInitial() {
        if (hasStartedInitialLoad || isInitialLoadInFlight) return
        hasStartedInitialLoad = true
        isInitialLoadInFlight = true
        _uiState.update {
            buildUiState(
                isRefreshing = isRefreshInFlight,
                isInitialLoading = repository.devicesState.value.devices.isEmpty()
            )
        }
        viewModelScope.launch {
            try {
                repository.loadInitialFromCacheAndRefresh()
            } finally {
                isInitialLoadInFlight = false
                _uiState.update {
                    buildUiState(
                        isRefreshing = isRefreshInFlight,
                        isInitialLoading = false
                    )
                }
            }
        }
    }

    fun onRefresh() {
        if (isRefreshInFlight) return
        isRefreshInFlight = true
        _uiState.update {
            buildUiState(
                isRefreshing = true,
                isInitialLoading = it.isInitialLoading
            )
        }
        viewModelScope.launch {
            try {
                repository.refreshFull()
            } finally {
                isRefreshInFlight = false
                _uiState.update {
                    buildUiState(
                        isRefreshing = false,
                        isInitialLoading = false
                    )
                }
            }
        }
    }

    fun onStatusFilterClick(status: DeviceStatus) {
        emitNavEvent(NavEvent.OpenLookup(status = status))
    }

    fun onProjectClick(project: String) {
        emitNavEvent(NavEvent.OpenLookup(project = project))
    }

    fun onLifecycleResume(pausedDurationMs: Long) {
        onTickHeartbeatEvaluation()
        if (isLifecycleSyncInFlight) return
        isLifecycleSyncInFlight = true
        val requiresFullRefresh = pausedDurationMs > FULL_REFRESH_PAUSE_THRESHOLD_MS
        if (requiresFullRefresh) {
            isFullResumeRefreshInFlight = true
            recomputeState()
        }
        viewModelScope.launch {
            try {
                if (requiresFullRefresh) {
                    repository.refreshFull()
                } else {
                    repository.syncDelta()
                }
            } finally {
                isFullResumeRefreshInFlight = false
                isLifecycleSyncInFlight = false
                recomputeState()
            }
        }
    }

    fun onTickHeartbeatEvaluation() {
        recomputeState()
    }

    private fun recomputeState() {
        _uiState.update {
            buildUiState(
                isRefreshing = isRefreshInFlight || isFullResumeRefreshInFlight,
                isInitialLoading = isInitialLoadInFlight && repository.devicesState.value.devices.isEmpty()
            )
        }
    }

    private fun buildUiState(
        isRefreshing: Boolean,
        isInitialLoading: Boolean
    ): DashboardUiState {
        val snapshot = repository.devicesState.value
        val session = repository.currentSession.value
        val nowMs = clockMs()
        return DashboardUiState(
            overall = ProjectHealthAggregator.summarizeOverall(snapshot.devices, nowMs),
            projects = ProjectHealthAggregator.summarizeByProject(snapshot.devices, nowMs),
            syncedAtLocalMs = snapshot.syncedAtLocalMs,
            isOfflineStale = snapshot.isOfflineStale,
            lastError = snapshot.lastError,
            isRefreshing = isRefreshing,
            isInitialLoading = isInitialLoading && snapshot.devices.isEmpty(),
            username = session?.user?.username.orEmpty()
        )
    }

    private fun emitNavEvent(event: NavEvent) {
        if (!_events.trySend(event).isSuccess) {
            viewModelScope.launch {
                _events.send(event)
            }
        }
    }

    companion object {
        const val FULL_REFRESH_PAUSE_THRESHOLD_MS = 120_000L
    }
}
