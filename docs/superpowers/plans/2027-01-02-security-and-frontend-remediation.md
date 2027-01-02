# 4-Wave Security & Frontend Design Remediation Plan

> **For agentic workers:** Executed sequentially via `subagent-driven-development` on branch `fix/security-frontend-remediation` (from `main @ ed8eaea`).

## Global Constraints
1. **MAC format:** Always 12 uppercase HEX characters without colons (`^[0-9A-F]{12}$`).
2. **RBAC:** Exactly 3 roles (`super_admin`, `technician`, `viewer` — never `operator`). Enforce permissions on BOTH UI and Server (`sgl_webhook` + `Code.gs`). Distinguish `UNAUTHORIZED` vs `FORBIDDEN`.
3. **Supabase SQL & Migrations:**
   - NEVER modify frozen baseline `supabase/migrations/20270101044147_perf_heartbeat_fastpath_and_composite_delta_cursor.sql`.
   - Create new timestamped idempotent migration files in `supabase/migrations/<YYYYMMDDHHMMSS>_<name>.sql` (`CREATE TABLE IF NOT EXISTS`, `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`, `CREATE OR REPLACE FUNCTION`, `ENABLE ROW LEVEL SECURITY`, `REVOKE ALL ON FUNCTION ... FROM PUBLIC, anon, authenticated;`, `extensions.crypt`, `extensions.gen_salt('bf', 10)`, `extensions.gen_random_bytes(32)`).
   - Mirror EVERY schema/RPC change into `backend/supabase_schema.sql` so it stays a complete idempotent snapshot.
4. **Backward compatibility:** Existing field Android Boxes sending `heartbeat`, `claim_task`, `complete_task`, `register_device` must keep working. Preserve all DOM IDs asserted by `tests/test_browser_print_host.mjs`, `tests/test_security_group2.mjs`, and script load order asserted by `tests/test_modular_web_and_release_ci.mjs`.
5. **Ponytail discipline:** Smallest complete change, no speculative abstractions, update every caller and affected test, never read/print/commit `.env`/`.sgl_local_secret`/`.sgl_local_token`.

## Waves & Tasks
- **Wave 1 (P0):**
  - Task 1.1: Close `sgl_printer_config` privilege escalation (`trycloudflare.com` URL allowlist + 90s `print_tickets` `sgl_prtk_...`, stop sending `sgl_sess_...` to remote print tunnels).
  - Task 1.2: Fix unauthenticated Google Sheet Formula Injection & harden `box_external_sync` in `backend/Code.gs`.
  - Task 1.3: Rate-limit `sgl_is_admin`, auto-disable Legacy Auth when prerequisites (`admin` bcrypt + active `api_tokens`) hold, add UI warning in `web/rbac_users.js`.
  - Task 1.4: Block unauthenticated `anydesk_id` overwrite in `sgl_upsert_device`, harden `batch_heartbeat` input validation & auth, remove `app-debug.apk` fallback in `sgl_manager/adb_engine.py`.
- **Wave 2 (P1 Security):**
  - Task 2.1: Harden `create_task` RBAC (unknown MAC when `allowed_projects` set), add `'iot_barcode'` formally to `print_jobs` + scope `get_print_host_status`/`get_print_job_status`, raise password min lengths & block non-`super_admin` escalation, cap `get_qa_logs(all)`.
  - Task 2.2: Harden `sgl-ai-assistant` Edge Function (per-user rate limiter, HMAC-bound `previous_interaction_id`, sanitize upstream error text).
  - Task 2.3: Harden Web CSP & remove `sgl_ad_pass` from `localStorage`, Electron `will-navigate` origin check / DevTools / `safeStorage` plaintext refusal, Local Bridge (:8080) origin tightening / non-localhost static block / token verify on overwrite, `token_store.py` `0o600` creation, `lan_monitor.py` optional bind/token.
  - Task 2.4: Harden Android `executeInstallApk` (require checksum/signer), structured `grant_anydesk_perms`, `DeviceInfo` HTTP clock sanity/cross-check, CI (`npm ci` + `SHA256SUMS.txt`, env-vars in `sgl-cron-sync.yml`, `postgres:16` integration job in `ci.yml`).
- **Wave 3 (P1 Frontend Design & A11y):**
  - Task 3.1: Define missing CSS vars (`--border-strong`, `--bg-hover`, `--bg-panel`), fix `.modal-close` -> `.modal-close-btn`, kill-switch `h1` -> `h2`, remove dead visually-hidden `<p>`, fix error toasts missing `isError=true`, fix CTA SVG loss on 7 buttons, fix `lan_monitor.py` mobile `#historyTable` labels via `data-label`.
  - Task 3.2: Fix WCAG AA contrast (`--accent-green-light`, AI user bubble / `.btn-cyan:hover`, rose hexes -> `--accent-red*`, `.badge-iot-alarm` -> red, inline `color: var(--accent-*)` -> `-text` tokens).
  - Task 3.3: Fix `≤ 960px` `.sidebar-quick-links` visibility & sticky header collision, add `:focus-visible`, modal `Escape` / focus trap / focus return, semantic `<button class="copy-chip">`, touch targets ≥ 30px, expand `prefers-reduced-motion`.
- **Wave 4 (P2 Frontend Polish):**
  - Task 4.1: Replace fake `SYNC 99.8%` telemetry card on login hero with live `get_system_status` info, enable `tabular-nums`, format MAC OUI + 6-char tail, quiet row actions, deduplicate redundant QA/Sheet buttons safely.
  - Task 4.2: Consolidate duplicated CSS tokens, reorder cascade to remove 19 `!important` hacks, fix `.device-note-chip` duplicate `display`, cap `.panel-desc` to `72ch`, move `#usersPanelTokens` inline styles to CSS classes, unify Vietnamese copywriting (`Google Sheet` -> `Cloud`, `Đá phiên` -> `Thu hồi phiên`, `idle` -> `Chờ lệnh`, actionable empty states), update `AGENTS.md`.
