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
    val formattedStorage: String = "—",
    val isErrorProject: Boolean = false,
    val hasNotes: Boolean = false,
    val canEditDevice: Boolean = false,
    val availableProjects: List<String> = emptyList(),
    val isSavingProjectNote: Boolean = false,
    val saveErrorMessage: String? = null
)

class BoxDetailViewModel(
    private val mac: String,
    private val repository: SglRepository,
    private val clockMs: () -> Long = System::currentTimeMillis
) : ViewModel() {

    private val normalizedTargetMac = SglNormalizer.normalizeMac(mac)
    private var isCmsRequestInFlight = false
    private var isRefreshInFlight = false
    private var isSavingProjectNote = false
    private var hasSyncedOnOpen = false
    private var saveErrorMessage: String? = null
    private var currentCmsIotStatus: CmsIotStatus? = null

    private val _uiState = MutableStateFlow(createInitialState())
    val uiState: StateFlow<BoxDetailUiState> = _uiState.asStateFlow()

    init {
        viewModelScope.launch {
            repository.devicesState.collect {
                val canCheck = hasCheckIotPermission()
                if (!canCheck) {
                    currentCmsIotStatus = NO_CMS_PERMISSION_STATUS
                }
                recomputeState()
            }
        }
        viewModelScope.launch {
            repository.currentSession.collect {
                val canCheck = hasCheckIotPermission()
                if (!canCheck) {
                    currentCmsIotStatus = NO_CMS_PERMISSION_STATUS
                }
                recomputeState()
            }
        }
    }

    fun syncLatestOnOpen() {
        if (hasSyncedOnOpen) return
        hasSyncedOnOpen = true
        viewModelScope.launch {
            try {
                repository.syncDelta()
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                // Non-blocking background refresh when opening a scanned box
            }
        }
    }

    fun clearSaveError() {
        if (saveErrorMessage != null) {
            saveErrorMessage = null
            recomputeState()
        }
    }

    fun saveProjectAndNotes(
        project: String,
        notes: String,
        clearNotes: Boolean,
        onSuccess: (String) -> Unit
    ) {
        if (isSavingProjectNote) return
        val device = findTargetDevice(repository.devicesState.value.devices)
        if (device == null) {
            saveErrorMessage = "Không tìm thấy thiết bị để cập nhật."
            recomputeState()
            return
        }
        val cleanProject = project.trim()
        if (cleanProject.isEmpty()) {
            saveErrorMessage = "Vui lòng nhập hoặc chọn tên dự án."
            recomputeState()
            return
        }
        val cleanNotes = notes.trim().take(MAX_NOTES_LENGTH)
        val effectiveClear = clearNotes && cleanNotes.isEmpty()

        isSavingProjectNote = true
        saveErrorMessage = null
        recomputeState()

        viewModelScope.launch {
            try {
                when (
                    val result = repository.assignDeviceProjectAndNotes(
                        mac = device.mac,
                        project = cleanProject,
                        notes = cleanNotes,
                        clearNotes = effectiveClear
                    )
                ) {
                    is ApiResult.Success -> {
                        val savedProject = result.data.project.ifEmpty { cleanProject }
                        val savedNotes = result.data.notes
                        saveErrorMessage = null
                        val message = if (savedNotes.isNotEmpty()) {
                            "Đã lưu dự án \"$savedProject\" kèm ghi chú."
                        } else if (result.data.clearNotes) {
                            "Đã lưu dự án \"$savedProject\" và xóa ghi chú."
                        } else {
                            "Đã chuyển sang dự án \"$savedProject\"."
                        }
                        onSuccess(message)
                    }
                    is ApiResult.Forbidden -> {
                        saveErrorMessage = result.message.ifBlank { "Bạn không có quyền chỉnh sửa thiết bị." }
                    }
                    is ApiResult.Unauthorized -> {
                        saveErrorMessage = result.message.ifBlank { "Phiên đăng nhập đã hết hạn." }
                    }
                    is ApiResult.NetworkError -> {
                        saveErrorMessage = result.message.ifBlank { "Lỗi kết nối mạng khi lưu." }
                    }
                    is ApiResult.ApiError -> {
                        saveErrorMessage = result.message.ifBlank { "Không thể lưu thay đổi lên máy chủ." }
                    }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                saveErrorMessage = e.message?.takeIf { it.isNotBlank() } ?: "Không thể lưu thay đổi."
            } finally {
                isSavingProjectNote = false
                recomputeState()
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

    private fun recomputeState() {
        _uiState.value = buildUiState()
    }

    private fun buildUiState(): BoxDetailUiState {
        val snapshot = repository.devicesState.value
        val session = repository.currentSession.value
        val device = findTargetDevice(snapshot.devices)
        val canCheck = hasCheckIotPermission()
        val canEdit = PERM_DEVICES_EDIT in session?.user?.permissions.orEmpty()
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

        val allowedProjects = session?.user?.allowedProjects.orEmpty()
            .map { it.trim() }
            .filter { it.isNotEmpty() }
        val suggestedProjects = buildList {
            if (allowedProjects.isEmpty()) {
                add(DEFAULT_ERROR_PROJECT)
                add(DEFAULT_WAREHOUSE_PROJECT)
            } else {
                addAll(allowedProjects)
            }
            for (d in snapshot.devices) {
                val proj = d.project.trim()
                if (proj.isNotEmpty()) {
                    if (allowedProjects.isEmpty() || allowedProjects.any { it.equals(proj, ignoreCase = true) }) {
                        add(proj)
                    }
                }
            }
        }
            .distinctBy { SglNormalizer.foldVietnameseAccents(it) }
            .sortedWith(
                compareByDescending<String> { SglNormalizer.isErrorProject(it) }
                    .thenBy { SglNormalizer.foldVietnameseAccents(it) }
                    .thenBy(String.CASE_INSENSITIVE_ORDER) { it }
            )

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
            formattedStorage = SglNormalizer.formatStorage(device?.storageMb),
            isErrorProject = SglNormalizer.isErrorProject(device?.project),
            hasNotes = SglNormalizer.hasValidValue(device?.notes),
            canEditDevice = canEdit,
            availableProjects = suggestedProjects,
            isSavingProjectNote = isSavingProjectNote,
            saveErrorMessage = saveErrorMessage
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
        const val PERM_DEVICES_EDIT = "devices.edit"
        const val DEFAULT_ERROR_PROJECT = "Box lỗi"
        const val DEFAULT_WAREHOUSE_PROJECT = "Kho thiết bị"
        const val MAX_NOTES_LENGTH = 500
        const val MSG_NO_CMS_PERMISSION = "Tài khoản không có quyền devices.check_iot"
        val NO_CMS_PERMISSION_STATUS = CmsIotStatus(
            tone = CmsIotTone.NEUTRAL,
            shortLabel = "Không có quyền CMS IoT",
            detail = MSG_NO_CMS_PERMISSION
        )
    }
}
