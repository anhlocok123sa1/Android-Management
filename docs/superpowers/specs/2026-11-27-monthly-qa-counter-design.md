# Thiết Kế Tính Năng: Thống Kê Số Lượng Box Đã QA Theo Tháng

**Ngày:** 2026-11-27  
**Hướng triển khai được chọn:** Hướng 1 — Lưu trực tiếp cột `qa_date` trên Sheet `Devices` (tự động ghi nhận, không phát sinh thao tác thừa) + hỗ trợ gán nhanh ngày QA cho dữ liệu cũ chưa có ngày.

---

## 1. Mục tiêu & Quy tắc nghiệp vụ

### Mục tiêu
Giúp người quản trị xem nhanh sản lượng QA trong bất kỳ tháng nào (`YYYY-MM`):
- Tổng số Box đã QA trong tháng (**bao gồm cả Box Đạt và Box Lỗi**).
- Phân tách chi tiết theo từng **Dự án** (VD: Dự án A: 100 box, Dự án B: 100 box) và nhóm **Box Lỗi** (VD: Dự án lỗi / Box lỗi: 8 box) → **Tổng tháng: 208 box**.
- Xuất báo cáo QA tháng ra file CSV để gửi/lưu trữ.

### Quy tắc xác định "1 Box đã QA xong"
1. **Dự án bình thường** (`project` khác `"Kho thiết bị"` và không phải dự án lỗi):
   - Được tính là **đã QA** khi có **Mã IoT** (`iot_id` khác rỗng và khác `"-"`) **VÀ** có ngày QA (`qa_date`).
2. **Dự án lỗi / Box lỗi** (`project` chứa từ khóa `lỗi`, `loi`, `error` — không phân biệt hoa thường):
   - Được tính vào mục **Box Lỗi** (và **cộng gộp vào Tổng Box đã QA trong tháng**) miễn là có `qa_date` (kể cả khi chưa kịp nhập hoặc đã gỡ Mã IoT).
3. **Khi nào hệ thống tự động đóng dấu `qa_date` (theo múi giờ Việt Nam `Asia/Ho_Chi_Minh`, định dạng `YYYY-MM-DD`)?**
   - **Lúc Thêm Box Lẻ (`register_device` từ Admin):** nếu đã chọn Dự án (khác `"Kho thiết bị"`) VÀ (`iot_id` có giá trị HOẶC thuộc dự án lỗi) → tự ghi `qa_date = hôm nay` (nếu dòng đó chưa có `qa_date`).
   - **Lúc Gán Dự Án (`assign_project`):** nếu Dự án đích khác `"Kho thiết bị"` VÀ (Box đã có `iot_id` HOẶC Dự án đích là dự án lỗi) → tự ghi `qa_date = hôm nay` (nếu chưa có `qa_date`). Nếu Box đã có `qa_date` (VD: vừa thêm box lẻ xong rồi phát hiện lỗi nên chuyển sang `"Dự án lỗi"`), **giữ nguyên `qa_date` cũ** để vẫn tính đúng tháng QA ban đầu.
   - **Lúc cập nhật Mã IoT (`update_iot_id`):** nếu Box đang nằm trong một Dự án (khác `"Kho thiết bị"`), vừa được nhập `iot_id` mới và chưa có `qa_date` → tự ghi `qa_date = hôm nay`.
   - **Lưu ý bảo vệ:** Không bao giờ để heartbeat/register từ Android Box ngoài thực địa ghi đè hoặc xóa `qa_date`.
4. **Xử lý dữ liệu cũ (chưa có `qa_date`):**
   - Các Box đã thêm từ trước khi bật tính năng này sẽ có `qa_date = ""`.
   - Trong bảng Thống kê QA, hiển thị mục **"Dữ liệu cũ chưa có ngày QA"** gom theo từng dự án, cho phép bấm **1 nút "Gán vào tháng đang xem"** (gọi action `set_qa_date`) để bổ sung ngay các dự án đã QA trong tháng này.

---

## 2. Các hướng đã cân nhắc

| Hướng | Tóm tắt | Đánh giá |
|---|---|---|
| **Hướng 1 (Đã chọn)** | Thêm cột `qa_date` ngay trên `Devices`, nhận diện Box lỗi qua tên dự án chứa `lỗi/loi/error` | Nhanh, không đổi quy trình thao tác, không bao giờ đếm trùng 1 box, đồng bộ ngay cùng `get_devices`. |
| Hướng 2 | Tạo thêm Sheet `QA_Logs` ghi nhật ký từng sự kiện | Giữ được lịch sử nếu 1 box QA lại qua nhiều tháng khác nhau, nhưng phức tạp hơn khi sửa/xóa nhầm. |
| Hướng 3 | Chỉ cộng tổng theo dự án chọn tay | Không tự tách được theo tháng khi 1 dự án kéo dài nhiều tháng; chỉ dùng làm cơ chế bổ trợ gán ngày cho dữ liệu cũ. |

---

## 3. Thiết kế kỹ thuật

### A. Backend (`backend/Code.gs`)
1. **Schema Sheet `Devices`:**
   - Thêm cột thứ 14: `qa_date` vào `requiredCols` của `ensureHeaders(...)` và `setupSheets()`.
   - Trả thêm trường `qa_date` trong `handleGetDevices()`, `handleRegisterDevice()`, `upsertDeviceByMacOrAnydesk()`.
2. **Helper chung:**
   - `getVietnamDateString()` → `Utilities.formatDate(new Date(), "Asia/Ho_Chi_Minh", "yyyy-MM-dd")`.
   - `isErrorProjectName(projName)` → kiểm tra tên dự án có chứa `lỗi` / `loi` / `error`.
   - `shouldAutoStampQaDate(project, iotId)` → `project && project !== "Kho thiết bị" && (isErrorProjectName(project) || hasValidIotId(iotId))`.
3. **Tự động đóng dấu `qa_date`:**
   - `handleRegisterDevice` (chỉ khi `isAdmin` và không xóa `qa_date` khi agent gọi).
   - `handleAssignProject` (khi chuyển sang dự án đạt có `iot_id`, hoặc chuyển sang dự án lỗi).
   - `handleUpdateIotId` (khi bổ sung `iot_id` cho box đã thuộc dự án).
   - Cho phép truyền tùy chọn `qa_date` khi Thêm Box Lẻ (mặc định rỗng để server tự điền ngày hôm nay khi đủ điều kiện).
4. **Action mới cho Admin: `set_qa_date`:**
   - Nhận `{ action: "set_qa_date", target_macs: [...], qa_date: "YYYY-MM-DD" }` (hoặc `project: "..."` để gán nhanh cả dự án chưa có `qa_date`).
   - Có `LockService` + `requireAdminAuth`, ghi 1 batch `setValues()` xuống `Devices`.

### B. Frontend (`web/index.html`, `web/styles.css`, `web/app.js`)
1. **KPI Card mới trên Dashboard:**
   - Thêm thẻ KPI **"✅ QA Tháng Này"** trong `.kpi-grid` hiển thị số tổng (VD: `208`) và dòng phụ (`200 đạt · 8 lỗi — Bấm xem chi tiết`).
   - Bấm vào thẻ KPI này (hoặc nút `📊 Thống Kê QA` trên thanh công cụ) sẽ mở **Modal Thống Kê QA Theo Tháng (`#modalQaStats`)**.
2. **Modal Thống Kê QA Theo Tháng (`#modalQaStats`):**
   - **Thanh chọn tháng:** `<input type="month" id="inpQaStatsMonth">` (mặc định tháng hiện tại) + nút `◀ Tháng trước` / `Tháng sau ▶`.
   - **3 ô tổng quan:**
     - **Tổng Đã QA** (Đạt + Lỗi)
     - **Box Đạt (Theo Dự Án)**
     - **Box Lỗi** (Dự án lỗi)
   - **Bảng phân bổ theo Dự án:** Cột `Dự án` | `Loại (Đạt / Lỗi)` | `Số lượng Box` | `Thao tác (Lọc bảng)`. Bấm `Xem` sẽ đóng modal và lọc thẳng bảng thiết bị sang dự án đó.
   - **Nút xuất CSV:** `📥 Xuất Báo Cáo QA Tháng (CSV)` (gồm bảng tổng hợp theo dự án + danh sách chi tiết từng box QA trong tháng).
   - **Mục thu gọn "🗓️ Gán ngày QA cho Box cũ chưa có ngày":** Liệt kê các dự án có box đã gắn Mã IoT (hoặc thuộc dự án lỗi) nhưng chưa có `qa_date`, kèm nút `Gán vào tháng <MM/YYYY>` để cập nhật dữ liệu cũ từ đầu tháng này trong 1 cú bấm.
3. **Hiển thị `qa_date` gọn gàng:**
   - Trong bảng chính hoặc tooltip cột Dự án hiển thị thêm ngày QA (`QA: 27/11/2026`) để dễ đối chiếu.

### C. Kiểm thử
- Mở rộng unit tests (Node.js) kiểm tra:
  - Tự động đóng dấu `qa_date` cho cả 3 luồng (`register_device`, `assign_project`, `update_iot_id`).
  - Giữ nguyên `qa_date` khi chuyển box từ dự án thường sang dự án lỗi.
  - Không đếm box chưa có Mã IoT ở dự án thường, nhưng vẫn đếm box ở dự án lỗi.
  - Tính tổng tháng, tách Đạt/Lỗi theo dự án và gán nhanh `set_qa_date` cho dữ liệu cũ.
