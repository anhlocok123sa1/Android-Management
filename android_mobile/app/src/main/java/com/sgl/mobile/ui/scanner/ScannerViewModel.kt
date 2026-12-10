package com.sgl.mobile.ui.scanner

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.sgl.mobile.data.ApiResult
import com.sgl.mobile.data.SglRepository
import com.sgl.mobile.domain.BarcodeMatcher
import com.sgl.mobile.domain.Device
import com.sgl.mobile.domain.RecentScanEntry
import com.sgl.mobile.domain.SglNormalizer
import com.sgl.mobile.ui.navigation.NavEvent
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import java.util.Locale

data class ScannerUiState(
    val isFlashEnabled: Boolean = false,
    val isResolvingCode: Boolean = false,
    val notFoundCode: String? = null,
    val errorMessage: String? = null,
    val recentScans: List<RecentScanEntry> = emptyList()
)

class ScannerViewModel(
    private val repository: SglRepository,
    private val clockMs: () -> Long = System::currentTimeMillis
) : ViewModel() {

    private var lastProcessedNormalizedCode: String? = null
    private var lastProcessedAtMs: Long? = null
    private var lastMatchedAtMs: Long? = null

    private val _uiState = MutableStateFlow(
        ScannerUiState(
            recentScans = repository.recentScans.value.take(MAX_RECENT_SCANS)
        )
    )
    val uiState: StateFlow<ScannerUiState> = _uiState.asStateFlow()

    private val _events = Channel<NavEvent>(Channel.BUFFERED)
    val events: Flow<NavEvent> = _events.receiveAsFlow()

    private val _hapticEvents = Channel<Unit>(Channel.BUFFERED)
    val hapticEvents: Flow<Unit> = _hapticEvents.receiveAsFlow()

    init {
        viewModelScope.launch {
            repository.recentScans.collect { scans ->
                _uiState.update { it.copy(recentScans = scans.take(MAX_RECENT_SCANS)) }
            }
        }
    }

    fun onBarcodeDetected(rawValue: String) {
        val trimmed = rawValue.trim()
        if (trimmed.isEmpty()) return
        val current = _uiState.value
        if (current.isResolvingCode || current.notFoundCode != null) return

        val nowMs = clockMs()
        val previousMatchAt = lastMatchedAtMs
        if (previousMatchAt != null && (nowMs - previousMatchAt) < POST_MATCH_LOCK_MS) {
            return
        }

        val normalizedCode = trimmed.uppercase(Locale.US)
        val previousProcessedAt = lastProcessedAtMs
        if (lastProcessedNormalizedCode == normalizedCode &&
            previousProcessedAt != null &&
            (nowMs - previousProcessedAt) < DEBOUNCE_WINDOW_MS
        ) {
            return
        }

        lastProcessedNormalizedCode = normalizedCode
        lastProcessedAtMs = nowMs

        val cachedMatch = BarcodeMatcher.findMatch(trimmed, repository.devicesState.value.devices)
        if (cachedMatch != null) {
            handleMatchedDevice(cachedMatch, nowMs)
            return
        }

        _uiState.update {
            it.copy(
                isResolvingCode = true,
                errorMessage = null
            )
        }
        viewModelScope.launch {
            try {
                val refreshResult = repository.refreshFull()
                val refreshedMatch = BarcodeMatcher.findMatch(
                    trimmed,
                    repository.devicesState.value.devices
                )
                if (refreshedMatch != null) {
                    handleMatchedDevice(refreshedMatch, clockMs())
                } else {
                    lastProcessedAtMs = clockMs()
                    _uiState.update {
                        it.copy(
                            isResolvingCode = false,
                            notFoundCode = trimmed,
                            errorMessage = refreshResult.failureMessageOrNull()
                        )
                    }
                }
            } finally {
                _uiState.update {
                    if (it.isResolvingCode) it.copy(isResolvingCode = false) else it
                }
            }
        }
    }

    fun toggleFlash() {
        _uiState.update { it.copy(isFlashEnabled = !it.isFlashEnabled) }
    }

    fun dismissNotFound() {
        if (lastProcessedNormalizedCode != null) {
            lastProcessedAtMs = clockMs()
        }
        _uiState.update {
            it.copy(
                notFoundCode = null,
                errorMessage = null
            )
        }
    }

    fun onRecentScanClick(entry: RecentScanEntry) {
        val targetMac = entry.mac.trim()
        if (targetMac.isEmpty()) return
        val normalizedTarget = SglNormalizer.normalizeMac(targetMac)
        val matchedDevice = repository.devicesState.value.devices.firstOrNull { device ->
            if (normalizedTarget.isNotEmpty()) {
                SglNormalizer.normalizeMac(device.mac) == normalizedTarget
            } else {
                device.mac.equals(targetMac, ignoreCase = true)
            }
        }
        if (matchedDevice != null) {
            repository.recordRecentView(matchedDevice)
        }
        emitNavEvent(NavEvent.OpenBoxDetail(matchedDevice?.mac ?: targetMac))
    }

    fun onManualSearch(prefillQuery: String = "") {
        _uiState.update {
            it.copy(
                notFoundCode = null,
                errorMessage = null
            )
        }
        emitNavEvent(
            NavEvent.OpenLookup(
                initialQuery = prefillQuery.trim(),
                focusSearch = true
            )
        )
    }

    fun onCloseClick() {
        emitNavEvent(NavEvent.NavigateBack)
    }

    private fun handleMatchedDevice(device: Device, matchedAtMs: Long) {
        lastMatchedAtMs = matchedAtMs
        lastProcessedAtMs = matchedAtMs
        _uiState.update {
            it.copy(
                isResolvingCode = false,
                notFoundCode = null,
                errorMessage = null
            )
        }
        repository.recordRecentView(device)
        emitHaptic()
        emitNavEvent(NavEvent.OpenBoxDetail(device.mac))
    }

    private fun ApiResult<*>.failureMessageOrNull(): String? = when (this) {
        is ApiResult.Success -> null
        is ApiResult.Unauthorized -> message
        is ApiResult.Forbidden -> message
        is ApiResult.NetworkError -> message
        is ApiResult.ApiError -> message
    }

    private fun emitHaptic() {
        if (!_hapticEvents.trySend(Unit).isSuccess) {
            viewModelScope.launch {
                _hapticEvents.send(Unit)
            }
        }
    }

    private fun emitNavEvent(event: NavEvent) {
        if (!_events.trySend(event).isSuccess) {
            viewModelScope.launch {
                _events.send(event)
            }
        }
    }

    companion object {
        const val DEBOUNCE_WINDOW_MS = 1_500L
        const val POST_MATCH_LOCK_MS = 800L
        private const val MAX_RECENT_SCANS = 8
    }
}
