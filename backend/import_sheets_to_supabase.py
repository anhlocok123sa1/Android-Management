import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from typing import Dict, List

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ENV_FILE = os.path.join(ROOT_DIR, ".env")
TOKEN_FILE = os.path.join(ROOT_DIR, ".sgl_local_token")
SNAPSHOT_FILE = os.path.join(ROOT_DIR, "bin", "pocketbase", "pb_data", "backups", "google_sheets_snapshot.json")

DEFAULT_GAS_WEBHOOK = (
    "https://script.google.com/macros/s/"
    "AKfycbxqawYpW8SebK0EK21Cl7C2uw6vN3-Jr7vQIHSAbNxtwXA5H7c_lYRNhXuB7104P0NN/exec"
)


def load_env() -> Dict[str, str]:
    env = dict(os.environ)
    if os.path.isfile(ENV_FILE):
        with open(ENV_FILE, "r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                k, v = line.split("=", 1)
                env[k.strip()] = v.strip().strip('"').strip("'")
    return env


def clean_mac(raw_mac: str) -> str:
    if not raw_mac:
        return ""
    s = str(raw_mac).strip().upper()
    if s.startswith("CHUA_MAC_") or s.startswith("BOX_"):
        return re.sub(r"\s+", "", s)
    return re.sub(r"[:\-\s]", "", s)


def clean_anydesk(raw_ad: str) -> str:
    if not raw_ad:
        return ""
    return re.sub(r"[\s\-\u200B-\u200D\uFEFF]+", "", str(raw_ad)).strip()


def load_gas_credentials() -> Dict[str, str]:
    creds = {"webhook_url": DEFAULT_GAS_WEBHOOK, "auth_token": "", "legacy_token": ""}
    if os.path.isfile(TOKEN_FILE):
        with open(TOKEN_FILE, "r", encoding="utf-8") as f:
            data = json.load(f)
            if isinstance(data, dict):
                saved_url = str(data.get("webhook_url") or "").strip()
                creds["webhook_url"] = saved_url if "script.google.com" in saved_url else DEFAULT_GAS_WEBHOOK
                creds["auth_token"] = str(data.get("auth_token") or "").strip()
                creds["legacy_token"] = str(data.get("legacy_token") or "").strip()
    return creds


def fetch_sheet_data(use_snapshot: bool = False) -> Dict[str, List[Dict]]:
    if use_snapshot and os.path.isfile(SNAPSHOT_FILE):
        print(f"[*] Dang doc du lieu tu ban sao snapshot gan nhat: {SNAPSHOT_FILE}")
        with open(SNAPSHOT_FILE, "r", encoding="utf-8") as f:
            return json.load(f)

    creds = load_gas_credentials()
    out = {"devices": [], "templates": [], "tasks": [], "qa_logs": []}
    for act, resp_key, out_key in [
        ("get_devices", "devices", "devices"),
        ("get_templates", "templates", "templates"),
        ("get_tasks", "tasks", "tasks"),
        ("get_qa_logs", "logs", "qa_logs"),
    ]:
        qs = urllib.parse.urlencode({
            "action": act,
            "auth_token": creds["auth_token"],
            "legacy_token": creds["legacy_token"],
        })
        req = urllib.request.Request(f"{creds['webhook_url']}?{qs}", headers={"User-Agent": "SGL-Supabase-Migrator"})
        with urllib.request.urlopen(req, timeout=45) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            if isinstance(data, dict) and isinstance(data.get(resp_key), list):
                out[out_key] = data[resp_key]
    return out


def supabase_upsert_batch(sb_url: str, secret_key: str, table: str, pk: str, rows: List[Dict], chunk_size: int = 200) -> int:
    # Dedupe theo pk de tranh loi "ON CONFLICT DO UPDATE command cannot affect row a second time" trong cung 1 batch
    deduped_map: Dict[str, Dict] = {}
    for r in rows:
        k = str(r.get(pk, "")).strip()
        if k:
            deduped_map[k] = r
    unique_rows = list(deduped_map.values())

    total = 0
    url = f"{sb_url.rstrip('/')}/rest/v1/{table}?on_conflict={urllib.parse.quote(pk)}"
    headers = {
        "apikey": secret_key,
        "Authorization": f"Bearer {secret_key}",
        "Content-Type": "application/json",
        "Prefer": "resolution=merge-duplicates,return=minimal",
    }

    for i in range(0, len(unique_rows), chunk_size):
        chunk = unique_rows[i : i + chunk_size]
        req = urllib.request.Request(url, data=json.dumps(chunk, ensure_ascii=False).encode("utf-8"), headers=headers, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                if 200 <= resp.status < 300:
                    total += len(chunk)
        except urllib.error.HTTPError as e:
            err_body = e.read().decode("utf-8", errors="ignore")
            raise RuntimeError(f"Loi upsert bang '{table}' (HTTP {e.code}): {err_body}") from e
    return total


def supabase_count(sb_url: str, secret_key: str, table: str) -> int:
    url = f"{sb_url.rstrip('/')}/rest/v1/{table}?select=*"
    headers = {
        "apikey": secret_key,
        "Authorization": f"Bearer {secret_key}",
        "Prefer": "count=exact",
        "Range": "0-0",
    }
    req = urllib.request.Request(url, headers=headers, method="GET")
    with urllib.request.urlopen(req, timeout=15) as resp:
        cr = resp.headers.get("Content-Range", "")
        if "/" in cr:
            try:
                return int(cr.split("/")[-1])
            except Exception:
                pass
    return -1


def run_migration(use_snapshot: bool = False):
    env = load_env()
    sb_url = env.get("SUPABASE_URL", "").strip()
    secret_key = env.get("SUPABASE_SECRET_KEY", "").strip()
    if not sb_url or not secret_key:
        raise RuntimeError("Thieu SUPABASE_URL hoac SUPABASE_SECRET_KEY trong file .env!")

    raw = fetch_sheet_data(use_snapshot=use_snapshot)

    devices = []
    for d in raw.get("devices", []):
        ad = clean_anydesk(d.get("anydesk_id", ""))
        mac = clean_mac(d.get("mac", ""))
        if not mac and ad:
            mac = f"CHUA_MAC_{ad}"
        if not mac:
            continue
        devices.append({
            "mac": mac,
            "anydesk_id": ad,
            "project": str(d.get("project", "")).strip() or "Kho thiết bị",
            "software": str(d.get("software", "")).strip() or "Radio 3.6",
            "mac_ics": str(d.get("mac_ics", "")).strip(),
            "iot_id": str(d.get("iot_id", "")).strip(),
            "imei_sim": str(d.get("imei_sim", "")).strip(),
            "status": str(d.get("status", "offline")).strip().lower() or "offline",
            "last_seen": str(d.get("last_seen", "")).strip(),
            "app_version": str(d.get("app_version", "")).strip(),
            "storage_mb": str(d.get("storage_mb", "")).strip(),
            "task_id": str(d.get("task_id", "")).strip(),
            "notes": str(d.get("notes", "")).strip(),
            "qa_date": str(d.get("qa_date", "")).strip(),
        })

    templates = []
    for t in raw.get("templates", []):
        name = str(t.get("template_name", "")).strip()
        if not name:
            continue
        steps = t.get("steps_json", "[]")
        if isinstance(steps, (list, dict)):
            steps = json.dumps(steps, ensure_ascii=False)
        templates.append({
            "template_name": name,
            "steps_json": str(steps or "[]"),
            "description": str(t.get("description", "")).strip(),
            "created_by": str(t.get("created_by", "admin")).strip() or "admin",
            "created_at": str(t.get("created_at", "")).strip(),
        })

    tasks = []
    for t in raw.get("tasks", []):
        tid = str(t.get("task_id", "")).strip()
        tname = str(t.get("template_name", "")).strip()
        tmac = clean_mac(t.get("target_mac", ""))
        if not tid or not tname or not tmac:
            continue
        tasks.append({
            "task_id": tid,
            "template_name": tname,
            "target_mac": tmac,
            "status": str(t.get("status", "pending")).strip().lower() or "pending",
            "created_at": str(t.get("created_at", "")).strip(),
            "claimed_at": str(t.get("claimed_at", "")).strip(),
            "completed_at": str(t.get("completed_at", "")).strip(),
            "result": str(t.get("result", "")).strip(),
        })

    qa_logs = []
    for idx, q in enumerate(raw.get("qa_logs", [])):
        qdate = str(q.get("qa_date", "")).strip()
        qmonth = str(q.get("qa_month", "")).strip() or (qdate[:7] if len(qdate) >= 7 else "")
        ad = clean_anydesk(q.get("anydesk_id", ""))
        mac = clean_mac(q.get("mac", ""))
        lid = str(q.get("log_id", "")).strip() or f"QA_MIG_{qdate}_{ad or mac}_{idx}"
        try:
            rnd = int(q.get("qa_round", 1) or 1)
        except Exception:
            rnd = 1
        qa_logs.append({
            "log_id": lid,
            "qa_date": qdate,
            "qa_month": qmonth,
            "timestamp": str(q.get("timestamp", "")).strip(),
            "anydesk_id": ad,
            "mac": mac,
            "iot_id": str(q.get("iot_id", "")).strip(),
            "project": str(q.get("project", "")).strip(),
            "result": str(q.get("result", "PASS")).strip().upper() or "PASS",
            "qa_round": rnd,
            "source": str(q.get("source", "")).strip(),
            "notes": str(q.get("notes", "")).strip(),
        })

    print(f"[*] Dang day du lieu len Supabase ({sb_url}) ...")
    n_dev = supabase_upsert_batch(sb_url, secret_key, "devices", "mac", devices)
    n_tpl = supabase_upsert_batch(sb_url, secret_key, "templates", "template_name", templates)
    n_tsk = supabase_upsert_batch(sb_url, secret_key, "tasks", "task_id", tasks)
    n_qa = supabase_upsert_batch(sb_url, secret_key, "qa_logs", "log_id", qa_logs)

    print("\n=== KET QUA CHUYEN DU LIEU LEN SUPABASE ===")
    for table, sent in [("devices", n_dev), ("templates", n_tpl), ("tasks", n_tsk), ("qa_logs", n_qa)]:
        cnt = supabase_count(sb_url, secret_key, table)
        print(f"  - {table:10s}: Da day={sent:4d} | Tong tren Supabase={cnt:4d}")


if __name__ == "__main__":
    run_migration(use_snapshot="--snapshot" in sys.argv)
