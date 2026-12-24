package com.sgl.mobile.data

import com.sgl.mobile.domain.AuthSession
import com.sgl.mobile.domain.CmsIotStatus
import com.sgl.mobile.domain.Device
import com.sgl.mobile.domain.DeviceDeltaMerger
import com.sgl.mobile.domain.HeartbeatEvaluator
import com.sgl.mobile.domain.RecentScanEntry
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

data class DeviceStateSnapshot(
    val devices: List<Device> = emptyList(),
    val syncedAtLocalMs: Long? = null,
    val isOfflineStale: Boolean = false,
    val lastError: String? = null
)

/**
 * Coordinates SGL authentication, RBAC permission enforcement, offline cache hydration,
 * incremental delta merging, and session revocation on `UNAUTHORIZED`.
 */
open class SglRepository(
    private val api: SglRemoteApi,
    private val sessionStore: SessionStore,
    private val cacheStore: DeviceCacheStore,
    private val recentScanStore: RecentScanStore,
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
    private val clockMs: () -> Long = System::currentTimeMillis
) {

    constructor(
        api: SglRemoteApi,
        sessionStore: SessionStore,
        cacheStore: DeviceCacheStore,
        recentScanStore: RecentScanStore,
        clockMs: () -> Long
    ) : this(
        api = api,
        sessionStore = sessionStore,
        cacheStore = cacheStore,
        recentScanStore = recentScanStore,
        ioDispatcher = Dispatchers.IO,
        clockMs = clockMs
    )

    private val syncMutex = Mutex()
    private val recentScanMutex = Mutex()
    private val recentMemoryLock = Any()
    private val ioScope = CoroutineScope(SupervisorJob() + ioDispatcher)
    private var sessionEpoch: Long = 0L

    private val _currentSession = MutableStateFlow(loadValidInitialSession())
    private val _devicesState = MutableStateFlow(DeviceStateSnapshot())
    private val _recentScans = MutableStateFlow(
        if (_currentSession.value != null) recentScanStore.load() else emptyList()
    )
    private val _unauthorizedEvents = Channel<String>(Channel.BUFFERED)
    private var deltaCursor: String = ""

    open val devicesState: StateFlow<DeviceStateSnapshot>
        get() = _devicesState.asStateFlow()

    open val currentSession: StateFlow<AuthSession?>
        get() = _currentSession.asStateFlow()

    open val recentScans: StateFlow<List<RecentScanEntry>>
        get() = _recentScans.asStateFlow()

    open val unauthorizedEvents: Flow<String>
        get() = _unauthorizedEvents.receiveAsFlow()

    open suspend fun login(username: String, password: String, remember: Boolean): ApiResult<AuthSession> {
        return when (val result = api.login(username, password, remember)) {
            is ApiResult.Success -> {
                val session = result.data.session
                if (PERM_DEVICES_VIEW !in session.user.permissions) {
                    revokeBestEffort(session.token)
                    return ApiResult.Forbidden(MSG_MISSING_VIEW_PERMISSION)
                }
                syncMutex.withLock {
                    val scans = withContext(ioDispatcher) {
                        sessionStore.save(session, remember)
                        recentScanStore.load()
                    }
                    synchronized(recentMemoryLock) {
                        sessionEpoch += 1L
                        _currentSession.value = session
                        _recentScans.value = scans
                    }
                    while (_unauthorizedEvents.tryReceive().isSuccess) {
                        // Drain stale unauthorized signals before the new session begins.
                    }
                }
                ApiResult.Success(session)
            }
            is ApiResult.Unauthorized -> result
            is ApiResult.Forbidden -> result
            is ApiResult.NetworkError -> result
            is ApiResult.ApiError -> result
        }
    }

    open suspend fun logout() {
        val tokenToRevoke = syncMutex.withLock {
            val token = _currentSession.value?.token.orEmpty()
            clearLocalState()
            token
        }
        revokeBestEffort(tokenToRevoke)
    }

    open suspend fun loadInitialFromCacheAndRefresh(): ApiResult<Unit> = syncMutex.withLock {
        val session = _currentSession.value
            ?: return@withLock unauthorizedWithoutToken()
        if (_devicesState.value.syncedAtLocalMs == null) {
            val cached = withContext(ioDispatcher) { cacheStore.load() }
            if (cached != null) {
                deltaCursor = cached.deltaCursor
                _devicesState.value = DeviceStateSnapshot(
                    devices = cached.devices,
                    syncedAtLocalMs = cached.syncedAtLocalMs,
                    isOfflineStale = false,
                    lastError = null
                )
            }
        }
        refreshFullLocked(session)
    }

    open suspend fun refreshFull(): ApiResult<Unit> = syncMutex.withLock {
        val session = _currentSession.value
            ?: return@withLock unauthorizedWithoutToken()
        refreshFullLocked(session)
    }

    open suspend fun syncDelta(): ApiResult<Unit> = syncMutex.withLock {
        val session = _currentSession.value
            ?: return@withLock unauthorizedWithoutToken()
        val cached = withContext(ioDispatcher) { cacheStore.load() }
        val cursor = deltaCursor.ifBlank { cached?.deltaCursor.orEmpty() }
        if (cached == null || cursor.isBlank()) {
            return@withLock refreshFullLocked(session)
        }

        return@withLock when (val result = api.getDeviceUpdates(session.token, cursor)) {
            is ApiResult.Success -> {
                val delta = result.data
                val baseDevices = if (_devicesState.value.syncedAtLocalMs != null) {
                    _devicesState.value.devices
                } else {
                    cached.devices
                }
                val merged = DeviceDeltaMerger.merge(baseDevices, delta.devices)
                val nextCursor = delta.nextCursor.ifBlank { delta.serverTime }.ifBlank { cursor }
                val nextServerTime = delta.serverTime.ifBlank { cached.serverTime }
                val nowMs = clockMs()
                withContext(ioDispatcher) {
                    cacheStore.save(
                        CachedDeviceSnapshot(
                            devices = merged,
                            serverTime = nextServerTime,
                            deltaCursor = nextCursor,
                            syncedAtLocalMs = nowMs
                        )
                    )
                }
                deltaCursor = nextCursor
                _devicesState.value = DeviceStateSnapshot(
                    devices = merged,
                    syncedAtLocalMs = nowMs,
                    isOfflineStale = false,
                    lastError = null
                )
                ApiResult.Success(Unit)
            }
            is ApiResult.Unauthorized -> {
                handleUnauthorized(result.message)
                result
            }
            is ApiResult.Forbidden -> {
                preserveStateOnForbidden(result.message, cached)
                result
            }
            is ApiResult.NetworkError, is ApiResult.ApiError -> {
                applyErrorWithCacheFallback(result.failureMessage(), cached)
                result
            }
        }
    }

    open suspend fun fetchCmsIotStatus(iotId: String, force: Boolean): ApiResult<CmsIotStatus> {
        val session = syncMutex.withLock {
            _currentSession.value ?: return@fetchCmsIotStatus unauthorizedWithoutToken()
        }
        if (PERM_CHECK_IOT !in session.user.permissions) {
            return ApiResult.Forbidden(MSG_MISSING_IOT_PERMISSION)
        }
        val result = api.getIotStatus(session.token, iotId, force)
        if (result is ApiResult.Unauthorized) {
            syncMutex.withLock {
                if (_currentSession.value?.token == session.token) {
                    handleUnauthorized(result.message)
                }
            }
        }
        return result
    }

    open suspend fun assignDeviceProjectAndNotes(
        mac: String,
        project: String,
        software: String = "",
        notes: String = "",
        clearNotes: Boolean = false
    ): ApiResult<AssignProjectResponse> {
        val session = syncMutex.withLock {
            _currentSession.value ?: return@assignDeviceProjectAndNotes unauthorizedWithoutToken()
        }
        if (PERM_DEVICES_EDIT !in session.user.permissions) {
            return ApiResult.Forbidden(MSG_MISSING_EDIT_PERMISSION)
        }
        val cleanProject = project.trim()
        if (cleanProject.isEmpty()) {
            return ApiResult.ApiError("INVALID_PROJECT", "Vui lòng nhập tên dự án.")
        }
        if (session.user.allowedProjects.isNotEmpty() &&
            session.user.allowedProjects.none { it.trim().equals(cleanProject, ignoreCase = true) }
        ) {
            return ApiResult.Forbidden("Bạn không được phép chuyển thiết bị sang dự án: $cleanProject")
        }

        val normalizedMac = com.sgl.mobile.domain.SglNormalizer.normalizeMac(mac)
        if (normalizedMac.isEmpty()) {
            return ApiResult.ApiError("INVALID_MAC", "Thiếu địa chỉ MAC thiết bị.")
        }

        val cleanSoftware = software.trim()
        val cleanNotes = notes.trim().take(500)
        val effectiveClear = clearNotes && cleanNotes.isEmpty()

        val result = api.assignProject(
            authToken = session.token,
            targetMacs = listOf(normalizedMac),
            project = cleanProject,
            software = cleanSoftware,
            notes = cleanNotes,
            clearNotes = effectiveClear
        )

        when (result) {
            is ApiResult.Unauthorized -> {
                syncMutex.withLock {
                    if (_currentSession.value?.token == session.token) {
                        handleUnauthorized(result.message)
                    }
                }
            }
            is ApiResult.Success -> {
                val res = result.data
                syncMutex.withLock {
                    if (_currentSession.value?.token == session.token) {
                        val updatedList = _devicesState.value.devices.map { dev ->
                            if (com.sgl.mobile.domain.SglNormalizer.normalizeMac(dev.mac) == normalizedMac) {
                                dev.copy(
                                    project = res.project.ifEmpty { cleanProject },
                                    software = if (res.software.isNotEmpty()) res.software else dev.software,
                                    notes = when {
                                        res.notes.isNotEmpty() -> res.notes
                                        res.clearNotes -> ""
                                        else -> dev.notes
                                    }
                                )
                            } else {
                                dev
                            }
                        }
                        val cached = withContext(ioDispatcher) { cacheStore.load() }
                        val syncedAt = _devicesState.value.syncedAtLocalMs ?: cached?.syncedAtLocalMs ?: clockMs()
                        withContext(ioDispatcher) {
                            cacheStore.save(
                                CachedDeviceSnapshot(
                                    devices = updatedList,
                                    serverTime = cached?.serverTime.orEmpty(),
                                    deltaCursor = deltaCursor.ifBlank { cached?.deltaCursor.orEmpty() },
                                    syncedAtLocalMs = syncedAt
                                )
                            )
                        }
                        _devicesState.value = _devicesState.value.copy(
                            devices = updatedList,
                            syncedAtLocalMs = syncedAt
                        )
                    }
                }
            }
            else -> Unit
        }

        return result
    }

    open fun recordRecentView(device: Device) {
        val (expectedEpoch, updated) = synchronized(recentMemoryLock) {
            val next = recentScanStore.buildUpdatedEntries(_recentScans.value, device)
            if (next == _recentScans.value) return
            _recentScans.value = next
            sessionEpoch to next
        }
        ioScope.launch {
            recentScanMutex.withLock {
                val stillCurrent = synchronized(recentMemoryLock) { sessionEpoch == expectedEpoch }
                if (stillCurrent) {
                    withContext(ioDispatcher) {
                        recentScanStore.save(updated)
                    }
                }
            }
        }
    }

    private suspend fun refreshFullLocked(session: AuthSession): ApiResult<Unit> {
        return when (val result = api.getDevices(session.token)) {
            is ApiResult.Success -> {
                val snapshot = result.data
                val nowMs = clockMs()
                val cursor = snapshot.serverTime
                withContext(ioDispatcher) {
                    cacheStore.save(
                        CachedDeviceSnapshot(
                            devices = snapshot.devices,
                            serverTime = snapshot.serverTime,
                            deltaCursor = cursor,
                            syncedAtLocalMs = nowMs
                        )
                    )
                }
                deltaCursor = cursor
                _devicesState.value = DeviceStateSnapshot(
                    devices = snapshot.devices,
                    syncedAtLocalMs = nowMs,
                    isOfflineStale = false,
                    lastError = null
                )
                ApiResult.Success(Unit)
            }
            is ApiResult.Unauthorized -> {
                handleUnauthorized(result.message)
                result
            }
            is ApiResult.Forbidden -> {
                val cached = if (_devicesState.value.syncedAtLocalMs == null) {
                    withContext(ioDispatcher) { cacheStore.load() }
                } else {
                    null
                }
                preserveStateOnForbidden(result.message, cached)
                result
            }
            is ApiResult.NetworkError, is ApiResult.ApiError -> {
                val cached = if (_devicesState.value.syncedAtLocalMs == null) {
                    withContext(ioDispatcher) { cacheStore.load() }
                } else {
                    null
                }
                applyErrorWithCacheFallback(result.failureMessage(), cached)
                result
            }
        }
    }

    private fun ApiResult<*>.failureMessage(): String = when (this) {
        is ApiResult.Unauthorized -> message
        is ApiResult.Forbidden -> message
        is ApiResult.NetworkError -> message
        is ApiResult.ApiError -> message
        is ApiResult.Success -> ""
    }

    private fun loadValidInitialSession(): AuthSession? {
        val stored = sessionStore.load() ?: return null
        if (isSessionExpired(stored)) {
            sessionStore.clear()
            cacheStore.clear()
            recentScanStore.clear()
            return null
        }
        return stored
    }

    private fun isSessionExpired(session: AuthSession): Boolean {
        val expiresAt = session.expiresAt.trim()
        if (expiresAt.isEmpty()) return false
        val expiresEpochMs = HeartbeatEvaluator.parseIsoEpochMs(expiresAt) ?: return true
        return expiresEpochMs <= clockMs()
    }

    private suspend fun revokeBestEffort(token: String) {
        if (token.isBlank()) return
        try {
            api.logout(token)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // Best-effort revocation; local cleanup still proceeds.
        }
    }

    private fun preserveStateOnForbidden(errorMessage: String, cached: CachedDeviceSnapshot?) {
        val current = _devicesState.value
        val devices = if (current.syncedAtLocalMs != null) current.devices else cached?.devices.orEmpty()
        val syncedMs = current.syncedAtLocalMs ?: cached?.syncedAtLocalMs
        _devicesState.value = current.copy(
            devices = devices,
            syncedAtLocalMs = syncedMs,
            lastError = errorMessage
        )
    }

    private fun applyErrorWithCacheFallback(errorMessage: String, cached: CachedDeviceSnapshot?) {
        val current = _devicesState.value
        val preservedSyncMs = current.syncedAtLocalMs ?: cached?.syncedAtLocalMs
        val preservedDevices = if (current.syncedAtLocalMs != null) {
            current.devices
        } else {
            cached?.devices.orEmpty()
        }
        _devicesState.value = if (preservedSyncMs != null) {
            DeviceStateSnapshot(
                devices = preservedDevices,
                syncedAtLocalMs = preservedSyncMs,
                isOfflineStale = true,
                lastError = errorMessage
            )
        } else {
            DeviceStateSnapshot(
                devices = emptyList(),
                syncedAtLocalMs = null,
                isOfflineStale = false,
                lastError = errorMessage
            )
        }
    }

    private suspend fun unauthorizedWithoutToken(): ApiResult.Unauthorized {
        handleUnauthorized(MSG_DEFAULT_UNAUTHORIZED)
        return ApiResult.Unauthorized(MSG_DEFAULT_UNAUTHORIZED)
    }

    private suspend fun handleUnauthorized(message: String) {
        clearLocalState()
        _unauthorizedEvents.trySend(message.ifBlank { MSG_DEFAULT_UNAUTHORIZED })
    }

    private suspend fun clearLocalState() {
        synchronized(recentMemoryLock) {
            sessionEpoch += 1L
            _currentSession.value = null
            _devicesState.value = DeviceStateSnapshot()
            _recentScans.value = emptyList()
        }
        deltaCursor = ""
        withContext(ioDispatcher + NonCancellable) {
            sessionStore.clear()
            cacheStore.clear()
            recentScanMutex.withLock {
                recentScanStore.clear()
            }
        }
    }

    private companion object {
        const val PERM_DEVICES_VIEW = "devices.view"
        const val PERM_DEVICES_EDIT = "devices.edit"
        const val PERM_CHECK_IOT = "devices.check_iot"
        const val MSG_MISSING_VIEW_PERMISSION = "Tài khoản không có quyền xem thiết bị (devices.view)."
        const val MSG_MISSING_EDIT_PERMISSION = "Tài khoản không có quyền chỉnh sửa hoặc chuyển dự án (devices.edit)."
        const val MSG_MISSING_IOT_PERMISSION = "Tài khoản không có quyền kiểm tra CMS IoT (devices.check_iot)."
        const val MSG_DEFAULT_UNAUTHORIZED = "Phiên đăng nhập đã hết hạn."
    }
}
