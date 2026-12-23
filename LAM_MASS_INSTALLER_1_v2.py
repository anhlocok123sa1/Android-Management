from concurrent.futures import ThreadPoolExecutor, as_completed
import hashlib
import json
import os
import re
import shutil
import socket
import ssl
import subprocess
import sys
import threading
import time
import tkinter as tk
from tkinter import messagebox, simpledialog, ttk
import traceback
import urllib.request
import webbrowser

# =========================================================================
# CỐ ĐỊNH THƯ MỤC LÀM VIỆC TẠI NƠI CHỨA FILE PYTHON HOẶC FILE .EXE
# =========================================================================
if getattr(sys, "frozen", False):
    BASE_DIR = os.path.dirname(os.path.abspath(sys.executable))
else:
    BASE_DIR = os.path.dirname(os.path.abspath(__file__))
os.chdir(BASE_DIR)
if BASE_DIR not in sys.path:
    sys.path.insert(0, BASE_DIR)
ADB_BIN = (
    os.path.join(BASE_DIR, "adb.exe")
    if os.path.isfile(os.path.join(BASE_DIR, "adb.exe"))
    else "adb"
)
DEBUG_LOG_FILE = os.path.join(BASE_DIR, "lan_install_debug.log")

# =========================================================================
# DÁN LINK WEB APP GOOGLE SHEET CỦA BẠN VÀO ĐÂY:
# =========================================================================
GOOGLE_SHEET_WEBHOOK_URL = "https://script.google.com/macros/s/AKfycbxqawYpW8SebK0EK21Cl7C2uw6vN3-Jr7vQIHSAbNxtwXA5H7c_lYRNhXuB7104P0NN/exec"
SUPABASE_RPC_URL = "https://ecxzwxjalcifpiuskdty.supabase.co/rest/v1/rpc/sgl_webhook"
SUPABASE_PUBLISHABLE_KEY = "sb_publishable_-GlsGNPcgUkdJQ9Bhmfn8g_a9f1Cd46"

ADB_PORT = 5555
APK_AUTOSETUP = "00_AutoSetup.apk"
APK_ANYDESK = "02_anydesk.apk"
APK_ADCONTROL = "03_adcontrol-aosp.apk"
APK_RADIO_36 = "04_Audio_3.6_productionRelease.apk"
APK_RADIO_166 = "radio.apk"
APK_ICS = "ics-android-box-202.apk"
LOCAL_BACKUP_DIR = "/sdcard/SGL_Backup_Apks"
_SECRET_FILE = os.path.join(BASE_DIR, ".sgl_local_secret")
LOCAL_ANYDESK_PASS = os.environ.get("SGL_ANYDESK_PASS", "")
if not LOCAL_ANYDESK_PASS and os.path.isfile(_SECRET_FILE):
    try:
        with open(_SECRET_FILE, "r", encoding="utf-8") as _f:
            LOCAL_ANYDESK_PASS = _f.read().strip()
    except Exception:
        pass

_TOKEN_FILE = os.path.join(BASE_DIR, ".sgl_local_token")

CREATE_NO_WINDOW = 0x08000000 if os.name == "nt" else 0
log_lock = threading.Lock()
printer_lock = threading.Lock()

PRINTER_IMPORT_ERROR = ""
try:
    from sgl_manager.printer_engine import (
        PRINTER_NAME as D11_PRINTER_NAME,
        print_anydesk_only_label,
    )
except Exception as _printer_import_err:
    D11_PRINTER_NAME = "AiYin_D11"
    print_anydesk_only_label = None
    PRINTER_IMPORT_ERROR = str(_printer_import_err)

try:
    from sgl_manager.kill_switch import TkSystemLockGuard, check_system_allowed
except Exception as _ks_import_err:
    TkSystemLockGuard = None
    check_system_allowed = None

LAN_MONITOR_IMPORT_ERROR = ""
try:
    from sgl_manager.lan_monitor import (
        DEFAULT_MONITOR_PORT,
        LanMonitorServer,
        build_monitor_snapshot,
    )
except Exception as _lan_monitor_import_err:
    DEFAULT_MONITOR_PORT = 8088
    LanMonitorServer = None
    build_monitor_snapshot = None
    LAN_MONITOR_IMPORT_ERROR = str(_lan_monitor_import_err)


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Chuyển hướng 302 POST->GET an toàn cho Google Apps Script Web App."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return urllib.request.Request(
            newurl,
            headers={
                "User-Agent": "SGL-Device-Manager/2.0",
                "Accept": "application/json",
            },
            method="GET",
        )


def _load_local_admin_tokens():
    """Đọc auth_token / legacy_token / webhook_url cục bộ (hỗ trợ DPAPI trên Windows)."""
    try:
        from sgl_manager.token_store import load_token_dict
        return load_token_dict(_TOKEN_FILE, migrate_plaintext=True)
    except Exception:
        if not os.path.isfile(_TOKEN_FILE):
            return {}
        try:
            with open(_TOKEN_FILE, "r", encoding="utf-8") as f:
                data = json.load(f)
                return data if isinstance(data, dict) else {}
        except Exception:
            return {}


def extract_valid_anydesk_id(raw_value) -> str:
    """Chuẩn hóa và xác thực mã AnyDesk ID (chỉ giữ số, độ dài 6-15 chữ số)."""
    digits = re.sub(r"\D", "", str(raw_value or ""))
    if 6 <= len(digits) <= 15:
        return digits
    return ""


def parse_manual_anydesk_input(raw_text) -> tuple[list[str], list[str]]:
    """Tách chuỗi nhập tay (ngăn cách bởi dấu phẩy, chấm phẩy, xuống dòng hoặc |) thành ID hợp lệ và token lỗi."""
    valid_ids = []
    invalid_tokens = []
    for part in re.split(r"[,;\n|]+", str(raw_text or "")):
        token = part.strip()
        if not token:
            continue
        ad_id = extract_valid_anydesk_id(token)
        if ad_id:
            valid_ids.append(ad_id)
        else:
            invalid_tokens.append(token)
    return valid_ids, invalid_tokens


def collect_print_targets(
    devices_dict, tree_order, selected_iids
) -> tuple[list[tuple[str, str]], list[str], str]:
    """
    Thu thập danh sách (ip, anydesk_id) cần in theo thứ tự bảng:
    1. Ưu tiên các dòng đã tích [X] có AnyDesk ID hợp lệ.
    2. Nếu chưa tích [X] hợp lệ, dùng các dòng đang bôi đen (highlighted).
    3. Trả về ("invalid_only" | "none") nếu không có dòng nào có mã hợp lệ.
    """
    selected_set = set(selected_iids or ())

    checked_ips = [
        ip
        for ip in tree_order
        if ip in devices_dict and devices_dict[ip].get("selected")
    ]
    checked_valid = []
    checked_invalid = []
    for ip in checked_ips:
        ad_id = extract_valid_anydesk_id(devices_dict[ip].get("anydesk"))
        if ad_id:
            checked_valid.append((ip, ad_id))
        else:
            checked_invalid.append(ip)
    if checked_valid:
        return checked_valid, checked_invalid, "checked"

    highlighted_ips = [
        ip for ip in tree_order if ip in selected_set and ip in devices_dict
    ]
    highlighted_valid = []
    highlighted_invalid = []
    for ip in highlighted_ips:
        ad_id = extract_valid_anydesk_id(devices_dict[ip].get("anydesk"))
        if ad_id:
            highlighted_valid.append((ip, ad_id))
        else:
            highlighted_invalid.append(ip)
    if highlighted_valid:
        return highlighted_valid, highlighted_invalid, "highlighted"

    if checked_invalid or highlighted_invalid:
        invalid_ips = list(checked_invalid)
        seen_invalid = set(invalid_ips)
        for ip in highlighted_invalid:
            if ip not in seen_invalid:
                seen_invalid.add(ip)
                invalid_ips.append(ip)
        return [], invalid_ips, "invalid_only"

    return [], [], "none"

# =========================================================================
# BẢNG MÀU MODERN ENTERPRISE LIGHT THEME (SẠCH SẼ, HIỆN ĐẠI, DỄ NHÌN)
# =========================================================================
BG_MAIN = "#F1F5F9"       # Slate 100 - Nền tổng thể dịu mắt
BG_PANEL = "#FFFFFF"      # White - Nền card nổi bật
BG_INPUT = "#F8FAFC"      # Slate 50 - Nền ô nhập liệu
BG_TABLE = "#FFFFFF"      # White - Nền bảng dữ liệu
FG_MATRIX = "#059669"     # Emerald 600 - Xanh lá chủ đạo (thành công / auto)
FG_CYAN = "#0284C7"       # Sky 600 - Xanh dương (dò / thông tin)
FG_AMBER = "#D97706"      # Amber 600 - Vàng cam (chờ / cảnh báo)
FG_RED = "#DC2626"        # Red 600 - Đỏ (lỗi)
FG_DIM = "#64748B"        # Slate 500 - Chữ phụ
FG_TEXT = "#1E293B"       # Slate 800 - Chữ chính sắc nét
BORDER_NEON = "#CBD5E1"   # Slate 300 - Viền card mảnh tinh tế
BG_LOG = "#0F172A"        # Slate 900 - Nền khung log hiện đại


class LanMassInstallerApp:

    def __init__(self, root):
        self.root = root
        self.root.title(
            "SGL // Bộ Cài Đặt Android Box Qua Mạng LAN (v3.5)"
        )
        self.root.geometry("1280x780")
        self.root.minsize(1100, 680)
        self.root.configure(bg=BG_MAIN)

        # Quản lý trạng thái mạch theo thời gian thực (Thread-safe)
        self.state_lock = threading.Lock()
        self.devices = {}  # ip -> {"stt", "mac", "anydesk", "selected", "state", ...}
        self.active_installing_ips = set()  # Các IP đang trong quá trình cài đặt
        self.installed_macs = set()  # Các MAC đã cài thành công trong phiên
        self.skipped_macs = set()  # Các MAC đã có AnyDesk được bỏ qua
        self.print_history = []
        self._print_seq = 0
        self._monitor_subnet = "192.168.1"
        self.lan_monitor = None

        # Chế độ quét ngầm: "OFF" | "AUTO_INSTALL" (Dò & Cài tự động) | "SCAN_ONLY" (Chỉ tự động dò)
        self.scan_mode = "OFF"
        self.is_scanning_now = False
        self.is_manual_printing = False
        self._print_btn_reset_after_id = None
        self.install_executor = ThreadPoolExecutor(max_workers=10)
        self.radar_frames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"]
        self.radar_idx = 0

        self.write_debug_file(
            "\n"
            + "=" * 80
            + f"\nKHOI DONG PHIEN LAM VIEC MOI: {time.strftime('%Y-%m-%d %H:%M:%S')}\n"
            + f"BASE_DIR: {BASE_DIR}\nADB_BIN: {ADB_BIN}\n"
            + "=" * 80
        )

        # Khởi động ADB Server trước
        threading.Thread(
            target=lambda: subprocess.run(
                [ADB_BIN, "start-server"],
                capture_output=True,
                creationflags=CREATE_NO_WINDOW,
            ),
            daemon=True,
        ).start()

        self.setup_styles()
        self.setup_ui()
        self.kill_switch_guard = (
            TkSystemLockGuard(self.root, on_lock=self._on_system_locked)
            if TkSystemLockGuard is not None
            else None
        )
        self.auto_detect_subnet()
        self.root.protocol("WM_DELETE_WINDOW", self._on_close)
        if os.environ.get("SGL_DISABLE_LAN_MONITOR", "").strip() != "1":
            self.start_lan_monitor()
        self.tick_hud_clock()

    def _on_system_locked(self, status):
        """Dừng toàn bộ quét/cài LAN khi Phích cắm hệ thống ngắt hoặc mất kết nối Cloud."""
        if self.scan_mode != "OFF":
            self.scan_mode = "OFF"
            try:
                self._update_mode_buttons_ui()
            except Exception:
                pass
        self.log(f"🔌 [PHÍCH CẮM HỆ THỐNG] Đã khóa ứng dụng ({status.code}): {status.message}")

    def _ensure_system_unlocked(self) -> bool:
        if self.kill_switch_guard is not None:
            return self.kill_switch_guard.ensure_allowed()
        if check_system_allowed is not None:
            return check_system_allowed().allowed
        return True

    def write_debug_file(self, text):
        """Ghi chi tiết mọi lệnh và kết quả vào file lan_install_debug.log"""
        with log_lock:
            try:
                with open(DEBUG_LOG_FILE, "a", encoding="utf-8") as f:
                    ts = time.strftime("%Y-%m-%d %H:%M:%S")
                    f.write(f"[{ts}] {text}\n")
            except Exception:
                pass

    def setup_styles(self):
        style = ttk.Style()
        style.theme_use("clam")
        style.configure(
            "Treeview",
            background=BG_TABLE,
            foreground=FG_TEXT,
            fieldbackground=BG_TABLE,
            rowheight=36,
            font=("Segoe UI", 10),
            borderwidth=0,
        )
        style.configure(
            "Treeview.Heading",
            background="#F1F5F9",
            foreground="#334155",
            font=("Segoe UI", 9, "bold"),
            relief="flat",
            padding=(10, 9),
        )
        style.map(
            "Treeview",
            background=[("selected", "#E0F2FE")],
            foreground=[("selected", "#0F172A")],
        )
        style.map("Treeview.Heading", background=[("active", "#E2E8F0")])

    def _make_cyber_button(
        self, parent, text, fg_color, border_color, hover_bg, command, width=None, bg_color=None
    ):
        base_bg = bg_color or BG_PANEL
        btn = tk.Button(
            parent,
            text=text,
            font=("Segoe UI", 9, "bold"),
            bg=base_bg,
            fg=fg_color,
            activebackground=hover_bg,
            activeforeground=fg_color,
            relief="flat",
            bd=0,
            highlightthickness=1,
            highlightbackground=border_color,
            highlightcolor=fg_color,
            padx=10,
            pady=8,
            cursor="hand2",
            command=command,
        )
        btn._base_bg = base_bg
        if width:
            btn.config(width=width)

        def on_enter(_):
            if btn["state"] != tk.DISABLED and getattr(btn, "_is_active_mode", False) is False:
                btn.config(bg=hover_bg)

        def on_leave(_):
            if btn["state"] != tk.DISABLED and getattr(btn, "_is_active_mode", False) is False:
                btn.config(bg=btn._base_bg)

        btn.bind("<Enter>", on_enter)
        btn.bind("<Leave>", on_leave)
        return btn

    def setup_ui(self):
        # 1. HEADER BANNER HIỆN ĐẠI
        header_frame = tk.Frame(
            self.root,
            bg=BG_PANEL,
            pady=12,
            padx=18,
            highlightthickness=1,
            highlightbackground=BORDER_NEON,
        )
        header_frame.pack(fill=tk.X, padx=16, pady=(14, 6))

        # Thanh nhấn màu xanh ngọc bên trái tiêu đề
        accent_bar = tk.Frame(header_frame, bg=FG_MATRIX, width=5)
        accent_bar.pack(side=tk.LEFT, fill=tk.Y, padx=(0, 14))

        title_box = tk.Frame(header_frame, bg=BG_PANEL)
        title_box.pack(side=tk.LEFT)

        tk.Label(
            title_box,
            text="SGL — BỘ CÀI ĐẶT ANDROID BOX QUA MẠNG LAN",
            font=("Segoe UI", 14, "bold"),
            bg=BG_PANEL,
            fg="#0F172A",
        ).pack(anchor="w")

        tk.Label(
            title_box,
            text="Tự động dò mạch qua cổng 5555  •  Nạp APK, cấu hình AnyDesk & đồng bộ Google Sheet",
            font=("Segoe UI", 9),
            bg=BG_PANEL,
            fg=FG_DIM,
        ).pack(anchor="w", pady=(2, 0))

        hud_box = tk.Frame(header_frame, bg=BG_PANEL)
        hud_box.pack(side=tk.RIGHT)

        self.lbl_hud_stats = tk.Label(
            hud_box,
            text="Tổng: 00  |  Đã chọn: 00  |  Đang cài: 00  |  Hoàn tất: 00  |  Bỏ qua: 00",
            font=("Segoe UI", 10, "bold"),
            bg="#F8FAFC",
            fg="#334155",
            padx=10,
            pady=4,
            highlightthickness=1,
            highlightbackground="#E2E8F0",
        )
        self.lbl_hud_stats.pack(anchor="e")

        self.lbl_summary = tk.Label(
            hud_box,
            text="● Trạng thái: Sẵn sàng",
            font=("Segoe UI", 9, "bold"),
            bg=BG_PANEL,
            fg=FG_DIM,
        )
        self.lbl_summary.pack(anchor="e", pady=(5, 0))

        # 2. THANH CẤU HÌNH THAM SỐ
        cfg_frame = tk.Frame(
            self.root,
            bg=BG_PANEL,
            padx=16,
            pady=10,
            highlightthickness=1,
            highlightbackground=BORDER_NEON,
        )
        cfg_frame.pack(fill=tk.X, padx=16, pady=4)

        tk.Label(
            cfg_frame,
            text="Dải mạng LAN:",
            bg=BG_PANEL,
            fg="#334155",
            font=("Segoe UI", 9, "bold"),
        ).pack(side=tk.LEFT)
        self.ent_subnet = tk.Entry(
            cfg_frame,
            width=13,
            font=("Consolas", 10, "bold"),
            justify="center",
            bg=BG_INPUT,
            fg="#0F172A",
            insertbackground="#0F172A",
            relief="flat",
            highlightthickness=1,
            highlightbackground=BORDER_NEON,
        )
        self.ent_subnet.pack(side=tk.LEFT, padx=(6, 16), ipady=4)

        tk.Label(
            cfg_frame,
            text="Tài khoản Radio:",
            bg=BG_PANEL,
            fg="#334155",
            font=("Segoe UI", 9, "bold"),
        ).pack(side=tk.LEFT)
        self.ent_user = tk.Entry(
            cfg_frame,
            width=11,
            font=("Consolas", 10, "bold"),
            justify="center",
            fg="#0F172A",
            bg=BG_INPUT,
            insertbackground="#0F172A",
            relief="flat",
            highlightthickness=1,
            highlightbackground=BORDER_NEON,
        )
        self.ent_user.insert(0, "z755-01")
        self.ent_user.pack(side=tk.LEFT, padx=(6, 14), ipady=4)

        tk.Label(
            cfg_frame,
            text="Mật khẩu:",
            bg=BG_PANEL,
            fg="#334155",
            font=("Segoe UI", 9, "bold"),
        ).pack(side=tk.LEFT)
        self.ent_pass = tk.Entry(
            cfg_frame,
            width=6,
            font=("Consolas", 10, "bold"),
            justify="center",
            fg="#0F172A",
            bg=BG_INPUT,
            insertbackground="#0F172A",
            relief="flat",
            highlightthickness=1,
            highlightbackground=BORDER_NEON,
        )
        self.ent_pass.insert(0, "2")
        self.ent_pass.pack(side=tk.LEFT, padx=(6, 14), ipady=4)

        tk.Label(
            cfg_frame,
            text="Chu kỳ dò (giây):",
            bg=BG_PANEL,
            fg="#334155",
            font=("Segoe UI", 9, "bold"),
        ).pack(side=tk.LEFT)
        self.ent_interval = tk.Entry(
            cfg_frame,
            width=4,
            font=("Consolas", 10, "bold"),
            justify="center",
            fg="#0F172A",
            bg=BG_INPUT,
            insertbackground="#0F172A",
            relief="flat",
            highlightthickness=1,
            highlightbackground=BORDER_NEON,
        )
        self.ent_interval.insert(0, "4")
        self.ent_interval.pack(side=tk.LEFT, padx=(6, 16), ipady=4)

        self.var_auto_print = tk.BooleanVar(value=True)
        cb_print = tk.Checkbutton(
            cfg_frame,
            text=f"Tự động in tem AnyDesk ({D11_PRINTER_NAME})",
            variable=self.var_auto_print,
            bg=BG_PANEL,
            fg="#0F172A",
            font=("Segoe UI", 9, "bold"),
            selectcolor="#FFFFFF",
            activebackground=BG_PANEL,
            activeforeground=FG_MATRIX,
            cursor="hand2",
        )
        cb_print.pack(side=tk.LEFT, padx=(10, 4))

        # 2B. THANH LINK XEM MAC/ANYDESK QUA MẠNG LAN (CHỈ ĐỌC CHO MÁY PHỤ / ĐIỆN THOẠI)
        self.lan_bar = tk.Frame(
            self.root,
            bg="#ECFDF5",
            padx=14,
            pady=6,
            highlightthickness=1,
            highlightbackground="#6EE7B7",
        )
        self.lan_bar.pack(fill=tk.X, padx=16, pady=(2, 2))

        tk.Label(
            self.lan_bar,
            text="🌐 Xem MAC/AnyDesk qua LAN:",
            bg="#ECFDF5",
            fg="#065F46",
            font=("Segoe UI", 9, "bold"),
        ).pack(side=tk.LEFT)

        self.lbl_monitor_url = tk.Label(
            self.lan_bar,
            text="Đang khởi tạo...",
            bg="#FFFFFF",
            fg="#0369A1",
            font=("Consolas", 10, "bold"),
            padx=10,
            pady=3,
            highlightthickness=1,
            highlightbackground="#BAE6FD",
            cursor="hand2",
        )
        self.lbl_monitor_url.pack(side=tk.LEFT, padx=(8, 8))
        self.lbl_monitor_url.bind("<Button-1>", lambda _e: self.open_lan_monitor_in_browser())

        self.lbl_monitor_extra = tk.Label(
            self.lan_bar,
            text="(Máy kia mở link này trên trình duyệt để tự xem MAC & thứ tự tem in)",
            bg="#ECFDF5",
            fg="#047857",
            font=("Segoe UI", 8),
        )
        self.lbl_monitor_extra.pack(side=tk.LEFT, padx=(0, 8))

        self.btn_open_monitor = self._make_cyber_button(
            self.lan_bar,
            text="🌐 Mở thử",
            fg_color="#0369A1",
            border_color="#7DD3FC",
            hover_bg="#E0F2FE",
            command=self.open_lan_monitor_in_browser,
        )
        self.btn_open_monitor.config(pady=4, padx=10, font=("Segoe UI", 8, "bold"))
        self.btn_open_monitor.pack(side=tk.RIGHT)

        self.btn_copy_monitor = self._make_cyber_button(
            self.lan_bar,
            text="📋 Copy link",
            fg_color="#065F46",
            border_color="#6EE7B7",
            hover_bg="#D1FAE5",
            command=self.copy_lan_monitor_url,
        )
        self.btn_copy_monitor.config(pady=4, padx=10, font=("Segoe UI", 8, "bold"))
        self.btn_copy_monitor.pack(side=tk.RIGHT, padx=(0, 6))

        # 3. THANH NÚT ĐIỀU KHIỂN
        btn_frame = tk.Frame(self.root, bg=BG_MAIN, padx=16, pady=6)
        btn_frame.pack(fill=tk.X)
        self.btn_frame = btn_frame

        # Nút 1: Tự động dò liên tục & Tự động cài luôn
        self.btn_auto_install = self._make_cyber_button(
            btn_frame,
            text="🔁  Auto Dò & Cài: TẮT",
            fg_color="#047857",
            border_color="#6EE7B7",
            hover_bg="#ECFDF5",
            command=self.toggle_auto_install_mode,
        )
        self.btn_auto_install.pack(side=tk.LEFT, padx=(0, 6))

        # Nút 2: Chỉ tự động dò liên tục (Người dùng tự tích chọn mạch để bấm cài)
        self.btn_auto_scan_only = self._make_cyber_button(
            btn_frame,
            text="📡  Chỉ Auto Dò: TẮT",
            fg_color="#0369A1",
            border_color="#7DD3FC",
            hover_bg="#F0F9FF",
            command=self.toggle_scan_only_mode,
        )
        self.btn_auto_scan_only.pack(side=tk.LEFT, padx=(0, 6))

        # Nút 3: Cài đặt các mạch do người dùng tích chọn [X]
        self.btn_install_selected = self._make_cyber_button(
            btn_frame,
            text="🚀  Cài mạch đang chọn",
            fg_color="#FFFFFF",
            border_color="#D97706",
            hover_bg="#B45309",
            bg_color="#D97706",
            command=self.start_manual_install_selected,
        )
        self.btn_install_selected.config(activeforeground="#FFFFFF")
        self.btn_install_selected.pack(side=tk.LEFT, padx=(0, 6))

        # Nút 4: In mã AnyDesk riêng (1-click dòng đang chọn / tích [X], hoặc nhập tay khi chưa chọn)
        self.btn_print_anydesk = self._make_cyber_button(
            btn_frame,
            text="🖨️  In mã AnyDesk",
            fg_color="#FFFFFF",
            border_color="#0F766E",
            hover_bg="#115E59",
            bg_color="#0F766E",
            command=self.print_anydesk_action,
        )
        self.btn_print_anydesk.config(activeforeground="#FFFFFF")
        self.btn_print_anydesk.pack(side=tk.LEFT, padx=(0, 6))

        # Nút 5: Quét lẻ 1 lần (Chỉ dò)
        self.btn_scan_once = self._make_cyber_button(
            btn_frame,
            text="🔍  Dò 1 lần",
            fg_color="#334155",
            border_color=BORDER_NEON,
            hover_bg="#F8FAFC",
            command=self.trigger_manual_scan_once,
        )
        self.btn_scan_once.pack(side=tk.LEFT, padx=(0, 6))

        # Nút 6: Xóa bảng & Làm lô mới
        self.btn_rescan = self._make_cyber_button(
            btn_frame,
            text="♻  Làm mới bảng",
            fg_color="#C2410C",
            border_color="#FDBA74",
            hover_bg="#FFF7ED",
            command=self.reset_for_new_batch,
        )
        self.btn_rescan.pack(side=tk.LEFT, padx=(0, 6))

        # Nút 7: Mở file log lỗi
        self.btn_open_log = self._make_cyber_button(
            btn_frame,
            text="📂  Mở Log lỗi",
            fg_color="#6D28D9",
            border_color="#C4B5FD",
            hover_bg="#F5F3FF",
            command=self.open_debug_log_file,
        )
        self.btn_open_log.pack(side=tk.LEFT, padx=(0, 6))

        # Nút 8: Chọn / Bỏ chọn tất cả mạch sẵn sàng
        self.btn_toggle_all = self._make_cyber_button(
            btn_frame,
            text="☑  Chọn tất cả",
            fg_color="#334155",
            border_color=BORDER_NEON,
            hover_bg="#F8FAFC",
            command=self.toggle_select_all,
        )
        self.btn_toggle_all.pack(side=tk.RIGHT)

        # 4. BẢNG DANH SÁCH THIẾT BỊ (TREEVIEW)
        table_frame = tk.Frame(
            self.root,
            bg=BG_PANEL,
            padx=1,
            pady=1,
            highlightthickness=1,
            highlightbackground=BORDER_NEON,
        )
        table_frame.pack(fill=tk.BOTH, expand=True, padx=16, pady=4)

        columns = ("select", "stt", "ip", "mac", "anydesk", "status")
        self.tree = ttk.Treeview(
            table_frame, columns=columns, show="headings", height=11
        )
        self.tree.heading("select", text="Chọn")
        self.tree.heading("stt", text="STT")
        self.tree.heading("ip", text="Địa chỉ IP")
        self.tree.heading("mac", text="Địa chỉ MAC")
        self.tree.heading("anydesk", text="AnyDesk ID")
        self.tree.heading("status", text="Trạng thái cài đặt (Click cột Chọn để tích / Nhấp đúp mở AnyDesk / Bấm In mã AnyDesk để in tem)")

        self.tree.column("select", width=60, anchor="center", stretch=False)
        self.tree.column("stt", width=55, anchor="center", stretch=False)
        self.tree.column("ip", width=140, anchor="center", stretch=False)
        self.tree.column("mac", width=175, anchor="center", stretch=False)
        self.tree.column("anydesk", width=155, anchor="center", stretch=False)
        self.tree.column("status", width=580, anchor="w", stretch=True)

        self.tree.tag_configure("ready", foreground="#1E293B", background="#FFFFFF")
        self.tree.tag_configure(
            "running", foreground="#0369A1", background="#E0F2FE"
        )
        self.tree.tag_configure(
            "done", foreground="#047857", background="#ECFDF5"
        )
        self.tree.tag_configure(
            "skipped", foreground="#B45309", background="#FFFBEB"
        )
        self.tree.tag_configure(
            "error", foreground="#B91C1C", background="#FEF2F2"
        )

        self.tree.pack(side=tk.LEFT, fill=tk.BOTH, expand=True)
        self.tree.bind("<ButtonRelease-1>", self.on_tree_click)
        self.tree.bind("<Double-1>", lambda _: self.open_selected_anydesk())
        self.tree.bind("<Button-3>", self.show_context_menu)

        # Context Menu chuột phải
        self.menu = tk.Menu(
            self.root,
            tearoff=0,
            bg="#FFFFFF",
            fg="#1E293B",
            activebackground="#E0F2FE",
            activeforeground="#0F172A",
            font=("Segoe UI", 9),
        )
        self.menu.add_command(label="💻 Mở AnyDesk (Tự động nạp mật khẩu)", command=self.open_selected_anydesk)
        self.menu.add_command(label=f"🖨️ In tem AnyDesk ({D11_PRINTER_NAME})", command=self.print_selected_anydesk)
        self.menu.add_command(label="⌨️ Nhập mã AnyDesk thủ công để in...", command=self.prompt_manual_print_anydesk)
        self.menu.add_command(label="📋 Sao chép Mật khẩu AnyDesk", command=lambda: self._set_clipboard(LOCAL_ANYDESK_PASS, "Đã sao chép mật khẩu AnyDesk"))
        self.menu.add_command(label="📋 Sao chép AnyDesk ID", command=self.copy_selected_anydesk)
        self.menu.add_command(label="📋 Sao chép MAC Address", command=self.copy_selected_mac)
        self.menu.add_command(label="📋 Sao chép IP Mạch", command=self.copy_selected_ip)

        scrollbar = ttk.Scrollbar(
            table_frame, orient=tk.VERTICAL, command=self.tree.yview
        )
        self.tree.configure(yscroll=scrollbar.set)
        scrollbar.pack(side=tk.RIGHT, fill=tk.Y)

        # 5. CỬA SỔ NHẬT KÝ HOẠT ĐỘNG (LOG)
        log_frame = tk.Frame(
            self.root,
            bg=BG_PANEL,
            padx=12,
            pady=8,
            highlightthickness=1,
            highlightbackground=BORDER_NEON,
        )
        log_frame.pack(fill=tk.BOTH, expand=False, padx=16, pady=(4, 14))

        tk.Label(
            log_frame,
            text=f"Nhật ký hoạt động (Log: {os.path.basename(DEBUG_LOG_FILE)})",
            bg=BG_PANEL,
            fg="#334155",
            font=("Segoe UI", 9, "bold"),
            anchor="w",
        ).pack(fill=tk.X, pady=(0, 6))

        self.txt_log = tk.Text(
            log_frame,
            height=8,
            bg=BG_LOG,
            fg="#E2E8F0",
            font=("Consolas", 9),
            relief="flat",
            padx=12,
            pady=8,
            insertbackground="#38BDF8",
        )
        self.txt_log.tag_config("log_ok", foreground="#34D399")
        self.txt_log.tag_config("log_err", foreground="#F87171")
        self.txt_log.tag_config("log_warn", foreground="#FBBF24")
        self.txt_log.tag_config("log_scan", foreground="#38BDF8")
        self.txt_log.tag_config("log_normal", foreground="#CBD5E1")
        self.txt_log.pack(fill=tk.BOTH, expand=True)

    # =========================================================================
    # CẬP NHẬT HUD, LOG & BẢNG DỮ LIỆU
    # =========================================================================
    def tick_hud_clock(self):
        self.radar_idx = (self.radar_idx + 1) % len(self.radar_frames)
        spinner = self.radar_frames[self.radar_idx]

        with self.state_lock:
            total = len(self.devices)
            selected = sum(1 for d in self.devices.values() if d["selected"])
            installing = len(self.active_installing_ips)
            done = sum(1 for d in self.devices.values() if d["state"] == "done")
            skipped = sum(
                1 for d in self.devices.values() if d["state"] == "skipped"
            )

        self.lbl_hud_stats.config(
            text=(
                f"Tổng: {total:02d}  |  "
                f"Đã chọn: {selected:02d}  |  "
                f"Đang cài: {installing:02d}  |  "
                f"Hoàn tất: {done:02d}  |  "
                f"Bỏ qua: {skipped:02d}"
            )
        )

        scan_state = "Đang quét..." if self.is_scanning_now else "Chờ chu kỳ tiếp"
        if self.scan_mode == "AUTO_INSTALL":
            self.lbl_summary.config(
                text=f"{spinner} Chế độ: Auto Dò & Cài ({scan_state})  •  Đang cài: {installing} mạch",
                fg=FG_MATRIX,
            )
        elif self.scan_mode == "SCAN_ONLY":
            self.lbl_summary.config(
                text=f"{spinner} Chế độ: Chỉ Auto Dò ({scan_state})  •  Đã chọn: {selected}  •  Đang cài: {installing}",
                fg=FG_CYAN,
            )
        elif installing > 0:
            self.lbl_summary.config(
                text=f"{spinner} Đang cài đặt các mạch đã chọn ({installing} mạch)...",
                fg=FG_AMBER,
            )
        else:
            self.lbl_summary.config(
                text="● Trạng thái: Sẵn sàng",
                fg=FG_DIM,
            )

        self.root.after(250, self.tick_hud_clock)

    def open_debug_log_file(self):
        if os.path.isfile(DEBUG_LOG_FILE):
            os.startfile(DEBUG_LOG_FILE)
        else:
            messagebox.showinfo("Thông báo", "Chưa có file log!")

    def log(self, msg):
        self.write_debug_file(f"[UI_LOG] {msg}")

        def _append():
            try:
                if not self.root.winfo_exists():
                    return
            except Exception:
                return
            t = time.strftime("%H:%M:%S")
            tag = "log_normal"
            if any(k in msg for k in ["✔", "🎉", "HOÀN TẤT", "thành công"]):
                tag = "log_ok"
            elif any(k in msg for k in ["❌", "Lỗi", "ERR"]):
                tag = "log_err"
            elif any(k in msg for k in ["⏭", "⚠", "SKIPPED", "Bỏ qua"]):
                tag = "log_warn"
            elif any(k in msg for k in ["🔍", "🎯", "🚀", "⚡", "📡", "MỚI"]):
                tag = "log_scan"

            self.txt_log.insert(tk.END, f"[{t}] {msg}\n", tag)
            self.txt_log.see(tk.END)

        if threading.current_thread() is threading.main_thread():
            _append()
        else:
            try:
                self.root.after(0, _append)
            except Exception:
                pass

    def upsert_device_row(
        self, ip, mac=None, anydesk=None, status=None, selected=None, state=None
    ):
        """Thêm mới hoặc cập nhật dòng của IP trên bảng mà KHÔNG làm mất tích chọn của người dùng"""
        if status:
            self.write_debug_file(f"[{ip}] STATUS -> {status}")

        now_epoch = time.time()
        now_clock = time.strftime("%H:%M:%S", time.localtime(now_epoch))

        def _apply_to_state():
            with self.state_lock:
                is_new = ip not in self.devices
                if is_new:
                    stt = len(self.devices) + 1
                    init_state = state or "ready"
                    self.devices[ip] = {
                        "stt": f"{stt:02d}",
                        "mac": mac or "ĐANG_ĐỌC...",
                        "anydesk": anydesk or "ĐANG_KIỂM_TRA...",
                        "selected": False if selected is None else selected,
                        "state": init_state,
                        "status": status or "",
                        "updated_at": now_epoch,
                        "updated_time": now_clock,
                        "done_at": now_epoch if init_state == "done" else 0.0,
                        "done_time": now_clock if init_state == "done" else "",
                        "printed_at": 0.0,
                        "printed_time": "",
                        "print_seq": 0,
                        "print_count": 0,
                        "print_status": "",
                    }
                else:
                    dev = self.devices[ip]
                    prev_state = dev.get("state")
                    changed = False
                    if mac is not None:
                        dev["mac"] = mac
                        changed = True
                    if anydesk is not None:
                        dev["anydesk"] = anydesk
                        changed = True
                    if selected is not None:
                        dev["selected"] = selected
                    if state is not None:
                        dev["state"] = state
                        changed = True
                        if state == "done" and prev_state != "done":
                            dev["done_at"] = now_epoch
                            dev["done_time"] = now_clock
                    if status is not None:
                        dev["status"] = status
                        changed = True
                    if changed:
                        dev["updated_at"] = now_epoch
                        dev["updated_time"] = now_clock

                d = self.devices[ip]
                row_tag = (
                    d["state"]
                    if d["state"] in ("ready", "running", "done", "skipped", "error")
                    else "ready"
                )
                vals = (
                    "[X]" if d["selected"] else "[ ]",
                    d["stt"],
                    ip,
                    d["mac"],
                    d["anydesk"],
                    d.get("status", ""),
                )
            return row_tag, vals

        def _upd():
            row_tag, vals = _apply_to_state()
            if self.tree.exists(ip):
                self.tree.item(ip, values=vals, tags=(row_tag,))
            else:
                self.tree.insert("", tk.END, iid=ip, values=vals, tags=(row_tag,))
                self.tree.see(ip)

        self.root.after(0, _upd)

    def toggle_select_all(self):
        """Ưu tiên chọn/bỏ chọn các mạch chưa cài (ready/error) để tránh cài đè nhầm mạch đã xong"""
        with self.state_lock:
            if not self.devices:
                return
            candidate_ips = [
                ip
                for ip, d in self.devices.items()
                if d["state"] in ("ready", "error")
                and ip not in self.active_installing_ips
            ]
            if not candidate_ips:
                candidate_ips = [
                    ip
                    for ip in self.devices.keys()
                    if ip not in self.active_installing_ips
                ]
            any_unselected = any(
                not self.devices[ip]["selected"] for ip in candidate_ips
            )

        for ip in candidate_ips:
            self.upsert_device_row(ip, selected=any_unselected)

    def on_tree_click(self, event):
        region = self.tree.identify("region", event.x, event.y)
        if region == "cell":
            col = self.tree.identify_column(event.x)
            row_id = self.tree.identify_row(event.y)
            if row_id and col == "#1":
                with self.state_lock:
                    if (
                        row_id not in self.devices
                        or row_id in self.active_installing_ips
                    ):
                        return
                    curr = self.devices[row_id]["selected"]
                self.upsert_device_row(row_id, selected=not curr)
        elif region == "nothing":
            self.tree.selection_remove(self.tree.selection())

    def _set_clipboard(self, text, notify_msg=None):
        self.root.clipboard_clear()
        self.root.clipboard_append(text)
        if notify_msg:
            messagebox.showinfo("Đã sao chép", notify_msg)

    def show_context_menu(self, event):
        item = self.tree.identify_row(event.y)
        if item:
            if item not in self.tree.selection():
                self.tree.selection_set(item)
            self.menu.post(event.x_root, event.y_root)

    def open_selected_anydesk(self):
        if not self._ensure_system_unlocked():
            return
        sel = self.tree.selection()
        if not sel: return
        vals = self.tree.item(sel[0], "values")
        if not vals or len(vals) < 5: return
        ad_id = vals[4]
        if not ad_id or "Chưa" in ad_id or "DANG" in ad_id:
            messagebox.showwarning("Cảnh báo", f"Mạch {vals[2]} chưa có mã AnyDesk ID!")
            return
        
        clean_id = re.sub(r"\D", "", str(ad_id))
        if LOCAL_ANYDESK_PASS:
            self._set_clipboard(LOCAL_ANYDESK_PASS)
        anydesk_paths = [
            os.path.expandvars(r"%ProgramFiles(x86)%\AnyDesk\AnyDesk.exe"),
            os.path.expandvars(r"%ProgramFiles%\AnyDesk\AnyDesk.exe"),
            os.path.expandvars(r"%LocalAppData%\AnyDesk\AnyDesk.exe"),
            os.path.expandvars(r"%AppData%\AnyDesk\AnyDesk.exe"),
            "anydesk"
        ]
        exe = next((p for p in anydesk_paths if os.path.isfile(p)), shutil.which("anydesk") or "anydesk")
        try:
            if LOCAL_ANYDESK_PASS:
                proc = subprocess.Popen(
                    [exe, clean_id, "--with-password"],
                    stdin=subprocess.PIPE,
                    creationflags=CREATE_NO_WINDOW,
                )
                if proc.stdin:
                    proc.stdin.write((LOCAL_ANYDESK_PASS + "\n").encode("utf-8"))
                    proc.stdin.flush()
                    proc.stdin.close()
                self.log(f"💻 Đang mở AnyDesk {clean_id} (Đã tự nạp mật khẩu bảo mật)...")
            else:
                subprocess.Popen([exe, clean_id], creationflags=CREATE_NO_WINDOW)
                self.log(f"💻 Đang mở AnyDesk {clean_id}...")
        except Exception as e:
            messagebox.showwarning("AnyDesk", f"Lỗi mở AnyDesk: {e}")

    def copy_selected_anydesk(self):
        sel = self.tree.selection()
        if not sel: return
        vals = self.tree.item(sel[0], "values")
        if vals and len(vals) >= 5:
            self._set_clipboard(vals[4], f"Đã chép AnyDesk ID: {vals[4]}")

    def copy_selected_mac(self):
        sel = self.tree.selection()
        if not sel: return
        vals = self.tree.item(sel[0], "values")
        if vals and len(vals) >= 4:
            self._set_clipboard(vals[3], f"Đã chép MAC: {vals[3]}")

    def copy_selected_ip(self):
        sel = self.tree.selection()
        if not sel: return
        vals = self.tree.item(sel[0], "values")
        if vals and len(vals) >= 3:
            self._set_clipboard(vals[2], f"Đã chép IP: {vals[2]}")

    def _record_print_event(self, src_label, anydesk_id, ok, msg, mode="auto"):
        """Lưu lịch sử in tem và gắn số thứ tự tem (#seq) cho thiết bị để người khác tự xem qua LAN."""
        now_epoch = time.time()
        now_clock = time.strftime("%H:%M:%S", time.localtime(now_epoch))
        clean_ad = extract_valid_anydesk_id(anydesk_id) or str(anydesk_id or "").strip()

        with self.state_lock:
            target_ip = src_label if src_label in self.devices else ""
            if not target_ip and clean_ad:
                for cand_ip, info in self.devices.items():
                    if extract_valid_anydesk_id(info.get("anydesk")) == clean_ad:
                        target_ip = cand_ip
                        break

            mac_val = (
                self.devices[target_ip].get("mac", "")
                if target_ip and target_ip in self.devices
                else ""
            )

            seq = 0
            if ok:
                self._print_seq += 1
                seq = self._print_seq
                if target_ip and target_ip in self.devices:
                    dev = self.devices[target_ip]
                    dev["printed_at"] = now_epoch
                    dev["printed_time"] = now_clock
                    dev["print_seq"] = seq
                    dev["print_count"] = int(dev.get("print_count") or 0) + 1
                    dev["print_status"] = "ok"
                    dev["updated_at"] = now_epoch
                    dev["updated_time"] = now_clock
            else:
                if target_ip and target_ip in self.devices:
                    dev = self.devices[target_ip]
                    dev["print_status"] = "error"
                    dev["updated_at"] = now_epoch
                    dev["updated_time"] = now_clock

            self.print_history.append(
                {
                    "seq": seq,
                    "time": now_clock,
                    "timestamp": now_epoch,
                    "ip": target_ip or str(src_label or ""),
                    "mac": mac_val,
                    "anydesk": clean_ad,
                    "mode": mode,
                    "ok": bool(ok),
                    "message": str(msg or ""),
                }
            )
            if len(self.print_history) > 200:
                self.print_history = self.print_history[-200:]

    def _auto_print_anydesk_label(self, ip, anydesk_id):
        """Tự động in dãy số AnyDesk ra máy in AiYin_D11 ở luồng nền (không mã vạch, an toàn khi chưa cắm máy in)."""
        clean_id = extract_valid_anydesk_id(anydesk_id)
        if not clean_id:
            self.log(f"⚠ [{ip}] Bỏ qua in tem vì chưa có mã AnyDesk ID hợp lệ.")
            return
        if print_anydesk_only_label is None:
            detail = f": {PRINTER_IMPORT_ERROR}" if PRINTER_IMPORT_ERROR else ""
            self.log(
                f"⚠ [{ip}] Chưa tải được module máy in (sgl_manager.printer_engine){detail}."
            )
            return

        def _worker():
            with printer_lock:
                ok, msg = print_anydesk_only_label(
                    anydesk_id=clean_id,
                    printer_name=D11_PRINTER_NAME,
                )
            self._record_print_event(ip, clean_id, ok, msg, mode="auto")
            self.write_debug_file(
                f"[{ip}] [AUTO_PRINT_{D11_PRINTER_NAME}] ok={ok} msg={msg}"
            )
            if ok:
                self.log(f"🖨️ [{ip}] {msg}")
            else:
                self.log(
                    f"⚠ [{ip}] Chưa in được tem ({msg}) -> Chọn dòng này và bấm [🖨️ In mã AnyDesk] để in lại."
                )

        threading.Thread(target=_worker, daemon=True).start()

    def _set_print_button_state(self, text, enabled=True, auto_reset_ms=None):
        if self._print_btn_reset_after_id is not None:
            try:
                self.root.after_cancel(self._print_btn_reset_after_id)
            except Exception:
                pass
            self._print_btn_reset_after_id = None

        try:
            if not self.root.winfo_exists():
                return
            self.btn_print_anydesk.config(
                text=text,
                state=(tk.NORMAL if enabled else tk.DISABLED),
            )
            if auto_reset_ms is not None:
                self._print_btn_reset_after_id = self.root.after(
                    auto_reset_ms,
                    lambda: self._set_print_button_state(
                        "🖨️  In mã AnyDesk", enabled=True
                    ),
                )
        except Exception:
            pass

    def _check_printer_ready_for_manual(self) -> bool:
        if print_anydesk_only_label is None:
            detail = (
                f"\nChi tiết: {PRINTER_IMPORT_ERROR}"
                if PRINTER_IMPORT_ERROR
                else ""
            )
            messagebox.showerror(
                "Máy in D11",
                f"Không tải được module máy in sgl_manager.printer_engine!{detail}",
            )
            return False
        if self.is_manual_printing:
            self.log("⏳ Đang xử lý lệnh in trước, vui lòng đợi vài giây...")
            return False
        return True

    def _print_anydesk_batch(self, targets, inter_label_delay=0.35):
        if not targets or not self._check_printer_ready_for_manual():
            return None

        self.is_manual_printing = True
        self._set_print_button_state("⏳  Đang in...", enabled=False)

        if len(targets) == 1:
            src_label, clean_id = targets[0]
            self.log(
                f"🖨️ [{src_label}] Đang gửi lệnh in số AnyDesk {clean_id} tới {D11_PRINTER_NAME}..."
            )
        else:
            self.log(
                f"🖨️ Đang gửi lệnh in hàng loạt {len(targets)} tem AnyDesk tới {D11_PRINTER_NAME}..."
            )

        def _worker():
            ok_items = []
            failed_items = []
            try:
                total = len(targets)
                for idx, (src_label, clean_id) in enumerate(targets, start=1):
                    if total > 1:
                        try:
                            self.root.after(
                                0,
                                lambda i=idx, t=total: self._set_print_button_state(
                                    f"⏳  Đang in ({i}/{t})...", enabled=False
                                ),
                            )
                        except Exception:
                            pass
                    with printer_lock:
                        ok, msg = print_anydesk_only_label(
                            anydesk_id=clean_id,
                            printer_name=D11_PRINTER_NAME,
                        )
                    self._record_print_event(src_label, clean_id, ok, msg, mode="manual")
                    self.write_debug_file(
                        f"[{src_label}] [MANUAL_PRINT_{D11_PRINTER_NAME}] ok={ok} msg={msg}"
                    )
                    if ok:
                        ok_items.append((src_label, clean_id, msg))
                        self.log(f"🖨️ [{src_label}] {msg}")
                    else:
                        failed_items.append((src_label, clean_id, msg))
                        self.log(f"❌ [{src_label}] In mã {clean_id} thất bại: {msg}")
                    if idx < total and inter_label_delay > 0:
                        time.sleep(inter_label_delay)
            finally:
                def _finish():
                    self.is_manual_printing = False
                    try:
                        if not self.root.winfo_exists():
                            return
                    except Exception:
                        return

                    if failed_items:
                        self._set_print_button_state("🖨️  In mã AnyDesk", enabled=True)
                        preview_lines = [
                            f"- [{src}] {ad}: {err}"
                            for src, ad, err in failed_items[:5]
                        ]
                        if len(failed_items) > 5:
                            preview_lines.append(
                                f"... và {len(failed_items) - 5} tem lỗi khác."
                            )
                        summary = (
                            f"In thất bại {len(failed_items)}/{len(targets)} tem AnyDesk:\n"
                            + "\n".join(preview_lines)
                            + "\n\nVui lòng kiểm tra nguồn máy in, dây USB và cuộn giấy nhãn."
                        )
                        messagebox.showerror("Lỗi in tem AnyDesk", summary)
                    else:
                        label = (
                            "✔  Đã gửi in!"
                            if len(ok_items) == 1
                            else f"✔  Đã in ({len(ok_items)})"
                        )
                        self._set_print_button_state(
                            label, enabled=True, auto_reset_ms=1800
                        )
                        if len(ok_items) > 1:
                            self.log(
                                f"✔ Đã gửi in thành công {len(ok_items)}/{len(targets)} tem AnyDesk tới {D11_PRINTER_NAME}."
                            )

                try:
                    self.root.after(0, _finish)
                except Exception:
                    self.is_manual_printing = False

        t = threading.Thread(target=_worker, daemon=True)
        t.start()
        return t

    def prompt_manual_print_anydesk(self, reason_prefix=""):
        if not self._check_printer_ready_for_manual():
            return None
        raw = simpledialog.askstring(
            "In mã AnyDesk thủ công",
            f"{reason_prefix}Nhập mã AnyDesk cần in ra {D11_PRINTER_NAME}\n"
            "(Có thể dán nhiều mã, cách nhau bằng dấu phẩy ',' hoặc chấm phẩy ';'):",
            parent=self.root,
        )
        if raw is None or not raw.strip():
            return None
        valid_ids, invalid_tokens = parse_manual_anydesk_input(raw)
        if not valid_ids:
            messagebox.showwarning(
                "Mã AnyDesk không hợp lệ",
                "Không tìm thấy mã AnyDesk hợp lệ (cần 6-15 chữ số).\n"
                f"Giá trị vừa nhập: {', '.join(invalid_tokens) if invalid_tokens else raw}",
            )
            return None
        if invalid_tokens:
            self.log(
                f"⚠ Bỏ qua {len(invalid_tokens)} mã nhập tay không hợp lệ: {', '.join(invalid_tokens)}"
            )
        return self._print_anydesk_batch(
            [("THỦ_CÔNG", ad_id) for ad_id in valid_ids]
        )

    def print_anydesk_action(self):
        if not self._ensure_system_unlocked():
            return None
        if not self._check_printer_ready_for_manual():
            return None
        with self.state_lock:
            devices_snapshot = {ip: dict(info) for ip, info in self.devices.items()}
        tree_order = list(self.tree.get_children())
        selected_iids = set(self.tree.selection())

        targets, skipped_invalid, source = collect_print_targets(
            devices_snapshot, tree_order, selected_iids
        )
        if targets:
            if skipped_invalid:
                self.log(
                    f"⚠ Bỏ qua {len(skipped_invalid)} mạch chưa có mã AnyDesk hợp lệ: {', '.join(skipped_invalid)}"
                )
            return self._print_anydesk_batch(targets)

        if source == "invalid_only":
            preview = ", ".join(skipped_invalid[:3])
            if len(skipped_invalid) > 3:
                preview += "..."
            reason_prefix = (
                f"Mạch đang chọn ({preview}) chưa có mã AnyDesk ID hợp lệ.\n\n"
            )
        else:
            reason_prefix = ""
        return self.prompt_manual_print_anydesk(reason_prefix=reason_prefix)

    def print_selected_anydesk(self):
        if not self._ensure_system_unlocked():
            return None
        if not self._check_printer_ready_for_manual():
            return None
        sel = set(self.tree.selection())
        if not sel:
            return None
        targets = []
        skipped_invalid = []
        for iid in self.tree.get_children():
            if iid not in sel:
                continue
            vals = self.tree.item(iid, "values")
            if not vals or len(vals) < 5:
                continue
            ip = vals[2]
            ad_id = extract_valid_anydesk_id(vals[4])
            if ad_id:
                targets.append((ip, ad_id))
            else:
                skipped_invalid.append(ip)
        if not targets:
            messagebox.showwarning(
                "Máy in D11",
                f"Mạch đang chọn ({', '.join(skipped_invalid) if skipped_invalid else 'trống'}) chưa có mã AnyDesk ID hợp lệ!",
            )
            return None
        if skipped_invalid:
            self.log(
                f"⚠ Bỏ qua {len(skipped_invalid)} mạch chưa có mã AnyDesk hợp lệ: {', '.join(skipped_invalid)}"
            )
        return self._print_anydesk_batch(targets)

    def auto_detect_subnet(self):
        try:
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            s.connect(("8.8.8.8", 80))
            local_ip = s.getsockname()[0]
            s.close()
            subnet = ".".join(local_ip.split(".")[:3])
        except Exception:
            subnet = "192.168.1"
        self.ent_subnet.delete(0, tk.END)
        self.ent_subnet.insert(0, subnet)
        with self.state_lock:
            self._monitor_subnet = subnet

    def _update_lan_monitor_bar(self, ok: bool, urls=None, err_msg: str = ""):
        url_list = list(urls or [])
        if ok and url_list:
            primary = url_list[0]
            self.lbl_monitor_url.config(text=primary, fg="#0369A1")
            if len(url_list) > 1:
                self.lbl_monitor_extra.config(
                    text=f"(Link phụ: {', '.join(url_list[1:3])} — mở trên điện thoại/PC cùng LAN)",
                    fg="#047857",
                )
            else:
                self.lbl_monitor_extra.config(
                    text="(Máy kia mở link này trên trình duyệt để tự xem MAC & thứ tự tem in)",
                    fg="#047857",
                )
            self.btn_copy_monitor.config(state=tk.NORMAL)
            self.btn_open_monitor.config(state=tk.NORMAL)
        else:
            self.lbl_monitor_url.config(text="LAN Monitor: Không khả dụng", fg="#B45309")
            detail = f" ({err_msg})" if err_msg else ""
            self.lbl_monitor_extra.config(text=f"Không mở được cổng xem qua LAN{detail}", fg="#B45309")
            self.btn_copy_monitor.config(state=tk.DISABLED)
            self.btn_open_monitor.config(state=tk.DISABLED)

    def get_lan_monitor_snapshot(self) -> dict:
        """Tạo snapshot thread-safe cho HTTP server (không gọi bất kỳ hàm Tk widget nào)."""
        with self.state_lock:
            devices_copy = {ip: dict(info) for ip, info in self.devices.items()}
            history_copy = [dict(item) for item in self.print_history]
            active_copy = set(self.active_installing_ips)
            scan_mode = self.scan_mode
            subnet = self._monitor_subnet
            urls = list(self.lan_monitor.urls) if self.lan_monitor else []

        if build_monitor_snapshot is None:
            return {
                "server_time": time.strftime("%H:%M:%S"),
                "server_epoch": round(time.time(), 3),
                "scan_mode": scan_mode,
                "subnet": subnet,
                "printer_name": D11_PRINTER_NAME,
                "urls": urls,
                "stats": {},
                "devices": [],
                "print_history": [],
            }

        return build_monitor_snapshot(
            devices_by_ip=devices_copy,
            print_history=history_copy,
            active_installing_ips=active_copy,
            scan_mode=scan_mode,
            subnet=subnet,
            printer_name=D11_PRINTER_NAME,
            host_urls=urls,
        )

    def start_lan_monitor(self):
        if LanMonitorServer is None:
            detail = f": {LAN_MONITOR_IMPORT_ERROR}" if LAN_MONITOR_IMPORT_ERROR else ""
            self.log(f"⚠ Chưa tải được module LAN Live Monitor{detail}.")
            self._update_lan_monitor_bar(False, err_msg="thiếu module lan_monitor")
            return
        if self.lan_monitor is not None:
            return
        try:
            raw_port = os.environ.get("SGL_LAN_MONITOR_PORT", "").strip()
            req_port = int(raw_port) if raw_port else DEFAULT_MONITOR_PORT
        except ValueError:
            req_port = DEFAULT_MONITOR_PORT

        server = LanMonitorServer(
            snapshot_provider=self.get_lan_monitor_snapshot,
            bind_host="0.0.0.0",
            port=req_port,
            is_locked_fn=(
                self.kill_switch_guard.is_locked
                if self.kill_switch_guard is not None
                else None
            ),
        )
        ok, info = server.start()
        if ok:
            self.lan_monitor = server
            self._update_lan_monitor_bar(True, urls=server.urls)
            self.log(f"🌐 LAN Live Monitor đang mở tại: {server.primary_url} (Chế độ chỉ đọc — không cần đăng nhập)")
            if len(server.urls) > 1:
                self.log(f"   ↳ Địa chỉ LAN phụ: {', '.join(server.urls[1:])}")
        else:
            self._update_lan_monitor_bar(False, err_msg=info)
            self.log(f"⚠ Không thể mở LAN Live Monitor: {info}")

    def stop_lan_monitor(self):
        if self.lan_monitor is not None:
            try:
                self.lan_monitor.stop()
            except Exception:
                pass
            self.lan_monitor = None

    def copy_lan_monitor_url(self):
        if not self.lan_monitor or not self.lan_monitor.primary_url:
            return
        self._set_clipboard(
            self.lan_monitor.primary_url,
            f"Đã chép link xem MAC qua LAN:\n{self.lan_monitor.primary_url}\n\n(Gửi link này cho máy kia mở trên trình duyệt)",
        )

    def open_lan_monitor_in_browser(self):
        if not self.lan_monitor or not self.lan_monitor.primary_url:
            return
        try:
            webbrowser.open(self.lan_monitor.primary_url)
        except Exception as exc:
            self.log(f"⚠ Không mở được trình duyệt: {exc}")

    def _on_close(self):
        self.scan_mode = "OFF"
        if self.kill_switch_guard is not None:
            try:
                self.kill_switch_guard.stop()
            except Exception:
                pass
        self.stop_lan_monitor()
        try:
            self.install_executor.shutdown(wait=False)
        except Exception:
            pass
        try:
            self.root.destroy()
        except Exception:
            pass

    # =========================================================================
    # HÀM GIAO TIẾP ADB & CHẨN ĐOÁN CHI TIẾT
    # =========================================================================
    def ensure_device_online(self, ip):
        target = f"{ip}:{ADB_PORT}"
        for attempt in range(1, 4):
            res = subprocess.run(
                [ADB_BIN, "devices", "-l"],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                creationflags=CREATE_NO_WINDOW,
            )
            out = res.stdout or ""
            self.write_debug_file(
                f"[{ip}] ensure_device_online (try {attempt}):\n{out.strip()}"
            )

            if re.search(rf"{re.escape(target)}\s+device\b", out):
                return True

            if target in out:
                r_rec = subprocess.run(
                    [ADB_BIN, "-s", target, "reconnect"],
                    capture_output=True,
                    text=True,
                    timeout=6,
                    creationflags=CREATE_NO_WINDOW,
                )
                self.write_debug_file(
                    f"[{ip}] adb reconnect: {r_rec.stdout} {r_rec.stderr}"
                )
                time.sleep(1.2)
                res2 = subprocess.run(
                    [ADB_BIN, "devices"],
                    capture_output=True,
                    text=True,
                    creationflags=CREATE_NO_WINDOW,
                )
                if re.search(
                    rf"{re.escape(target)}\s+device\b", res2.stdout or ""
                ):
                    return True

            r_dis = subprocess.run(
                [ADB_BIN, "disconnect", target],
                capture_output=True,
                text=True,
                timeout=5,
                creationflags=CREATE_NO_WINDOW,
            )
            time.sleep(0.5)
            r_con = subprocess.run(
                [ADB_BIN, "connect", target],
                capture_output=True,
                text=True,
                timeout=6,
                creationflags=CREATE_NO_WINDOW,
            )
            self.write_debug_file(
                f"[{ip}] disconnect/connect: dis={r_dis.stdout.strip()} | con={r_con.stdout.strip()}"
            )
            time.sleep(1.2)
        return False

    def run_adb(self, ip, args_list, timeout=60, step_name="ADB_CMD"):
        target = f"{ip}:{ADB_PORT}"
        for attempt in range(1, 3):
            self.ensure_device_online(ip)
            cmd = [ADB_BIN, "-s", target] + args_list
            t0 = time.time()
            try:
                res = subprocess.run(
                    cmd,
                    capture_output=True,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    timeout=timeout,
                    creationflags=CREATE_NO_WINDOW,
                )
                elapsed = time.time() - t0
                out = ((res.stdout or "") + "\n" + (res.stderr or "")).strip()
                self.write_debug_file(
                    f"[{ip}] [{step_name}] (try {attempt}, {elapsed:.2f}s, rc={res.returncode}) CMD: {' '.join(cmd)}\n"
                    f"   -> OUTPUT: {out}"
                )
                if (
                    "device offline" in out
                    or "device not found" in out
                    or "Error: closed" in out
                    or "protocol fault" in out
                ) and attempt == 1:
                    self.log(
                        f"🔄 [{ip}] ADB báo '{out[:60]}', đang khôi phục kết nối..."
                    )
                    subprocess.run(
                        [ADB_BIN, "disconnect", target],
                        capture_output=True,
                        creationflags=CREATE_NO_WINDOW,
                    )
                    time.sleep(0.8)
                    subprocess.run(
                        [ADB_BIN, "connect", target],
                        capture_output=True,
                        creationflags=CREATE_NO_WINDOW,
                    )
                    time.sleep(1.2)
                    continue
                return out
            except Exception as e:
                self.write_debug_file(
                    f"[{ip}] [{step_name}] EXCEPTION (try {attempt}): {e}\n{traceback.format_exc()}"
                )
                if attempt == 1:
                    time.sleep(1.0)
                    continue
                return f"ERR: {e}"
        return "ERR: device offline"

    def run_adb_root(self, ip, shell_cmd, timeout=60, step_name="ROOT_CMD"):
        target = f"{ip}:{ADB_PORT}"
        self.ensure_device_online(ip)
        script = (
            'if [ "$(id -u)" = "0" ]; then\n'
            "  if command -v nsenter >/dev/null 2>&1; then\n"
            "    nsenter -t 1 -m -- /system/bin/sh << 'EOF_SGL_ROOT'\n"
            f"{shell_cmd}\n"
            "EOF_SGL_ROOT\n"
            "  else\n"
            f"{shell_cmd}\n"
            "  fi\n"
            "else\n"
            "  su << 'EOF_SGL_SU'\n"
            "if command -v nsenter >/dev/null 2>&1; then\n"
            "  nsenter -t 1 -m -- /system/bin/sh << 'EOF_SGL_NS'\n"
            f"{shell_cmd}\n"
            "EOF_SGL_NS\n"
            "else\n"
            f"{shell_cmd}\n"
            "fi\n"
            "exit\n"
            "EOF_SGL_SU\n"
            "fi\n"
            "exit\n"
        )
        t0 = time.time()
        try:
            res = subprocess.run(
                [ADB_BIN, "-s", target, "shell"],
                input=script,
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=timeout,
                creationflags=CREATE_NO_WINDOW,
            )
            elapsed = time.time() - t0
            out = ((res.stdout or "") + "\n" + (res.stderr or "")).strip()
            self.write_debug_file(
                f"[{ip}] [{step_name}] ({elapsed:.2f}s, rc={res.returncode}) SCRIPT:\n{shell_cmd}\n"
                f"   -> OUTPUT: {out}"
            )
            return out
        except Exception as e:
            self.write_debug_file(
                f"[{ip}] [{step_name}] EXCEPTION: {e}\n{traceback.format_exc()}"
            )
            return f"ERR: {e}"

    def collect_device_diagnostics(self, ip, reason=""):
        """Thu thập toàn bộ thông số chẩn đoán của mạch khi gặp lỗi"""
        self.write_debug_file(
            f"\n--- BAT DAU CHAN DOAN CHI TIET CHO MACH [{ip}] (Ly do: {reason}) ---"
        )
        diag_cmd = (
            "echo '=== ID & WHOAMI ===' ; id ; "
            "echo '=== DEVICE PROPS ===' ; getprop ro.product.model ; getprop ro.build.version.release ; getprop ro.build.display.id ; "
            "echo '=== DISK SPACE (/data & /sdcard) ===' ; df -h /data /data/local/tmp /sdcard 2>&1 ; "
            "echo '=== LS /data/local/tmp ===' ; ls -la /data/local/tmp 2>&1 ; "
            "echo '=== INSTALLED PACKAGES (SGL/ANYDESK/RADIO/ICS) ===' ; pm list packages | grep -iE 'sgl|anydesk|radio|audio|ics' 2>&1 ; "
            "echo '=== LOGCAT PACKAGE MANAGER (LAST 40 LINES) ===' ; logcat -d -t 40 | grep -iE 'PackageManager|Install|anydesk|autosetup|Finsky|Verify' 2>&1"
        )
        out = self.run_adb_root(
            ip, diag_cmd, timeout=25, step_name="DIAGNOSTICS"
        )
        self.write_debug_file(
            f"--- KET QUA CHAN DOAN [{ip}] ---\n{out}\n--------------------------------------------\n"
        )

    def install_apk_safe(self, ip, apk_filename, timeout=180):
        """
        Thử tuần tự 3 phương pháp cài APK và ghi log từng phương pháp:
        1. Push vào /data/local/tmp/ + pm install qua Root
        2. Push vào /data/local/tmp/ + pm install qua Shell thường
        3. adb install --no-streaming -r -g trực tiếp từ PC
        """
        # Đảm bảo luôn dùng đường dẫn tuyệt đối đầy đủ của APK trên máy tính
        full_apk_path = os.path.join(BASE_DIR, apk_filename) if not os.path.isabs(apk_filename) else apk_filename
        if not os.path.isfile(full_apk_path):
            full_apk_path = os.path.abspath(apk_filename)
        if not os.path.isfile(full_apk_path) and "autosetup" in apk_filename.lower():
            for candidate in (
                os.path.join(BASE_DIR, "android_agent", "app", "build", "outputs", "apk", "debug", "app-debug.apk"),
                r"D:\Code\AutoSetup\app\build\outputs\apk\debug\app-debug.apk",
            ):
                if os.path.isfile(candidate):
                    full_apk_path = candidate
                    break

        remote_tmp = f"/data/local/tmp/sgl_tmp_{ip.split('.')[-1]}.apk"
        file_size = os.path.getsize(full_apk_path) if os.path.isfile(full_apk_path) else 0
        self.write_debug_file(
            f"[{ip}] === BAT DAU CAI APK: {full_apk_path} (Size: {file_size} bytes) ==="
        )

        self.run_adb(
            ip,
            ["shell", f"rm -f {remote_tmp}"],
            timeout=10,
            step_name="CLEAN_TMP",
        )

        # Phương pháp 1: Push + pm install (Root)
        push_res = self.run_adb(
            ip,
            ["push", full_apk_path, remote_tmp],
            timeout=timeout,
            step_name=f"PUSH_{os.path.basename(apk_filename)}",
        )
        if (
            "error:" not in push_res.lower()
            and "offline" not in push_res.lower()
        ):
            install_cmd = (
                f"chmod 644 {remote_tmp} ; "
                f"ls -la {remote_tmp} ; "
                f"pm install -r -g {remote_tmp} 2>&1 ; "
                f"rm -f {remote_tmp}"
            )
            res_root = self.run_adb_root(
                ip,
                install_cmd,
                timeout=timeout,
                step_name=f"PM_INSTALL_ROOT_{os.path.basename(apk_filename)}",
            )
            if "Success" in res_root:
                return res_root

            # Phương pháp 2: Nếu Root pm install lỗi, thử qua shell thường
            self.run_adb(
                ip,
                ["push", full_apk_path, remote_tmp],
                timeout=timeout,
                step_name=f"RE_PUSH_{os.path.basename(apk_filename)}",
            )
            res_shell = self.run_adb(
                ip,
                [
                    "shell",
                    f"chmod 644 {remote_tmp} ; pm install -r -g {remote_tmp} 2>&1 ; rm -f {remote_tmp}",
                ],
                timeout=timeout,
                step_name=f"PM_INSTALL_SHELL_{os.path.basename(apk_filename)}",
            )
            if "Success" in res_shell:
                return res_shell
        else:
            res_root = f"Push thất bại: {push_res}"
            res_shell = ""

        # Phương pháp 3: Dự phòng gọi adb install --no-streaming
        res_no_stream = self.run_adb(
            ip,
            ["install", "--no-streaming", "-r", "-g", full_apk_path],
            timeout=timeout,
            step_name=f"ADB_INSTALL_NO_STREAM_{os.path.basename(apk_filename)}",
        )
        if "Success" in res_no_stream:
            return res_no_stream

        combined_err = (
            f"Cach1(Root): {res_root} | Cach2(Shell): {res_shell} |"
            f" Cach3(NoStream): {res_no_stream}"
        )
        self.collect_device_diagnostics(
            ip, reason=f"Loi cai {apk_filename}: {combined_err}"
        )
        return combined_err

    def read_mac_address(self, ip):
        cmd = (
            "cat /sys/class/net/eth0/address 2>/dev/null ; "
            "cat /sys/class/net/wlan0/address 2>/dev/null ; "
            "ip link show eth0 2>/dev/null ; "
            "ifconfig eth0 2>/dev/null ; "
            "getprop ro.boot.mac 2>/dev/null ; "
            "getprop ro.mac 2>/dev/null"
        )
        out = self.run_adb(ip, ["shell", cmd], timeout=8, step_name="READ_MAC")
        m = re.search(r"([0-9A-Fa-f]{2}(?::[0-9A-Fa-f]{2}){5})", out)
        if m:
            mac_clean = m.group(1).replace(":", "").upper()
            if mac_clean != "000000000000":
                return mac_clean
        m2 = re.search(r"\b([0-9A-Fa-f]{12})\b", out)
        if m2:
            return m2.group(1).upper()
        return "KHÔNG_RÕ_MAC"

    def read_anydesk_id(self, ip):
        cmd = (
            "for base in "
            "/data_mirror/data_de/null/0/com.anydesk.anydeskandroid "
            "/data_mirror/data_ce/null/0/com.anydesk.anydeskandroid "
            "/data/user_de/0/com.anydesk.anydeskandroid "
            "/data/user/0/com.anydesk.anydeskandroid "
            "/data/data/com.anydesk.anydeskandroid; do "
            '  for f in "$base/files/.anydesk/system.conf" "$base/files/.anydesk/service.conf" "$base/files/system.conf"; do '
            '    if [ -f "$f" ]; then '
            "      grep 'ad.anynet.id=' \"$f\" 2>/dev/null | head -n 1 ; "
            "    fi; "
            "  done; "
            "done 2>/dev/null"
        )
        out = self.run_adb_root(ip, cmd, timeout=8, step_name="READ_ANYDESK_ID")
        m = re.search(r"ad\.anynet\.id=(\d{7,12})", out)
        if m:
            return m.group(1)
        return ""

    def check_anydesk_installed(self, ip):
        """
        Kiểm tra thiết bị đã cài AnyDesk chưa.
        Trả về tuple: (has_anydesk: bool, anydesk_id: str)
        """
        pkg_out = self.run_adb(
            ip,
            ["shell", "pm list packages com.anydesk.anydeskandroid 2>/dev/null"],
            timeout=8,
            step_name="CHECK_ANYDESK_PKG",
        )
        has_pkg = "package:com.anydesk.anydeskandroid" in pkg_out
        ad_id = self.read_anydesk_id(ip)
        if has_pkg or bool(ad_id):
            return True, (ad_id if ad_id else "Đã cài APK")
        return False, ""

    # =========================================================================
    # QUẢN LÝ 2 CHẾ ĐỘ QUÉT NGẦM: (1) AUTO DÒ & CÀI | (2) CHỈ AUTO DÒ
    # =========================================================================
    def _update_mode_buttons_ui(self):
        if self.scan_mode == "AUTO_INSTALL":
            self.btn_auto_install._is_active_mode = True
            self.btn_auto_install.config(
                text="🟢  Auto Dò & Cài: BẬT",
                fg="#FFFFFF",
                bg="#059669",
                highlightbackground="#059669",
            )
            self.btn_auto_scan_only._is_active_mode = False
            self.btn_auto_scan_only.config(
                text="📡  Chỉ Auto Dò: TẮT",
                fg="#0369A1",
                bg=BG_PANEL,
                highlightbackground="#7DD3FC",
            )
        elif self.scan_mode == "SCAN_ONLY":
            self.btn_auto_install._is_active_mode = False
            self.btn_auto_install.config(
                text="🔁  Auto Dò & Cài: TẮT",
                fg="#047857",
                bg=BG_PANEL,
                highlightbackground="#6EE7B7",
            )
            self.btn_auto_scan_only._is_active_mode = True
            self.btn_auto_scan_only.config(
                text="🟢  Chỉ Auto Dò: BẬT",
                fg="#FFFFFF",
                bg="#0284C7",
                highlightbackground="#0284C7",
            )
        else:
            self.btn_auto_install._is_active_mode = False
            self.btn_auto_install.config(
                text="🔁  Auto Dò & Cài: TẮT",
                fg="#047857",
                bg=BG_PANEL,
                highlightbackground="#6EE7B7",
            )
            self.btn_auto_scan_only._is_active_mode = False
            self.btn_auto_scan_only.config(
                text="📡  Chỉ Auto Dò: TẮT",
                fg="#0369A1",
                bg=BG_PANEL,
                highlightbackground="#7DD3FC",
            )

    def toggle_auto_install_mode(self):
        """Bật/tắt chế độ 1: Tự động dò liên tục & Tự động cài GĐ1 ngay khi thấy mạch mới"""
        if self.scan_mode == "AUTO_INSTALL":
            self.scan_mode = "OFF"
            self._update_mode_buttons_ui()
            self.log("⏸ Đã TẮT chế độ [AUTO_DÒ_&_CÀI].")
            return

        if not self._ensure_system_unlocked():
            return

        missing = [
            f
            for f in [APK_AUTOSETUP, APK_ANYDESK, APK_ADCONTROL, APK_RADIO_36]
            if not os.path.isfile(f)
        ]
        if missing:
            messagebox.showerror(
                "Thiếu file bộ cài GĐ1",
                "Không tìm thấy các file APK sau:\n- " + "\n- ".join(missing),
            )
            return

        was_off = self.scan_mode == "OFF"
        cur_subnet = self.ent_subnet.get().strip()
        if cur_subnet:
            with self.state_lock:
                self._monitor_subnet = cur_subnet
        self.scan_mode = "AUTO_INSTALL"
        self._update_mode_buttons_ui()
        self.log(
            "⚡ Đã BẬT [AUTO_DÒ_&_CÀI]: Cắm mạch tới đâu -> Tự động dò & chạy Bộ cài GĐ1 luôn tới đó!"
        )
        if was_off:
            threading.Thread(
                target=self._continuous_scan_daemon, daemon=True
            ).start()

    def toggle_scan_only_mode(self):
        """Bật/tắt chế độ 2: Chỉ tự động dò liên tục đưa lên bảng, để người dùng tự tích chọn mạch cần cài"""
        if self.scan_mode == "SCAN_ONLY":
            self.scan_mode = "OFF"
            self._update_mode_buttons_ui()
            self.log("⏸ Đã TẮT chế độ [CHỈ_AUTO_DÒ].")
            return

        if not self._ensure_system_unlocked():
            return

        was_off = self.scan_mode == "OFF"
        cur_subnet = self.ent_subnet.get().strip()
        if cur_subnet:
            with self.state_lock:
                self._monitor_subnet = cur_subnet
        self.scan_mode = "SCAN_ONLY"
        self._update_mode_buttons_ui()
        self.log(
            "📡 Đã BẬT [CHỈ_AUTO_DÒ]: Tự động phát hiện mọi mạch mới cắm vào mạng & kiểm tra AnyDesk (Không tự cài). Bạn hãy tích [X] các mạch muốn cài rồi bấm [🚀 03 // CÀI_MẠCH_ĐANG_CHỌN]!"
        )
        if was_off:
            threading.Thread(
                target=self._continuous_scan_daemon, daemon=True
            ).start()

    def _continuous_scan_daemon(self):
        """Luồng quét ngầm liên tục, hoạt động cho cả 2 chế độ AUTO_INSTALL và SCAN_ONLY"""
        while self.scan_mode != "OFF":
            if not self.is_scanning_now:
                subnet = self.ent_subnet.get().strip()
                if subnet:
                    auto_install = self.scan_mode == "AUTO_INSTALL"
                    self._execute_scan_pass(
                        subnet, auto_trigger_install=auto_install
                    )

            try:
                interval = max(2, int(self.ent_interval.get().strip()))
            except Exception:
                interval = 4

            for _ in range(interval * 4):
                if self.scan_mode == "OFF":
                    return
                time.sleep(0.25)

    def trigger_manual_scan_once(self):
        """Quét 1 lần duy nhất và chỉ hiển thị lên bảng để người dùng chọn"""
        subnet = self.ent_subnet.get().strip()
        if not subnet:
            messagebox.showwarning(
                "Thiếu thông tin", "Vui lòng nhập dải mạng LAN (VD: 192.168.1)"
            )
            return
        with self.state_lock:
            self._monitor_subnet = subnet
        if self.is_scanning_now:
            self.log("⏳ Đang có một chu kỳ quét chạy ngầm, vui lòng đợi vài giây...")
            return
        self.log(
            f"🔍 Đang dò 1 lần dải mạng {subnet}.1 -> .254 (Chế độ chỉ dò - Bạn tự chọn mạch để cài)..."
        )
        threading.Thread(
            target=self._execute_scan_pass,
            args=(subnet, False),
            daemon=True,
        ).start()

    def _probe_single_ip_fast(self, ip, auto_trigger_install):
        """
        Kiểm tra cổng 5555 của IP.
        - Bỏ qua các IP đang cài đặt.
        - Nếu ở chế độ CHỈ_AUTO_DÒ và IP đã nằm trên bảng ở trạng thái 'ready'/'done'/'skipped'
          thì bỏ qua không quét đè lại để giữ nguyên dấu tích [X] của người dùng!
        """
        with self.state_lock:
            if ip in self.active_installing_ips:
                return None
            if ip in self.devices:
                st = self.devices[ip]["state"]
                mac_known = self.devices[ip]["mac"] not in (
                    "KHÔNG_RÕ_MAC",
                    "ĐANG_ĐỌC...",
                )
                if st in ("done", "skipped") and mac_known:
                    return None
                if not auto_trigger_install and st == "ready" and mac_known:
                    return None

        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        sock.settimeout(0.30)
        result = sock.connect_ex((ip, ADB_PORT))
        sock.close()
        if result != 0:
            return None

        r_con = subprocess.run(
            [ADB_BIN, "connect", f"{ip}:{ADB_PORT}"],
            capture_output=True,
            text=True,
            timeout=6,
            creationflags=CREATE_NO_WINDOW,
        )
        self.write_debug_file(
            f"[{ip}] PROBE_CONNECT: {(r_con.stdout or '').strip()}"
        )
        time.sleep(0.25)

        mac = self.read_mac_address(ip)
        has_anydesk, ad_id = self.check_anydesk_installed(ip)
        return (ip, mac, has_anydesk, ad_id)

    def _execute_scan_pass(self, subnet, auto_trigger_install=False):
        if self.is_scanning_now:
            return
        self.is_scanning_now = True
        try:
            ips = [f"{subnet}.{i}" for i in range(1, 255)]
            newly_discovered = []

            with ThreadPoolExecutor(max_workers=64) as scan_pool:
                futures = {
                    scan_pool.submit(
                        self._probe_single_ip_fast, ip, auto_trigger_install
                    ): ip
                    for ip in ips
                }
                for future in as_completed(futures):
                    res = future.result()
                    if res:
                        newly_discovered.append(res)

            newly_discovered.sort(key=lambda x: int(x[0].split(".")[-1]))

            for ip, mac, has_anydesk, ad_id in newly_discovered:
                with self.state_lock:
                    if ip in self.active_installing_ips:
                        continue
                    already_installed_mac = (
                        mac != "KHÔNG_RÕ_MAC" and mac in self.installed_macs
                    )
                    # Giữ nguyên lựa chọn [X]/[ ] nếu mạch đã có trên bảng
                    prev_selected = (
                        self.devices[ip]["selected"]
                        if ip in self.devices
                        else None
                    )

                # TRƯỜNG HỢP 1: Mạch đã được cài trong phiên hoặc ĐÃ CÓ ANYDESK
                if already_installed_mac or has_anydesk:
                    with self.state_lock:
                        if mac != "KHÔNG_RÕ_MAC":
                            self.skipped_macs.add(mac)
                    self.upsert_device_row(
                        ip,
                        mac=mac,
                        anydesk=ad_id if ad_id else "Đã có AnyDesk",
                        selected=False,
                        state="skipped",
                        status=f"⏭ [SKIPPED] Đã cài AnyDesk ({ad_id or 'OK'}) -> Tự động bỏ qua",
                    )
                    self.log(
                        f"⏭ [{ip}] Mạch MAC={mac} đã có AnyDesk ({ad_id}) -> Bỏ qua."
                    )

                # TRƯỜNG HỢP 2: Mạch ANDROID MỚI (Chưa cài AnyDesk)
                else:
                    if auto_trigger_install:
                        # Chế độ 1: Tự động kích hoạt cài đặt GĐ1 ngay
                        self.upsert_device_row(
                            ip,
                            mac=mac,
                            anydesk="Chưa cài đặt",
                            selected=True,
                            state="running",
                            status="🎯 [MẠCH_MỚI] Chưa có AnyDesk -> Tự động kích hoạt Bộ cài GĐ1 ngay!",
                        )
                        self.log(
                            f"🎯 [{ip}] Phát hiện Android mới (MAC: {mac}) -> Tự động chạy Bộ cài GĐ1!"
                        )
                        self._dispatch_device_install(ip)
                    else:
                        # Chế độ 2 (CHỈ AUTO DÒ): Đưa lên bảng, để người dùng tự tích chọn [X]
                        sel_state = False if prev_selected is None else prev_selected
                        self.upsert_device_row(
                            ip,
                            mac=mac,
                            anydesk="Chưa cài đặt",
                            selected=sel_state,
                            state="ready",
                            status="🎯 [MẠCH_MỚI - CHƯA CÓ ANYDESK] Hãy tích [X] rồi bấm '03 // CÀI MẠCH ĐANG CHỌN'",
                        )
                        if prev_selected is None:
                            self.log(
                                f"📡 [{ip}] Phát hiện mạch mới chưa có AnyDesk (MAC: {mac}) -> Đã thêm vào bảng chờ bạn chọn!"
                            )
        finally:
            self.is_scanning_now = False

    def _dispatch_device_install(self, ip):
        """Đẩy 1 IP vào ThreadPool cài đặt ngay lập tức mà không chặn bộ quét"""
        required_files = [
            APK_AUTOSETUP,
            APK_ANYDESK,
            APK_ADCONTROL,
            APK_RADIO_36,
        ]
        missing = [f for f in required_files if not os.path.isfile(f)]
        if missing:
            self.log(
                f"❌ [{ip}] Không thể cài đặt do thiếu file APK: {', '.join(missing)}"
            )
            self.upsert_device_row(
                ip,
                state="error",
                status=f"❌ Thiếu file APK: {', '.join(missing)}",
            )
            return

        with self.state_lock:
            if ip in self.active_installing_ips:
                return
            self.active_installing_ips.add(ip)

        user = self.ent_user.get().strip()
        passwd = self.ent_pass.get().strip()

        self.install_executor.submit(
            self._install_single_device_wrapper, ip, user, passwd
        )

    def _install_single_device_wrapper(self, ip, user, passwd):
        try:
            self._install_single_device(ip, user, passwd)
        except Exception as e:
            tb = traceback.format_exc()
            self.write_debug_file(f"[{ip}] UNHANDLED EXCEPTION:\n{tb}")
            self.log(f"❌ [{ip}] Lỗi ngoại lệ: {e}")
            self.upsert_device_row(
                ip, status=f"❌ Lỗi ngoại lệ: {e}", state="error"
            )
        finally:
            with self.state_lock:
                self.active_installing_ips.discard(ip)

    def start_manual_install_selected(self):
        """Cài đặt các mạch mà người dùng đã tích chọn [X] trên bảng"""
        if not self._ensure_system_unlocked():
            return
        with self.state_lock:
            selected_ips = [
                ip
                for ip, info in self.devices.items()
                if info["selected"] and ip not in self.active_installing_ips
            ]

        if not selected_ips:
            messagebox.showinfo(
                "Chưa chọn thiết bị",
                "Bạn chưa tích chọn [X] mạch nào trên bảng (hoặc các mạch chọn đang được cài đặt)!\n\nMẹo: Click vào cột [X] ở đầu dòng hoặc bấm nút [☑ CHỌN_TẤT_CẢ].",
            )
            return

        required_files = [
            APK_AUTOSETUP,
            APK_ANYDESK,
            APK_ADCONTROL,
            APK_RADIO_36,
        ]
        missing = [f for f in required_files if not os.path.isfile(f)]
        if missing:
            messagebox.showerror(
                "Thiếu file bộ cài GĐ1",
                "Không tìm thấy các file APK sau:\n- " + "\n- ".join(missing),
            )
            return

        self.log(
            f"🚀 Bắt đầu chạy Bộ cài GĐ1 cho {len(selected_ips)} mạch bạn đã chọn: {', '.join(selected_ips)}"
        )
        for ip in selected_ips:
            self._dispatch_device_install(ip)

    def reset_for_new_batch(self):
        with self.state_lock:
            if self.active_installing_ips:
                messagebox.showwarning(
                    "Đang cài đặt",
                    f"Hiện vẫn còn {len(self.active_installing_ips)} mạch đang trong quá trình cài đặt!\nVui lòng đợi các mạch này cài xong trước khi xóa bảng.",
                )
                return
            self.devices.clear()
            self.print_history.clear()
            self._print_seq = 0

        for item in self.tree.get_children():
            self.tree.delete(item)

        self.log("♻ Đã xóa bảng danh sách và ngắt kết nối ADB cũ.")
        subprocess.run(
            [ADB_BIN, "disconnect"],
            capture_output=True,
            creationflags=CREATE_NO_WINDOW,
        )

    # =========================================================================
    # QUY TRÌNH CÀI ĐẶT GIAI ĐOẠN 1 TRÊN TỪNG MẠCH
    # =========================================================================
    def _install_single_device(self, ip, radio_user, radio_pass):
        self.write_debug_file(
            f"\n==================== BAT DAU CAI DAT MACH [{ip}] ===================="
        )
        self.collect_device_diagnostics(ip, reason="Kiem tra truoc khi cai dat")

        with self.state_lock:
            mac = self.devices.get(ip, {}).get("mac", "KHÔNG_RÕ_MAC")

        if mac in ("KHÔNG_RÕ_MAC", "ĐANG_ĐỌC..."):
            mac = self.read_mac_address(ip)
            self.upsert_device_row(ip, mac=mac)

        # BƯỚC 1: CÀI 4 FILE APK
        apks_to_install = [
            APK_AUTOSETUP,
            APK_ANYDESK,
            APK_ADCONTROL,
            APK_RADIO_36,
        ]
        for idx, apk in enumerate(apks_to_install, start=1):
            self.upsert_device_row(
                ip,
                status=f"⏳ [1/7] Đang đẩy & cài APK ({idx}/4): {apk} ...",
                state="running",
            )
            res = self.install_apk_safe(ip, apk, timeout=180)
            if "Success" not in res:
                self.log(
                    f"❌ [{ip}] Lỗi cài {apk} -> Xem chi tiết trong lan_install_debug.log"
                )
                self.upsert_device_row(
                    ip, status=f"❌ Lỗi cài {apk}: {res[:90]}", state="error"
                )
                return

        # Tạm đóng RadioStation nếu tự mở
        radio_pkg = self.run_adb_root(
            ip,
            "pm list packages -3 | cut -d':' -f2 | grep -vE 'autosetup|anydesk' | grep -iE 'radio|audio|station|streamer' | head -n 1",
            step_name="FIND_RADIO_PKG",
        ).splitlines()
        radio_pkg = radio_pkg[0].strip() if radio_pkg else ""
        if radio_pkg:
            self.run_adb_root(
                ip, f"am force-stop {radio_pkg}", step_name="STOP_RADIO"
            )

        # BƯỚC 2: CẤP QUYỀN ROOT & ACCESSIBILITY CHO ANYDESK (đã bỏ đẩy APK dự phòng, chỉ cài qua USB)
        self.upsert_device_row(
            ip,
            status="⏳ [3/7] Cấp quyền Root & hệ thống cho AnyDesk...",
            state="running",
        )
        perm_cmd = (
            "appops set com.anydesk.anydeskandroid PROJECT_MEDIA allow ; "
            "appops set com.anydesk.anydeskandroid SYSTEM_ALERT_WINDOW allow ; "
            "settings put secure enabled_accessibility_services com.anydesk.adcontrol.aosp/com.anydesk.adcontrol.AccService:com.anydesk.adcontrol.ad1/com.anydesk.adcontrol.AccService ; "
            "settings put secure accessibility_enabled 1"
        )
        self.run_adb_root(ip, perm_cmd, step_name="GRANT_ANYDESK_PERMS")

        # BƯỚC 4: KHỞI TẠO MÃ ANYDESK & NẠP MẬT KHẨU BẢO MẬT
        self.upsert_device_row(
            ip,
            status="⏳ [4/7] Khởi tạo mã AnyDesk & nạp mật khẩu bảo mật...",
            state="running",
        )
        self.run_adb_root(
            ip,
            "monkey -p com.anydesk.anydeskandroid -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1",
            step_name="LAUNCH_ANYDESK_1",
        )

        anydesk_id = ""
        for _ in range(10):
            time.sleep(1)
            anydesk_id = self.read_anydesk_id(ip)
            if anydesk_id:
                break

        ad_cfg_dir = os.path.join(BASE_DIR, "anydesk_config")
        if not os.path.isdir(ad_cfg_dir) and os.path.isdir("anydesk_config"):
            ad_cfg_dir = os.path.abspath("anydesk_config")

        if os.path.isdir(ad_cfg_dir):
            ad_tmp_dir = f"/data/local/tmp/ad_tpl_{ip.split('.')[-1]}"
            self.run_adb_root(
                ip,
                "am force-stop com.anydesk.anydeskandroid",
                step_name="STOP_ANYDESK",
            )
            time.sleep(0.8)
            self.run_adb(
                ip,
                ["push", ad_cfg_dir, ad_tmp_dir],
                timeout=30,
                step_name="PUSH_ANYDESK_TPL",
            )
            restore_cmd = (
                "for base in /data_mirror/data_de/null/0/com.anydesk.anydeskandroid "
                "/data_mirror/data_ce/null/0/com.anydesk.anydeskandroid "
                "/data/user_de/0/com.anydesk.anydeskandroid "
                "/data/user/0/com.anydesk.anydeskandroid "
                "/data/data/com.anydesk.anydeskandroid; do "
                '  target="$base/files/.anydesk"; '
                '  if [ -d "$target" ]; then '
                "    for f in service.conf system.conf user.conf; do "
                f'      if [ -s "{ad_tmp_dir}/$f" ]; then '
                '        rm -f "$target/$f.new"; '
                '        if [ -f "$target/$f" ]; then '
                "          grep -E '^ad\\.anynet\\.(id|cert|pkey|alias|register)' \"$target/$f\" > \"$target/$f.new\" 2>/dev/null || true; "
                "        fi; "
                f'        cat "{ad_tmp_dir}/$f" >> "$target/$f.new"; '
                '        mv "$target/$f.new" "$target/$f"; '
                "      fi; "
                "    done; "
                '    OWNER=$(stat -c "%u:%g" "$base" 2>/dev/null); '
                '    if [ -n "$OWNER" ]; then chown -R $OWNER "$base/files" 2>/dev/null; fi; '
                '    chmod 600 "$target"/*.conf 2>/dev/null; '
                "  fi; "
                f'  if [ -d "$base" ] && [ -d "{ad_tmp_dir}/shared_prefs" ]; then '
                '    mkdir -p "$base/shared_prefs" 2>/dev/null; '
                f'    cp -f {ad_tmp_dir}/shared_prefs/*.xml "$base/shared_prefs/" 2>/dev/null || true; '
                '    OWNER=$(stat -c "%u:%g" "$base" 2>/dev/null); '
                '    if [ -n "$OWNER" ]; then chown -R $OWNER "$base/shared_prefs" 2>/dev/null; fi; '
                '    chmod 660 "$base/shared_prefs/"*.xml 2>/dev/null; '
                "  fi; "
                "done; "
                f"rm -rf {ad_tmp_dir} ; sync"
            )
            self.run_adb_root(
                ip, restore_cmd, step_name="RESTORE_ANYDESK_CONFIG"
            )
            self.run_adb_root(
                ip,
                "monkey -p com.anydesk.anydeskandroid -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1",
                step_name="LAUNCH_ANYDESK_2",
            )
            time.sleep(2.5)

        # Kích hoạt Agent AutoSetup chạy nền & kết nối Cloud Webhook
        self.run_adb_root(
            ip,
            "am start-foreground-service com.sgl.autosetup/.AgentService ; monkey -p com.sgl.autosetup -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1",
            step_name="START_AGENT_SERVICE",
        )

        if not anydesk_id:
            for _ in range(4):
                anydesk_id = self.read_anydesk_id(ip)
                if anydesk_id:
                    break
                time.sleep(1.5)
        self.upsert_device_row(
            ip, anydesk=anydesk_id if anydesk_id else "Chưa rõ"
        )

        if not anydesk_id:
            self.collect_device_diagnostics(
                ip, reason="Khong lay duoc AnyDesk ID"
            )

        # BƯỚC 5: GHI GOOGLE SHEET
        self.upsert_device_row(
            ip,
            status="⏳ [5/7] Đang ghi AnyDesk & MAC lên Sheet 'Android Mới'...",
            state="running",
        )
        self.send_to_google_sheet("Android Mới", anydesk_id, mac)

        # BƯỚC 6: CÀI NGÀY GIỜ GMT+7 (ASIA/BANGKOK) TRƯỚC KHI ĐĂNG NHẬP RADIO
        self.upsert_device_row(
            ip,
            status="⏳ [6/7] Đặt múi giờ GMT+7 (Asia/Bangkok)...",
            state="running",
        )
        epoch_sec = int(time.time())
        epoch_ms = epoch_sec * 1000
        tz_cmd = (
            "settings put global auto_time_zone 0 ; "
            "settings put global auto_time 1 ; "
            "settings put system time_12_24 24 ; "
            "setprop persist.sys.timezone Asia/Bangkok ; "
            "cmd alarm set-timezone Asia/Bangkok 2>/dev/null ; "
            f"cmd alarm set-time {epoch_ms} 2>/dev/null ; "
            f"date @{epoch_sec} >/dev/null 2>&1 ; "
            "am broadcast -a android.intent.action.TIMEZONE_CHANGED --es time-zone Asia/Bangkok >/dev/null 2>&1 || true ; "
            "hwclock -w 2>/dev/null || true"
        )
        self.run_adb_root(ip, tz_cmd, step_name="SET_TIMEZONE_GMT7")
        time.sleep(1.5)
        self.ensure_device_online(ip)

        # BƯỚC 7: ĐĂNG NHẬP TỨC THÌ RADIO 3.6 QUA SHARED_PREFS + MỞ ỨNG DỤNG
        self.upsert_device_row(
            ip,
            status=f"⏳ [7/7] Đăng nhập tức thì Radio 3.6 ({radio_user})...",
            state="running",
        )
        if radio_user and radio_pass:
            md5_pass = hashlib.md5(str(radio_pass).encode("utf-8")).hexdigest()
            login_cmd = (
                "for pkg in vn.phitn.app.radiostation com.radiostation; do "
                "  am force-stop $pkg 2>/dev/null ; "
                "  for base in /data_mirror/data_ce/null/0/$pkg /data/user/0/$pkg /data/data/$pkg; do "
                "    if [ -d \"$base\" ]; then "
                "      mkdir -p \"$base/shared_prefs\" 2>/dev/null ; "
                "      printf '<?xml version=\"1.0\" encoding=\"utf-8\" standalone=\"yes\" ?>\\n<map>\\n    <string name=\"user_info\">{&quot;username&quot;:&quot;%s&quot;,&quot;password&quot;:&quot;%s&quot;}</string>\\n</map>\\n' "
                f"'{radio_user}' '{md5_pass}' > \"$base/shared_prefs/${{pkg}}_preferences.xml\" ; "
                "      OWNER=$(stat -c '%u:%g' \"$base\" 2>/dev/null) ; "
                "      if [ -n \"$OWNER\" ]; then chown -R $OWNER \"$base/shared_prefs\" 2>/dev/null; fi ; "
                "      chmod 660 \"$base/shared_prefs/\"*.xml 2>/dev/null ; "
                "    fi ; "
                "  done ; "
                "done ; "
                "monkey -p vn.phitn.app.radiostation -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1 || "
                "monkey -p com.radiostation -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1"
            )
            self.run_adb_root(ip, login_cmd, timeout=15, step_name="AUTO_LOGIN_RADIO")
        else:
            if not radio_pkg:
                radio_pkg = "com.radiostation"
            self.run_adb_root(
                ip,
                f"am force-stop {radio_pkg} ; monkey -p {radio_pkg} -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1",
                step_name="LAUNCH_RADIO",
            )
        time.sleep(2.5)

        with self.state_lock:
            if mac != "KHÔNG_RÕ_MAC":
                self.installed_macs.add(mac)

        self.upsert_device_row(
            ip,
            selected=False,
            state="done",
            status=f"🎉 [PWNED_OK] HOÀN TẤT GĐ1! (AnyDesk: {anydesk_id} | MAC: {mac})",
        )
        self.log(
            f"✔ [{ip}] Cài đặt GĐ1 thành công -> AnyDesk: {anydesk_id} | MAC: {mac}"
        )
        if self.var_auto_print.get():
            self._auto_print_anydesk_label(ip, anydesk_id)

    def send_to_google_sheet(self, sheet_name, anydesk_id, mac):
        csv_file = os.path.join(BASE_DIR, "Danh_sach_Android_Moi_LAN.csv")
        with log_lock:
            write_header = not os.path.isfile(csv_file)
            with open(csv_file, "a", encoding="utf-8") as f:
                if write_header:
                    f.write("Thoi_Gian,AnyDesk_ID,MAC\n")
                f.write(
                    f"{time.strftime('%Y-%m-%d %H:%M:%S')},{anydesk_id},{mac}\n"
                )

        tokens = _load_local_admin_tokens()
        body_dict = {
            "action": "register_device",
            "mac": mac,
            "anydesk_id": anydesk_id,
            "project": "Kho thiết bị" if sheet_name == "Android Mới" else sheet_name,
            "software": "Radio 3.6 (Test)",
        }
        if tokens.get("auth_token"):
            body_dict["auth_token"] = tokens["auth_token"]
        if tokens.get("legacy_token"):
            body_dict["legacy_token"] = tokens["legacy_token"]

        ssl_ctx = ssl.create_default_context()
        ssl_ctx.check_hostname = False
        ssl_ctx.verify_mode = ssl.CERT_NONE

        # 1. Ưu tiên gửi thẳng lên Supabase Cloud RPC (nhanh ~0.2s, không bị timeout LockService)
        supabase_url = tokens.get("supabase_rpc_url") or SUPABASE_RPC_URL
        supabase_key = tokens.get("supabase_apikey") or SUPABASE_PUBLISHABLE_KEY
        if supabase_url and supabase_key:
            sb_payload = json.dumps({"payload": body_dict}).encode("utf-8")
            sb_opener = urllib.request.build_opener(
                urllib.request.HTTPSHandler(context=ssl_ctx)
            )
            for attempt in range(1, 3):
                try:
                    sb_req = urllib.request.Request(
                        supabase_url,
                        data=sb_payload,
                        headers={
                            "Content-Type": "application/json; charset=UTF-8",
                            "Accept": "application/json",
                            "apikey": supabase_key,
                            "Authorization": f"Bearer {supabase_key}",
                            "User-Agent": "SGL-Device-Manager/3.6",
                        },
                        method="POST",
                    )
                    with sb_opener.open(sb_req, timeout=10) as resp:
                        body = resp.read().decode("utf-8", errors="replace")
                        self.write_debug_file(
                            f"SUPABASE_RESPONSE ({mac}, try {attempt}): HTTP {resp.status} - {body}"
                        )
                        parsed = json.loads(body)
                        if isinstance(parsed, dict) and parsed.get("status") == "ok":
                            return
                        if attempt == 2:
                            self.log(
                                f"⚠ Supabase ({mac}): {parsed.get('message', body) if isinstance(parsed, dict) else body}"
                            )
                except Exception as e:
                    self.write_debug_file(
                        f"SUPABASE_ERROR ({mac}, try {attempt}): {e}"
                    )
                    if attempt == 1:
                        time.sleep(0.8)

        # 2. Fallback sang Google Apps Script Web App (GAS @43 cũng tự động đồng bộ lại sang Supabase)
        webhook_url = tokens.get("webhook_url") or GOOGLE_SHEET_WEBHOOK_URL
        if (
            not webhook_url
            or "DAN_LINK_GOOGLE_SCRIPT" in webhook_url
        ):
            return

        try:
            payload = json.dumps(body_dict).encode("utf-8")
            req = urllib.request.Request(
                webhook_url,
                data=payload,
                headers={
                    "Content-Type": "application/json; charset=UTF-8",
                    "User-Agent": "SGL-Device-Manager/3.6",
                },
                method="POST",
            )
            opener = urllib.request.build_opener(
                urllib.request.HTTPSHandler(context=ssl_ctx),
                _NoRedirectHandler(),
            )
            with opener.open(req, timeout=15) as resp:
                body = resp.read().decode("utf-8", errors="replace")
                self.write_debug_file(
                    f"GOOGLE_SHEET_RESPONSE ({mac}): HTTP {resp.status} - {body}"
                )
                try:
                    parsed = json.loads(body)
                    if isinstance(parsed, dict) and parsed.get("status") != "ok":
                        self.log(f"⚠ Google Sheet ({mac}): {parsed.get('message', body)}")
                except Exception:
                    pass
        except Exception as e:
            self.write_debug_file(f"GOOGLE_SHEET_ERROR ({mac}): {e}")
            self.log(f"⚠ Lỗi gửi Cloud ({mac}): {e}")


if __name__ == "__main__":
    root = tk.Tk()
    app = LanMassInstallerApp(root)
    root.mainloop()
