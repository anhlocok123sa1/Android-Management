import hashlib
import os
import re
import socket
import subprocess
import threading
import time
import json
import shutil
import traceback
import urllib.request
from xml.sax.saxutils import escape as xml_escape
from .config import (
    BASE_DIR, ADB_PORT, DEBUG_LOG_FILE,
    APK_AUTOSETUP, APK_ANYDESK, APK_ADCONTROL, APK_RADIO_36,
    APK_RADIO_166, APK_ICS, LOCAL_BACKUP_DIR
)

# Cố định thư mục làm việc tại BASE_DIR
os.chdir(BASE_DIR)

CREATE_NO_WINDOW = 0x08000000 if os.name == "nt" else 0
log_lock = threading.Lock()

class AdbEngine:
    def __init__(self, adb_bin=None, webhook_client=None, log_callback=None, debug_writer=None, start_server=True):
        self.adb_bin = adb_bin or (
            os.path.join(BASE_DIR, "adb.exe")
            if os.path.isfile(os.path.join(BASE_DIR, "adb.exe"))
            else "adb"
        )
        self.webhook = webhook_client
        self.log_cb = log_callback or (lambda msg: None)
        self._debug_writer = debug_writer
        self._online_lock = threading.Lock()
        self._online_targets = set()

        # Khởi động ADB Server
        if start_server:
            threading.Thread(
                target=lambda: subprocess.run(
                    [self.adb_bin, "start-server"],
                    capture_output=True,
                    cwd=BASE_DIR,
                    creationflags=CREATE_NO_WINDOW,
                ),
                daemon=True,
            ).start()

    def _target_for(self, ip):
        return f"{ip}:{ADB_PORT}"

    def mark_target_online(self, ip):
        target = self._target_for(ip)
        with self._online_lock:
            self._online_targets.add(target)

    def invalidate_target(self, ip):
        target = self._target_for(ip)
        with self._online_lock:
            self._online_targets.discard(target)

    def clear_online_targets(self):
        with self._online_lock:
            self._online_targets.clear()

    @staticmethod
    def _is_transport_error(out):
        text = out or ""
        return (
            "device offline" in text
            or "device not found" in text
            or "Error: closed" in text
            or "protocol fault" in text
        )

    def _reconnect_target(self, ip):
        target = self._target_for(ip)
        self.invalidate_target(ip)
        r_dis = subprocess.run(
            [self.adb_bin, "disconnect", target],
            capture_output=True,
            text=True,
            timeout=5,
            cwd=BASE_DIR,
            creationflags=CREATE_NO_WINDOW,
        )
        time.sleep(0.8)
        r_con = subprocess.run(
            [self.adb_bin, "connect", target],
            capture_output=True,
            text=True,
            timeout=6,
            cwd=BASE_DIR,
            creationflags=CREATE_NO_WINDOW,
        )
        con_out = ((r_con.stdout or "") + "\n" + (r_con.stderr or "")).strip()
        self.write_debug(
            f"[{ip}] reconnect: dis={(r_dis.stdout or '').strip()} | con={con_out}"
        )
        time.sleep(1.2)
        con_lower = con_out.lower()
        if (
            r_con.returncode == 0
            and "unable to connect" not in con_lower
            and "failed to connect" not in con_lower
            and "cannot connect" not in con_lower
        ):
            self.mark_target_online(ip)

    def write_debug(self, text):
        if self._debug_writer is not None:
            self._debug_writer(text)
            return
        with log_lock:
            try:
                with open(DEBUG_LOG_FILE, "a", encoding="utf-8") as f:
                    ts = time.strftime("%Y-%m-%d %H:%M:%S")
                    f.write(f"[{ts}] {text}\n")
            except Exception:
                pass

    def log(self, msg):
        self.write_debug(f"[ENGINE_LOG] {msg}")
        self.log_cb(msg)

    def get_apk_full_path(self, apk_filename):
        """
        Tìm và trả về đường dẫn tuyệt đối chuẩn xác của file APK.
        Nếu thiếu 00_AutoSetup.apk, tự động đồng bộ từ bản build của AutoSetup sang.
        """
        # 1. Thử trực tiếp tại BASE_DIR
        candidate = os.path.join(BASE_DIR, os.path.basename(apk_filename))
        if os.path.isfile(candidate):
            return candidate

        # 2. Thử đường dẫn truyền vào nếu là tuyệt đối
        if os.path.isabs(apk_filename) and os.path.isfile(apk_filename):
            return apk_filename

        # 3. Fallback đặc biệt cho 00_AutoSetup.apk nếu vừa build xong
        if "autosetup" in apk_filename.lower():
            for build_apk in (
                os.path.join(BASE_DIR, "android_agent", "app", "build", "outputs", "apk", "debug", "app-debug.apk"),
                r"D:\Code\AutoSetup\app\build\outputs\apk\debug\app-debug.apk",
            ):
                if os.path.isfile(build_apk):
                    try:
                        shutil.copyfile(build_apk, candidate)
                        self.log(f"✔ Đã tự động sao chép APK mới build sang: {candidate}")
                        return candidate
                    except Exception as e:
                        self.write_debug(f"Loi copy build_apk: {e}")
                        return build_apk

        # 4. Tìm kiếm đệm ở thư mục cha nếu có
        parent_candidate = os.path.join(os.path.dirname(BASE_DIR), os.path.basename(apk_filename))
        if os.path.isfile(parent_candidate):
            return parent_candidate

        return candidate

    def ensure_device_online(self, ip, force=False):
        target = self._target_for(ip)
        if not force:
            with self._online_lock:
                if target in self._online_targets:
                    return True

        for attempt in range(1, 4):
            res = subprocess.run(
                [self.adb_bin, "devices", "-l"],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                cwd=BASE_DIR,
                creationflags=CREATE_NO_WINDOW,
            )
            out = res.stdout or ""
            self.write_debug(f"[{ip}] ensure_device_online (try {attempt}):\n{out.strip()}")

            if re.search(rf"{re.escape(target)}\s+device\b", out):
                self.mark_target_online(ip)
                return True

            if target in out:
                r_rec = subprocess.run(
                    [self.adb_bin, "-s", target, "reconnect"],
                    capture_output=True,
                    text=True,
                    timeout=6,
                    cwd=BASE_DIR,
                    creationflags=CREATE_NO_WINDOW,
                )
                self.write_debug(f"[{ip}] adb reconnect: {r_rec.stdout} {r_rec.stderr}")
                time.sleep(1.2)
                res2 = subprocess.run(
                    [self.adb_bin, "devices"],
                    capture_output=True,
                    text=True,
                    cwd=BASE_DIR,
                    creationflags=CREATE_NO_WINDOW,
                )
                if re.search(rf"{re.escape(target)}\s+device\b", res2.stdout or ""):
                    self.mark_target_online(ip)
                    return True

            subprocess.run(
                [self.adb_bin, "disconnect", target],
                capture_output=True,
                text=True,
                timeout=5,
                cwd=BASE_DIR,
                creationflags=CREATE_NO_WINDOW,
            )
            time.sleep(0.5)
            subprocess.run(
                [self.adb_bin, "connect", target],
                capture_output=True,
                text=True,
                timeout=6,
                cwd=BASE_DIR,
                creationflags=CREATE_NO_WINDOW,
            )
            time.sleep(1.2)
        self.invalidate_target(ip)
        return False

    def run_adb(self, ip, args_list, timeout=60, step_name="ADB_CMD"):
        target = self._target_for(ip)
        for attempt in range(1, 3):
            self.ensure_device_online(ip)
            cmd = [self.adb_bin, "-s", target] + args_list
            t0 = time.time()
            try:
                res = subprocess.run(
                    cmd,
                    capture_output=True,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    timeout=timeout,
                    cwd=BASE_DIR,
                    creationflags=CREATE_NO_WINDOW,
                )
                elapsed = time.time() - t0
                out = ((res.stdout or "") + "\n" + (res.stderr or "")).strip()
                self.write_debug(
                    f"[{ip}] [{step_name}] (try {attempt}, {elapsed:.2f}s, rc={res.returncode}) CMD: {' '.join(cmd)}\n"
                    f"   -> OUTPUT: {out}"
                )
                if self._is_transport_error(out):
                    self.invalidate_target(ip)
                    if attempt == 1:
                        self.log(f"🔄 [{ip}] ADB báo '{out[:60]}', đang khôi phục kết nối...")
                        self._reconnect_target(ip)
                        continue
                else:
                    self.mark_target_online(ip)
                return out
            except Exception as e:
                self.invalidate_target(ip)
                self.write_debug(f"[{ip}] [{step_name}] EXCEPTION (try {attempt}): {e}\n{traceback.format_exc()}")
                if attempt == 1:
                    time.sleep(1.0)
                    continue
                return f"ERR: {e}"
        return "ERR: device offline"

    def run_adb_root(self, ip, shell_cmd, timeout=60, step_name="ROOT_CMD"):
        target = self._target_for(ip)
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
        for attempt in range(1, 3):
            self.ensure_device_online(ip)
            t0 = time.time()
            try:
                res = subprocess.run(
                    [self.adb_bin, "-s", target, "shell"],
                    input=script,
                    capture_output=True,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    timeout=timeout,
                    cwd=BASE_DIR,
                    creationflags=CREATE_NO_WINDOW,
                )
                elapsed = time.time() - t0
                out = ((res.stdout or "") + "\n" + (res.stderr or "")).strip()
                self.write_debug(
                    f"[{ip}] [{step_name}] (try {attempt}, {elapsed:.2f}s, rc={res.returncode}) SCRIPT:\n{shell_cmd}\n"
                    f"   -> OUTPUT: {out}"
                )
                if self._is_transport_error(out):
                    self.invalidate_target(ip)
                    if attempt == 1:
                        self.log(f"🔄 [{ip}] ADB Root báo '{out[:60]}', đang khôi phục kết nối...")
                        self._reconnect_target(ip)
                        continue
                else:
                    self.mark_target_online(ip)
                return out
            except Exception as e:
                self.invalidate_target(ip)
                self.write_debug(f"[{ip}] [{step_name}] EXCEPTION (try {attempt}): {e}\n{traceback.format_exc()}")
                if attempt == 1:
                    time.sleep(1.0)
                    continue
                return f"ERR: {e}"
        return "ERR: device offline"

    def collect_device_diagnostics(self, ip, reason=""):
        self.write_debug(f"\n--- CHAN DOAN CHO MACH [{ip}] (Ly do: {reason}) ---")
        diag_cmd = (
            "echo '=== ID & WHOAMI ===' ; id ; "
            "echo '=== DEVICE PROPS ===' ; getprop ro.product.model ; getprop ro.build.version.release ; "
            "echo '=== DISK SPACE ===' ; df -h /data /data/local/tmp /sdcard 2>&1 ; "
            "echo '=== PACKAGES ===' ; pm list packages | grep -iE 'sgl|anydesk|radio|audio|ics' 2>&1"
        )
        out = self.run_adb_root(ip, diag_cmd, timeout=25, step_name="DIAGNOSTICS")
        self.write_debug(f"--- KET QUA CHAN DOAN [{ip}] ---\n{out}\n------------------------\n")

    def install_apk_safe(self, ip, apk_filename, timeout=180):
        # Lấy đường dẫn tuyệt đối đầy đủ và đảm bảo file tồn tại
        full_apk_path = self.get_apk_full_path(apk_filename)
        if not os.path.isfile(full_apk_path):
            err_msg = f"Không tìm thấy file APK trên PC: {full_apk_path}"
            self.log(f"❌ [{ip}] {err_msg}")
            return err_msg

        remote_tmp = f"/data/local/tmp/sgl_tmp_{ip.split('.')[-1]}.apk"
        self.write_debug(f"[{ip}] === CAI APK: {full_apk_path} ===")

        self.run_adb(ip, ["shell", f"rm -f {remote_tmp}"], timeout=10, step_name="CLEAN_TMP")

        # 1. Push 1 lần + pm install Root (giữ nguyên file tạm nếu Root pm install lỗi để nhánh Shell tái sử dụng ngay)
        push_res = self.run_adb(ip, ["push", full_apk_path, remote_tmp], timeout=timeout, step_name=f"PUSH_{os.path.basename(apk_filename)}")
        if "error:" not in push_res.lower() and "offline" not in push_res.lower():
            install_cmd = f"chmod 644 {remote_tmp} ; pm install -r -g {remote_tmp} 2>&1"
            res_root = self.run_adb_root(ip, install_cmd, timeout=timeout, step_name=f"PM_INSTALL_ROOT_{os.path.basename(apk_filename)}")
            if "Success" in res_root:
                self.run_adb(ip, ["shell", f"rm -f {remote_tmp}"], timeout=10, step_name="CLEAN_TMP_DONE")
                return res_root

            # 2. pm install Shell thường (dùng luôn remote_tmp đã push ở bước 1, không push lại)
            res_shell = self.run_adb(ip, ["shell", f"chmod 644 {remote_tmp} ; pm install -r -g {remote_tmp} 2>&1 ; rm -f {remote_tmp}"], timeout=timeout, step_name=f"PM_INSTALL_SHELL_{os.path.basename(apk_filename)}")
            if "Success" in res_shell:
                return res_shell
        else:
            res_root = f"Push that bai: {push_res}"
            res_shell = ""

        # 3. adb install trực tiếp với đường dẫn tuyệt đối
        res_no_stream = self.run_adb(ip, ["install", "--no-streaming", "-r", "-g", full_apk_path], timeout=timeout, step_name=f"ADB_INSTALL_{os.path.basename(apk_filename)}")
        if "Success" in res_no_stream:
            return res_no_stream

        combined_err = f"Root: {res_root} | Shell: {res_shell} | NoStream: {res_no_stream}"
        self.collect_device_diagnostics(ip, reason=f"Loi cai {apk_filename}: {combined_err}")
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

    @staticmethod
    def _anydesk_id_shell_snippet():
        return (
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

    def read_anydesk_id(self, ip):
        out = self.run_adb_root(ip, self._anydesk_id_shell_snippet(), timeout=8, step_name="READ_ANYDESK_ID")
        m = re.search(r"ad\.anynet\.id=(\d{7,12})", out)
        if m:
            return m.group(1)
        return ""

    def check_anydesk_installed(self, ip):
        cmd = (
            "pm list packages com.anydesk.anydeskandroid 2>/dev/null ; "
            + self._anydesk_id_shell_snippet()
        )
        out = self.run_adb_root(ip, cmd, timeout=8, step_name="CHECK_ANYDESK_BATCHED")
        has_pkg = "package:com.anydesk.anydeskandroid" in out
        m = re.search(r"ad\.anynet\.id=(\d{7,12})", out)
        ad_id = m.group(1) if m else ""
        if has_pkg or bool(ad_id):
            return True, (ad_id if ad_id else "Đã cài APK")
        return False, ""

    def _ensure_local_pc_in_anydesk_config(self, ad_cfg_dir):
        """Tự động đọc AnyDesk ID của máy tính hiện tại và thêm vào incoming_cids để kết nối 0s không cần chờ đếm ngược."""
        pc_cids = {"1102591771", "1869465488"}
        conf_candidates = [
            os.path.expandvars(r"%ProgramData%\AnyDesk\system.conf"),
            os.path.expandvars(r"%AppData%\AnyDesk\system.conf"),
            os.path.expandvars(r"%ProgramData%\AnyDesk\service.conf"),
            os.path.expandvars(r"%AppData%\AnyDesk\service.conf"),
        ]
        for cpath in conf_candidates:
            if os.path.isfile(cpath):
                try:
                    with open(cpath, "r", encoding="utf-8", errors="ignore") as f:
                        m = re.search(r"ad\.anynet\.id=(\d{7,12})", f.read())
                        if m:
                            pc_cids.add(m.group(1))
                except Exception:
                    pass

        pref_file = os.path.join(ad_cfg_dir, "shared_prefs", "com.anydesk.anydeskandroid_preferences.xml")
        if os.path.isfile(pref_file):
            try:
                with open(pref_file, "r", encoding="utf-8", errors="ignore") as f:
                    content = f.read()
                m_existing = re.search(r'<string name="incoming_cids">([^<]*)</string>', content)
                if m_existing:
                    for cid in m_existing.group(1).split(","):
                        if cid.strip().isdigit():
                            pc_cids.add(cid.strip())
                merged_cids = ",".join(sorted(pc_cids)) + ","
                new_content = re.sub(
                    r'<string name="incoming_cids">[^<]*</string>',
                    f'<string name="incoming_cids">{merged_cids}</string>',
                    content,
                )
                if new_content != content:
                    with open(pref_file, "w", encoding="utf-8") as f:
                        f.write(new_content)
            except Exception:
                pass

    def install_stage1_flow(self, ip, radio_user, radio_pass, copy_backup=False, status_cb=None, project_name="Kho thiết bị"):
        def upd(msg, state="running"):
            if status_cb:
                status_cb(msg, state)

        self.write_debug(f"\n==================== BAT DAU CAI DAT MACH [{ip}] ====================")
        mac = self.read_mac_address(ip)

        # 1. Cài APK
        apks = [APK_AUTOSETUP, APK_ANYDESK, APK_ADCONTROL, APK_RADIO_36]
        for idx, apk in enumerate(apks, start=1):
            upd(f"⏳ [1/7] Đang cài APK ({idx}/4): {apk} ...")
            res = self.install_apk_safe(ip, apk, timeout=180)
            if "Success" not in res:
                self.log(f"❌ [{ip}] Lỗi cài {apk}: {res[:80]}")
                upd(f"❌ Lỗi cài {apk}: {res[:80]}", "error")
                return False, mac, ""

        # Tạm đóng Radio
        self.run_adb_root(ip, "am force-stop vn.phitn.app.radiostation ; am force-stop com.radiostation", step_name="STOP_RADIO")

        # (Đã bỏ bước chép bộ cài dự phòng vào mạch - chỉ dùng USB)

        # 3. Cấp quyền AnyDesk
        upd("⏳ [3/7] Cấp quyền Root & hệ thống cho AnyDesk...")
        perm_cmd = (
            "appops set com.anydesk.anydeskandroid PROJECT_MEDIA allow ; "
            "appops set com.anydesk.anydeskandroid SYSTEM_ALERT_WINDOW allow ; "
            "settings put secure enabled_accessibility_services com.anydesk.adcontrol.aosp/com.anydesk.adcontrol.AccService:com.anydesk.adcontrol.ad1/com.anydesk.adcontrol.AccService ; "
            "settings put secure accessibility_enabled 1"
        )
        self.run_adb_root(ip, perm_cmd, step_name="GRANT_PERMS")

        # 4. Khởi tạo AnyDesk & nạp cấu hình mật khẩu bảo mật
        upd("⏳ [4/7] Khởi tạo mã AnyDesk & nạp mật khẩu bảo mật...")
        self.run_adb_root(ip, "monkey -p com.anydesk.anydeskandroid -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1", step_name="LAUNCH_ANYDESK_1")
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
            self._ensure_local_pc_in_anydesk_config(ad_cfg_dir)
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

        if not anydesk_id:
            anydesk_id = self.read_anydesk_id(ip)

        # Kích hoạt Agent AutoSetup chạy nền & kết nối Cloud Webhook
        self.run_adb_root(
            ip,
            "am start-foreground-service com.sgl.autosetup/.AgentService ; monkey -p com.sgl.autosetup -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1",
            step_name="START_AGENT_SERVICE",
        )

        # 5. Đăng ký lên Sheet / Webhook
        upd(f"⏳ [5/7] Ghi AnyDesk & MAC lên Sheet (Dự án: {project_name})...")
        self.register_device_data(project_name, anydesk_id, mac, software="Radio 3.6 (Test)")

        # 6. Múi giờ GMT+7
        upd("⏳ [6/7] Đặt múi giờ GMT+7 (Asia/Bangkok)...")
        epoch_sec = int(time.time())
        tz_cmd = (
            "settings put global auto_time_zone 0 ; "
            "setprop persist.sys.timezone Asia/Bangkok ; "
            "cmd alarm set-timezone Asia/Bangkok 2>/dev/null ; "
            f"date @{epoch_sec} >/dev/null 2>&1"
        )
        self.run_adb_root(ip, tz_cmd, step_name="SET_TZ")

        # 7. Đăng nhập Radio 3.6 tức thì (0 giây chờ) qua cấu hình shared_prefs + mở ứng dụng
        upd(f"⏳ [7/7] Đăng nhập tức thì Radio 3.6 ({radio_user})...")
        if radio_user and radio_pass:
            md5_pass = hashlib.md5(str(radio_pass).encode("utf-8")).hexdigest()
            xml_user = xml_escape(str(radio_user), {'"': '&quot;', "'": '&apos;'})
            safe_user = xml_user.replace("'", "'\\''")
            login_cmd = (
                "for pkg in vn.phitn.app.radiostation com.radiostation; do "
                "  am force-stop $pkg 2>/dev/null ; "
                "  for base in /data_mirror/data_ce/null/0/$pkg /data/user/0/$pkg /data/data/$pkg; do "
                "    if [ -d \"$base\" ]; then "
                "      mkdir -p \"$base/shared_prefs\" 2>/dev/null ; "
                "      printf '<?xml version=\"1.0\" encoding=\"utf-8\" standalone=\"yes\" ?>\\n<map>\\n    <string name=\"user_info\">{&quot;username&quot;:&quot;%s&quot;,&quot;password&quot;:&quot;%s&quot;}</string>\\n</map>\\n' "
                f"'{safe_user}' '{md5_pass}' > \"$base/shared_prefs/${{pkg}}_preferences.xml\" ; "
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
            self.run_adb_root(
                ip,
                "monkey -p vn.phitn.app.radiostation -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1 || monkey -p com.radiostation -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1",
                step_name="LAUNCH_RADIO",
            )

        upd(f"🎉 [PWNED_OK] HOÀN TẤT GĐ1! (AnyDesk: {anydesk_id} | MAC: {mac} | Dự án: {project_name})", "done")
        self.log(f"✔ [{ip}] Cài đặt GĐ1 thành công -> AnyDesk: {anydesk_id} | MAC: {mac} | Dự án: {project_name}")
        return True, mac, anydesk_id

    def register_device_data(self, project_name, anydesk_id, mac, software="Radio 3.6 (Test)", mac_ics=""):
        # 1. Ghi CSV cục bộ
        csv_file = os.path.join(BASE_DIR, "Danh_sach_Android_Moi_LAN.csv")
        with log_lock:
            write_header = not os.path.isfile(csv_file)
            with open(csv_file, "a", encoding="utf-8") as f:
                if write_header:
                    f.write("Thoi_Gian,AnyDesk_ID,MAC,Du_An,Phan_Mem,MAC_ICS\n")
                f.write(f"{time.strftime('%Y-%m-%d %H:%M:%S')},{anydesk_id},{mac},{project_name},{software},{mac_ics}\n")

        # 2. Gửi Webhook nếu có
        if self.webhook:
            try:
                self.webhook.register_device(mac, anydesk_id, project=project_name, software=software, mac_ics=mac_ics)
            except Exception as e:
                self.log(f"⚠ Lỗi Webhook register_device: {e}")
