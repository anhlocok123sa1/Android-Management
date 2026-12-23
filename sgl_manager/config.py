import os
import re
import shutil
import subprocess
import sys

BASE_DIR = (
    os.path.dirname(os.path.abspath(sys.executable))
    if getattr(sys, "frozen", False)
    else os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
)

# URL Google Apps Script Web App
# Thay đổi URL này thành Web App URL mới sau khi deploy backend/Code.gs
WEBHOOK_URL = "https://script.google.com/macros/s/AKfycbxqawYpW8SebK0EK21Cl7C2uw6vN3-Jr7vQIHSAbNxtwXA5H7c_lYRNhXuB7104P0NN/exec"

# Cổng kết nối ADB qua mạng LAN
ADB_PORT = 5555

# Mật khẩu AnyDesk mặc định cho thiết bị (Đọc từ file bí mật cục bộ .sgl_local_secret không đẩy lên Git)
_SECRET_FILE = os.path.join(BASE_DIR, ".sgl_local_secret")
DEFAULT_ANYDESK_PASS = os.environ.get("SGL_ANYDESK_PASS", "")
if not DEFAULT_ANYDESK_PASS and os.path.isfile(_SECRET_FILE):
    try:
        with open(_SECRET_FILE, "r", encoding="utf-8") as _f:
            DEFAULT_ANYDESK_PASS = _f.read().strip()
    except Exception:
        pass

# Tên các file APK tiêu chuẩn
APK_AUTOSETUP = "00_AutoSetup.apk"
APK_ANYDESK = "02_anydesk.apk"
APK_ADCONTROL = "03_adcontrol-aosp.apk"
APK_RADIO_36 = "04_Audio_3.6_productionRelease.apk"
APK_RADIO_166 = "radio.apk"
APK_ICS = "ics-android-box-202.apk"
LOCAL_BACKUP_DIR = "/sdcard/SGL_Backup_Apks"

# File log debug cho ADB và hệ thống
DEBUG_LOG_FILE = os.path.join(BASE_DIR, "lan_install_debug.log")

# Bảng màu Hacker Cyber-Ops Matrix Theme
BG_MAIN = "#030704"
BG_PANEL = "#07110A"
BG_INPUT = "#020503"
BG_TABLE = "#050C07"
FG_MATRIX = "#00FF41"
FG_CYAN = "#00F0FF"
FG_AMBER = "#FFB300"
FG_RED = "#FF1744"
FG_DIM = "#4E7A5B"
FG_TEXT = "#C8F7D2"
BORDER_NEON = "#008F24"

# Tên máy in nhãn nhiệt Windows
DEFAULT_PRINTER_NAME = "AiYin_D11"

def get_anydesk_exe():
    """Tìm đường dẫn file AnyDesk.exe trên hệ thống Windows."""
    paths = [
        os.path.expandvars(r"%ProgramFiles(x86)%\AnyDesk\AnyDesk.exe"),
        os.path.expandvars(r"%ProgramFiles%\AnyDesk\AnyDesk.exe"),
        os.path.expandvars(r"%LocalAppData%\AnyDesk\AnyDesk.exe"),
        os.path.expandvars(r"%AppData%\AnyDesk\AnyDesk.exe"),
        os.path.expandvars(r"%USERPROFILE%\Downloads\AnyDesk.exe"),
        os.path.expandvars(r"%USERPROFILE%\Downloads\anydesk.exe"),
        os.path.expandvars(r"%USERPROFILE%\Desktop\AnyDesk.exe"),
        "anydesk"
    ]
    for p in paths:
        if os.path.isfile(p):
            return p
    if shutil.which("anydesk"):
        return "anydesk"
    return None

def _win_normal_startupinfo():
    """Đảm bảo cửa sổ GUI (AnyDesk) luôn hiện bình thường, không kế thừa trạng thái ẩn/thu nhỏ từ tiến trình cha."""
    if os.name != "nt":
        return None
    si = subprocess.STARTUPINFO()
    si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
    si.wShowWindow = 1  # SW_SHOWNORMAL
    return si


def open_anydesk_session(ad_id: str, password: str = DEFAULT_ANYDESK_PASS, clipboard_fn=None):
    """
    Khởi chạy AnyDesk kết nối tới remote ID và tự động nạp mật khẩu unattended access qua pipe (--with-password).
    Đồng thời sao chép mật khẩu vào Clipboard dự phòng.
    """
    if not ad_id or "Chưa" in str(ad_id) or "KHONG" in str(ad_id):
        return False, "Thiết bị này chưa có AnyDesk ID!"
    
    clean_id = re.sub(r"\D", "", str(ad_id))
    if not clean_id:
        return False, "Mã AnyDesk ID không hợp lệ!"

    # Sao chép sẵn mật khẩu vào Clipboard để người dùng có thể Ctrl+V bất cứ lúc nào
    if clipboard_fn:
        try:
            clipboard_fn(password)
        except Exception:
            pass
    elif os.name == "nt" and password:
        try:
            subprocess.run(
                ["clip"],
                input=str(password).encode("utf-8"),
                check=False,
                creationflags=0x08000000,
            )
        except Exception:
            pass

    exe = get_anydesk_exe()
    if not exe:
        return False, "Không tìm thấy file AnyDesk.exe trên máy tính.\nĐã sao chép mật khẩu vào Clipboard."

    try:
        # Khong truyen CREATE_NO_WINDOW cho ung dung GUI (AnyDesk.exe) de tranh an cua so/gian doan pipe tren Windows
        popen_kwargs = {
            "stdin": subprocess.PIPE,
            "stdout": subprocess.DEVNULL,
            "stderr": subprocess.DEVNULL,
        }
        si = _win_normal_startupinfo()
        if si is not None:
            popen_kwargs["startupinfo"] = si
        if os.name == "nt":
            popen_kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP
        proc = subprocess.Popen(
            [exe, clean_id, "--with-password"],
            **popen_kwargs,
        )
        if proc.stdin:
            try:
                proc.stdin.write((str(password or "") + "\r\n").encode("utf-8"))
                proc.stdin.flush()
            finally:
                proc.stdin.close()
        return True, f"Đang kết nối AnyDesk ID: {clean_id} (Đã tự động nạp mật khẩu)"
    except Exception as e:
        return False, f"Lỗi khởi chạy AnyDesk: {e}"

def open_anydesk_file_transfer(ad_id: str):
    """Mở cửa sổ truyền file chuyên dụng của AnyDesk."""
    if not ad_id or "Chưa" in str(ad_id):
        return False, "Thiết bị này chưa có AnyDesk ID!"
    clean_id = re.sub(r"\D", "", str(ad_id))
    if not clean_id:
        return False, "Mã AnyDesk ID không hợp lệ!"
    exe = get_anydesk_exe()
    if not exe:
        return False, "Không tìm thấy file AnyDesk.exe trên máy tính."
    try:
        popen_kwargs = {}
        si = _win_normal_startupinfo()
        if si is not None:
            popen_kwargs["startupinfo"] = si
        subprocess.Popen([exe, clean_id, "--file-transfer"], **popen_kwargs)
        return True, f"Đã mở cửa sổ truyền file AnyDesk tới ID: {clean_id}"
    except Exception as e:
        return False, f"Lỗi mở truyền file AnyDesk: {e}"

def open_explorer_select_file(file_path: str):
    """Mở thư mục trên máy tính và trỏ sẵn con trỏ vào file APK."""
    abs_path = os.path.abspath(file_path)
    if os.path.isfile(abs_path):
        subprocess.Popen(["explorer.exe", f"/select,{abs_path}"])
        return True
    return False
