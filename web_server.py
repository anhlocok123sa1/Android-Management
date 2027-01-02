import atexit
import hashlib
import http.server
import json
import os
import re
import socket
import socketserver
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
import urllib.request
import webbrowser
from sgl_manager.config import DEFAULT_ANYDESK_PASS, WEBHOOK_URL, open_anydesk_session
from sgl_manager.kill_switch import KillSwitchGuard, KillSwitchStatus
from sgl_manager.printer_engine import (
    print_anydesk_barcode_label,
    print_anydesk_only_label,
    print_box_label,
    print_iot_barcode_label,
)
from sgl_manager.token_store import load_token_dict, save_token_dict
from sgl_manager.webhook import WebhookClient

PORT = 8080
BASE_DIR = (
    os.path.dirname(os.path.abspath(sys.executable))
    if getattr(sys, "frozen", False)
    else os.path.dirname(os.path.abspath(__file__))
)
WEB_DIR = os.path.join(BASE_DIR, "web")
TOKEN_FILE = os.path.join(BASE_DIR, ".sgl_local_token")
SUPABASE_RPC_URL = "https://ecxzwxjalcifpiuskdty.supabase.co/rest/v1/rpc/sgl_webhook"
SUPABASE_PUBLISHABLE_KEY = "sb_publishable_-GlsGNPcgUkdJQ9Bhmfn8g_a9f1Cd46"
ACTIVE_TUNNEL_URL = ""
TUNNEL_CLOUD_SYNCED = False
MAX_REQUEST_BODY_BYTES = 65536
_STATE_LOCK = threading.Lock()
_REMOTE_AUTH_CACHE = {}
_KILL_SWITCH_GUARD = KillSwitchGuard(allowed_ttl_sec=10.0, blocked_ttl_sec=4.0)


def check_kill_switch_allowed(force: bool = False) -> KillSwitchStatus:
    """Kiểm tra Phích cắm hệ thống (Fail-Closed: khóa nếu hệ thống TẮT hoặc mất kết nối Cloud)."""
    return _KILL_SWITCH_GUARD.check(force=force)
_PROXY_HEADER_NAMES = (
    "CF-Connecting-IP",
    "Cf-Ray",
    "X-Forwarded-For",
    "X-Real-IP",
    "Forwarded",
)
_ALLOWED_ORIGIN_EXACT = {"https://anhlocok123sa1.github.io"}
_LOCALHOST_ORIGIN_RE = re.compile(r"^http://(localhost|127\.0\.0\.1):(8080|1848\d|1849\d)$", re.IGNORECASE)
_PRINT_TICKET_RE = re.compile(r"^sgl_prtk_[0-9a-f]{64}$")
_MAX_REMOTE_AUTH_CACHE_SIZE = 500


def _cache_remote_auth(cache_key: str, expires_at: float, allowed: bool, now: float) -> None:
    """Lưu kết quả xác thực từ xa với giới hạn kích thước cache (gọi dưới _STATE_LOCK)."""
    if cache_key in _REMOTE_AUTH_CACHE:
        _REMOTE_AUTH_CACHE.pop(cache_key, None)
    if len(_REMOTE_AUTH_CACHE) >= _MAX_REMOTE_AUTH_CACHE_SIZE:
        expired_keys = [k for k, v in _REMOTE_AUTH_CACHE.items() if not v or v[0] <= now]
        for k in expired_keys:
            _REMOTE_AUTH_CACHE.pop(k, None)
    while len(_REMOTE_AUTH_CACHE) >= _MAX_REMOTE_AUTH_CACHE_SIZE:
        oldest_key = next(iter(_REMOTE_AUTH_CACHE))
        _REMOTE_AUTH_CACHE.pop(oldest_key, None)
    _REMOTE_AUTH_CACHE[cache_key] = (expires_at, allowed)


def _safe_print(msg: str = "") -> None:
    """In log an toàn trên console Windows CP1252 (tránh UnicodeEncodeError với emoji/tiếng Việt)."""
    text = str(msg)
    try:
        print(text)
    except UnicodeEncodeError:
        enc = getattr(sys.stdout, "encoding", None) or "ascii"
        safe = text.encode(enc, errors="replace").decode(enc, errors="replace")
        print(safe)


def is_allowed_origin(origin: str) -> bool:
    """Kiểm tra Origin có nằm trong danh sách cho phép (GitHub Pages, localhost, SGL_ALLOWED_ORIGINS)."""
    clean = str(origin or "").strip().rstrip("/")
    if not clean:
        return False
    if clean in _ALLOWED_ORIGIN_EXACT or _LOCALHOST_ORIGIN_RE.match(clean):
        return True
    extra = os.environ.get("SGL_ALLOWED_ORIGINS", "")
    for item in extra.split(","):
        candidate = item.strip().rstrip("/")
        if candidate and clean == candidate:
            return True
    return False


def is_valid_gas_webhook_url(url: str) -> bool:
    """Chỉ chấp nhận URL Google Apps Script hợp lệ qua HTTPS để tránh SSRF & lộ token."""
    raw = str(url or "").strip()
    if not raw:
        return False
    try:
        parsed = urllib.parse.urlparse(raw)
        return parsed.scheme == "https" and (parsed.hostname or "").lower() == "script.google.com"
    except Exception:
        return False


def verify_remote_print_auth(auth_token: str, legacy_token: str = "", print_ticket: str = "") -> tuple:
    """Xác thực print_ticket (ưu tiên) hoặc token từ xa qua Supabase và kiểm tra quyền devices.print."""
    ticket = str(print_ticket or "").strip()
    tok = str(auth_token or "").strip()
    leg = str(legacy_token or "").strip()

    if ticket:
        if not _PRINT_TICKET_RE.fullmatch(ticket):
            return False, "Print ticket không hợp lệ"

        cache_key = "ticket:" + hashlib.sha256(ticket.encode("utf-8")).hexdigest()
        now = time.time()
        with _STATE_LOCK:
            cached = _REMOTE_AUTH_CACHE.get(cache_key)
            if cached and cached[0] > now:
                return cached[1], ("ok" if cached[1] else "Print ticket hết hạn hoặc không tồn tại")

        payload_obj = {
            "action": "verify_print_ticket",
            "print_ticket": ticket,
        }
        try:
            req = urllib.request.Request(
                SUPABASE_RPC_URL,
                data=json.dumps({"payload": payload_obj}).encode("utf-8"),
                headers={
                    "Content-Type": "application/json",
                    "apikey": SUPABASE_PUBLISHABLE_KEY,
                },
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=10) as resp:
                res = json.loads(resp.read().decode("utf-8"))
            allowed = isinstance(res, dict) and res.get("status") == "ok" and res.get("allowed") is True
            with _STATE_LOCK:
                _cache_remote_auth(cache_key, now + (30 if allowed else 15), allowed, now)
            msg = "ok" if allowed else str((res.get("message") if isinstance(res, dict) else "") or "Print ticket hết hạn hoặc không tồn tại")
            return allowed, msg
        except Exception as exc:
            return False, f"Lỗi xác thực print ticket: {exc}"

    if not tok and not leg:
        return False, "Thiếu token xác thực để in từ xa"

    cache_key = "auth:" + hashlib.sha256(f"{tok}:{leg}".encode("utf-8")).hexdigest()
    now = time.time()
    with _STATE_LOCK:
        cached = _REMOTE_AUTH_CACHE.get(cache_key)
        if cached and cached[0] > now:
            return cached[1], ("ok" if cached[1] else "Không có quyền in tem")

    payload_obj = {
        "action": "verify_auth",
        "auth_token": tok,
        "legacy_token": leg,
    }
    try:
        req = urllib.request.Request(
            SUPABASE_RPC_URL,
            data=json.dumps({"payload": payload_obj}).encode("utf-8"),
            headers={
                "Content-Type": "application/json",
                "apikey": SUPABASE_PUBLISHABLE_KEY,
            },
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=10) as resp:
            res = json.loads(resp.read().decode("utf-8"))
        user = res.get("user") if isinstance(res, dict) else None
        if not isinstance(res, dict) or res.get("status") != "ok" or not isinstance(user, dict):
            with _STATE_LOCK:
                _cache_remote_auth(cache_key, now + 15, False, now)
            return False, "Token xác thực không hợp lệ hoặc đã hết hạn"

        perms = user.get("permissions") or []
        role = str(user.get("role") or "").strip().lower()
        allowed = (role == "super_admin") or ("devices.print" in perms)
        with _STATE_LOCK:
            _cache_remote_auth(cache_key, now + (30 if allowed else 15), allowed, now)
        return allowed, ("ok" if allowed else "Tài khoản không có quyền devices.print")
    except Exception as exc:
        return False, f"Lỗi xác thực quyền in từ xa: {exc}"


def verify_token_overwrite_auth(auth_token: str, legacy_token: str = "") -> tuple:
    """Xác thực quyền super_admin hoặc devices.print_host trước khi ghi đè token cục bộ."""
    tok = str(auth_token or "").strip()
    leg = str(legacy_token or "").strip()
    if not tok and not leg:
        return False, 401, "Thiếu token xác thực để ghi đè token cục bộ"
    try:
        res = post_supabase_rpc(
            {"action": "verify_auth", "auth_token": tok, "legacy_token": leg},
            timeout=10,
        )
        user = res.get("user") if isinstance(res, dict) else None
        if not isinstance(res, dict) or res.get("status") != "ok" or not isinstance(user, dict):
            return False, 401, "Token xác thực không hợp lệ hoặc đã hết hạn"
        role = str(user.get("role") or "").strip().lower()
        perms = user.get("permissions") or []
        if role != "super_admin" and "devices.print_host" not in perms:
            return False, 403, "Tài khoản không có quyền devices.print_host"
        return True, 200, "ok"
    except Exception as exc:
        return False, 401, f"Lỗi xác thực token ghi đè: {exc}"


def load_local_admin_tokens() -> dict:
    """Đọc token xác thực Admin cục bộ (.sgl_local_token, mã hóa DPAPI trên Windows) để tự đẩy link Tunnel lên Cloud."""
    with _STATE_LOCK:
        return load_token_dict(TOKEN_FILE, migrate_plaintext=True)


def save_local_admin_tokens(
    auth_token: str,
    legacy_token: str = "",
    webhook_url: str = "",
    force_replace: bool = False,
) -> bool:
    """Lưu token cục bộ (ghi nguyên tử, mã hóa DPAPI trên Windows, không đẩy lên Git) để tự đồng bộ Tunnel & nhận lệnh in USB.

    Nếu máy xưởng đang giữ Service Token dài hạn (`sgl_svc_...`), phiên trình duyệt 7 ngày (`sgl_sess_...`)
    sẽ không ghi đè nó trừ khi `force_replace=True`.
    """
    new_auth = str(auth_token or "").strip()
    new_legacy = str(legacy_token or "").strip()
    if not new_auth and not new_legacy:
        return False
    clean_wh = str(webhook_url or "").strip()
    safe_wh = clean_wh if is_valid_gas_webhook_url(clean_wh) else WEBHOOK_URL
    with _STATE_LOCK:
        existing = load_token_dict(TOKEN_FILE, migrate_plaintext=False)
        existing_auth = str(existing.get("auth_token") or "").strip()
        if (
            existing_auth.startswith("sgl_svc_")
            and not new_auth.startswith("sgl_svc_")
            and not force_replace
        ):
            final_auth = existing_auth
            final_legacy = ""
            final_wh = safe_wh if is_valid_gas_webhook_url(clean_wh) else (existing.get("webhook_url") or WEBHOOK_URL)
        elif new_auth.startswith("sgl_svc_"):
            final_auth = new_auth
            final_legacy = ""
            final_wh = safe_wh
        else:
            final_auth = new_auth
            final_legacy = new_legacy
            final_wh = safe_wh

        payload = {
            "auth_token": final_auth,
            "legacy_token": final_legacy,
            "webhook_url": final_wh,
        }
        return save_token_dict(TOKEN_FILE, payload, base_dir=BASE_DIR)


def post_supabase_rpc(payload_obj: dict, timeout: int = 12) -> dict:
    """Gọi RPC public.sgl_webhook trên Supabase."""
    req = urllib.request.Request(
        SUPABASE_RPC_URL,
        data=json.dumps({"payload": payload_obj}).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "apikey": SUPABASE_PUBLISHABLE_KEY,
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        data = json.loads(resp.read().decode("utf-8"))
        return data if isinstance(data, dict) else {}


def is_usb_printer_attached() -> bool:
    """Kiểm tra nhanh máy in nhãn USB vật lý có đang cắm trên máy Windows này không."""
    if os.environ.get("SGL_MOCK_PRINT") == "1":
        return True
    if os.name == "nt":
        try:
            import winreg
            with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"SYSTEM\CurrentControlSet\Services\usbprint\Enum") as k:
                cnt, _ = winreg.QueryValueEx(k, "Count")
                return int(cnt or 0) > 0
        except OSError:
            return False
        except Exception:
            return False
    return True


def notify_supabase_print_host_offline(host_id: str) -> None:
    """Báo tắt Host USB trên Supabase khi dừng server hoặc rút cáp USB."""
    clean_id = str(host_id or "").strip()
    if not clean_id:
        return
    tokens = load_local_admin_tokens()
    auth_token = str(tokens.get("auth_token", "") or "").strip()
    legacy_token = "" if auth_token.startswith("sgl_svc_") else str(tokens.get("legacy_token", "") or "").strip()
    if not auth_token and not legacy_token:
        return
    try:
        post_supabase_rpc({
            "action": "print_host_offline",
            "host_id": clean_id,
            "auth_token": auth_token,
            "legacy_token": legacy_token,
        }, timeout=5)
    except Exception:
        pass


def run_supabase_print_queue_once(host_id: str, host_name: str) -> tuple:
    """
    Thực hiện 1 nhịp heartbeat + nhận & in tối đa 1 tem từ hàng đợi Supabase print_jobs (transport='local').
    Trả về (ok: bool, state_str: str, next_delay_sec: float).
    """
    ks = check_kill_switch_allowed()
    if not ks.allowed:
        return False, ks.code, 10.0

    tokens = load_local_admin_tokens()
    auth_token = str(tokens.get("auth_token", "") or "").strip()
    legacy_token = "" if auth_token.startswith("sgl_svc_") else str(tokens.get("legacy_token", "") or "").strip()
    if not auth_token and not legacy_token:
        return False, "missing_token", 10.0

    try:
        hb_res = post_supabase_rpc({
            "action": "print_host_heartbeat",
            "host_id": host_id,
            "host_name": host_name,
            "transport": "local",
            "printer_label": "AiYin_D11 (USB PC)",
            "claim_next": True,
            "auth_token": auth_token,
            "legacy_token": legacy_token,
        }, timeout=12)
    except Exception as exc:
        return False, f"rpc_error: {exc}", 6.0

    if not isinstance(hb_res, dict) or hb_res.get("status") != "ok":
        code = hb_res.get("code") if isinstance(hb_res, dict) else ""
        delay = 15.0 if code in ("UNAUTHORIZED", "FORBIDDEN") else 6.0
        msg = hb_res.get("message", "rpc_failed") if isinstance(hb_res, dict) else "rpc_failed"
        return False, str(msg), delay

    job = hb_res.get("job")
    if isinstance(job, dict) and job.get("job_id"):
        job_id = str(job.get("job_id") or "").strip()
        anydesk_id = str(job.get("anydesk_id") or "").strip()
        iot_id = str(job.get("iot_id") or "").strip()
        label_type = str(job.get("label_type") or "box_15x40").strip().lower()
        try:
            if label_type == "iot_barcode":
                ok_print, msg_print = print_iot_barcode_label(iot_id or anydesk_id)
            elif label_type == "anydesk_only":
                ok_print, msg_print = print_anydesk_only_label(anydesk_id)
            elif label_type == "anydesk_barcode":
                ok_print, msg_print = print_anydesk_barcode_label(anydesk_id)
            else:
                ok_print, msg_print = print_box_label(anydesk_id, iot_id)
        except Exception as exc:
            ok_print, msg_print = False, str(exc)

        try:
            post_supabase_rpc({
                "action": "complete_print_job",
                "job_id": job_id,
                "host_id": host_id,
                "success": bool(ok_print),
                "error_message": "" if ok_print else str(msg_print or "Lỗi máy in USB"),
                "auth_token": auth_token,
                "legacy_token": legacy_token,
            }, timeout=12)
        except Exception:
            pass

        req_by = str(job.get("requested_by") or "Web")
        if ok_print:
            _safe_print(f"  🖨️ [USB Queue] Đã in tem cho {req_by}: AnyDesk {anydesk_id} (IoT: {iot_id or '---'})")
        else:
            _safe_print(f"  ❌ [USB Queue] Lỗi in tem {anydesk_id}: {msg_print}")

        pending_cnt = int(hb_res.get("pending_count") or 0)
        return True, ("printed" if ok_print else "print_failed"), (0.35 if pending_cnt > 0 else 2.5)

    return True, "idle", 3.0


def start_supabase_print_queue_worker():
    """Khởi chạy luồng nền cho Host USB tự nhận lệnh in từ hàng đợi Supabase (không phụ thuộc Cloudflare Tunnel)."""
    stop_event = threading.Event()
    raw_host = socket.gethostname() or "PC-Xuong"
    host_id = "usb_" + hashlib.sha256(raw_host.encode("utf-8")).hexdigest()[:12]
    host_name = f"{raw_host} (USB PC)"

    def _worker():
        was_registered = False
        while not stop_event.is_set():
            if not is_usb_printer_attached():
                if was_registered:
                    notify_supabase_print_host_offline(host_id)
                    was_registered = False
                stop_event.wait(8.0)
                continue

            ok, _, delay_sec = run_supabase_print_queue_once(host_id, host_name)
            if ok:
                was_registered = True
            stop_event.wait(delay_sec)

    atexit.register(lambda: notify_supabase_print_host_offline(host_id))
    t = threading.Thread(target=_worker, daemon=True)
    t.start()
    return stop_event, host_id


def push_tunnel_url_to_cloud(tunnel_url: str) -> tuple:
    """Tự động đẩy link Cloudflare Tunnel mới lên Google Apps Script (sgl_printer_config) để GitHub Pages tự nhận."""
    global TUNNEL_CLOUD_SYNCED
    ks = check_kill_switch_allowed()
    if not ks.allowed:
        return False, ks.message

    clean_url = str(tunnel_url or "").strip().rstrip("/")
    if not clean_url.startswith("http"):
        return False, "Link Tunnel không hợp lệ"

    tokens = load_local_admin_tokens()
    auth_token = str(tokens.get("auth_token", "") or "").strip()
    legacy_token = "" if auth_token.startswith("sgl_svc_") else str(tokens.get("legacy_token", "") or "").strip()
    webhook_url = tokens.get("webhook_url") or WEBHOOK_URL

    if not auth_token and not legacy_token:
        _safe_print("  ℹ️ Chưa có token cục bộ (.sgl_local_token). Chỉ cần mở Web GitHub 1 lần ở máy này,")
        _safe_print("     hệ thống sẽ tự lưu token và các lần bật sau sẽ TỰ ĐỘNG đẩy link Tunnel lên Cloud!")
        return False, "Chưa có token cục bộ"

    payload_obj = {
        "action": "save_template",
        "template_name": "sgl_printer_config",
        "steps_json": json.dumps([{"action": "printer_server", "params": {"url": clean_url}}]),
        "description": "Cấu hình máy in nhãn nhiệt AiYin D11S từ xa (Cloudflare Tunnel - Auto Sync)",
        "auth_token": auth_token,
        "legacy_token": legacy_token,
    }

    sb_ok = False
    try:
        sb_res = post_supabase_rpc(payload_obj, timeout=12)
        if isinstance(sb_res, dict) and sb_res.get("status") == "ok":
            sb_ok = True
            with _STATE_LOCK:
                TUNNEL_CLOUD_SYNCED = True
            _safe_print("  ☁️ ĐÃ TỰ ĐỘNG ĐẨY LINK TUNNEL LÊN SUPABASE! Web Production sẽ tự cập nhật.")
    except Exception as sb_err:
        _safe_print(f"  ⚠️ Lỗi đẩy Tunnel lên Supabase: {sb_err}")

    try:
        gas_url = webhook_url if is_valid_gas_webhook_url(webhook_url) else WEBHOOK_URL
        client = WebhookClient(gas_url)
        res = client._post(payload_obj)
        if isinstance(res, dict) and res.get("status") == "ok":
            with _STATE_LOCK:
                TUNNEL_CLOUD_SYNCED = True
            if not sb_ok:
                _safe_print("  ☁️ ĐÃ TỰ ĐỘNG ĐẨY LINK TUNNEL LÊN CLOUD! Web GitHub Pages sẽ tự cập nhật.")
            return True, "Đã đồng bộ Tunnel lên Cloud"
        if sb_ok:
            return True, "Đã đồng bộ Tunnel lên Supabase"
        msg = res.get("message", "Không rõ lỗi") if isinstance(res, dict) else str(res)
        _safe_print(f"  ⚠️ Chưa thể tự đẩy Tunnel lên Cloud: {msg}")
        return False, msg
    except Exception as e:
        if sb_ok:
            return True, "Đã đồng bộ Tunnel lên Supabase"
        _safe_print(f"  ⚠️ Lỗi khi tự đẩy Tunnel lên Cloud: {e}")
        return False, str(e)


class SGLWebHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=WEB_DIR, **kwargs)

    def _clean_path(self) -> str:
        return urllib.parse.urlsplit(self.path).path

    def _is_direct_localhost_request(self) -> bool:
        client_ip = self.client_address[0] if self.client_address else ""
        if client_ip not in ("127.0.0.1", "::1", "localhost"):
            return False
        for hdr in _PROXY_HEADER_NAMES:
            if self.headers.get(hdr):
                return False
        host_hdr = str(self.headers.get("Host", "") or "").strip()
        if host_hdr:
            host_only = host_hdr.split(":")[0].strip("[]").lower()
            if host_only not in ("localhost", "127.0.0.1", "::1"):
                return False
        return True

    def _drain_request_body(self, max_bytes: int = MAX_REQUEST_BODY_BYTES) -> None:
        """Đọc bỏ body POST trước khi trả lỗi sớm để tránh Windows gửi TCP RST (WinError 10053)."""
        try:
            content_len = int(self.headers.get("Content-Length", "0"))
        except (TypeError, ValueError):
            return
        if 0 < content_len <= max_bytes:
            try:
                self.rfile.read(content_len)
            except Exception:
                pass

    def _read_json_body(self, max_bytes: int = MAX_REQUEST_BODY_BYTES):
        raw_len = self.headers.get("Content-Length", "0")
        try:
            content_len = int(raw_len)
        except (TypeError, ValueError):
            return None, 400, "Invalid Content-Length"
        if content_len < 0:
            return None, 400, "Invalid Content-Length"
        if content_len > max_bytes:
            return None, 413, "Payload too large"
        raw_body = self.rfile.read(content_len).decode("utf-8", errors="ignore")
        if not raw_body:
            return {}, 200, ""
        try:
            data = json.loads(raw_body)
            return (data if isinstance(data, dict) else {}), 200, ""
        except json.JSONDecodeError:
            return None, 400, "Invalid JSON"

    def _send_cors_headers(self):
        origin = str(self.headers.get("Origin", "") or "").strip()
        if origin and is_allowed_origin(origin):
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Private-Network", "true")

    def do_OPTIONS(self):
        """Xử lý CORS & Private Network Access preflight cho các Origin nằm trong allowlist."""
        origin = str(self.headers.get("Origin", "") or "").strip()
        if origin and not is_allowed_origin(origin):
            self._send_json_resp({"status": "error", "message": "Origin không được phép"}, status_code=403)
            return
        self.send_response(200)
        self._send_cors_headers()
        self.send_header("Access-Control-Allow-Methods", "POST, GET, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Requested-With")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def send_response(self, code, message=None):
        self._sent_header_names = set()
        super().send_response(code, message)

    def send_header(self, keyword, value):
        if hasattr(self, "_sent_header_names"):
            self._sent_header_names.add(str(keyword).lower())
        super().send_header(keyword, value)

    def end_headers(self):
        sent = getattr(self, "_sent_header_names", set())
        for hdr, val in (
            ("X-Content-Type-Options", "nosniff"),
            ("X-Frame-Options", "DENY"),
            ("Cache-Control", "no-store"),
        ):
            if hdr.lower() not in sent:
                super().send_header(hdr, val)
        super().end_headers()

    def list_directory(self, path):
        self._send_json_resp({"status": "error", "message": "Forbidden"}, status_code=403)
        return None

    def do_HEAD(self):
        if not self._is_direct_localhost_request():
            self.send_response(404)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        super().do_HEAD()

    def do_GET(self):
        clean_path = self._clean_path()
        if clean_path == "/api/tunnel_info":
            if not self._is_direct_localhost_request():
                self._send_json_resp({"status": "error", "message": "Chỉ cho phép truy cập nội bộ"}, status_code=403)
                return
            ks = check_kill_switch_allowed()
            if not ks.allowed:
                self._send_json_resp(
                    {"status": "error", "code": ks.code, "system_enabled": False, "message": ks.message},
                    status_code=503,
                )
                return
            with _STATE_LOCK:
                tunnel_url = ACTIVE_TUNNEL_URL
                cloud_synced = TUNNEL_CLOUD_SYNCED
            has_svc = str(load_local_admin_tokens().get("auth_token", "") or "").startswith("sgl_svc_")
            self._send_json_resp({
                "status": "ok",
                "tunnel_url": tunnel_url,
                "local_url": f"http://localhost:{PORT}",
                "cloud_synced": cloud_synced,
                "has_service_token": has_svc,
            })
            return
        if not self._is_direct_localhost_request():
            self._send_json_resp({"status": "error", "message": "Not found"}, status_code=404)
            return
        super().do_GET()

    def do_POST(self):
        origin = str(self.headers.get("Origin", "") or "").strip()
        if origin and not is_allowed_origin(origin):
            self._drain_request_body()
            self._send_json_resp({"status": "error", "message": "Origin không được phép"}, status_code=403)
            return

        clean_path = self._clean_path()

        if clean_path == "/api/sync_admin_token":
            if not self._is_direct_localhost_request():
                self._drain_request_body()
                self._send_json_resp({"status": "error", "message": "Chỉ cho phép đồng bộ token từ localhost"}, status_code=403)
                return
            data, err_code, err_msg = self._read_json_body()
            if data is None:
                self._send_json_resp({"status": "error", "message": err_msg}, status_code=err_code)
                return
            ks = check_kill_switch_allowed()
            if not ks.allowed:
                self._send_json_resp(
                    {"status": "error", "code": ks.code, "system_enabled": False, "message": ks.message},
                    status_code=503,
                )
                return
            try:
                existing_auth = str(load_local_admin_tokens().get("auth_token", "") or "").strip()
                incoming_auth = str(data.get("auth_token", "") or "").strip()
                incoming_legacy = str(data.get("legacy_token", "") or "").strip()
                force_replace = bool(data.get("force_replace", False))
                if force_replace or (existing_auth and incoming_auth != existing_auth):
                    ok_tok, err_status, err_tok_msg = verify_token_overwrite_auth(incoming_auth, incoming_legacy)
                    if not ok_tok:
                        self._send_json_resp({"status": "error", "message": err_tok_msg}, status_code=err_status)
                        return
                ok = save_local_admin_tokens(
                    auth_token=incoming_auth,
                    legacy_token=incoming_legacy,
                    webhook_url=data.get("webhook_url", ""),
                    force_replace=force_replace,
                )
                synced = False
                if ok:
                    _safe_print("  🔐 ĐÃ LƯU TOKEN CỤC BỘ (.sgl_local_token) THÀNH CÔNG!")
                    with _STATE_LOCK:
                        tunnel_url = ACTIVE_TUNNEL_URL
                        already_synced = TUNNEL_CLOUD_SYNCED
                    if tunnel_url and not already_synced:
                        synced, _ = push_tunnel_url_to_cloud(tunnel_url)
                with _STATE_LOCK:
                    tunnel_url = ACTIVE_TUNNEL_URL
                    cloud_synced = TUNNEL_CLOUD_SYNCED
                stored_auth = str(load_local_admin_tokens().get("auth_token", "") or "")
                resp = {
                    "status": "ok" if ok else "error",
                    "tunnel_url": tunnel_url,
                    "cloud_synced": cloud_synced or synced,
                    "token_mode": "service" if stored_auth.startswith("sgl_svc_") else "session",
                }
            except Exception as e:
                resp = {"status": "error", "message": str(e)}
            self._send_json_resp(resp)
            return

        if clean_path == "/api/open_anydesk":
            if not self._is_direct_localhost_request():
                self._drain_request_body()
                self._send_json_resp({"status": "error", "message": "Chỉ cho phép mở AnyDesk từ localhost"}, status_code=403)
                return
            data, err_code, err_msg = self._read_json_body()
            if data is None:
                self._send_json_resp({"status": "error", "message": err_msg}, status_code=err_code)
                return
            ks = check_kill_switch_allowed()
            if not ks.allowed:
                self._send_json_resp(
                    {"status": "error", "code": ks.code, "system_enabled": False, "message": ks.message},
                    status_code=503,
                )
                return
            try:
                ad_id = data.get("anydesk_id", "")
                password = (data.get("password") or "").strip() or DEFAULT_ANYDESK_PASS
                ok, msg = open_anydesk_session(ad_id, password=password)
                resp = {"status": "ok" if ok else "error", "message": msg}
            except Exception as e:
                resp = {"status": "error", "message": str(e)}

            self._send_json_resp(resp)
            return

        if clean_path == "/api/print_label":
            data, err_code, err_msg = self._read_json_body()
            if data is None:
                self._send_json_resp({"status": "error", "message": err_msg}, status_code=err_code)
                return
            if not self._is_direct_localhost_request():
                ok_auth, auth_msg = verify_remote_print_auth(
                    data.get("auth_token", ""),
                    data.get("legacy_token", ""),
                    data.get("print_ticket", ""),
                )
                if not ok_auth:
                    self._send_json_resp({"status": "error", "message": auth_msg}, status_code=401)
                    return
            ks = check_kill_switch_allowed()
            if not ks.allowed:
                self._send_json_resp(
                    {"status": "error", "code": ks.code, "system_enabled": False, "message": ks.message},
                    status_code=503,
                )
                return
            try:
                ad_id = str(data.get("anydesk_id", "")).strip()
                iot_id = str(data.get("iot_id", "")).strip()
                label_type = str(data.get("label_type") or "box_15x40").strip().lower()
                if label_type == "iot_barcode":
                    target_iot = iot_id or ad_id
                    if not target_iot:
                        resp = {"status": "error", "message": "Thiếu Mã IoT để in tem mã vạch"}
                    else:
                        ok, msg = print_iot_barcode_label(target_iot)
                        resp = {"status": "ok" if ok else "error", "message": msg}
                elif not ad_id:
                    resp = {"status": "error", "message": "Thiếu AnyDesk ID để in nhãn"}
                elif label_type == "anydesk_only":
                    ok, msg = print_anydesk_only_label(ad_id)
                    resp = {"status": "ok" if ok else "error", "message": msg}
                elif label_type == "anydesk_barcode":
                    ok, msg = print_anydesk_barcode_label(ad_id)
                    resp = {"status": "ok" if ok else "error", "message": msg}
                else:
                    ok, msg = print_box_label(anydesk_id=ad_id, iot_id=iot_id)
                    resp = {"status": "ok" if ok else "error", "message": msg}
            except Exception as e:
                resp = {"status": "error", "message": str(e)}

            self._send_json_resp(resp)
            return

        self._drain_request_body()
        self.send_error(404, "Endpoint not found")

    def _send_json_resp(self, data: dict, status_code: int = 200):
        body_bytes = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status_code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body_bytes)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Cache-Control", "no-store")
        self._send_cors_headers()
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()
        self.wfile.write(body_bytes)

    def log_message(self, format, *args):
        pass


def _cleanup_stale_cloudflared():
    """Dọn các tiến trình cloudflared.exe cũ bị treo từ các lần chạy trước để tránh bị Cloudflare giới hạn 429."""
    if os.name != "nt":
        return
    try:
        subprocess.run(
            ["taskkill", "/F", "/IM", "cloudflared.exe"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=0x08000000,
            check=False,
        )
    except Exception:
        pass


def start_cloudflared_tunnel(port: int = PORT):
    """Tự động kích hoạt Cloudflare Tunnel tạo link HTTPS công khai miễn phí (có tự động thử lại nếu dính 429)."""
    global ACTIVE_TUNNEL_URL
    cf_bin = os.path.join(BASE_DIR, "bin", "cloudflared.exe")
    if not os.path.isfile(cf_bin):
        return

    _cleanup_stale_cloudflared()
    current_proc = [None]

    def _kill_current():
        p = current_proc[0]
        if p is not None and p.poll() is None:
            try:
                p.kill()
            except Exception:
                pass

    atexit.register(_kill_current)

    def _monitor():
        global ACTIVE_TUNNEL_URL, TUNNEL_CLOUD_SYNCED
        CREATE_NO_WINDOW = 0x08000000 if os.name == "nt" else 0
        retry_delays = [30, 60, 120, 180]
        attempt = 0

        while True:
            got_url = False
            hit_rate_limit = False
            try:
                proc = subprocess.Popen(
                    [cf_bin, "tunnel", "--url", f"http://127.0.0.1:{port}"],
                    stdout=subprocess.PIPE,
                    stderr=subprocess.STDOUT,
                    text=True,
                    errors="replace",
                    creationflags=CREATE_NO_WINDOW,
                )
                current_proc[0] = proc
                for line in proc.stdout:
                    if "429" in line or "Tunnelstore request failed" in line:
                        hit_rate_limit = True
                    m = re.search(r"https://[a-zA-Z0-9\-]+\.trycloudflare\.com", line)
                    if m and not got_url:
                        got_url = True
                        attempt = 0
                        new_url = m.group(0)
                        with _STATE_LOCK:
                            ACTIVE_TUNNEL_URL = new_url
                            TUNNEL_CLOUD_SYNCED = False
                        _safe_print("\n" + "=" * 64)
                        _safe_print("  ⚡ CLOUDFLARE TUNNEL DA HOAT DONG (IN TU XA QUA WEB GITHUB)")
                        _safe_print(f"  👉 LINK HTTPS: {new_url}")
                        _safe_print("=" * 64)
                        push_tunnel_url_to_cloud(new_url)
                        _safe_print("")
                proc.wait()
            except Exception as exc:
                _safe_print(f"  ⚠️ Lỗi tiến trình Cloudflare Tunnel: {exc}")

            if got_url:
                with _STATE_LOCK:
                    ACTIVE_TUNNEL_URL = ""
                    TUNNEL_CLOUD_SYNCED = False
                delay = 15
                _safe_print(f"  ⚠️ Cloudflare Tunnel vừa ngắt kết nối — tự kết nối lại sau {delay}s...")
            else:
                delay = retry_delays[min(attempt, len(retry_delays) - 1)]
                attempt += 1
                if hit_rate_limit:
                    _safe_print("  ⚠️ Cloudflare tạm giới hạn tạo link từ xa (HTTP 429).")
                    _safe_print(f"     🖨️ In tem trực tiếp trên máy tính này vẫn hoạt động bình thường (127.0.0.1:{port})!")
                    _safe_print(f"     ⏳ Sẽ tự thử tạo lại link in từ xa sau {delay} giây...")
                else:
                    _safe_print(f"  ⚠️ Chưa tạo được Cloudflare Tunnel — tự thử lại sau {delay} giây...")

            time.sleep(delay)

    t = threading.Thread(target=_monitor, daemon=True)
    t.start()


class SGLThreadingTCPServer(socketserver.ThreadingTCPServer):
    # Trên Windows, SO_REUSEADDR cho phép 2 tiến trình cùng bind chung cổng 8080 gây xung đột
    allow_reuse_address = (os.name != "nt")
    daemon_threads = True


def run_self_test() -> int:
    """Kiểm tra nhanh môi trường đóng gói (.exe) gồm thư mục web và engine dựng tem mã vạch."""
    from sgl_manager.printer_engine import build_d11_raster_payload, render_label_15x40

    index_path = os.path.join(WEB_DIR, "index.html")
    if not os.path.isfile(index_path):
        print(f"SELF-TEST FAIL: Khong tim thay {index_path}")
        return 1
    img = render_label_15x40("123456789", "11250")
    payload = build_d11_raster_payload(img)
    if img.size != (96, 320) or len(payload) < 1000:
        print(f"SELF-TEST FAIL: Kich thuoc tem khong hop le ({img.size}, {len(payload)} bytes)")
        return 1
    print(f"SELF-TEST OK: web={WEB_DIR} | label={img.size} | raster={len(payload)} bytes")
    return 0


def detect_active_local_bridge(port: int = PORT, timeout: float = 0.6):
    """Return the active local bridge information when its health endpoint responds."""
    try:
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(f"http://127.0.0.1:{port}/api/tunnel_info", timeout=timeout) as response:
            data = json.load(response)
        if isinstance(data, dict) and data.get("status") == "ok":
            return data
    except Exception:
        pass
    return None


def main():
    args = set(sys.argv[1:])
    if "--self-test" in args:
        sys.exit(run_self_test())

    no_tunnel = ("--no-tunnel" in args) or (os.environ.get("SGL_NO_TUNNEL", "").strip() == "1")
    no_browser = ("--no-browser" in args) or (os.environ.get("SGL_NO_BROWSER", "").strip() == "1")

    existing = detect_active_local_bridge(PORT)
    if existing:
        _safe_print(f"An active SGL Local Bridge is already serving port {PORT}.")
        if not no_browser:
            webbrowser.open(f"http://localhost:{PORT}")
        return 0

    os.chdir(BASE_DIR)
    queue_stop_event = None
    usb_host_id = ""
    bind_host = os.environ.get("SGL_BIND_HOST", "127.0.0.1").strip() or "127.0.0.1"
    with SGLThreadingTCPServer((bind_host, PORT), SGLWebHandler) as httpd:
        if not no_tunnel:
            start_cloudflared_tunnel(PORT)
            queue_stop_event, usb_host_id = start_supabase_print_queue_worker()
        url = f"http://localhost:{PORT}"
        print("============================================================")
        print("  SGL SMART BROADCAST CLOUD — WEB SERVER QUAN TRI ANDROID")
        print(f"  Dang chay tai: {url}")
        print("  Luu y: Ban web_server.py la che do du phong cu; uu tien dung App Desktop (GitHub Releases).")
        if no_tunnel:
            print("  Che do: MAY PHU (khong bat Cloudflare Tunnel, tranh ghi de may in xuong)")
        print("  Bam Ctrl+C de dung server.")
        print("============================================================")
        if not no_browser:
            threading.Timer(0.6, lambda: webbrowser.open(url)).start()
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\nDa dung Web Server.")
        finally:
            if queue_stop_event is not None:
                queue_stop_event.set()
            if usb_host_id:
                notify_supabase_print_host_offline(usb_host_id)


if __name__ == "__main__":
    main()
