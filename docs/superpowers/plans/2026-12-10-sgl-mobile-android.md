# SGL Mobile Android App Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Xây dựng ứng dụng Android thuần (`android_mobile/`, `com.sgl.mobile`) chỉ xem và tra cứu cho hệ thống SGL Smart Broadcast Cloud với Dashboard sức khỏe gọn nhẹ, quét mã vạch Code 128 trên tem 15×40mm (CameraX + ML Kit), tra cứu thiết bị và hồ sơ Box đầy đủ.

**Architecture:** Module Android độc lập `android_mobile/` dùng Gradle 9.5.0 + AGP 9.3.3 (built-in Kotlin 2.2.10, không dùng `org.jetbrains.kotlin.android` hay `kapt`), Jetpack Compose Material 3 với thiết kế `ui-ux-pro-max` (Bố cục A: Bottom Nav 3 mục + Dark Mode mặc định), DI thủ công qua `AppContainer`, OkHttp3 + `org.json` gọi trực tiếp Supabase RPC `sgl_webhook` và GAS Bridge `get_iot_statuses`, lưu phiên mã hóa bằng Android Keystore AES-256-GCM và cache JSON ngoại tuyến trong `filesDir`.

**Tech Stack:** Kotlin 2.2.10 (AGP 9.3.3 built-in), Jetpack Compose (Material 3, Navigation), CameraX, Google ML Kit Barcode Scanning, OkHttp3 (+ MockWebServer for tests), `org.json`, JUnit4, Coroutines Test.

**Spec:** `docs/superpowers/specs/2026-12-10-sgl-mobile-android-design.md`

---

## Global Constraints

- Thư mục dự án: `android_mobile/` độc lập hoàn toàn với `android_agent/`; không sửa `backend/supabase_schema.sql` hay `backend/Code.gs`.
- Gradle/SDK: `Gradle 9.5.0`, `AGP 9.3.3` (built-in Kotlin `2.2.10` + `org.jetbrains.kotlin.plugin.compose`; KHÔNG áp dụng `org.jetbrains.kotlin.android` hay `kapt`), `JDK 17`, `compileSdk = 36`, `targetSdk = 36`, `minSdk = 26`, `applicationId = "com.sgl.mobile"`, `namespace = "com.sgl.mobile"`, tên app `SGL Mobile`.
- Phạm vi tuyệt đối Read-only: không có bất kỳ nút hay API ghi/sửa/xóa thiết bị, QA, OTA, user hay in tem.
- Endpoint cố định (qua `BuildConfig`): Supabase RPC `POST https://ecxzwxjalcifpiuskdty.supabase.co/rest/v1/rpc/sgl_webhook` kèm header `apikey: sb_publishable_-GlsGNPcgUkdJQ9Bhmfn8g_a9f1Cd46`, body bọc `{"payload": {...}}`; GAS Bridge `GET https://script.google.com/macros/s/AKfycbxqawYpW8SebK0EK21Cl7C2uw6vN3-Jr7vQIHSAbNxtwXA5H7c_lYRNhXuB7104P0NN/exec`.
- Chuẩn hóa SGL: `mac` & `mac_ics` = 12 ký tự HEX viết hoa bỏ `:`, `-`, khoảng trắng; `anydesk_id` = chỉ giữ chữ số khi so khớp và khi Copy (hiển thị nhóm 3 chữ số).
- Bảo mật & RBAC: không lưu mật khẩu; `session_token` lưu mã hóa bằng Android Keystore AES-256-GCM; bắt buộc kiểm tra quyền `devices.view` khi đăng nhập và `devices.check_iot` trước khi gọi `get_iot_statuses`; `UNAUTHORIZED` → xóa phiên + cache + về Login, `FORBIDDEN` → giữ phiên + báo lỗi.
- UI/UX (`ui-ux-pro-max`, Bố cục A): Dark Mode mặc định (`#090D12`, `#111822`, `#17202E`, `#1E293B`, `#F1F5F9`, `#94A3B8`, Emerald `#10B981`, Cyan `#06B6D4`, Amber `#F59E0B`, Red `#EF4444`) + chuyển nhanh Light Mode (`#F4F7FA`, `#FFFFFF`, `#F1F5F9`, `#E2E8F0`, `#0F172A`, `#475569`, `#059669`, `#0284C7`, `#D97706`, `#DC2626`); font `Inter` + `JetBrains Mono` (`fontFeatureSettings = "tnum"`); chỉ dùng vector icons (tuyệt đối không dùng emoji); vùng chạm tối thiểu `48dp × 48dp` cách nhau tối thiểu `8dp`; Event-based navigation (`Channel + receiveAsFlow()` trên `Dispatchers.Main.immediate`); `LazyColumn` + `rememberSaveable`; dừng delta polling ở `ON_STOP`.

---

## Review Focus

1. **Lệch định dạng `last_seen` hoặc quá hạn 12 phút không có delta update:** `last_seen` có thể là ISO-8601 có múi giờ `+07:00`, UTC `Z` có microsecond, rỗng, hoặc sai định dạng; đồng thời thiết bị ngừng heartbeat > 12 phút sẽ không xuất hiện trong `get_device_updates` nhưng vẫn phải tự chuyển sang `OFFLINE` cục bộ (trừ `BUSY`). *(Kiểm chứng tại Task 1)*
2. **Dữ liệu rỗng / placeholder (`"-"`, `""`, `"null"`) gây khớp nhầm khi quét mã vạch:** Quét mã lạ hoặc chuỗi rỗng/dấu gạch ngang tuyệt đối không được khớp nhầm vào các Box chưa có `iot_id`, `imei_sim`, hoặc `mac_ics` (và không được crash). *(Kiểm chứng tại Task 2)*
3. **Phân biệt `UNAUTHORIZED` vs `FORBIDDEN` & phản hồi bất thường từ GAS Bridge:** `FORBIDDEN` (ví dụ thiếu `devices.check_iot`) không được làm đăng xuất người dùng; GAS Bridge trả về HTML lỗi, `configured: false`, hoặc HTTP 500 không được làm sập `BoxDetailScreen`. *(Kiểm chứng tại Task 3 & Task 4)*
4. **Mất kết nối hoặc quay lại từ background sau > 2 phút:** Khi mất mạng lúc mở app, app vẫn hiển thị cache cũ kèm cờ ngoại tuyến + thời điểm đồng bộ cuối (không trắng màn hình); khi quay lại foreground sau > 2 phút, app kích hoạt full `get_devices` thay vì chỉ delta. *(Kiểm chứng tại Task 4 & Task 6)*
5. **Bắt mã vạch liên tiếp nhiều frame trên CameraX:** CameraX gửi hàng chục frame/giây chứa cùng 1 mã vạch Code 128; phải chặn debounce `1.5s` để không push 2 lần `BoxDetailScreen`, và khi cache miss phải thử `getDevices()` đúng 1 lần trước khi hiện Bottom Sheet không tìm thấy. *(Kiểm chứng tại Task 7)*

---

## File Structure

- **Build & Resources (`android_mobile/`):**
  - `settings.gradle.kts`, `build.gradle.kts`, `gradle.properties`, `gradle/libs.versions.toml`, `gradle/wrapper/gradle-wrapper.properties`, `gradle/wrapper/gradle-wrapper.jar`, `gradlew`, `gradlew.bat` (copy wrapper từ `android_agent/` để dùng chung `gradle-9.5.0`)
  - `app/build.gradle.kts`, `app/proguard-rules.pro`, `app/src/main/AndroidManifest.xml`
  - `app/src/main/res/values/strings.xml`, `app/src/main/res/values/themes.xml`
  - `app/src/main/res/drawable/ic_sgl_wave.xml`, `app/src/main/res/drawable/ic_launcher_foreground.xml`, `app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml`, `app/src/main/res/mipmap-anydpi-v26/ic_launcher_round.xml`
- **Domain (`android_mobile/app/src/main/java/com/sgl/mobile/domain/`):**
  - `Models.kt` — `Device`, `DeviceStatus`, `SglUser`, `AuthSession`, `ProjectHealthSummary`, `CmsIotStatus`, `CmsIotTone`, `RecentScanEntry`
  - `SglNormalizer.kt` — chuẩn hóa `mac`, `anydesk_id` (clean & display grouped), bỏ dấu tiếng Việt, format bộ nhớ, múi giờ VN `Asia/Ho_Chi_Minh`
  - `HeartbeatEvaluator.kt` — parse ISO-8601 `last_seen`, đánh giá `ONLINE`/`BUSY`/`OFFLINE` theo ngưỡng 12 phút, tính thời gian tương đối
  - `BarcodeMatcher.kt` — so khớp mã quét theo thứ tự `anydesk_id` → `iot_id` → `mac`/`mac_ics` → `imei_sim`
  - `DeviceSearchFilter.kt` — lọc theo từ khóa không dấu và `DeviceStatus`/`project`
  - `ProjectHealthAggregator.kt` — tổng hợp KPI toàn mạng + thống kê từng dự án (sắp xếp ưu tiên nhiều Offline nhất lên đầu)
  - `DeviceDeltaMerger.kt` — upsert delta `get_device_updates` theo `mac` chuẩn hóa
  - `CmsIotInterpreter.kt` — ánh xạ JSON trả về từ GAS `get_iot_statuses`
- **Data (`android_mobile/app/src/main/java/com/sgl/mobile/data/`):**
  - `ApiResult.kt` — sealed hierarchy (`Success`, `Unauthorized`, `Forbidden`, `NetworkError`, `ApiError`)
  - `SglApiClient.kt` — OkHttp3 + `org.json` gọi `login`, `logout`, `get_devices`, `get_device_updates`, `get_iot_statuses`
  - `SessionStore.kt` & `EncryptedSessionStore.kt` — interface + Android Keystore AES-256-GCM lưu `AuthSession`
  - `DeviceCacheStore.kt` — đọc/ghi snapshot JSON thiết bị + `lastSyncServerTime` + `lastSyncLocalMillis` trong `filesDir`
  - `RecentScanStore.kt` — lưu tối đa 8 thiết bị tra cứu gần đây
  - `ThemePreferenceStore.kt` — lưu chế độ Dark/Light (mặc định Dark)
  - `SglRepository.kt` — điều phối API + cache + delta cursor + xử lý `UNAUTHORIZED`/`FORBIDDEN`
- **App & DI (`android_mobile/app/src/main/java/com/sgl/mobile/`):**
  - `SglMobileApp.kt`, `AppContainer.kt`, `MainActivity.kt`
- **UI (`android_mobile/app/src/main/java/com/sgl/mobile/ui/`):**
  - `theme/`: `SglColors.kt`, `SglTypography.kt`, `SglTheme.kt`
  - `navigation/`: `SglRoutes.kt`, `NavEvent.kt`, `SglMainShell.kt`
  - `login/`: `LoginViewModel.kt`, `LoginScreen.kt`
  - `dashboard/`: `DashboardViewModel.kt`, `DashboardScreen.kt`
  - `lookup/`: `LookupViewModel.kt`, `LookupScreen.kt`
  - `detail/`: `BoxDetailViewModel.kt`, `BoxDetailScreen.kt`
  - `scanner/`: `ScannerViewModel.kt`, `ScannerScreen.kt`, `BarcodeFrameAnalyzer.kt`
- **Unit Tests (`android_mobile/app/src/test/java/com/sgl/mobile/`):**
  - `domain/SglNormalizerAndHeartbeatTest.kt`
  - `domain/BarcodeAndSearchTest.kt`
  - `data/SglApiClientAndCmsTest.kt`
  - `data/SglRepositoryAndCacheTest.kt`
  - `ui/LoginAndShellViewModelTest.kt`
  - `ui/DashboardLookupDetailViewModelTest.kt`
  - `ui/ScannerViewModelTest.kt`

---

### Task 1: Gradle Project Scaffold, Domain Models, `SglNormalizer` & `HeartbeatEvaluator`

**Files:**
- Create: `android_mobile/settings.gradle.kts`, `android_mobile/build.gradle.kts`, `android_mobile/gradle.properties`, `android_mobile/gradle/libs.versions.toml`, `android_mobile/app/build.gradle.kts`, `android_mobile/app/proguard-rules.pro`, `android_mobile/app/src/main/AndroidManifest.xml`, `android_mobile/app/src/main/res/values/strings.xml`, `android_mobile/app/src/main/res/values/themes.xml`
- Copy from `android_agent/`: `gradlew`, `gradlew.bat`, `gradle/wrapper/gradle-wrapper.jar`, `gradle/wrapper/gradle-wrapper.properties`
- Create: `android_mobile/app/src/main/java/com/sgl/mobile/domain/Models.kt`
- Create: `android_mobile/app/src/main/java/com/sgl/mobile/domain/SglNormalizer.kt`
- Create: `android_mobile/app/src/main/java/com/sgl/mobile/domain/HeartbeatEvaluator.kt`
- Test: `android_mobile/app/src/test/java/com/sgl/mobile/domain/SglNormalizerAndHeartbeatTest.kt`

**Interfaces:**
- Consumes: Không (task nền tảng).
- Produces:
  - `enum class DeviceStatus { ONLINE, BUSY, OFFLINE }`
  - `data class Device(val mac: String, val anydeskId: String, val project: String, val software: String, val macIcs: String, val iotId: String, val imeiSim: String, val rawStatus: String, val lastSeen: String, val appVersion: String, val storageMb: String, val taskId: String, val notes: String, val qaDate: String, val updatedAt: String = "")`
  - `data class SglUser(val id: Long, val username: String, val fullName: String, val role: String, val permissions: Set<String>, val allowedProjects: List<String>)`
  - `data class AuthSession(val token: String, val expiresAt: String, val user: SglUser)`
  - `data class ProjectHealthSummary(val project: String, val total: Int, val online: Int, val busy: Int, val offline: Int)`
  - `enum class CmsIotTone { ONLINE, WARNING, ERROR, NEUTRAL }`
  - `data class CmsIotStatus(val tone: CmsIotTone, val shortLabel: String, val detail: String, val isLoading: Boolean = false)`
  - `data class RecentScanEntry(val mac: String, val displayLabel: String, val anydeskDigits: String)`
  - `object SglNormalizer`: `normalizeMac(raw: String?): String`, `normalizeAnydeskDigits(raw: String?): String`, `formatAnydeskGrouped(raw: String?): String`, `hasValidValue(raw: String?): Boolean`, `foldVietnameseAccents(raw: String?): String`, `formatStorage(storageMb: String?): String`, `formatVnTimestamp(iso: String?): String`
  - `object HeartbeatEvaluator`: `const val OFFLINE_THRESHOLD_MS = 12 * 60 * 1000L`, `parseIsoEpochMs(iso: String?): Long?`, `evaluateStatus(device: Device, nowEpochMs: Long): DeviceStatus`, `formatRelativeTime(lastSeenIso: String?, nowEpochMs: Long): String`

- [ ] **Step 1: Khởi tạo khung Gradle AGP 9.3.3 + Kotlin 2.2.10 + Compose trong `android_mobile/`**

Tạo `android_mobile/gradle/libs.versions.toml` dùng `agp = "9.3.3"`, `kotlin = "2.2.10"`, `composeBom = "2025.05.00"`, `activityCompose = "1.10.1"`, `lifecycle = "2.9.0"`, `navigationCompose = "2.9.0"`, `cameraX = "1.4.2"`, `mlkitBarcode = "17.3.0"`, `okhttp = "4.12.0"`, `coroutines = "1.10.2"`, `junit = "4.13.2"`, và `orgJson = "20240303"`.
Trong `android_mobile/app/build.gradle.kts`, bật `buildFeatures { compose = true; buildConfig = true }`, KHÔNG áp dụng `org.jetbrains.kotlin.android` (Kotlin tích hợp sẵn trong AGP 9.3.3), chỉ áp dụng `android-application` + `compose-compiler`; đặt `compileSdk = 36`, `targetSdk = 36`, `minSdk = 26`, `applicationId = "com.sgl.mobile"`, `compileOptions` Java 17, `testOptions.unitTests.isReturnDefaultValues = true`, khai báo `buildConfigField` cho `SUPABASE_WEBHOOK_URL`, `SUPABASE_PUBLISHABLE_KEY`, `GAS_WEBHOOK_URL` khớp giá trị trong Global Constraints.
Tạo `AndroidManifest.xml` với quyền `INTERNET`, `ACCESS_NETWORK_STATE`, `CAMERA`, `<uses-feature android:name="android.hardware.camera" android:required="false" />`, và `MainActivity` `exported="true"`.

- [ ] **Step 2: Viết các unit test thất bại trong `SglNormalizerAndHeartbeatTest.kt` (gồm Review Focus #1)**

```kotlin
class SglNormalizerAndHeartbeatTest {
    @Test fun normalizeMac_stripsColonsSpacesAndUppercases() {
        assertEquals("A4C138F09B12", SglNormalizer.normalizeMac("a4:c1:38-f0 9b:12"))
    }
    @Test fun normalizeAnydesk_keepsDigitsAndFormatsGroupsOfThree() {
        assertEquals("1482930412", SglNormalizer.normalizeAnydeskDigits("1 482-930 412"))
        assertEquals("1 482 930 412", SglNormalizer.formatAnydeskGrouped("1482930412"))
    }
    @Test fun hasValidValue_rejectsBlankDashNullUndefined() {
        assertFalse(SglNormalizer.hasValidValue(""))
        assertFalse(SglNormalizer.hasValidValue(" - "))
        assertFalse(SglNormalizer.hasValidValue("null"))
        assertTrue(SglNormalizer.hasValidValue("SGL-QN-042"))
    }
    @Test fun evaluateStatus_turnsOfflineAfter12MinutesWithoutDeltaEvenIfRawStatusWasOnline() {
        val now = HeartbeatEvaluator.parseIsoEpochMs("2026-12-10T09:30:00Z")!!
        val staleOnline = testDevice(rawStatus = "online", lastSeen = "2026-12-10T09:17:59Z")
        val freshOnline = testDevice(rawStatus = "online", lastSeen = "2026-12-10T09:18:00.123456Z")
        val vnOffset = testDevice(rawStatus = "online", lastSeen = "2026-12-10T16:25:00+07:00")
        assertEquals(DeviceStatus.OFFLINE, HeartbeatEvaluator.evaluateStatus(staleOnline, now))
        assertEquals(DeviceStatus.ONLINE, HeartbeatEvaluator.evaluateStatus(freshOnline, now))
        assertEquals(DeviceStatus.ONLINE, HeartbeatEvaluator.evaluateStatus(vnOffset, now))
    }
    @Test fun evaluateStatus_preservesBusyAndHandlesMalformedOrBlankLastSeen() {
        val now = 1_796_895_000_000L
        assertEquals(DeviceStatus.BUSY, HeartbeatEvaluator.evaluateStatus(testDevice(rawStatus = "busy", lastSeen = ""), now))
        assertEquals(DeviceStatus.OFFLINE, HeartbeatEvaluator.evaluateStatus(testDevice(rawStatus = "online", lastSeen = "not-a-date"), now))
    }
}
```

- [ ] **Step 3: Chạy Gradle test xác nhận FAIL**

Run: `cd d:\Code\AndroidProject\android_mobile; .\gradlew.bat :app:testDebugUnitTest --tests "com.sgl.mobile.domain.SglNormalizerAndHeartbeatTest"`
Expected: FAIL vì `Models.kt`, `SglNormalizer.kt`, `HeartbeatEvaluator.kt` chưa tồn tại.

- [ ] **Step 4: Cài đặt `Models.kt`, `SglNormalizer.kt`, `HeartbeatEvaluator.kt`**

- `SglNormalizer`: Dùng `Normalizer.Form.NFD` + regex `\p{InCombiningDiacriticalMarks}+` + thay `đ/Đ` → `d/D` cho tìm kiếm không dấu; `formatVnTimestamp` định dạng `dd/MM/yyyy HH:mm:ss` theo `ZoneId.of("Asia/Ho_Chi_Minh")`; `formatStorage` đổi MB sang `GB` khi `>= 1024`.
- `HeartbeatEvaluator`: Dùng `java.time.OffsetDateTime.parse` / `Instant.parse` xử lý cả `Z`, microsecond và `+07:00`; đánh giá `BUSY` ưu tiên trước nếu `rawStatus.equals("busy", ignoreCase = true)`, ngược lại kiểm tra `(nowEpochMs - seenMs) in 0..OFFLINE_THRESHOLD_MS` (chấp nhận sai lệch đồng hồ nhỏ tới `-60_000L` nếu server nhanh hơn vài giây).

- [ ] **Step 5: Chạy Gradle test xác nhận PASS và commit**

Run: `cd d:\Code\AndroidProject\android_mobile; .\gradlew.bat :app:testDebugUnitTest --tests "com.sgl.mobile.domain.SglNormalizerAndHeartbeatTest"`
Expected: PASS (5 tests).

```powershell
git add android_mobile
git commit -m "feat(mobile): scaffold android_mobile and add core normalizer + heartbeat evaluator"
```

---

### Task 2: `BarcodeMatcher`, `DeviceSearchFilter`, `ProjectHealthAggregator` & `DeviceDeltaMerger`

**Files:**
- Create: `android_mobile/app/src/main/java/com/sgl/mobile/domain/BarcodeMatcher.kt`
- Create: `android_mobile/app/src/main/java/com/sgl/mobile/domain/DeviceSearchFilter.kt`
- Create: `android_mobile/app/src/main/java/com/sgl/mobile/domain/ProjectHealthAggregator.kt`
- Create: `android_mobile/app/src/main/java/com/sgl/mobile/domain/DeviceDeltaMerger.kt`
- Test: `android_mobile/app/src/test/java/com/sgl/mobile/domain/BarcodeAndSearchTest.kt`

**Interfaces:**
- Consumes: `Device`, `DeviceStatus`, `ProjectHealthSummary`, `SglNormalizer`, `HeartbeatEvaluator` (Task 1)
- Produces:
  - `object BarcodeMatcher`: `fun findMatch(rawScan: String?, devices: List<Device>): Device?`
  - `object DeviceSearchFilter`: `fun filter(devices: List<Device>, query: String, statusFilter: DeviceStatus?, projectFilter: String?, nowEpochMs: Long): List<Device>`
  - `object ProjectHealthAggregator`: `fun summarizeOverall(devices: List<Device>, nowEpochMs: Long): ProjectHealthSummary`, `fun summarizeByProject(devices: List<Device>, nowEpochMs: Long): List<ProjectHealthSummary>`
  - `object DeviceDeltaMerger`: `fun merge(current: List<Device>, updates: List<Device>): List<Device>`

- [ ] **Step 1: Viết các unit test thất bại trong `BarcodeAndSearchTest.kt` (gồm Review Focus #2)**

```kotlin
class BarcodeAndSearchTest {
    @Test fun findMatch_followsPriorityAnydeskThenIotThenMacThenImei() {
        val d1 = sampleDevice(mac = "AA1122334455", anydeskId = "1482930412", iotId = "SGL-QN-042", imeiSim = "864290051182")
        val d2 = sampleDevice(mac = "BB1122334455", anydeskId = "904112873", iotId = "1482930412", macIcs = "CC1122334455")
        assertEquals("AA1122334455", BarcodeMatcher.findMatch("148 293 0412", listOf(d2, d1))?.mac)
        assertEquals("AA1122334455", BarcodeMatcher.findMatch("sgl-qn-042", listOf(d1))?.mac)
        assertEquals("BB1122334455", BarcodeMatcher.findMatch("cc:11:22:33:44:55", listOf(d1, d2))?.mac)
        assertEquals("AA1122334455", BarcodeMatcher.findMatch("864290051182", listOf(d1))?.mac)
    }
    @Test fun findMatch_neverMatchesBlankDashOrPlaceholderFields() {
        val incomplete = sampleDevice(mac = "AA1122334455", anydeskId = "", iotId = "-", macIcs = "null", imeiSim = "-")
        assertNull(BarcodeMatcher.findMatch("", listOf(incomplete)))
        assertNull(BarcodeMatcher.findMatch("-", listOf(incomplete)))
        assertNull(BarcodeMatcher.findMatch("null", listOf(incomplete)))
    }
    @Test fun filter_matchesVietnameseWithoutAccentsStatusAndProject() {
        val list = listOf(
            sampleDevice(mac = "A1", project = "Quảng Nam - Tam Tiến", rawStatus = "offline", notes = "Thôn 3 mất điện"),
            sampleDevice(mac = "A2", project = "Đà Nẵng - Hòa Vang", rawStatus = "online", lastSeen = "2026-12-10T09:29:00Z")
        )
        val now = HeartbeatEvaluator.parseIsoEpochMs("2026-12-10T09:30:00Z")!!
        val res = DeviceSearchFilter.filter(list, query = "thon 3 mat dien", statusFilter = DeviceStatus.OFFLINE, projectFilter = "Quảng Nam - Tam Tiến", nowEpochMs = now)
        assertEquals(listOf("A1"), res.map { it.mac })
    }
    @Test fun summarizeByProject_sortsMostOfflineFirstAndComputesTotals() {
        val now = HeartbeatEvaluator.parseIsoEpochMs("2026-12-10T09:30:00Z")!!
        val list = listOf(
            sampleDevice(mac = "1", project = "Đà Nẵng", rawStatus = "online", lastSeen = "2026-12-10T09:29:00Z"),
            sampleDevice(mac = "2", project = "Quảng Nam", rawStatus = "offline"),
            sampleDevice(mac = "3", project = "Quảng Nam", rawStatus = "busy")
        )
        val projects = ProjectHealthAggregator.summarizeByProject(list, now)
        assertEquals(listOf("Quảng Nam", "Đà Nẵng"), projects.map { it.project })
        assertEquals(1, projects.first().offline)
        assertEquals(1, projects.first().busy)
    }
    @Test fun merge_upsertsByNormalizedMacWithoutDuplicates() {
        val merged = DeviceDeltaMerger.merge(
            listOf(sampleDevice(mac = "AA:BB:CC:DD:EE:FF", notes = "old")),
            listOf(sampleDevice(mac = "aabbccddeeff", notes = "new"))
        )
        assertEquals(1, merged.size)
        assertEquals("new", merged.first().notes)
    }
}
```

- [ ] **Step 2: Chạy test xác nhận FAIL**

Run: `cd d:\Code\AndroidProject\android_mobile; .\gradlew.bat :app:testDebugUnitTest --tests "com.sgl.mobile.domain.BarcodeAndSearchTest"`
Expected: FAIL.

- [ ] **Step 3: Cài đặt 4 lớp thuần Kotlin trong `domain/`**

- `BarcodeMatcher.findMatch`: Chạy 4 vòng lặp tuần tự theo thứ tự ưu tiên trên spec (`anydesk_id` → `iot_id` → `mac`/`mac_ics` → `imei_sim`); chỉ so khớp khi cả chuỗi đầu vào sau chuẩn hóa và trường trên `Device` đều vượt qua `SglNormalizer.hasValidValue(...)` (riêng `anydesk_id` đòi hỏi chuỗi chữ số không rỗng và không chứa toàn số 0).
- `ProjectHealthAggregator.summarizeByProject`: Nhóm theo `project.ifBlank { "Kho thiết bị" }`, sắp xếp giảm dần theo `offline`, sau đó giảm dần theo `total`, cuối cùng theo bảng chữ cái tên dự án.
- `DeviceDeltaMerger.merge`: Dùng `LinkedHashMap<String, Device>` theo khóa `SglNormalizer.normalizeMac(mac)` để giữ thứ tự gốc và cập nhật tại chỗ.

- [ ] **Step 4: Chạy test xác nhận PASS và commit**

Run: `cd d:\Code\AndroidProject\android_mobile; .\gradlew.bat :app:testDebugUnitTest --tests "com.sgl.mobile.domain.BarcodeAndSearchTest"`
Expected: PASS.

```powershell
git add android_mobile/app/src
git commit -m "feat(mobile): add barcode matcher, search filter, health aggregator, and delta merger"
```

---

### Task 3: `SglApiClient`, `ApiResult` & `CmsIotInterpreter`

**Files:**
- Create: `android_mobile/app/src/main/java/com/sgl/mobile/data/ApiResult.kt`
- Create: `android_mobile/app/src/main/java/com/sgl/mobile/data/SglApiClient.kt`
- Create: `android_mobile/app/src/main/java/com/sgl/mobile/domain/CmsIotInterpreter.kt`
- Test: `android_mobile/app/src/test/java/com/sgl/mobile/data/SglApiClientAndCmsTest.kt` (thêm `testImplementation("com.squareup.okhttp3:mockwebserver:4.12.0")` trong `app/build.gradle.kts`)

**Interfaces:**
- Consumes: `Device`, `SglUser`, `AuthSession`, `CmsIotStatus`, `CmsIotTone` (Task 1)
- Produces:
  - `sealed interface ApiResult<out T>` (`Success(val data: T)`, `Unauthorized(val message: String)`, `Forbidden(val message: String)`, `NetworkError(val message: String)`, `ApiError(val code: String, val message: String)`)
  - `data class LoginResponse(val session: AuthSession)`
  - `data class DevicesSnapshot(val serverTime: String, val devices: List<Device>)`
  - `data class DeltaUpdatesResponse(val serverTime: String, val nextCursor: String, val devices: List<Device>)`
  - `class SglApiClient(private val supabaseUrl: String, private val supabaseApiKey: String, private val gasUrl: String, private val httpClient: OkHttpClient)`:
    - `suspend fun login(username: String, password: String, remember: Boolean): ApiResult<LoginResponse>`
    - `suspend fun logout(authToken: String)`
    - `suspend fun getDevices(authToken: String): ApiResult<DevicesSnapshot>`
    - `suspend fun getDeviceUpdates(authToken: String, since: String): ApiResult<DeltaUpdatesResponse>`
    - `suspend fun getIotStatus(authToken: String, iotId: String, force: Boolean): ApiResult<CmsIotStatus>`
  - `object CmsIotInterpreter`: `fun interpret(iotId: String, jsonText: String): CmsIotStatus`

- [ ] **Step 1: Thêm `mockwebserver:4.12.0` vào `app/build.gradle.kts` và viết unit test thất bại trong `SglApiClientAndCmsTest.kt` (gồm Review Focus #3)**

```kotlin
class SglApiClientAndCmsTest {
    @Test fun login_wrapsPayloadAndParsesSessionPermissionsAndProjects() = runTest {
        // Enqueue login ok JSON, verify request path, apikey header, {"payload":{"action":"login",...}},
        // and verify returned AuthSession.user.permissions & allowedProjects
    }
    @Test fun getDevices_returnsUnauthorizedVsForbiddenDistinctly() = runTest {
        // Test code == "UNAUTHORIZED" -> ApiResult.Unauthorized
        // Test code == "FORBIDDEN" -> ApiResult.Forbidden
    }
    @Test fun getDeviceUpdates_parsesNextCursorAndDevices() = runTest {
        // Enqueue {"status":"ok","next_cursor":"2026-12-10T02:30:05Z","devices":[...]}
        // Assert nextCursor == "2026-12-10T02:30:05Z" and devices.size == 1
    }
    @Test fun getIotStatus_mapsAllCmsStatusesAndHandlesHtmlOrConfiguredFalse() = runTest {
        // status=1 -> ONLINE ("CMS IoT: Online")
        // status=2 -> WARNING ("CMS IoT: Cảnh báo")
        // status=3 -> ERROR ("CMS IoT: Lỗi / Alarm")
        // configured=false -> NEUTRAL ("CMS chưa cấu hình")
        // HTML 500 error page from GAS -> ApiError/NetworkError without throwing JSONException
    }
}
```

- [ ] **Step 2: Chạy test xác nhận FAIL**

Run: `cd d:\Code\AndroidProject\android_mobile; .\gradlew.bat :app:testDebugUnitTest --tests "com.sgl.mobile.data.SglApiClientAndCmsTest"`
Expected: FAIL.

- [ ] **Step 3: Cài đặt `ApiResult.kt`, `CmsIotInterpreter.kt`, `SglApiClient.kt`**

- Mọi hàm network chạy trên `Dispatchers.IO`, bọc body Supabase vào `JSONObject().put("payload", ...)` kèm header `apikey`. Timeout: Supabase client `15s`, GAS client (`newBuilder().callTimeout(25, TimeUnit.SECONDS).followRedirects(true)`).
- Khi đọc phản hồi không phải JSON (ví dụ trang HTML lỗi 502/500 từ GAS), bắt `JSONException` trả về `ApiResult.ApiError("INVALID_JSON", ...)` thay vì throw exception.
- `CmsIotInterpreter.interpret` ánh xạ đúng quy tắc `interpretCmsIotStatus` từ `web/app.js` (mục 5.2 của spec).

- [ ] **Step 4: Chạy test xác nhận PASS và commit**

Run: `cd d:\Code\AndroidProject\android_mobile; .\gradlew.bat :app:testDebugUnitTest --tests "com.sgl.mobile.data.SglApiClientAndCmsTest"`
Expected: PASS.

```powershell
git add android_mobile/app
git commit -m "feat(mobile): implement SglApiClient and CmsIotInterpreter with MockWebServer tests"
```

---

### Task 4: Persistence (`EncryptedSessionStore`, `DeviceCacheStore`, `RecentScanStore`, `ThemePreferenceStore`) & `SglRepository`

**Files:**
- Create: `android_mobile/app/src/main/java/com/sgl/mobile/data/SessionStore.kt`
- Create: `android_mobile/app/src/main/java/com/sgl/mobile/data/EncryptedSessionStore.kt`
- Create: `android_mobile/app/src/main/java/com/sgl/mobile/data/DeviceCacheStore.kt`
- Create: `android_mobile/app/src/main/java/com/sgl/mobile/data/RecentScanStore.kt`
- Create: `android_mobile/app/src/main/java/com/sgl/mobile/data/ThemePreferenceStore.kt`
- Create: `android_mobile/app/src/main/java/com/sgl/mobile/data/SglRepository.kt`
- Test: `android_mobile/app/src/test/java/com/sgl/mobile/data/SglRepositoryAndCacheTest.kt`

**Interfaces:**
- Consumes: `SglApiClient`, `ApiResult`, `Device`, `AuthSession`, `RecentScanEntry`, `DeviceDeltaMerger` (Tasks 1–3)
- Produces:
  - `interface SessionStore { fun load(): AuthSession?; fun save(session: AuthSession, remember: Boolean); fun clear() }`
  - `interface StringCipher { fun encrypt(plain: String): String; fun decrypt(cipher: String): String }` (Android Keystore `AES/GCM/NoPadding` cho runtime; fake/pass-through hoặc JVM cipher cho unit test)
  - `data class CachedDeviceSnapshot(val devices: List<Device>, val serverTime: String, val deltaCursor: String, val syncedAtLocalMs: Long)`
  - `class DeviceCacheStore(private val cacheFile: File)` (`load(): CachedDeviceSnapshot?`, `save(snapshot: CachedDeviceSnapshot)`, `clear()`)
  - `class RecentScanStore(private val file: File, private val maxEntries: Int = 8)` (`load(): List<RecentScanEntry>`, `record(device: Device)`, `clear()`)
  - `class ThemePreferenceStore(private val prefs: SharedPreferences)` (`isDarkTheme(): Boolean`, `setDarkTheme(isDark: Boolean)`)
  - `data class DeviceStateSnapshot(val devices: List<Device>, val syncedAtLocalMs: Long?, val isOfflineStale: Boolean, val lastError: String? = null)`
  - `class SglRepository(api, sessionStore, cacheStore, recentScanStore, clock)`:
    - `val devicesState: StateFlow<DeviceStateSnapshot>`
    - `val currentSession: StateFlow<AuthSession?>`
    - `val recentScans: StateFlow<List<RecentScanEntry>>`
    - `val unauthorizedEvents: Flow<String>` (emit khi `ApiResult.Unauthorized` xảy ra)
    - `suspend fun login(username: String, password: String, remember: Boolean): ApiResult<AuthSession>`
    - `suspend fun logout()`
    - `suspend fun loadInitialFromCacheAndRefresh(): ApiResult<Unit>`
    - `suspend fun refreshFull(): ApiResult<Unit>`
    - `suspend fun syncDelta(): ApiResult<Unit>`
    - `suspend fun fetchCmsIotStatus(iotId: String, force: Boolean): ApiResult<CmsIotStatus>`
    - `fun recordRecentView(device: Device)`

- [ ] **Step 1: Viết các unit test thất bại trong `SglRepositoryAndCacheTest.kt` (gồm Review Focus #3 & #4)**

```kotlin
class SglRepositoryAndCacheTest {
    @Test fun login_rejectsUserWithoutDevicesViewPermission() = runTest {
        // Fake API returns session without "devices.view" -> returns Forbidden, sessionStore remains null
    }
    @Test fun loadInitial_emitsCachedDevicesWithOfflineFlagWhenNetworkFails() = runTest {
        // Cache file already has 2 devices; API returns NetworkError ->
        // devicesState emits 2 devices, isOfflineStale == true, syncedAtLocalMs != null
    }
    @Test fun syncDelta_mergesUpdatesAndDoesNotLogoutOnForbidden() = runTest {
        // API returns ApiResult.Forbidden -> currentSession stays non-null, unauthorizedEvents not emitted
    }
    @Test fun anyApiUnauthorized_clearsSessionAndCacheAndEmitsUnauthorizedEvent() = runTest {
        // API returns ApiResult.Unauthorized -> sessionStore.load() == null, cacheStore.load() == null, unauthorizedEvents emits
    }
    @Test fun recentScanStore_capsAt8EntriesAndMovesNewestToFront() {
        val store = RecentScanStore(tempFolder.newFile(), maxEntries = 8)
        repeat(10) { i -> store.record(sampleDevice(mac = "MAC$i", anydeskId = "10000000$i")) }
        val entries = store.load()
        assertEquals(8, entries.size)
        assertEquals("MAC9", entries.first().mac)
    }
}
```

- [ ] **Step 2: Chạy test xác nhận FAIL**

Run: `cd d:\Code\AndroidProject\android_mobile; .\gradlew.bat :app:testDebugUnitTest --tests "com.sgl.mobile.data.SglRepositoryAndCacheTest"`
Expected: FAIL.

- [ ] **Step 3: Cài đặt các Store và `SglRepository`**

- `EncryptedSessionStore`: Sử dụng `AndroidKeyStore` khóa `AES/GCM/NoPadding` (256-bit) mã hóa JSON `AuthSession` (chỉ token + user metadata, không có password) lưu vào `SharedPreferences`; nếu `remember == false`, vẫn giữ trong phiên chạy và hết hạn khi `expires_at` qua hoặc khi xóa phiên. Nếu giải mã thất bại (ví dụ đổi keystore), trả `null` an toàn và xóa khóa lỗi.
- `DeviceCacheStore`: Ghi nguyên tử (ghi file tạm rồi rename) tránh hỏng JSON khi tắt app đột ngột.
- `SglRepository`: Kiểm tra `user.permissions.contains("devices.view")` ngay trong `login()`, và kiểm tra `user.permissions.contains("devices.check_iot")` trước khi gọi `api.getIotStatus` (nếu thiếu quyền trả ngay `ApiResult.Forbidden` mà không làm mất phiên).

- [ ] **Step 4: Chạy test xác nhận PASS và commit**

Run: `cd d:\Code\AndroidProject\android_mobile; .\gradlew.bat :app:testDebugUnitTest --tests "com.sgl.mobile.data.SglRepositoryAndCacheTest"`
Expected: PASS.

```powershell
git add android_mobile/app
git commit -m "feat(mobile): add encrypted session store, offline cache, and SglRepository"
```

---

### Task 5: `ui-ux-pro-max` Theme, Layout A Navigation Shell & `LoginScreen`

**Files:**
- Create: `android_mobile/app/src/main/res/drawable/ic_sgl_wave.xml` (vector icon logo sóng SGL từ SVG trong `web/index.html`)
- Create: `android_mobile/app/src/main/java/com/sgl/mobile/ui/theme/SglColors.kt`
- Create: `android_mobile/app/src/main/java/com/sgl/mobile/ui/theme/SglTypography.kt`
- Create: `android_mobile/app/src/main/java/com/sgl/mobile/ui/theme/SglTheme.kt`
- Create: `android_mobile/app/src/main/java/com/sgl/mobile/ui/navigation/SglRoutes.kt`
- Create: `android_mobile/app/src/main/java/com/sgl/mobile/ui/navigation/NavEvent.kt`
- Create: `android_mobile/app/src/main/java/com/sgl/mobile/ui/login/LoginViewModel.kt`
- Create: `android_mobile/app/src/main/java/com/sgl/mobile/ui/login/LoginScreen.kt`
- Create: `android_mobile/app/src/main/java/com/sgl/mobile/ui/navigation/SglMainShell.kt` (placeholder cho 3 màn hình đích của Task 6 & 7 để biên dịch thông suốt)
- Create: `android_mobile/app/src/main/java/com/sgl/mobile/AppContainer.kt`
- Create: `android_mobile/app/src/main/java/com/sgl/mobile/SglMobileApp.kt`
- Create: `android_mobile/app/src/main/java/com/sgl/mobile/MainActivity.kt`
- Test: `android_mobile/app/src/test/java/com/sgl/mobile/ui/LoginAndShellViewModelTest.kt`

**Interfaces:**
- Consumes: `SglRepository`, `ThemePreferenceStore` (Task 4)
- Produces:
  - `SglTheme(darkTheme: Boolean, content: @Composable () -> Unit)` + `LocalSglPalette` (chứa toàn bộ màu semantic Dark/Light từ Global Constraints) + `SglMonoTextStyle` (`fontFeatureSettings = "tnum"`)
  - `sealed interface SglRoute { data object Login; data object Dashboard; data object Scanner; data object Lookup; data class BoxDetail(val mac: String) }`
  - `sealed interface NavEvent { data object OpenScanner; data class OpenLookup(val status: DeviceStatus? = null, val project: String? = null, val initialQuery: String = "", val focusSearch: Boolean = false); data class OpenBoxDetail(val mac: String); data object NavigateBack; data object ReturnToLogin }`
  - `class LoginViewModel(private val repository: SglRepository)` với `uiState: StateFlow<LoginUiState>` và `events: Flow<NavEvent>` (`Channel` + `receiveAsFlow()`)

- [ ] **Step 1: Viết unit test cho `LoginViewModel` trong `LoginAndShellViewModelTest.kt`**

```kotlin
class LoginAndShellViewModelTest {
    @Test fun submit_withBlankFieldsShowsValidationErrorWithoutCallingApi() {
        vm.onUsernameChange("")
        vm.submit()
        assertNotNull(vm.uiState.value.errorMessage)
        assertEquals(0, fakeApi.loginCalls)
    }
    @Test fun submit_successEmitsSingleNavigationEventViaChannel() = runTest {
        vm.onUsernameChange("admin"); vm.onPasswordChange("secret"); vm.submit()
        assertEquals(0, fakeApi.lastErrorCount)
        assertTrue(vm.events.first() !is NavEvent.ReturnToLogin)
    }
    @Test fun submit_invalidCredentialsShowsInlineErrorAndKeepsUsername() = runTest {
        fakeApi.nextLoginResult = ApiResult.ApiError("INVALID_CREDENTIALS", "Sai tài khoản")
        vm.onUsernameChange("kythuat"); vm.onPasswordChange("wrong"); vm.submit()
        assertEquals("kythuat", vm.uiState.value.username)
        assertEquals("Sai tài khoản", vm.uiState.value.errorMessage)
    }
}
```

- [ ] **Step 2: Chạy test xác nhận FAIL**

Run: `cd d:\Code\AndroidProject\android_mobile; .\gradlew.bat :app:testDebugUnitTest --tests "com.sgl.mobile.ui.LoginAndShellViewModelTest"`
Expected: FAIL.

- [ ] **Step 3: Cài đặt Theme (`ui-ux-pro-max`), `LoginScreen` & `SglMainShell`**

- `SglColors.kt` & `SglTheme.kt`: Đúng từng mã hex Dark/Light trong Global Constraints; mặc định Dark Mode, nút đổi theme cập nhật ngay qua `ThemePreferenceStore`.
- `SglTypography.kt`: Sử dụng `Inter` / `JetBrains Mono` (bundle font `.ttf` hoặc Google Fonts provider với fallback `FontFamily.SansSerif` / `FontFamily.Monospace`), `fontFeatureSettings = "tnum"` cho số liệu và mã định danh.
- `LoginScreen.kt`: Logo vector `ic_sgl_wave.xml`, `Tên đăng nhập`, `Mật khẩu bảo mật` có nút hiện/ẩn >= `48dp`, Checkbox `Ghi nhớ đăng nhập (7 ngày)` mặc định `true`, nút Đăng nhập cao `52dp` (>= `48dp`), thông báo lỗi inline, hỗ trợ `imePadding()` + `WindowInsets`.
- `SglMainShell.kt`: Thanh điều hướng dưới Bố cục A (`Tổng quan` · nút nổi `[Quét tem]` màu Emerald `56dp × 48dp` ở giữa · `Tra cứu`), thu thập `NavEvent` trên `Dispatchers.Main.immediate`.

- [ ] **Step 4: Chạy test và build debug kiểm tra compile**

Run: `cd d:\Code\AndroidProject\android_mobile; .\gradlew.bat :app:testDebugUnitTest :app:assembleDebug`
Expected: PASS & `BUILD SUCCESSFUL`.

- [ ] **Step 5: Commit**

```powershell
git add android_mobile/app
git commit -m "feat(mobile): add ui-ux-pro-max theme, LoginScreen, and Layout A navigation shell"
```

---

### Task 6: `DashboardScreen`, `LookupScreen` & `BoxDetailScreen` (Read-Only + Lifecycle Delta Sync)

**Files:**
- Create: `android_mobile/app/src/main/java/com/sgl/mobile/ui/dashboard/DashboardViewModel.kt`
- Create: `android_mobile/app/src/main/java/com/sgl/mobile/ui/dashboard/DashboardScreen.kt`
- Create: `android_mobile/app/src/main/java/com/sgl/mobile/ui/lookup/LookupViewModel.kt`
- Create: `android_mobile/app/src/main/java/com/sgl/mobile/ui/lookup/LookupScreen.kt`
- Create: `android_mobile/app/src/main/java/com/sgl/mobile/ui/detail/BoxDetailViewModel.kt`
- Create: `android_mobile/app/src/main/java/com/sgl/mobile/ui/detail/BoxDetailScreen.kt`
- Modify: `android_mobile/app/src/main/java/com/sgl/mobile/ui/navigation/SglMainShell.kt` (nối 3 màn hình thật + vòng đời `ON_START`/`ON_STOP` cho polling 10s và full refresh sau > 2 phút)
- Test: `android_mobile/app/src/test/java/com/sgl/mobile/ui/DashboardLookupDetailViewModelTest.kt`

**Interfaces:**
- Consumes: `SglRepository`, `ProjectHealthAggregator`, `DeviceSearchFilter`, `HeartbeatEvaluator`, `SglNormalizer`, `NavEvent` (Tasks 1–5)
- Produces:
  - `class DashboardViewModel(private val repository: SglRepository)` (`uiState`, `events: Flow<NavEvent>`, `onRefresh()`, `onLogout()`, `onLifecycleResume(pausedDurationMs: Long)`)
  - `class LookupViewModel(private val repository: SglRepository)` (`uiState`, `applyPreset(status, project, query)`, `onQueryChange(q)`, `onStatusSelect(s)`, `onProjectSelect(p)`)
  - `class BoxDetailViewModel(private val mac: String, private val repository: SglRepository)` (`uiState`, `loadCmsIot(force: Boolean)`, `onRefreshDevice()`)

- [ ] **Step 1: Viết các unit test thất bại trong `DashboardLookupDetailViewModelTest.kt` (gồm Review Focus #4)**

```kotlin
class DashboardLookupDetailViewModelTest {
    @Test fun dashboard_triggersFullRefreshWhenResumedAfterMoreThan2Minutes() = runTest {
        // pausedDurationMs = 121_000L -> repository.refreshFull() called instead of syncDelta() only
        assertEquals(1, fakeRepo.refreshFullCalls)
    }
    @Test fun lookup_applyPresetFiltersImmediatelyByStatusAndProject() = runTest {
        vm.applyPreset(status = DeviceStatus.OFFLINE, project = "Quảng Nam", query = "")
        assertEquals(DeviceStatus.OFFLINE, vm.uiState.value.statusFilter)
        assertEquals("Quảng Nam", vm.uiState.value.projectFilter)
        assertTrue(vm.uiState.value.filteredDevices.all { it.project == "Quảng Nam" })
    }
    @Test fun boxDetail_autoChecksCmsIotOnlyWhenPermittedAndValidIotId() = runTest {
        // With devices.check_iot + iotId="SGL-QN-042" -> calls fetchCmsIotStatus(force=false)
        // Without devices.check_iot -> does not call GAS API, shows permission hint
    }
    @Test fun boxDetail_copyValueForAnydeskStripsSpacesWhileDisplayIsGrouped() {
        assertEquals("1 482 930 412", SglNormalizer.formatAnydeskGrouped("1482930412"))
        assertEquals("1482930412", SglNormalizer.normalizeAnydeskDigits("1 482 930 412"))
    }
}
```

- [ ] **Step 2: Chạy test xác nhận FAIL**

Run: `cd d:\Code\AndroidProject\android_mobile; .\gradlew.bat :app:testDebugUnitTest --tests "com.sgl.mobile.ui.DashboardLookupDetailViewModelTest"`
Expected: FAIL.

- [ ] **Step 3: Cài đặt 3 màn hình và nối vào `SglMainShell`**

- **`DashboardScreen`:** TopBar (`SGL Cloud`, chấm đồng bộ xanh / banner ngoại tuyến `Dữ liệu lưu lúc HH:mm`, nút đổi Dark/Light >= `48dp`, nút Làm mới, nút Đăng xuất kèm `AlertDialog` xác nhận); `PullToRefreshBox`; Hero Health Card (`Online / Tổng`, `%`, thanh progress 3 đoạn); 3 ô lọc `Online` / `Busy` / `Offline` chạm để nhảy sang Tab `Tra cứu`; `LazyColumn` sức khỏe theo dự án chạm để lọc theo dự án đó.
- **`LookupScreen`:** `rememberSaveable` cho query/filter; ô tìm kiếm dính trên đầu có nút xóa `48dp`; hàng chip lọc trạng thái + menu/chip chọn dự án; `LazyColumn` các card Box gọn nhẹ chạm vào mở `BoxDetailScreen`.
- **`BoxDetailScreen`:** Header có nút Back `48dp`, badge `CHỈ XEM`, nút Làm mới `48dp`; Status Banner (`ONLINE`/`BUSY`/`OFFLINE` + `last_seen` tương đối & giờ VN + pill `CMS IoT` chạm để `force=true`); Khối định danh `JetBrains Mono` (`AnyDesk ID`, `IoT ID`, `MAC`, `MAC ICS`) mỗi dòng cao >= `48dp` kèm nút Copy `48dp` + `Snackbar`; Lưới 2 cột thông số; Khối Ghi chú; **không có bất kỳ nút sửa/xóa nào**.
- **Lifecycle Polling trong `SglMainShell`:** `RepeatOnLifecycle(Lifecycle.State.STARTED)` chạy `syncDelta()` mỗi `10_000ms` (tự động dừng khi `ON_STOP`), ghi nhận timestamp `ON_STOP` để nếu `ON_START` quay lại sau `> 120_000ms` gọi `refreshFull()`.

- [ ] **Step 4: Chạy test và `assembleDebug` xác nhận PASS**

Run: `cd d:\Code\AndroidProject\android_mobile; .\gradlew.bat :app:testDebugUnitTest :app:assembleDebug`
Expected: PASS & `BUILD SUCCESSFUL`.

- [ ] **Step 5: Commit**

```powershell
git add android_mobile/app
git commit -m "feat(mobile): add Dashboard, Lookup, and Read-Only BoxDetail screens with lifecycle sync"
```

---

### Task 7: `ScannerScreen` (CameraX + ML Kit 15×40mm), Launcher Icon, Build Verification & `AGENTS.md` Update

**Files:**
- Create: `android_mobile/app/src/main/java/com/sgl/mobile/ui/scanner/BarcodeFrameAnalyzer.kt`
- Create: `android_mobile/app/src/main/java/com/sgl/mobile/ui/scanner/ScannerViewModel.kt`
- Create: `android_mobile/app/src/main/java/com/sgl/mobile/ui/scanner/ScannerScreen.kt`
- Create: `android_mobile/app/src/main/res/drawable/ic_launcher_foreground.xml`, `android_mobile/app/src/main/res/mipmap-anydpi-v26/ic_launcher.xml`, `android_mobile/app/src/main/res/mipmap-anydpi-v26/ic_launcher_round.xml`
- Modify: `android_mobile/app/src/main/java/com/sgl/mobile/ui/navigation/SglMainShell.kt` (nối `ScannerScreen`)
- Modify: `AGENTS.md` (thêm 1 dòng `android_mobile/` vào bản đồ thư mục trọng yếu + lệnh build/test nhanh)
- Test: `android_mobile/app/src/test/java/com/sgl/mobile/ui/ScannerViewModelTest.kt`

**Interfaces:**
- Consumes: `SglRepository`, `BarcodeMatcher`, `NavEvent` (Tasks 2, 4, 5)
- Produces:
  - `class ScannerViewModel(private val repository: SglRepository, private val clockMs: () -> Long)` (`uiState`, `events: Flow<NavEvent>`, `onBarcodeDetected(raw: String)`, `dismissNotFound()`, `toggleFlash()`)
  - `class BarcodeFrameAnalyzer(...) : ImageAnalysis.Analyzer` (ML Kit `FORMAT_CODE_128`, `FORMAT_QR_CODE`, `FORMAT_CODE_39`, `FORMAT_EAN_13`, lọc mã ưu tiên nằm trong vùng khung ngắm 2.5:1)

- [ ] **Step 1: Viết các unit test thất bại trong `ScannerViewModelTest.kt` (gồm Review Focus #5)**

```kotlin
class ScannerViewModelTest {
    @Test fun onBarcodeDetected_matchesCacheOpensDetailAndDebouncesWithin1500ms() = runTest {
        // Same code delivered twice within 500ms -> emits only 1 OpenBoxDetail event and records 1 recent scan
    }
    @Test fun onBarcodeDetected_cacheMissRefreshesOnceBeforeShowingNotFoundSheet() = runTest {
        // First lookup misses; refreshFull() loads missing box -> finds on retry and opens detail
        // If still missing after 1 refresh -> sets notFoundCode and does NOT trigger infinite refreshes
    }
}
```

- [ ] **Step 2: Chạy test xác nhận FAIL**

Run: `cd d:\Code\AndroidProject\android_mobile; .\gradlew.bat :app:testDebugUnitTest --tests "com.sgl.mobile.ui.ScannerViewModelTest"`
Expected: FAIL.

- [ ] **Step 3: Cài đặt `BarcodeFrameAnalyzer.kt`, `ScannerViewModel.kt`, `ScannerScreen.kt` và Adaptive Icon**

- `BarcodeFrameAnalyzer`: Cấu hình ML Kit `BarcodeScannerOptions` với `FORMAT_CODE_128`, `FORMAT_QR_CODE`, `FORMAT_CODE_39`, `FORMAT_EAN_13`; ưu tiên mã có `boundingBox` giao với vùng trung tâm (khung 2.5:1), luôn gọi `imageProxy.close()` trong `addOnCompleteListener`.
- `ScannerScreen`: Yêu cầu `Manifest.permission.CAMERA` qua `rememberLauncherForActivityResult`; nếu bị từ chối → hiện màn hình giải thích kèm nút **Mở Cài đặt** (`Settings.ACTION_APPLICATION_DETAILS_SETTINGS`, `48dp`) và nút **Tìm kiếm thủ công** (`48dp`). Khi có quyền → hiển thị `PreviewView` + lớp phủ tối có lỗ khung ngắm tỷ lệ `2.5:1` + đường laser Emerald, nút `Đóng` (`48dp`), nút `Đèn Flash` (`48dp`, điều khiển `camera.cameraControl.enableTorch(...)`), nút `Nhập tay`, dải chip **Vừa tra cứu gần đây** (tối đa 8 chip chạm mở thẳng `BoxDetailScreen`), rung `HapticFeedbackType.LongPress` khi khớp mã, và `ModalBottomSheet` khi không tìm thấy mã kèm nút `Tìm tay với mã này` & `Quét lại`.
- Adaptive Launcher Icon dùng vector `ic_sgl_wave` trên nền `#090D12`.

- [ ] **Step 4: Chạy toàn bộ test suite & build Debug + Release APK**

Run: `cd d:\Code\AndroidProject\android_mobile; .\gradlew.bat :app:testDebugUnitTest :app:assembleDebug :app:assembleRelease`
Expected: Tất cả unit tests PASS, tạo thành công APK tại `android_mobile/app/build/outputs/apk/debug/app-debug.apk` và `release/app-release-unsigned.apk` (hoặc `app-release.apk`).

- [ ] **Step 5: Cập nhật `AGENTS.md` và commit**

Thêm dòng `android_mobile/` vào bảng Mục 2 và lệnh test/build `android_mobile` vào Mục 4 của `AGENTS.md` (giữ dưới 150 dòng).

```powershell
git add android_mobile AGENTS.md
git commit -m "feat(mobile): add CameraX + ML Kit 15x40mm scanner, adaptive icon, and complete v1 APK"
```
