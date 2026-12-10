# Thiết Kế Ứng Dụng Android SGL Mobile (Chỉ Xem & Quét Tem)

- **Ngày lập:** 2026-12-10
- **Trạng thái:** Chờ phê duyệt (Draft for Approval)
- **Thư mục dự án:** `android_mobile/` (module Android độc lập, ngang hàng `android_agent/`)
- **Nền tảng mục tiêu:** Android (Kotlin + Jetpack Compose + Material 3 + CameraX + Google ML Kit)
- **Mockup tham chiếu:** `.superpowers/brainstorm/sgl-mobile-20261210/content/sgl-mobile-screens-v1.html`

---

## 1. Mục tiêu & Lý do (Intent & Why)

- **Người dùng mục tiêu:** Chủ hệ thống / Quản trị viên (`super_admin` hoặc bất kỳ tài khoản SGL nào có quyền `devices.view`), sử dụng trực tiếp trên điện thoại **Android** cá nhân khi đi kiểm tra ngoài thực địa hoặc tra cứu tại kho.
- **Vấn đề giải quyết:** Giao diện Web Command Center (`web/`) được thiết kế cho màn hình lớn với toàn bộ nghiệp vụ quản trị (OTA, Task Builder, phân quyền, in tem, xuất sheet ~6.000 dòng JS), bất tiện khi cần cầm điện thoại một tay ngoài hiện trường. Mỗi Android Box SGL đều dán sẵn **tem nhiệt 15×40mm** in mã vạch **Code 128 (`AnyDesk ID`)** kèm **`IoT ID`**. Người dùng cần mở app là thấy ngay sức khỏe toàn mạng, hoặc đưa camera vào tem để mở hồ sơ Box trong 1–2 giây.
- **Phạm vi v1 (Chỉ xem & tra cứu — Read-only):** Tuyệt đối không chứa bất kỳ thao tác ghi, sửa, xóa, gán dự án, chấm QA, in tem hay đẩy OTA nào để loại bỏ hoàn toàn rủi ro chạm nhầm khi đang di chuyển.

---

## 2. Goals, Non-Goals & Anti-Goals

### Goals
1. **Đăng nhập bằng tài khoản SGL hiện có:** Dùng chung hệ thống tài khoản RBAC trên Supabase (`sgl_webhook`), hỗ trợ ghi nhớ phiên đăng nhập 7 ngày.
2. **Dashboard sức khỏe gọn nhẹ:** Xem ngay tỷ lệ `Online / Busy / Offline` toàn mạng, lọc nhanh theo trạng thái, theo dõi sức khỏe từng dự án, tự động đồng bộ delta nhẹ khi app đang mở và hỗ trợ kéo để làm mới (pull-to-refresh).
3. **Quét tem 15×40mm tức thì:** Dùng CameraX + Google ML Kit đọc mã vạch Code 128 (`AnyDesk ID`) với khung ngắm ngang khớp tỷ lệ tem, có đèn Flash, rung phản hồi, nút chuyển nhập tay và chip lịch sử vừa tra cứu gần đây.
4. **Tra cứu & lọc thiết bị nhanh:** Tìm kiếm theo `AnyDesk ID`, `IoT ID`, `MAC`, `MAC ICS`, `IMEI SIM`, `Dự án`, `Ghi chú`, kết hợp lọc theo trạng thái và dự án.
5. **Hồ sơ Box (Chỉ xem):** Hiển thị trạng thái Heartbeat (ngưỡng 12 phút), trạng thái CMS SaigonIoT (khi tài khoản có quyền `devices.check_iot`), đầy đủ mã định danh kèm nút Copy 1 chạm, thông số phần mềm/phần cứng/QA/SIM và ghi chú kỹ thuật.

### Non-Goals (Ngoài phạm vi v1)
- Không có thao tác ghi/thay đổi dữ liệu: không sửa `iot_id`, không đổi `project`, không đánh dấu QA, không tạo/đẩy task OTA, không quản lý user, không in tem từ xa qua `web_server.py`, không mở app AnyDesk kèm tự động đăng nhập.
- Không hỗ trợ iOS (chỉ build APK Android).
- Không chạy dịch vụ nền / Push Notification khi tắt app.
- Không sửa đổi schema Supabase (`backend/supabase_schema.sql`) hay Google Apps Script (`backend/Code.gs`).

### Anti-Goals (Những lỗi khiến app thất bại dù kỹ thuật vẫn chạy)
- Quét mã vạch Code 128 cỡ nhỏ trên tem 15×40mm bị chậm, khó lấy nét gần hoặc bắt nhầm mã ngoài khung ngắm.
- Để sót bất kỳ nút chỉnh sửa/xóa nào trong hồ sơ thiết bị làm mất tính chất an toàn chỉ xem.
- Polling API liên tục khi app đã thu xuống nền gây hao pin và tốn dung lượng 4G.
- Hiển thị dữ liệu lưu cache khi mất mạng mà không báo rõ thời điểm đồng bộ cuối / trạng thái ngoại tuyến.

---

## 3. Ràng buộc kỹ thuật (Constraints)

- **Vị trí mã nguồn:** `android_mobile/` nằm ở thư mục gốc repo, độc lập hoàn toàn với `android_agent/` (`settings.gradle.kts` và `gradle/` riêng để không ảnh hưởng APK agent chạy trên Android Box).
- **Môi trường build sẵn có:** JDK 17, `ANDROID_HOME=C:\Android`, Gradle Kotlin DSL (`build.gradle.kts`, `gradle/libs.versions.toml`).
- **Thông số SDK:**
  - `applicationId = "com.sgl.mobile"`
  - `namespace = "com.sgl.mobile"`
  - Tên hiển thị: `SGL Mobile`
  - `compileSdk = 36`, `targetSdk = 36` (khớp môi trường SDK hiện có trên máy), `minSdk = 26` *(Quyết định kỹ thuật mặc định: Android 8.0+ đáp ứng tốt CameraX, Adaptive Icon, Android Keystore và điện thoại cá nhân hiện đại)*.
- **Bảo mật thông tin phiên:**
  - Tuyệt đối không lưu mật khẩu người dùng xuống đĩa.
  - `session_token` (`sgl_sess_...`) và thông tin user (`id`, `username`, `full_name`, `role`, `permissions`, `allowed_projects`, `expires_at`) được lưu mã hóa bằng `EncryptedSharedPreferences` (AndroidX Security Crypto / Android Keystore).
  - Không dùng `service_role` key trong app; chỉ dùng Publishable Key và các URL công khai giống `web/app.js` thông qua `BuildConfig`.
- **Quy chuẩn dữ liệu SGL bắt buộc:**
  - `mac` và `mac_ics` chuẩn hóa **12 ký tự HEX VIẾT HOA**, loại bỏ `:`, `-`, khoảng trắng.
  - `anydesk_id` chuẩn hóa chỉ giữ chữ số (`[^0-9]` bị loại bỏ) khi so khớp mã quét/tìm kiếm.
  - Phân biệt rõ mã lỗi API: `UNAUTHORIZED` → xóa phiên cục bộ, điều hướng về màn hình Login; `FORBIDDEN` → giữ nguyên phiên, hiện thông báo từ chối quyền.

---

## 4. Các phương án đã cân nhắc (Approaches)

| Phương án | Mô tả | Ưu điểm | Đánh đổi / Lý do chọn hoặc loại |
| :--- | :--- | :--- | :--- |
| **Phương án A (Đã chọn)** | **Native Android App** (Kotlin + Jetpack Compose + CameraX + ML Kit) | Tận dụng sẵn JDK 17 + `C:\Android` SDK; CameraX + ML Kit đọc Code 128 nhỏ 15×40mm cực nhanh, lấy nét cận cảnh & flash ổn định; giao diện 1 tay mượt và cache offline tốt | Cần cài lại file `.apk` khi cập nhật tính năng (phù hợp với 1 người dùng Android) |
| **Phương án A1** | **Tauri v2 Mobile** (Rust Core + WebView UI + Barcode Plugin) | Viết logic lõi bằng Rust, có thể dùng lại cho desktop Windows | Máy chưa cài Rust & Android NDK (~1.5–2 GB), tăng độ phức tạp chuỗi build không cần thiết cho app tra cứu |
| **Phương án B** | **Mobile PWA riêng** (`web/mobile/` trên GitHub Pages) | Cập nhật tức thì không cần cài APK, mở được trên iOS | Camera trên trình duyệt di động lấy nét gần chậm, đọc mã Code 128 cỡ nhỏ kém ổn định |
| **Phương án C** | **Responsive hóa `web/` hiện tại** | Không tạo thêm dự án mới | `web/app.js` (~6.000 dòng desktop admin) nặng khi tải qua 4G và vẫn vướng hạn chế camera trình duyệt |

**Kết luận:** Chọn **Phương án A** vì đáp ứng đúng trọng tâm tốc độ quét tem 15×40mm trên Android và tận dụng nguyên vẹn công cụ build sẵn có trên máy.

---

## 5. Hợp đồng API Backend (Read-Only Wire Contract)

Ứng dụng giao tiếp trực tiếp với backend hiện có — **không thay đổi backend**.

### 5.1. Endpoint & Headers
- **Supabase RPC:** `POST https://ecxzwxjalcifpiuskdty.supabase.co/rest/v1/rpc/sgl_webhook`
  - Headers: `Content-Type: application/json`, `apikey: sb_publishable_-GlsGNPcgUkdJQ9Bhmfn8g_a9f1Cd46`
  - Body luôn bọc trong `{"payload": { ... }}`
- **GAS Bridge (chỉ dùng cho CMS IoT):** `GET https://script.google.com/macros/s/AKfycbxqawYpW8SebK0EK21Cl7C2uw6vN3-Jr7vQIHSAbNxtwXA5H7c_lYRNhXuB7104P0NN/exec`

### 5.2. Các Action sử dụng
1. **`login`**
   - Request payload: `{"action":"login","username":"...","password":"...","remember":true,"user_agent":"SGLMobile/1.0 (Android)"}`
   - Thành công: `status == "ok"`, trả về `session_token`, `expires_at` (ISO-8601 UTC), `user` (`id`, `username`, `full_name`, `role`, `permissions[]`, `allowed_projects[]`).
   - Lưu ý RBAC: Nếu `user.permissions` không chứa `"devices.view"`, hiển thị thông báo tài khoản không có quyền xem thiết bị và không cho vào Dashboard.
   - Lỗi: `INVALID_CREDENTIALS`, `ACCOUNT_DISABLED`.

2. **`logout`**
   - Request payload: `{"action":"logout","auth_token":"<session_token>"}` (gọi best-effort timeout ngắn khi bấm Đăng xuất, sau đó luôn xóa phiên cục bộ).

3. **`get_devices` (Full Sync)**
   - Request payload: `{"action":"get_devices","auth_token":"<session_token>"}`
   - Thành công: `status == "ok"`, `server_time` (ISO-8601 UTC), `devices[]` gồm:
     `mac`, `anydesk_id`, `project`, `software`, `mac_ics`, `iot_id`, `imei_sim`, `status` (`"online"` | `"busy"` | `"offline"`), `last_seen`, `app_version`, `storage_mb`, `task_id`, `notes`, `qa_date`.
   - Server tự lọc sẵn theo `allowed_projects` của user.
   - Timeout đề xuất: `15s`.

4. **`get_device_updates` (Delta Sync khi app ở foreground)**
   - Request payload: `{"action":"get_device_updates","auth_token":"<session_token>","since":"<next_cursor hoặc server_time>"}`
   - Thành công: `status == "ok"`, `server_time`, `next_cursor`, `devices[]` (có thêm `updated_at`, tối đa 200 bản ghi). Hợp nhất (upsert) vào danh sách hiện tại theo khóa `mac` đã chuẩn hóa.
   - **Vòng đời đồng bộ:**
     - Chỉ chạy định kỳ mỗi **10 giây** khi app đang ở trạng thái hiển thị (`Lifecycle.State.STARTED`). Dừng ngay khi app ẩn xuống nền (`ON_STOP`).
     - Khi quay lại foreground sau hơn **2 phút**, hoặc sau mỗi **60 giây** chạy delta, app tính lại trạng thái `online` / `offline` cục bộ theo `last_seen` (ngưỡng **12 phút**, trừ khi `status == "busy"`) và thực hiện full `get_devices` khi vừa mở lại app từ background > 2 phút để phản ánh chính xác thiết bị vừa chuyển `offline` hoặc bị xóa khỏi DB.

5. **`get_iot_statuses` (Kiểm tra CMS SaigonIoT tại Hồ sơ Box)**
   - Điều kiện gọi: `user.permissions` chứa `"devices.check_iot"` **và** `iot_id` hợp lệ (khác rỗng, khác `"-"`, không phải `"null"`/`"undefined"`). Nếu không có quyền, ẩn hoặc hiển thị ghi chú nhẹ *"Không có quyền kiểm tra CMS IoT"*.
   - Request: `GET <GAS_URL>?action=get_iot_statuses&ids=<url_encoded_iot_id>&force=<true|false>&auth_token=<session_token>` (timeout `25s`, bám redirect GAS).
   - **Quy tắc hiển thị (khớp `interpretCmsIotStatus` trong `web/app.js`):**
     - `configured == false` → `"CMS chưa cấu hình"` (Neutral)
     - Không có trong `items` / `_notFound == true` → `"Không thấy trên CMS"` (Neutral/Red)
     - `status == 1` hoặc (`status == 0 && android_status == 1`) → `"CMS IoT: Online"` (Cyan/Emerald)
     - `status == 2` → `"CMS IoT: Cảnh báo"` (Amber)
     - `status == 3 || status == 4` → `"CMS IoT: Lỗi / Alarm"` (Red)
     - Các giá trị khác → `"CMS IoT: Offline"` (Red)

---

## 6. Thiết kế Giao diện & Trải nghiệm (UI/UX Pro Max — Bố cục A)

### 6.1. Điều hướng tổng thể (Bố cục A)
- **Màn hình ngoài phiên:** `LoginScreen`.
- **Cấu trúc sau đăng nhập:** Thanh điều hướng dưới (`NavigationBar`) 3 mục nằm trong tầm ngón cái:
  1. **`Tổng quan`** (`DashboardScreen`)
  2. **`[Quét tem]`** — nút nổi màu Emerald ở giữa (`52dp × 44dp+`, vùng chạm >= `48dp`), mở `ScannerScreen`
  3. **`Tra cứu`** (`LookupScreen`)
- **Màn hình chi tiết:** `BoxDetailScreen` đẩy lên trên (ẩn bottom bar, có nút Back >= `48dp` và nhãn `CHỈ XEM`).
- **Kiến trúc điều hướng:** Event-based Navigation (`Channel<NavEvent>` + `receiveAsFlow()` thu thập trên `Dispatchers.Main.immediate`) để không lặp sự kiện điều hướng khi xoay màn hình hoặc recomposition.

### 6.2. Hệ thống Token màu sắc, Typography & Quy chuẩn chạm
- **Chế độ mặc định & Chuyển đổi nhanh:** Mặc định **Dark Mode** (dịu mắt, dễ đọc ban đêm và tiết kiệm pin OLED), có nút chuyển nhanh sang **Light Mode** ngay trên TopBar của Dashboard để dễ nhìn khi đứng dưới trời nắng gắt. Trạng thái theme được lưu bền vững.
- **Bảng màu đồng bộ SGL Web v2:**

| Token | Dark Mode (Mặc định) | Light Mode | Mục đích |
| :--- | :--- | :--- | :--- |
| `BackgroundBase` | `#090D12` | `#F4F7FA` | Nền chính toàn app |
| `SurfaceCard` | `#111822` | `#FFFFFF` | Card, TopBar, BottomBar |
| `SurfaceElevated` | `#17202E` | `#F1F5F9` | Chip, nền nút phụ |
| `BorderSubtle` | `#1E293B` | `#E2E8F0` | Viền card, phân tách dòng |
| `TextPrimary` | `#F1F5F9` | `#0F172A` | Tiêu đề, mã ID chính |
| `TextSecondary` | `#94A3B8` | `#475569` | Nhãn phụ, tên dự án |
| `StatusOnline` | `#10B981` (text `#34D399`) | `#059669` (text `#047857`) | Online, CTA Quét, nút Đăng nhập |
| `StatusCms` | `#06B6D4` (text `#22D3EE`) | `#0284C7` (text `#0369A1`) | Nhãn CMS IoT, liên kết lọc |
| `StatusBusy` | `#F59E0B` (text `#FBBF24`) | `#D97706` (text `#B45309`) | Trạng thái Busy, Cảnh báo |
| `StatusOffline` | `#EF4444` (text `#F87171`) | `#DC2626` (text `#B91C1C`) | Trạng thái Offline, Lỗi |

- **Typography:**
  - Chữ giao diện: `Inter` (Regular, Medium, SemiBold, Bold).
  - Mã định danh & số liệu (`AnyDesk ID`, `IoT ID`, `MAC`, `IMEI`, tỷ lệ %): `JetBrains Mono` với `fontFeatureSettings = "tnum"` (số thẳng hàng không nhảy cột).
- **Quy chuẩn Mobile (`ui-ux-pro-max`):**
  - Mọi nút bấm / ô lọc / nút Copy có vùng chạm tối thiểu `48dp × 48dp`, khoảng cách tối thiểu `8dp`.
  - Chỉ dùng vector icon (`Icons.Rounded.*` + custom VectorDrawable logo sóng SGL); **tuyệt đối không dùng emoji làm icon giao diện**.
  - Dùng `LazyColumn` cho toàn bộ danh sách dài và `rememberSaveable` cho state tìm kiếm/lọc.
  - Hỗ trợ `WindowInsets` (edge-to-edge, không bị che bởi tai thỏ hoặc thanh cử chỉ Android).

### 6.3. Chi tiết từng màn hình

1. **`LoginScreen` (Đăng nhập)**
   - Logo sóng SGL + tên `SGL Smart Broadcast`.
   - Ô `Tên đăng nhập` (hỗ trợ `ImeAction.Next`), ô `Mật khẩu bảo mật` (có nút ẩn/hiện >= `48dp`, `ImeAction.Done`).
   - Checkbox `Ghi nhớ đăng nhập (7 ngày)` (mặc định bật).
   - Nút `Đăng nhập hệ thống` (`48dp+`), hiển thị loading inline và thông báo lỗi rõ ràng ngay dưới form.

2. **`DashboardScreen` (Tab 1 — Tổng quan sức khỏe)**
   - **TopBar:** Logo SGL + `SGL Cloud` + trạng thái đồng bộ (`Đồng bộ Xs trước` hoặc banner `Ngoại tuyến · Dữ liệu lưu lúc HH:mm`), nút đổi nhanh **Sáng/Tối**, nút **Làm mới**, nút **Tài khoản / Đăng xuất** (có dialog xác nhận trước khi đăng xuất).
   - **Hero Health Card:** Tổng số `Online / Tổng Box`, tỷ lệ `%` cỡ lớn (`tabular-nums`), thanh tiến độ 3 đoạn (`Online` xanh, `Busy` vàng, `Offline` đỏ).
   - **3 ô lọc nhanh:** `Online`, `Busy`, `Offline` — bấm vào nhảy sang Tab `Tra cứu` với bộ lọc trạng thái tương ứng đã chọn sẵn.
   - **Sức khỏe theo Dự án (`LazyColumn`):** Sắp xếp dự án có nhiều thiết bị `Offline` nhất lên đầu; mỗi card hiện tên dự án, tỷ lệ `Online/Tổng`, thanh progress, số `Offline`/`Busy`. Chạm vào 1 dự án → nhảy sang Tab `Tra cứu` lọc sẵn dự án đó.
   - Hỗ trợ **Pull-to-Refresh** (`PullToRefreshBox` Material 3).

3. **`ScannerScreen` (Nút giữa — Quét tem 15×40mm)**
   - **CameraX + ML Kit `BarcodeScanner`:** Bật mặc định định dạng `FORMAT_CODE_128` (kèm `FORMAT_QR_CODE`, `FORMAT_CODE_39`, `FORMAT_EAN_13` để hỗ trợ quét IMEI/mã phụ khi cần).
   - **Khung ngắm (Viewfinder):** Hình chữ nhật ngang tỷ lệ **2.5:1** mô phỏng đúng kích thước tem nhiệt `15×40mm`, có đường quét màu Emerald. Giới hạn vùng phân tích/lọc tọa độ bounding box vào vùng khung ngắm (hoặc ưu tiên mã nằm gần tâm khung) để tránh quét nhầm tem Box bên cạnh trên kệ kho.
   - **Điều khiển trên màn hình camera:** Nút `Đóng` (48dp), nút `Đèn Flash` (48dp), nút `Nhập tay` (chuyển sang Tab `Tra cứu` và focus vào ô tìm kiếm), dải chip **Vừa tra cứu gần đây** (lưu tối đa 8 thiết bị gần nhất).
   - **Thuật toán khớp mã (`BarcodeMatcher`):**
     1. Khớp chính xác `anydesk_id` (đã loại ký tự không phải số ở cả 2 phía).
     2. Nếu chưa khớp, thử khớp `iot_id` (trim, không phân biệt hoa thường).
     3. Nếu chưa khớp, thử khớp `mac` hoặc `mac_ics` (chuẩn hóa 12 ký tự HEX viết hoa).
     4. Nếu chưa khớp, thử khớp `imei_sim`.
   - **Phản hồi & Xử lý ngoại lệ:**
     - Debounce `1.5s` để tránh mở 2 màn hình chi tiết liên tiếp. Rung phản hồi ngắn khi quét trúng Box.
     - Nếu chưa thấy trong danh sách hiện tại → kích hoạt 1 lượt `get_devices` (khi có mạng) rồi thử khớp lại; nếu vẫn không có → hiện Bottom Sheet báo *"Không tìm thấy mã `<raw>`"* kèm nút `Tìm tay với mã này` và `Quét lại`.
     - Nếu người dùng từ chối quyền Camera → hiện màn hình hướng dẫn thân thiện với nút `Mở Cài đặt ứng dụng` và nút `Tìm kiếm thủ công`.

4. **`LookupScreen` (Tab 3 — Tra cứu & Danh sách Box)**
   - Ô tìm kiếm cố định trên đầu (có nút Xóa nhanh >= `48dp`), tìm tức thì trên tập thiết bị theo `anydesk_id`, `iot_id`, `mac`, `mac_ics`, `imei_sim`, `project`, `notes` (hỗ trợ tìm không dấu tiếng Việt).
   - Hàng filter chips cuộn ngang: Trạng thái (`Tất cả`, `Offline`, `Online`, `Busy`) + Chip chọn `Dự án`.
   - Danh sách `LazyColumn` các card Box gọn nhẹ: chấm màu trạng thái, `IoT ID` (hoặc `(Chưa gán IoT)`), `AnyDesk ID` monospace, tên `Dự án`, thời gian online tương đối (`2 phút trước`, `3 giờ trước`, `Không rõ`). Chạm vào card mở `BoxDetailScreen`.

5. **`BoxDetailScreen` (Hồ sơ Box — Chỉ xem)**
   - **Header:** Nút Quay lại (48dp), tiêu đề `Hồ sơ thiết bị`, nhãn `CHỈ XEM`, nút Làm mới Box (48dp).
   - **Banner trạng thái:** Trạng thái Heartbeat (`ONLINE` / `BUSY` / `OFFLINE`) tính realtime + thời điểm `last_seen` dạng tương đối và giờ cụ thể (`dd/MM HH:mm:ss`, múi giờ VN `Asia/Ho_Chi_Minh`) + pill **CMS IoT** (chỉ kiểm tra thủ công khi người dùng chạm vào pill với `force=true` nếu đủ quyền & có `iot_id`, không tự động dò khi mở màn hình).
   - **Khối Định danh (`JetBrains Mono`, mỗi dòng cao >= `48dp` kèm nút Copy riêng + Snackbar xác nhận):**
     - `AnyDesk ID` (hiển thị tách nhóm 3 chữ số cho dễ đọc mắt như `1 482 930 412`, nhưng **khi bấm Copy sẽ copy chuỗi số sạch không dấu cách** `1482930412`).
     - `Mã IoT ID`
     - `MAC Box`
     - `MAC ICS` (hiển thị khi có giá trị)
   - **Lưới thông số vận hành (2 cột):** `Dự án`, `Phần mềm`, `Agent Version`, `Bộ nhớ trống` (format dễ đọc `MB` / `GB`), `Ngày QA`, `IMEI SIM 4G`, `Task ID` (nếu có).
   - **Ghi chú kỹ thuật:** Khối đọc đầy đủ nội dung `notes` (hoặc `"Chưa có ghi chú"` khi trống).

---

## 7. Cache Ngoại tuyến & Xử lý Lỗi

- **Cache cục bộ:** Sau mỗi lần `get_devices` hoặc `get_device_updates` thành công, lưu danh sách `devices`, `lastSyncServerTime` và `lastSyncLocalMillis` xuống file JSON nội bộ trong `context.filesDir` (xóa sạch khi người dùng bấm Đăng xuất hoặc gặp lỗi `UNAUTHORIZED`).
- **Tính toán trạng thái ngoại tuyến / trễ delta:** Nếu thiết bị có `status != "busy"`, trạng thái hiển thị được đánh giá lại cục bộ theo công thức `(nowMillis - lastSeenMillis) <= 12 * 60 * 1000` để đảm bảo Box ngừng gửi Heartbeat quá 12 phút tự chuyển sang `offline` ngay cả khi chưa có delta update mới từ server.
- **Trạng thái rỗng & Lỗi:** Hiển thị rõ banner mất kết nối (không chặn thao tác xem dữ liệu cache hoặc quét tem tìm trong cache), nút Thử lại >= `48dp`.

---

## 8. Phần để lại cho Builder quyết định (Left to the Builder)

- Tổ chức chi tiết các package trong `com.sgl.mobile` (ví dụ `data/remote/`, `data/local/`, `domain/`, `ui/theme/`, `ui/screens/`).
- Dùng Dependency Injection thủ công (`AppContainer`) thay vì Hilt để giữ tốc độ build nhanh và cấu hình đơn giản cho quy mô 5 màn hình.
- Lựa chọn parser JSON (`org.json` hoặc `kotlinx.serialization`) và HTTP client (`OkHttp3` đồng bộ với `android_agent/`).
- Chiến lược đóng gói font (`Inter` và `JetBrains Mono` dạng file `.ttf` trong `res/font/` để hiển thị chuẩn ngay cả khi offline).
- Tổ chức Unit Tests (JUnit4) cho các hàm lõi: chuẩn hóa MAC/AnyDesk, tính Heartbeat 12 phút, thuật toán khớp mã quét, hợp nhất delta `get_device_updates`, và ánh xạ trạng thái `get_iot_statuses`.
