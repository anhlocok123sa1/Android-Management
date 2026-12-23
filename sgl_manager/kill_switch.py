"""
SGL Smart Broadcast Cloud — Master Kill Switch ("Phích Cắm Hệ Thống") Guard.

Chính sách Fail-Closed cho các ứng dụng PC tại kho:
- Luôn kiểm tra trạng thái hệ thống trực tiếp từ Supabase RPC `get_system_status`.
- Chỉ trả về `allowed = True` khi Cloud phản hồi hợp lệ (`status == "ok"`) VÀ `kill_switch.enabled == False`.
- Nếu `kill_switch.enabled == True` -> khóa ngay với mã `SYSTEM_DISABLED`.
- Nếu mất kết nối Internet / lỗi DNS / timeout / phản hồi bất thường -> khóa ngay với mã `CLOUD_UNREACHABLE`
  (chống lách luật bằng cách rút dây mạng hoặc chặn tường lửa).
"""

from __future__ import annotations

from dataclasses import dataclass
import json
import os
import ssl
import threading
import time
import urllib.error
import urllib.request
from typing import Callable, Optional

DEFAULT_SUPABASE_RPC_URL = "https://ecxzwxjalcifpiuskdty.supabase.co/rest/v1/rpc/sgl_webhook"
DEFAULT_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_-GlsGNPcgUkdJQ9Bhmfn8g_a9f1Cd46"
DEFAULT_GAS_WEBHOOK_URL = (
    "https://script.google.com/macros/s/"
    "AKfycbxqawYpW8SebK0EK21Cl7C2uw6vN3-Jr7vQIHSAbNxtwXA5H7c_lYRNhXuB7104P0NN/exec"
)
DEFAULT_DISABLED_MESSAGE = "Hệ thống đang tạm ngưng hoạt động theo lệnh Quản trị viên."
DEFAULT_UNREACHABLE_MESSAGE = (
    "Không thể kết nối máy chủ Cloud để xác thực trạng thái hệ thống (Chế độ khóa an toàn Fail-Closed). "
    "Vui lòng kiểm tra kết nối Internet hoặc liên hệ Quản trị viên."
)


class _GasRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Chuyển 302 POST->GET chuẩn cho Google Apps Script Web App."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return urllib.request.Request(
            newurl,
            headers={
                "User-Agent": "SGL-KillSwitch/1.0",
                "Accept": "application/json",
            },
            method="GET",
        )


@dataclass(frozen=True)
class KillSwitchStatus:
    allowed: bool
    kill_switch_enabled: bool
    reachable: bool
    code: str  # "OK" | "SYSTEM_DISABLED" | "CLOUD_UNREACHABLE"
    message: str
    updated_by: str = ""
    updated_at: str = ""
    checked_at: float = 0.0

    def to_dict(self) -> dict:
        return {
            "allowed": self.allowed,
            "system_enabled": self.allowed,
            "kill_switch_enabled": self.kill_switch_enabled,
            "reachable": self.reachable,
            "code": self.code,
            "message": self.message,
            "updated_by": self.updated_by,
            "updated_at": self.updated_at,
            "checked_at": self.checked_at,
        }


def default_supabase_rpc_post(
    payload_obj: dict,
    timeout: float = 8.0,
    rpc_url: str = "",
    apikey: str = "",
) -> dict:
    """Gọi RPC public.sgl_webhook trên Supabase bằng stdlib với TLS chuẩn."""
    target_url = (rpc_url or os.environ.get("SGL_SUPABASE_RPC_URL", "")).strip() or DEFAULT_SUPABASE_RPC_URL
    target_key = (apikey or os.environ.get("SGL_SUPABASE_PUBLISHABLE_KEY", "")).strip() or DEFAULT_SUPABASE_PUBLISHABLE_KEY

    body = json.dumps({"payload": payload_obj}).encode("utf-8")
    req = urllib.request.Request(
        target_url,
        data=body,
        headers={
            "Content-Type": "application/json; charset=UTF-8",
            "Accept": "application/json",
            "apikey": target_key,
            "User-Agent": "SGL-KillSwitch/1.0",
        },
        method="POST",
    )
    ctx = ssl.create_default_context()
    with urllib.request.urlopen(req, timeout=timeout, context=ctx) as resp:
        raw = resp.read().decode("utf-8", errors="replace")
        parsed = json.loads(raw)
        if not isinstance(parsed, dict):
            raise ValueError("Phản hồi JSON từ Supabase không phải object.")
        return parsed


def default_gas_post(payload_obj: dict, timeout: float = 12.0, gas_url: str = "") -> dict:
    """Đồng bộ xóa cache trạng thái Phích cắm trên cầu nối Google Apps Script (best-effort)."""
    target_url = (gas_url or os.environ.get("SGL_GAS_WEBHOOK_URL", "")).strip() or DEFAULT_GAS_WEBHOOK_URL
    body = json.dumps(payload_obj).encode("utf-8")
    req = urllib.request.Request(
        target_url,
        data=body,
        headers={
            "Content-Type": "application/json; charset=UTF-8",
            "Accept": "application/json",
            "User-Agent": "SGL-KillSwitch/1.0",
        },
        method="POST",
    )
    opener = urllib.request.build_opener(
        urllib.request.HTTPSHandler(context=ssl.create_default_context()),
        _GasRedirectHandler(),
    )
    with opener.open(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8", errors="replace")
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, dict) else {}


class KillSwitchGuard:
    """Bộ kiểm tra Phích Cắm Hệ Thống có bộ nhớ đệm ngắn hạn, mặc định Fail-Closed."""

    def __init__(
        self,
        allowed_ttl_sec: float = 10.0,
        blocked_ttl_sec: float = 4.0,
        timeout_sec: float = 8.0,
        rpc_post_fn: Optional[Callable[[dict, float], dict]] = None,
        gas_post_fn: Optional[Callable[[dict, float], dict]] = None,
    ):
        self.allowed_ttl_sec = max(1.0, float(allowed_ttl_sec))
        self.blocked_ttl_sec = max(1.0, float(blocked_ttl_sec))
        self.timeout_sec = max(2.0, float(timeout_sec))
        self._rpc_post_fn = rpc_post_fn or (lambda payload, t: default_supabase_rpc_post(payload, timeout=t))
        self._gas_post_fn = gas_post_fn or (lambda payload, t: default_gas_post(payload, timeout=t))
        self._lock = threading.Lock()
        self._cached: Optional[KillSwitchStatus] = None
        self._cached_monotonic: float = 0.0

    def invalidate_cache(self) -> None:
        with self._lock:
            self._cached = None
            self._cached_monotonic = 0.0

    def check(self, force: bool = False) -> KillSwitchStatus:
        """Kiểm tra trạng thái hệ thống (Fail-Closed: mọi lỗi mạng đều khóa)."""
        now_mono = time.monotonic()
        if not force:
            with self._lock:
                if self._cached is not None:
                    ttl = self.allowed_ttl_sec if self._cached.allowed else self.blocked_ttl_sec
                    if (now_mono - self._cached_monotonic) < ttl:
                        return self._cached

        now_epoch = time.time()
        try:
            res = self._rpc_post_fn({"action": "get_system_status"}, self.timeout_sec)
            if not isinstance(res, dict) or res.get("status") != "ok":
                err_msg = (
                    str(res.get("message") or "").strip()
                    if isinstance(res, dict)
                    else ""
                ) or DEFAULT_UNREACHABLE_MESSAGE
                status = KillSwitchStatus(
                    allowed=False,
                    kill_switch_enabled=False,
                    reachable=False,
                    code="CLOUD_UNREACHABLE",
                    message=err_msg,
                    checked_at=now_epoch,
                )
            else:
                ks = res.get("kill_switch") if isinstance(res.get("kill_switch"), dict) else {}
                ks_enabled = bool(ks.get("enabled", False)) or (res.get("system_enabled") is False)
                ks_msg = str(ks.get("message") or "").strip() or DEFAULT_DISABLED_MESSAGE
                updated_by = str(ks.get("updated_by") or "").strip()
                updated_at = str(ks.get("updated_at") or "").strip()
                if ks_enabled:
                    status = KillSwitchStatus(
                        allowed=False,
                        kill_switch_enabled=True,
                        reachable=True,
                        code="SYSTEM_DISABLED",
                        message=ks_msg,
                        updated_by=updated_by,
                        updated_at=updated_at,
                        checked_at=now_epoch,
                    )
                else:
                    status = KillSwitchStatus(
                        allowed=True,
                        kill_switch_enabled=False,
                        reachable=True,
                        code="OK",
                        message="Hệ thống đang hoạt động bình thường.",
                        updated_by=updated_by,
                        updated_at=updated_at,
                        checked_at=now_epoch,
                    )
        except Exception:
            status = KillSwitchStatus(
                allowed=False,
                kill_switch_enabled=False,
                reachable=False,
                code="CLOUD_UNREACHABLE",
                message=DEFAULT_UNREACHABLE_MESSAGE,
                checked_at=now_epoch,
            )

        with self._lock:
            self._cached = status
            self._cached_monotonic = time.monotonic()
        return status

    def set_kill_switch(
        self,
        enabled: bool,
        auth_token: str,
        message: str = "",
        legacy_token: str = "",
        sync_gas: bool = True,
    ) -> dict:
        """Bật/tắt Phích cắm hệ thống trên Supabase và đồng bộ xóa cache Google Apps Script."""
        payload = {
            "action": "set_system_kill_switch",
            "enabled": bool(enabled),
            "auth_token": str(auth_token or "").strip(),
        }
        if legacy_token and not payload["auth_token"].startswith("sgl_svc_"):
            payload["legacy_token"] = str(legacy_token).strip()
        if str(message or "").strip():
            payload["message"] = str(message).strip()[:300]

        res = self._rpc_post_fn(payload, max(self.timeout_sec, 15.0))
        self.invalidate_cache()

        if sync_gas and isinstance(res, dict) and res.get("status") == "ok":
            try:
                self._gas_post_fn(payload, 12.0)
            except Exception:
                pass

        return res if isinstance(res, dict) else {"status": "error", "message": "Phản hồi không hợp lệ"}

    def login_super_admin(self, username: str, password: str, remember: bool = False) -> dict:
        """Đăng nhập super_admin trực tiếp qua Supabase RPC (dùng cho công cụ 1-click trên PC)."""
        payload = {
            "action": "login",
            "username": str(username or "").strip().lower(),
            "password": str(password or ""),
            "remember": bool(remember),
            "user_agent": "SGL-KillSwitch-Desktop/1.0",
        }
        res = self._rpc_post_fn(payload, max(self.timeout_sec, 15.0))
        return res if isinstance(res, dict) else {"status": "error", "message": "Phản hồi đăng nhập không hợp lệ"}


_GLOBAL_GUARD = KillSwitchGuard()


def get_global_guard() -> KillSwitchGuard:
    return _GLOBAL_GUARD


def check_system_allowed(force: bool = False) -> KillSwitchStatus:
    return _GLOBAL_GUARD.check(force=force)


class TkSystemLockGuard:
    """
    Lớp khóa giao diện Tkinter (Fail-Closed) dùng chung cho LAM_MASS_INSTALLER_1_v2.py và main.py.
    - Tự kiểm tra ngay khi khởi động và lặp lại mỗi `poll_interval_sec` giây ở luồng nền.
    - Khi hệ thống tắt hoặc mất kết nối Cloud: phủ màn hình khóa toàn cửa sổ, vô hiệu hóa thao tác.
    - Khi Quản trị viên bật lại hệ thống: tự mở khóa mà không cần khởi động lại phần mềm.
    """

    def __init__(
        self,
        root,
        guard: Optional[KillSwitchGuard] = None,
        poll_interval_sec: float = 15.0,
        on_lock: Optional[Callable[[KillSwitchStatus], None]] = None,
        on_unlock: Optional[Callable[[KillSwitchStatus], None]] = None,
    ):
        self.root = root
        self.guard = guard or get_global_guard()
        self.poll_interval_sec = max(5.0, float(poll_interval_sec))
        self.on_lock = on_lock
        self.on_unlock = on_unlock
        self._stop_event = threading.Event()
        self._is_locked = False
        self._last_status: Optional[KillSwitchStatus] = None
        self._overlay = None
        self._title_lbl = None
        self._msg_lbl = None
        self._meta_lbl = None
        self._retry_btn = None
        self._build_overlay()
        self._start_watchdog()

    def _build_overlay(self) -> None:
        import tkinter as tk

        overlay = tk.Frame(self.root, bg="#14080B")
        card = tk.Frame(
            overlay,
            bg="#1E1014",
            highlightbackground="#DC2626",
            highlightthickness=2,
            padx=32,
            pady=28,
        )
        card.place(relx=0.5, rely=0.5, anchor="center", width=560)

        badge = tk.Label(
            card,
            text="PHÍCH CẮM HỆ THỐNG • FAIL-CLOSED",
            font=("Segoe UI", 9, "bold"),
            bg="#7F1D1D",
            fg="#FEE2E2",
            padx=12,
            pady=4,
        )
        badge.pack(pady=(0, 14))

        self._title_lbl = tk.Label(
            card,
            text="ĐANG XÁC THỰC TRẠNG THÁI HỆ THỐNG...",
            font=("Segoe UI", 15, "bold"),
            bg="#1E1014",
            fg="#FCA5A5",
            wraplength=490,
            justify="center",
        )
        self._title_lbl.pack(pady=(0, 10))

        self._msg_lbl = tk.Label(
            card,
            text="Đang kết nối Supabase Cloud để kiểm tra quyền hoạt động...",
            font=("Segoe UI", 11),
            bg="#1E1014",
            fg="#F8FAFC",
            wraplength=490,
            justify="center",
        )
        self._msg_lbl.pack(pady=(0, 10))

        self._meta_lbl = tk.Label(
            card,
            text="",
            font=("Segoe UI", 9),
            bg="#1E1014",
            fg="#94A3B8",
            wraplength=490,
            justify="center",
        )
        self._meta_lbl.pack(pady=(0, 18))

        btn_row = tk.Frame(card, bg="#1E1014")
        btn_row.pack()

        self._retry_btn = tk.Button(
            btn_row,
            text="Kiểm tra lại ngay",
            font=("Segoe UI", 10, "bold"),
            bg="#DC2626",
            fg="#FFFFFF",
            activebackground="#B91C1C",
            activeforeground="#FFFFFF",
            relief="flat",
            padx=18,
            pady=8,
            cursor="hand2",
            command=self.recheck_now_async,
        )
        self._retry_btn.pack(side="left", padx=6)

        close_btn = tk.Button(
            btn_row,
            text="Đóng ứng dụng",
            font=("Segoe UI", 10),
            bg="#334155",
            fg="#F1F5F9",
            activebackground="#475569",
            activeforeground="#FFFFFF",
            relief="flat",
            padx=16,
            pady=8,
            cursor="hand2",
            command=self._close_app,
        )
        close_btn.pack(side="left", padx=6)

        self._overlay = overlay

    def _close_app(self) -> None:
        self.stop()
        try:
            self.root.destroy()
        except Exception:
            pass

    def _start_watchdog(self) -> None:
        def _loop():
            # Kiểm tra ngay khi mở app
            status = self.guard.check(force=True)
            self._schedule_apply(status)
            while not self._stop_event.wait(self.poll_interval_sec):
                status = self.guard.check(force=True)
                self._schedule_apply(status)

        t = threading.Thread(target=_loop, name="SGL-KillSwitch-Watchdog", daemon=True)
        t.start()

    def _schedule_apply(self, status: KillSwitchStatus) -> None:
        if self._stop_event.is_set():
            return
        try:
            self.root.after(0, lambda s=status: self._apply_status_on_ui(s))
        except Exception:
            pass

    def _apply_status_on_ui(self, status: KillSwitchStatus) -> None:
        if self._stop_event.is_set():
            return
        was_locked = self._is_locked
        self._last_status = status

        if self._retry_btn is not None:
            try:
                self._retry_btn.config(state="normal", text="Kiểm tra lại ngay")
            except Exception:
                pass

        if not status.allowed:
            self._is_locked = True
            if self._title_lbl is not None:
                if status.code == "SYSTEM_DISABLED":
                    self._title_lbl.config(text="HỆ THỐNG ĐÃ BỊ NGẮT PHÍCH CẮM")
                else:
                    self._title_lbl.config(text="MẤT KẾT NỐI CLOUD — KHÓA AN TOÀN")
            if self._msg_lbl is not None:
                self._msg_lbl.config(text=status.message)
            if self._meta_lbl is not None:
                if status.updated_by or status.updated_at:
                    self._meta_lbl.config(
                        text=f"Cập nhật bởi: {status.updated_by or 'super_admin'} | {status.updated_at}\n"
                        "Ứng dụng sẽ tự động mở khóa ngay khi Quản trị viên bật lại hệ thống."
                    )
                else:
                    self._meta_lbl.config(
                        text="Tự động kiểm tra lại mỗi 15 giây (Chế độ Fail-Closed: không cho chạy ngoại tuyến)."
                    )
            if self._overlay is not None:
                self._overlay.place(relx=0, rely=0, relwidth=1, relheight=1)
                self._overlay.lift()
            if not was_locked and callable(self.on_lock):
                try:
                    self.on_lock(status)
                except Exception:
                    pass
        else:
            self._is_locked = False
            if self._overlay is not None:
                self._overlay.place_forget()
            if was_locked and callable(self.on_unlock):
                try:
                    self.on_unlock(status)
                except Exception:
                    pass

    def recheck_now_async(self) -> None:
        if self._retry_btn is not None:
            try:
                self._retry_btn.config(state="disabled", text="Đang kiểm tra...")
            except Exception:
                pass

        def _run():
            st = self.guard.check(force=True)
            self._schedule_apply(st)

        threading.Thread(target=_run, daemon=True).start()

    def is_locked(self) -> bool:
        return bool(self._is_locked)

    def ensure_allowed(self, force: bool = False) -> bool:
        """Kiểm tra đồng bộ trước thao tác quan trọng (Fail-Closed)."""
        st = self.guard.check(force=force)
        self._apply_status_on_ui(st)
        return st.allowed

    def stop(self) -> None:
        self._stop_event.set()
