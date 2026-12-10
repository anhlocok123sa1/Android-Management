# Thiết kế Bộ Phân Quyền (RBAC) — SGL Smart Broadcast Cloud

**Ngày:** 2026-12-03  
**Phạm vi:** Supabase PostgreSQL (`backend/supabase_schema.sql`), Google Apps Script bridge (`backend/Code.gs`), Web Management UI (`web/index.html`, `web/app.js`, `web/styles.css`), Local Print/Tunnel server (`web_server.py`).

---

## 1. Kiến trúc tổng quan (Hướng A)

- Lưu trữ tài khoản (`public.app_users`), phiên đăng nhập (`public.app_sessions`) và nhật ký thao tác (`public.audit_logs`) trực tiếp trên **Supabase PostgreSQL**.
- Mật khẩu băm bằng `bcrypt` qua `extensions.crypt(..., extensions.gen_salt('bf', 10))`.
- Phiên đăng nhập dùng `session_token` (`sgl_sess_<64 hex>`), phía server chỉ lưu SHA-256 + pepper (`SGL_SESSION_PEPPER_2026`).
- Kiểm tra quyền chặt chẽ trên **cả UI lẫn Server (`sgl_webhook` và `Code.gs`)**.
- **Phân biệt lỗi HTTP/RPC:**
  - `UNAUTHORIZED`: Chưa đăng nhập, token sai hoặc phiên đã hết hạn/bị thu hồi → Web tự động đăng xuất về màn hình Login.
  - `FORBIDDEN`: Đã đăng nhập hợp lệ nhưng thiếu quyền hoặc truy cập ngoài phạm vi dự án → Web giữ nguyên phiên, chỉ hiển thị thông báo từ chối.

---

## 2. Ma trận 3 Vai trò & 13 Quyền chuẩn

| Mã quyền | Mô tả | `super_admin` | `technician` | `viewer` |
| :--- | :--- | :---: | :---: | :---: |
| `devices.view` | Xem Dashboard, lọc & xuất CSV | ✅ | ✅ | ✅ |
| `devices.check_iot` | Kiểm tra trạng thái IoT online trên CMS SaigonIoT | ✅ | ✅ | ❌ |
| `devices.anydesk` | Kết nối AnyDesk & dùng mật khẩu AnyDesk mặc định | ✅ | ✅ | ❌ |
| `devices.print` | In tem mã vạch đơn lẻ / hàng loạt | ✅ | ✅ | ❌ |
| `devices.print_host` | Host máy in xưởng & đồng bộ link Cloudflare Tunnel lên Cloud | ✅ | ✅ | ❌ |
| `devices.edit` | Thêm Box lẻ, Sửa AnyDesk/IoT, Gán/Chuyển dự án | ✅ | ✅ | ❌ |
| `devices.import` | Import hàng loạt dự án cũ & Đẩy Google Sheet ngoài | ✅ | ✅ | ❌ |
| `qa.view` | Xem & xuất báo cáo Thống kê QA tháng | ✅ | ✅ | ✅ |
| `qa.manage` | Chốt ngược ngày QA (`set_qa_date`) & Xóa lượt QA (`delete_qa_log`) | ✅ | ❌ | ❌ |
| `ota.deploy` | Xem Tab Triển khai OTA (`tab-deploy`), xem Task/Template & Đẩy lệnh OTA (`create_task`) | ✅ | ✅ | ❌ |
| `templates.manage` | Xem & soạn/sửa kịch bản hệ thống (`tab-builder`, `save_template`) | ✅ | ❌ | ❌ |
| `settings.manage` | Cấu hình Backend, Sheet, CMS IoT, AnyDesk mặc định, Tách Sheet, mở Supabase | ✅ | ❌ | ❌ |
| `users.manage` | Quản lý Tài khoản, Phân quyền, Khóa user & xem Nhật ký thao tác | ✅ | ❌ | ❌ |

---

## 3. Tính năng bổ sung & Tương thích ngược

1. **Quyền tùy chỉnh lẻ (Override):** Mỗi tài khoản có `extra_permissions` (cấp thêm) và `revoked_permissions` (thu hồi) đè lên vai trò gốc.
2. **Phạm vi dự án (`allowed_projects`):** Rỗng `[]` = toàn bộ hệ thống; có danh sách = chỉ xem và thao tác trên thiết bị / QA log thuộc các dự án được cấp.
3. **Nhật ký & Truy vết QA:** Mọi thao tác quản trị ghi vào `public.audit_logs`; bảng `public.qa_logs` bổ sung cột `performed_by`.
4. **Chống tự khóa (Anti-lockout):** Cấm tự khóa hoặc tự xóa chính mình; cấm khóa, xóa, hạ vai trò hoặc thu hồi `users.manage` của `super_admin` đang hoạt động cuối cùng.
5. **Bootstrap & Tương thích ngược:**
   - Tự seed user `admin` (`super_admin`). Lần đầu đăng nhập bằng mật khẩu `admin` cũ sẽ tự nâng cấp `password_hash` sang `bcrypt`.
   - Giữ fallback xác thực `sgl_is_admin(payload)` cho `.sgl_local_token` (`web_server.py`) và GitHub Actions Cron.
   - Thiết bị Android Box (`heartbeat`, `claim_task`, `complete_task`, `register_device` MAC 12 hex thật) hoạt động không cần phiên user.

---

## 4. Hướng dẫn nâng cấp SQL trên Supabase

Dán toàn bộ nội dung [supabase_schema.sql](file:///d:/Code/AndroidProject/backend/supabase_schema.sql) vào **Supabase SQL Editor** và bấm **RUN** (an toàn chạy lại nhiều lần, không mất dữ liệu hiện có).
