# AGENTS.md — SGL Smart Broadcast Cloud (`AndroidProject`)

> **Quy tắc tiết kiệm token cho Agent:** File này là bản đồ kiến trúc chính thức và mới nhất của dự án. **Không** quét toàn bộ repo hay đọc hàng loạt file khi bắt đầu phiên mới — hãy mở đúng file liên quan theo bản đồ bên dưới. Lưu ý: `README.md` và `docs/THIET_KE_KIEN_TRUC.md` là tài liệu đời cũ (trước khi chuyển sang Supabase); tài liệu thiết kế mới nhất nằm trong `docs/superpowers/specs/`.

---

## 1. Kiến trúc hiện tại (Hybrid Cloud)

Hệ thống quản lý hàng loạt Android Box truyền thanh thông minh (cài đặt GĐ1 tại kho qua ADB LAN, giám sát & triển khai OTA GĐ2 ngoài thực địa qua 4G):

- **Database & API chính:** **Supabase PostgreSQL** (`backend/supabase_schema.sql`) giao tiếp qua RPC `public.sgl_webhook(payload jsonb)`.
- **Hybrid Bridge:** **Google Apps Script** (`backend/Code.gs`, `DASHBOARD_ONLY_SHEET_MODE = true`) làm cầu nối cho APK đời cũ (chuyển tiếp heartbeat/register sang Supabase), đồng bộ External Google Sheets theo dự án, xuất `DASHBOARD`/`QA_Logs`, và proxy CMS IoT.
- **Web Command Center:** `web/` (Vanilla HTML/CSS/JS), tự động deploy lên nhánh `gh-pages` khi push `web/**` vào `main`.
- **Local Bridge (PC tại kho):** `web_server.py` (port `8080`) phục vụ in tem mã vạch cục bộ (`127.0.0.1:8080`), mở AnyDesk GUI kèm tự nhập mật khẩu, và tự đồng bộ link Cloudflare Tunnel (`bin/cloudflared.exe`) lên Cloud.
- **On-device Agent:** `android_agent/` (Java, package `com.sgl.autosetup`) chạy ngầm trên Android Box, gửi heartbeat và polling task OTA.
- **Cron tự động:** `.github/workflows/sgl-cron-sync.yml` chạy `scripts/cron_sync.py` mỗi 30 phút (keep-alive Supabase Free + sync `QA_Logs`) và 02:00 giờ VN hằng ngày (`full-sync`).

---

## 2. Bản đồ thư mục & file trọng yếu

| Khu vực | Đường dẫn | Vai trò |
| :--- | :--- | :--- |
| **Web UI** | `web/index.html`, `web/app.js`, `web/styles.css` | Giao diện quản trị v2.1 (Dashboard, QA payroll, OTA Deploy, Task Builder, RBAC User Management, Delta sync 4s `get_device_updates`). |
| **Backend SQL** | `backend/supabase_schema.sql` | Toàn bộ bảng (`devices`, `qa_logs`, `tasks`, `templates`, `heartbeats`, `app_settings`, `app_users`, `app_sessions`, `audit_logs`), RLS và hàm `sgl_webhook`. |
| **Backend GAS** | `backend/Code.gs`, `backend/appsscript.json` | Middleware Google Apps Script (bridge Supabase, External Sheet sync, legacy APK compat). |
| **Android Agent** | `android_agent/app/src/main/java/com/sgl/autosetup/` | `AgentService.java` (foreground service), `WebhookClient.java` (OkHttp3), `TaskExecutor.java`, `DeviceInfo.java`, `IcsUiAutomator.java`, `ApkInstallHelper.java`, `PreShipCleaner.java`, `SmartWifiHelper.java`, `BootReceiver.java`, `MainActivity.java`, `Constants.java`. |
| **SGL Mobile** | `android_mobile/app/src/main/java/com/sgl/mobile/` | App Kotlin/Compose tra cứu thiết bị thực địa: `data/` (Auth, Cache, Delta sync), `domain/` (Matcher, Heartbeat), `ui/` (Dashboard, Lookup, Detail, CameraX Scanner). |
| **Local Server** | `web_server.py` | HTTP server cục bộ (in tem, mở AnyDesk, Cloudflare Tunnel auto-sync). |
| **PC App (Kho)** | `main.py`, `sgl_manager/` | Tool Tkinter tại kho: `adb_engine.py`, `printer_engine.py`, `webhook.py`, `config.py`, `ui_stage1.py`, `ui_dashboard.py`, `ui_stage2.py`, `ui_task_builder.py`, `ui_onboarder.py`. |
| **Scripts & CI** | `scripts/cron_sync.py`, `.github/workflows/` | Đồng bộ định kỳ & deploy GitHub Pages (`sync-gh-pages.yml`, `sgl-cron-sync.yml`). |
| **Tests** | `tests/*.mjs`, `tests/test_web_server_print.py` | Test hồi quy cho RBAC, QA counter/payroll, add-device reliability, và local print server. |
| **Specs mới nhất** | `docs/superpowers/specs/` | Spec thiết kế cho SGL Mobile (`2026-12-10`), RBAC (`2026-12-03`), QA Payroll (`2026-11-28`), Monthly QA Counter (`2026-11-27`), App Logo/Name (`2026-11-13`). |

### Thư mục/file nên BỎ QUA khi tìm kiếm code
Không đọc hoặc grep vào các thư mục/file build, portable hoặc dữ liệu tĩnh trừ khi user yêu cầu trực tiếp:
- `SGL_Bo_Cai_LAN/`, `SGL_Web_Quan_Ly_Portable/`, `App box/`, `bin/`, `logs/`, `vision_templates/`, `.superpowers/`
- Các file `*.apk`, `*.zip`, `*.csv`, `*.docx`, `*.log` ở thư mục gốc.

---

## 3. Ràng buộc kỹ thuật & Quy ước bắt buộc

1. **Định danh thiết bị:** Địa chỉ `mac` luôn chuẩn hóa **12 ký tự HEX VIẾT HOA, không dấu `:`**. Ngoài thực địa không có ADB/SSH; tương tác tự động qua `AgentService`, AnyDesk chỉ là fallback thủ công.
2. **RBAC 3 vai trò (`super_admin`, `technician`, `viewer`):**
   - Không dùng vai trò `operator` (đã loại bỏ).
   - Kiểm tra quyền trên **cả UI (`web/app.js`) lẫn Server (`sgl_webhook` & `Code.gs`)**, hỗ trợ `extra_permissions`, `revoked_permissions`, và `allowed_projects` (`[]` = toàn hệ thống).
   - Phân biệt rõ mã lỗi: `UNAUTHORIZED` (đăng xuất về Login) vs `FORBIDDEN` (giữ phiên, chỉ báo từ chối).
   - Giữ tương thích ngược cho `sgl_is_admin(payload)` (dùng bởi `.sgl_local_token` của `web_server.py` và GitHub Actions Cron) và các action từ Android Box (`heartbeat`, `claim_task`, `complete_task`, `register_device`).
3. **Supabase SQL (`backend/supabase_schema.sql`):**
   - Phải **idempotent** (`CREATE TABLE IF NOT EXISTS`, `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`, `CREATE OR REPLACE FUNCTION`) để dán chạy lại an toàn trên Supabase SQL Editor.
   - Luôn gọi `pgcrypto` kèm schema: `extensions.crypt(...)`, `extensions.gen_salt('bf', 10)`, `extensions.gen_random_bytes(32)`.
4. **Android Agent (`android_agent/`):** Java 11, `minSdk = 23`, `targetSdk = 36`, `compileSdk = 36.1`, thư viện HTTP dùng OkHttp3.
5. **Bảo mật:** Tuyệt đối không đọc, in ra màn hình hoặc commit nội dung `.env`, `.sgl_local_secret`, `.sgl_local_token`.

---

## 4. Lệnh Test & Build nhanh

```powershell
# Chạy toàn bộ test Node.js (RBAC, QA Logs/Payroll, Monthly Counter, Add Device)
node tests/test_rbac_permissions.mjs
node tests/test_qa_logs_payroll.mjs
node tests/test_monthly_qa_counter.mjs
node tests/test_add_device_reliability.mjs

# Chạy test Python (Local print server)
python -m unittest tests/test_web_server_print.py

# Build Android Agent APK (từ thư mục android_agent/)
cd android_agent
.\gradlew.bat assembleRelease

# Test & Build SGL Mobile APK (từ thư mục android_mobile/)
cd android_mobile
.\gradlew.bat :app:testDebugUnitTest :app:assembleDebug :app:assembleRelease
```

---

## 5. Bảo trì file này

Khi có thay đổi lớn về bảng DB, thêm module mới hoặc đổi luồng deploy, cập nhật ngắn gọn lại `AGENTS.md` ở cuối phiên (giữ dưới ~150 dòng) để các phiên chat sau luôn có bản đồ chính xác mà không cần quét lại dự án.
