#!/usr/bin/env python3
"""
SGL Smart Broadcast Cloud — Phích Cắm Hệ Thống (1-Click PC Control Tool)

Cho phép Chủ hệ thống (super_admin hoặc Service Token `full_service`) tắt/bật
toàn bộ hệ thống (Web, Supabase API, Google Apps Script, App PC kho, Android Box)
chỉ bằng 1 nút bấm trên máy Windows mà không cần mở trình duyệt.

Cách dùng nhanh:
  py scripts/system_kill_switch.py gui
  py scripts/system_kill_switch.py status
  py scripts/system_kill_switch.py off --message "Tạm ngưng bảo trì"
  py scripts/system_kill_switch.py on
  py scripts/system_kill_switch.py toggle --yes
"""

from __future__ import annotations

import argparse
import getpass
import os
import sys
import threading

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if REPO_ROOT not in sys.path:
    sys.path.insert(0, REPO_ROOT)

from sgl_manager.kill_switch import (
    DEFAULT_DISABLED_MESSAGE,
    KillSwitchGuard,
    KillSwitchStatus,
)
from sgl_manager.token_store import load_token_dict, save_token_dict

TOKEN_FILE = os.path.join(REPO_ROOT, ".sgl_local_token")


def _safe_print(msg: str) -> None:
    text = str(msg)
    try:
        print(text)
    except UnicodeEncodeError:
        enc = getattr(sys.stdout, "encoding", None) or "ascii"
        print(text.encode(enc, errors="replace").decode(enc, errors="replace"))


def load_operator_token(cli_token: str = "") -> tuple[str, str]:
    """Đọc token điều khiển (ưu tiên --token -> env -> .sgl_local_token DPAPI)."""
    tok = (
        str(cli_token or "").strip()
        or os.environ.get("SGL_KILL_SWITCH_TOKEN", "").strip()
        or os.environ.get("SGL_AUTH_TOKEN", "").strip()
    )
    leg = os.environ.get("SGL_LEGACY_TOKEN", "").strip()
    if tok:
        return tok, ("" if tok.startswith("sgl_svc_") else leg)

    if os.path.isfile(TOKEN_FILE):
        data = load_token_dict(TOKEN_FILE, migrate_plaintext=True)
        tok = str(data.get("auth_token") or "").strip()
        leg = "" if tok.startswith("sgl_svc_") else str(data.get("legacy_token") or "").strip()
        if tok or leg:
            return tok, leg
    return "", ""


def prompt_cli_login(guard: KillSwitchGuard) -> str:
    _safe_print("Chưa có token super_admin / full_service cục bộ. Đăng nhập tài khoản super_admin:")
    username = input("Tên đăng nhập (VD: admin): ").strip().lower()
    password = getpass.getpass("Mật khẩu: ")
    res = guard.login_super_admin(username, password, remember=False)
    if res.get("status") != "ok" or not res.get("session_token"):
        raise RuntimeError(res.get("message") or "Đăng nhập thất bại.")
    user = res.get("user") or {}
    if user.get("role") != "super_admin":
        raise RuntimeError("Chỉ tài khoản super_admin mới được phép điều khiển Phích cắm hệ thống.")
    return str(res["session_token"])


def format_status_cli(st: KillSwitchStatus) -> str:
    if not st.reachable:
        return f"[KHONG KET NOI DUOC CLOUD] {st.message}"
    if st.kill_switch_enabled:
        meta = f" | boi: {st.updated_by or '?'} | luc: {st.updated_at or '?'}"
        return f"[DANG TAT - PHICH CAM DA RUT] {st.message}{meta}"
    meta = f" | cap nhat cuoi: {st.updated_by or '-'} ({st.updated_at or '-'})"
    return f"[DANG HOAT DONG BINH THUONG]{meta}"


def run_gui(guard: KillSwitchGuard, cli_token: str = "") -> int:
    import tkinter as tk
    from tkinter import messagebox, simpledialog

    root = tk.Tk()
    root.title("SGL // Phích Cắm Hệ Thống (Master Kill Switch)")
    root.geometry("500x430")
    root.resizable(False, False)
    root.configure(bg="#090D12")

    state = {
        "token": "",
        "legacy": "",
        "status": None,
        "busy": False,
    }
    tok, leg = load_operator_token(cli_token)
    state["token"] = tok
    state["legacy"] = leg

    header = tk.Frame(root, bg="#0D1219", padx=20, pady=14)
    header.pack(fill="x")
    tk.Label(
        header,
        text="SGL MASTER KILL SWITCH",
        font=("Segoe UI", 13, "bold"),
        bg="#0D1219",
        fg="#F1F5F9",
    ).pack(anchor="w")
    tk.Label(
        header,
        text="1 nút bấm ngắt / bật toàn bộ: Web • API • App PC Kho • Android Box",
        font=("Segoe UI", 9),
        bg="#0D1219",
        fg="#94A3B8",
    ).pack(anchor="w", pady=(2, 0))

    body = tk.Frame(root, bg="#090D12", padx=24, pady=18)
    body.pack(fill="both", expand=True)

    status_pill = tk.Label(
        body,
        text="ĐANG KIỂM TRA TRẠNG THÁI...",
        font=("Segoe UI", 10, "bold"),
        bg="#1E293B",
        fg="#E2E8F0",
        padx=14,
        pady=6,
    )
    status_pill.pack(pady=(0, 12))

    btn_master = tk.Button(
        body,
        text="ĐANG TẢI...",
        font=("Segoe UI", 14, "bold"),
        bg="#334155",
        fg="#FFFFFF",
        activebackground="#475569",
        activeforeground="#FFFFFF",
        relief="flat",
        width=28,
        height=2,
        cursor="hand2",
        state="disabled",
    )
    btn_master.pack(pady=(4, 14))

    tk.Label(
        body,
        text="Thông báo hiển thị khi ngắt hệ thống:",
        font=("Segoe UI", 9),
        bg="#090D12",
        fg="#94A3B8",
    ).pack(anchor="w")

    var_msg = tk.StringVar(value=DEFAULT_DISABLED_MESSAGE)
    ent_msg = tk.Entry(
        body,
        textvariable=var_msg,
        font=("Segoe UI", 10),
        bg="#111822",
        fg="#F1F5F9",
        insertbackground="#F1F5F9",
        relief="flat",
        highlightthickness=1,
        highlightbackground="#334155",
    )
    ent_msg.pack(fill="x", ipady=7, pady=(4, 10))

    lbl_meta = tk.Label(
        body,
        text="",
        font=("Segoe UI", 8.5),
        bg="#090D12",
        fg="#64748B",
        wraplength=445,
        justify="center",
    )
    lbl_meta.pack(pady=(0, 10))

    footer = tk.Frame(body, bg="#090D12")
    footer.pack(fill="x", pady=(4, 0))

    def _ask_login_dialog() -> bool:
        user = simpledialog.askstring(
            "Đăng nhập super_admin",
            "Nhập tên đăng nhập Quản trị tối cao (VD: admin):",
            parent=root,
        )
        if not user:
            return False
        pwd = simpledialog.askstring(
            "Mật khẩu bảo mật",
            f"Nhập mật khẩu cho tài khoản '{user}':",
            show="*",
            parent=root,
        )
        if not pwd:
            return False
        try:
            res = guard.login_super_admin(user, pwd, remember=True)
        except Exception as exc:
            messagebox.showerror("Lỗi kết nối", f"Không thể kết nối Supabase: {exc}", parent=root)
            return False
        if res.get("status") != "ok" or not res.get("session_token"):
            messagebox.showerror("Đăng nhập thất bại", res.get("message") or "Sai tài khoản/mật khẩu", parent=root)
            return False
        u = res.get("user") or {}
        if u.get("role") != "super_admin":
            messagebox.showerror(
                "Không đủ quyền",
                "Chỉ tài khoản super_admin mới được phép điều khiển Phích cắm hệ thống.",
                parent=root,
            )
            return False
        state["token"] = str(res["session_token"])
        state["legacy"] = ""
        # Không ghi đè nếu máy xưởng đã lưu sgl_svc_
        existing = load_token_dict(TOKEN_FILE, migrate_plaintext=False) if os.path.isfile(TOKEN_FILE) else {}
        if not str(existing.get("auth_token") or "").startswith("sgl_svc_"):
            save_token_dict(TOKEN_FILE, {"auth_token": state["token"], "legacy_token": ""}, base_dir=REPO_ROOT)
        _update_auth_badge()
        return True

    lbl_auth = tk.Label(
        footer,
        text="",
        font=("Segoe UI", 8.5),
        bg="#090D12",
        fg="#94A3B8",
    )
    lbl_auth.pack(side="left")

    def _update_auth_badge():
        tok_now = state["token"]
        if tok_now.startswith("sgl_svc_"):
            lbl_auth.config(text="Token: Service Token cục bộ", fg="#34D399")
        elif tok_now.startswith("sgl_sess_"):
            lbl_auth.config(text="Token: Phiên super_admin", fg="#38BDF8")
        elif tok_now or state["legacy"]:
            lbl_auth.config(text="Token: Admin cục bộ", fg="#FBBF24")
        else:
            lbl_auth.config(text="Chưa đăng nhập (bấm nút sẽ hỏi MK)", fg="#F87171")

    def _render_status(st: KillSwitchStatus):
        state["status"] = st
        state["busy"] = False
        if not st.reachable:
            status_pill.config(text="MẤT KẾT NỐI CLOUD", bg="#78350F", fg="#FEF3C7")
            btn_master.config(
                text="THỬ KẾT NỐI LẠI",
                bg="#D97706",
                activebackground="#B45309",
                state="normal",
            )
            lbl_meta.config(text=st.message, fg="#FBBF24")
            return

        if st.kill_switch_enabled:
            status_pill.config(text="TRẠNG THÁI: HỆ THỐNG ĐANG TẮT (ĐÃ RÚT PHÍCH)", bg="#7F1D1D", fg="#FEE2E2")
            btn_master.config(
                text="CẮM LẠI ĐIỆN — BẬT HỆ THỐNG",
                bg="#059669",
                activebackground="#047857",
                state="normal",
            )
            if st.message and ent_msg.get().strip() == DEFAULT_DISABLED_MESSAGE:
                var_msg.set(st.message)
            lbl_meta.config(
                text=f"Đang khóa bởi {st.updated_by or 'super_admin'} lúc {st.updated_at or 'vừa xong'}",
                fg="#FCA5A5",
            )
        else:
            status_pill.config(text="TRẠNG THÁI: HỆ THỐNG ĐANG HOẠT ĐỘNG", bg="#064E3B", fg="#A7F3D0")
            btn_master.config(
                text="RÚT PHÍCH CẮM — TẮT TOÀN BỘ",
                bg="#DC2626",
                activebackground="#B91C1C",
                state="normal",
            )
            lbl_meta.config(
                text=(
                    f"Lần cập nhật cuối: {st.updated_by} ({st.updated_at})"
                    if st.updated_at
                    else "Toàn bộ Web, API, App PC và Android Box đang chạy bình thường."
                ),
                fg="#94A3B8",
            )

    def _refresh_async():
        btn_master.config(state="disabled")
        status_pill.config(text="ĐANG ĐỒNG BỘ TRẠNG THÁI...", bg="#1E293B", fg="#E2E8F0")

        def _work():
            st = guard.check(force=True)
            root.after(0, lambda s=st: _render_status(s))

        threading.Thread(target=_work, daemon=True).start()

    def _on_master_click():
        if state["busy"]:
            return
        st: KillSwitchStatus | None = state["status"]
        if st is None or not st.reachable:
            _refresh_async()
            return

        target_kill = not st.kill_switch_enabled
        action_prompt = (
            "Xác nhận NGẮT PHÍCH CẮM toàn bộ hệ thống?\n\n"
            "• Đá văng toàn bộ phiên đăng nhập trên Web\n"
            "• Chặn API Supabase & Google Apps Script\n"
            "• Khóa toàn bộ App PC tại kho\n"
            "• Tạm ngưng toàn bộ Android Box Agent"
            if target_kill
            else "Xác nhận BẬT LẠI toàn bộ hệ thống hoạt động bình thường?"
        )
        if not messagebox.askyesno("Xác nhận Phích cắm hệ thống", action_prompt, parent=root):
            return

        if not state["token"] and not state["legacy"]:
            if not _ask_login_dialog():
                return

        state["busy"] = True
        btn_master.config(state="disabled", text="ĐANG THỰC THI...")
        custom_msg = var_msg.get().strip() or DEFAULT_DISABLED_MESSAGE

        def _exec_toggle():
            try:
                res = guard.set_kill_switch(
                    enabled=target_kill,
                    auth_token=state["token"],
                    legacy_token=state["legacy"],
                    message=custom_msg,
                    sync_gas=True,
                )
            except Exception as exc:
                res = {"status": "error", "message": str(exc)}

            def _done():
                code = str(res.get("code") or "")
                if res.get("status") != "ok":
                    state["busy"] = False
                    if code in ("UNAUTHORIZED", "FORBIDDEN"):
                        retry_login = messagebox.askyesno(
                            "Cần xác thực super_admin",
                            f"{res.get('message')}\n\nBạn có muốn đăng nhập tài khoản super_admin ngay bây giờ không?",
                            parent=root,
                        )
                        if retry_login and _ask_login_dialog():
                            _on_master_click()
                            return
                    else:
                        messagebox.showerror("Thao tác thất bại", str(res.get("message") or "Lỗi không xác định"), parent=root)
                    _refresh_async()
                    return

                messagebox.showinfo("Hoàn tất", str(res.get("message") or "Đã cập nhật trạng thái hệ thống."), parent=root)
                _refresh_async()

            root.after(0, _done)

        threading.Thread(target=_exec_toggle, daemon=True).start()

    btn_master.config(command=_on_master_click)

    tk.Button(
        footer,
        text="Đăng nhập khác",
        font=("Segoe UI", 8.5),
        bg="#1E293B",
        fg="#CBD5E1",
        relief="flat",
        padx=10,
        pady=4,
        cursor="hand2",
        command=_ask_login_dialog,
    ).pack(side="right", padx=(6, 0))

    tk.Button(
        footer,
        text="Làm mới",
        font=("Segoe UI", 8.5),
        bg="#1E293B",
        fg="#CBD5E1",
        relief="flat",
        padx=10,
        pady=4,
        cursor="hand2",
        command=_refresh_async,
    ).pack(side="right")

    _update_auth_badge()
    _refresh_async()
    root.mainloop()
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(
        description="SGL Smart Broadcast Cloud — Phích Cắm Hệ Thống (Master Kill Switch)"
    )
    parser.add_argument(
        "command",
        nargs="?",
        default="gui",
        choices=["gui", "status", "off", "on", "toggle"],
        help="gui: mở nút bấm 1 chạm | status: xem trạng thái | off: tắt hệ thống | on: bật lại | toggle: đảo trạng thái",
    )
    parser.add_argument("--message", default="", help="Thông báo hiển thị khi ngắt hệ thống")
    parser.add_argument("--token", default="", help="Token super_admin (sgl_sess_...) hoặc Service Token full_service (sgl_svc_...)")
    parser.add_argument("--yes", "-y", action="store_true", help="Bỏ qua bước hỏi xác nhận trên CLI")
    args = parser.parse_args()

    guard = KillSwitchGuard()

    if args.command == "gui":
        return run_gui(guard, cli_token=args.token)

    st = guard.check(force=True)
    if args.command == "status":
        _safe_print(format_status_cli(st))
        return 0 if st.reachable else 2

    if args.command == "off":
        target_kill = True
    elif args.command == "on":
        target_kill = False
    else:
        if not st.reachable:
            _safe_print(f"[ERROR] Không thể kiểm tra trạng thái hiện tại: {st.message}")
            return 2
        target_kill = not st.kill_switch_enabled

    if not args.yes:
        label = "NGẮT TOÀN BỘ HỆ THỐNG" if target_kill else "BẬT LẠI TOÀN BỘ HỆ THỐNG"
        ans = input(f"Xác nhận {label}? (gõ 'yes' để tiếp tục): ").strip().lower()
        if ans not in ("y", "yes"):
            _safe_print("Đã hủy thao tác.")
            return 0

    tok, leg = load_operator_token(args.token)
    if not tok and not leg:
        try:
            tok = prompt_cli_login(guard)
        except Exception as exc:
            _safe_print(f"[ERROR] {exc}")
            return 1

    res = guard.set_kill_switch(
        enabled=target_kill,
        auth_token=tok,
        legacy_token=leg,
        message=args.message or DEFAULT_DISABLED_MESSAGE,
        sync_gas=True,
    )
    if res.get("status") != "ok":
        _safe_print(f"[ERROR] {res.get('message') or 'Không thể cập nhật phích cắm hệ thống'}")
        return 1

    _safe_print(f"[OK] {res.get('message')}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
