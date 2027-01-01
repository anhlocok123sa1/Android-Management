# SGL Smart Broadcast Desktop

Ứng dụng máy tính đa nền tảng (**Windows**, **macOS**, **Linux**) đóng gói trực tiếp giao diện Web quản trị tại `web/` bằng **Electron**, giữ nguyên 100% tính năng Cloud và nâng cấp khả năng giao tiếp phần cứng cục bộ.

## Tính năng chính

- **Giao diện đồng nhất 100%** với Web quản trị (`web/`), không trùng lặp mã nguồn UI.
- **In tem AiYin D11S qua Bluetooth COM (Serial) & BLE**: Có hộp thoại chọn thiết bị trực quan ngay trong ứng dụng.
- **In tem USB trực tiếp (ESC/POS RAW)**: Hỗ trợ Windows Print Spooler (`winspool.drv`), macOS/Linux CUPS (`lp -o raw`), và tự động chuyển tiếp sang hàng đợi Cloud (`Supabase Print Queue`) nếu máy tính không cắm máy in USB.
- **Tích hợp sẵn `CHAY_WEB_QUAN_LY.bat` ngay trong mục Host Máy In Xưởng**: Chế độ mặc định/khuyên dùng (**Cách 3**) là **tự động bật Host Cáp USB (Supabase Cloud)** ngay khi mở ứng dụng trên máy có cắm `AiYin_D11` (nhịp chờ rảnh **5 giây** giúp giảm 50% băng thông Supabase Free, tăng tốc **0,35 giây** khi in hàng loạt, không cần Cloudflare Tunnel). Ngoài ra vẫn hỗ trợ bật **Máy Chủ In Cục Bộ (Cổng 8080)** + **Cloudflare Tunnel** tùy chọn (tự nhận `cloudflared` ở thư mục `PORTABLE_EXECUTABLE_DIR` hoặc `bin/`).
- **Tự động mở AnyDesk & nạp mật khẩu**: Hỗ trợ tìm `AnyDesk` tự động trên Windows, macOS và Linux; tự động chép mật khẩu vào Clipboard dự phòng và fallback sang giao thức `anydesk:<id>`.
- **Chạy nền ở khay hệ thống (System Tray)**: Khi bật **Host Máy In Xưởng**, đóng cửa sổ ứng dụng vẫn chạy ngầm để nhận lệnh in từ các máy khác.
- **Lưu token an toàn**: Mã hóa token cục bộ qua `safeStorage` của hệ điều hành.
- **Tương thích song song** với `web_server.py` (cổng `8080`) nếu xưởng vẫn đang dùng Cloudflare Tunnel.

## Chạy chế độ phát triển (Dev)

```bash
cd desktop
npm install
npm start
```

Kiểm tra nhanh (smoke-test không mở cửa sổ):

```bash
cd desktop
npm run smoke-test
```

## Đóng gói bộ cài đặt

```bash
cd desktop
npm run dist:win    # Tạo file cài đặt NSIS (.exe) & bản Portable (.exe) trên Windows
npm run dist:mac    # Tạo file .dmg & .zip (arm64, x64) trên macOS
npm run dist:linux  # Tạo file .AppImage & .deb (x64) trên Linux
```

Bộ cài đặt xuất ra tại `desktop/dist/`. Để build tự động cho cả 3 hệ điều hành **Windows, macOS, Linux**, chạy workflow **GitHub Actions**: `.github/workflows/build-desktop.yml`.

## Phát hành tự động qua GitHub Releases

Khi đẩy tag theo định dạng `desktop-v*`, workflow `.github/workflows/build-desktop.yml` sẽ tự build cho Windows, macOS, Linux và đăng toàn bộ bộ cài lên **GitHub Releases**:

```bash
git tag -a desktop-v1.1.2 -m "SGL Smart Broadcast Desktop v1.1.2"
git push origin desktop-v1.1.2
```

Người dùng tại kho chỉ cần tải bản mới nhất tại mục **Releases → Latest**. Bản portable Python rời (`SGL_Web_Quan_Ly_Portable`) hiện đã đóng băng / ngừng phát triển để chỉ bảo trì một cầu nối in tem & AnyDesk duy nhất trên App Desktop.
