package com.sgl.mobile.ui

import android.content.SharedPreferences
import com.sgl.mobile.data.ApiResult
import com.sgl.mobile.data.AssignProjectResponse
import com.sgl.mobile.data.CachedDeviceSnapshot
import com.sgl.mobile.data.DeltaUpdatesResponse
import com.sgl.mobile.data.DeviceCacheStore
import com.sgl.mobile.data.DevicesSnapshot
import com.sgl.mobile.data.EncryptedSessionStore
import com.sgl.mobile.data.LoginResponse
import com.sgl.mobile.data.RecentScanStore
import com.sgl.mobile.data.SglRemoteApi
import com.sgl.mobile.data.SglRepository
import com.sgl.mobile.data.StringCipher
import com.sgl.mobile.domain.AuthSession
import com.sgl.mobile.domain.CmsIotStatus
import com.sgl.mobile.domain.CmsIotTone
import com.sgl.mobile.domain.Device
import com.sgl.mobile.domain.RecentScanEntry
import com.sgl.mobile.domain.SglUser
import androidx.camera.core.ImageProxy
import com.sgl.mobile.ui.navigation.NavEvent
import com.sgl.mobile.ui.scanner.BarcodeCandidate
import com.sgl.mobile.ui.scanner.BarcodeFrameAnalyzer
import com.sgl.mobile.ui.scanner.RoiRect
import com.sgl.mobile.ui.scanner.ScannerViewModel
import com.sgl.mobile.ui.scanner.selectBestBarcodeFromCandidates
import java.lang.reflect.Proxy
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.util.Base64

@OptIn(ExperimentalCoroutinesApi::class)
class ScannerViewModelTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    private val testDispatcher = StandardTestDispatcher()

    @Before
    fun setUp() {
        Dispatchers.setMain(testDispatcher)
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    @Test
    fun onBarcodeDetected_matchesCacheOpensDetailAndDebouncesWithin1500ms() = runTest(testDispatcher) {
        var nowMs = 10_000L
        val target = sampleDevice(mac = "AABBCC112233", anydeskId = "123 456 789", iotId = "IOT-01")
        val fakeApi = FakeSglRemoteApi().apply {
            nextGetDevicesResult = ApiResult.Success(DevicesSnapshot("2026-12-10T02:30:00Z", listOf(target)))
        }
        val repo = createRepository(fakeApi) { nowMs }
        repo.refreshFull()
        fakeApi.getDevicesCalls = 0

        val vm = ScannerViewModel(repo) { nowMs }
        val navEvents = mutableListOf<NavEvent>()
        val haptics = mutableListOf<Unit>()
        val navJob = backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            vm.events.toList(navEvents)
        }
        val hapticJob = backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            vm.hapticEvents.toList(haptics)
        }

        vm.onBarcodeDetected("123456789")
        nowMs = 10_500L
        vm.onBarcodeDetected("123456789")
        nowMs = 11_499L
        vm.onBarcodeDetected("  123456789 ")
        advanceUntilIdle()

        assertEquals(0, fakeApi.getDevicesCalls)
        assertEquals(listOf(NavEvent.OpenBoxDetail("AABBCC112233")), navEvents)
        assertEquals(1, haptics.size)
        assertEquals("AABBCC112233", vm.uiState.value.recentScans.firstOrNull()?.mac)

        navJob.cancel()
        hapticJob.cancel()
    }

    @Test
    fun onBarcodeDetected_allowsSameCodeAgainAfter1500ms() = runTest(testDispatcher) {
        var nowMs = 20_000L
        val target = sampleDevice(mac = "AABBCC112233", anydeskId = "123456789")
        val fakeApi = FakeSglRemoteApi().apply {
            nextGetDevicesResult = ApiResult.Success(DevicesSnapshot("2026-12-10T02:30:00Z", listOf(target)))
        }
        val repo = createRepository(fakeApi) { nowMs }
        repo.refreshFull()

        val vm = ScannerViewModel(repo) { nowMs }
        val navEvents = mutableListOf<NavEvent>()
        val haptics = mutableListOf<Unit>()
        val navJob = backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            vm.events.toList(navEvents)
        }
        val hapticJob = backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            vm.hapticEvents.toList(haptics)
        }

        vm.onBarcodeDetected("123456789")
        nowMs = 21_499L
        vm.onBarcodeDetected("123456789")
        assertEquals(1, navEvents.size)

        nowMs = 21_500L
        vm.onBarcodeDetected("123456789")
        advanceUntilIdle()

        assertEquals(
            listOf(
                NavEvent.OpenBoxDetail("AABBCC112233"),
                NavEvent.OpenBoxDetail("AABBCC112233")
            ),
            navEvents
        )
        assertEquals(2, haptics.size)

        navJob.cancel()
        hapticJob.cancel()
    }

    @Test
    fun onBarcodeDetected_cacheMissRefreshesOnceAndOpensIfFound() = runTest(testDispatcher) {
        var nowMs = 30_000L
        val newDevice = sampleDevice(mac = "DDEEFF445566", anydeskId = "987654321", iotId = "IOT-NEW-88")
        val refreshGate = CompletableDeferred<ApiResult<DevicesSnapshot>>()
        val fakeApi = FakeSglRemoteApi().apply {
            nextGetDevicesResult = ApiResult.Success(DevicesSnapshot("2026-12-10T02:30:00Z", emptyList()))
        }
        val repo = createRepository(fakeApi) { nowMs }
        repo.refreshFull()
        fakeApi.getDevicesCalls = 0
        fakeApi.pendingGetDevicesDeferred = refreshGate

        val vm = ScannerViewModel(repo) { nowMs }
        val navEvents = mutableListOf<NavEvent>()
        val haptics = mutableListOf<Unit>()
        val navJob = backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            vm.events.toList(navEvents)
        }
        val hapticJob = backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            vm.hapticEvents.toList(haptics)
        }

        vm.onBarcodeDetected("IOT-NEW-88")
        runCurrent()

        assertTrue(vm.uiState.value.isResolvingCode)

        // Duplicate frames arriving while refresh is in-flight must be ignored.
        vm.onBarcodeDetected("IOT-NEW-88")
        vm.onBarcodeDetected("987654321")
        runCurrent()
        assertEquals(1, fakeApi.getDevicesCalls)

        nowMs = 30_400L
        refreshGate.complete(ApiResult.Success(DevicesSnapshot("2026-12-10T02:31:00Z", listOf(newDevice))))
        advanceUntilIdle()

        assertEquals(1, fakeApi.getDevicesCalls)
        assertFalse(vm.uiState.value.isResolvingCode)
        assertNull(vm.uiState.value.notFoundCode)
        assertEquals(listOf(NavEvent.OpenBoxDetail("DDEEFF445566")), navEvents)
        assertEquals(1, haptics.size)
        assertEquals("DDEEFF445566", vm.uiState.value.recentScans.firstOrNull()?.mac)

        navJob.cancel()
        hapticJob.cancel()
    }

    @Test
    fun onBarcodeDetected_cacheMissStillMissingSetsNotFoundWithoutExtraRefresh() = runTest(testDispatcher) {
        var nowMs = 40_000L
        val existing = sampleDevice(mac = "AABBCC000001", anydeskId = "111222333")
        val fakeApi = FakeSglRemoteApi().apply {
            nextGetDevicesResult = ApiResult.Success(DevicesSnapshot("2026-12-10T02:30:00Z", listOf(existing)))
        }
        val repo = createRepository(fakeApi) { nowMs }
        repo.refreshFull()
        fakeApi.getDevicesCalls = 0

        val vm = ScannerViewModel(repo) { nowMs }
        val navEvents = mutableListOf<NavEvent>()
        val haptics = mutableListOf<Unit>()
        val navJob = backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            vm.events.toList(navEvents)
        }
        val hapticJob = backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            vm.hapticEvents.toList(haptics)
        }

        vm.onBarcodeDetected("  UNKNOWN-999  ")
        advanceUntilIdle()

        assertEquals(1, fakeApi.getDevicesCalls)
        assertFalse(vm.uiState.value.isResolvingCode)
        assertEquals("UNKNOWN-999", vm.uiState.value.notFoundCode)
        assertNull(vm.uiState.value.errorMessage)
        assertTrue(navEvents.isEmpty())
        assertTrue(haptics.isEmpty())

        // Subsequent camera frames while bottom sheet is visible must not trigger extra refreshes.
        nowMs = 45_000L
        vm.onBarcodeDetected("UNKNOWN-999")
        vm.onBarcodeDetected("OTHER-CODE")
        advanceUntilIdle()

        assertEquals(1, fakeApi.getDevicesCalls)
        assertEquals("UNKNOWN-999", vm.uiState.value.notFoundCode)

        vm.dismissNotFound()
        assertNull(vm.uiState.value.notFoundCode)

        navJob.cancel()
        hapticJob.cancel()
    }

    @Test
    fun onManualSearch_withNotFoundCodeClearsSheetAndEmitsLookupWithQuery() = runTest(testDispatcher) {
        val nowMs = 50_000L
        val fakeApi = FakeSglRemoteApi().apply {
            nextGetDevicesResult = ApiResult.Success(DevicesSnapshot("2026-12-10T02:30:00Z", emptyList()))
        }
        val repo = createRepository(fakeApi) { nowMs }
        val vm = ScannerViewModel(repo) { nowMs }
        val navEvents = mutableListOf<NavEvent>()
        val navJob = backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            vm.events.toList(navEvents)
        }

        vm.onBarcodeDetected("999888777")
        advanceUntilIdle()
        assertEquals("999888777", vm.uiState.value.notFoundCode)

        vm.onManualSearch("999888777")
        advanceUntilIdle()

        assertNull(vm.uiState.value.notFoundCode)
        assertNull(vm.uiState.value.errorMessage)
        assertEquals(
            listOf(NavEvent.OpenLookup(initialQuery = "999888777", focusSearch = true)),
            navEvents
        )

        navJob.cancel()
    }

    @Test
    fun onBarcodeDetected_ignoresBlankAndPostMatchLockBlocksAdjacentFrame() = runTest(testDispatcher) {
        var nowMs = 60_000L
        val deviceA = sampleDevice(mac = "AABBCC00000A", anydeskId = "111222333")
        val deviceB = sampleDevice(mac = "AABBCC00000B", anydeskId = "444555666")
        val fakeApi = FakeSglRemoteApi().apply {
            nextGetDevicesResult = ApiResult.Success(
                DevicesSnapshot("2026-12-10T02:30:00Z", listOf(deviceA, deviceB))
            )
        }
        val repo = createRepository(fakeApi) { nowMs }
        repo.refreshFull()

        val vm = ScannerViewModel(repo) { nowMs }
        val navEvents = mutableListOf<NavEvent>()
        val navJob = backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            vm.events.toList(navEvents)
        }

        vm.onBarcodeDetected("   ")
        assertTrue(navEvents.isEmpty())

        vm.onBarcodeDetected("111222333")
        // Adjacent barcode arrives 100ms later before Screen leaves composition -> must not double push BoxDetail.
        nowMs = 60_100L
        vm.onBarcodeDetected("444555666")
        advanceUntilIdle()

        assertEquals(listOf(NavEvent.OpenBoxDetail("AABBCC00000A")), navEvents)

        // After short post-match lock expires, scanning a different box succeeds.
        nowMs = 61_000L
        vm.onBarcodeDetected("444555666")
        advanceUntilIdle()
        assertEquals(
            listOf(
                NavEvent.OpenBoxDetail("AABBCC00000A"),
                NavEvent.OpenBoxDetail("AABBCC00000B")
            ),
            navEvents
        )

        navJob.cancel()
    }

    @Test
    fun controls_toggleFlashRecentClickAndCloseEmitExpectedUpdates() = runTest(testDispatcher) {
        val device = sampleDevice(mac = "AABBCC112233", anydeskId = "123456789", iotId = "IOT-77")
        val fakeApi = FakeSglRemoteApi().apply {
            nextGetDevicesResult = ApiResult.Success(DevicesSnapshot("2026-12-10T02:30:00Z", listOf(device)))
        }
        val repo = createRepository(fakeApi) { 70_000L }
        repo.refreshFull()

        val vm = ScannerViewModel(repo) { 70_000L }
        val navEvents = mutableListOf<NavEvent>()
        val navJob = backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            vm.events.toList(navEvents)
        }

        assertFalse(vm.uiState.value.isFlashEnabled)
        vm.toggleFlash()
        assertTrue(vm.uiState.value.isFlashEnabled)
        vm.toggleFlash()
        assertFalse(vm.uiState.value.isFlashEnabled)

        vm.onRecentScanClick(RecentScanEntry(mac = "AABBCC112233", displayLabel = "IOT-77", anydeskDigits = "123456789"))
        vm.onCloseClick()
        advanceUntilIdle()

        assertEquals(
            listOf(
                NavEvent.OpenBoxDetail("AABBCC112233"),
                NavEvent.NavigateBack
            ),
            navEvents
        )

        navJob.cancel()
    }

    @Test
    fun onBarcodeDetected_cacheMissNetworkErrorSetsErrorMessageAndNotFoundCode() = runTest(testDispatcher) {
        val fakeApi = FakeSglRemoteApi().apply {
            nextGetDevicesResult = ApiResult.NetworkError("Mất kết nối Internet")
        }
        val repo = createRepository(fakeApi) { 80_000L }
        val vm = ScannerViewModel(repo) { 80_000L }

        vm.onBarcodeDetected("123456789")
        advanceUntilIdle()

        assertEquals(1, fakeApi.getDevicesCalls)
        assertFalse(vm.uiState.value.isResolvingCode)
        assertEquals("123456789", vm.uiState.value.notFoundCode)
        assertEquals("Mất kết nối Internet", vm.uiState.value.errorMessage)
    }

    @Test
    fun barcodeFrameAnalyzer_prioritizesCenter25To1RoiOverOffCenterCodes() {
        val frameWidth = 720
        val frameHeight = 1280

        // Off-center barcode far above the 2.5:1 reticle is ignored when alone.
        val outOfRoiOnly = selectBestBarcodeFromCandidates(
            candidates = listOf(
                BarcodeCandidate("OUT_OF_ROI", RoiRect(200, 100, 520, 180))
            ),
            uprightWidth = frameWidth,
            uprightHeight = frameHeight
        )
        assertNull(outOfRoiOnly)

        // When multiple codes intersect the central reticle, the one closest to center wins.
        val bestInPrimary = selectBestBarcodeFromCandidates(
            candidates = listOf(
                BarcodeCandidate("OUT_OF_ROI", RoiRect(200, 100, 520, 180)),
                BarcodeCandidate("EDGE_OF_ROI", RoiRect(80, 530, 320, 590)),
                BarcodeCandidate("CENTER_TARGET", RoiRect(240, 610, 480, 670))
            ),
            uprightWidth = frameWidth,
            uprightHeight = frameHeight
        )
        assertEquals("CENTER_TARGET", bestInPrimary)

        // Slightly offset code inside the expanded central safe zone still matches when primary has none.
        val expandedHit = selectBestBarcodeFromCandidates(
            candidates = listOf(
                BarcodeCandidate("SLIGHTLY_OFFSET", RoiRect(220, 485, 500, 520))
            ),
            uprightWidth = frameWidth,
            uprightHeight = frameHeight
        )
        assertEquals("SLIGHTLY_OFFSET", expandedHit)
    }

    @Test
    fun barcodeFrameAnalyzer_ignoresFramesAndCallbacksAfterClose() {
        val detectedCodes = mutableListOf<String>()
        val analyzer = BarcodeFrameAnalyzer { detectedCodes.add(it) }

        analyzer.dispatchDetectedBarcode(
            candidates = listOf(BarcodeCandidate("1482930412", RoiRect(200, 580, 520, 700))),
            uprightWidth = 720,
            uprightHeight = 1280
        )
        assertEquals(listOf("1482930412"), detectedCodes)

        analyzer.close()

        // Any in-flight ML Kit success callback arriving after close() must be ignored.
        analyzer.dispatchDetectedBarcode(
            candidates = listOf(BarcodeCandidate("999888777", RoiRect(200, 580, 520, 700))),
            uprightWidth = 720,
            uprightHeight = 1280
        )
        assertEquals(listOf("1482930412"), detectedCodes)

        // Any new analyze() call after close() must close the ImageProxy immediately and never invoke ML Kit.
        var closedCount = 0
        val fakeImageProxy = Proxy.newProxyInstance(
            ImageProxy::class.java.classLoader,
            arrayOf(ImageProxy::class.java)
        ) { _, method, _ ->
            if (method.name == "close") {
                closedCount += 1
                Unit
            } else {
                null
            }
        } as ImageProxy

        analyzer.analyze(fakeImageProxy)
        assertEquals(1, closedCount)
    }

    private fun createRepository(
        fakeApi: FakeSglRemoteApi,
        clockMs: () -> Long
    ): SglRepository {
        val prefs = InMemorySharedPreferences()
        val sessionStore = EncryptedSessionStore(prefs, ReversibleTestCipher()).apply {
            save(
                AuthSession(
                    token = "sgl_sess_valid",
                    expiresAt = "2099-12-31T23:59:59Z",
                    user = SglUser(
                        id = 1L,
                        username = "admin",
                        fullName = "Quản trị SGL",
                        role = "super_admin",
                        permissions = setOf("devices.view", "devices.check_iot"),
                        allowedProjects = emptyList()
                    )
                ),
                remember = true
            )
        }
        val cacheStore = DeviceCacheStore(File(tempFolder.root, "devices_cache_${System.nanoTime()}.json"))
        val recentStore = RecentScanStore(File(tempFolder.root, "recent_scans_${System.nanoTime()}.json"))
        return SglRepository(fakeApi, sessionStore, cacheStore, recentStore, testDispatcher, clockMs)
    }

    private fun sampleDevice(
        mac: String,
        anydeskId: String = "",
        iotId: String = ""
    ) = Device(
        mac = mac,
        anydeskId = anydeskId,
        project = "Kho thiết bị",
        software = "Radio 3.6",
        macIcs = "",
        iotId = iotId,
        imeiSim = "8984010000111",
        rawStatus = "online",
        lastSeen = "2026-12-10T02:28:00Z",
        appVersion = "2.1.0",
        storageMb = "1024",
        taskId = "",
        notes = "",
        qaDate = "2026-12-10",
        updatedAt = "2026-12-10T02:28:00Z"
    )

    private class FakeSglRemoteApi : SglRemoteApi {
        var getDevicesCalls = 0
        var nextGetDevicesResult: ApiResult<DevicesSnapshot> =
            ApiResult.Success(DevicesSnapshot("2026-12-10T02:30:00Z", emptyList()))
        var pendingGetDevicesDeferred: CompletableDeferred<ApiResult<DevicesSnapshot>>? = null

        override suspend fun login(username: String, password: String, remember: Boolean): ApiResult<LoginResponse> =
            ApiResult.ApiError("UNCONFIGURED", "Not used")

        override suspend fun logout(authToken: String) = Unit

        override suspend fun getDevices(authToken: String): ApiResult<DevicesSnapshot> {
            getDevicesCalls += 1
            return pendingGetDevicesDeferred?.await() ?: nextGetDevicesResult
        }

        override suspend fun getDeviceUpdates(authToken: String, since: String): ApiResult<DeltaUpdatesResponse> =
            ApiResult.Success(DeltaUpdatesResponse("2026-12-10T02:30:05Z", "2026-12-10T02:30:05Z", emptyList()))

        override suspend fun getIotStatus(authToken: String, iotId: String, force: Boolean): ApiResult<CmsIotStatus> =
            ApiResult.Success(CmsIotStatus(CmsIotTone.ONLINE, "CMS IoT: Online", "OK"))

        override suspend fun assignProject(
            authToken: String,
            targetMacs: List<String>,
            project: String,
            software: String,
            notes: String,
            clearNotes: Boolean
        ): ApiResult<AssignProjectResponse> =
            ApiResult.Success(AssignProjectResponse(targetMacs.size, project, software, notes, clearNotes))
    }

    private class ReversibleTestCipher : StringCipher {
        override fun encrypt(plain: String): String =
            "ENC:" + Base64.getEncoder().encodeToString(plain.toByteArray(Charsets.UTF_8))

        override fun decrypt(cipher: String): String {
            val bytes = Base64.getDecoder().decode(cipher.removePrefix("ENC:"))
            return String(bytes, Charsets.UTF_8)
        }
    }

    private class InMemorySharedPreferences : SharedPreferences {
        private val data = linkedMapOf<String, Any?>()

        override fun getAll(): MutableMap<String, *> = data.toMutableMap()
        override fun getString(key: String?, defValue: String?): String? = (data[key] as? String) ?: defValue

        @Suppress("UNCHECKED_CAST")
        override fun getStringSet(key: String?, defValues: MutableSet<String>?): MutableSet<String>? =
            (data[key] as? Set<String>)?.toMutableSet() ?: defValues

        override fun getInt(key: String?, defValue: Int): Int = (data[key] as? Int) ?: defValue
        override fun getLong(key: String?, defValue: Long): Long = (data[key] as? Long) ?: defValue
        override fun getFloat(key: String?, defValue: Float): Float = (data[key] as? Float) ?: defValue
        override fun getBoolean(key: String?, defValue: Boolean): Boolean = (data[key] as? Boolean) ?: defValue
        override fun contains(key: String?): Boolean = data.containsKey(key)
        override fun edit(): SharedPreferences.Editor = EditorImpl()
        override fun registerOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener?) = Unit
        override fun unregisterOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener?) = Unit

        private inner class EditorImpl : SharedPreferences.Editor {
            private val pending = linkedMapOf<String, Any?>()
            private var clearAll = false

            override fun putString(key: String?, value: String?) = apply { if (key != null) pending[key] = value }
            override fun putStringSet(key: String?, values: MutableSet<String>?) = apply { if (key != null) pending[key] = values?.toSet() }
            override fun putInt(key: String?, value: Int) = apply { if (key != null) pending[key] = value }
            override fun putLong(key: String?, value: Long) = apply { if (key != null) pending[key] = value }
            override fun putFloat(key: String?, value: Float) = apply { if (key != null) pending[key] = value }
            override fun putBoolean(key: String?, value: Boolean) = apply { if (key != null) pending[key] = value }
            override fun remove(key: String?) = apply { if (key != null) pending[key] = REMOVE_SENTINEL }
            override fun clear() = apply { clearAll = true }
            override fun commit(): Boolean { apply(); return true }
            override fun apply() {
                if (clearAll) data.clear()
                for ((k, v) in pending) {
                    if (v === REMOVE_SENTINEL || v == null) data.remove(k) else data[k] = v
                }
            }
        }

        private companion object {
            val REMOVE_SENTINEL = Any()
        }
    }
}
