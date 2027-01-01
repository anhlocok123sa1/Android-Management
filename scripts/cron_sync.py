#!/usr/bin/env python3
"""
SGL Smart Broadcast Cloud — GitHub Actions Cron Worker
- Giữ kết nối Supabase Free luôn thức (Keep-Alive)
- Đồng bộ tab QA_Logs từ Supabase sang Google Sheet (không trùng dòng)
- Đồng bộ tab DASHBOARD Tổng Quan từ Supabase sang Google Sheet (chế độ full-sync hằng đêm)

Không dùng thư viện ngoài (chỉ dùng Python standard library) để chạy siêu nhanh (~3–5s) trên GitHub Actions.
KHÔNG bao giờ in token hay dữ liệu nhạy cảm ra stdout (an toàn cho repo Public).
"""

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.request

DEFAULT_SUPABASE_RPC_URL = "https://ecxzwxjalcifpiuskdty.supabase.co/rest/v1/rpc/sgl_webhook"
DEFAULT_SUPABASE_APIKEY = "sb_publishable_-GlsGNPcgUkdJQ9Bhmfn8g_a9f1Cd46"
DEFAULT_GAS_WEBHOOK_URL = (
    "https://script.google.com/macros/s/"
    "AKfycbxqawYpW8SebK0EK21Cl7C2uw6vN3-Jr7vQIHSAbNxtwXA5H7c_lYRNhXuB7104P0NN/exec"
)


class GasRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Chuyển 302 POST -> GET đúng chuẩn Google Apps Script Web App."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return urllib.request.Request(
            newurl,
            headers={
                "User-Agent": "SGL-GitHub-Actions-Cron/1.0",
                "Accept": "application/json",
            },
            method="GET",
        )


def post_supabase_rpc(rpc_url: str, apikey: str, payload: dict, timeout: int = 25) -> dict:
    body = json.dumps({"payload": payload}).encode("utf-8")
    req = urllib.request.Request(
        rpc_url,
        data=body,
        headers={
            "Content-Type": "application/json",
            "apikey": apikey,
            "User-Agent": "SGL-GitHub-Actions-Cron/1.0",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8", errors="replace")
        return json.loads(raw)


def post_gas_webhook(gas_url: str, payload: dict, timeout: int = 90) -> dict:
    opener = urllib.request.build_opener(GasRedirectHandler())
    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        gas_url,
        data=body,
        headers={
            "Content-Type": "application/json; charset=UTF-8",
            "User-Agent": "SGL-GitHub-Actions-Cron/1.0",
            "Accept": "application/json",
        },
        method="POST",
    )
    with opener.open(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8", errors="replace")
        return json.loads(raw)


def call_with_retry(fn, label: str, max_attempts: int = 3):
    last_err = None
    for attempt in range(1, max_attempts + 1):
        try:
            res = fn()
            if isinstance(res, dict) and res.get("status") == "ok":
                return res
            retryable = isinstance(res, dict) and (
                res.get("retryable") is True or res.get("code") == "LOCK_BUSY"
            )
            msg = res.get("message", "Unknown response") if isinstance(res, dict) else "Invalid response"
            if retryable and attempt < max_attempts:
                wait_s = attempt * 10
                print(f"[RETRY {attempt}/{max_attempts}] {label} tam ban ({msg}) — thu lai sau {wait_s}s...")
                time.sleep(wait_s)
                continue
            raise RuntimeError(f"{label} failed: {msg}")
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
            last_err = exc
            if attempt < max_attempts:
                wait_s = attempt * 10
                print(f"[RETRY {attempt}/{max_attempts}] {label} loi mang ({type(exc).__name__}) — thu lai sau {wait_s}s...")
                time.sleep(wait_s)
                continue
            raise RuntimeError(f"{label} failed after {max_attempts} attempts: {type(exc).__name__}") from exc
    raise RuntimeError(f"{label} failed: {last_err}")


def load_tokens(use_local_token: bool) -> tuple[str, str]:
    auth_token = os.environ.get("SGL_AUTH_TOKEN", "").strip()
    legacy_token = os.environ.get("SGL_LEGACY_TOKEN", "").strip()

    if not auth_token and not legacy_token and use_local_token:
        repo_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
        local_file = os.path.join(repo_root, ".sgl_local_token")
        if os.path.isfile(local_file):
            if repo_root not in sys.path:
                sys.path.insert(0, repo_root)
            from sgl_manager.token_store import load_token_dict

            data = load_token_dict(local_file, migrate_plaintext=True)
            auth_token = str(data.get("auth_token", "")).strip()
            legacy_token = str(data.get("legacy_token", "")).strip()

    return auth_token, legacy_token


def main() -> int:
    parser = argparse.ArgumentParser(description="SGL Smart Broadcast Cloud scheduled sync worker")
    parser.add_argument(
        "--mode",
        choices=["qa-sync", "full-sync"],
        default="qa-sync",
        help="qa-sync: Supabase Keep-Alive + dong bo QA_Logs | full-sync: them dong bo DASHBOARD Tong Quan",
    )
    parser.add_argument(
        "--use-local-token",
        action="store_true",
        help="Doc token tu .sgl_local_token khi chay thu nghiem tren may cuc bo (KHONG dung tren CI)",
    )
    args = parser.parse_args()

    auth_token, legacy_token = load_tokens(args.use_local_token)
    if not auth_token and not legacy_token:
        print(
            "[ERROR] Thieu GitHub Secret SGL_AUTH_TOKEN.\n"
            "Vao Web Quan ly -> Tab Tai khoan & Quyen -> Service Token & Bao mat\n"
            "de tao Service Token (scope: cron_sync, dang sgl_svc_...), sau do cap nhat vao\n"
            "GitHub Repo -> Settings -> Secrets and variables -> Actions -> SGL_AUTH_TOKEN.",
            file=sys.stderr,
        )
        return 1

    supabase_url = os.environ.get("SGL_SUPABASE_RPC_URL", "").strip() or DEFAULT_SUPABASE_RPC_URL
    supabase_key = os.environ.get("SGL_SUPABASE_PUBLISHABLE_KEY", "").strip() or DEFAULT_SUPABASE_APIKEY
    gas_url = os.environ.get("SGL_GAS_WEBHOOK_URL", "").strip() or DEFAULT_GAS_WEBHOOK_URL

    if auth_token.startswith("sgl_svc_"):
        auth_fields = {"auth_token": auth_token}
    else:
        auth_fields = {
            "auth_token": auth_token,
            "legacy_token": legacy_token,
        }

    t0 = time.time()
    print(f"=== SGL CRON SYNC START (mode={args.mode}) ===")

    # 1. Supabase Keep-Alive & Auth Check
    try:
        sb_res = post_supabase_rpc(supabase_url, supabase_key, {"action": "verify_auth", **auth_fields})
    except Exception:
        sb_res = None
    if isinstance(sb_res, dict) and sb_res.get("code") == "SYSTEM_DISABLED":
        print(f"[PAUSED] He thong dang tam ngung (Kill Switch dang BAT): {sb_res.get('message', '')}")
        return 0

    if not isinstance(sb_res, dict) or sb_res.get("status") != "ok":
        sb_res = call_with_retry(
            lambda: post_supabase_rpc(supabase_url, supabase_key, {"action": "verify_auth", **auth_fields}),
            "Supabase verify_auth (Keep-Alive)",
        )
    print(f"[OK] Supabase Keep-Alive: version={sb_res.get('version', 'unknown')}")

    # 2. Sync QA_Logs from Supabase -> Google Sheet
    qa_res = call_with_retry(
        lambda: post_gas_webhook(gas_url, {"action": "sync_qa_logs_from_supabase", **auth_fields}),
        "GAS sync_qa_logs_from_supabase",
    )
    print(
        f"[OK] Google Sheet QA_Logs: total={qa_res.get('total_logs', 0)} | "
        f"added={qa_res.get('added', 0)} | updated={qa_res.get('updated', 0)} | "
        f"removed={qa_res.get('removed', 0)} | changed={qa_res.get('changed', False)}"
    )

    if args.mode == "qa-sync":
        try:
            clean_res = post_supabase_rpc(
                supabase_url,
                supabase_key,
                {
                    "action": "cleanup_old_heartbeats",
                    "retention_days": 14,
                    "batch_limit": 5000,
                    **auth_fields,
                },
            )
            if isinstance(clean_res, dict) and clean_res.get("status") == "ok":
                print(
                    f"[OK] Supabase Heartbeat Cleanup: deleted={clean_res.get('deleted', 0)} "
                    f"(retention_days={clean_res.get('retention_days', 14)})"
                )
            else:
                msg = clean_res.get("message", "Unknown") if isinstance(clean_res, dict) else "Invalid response"
                print(f"[WARN] Supabase Heartbeat Cleanup skipped: {msg}")
        except Exception as exc:
            print(f"[WARN] Supabase Heartbeat Cleanup error ({type(exc).__name__}): {exc}")

    # 3. Full Sync mode: also refresh DASHBOARD sheet from Supabase & prune old heartbeats
    if args.mode == "full-sync":
        dash_res = call_with_retry(
            lambda: post_gas_webhook(
                gas_url,
                {"action": "sync_dashboard", "source": "supabase", **auth_fields},
                timeout=120,
            ),
            "GAS sync_dashboard (from Supabase)",
        )
        summary = dash_res.get("summary") or {}
        print(
            f"[OK] Google Sheet DASHBOARD: total_devices={summary.get('total_devices', 'n/a')} | "
            f"qa_month_total={summary.get('qa_month_total', 'n/a')}"
        )

        try:
            for _ in range(3):
                clean_res = post_supabase_rpc(
                    supabase_url,
                    supabase_key,
                    {
                        "action": "cleanup_old_heartbeats",
                        "retention_days": 14,
                        "batch_limit": 20000,
                        **auth_fields,
                    },
                )
                if isinstance(clean_res, dict) and clean_res.get("status") == "ok":
                    print(
                        f"[OK] Supabase Heartbeat Cleanup: deleted={clean_res.get('deleted', 0)} "
                        f"(retention_days={clean_res.get('retention_days', 14)})"
                    )
                else:
                    msg = clean_res.get("message", "Unknown") if isinstance(clean_res, dict) else "Invalid response"
                    print(f"[WARN] Supabase Heartbeat Cleanup skipped: {msg}")
                    break
                if int(clean_res.get("deleted", 0)) < 20000:
                    break
        except Exception as exc:
            print(f"[WARN] Supabase Heartbeat Cleanup error ({type(exc).__name__}): {exc}")

    elapsed = time.time() - t0
    print(f"=== SGL CRON SYNC DONE ({elapsed:.1f}s) ===")
    return 0


if __name__ == "__main__":
    sys.exit(main())
