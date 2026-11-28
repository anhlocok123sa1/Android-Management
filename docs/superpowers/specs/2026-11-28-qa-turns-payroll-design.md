# Thiết Kế Tính Năng: Đếm Số LƯỢT QA Theo Tháng (Phục Vụ Tính Lương — `QA_Logs`)

**Ngày:** 2026-11-28  
**Hướng triển khai:** Thêm Sheet nhật ký **`QA_Logs`** (mỗi lượt QA = 1 dòng bất biến, có `qa_round`) kết hợp tự động nhận diện vòng lặp **Đạt ↔ Dự án lỗi → Thêm Box Lẻ (QA lại)** mà không cần thêm quy trình hay nút bấm phụ trong thao tác hằng ngày.

---

## 1. Bối cảnh & Yêu cầu nghiệp vụ
- Lương QA được tính theo **số lượt QA Box trong tháng**, không phải số Box duy nhất.
- Quy trình thực tế tại xưởng:
  1. Nhân viên bấm **Thêm Box Lẻ** (nhập AnyDesk + Mã IoT + chọn Dự án) hoặc **Gán Dự Án** → tính **Lượt 1**.
  2. Nếu Box phát hiện lỗi → chuyển sang **Dự án lỗi** (tên chứa `lỗi` / `loi` / `error`) và trả về bộ phận lắp ráp sửa.
  3. Lắp ráp sửa xong, Box quay lại bàn QA → nhân viên **làm lại đúng thao tác cũ: bấm `➕ Thêm Box Lẻ` và chọn Dự án** (không có quy trình riêng biệt cho test lại).
  4. Một Box lỗi có thể trải qua 2, 3 hoặc nhiều lượt QA (thậm chí vắt qua 2 tháng khác nhau) — mỗi lượt phải được cộng đủ vào đúng tháng thực hiện lượt đó.

---

## 2. Quy tắc State Machine chống tính trùng & tính đủ lượt

| Tình huống trước đó của Box | Thao tác của nhân viên | Hành động trên `QA_Logs` | Giải thích |
|---|---|---|---|
| Chưa có log nào (Box mới hoặc ở `Kho thiết bị`) | **Thêm Box Lẻ** vào Dự án thường (có Mã IoT) hoặc **Gán Dự Án** từ Kho (đã có Mã IoT) hoặc **Thêm Mã IoT (`✏️`)** khi đã ở Dự án | **Ghi dòng mới**: `Lần 1 · Đạt` | Lượt QA đầu tiên đạt chuẩn. |
| Chưa có log nào | **Thêm Box Lẻ** hoặc **Gán Dự Án** vào `Dự án lỗi` | **Ghi dòng mới**: `Lần 1 · Lỗi` | Lượt QA đầu tiên phát hiện lỗi ngay. |
| Lượt gần nhất là **`Đạt` trong CÙNG THÁNG** | Chuyển sang **`Dự án lỗi`** (qua Gán Dự Án) | **Chuyển dòng `Đạt` gần nhất đó thành `Lỗi` (`Dự án lỗi`)** | Cùng 1 đợt test: vừa thêm dự án A xong test ra lỗi → tính **1 lượt Lỗi**, không tính oan thành 2 lượt. |
| Lượt gần nhất là **`Đạt` ở THÁNG TRƯỚC** (bảo hành quay lại) | Chuyển sang **`Dự án lỗi`** | **Ghi dòng mới ở tháng hiện tại**: `Lần N+1 · Lỗi` | Không làm lệch bảng lương tháng cũ đã chốt; tính 1 lượt lỗi cho tháng mới. |
| Lượt gần nhất là **`Lỗi`** (đang ở `Dự án lỗi`, đã trả lắp ráp sửa) | Bấm **Thêm Box Lẻ** (có Mã IoT) hoặc **Gán Dự Án** vào **Dự án thường** | **Ghi dòng mới**: `Lần N+1 · Đạt` | Box đã sửa xong và QA lại đạt → cộng thêm +1 lượt lương! |
| Lượt gần nhất là **`Lỗi`** | Bấm **Thêm Box Lẻ** lại vào **`Dự án lỗi`** (cách lần ghi lỗi gần nhất > 5 phút hoặc khác ngày) | **Ghi dòng mới**: `Lần N+1 · Lỗi` | Sửa xong test lại vẫn lỗi ngay → cộng thêm +1 lượt lương (chặn bấm đúp trong 5 phút). |
| Lượt gần nhất là **`Đạt` trong cùng tháng** | Bấm **Thêm Box Lẻ** lại cùng dự án (sửa IMEI/ghi chú) hoặc đổi tên sang Dự án thường khác | **KHÔNG tạo lượt mới** (cập nhật tên dự án/IoT nếu cần) | Tránh cộng trùng lương khi chỉ sửa thông tin hoặc đổi tên dự án. |

---

## 3. Cấu trúc dữ liệu & Kiến trúc kỹ thuật

### A. Google Sheet mới: `QA_Logs` (được bảo vệ trong `systemSheets` & `protectedSheets`)
Cột chuẩn (`QA_LOGS_HEADERS`):
1. `log_id` (VD: `QA_1764302400123_482`)
2. `qa_date` (`YYYY-MM-DD`, giờ Việt Nam `Asia/Ho_Chi_Minh`)
3. `qa_month` (`YYYY-MM`)
4. `timestamp` (ISO timestamp chính xác để chống bấm đúp & sắp xếp)
5. `anydesk_id`
6. `mac`
7. `iot_id`
8. `project`
9. `result` (`PASS` = Đạt / `ERROR` = Lỗi)
10. `qa_round` (`1`, `2`, `3`, ...)
11. `source` (`register_device` / `assign_project` / `update_iot_id` / `backfill` / `manual`)
12. `notes`

### B. Tương thích ngược & Migration dữ liệu hiện có
- Khi khởi tạo `QA_Logs` lần đầu (hoặc qua `bootstrapQaLogsFromDevices()` chạy tự động 1 lần nếu `QA_Logs` đang rỗng), mọi Box trên `Devices` đã có `qa_date` hợp lệ sẽ được tạo sẵn 1 dòng `Lần 1` trong `QA_Logs` để số liệu tháng hiện tại không bị hụt.
- Khi bấm **Gán ngày QA cho dự án cũ** (`set_qa_date`), ngoài việc cập nhật `Devices.qa_date`, cũng tự bổ sung dòng `Lần 1` vào `QA_Logs` (nếu box đó chưa có log).
- Giữ nguyên cột `Devices.qa_date` (cập nhật sang ngày QA gần nhất) để bảng thiết bị vẫn hiển thị ngày QA nhanh.

### C. Backend API (`backend/Code.gs`)
- Cập nhật `handleRegisterDevice`, `handleAssignProject`, `handleUpdateIotId`, `handleSetQaDate` gọi helper chung `recordQaEventIfNeeded(...)`.
- Thêm 2 API Admin:
  - `GET action=get_qa_logs` (trả danh sách log QA, hỗ trợ lọc `month=YYYY-MM` hoặc trả toàn bộ cho frontend tổng hợp).
  - `POST action=delete_qa_log` (xóa 1 dòng theo `log_id` nếu nhân viên lỡ nhập nhầm, kèm cập nhật lại `DASHBOARD`).
- Cập nhật **`updateDashboardSheet()`** trên Google Sheet:
  - KPI & bảng lịch sử theo tháng tính trực tiếp từ **`QA_Logs`** → hiển thị rõ **Tổng Lượt QA Tháng (Tính Lương)**, **Lượt Đạt**, **Lượt Lỗi**, **Số Box duy nhất**, **Số lượt QA lại (>= lần 2)**.

### D. Giao diện Web (`web/index.html`, `web/styles.css`, `web/app.js`)
- Thẻ KPI Dashboard: **"✅ Lượt QA Tháng MM/YYYY"** hiển thị tổng lượt (VD: `215 lượt`) và dòng phụ (`200 đạt · 15 lỗi · 12 QA lại`).
- Modal **📊 Thống Kê Sản Lượng QA (Tính Lương)** gồm 2 tab nhỏ:
  1. **Tổng hợp theo Dự án:** Tổng lượt QA (Đạt + Lỗi), số Box duy nhất, số lượt QA lại (`Lần 2+`), bảng theo dự án, và mục gán ngày cho dữ liệu cũ.
  2. **Nhật ký từng lượt QA (`QA_Logs`):** Bảng liệt kê từng lượt trong tháng (`Ngày | AnyDesk | Mã IoT | Dự án | Lần # | Đạt/Lỗi | Xóa`), cho phép đối soát bảng lương và xóa dòng nhập nhầm.
- Nút **`📥 Xuất Bảng Lương QA (CSV)`** xuất đầy đủ: Tổng hợp tháng → Tổng hợp theo Dự án → Chi tiết từng lượt QA (có cột `Lần QA` để kế toán/quản lý duyệt).
