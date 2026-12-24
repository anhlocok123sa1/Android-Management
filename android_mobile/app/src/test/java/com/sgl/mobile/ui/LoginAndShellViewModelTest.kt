package com.sgl.mobile.ui

import android.content.SharedPreferences
import androidx.compose.ui.graphics.Color
import com.sgl.mobile.data.ApiResult
import com.sgl.mobile.data.AssignProjectResponse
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
import com.sgl.mobile.domain.DeviceStatus
import com.sgl.mobile.domain.SglUser
import com.sgl.mobile.ui.login.LoginViewModel
import com.sgl.mobile.ui.navigation.NavEvent
import com.sgl.mobile.ui.navigation.SglNavDestinations
import com.sgl.mobile.ui.navigation.SglShellEventBus
import com.sgl.mobile.ui.navigation.executeConfirmedLogout
import com.sgl.mobile.ui.navigation.resolveOpenLookupPlan
import com.sgl.mobile.ui.theme.SglDarkPalette
import com.sgl.mobile.ui.theme.SglLightPalette
import com.sgl.mobile.ui.theme.SglMonoTextStyle
import com.sgl.mobile.ui.theme.toStyle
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
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.util.Base64

@OptIn(ExperimentalCoroutinesApi::class)
class LoginAndShellViewModelTest {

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
    fun submit_withBlankFieldsShowsValidationErrorWithoutCallingApi() = runTest(testDispatcher) {
        val fakeApi = FakeSglRemoteApi()
        val vm = createViewModel(fakeApi)

        vm.onUsernameChange("")
        vm.onPasswordChange("   ")
        vm.submit()
        advanceUntilIdle()

        assertNotNull(vm.uiState.value.errorMessage)
        assertFalse(vm.uiState.value.isSubmitting)
        assertEquals(0, fakeApi.loginCalls)
    }

    @Test
    fun submit_successEmitsSingleNavigationEventViaChannel() = runTest(testDispatcher) {
        val fakeApi = FakeSglRemoteApi().apply {
            nextLoginResult = ApiResult.Success(LoginResponse(sampleSession()))
        }
        val vm = createViewModel(fakeApi)
        val emittedEvents = mutableListOf<NavEvent>()
        val collectJob = backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            vm.events.toList(emittedEvents)
        }

        vm.onUsernameChange("  admin ")
        vm.onPasswordChange("secret123")
        vm.onRememberMeChange(false)
        vm.submit()
        advanceUntilIdle()

        assertEquals(1, fakeApi.loginCalls)
        assertEquals("admin", fakeApi.lastUsername)
        assertEquals("secret123", fakeApi.lastPassword)
        assertEquals(false, fakeApi.lastRemember)
        assertEquals(listOf(NavEvent.OpenDashboard), emittedEvents)
        assertEquals("", vm.uiState.value.password)
        assertFalse(vm.uiState.value.isSubmitting)
        assertNull(vm.uiState.value.errorMessage)
        collectJob.cancel()
    }

    @Test
    fun submit_invalidCredentialsShowsInlineErrorAndKeepsUsername() = runTest(testDispatcher) {
        val fakeApi = FakeSglRemoteApi().apply {
            nextLoginResult = ApiResult.ApiError("INVALID_CREDENTIALS", "Sai tài khoản hoặc mật khẩu")
        }
        val vm = createViewModel(fakeApi)
        val emittedEvents = mutableListOf<NavEvent>()
        val collectJob = backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            vm.events.toList(emittedEvents)
        }

        vm.onUsernameChange("kythuat")
        vm.onPasswordChange("wrongpass")
        vm.submit()
        advanceUntilIdle()

        assertEquals("kythuat", vm.uiState.value.username)
        assertEquals("Sai tài khoản hoặc mật khẩu", vm.uiState.value.errorMessage)
        assertFalse(vm.uiState.value.isSubmitting)
        assertTrue(emittedEvents.isEmpty())
        collectJob.cancel()
    }

    @Test
    fun submit_forbiddenShowsAccessErrorWithoutCrashing() = runTest(testDispatcher) {
        val fakeApi = FakeSglRemoteApi().apply {
            nextLoginResult = ApiResult.Success(
                LoginResponse(
                    sampleSession(
                        token = "sgl_sess_limited",
                        permissions = setOf("devices.check_iot")
                    )
                )
            )
        }
        val repository = createRepository(fakeApi)
        val vm = LoginViewModel(repository)
        val emittedEvents = mutableListOf<NavEvent>()
        val collectJob = backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            vm.events.toList(emittedEvents)
        }

        vm.onUsernameChange("viewer_no_perm")
        vm.onPasswordChange("secret123")
        vm.submit()
        advanceUntilIdle()

        assertEquals("viewer_no_perm", vm.uiState.value.username)
        assertNotNull(vm.uiState.value.errorMessage)
        assertTrue(vm.uiState.value.errorMessage!!.contains("devices.view"))
        assertFalse(vm.uiState.value.isSubmitting)
        assertNull(repository.currentSession.value)
        assertTrue(emittedEvents.isEmpty())
        collectJob.cancel()
    }

    @Test
    fun togglePasswordVisibility_andInputEditClearsPreviousError() = runTest(testDispatcher) {
        val fakeApi = FakeSglRemoteApi()
        val vm = createViewModel(fakeApi)

        assertTrue(vm.uiState.value.rememberMe)
        assertFalse(vm.uiState.value.passwordVisible)

        vm.submit()
        advanceUntilIdle()
        assertNotNull(vm.uiState.value.errorMessage)

        vm.onTogglePasswordVisibility()
        assertTrue(vm.uiState.value.passwordVisible)

        vm.onUsernameChange("admin")
        assertNull(vm.uiState.value.errorMessage)
    }

    @Test
    fun submit_whileSubmittingIgnoresDuplicateTap() = runTest(testDispatcher) {
        val gate = CompletableDeferred<ApiResult<LoginResponse>>()
        val fakeApi = FakeSglRemoteApi().apply {
            pendingLoginDeferred = gate
        }
        val vm = createViewModel(fakeApi)

        vm.onUsernameChange("admin")
        vm.onPasswordChange("secret123")
        vm.submit()
        assertTrue(vm.uiState.value.isSubmitting)

        // Second tap while request is in-flight must be ignored.
        vm.submit()
        gate.complete(ApiResult.Success(LoginResponse(sampleSession())))
        advanceUntilIdle()

        assertEquals(1, fakeApi.loginCalls)
        assertFalse(vm.uiState.value.isSubmitting)
    }

    @Test
    fun submit_networkErrorShowsInlineErrorAndAllowsRetry() = runTest(testDispatcher) {
        val fakeApi = FakeSglRemoteApi().apply {
            nextLoginResult = ApiResult.NetworkError("Mất kết nối mạng")
        }
        val vm = createViewModel(fakeApi)

        vm.onUsernameChange("admin")
        vm.onPasswordChange("secret123")
        vm.submit()
        advanceUntilIdle()

        assertEquals("Mất kết nối mạng", vm.uiState.value.errorMessage)
        assertFalse(vm.uiState.value.isSubmitting)

        fakeApi.nextLoginResult = ApiResult.Success(LoginResponse(sampleSession()))
        vm.submit()
        advanceUntilIdle()

        assertEquals(2, fakeApi.loginCalls)
        assertNull(vm.uiState.value.errorMessage)
    }

    @Test
    fun themeTokens_matchExactDesignSpecAndTabularMonoTypography() {
        assertEquals(Color(0xFF090D12), SglDarkPalette.base)
        assertEquals(Color(0xFF111822), SglDarkPalette.surface)
        assertEquals(Color(0xFF17202E), SglDarkPalette.elevated)
        assertEquals(Color(0xFF0B1017), SglDarkPalette.input)
        assertEquals(Color(0xFF1E293B), SglDarkPalette.border)
        assertEquals(Color(0xFF334155), SglDarkPalette.controlBorder)
        assertEquals(Color(0xFFF1F5F9), SglDarkPalette.textPrimary)
        assertEquals(Color(0xFF94A3B8), SglDarkPalette.textSecondary)
        assertEquals(Color(0xFF64748B), SglDarkPalette.textMuted)
        assertEquals(Color(0xFF10B981), SglDarkPalette.emerald)
        assertEquals(Color(0xFF34D399), SglDarkPalette.emeraldText)
        assertEquals(Color(0xFF06B6D4), SglDarkPalette.cyan)
        assertEquals(Color(0xFF22D3EE), SglDarkPalette.cyanText)
        assertEquals(Color(0xFFF59E0B), SglDarkPalette.amber)
        assertEquals(Color(0xFFFBBF24), SglDarkPalette.amberText)
        assertEquals(Color(0xFFEF4444), SglDarkPalette.red)
        assertEquals(Color(0xFFF87171), SglDarkPalette.redText)
        assertEquals(Color(0xFF041610), SglDarkPalette.ctaText)

        assertEquals(Color(0xFFF4F7FA), SglLightPalette.base)
        assertEquals(Color(0xFFFFFFFF), SglLightPalette.surface)
        assertEquals(Color(0xFFF1F5F9), SglLightPalette.elevated)
        assertEquals(Color(0xFFFFFFFF), SglLightPalette.input)
        assertEquals(Color(0xFFE2E8F0), SglLightPalette.border)
        assertEquals(Color(0xFFCBD5E1), SglLightPalette.controlBorder)
        assertEquals(Color(0xFF0F172A), SglLightPalette.textPrimary)
        assertEquals(Color(0xFF475569), SglLightPalette.textSecondary)
        assertEquals(Color(0xFF64748B), SglLightPalette.textMuted)
        assertEquals(Color(0xFF059669), SglLightPalette.emerald)
        assertEquals(Color(0xFF047857), SglLightPalette.emeraldText)
        assertEquals(Color(0xFF0284C7), SglLightPalette.cyan)
        assertEquals(Color(0xFF0369A1), SglLightPalette.cyanText)
        assertEquals(Color(0xFFD97706), SglLightPalette.amber)
        assertEquals(Color(0xFFB45309), SglLightPalette.amberText)
        assertEquals(Color(0xFFDC2626), SglLightPalette.red)
        assertEquals(Color(0xFFB91C1C), SglLightPalette.redText)
        assertEquals(Color(0xFFFFFFFF), SglLightPalette.ctaText)

        assertEquals("tnum", SglMonoTextStyle.fontFeatureSettings)

        val darkOnline = DeviceStatus.ONLINE.toStyle(SglDarkPalette)
        assertEquals("ONLINE", darkOnline.label)
        assertEquals(SglDarkPalette.emerald, darkOnline.accentColor)
        assertEquals(SglDarkPalette.emeraldText, darkOnline.textColor)

        val lightBusy = DeviceStatus.BUSY.toStyle(SglLightPalette)
        assertEquals("BUSY", lightBusy.label)
        assertEquals(SglLightPalette.amber, lightBusy.accentColor)
        assertEquals(SglLightPalette.amberText, lightBusy.textColor)

        val darkOffline = DeviceStatus.OFFLINE.toStyle(SglDarkPalette)
        assertEquals("OFFLINE", darkOffline.label)
        assertEquals(SglDarkPalette.red, darkOffline.accentColor)
        assertEquals(SglDarkPalette.redText, darkOffline.textColor)
    }

    @Test
    fun shellLogout_keepsDialogBusyUntilLogoutFinishesAndIgnoresDuplicateConfirm() = runTest(testDispatcher) {
        val logoutGate = CompletableDeferred<Unit>()
        var logoutCalls = 0
        var showLogoutDialog = true
        var isLoggingOut = false
        val bus = SglShellEventBus()
        val emitted = mutableListOf<NavEvent>()
        val collectJob = backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            bus.events.toList(emitted)
        }

        val firstAttempt = launch(testDispatcher) {
            executeConfirmedLogout(
                isAlreadyLoggingOut = isLoggingOut,
                onStart = { isLoggingOut = true },
                performLogout = {
                    logoutCalls += 1
                    logoutGate.await()
                },
                onCompleted = {
                    showLogoutDialog = false
                    bus.sendSuspending(NavEvent.ReturnToLogin)
                },
                onFinally = { isLoggingOut = false }
            )
        }
        runCurrent()

        assertTrue(isLoggingOut)
        assertTrue(showLogoutDialog)
        assertEquals(1, logoutCalls)
        assertTrue(emitted.isEmpty())

        val secondAccepted = executeConfirmedLogout(
            isAlreadyLoggingOut = isLoggingOut,
            onStart = { isLoggingOut = true },
            performLogout = { logoutCalls += 1 },
            onCompleted = {
                showLogoutDialog = false
                bus.sendSuspending(NavEvent.ReturnToLogin)
            },
            onFinally = { isLoggingOut = false }
        )
        assertFalse(secondAccepted)
        assertEquals(1, logoutCalls)

        logoutGate.complete(Unit)
        firstAttempt.join()
        advanceUntilIdle()

        assertFalse(isLoggingOut)
        assertFalse(showLogoutDialog)
        assertEquals(listOf(NavEvent.ReturnToLogin), emitted)
        collectJob.cancel()
    }

    @Test
    fun shellEventBus_openLookupFromScannerPlansScannerPopViaChannel() = runTest(testDispatcher) {
        val bus = SglShellEventBus()
        val emitted = mutableListOf<NavEvent>()
        val collectJob = backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            bus.events.toList(emitted)
        }

        assertTrue(bus.send(NavEvent.OpenLookup(focusSearch = true)))
        advanceUntilIdle()

        assertEquals(1, emitted.size)
        val lookupEvent = emitted.single() as NavEvent.OpenLookup
        val fromScanner = resolveOpenLookupPlan(
            currentRoute = SglNavDestinations.SCANNER,
            currentRequestId = 0L,
            event = lookupEvent
        )
        assertTrue(fromScanner.popScannerFirst)
        assertEquals(1L, fromScanner.nextLookupPreset?.requestId)
        assertTrue(fromScanner.nextLookupPreset?.focusSearch == true)

        val fromDashboard = resolveOpenLookupPlan(
            currentRoute = SglNavDestinations.DASHBOARD,
            currentRequestId = 1L,
            event = lookupEvent
        )
        assertFalse(fromDashboard.popScannerFirst)
        assertEquals(2L, fromDashboard.nextLookupPreset?.requestId)
        collectJob.cancel()
    }

    @Test
    fun shellEventBus_switchLookupTabPreservesFiltersWithoutCreatingPreset() = runTest(testDispatcher) {
        val bus = SglShellEventBus()
        val emitted = mutableListOf<NavEvent>()
        val collectJob = backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) {
            bus.events.toList(emitted)
        }

        assertTrue(bus.send(NavEvent.SwitchLookupTab))
        advanceUntilIdle()

        assertEquals(listOf(NavEvent.SwitchLookupTab), emitted)
        val tabSwitchPlan = resolveOpenLookupPlan(
            currentRoute = SglNavDestinations.DASHBOARD,
            currentRequestId = 4L,
            event = emitted.single()
        )
        assertFalse(tabSwitchPlan.popScannerFirst)
        assertNull(tabSwitchPlan.nextLookupPreset)

        val presetPlan = resolveOpenLookupPlan(
            currentRoute = SglNavDestinations.DASHBOARD,
            currentRequestId = 4L,
            event = NavEvent.OpenLookup(status = DeviceStatus.OFFLINE)
        )
        assertEquals(5L, presetPlan.nextLookupPreset?.requestId)
        assertEquals(DeviceStatus.OFFLINE, presetPlan.nextLookupPreset?.status)
        collectJob.cancel()
    }

    @Test
    fun shellLogout_resetsDialogAndBusyFlagEvenWhenLogoutThrows() = runTest(testDispatcher) {
        var showLogoutDialog = true
        var isLoggingOut = false
        var threw = false

        try {
            executeConfirmedLogout(
                isAlreadyLoggingOut = isLoggingOut,
                onStart = { isLoggingOut = true },
                performLogout = { throw IllegalStateException("Unexpected failure") },
                onCompleted = { showLogoutDialog = false },
                onFinally = {
                    isLoggingOut = false
                    showLogoutDialog = false
                }
            )
        } catch (_: IllegalStateException) {
            threw = true
        }

        assertTrue(threw)
        assertFalse(isLoggingOut)
        assertFalse(showLogoutDialog)
    }

    @Test
    fun navDestinations_boxDetailRejectsBlankMac() {
        var threw = false
        try {
            SglNavDestinations.boxDetail("   ")
        } catch (_: IllegalArgumentException) {
            threw = true
        }
        assertTrue("Expected IllegalArgumentException for blank MAC", threw)
    }

    private fun createViewModel(fakeApi: FakeSglRemoteApi): LoginViewModel =
        LoginViewModel(createRepository(fakeApi))

    private fun createRepository(fakeApi: FakeSglRemoteApi): SglRepository {
        val prefs = InMemorySharedPreferences()
        val sessionStore = EncryptedSessionStore(prefs, ReversibleTestCipher())
        val cacheStore = DeviceCacheStore(File(tempFolder.root, "devices_cache.json"))
        val recentStore = RecentScanStore(File(tempFolder.root, "recent_scans.json"))
        return SglRepository(fakeApi, sessionStore, cacheStore, recentStore, testDispatcher) { FIXED_NOW_MS }
    }

    private fun sampleSession(
        token: String = "sgl_sess_valid",
        permissions: Set<String> = setOf("devices.view", "devices.check_iot")
    ): AuthSession = AuthSession(
        token = token,
        expiresAt = "2099-12-31T23:59:59Z",
        user = SglUser(
            id = 1L,
            username = "admin",
            fullName = "Quản trị SGL",
            role = "super_admin",
            permissions = permissions,
            allowedProjects = emptyList()
        )
    )

    private class FakeSglRemoteApi : SglRemoteApi {
        var loginCalls = 0
        var lastUsername: String? = null
        var lastPassword: String? = null
        var lastRemember: Boolean? = null
        val logoutTokens = mutableListOf<String>()

        var nextLoginResult: ApiResult<LoginResponse> =
            ApiResult.ApiError("UNCONFIGURED", "No login response configured")
        var pendingLoginDeferred: CompletableDeferred<ApiResult<LoginResponse>>? = null

        override suspend fun login(
            username: String,
            password: String,
            remember: Boolean
        ): ApiResult<LoginResponse> {
            loginCalls += 1
            lastUsername = username
            lastPassword = password
            lastRemember = remember
            return pendingLoginDeferred?.await() ?: nextLoginResult
        }

        override suspend fun logout(authToken: String) {
            logoutTokens.add(authToken)
        }

        override suspend fun getDevices(authToken: String): ApiResult<DevicesSnapshot> =
            ApiResult.Success(DevicesSnapshot("2026-12-10T02:30:00Z", emptyList()))

        override suspend fun getDeviceUpdates(
            authToken: String,
            since: String
        ): ApiResult<DeltaUpdatesResponse> =
            ApiResult.Success(DeltaUpdatesResponse("2026-12-10T02:30:05Z", "2026-12-10T02:30:05Z", emptyList()))

        override suspend fun getIotStatus(
            authToken: String,
            iotId: String,
            force: Boolean
        ): ApiResult<CmsIotStatus> =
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
        const val FIXED_NOW_MS = 1_765_333_800_000L
    }
}
