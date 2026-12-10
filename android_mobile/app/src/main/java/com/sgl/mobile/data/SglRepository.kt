package com.sgl.mobile.data

import com.sgl.mobile.domain.AuthSession
import com.sgl.mobile.domain.CmsIotStatus
import com.sgl.mobile.domain.Device
import com.sgl.mobile.domain.DeviceDeltaMerger
import com.sgl.mobile.domain.HeartbeatEvaluator
import com.sgl.mobile.domain.RecentScanEntry
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.receiveAsFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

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
    private val clockMs: () -> Long = System::currentTimeMillis
) {

    private val syncMutex = Mutex()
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
                sessionStore.save(session, remember)
                _currentSession.value = session
                _recentScans.value = recentScanStore.load()
                while (_unauthorizedEvents.tryReceive().isSuccess) {
                    // Drain stale unauthorized signals before the new session begins.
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
        val tokenToRevoke = _currentSession.value?.token.orEmpty()
        revokeBestEffort(tokenToRevoke)
        syncMutex.withLock {
            clearLocalState()
        }
    }

    open suspend fun loadInitialFromCacheAndRefresh(): ApiResult<Unit> {
        val cached = cacheStore.load()
        if (cached != null) {
            deltaCursor = cached.deltaCursor
            _devicesState.value = DeviceStateSnapshot(
                devices = cached.devices,
                syncedAtLocalMs = cached.syncedAtLocalMs,
                isOfflineStale = false,
                lastError = null
            )
        }
        return refreshFull()
    }

    open suspend fun refreshFull(): ApiResult<Unit> = syncMutex.withLock {
        val session = _currentSession.value
            ?: return@withLock unauthorizedWithoutToken()
        refreshFullLocked(session)
    }

    open suspend fun syncDelta(): ApiResult<Unit> = syncMutex.withLock {
        val session = _currentSession.value
            ?: return@withLock unauthorizedWithoutToken()
        val cached = cacheStore.load()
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
                cacheStore.save(
                    CachedDeviceSnapshot(
                        devices = merged,
                        serverTime = nextServerTime,
                        deltaCursor = nextCursor,
                        syncedAtLocalMs = nowMs
                    )
                )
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
        val session = _currentSession.value
            ?: return unauthorizedWithoutToken()
        if (PERM_CHECK_IOT !in session.user.permissions) {
            return ApiResult.Forbidden(MSG_MISSING_IOT_PERMISSION)
        }
        val result = api.getIotStatus(session.token, iotId, force)
        if (result is ApiResult.Unauthorized) {
            syncMutex.withLock {
                handleUnauthorized(result.message)
            }
        }
        return result
    }

    open fun recordRecentView(device: Device) {
        _recentScans.value = recentScanStore.record(device)
    }

    private suspend fun refreshFullLocked(session: AuthSession): ApiResult<Unit> {
        return when (val result = api.getDevices(session.token)) {
            is ApiResult.Success -> {
                val snapshot = result.data
                val nowMs = clockMs()
                val cursor = snapshot.serverTime
                cacheStore.save(
                    CachedDeviceSnapshot(
                        devices = snapshot.devices,
                        serverTime = snapshot.serverTime,
                        deltaCursor = cursor,
                        syncedAtLocalMs = nowMs
                    )
                )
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
                preserveStateOnForbidden(result.message, cacheStore.load())
                result
            }
            is ApiResult.NetworkError, is ApiResult.ApiError -> {
                applyErrorWithCacheFallback(result.failureMessage(), cacheStore.load())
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

    private fun unauthorizedWithoutToken(): ApiResult.Unauthorized {
        handleUnauthorized(MSG_DEFAULT_UNAUTHORIZED)
        return ApiResult.Unauthorized(MSG_DEFAULT_UNAUTHORIZED)
    }

    private fun handleUnauthorized(message: String) {
        clearLocalState()
        _unauthorizedEvents.trySend(message.ifBlank { MSG_DEFAULT_UNAUTHORIZED })
    }

    private fun clearLocalState() {
        sessionStore.clear()
        cacheStore.clear()
        recentScanStore.clear()
        deltaCursor = ""
        _currentSession.value = null
        _devicesState.value = DeviceStateSnapshot()
        _recentScans.value = emptyList()
    }

    private companion object {
        const val PERM_DEVICES_VIEW = "devices.view"
        const val PERM_CHECK_IOT = "devices.check_iot"
        const val MSG_MISSING_VIEW_PERMISSION = "Tài khoản không có quyền xem thiết bị (devices.view)."
        const val MSG_MISSING_IOT_PERMISSION = "Tài khoản không có quyền kiểm tra CMS IoT (devices.check_iot)."
        const val MSG_DEFAULT_UNAUTHORIZED = "Phiên đăng nhập đã hết hạn."
    }
}
