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
import com.sgl.mobile.domain.DeviceStatus
import com.sgl.mobile.domain.SglUser
import androidx.compose.runtime.saveable.SaverScope
import com.sgl.mobile.ui.dashboard.DashboardViewModel
import com.sgl.mobile.ui.detail.BoxDetailViewModel
import com.sgl.mobile.ui.lookup.LookupViewModel
import com.sgl.mobile.ui.navigation.LookupNavPreset
import com.sgl.mobile.ui.navigation.LookupNavPresetSaver
import com.sgl.mobile.ui.navigation.NavEvent
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.StandardTestDispatcher
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.time.Instant
import java.util.Base64

@OptIn(ExperimentalCoroutinesApi::class)
class DashboardLookupDetailViewModelTest {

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
    fun dashboard_triggersFullRefreshWhenResumedAfterMoreThan2Minutes() = runTest(testDispatcher) {
        val fakeApi = FakeSglRemoteApi().apply {
            nextGetDevicesResult = ApiResult.Success(
                DevicesSnapshot(
                    serverTime = "2026-12-10T02:30:00Z",
                    devices = listOf(sampleDevice(mac = "AABBCC112233", lastSeen = RECENT_ONLINE_ISO))
                )
            )
            nextDeltaResult = ApiResult.Success(
                DeltaUpdatesResponse(
                    serverTime = "2026-12-10T02:30:15Z",
                    nextCursor = "2026-12-10T02:30:15Z",
                    devices = emptyList()
                )
            )
        }
        val repo = createRepository(fakeApi)
        val vm = DashboardViewModel(repo) { FIXED_NOW_MS }

        vm.loadInitial()
        advanceUntilIdle()
        assertEquals(1, fakeApi.getDevicesCalls)
        assertEquals(0, fakeApi.getDeviceUpdatesCalls)

        // Short background pause (30s <= 120s) uses incremental delta sync.
        vm.onLifecycleResume(pausedDurationMs = 30_000L)
        advanceUntilIdle()
        assertEquals(1, fakeApi.getDevicesCalls)
        assertEquals(1, fakeApi.getDeviceUpdatesCalls)

        // Boundary 120s still uses delta sync; > 120s triggers full refresh.
        vm.onLifecycleResume(pausedDurationMs = 120_000L)
        advanceUntilIdle()
        assertEquals(1, fakeApi.getDevicesCalls)
        assertEquals(2, fakeApi.getDeviceUpdatesCalls)

        // Long background pause (> 2 minutes = 121s) triggers full get_devices refresh.
        vm.onLifecycleResume(pausedDurationMs = 121_000L)
        advanceUntilIdle()
        assertEquals(2, fakeApi.getDevicesCalls)
        assertEquals(2, fakeApi.getDeviceUpdatesCalls)
    }

    @Test
    fun dashboard_statusAndProjectClicksEmitLookupNavEvents() = runTest(testDispatcher) {
        val fakeApi = FakeSglRemoteApi()
        val repo = createRepository(fakeApi)
        val vm = DashboardViewModel(repo) { FIXED_NOW_MS }
        val emitted = mutableListOf<NavEvent>()
        val collectJob = backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            vm.events.toList(emitted)
        }

        vm.onStatusFilterClick(DeviceStatus.OFFLINE)
        vm.onProjectClick("Đắk Lắk")
        advanceUntilIdle()

        assertEquals(
            listOf(
                NavEvent.OpenLookup(status = DeviceStatus.OFFLINE),
                NavEvent.OpenLookup(project = "Đắk Lắk")
            ),
            emitted
        )
        collectJob.cancel()
    }

    @Test
    fun dashboard_keepsOfflineCacheWithTimestampAndRecomputesHeartbeatOnTick() = runTest(testDispatcher) {
        var nowMs = FIXED_NOW_MS
        val cachedSyncMs = FIXED_NOW_MS - 45_000L
        val cachedDevices = listOf(
            sampleDevice(
                mac = "AABBCC000001",
                project = "Alpha",
                rawStatus = "online",
                lastSeen = RECENT_ONLINE_ISO
            ),
            sampleDevice(
                mac = "AABBCC000002",
                project = "Beta",
                rawStatus = "busy",
                lastSeen = STALE_OFFLINE_ISO
            )
        )
        val fakeApi = FakeSglRemoteApi().apply {
            nextGetDevicesResult = ApiResult.NetworkError("Không có kết nối Internet")
        }
        val repo = createRepository(
            fakeApi = fakeApi,
            preloadedCache = CachedDeviceSnapshot(
                devices = cachedDevices,
                serverTime = "2026-12-10T02:29:00Z",
                deltaCursor = "2026-12-10T02:29:00Z",
                syncedAtLocalMs = cachedSyncMs
            ),
            clockMs = { nowMs }
        )
        val vm = DashboardViewModel(repo) { nowMs }

        vm.loadInitial()
        advanceUntilIdle()

        val offlineState = vm.uiState.value
        assertTrue(offlineState.isOfflineStale)
        assertEquals(cachedSyncMs, offlineState.syncedAtLocalMs)
        assertEquals("Không có kết nối Internet", offlineState.lastError)
        assertEquals(2, offlineState.overall.total)
        assertEquals(1, offlineState.overall.online)
        assertEquals(1, offlineState.overall.busy)
        assertEquals(0, offlineState.overall.offline)
        assertEquals("admin", offlineState.username)

        // Advance time past 12 minutes without network; tick evaluation moves online device to offline while keeping busy.
        nowMs = Instant.parse(RECENT_ONLINE_ISO).toEpochMilli() + 13 * 60_000L
        vm.onTickHeartbeatEvaluation()

        val tickedState = vm.uiState.value
        assertEquals(0, tickedState.overall.online)
        assertEquals(1, tickedState.overall.busy)
        assertEquals(1, tickedState.overall.offline)
    }

    @Test
    fun dashboard_loadInitialRunsOncePerInstanceWhileRefreshForcesAndFreshInstanceRehydrates() =
        runTest(testDispatcher) {
            val cachedDevice = sampleDevice(
                mac = "AABBCC990001",
                project = "CachedProject",
                rawStatus = "online",
                lastSeen = RECENT_ONLINE_ISO
            )
            val cacheFile = File(tempFolder.root, "devices_cache_rehydrate.json")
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
            val cacheStore = DeviceCacheStore(cacheFile).apply {
                save(
                    CachedDeviceSnapshot(
                        devices = listOf(cachedDevice),
                        serverTime = "2026-12-10T02:29:00Z",
                        deltaCursor = "2026-12-10T02:29:00Z",
                        syncedAtLocalMs = FIXED_NOW_MS - 30_000L
                    )
                )
            }
            val recentStore = RecentScanStore(File(tempFolder.root, "recent_scans_rehydrate.json"))
            val fakeApi = FakeSglRemoteApi().apply {
                nextGetDevicesResult = ApiResult.Success(
                    DevicesSnapshot(
                        serverTime = "2026-12-10T02:30:00Z",
                        devices = listOf(cachedDevice)
                    )
                )
            }

            val repoFirstLaunch = SglRepository(fakeApi, sessionStore, cacheStore, recentStore, testDispatcher) { FIXED_NOW_MS }
            val vm = DashboardViewModel(repoFirstLaunch) { FIXED_NOW_MS }

            // First call hydrates cache and calls get_devices once.
            vm.loadInitial()
            advanceUntilIdle()
            assertEquals(1, fakeApi.getDevicesCalls)

            // Repeated call on the same ViewModel instance (e.g. rotation recomposition) is a no-op.
            vm.loadInitial()
            advanceUntilIdle()
            assertEquals(1, fakeApi.getDevicesCalls)

            // Explicit manual refresh still forces get_devices.
            vm.onRefresh()
            advanceUntilIdle()
            assertEquals(2, fakeApi.getDevicesCalls)

            // Simulated process death & restoration: fresh Repository + fresh DashboardViewModel must rehydrate from cache.
            fakeApi.nextGetDevicesResult = ApiResult.NetworkError("Ngoại tuyến khi khôi phục")
            val repoRecreated = SglRepository(fakeApi, sessionStore, DeviceCacheStore(cacheFile), recentStore, testDispatcher) { FIXED_NOW_MS }
            val recreatedVm = DashboardViewModel(repoRecreated) { FIXED_NOW_MS }
            recreatedVm.loadInitial()
            advanceUntilIdle()

            assertEquals(3, fakeApi.getDevicesCalls)
            assertEquals(1, recreatedVm.uiState.value.overall.total)
            assertTrue(recreatedVm.uiState.value.isOfflineStale)
        }

    @Test
    fun lookup_applyPresetFiltersImmediatelyByStatusAndProject() = runTest(testDispatcher) {
        val d1 = sampleDevice(
            mac = "AABBCC110001",
            anydeskId = "111222333",
            project = "Đắk Lắk",
            iotId = "IOT-DL-01",
            rawStatus = "online",
            lastSeen = STALE_OFFLINE_ISO
        )
        val d2 = sampleDevice(
            mac = "AABBCC110002",
            anydeskId = "444555666",
            project = "Đắk Lắk",
            iotId = "IOT-DL-02",
            rawStatus = "online",
            lastSeen = RECENT_ONLINE_ISO
        )
        val d3 = sampleDevice(
            mac = "AABBCC110003",
            anydeskId = "777888999",
            project = "Hà Nội",
            iotId = "IOT-HN-01",
            rawStatus = "online",
            lastSeen = STALE_OFFLINE_ISO
        )
        val fakeApi = FakeSglRemoteApi().apply {
            nextGetDevicesResult = ApiResult.Success(
                DevicesSnapshot("2026-12-10T02:30:00Z", listOf(d1, d2, d3))
            )
        }
        val repo = createRepository(fakeApi)
        repo.refreshFull()
        val vm = LookupViewModel(repo) { FIXED_NOW_MS }
        advanceUntilIdle()

        assertEquals(3, vm.uiState.value.totalDevices)
        assertEquals(3, vm.uiState.value.filteredDevices.size)
        assertEquals(listOf("Đắk Lắk", "Hà Nội"), vm.uiState.value.availableProjects)

        vm.applyPreset(
            LookupNavPreset(
                requestId = 1L,
                status = DeviceStatus.OFFLINE,
                project = "Đắk Lắk",
                initialQuery = "",
                focusSearch = false
            )
        )

        assertEquals(DeviceStatus.OFFLINE, vm.uiState.value.statusFilter)
        assertEquals("Đắk Lắk", vm.uiState.value.projectFilter)
        assertEquals(listOf(d1), vm.uiState.value.filteredDevices)

        vm.onStatusSelect(null)
        vm.onProjectSelect(null)
        vm.onQueryChange("ha noi")
        assertEquals(listOf(d3), vm.uiState.value.filteredDevices)
    }

    @Test
    fun lookup_deviceClickRecordsRecentViewAndEmitsOpenBoxDetail() = runTest(testDispatcher) {
        val target = sampleDevice(
            mac = "AABBCCDDEEFF",
            anydeskId = "123 456 789",
            iotId = "IOT-99",
            project = "Quảng Nam"
        )
        val fakeApi = FakeSglRemoteApi().apply {
            nextGetDevicesResult = ApiResult.Success(
                DevicesSnapshot("2026-12-10T02:30:00Z", listOf(target))
            )
        }
        val repo = createRepository(fakeApi)
        repo.refreshFull()
        val vm = LookupViewModel(repo) { FIXED_NOW_MS }
        val emitted = mutableListOf<NavEvent>()
        val collectJob = backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            vm.events.toList(emitted)
        }
        advanceUntilIdle()

        vm.onDeviceClick(target)
        advanceUntilIdle()

        assertEquals(1, repo.recentScans.value.size)
        assertEquals("AABBCCDDEEFF", repo.recentScans.value.first().mac)
        assertEquals("IOT-99", repo.recentScans.value.first().displayLabel)
        assertEquals("123456789", repo.recentScans.value.first().anydeskDigits)
        assertEquals(listOf(NavEvent.OpenBoxDetail("AABBCCDDEEFF")), emitted)
        collectJob.cancel()
    }

    @Test
    fun boxDetail_doesNotAutoCheckCmsIotAndChecksOnlyOnManualTriggerWhenPermitted() = runTest(testDispatcher) {
        val deviceWithIot = sampleDevice(
            mac = "AABBCC112233",
            iotId = "IOT-AUTO-01",
            anydeskId = "123456789",
            storageMb = "2048",
            lastSeen = RECENT_ONLINE_ISO
        )
        val deviceWithoutIot = sampleDevice(
            mac = "DDEEFF445566",
            iotId = "-",
            anydeskId = "987654321",
            lastSeen = RECENT_ONLINE_ISO
        )

        // 1. Permitted + valid IoT ID -> does NOT auto-check on init; only checks on manual trigger.
        val apiPermitted = FakeSglRemoteApi().apply {
            nextGetDevicesResult = ApiResult.Success(
                DevicesSnapshot("2026-12-10T02:30:00Z", listOf(deviceWithIot, deviceWithoutIot))
            )
            nextIotStatusResult = ApiResult.Success(
                CmsIotStatus(CmsIotTone.ONLINE, "CMS IoT: Online", "Trạm: Xã A")
            )
        }
        val repoPermitted = createRepository(
            fakeApi = apiPermitted,
            permissions = setOf("devices.view", "devices.check_iot")
        )
        repoPermitted.refreshFull()

        val vmManualCheck = BoxDetailViewModel("AABBCC112233", repoPermitted) { FIXED_NOW_MS }
        advanceUntilIdle()

        assertEquals(0, apiPermitted.getIotStatusCalls)
        assertTrue(vmManualCheck.uiState.value.canCheckIot)
        assertNull(vmManualCheck.uiState.value.cmsIotStatus)
        assertEquals("2.0 GB", vmManualCheck.uiState.value.formattedStorage)

        // Manual check calls GAS with force = true.
        vmManualCheck.loadCmsIot(force = true)
        advanceUntilIdle()
        assertEquals(1, apiPermitted.getIotStatusCalls)
        assertEquals("IOT-AUTO-01", apiPermitted.lastCheckedIotId)
        assertEquals(true, apiPermitted.lastCheckedForce)
        assertEquals(CmsIotTone.ONLINE, vmManualCheck.uiState.value.cmsIotStatus?.tone)

        // 2. Permitted + invalid/placeholder IoT ID -> neither init nor manual trigger calls GAS API.
        val vmInvalidIot = BoxDetailViewModel("DDEEFF445566", repoPermitted) { FIXED_NOW_MS }
        advanceUntilIdle()
        assertEquals(1, apiPermitted.getIotStatusCalls)
        assertNull(vmInvalidIot.uiState.value.cmsIotStatus)
        vmInvalidIot.loadCmsIot(force = true)
        advanceUntilIdle()
        assertEquals(1, apiPermitted.getIotStatusCalls)
        assertNull(vmInvalidIot.uiState.value.cmsIotStatus)

        // 3. Missing devices.check_iot permission -> does NOT call GAS API and sets exact neutral status.
        val apiNoPerm = FakeSglRemoteApi().apply {
            nextGetDevicesResult = ApiResult.Success(
                DevicesSnapshot("2026-12-10T02:30:00Z", listOf(deviceWithIot))
            )
        }
        val repoNoPerm = createRepository(
            fakeApi = apiNoPerm,
            permissions = setOf("devices.view")
        )
        repoNoPerm.refreshFull()

        val vmNoPerm = BoxDetailViewModel("AABBCC112233", repoNoPerm) { FIXED_NOW_MS }
        advanceUntilIdle()

        assertEquals(0, apiNoPerm.getIotStatusCalls)
        assertFalse(vmNoPerm.uiState.value.canCheckIot)
        assertEquals(
            CmsIotStatus(
                tone = CmsIotTone.NEUTRAL,
                shortLabel = "Không có quyền CMS IoT",
                detail = "Tài khoản không có quyền devices.check_iot"
            ),
            vmNoPerm.uiState.value.cmsIotStatus
        )

        // Even calling loadCmsIot manually without permission must not hit GAS API.
        vmNoPerm.loadCmsIot(force = true)
        advanceUntilIdle()
        assertEquals(0, apiNoPerm.getIotStatusCalls)
    }

    @Test
    fun boxDetail_copyValueForAnydeskStripsSpacesWhileDisplayIsGrouped() = runTest(testDispatcher) {
        val device9 = sampleDevice(
            mac = "aa:bb:cc:11:22:33",
            anydeskId = "123 456 789",
            iotId = "IOT-01",
            lastSeen = RECENT_ONLINE_ISO
        )
        val device10 = sampleDevice(
            mac = "11:22:33:44:55:66",
            anydeskId = "1482930412",
            iotId = "IOT-02",
            lastSeen = RECENT_ONLINE_ISO
        )
        val fakeApi = FakeSglRemoteApi().apply {
            nextGetDevicesResult = ApiResult.Success(
                DevicesSnapshot("2026-12-10T02:30:00Z", listOf(device9, device10))
            )
        }
        val repo = createRepository(fakeApi, permissions = setOf("devices.view"))
        repo.refreshFull()

        val vm9 = BoxDetailViewModel("AABBCC112233", repo) { FIXED_NOW_MS }
        val vm10 = BoxDetailViewModel("112233445566", repo) { FIXED_NOW_MS }
        advanceUntilIdle()

        val state9 = vm9.uiState.value
        assertNotNull(state9.device)
        assertEquals("123 456 789", state9.anydeskDisplay)
        assertEquals("123456789", state9.anydeskCopyValue)
        assertEquals(DeviceStatus.ONLINE, state9.evaluatedStatus)

        val state10 = vm10.uiState.value
        assertNotNull(state10.device)
        assertEquals("1 482 930 412", state10.anydeskDisplay)
        assertEquals("1482930412", state10.anydeskCopyValue)
    }

    @Test
    fun boxDetail_exposesOfflineStaleAndSyncedAtWhenCachedDeviceRefreshFails() = runTest(testDispatcher) {
        val cachedSyncMs = FIXED_NOW_MS - 60_000L
        val cachedDevice = sampleDevice(
            mac = "AABBCC112233",
            anydeskId = "1482930412",
            iotId = "IOT-CACHE",
            lastSeen = RECENT_ONLINE_ISO
        )
        val fakeApi = FakeSglRemoteApi().apply {
            nextGetDevicesResult = ApiResult.NetworkError("Mất kết nối mạng")
        }
        val repo = createRepository(
            fakeApi = fakeApi,
            permissions = setOf("devices.view"),
            preloadedCache = CachedDeviceSnapshot(
                devices = listOf(cachedDevice),
                serverTime = "2026-12-10T02:29:00Z",
                deltaCursor = "2026-12-10T02:29:00Z",
                syncedAtLocalMs = cachedSyncMs
            )
        )
        repo.loadInitialFromCacheAndRefresh()

        val vm = BoxDetailViewModel("AABBCC112233", repo) { FIXED_NOW_MS }
        advanceUntilIdle()

        val state = vm.uiState.value
        assertNotNull(state.device)
        assertTrue(state.isOfflineStale)
        assertEquals(cachedSyncMs, state.syncedAtLocalMs)
        assertEquals("Mất kết nối mạng", state.errorMessage)
    }

    @Test
    fun shell_lookupNavPresetSaverRoundTripsNullAndPopulatedPresets() {
        val scope = SaverScope { true }
        val savedNull = with(LookupNavPresetSaver) { scope.save(null) }
        assertNull(LookupNavPresetSaver.restore(savedNull!!))

        val original = LookupNavPreset(
            requestId = 7L,
            status = DeviceStatus.OFFLINE,
            project = "Đắk Lắk",
            initialQuery = "iot-01",
            focusSearch = true
        )
        val saved = with(LookupNavPresetSaver) { scope.save(original) }
        val restored = LookupNavPresetSaver.restore(saved!!)
        assertEquals(original, restored)
    }

    @Test
    fun boxDetail_exposesErrorProjectFlagsAndSavesProjectAndNotes() = runTest(testDispatcher) {
        val dev = sampleDevice(
            mac = "AABBCC112233",
            project = "Box lỗi",
            lastSeen = RECENT_ONLINE_ISO
        ).copy(notes = "Hỏng LAN")
        val fakeApi = FakeSglRemoteApi().apply {
            nextGetDevicesResult = ApiResult.Success(
                DevicesSnapshot("2026-12-10T02:30:00Z", listOf(dev))
            )
        }
        val repo = createRepository(
            fakeApi = fakeApi,
            permissions = setOf("devices.view", "devices.edit")
        )
        repo.refreshFull()

        val vm = BoxDetailViewModel("AABBCC112233", repo) { FIXED_NOW_MS }
        advanceUntilIdle()

        assertTrue(vm.uiState.value.isErrorProject)
        assertTrue(vm.uiState.value.hasNotes)
        assertTrue(vm.uiState.value.canEditDevice)
        assertTrue(vm.uiState.value.availableProjects.contains("Box lỗi"))

        var toastMsg = ""
        vm.saveProjectAndNotes("Kho thiết bị", "", clearNotes = true) { toastMsg = it }
        advanceUntilIdle()

        assertFalse(vm.uiState.value.isErrorProject)
        assertFalse(vm.uiState.value.hasNotes)
        assertEquals("", vm.uiState.value.device?.notes)
        assertTrue(toastMsg.contains("Kho thiết bị"))
    }

    @Test
    fun lookup_precomputesItemsWithUniqueKeysAndFilters1000DevicesAccurately() = runTest(testDispatcher) {
        val devices = (0 until 1000).map { i ->
            val hex = i.toString(16).uppercase().padStart(6, '0')
            when (i) {
                777 -> sampleDevice(
                    mac = "aa:bb:cc:$hex",
                    anydeskId = "1482930412",
                    project = "Box lỗi",
                    iotId = "IOT-ERR-777",
                    lastSeen = RECENT_ONLINE_ISO
                ).copy(notes = "Hỏng cổng LAN ngoài trời")
                778 -> sampleDevice(
                    mac = "AA:BB:CC:$hex",
                    anydeskId = "111222333",
                    project = "Đắk Lắk",
                    iotId = "IOT-DL-778",
                    lastSeen = RECENT_ONLINE_ISO
                )
                999 -> sampleDevice(
                    mac = "AA:BB:CC:${778.toString(16).uppercase().padStart(6, '0')}",
                    anydeskId = "444555666",
                    project = "Kho thiết bị",
                    iotId = "IOT-DUP-999",
                    lastSeen = RECENT_ONLINE_ISO
                )
                else -> sampleDevice(
                    mac = "AABBCC$hex",
                    anydeskId = "${200000000 + i}",
                    project = if (i % 2 == 0) "Hà Nội" else "Đà Nẵng",
                    iotId = "IOT-$i",
                    lastSeen = RECENT_ONLINE_ISO
                )
            }
        }
        val fakeApi = FakeSglRemoteApi().apply {
            nextGetDevicesResult = ApiResult.Success(
                DevicesSnapshot("2026-12-10T02:30:00Z", devices)
            )
        }
        val repo = createRepository(fakeApi)
        repo.refreshFull()
        val vm = LookupViewModel(repo) { FIXED_NOW_MS }
        advanceUntilIdle()

        val allItems = vm.uiState.value.filteredItems
        assertEquals(1000, allItems.size)
        assertEquals(1000, allItems.map { it.macKey }.toSet().size)

        vm.onQueryChange("hong cong lan")
        val errMatches = vm.uiState.value.filteredItems
        assertEquals(1, errMatches.size)
        assertTrue(errMatches[0].isErrorProject)
        assertEquals("Lỗi: Hỏng cổng LAN ngoài trời", errMatches[0].noteDisplay)
        assertEquals("1 482 930 412", errMatches[0].anydeskFormatted)

        vm.onQueryChange("1482930")
        assertEquals(listOf("IOT-ERR-777"), vm.uiState.value.filteredItems.map { it.iotLabel })

        vm.onQueryChange("dak lak")
        assertEquals(listOf("IOT-DL-778"), vm.uiState.value.filteredItems.map { it.iotLabel })
    }

    private fun createRepository(
        fakeApi: FakeSglRemoteApi,
        permissions: Set<String> = setOf("devices.view", "devices.check_iot"),
        preloadedCache: CachedDeviceSnapshot? = null,
        clockMs: () -> Long = { FIXED_NOW_MS }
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
                        permissions = permissions,
                        allowedProjects = emptyList()
                    )
                ),
                remember = true
            )
        }
        val cacheStore = DeviceCacheStore(File(tempFolder.root, "devices_cache_${System.nanoTime()}.json")).apply {
            if (preloadedCache != null) save(preloadedCache)
        }
        val recentStore = RecentScanStore(File(tempFolder.root, "recent_scans_${System.nanoTime()}.json"))
        return SglRepository(fakeApi, sessionStore, cacheStore, recentStore, testDispatcher, clockMs)
    }

    private fun sampleDevice(
        mac: String = "AABBCCDDEEFF",
        anydeskId: String = "111222333",
        project: String = "Kho thiết bị",
        iotId: String = "IOT-01",
        rawStatus: String = "online",
        lastSeen: String = RECENT_ONLINE_ISO,
        storageMb: String = "1024"
    ) = Device(
        mac = mac,
        anydeskId = anydeskId,
        project = project,
        software = "Radio 3.6",
        macIcs = "",
        iotId = iotId,
        imeiSim = "8984010000111",
        rawStatus = rawStatus,
        lastSeen = lastSeen,
        appVersion = "2.1.0",
        storageMb = storageMb,
        taskId = "",
        notes = "",
        qaDate = "2026-12-10",
        updatedAt = lastSeen
    )

    private class FakeSglRemoteApi : SglRemoteApi {
        var getDevicesCalls = 0
        var getDeviceUpdatesCalls = 0
        var getIotStatusCalls = 0
        var lastCheckedIotId: String? = null
        var lastCheckedForce: Boolean? = null

        var nextGetDevicesResult: ApiResult<DevicesSnapshot> =
            ApiResult.Success(DevicesSnapshot("2026-12-10T02:30:00Z", emptyList()))
        var nextDeltaResult: ApiResult<DeltaUpdatesResponse> =
            ApiResult.Success(DeltaUpdatesResponse("2026-12-10T02:30:05Z", "2026-12-10T02:30:05Z", emptyList()))
        var nextIotStatusResult: ApiResult<CmsIotStatus> =
            ApiResult.Success(CmsIotStatus(CmsIotTone.ONLINE, "CMS IoT: Online", "OK"))

        override suspend fun login(
            username: String,
            password: String,
            remember: Boolean
        ): ApiResult<LoginResponse> =
            ApiResult.ApiError("UNCONFIGURED", "Not used")

        override suspend fun logout(authToken: String) = Unit

        override suspend fun getDevices(authToken: String): ApiResult<DevicesSnapshot> {
            getDevicesCalls += 1
            return nextGetDevicesResult
        }

        override suspend fun getDeviceUpdates(
            authToken: String,
            since: String
        ): ApiResult<DeltaUpdatesResponse> {
            getDeviceUpdatesCalls += 1
            return nextDeltaResult
        }

        override suspend fun getIotStatus(
            authToken: String,
            iotId: String,
            force: Boolean
        ): ApiResult<CmsIotStatus> {
            getIotStatusCalls += 1
            lastCheckedIotId = iotId
            lastCheckedForce = force
            return nextIotStatusResult
        }

        var nextAssignProjectResult: ApiResult<AssignProjectResponse>? = null

        override suspend fun assignProject(
            authToken: String,
            targetMacs: List<String>,
            project: String,
            software: String,
            notes: String,
            clearNotes: Boolean
        ): ApiResult<AssignProjectResponse> =
            nextAssignProjectResult
                ?: ApiResult.Success(AssignProjectResponse(targetMacs.size, project, software, notes, clearNotes))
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

    private companion object {
        const val RECENT_ONLINE_ISO = "2026-12-10T02:28:00Z"
        const val STALE_OFFLINE_ISO = "2026-12-10T01:00:00Z"
        val FIXED_NOW_MS: Long = Instant.parse("2026-12-10T02:30:00Z").toEpochMilli()
    }
}
