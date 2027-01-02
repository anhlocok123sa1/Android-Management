import hmac
import http.server
import json
import os
import re
import secrets
import socket
import threading
import time
import urllib.parse

DEFAULT_MONITOR_PORT = 8088
MONITOR_PORT_SCAN_RANGE = 10

_VALID_MAC_HEX_RE = re.compile(r"^[0-9A-Fa-f]{12}$")


def detect_lan_ipv4_addresses() -> list[str]:
    """Phát hiện danh sách IPv4 LAN/Wi-Fi khả dụng của máy host, ưu tiên IP định tuyến chính lên đầu."""
    found: list[str] = []

    def _add_ip(raw_ip: str) -> None:
        ip = str(raw_ip or "").strip()
        if not ip:
            return
        if ip.startswith("127.") or ip.startswith("169.254.") or ip == "0.0.0.0":
            return
        if ip not in found:
            found.append(ip)

    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            sock.connect(("8.8.8.8", 80))
            _add_ip(sock.getsockname()[0])
        finally:
            sock.close()
    except Exception:
        pass

    try:
        hostname = socket.gethostname()
        for info in socket.getaddrinfo(hostname, None, socket.AF_INET):
            sockaddr = info[4]
            if sockaddr and len(sockaddr) >= 1:
                _add_ip(sockaddr[0])
    except Exception:
        pass

    return found or ["127.0.0.1"]


def normalize_mac_display(mac: str) -> str:
    """Chuẩn hóa MAC 12 ký tự HEX VIẾT HOA không dấu ':' nếu hợp lệ."""
    raw = str(mac or "").strip()
    compact = re.sub(r"[:\-\s]", "", raw)
    if _VALID_MAC_HEX_RE.match(compact):
        return compact.upper()
    return raw


def _ip_sort_key(ip: str) -> tuple[int, str]:
    try:
        last_octet = int(str(ip).rsplit(".", 1)[-1])
    except Exception:
        last_octet = 9999
    return (last_octet, str(ip))


def _format_clock(ts_val) -> str:
    try:
        ts = float(ts_val or 0)
    except (TypeError, ValueError):
        return ""
    if ts <= 0:
        return ""
    return time.strftime("%H:%M:%S", time.localtime(ts))


def build_monitor_snapshot(
    devices_by_ip,
    print_history=None,
    active_installing_ips=None,
    scan_mode: str = "OFF",
    subnet: str = "",
    printer_name: str = "AiYin_D11",
    host_urls=None,
) -> dict:
    """
    Tạo snapshot JSON chỉ đọc phục vụ trang LAN Live Monitor.
    Tuyệt đối không đưa mật khẩu, token hay URL webhook nhạy cảm vào snapshot.
    """
    now_epoch = time.time()
    active_set = set(active_installing_ips or ())
    devices_dict = devices_by_ip if isinstance(devices_by_ip, dict) else {}

    rows = []
    stats = {
        "total": 0,
        "done": 0,
        "installing": 0,
        "ready": 0,
        "skipped": 0,
        "error": 0,
        "printed": 0,
    }

    for ip, raw_info in devices_dict.items():
        info = raw_info if isinstance(raw_info, dict) else {}
        mac_norm = normalize_mac_display(info.get("mac", ""))
        mac_tail = mac_norm[-6:] if _VALID_MAC_HEX_RE.match(mac_norm) else ""
        anydesk = str(info.get("anydesk") or "").strip()
        state = str(info.get("state") or "ready").strip().lower()
        status = str(info.get("status") or "").strip()
        is_installing = (ip in active_set) or (state == "running")

        updated_at = float(info.get("updated_at") or 0.0)
        done_at = float(info.get("done_at") or 0.0)
        printed_at = float(info.get("printed_at") or 0.0)
        print_seq = int(info.get("print_seq") or 0)
        print_count = int(info.get("print_count") or 0)
        print_status = str(info.get("print_status") or "").strip()

        updated_time = str(info.get("updated_time") or _format_clock(updated_at))
        done_time = str(info.get("done_time") or _format_clock(done_at))
        printed_time = str(info.get("printed_time") or _format_clock(printed_at))

        stats["total"] += 1
        if is_installing:
            stats["installing"] += 1
        elif state == "done":
            stats["done"] += 1
        elif state == "skipped":
            stats["skipped"] += 1
        elif state == "error":
            stats["error"] += 1
        else:
            stats["ready"] += 1

        if print_seq > 0 or printed_at > 0:
            stats["printed"] += 1

        rows.append(
            {
                "stt": str(info.get("stt") or ""),
                "ip": str(ip),
                "mac": mac_norm,
                "mac_tail": mac_tail,
                "anydesk": anydesk,
                "state": state,
                "status": status,
                "is_installing": bool(is_installing),
                "updated_at": updated_at,
                "updated_time": updated_time,
                "done_at": done_at,
                "done_time": done_time,
                "printed_at": printed_at,
                "printed_time": printed_time,
                "print_seq": print_seq,
                "print_count": print_count,
                "print_status": print_status,
            }
        )

    def _device_sort_key(d: dict):
        is_printed = d["print_seq"] > 0 or d["printed_at"] > 0
        if is_printed:
            return (0, -d["print_seq"], -d["printed_at"], 0, _ip_sort_key(d["ip"]))
        if d["state"] == "done":
            return (1, -d["done_at"], -d["updated_at"], 0, _ip_sort_key(d["ip"]))
        if d["state"] == "running" or d["is_installing"]:
            return (2, -d["updated_at"], 0, 0, _ip_sort_key(d["ip"]))
        if d["state"] in ("ready", "error"):
            return (3, -d["updated_at"], 0, 0, _ip_sort_key(d["ip"]))
        return (4, 0, 0, 0, _ip_sort_key(d["ip"]))

    rows.sort(key=_device_sort_key)

    history_items = []
    for raw_ev in reversed(list(print_history or [])):
        if not isinstance(raw_ev, dict):
            continue
        ev_mac = normalize_mac_display(raw_ev.get("mac", ""))
        ev_tail = ev_mac[-6:] if _VALID_MAC_HEX_RE.match(ev_mac) else ""
        ev_ts = float(raw_ev.get("timestamp") or 0.0)
        history_items.append(
            {
                "seq": int(raw_ev.get("seq") or 0),
                "time": str(raw_ev.get("time") or _format_clock(ev_ts)),
                "timestamp": ev_ts,
                "ip": str(raw_ev.get("ip") or ""),
                "mac": ev_mac,
                "mac_tail": ev_tail,
                "anydesk": str(raw_ev.get("anydesk") or ""),
                "mode": str(raw_ev.get("mode") or "auto"),
                "ok": bool(raw_ev.get("ok")),
                "message": str(raw_ev.get("message") or ""),
            }
        )
        if len(history_items) >= 100:
            break

    return {
        "server_time": time.strftime("%H:%M:%S", time.localtime(now_epoch)),
        "server_epoch": round(now_epoch, 3),
        "scan_mode": str(scan_mode or "OFF"),
        "subnet": str(subnet or ""),
        "printer_name": str(printer_name or "AiYin_D11"),
        "urls": list(host_urls or []),
        "stats": stats,
        "devices": rows,
        "print_history": history_items,
    }


_MONITOR_HTML_TEMPLATE = """<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <title>SGL — Xem MAC &amp; AnyDesk (LAN Live)</title>
  <style>
    :root {
      --bg-main: #F1F5F9;
      --bg-panel: #FFFFFF;
      --bg-subtle: #F8FAFC;
      --border: #CBD5E1;
      --border-soft: #E2E8F0;
      --text: #0F172A;
      --text-body: #1E293B;
      --text-dim: #64748B;
      --emerald: #059669;
      --emerald-bg: #ECFDF5;
      --emerald-border: #6EE7B7;
      --sky: #0284C7;
      --sky-bg: #E0F2FE;
      --amber: #D97706;
      --amber-bg: #FFFBEB;
      --red: #DC2626;
      --red-bg: #FEF2F2;
      --shadow: 0 1px 3px rgba(15, 23, 42, 0.08);
    }
    *, *::before, *::after { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      background: var(--bg-main);
      color: var(--text-body);
      line-height: 1.45;
      -webkit-text-size-adjust: 100%;
    }
    .app-shell {
      max-width: 1260px;
      margin: 0 auto;
      padding: 12px 14px 28px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .card {
      background: var(--bg-panel);
      border: 1px solid var(--border);
      border-radius: 12px;
      box-shadow: var(--shadow);
    }
    .top-header {
      padding: 14px 16px;
      border-left: 5px solid var(--emerald);
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    .brand-title {
      margin: 0;
      font-size: 1.15rem;
      font-weight: 700;
      color: var(--text);
    }
    .brand-sub {
      margin: 2px 0 0;
      font-size: 0.85rem;
      color: var(--text-dim);
    }
    .header-actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
    }
    .live-badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 6px 12px;
      border-radius: 999px;
      font-size: 0.82rem;
      font-weight: 700;
      background: var(--emerald-bg);
      color: #047857;
      border: 1px solid var(--emerald-border);
    }
    .live-badge.paused {
      background: var(--amber-bg);
      color: #B45309;
      border-color: #FCD34D;
    }
    .live-badge.offline {
      background: var(--red-bg);
      color: #B91C1C;
      border-color: #FCA5A5;
    }
    .btn {
      appearance: none;
      border: 1px solid var(--border);
      background: var(--bg-panel);
      color: var(--text-body);
      font: inherit;
      font-size: 0.85rem;
      font-weight: 600;
      padding: 8px 12px;
      min-height: 40px;
      border-radius: 8px;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      touch-action: manipulation;
    }
    .btn:active { transform: translateY(1px); }
    .btn-primary {
      background: var(--emerald);
      border-color: var(--emerald);
      color: #FFFFFF;
    }
    .btn-sky {
      background: var(--sky-bg);
      border-color: #7DD3FC;
      color: #0369A1;
    }
    .btn-sm {
      min-height: 36px;
      padding: 6px 10px;
      font-size: 0.82rem;
    }
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
      gap: 8px;
    }
    .kpi-card {
      padding: 10px 12px;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .kpi-label {
      font-size: 0.78rem;
      font-weight: 600;
      color: var(--text-dim);
    }
    .kpi-val {
      font-size: 1.35rem;
      font-weight: 800;
      color: var(--text);
      font-variant-numeric: tabular-nums;
    }
    .kpi-printed .kpi-val { color: #0F766E; }
    .kpi-done .kpi-val { color: var(--emerald); }
    .kpi-running .kpi-val { color: var(--sky); }
    .kpi-skipped .kpi-val { color: var(--amber); }

    .recent-section {
      padding: 12px 14px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .section-head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .section-title {
      margin: 0;
      font-size: 0.95rem;
      font-weight: 700;
      color: var(--text);
    }
    .section-hint {
      font-size: 0.8rem;
      color: var(--text-dim);
    }
    .recent-strip {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(195px, 1fr));
      gap: 8px;
    }
    .recent-card {
      text-align: left;
      border: 1px solid var(--emerald-border);
      background: var(--emerald-bg);
      border-radius: 10px;
      padding: 10px 12px;
      min-height: 44px;
      cursor: pointer;
      display: flex;
      flex-direction: column;
      gap: 3px;
      font: inherit;
      color: var(--text);
      touch-action: manipulation;
    }
    .recent-card-top {
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-size: 0.76rem;
      font-weight: 700;
      color: #047857;
    }
    .recent-ad {
      font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
      font-size: 1.05rem;
      font-weight: 800;
      color: var(--text);
    }
    .recent-mac {
      font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
      font-size: 0.86rem;
      font-weight: 700;
      color: #0369A1;
    }
    .recent-empty {
      font-size: 0.85rem;
      color: var(--text-dim);
      padding: 4px 0;
    }

    .controls-bar {
      position: sticky;
      top: 0;
      z-index: 20;
      padding: 12px 14px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .search-row {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      align-items: center;
    }
    .search-wrap {
      flex: 1 1 250px;
      display: flex;
      align-items: center;
      gap: 6px;
      background: var(--bg-subtle);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 4px 8px;
      min-height: 44px;
    }
    .search-wrap:focus-within {
      border-color: var(--sky);
      box-shadow: 0 0 0 3px rgba(2, 132, 199, 0.14);
    }
    .search-input {
      flex: 1 1 auto;
      min-width: 0;
      border: 0;
      background: transparent;
      color: var(--text);
      font: inherit;
      font-size: 0.95rem;
      outline: none;
    }
    .clear-btn {
      min-width: 36px;
      min-height: 36px;
      border: 0;
      border-radius: 8px;
      background: #E2E8F0;
      color: var(--text);
      font-weight: 700;
      cursor: pointer;
    }
    .tabs-and-filters {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .pill-group {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .pill {
      appearance: none;
      border: 1px solid var(--border);
      background: var(--bg-subtle);
      color: var(--text-body);
      font: inherit;
      font-size: 0.82rem;
      font-weight: 600;
      padding: 7px 11px;
      min-height: 38px;
      border-radius: 999px;
      cursor: pointer;
      touch-action: manipulation;
    }
    .pill.active {
      background: var(--text);
      border-color: var(--text);
      color: #FFFFFF;
    }
    .pill-view.active {
      background: var(--sky);
      border-color: var(--sky);
      color: #FFFFFF;
    }

    .table-card {
      padding: 0;
      overflow: hidden;
    }
    .table-wrapper {
      overflow: auto;
      max-inline-size: 100%;
      max-block-size: min(680px, 76vh);
      container-type: inline-size;
      outline: none;
    }
    table {
      width: 100%;
      border-collapse: separate;
      border-spacing: 0;
      font-size: 0.92rem;
    }
    caption {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
    thead {
      position: sticky;
      inset-block-start: 0;
      z-index: 2;
      background: #F1F5F9;
    }
    thead th {
      text-align: left;
      padding: 11px 12px;
      font-size: 0.8rem;
      font-weight: 700;
      color: #334155;
      border-bottom: 1px solid var(--border);
      white-space: nowrap;
      background: #F1F5F9;
    }
    tbody tr {
      background: #FFFFFF;
    }
    tbody tr.state-done { background: #F7FEF9; }
    tbody tr.state-running { background: #F0F9FF; }
    tbody tr.state-error { background: #FEF2F2; }
    tbody tr.state-skipped { background: #FFFDF4; }
    tbody tr.is-labeled { opacity: 0.65; }
    tbody tr.is-highlighted {
      outline: 2px solid var(--sky);
      outline-offset: -2px;
      background: #E0F2FE;
    }
    tbody th, tbody td {
      padding: 10px 12px;
      border-bottom: 1px solid var(--border-soft);
      vertical-align: middle;
    }
    tbody th {
      position: sticky;
      inset-inline-start: 0;
      z-index: 1;
      text-align: left;
      background: inherit;
      font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
      font-size: 1rem;
      font-weight: 800;
      color: var(--text);
      white-space: nowrap;
    }
    .mono {
      font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
    }
    .mac-box {
      display: inline-flex;
      align-items: baseline;
      flex-wrap: nowrap;
      font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
      font-size: 0.96rem;
      letter-spacing: 0.02em;
      white-space: nowrap;
    }
    .mac-prefix {
      color: var(--text-dim);
      font-weight: 600;
    }
    .mac-tail {
      color: #047857;
      background: var(--emerald-bg);
      border: 1px solid var(--emerald-border);
      border-radius: 5px;
      padding: 1px 5px;
      margin-left: 2px;
      font-weight: 800;
    }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 3px 8px;
      border-radius: 999px;
      font-size: 0.78rem;
      font-weight: 700;
      white-space: nowrap;
    }
    .badge-print { background: #CCFBF1; color: #0F766E; }
    .badge-done { background: var(--emerald-bg); color: #047857; }
    .badge-running { background: var(--sky-bg); color: #0369A1; }
    .badge-skipped { background: var(--amber-bg); color: #B45309; }
    .badge-error { background: var(--red-bg); color: #B91C1C; }
    .badge-ready { background: #F1F5F9; color: #475569; }
    .cell-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      align-items: center;
    }
    .labeled-toggle {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      min-height: 40px;
      padding: 4px 8px;
      border-radius: 8px;
      border: 1px solid var(--border);
      background: var(--bg-subtle);
      font-size: 0.82rem;
      font-weight: 600;
      cursor: pointer;
      user-select: none;
    }
    .labeled-toggle input {
      width: 18px;
      height: 18px;
      accent-color: var(--emerald);
      cursor: pointer;
    }
    .status-text {
      font-size: 0.82rem;
      color: #334155;
      max-width: 320px;
    }
    .empty-state {
      padding: 28px 16px;
      text-align: center;
      color: var(--text-dim);
      font-size: 0.92rem;
    }
    .hidden { display: none !important; }

    .toast {
      position: fixed;
      left: 50%;
      bottom: 18px;
      transform: translateX(-50%);
      background: #0F172A;
      color: #FFFFFF;
      padding: 10px 16px;
      border-radius: 10px;
      font-size: 0.88rem;
      font-weight: 600;
      box-shadow: 0 10px 25px rgba(15, 23, 42, 0.28);
      z-index: 100;
      opacity: 0;
      pointer-events: none;
      transition: opacity 0.18s ease;
    }
    .toast.show { opacity: 1; }

    /* Keyboard focus & reduced motion preferences */
    .btn:focus-visible,
    .pill:focus-visible,
    .clear-btn:focus-visible,
    .copy-btn:focus-visible,
    .table-wrapper:focus-visible,
    input:focus-visible,
    button:focus-visible,
    label.labeled-toggle input:focus-visible {
      outline: 2px solid var(--sky);
      outline-offset: 2px;
    }
    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after {
        animation-duration: 0.01ms !important;
        animation-iteration-count: 1 !important;
        transition-duration: 0.01ms !important;
        scroll-behavior: auto !important;
      }
    }

    /* Responsive table -> stacked card layout for narrow viewports (mobile) */
    @container (width < 720px) {
      .table-wrapper {
        max-block-size: none;
        overflow: visible;
        padding: 10px;
      }
      table, thead, tbody, tr, th, td {
        display: block;
      }
      thead {
        display: none;
      }
      tbody tr {
        margin-block-end: 12px;
        border: 1px solid var(--border);
        border-radius: 12px;
        overflow: hidden;
        box-shadow: 0 1px 2px rgba(15, 23, 42, 0.05);
      }
      tbody th {
        position: sticky;
        inset-block-start: 0;
        z-index: 2;
        background: #E2E8F0;
        border-bottom: 1px solid var(--border);
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 10px 12px;
      }
      tbody td {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        padding: 9px 12px;
      }
      tbody th::before,
      tbody td::before {
        content: attr(data-label) ": ";
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        font-size: 0.78rem;
        font-weight: 700;
        color: var(--text-dim);
        flex-shrink: 0;
      }
      tbody th::before {
        color: #475569;
        margin-right: 6px;
      }
      .status-text {
        text-align: right;
        max-width: none;
      }
    }
  </style>
</head>
<body>
  <div class="app-shell">
    <header class="card top-header">
      <div>
        <h1 class="brand-title">SGL — Xem MAC &amp; AnyDesk (LAN Live)</h1>
        <p class="brand-sub" id="subHeaderInfo">Chỉ đọc trực tiếp từ máy host cài đặt • Tự cập nhật mỗi 2 giây</p>
      </div>
      <div class="header-actions">
        <span class="live-badge" id="liveBadge">● Đang kết nối...</span>
        <button type="button" class="btn" id="btnTogglePoll">⏸ Tạm dừng</button>
        <button type="button" class="btn btn-sky" id="btnRefreshNow">🔄 Làm mới</button>
      </div>
    </header>

    <section class="kpi-grid" aria-label="Thống kê nhanh">
      <div class="card kpi-card">
        <span class="kpi-label">Tổng mạch</span>
        <span class="kpi-val" id="kpiTotal">0</span>
      </div>
      <div class="card kpi-card kpi-printed">
        <span class="kpi-label">🖨️ Đã in tem</span>
        <span class="kpi-val" id="kpiPrinted">0</span>
      </div>
      <div class="card kpi-card kpi-done">
        <span class="kpi-label">✅ Hoàn tất</span>
        <span class="kpi-val" id="kpiDone">0</span>
      </div>
      <div class="card kpi-card kpi-running">
        <span class="kpi-label">⏳ Đang cài</span>
        <span class="kpi-val" id="kpiInstalling">0</span>
      </div>
      <div class="card kpi-card kpi-skipped">
        <span class="kpi-label">⏭ Đã có</span>
        <span class="kpi-val" id="kpiSkipped">0</span>
      </div>
    </section>

    <section class="card recent-section" aria-label="Tem vừa in gần nhất">
      <div class="section-head">
        <h2 class="section-title">🖨️ Tem vừa in gần nhất (Bấm vào thẻ để Copy MAC &amp; tìm dòng)</h2>
        <span class="section-hint" id="printerHint">Máy in: AiYin_D11</span>
      </div>
      <div id="recentStrip" class="recent-strip">
        <div class="recent-empty">Chưa có tem nào được in trong phiên này.</div>
      </div>
    </section>

    <section class="card controls-bar" aria-label="Tìm kiếm và bộ lọc">
      <div class="search-row">
        <div class="search-wrap">
          <span aria-hidden="true">🔍</span>
          <input
            id="txtSearch"
            class="search-input"
            type="search"
            placeholder="Nhập số AnyDesk, 4-6 ký tự cuối MAC, IP hoặc #số tem..."
            autocomplete="off"
          >
          <button type="button" class="clear-btn" id="btnClearSearch" title="Xóa ô tìm kiếm" aria-label="Xóa ô tìm kiếm">✕</button>
        </div>
        <button type="button" class="btn btn-sm" id="btnClearLabeled">Bỏ đánh dấu đã dán</button>
      </div>
      <div class="tabs-and-filters">
        <div class="pill-group" role="tablist" aria-label="Chế độ xem">
          <button type="button" class="pill pill-view active" data-view="devices">📋 Danh sách mạch</button>
          <button type="button" class="pill pill-view" data-view="history">🧾 Lịch sử máy in</button>
        </div>
        <div class="pill-group" id="filterPills" role="group" aria-label="Lọc trạng thái">
          <button type="button" class="pill active" data-filter="all">Tất cả</button>
          <button type="button" class="pill" data-filter="printed">🖨️ Đã in</button>
          <button type="button" class="pill" data-filter="done">✅ Xong</button>
          <button type="button" class="pill" data-filter="running">⏳ Đang cài</button>
          <button type="button" class="pill" data-filter="skipped">⏭ Đã có</button>
          <button type="button" class="pill" data-filter="unlabeled">🏷️ Chưa dán</button>
        </div>
      </div>
    </section>

    <section class="card table-card" id="devicesView">
      <div tabindex="0" role="region" aria-labelledby="devices-table-caption" class="table-wrapper">
        <table id="devicesTable">
          <caption id="devices-table-caption">Danh sách địa chỉ MAC và AnyDesk theo thời gian thực qua mạng LAN</caption>
          <thead>
            <tr>
              <th>Tem / Trạng thái</th>
              <th>Địa chỉ MAC</th>
              <th>AnyDesk ID</th>
              <th>IP LAN</th>
              <th>Tiến trình cài đặt</th>
              <th>Thao tác nhanh</th>
            </tr>
          </thead>
          <tbody id="devicesBody"></tbody>
        </table>
      </div>
      <div id="devicesEmpty" class="empty-state hidden">Chưa có mạch phù hợp với bộ lọc hiện tại.</div>
    </section>

    <section class="card table-card hidden" id="historyView">
      <div tabindex="0" role="region" aria-labelledby="history-table-caption" class="table-wrapper">
        <table id="historyTable">
          <caption id="history-table-caption">Lịch sử các tem AnyDesk đã gửi xuống máy in</caption>
          <thead>
            <tr>
              <th>Thứ tự</th>
              <th>Giờ in</th>
              <th>Địa chỉ MAC</th>
              <th>AnyDesk ID</th>
              <th>IP LAN</th>
              <th>Kết quả</th>
            </tr>
          </thead>
          <tbody id="historyBody"></tbody>
        </table>
      </div>
      <div id="historyEmpty" class="empty-state hidden">Chưa có lịch sử in tem nào.</div>
    </section>
  </div>

  <div id="toast" class="toast" role="status" aria-live="polite"></div>

  <script nonce="__SGL_CSP_NONCE__">
  (function () {
    "use strict";

    var STORAGE_LABELED_KEY = "sgl_lan_monitor_labeled_v1";
    var state = {
      snapshot: null,
      search: "",
      filter: "all",
      view: "devices",
      paused: false,
      inFlight: false,
      highlightedKey: "",
      labeledMap: loadLabeledMap()
    };

    var elLiveBadge = document.getElementById("liveBadge");
    var elSubHeader = document.getElementById("subHeaderInfo");
    var elPrinterHint = document.getElementById("printerHint");
    var elKpiTotal = document.getElementById("kpiTotal");
    var elKpiPrinted = document.getElementById("kpiPrinted");
    var elKpiDone = document.getElementById("kpiDone");
    var elKpiInstalling = document.getElementById("kpiInstalling");
    var elKpiSkipped = document.getElementById("kpiSkipped");
    var elRecentStrip = document.getElementById("recentStrip");
    var elTxtSearch = document.getElementById("txtSearch");
    var elBtnClearSearch = document.getElementById("btnClearSearch");
    var elBtnTogglePoll = document.getElementById("btnTogglePoll");
    var elBtnRefreshNow = document.getElementById("btnRefreshNow");
    var elBtnClearLabeled = document.getElementById("btnClearLabeled");
    var elDevicesView = document.getElementById("devicesView");
    var elHistoryView = document.getElementById("historyView");
    var elDevicesBody = document.getElementById("devicesBody");
    var elHistoryBody = document.getElementById("historyBody");
    var elDevicesEmpty = document.getElementById("devicesEmpty");
    var elHistoryEmpty = document.getElementById("historyEmpty");
    var elFilterPills = document.getElementById("filterPills");
    var elToast = document.getElementById("toast");
    var toastTimer = null;

    function loadLabeledMap() {
      try {
        var raw = localStorage.getItem(STORAGE_LABELED_KEY);
        if (!raw) return {};
        var parsed = JSON.parse(raw);
        return parsed && typeof parsed === "object" ? parsed : {};
      } catch (e) {
        return {};
      }
    }

    function saveLabeledMap() {
      try {
        localStorage.setItem(STORAGE_LABELED_KEY, JSON.stringify(state.labeledMap));
      } catch (e) {}
    }

    function getDeviceKey(d) {
      var mac = String(d.mac || "").trim().toUpperCase();
      if (mac && mac.indexOf("KHÔNG") === -1 && mac.indexOf("ĐANG") === -1) {
        return "MAC:" + mac;
      }
      return "IP:" + String(d.ip || "");
    }

    function showToast(msg) {
      elToast.textContent = msg;
      elToast.classList.add("show");
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(function () {
        elToast.classList.remove("show");
      }, 1900);
    }

    function fallbackCopyText(text) {
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.top = "-9999px";
      ta.style.left = "-9999px";
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      var ok = false;
      try {
        ok = document.execCommand("copy");
      } catch (e) {
        ok = false;
      }
      document.body.removeChild(ta);
      return ok;
    }

    function copyText(text, label) {
      var val = String(text || "").trim();
      if (!val) {
        showToast("Chưa có dữ liệu để sao chép");
        return;
      }
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        navigator.clipboard.writeText(val).then(function () {
          showToast("Đã copy " + label + ": " + val);
        }).catch(function () {
          if (fallbackCopyText(val)) {
            showToast("Đã copy " + label + ": " + val);
          } else {
            showToast("Không copy tự động được — vui lòng giữ chạm để chép");
          }
        });
      } else if (fallbackCopyText(val)) {
        showToast("Đã copy " + label + ": " + val);
      } else {
        showToast("Trình duyệt không hỗ trợ copy tự động");
      }
    }

    function clearElement(node) {
      while (node.firstChild) {
        node.removeChild(node.firstChild);
      }
    }

    function makeMacNode(mac, tail) {
      var wrap = document.createElement("span");
      wrap.className = "mac-box";
      var full = String(mac || "");
      if (tail && full.length === 12) {
        var prefix = document.createElement("span");
        prefix.className = "mac-prefix";
        prefix.textContent = full.slice(0, 6);
        var tailSpan = document.createElement("span");
        tailSpan.className = "mac-tail";
        tailSpan.textContent = full.slice(6);
        wrap.appendChild(prefix);
        wrap.appendChild(tailSpan);
      } else {
        wrap.textContent = full || "Chưa rõ";
      }
      return wrap;
    }

    function makeBadgeNode(d) {
      var wrap = document.createElement("div");
      wrap.style.display = "flex";
      wrap.style.flexWrap = "wrap";
      wrap.style.gap = "4px";
      wrap.style.alignItems = "center";

      if (d.print_seq > 0) {
        var bPrint = document.createElement("span");
        bPrint.className = "badge badge-print";
        bPrint.textContent = "🖨️ #" + d.print_seq + (d.printed_time ? " • " + d.printed_time : "");
        wrap.appendChild(bPrint);
      }

      var bState = document.createElement("span");
      if (d.is_installing || d.state === "running") {
        bState.className = "badge badge-running";
        bState.textContent = "⏳ Đang cài";
      } else if (d.state === "done") {
        bState.className = "badge badge-done";
        bState.textContent = "✅ Xong" + (d.done_time ? " • " + d.done_time : "");
      } else if (d.state === "skipped") {
        bState.className = "badge badge-skipped";
        bState.textContent = "⏭ Đã có";
      } else if (d.state === "error") {
        bState.className = "badge badge-error";
        bState.textContent = "❌ Lỗi";
      } else {
        bState.className = "badge badge-ready";
        bState.textContent = "🎯 Chờ cài";
      }
      wrap.appendChild(bState);
      return wrap;
    }

    function matchesSearch(item, q) {
      if (!q) return true;
      var qClean = q.toLowerCase().trim();
      var qCompact = qClean.replace(/[:\\-\\s#]/g, "");
      var mac = String(item.mac || "").toLowerCase();
      var macCompact = mac.replace(/[:\\-\\s]/g, "");
      var ad = String(item.anydesk || "").toLowerCase();
      var adCompact = ad.replace(/\\s+/g, "");
      var ip = String(item.ip || "").toLowerCase();
      var seqStr = item.print_seq ? ("#" + item.print_seq) : (item.seq ? ("#" + item.seq) : "");
      if (ad.indexOf(qClean) !== -1 || (qCompact && adCompact.indexOf(qCompact) !== -1)) return true;
      if (mac.indexOf(qClean) !== -1 || (qCompact && macCompact.indexOf(qCompact) !== -1)) return true;
      if (ip.indexOf(qClean) !== -1) return true;
      if (seqStr && seqStr.indexOf(qClean) !== -1) return true;
      return false;
    }

    function matchesDeviceFilter(d) {
      if (state.filter === "printed") return d.print_seq > 0 || d.printed_at > 0;
      if (state.filter === "done") return d.state === "done";
      if (state.filter === "running") return d.is_installing || d.state === "running";
      if (state.filter === "skipped") return d.state === "skipped";
      if (state.filter === "unlabeled") return !state.labeledMap[getDeviceKey(d)];
      return true;
    }

    function renderRecentPrints(snap) {
      clearElement(elRecentStrip);
      var okItems = (snap.print_history || []).filter(function (ev) { return ev.ok && ev.seq > 0; }).slice(0, 6);
      if (okItems.length === 0) {
        var empty = document.createElement("div");
        empty.className = "recent-empty";
        empty.textContent = "Chưa có tem nào được in trong phiên này.";
        elRecentStrip.appendChild(empty);
        return;
      }
      okItems.forEach(function (ev) {
        var card = document.createElement("button");
        card.type = "button";
        card.className = "recent-card";

        var top = document.createElement("div");
        top.className = "recent-card-top";
        var seqSpan = document.createElement("span");
        seqSpan.textContent = "Tem #" + ev.seq + (ev.mode === "manual" ? " (In tay)" : "");
        var timeSpan = document.createElement("span");
        timeSpan.textContent = ev.time || "";
        top.appendChild(seqSpan);
        top.appendChild(timeSpan);

        var adDiv = document.createElement("div");
        adDiv.className = "recent-ad";
        adDiv.textContent = "AD: " + (ev.anydesk || "---");

        var macDiv = document.createElement("div");
        macDiv.className = "recent-mac";
        if (ev.mac && ev.mac.length === 12) {
          macDiv.textContent = "MAC: " + ev.mac.slice(0, 6) + " " + ev.mac.slice(6);
        } else {
          macDiv.textContent = "MAC: " + (ev.mac || "Chưa rõ");
        }

        card.appendChild(top);
        card.appendChild(adDiv);
        card.appendChild(macDiv);

        card.addEventListener("click", function () {
          state.highlightedKey = ev.mac ? ("MAC:" + ev.mac) : ("IP:" + ev.ip);
          if (state.view !== "devices") {
            setView("devices");
          } else {
            renderDevices(snap);
          }
          if (ev.mac) {
            copyText(ev.mac, "MAC");
          } else {
            copyText(ev.anydesk, "AnyDesk");
          }
        });
        elRecentStrip.appendChild(card);
      });
    }

    function renderDevices(snap) {
      clearElement(elDevicesBody);
      var list = (snap.devices || []).filter(function (d) {
        return matchesDeviceFilter(d) && matchesSearch(d, state.search);
      });

      if (list.length === 0) {
        elDevicesEmpty.classList.remove("hidden");
        return;
      }
      elDevicesEmpty.classList.add("hidden");

      list.forEach(function (d) {
        var key = getDeviceKey(d);
        var isLabeled = !!state.labeledMap[key];
        var tr = document.createElement("tr");
        var stClass = d.is_installing ? "running" : (d.state || "ready");
        tr.className = "state-" + stClass + (isLabeled ? " is-labeled" : "") + (state.highlightedKey === key ? " is-highlighted" : "");

        var tdBadge = document.createElement("td");
        tdBadge.setAttribute("data-label", "Tem / Trạng thái");
        tdBadge.appendChild(makeBadgeNode(d));
        tr.appendChild(tdBadge);

        var tdMac = document.createElement("td");
        tdMac.setAttribute("data-label", "Địa chỉ MAC");
        tdMac.appendChild(makeMacNode(d.mac, d.mac_tail));
        tr.appendChild(tdMac);

        var thAd = document.createElement("th");
        thAd.scope = "row";
        thAd.setAttribute("data-label", "AnyDesk ID");
        thAd.textContent = d.anydesk || "---";
        tr.appendChild(thAd);

        var tdIp = document.createElement("td");
        tdIp.className = "mono";
        tdIp.setAttribute("data-label", "IP LAN");
        tdIp.textContent = d.ip || "";
        tr.appendChild(tdIp);

        var tdStatus = document.createElement("td");
        tdStatus.className = "status-text";
        tdStatus.setAttribute("data-label", "Tiến trình cài đặt");
        tdStatus.textContent = d.status || "";
        tr.appendChild(tdStatus);

        var tdAct = document.createElement("td");
        tdAct.setAttribute("data-label", "Thao tác nhanh");
        var actWrap = document.createElement("div");
        actWrap.className = "cell-actions";

        var btnCopyMac = document.createElement("button");
        btnCopyMac.type = "button";
        btnCopyMac.className = "btn btn-sm btn-primary";
        btnCopyMac.textContent = "Copy MAC";
        btnCopyMac.addEventListener("click", function () {
          copyText(d.mac, "MAC");
        });
        actWrap.appendChild(btnCopyMac);

        var btnCopyAd = document.createElement("button");
        btnCopyAd.type = "button";
        btnCopyAd.className = "btn btn-sm";
        btnCopyAd.textContent = "Copy AD";
        btnCopyAd.addEventListener("click", function () {
          copyText(d.anydesk, "AnyDesk");
        });
        actWrap.appendChild(btnCopyAd);

        var lblCheck = document.createElement("label");
        lblCheck.className = "labeled-toggle";
        var cb = document.createElement("input");
        cb.type = "checkbox";
        cb.checked = isLabeled;
        cb.addEventListener("change", function () {
          if (cb.checked) {
            state.labeledMap[key] = true;
          } else {
            delete state.labeledMap[key];
          }
          saveLabeledMap();
          renderDevices(state.snapshot);
        });
        var lblTxt = document.createElement("span");
        lblTxt.textContent = "Đã dán";
        lblCheck.appendChild(cb);
        lblCheck.appendChild(lblTxt);
        actWrap.appendChild(lblCheck);

        tdAct.appendChild(actWrap);
        tr.appendChild(tdAct);

        elDevicesBody.appendChild(tr);
      });
    }

    function renderHistory(snap) {
      clearElement(elHistoryBody);
      var list = (snap.print_history || []).filter(function (ev) {
        return matchesSearch(ev, state.search);
      });

      if (list.length === 0) {
        elHistoryEmpty.classList.remove("hidden");
        return;
      }
      elHistoryEmpty.classList.add("hidden");

      list.forEach(function (ev) {
        var tr = document.createElement("tr");

        var tdSeq = document.createElement("td");
        tdSeq.setAttribute("data-label", "Thứ tự");
        var bSeq = document.createElement("span");
        bSeq.className = "badge " + (ev.ok ? "badge-print" : "badge-error");
        bSeq.textContent = ev.ok ? ("#" + ev.seq) : "Lỗi in";
        tdSeq.appendChild(bSeq);
        tr.appendChild(tdSeq);

        var tdTime = document.createElement("td");
        tdTime.className = "mono";
        tdTime.setAttribute("data-label", "Giờ in");
        tdTime.textContent = ev.time || "";
        tr.appendChild(tdTime);

        var tdMac = document.createElement("td");
        tdMac.setAttribute("data-label", "Địa chỉ MAC");
        tdMac.appendChild(makeMacNode(ev.mac, ev.mac_tail));
        tr.appendChild(tdMac);

        var thAd = document.createElement("th");
        thAd.scope = "row";
        thAd.setAttribute("data-label", "AnyDesk ID");
        thAd.textContent = ev.anydesk || "---";
        tr.appendChild(thAd);

        var tdIp = document.createElement("td");
        tdIp.className = "mono";
        tdIp.setAttribute("data-label", "IP LAN");
        tdIp.textContent = ev.ip || "";
        tr.appendChild(tdIp);

        var tdMsg = document.createElement("td");
        tdMsg.className = "status-text";
        tdMsg.setAttribute("data-label", "Kết quả");
        tdMsg.textContent = ev.message || "";
        tr.appendChild(tdMsg);

        elHistoryBody.appendChild(tr);
      });
    }

    function renderSnapshot(snap) {
      if (!snap) return;
      state.snapshot = snap;
      var st = snap.stats || {};
      elKpiTotal.textContent = String(st.total || 0);
      elKpiPrinted.textContent = String(st.printed || 0);
      elKpiDone.textContent = String(st.done || 0);
      elKpiInstalling.textContent = String(st.installing || 0);
      elKpiSkipped.textContent = String(st.skipped || 0);

      var modeText = snap.scan_mode === "AUTO_INSTALL" ? "Auto Dò & Cài" : (snap.scan_mode === "SCAN_ONLY" ? "Chỉ Auto Dò" : "Chờ lệnh");
      elSubHeader.textContent = "Dải LAN: " + (snap.subnet || "---") + " • Chế độ host: " + modeText + " • Tự cập nhật 2s";
      elPrinterHint.textContent = "Máy in: " + (snap.printer_name || "AiYin_D11");

      if (state.paused) {
        elLiveBadge.className = "live-badge paused";
        elLiveBadge.textContent = "⏸ Đã tạm dừng • " + (snap.server_time || "");
      } else {
        elLiveBadge.className = "live-badge";
        elLiveBadge.textContent = "● Trực tuyến • " + (snap.server_time || "");
      }

      renderRecentPrints(snap);
      if (state.view === "devices") {
        renderDevices(snap);
      } else {
        renderHistory(snap);
      }
    }

    function setView(viewName) {
      state.view = viewName === "history" ? "history" : "devices";
      if (state.view === "devices") {
        elDevicesView.classList.remove("hidden");
        elHistoryView.classList.add("hidden");
        elFilterPills.classList.remove("hidden");
      } else {
        elDevicesView.classList.add("hidden");
        elHistoryView.classList.remove("hidden");
        elFilterPills.classList.add("hidden");
      }
      var viewButtons = document.querySelectorAll(".pill-view");
      for (var i = 0; i < viewButtons.length; i++) {
        var btn = viewButtons[i];
        btn.classList.toggle("active", btn.getAttribute("data-view") === state.view);
      }
      if (state.snapshot) renderSnapshot(state.snapshot);
    }

    function fetchDevicesNow() {
      if (state.inFlight) return;
      state.inFlight = true;
      var monitorToken = new URLSearchParams(window.location.search).get("token") || "";
      var fetchOpts = monitorToken
        ? { cache: "no-store", headers: { "X-SGL-Monitor-Token": monitorToken } }
        : { cache: "no-store" };
      fetch("/api/devices", fetchOpts)
        .then(function (resp) {
          if (!resp.ok) throw new Error("HTTP " + resp.status);
          return resp.json();
        })
        .then(function (data) {
          renderSnapshot(data);
        })
        .catch(function () {
          elLiveBadge.className = "live-badge offline";
          elLiveBadge.textContent = "⚠ Mất kết nối máy host";
        })
        .finally(function () {
          state.inFlight = false;
        });
    }

    elTxtSearch.addEventListener("input", function () {
      state.search = elTxtSearch.value || "";
      if (state.snapshot) renderSnapshot(state.snapshot);
    });

    elBtnClearSearch.addEventListener("click", function () {
      elTxtSearch.value = "";
      state.search = "";
      elTxtSearch.focus();
      if (state.snapshot) renderSnapshot(state.snapshot);
    });

    elBtnTogglePoll.addEventListener("click", function () {
      state.paused = !state.paused;
      elBtnTogglePoll.textContent = state.paused ? "▶ Tiếp tục" : "⏸ Tạm dừng";
      if (state.snapshot) renderSnapshot(state.snapshot);
      if (!state.paused) fetchDevicesNow();
    });

    elBtnRefreshNow.addEventListener("click", function () {
      fetchDevicesNow();
    });

    elBtnClearLabeled.addEventListener("click", function () {
      state.labeledMap = {};
      saveLabeledMap();
      showToast("Đã bỏ đánh dấu tất cả ô Đã dán");
      if (state.snapshot) renderSnapshot(state.snapshot);
    });

    document.addEventListener("click", function (ev) {
      var target = ev.target;
      if (!target || !target.getAttribute) return;
      var viewVal = target.getAttribute("data-view");
      if (viewVal) {
        setView(viewVal);
        return;
      }
      var filterVal = target.getAttribute("data-filter");
      if (filterVal) {
        state.filter = filterVal;
        var filterBtns = elFilterPills.querySelectorAll(".pill");
        for (var i = 0; i < filterBtns.length; i++) {
          filterBtns[i].classList.toggle("active", filterBtns[i].getAttribute("data-filter") === filterVal);
        }
        if (state.snapshot) renderSnapshot(state.snapshot);
      }
    });

    fetchDevicesNow();
    setInterval(function () {
      if (!state.paused) fetchDevicesNow();
    }, 2000);
  })();
  </script>
</body>
</html>
"""


def render_monitor_html(nonce: str) -> str:
    """Render trang HTML LAN Live Monitor với CSP nonce theo từng request."""
    safe_nonce = re.sub(r"[^A-Za-z0-9_\-]", "", str(nonce or ""))
    return _MONITOR_HTML_TEMPLATE.replace("__SGL_CSP_NONCE__", safe_nonce)


class _LanMonitorHTTPServer(http.server.ThreadingHTTPServer):
    allow_reuse_address = os.name != "nt"
    daemon_threads = True


class _LanMonitorRequestHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        return

    def _write_security_headers(self):
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Permissions-Policy", "camera=(), geolocation=(), microphone=()")
        self.send_header("Cache-Control", "no-store")

    def _send_bytes(
        self,
        status_code: int,
        content_type: str,
        body: bytes,
        extra_headers: dict | None = None,
        head_only: bool = False,
    ):
        self.send_response(status_code)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self._write_security_headers()
        if extra_headers:
            for k, v in extra_headers.items():
                self.send_header(k, v)
        self.end_headers()
        if not head_only and body:
            self.wfile.write(body)

    def _handle_read(self, head_only: bool = False):
        path = urllib.parse.urlsplit(self.path).path
        server_ref = getattr(self.server, "monitor_ref", None)

        is_locked_fn = getattr(server_ref, "is_locked_fn", None) if server_ref else None
        if callable(is_locked_fn) and is_locked_fn():
            locked_body = json.dumps(
                {
                    "status": "error",
                    "code": "SYSTEM_DISABLED",
                    "message": "Hệ thống đang tạm ngưng hoạt động theo lệnh Quản trị viên.",
                },
                ensure_ascii=False,
            ).encode("utf-8")
            self._send_bytes(503, "application/json; charset=utf-8", locked_body, head_only=head_only)
            return

        required_token = str(getattr(server_ref, "auth_token", "") or "").strip() if server_ref else ""
        if required_token:
            provided = str(self.headers.get("X-SGL-Monitor-Token", "") or "").strip()
            if not provided:
                qs = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
                vals = qs.get("token") or []
                provided = str(vals[0] or "").strip() if vals else ""
            if not provided or not hmac.compare_digest(provided.encode("utf-8"), required_token.encode("utf-8")):
                unauth_body = json.dumps(
                    {"status": "error", "message": "Unauthorized: missing or invalid monitor token"},
                    ensure_ascii=False,
                ).encode("utf-8")
                self._send_bytes(401, "application/json; charset=utf-8", unauth_body, head_only=head_only)
                return

        if path in ("/", "/index.html"):
            nonce = secrets.token_urlsafe(16)
            html_bytes = render_monitor_html(nonce).encode("utf-8")
            csp = (
                f"default-src 'self'; "
                f"script-src 'nonce-{nonce}'; "
                f"style-src 'unsafe-inline'; "
                f"object-src 'none'; "
                f"base-uri 'none'; "
                f"frame-ancestors 'none'; "
                f"form-action 'none'; "
                f"require-trusted-types-for 'script'"
            )
            self._send_bytes(
                200,
                "text/html; charset=utf-8",
                html_bytes,
                extra_headers={"Content-Security-Policy": csp},
                head_only=head_only,
            )
            return

        if path == "/api/devices":
            try:
                snap = server_ref.snapshot_provider() if server_ref else {}
            except Exception as exc:
                err_body = json.dumps(
                    {"status": "error", "message": str(exc)}, ensure_ascii=False
                ).encode("utf-8")
                self._send_bytes(500, "application/json; charset=utf-8", err_body, head_only=head_only)
                return
            body = json.dumps(snap, ensure_ascii=False).encode("utf-8")
            self._send_bytes(200, "application/json; charset=utf-8", body, head_only=head_only)
            return

        if path == "/api/health":
            info = {
                "status": "ok",
                "port": getattr(server_ref, "port", 0),
                "urls": getattr(server_ref, "urls", []),
            }
            body = json.dumps(info, ensure_ascii=False).encode("utf-8")
            self._send_bytes(200, "application/json; charset=utf-8", body, head_only=head_only)
            return

        not_found = json.dumps({"status": "error", "message": "Not found"}).encode("utf-8")
        self._send_bytes(404, "application/json; charset=utf-8", not_found, head_only=head_only)

    def _handle_method_not_allowed(self):
        body = json.dumps({"status": "error", "message": "Read-only LAN monitor: GET/HEAD only"}).encode("utf-8")
        self._send_bytes(
            405,
            "application/json; charset=utf-8",
            body,
            extra_headers={"Allow": "GET, HEAD"},
        )

    def do_GET(self):
        self._handle_read(head_only=False)

    def do_HEAD(self):
        self._handle_read(head_only=True)

    def do_POST(self):
        self._handle_method_not_allowed()

    def do_PUT(self):
        self._handle_method_not_allowed()

    def do_DELETE(self):
        self._handle_method_not_allowed()

    def do_PATCH(self):
        self._handle_method_not_allowed()

    def do_OPTIONS(self):
        self._handle_method_not_allowed()


class LanMonitorServer:
    """HTTP server chỉ đọc chạy ngầm để các máy/điện thoại cùng mạng LAN xem MAC & AnyDesk."""

    def __init__(
        self,
        snapshot_provider,
        bind_host: str | None = None,
        port: int = DEFAULT_MONITOR_PORT,
        port_scan_range: int = MONITOR_PORT_SCAN_RANGE,
        is_locked_fn=None,
        auth_token: str | None = None,
    ):
        self.snapshot_provider = snapshot_provider
        self.bind_host = (
            bind_host
            if bind_host is not None
            else (os.environ.get("SGL_LAN_MONITOR_BIND", "0.0.0.0").strip() or "0.0.0.0")
        )
        self.auth_token = (
            str(auth_token).strip()
            if auth_token is not None
            else os.environ.get("SGL_LAN_MONITOR_TOKEN", "").strip()
        )
        self.requested_port = int(port)
        self.port_scan_range = max(1, int(port_scan_range))
        self.is_locked_fn = is_locked_fn
        self.port = 0
        self.urls: list[str] = []
        self.primary_url = ""
        self._httpd: _LanMonitorHTTPServer | None = None
        self._thread: threading.Thread | None = None
        self._lock = threading.Lock()

    def start(self) -> tuple[bool, str]:
        with self._lock:
            if self._httpd is not None:
                return True, self.primary_url

            candidates = (
                [0]
                if self.requested_port == 0
                else [self.requested_port + offset for offset in range(self.port_scan_range)]
            )
            last_err: Exception | None = None
            httpd: _LanMonitorHTTPServer | None = None

            for candidate_port in candidates:
                try:
                    httpd = _LanMonitorHTTPServer(
                        (self.bind_host, candidate_port), _LanMonitorRequestHandler
                    )
                    break
                except OSError as exc:
                    last_err = exc
                    httpd = None

            if httpd is None:
                return False, str(last_err or "Không mở được cổng LAN Monitor")

            httpd.monitor_ref = self
            self._httpd = httpd
            self.port = int(httpd.server_address[1])
            ips = detect_lan_ipv4_addresses()
            self.urls = [f"http://{ip}:{self.port}" for ip in ips]
            self.primary_url = self.urls[0] if self.urls else f"http://127.0.0.1:{self.port}"

            self._thread = threading.Thread(
                target=httpd.serve_forever,
                kwargs={"poll_interval": 0.25},
                name="SGL-LanMonitor",
                daemon=True,
            )
            self._thread.start()
            return True, self.primary_url

    def stop(self) -> None:
        with self._lock:
            httpd = self._httpd
            thread = self._thread
            self._httpd = None
            self._thread = None

        if httpd is not None:
            try:
                httpd.shutdown()
            except Exception:
                pass
            try:
                httpd.server_close()
            except Exception:
                pass

        if thread is not None and thread.is_alive():
            try:
                thread.join(timeout=1.5)
            except Exception:
                pass
