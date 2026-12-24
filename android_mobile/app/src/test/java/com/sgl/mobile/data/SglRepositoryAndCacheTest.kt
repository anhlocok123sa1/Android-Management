package com.sgl.mobile.data

import android.content.SharedPreferences
import com.sgl.mobile.domain.AuthSession
import com.sgl.mobile.domain.CmsIotStatus
import com.sgl.mobile.domain.CmsIotTone
import com.sgl.mobile.domain.Device
import com.sgl.mobile.domain.HeartbeatEvaluator
import com.sgl.mobile.domain.RecentScanEntry
import com.sgl.mobile.domain.SglUser
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.security.GeneralSecurityException
import java.util.Base64
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

@OptIn(ExperimentalCoroutinesApi::class)
class SglRepositoryAndCacheTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    @Test
    fun login_rejectsUserWithoutDevicesViewPermission() = runTest {
        val prefs = InMemorySharedPreferences()
        val sessionStore = EncryptedSessionStore(prefs, ReversibleTestCipher())
        val cacheStore = DeviceCacheStore(File(tempFolder.root, "devices_cache.json"))
        val recentStore = RecentScanStore(File(tempFolder.root, "recent_scans.json"))
        val fakeApi = FakeSglRemoteApi().apply {
            nextLoginResult = ApiResult.Success(
                LoginResponse(
                    session = sampleSession(
                        token = "sgl_sess_no_view",
                        permissions = setOf("devices.check_iot")
                    )
                )
            )
        }
        val repo = SglRepository(fakeApi, sessionStore, cacheStore, recentStore) { FIXED_NOW_MS }

        val result = repo.login("viewer_limited", "secret", remember = true)

        assertTrue(result is ApiResult.Forbidden)
        assertEquals(listOf("sgl_sess_no_view"), fakeApi.logoutTokens)
        assertNull(sessionStore.load())
        assertNull(repo.currentSession.value)
    }

    @Test
    fun loadInitial_emitsCachedDevicesWithOfflineFlagWhenNetworkFails() = runTest {
        val prefs = InMemorySharedPreferences()
        val sessionStore = EncryptedSessionStore(prefs, ReversibleTestCipher()).apply {
            save(sampleSession(), remember = true)
        }
        val cacheFile = File(tempFolder.root, "devices_cache.json")
        val cachedDevices = listOf(
            sampleDevice(mac = "AABBCC112201", anydeskId = "111222331", iotId = "IOT-01"),
            sampleDevice(mac = "AABBCC112202", anydeskId = "111222332", iotId = "IOT-02")
        )
        val cacheStore = DeviceCacheStore(cacheFile).apply {
            save(
                CachedDeviceSnapshot(
                    devices = cachedDevices,
                    serverTime = "2026-12-10T02:00:00Z",
                    deltaCursor = "2026-12-10T02:00:00Z",
                    syncedAtLocalMs = 1_765_332_000_000L
                )
            )
        }
        val recentStore = RecentScanStore(File(tempFolder.root, "recent_scans.json"))
        val fakeApi = FakeSglRemoteApi().apply {
            nextGetDevicesResult = ApiResult.NetworkError("Mất kết nối mạng tới Supabase.")
        }

        val repo = SglRepository(fakeApi, sessionStore, cacheStore, recentStore) { FIXED_NOW_MS }
        val emittedSnapshots = mutableListOf<DeviceStateSnapshot>()
        val collectJob = launch(UnconfinedTestDispatcher(testScheduler)) {
            repo.devicesState.toList(emittedSnapshots)
        }

        val result = repo.loadInitialFromCacheAndRefresh()
        collectJob.cancel()

        assertTrue(result is ApiResult.NetworkError)
        assertTrue(emittedSnapshots.any { !it.isOfflineStale && it.devices.size == 2 })
        val finalState = repo.devicesState.value
        assertEquals(cachedDevices, finalState.devices)
        assertTrue(finalState.isOfflineStale)
        assertEquals(1_765_332_000_000L, finalState.syncedAtLocalMs)
        assertEquals("Mất kết nối mạng tới Supabase.", finalState.lastError)
        assertNotNull(repo.currentSession.value)
    }

    @Test
    fun syncDelta_mergesUpdatesAndDoesNotLogoutOnForbidden() = runTest {
        val prefs = InMemorySharedPreferences()
        val sessionStore = EncryptedSessionStore(prefs, ReversibleTestCipher()).apply {
            save(sampleSession(), remember = true)
        }
        val cacheStore = DeviceCacheStore(File(tempFolder.root, "devices_cache.json"))
        val recentStore = RecentScanStore(File(tempFolder.root, "recent_scans.json"))
        val dev1 = sampleDevice(mac = "AABBCC112233", rawStatus = "online", iotId = "IOT-1")
        val dev2 = sampleDevice(mac = "DDEEFF445566", rawStatus = "offline", iotId = "IOT-2")
        val fakeApi = FakeSglRemoteApi().apply {
            nextGetDevicesResult = ApiResult.Success(
                DevicesSnapshot(
                    serverTime = "2026-12-10T02:30:00Z",
                    devices = listOf(dev1, dev2)
                )
            )
        }
        val repo = SglRepository(fakeApi, sessionStore, cacheStore, recentStore) { FIXED_NOW_MS }
        val unauthorizedEvents = mutableListOf<String>()
        val collectJob = launch(UnconfinedTestDispatcher(testScheduler)) {
            repo.unauthorizedEvents.toList(unauthorizedEvents)
        }

        assertTrue(repo.refreshFull() is ApiResult.Success)

        val dev2Updated = dev2.copy(rawStatus = "busy", updatedAt = "2026-12-10T02:30:05Z")
        val dev3New = sampleDevice(mac = "112233445566", rawStatus = "online", iotId = "IOT-3")
        fakeApi.nextGetDeviceUpdatesResult = ApiResult.Success(
            DeltaUpdatesResponse(
                serverTime = "2026-12-10T02:30:10Z",
                nextCursor = "2026-12-10T02:30:10Z",
                devices = listOf(dev2Updated, dev3New)
            )
        )

        val deltaResult = repo.syncDelta()
        assertTrue(deltaResult is ApiResult.Success)
        assertEquals(listOf("sgl_sess_valid" to "2026-12-10T02:30:00Z"), fakeApi.getDeviceUpdatesCalls)
        assertEquals(listOf(dev1, dev2Updated, dev3New), repo.devicesState.value.devices)
        assertEquals("2026-12-10T02:30:10Z", cacheStore.load()?.deltaCursor)

        fakeApi.nextGetDeviceUpdatesResult = ApiResult.Forbidden("Không có quyền đồng bộ delta.")
        val forbiddenResult = repo.syncDelta()
        collectJob.cancel()

        assertEquals(ApiResult.Forbidden("Không có quyền đồng bộ delta."), forbiddenResult)
        assertNotNull(repo.currentSession.value)
        assertNotNull(sessionStore.load())
        assertEquals(3, cacheStore.load()?.devices?.size)
        assertTrue(unauthorizedEvents.isEmpty())
    }

    @Test
    fun anyApiUnauthorized_clearsSessionAndCacheAndEmitsUnauthorizedEvent() = runTest {
        // 1) getDevices -> Unauthorized
        run {
            val (repo, sessionStore, cacheStore, recentStore, fakeApi) = createAuthenticatedRepo()
            fakeApi.nextGetDevicesResult = ApiResult.Unauthorized("Phiên hết hạn (get_devices).")
            val events = mutableListOf<String>()
            val job = launch(UnconfinedTestDispatcher(testScheduler)) {
                repo.unauthorizedEvents.toList(events)
            }

            val result = repo.refreshFull()
            job.cancel()

            assertTrue(result is ApiResult.Unauthorized)
            assertNull(sessionStore.load())
            assertNull(cacheStore.load())
            assertTrue(recentStore.load().isEmpty())
            assertNull(repo.currentSession.value)
            assertTrue(repo.devicesState.value.devices.isEmpty())
            assertTrue(repo.recentScans.value.isEmpty())
            assertEquals(listOf("Phiên hết hạn (get_devices)."), events)
        }

        // 2) getDeviceUpdates -> Unauthorized
        run {
            val (repo, sessionStore, cacheStore, recentStore, fakeApi) = createAuthenticatedRepo()
            fakeApi.nextGetDeviceUpdatesResult = ApiResult.Unauthorized("Phiên hết hạn (delta).")
            val events = mutableListOf<String>()
            val job = launch(UnconfinedTestDispatcher(testScheduler)) {
                repo.unauthorizedEvents.toList(events)
            }

            val result = repo.syncDelta()
            job.cancel()

            assertTrue(result is ApiResult.Unauthorized)
            assertNull(sessionStore.load())
            assertNull(cacheStore.load())
            assertTrue(recentStore.load().isEmpty())
            assertNull(repo.currentSession.value)
            assertEquals(listOf("Phiên hết hạn (delta)."), events)
        }

        // 3) getIotStatus -> Unauthorized
        run {
            val (repo, sessionStore, cacheStore, recentStore, fakeApi) = createAuthenticatedRepo()
            fakeApi.nextGetIotStatusResult = ApiResult.Unauthorized("Phiên hết hạn (iot).")
            val events = mutableListOf<String>()
            val job = launch(UnconfinedTestDispatcher(testScheduler)) {
                repo.unauthorizedEvents.toList(events)
            }

            val result = repo.fetchCmsIotStatus("SGL-QN-042", force = true)
            job.cancel()

            assertTrue(result is ApiResult.Unauthorized)
            assertNull(sessionStore.load())
            assertNull(cacheStore.load())
            assertTrue(recentStore.load().isEmpty())
            assertNull(repo.currentSession.value)
            assertEquals(listOf("Phiên hết hạn (iot)."), events)
        }
    }

    @Test
    fun fetchCmsIotStatus_returnsForbiddenWithoutNetworkCallWhenMissingPermission() = runTest {
        val prefs = InMemorySharedPreferences()
        val sessionStore = EncryptedSessionStore(prefs, ReversibleTestCipher()).apply {
            save(
                sampleSession(permissions = setOf("devices.view")),
                remember = true
            )
        }
        val cacheStore = DeviceCacheStore(File(tempFolder.root, "devices_cache.json")).apply {
            save(
                CachedDeviceSnapshot(
                    devices = listOf(sampleDevice()),
                    serverTime = "2026-12-10T02:00:00Z",
                    deltaCursor = "2026-12-10T02:00:00Z",
                    syncedAtLocalMs = FIXED_NOW_MS
                )
            )
        }
        val recentStore = RecentScanStore(File(tempFolder.root, "recent_scans.json"))
        val fakeApi = FakeSglRemoteApi()
        val repo = SglRepository(fakeApi, sessionStore, cacheStore, recentStore) { FIXED_NOW_MS }
        val events = mutableListOf<String>()
        val job = launch(UnconfinedTestDispatcher(testScheduler)) {
            repo.unauthorizedEvents.toList(events)
        }

        val result = repo.fetchCmsIotStatus("SGL-QN-042", force = true)
        job.cancel()

        assertTrue(result is ApiResult.Forbidden)
        assertTrue(fakeApi.getIotStatusCalls.isEmpty())
        assertNotNull(repo.currentSession.value)
        assertNotNull(cacheStore.load())
        assertTrue(events.isEmpty())
    }

    @Test
    fun fetchCmsIotStatus_withPermissionCallsApiAndKeepsSessionOnGasForbidden() = runTest {
        val (repo, sessionStore, cacheStore, _, fakeApi) = createAuthenticatedRepo()
        fakeApi.nextGetIotStatusResult = ApiResult.Forbidden("GAS từ chối quyền devices.check_iot.")

        val result = repo.fetchCmsIotStatus("SGL-QN-042", force = false)

        assertEquals(ApiResult.Forbidden("GAS từ chối quyền devices.check_iot."), result)
        assertEquals(listOf(Triple("sgl_sess_valid", "SGL-QN-042", false)), fakeApi.getIotStatusCalls)
        assertNotNull(repo.currentSession.value)
        assertNotNull(sessionStore.load())
        assertNotNull(cacheStore.load())
    }

    @Test
    fun recentScanStore_capsAt8EntriesAndMovesNewestToFront() {
        val file = File(tempFolder.root, "recent_scans.json")
        val store = RecentScanStore(file, maxEntries = 8)

        repeat(10) { i ->
            store.record(
                sampleDevice(
                    mac = "AA:BB:CC:00:00:0$i",
                    anydeskId = "10000000$i",
                    iotId = "IOT-0$i"
                )
            )
        }

        val entriesAfter10 = store.load()
        assertEquals(8, entriesAfter10.size)
        assertEquals("AABBCC000009", entriesAfter10.first().mac)
        assertEquals("AABBCC000002", entriesAfter10.last().mac)

        // Re-record an older entry using lowercase/colon MAC: should deduplicate and move to front
        store.record(
            sampleDevice(
                mac = "aa-bb-cc-00-00-04",
                anydeskId = "100 000 004",
                iotId = "IOT-04"
            )
        )

        val reloaded = RecentScanStore(file, maxEntries = 8).load()
        assertEquals(8, reloaded.size)
        assertEquals("AABBCC000004", reloaded.first().mac)
        assertEquals("100000004", reloaded.first().anydeskDigits)
        assertEquals(1, reloaded.count { it.mac == "AABBCC000004" })

        store.clear()
        assertTrue(store.load().isEmpty())
    }

    @Test
    fun deviceCacheStore_roundTripsSnapshotSafely() {
        val file = File(tempFolder.root, "nested/device_cache.json")
        val store = DeviceCacheStore(file)
        val snapshot = CachedDeviceSnapshot(
            devices = listOf(
                Device(
                    mac = "AABBCC112233",
                    anydeskId = "1482930412",
                    project = "Quảng Nam",
                    software = "Radio 4.0",
                    macIcs = "112233445566",
                    iotId = "SGL-QN-042",
                    imeiSim = "8984010000123",
                    rawStatus = "online",
                    lastSeen = "2026-12-10T02:29:00Z",
                    appVersion = "2.1.0",
                    storageMb = "2048",
                    taskId = "T-99",
                    notes = "Hoạt động ổn định",
                    qaDate = "2026-12-09",
                    updatedAt = "2026-12-10T02:29:15Z"
                )
            ),
            serverTime = "2026-12-10T02:30:00Z",
            deltaCursor = "2026-12-10T02:30:00Z",
            syncedAtLocalMs = 1_765_333_800_000L
        )

        store.save(snapshot)
        val loaded = DeviceCacheStore(file).load()
        assertEquals(snapshot, loaded)

        // Corrupt JSON must safely return null instead of throwing
        file.writeText("{corrupt_json")
        assertNull(DeviceCacheStore(file).load())

        store.save(snapshot)
        store.clear()
        assertNull(DeviceCacheStore(file).load())
    }

    @Test
    fun encryptedSessionStore_handlesRememberFlagAndDecryptFailureSafely() {
        val prefs = InMemorySharedPreferences()
        val cipher = ReversibleTestCipher()
        val store = EncryptedSessionStore(prefs, cipher)
        val session = sampleSession()

        // remember = true persists encrypted JSON without storing password
        store.save(session, remember = true)
        val rawStored = prefs.allValues().values.joinToString("|")
        assertTrue(rawStored.isNotBlank())
        assertFalse(rawStored.contains("sgl_sess_valid"))
        assertFalse(rawStored.contains("password", ignoreCase = true))
        assertEquals(session, EncryptedSessionStore(prefs, cipher).load())

        // Decrypt failure (e.g., keystore invalidated/changed) clears prefs and returns null
        val brokenCipherStore = EncryptedSessionStore(prefs, FailingDecryptCipher())
        assertNull(brokenCipherStore.load())
        assertTrue(prefs.allValues().isEmpty())

        // remember = false keeps session only in memory and wipes persisted prefs
        store.save(session, remember = true)
        assertFalse(prefs.allValues().isEmpty())
        store.save(session, remember = false)
        assertTrue(prefs.allValues().isEmpty())
        assertEquals(session, store.load())
        assertNull(EncryptedSessionStore(prefs, cipher).load())

        store.clear()
        assertNull(store.load())
    }

    @Test
    fun themePreferenceStore_defaultsToDarkAndPersistsChanges() {
        val prefs = InMemorySharedPreferences()
        val store = ThemePreferenceStore(prefs)

        assertTrue(store.isDarkTheme())
        store.setDarkTheme(false)
        assertFalse(ThemePreferenceStore(prefs).isDarkTheme())
        store.setDarkTheme(true)
        assertTrue(ThemePreferenceStore(prefs).isDarkTheme())
    }

    @Test
    fun repositoryInit_clearsExpiredSessionAndCache() {
        val prefs = InMemorySharedPreferences()
        val sessionStore = EncryptedSessionStore(prefs, ReversibleTestCipher()).apply {
            save(
                sampleSession(expiresAt = "2026-12-10T01:59:59Z"),
                remember = true
            )
        }
        val cacheStore = DeviceCacheStore(File(tempFolder.root, "devices_cache.json")).apply {
            save(
                CachedDeviceSnapshot(
                    devices = listOf(sampleDevice()),
                    serverTime = "2026-12-10T01:00:00Z",
                    deltaCursor = "2026-12-10T01:00:00Z",
                    syncedAtLocalMs = FIXED_NOW_MS - 60_000L
                )
            )
        }
        val recentStore = RecentScanStore(File(tempFolder.root, "recent_scans.json")).apply {
            record(sampleDevice())
        }
        val nowMs = HeartbeatEvaluator.parseIsoEpochMs("2026-12-10T02:00:00Z")!!

        val repo = SglRepository(FakeSglRemoteApi(), sessionStore, cacheStore, recentStore) { nowMs }

        assertNull(repo.currentSession.value)
        assertNull(sessionStore.load())
        assertNull(cacheStore.load())
        assertTrue(recentStore.load().isEmpty())
        assertTrue(repo.recentScans.value.isEmpty())
    }

    @Test
    fun syncDelta_fallsBackToRefreshFullWhenNoCursorOrCache() = runTest {
        val prefs = InMemorySharedPreferences()
        val sessionStore = EncryptedSessionStore(prefs, ReversibleTestCipher()).apply {
            save(sampleSession(), remember = true)
        }
        val cacheStore = DeviceCacheStore(File(tempFolder.root, "devices_cache.json"))
        val recentStore = RecentScanStore(File(tempFolder.root, "recent_scans.json"))
        val dev = sampleDevice(mac = "AABBCC112233")
        val fakeApi = FakeSglRemoteApi().apply {
            nextGetDevicesResult = ApiResult.Success(
                DevicesSnapshot(
                    serverTime = "2026-12-10T02:30:00Z",
                    devices = listOf(dev)
                )
            )
        }

        val repo = SglRepository(fakeApi, sessionStore, cacheStore, recentStore) { FIXED_NOW_MS }
        val result = repo.syncDelta()

        assertTrue(result is ApiResult.Success)
        assertEquals(listOf("sgl_sess_valid"), fakeApi.getDevicesTokens)
        assertTrue(fakeApi.getDeviceUpdatesCalls.isEmpty())
        assertEquals(listOf(dev), repo.devicesState.value.devices)
    }

    @Test
    fun logout_clearsAllStoresAndStateWithoutUnauthorizedEvent() = runTest {
        val (repo, sessionStore, cacheStore, recentStore, fakeApi) = createAuthenticatedRepo()
        val events = mutableListOf<String>()
        val job = launch(UnconfinedTestDispatcher(testScheduler)) {
            repo.unauthorizedEvents.toList(events)
        }

        repo.logout()
        job.cancel()

        assertEquals(listOf("sgl_sess_valid"), fakeApi.logoutTokens)
        assertNull(sessionStore.load())
        assertNull(cacheStore.load())
        assertTrue(recentStore.load().isEmpty())
        assertNull(repo.currentSession.value)
        assertTrue(repo.devicesState.value.devices.isEmpty())
        assertTrue(repo.recentScans.value.isEmpty())
        assertTrue(events.isEmpty())
    }

    @Test
    fun logout_clearsLocalStateImmediatelyBeforeRemoteRevocationCompletesAndTimesOutQuickly() = runTest {
        // 1. Verify local stores & StateFlows clear BEFORE api.logout finishes.
        val testIoDispatcher = UnconfinedTestDispatcher(testScheduler)
        val (repo, sessionStore, cacheStore, recentStore, fakeApi) = createAuthenticatedRepo(testIoDispatcher)
        val logoutStarted = CompletableDeferred<Unit>()
        val logoutGate = CompletableDeferred<Unit>()
        fakeApi.logoutStarted = logoutStarted
        fakeApi.pendingLogoutDeferred = logoutGate

        val logoutJob = launch(UnconfinedTestDispatcher(testScheduler)) {
            repo.logout()
        }
        withTimeout(2_000L) { logoutStarted.await() }

        assertNull(repo.currentSession.value)
        assertNull(sessionStore.load())
        assertNull(cacheStore.load())
        assertTrue(recentStore.load().isEmpty())
        assertTrue(repo.recentScans.value.isEmpty())
        assertTrue(repo.devicesState.value.devices.isEmpty())

        logoutGate.complete(Unit)
        logoutJob.join()
        assertEquals(listOf("sgl_sess_valid"), fakeApi.logoutTokens)

        // 2. Verify real SglApiClient + stalling MockWebServer clears local state and returns in < 6s.
        val releaseServerLatch = CountDownLatch(1)
        val server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                releaseServerLatch.await(10, TimeUnit.SECONDS)
                return MockResponse()
                    .setResponseCode(200)
                    .setBody("""{"status":"ok"}""")
            }
        }
        server.start()
        try {
            val apiClient = SglApiClient(
                supabaseUrl = server.url("/rest/v1/rpc/sgl_webhook").toString(),
                supabaseApiKey = "test_key",
                gasUrl = server.url("/exec").toString(),
                httpClient = OkHttpClient()
            )
            val prefs2 = InMemorySharedPreferences()
            val sessionStore2 = EncryptedSessionStore(prefs2, ReversibleTestCipher()).apply {
                save(sampleSession(), remember = true)
            }
            val cacheStore2 = DeviceCacheStore(File(tempFolder.root, "stall_cache.json")).apply {
                save(CachedDeviceSnapshot(listOf(sampleDevice()), "2026-12-10T02:00:00Z", "2026-12-10T02:00:00Z", FIXED_NOW_MS))
            }
            val recentStore2 = RecentScanStore(File(tempFolder.root, "stall_recent.json")).apply {
                record(sampleDevice())
            }
            val repo2 = SglRepository(apiClient, sessionStore2, cacheStore2, recentStore2) { FIXED_NOW_MS }

            val elapsedMs = withContext(Dispatchers.IO) {
                val startNanos = System.nanoTime()
                repo2.logout()
                TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startNanos)
            }

            assertTrue("Expected logout() with stalled server to complete in < 6000ms, was ${elapsedMs}ms", elapsedMs < 6_000L)
            assertNull(repo2.currentSession.value)
            assertNull(sessionStore2.load())
            assertNull(cacheStore2.load())
            assertTrue(recentStore2.load().isEmpty())
        } finally {
            releaseServerLatch.countDown()
            server.shutdown()
        }
    }

    @Test
    fun recordRecentView_updatesStateFlowAndPersistsAcrossRepositoryInstances() = runTest {
        val testIoDispatcher = UnconfinedTestDispatcher(testScheduler)
        val (repo, sessionStore, cacheStore, recentStore, fakeApi) = createAuthenticatedRepo(testIoDispatcher)
        val secondDevice = sampleDevice(mac = "11:22:33:44:55:66", anydeskId = "987654321", iotId = "SGL-DN-009")

        repo.recordRecentView(secondDevice)

        assertEquals(2, repo.recentScans.value.size)
        assertEquals("112233445566", repo.recentScans.value.first().mac)
        assertEquals("SGL-DN-009", repo.recentScans.value.first().displayLabel)

        val reloadedRepo = SglRepository(fakeApi, sessionStore, cacheStore, recentStore, testIoDispatcher) { FIXED_NOW_MS }
        assertEquals(repo.recentScans.value, reloadedRepo.recentScans.value)
    }

    @Test
    fun repository_offloadsDiskOperationsToInjectedIoDispatcherAndGuardsFetchCmsWhenLoggedOut() = runTest {
        val ioExecutor = Executors.newSingleThreadExecutor { runnable ->
            Thread(runnable, "sgl-test-io-thread")
        }
        val trackedIoDispatcher = ioExecutor.asCoroutineDispatcher()
        var dispatchCount = 0
        val countingIoDispatcher = object : CoroutineDispatcher() {
            override fun dispatch(context: kotlin.coroutines.CoroutineContext, block: Runnable) {
                dispatchCount += 1
                trackedIoDispatcher.dispatch(context, block)
            }
        }
        try {
            val prefs = InMemorySharedPreferences()
            val sessionStore = EncryptedSessionStore(prefs, ReversibleTestCipher())
            val cacheStore = DeviceCacheStore(File(tempFolder.root, "io_cache.json"))
            val recentStore = RecentScanStore(File(tempFolder.root, "io_recent.json"))
            val fakeApi = FakeSglRemoteApi().apply {
                nextLoginResult = ApiResult.Success(LoginResponse(sampleSession()))
                nextGetDevicesResult = ApiResult.Success(
                    DevicesSnapshot("2026-12-10T02:30:00Z", listOf(sampleDevice()))
                )
            }
            val repo = SglRepository(
                api = fakeApi,
                sessionStore = sessionStore,
                cacheStore = cacheStore,
                recentScanStore = recentStore,
                ioDispatcher = countingIoDispatcher,
                clockMs = { FIXED_NOW_MS }
            )

            assertTrue(repo.login("kythuat", "pass", remember = true) is ApiResult.Success)
            val countAfterLogin = dispatchCount
            assertTrue("Expected login disk I/O to dispatch onto ioDispatcher", countAfterLogin > 0)

            assertTrue(repo.loadInitialFromCacheAndRefresh() is ApiResult.Success)
            assertTrue("Expected loadInitial disk I/O to dispatch onto ioDispatcher", dispatchCount > countAfterLogin)
            val countAfterLoad = dispatchCount

            assertTrue(repo.syncDelta() is ApiResult.Success)
            assertTrue("Expected syncDelta disk I/O to dispatch onto ioDispatcher", dispatchCount > countAfterLoad)
            val countAfterDelta = dispatchCount

            val unauthorizedEvents = mutableListOf<String>()
            val collectJob = launch(UnconfinedTestDispatcher(testScheduler)) {
                repo.unauthorizedEvents.toList(unauthorizedEvents)
            }
            repo.logout()
            assertTrue("Expected logout disk cleanup to dispatch onto ioDispatcher", dispatchCount > countAfterDelta)
            assertTrue(unauthorizedEvents.isEmpty())

            // Calling fetchCmsIotStatus without a valid session must emit Unauthorized inside syncMutex.
            val cmsResult = repo.fetchCmsIotStatus("SGL-QN-042", force = false)
            collectJob.cancel()
            assertTrue(cmsResult is ApiResult.Unauthorized)
            assertEquals(1, unauthorizedEvents.size)
        } finally {
            ioExecutor.shutdownNow()
        }
    }

    @Test
    fun repository_integratesWithRealSglApiClientAndMockWebServer() = runTest {
        val server = MockWebServer()
        server.start()
        try {
            val apiClient = SglApiClient(
                supabaseUrl = server.url("/rest/v1/rpc/sgl_webhook").toString(),
                supabaseApiKey = "test_key",
                gasUrl = server.url("/exec").toString(),
                httpClient = OkHttpClient()
            )
            val prefs = InMemorySharedPreferences()
            val sessionStore = EncryptedSessionStore(prefs, ReversibleTestCipher())
            val cacheStore = DeviceCacheStore(File(tempFolder.root, "real_cache.json"))
            val recentStore = RecentScanStore(File(tempFolder.root, "real_recent.json"))
            val repo = SglRepository(apiClient, sessionStore, cacheStore, recentStore) { FIXED_NOW_MS }

            server.enqueue(
                MockResponse().setResponseCode(200).setBody(
                    """
                    {
                      "status": "ok",
                      "session_token": "sgl_sess_real",
                      "expires_at": "2026-12-17T03:00:00Z",
                      "user": {
                        "id": 1,
                        "username": "admin",
                        "full_name": "Admin",
                        "role": "super_admin",
                        "permissions": ["devices.view", "devices.check_iot"],
                        "allowed_projects": []
                      }
                    }
                    """.trimIndent()
                )
            )
            server.enqueue(
                MockResponse().setResponseCode(200).setBody(
                    """
                    {
                      "status": "ok",
                      "server_time": "2026-12-10T02:30:00Z",
                      "devices": [
                        {
                          "mac": "aa:bb:cc:11:22:33",
                          "anydesk_id": "1482930412",
                          "project": "Quảng Nam",
                          "software": "Radio 4.0",
                          "mac_ics": "",
                          "iot_id": "SGL-QN-042",
                          "imei_sim": "",
                          "status": "online",
                          "last_seen": "2026-12-10T02:29:00Z",
                          "app_version": "2.1.0",
                          "storage_mb": "2048",
                          "task_id": "",
                          "notes": "",
                          "qa_date": ""
                        }
                      ]
                    }
                    """.trimIndent()
                )
            )

            val loginResult = repo.login("admin", "pass", remember = true)
            assertTrue(loginResult is ApiResult.Success)
            val refreshResult = repo.loadInitialFromCacheAndRefresh()
            assertTrue(refreshResult is ApiResult.Success)
            assertEquals(1, repo.devicesState.value.devices.size)
            assertEquals("AABBCC112233", repo.devicesState.value.devices.first().mac)
            assertFalse(repo.devicesState.value.isOfflineStale)
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun assignDeviceProjectAndNotes_enforcesRbacAndUpdatesCache() = runTest {
        // Without devices.edit -> Forbidden without network call
        val prefsNoEdit = InMemorySharedPreferences()
        val sessionStoreNoEdit = EncryptedSessionStore(prefsNoEdit, ReversibleTestCipher()).apply {
            save(sampleSession(permissions = setOf("devices.view")), remember = true)
        }
        val cacheStoreNoEdit = DeviceCacheStore(File(tempFolder.root, "no_edit_cache.json"))
        val recentStoreNoEdit = RecentScanStore(File(tempFolder.root, "no_edit_recent.json"))
        val fakeApiNoEdit = FakeSglRemoteApi()
        val repoNoEdit = SglRepository(fakeApiNoEdit, sessionStoreNoEdit, cacheStoreNoEdit, recentStoreNoEdit) { FIXED_NOW_MS }
        val denied = repoNoEdit.assignDeviceProjectAndNotes("AABBCC112233", "Box lỗi", notes = "Hỏng LAN")
        assertTrue(denied is ApiResult.Forbidden)
        assertTrue(fakeApiNoEdit.assignProjectCalls.isEmpty())

        // Allowed project + devices.edit -> updates in-memory state and persisted cache
        val prefs = InMemorySharedPreferences()
        val sessionStore = EncryptedSessionStore(prefs, ReversibleTestCipher()).apply {
            save(sampleSession(permissions = setOf("devices.view", "devices.edit")), remember = true)
        }
        val cacheStore = DeviceCacheStore(File(tempFolder.root, "edit_cache.json"))
        val recentStore = RecentScanStore(File(tempFolder.root, "edit_recent.json"))
        val fakeApi = FakeSglRemoteApi().apply {
            nextGetDevicesResult = ApiResult.Success(
                DevicesSnapshot("2026-12-10T02:30:00Z", listOf(sampleDevice(mac = "AABBCC112233")))
            )
            nextAssignProjectResult = ApiResult.Success(
                AssignProjectResponse(1, "Quảng Nam", "", "Mất nguồn", false)
            )
        }
        val repo = SglRepository(fakeApi, sessionStore, cacheStore, recentStore) { FIXED_NOW_MS }
        assertTrue(repo.refreshFull() is ApiResult.Success)

        // Disallowed project outside allowedProjects -> Forbidden without network call
        val wrongProj = repo.assignDeviceProjectAndNotes("AABBCC112233", "Hà Nội", notes = "Test")
        assertTrue(wrongProj is ApiResult.Forbidden)
        assertTrue(fakeApi.assignProjectCalls.isEmpty())

        val ok = repo.assignDeviceProjectAndNotes("aa:bb:cc:11:22:33", "Quảng Nam", notes = "Mất nguồn")
        assertTrue(ok is ApiResult.Success)
        assertEquals("Mất nguồn", repo.devicesState.value.devices.first().notes)
        assertEquals("Mất nguồn", cacheStore.load()?.devices?.first()?.notes)
    }

    private data class RepoFixture(
        val repo: SglRepository,
        val sessionStore: EncryptedSessionStore,
        val cacheStore: DeviceCacheStore,
        val recentStore: RecentScanStore,
        val fakeApi: FakeSglRemoteApi
    )

    private fun createAuthenticatedRepo(
        ioDispatcher: CoroutineDispatcher = Dispatchers.IO
    ): RepoFixture {
        val prefs = InMemorySharedPreferences()
        val sessionStore = EncryptedSessionStore(prefs, ReversibleTestCipher()).apply {
            save(sampleSession(), remember = true)
        }
        val cacheStore = DeviceCacheStore(File(tempFolder.root, "devices_cache.json")).apply {
            save(
                CachedDeviceSnapshot(
                    devices = listOf(sampleDevice()),
                    serverTime = "2026-12-10T02:00:00Z",
                    deltaCursor = "2026-12-10T02:00:00Z",
                    syncedAtLocalMs = FIXED_NOW_MS - 10_000L
                )
            )
        }
        val recentStore = RecentScanStore(File(tempFolder.root, "recent_scans.json")).apply {
            record(sampleDevice())
        }
        val fakeApi = FakeSglRemoteApi()
        val repo = SglRepository(fakeApi, sessionStore, cacheStore, recentStore, ioDispatcher) { FIXED_NOW_MS }
        return RepoFixture(repo, sessionStore, cacheStore, recentStore, fakeApi)
    }

    private fun sampleSession(
        token: String = "sgl_sess_valid",
        expiresAt: String = "2026-12-17T03:00:00.000Z",
        permissions: Set<String> = setOf("devices.view", "devices.check_iot")
    ): AuthSession = AuthSession(
        token = token,
        expiresAt = expiresAt,
        user = SglUser(
            id = 7L,
            username = "kythuat",
            fullName = "Nguyễn Văn A",
            role = "technician",
            permissions = permissions,
            allowedProjects = listOf("Quảng Nam", "Đà Nẵng")
        )
    )

    private fun sampleDevice(
        mac: String = "AABBCC112233",
        anydeskId: String = "1482930412",
        iotId: String = "SGL-QN-042",
        rawStatus: String = "online"
    ): Device = Device(
        mac = mac,
        anydeskId = anydeskId,
        project = "Quảng Nam",
        software = "Radio 4.0",
        macIcs = "112233445566",
        iotId = iotId,
        imeiSim = "8984010000123",
        rawStatus = rawStatus,
        lastSeen = "2026-12-10T02:29:00Z",
        appVersion = "2.1.0",
        storageMb = "2048",
        taskId = "",
        notes = "",
        qaDate = "2026-12-09",
        updatedAt = "2026-12-10T02:29:00Z"
    )

    private class FakeSglRemoteApi : SglRemoteApi {
        val logoutTokens = mutableListOf<String>()
        val getDevicesTokens = mutableListOf<String>()
        val getDeviceUpdatesCalls = mutableListOf<Pair<String, String>>()
        val getIotStatusCalls = mutableListOf<Triple<String, String, Boolean>>()

        var nextLoginResult: ApiResult<LoginResponse> =
            ApiResult.ApiError("UNCONFIGURED", "No login response configured")
        var nextGetDevicesResult: ApiResult<DevicesSnapshot> =
            ApiResult.Success(DevicesSnapshot("2026-12-10T02:30:00Z", emptyList()))
        var nextGetDeviceUpdatesResult: ApiResult<DeltaUpdatesResponse> =
            ApiResult.Success(DeltaUpdatesResponse("2026-12-10T02:30:05Z", "2026-12-10T02:30:05Z", emptyList()))
        var nextGetIotStatusResult: ApiResult<CmsIotStatus> =
            ApiResult.Success(CmsIotStatus(CmsIotTone.ONLINE, "CMS IoT: Online", "OK"))
        var logoutStarted: CompletableDeferred<Unit>? = null
        var pendingLogoutDeferred: CompletableDeferred<Unit>? = null

        override suspend fun login(username: String, password: String, remember: Boolean): ApiResult<LoginResponse> =
            nextLoginResult

        override suspend fun logout(authToken: String) {
            logoutTokens.add(authToken)
            logoutStarted?.complete(Unit)
            pendingLogoutDeferred?.await()
        }

        override suspend fun getDevices(authToken: String): ApiResult<DevicesSnapshot> {
            getDevicesTokens.add(authToken)
            return nextGetDevicesResult
        }

        override suspend fun getDeviceUpdates(authToken: String, since: String): ApiResult<DeltaUpdatesResponse> {
            getDeviceUpdatesCalls.add(authToken to since)
            return nextGetDeviceUpdatesResult
        }

        override suspend fun getIotStatus(authToken: String, iotId: String, force: Boolean): ApiResult<CmsIotStatus> {
            getIotStatusCalls.add(Triple(authToken, iotId, force))
            return nextGetIotStatusResult
        }

        val assignProjectCalls = mutableListOf<Triple<String, List<String>, String>>()
        var nextAssignProjectResult: ApiResult<AssignProjectResponse> =
            ApiResult.Success(AssignProjectResponse(1, "Box lỗi", "", "Hỏng LAN", false))

        override suspend fun assignProject(
            authToken: String,
            targetMacs: List<String>,
            project: String,
            software: String,
            notes: String,
            clearNotes: Boolean
        ): ApiResult<AssignProjectResponse> {
            assignProjectCalls.add(Triple(authToken, targetMacs, "$project|$notes|$clearNotes"))
            return nextAssignProjectResult
        }
    }

    private class ReversibleTestCipher : StringCipher {
        override fun encrypt(plain: String): String =
            "ENC:" + Base64.getEncoder().encodeToString(plain.toByteArray(Charsets.UTF_8))

        override fun decrypt(cipher: String): String {
            require(cipher.startsWith("ENC:")) { "Invalid cipher prefix" }
            val bytes = Base64.getDecoder().decode(cipher.removePrefix("ENC:"))
            return String(bytes, Charsets.UTF_8)
        }
    }

    private class FailingDecryptCipher : StringCipher {
        override fun encrypt(plain: String): String = plain
        override fun decrypt(cipher: String): String {
            throw GeneralSecurityException("Keystore key rotated")
        }
    }

    private class InMemorySharedPreferences : SharedPreferences {
        private val data = linkedMapOf<String, Any?>()

        fun allValues(): Map<String, Any?> = data.toMap()

        override fun getAll(): MutableMap<String, *> = data.toMutableMap()

        override fun getString(key: String?, defValue: String?): String? =
            (data[key] as? String) ?: defValue

        @Suppress("UNCHECKED_CAST")
        override fun getStringSet(key: String?, defValues: MutableSet<String>?): MutableSet<String>? =
            (data[key] as? Set<String>)?.toMutableSet() ?: defValues

        override fun getInt(key: String?, defValue: Int): Int = (data[key] as? Int) ?: defValue

        override fun getLong(key: String?, defValue: Long): Long = (data[key] as? Long) ?: defValue

        override fun getFloat(key: String?, defValue: Float): Float = (data[key] as? Float) ?: defValue

        override fun getBoolean(key: String?, defValue: Boolean): Boolean =
            (data[key] as? Boolean) ?: defValue

        override fun contains(key: String?): Boolean = data.containsKey(key)

        override fun edit(): SharedPreferences.Editor = EditorImpl()

        override fun registerOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener?) = Unit

        override fun unregisterOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener?) = Unit

        private inner class EditorImpl : SharedPreferences.Editor {
            private val pending = linkedMapOf<String, Any?>()
            private var clearAll = false

            override fun putString(key: String?, value: String?): SharedPreferences.Editor = apply {
                if (key != null) pending[key] = value
            }

            override fun putStringSet(key: String?, values: MutableSet<String>?): SharedPreferences.Editor = apply {
                if (key != null) pending[key] = values?.toSet()
            }

            override fun putInt(key: String?, value: Int): SharedPreferences.Editor = apply {
                if (key != null) pending[key] = value
            }

            override fun putLong(key: String?, value: Long): SharedPreferences.Editor = apply {
                if (key != null) pending[key] = value
            }

            override fun putFloat(key: String?, value: Float): SharedPreferences.Editor = apply {
                if (key != null) pending[key] = value
            }

            override fun putBoolean(key: String?, value: Boolean): SharedPreferences.Editor = apply {
                if (key != null) pending[key] = value
            }

            override fun remove(key: String?): SharedPreferences.Editor = apply {
                if (key != null) pending[key] = REMOVE_SENTINEL
            }

            override fun clear(): SharedPreferences.Editor = apply {
                clearAll = true
            }

            override fun commit(): Boolean {
                apply()
                return true
            }

            override fun apply() {
                if (clearAll) {
                    data.clear()
                }
                for ((k, v) in pending) {
                    if (v === REMOVE_SENTINEL || v == null) {
                        data.remove(k)
                    } else {
                        data[k] = v
                    }
                }
            }
        }

        private companion object {
            val REMOVE_SENTINEL = Any()
        }
    }

    private companion object {
        const val FIXED_NOW_MS = 1_765_333_800_000L // 2025-12-10T02:30:00Z approx
    }
}
