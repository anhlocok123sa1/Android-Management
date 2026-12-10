package com.sgl.mobile.ui.detail

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.sgl.mobile.data.ApiResult
import com.sgl.mobile.data.SglRepository
import com.sgl.mobile.domain.CmsIotStatus
import com.sgl.mobile.domain.CmsIotTone
import com.sgl.mobile.domain.Device
import com.sgl.mobile.domain.DeviceStatus
import com.sgl.mobile.domain.HeartbeatEvaluator
import com.sgl.mobile.domain.SglNormalizer
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

data class BoxDetailUiState(
    val device: Device? = null,
    val evaluatedStatus: DeviceStatus = DeviceStatus.OFFLINE,
    val relativeLastSeen: String = "—",
    val vnLastSeen: String = "—",
    val cmsIotStatus: CmsIotStatus? = null,
    val canCheckIot: Boolean = false,
    val isRefreshing: Boolean = false,
    val isOfflineStale: Boolean = false,
    val syncedAtLocalMs: Long? = null,
    val errorMessage: String? = null,
    val anydeskDisplay: String = "—",
    val anydeskCopyValue: String = "",
    val formattedStorage: String = "—"
)

class BoxDetailViewModel(
    private val mac: String,
    private val repository: SglRepository,
    private val clockMs: () -> Long = System::currentTimeMillis
) : ViewModel() {

    private val normalizedTargetMac = SglNormalizer.normalizeMac(mac)
    private var hasAutoCheckedCms = false
    private var isCmsRequestInFlight = false
    private var isRefreshInFlight = false
    private var currentCmsIotStatus: CmsIotStatus? = null

    private val _uiState = MutableStateFlow(createInitialState())
    val uiState: StateFlow<BoxDetailUiState> = _uiState.asStateFlow()

    init {
        val initialDevice = findTargetDevice(repository.devicesState.value.devices)
        val initialCanCheck = hasCheckIotPermission()
        maybeAutoCheckCmsIot(initialDevice, initialCanCheck)

        viewModelScope.launch {
            repository.devicesState.collect {
                val latestDevice = findTargetDevice(it.devices)
                val canCheck = hasCheckIotPermission()
                if (!canCheck) {
                    currentCmsIotStatus = NO_CMS_PERMISSION_STATUS
                }
                recomputeState()
                maybeAutoCheckCmsIot(latestDevice, canCheck)
            }
        }
        viewModelScope.launch {
            repository.currentSession.collect {
                val canCheck = hasCheckIotPermission()
                val latestDevice = findTargetDevice(repository.devicesState.value.devices)
                if (!canCheck) {
                    currentCmsIotStatus = NO_CMS_PERMISSION_STATUS
                }
                recomputeState()
                maybeAutoCheckCmsIot(latestDevice, canCheck)
            }
        }
    }

    fun loadCmsIot(force: Boolean = false) {
        val canCheck = hasCheckIotPermission()
        if (!canCheck) {
            currentCmsIotStatus = NO_CMS_PERMISSION_STATUS
            recomputeState()
            return
        }
        val device = findTargetDevice(repository.devicesState.value.devices)
            ?: return
        if (!SglNormalizer.hasValidValue(device.iotId)) {
            return
        }
        if (isCmsRequestInFlight) return

        isCmsRequestInFlight = true
        val previous = currentCmsIotStatus
        currentCmsIotStatus = (previous ?: CmsIotStatus(
            tone = CmsIotTone.NEUTRAL,
            shortLabel = "Đang kiểm tra CMS IoT...",
            detail = "Đang truy vấn cmsiot.saigoniot.vn"
        )).copy(isLoading = true)
        recomputeState()

        viewModelScope.launch {
            try {
                val cleanIotId = device.iotId.trim()
                currentCmsIotStatus = when (val result = repository.fetchCmsIotStatus(cleanIotId, force)) {
                    is ApiResult.Success -> result.data.copy(isLoading = false)
                    is ApiResult.Forbidden -> CmsIotStatus(
                        tone = CmsIotTone.NEUTRAL,
                        shortLabel = "Không có quyền CMS IoT",
                        detail = result.message.ifBlank { MSG_NO_CMS_PERMISSION },
                        isLoading = false
                    )
                    is ApiResult.Unauthorized -> CmsIotStatus(
                        tone = CmsIotTone.ERROR,
                        shortLabel = "Phiên hết hạn",
                        detail = result.message.ifBlank { "Phiên đăng nhập đã hết hạn." },
                        isLoading = false
                    )
                    is ApiResult.NetworkError -> CmsIotStatus(
                        tone = CmsIotTone.WARNING,
                        shortLabel = "Lỗi mạng CMS IoT",
                        detail = result.message.ifBlank { "Không thể kết nối GAS Bridge." },
                        isLoading = false
                    )
                    is ApiResult.ApiError -> CmsIotStatus(
                        tone = CmsIotTone.ERROR,
                        shortLabel = "Lỗi kiểm tra CMS",
                        detail = result.message.ifBlank { "Không thể kiểm tra SaigonIoT CMS." },
                        isLoading = false
                    )
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                currentCmsIotStatus = CmsIotStatus(
                    tone = CmsIotTone.ERROR,
                    shortLabel = "Lỗi kiểm tra CMS",
                    detail = e.message?.takeIf { it.isNotBlank() } ?: "Không thể kiểm tra SaigonIoT CMS.",
                    isLoading = false
                )
            } finally {
                isCmsRequestInFlight = false
                recomputeState()
            }
        }
    }

    fun onRefreshDevice() {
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

    private fun createInitialState(): BoxDetailUiState {
        if (!hasCheckIotPermission()) {
            currentCmsIotStatus = NO_CMS_PERMISSION_STATUS
        }
        return buildUiState()
    }

    private fun maybeAutoCheckCmsIot(device: Device?, canCheckIot: Boolean) {
        if (!canCheckIot || hasAutoCheckedCms || device == null) return
        if (!SglNormalizer.hasValidValue(device.iotId)) return
        hasAutoCheckedCms = true
        loadCmsIot(force = false)
    }

    private fun recomputeState() {
        _uiState.value = buildUiState()
    }

    private fun buildUiState(): BoxDetailUiState {
        val snapshot = repository.devicesState.value
        val device = findTargetDevice(snapshot.devices)
        val canCheck = hasCheckIotPermission()
        val nowMs = clockMs()

        val evaluatedStatus = if (device != null) {
            HeartbeatEvaluator.evaluateStatus(device, nowMs)
        } else {
            DeviceStatus.OFFLINE
        }
        val relativeLastSeen = if (device != null) {
            HeartbeatEvaluator.formatRelativeTime(device.lastSeen, nowMs)
        } else {
            "—"
        }
        val vnLastSeen = if (device != null) {
            SglNormalizer.formatVnTimestamp(device.lastSeen)
        } else {
            "—"
        }

        val hasAnydesk = device != null && SglNormalizer.hasValidValue(device.anydeskId)
        val anydeskCopyValue = if (hasAnydesk) {
            SglNormalizer.normalizeAnydeskDigits(device!!.anydeskId)
        } else {
            ""
        }
        val anydeskDisplay = if (hasAnydesk) {
            SglNormalizer.formatAnydeskGrouped(device!!.anydeskId).ifEmpty { device.anydeskId.trim() }
        } else {
            "—"
        }

        val errorMsg = when {
            !snapshot.lastError.isNullOrBlank() -> snapshot.lastError
            device == null && snapshot.syncedAtLocalMs != null ->
                "Không tìm thấy thiết bị với MAC ${normalizedTargetMac.ifEmpty { mac }}."
            else -> null
        }

        return BoxDetailUiState(
            device = device,
            evaluatedStatus = evaluatedStatus,
            relativeLastSeen = relativeLastSeen,
            vnLastSeen = vnLastSeen,
            cmsIotStatus = if (canCheck) currentCmsIotStatus else NO_CMS_PERMISSION_STATUS,
            canCheckIot = canCheck,
            isRefreshing = isRefreshInFlight,
            isOfflineStale = snapshot.isOfflineStale,
            syncedAtLocalMs = snapshot.syncedAtLocalMs,
            errorMessage = errorMsg,
            anydeskDisplay = anydeskDisplay,
            anydeskCopyValue = anydeskCopyValue,
            formattedStorage = SglNormalizer.formatStorage(device?.storageMb)
        )
    }

    private fun findTargetDevice(devices: List<Device>): Device? {
        if (normalizedTargetMac.isNotEmpty()) {
            return devices.firstOrNull { SglNormalizer.normalizeMac(it.mac) == normalizedTargetMac }
        }
        return devices.firstOrNull { it.mac.equals(mac, ignoreCase = true) }
    }

    private fun hasCheckIotPermission(): Boolean =
        PERM_CHECK_IOT in repository.currentSession.value?.user?.permissions.orEmpty()

    private companion object {
        const val PERM_CHECK_IOT = "devices.check_iot"
        const val MSG_NO_CMS_PERMISSION = "Tài khoản không có quyền devices.check_iot"
        val NO_CMS_PERMISSION_STATUS = CmsIotStatus(
            tone = CmsIotTone.NEUTRAL,
            shortLabel = "Không có quyền CMS IoT",
            detail = MSG_NO_CMS_PERMISSION
        )
    }
}
