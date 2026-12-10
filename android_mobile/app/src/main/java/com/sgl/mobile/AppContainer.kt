package com.sgl.mobile

import android.content.Context
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import com.sgl.mobile.data.AndroidKeystoreCipher
import com.sgl.mobile.data.DeviceCacheStore
import com.sgl.mobile.data.EncryptedSessionStore
import com.sgl.mobile.data.RecentScanStore
import com.sgl.mobile.data.SglApiClient
import com.sgl.mobile.data.SglRepository
import com.sgl.mobile.data.ThemePreferenceStore
import com.sgl.mobile.ui.dashboard.DashboardViewModel
import com.sgl.mobile.ui.detail.BoxDetailViewModel
import com.sgl.mobile.ui.login.LoginViewModel
import com.sgl.mobile.ui.lookup.LookupViewModel
import com.sgl.mobile.ui.scanner.ScannerViewModel
import okhttp3.OkHttpClient
import java.io.File

class AppContainer(context: Context) {

    private val appContext = context.applicationContext
    private val prefs = appContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    val themeStore: ThemePreferenceStore = ThemePreferenceStore(prefs)

    private val httpClient: OkHttpClient = OkHttpClient.Builder().build()

    private val apiClient = SglApiClient(
        supabaseUrl = BuildConfig.SUPABASE_WEBHOOK_URL,
        supabaseApiKey = BuildConfig.SUPABASE_PUBLISHABLE_KEY,
        gasUrl = BuildConfig.GAS_WEBHOOK_URL,
        httpClient = httpClient
    )

    private val sessionStore = EncryptedSessionStore(
        prefs = prefs,
        cipher = AndroidKeystoreCipher()
    )

    private val deviceCacheStore = DeviceCacheStore(
        cacheFile = File(appContext.filesDir, DEVICES_CACHE_FILE)
    )

    private val recentScanStore = RecentScanStore(
        file = File(appContext.filesDir, RECENT_SCANS_FILE)
    )

    val repository: SglRepository = SglRepository(
        api = apiClient,
        sessionStore = sessionStore,
        cacheStore = deviceCacheStore,
        recentScanStore = recentScanStore
    )

    fun createLoginViewModel(): LoginViewModel = LoginViewModel(repository)

    fun createDashboardViewModel(): DashboardViewModel = DashboardViewModel(repository)

    fun createLookupViewModel(): LookupViewModel = LookupViewModel(repository)

    fun createScannerViewModel(): ScannerViewModel = ScannerViewModel(repository)

    fun createBoxDetailViewModel(mac: String): BoxDetailViewModel = BoxDetailViewModel(mac, repository)

    fun viewModelFactory(): ViewModelProvider.Factory = object : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T = when {
            modelClass.isAssignableFrom(LoginViewModel::class.java) -> createLoginViewModel() as T
            modelClass.isAssignableFrom(DashboardViewModel::class.java) -> createDashboardViewModel() as T
            modelClass.isAssignableFrom(LookupViewModel::class.java) -> createLookupViewModel() as T
            modelClass.isAssignableFrom(ScannerViewModel::class.java) -> createScannerViewModel() as T
            else -> throw IllegalArgumentException("Unknown ViewModel class: ${modelClass.name}")
        }
    }

    fun boxDetailViewModelFactory(mac: String): ViewModelProvider.Factory = object : ViewModelProvider.Factory {
        @Suppress("UNCHECKED_CAST")
        override fun <T : ViewModel> create(modelClass: Class<T>): T = when {
            modelClass.isAssignableFrom(BoxDetailViewModel::class.java) -> createBoxDetailViewModel(mac) as T
            else -> throw IllegalArgumentException("Unknown ViewModel class: ${modelClass.name}")
        }
    }

    private companion object {
        const val PREFS_NAME = "sgl_mobile_prefs"
        const val DEVICES_CACHE_FILE = "sgl_devices_cache.json"
        const val RECENT_SCANS_FILE = "sgl_recent_scans.json"
    }
}
