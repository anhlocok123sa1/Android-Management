package com.sgl.mobile.ui.lookup

import androidx.compose.runtime.Immutable
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.sgl.mobile.data.SglRepository
import com.sgl.mobile.domain.Device
import com.sgl.mobile.domain.DeviceStatus
import com.sgl.mobile.domain.HeartbeatEvaluator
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
import java.util.Locale

@Immutable
data class LookupDeviceItem(
    val macKey: String,
    val device: Device,
    val status: DeviceStatus,
    val relativeLastSeen: String,
    val hasValidIot: Boolean,
    val iotLabel: String,
    val hasAnydesk: Boolean,
    val anydeskFormatted: String,
    val normalizedMac: String,
    val projectName: String,
    val isErrorProject: Boolean,
    val hasNotes: Boolean,
    val noteDisplay: String
)

@Immutable
data class LookupUiState(
    val query: String = "",
    val statusFilter: DeviceStatus? = null,
    val projectFilter: String? = null,
    val availableProjects: List<String> = emptyList(),
    val filteredDevices: List<Device> = emptyList(),
    val filteredItems: List<LookupDeviceItem> = emptyList(),
    val totalDevices: Int = 0,
    val isOfflineStale: Boolean = false,
    val syncedAtLocalMs: Long? = null,
    val isRefreshing: Boolean = false,
    val lastError: String? = null,
    val nowEpochMs: Long = 0L
)

private class IndexedDevice(
    val macKey: String,
    val device: Device,
    val projectName: String,
    val isErrorProject: Boolean,
    val hasValidIot: Boolean,
    val iotLabel: String,
    val hasAnydesk: Boolean,
    val anydeskFormatted: String,
    val normalizedMac: String,
    val hasNotes: Boolean,
    val noteDisplay: String,
    val isBusy: Boolean,
    val lastSeenEpochMs: Long?,
    val searchBlob: String
)

class LookupViewModel(
    private val repository: SglRepository,
    private val clockMs: () -> Long = System::currentTimeMillis
) : ViewModel() {

    private var currentQuery: String = ""
    private var currentStatusFilter: DeviceStatus? = null
    private var currentProjectFilter: String? = null
    private var isRefreshInFlight: Boolean = false
    private var evaluatedNowMs: Long = clockMs()

    private var cachedSourceDevices: List<Device>? = null
    private var cachedIndexedDevices: List<IndexedDevice> = emptyList()
    private var cachedAvailableProjects: List<String> = emptyList()

    private val _uiState = MutableStateFlow(buildUiState())
    val uiState: StateFlow<LookupUiState> = _uiState.asStateFlow()

    private val _events = Channel<NavEvent>(Channel.BUFFERED)
    val events: Flow<NavEvent> = _events.receiveAsFlow()

    init {
        viewModelScope.launch {
            repository.devicesState.collect {
                evaluatedNowMs = clockMs()
                recomputeState()
            }
        }
    }

    fun applyPreset(preset: LookupNavPreset?) {
        if (preset == null) return
        currentQuery = preset.initialQuery
        currentStatusFilter = preset.status
        currentProjectFilter = preset.project?.takeIf { it.isNotBlank() }
        evaluatedNowMs = clockMs()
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
        evaluatedNowMs = clockMs()
        recomputeState()
        viewModelScope.launch {
            try {
                repository.refreshFull()
            } finally {
                isRefreshInFlight = false
                evaluatedNowMs = clockMs()
                recomputeState()
            }
        }
    }

    fun onTickHeartbeatEvaluation() {
        evaluatedNowMs = clockMs()
        recomputeState()
    }

    private fun recomputeState() {
        _uiState.value = buildUiState()
    }

    private fun ensureIndexUpToDate(devices: List<Device>) {
        if (devices === cachedSourceDevices) return
        val seenKeys = HashMap<String, Int>(devices.size)
        val projectSet = LinkedHashSet<String>()
        val indexed = ArrayList<IndexedDevice>(devices.size)

        for (device in devices) {
            val normalizedMac = SglNormalizer.normalizeMac(device.mac)
            val displayMac = normalizedMac.ifEmpty { device.mac }
            val baseKey = normalizedMac.ifEmpty { device.mac.trim().ifEmpty { "no_mac" } }
            val count = (seenKeys[baseKey] ?: 0) + 1
            seenKeys[baseKey] = count
            val macKey = if (count == 1) baseKey else "$baseKey#$count"

            val projectName = device.project.ifBlank { DEFAULT_WAREHOUSE_PROJECT }
            projectSet.add(projectName)
            val isErrorProject = SglNormalizer.isErrorProject(projectName)
            val hasValidIot = SglNormalizer.hasValidValue(device.iotId)
            val iotLabel = if (hasValidIot) device.iotId.trim() else "Chưa gán IoT"
            val anydeskFormatted = SglNormalizer.formatAnydeskGrouped(device.anydeskId)
            val hasAnydesk = SglNormalizer.hasValidValue(device.anydeskId) && anydeskFormatted.isNotEmpty()
            val hasNotes = SglNormalizer.hasValidValue(device.notes)
            val noteDisplay = if (hasNotes) {
                val trimmed = device.notes.trim()
                if (isErrorProject) "Lỗi: $trimmed" else trimmed
            } else {
                ""
            }
            val isBusy = device.rawStatus.trim().equals("busy", ignoreCase = true)
            val lastSeenEpochMs = HeartbeatEvaluator.parseIsoEpochMs(device.lastSeen)
            val anydeskDigits = SglNormalizer.normalizeAnydeskDigits(device.anydeskId)
            val normalizedMacLower = normalizedMac.lowercase(Locale.US)
            val normalizedMacIcsLower = SglNormalizer.normalizeMac(device.macIcs).lowercase(Locale.US)

            val searchBlob = buildString(128) {
                append(SglNormalizer.foldVietnameseAccents(device.anydeskId)).append('\u0000')
                append(anydeskDigits).append('\u0000')
                append(SglNormalizer.foldVietnameseAccents(device.iotId)).append('\u0000')
                append(SglNormalizer.foldVietnameseAccents(device.mac)).append('\u0000')
                append(normalizedMacLower).append('\u0000')
                append(SglNormalizer.foldVietnameseAccents(device.macIcs)).append('\u0000')
                append(normalizedMacIcsLower).append('\u0000')
                append(SglNormalizer.foldVietnameseAccents(device.imeiSim)).append('\u0000')
                append(SglNormalizer.foldVietnameseAccents(device.project)).append('\u0000')
                append(SglNormalizer.foldVietnameseAccents(device.notes))
            }

            indexed.add(
                IndexedDevice(
                    macKey = macKey,
                    device = device,
                    projectName = projectName,
                    isErrorProject = isErrorProject,
                    hasValidIot = hasValidIot,
                    iotLabel = iotLabel,
                    hasAnydesk = hasAnydesk,
                    anydeskFormatted = anydeskFormatted,
                    normalizedMac = displayMac,
                    hasNotes = hasNotes,
                    noteDisplay = noteDisplay,
                    isBusy = isBusy,
                    lastSeenEpochMs = lastSeenEpochMs,
                    searchBlob = searchBlob
                )
            )
        }

        cachedSourceDevices = devices
        cachedIndexedDevices = indexed
        cachedAvailableProjects = projectSet.sortedWith(
            compareBy<String> { SglNormalizer.foldVietnameseAccents(it) }
                .thenBy(String.CASE_INSENSITIVE_ORDER) { it }
        )
    }

    private fun buildUiState(): LookupUiState {
        val snapshot = repository.devicesState.value
        ensureIndexUpToDate(snapshot.devices)

        val nowMs = evaluatedNowMs
        val foldedQuery = SglNormalizer.foldVietnameseAccents(currentQuery)
        val hasQuery = foldedQuery.isNotEmpty()
        val statusFilter = currentStatusFilter
        val projectFilter = currentProjectFilter
        val hasProjectFilter = !projectFilter.isNullOrBlank()

        val filteredDevices = ArrayList<Device>(cachedIndexedDevices.size)
        val filteredItems = ArrayList<LookupDeviceItem>(cachedIndexedDevices.size)

        for (entry in cachedIndexedDevices) {
            if (hasProjectFilter && entry.projectName != projectFilter) {
                continue
            }
            if (hasQuery && !entry.searchBlob.contains(foldedQuery)) {
                continue
            }
            val status = HeartbeatEvaluator.evaluateStatusFromEpochMs(
                isBusy = entry.isBusy,
                lastSeenMs = entry.lastSeenEpochMs,
                nowEpochMs = nowMs
            )
            if (statusFilter != null && status != statusFilter) {
                continue
            }
            filteredDevices.add(entry.device)
            filteredItems.add(
                LookupDeviceItem(
                    macKey = entry.macKey,
                    device = entry.device,
                    status = status,
                    relativeLastSeen = HeartbeatEvaluator.formatRelativeTimeFromEpochMs(
                        lastSeenMs = entry.lastSeenEpochMs,
                        nowEpochMs = nowMs
                    ),
                    hasValidIot = entry.hasValidIot,
                    iotLabel = entry.iotLabel,
                    hasAnydesk = entry.hasAnydesk,
                    anydeskFormatted = entry.anydeskFormatted,
                    normalizedMac = entry.normalizedMac,
                    projectName = entry.projectName,
                    isErrorProject = entry.isErrorProject,
                    hasNotes = entry.hasNotes,
                    noteDisplay = entry.noteDisplay
                )
            )
        }

        return LookupUiState(
            query = currentQuery,
            statusFilter = statusFilter,
            projectFilter = projectFilter,
            availableProjects = cachedAvailableProjects,
            filteredDevices = filteredDevices,
            filteredItems = filteredItems,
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
