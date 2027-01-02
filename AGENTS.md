# AGENTS.md — SGL Smart Broadcast Cloud (`AndroidProject`)

> **Quy tắc tiết kiệm token cho Agent:** File này là bản đồ kiến trúc chính thức và mới nhất của dự án. **Không** quét toàn bộ repo hay đọc hàng loạt file khi bắt đầu phiên mới — hãy mở đúng file liên quan theo bản đồ bên dưới. Lưu ý: `README.md` và `docs/THIET_KE_KIEN_TRUC.md` là tài liệu đời cũ (trước khi chuyển sang Supabase); tài liệu thiết kế mới nhất nằm trong `docs/superpowers/specs/`.

---

## 1. Kiến trúc hiện tại (Hybrid Cloud)

Hệ thống quản lý hàng loạt Android Box truyền thanh thông minh (cài đặt GĐ1 tại kho qua ADB LAN, giám sát & triển khai OTA GĐ2 ngoài thực địa qua 4G):

- **Database & API chính:** **Supabase PostgreSQL** (`backend/supabase_schema.sql`) giao tiếp qua RPC `public.sgl_webhook(payload jsonb)`.
- **Hybrid Bridge:** **Google Apps Script** (`backend/Code.gs`, `DASHBOARD_ONLY_SHEET_MODE = true`) làm cầu nối cho APK đời cũ (chuyển tiếp heartbeat/register sang Supabase), đồng bộ External Google Sheets theo dự án, xuất `DASHBOARD`/`QA_Logs`, và proxy CMS IoT.
- **Web Command Center:** `web/` (Vanilla HTML/CSS/JS), tự động deploy lên nhánh `gh-pages` khi push `web/**` vào `main`.
- **AI Assistant (Gemini API):** Supabase Edge Function `supabase/functions/sgl-ai-assistant/` (Gemini Interactions API `gemini-3.5-flash-lite`, đổi được qua `GEMINI_MODEL`, + Function Calling + Streaming SSE, xác thực qua `sgl_webhook` + RBAC + Kill Switch) phục vụ ngăn kéo chat trên `web/ai_assistant.js`.
- **Local Bridge (PC tại kho):** `web_server.py` (port `8080`) phục vụ in tem mã vạch cục bộ (`127.0.0.1:8080`), mở AnyDesk GUI kèm tự nhập mật khẩu, và tự đồng bộ link Cloudflare Tunnel (`bin/cloudflared.exe`) lên Cloud.
- **On-device Agent:** `android_agent/` (Java, package `com.sgl.autosetup`) chạy ngầm trên Android Box, gửi heartbeat và polling task OTA.
- **Cron tự động:** `.github/workflows/sgl-cron-sync.yml` chạy `scripts/cron_sync.py` mỗi 30 phút (keep-alive Supabase Free + sync `QA_Logs`) và 02:00 giờ VN hằng ngày (`full-sync`).

---

## 2. Bản đồ thư mục & file trọng yếu

| Khu vực | Đường dẫn | Vai trò |
| :--- | :--- | :--- |
| **Web UI** | `web/index.html`, `web/app.js`, `web/ota_tasks.js`, `web/qa_payroll.js`, `web/rbac_users.js`, `web/styles.css`, `web/d11_printer.js`, `web/ai_assistant.js`, `web/iot_serial.js` | Giao diện quản trị v2.1 đã tách module (Dashboard, OTA/Task Builder `ota_tasks.js`, QA/Payroll `qa_payroll.js`, RBAC/Users/API Tokens `rbac_users.js`, Delta sync 10s, Browser Print Host `AiYin D11S`, Trợ lý AI Fleet & QA, Web Serial COM IoT). |
| **Edge Function** | `supabase/functions/sgl-ai-assistant/` (`index.ts`, `analytics.mjs`, `deno.json`) | Proxy Gemini API (`gemini-3.5-flash-lite`, đổi được qua `GEMINI_MODEL`) chỉ đọc dữ liệu Fleet/QA/OTA theo RBAC & `allowed_projects`, giữ `GEMINI_API_KEY` trong Supabase Secrets. |
| **Backend SQL** | `backend/supabase_schema.sql`, `supabase/migrations/` | Toàn bộ bảng (`devices`, `qa_logs`, `tasks`, `templates`, `heartbeats`, `app_settings`, `app_users`, `app_sessions`, `audit_logs`, `print_hosts`, `print_jobs`, `print_tickets`, `login_rate_limits`, `api_tokens`), RLS, hàm `sgl_webhook`, và lịch sử migration (baseline đóng băng `20270101044147`). |
| **Backend GAS** | `backend/Code.gs`, `backend/appsscript.json` | Middleware Google Apps Script (bridge Supabase, External Sheet sync, legacy APK compat). |
| **Android Agent** | `android_agent/app/src/main/java/com/sgl/autosetup/` | `AgentService.java` (foreground service), `WebhookClient.java` (OkHttp3), `TaskExecutor.java` (HTTPS+allowlist+SHA-256), `DeviceInfo.java`, `IcsUiAutomator.java`, `ApkInstallHelper.java`, `PreShipCleaner.java`, `SmartWifiHelper.java`, `BootReceiver.java`, `MainActivity.java`, `Constants.java`. Release signing helper: `android_agent/scripts/init_release_keystore.ps1`. |
| **Local Server** | `web_server.py` | HTTP server cục bộ (in tem, mở AnyDesk, Cloudflare Tunnel auto-sync, DPAPI token store qua `sgl_manager/token_store.py`). |
| **Desktop App** | `desktop/` | Ứng dụng đa nền tảng Windows/macOS/Linux (Electron) đóng gói `web/`: `src/main.js`, `src/preload.js`, `src/bridge-core.js`, `src/local-bridge.js`, `src/compat-server.js`, `src/anydesk.js`, `src/usb-printer.js`, `scripts/prepare-assets.mjs`. |
| **PC App (Kho)** | `main.py`, `LAM_MASS_INSTALLER_1_v2.py`, `sgl_manager/` | Tool Tkinter tại kho: `adb_engine.py`, `printer_engine.py`, `token_store.py` (Windows DPAPI), `kill_switch.py` (Phích cắm hệ thống Fail-Closed), `lan_monitor.py` (Web LAN Live Monitor port 8088), `webhook.py`, `config.py`, `ui_stage1.py`, `ui_dashboard.py`, `ui_stage2.py`, `ui_task_builder.py`, `ui_onboarder.py`. |
| **Scripts & CI** | `scripts/cron_sync.py`, `scripts/system_kill_switch.py`, `PHICH_CAM_HE_THONG.bat`, `.github/workflows/` | Đồng bộ định kỳ, Phích cắm hệ thống 1-click trên PC, CI (`ci.yml` kèm job `postgres-sql-integration` trên Postgres 16), tự động gắn `?v=YYYYMMDD-<sha>` khi deploy `gh-pages` (`sync-gh-pages.yml`), và tự đăng GitHub Releases khi gắn tag `desktop-v*` (`build-desktop.yml`). |
| **Tests** | `tests/*.mjs`, `tests/test_*.py`, `tests/test_postgres_live.sql` | Test hồi quy cho RBAC, Master Kill Switch (`test_kill_switch.mjs`/`.py`), AI Assistant (`test_ai_assistant.mjs`), IoT Serial (`test_iot_serial.mjs`), hiệu năng ADB/Delta/GAS/Bridge (`test_adb_and_scan_perf.py`, `test_heartbeat_delta_perf.mjs`, `test_gas_lock_perf.mjs`, `test_bridge_consolidation.mjs`), QA counter/payroll, add-device reliability, security group 1/2/3 + wave 1/2 (`test_security_group3.mjs`, `test_security_wave1.mjs`, `test_security_wave2.mjs`), frontend quality (`test_frontend_quality.mjs`), Postgres live SQL (`test_postgres_live.sql`), print server/DPAPI và LAN Live Monitor. |
| **Specs mới nhất** | `docs/superpowers/specs/` | Spec thiết kế cho RBAC (`2026-12-03`), QA Payroll (`2026-11-28`), Monthly QA Counter (`2026-11-27`), App Logo/Name (`2026-11-13`). |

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
node tests/test_ai_assistant.mjs
node tests/test_browser_print_host.mjs
node tests/test_iot_serial.mjs
node tests/test_desktop_app.mjs
node tests/test_security_wave1.mjs
node tests/test_security_wave2.mjs
node tests/test_frontend_quality.mjs

# Chạy test Python trên Windows (luôn dùng py nếu python là Store stub)
py -m unittest discover -s tests -p "test_*.py" -v

# Build & test Android Agent APK có ký release (từ thư mục android_agent/)
cd android_agent
.\gradlew.bat test assembleRelease -Psgl.requireReleaseSigning=true
```

---

## 5. Bảo trì file này

Khi có thay đổi lớn về bảng DB, thêm module mới hoặc đổi luồng deploy, cập nhật ngắn gọn lại `AGENTS.md` ở cuối phiên (giữ dưới ~150 dòng) để các phiên chat sau luôn có bản đồ chính xác mà không cần quét lại dự án.
