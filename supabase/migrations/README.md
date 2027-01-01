# Quy ước Migration Supabase

Thư mục này lưu lịch sử thay đổi schema PostgreSQL theo thứ tự thời gian cho dự án Supabase **`ecxzwxjalcifpiuskdty`**.

## 4 migration lịch sử đã áp dụng trên production

| Version | Tên migration |
| :--- | :--- |
| `20261216121002` | `add_browser_print_host_and_queue` |
| `20261216130733` | `extend_print_host_online_window` |
| `20261223063913` | `add_system_kill_switch` |
| `20270101044147` | `perf_heartbeat_fastpath_and_composite_delta_cursor` |

File [`20270101044147_perf_heartbeat_fastpath_and_composite_delta_cursor.sql`](./20270101044147_perf_heartbeat_fastpath_and_composite_delta_cursor.sql) là **squashed baseline đóng băng** được chụp nguyên trạng từ `backend/supabase_schema.sql` tại mốc migration `20270101044147`. **Không chỉnh sửa file baseline này sau khi đã tạo.**

## Quy trình cho mọi thay đổi DB tiếp theo

1. Tạo file mới: `supabase/migrations/<YYYYMMDDHHMMSS>_<mo_ta_ngan>.sql` (viết **idempotent**: `IF NOT EXISTS`, `CREATE OR REPLACE`, gọi `extensions.crypt` / `extensions.gen_salt` / `extensions.gen_random_bytes`).
2. Cập nhật đồng bộ bản snapshot đầy đủ vào `backend/supabase_schema.sql`.
3. Chạy kiểm thử hồi quy: toàn bộ `tests/*.mjs`.
4. Áp dụng migration lên Supabase (`apply_migration` hoặc Supabase CLI/SQL Editor).
