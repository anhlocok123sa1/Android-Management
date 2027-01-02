-- ============================================================================
-- SGL SMART BROADCAST CLOUD — SUPABASE (POSTGRESQL) SCHEMA & API RPC
-- Dán toàn bộ nội dung này vào Supabase SQL Editor và bấm RUN (1 lần duy nhất).
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

-- 1. CÁC BẢNG DỮ LIỆU CHÍNH
CREATE TABLE IF NOT EXISTS public.devices (
  mac          TEXT PRIMARY KEY,
  anydesk_id   TEXT NOT NULL DEFAULT '',
  project      TEXT NOT NULL DEFAULT 'Kho thiết bị',
  software     TEXT NOT NULL DEFAULT 'Radio 3.6',
  mac_ics      TEXT NOT NULL DEFAULT '',
  iot_id       TEXT NOT NULL DEFAULT '',
  imei_sim     TEXT NOT NULL DEFAULT '',
  status       TEXT NOT NULL DEFAULT 'offline',
  last_seen    TEXT NOT NULL DEFAULT '',
  app_version  TEXT NOT NULL DEFAULT '',
  storage_mb   TEXT NOT NULL DEFAULT '',
  task_id      TEXT NOT NULL DEFAULT '',
  notes        TEXT NOT NULL DEFAULT '',
  qa_date      TEXT NOT NULL DEFAULT '',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.devices ADD COLUMN IF NOT EXISTS meta_updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
CREATE INDEX IF NOT EXISTS idx_devices_updated_at_mac ON public.devices (updated_at ASC, mac ASC);

CREATE INDEX IF NOT EXISTS idx_devices_anydesk ON public.devices (anydesk_id);
CREATE INDEX IF NOT EXISTS idx_devices_project ON public.devices (project);
CREATE INDEX IF NOT EXISTS idx_devices_iot_id  ON public.devices (iot_id);
CREATE INDEX IF NOT EXISTS idx_devices_qa_date ON public.devices (qa_date);
CREATE INDEX IF NOT EXISTS idx_devices_updated_at ON public.devices (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_devices_created_at ON public.devices (created_at ASC);

CREATE TABLE IF NOT EXISTS public.qa_logs (
  log_id      TEXT PRIMARY KEY,
  qa_date     TEXT NOT NULL DEFAULT '',
  qa_month    TEXT NOT NULL DEFAULT '',
  "timestamp" TEXT NOT NULL DEFAULT '',
  anydesk_id  TEXT NOT NULL DEFAULT '',
  mac         TEXT NOT NULL DEFAULT '',
  iot_id      TEXT NOT NULL DEFAULT '',
  project     TEXT NOT NULL DEFAULT '',
  result      TEXT NOT NULL DEFAULT 'PASS',
  qa_round    INTEGER NOT NULL DEFAULT 1,
  source      TEXT NOT NULL DEFAULT '',
  notes       TEXT NOT NULL DEFAULT '',
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_qa_logs_month   ON public.qa_logs (qa_month);
CREATE INDEX IF NOT EXISTS idx_qa_logs_anydesk ON public.qa_logs (anydesk_id);
CREATE INDEX IF NOT EXISTS idx_qa_logs_mac     ON public.qa_logs (mac);
CREATE INDEX IF NOT EXISTS idx_qa_logs_project ON public.qa_logs (project);
CREATE INDEX IF NOT EXISTS idx_qa_logs_month_date_ts ON public.qa_logs (qa_month, qa_date DESC, "timestamp" DESC);

CREATE TABLE IF NOT EXISTS public.tasks (
  task_id       TEXT PRIMARY KEY,
  template_name TEXT NOT NULL,
  target_mac    TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'pending',
  created_at    TEXT NOT NULL DEFAULT '',
  claimed_at    TEXT NOT NULL DEFAULT '',
  completed_at  TEXT NOT NULL DEFAULT '',
  result        TEXT NOT NULL DEFAULT ''
);

DROP INDEX IF EXISTS public.idx_tasks_target_mac_status;
CREATE INDEX IF NOT EXISTS idx_tasks_pending_mac_created ON public.tasks (target_mac, created_at ASC) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_tasks_created_at        ON public.tasks (created_at DESC);

CREATE TABLE IF NOT EXISTS public.templates (
  template_name TEXT PRIMARY KEY,
  steps_json    TEXT NOT NULL DEFAULT '[]',
  description   TEXT NOT NULL DEFAULT '',
  created_by    TEXT NOT NULL DEFAULT 'admin',
  created_at    TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS public.heartbeats (
  id           BIGSERIAL PRIMARY KEY,
  mac          TEXT NOT NULL,
  "timestamp"  TEXT NOT NULL DEFAULT '',
  ram_mb       NUMERIC DEFAULT 0,
  storage_mb   NUMERIC DEFAULT 0,
  current_task TEXT NOT NULL DEFAULT '',
  app_version  TEXT NOT NULL DEFAULT '',
  ip           TEXT NOT NULL DEFAULT '',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

DROP INDEX IF EXISTS public.idx_heartbeats_mac_created;
CREATE INDEX IF NOT EXISTS idx_heartbeats_created_at_brin ON public.heartbeats USING BRIN (created_at);

CREATE TABLE IF NOT EXISTS public.app_settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- BẢNG PHÂN QUYỀN RBAC (NGƯỜI DÙNG, PHIÊN ĐĂNG NHẬP, NHẬT KÝ THAO TÁC)
ALTER TABLE public.qa_logs ADD COLUMN IF NOT EXISTS performed_by TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS public.app_users (
  id                  BIGSERIAL PRIMARY KEY,
  username            TEXT UNIQUE NOT NULL,
  full_name           TEXT NOT NULL DEFAULT '',
  password_hash       TEXT NOT NULL DEFAULT '',
  role                TEXT NOT NULL DEFAULT 'viewer' CHECK (role IN ('super_admin', 'technician', 'viewer')),
  extra_permissions   JSONB NOT NULL DEFAULT '[]'::JSONB,
  revoked_permissions JSONB NOT NULL DEFAULT '[]'::JSONB,
  allowed_projects    JSONB NOT NULL DEFAULT '[]'::JSONB,
  is_active           BOOLEAN NOT NULL DEFAULT TRUE,
  created_by          TEXT NOT NULL DEFAULT 'system',
  last_login_at       TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.app_sessions (
  token_hash   TEXT PRIMARY KEY,
  user_id      BIGINT NOT NULL REFERENCES public.app_users(id) ON DELETE CASCADE,
  expires_at   TIMESTAMPTZ NOT NULL,
  last_used_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  user_agent   TEXT NOT NULL DEFAULT '',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_app_sessions_user_id ON public.app_sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_app_sessions_expires ON public.app_sessions (expires_at);

CREATE TABLE IF NOT EXISTS public.audit_logs (
  id             BIGSERIAL PRIMARY KEY,
  actor_username TEXT NOT NULL DEFAULT '',
  actor_role     TEXT NOT NULL DEFAULT '',
  action         TEXT NOT NULL,
  target         TEXT NOT NULL DEFAULT '',
  details        JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON public.audit_logs (created_at DESC);
DROP INDEX IF EXISTS public.idx_audit_logs_actor;

-- BẢNG HOST MÁY IN TRÌNH DUYỆT & HÀNG ĐỢI LỆNH IN (BLUETOOTH COM / BLE)
CREATE TABLE IF NOT EXISTS public.print_hosts (
  host_id         TEXT PRIMARY KEY,
  host_name       TEXT NOT NULL DEFAULT '',
  transport       TEXT NOT NULL DEFAULT 'serial' CHECK (transport IN ('serial', 'ble', 'local')),
  printer_label   TEXT NOT NULL DEFAULT 'AiYin D11S',
  owner_username  TEXT NOT NULL DEFAULT '',
  is_active       BOOLEAN NOT NULL DEFAULT TRUE,
  last_seen_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_print_hosts_active_seen
  ON public.print_hosts (last_seen_at DESC)
  WHERE is_active = TRUE;

CREATE TABLE IF NOT EXISTS public.print_jobs (
  job_id          TEXT PRIMARY KEY,
  anydesk_id      TEXT NOT NULL,
  iot_id          TEXT NOT NULL DEFAULT '',
  label_type      TEXT NOT NULL DEFAULT 'box_15x40' CHECK (label_type IN ('box_15x40', 'anydesk_barcode', 'anydesk_only', 'iot_barcode')),
  status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'printing', 'done', 'failed', 'cancelled')),
  requested_by    TEXT NOT NULL DEFAULT '',
  claimed_by_host TEXT NOT NULL DEFAULT '',
  claimed_by_user TEXT NOT NULL DEFAULT '',
  error_message   TEXT NOT NULL DEFAULT '',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  claimed_at      TIMESTAMPTZ,
  completed_at    TIMESTAMPTZ
);

DO $$
DECLARE
  v_con_name TEXT;
BEGIN
  FOR v_con_name IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.print_jobs'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%label_type%'
  LOOP
    EXECUTE format('ALTER TABLE public.print_jobs DROP CONSTRAINT %I', v_con_name);
  END LOOP;
  ALTER TABLE public.print_jobs
    ADD CONSTRAINT print_jobs_label_type_check
    CHECK (label_type IN ('box_15x40', 'anydesk_barcode', 'anydesk_only', 'iot_barcode'));
END $$;

CREATE INDEX IF NOT EXISTS idx_print_jobs_pending_created
  ON public.print_jobs (created_at ASC)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_print_jobs_status_claimed
  ON public.print_jobs (claimed_at ASC)
  WHERE status = 'printing';

CREATE INDEX IF NOT EXISTS idx_print_jobs_created_desc
  ON public.print_jobs (created_at DESC);

CREATE TABLE IF NOT EXISTS public.login_rate_limits (
  rate_key       TEXT PRIMARY KEY,
  fail_count     INTEGER NOT NULL DEFAULT 0,
  first_fail_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_fail_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  locked_until   TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_login_rate_limits_last_fail
  ON public.login_rate_limits (last_fail_at ASC);

CREATE TABLE IF NOT EXISTS public.api_tokens (
  id            BIGSERIAL PRIMARY KEY,
  token_hash    TEXT UNIQUE NOT NULL,
  token_prefix  TEXT NOT NULL DEFAULT '',
  name          TEXT NOT NULL,
  scope         TEXT NOT NULL CHECK (scope IN ('cron_sync', 'print_host', 'full_service')),
  permissions   JSONB NOT NULL DEFAULT '[]'::JSONB,
  created_by    TEXT NOT NULL DEFAULT '',
  last_used_at  TIMESTAMPTZ,
  expires_at    TIMESTAMPTZ,
  revoked_at    TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_api_tokens_active
  ON public.api_tokens (created_at DESC)
  WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS public.print_tickets (
  token_hash TEXT PRIMARY KEY,
  username   TEXT NOT NULL DEFAULT '',
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_print_tickets_expires
  ON public.print_tickets (expires_at);

INSERT INTO public.app_users (username, full_name, password_hash, role, is_active, created_by)
VALUES ('admin', 'Quản trị viên', '', 'super_admin', TRUE, 'system')
ON CONFLICT (username) DO NOTHING;

-- 2. BẬT BẢO MẬT ROW LEVEL SECURITY (CHẶN TRUY CẬP BẢNG TRỰC TIẾP TỪ PUBLISHABLE KEY)
ALTER TABLE public.devices      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.qa_logs      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tasks        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.templates    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.heartbeats   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_users    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.print_hosts  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.print_jobs   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.login_rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.api_tokens        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.print_tickets     ENABLE ROW LEVEL SECURITY;

-- 3. CÁC HÀM TIỆN ÍCH CHUẨN HÓA & XÁC THỰC ADMIN (SHA-256 + PEPPER)
CREATE OR REPLACE FUNCTION public.sgl_norm_ad(val TEXT)
RETURNS TEXT LANGUAGE SQL IMMUTABLE AS $$
  SELECT trim(regexp_replace(coalesce(val, ''), E'[\\s\\-\\u200B-\\u200D\\uFEFF]+', '', 'g'));
$$;

CREATE OR REPLACE FUNCTION public.sgl_norm_mac(val TEXT)
RETURNS TEXT LANGUAGE SQL IMMUTABLE AS $$
  SELECT upper(trim(regexp_replace(coalesce(val, ''), '[:\\-\\s]+', '', 'g')));
$$;

CREATE OR REPLACE FUNCTION public.sgl_is_allowed_print_url(p_url TEXT)
RETURNS BOOLEAN LANGUAGE SQL IMMUTABLE AS $$
  SELECT lower(trim(coalesce(p_url, ''))) ~ '^https://[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.trycloudflare\.com/?$';
$$;

CREATE OR REPLACE FUNCTION public.sgl_is_placeholder_mac(mac TEXT)
RETURNS BOOLEAN LANGUAGE SQL IMMUTABLE AS $$
  SELECT coalesce(trim(mac), '') = ''
      OR upper(trim(mac)) = 'UNKNOWN'
      OR upper(trim(mac)) LIKE 'CHUA\_MAC\_%' ESCAPE '\'
      OR upper(trim(mac)) LIKE 'BOX\_%' ESCAPE '\';
$$;

CREATE OR REPLACE FUNCTION public.sgl_vn_date()
RETURNS TEXT LANGUAGE SQL STABLE AS $$
  SELECT to_char(now() AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD');
$$;

CREATE OR REPLACE FUNCTION public.sgl_norm_qa_date(val TEXT)
RETURNS TEXT LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  s TEXT := trim(coalesce(val, ''));
BEGIN
  IF s = '' THEN RETURN ''; END IF;
  IF s ~ '^\d{4}-\d{2}-\d{2}$' THEN RETURN s; END IF;
  IF s ~ '^\d{4}-\d{2}$' THEN RETURN s || '-01'; END IF;
  IF s ~ '^\d{4}-\d{2}-\d{2}' THEN RETURN substring(s FROM 1 FOR 10); END IF;
  RETURN '';
END;
$$;

CREATE OR REPLACE FUNCTION public.sgl_is_error_project(proj TEXT)
RETURNS BOOLEAN LANGUAGE SQL IMMUTABLE AS $$
  SELECT lower(trim(coalesce(proj, ''))) LIKE '%lỗi%'
      OR lower(trim(coalesce(proj, ''))) LIKE '%loi%'
      OR lower(trim(coalesce(proj, ''))) LIKE '%error%';
$$;

CREATE OR REPLACE FUNCTION public.sgl_has_valid_iot(iot TEXT)
RETURNS BOOLEAN LANGUAGE SQL IMMUTABLE AS $$
  SELECT trim(coalesce(iot, '')) <> ''
     AND trim(coalesce(iot, '')) <> '-'
     AND lower(trim(coalesce(iot, ''))) NOT IN ('null', 'undefined');
$$;

CREATE OR REPLACE FUNCTION public.sgl_should_auto_qa(proj TEXT, iot TEXT)
RETURNS BOOLEAN LANGUAGE SQL IMMUTABLE AS $$
  SELECT CASE
    WHEN trim(coalesce(proj, '')) = '' OR lower(trim(proj)) = 'kho thiết bị' THEN FALSE
    WHEN public.sgl_is_error_project(proj) THEN TRUE
    ELSE public.sgl_has_valid_iot(iot)
  END;
$$;

CREATE OR REPLACE FUNCTION public.sgl_sha256_hex(input_str TEXT)
RETURNS TEXT LANGUAGE SQL IMMUTABLE SET search_path = public, extensions AS $$
  SELECT encode(extensions.digest(convert_to(coalesce(input_str, ''), 'UTF8'), 'sha256'), 'hex');
$$;

CREATE OR REPLACE FUNCTION public.sgl_is_admin(payload JSONB)
RETURNS BOOLEAN LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  c_pepper TEXT := 'SGL_SERVER_PEPPER_2026';
  c_expected TEXT := '9a2ab7e32ba82f927abcd5fa6e9ad5d0db04fbccafee5597153184a5284b32a4';
  v_tok TEXT := trim(coalesce(payload->>'auth_token', ''));
  v_leg TEXT := trim(coalesce(payload->>'legacy_token', ''));
  v_legacy_disabled TEXT := '';
  v_v2_hash TEXT := '';
  v_tok_hash TEXT := '';
  v_leg_hash TEXT := '';
BEGIN
  IF current_user = 'service_role' THEN
    RETURN TRUE;
  END IF;

  SELECT coalesce(value, '') INTO v_legacy_disabled FROM public.app_settings WHERE key = 'LEGACY_AUTH_DISABLED';
  IF lower(trim(v_legacy_disabled)) IN ('true', '1', 'yes') THEN
    RETURN FALSE;
  END IF;

  IF v_tok = '' AND v_leg = '' THEN
    RETURN FALSE;
  END IF;

  IF public.sgl_check_login_rate_limit('legacy_admin') > 0 THEN
    RETURN FALSE;
  END IF;

  SELECT coalesce(value, '') INTO v_v2_hash FROM public.app_settings WHERE key = 'ADMIN_V2_SERVER_HASH';
  IF v_tok <> '' THEN v_tok_hash := public.sgl_sha256_hex(v_tok || ':' || c_pepper); END IF;
  IF v_leg <> '' THEN v_leg_hash := public.sgl_sha256_hex(v_leg || ':' || c_pepper); END IF;

  IF v_v2_hash <> '' THEN
    IF v_tok_hash <> '' AND v_tok_hash = v_v2_hash THEN
      DELETE FROM public.login_rate_limits WHERE rate_key = 'legacy_admin';
      RETURN TRUE;
    END IF;
    PERFORM public.sgl_record_login_failure('legacy_admin', FALSE);
  END IF;
  IF v_v2_hash <> '' THEN
    RETURN (v_tok_hash <> '' AND v_tok_hash = v_v2_hash);
  END IF;
  IF v_tok_hash = c_expected OR v_leg_hash = c_expected THEN
    DELETE FROM public.login_rate_limits WHERE rate_key = 'legacy_admin';
    RETURN TRUE;
  END IF;

  PERFORM public.sgl_record_login_failure('legacy_admin', FALSE);
  RETURN FALSE;
END;
$$;

-- 3B. HỆ THỐNG PHÂN QUYỀN RBAC & NHẬT KÝ THAO TÁC
CREATE OR REPLACE FUNCTION public.sgl_all_permissions()
RETURNS TEXT[] LANGUAGE SQL IMMUTABLE AS $$
  SELECT ARRAY[
    'devices.view',
    'devices.check_iot',
    'devices.anydesk',
    'devices.print',
    'devices.print_host',
    'devices.edit',
    'devices.import',
    'qa.view',
    'qa.manage',
    'ota.deploy',
    'templates.manage',
    'settings.manage',
    'users.manage'
  ];
$$;

CREATE OR REPLACE FUNCTION public.sgl_role_permissions(p_role TEXT)
RETURNS TEXT[] LANGUAGE SQL IMMUTABLE AS $$
  SELECT CASE lower(trim(coalesce(p_role, '')))
    WHEN 'super_admin' THEN public.sgl_all_permissions()
    WHEN 'technician' THEN ARRAY[
      'devices.view',
      'devices.check_iot',
      'devices.anydesk',
      'devices.print',
      'devices.print_host',
      'devices.edit',
      'devices.import',
      'qa.view',
      'ota.deploy'
    ]
    WHEN 'viewer' THEN ARRAY[
      'devices.view',
      'qa.view'
    ]
    ELSE ARRAY[]::TEXT[]
  END;
$$;

CREATE OR REPLACE FUNCTION public.sgl_service_scope_permissions(p_scope TEXT)
RETURNS TEXT[] LANGUAGE SQL IMMUTABLE AS $$
  SELECT CASE lower(trim(coalesce(p_scope, '')))
    WHEN 'cron_sync' THEN ARRAY['settings.manage', 'qa.view', 'devices.view']
    WHEN 'print_host' THEN ARRAY['devices.print_host', 'devices.print', 'devices.view']
    WHEN 'full_service' THEN public.sgl_all_permissions()
    ELSE ARRAY[]::TEXT[]
  END;
$$;

CREATE OR REPLACE FUNCTION public.sgl_effective_permissions(
  p_role TEXT,
  p_extra JSONB DEFAULT '[]'::JSONB,
  p_revoked JSONB DEFAULT '[]'::JSONB
)
RETURNS TEXT[] LANGUAGE SQL IMMUTABLE AS $$
  SELECT CASE
    WHEN (p_extra IS NULL OR jsonb_typeof(p_extra) <> 'array' OR jsonb_array_length(p_extra) = 0)
     AND (p_revoked IS NULL OR jsonb_typeof(p_revoked) <> 'array' OR jsonb_array_length(p_revoked) = 0)
    THEN public.sgl_role_permissions(p_role)
    ELSE (
      WITH base AS (
        SELECT unnest(public.sgl_role_permissions(p_role)) AS perm
      ),
      extra AS (
        SELECT jsonb_array_elements_text(
          CASE WHEN p_extra IS NOT NULL AND jsonb_typeof(p_extra) = 'array' THEN p_extra ELSE '[]'::JSONB END
        ) AS perm
      ),
      revoked AS (
        SELECT jsonb_array_elements_text(
          CASE WHEN p_revoked IS NOT NULL AND jsonb_typeof(p_revoked) = 'array' THEN p_revoked ELSE '[]'::JSONB END
        ) AS perm
      ),
      combined AS (
        SELECT perm FROM base
        UNION
        SELECT perm FROM extra
      )
      SELECT coalesce(array_agg(c.perm ORDER BY c.perm), ARRAY[]::TEXT[])
      FROM combined c
      WHERE c.perm = ANY(public.sgl_all_permissions())
        AND c.perm NOT IN (SELECT r.perm FROM revoked r)
    )
  END;
$$;

CREATE OR REPLACE FUNCTION public.sgl_project_allowed(p_allowed JSONB, p_project TEXT)
RETURNS BOOLEAN LANGUAGE SQL IMMUTABLE AS $$
  SELECT CASE
    WHEN p_allowed IS NULL OR jsonb_typeof(p_allowed) <> 'array' OR jsonb_array_length(p_allowed) = 0 THEN TRUE
    ELSE EXISTS (
      SELECT 1
      FROM jsonb_array_elements_text(p_allowed) elem
      WHERE lower(trim(elem)) = lower(trim(coalesce(NULLIF(p_project, ''), 'Kho thiết bị')))
    )
  END;
$$;

CREATE OR REPLACE FUNCTION public.sgl_validate_safe_steps(steps_str TEXT)
RETURNS TEXT LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  s TEXT := coalesce(steps_str, '');
BEGIN
  IF s ~* 'rm\s+-rf\s+/\M'
     OR s ~* '\bmkfs\b'
     OR s ~* '\bdd\s+if='
     OR s ~* '\breboot\s+bootloader\b'
     OR s ~* '/dev/tcp/'
     OR s ~* '\bnc\s+-e\b'
     OR s ~* '\bncat\b' THEN
    RETURN 'Từ chối kịch bản: Phát hiện lệnh hệ thống nguy hiểm bị cấm.';
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.sgl_resolve_actor(payload JSONB DEFAULT '{}'::JSONB)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  v_tok TEXT := coalesce(nullif(trim(coalesce(payload->>'session_token', '')), ''), trim(coalesce(payload->>'auth_token', '')));
  v_sess_hash TEXT;
  v_rec RECORD;
  v_perms TEXT[];
  v_admin public.app_users%ROWTYPE;
  v_svc public.api_tokens%ROWTYPE;
BEGIN
  IF current_user = 'service_role' THEN
    v_perms := public.sgl_all_permissions();
    RETURN jsonb_build_object(
      'authenticated', TRUE,
      'user_id', 0,
      'username', 'service_role',
      'full_name', 'Service Role',
      'role', 'super_admin',
      'permissions', to_jsonb(v_perms),
      'extra_permissions', '[]'::JSONB,
      'revoked_permissions', '[]'::JSONB,
      'allowed_projects', '[]'::JSONB,
      'is_legacy', TRUE
    );
  END IF;

  IF v_tok LIKE 'sgl_sess_%' THEN
    v_sess_hash := public.sgl_sha256_hex(v_tok || ':SGL_SESSION_PEPPER_2026');
    SELECT
      s.token_hash,
      s.expires_at,
      s.last_used_at,
      u.id AS user_id,
      u.username,
      u.full_name,
      u.role,
      u.extra_permissions,
      u.revoked_permissions,
      u.allowed_projects,
      u.is_active
    INTO v_rec
    FROM public.app_sessions s
    JOIN public.app_users u ON u.id = s.user_id
    WHERE s.token_hash = v_sess_hash
      AND s.expires_at > now()
    LIMIT 1;

    IF FOUND AND v_rec.is_active THEN
      IF v_rec.last_used_at IS NULL OR (now() - v_rec.last_used_at) > interval '5 minutes' THEN
        UPDATE public.app_sessions SET last_used_at = now() WHERE token_hash = v_rec.token_hash;
      END IF;
      v_perms := public.sgl_effective_permissions(v_rec.role, v_rec.extra_permissions, v_rec.revoked_permissions);
      RETURN jsonb_build_object(
        'authenticated', TRUE,
        'user_id', v_rec.user_id,
        'username', v_rec.username,
        'full_name', v_rec.full_name,
        'role', v_rec.role,
        'permissions', to_jsonb(v_perms),
        'extra_permissions', coalesce(v_rec.extra_permissions, '[]'::JSONB),
        'revoked_permissions', coalesce(v_rec.revoked_permissions, '[]'::JSONB),
        'allowed_projects', coalesce(v_rec.allowed_projects, '[]'::JSONB),
        'is_legacy', FALSE
      );
    END IF;
    RETURN jsonb_build_object('authenticated', FALSE);
  END IF;

  IF v_tok LIKE 'sgl_svc_%' THEN
    v_sess_hash := public.sgl_sha256_hex(v_tok || ':SGL_API_TOKEN_PEPPER_2026');
    SELECT * INTO v_svc
    FROM public.api_tokens
    WHERE token_hash = v_sess_hash
      AND revoked_at IS NULL
      AND (expires_at IS NULL OR expires_at > now())
    LIMIT 1;

    IF FOUND THEN
      IF v_svc.last_used_at IS NULL OR (now() - v_svc.last_used_at) > interval '5 minutes' THEN
        UPDATE public.api_tokens SET last_used_at = now() WHERE id = v_svc.id;
      END IF;
      SELECT coalesce(array_agg(p ORDER BY p), ARRAY[]::TEXT[]) INTO v_perms
      FROM (
        SELECT DISTINCT elem AS p
        FROM jsonb_array_elements_text(
          CASE
            WHEN jsonb_typeof(v_svc.permissions) = 'array' AND jsonb_array_length(v_svc.permissions) > 0
            THEN v_svc.permissions
            ELSE to_jsonb(public.sgl_service_scope_permissions(v_svc.scope))
          END
        ) elem
        WHERE elem = ANY(public.sgl_all_permissions())
      ) sub;

      RETURN jsonb_build_object(
        'authenticated', TRUE,
        'user_id', -v_svc.id,
        'username', 'svc:' || v_svc.name,
        'full_name', 'Service Token (' || v_svc.scope || ')',
        'role', 'service',
        'service_scope', v_svc.scope,
        'permissions', to_jsonb(v_perms),
        'extra_permissions', '[]'::JSONB,
        'revoked_permissions', '[]'::JSONB,
        'allowed_projects', '[]'::JSONB,
        'is_legacy', FALSE,
        'is_service', TRUE
      );
    END IF;
    RETURN jsonb_build_object('authenticated', FALSE);
  END IF;

  IF public.sgl_is_admin(payload) THEN
    SELECT * INTO v_admin FROM public.app_users WHERE username = 'admin' LIMIT 1;
    IF FOUND AND NOT v_admin.is_active THEN
      RETURN jsonb_build_object('authenticated', FALSE);
    END IF;
    IF FOUND THEN
      v_perms := public.sgl_effective_permissions(v_admin.role, v_admin.extra_permissions, v_admin.revoked_permissions);
      RETURN jsonb_build_object(
        'authenticated', TRUE,
        'user_id', v_admin.id,
        'username', v_admin.username,
        'full_name', v_admin.full_name,
        'role', v_admin.role,
        'permissions', to_jsonb(v_perms),
        'extra_permissions', coalesce(v_admin.extra_permissions, '[]'::JSONB),
        'revoked_permissions', coalesce(v_admin.revoked_permissions, '[]'::JSONB),
        'allowed_projects', coalesce(v_admin.allowed_projects, '[]'::JSONB),
        'is_legacy', TRUE
      );
    END IF;

    v_perms := public.sgl_all_permissions();
    RETURN jsonb_build_object(
      'authenticated', TRUE,
      'user_id', 0,
      'username', 'admin',
      'full_name', 'Quản trị viên',
      'role', 'super_admin',
      'permissions', to_jsonb(v_perms),
      'extra_permissions', '[]'::JSONB,
      'revoked_permissions', '[]'::JSONB,
      'allowed_projects', '[]'::JSONB,
      'is_legacy', TRUE
    );
  END IF;

  RETURN jsonb_build_object('authenticated', FALSE);
END;
$$;

CREATE OR REPLACE FUNCTION public.sgl_actor_has_perm(p_actor JSONB, p_perm TEXT)
RETURNS BOOLEAN LANGUAGE SQL IMMUTABLE AS $$
  SELECT coalesce((p_actor->>'authenticated')::BOOLEAN, FALSE)
     AND EXISTS (
       SELECT 1
       FROM jsonb_array_elements_text(coalesce(p_actor->'permissions', '[]'::JSONB)) x
       WHERE x = p_perm
     );
$$;

CREATE OR REPLACE FUNCTION public.sgl_write_audit(
  p_actor JSONB,
  p_action TEXT,
  p_target TEXT DEFAULT '',
  p_details JSONB DEFAULT '{}'::JSONB
)
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
BEGIN
  INSERT INTO public.audit_logs(actor_username, actor_role, action, target, details)
  VALUES (
    coalesce(nullif(p_actor->>'username', ''), 'system'),
    coalesce(p_actor->>'role', ''),
    coalesce(p_action, ''),
    coalesce(p_target, ''),
    coalesce(p_details, '{}'::JSONB)
  );
EXCEPTION WHEN OTHERS THEN
  NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.sgl_check_login_rate_limit(p_rate_key TEXT)
RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_locked_until TIMESTAMPTZ;
BEGIN
  IF trim(coalesce(p_rate_key, '')) = '' THEN
    RETURN 0;
  END IF;
  SELECT locked_until INTO v_locked_until
  FROM public.login_rate_limits
  WHERE rate_key = p_rate_key
  LIMIT 1;
  IF FOUND AND v_locked_until IS NOT NULL AND v_locked_until > now() THEN
    RETURN GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_locked_until - now())))::INTEGER);
  END IF;
  RETURN 0;
END;
$$;

CREATE OR REPLACE FUNCTION public.sgl_record_login_failure(
  p_rate_key TEXT,
  p_is_unknown BOOLEAN DEFAULT FALSE
)
RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_locked_until TIMESTAMPTZ;
BEGIN
  IF trim(coalesce(p_rate_key, '')) = '' THEN
    RETURN 0;
  END IF;

  INSERT INTO public.login_rate_limits (rate_key, fail_count, first_fail_at, last_fail_at, locked_until)
  VALUES (p_rate_key, 1, now(), now(), NULL)
  ON CONFLICT (rate_key) DO UPDATE SET
    fail_count = CASE
      WHEN public.login_rate_limits.first_fail_at < now() - interval '15 minutes' THEN 1
      ELSE public.login_rate_limits.fail_count + 1
    END,
    first_fail_at = CASE
      WHEN public.login_rate_limits.first_fail_at < now() - interval '15 minutes' THEN now()
      ELSE public.login_rate_limits.first_fail_at
    END,
    last_fail_at = now(),
    locked_until = CASE
      WHEN public.login_rate_limits.first_fail_at < now() - interval '15 minutes' THEN NULL
      WHEN p_is_unknown THEN
        CASE
          WHEN (public.login_rate_limits.fail_count + 1) >= 15 THEN now() + interval '60 seconds'
          ELSE public.login_rate_limits.locked_until
        END
      ELSE
        CASE
          WHEN (public.login_rate_limits.fail_count + 1) >= 15 THEN now() + interval '300 seconds'
          WHEN (public.login_rate_limits.fail_count + 1) >= 10 THEN now() + interval '120 seconds'
          WHEN (public.login_rate_limits.fail_count + 1) >= 5  THEN now() + interval '60 seconds'
          ELSE public.login_rate_limits.locked_until
        END
    END
  RETURNING locked_until INTO v_locked_until;

  IF v_locked_until IS NOT NULL AND v_locked_until > now() THEN
    RETURN GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_locked_until - now())))::INTEGER);
  END IF;
  RETURN 0;
END;
$$;

-- 4. STATE MACHINE GHI NHẬN LƯỢT QA (QA_LOGS)
DROP FUNCTION IF EXISTS public.sgl_record_qa_event(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT);
CREATE OR REPLACE FUNCTION public.sgl_record_qa_event(
  p_anydesk TEXT,
  p_mac TEXT,
  p_iot TEXT,
  p_project TEXT,
  p_qa_date TEXT,
  p_source TEXT,
  p_notes TEXT,
  p_performed_by TEXT DEFAULT ''
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  v_proj TEXT := trim(coalesce(p_project, ''));
  v_iot TEXT := trim(coalesce(p_iot, ''));
  v_ad TEXT := public.sgl_norm_ad(p_anydesk);
  v_mac TEXT := public.sgl_norm_mac(p_mac);
  v_has_real_mac BOOLEAN := (v_mac <> '' AND NOT public.sgl_is_placeholder_mac(v_mac));
  v_target_res TEXT;
  v_ev_date TEXT;
  v_ev_month TEXT;
  v_now_iso TEXT := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_src TEXT := coalesce(nullif(trim(p_source), ''), 'register_device');
  v_notes TEXT := trim(coalesce(p_notes, ''));
  v_perf TEXT := trim(coalesce(p_performed_by, ''));
  v_cnt INTEGER := 0;
  v_last RECORD;
  v_last_month TEXT;
  v_last_ts TIMESTAMPTZ;
  v_new_id TEXT;
BEGIN
  IF NOT public.sgl_should_auto_qa(v_proj, v_iot) THEN
    RETURN jsonb_build_object('action', 'skipped_ineligible', 'qa_round', 0);
  END IF;

  v_target_res := CASE WHEN public.sgl_is_error_project(v_proj) THEN 'ERROR' ELSE 'PASS' END;
  v_ev_date := coalesce(nullif(public.sgl_norm_qa_date(p_qa_date), ''), public.sgl_vn_date());
  v_ev_month := substring(v_ev_date FROM 1 FOR 7);

  SELECT count(*) INTO v_cnt
  FROM public.qa_logs
  WHERE (v_ad <> '' AND anydesk_id = v_ad)
     OR (v_has_real_mac AND mac = v_mac)
     OR (v_ad = '' AND v_mac <> '' AND mac = v_mac);

  IF v_cnt = 0 THEN
    v_new_id := 'QA_' || (extract(epoch FROM clock_timestamp()) * 1000)::BIGINT || '_' || floor(random() * 10000)::INT;
    INSERT INTO public.qa_logs(log_id, qa_date, qa_month, "timestamp", anydesk_id, mac, iot_id, project, result, qa_round, source, notes, performed_by)
    VALUES (v_new_id, v_ev_date, v_ev_month, v_now_iso, v_ad, v_mac, v_iot, v_proj, v_target_res, 1, v_src, v_notes, v_perf);
    RETURN jsonb_build_object('action', 'created', 'log_id', v_new_id, 'qa_date', v_ev_date, 'qa_month', v_ev_month, 'result', v_target_res, 'qa_round', 1);
  END IF;

  SELECT * INTO v_last
  FROM public.qa_logs
  WHERE (v_ad <> '' AND anydesk_id = v_ad)
     OR (v_has_real_mac AND mac = v_mac)
     OR (v_ad = '' AND v_mac <> '' AND mac = v_mac)
  ORDER BY qa_date DESC, "timestamp" DESC, created_at DESC
  LIMIT 1;

  v_last_month := coalesce(nullif(trim(v_last.qa_month), ''), substring(coalesce(v_last.qa_date, '') FROM 1 FOR 7));

  IF upper(coalesce(v_last.result, 'PASS')) = 'PASS' THEN
    IF v_target_res = 'ERROR' THEN
      IF v_last_month = v_ev_month THEN
        UPDATE public.qa_logs
        SET result = 'ERROR',
            project = v_proj,
            anydesk_id = CASE WHEN v_ad <> '' THEN v_ad ELSE anydesk_id END,
            mac = CASE WHEN v_has_real_mac THEN v_mac ELSE mac END,
            iot_id = CASE WHEN public.sgl_has_valid_iot(v_iot) THEN v_iot ELSE iot_id END,
            notes = CASE WHEN v_notes <> '' THEN v_notes ELSE notes END,
            performed_by = CASE WHEN v_perf <> '' THEN v_perf ELSE performed_by END
        WHERE log_id = v_last.log_id;
        RETURN jsonb_build_object('action', 'flipped_pass_to_error', 'log_id', v_last.log_id, 'qa_date', coalesce(nullif(v_last.qa_date, ''), v_ev_date), 'qa_month', coalesce(nullif(v_last_month, ''), v_ev_month), 'result', 'ERROR', 'qa_round', coalesce(v_last.qa_round, v_cnt));
      ELSE
        v_new_id := 'QA_' || (extract(epoch FROM clock_timestamp()) * 1000)::BIGINT || '_' || floor(random() * 10000)::INT;
        INSERT INTO public.qa_logs(log_id, qa_date, qa_month, "timestamp", anydesk_id, mac, iot_id, project, result, qa_round, source, notes, performed_by)
        VALUES (v_new_id, v_ev_date, v_ev_month, v_now_iso, v_ad, v_mac, v_iot, v_proj, 'ERROR', v_cnt + 1, v_src, v_notes, v_perf);
        RETURN jsonb_build_object('action', 'created', 'log_id', v_new_id, 'qa_date', v_ev_date, 'qa_month', v_ev_month, 'result', 'ERROR', 'qa_round', v_cnt + 1);
      END IF;
    ELSE
      IF v_last_month = v_ev_month THEN
        UPDATE public.qa_logs
        SET project = CASE WHEN v_proj <> '' THEN v_proj ELSE project END,
            anydesk_id = CASE WHEN v_ad <> '' THEN v_ad ELSE anydesk_id END,
            mac = CASE WHEN v_has_real_mac THEN v_mac ELSE mac END,
            iot_id = CASE WHEN public.sgl_has_valid_iot(v_iot) THEN v_iot ELSE iot_id END,
            notes = CASE WHEN v_notes <> '' THEN v_notes ELSE notes END,
            performed_by = CASE WHEN v_perf <> '' AND coalesce(performed_by, '') = '' THEN v_perf ELSE performed_by END
        WHERE log_id = v_last.log_id;
      END IF;
      RETURN jsonb_build_object('action', 'updated_existing_pass', 'log_id', v_last.log_id, 'qa_date', coalesce(nullif(v_last.qa_date, ''), v_ev_date), 'qa_month', coalesce(nullif(v_last_month, ''), v_ev_month), 'result', 'PASS', 'qa_round', coalesce(v_last.qa_round, v_cnt));
    END IF;
  END IF;

  -- Lan gan nhat la ERROR
  IF v_target_res = 'PASS' THEN
    v_new_id := 'QA_' || (extract(epoch FROM clock_timestamp()) * 1000)::BIGINT || '_' || floor(random() * 10000)::INT;
    INSERT INTO public.qa_logs(log_id, qa_date, qa_month, "timestamp", anydesk_id, mac, iot_id, project, result, qa_round, source, notes, performed_by)
    VALUES (v_new_id, v_ev_date, v_ev_month, v_now_iso, v_ad, v_mac, v_iot, v_proj, 'PASS', v_cnt + 1, v_src, v_notes, v_perf);
    RETURN jsonb_build_object('action', 'created', 'log_id', v_new_id, 'qa_date', v_ev_date, 'qa_month', v_ev_month, 'result', 'PASS', 'qa_round', v_cnt + 1);
  ELSE
    BEGIN
      v_last_ts := NULLIF(trim(v_last."timestamp"), '')::TIMESTAMPTZ;
    EXCEPTION WHEN OTHERS THEN
      v_last_ts := NULL;
    END;
    IF v_src = 'register_device' AND (coalesce(v_last.qa_date, '') <> v_ev_date OR (v_last_ts IS NOT NULL AND now() - v_last_ts > interval '5 minutes')) THEN
      v_new_id := 'QA_' || (extract(epoch FROM clock_timestamp()) * 1000)::BIGINT || '_' || floor(random() * 10000)::INT;
      INSERT INTO public.qa_logs(log_id, qa_date, qa_month, "timestamp", anydesk_id, mac, iot_id, project, result, qa_round, source, notes, performed_by)
      VALUES (v_new_id, v_ev_date, v_ev_month, v_now_iso, v_ad, v_mac, v_iot, v_proj, 'ERROR', v_cnt + 1, v_src, v_notes, v_perf);
      RETURN jsonb_build_object('action', 'created', 'log_id', v_new_id, 'qa_date', v_ev_date, 'qa_month', v_ev_month, 'result', 'ERROR', 'qa_round', v_cnt + 1);
    END IF;
    RETURN jsonb_build_object('action', 'skipped_duplicate_error', 'log_id', v_last.log_id, 'qa_date', coalesce(nullif(v_last.qa_date, ''), v_ev_date), 'qa_month', coalesce(nullif(v_last_month, ''), v_ev_month), 'result', 'ERROR', 'qa_round', coalesce(v_last.qa_round, v_cnt));
  END IF;
END;
$$;

-- 5. UPSERT DEVICE THEO MAC HOẶC ANYDESK (TỰ GỘP CHUA_MAC_)
CREATE OR REPLACE FUNCTION public.sgl_upsert_device(
  p_mac TEXT,
  p_anydesk TEXT,
  p_data JSONB
)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  v_mac TEXT := public.sgl_norm_mac(p_mac);
  v_ad TEXT := public.sgl_norm_ad(p_anydesk);
  v_mac_row public.devices%ROWTYPE;
  v_ad_row public.devices%ROWTYPE;
  v_has_mac BOOLEAN := FALSE;
  v_has_ad BOOLEAN := FALSE;
  v_target public.devices%ROWTYPE;
  v_has_target BOOLEAN := FALSE;
  v_old_pk TEXT := '';
  v_is_new BOOLEAN := FALSE;
  v_matched_by_ad BOOLEAN := FALSE;
  v_final_mac TEXT;
  v_inc_proj TEXT := trim(coalesce(p_data->>'project', ''));
  v_inc_soft TEXT := trim(coalesce(p_data->>'software', ''));
  v_inc_st TEXT := trim(coalesce(p_data->>'status', ''));
  v_inc_qa TEXT := public.sgl_norm_qa_date(p_data->>'qa_date');
  v_allow_qa BOOLEAN := coalesce((p_data->>'_allowAutoQaStamp')::BOOLEAN, FALSE);
  v_force_qa BOOLEAN := coalesce((p_data->>'_forceQaDate')::BOOLEAN, FALSE);
  v_bump_order BOOLEAN := coalesce((p_data->>'_bumpOrder')::BOOLEAN, FALSE);
  v_allow_overwrite_ad BOOLEAN := coalesce((p_data->>'_allowOverwriteAnydesk')::BOOLEAN, FALSE);
BEGIN
  IF v_mac <> '' AND NOT public.sgl_is_placeholder_mac(v_mac) THEN
    SELECT * INTO v_mac_row FROM public.devices WHERE mac = v_mac LIMIT 1;
    v_has_mac := FOUND;
  END IF;

  IF v_ad <> '' THEN
    SELECT * INTO v_ad_row FROM public.devices
    WHERE anydesk_id = v_ad OR mac = ('CHUA_MAC_' || v_ad) OR mac = ('BOX_' || v_ad)
    LIMIT 1;
    v_has_ad := FOUND;
  END IF;

  IF v_has_mac AND v_has_ad AND v_mac_row.mac <> v_ad_row.mac AND public.sgl_is_placeholder_mac(v_ad_row.mac) THEN
    IF v_ad_row.project <> '' AND v_ad_row.project <> 'Kho thiết bị' THEN
      v_mac_row.project := v_ad_row.project;
    END IF;
    IF v_mac_row.anydesk_id = '' THEN v_mac_row.anydesk_id := v_ad_row.anydesk_id; END IF;
    IF v_mac_row.iot_id = '' THEN v_mac_row.iot_id := v_ad_row.iot_id; END IF;
    IF v_mac_row.imei_sim = '' THEN v_mac_row.imei_sim := v_ad_row.imei_sim; END IF;
    IF v_mac_row.notes = '' THEN v_mac_row.notes := v_ad_row.notes; END IF;
    IF v_mac_row.mac_ics = '' THEN v_mac_row.mac_ics := v_ad_row.mac_ics; END IF;
    IF v_mac_row.qa_date = '' THEN v_mac_row.qa_date := v_ad_row.qa_date; END IF;
    IF v_mac_row.software = '' OR v_mac_row.software = 'Chưa đồng bộ' THEN v_mac_row.software := v_ad_row.software; END IF;
    DELETE FROM public.devices WHERE mac = v_ad_row.mac;
    v_target := v_mac_row;
    v_old_pk := v_mac_row.mac;
    v_has_target := TRUE;
    v_matched_by_ad := TRUE;
  ELSIF v_has_mac THEN
    v_target := v_mac_row;
    v_old_pk := v_mac_row.mac;
    v_has_target := TRUE;
  ELSIF v_has_ad THEN
    v_target := v_ad_row;
    v_old_pk := v_ad_row.mac;
    v_has_target := TRUE;
    IF public.sgl_is_placeholder_mac(v_ad_row.mac) OR (v_mac <> '' AND NOT public.sgl_is_placeholder_mac(v_mac) AND v_ad_row.mac <> v_mac) THEN
      v_matched_by_ad := TRUE;
    END IF;
  ELSIF v_mac <> '' THEN
    SELECT * INTO v_target FROM public.devices WHERE mac = v_mac LIMIT 1;
    IF FOUND THEN
      v_old_pk := v_target.mac;
      v_has_target := TRUE;
    END IF;
  END IF;

  v_is_new := NOT v_has_target;

  IF v_mac <> '' AND NOT public.sgl_is_placeholder_mac(v_mac) THEN
    v_final_mac := v_mac;
  ELSIF v_has_target AND v_target.mac <> '' AND NOT public.sgl_is_placeholder_mac(v_target.mac) THEN
    v_final_mac := v_target.mac;
  ELSE
    v_final_mac := coalesce(nullif(v_mac, ''), nullif(v_target.mac, ''), CASE WHEN v_ad <> '' THEN 'CHUA_MAC_' || v_ad ELSE '' END);
  END IF;

  v_target.mac := v_final_mac;
  IF v_ad <> '' AND (v_allow_overwrite_ad OR coalesce(trim(v_target.anydesk_id), '') = '') THEN
    v_target.anydesk_id := v_ad;
  ELSE
    v_target.anydesk_id := coalesce(v_target.anydesk_id, '');
  END IF;

  IF v_inc_proj <> '' AND v_inc_proj <> 'Kho thiết bị' THEN
    v_target.project := v_inc_proj;
  ELSIF coalesce(trim(v_target.project), '') = '' THEN
    v_target.project := coalesce(nullif(v_inc_proj, ''), 'Kho thiết bị');
  END IF;

  IF v_inc_soft <> '' AND v_inc_soft <> 'Chưa đồng bộ' THEN
    v_target.software := v_inc_soft;
  ELSIF coalesce(trim(v_target.software), '') IN ('', 'Chưa đồng bộ') THEN
    v_target.software := coalesce(nullif(v_inc_soft, ''), nullif(v_target.software, ''), 'Radio 3.6');
  END IF;

  IF v_inc_st <> '' AND NOT (v_inc_st = 'offline' AND v_target.status = 'online' AND public.sgl_is_placeholder_mac(v_mac)) THEN
    v_target.status := v_inc_st;
  ELSIF coalesce(trim(v_target.status), '') = '' THEN
    v_target.status := CASE WHEN public.sgl_is_placeholder_mac(v_final_mac) OR coalesce(p_data->>'last_seen', '') = '' THEN 'offline' ELSE 'online' END;
  END IF;

  IF coalesce(p_data->>'mac_ics', '') <> '' THEN v_target.mac_ics := trim(p_data->>'mac_ics'); ELSE v_target.mac_ics := coalesce(v_target.mac_ics, ''); END IF;
  IF coalesce(p_data->>'iot_id', '') <> '' THEN v_target.iot_id := trim(p_data->>'iot_id'); ELSE v_target.iot_id := coalesce(v_target.iot_id, ''); END IF;
  IF coalesce(p_data->>'imei_sim', '') <> '' THEN v_target.imei_sim := trim(p_data->>'imei_sim'); ELSE v_target.imei_sim := coalesce(v_target.imei_sim, ''); END IF;
  IF coalesce(p_data->>'last_seen', '') <> '' THEN v_target.last_seen := trim(p_data->>'last_seen'); ELSE v_target.last_seen := coalesce(v_target.last_seen, ''); END IF;
  IF coalesce(p_data->>'app_version', '') <> '' THEN v_target.app_version := trim(p_data->>'app_version'); ELSE v_target.app_version := coalesce(v_target.app_version, ''); END IF;
  IF coalesce(p_data->>'storage_mb', '') <> '' THEN v_target.storage_mb := trim(p_data->>'storage_mb'); ELSE v_target.storage_mb := coalesce(v_target.storage_mb, ''); END IF;
  IF coalesce(p_data->>'task_id', '') <> '' THEN v_target.task_id := trim(p_data->>'task_id'); ELSE v_target.task_id := coalesce(v_target.task_id, ''); END IF;
  IF coalesce(p_data->>'notes', '') <> '' THEN v_target.notes := trim(p_data->>'notes'); ELSE v_target.notes := coalesce(v_target.notes, ''); END IF;

  v_target.qa_date := public.sgl_norm_qa_date(v_target.qa_date);
  IF v_force_qa AND p_data ? 'qa_date' THEN
    v_target.qa_date := v_inc_qa;
  ELSIF v_target.qa_date = '' AND v_inc_qa <> '' THEN
    v_target.qa_date := v_inc_qa;
  ELSIF v_target.qa_date = '' AND v_allow_qa AND public.sgl_should_auto_qa(v_target.project, v_target.iot_id) THEN
    v_target.qa_date := public.sgl_vn_date();
  END IF;

  IF v_is_new THEN
    INSERT INTO public.devices(mac, anydesk_id, project, software, mac_ics, iot_id, imei_sim, status, last_seen, app_version, storage_mb, task_id, notes, qa_date, updated_at)
    VALUES (v_target.mac, v_target.anydesk_id, v_target.project, v_target.software, v_target.mac_ics, v_target.iot_id, v_target.imei_sim, v_target.status, v_target.last_seen, v_target.app_version, v_target.storage_mb, v_target.task_id, v_target.notes, v_target.qa_date, now())
    ON CONFLICT (mac) DO UPDATE SET
      anydesk_id = CASE
        WHEN EXCLUDED.anydesk_id <> '' AND (v_allow_overwrite_ad OR coalesce(trim(public.devices.anydesk_id), '') = '')
        THEN EXCLUDED.anydesk_id
        ELSE public.devices.anydesk_id
      END,
      project = CASE WHEN EXCLUDED.project NOT IN ('', 'Kho thiết bị') THEN EXCLUDED.project ELSE coalesce(nullif(public.devices.project, ''), EXCLUDED.project) END,
      software = CASE WHEN EXCLUDED.software NOT IN ('', 'Chưa đồng bộ') THEN EXCLUDED.software ELSE coalesce(nullif(public.devices.software, ''), EXCLUDED.software) END,
      mac_ics = CASE WHEN EXCLUDED.mac_ics <> '' THEN EXCLUDED.mac_ics ELSE public.devices.mac_ics END,
      iot_id = CASE WHEN EXCLUDED.iot_id <> '' THEN EXCLUDED.iot_id ELSE public.devices.iot_id END,
      imei_sim = CASE WHEN EXCLUDED.imei_sim <> '' THEN EXCLUDED.imei_sim ELSE public.devices.imei_sim END,
      status = CASE
        WHEN EXCLUDED.status <> '' AND NOT (EXCLUDED.status = 'offline' AND public.devices.status = 'online' AND public.sgl_is_placeholder_mac(EXCLUDED.mac))
        THEN EXCLUDED.status ELSE public.devices.status END,
      last_seen = CASE WHEN EXCLUDED.last_seen <> '' THEN EXCLUDED.last_seen ELSE public.devices.last_seen END,
      app_version = CASE WHEN EXCLUDED.app_version <> '' THEN EXCLUDED.app_version ELSE public.devices.app_version END,
      storage_mb = CASE WHEN EXCLUDED.storage_mb <> '' THEN EXCLUDED.storage_mb ELSE public.devices.storage_mb END,
      task_id = CASE WHEN EXCLUDED.task_id <> '' THEN EXCLUDED.task_id ELSE public.devices.task_id END,
      notes = CASE WHEN EXCLUDED.notes <> '' THEN EXCLUDED.notes ELSE public.devices.notes END,
      qa_date = CASE WHEN public.devices.qa_date <> '' THEN public.devices.qa_date ELSE EXCLUDED.qa_date END,
      meta_updated_at = now(), updated_at = now();
  ELSE
    BEGIN
      UPDATE public.devices
      SET mac = v_target.mac,
          anydesk_id = v_target.anydesk_id,
          project = v_target.project,
          software = v_target.software,
          mac_ics = v_target.mac_ics,
          iot_id = v_target.iot_id,
          imei_sim = v_target.imei_sim,
          status = v_target.status,
          last_seen = v_target.last_seen,
          app_version = v_target.app_version,
          storage_mb = v_target.storage_mb,
          task_id = v_target.task_id,
          notes = v_target.notes,
          qa_date = v_target.qa_date,
          created_at = CASE WHEN v_bump_order THEN clock_timestamp() ELSE created_at END,
          meta_updated_at = now(), updated_at = now()
      WHERE mac = v_old_pk;
    EXCEPTION WHEN unique_violation THEN
      IF v_target.mac <> v_old_pk THEN
        DELETE FROM public.devices WHERE mac = v_old_pk;
        UPDATE public.devices
        SET anydesk_id = CASE
              WHEN v_target.anydesk_id <> '' AND (v_allow_overwrite_ad OR coalesce(trim(anydesk_id), '') = '')
              THEN v_target.anydesk_id
              ELSE anydesk_id
            END,
            project = CASE WHEN v_target.project NOT IN ('', 'Kho thiết bị') THEN v_target.project ELSE project END,
            software = CASE WHEN v_target.software NOT IN ('', 'Chưa đồng bộ') THEN v_target.software ELSE software END,
            mac_ics = CASE WHEN v_target.mac_ics <> '' THEN v_target.mac_ics ELSE mac_ics END,
            iot_id = CASE WHEN v_target.iot_id <> '' THEN v_target.iot_id ELSE iot_id END,
            imei_sim = CASE WHEN v_target.imei_sim <> '' THEN v_target.imei_sim ELSE imei_sim END,
            status = CASE WHEN v_target.status <> '' THEN v_target.status ELSE status END,
            last_seen = CASE WHEN v_target.last_seen <> '' THEN v_target.last_seen ELSE last_seen END,
            app_version = CASE WHEN v_target.app_version <> '' THEN v_target.app_version ELSE app_version END,
            storage_mb = CASE WHEN v_target.storage_mb <> '' THEN v_target.storage_mb ELSE storage_mb END,
            task_id = CASE WHEN v_target.task_id <> '' THEN v_target.task_id ELSE task_id END,
            notes = CASE WHEN v_target.notes <> '' THEN v_target.notes ELSE notes END,
            qa_date = CASE WHEN qa_date <> '' THEN qa_date ELSE v_target.qa_date END,
            created_at = CASE WHEN v_bump_order THEN clock_timestamp() ELSE created_at END,
            meta_updated_at = now(), updated_at = now()
        WHERE mac = v_target.mac;
      END IF;
    END;
  END IF;

  RETURN jsonb_build_object(
    'is_new', v_is_new,
    'matched_by_anydesk', v_matched_by_ad,
    'mac', v_target.mac,
    'anydesk_id', v_target.anydesk_id,
    'iot_id', v_target.iot_id,
    'project', v_target.project,
    'software', v_target.software,
    'mac_ics', v_target.mac_ics,
    'imei_sim', v_target.imei_sim,
    'notes', v_target.notes,
    'qa_date', v_target.qa_date,
    'status', v_target.status,
    'last_seen', v_target.last_seen
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.sgl_cleanup_stale_print_jobs()
RETURNS VOID LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  UPDATE public.print_jobs
  SET status = 'failed',
      error_message = 'Hết thời gian chờ Host máy in (quá 10 phút)',
      completed_at = now()
  WHERE status = 'pending'
    AND created_at < now() - interval '10 minutes';

  UPDATE public.print_jobs
  SET status = 'failed',
      error_message = 'Host máy in mất kết nối khi đang in',
      completed_at = now()
  WHERE status = 'printing'
    AND claimed_at < now() - interval '45 seconds';
END;
$$;

CREATE OR REPLACE FUNCTION public.sgl_get_online_print_hosts()
RETURNS JSONB LANGUAGE SQL STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'host_id', h.host_id,
      'host_name', h.host_name,
      'transport', h.transport,
      'printer_label', h.printer_label,
      'owner_username', h.owner_username,
      'last_seen_at', to_char(h.last_seen_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
    ) ORDER BY h.last_seen_at DESC
  ), '[]'::JSONB)
  FROM public.print_hosts h
  WHERE h.is_active = TRUE
    AND h.last_seen_at >= now() - interval '75 seconds';
$$;

CREATE OR REPLACE FUNCTION public.sgl_get_kill_switch_state()
RETURNS JSONB LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_rec RECORD;
  v_enabled BOOLEAN := FALSE;
  v_msg TEXT := '';
  v_by TEXT := '';
  v_at TEXT := '';
BEGIN
  FOR v_rec IN
    SELECT key, value
    FROM public.app_settings
    WHERE key IN (
      'SYSTEM_KILL_SWITCH_ENABLED',
      'SYSTEM_KILL_SWITCH_MESSAGE',
      'SYSTEM_KILL_SWITCH_UPDATED_BY',
      'SYSTEM_KILL_SWITCH_UPDATED_AT'
    )
  LOOP
    IF v_rec.key = 'SYSTEM_KILL_SWITCH_ENABLED' THEN
      v_enabled := lower(trim(coalesce(v_rec.value, ''))) IN ('true', '1', 'yes', 'on');
    ELSIF v_rec.key = 'SYSTEM_KILL_SWITCH_MESSAGE' THEN
      v_msg := trim(coalesce(v_rec.value, ''));
    ELSIF v_rec.key = 'SYSTEM_KILL_SWITCH_UPDATED_BY' THEN
      v_by := trim(coalesce(v_rec.value, ''));
    ELSIF v_rec.key = 'SYSTEM_KILL_SWITCH_UPDATED_AT' THEN
      v_at := trim(coalesce(v_rec.value, ''));
    END IF;
  END LOOP;

  IF v_msg = '' THEN
    v_msg := 'Hệ thống đang tạm ngưng hoạt động theo lệnh Quản trị viên.';
  END IF;

  RETURN jsonb_build_object(
    'enabled', v_enabled,
    'message', v_msg,
    'updated_by', v_by,
    'updated_at', v_at
  );
END;
$$;

-- 6. ENTRY POINT CHÍNH: POST /rest/v1/rpc/sgl_webhook (TƯƠNG THÍCH 100% VỚI WEB, RBAC & ANDROID AGENT)
CREATE OR REPLACE FUNCTION public.sgl_webhook(payload JSONB DEFAULT '{}'::JSONB)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  v_action TEXT := trim(coalesce(payload->>'action', ''));
  v_actor JSONB;
  v_is_authed BOOLEAN := FALSE;
  v_actor_user TEXT := '';
  v_allowed_projs JSONB := '[]'::JSONB;
  v_now_iso TEXT := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_res JSONB;
  v_mac TEXT;
  v_ad TEXT;
  v_old_ad TEXT;
  v_iot TEXT;
  v_proj TEXT;
  v_soft TEXT;
  v_qa_date TEXT;
  v_qa_ev JSONB;
  v_dev public.devices%ROWTYPE;
  v_target_dev public.devices%ROWTYPE;
  v_has_target_dev BOOLEAN := FALSE;
  v_final_mac TEXT;
  v_final_proj TEXT;
  v_task public.tasks%ROWTYPE;
  v_steps TEXT;
  v_safe_err TEXT;
  v_pending JSONB;
  v_macs JSONB;
  v_elem TEXT;
  v_item JSONB;
  v_cnt INTEGER := 0;
  v_qa_cnt INTEGER := 0;
  v_qa_ev_cnt INTEGER := 0;
  v_task_ids JSONB := '[]'::JSONB;
  v_tid TEXT;
  v_base_ts BIGINT;
  v_idx INTEGER := 0;
  v_result_str TEXT;
  v_m TEXT[];
  v_only_missing BOOLEAN;
  v_preserve_ls BOOLEAN;
  v_filter_month TEXT;
  v_has_log BOOLEAN;
  v_since_ts TIMESTAMPTZ;
  v_max_upd TEXT;
  v_since_mac TEXT;
  v_next_mac TEXT;
  v_compact BOOLEAN;
  v_username TEXT;
  v_password TEXT;
  v_old_password TEXT;
  v_new_password TEXT;
  v_full_name TEXT;
  v_role TEXT;
  v_remember BOOLEAN;
  v_raw_tok TEXT;
  v_sess_hash TEXT;
  v_ticket_user TEXT := '';
  v_expires_at TIMESTAMPTZ;
  v_u public.app_users%ROWTYPE;
  v_target_u public.app_users%ROWTYPE;
  v_leg_tok TEXT;
  v_leg_hash TEXT;
  v_pw_ok BOOLEAN := FALSE;
  v_ad_pass TEXT := '';
  v_target_uid BIGINT;
  v_extra_perms JSONB;
  v_revoked_perms JSONB;
  v_allow_projs JSONB;
  v_new_active BOOLEAN;
  v_new_perms TEXT[];
  v_other_admins INTEGER := 0;
  v_filter_actor TEXT;
  v_filter_act TEXT;
  v_is_printer_cfg BOOLEAN := FALSE;
  v_steps_json JSONB;
  v_has_proj_filter BOOLEAN := FALSE;
  v_valid_macs TEXT[] := ARRAY[]::TEXT[];
  v_online_cutoff TEXT := to_char((now() - interval '12 minutes') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_hb_items JSONB;
  v_ret_days INTEGER;
  v_batch_lim INTEGER;
  v_host_id TEXT;
  v_host_name TEXT;
  v_transport TEXT;
  v_printer_label TEXT;
  v_job_id TEXT;
  v_job public.print_jobs%ROWTYPE;
  v_job_ids JSONB := '[]'::JSONB;
  v_pending_cnt INTEGER := 0;
  v_hosts_json JSONB := '[]'::JSONB;
  v_jobs_json JSONB := '[]'::JSONB;
  v_label_type TEXT;
  v_req_host BOOLEAN := TRUE;
  v_claim_next BOOLEAN := TRUE;
  v_success BOOLEAN := FALSE;
  v_err_msg TEXT := '';
  v_rate_key TEXT := '';
  v_retry_sec INTEGER := 0;
  v_num_txt TEXT := '';
  v_tok_name TEXT := '';
  v_tok_scope TEXT := '';
  v_exp_days INTEGER := 0;
  v_legacy_disabled BOOLEAN := FALSE;
  v_admin_bcrypt BOOLEAN := FALSE;
  v_has_v2 BOOLEAN := FALSE;
  v_notes TEXT := '';
  v_has_notes BOOLEAN := FALSE;
  v_clear_notes BOOLEAN := FALSE;
  v_final_notes TEXT := '';
  v_cron_cnt INTEGER := 0;
  v_print_cnt INTEGER := 0;
  v_svc_row public.api_tokens%ROWTYPE;
  v_ks JSONB := public.sgl_get_kill_switch_state();
  v_ks_enabled BOOLEAN := coalesce((v_ks->>'enabled')::BOOLEAN, FALSE);
  v_ks_msg TEXT := coalesce(nullif(trim(v_ks->>'message'), ''), 'Hệ thống đang tạm ngưng hoạt động theo lệnh Quản trị viên.');
  v_is_ks_operator BOOLEAN := FALSE;
  v_ks_new BOOLEAN := FALSE;
  v_ks_raw TEXT := '';
  v_ks_new_msg TEXT := '';
BEGIN
  IF v_action = '' THEN
    RETURN jsonb_build_object(
      'status', 'ok',
      'version', '5.1.0-killswitch',
      'backend', 'supabase',
      'system_enabled', NOT v_ks_enabled,
      'kill_switch', v_ks,
      'message', CASE WHEN v_ks_enabled THEN v_ks_msg ELSE 'SGL Smart Broadcast Supabase API is online' END,
      'timestamp', v_now_iso
    );
  END IF;

  -- PUBLIC LIGHTWEIGHT PROBE: TRANG THAI PHICH CAM HE THONG (CHO WEB LOGIN, APP PC FAIL-CLOSED & ANDROID AGENT)
  IF v_action = 'get_system_status' THEN
    RETURN jsonb_build_object(
      'status', 'ok',
      'system_enabled', NOT v_ks_enabled,
      'kill_switch', v_ks,
      'version', '5.1.0-killswitch',
      'backend', 'supabase',
      'server_time', v_now_iso
    );
  END IF;

  -- LOGIN (KHONG CAN TOKEN TRUOC)
  IF v_action = 'login' THEN
    v_username := lower(trim(coalesce(payload->>'username', '')));
    v_password := coalesce(payload->>'password', '');
    v_remember := coalesce((payload->>'remember')::BOOLEAN, TRUE);

    IF v_username = '' OR v_password = '' THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'INVALID_CREDENTIALS', 'message', 'Vui lòng nhập đầy đủ tên đăng nhập và mật khẩu.');
    END IF;

    v_rate_key := 'user:' || v_username;
    v_retry_sec := public.sgl_check_login_rate_limit(v_rate_key);
    IF v_retry_sec > 0 THEN
      RETURN jsonb_build_object(
        'status', 'error',
        'code', 'RATE_LIMITED',
        'retry_after_seconds', v_retry_sec,
        'message', 'Đăng nhập sai quá nhiều lần. Vui lòng thử lại sau ' || v_retry_sec || ' giây.'
      );
    END IF;

    SELECT * INTO v_u FROM public.app_users WHERE username = v_username LIMIT 1;
    IF NOT FOUND THEN
      v_retry_sec := public.sgl_check_login_rate_limit('user:__unknown__');
      IF v_retry_sec > 0 THEN
        RETURN jsonb_build_object(
          'status', 'error',
          'code', 'RATE_LIMITED',
          'retry_after_seconds', v_retry_sec,
          'message', 'Đăng nhập sai quá nhiều lần. Vui lòng thử lại sau ' || v_retry_sec || ' giây.'
        );
      END IF;
      v_retry_sec := public.sgl_record_login_failure('user:__unknown__', TRUE);
      IF v_retry_sec > 0 THEN
        RETURN jsonb_build_object(
          'status', 'error',
          'code', 'RATE_LIMITED',
          'retry_after_seconds', v_retry_sec,
          'message', 'Đăng nhập sai quá nhiều lần. Vui lòng thử lại sau ' || v_retry_sec || ' giây.'
        );
      END IF;
      RETURN jsonb_build_object('status', 'error', 'code', 'INVALID_CREDENTIALS', 'message', 'Sai tài khoản hoặc mật khẩu bảo mật.');
    END IF;

    v_pw_ok := FALSE;
    IF coalesce(v_u.password_hash, '') LIKE '$2%' THEN
      v_pw_ok := (extensions.crypt(v_password, v_u.password_hash) = v_u.password_hash);
    ELSIF v_username = 'admin' AND coalesce(v_u.password_hash, '') = ''
      AND NOT EXISTS(SELECT 1 FROM public.app_settings WHERE key = 'LEGACY_AUTH_DISABLED' AND lower(trim(value)) IN ('true', '1', 'yes')) THEN
      v_leg_tok := public.sgl_sha256_hex(v_username || ':' || v_password || ':SGL_BROADCAST_AUTH_2026');
      v_leg_hash := public.sgl_sha256_hex(v_leg_tok || ':SGL_SERVER_PEPPER_2026');
      IF v_leg_hash = '9a2ab7e32ba82f927abcd5fa6e9ad5d0db04fbccafee5597153184a5284b32a4' THEN
        v_pw_ok := TRUE;
        UPDATE public.app_users
        SET password_hash = extensions.crypt(v_password, extensions.gen_salt('bf', 10)),
            updated_at = now()
        WHERE id = v_u.id;
      END IF;
    END IF;

    IF NOT v_pw_ok THEN
      v_retry_sec := public.sgl_record_login_failure(v_rate_key, FALSE);
      IF v_retry_sec > 0 THEN
        PERFORM public.sgl_write_audit(
          jsonb_build_object('username', v_username, 'role', coalesce(v_u.role, '')),
          'login_rate_limited',
          v_username,
          jsonb_build_object('retry_after_seconds', v_retry_sec)
        );
        RETURN jsonb_build_object(
          'status', 'error',
          'code', 'RATE_LIMITED',
          'retry_after_seconds', v_retry_sec,
          'message', 'Đăng nhập sai quá nhiều lần. Vui lòng thử lại sau ' || v_retry_sec || ' giây.'
        );
      END IF;
      RETURN jsonb_build_object('status', 'error', 'code', 'INVALID_CREDENTIALS', 'message', 'Sai tài khoản hoặc mật khẩu bảo mật.');
    END IF;

    IF NOT v_u.is_active THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'ACCOUNT_DISABLED', 'message', 'Tài khoản đã bị khóa. Vui lòng liên hệ Quản trị viên.');
    END IF;

    IF v_ks_enabled AND v_u.role <> 'super_admin' THEN
      RETURN jsonb_build_object(
        'status', 'error',
        'code', 'SYSTEM_DISABLED',
        'system_enabled', FALSE,
        'kill_switch', v_ks,
        'message', v_ks_msg
      );
    END IF;

    DELETE FROM public.login_rate_limits WHERE rate_key = v_rate_key;

    v_raw_tok := 'sgl_sess_' || encode(extensions.gen_random_bytes(32), 'hex');
    v_sess_hash := public.sgl_sha256_hex(v_raw_tok || ':SGL_SESSION_PEPPER_2026');
    v_expires_at := CASE WHEN v_remember THEN now() + interval '7 days' ELSE now() + interval '1 day' END;

    DELETE FROM public.app_sessions WHERE expires_at <= now();
    INSERT INTO public.app_sessions(token_hash, user_id, expires_at, last_used_at, user_agent)
    VALUES (v_sess_hash, v_u.id, v_expires_at, now(), left(trim(coalesce(payload->>'user_agent', '')), 255));

    UPDATE public.app_users SET last_login_at = now(), updated_at = now() WHERE id = v_u.id;

    v_new_perms := public.sgl_effective_permissions(v_u.role, v_u.extra_permissions, v_u.revoked_permissions);
    v_actor := jsonb_build_object(
      'authenticated', TRUE,
      'user_id', v_u.id,
      'username', v_u.username,
      'full_name', v_u.full_name,
      'role', v_u.role,
      'permissions', to_jsonb(v_new_perms),
      'extra_permissions', coalesce(v_u.extra_permissions, '[]'::JSONB),
      'revoked_permissions', coalesce(v_u.revoked_permissions, '[]'::JSONB),
      'allowed_projects', coalesce(v_u.allowed_projects, '[]'::JSONB)
    );

    PERFORM public.sgl_write_audit(v_actor, 'login', v_u.username, jsonb_build_object('remember', v_remember));

    IF 'devices.anydesk' = ANY(v_new_perms) THEN
      SELECT coalesce(value, '') INTO v_ad_pass FROM public.app_settings WHERE key = 'DEFAULT_ANYDESK_PASS';
    END IF;

    RETURN jsonb_build_object(
      'status', 'ok',
      'session_token', v_raw_tok,
      'expires_at', to_char(v_expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'default_ad_pass', coalesce(v_ad_pass, ''),
      'system_enabled', NOT v_ks_enabled,
      'kill_switch', v_ks,
      'user', jsonb_build_object(
        'id', v_u.id,
        'username', v_u.username,
        'full_name', v_u.full_name,
        'role', v_u.role,
        'permissions', to_jsonb(v_new_perms),
        'extra_permissions', coalesce(v_u.extra_permissions, '[]'::JSONB),
        'revoked_permissions', coalesce(v_u.revoked_permissions, '[]'::JSONB),
        'allowed_projects', coalesce(v_u.allowed_projects, '[]'::JSONB)
      )
    );
  END IF;

  -- LEGACY BIND V2 AUTH (DA VO HIEU HOA VI LY DO BAO MAT)
  IF v_action = 'bind_v2_auth' THEN
    RETURN jsonb_build_object(
      'status', 'error',
      'code', 'DEPRECATED',
      'message', 'Cơ chế bind_v2_auth cũ đã bị vô hiệu hóa vì lý do bảo mật. Vui lòng tạo Service Token (sgl_svc_...) trong mục Quản lý Tài khoản.'
    );
  END IF;

  -- CHAN TOAN BO TIN HIEU / TAC VU TU ANDROID BOX KHI PHICH CAM HE THONG DANG TAT
  IF v_ks_enabled AND v_action IN ('heartbeat', 'batch_heartbeat', 'claim_task', 'complete_task') THEN
    RETURN jsonb_build_object(
      'status', 'error',
      'code', 'SYSTEM_DISABLED',
      'system_enabled', FALSE,
      'pending_task', NULL,
      'kill_switch', v_ks,
      'message', v_ks_msg
    );
  END IF;

  -- HEARTBEAT (ANDROID BOX AGENT — KHONG CAN DANG NHAP USER, CHAY TRUOC RESOLVE_ACTOR)
  IF v_action = 'heartbeat' THEN
    v_mac := public.sgl_norm_mac(payload->>'mac');
    IF v_mac = '' OR public.sgl_is_placeholder_mac(v_mac) OR v_mac !~ '^[0-9A-F]{12}$' THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'INVALID_MAC', 'message', 'Địa chỉ MAC không hợp lệ (yêu cầu 12 ký tự hex).');
    END IF;
    v_ad := public.sgl_norm_ad(payload->>'anydesk_id');

    PERFORM 1 FROM public.devices d
    WHERE d.mac = v_mac
      AND (v_ad = '' OR v_ad = d.anydesk_id)
      AND (trim(coalesce(payload->>'software', '')) = '' OR trim(coalesce(payload->>'software', '')) = d.software)
      AND (trim(coalesce(payload->>'mac_ics', '')) = '' OR trim(coalesce(payload->>'mac_ics', '')) = d.mac_ics)
      AND (coalesce(payload->>'app_version', '') = '' OR coalesce(payload->>'app_version', '') = d.app_version)
      AND (coalesce(payload->>'storage_mb', '') = '' OR coalesce(payload->>'storage_mb', '') = d.storage_mb)
      AND coalesce(payload->>'current_task', '') = d.task_id
    FOR UPDATE;
    IF FOUND THEN
      UPDATE public.devices
      SET last_seen = v_now_iso,
          status = CASE WHEN lower(status) = 'busy' THEN status ELSE 'online' END,
          updated_at = now()
      WHERE mac = v_mac;
    ELSE
      PERFORM public.sgl_upsert_device(v_mac, v_ad, jsonb_build_object(
        'mac', v_mac,
        'anydesk_id', v_ad,
        'status', 'online',
        'last_seen', v_now_iso,
        'app_version', left(coalesce(payload->>'app_version', ''), 64),
        'storage_mb', left(coalesce(payload->>'storage_mb', ''), 32),
        'task_id', left(coalesce(payload->>'current_task', ''), 128),
        'software', left(trim(coalesce(payload->>'software', '')), 64),
        'mac_ics', left(trim(coalesce(payload->>'mac_ics', '')), 64)
      ));
    END IF;

    v_num_txt := regexp_replace(coalesce(payload->>'ram_mb', ''), '[^0-9.]', '', 'g');
    INSERT INTO public.heartbeats(mac, "timestamp", ram_mb, storage_mb, current_task, app_version, ip)
    VALUES (
      v_mac,
      v_now_iso,
      CASE WHEN v_num_txt ~ '^\d+(\.\d+)?$' THEN v_num_txt::NUMERIC ELSE 0 END,
      CASE WHEN regexp_replace(coalesce(payload->>'storage_mb', ''), '[^0-9.]', '', 'g') ~ '^\d+(\.\d+)?$'
           THEN regexp_replace(coalesce(payload->>'storage_mb', ''), '[^0-9.]', '', 'g')::NUMERIC
           ELSE 0 END,
      left(coalesce(payload->>'current_task', ''), 128),
      left(coalesce(payload->>'app_version', ''), 64),
      left(coalesce(payload->>'ip', ''), 64)
    );

    SELECT * INTO v_task FROM public.tasks WHERE target_mac = v_mac AND status = 'pending' ORDER BY created_at ASC LIMIT 1;
    IF FOUND THEN
      SELECT coalesce(steps_json, '[]') INTO v_steps FROM public.templates WHERE lower(template_name) = lower(v_task.template_name) LIMIT 1;
      v_pending := jsonb_build_object('task_id', v_task.task_id, 'template_name', v_task.template_name, 'steps_json', coalesce(v_steps, '[]'));
    ELSE
      v_pending := NULL;
    END IF;

    RETURN jsonb_build_object('status', 'ok', 'pending_task', v_pending);
  END IF;

  -- BATCH HEARTBEAT (GAS BRIDGE — GOM NHIEU BOX TRONG 1 RPC)
  IF v_action = 'batch_heartbeat' THEN
    v_actor := public.sgl_resolve_actor(payload);
    v_is_authed := coalesce((v_actor->>'authenticated')::BOOLEAN, FALSE);
    IF NOT v_is_authed THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'UNAUTHORIZED', 'message', 'batch_heartbeat yêu cầu xác thực Service Token hoặc service_role.');
    END IF;
    IF NOT public.sgl_actor_has_perm(v_actor, 'settings.manage') AND NOT public.sgl_actor_has_perm(v_actor, 'devices.edit') THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Không có quyền gửi batch_heartbeat.');
    END IF;

    v_hb_items := payload->'items';
    IF jsonb_typeof(v_hb_items) = 'string' THEN v_hb_items := (v_hb_items#>>'{}')::JSONB; END IF;
    IF v_hb_items IS NULL OR jsonb_typeof(v_hb_items) <> 'array' THEN
      RETURN jsonb_build_object('status', 'error', 'message', 'Thiếu danh sách items hợp lệ');
    END IF;

    v_cnt := 0;
    FOR v_item IN SELECT jsonb_array_elements(v_hb_items) LOOP
      EXIT WHEN v_cnt >= 250;
      v_mac := public.sgl_norm_mac(v_item->>'mac');
      IF v_mac = '' OR public.sgl_is_placeholder_mac(v_mac) OR v_mac !~ '^[0-9A-F]{12}$' THEN
        CONTINUE;
      END IF;
      v_ad := public.sgl_norm_ad(v_item->>'anydesk_id');

      PERFORM 1 FROM public.devices d
      WHERE d.mac = v_mac
        AND (v_ad = '' OR v_ad = d.anydesk_id)
        AND (trim(coalesce(v_item->>'software', '')) = '' OR trim(coalesce(v_item->>'software', '')) = d.software)
        AND (trim(coalesce(v_item->>'mac_ics', '')) = '' OR trim(coalesce(v_item->>'mac_ics', '')) = d.mac_ics)
        AND (coalesce(v_item->>'app_version', '') = '' OR coalesce(v_item->>'app_version', '') = d.app_version)
        AND (coalesce(v_item->>'storage_mb', '') = '' OR coalesce(v_item->>'storage_mb', '') = d.storage_mb)
        AND coalesce(v_item->>'current_task', '') = d.task_id
      FOR UPDATE;
      IF FOUND THEN
        UPDATE public.devices
        SET last_seen = v_now_iso,
            status = CASE WHEN lower(status) = 'busy' THEN status ELSE 'online' END,
            updated_at = now()
        WHERE mac = v_mac;
      ELSE
        PERFORM public.sgl_upsert_device(v_mac, v_ad, jsonb_build_object(
          'mac', v_mac,
          'anydesk_id', v_ad,
          'status', 'online',
          'last_seen', v_now_iso,
          'app_version', left(coalesce(v_item->>'app_version', ''), 64),
          'storage_mb', left(coalesce(v_item->>'storage_mb', ''), 32),
          'task_id', left(coalesce(v_item->>'current_task', ''), 128),
          'software', left(trim(coalesce(v_item->>'software', '')), 64),
          'mac_ics', left(trim(coalesce(v_item->>'mac_ics', '')), 64)
        ));
      END IF;

      v_num_txt := regexp_replace(coalesce(v_item->>'ram_mb', ''), '[^0-9.]', '', 'g');
      INSERT INTO public.heartbeats(mac, "timestamp", ram_mb, storage_mb, current_task, app_version, ip)
      VALUES (
        v_mac,
        v_now_iso,
        CASE WHEN v_num_txt ~ '^\d+(\.\d+)?$' THEN v_num_txt::NUMERIC ELSE 0 END,
        CASE WHEN regexp_replace(coalesce(v_item->>'storage_mb', ''), '[^0-9.]', '', 'g') ~ '^\d+(\.\d+)?$'
             THEN regexp_replace(coalesce(v_item->>'storage_mb', ''), '[^0-9.]', '', 'g')::NUMERIC
             ELSE 0 END,
        left(coalesce(v_item->>'current_task', ''), 128),
        left(coalesce(v_item->>'app_version', ''), 64),
        left(coalesce(v_item->>'ip', ''), 64)
      );
      v_cnt := v_cnt + 1;
    END LOOP;

    RETURN jsonb_build_object('status', 'ok', 'processed', v_cnt);
  END IF;

  -- CLAIM TASK (ANDROID BOX AGENT)
  IF v_action = 'claim_task' THEN
    v_tid := trim(coalesce(payload->>'task_id', ''));
    v_mac := public.sgl_norm_mac(payload->>'mac');
    IF v_mac = '' OR public.sgl_is_placeholder_mac(v_mac) OR v_mac !~ '^[0-9A-F]{12}$' THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'INVALID_MAC', 'message', 'Thiếu hoặc sai định dạng mac thiết bị (yêu cầu 12 ký tự hex).');
    END IF;
    IF v_tid <> '' THEN
      SELECT * INTO v_task FROM public.tasks WHERE task_id = v_tid LIMIT 1 FOR UPDATE SKIP LOCKED;
    ELSE
      SELECT * INTO v_task FROM public.tasks WHERE target_mac = v_mac AND status = 'pending' ORDER BY created_at ASC LIMIT 1 FOR UPDATE SKIP LOCKED;
    END IF;
    IF NOT FOUND THEN RETURN jsonb_build_object('status', 'error', 'message', 'Không tìm thấy task'); END IF;
    IF coalesce(upper(v_task.target_mac), '') = '' OR upper(v_task.target_mac) <> v_mac THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Task không thuộc thiết bị này');
    END IF;
    IF lower(v_task.status) <> 'pending' THEN RETURN jsonb_build_object('status', 'already_claimed'); END IF;

    UPDATE public.tasks SET status = 'claimed', claimed_at = v_now_iso WHERE task_id = v_task.task_id;
    UPDATE public.devices SET status = 'busy', task_id = v_task.task_id, last_seen = v_now_iso, meta_updated_at = now(), updated_at = now() WHERE mac = v_task.target_mac;
    RETURN jsonb_build_object('status', 'ok', 'task_id', v_task.task_id);
  END IF;

  -- COMPLETE TASK (ANDROID BOX AGENT)
  IF v_action = 'complete_task' THEN
    v_tid := trim(coalesce(payload->>'task_id', ''));
    v_mac := public.sgl_norm_mac(payload->>'mac');
    IF v_tid = '' THEN RETURN jsonb_build_object('status', 'error', 'message', 'Thiếu task_id'); END IF;
    IF v_mac = '' OR public.sgl_is_placeholder_mac(v_mac) OR v_mac !~ '^[0-9A-F]{12}$' THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'INVALID_MAC', 'message', 'Thiếu hoặc sai định dạng mac thiết bị (yêu cầu 12 ký tự hex).');
    END IF;

    SELECT * INTO v_task FROM public.tasks WHERE task_id = v_tid LIMIT 1 FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('status', 'error', 'message', 'Không tìm thấy task: ' || v_tid); END IF;
    IF coalesce(upper(v_task.target_mac), '') = '' OR upper(v_task.target_mac) <> v_mac THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Task không thuộc thiết bị này');
    END IF;
    IF lower(coalesce(v_task.status, '')) NOT IN ('pending', 'claimed') THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'INVALID_STATE', 'message', 'Task đã kết thúc trước đó: ' || coalesce(v_task.status, ''));
    END IF;

    v_result_str := left(CASE WHEN jsonb_typeof(payload->'result') IN ('object', 'array') THEN (payload->'result')::TEXT ELSE coalesce(payload->>'result', '') END, 16000);
    UPDATE public.tasks
    SET status = CASE WHEN lower(coalesce(payload->>'success', 'false')) IN ('true', '1') THEN 'completed' ELSE 'failed' END,
        completed_at = v_now_iso,
        result = v_result_str
    WHERE task_id = v_task.task_id;

    v_m := regexp_match(v_result_str, 'mac_ics=([a-fA-F0-9]{12,24})', 'i');
    UPDATE public.devices
    SET status = 'online',
        task_id = '',
        last_seen = v_now_iso,
        mac_ics = left(coalesce(nullif(trim(coalesce(payload->>'mac_ics', '')), ''), CASE WHEN v_m IS NOT NULL THEN v_m[1] ELSE mac_ics END), 64),
        software = left(coalesce(nullif(trim(coalesce(payload->>'software', '')), ''), software), 64),
        meta_updated_at = now(), updated_at = now()
    WHERE mac = v_task.target_mac;
    RETURN jsonb_build_object('status', 'ok');
  END IF;

  -- VERIFY PRINT TICKET (90S SINGLE-SCOPE TICKET FOR REMOTE PRINT SERVER)
  IF v_action = 'verify_print_ticket' THEN
    IF v_ks_enabled THEN
      RETURN jsonb_build_object(
        'status', 'error',
        'code', 'SYSTEM_DISABLED',
        'allowed', FALSE,
        'system_enabled', FALSE,
        'kill_switch', v_ks,
        'message', v_ks_msg
      );
    END IF;
    v_raw_tok := trim(coalesce(payload->>'print_ticket', ''));
    IF v_raw_tok NOT LIKE 'sgl_prtk_%' THEN
      RETURN jsonb_build_object(
        'status', 'error',
        'code', 'UNAUTHORIZED',
        'allowed', FALSE,
        'message', 'Print ticket không hợp lệ.'
      );
    END IF;
    v_sess_hash := public.sgl_sha256_hex(v_raw_tok || ':SGL_PRINT_TICKET_PEPPER_2026');
    SELECT username INTO v_ticket_user
    FROM public.print_tickets
    WHERE token_hash = v_sess_hash
      AND expires_at > now()
    LIMIT 1;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'status', 'ok',
        'allowed', TRUE,
        'username', coalesce(v_ticket_user, '')
      );
    END IF;
    RETURN jsonb_build_object(
      'status', 'error',
      'code', 'UNAUTHORIZED',
      'allowed', FALSE,
      'message', 'Print ticket hết hạn hoặc không tồn tại.'
    );
  END IF;

  -- GIAI MA PHIEN / NGUOI DUNG HIEN TAI
  v_actor := public.sgl_resolve_actor(payload);
  v_is_authed := coalesce((v_actor->>'authenticated')::BOOLEAN, FALSE);
  v_actor_user := coalesce(v_actor->>'username', '');
  v_allowed_projs := coalesce(v_actor->'allowed_projects', '[]'::JSONB);
  v_has_proj_filter := (jsonb_typeof(v_allowed_projs) = 'array' AND jsonb_array_length(v_allowed_projs) > 0);
  v_is_ks_operator := v_is_authed AND (
    coalesce(v_actor->>'role', '') = 'super_admin'
    OR (coalesce(v_actor->>'role', '') = 'service' AND coalesce(v_actor->>'service_scope', '') = 'full_service')
  );

  -- LOGOUT
  IF v_action = 'logout' THEN
    v_raw_tok := coalesce(nullif(trim(coalesce(payload->>'session_token', '')), ''), trim(coalesce(payload->>'auth_token', '')));
    IF v_raw_tok LIKE 'sgl_sess_%' THEN
      DELETE FROM public.app_sessions WHERE token_hash = public.sgl_sha256_hex(v_raw_tok || ':SGL_SESSION_PEPPER_2026');
    END IF;
    IF v_is_authed THEN
      PERFORM public.sgl_write_audit(v_actor, 'logout', v_actor_user, '{}'::JSONB);
    END IF;
    RETURN jsonb_build_object('status', 'ok', 'logged_out', true);
  END IF;

  -- KHI PHICH CAM HE THONG DANG TAT: CHI CHO PHEP SUPER_ADMIN HOAC FULL_SERVICE TOKEN THAO TAC
  IF v_ks_enabled AND NOT v_is_ks_operator THEN
    RETURN jsonb_build_object(
      'status', 'error',
      'code', 'SYSTEM_DISABLED',
      'system_enabled', FALSE,
      'kill_switch', v_ks,
      'message', v_ks_msg
    );
  END IF;

  -- REGISTER DEVICE (HO TRO CA ANDROID BOX AGENT LAN USER WEB CO QUYEN devices.edit)
  IF v_action = 'register_device' THEN
    v_mac := public.sgl_norm_mac(payload->>'mac');
    v_ad := public.sgl_norm_ad(payload->>'anydesk_id');
    IF v_mac = '' AND v_ad = '' THEN RETURN jsonb_build_object('status', 'error', 'message', 'Thiếu mac hoặc anydesk_id'); END IF;
    IF v_mac = '' AND v_ad <> '' THEN v_mac := 'CHUA_MAC_' || v_ad; END IF;

    IF NOT v_is_authed THEN
      IF public.sgl_is_placeholder_mac(v_mac) OR v_mac !~ '^[0-9A-F]{12}$' THEN
        RETURN jsonb_build_object('status', 'error', 'code', 'UNAUTHORIZED', 'message', 'Từ chối truy cập: Vui lòng đăng nhập lại hệ thống.');
      END IF;
      payload := payload - 'project' - 'iot_id' - 'imei_sim' - 'notes' - 'qa_date';
    ELSE
      IF NOT public.sgl_actor_has_perm(v_actor, 'devices.edit') THEN
        RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không có quyền thêm hoặc sửa thông tin thiết bị.');
      END IF;
      v_proj := coalesce(nullif(trim(coalesce(payload->>'project', '')), ''), 'Kho thiết bị');
      IF NOT public.sgl_project_allowed(v_allowed_projs, v_proj) THEN
        RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Tài khoản của bạn không được phép thao tác trên dự án: ' || v_proj);
      END IF;
      SELECT * INTO v_dev FROM public.devices
      WHERE (NOT public.sgl_is_placeholder_mac(v_mac) AND mac = v_mac)
         OR (v_ad <> '' AND (anydesk_id = v_ad OR mac = 'CHUA_MAC_' || v_ad OR mac = 'BOX_' || v_ad))
      LIMIT 1;
      IF FOUND AND NOT public.sgl_project_allowed(v_allowed_projs, v_dev.project) THEN
        RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Thiết bị thuộc dự án ngoài phạm vi quyền của bạn.');
      END IF;
    END IF;

    v_preserve_ls := v_is_authed OR lower(trim(coalesce(payload->>'preserve_last_seen', ''))) IN ('true', '1', 'yes');

    v_res := public.sgl_upsert_device(v_mac, v_ad, jsonb_build_object(
      'mac', v_mac,
      'anydesk_id', v_ad,
      'status', CASE
        WHEN v_preserve_ls THEN trim(coalesce(payload->>'status', ''))
        ELSE coalesce(nullif(trim(coalesce(payload->>'status', '')), ''), CASE WHEN public.sgl_is_placeholder_mac(v_mac) THEN 'offline' ELSE 'online' END)
      END,
      'last_seen', CASE
        WHEN v_preserve_ls OR public.sgl_is_placeholder_mac(v_mac) THEN ''
        ELSE v_now_iso
      END,
      'project', coalesce(payload->>'project', ''),
      'software', coalesce(payload->>'software', ''),
      'mac_ics', coalesce(payload->>'mac_ics', ''),
      'iot_id', coalesce(payload->>'iot_id', ''),
      'imei_sim', coalesce(payload->>'imei_sim', ''),
      'app_version', coalesce(payload->>'app_version', ''),
      'storage_mb', coalesce(payload->>'storage_mb', ''),
      'notes', coalesce(payload->>'notes', ''),
      'qa_date', coalesce(payload->>'qa_date', ''),
      '_allowAutoQaStamp', v_is_authed,
      '_forceQaDate', (v_is_authed AND trim(coalesce(payload->>'qa_date', '')) <> ''),
      '_bumpOrder', v_is_authed,
      '_allowOverwriteAnydesk', v_is_authed
    ));

    v_qa_ev := NULL;
    IF v_is_authed THEN
      v_qa_ev := public.sgl_record_qa_event(
        coalesce(nullif(v_res->>'anydesk_id', ''), v_ad),
        v_res->>'mac',
        coalesce(v_res->>'iot_id', ''),
        coalesce(v_res->>'project', ''),
        coalesce(payload->>'qa_date', ''),
        'register_device',
        coalesce(v_res->>'notes', ''),
        v_actor_user
      );
      IF v_qa_ev->>'action' = 'created' AND coalesce(v_qa_ev->>'qa_date', '') <> '' THEN
        UPDATE public.devices SET qa_date = v_qa_ev->>'qa_date', meta_updated_at = now(), updated_at = now() WHERE mac = v_res->>'mac';
        v_res := jsonb_set(v_res, '{qa_date}', to_jsonb(v_qa_ev->>'qa_date'));
      END IF;
      PERFORM public.sgl_write_audit(v_actor, 'register_device', coalesce(v_res->>'mac', v_mac), jsonb_build_object(
        'anydesk_id', coalesce(v_res->>'anydesk_id', v_ad),
        'project', coalesce(v_res->>'project', ''),
        'iot_id', coalesce(v_res->>'iot_id', '')
      ));
    END IF;

    RETURN v_res || jsonb_build_object('status', 'ok', 'qa_event', v_qa_ev, 'device_status', v_res->>'status');
  END IF;

  -- TAT CA CAC ACTION CON LAI DEU BAT BUOC PHAI DANG NHAP
  IF NOT v_is_authed THEN
    RETURN jsonb_build_object(
      'status', 'error',
      'code', 'UNAUTHORIZED',
      'message', 'Từ chối truy cập: Phiên đăng nhập không hợp lệ hoặc đã hết hạn.'
    );
  END IF;

  -- VERIFY AUTH / GET ME
  IF v_action IN ('verify_auth', 'get_me') THEN
    IF public.sgl_actor_has_perm(v_actor, 'devices.anydesk') THEN
      SELECT coalesce(value, '') INTO v_ad_pass FROM public.app_settings WHERE key = 'DEFAULT_ANYDESK_PASS';
    END IF;
    RETURN jsonb_build_object(
      'status', 'ok',
      'authenticated', TRUE,
      'version', '5.1.0-killswitch',
      'backend', 'supabase',
      'default_ad_pass', coalesce(v_ad_pass, ''),
      'system_enabled', NOT v_ks_enabled,
      'kill_switch', v_ks,
      'user', jsonb_build_object(
        'id', (v_actor->>'user_id')::BIGINT,
        'username', v_actor->>'username',
        'full_name', v_actor->>'full_name',
        'role', v_actor->>'role',
        'service_scope', coalesce(v_actor->>'service_scope', ''),
        'permissions', v_actor->'permissions',
        'extra_permissions', v_actor->'extra_permissions',
        'revoked_permissions', v_actor->'revoked_permissions',
        'allowed_projects', v_allowed_projs,
        'is_service', coalesce((v_actor->>'is_service')::BOOLEAN, FALSE)
      )
    );
  END IF;

  -- ISSUE PRINT TICKET (90S SINGLE-SCOPE, NEVER EXPOSE sgl_sess_ TO REMOTE TUNNEL)
  IF v_action = 'issue_print_ticket' THEN
    IF NOT public.sgl_actor_has_perm(v_actor, 'devices.print') THEN
      RETURN jsonb_build_object(
        'status', 'error',
        'code', 'FORBIDDEN',
        'message', 'Bạn không có quyền cấp vé in tem (devices.print).'
      );
    END IF;
    DELETE FROM public.print_tickets WHERE expires_at <= now();
    v_raw_tok := 'sgl_prtk_' || encode(extensions.gen_random_bytes(32), 'hex');
    v_sess_hash := public.sgl_sha256_hex(v_raw_tok || ':SGL_PRINT_TICKET_PEPPER_2026');
    INSERT INTO public.print_tickets(token_hash, username, expires_at)
    VALUES (v_sess_hash, coalesce(v_actor_user, ''), now() + interval '90 seconds');
    RETURN jsonb_build_object(
      'status', 'ok',
      'print_ticket', v_raw_tok,
      'expires_in_seconds', 90
    );
  END IF;

  -- CHANGE PASSWORD (MOI USER TU DOI MAT KHAU CUA CHINH MINH)
  IF v_action = 'change_password' THEN
    IF coalesce((v_actor->>'user_id')::BIGINT, 0) <= 0 THEN
      RETURN jsonb_build_object('status', 'error', 'message', 'Tài khoản hệ thống không hỗ trợ đổi mật khẩu qua API này.');
    END IF;
    v_old_password := coalesce(payload->>'old_password', '');
    v_new_password := coalesce(payload->>'new_password', '');

    SELECT * INTO v_u FROM public.app_users WHERE id = (v_actor->>'user_id')::BIGINT LIMIT 1;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('status', 'error', 'message', 'Không tìm thấy tài khoản.');
    END IF;

    IF length(v_new_password) < (CASE WHEN v_u.role = 'super_admin' THEN 10 ELSE 8 END) THEN
      RETURN jsonb_build_object(
        'status', 'error',
        'message', 'Mật khẩu mới phải có ít nhất ' || (CASE WHEN v_u.role = 'super_admin' THEN 10 ELSE 8 END) || ' ký tự.'
      );
    END IF;

    v_pw_ok := FALSE;
    IF coalesce(v_u.password_hash, '') LIKE '$2%' THEN
      v_pw_ok := (extensions.crypt(v_old_password, v_u.password_hash) = v_u.password_hash);
    ELSIF v_u.username = 'admin' AND coalesce(v_u.password_hash, '') = ''
      AND NOT EXISTS(SELECT 1 FROM public.app_settings WHERE key = 'LEGACY_AUTH_DISABLED' AND lower(trim(value)) IN ('true', '1', 'yes')) THEN
      v_leg_tok := public.sgl_sha256_hex('admin:' || v_old_password || ':SGL_BROADCAST_AUTH_2026');
      v_leg_hash := public.sgl_sha256_hex(v_leg_tok || ':SGL_SERVER_PEPPER_2026');
      v_pw_ok := (v_leg_hash = '9a2ab7e32ba82f927abcd5fa6e9ad5d0db04fbccafee5597153184a5284b32a4');
    END IF;
    IF NOT v_pw_ok THEN
      RETURN jsonb_build_object('status', 'error', 'message', 'Mật khẩu hiện tại không chính xác.');
    END IF;

    UPDATE public.app_users
    SET password_hash = extensions.crypt(v_new_password, extensions.gen_salt('bf', 10)),
        updated_at = now()
    WHERE id = v_u.id;

    v_raw_tok := coalesce(nullif(trim(coalesce(payload->>'session_token', '')), ''), trim(coalesce(payload->>'auth_token', '')));
    v_sess_hash := CASE WHEN v_raw_tok LIKE 'sgl_sess_%' THEN public.sgl_sha256_hex(v_raw_tok || ':SGL_SESSION_PEPPER_2026') ELSE '' END;
    DELETE FROM public.app_sessions WHERE user_id = v_u.id AND (v_sess_hash = '' OR token_hash <> v_sess_hash);

    PERFORM public.sgl_write_audit(v_actor, 'change_password', v_u.username, '{}'::JSONB);
    RETURN jsonb_build_object('status', 'ok', 'message', 'Đã đổi mật khẩu thành công.');
  END IF;

  -- SYSTEM SETTINGS (DEFAULT ANYDESK PASS...)
  IF v_action = 'get_system_settings' THEN
    IF NOT public.sgl_actor_has_perm(v_actor, 'settings.manage') THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không có quyền xem cấu hình hệ thống.');
    END IF;
    SELECT coalesce(value, '') INTO v_ad_pass FROM public.app_settings WHERE key = 'DEFAULT_ANYDESK_PASS';
    RETURN jsonb_build_object('status', 'ok', 'default_ad_pass', coalesce(v_ad_pass, ''));
  END IF;

  IF v_action = 'save_system_settings' THEN
    IF NOT public.sgl_actor_has_perm(v_actor, 'settings.manage') THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không có quyền thay đổi cấu hình hệ thống.');
    END IF;
    IF payload ? 'default_ad_pass' THEN
      v_ad_pass := trim(coalesce(payload->>'default_ad_pass', ''));
      INSERT INTO public.app_settings(key, value, updated_at)
      VALUES ('DEFAULT_ANYDESK_PASS', v_ad_pass, now())
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();
      PERFORM public.sgl_write_audit(v_actor, 'save_system_settings', 'DEFAULT_ANYDESK_PASS', jsonb_build_object('updated', true));
    END IF;
    RETURN jsonb_build_object('status', 'ok', 'message', 'Đã lưu cấu hình hệ thống lên Supabase.');
  END IF;

  -- PHICH CAM HE THONG (MASTER KILL SWITCH — CHI SUPER_ADMIN HOAC FULL_SERVICE TOKEN)
  IF v_action = 'set_system_kill_switch' THEN
    IF NOT v_is_ks_operator THEN
      RETURN jsonb_build_object(
        'status', 'error',
        'code', 'FORBIDDEN',
        'message', 'Chỉ Quản trị tối cao (super_admin) hoặc Service Token full_service mới được phép bật/tắt phích cắm hệ thống.'
      );
    END IF;

    v_ks_raw := lower(trim(coalesce(payload->>'enabled', '')));
    IF v_ks_raw IN ('true', '1', 'yes', 'on') THEN
      v_ks_new := TRUE;
    ELSIF v_ks_raw IN ('false', '0', 'no', 'off') THEN
      v_ks_new := FALSE;
    ELSE
      RETURN jsonb_build_object('status', 'error', 'message', 'Tham số enabled không hợp lệ (true/false).');
    END IF;

    v_ks_new_msg := left(trim(coalesce(payload->>'message', '')), 300);
    IF v_ks_new_msg = '' THEN
      v_ks_new_msg := v_ks_msg;
    END IF;

    INSERT INTO public.app_settings(key, value, updated_at)
    VALUES
      ('SYSTEM_KILL_SWITCH_ENABLED', CASE WHEN v_ks_new THEN 'true' ELSE 'false' END, now()),
      ('SYSTEM_KILL_SWITCH_MESSAGE', v_ks_new_msg, now()),
      ('SYSTEM_KILL_SWITCH_UPDATED_BY', v_actor_user, now()),
      ('SYSTEM_KILL_SWITCH_UPDATED_AT', v_now_iso, now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();

    v_cnt := 0;
    IF v_ks_new THEN
      v_raw_tok := coalesce(nullif(trim(coalesce(payload->>'session_token', '')), ''), trim(coalesce(payload->>'auth_token', '')));
      v_sess_hash := CASE WHEN v_raw_tok LIKE 'sgl_sess_%' THEN public.sgl_sha256_hex(v_raw_tok || ':SGL_SESSION_PEPPER_2026') ELSE '' END;
      DELETE FROM public.app_sessions
      WHERE v_sess_hash = '' OR token_hash <> v_sess_hash;
      GET DIAGNOSTICS v_cnt = ROW_COUNT;

      UPDATE public.print_hosts SET is_active = FALSE WHERE is_active = TRUE;
    END IF;

    v_ks := public.sgl_get_kill_switch_state();
    PERFORM public.sgl_write_audit(
      v_actor,
      'set_system_kill_switch',
      'system',
      jsonb_build_object('enabled', v_ks_new, 'message', v_ks_new_msg, 'kicked_sessions', v_cnt)
    );

    RETURN jsonb_build_object(
      'status', 'ok',
      'system_enabled', NOT v_ks_new,
      'kill_switch', v_ks,
      'kicked_sessions', v_cnt,
      'message', CASE
        WHEN v_ks_new THEN '🔌 Đã NGẮT PHÍCH CẮM toàn bộ hệ thống (đã đăng xuất ' || v_cnt || ' phiên đang hoạt động).'
        ELSE '⚡ Đã BẬT LẠI toàn bộ hệ thống hoạt động bình thường.'
      END
    );
  END IF;

  -- USER & PERMISSION MANAGEMENT (YEU CAU users.manage)
  IF v_action = 'list_users' THEN
    IF NOT public.sgl_actor_has_perm(v_actor, 'users.manage') THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không có quyền quản lý tài khoản.');
    END IF;
    SELECT coalesce(jsonb_agg(
      jsonb_build_object(
        'id', u.id,
        'username', u.username,
        'full_name', u.full_name,
        'role', u.role,
        'extra_permissions', coalesce(u.extra_permissions, '[]'::JSONB),
        'revoked_permissions', coalesce(u.revoked_permissions, '[]'::JSONB),
        'effective_permissions', to_jsonb(public.sgl_effective_permissions(u.role, u.extra_permissions, u.revoked_permissions)),
        'allowed_projects', coalesce(u.allowed_projects, '[]'::JSONB),
        'is_active', u.is_active,
        'created_by', u.created_by,
        'last_login_at', CASE WHEN u.last_login_at IS NOT NULL THEN to_char(u.last_login_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') ELSE '' END,
        'created_at', to_char(u.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
        'active_sessions', (SELECT count(*) FROM public.app_sessions s WHERE s.user_id = u.id AND s.expires_at > now())
      ) ORDER BY (CASE u.role WHEN 'super_admin' THEN 1 WHEN 'technician' THEN 2 ELSE 3 END), u.username ASC
    ), '[]'::JSONB) INTO v_res
    FROM public.app_users u;

    RETURN jsonb_build_object(
      'status', 'ok',
      'users', v_res,
      'all_permissions', to_jsonb(public.sgl_all_permissions()),
      'role_definitions', jsonb_build_object(
        'super_admin', to_jsonb(public.sgl_role_permissions('super_admin')),
        'technician', to_jsonb(public.sgl_role_permissions('technician')),
        'viewer', to_jsonb(public.sgl_role_permissions('viewer'))
      )
    );
  END IF;

  IF v_action = 'create_user' THEN
    IF NOT public.sgl_actor_has_perm(v_actor, 'users.manage') THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không có quyền tạo tài khoản.');
    END IF;
    v_username := lower(trim(coalesce(payload->>'username', '')));
    v_full_name := trim(coalesce(payload->>'full_name', ''));
    v_password := coalesce(payload->>'password', '');
    v_role := lower(trim(coalesce(payload->>'role', 'viewer')));
    v_extra_perms := CASE WHEN jsonb_typeof(payload->'extra_permissions') = 'array' THEN payload->'extra_permissions' ELSE '[]'::JSONB END;
    v_revoked_perms := CASE WHEN jsonb_typeof(payload->'revoked_permissions') = 'array' THEN payload->'revoked_permissions' ELSE '[]'::JSONB END;
    v_allow_projs := CASE WHEN jsonb_typeof(payload->'allowed_projects') = 'array' THEN payload->'allowed_projects' ELSE '[]'::JSONB END;
    v_new_active := coalesce((payload->>'is_active')::BOOLEAN, TRUE);

    IF v_username !~ '^[a-z0-9._-]{3,32}$' THEN
      RETURN jsonb_build_object('status', 'error', 'message', 'Tên đăng nhập phải từ 3–32 ký tự (chữ thường, số, dấu chấm, gạch dưới, gạch ngang).');
    END IF;
    IF v_role NOT IN ('super_admin', 'technician', 'viewer') THEN
      RETURN jsonb_build_object('status', 'error', 'message', 'Vai trò không hợp lệ (chỉ hỗ trợ super_admin, technician, viewer).');
    END IF;
    IF v_role = 'super_admin'
       AND coalesce(v_actor->>'role', '') <> 'super_admin'
       AND NOT (coalesce(v_actor->>'role', '') = 'service' AND coalesce(v_actor->>'service_scope', '') = 'full_service') THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Chỉ Quản trị tối cao (super_admin) hoặc Service Token full_service mới được phép tạo tài khoản super_admin.');
    END IF;
    IF length(v_password) < (CASE WHEN v_role = 'super_admin' THEN 10 ELSE 8 END) THEN
      RETURN jsonb_build_object(
        'status', 'error',
        'message', 'Mật khẩu phải có ít nhất ' || (CASE WHEN v_role = 'super_admin' THEN 10 ELSE 8 END) || ' ký tự.'
      );
    END IF;
    IF EXISTS(SELECT 1 FROM public.app_users WHERE username = v_username) THEN
      RETURN jsonb_build_object('status', 'error', 'message', 'Tên đăng nhập "' || v_username || '" đã tồn tại.');
    END IF;

    INSERT INTO public.app_users(username, full_name, password_hash, role, extra_permissions, revoked_permissions, allowed_projects, is_active, created_by)
    VALUES (
      v_username,
      coalesce(nullif(v_full_name, ''), v_username),
      extensions.crypt(v_password, extensions.gen_salt('bf', 10)),
      v_role,
      v_extra_perms,
      v_revoked_perms,
      v_allow_projs,
      v_new_active,
      v_actor_user
    )
    RETURNING * INTO v_u;

    PERFORM public.sgl_write_audit(v_actor, 'create_user', v_u.username, jsonb_build_object('role', v_u.role, 'is_active', v_u.is_active));
    RETURN jsonb_build_object(
      'status', 'ok',
      'message', 'Đã tạo tài khoản "' || v_u.username || '" thành công.',
      'user', jsonb_build_object(
        'id', v_u.id,
        'username', v_u.username,
        'full_name', v_u.full_name,
        'role', v_u.role,
        'is_active', v_u.is_active,
        'effective_permissions', to_jsonb(public.sgl_effective_permissions(v_u.role, v_u.extra_permissions, v_u.revoked_permissions))
      )
    );
  END IF;

  IF v_action = 'update_user' THEN
    IF NOT public.sgl_actor_has_perm(v_actor, 'users.manage') THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không có quyền chỉnh sửa tài khoản.');
    END IF;
    v_target_uid := NULLIF(trim(coalesce(payload->>'user_id', '')), '')::BIGINT;
    v_username := lower(trim(coalesce(payload->>'username', '')));
    IF v_target_uid IS NOT NULL THEN
      SELECT * INTO v_target_u FROM public.app_users WHERE id = v_target_uid LIMIT 1;
    ELSIF v_username <> '' THEN
      SELECT * INTO v_target_u FROM public.app_users WHERE username = v_username LIMIT 1;
    END IF;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('status', 'error', 'message', 'Không tìm thấy tài khoản cần cập nhật.');
    END IF;

    v_full_name := CASE WHEN payload ? 'full_name' THEN trim(coalesce(payload->>'full_name', '')) ELSE v_target_u.full_name END;
    v_role := CASE WHEN payload ? 'role' THEN lower(trim(coalesce(payload->>'role', ''))) ELSE v_target_u.role END;
    v_extra_perms := CASE WHEN payload ? 'extra_permissions' AND jsonb_typeof(payload->'extra_permissions') = 'array' THEN payload->'extra_permissions' ELSE v_target_u.extra_permissions END;
    v_revoked_perms := CASE WHEN payload ? 'revoked_permissions' AND jsonb_typeof(payload->'revoked_permissions') = 'array' THEN payload->'revoked_permissions' ELSE v_target_u.revoked_permissions END;
    v_allow_projs := CASE WHEN payload ? 'allowed_projects' AND jsonb_typeof(payload->'allowed_projects') = 'array' THEN payload->'allowed_projects' ELSE v_target_u.allowed_projects END;
    v_new_active := CASE WHEN payload ? 'is_active' THEN coalesce((payload->>'is_active')::BOOLEAN, TRUE) ELSE v_target_u.is_active END;

    IF v_role NOT IN ('super_admin', 'technician', 'viewer') THEN
      RETURN jsonb_build_object('status', 'error', 'message', 'Vai trò không hợp lệ.');
    END IF;
    IF (v_role = 'super_admin' OR v_target_u.role = 'super_admin')
       AND coalesce(v_actor->>'role', '') <> 'super_admin'
       AND NOT (coalesce(v_actor->>'role', '') = 'service' AND coalesce(v_actor->>'service_scope', '') = 'full_service') THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Chỉ Quản trị tối cao (super_admin) hoặc Service Token full_service mới được phép chỉnh sửa hoặc nâng quyền super_admin.');
    END IF;

    -- Chong tu khoa chinh minh
    IF coalesce((v_actor->>'user_id')::BIGINT, -1) = v_target_u.id AND NOT v_new_active THEN
      RETURN jsonb_build_object('status', 'error', 'message', 'Không thể tự khóa tài khoản đang đăng nhập.');
    END IF;

    -- Chong mat quyen quan tri cao nhat cuoi cung (Anti-lockout)
    v_new_perms := public.sgl_effective_permissions(v_role, v_extra_perms, v_revoked_perms);
    IF v_target_u.role = 'super_admin' AND v_target_u.is_active THEN
      IF NOT (v_new_active AND v_role = 'super_admin' AND ('users.manage' = ANY(v_new_perms))) THEN
        SELECT count(*) INTO v_other_admins
        FROM public.app_users u
        WHERE u.id <> v_target_u.id
          AND u.is_active = TRUE
          AND u.role = 'super_admin'
          AND ('users.manage' = ANY(public.sgl_effective_permissions(u.role, u.extra_permissions, u.revoked_permissions)));
        IF v_other_admins = 0 THEN
          RETURN jsonb_build_object('status', 'error', 'message', 'Không thể hạ quyền hoặc khóa Quản trị tối cao (super_admin) đang hoạt động cuối cùng.');
        END IF;
      END IF;
    END IF;

    UPDATE public.app_users
    SET full_name = coalesce(nullif(v_full_name, ''), v_target_u.username),
        role = v_role,
        extra_permissions = v_extra_perms,
        revoked_permissions = v_revoked_perms,
        allowed_projects = v_allow_projs,
        is_active = v_new_active,
        updated_at = now()
    WHERE id = v_target_u.id;

    IF NOT v_new_active THEN
      DELETE FROM public.app_sessions WHERE user_id = v_target_u.id;
    END IF;

    PERFORM public.sgl_write_audit(v_actor, 'update_user', v_target_u.username, jsonb_build_object(
      'role', v_role,
      'is_active', v_new_active,
      'extra_permissions', v_extra_perms,
      'revoked_permissions', v_revoked_perms,
      'allowed_projects', v_allow_projs
    ));
    RETURN jsonb_build_object('status', 'ok', 'message', 'Đã cập nhật phân quyền cho tài khoản "' || v_target_u.username || '".');
  END IF;

  IF v_action = 'reset_user_password' THEN
    IF NOT public.sgl_actor_has_perm(v_actor, 'users.manage') THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không có quyền đặt lại mật khẩu tài khoản khác.');
    END IF;
    v_target_uid := NULLIF(trim(coalesce(payload->>'user_id', '')), '')::BIGINT;
    v_new_password := coalesce(payload->>'new_password', '');
    IF v_target_uid IS NULL THEN RETURN jsonb_build_object('status', 'error', 'message', 'Thiếu user_id'); END IF;

    SELECT * INTO v_target_u FROM public.app_users WHERE id = v_target_uid LIMIT 1;
    IF NOT FOUND THEN RETURN jsonb_build_object('status', 'error', 'message', 'Không tìm thấy tài khoản.'); END IF;
    IF v_target_u.role = 'super_admin' AND NOT v_is_ks_operator THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Chỉ Quản trị tối cao (super_admin) hoặc Service Token full_service mới được phép đặt lại mật khẩu của super_admin.');
    END IF;

    IF length(v_new_password) < (CASE WHEN v_target_u.role = 'super_admin' THEN 10 ELSE 8 END) THEN
      RETURN jsonb_build_object(
        'status', 'error',
        'message', 'Mật khẩu mới phải có ít nhất ' || (CASE WHEN v_target_u.role = 'super_admin' THEN 10 ELSE 8 END) || ' ký tự.'
      );
    END IF;

    UPDATE public.app_users
    SET password_hash = extensions.crypt(v_new_password, extensions.gen_salt('bf', 10)),
        updated_at = now()
    WHERE id = v_target_u.id;
    DELETE FROM public.app_sessions WHERE user_id = v_target_u.id;

    PERFORM public.sgl_write_audit(v_actor, 'reset_user_password', v_target_u.username, '{}'::JSONB);
    RETURN jsonb_build_object('status', 'ok', 'message', 'Đã đặt lại mật khẩu và đăng xuất các phiên cũ của "' || v_target_u.username || '".');
  END IF;

  IF v_action = 'delete_user' THEN
    IF NOT public.sgl_actor_has_perm(v_actor, 'users.manage') THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không có quyền xóa tài khoản.');
    END IF;
    v_target_uid := NULLIF(trim(coalesce(payload->>'user_id', '')), '')::BIGINT;
    IF v_target_uid IS NULL THEN RETURN jsonb_build_object('status', 'error', 'message', 'Thiếu user_id'); END IF;

    SELECT * INTO v_target_u FROM public.app_users WHERE id = v_target_uid LIMIT 1;
    IF NOT FOUND THEN RETURN jsonb_build_object('status', 'error', 'message', 'Không tìm thấy tài khoản.'); END IF;
    IF v_target_u.role = 'super_admin' AND NOT v_is_ks_operator THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Chỉ Quản trị tối cao (super_admin) hoặc Service Token full_service mới được phép xóa tài khoản super_admin.');
    END IF;
    IF v_target_u.username = 'admin' THEN
      RETURN jsonb_build_object('status', 'error', 'message', 'Không thể xóa tài khoản gốc "admin".');
    END IF;
    IF coalesce((v_actor->>'user_id')::BIGINT, -1) = v_target_u.id THEN
      RETURN jsonb_build_object('status', 'error', 'message', 'Không thể tự xóa tài khoản đang đăng nhập.');
    END IF;
    IF v_target_u.role = 'super_admin' AND v_target_u.is_active THEN
      SELECT count(*) INTO v_other_admins
      FROM public.app_users u
      WHERE u.id <> v_target_u.id
        AND u.is_active = TRUE
        AND u.role = 'super_admin'
        AND ('users.manage' = ANY(public.sgl_effective_permissions(u.role, u.extra_permissions, u.revoked_permissions)));
      IF v_other_admins = 0 THEN
        RETURN jsonb_build_object('status', 'error', 'message', 'Không thể xóa Quản trị tối cao cuối cùng.');
      END IF;
    END IF;

    DELETE FROM public.app_users WHERE id = v_target_u.id;
    PERFORM public.sgl_write_audit(v_actor, 'delete_user', v_target_u.username, jsonb_build_object('role', v_target_u.role));
    RETURN jsonb_build_object('status', 'ok', 'message', 'Đã xóa tài khoản "' || v_target_u.username || '".');
  END IF;

  IF v_action = 'revoke_user_sessions' THEN
    IF NOT public.sgl_actor_has_perm(v_actor, 'users.manage') THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không có quyền thu hồi phiên đăng nhập.');
    END IF;
    v_target_uid := NULLIF(trim(coalesce(payload->>'user_id', '')), '')::BIGINT;
    IF v_target_uid IS NULL THEN RETURN jsonb_build_object('status', 'error', 'message', 'Thiếu user_id'); END IF;
    SELECT * INTO v_target_u FROM public.app_users WHERE id = v_target_uid LIMIT 1;
    IF NOT FOUND THEN RETURN jsonb_build_object('status', 'error', 'message', 'Không tìm thấy tài khoản.'); END IF;
    IF v_target_u.role = 'super_admin' AND NOT v_is_ks_operator THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Chỉ Quản trị tối cao (super_admin) hoặc Service Token full_service mới được phép thu hồi phiên của super_admin.');
    END IF;

    DELETE FROM public.app_sessions WHERE user_id = v_target_u.id;
    PERFORM public.sgl_write_audit(v_actor, 'revoke_user_sessions', v_target_u.username, '{}'::JSONB);
    RETURN jsonb_build_object('status', 'ok', 'message', 'Đã đăng xuất toàn bộ phiên của "' || v_target_u.username || '".');
  END IF;

  IF v_action = 'get_audit_logs' THEN
    IF NOT public.sgl_actor_has_perm(v_actor, 'users.manage') THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không có quyền xem nhật ký thao tác hệ thống.');
    END IF;
    v_filter_actor := lower(trim(coalesce(payload->>'actor', '')));
    v_filter_act := lower(trim(coalesce(payload->>'action_filter', '')));

    SELECT coalesce(jsonb_agg(sub.obj ORDER BY sub.created_at DESC, sub.id DESC), '[]'::JSONB) INTO v_res
    FROM (
      SELECT a.id, a.created_at, jsonb_build_object(
        'id', a.id,
        'actor_username', a.actor_username,
        'actor_role', a.actor_role,
        'action', a.action,
        'target', a.target,
        'details', a.details,
        'created_at', to_char(a.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
      ) AS obj
      FROM public.audit_logs a
      WHERE (v_filter_actor = '' OR lower(a.actor_username) LIKE '%' || v_filter_actor || '%')
        AND (v_filter_act = '' OR lower(a.action) = v_filter_act)
      ORDER BY a.created_at DESC, a.id DESC
      LIMIT 200
    ) sub;
    RETURN jsonb_build_object('status', 'ok', 'logs', v_res);
  END IF;

  -- SERVICE / MACHINE API TOKENS & LEGACY AUTH CUTOVER (YEU CAU users.manage)
  IF v_action = 'list_api_tokens' THEN
    IF NOT public.sgl_actor_has_perm(v_actor, 'users.manage') THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không có quyền quản lý Service Token.');
    END IF;

    SELECT coalesce(jsonb_agg(sub.obj ORDER BY sub.is_revoked ASC, sub.created_at DESC), '[]'::JSONB) INTO v_res
    FROM (
      SELECT
        (t.revoked_at IS NOT NULL) AS is_revoked,
        t.created_at,
        jsonb_build_object(
          'id', t.id,
          'name', t.name,
          'token_prefix', t.token_prefix,
          'scope', t.scope,
          'permissions', t.permissions,
          'created_by', t.created_by,
          'last_used_at', CASE WHEN t.last_used_at IS NOT NULL THEN to_char(t.last_used_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') ELSE '' END,
          'expires_at', CASE WHEN t.expires_at IS NOT NULL THEN to_char(t.expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') ELSE '' END,
          'revoked_at', CASE WHEN t.revoked_at IS NOT NULL THEN to_char(t.revoked_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') ELSE '' END,
          'is_active', (t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at > now())),
          'created_at', to_char(t.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
        ) AS obj
      FROM public.api_tokens t
    ) sub;

    SELECT EXISTS(
      SELECT 1 FROM public.app_settings
      WHERE key = 'LEGACY_AUTH_DISABLED' AND lower(trim(value)) IN ('true', '1', 'yes')
    ) INTO v_legacy_disabled;
    SELECT EXISTS(
      SELECT 1 FROM public.app_users
      WHERE username = 'admin' AND coalesce(password_hash, '') LIKE '$2%'
    ) INTO v_admin_bcrypt;
    SELECT EXISTS(
      SELECT 1 FROM public.app_settings
      WHERE key = 'ADMIN_V2_SERVER_HASH' AND trim(coalesce(value, '')) <> ''
    ) INTO v_has_v2;
    SELECT count(*) INTO v_cron_cnt
    FROM public.api_tokens
    WHERE revoked_at IS NULL
      AND (expires_at IS NULL OR expires_at > now())
      AND scope IN ('cron_sync', 'full_service');
    SELECT count(*) INTO v_print_cnt
    FROM public.api_tokens
    WHERE revoked_at IS NULL
      AND (expires_at IS NULL OR expires_at > now())
      AND scope IN ('print_host', 'full_service');

    RETURN jsonb_build_object(
      'status', 'ok',
      'tokens', v_res,
      'security_status', jsonb_build_object(
        'legacy_auth_disabled', v_legacy_disabled,
        'admin_has_bcrypt', v_admin_bcrypt,
        'has_v2_hash', v_has_v2,
        'active_cron_tokens', v_cron_cnt,
        'active_print_tokens', v_print_cnt
      )
    );
  END IF;

  IF v_action = 'create_api_token' THEN
    IF NOT public.sgl_actor_has_perm(v_actor, 'users.manage') THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không có quyền tạo Service Token.');
    END IF;
    v_tok_name := trim(coalesce(payload->>'name', ''));
    v_tok_scope := lower(trim(coalesce(payload->>'scope', '')));
    IF length(v_tok_name) < 2 OR length(v_tok_name) > 64 THEN
      RETURN jsonb_build_object('status', 'error', 'message', 'Tên Service Token phải từ 2–64 ký tự.');
    END IF;
    IF v_tok_scope NOT IN ('cron_sync', 'print_host', 'full_service') THEN
      RETURN jsonb_build_object('status', 'error', 'message', 'Phạm vi token không hợp lệ (chỉ hỗ trợ cron_sync, print_host, full_service).');
    END IF;
    IF v_tok_scope = 'full_service'
       AND coalesce(v_actor->>'role', '') <> 'super_admin'
       AND NOT (coalesce(v_actor->>'role', '') = 'service' AND coalesce(v_actor->>'service_scope', '') = 'full_service') THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Chỉ Quản trị tối cao (super_admin) hoặc Service Token full_service mới được phép tạo token full_service.');
    END IF;

    BEGIN
      v_exp_days := coalesce(NULLIF(trim(coalesce(payload->>'expires_days', '')), '')::INTEGER, 0);
    EXCEPTION WHEN OTHERS THEN
      v_exp_days := 0;
    END;
    IF v_exp_days > 0 THEN
      v_exp_days := GREATEST(1, LEAST(3650, v_exp_days));
      v_expires_at := now() + make_interval(days => v_exp_days);
    ELSE
      v_expires_at := NULL;
    END IF;

    v_raw_tok := 'sgl_svc_' || encode(extensions.gen_random_bytes(32), 'hex');
    v_sess_hash := public.sgl_sha256_hex(v_raw_tok || ':SGL_API_TOKEN_PEPPER_2026');
    v_new_perms := public.sgl_service_scope_permissions(v_tok_scope);

    INSERT INTO public.api_tokens(token_hash, token_prefix, name, scope, permissions, created_by, expires_at)
    VALUES (v_sess_hash, left(v_raw_tok, 16) || '...', v_tok_name, v_tok_scope, to_jsonb(v_new_perms), v_actor_user, v_expires_at)
    RETURNING * INTO v_svc_row;

    PERFORM public.sgl_write_audit(v_actor, 'create_api_token', v_tok_name, jsonb_build_object(
      'scope', v_tok_scope,
      'token_id', v_svc_row.id,
      'expires_days', v_exp_days
    ));

    RETURN jsonb_build_object(
      'status', 'ok',
      'token', v_raw_tok,
      'token_info', jsonb_build_object(
        'id', v_svc_row.id,
        'name', v_svc_row.name,
        'token_prefix', v_svc_row.token_prefix,
        'scope', v_svc_row.scope,
        'permissions', v_svc_row.permissions,
        'created_by', v_svc_row.created_by,
        'expires_at', CASE WHEN v_svc_row.expires_at IS NOT NULL THEN to_char(v_svc_row.expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') ELSE '' END,
        'is_active', TRUE,
        'created_at', to_char(v_svc_row.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
      )
    );
  END IF;

  IF v_action = 'revoke_api_token' THEN
    IF NOT public.sgl_actor_has_perm(v_actor, 'users.manage') THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không có quyền thu hồi Service Token.');
    END IF;
    BEGIN
      v_target_uid := NULLIF(trim(coalesce(payload->>'token_id', '')), '')::BIGINT;
    EXCEPTION WHEN OTHERS THEN
      v_target_uid := NULL;
    END;
    IF v_target_uid IS NULL THEN
      RETURN jsonb_build_object('status', 'error', 'message', 'Thiếu token_id hợp lệ.');
    END IF;

    SELECT * INTO v_svc_row FROM public.api_tokens WHERE id = v_target_uid LIMIT 1;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('status', 'error', 'message', 'Không tìm thấy token hoặc token đã bị thu hồi.');
    END IF;
    IF v_svc_row.scope = 'full_service' AND NOT v_is_ks_operator THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Chỉ Quản trị tối cao (super_admin) hoặc Service Token full_service mới được phép thu hồi token full_service.');
    END IF;

    UPDATE public.api_tokens
    SET revoked_at = now()
    WHERE id = v_target_uid
      AND revoked_at IS NULL
    RETURNING * INTO v_svc_row;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('status', 'error', 'message', 'Không tìm thấy token hoặc token đã bị thu hồi.');
    END IF;

    PERFORM public.sgl_write_audit(v_actor, 'revoke_api_token', v_svc_row.name, jsonb_build_object(
      'token_id', v_svc_row.id,
      'scope', v_svc_row.scope
    ));
    RETURN jsonb_build_object('status', 'ok', 'revoked_token_id', v_svc_row.id, 'message', 'Đã thu hồi Service Token "' || v_svc_row.name || '".');
  END IF;

  IF v_action = 'set_legacy_auth_disabled' THEN
    IF NOT public.sgl_actor_has_perm(v_actor, 'users.manage') THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không có quyền thay đổi chính sách xác thực Legacy Auth.');
    END IF;
    IF NOT v_is_ks_operator THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Chỉ Quản trị tối cao (super_admin) hoặc Service Token full_service mới được phép thay đổi chính sách xác thực Legacy Auth.');
    END IF;
    v_legacy_disabled := CASE WHEN lower(trim(coalesce(payload->>'disabled', 'true'))) IN ('false', '0', 'no') THEN FALSE ELSE TRUE END;

    IF v_legacy_disabled THEN
      SELECT EXISTS(
        SELECT 1 FROM public.app_users
        WHERE username = 'admin' AND coalesce(password_hash, '') LIKE '$2%'
      ) INTO v_admin_bcrypt;
      IF NOT v_admin_bcrypt THEN
        RETURN jsonb_build_object(
          'status', 'error',
          'message', 'Chưa thể tắt Legacy Auth: Tài khoản admin chưa chuyển sang mật khẩu bcrypt. Hãy đăng nhập hoặc đổi mật khẩu admin trước.'
        );
      END IF;
    END IF;

    INSERT INTO public.app_settings(key, value, updated_at)
    VALUES ('LEGACY_AUTH_DISABLED', CASE WHEN v_legacy_disabled THEN 'true' ELSE 'false' END, now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();

    IF v_legacy_disabled THEN
      DELETE FROM public.app_settings WHERE key = 'ADMIN_V2_SERVER_HASH';
    END IF;

    PERFORM public.sgl_write_audit(v_actor, 'set_legacy_auth_disabled', 'LEGACY_AUTH_DISABLED', jsonb_build_object(
      'disabled', v_legacy_disabled
    ));
    RETURN jsonb_build_object(
      'status', 'ok',
      'legacy_auth_disabled', v_legacy_disabled,
      'message', CASE WHEN v_legacy_disabled THEN 'Đã tắt vĩnh viễn Legacy Auth và xóa khóa V2 cũ.' ELSE 'Đã bật lại chế độ tương thích Legacy Auth.' END
    );
  END IF;

  -- READ: GET_DEVICES
  IF v_action = 'get_devices' THEN
    IF NOT public.sgl_actor_has_perm(v_actor, 'devices.view') THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không có quyền xem danh sách thiết bị.');
    END IF;
    SELECT coalesce(json_agg(t)::JSONB, '[]'::JSONB) INTO v_res
    FROM (
      SELECT
        d.mac,
        d.anydesk_id,
        coalesce(nullif(d.project, ''), 'Kho thiết bị') AS project,
        coalesce(nullif(d.software, ''), 'Radio 3.6') AS software,
        d.mac_ics,
        d.iot_id,
        d.imei_sim,
        CASE
          WHEN lower(d.status) = 'busy' THEN 'busy'
          WHEN d.last_seen <> '' AND (
            CASE
              WHEN length(d.last_seen) >= 20 AND substr(d.last_seen, 11, 1) = 'T' AND right(d.last_seen, 1) = 'Z'
                THEN substr(d.last_seen, 1, 19) >= substr(v_online_cutoff, 1, 19)
              WHEN d.last_seen ~ '^\d{4}-\d{2}-\d{2}T'
                THEN (now() - d.last_seen::TIMESTAMPTZ) <= interval '12 minutes'
              ELSE FALSE
            END
          ) THEN 'online'
          ELSE 'offline'
        END AS status,
        d.last_seen,
        d.app_version,
        d.storage_mb,
        d.task_id,
        d.notes,
        d.qa_date
      FROM public.devices d
      WHERE (NOT v_has_proj_filter OR public.sgl_project_allowed(v_allowed_projs, coalesce(nullif(d.project, ''), 'Kho thiết bị')))
      ORDER BY d.created_at ASC
    ) t;

    RETURN jsonb_build_object('status', 'ok', 'version', '5.0.0-rbac', 'backend', 'supabase', 'server_time', v_now_iso, 'devices', v_res);
  END IF;

  -- READ: GET_DEVICE_UPDATES (DELTA REALTIME SYNC)
  IF v_action = 'get_device_updates' THEN
    IF NOT public.sgl_actor_has_perm(v_actor, 'devices.view') THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không có quyền xem cập nhật thiết bị.');
    END IF;
    BEGIN
      v_since_ts := NULLIF(trim(coalesce(payload->>'since', '')), '')::TIMESTAMPTZ;
    EXCEPTION WHEN OTHERS THEN
      v_since_ts := NULL;
    END;
    IF v_since_ts IS NULL THEN
      v_since_ts := now() - interval '30 seconds';
    END IF;

    v_since_mac := public.sgl_norm_mac(payload->>'since_mac');
    v_compact := coalesce((payload->>'compact')::BOOLEAN, FALSE);

    SELECT
      coalesce(jsonb_agg(sub.obj ORDER BY sub.updated_at ASC, sub.mac ASC), '[]'::JSONB),
      to_char(max(sub.updated_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      (array_agg(sub.mac ORDER BY sub.updated_at DESC, sub.mac DESC))[1]
    INTO v_res, v_max_upd, v_next_mac
    FROM (
      SELECT d.updated_at, d.mac, jsonb_build_object(
        'mac', d.mac,
        'status', CASE
          WHEN lower(d.status) = 'busy' THEN 'busy'
          WHEN d.last_seen <> '' AND (
            CASE
              WHEN length(d.last_seen) >= 20 AND substr(d.last_seen, 11, 1) = 'T' AND right(d.last_seen, 1) = 'Z'
                THEN substr(d.last_seen, 1, 19) >= substr(v_online_cutoff, 1, 19)
              WHEN d.last_seen ~ '^\d{4}-\d{2}-\d{2}T'
                THEN (now() - d.last_seen::TIMESTAMPTZ) <= interval '12 minutes'
              ELSE FALSE
            END
          ) THEN 'online'
          ELSE 'offline'
        END,
        'last_seen', d.last_seen,
        'updated_at', to_char(d.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      ) || CASE WHEN v_compact AND d.meta_updated_at <= v_since_ts
        THEN jsonb_build_object('_hb_only', TRUE)
        ELSE jsonb_build_object(
          'anydesk_id', d.anydesk_id,
          'project', coalesce(nullif(d.project, ''), 'Kho thiết bị'),
          'software', coalesce(nullif(d.software, ''), 'Radio 3.6'),
          'mac_ics', d.mac_ics,
          'iot_id', d.iot_id,
          'imei_sim', d.imei_sim,
          'app_version', d.app_version,
          'storage_mb', d.storage_mb,
          'task_id', d.task_id,
          'notes', d.notes,
          'qa_date', d.qa_date
        ) END AS obj
      FROM public.devices d
      WHERE (d.updated_at > v_since_ts OR (v_since_mac <> '' AND d.updated_at = v_since_ts AND d.mac > v_since_mac))
        AND (NOT v_has_proj_filter OR public.sgl_project_allowed(v_allowed_projs, coalesce(nullif(d.project, ''), 'Kho thiết bị')))
      ORDER BY d.updated_at ASC, d.mac ASC
      LIMIT 200
    ) sub;

    RETURN jsonb_build_object(
      'status', 'ok',
      'version', '5.0.0-rbac',
      'backend', 'supabase',
      'server_time', v_now_iso,
      'next_cursor', coalesce(
        v_max_upd,
        to_char(GREATEST(v_since_ts, now() - interval '3 seconds') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      ),
      'next_cursor_mac', coalesce(v_next_mac, CASE WHEN v_max_upd IS NULL AND v_since_ts >= now() - interval '3 seconds' THEN v_since_mac ELSE '' END),
      'has_more', jsonb_array_length(v_res) = 200,
      'devices', v_res
    );
  END IF;

  -- READ: GET_TEMPLATES
  IF v_action = 'get_templates' THEN
    IF public.sgl_actor_has_perm(v_actor, 'ota.deploy') OR public.sgl_actor_has_perm(v_actor, 'templates.manage') THEN
      SELECT coalesce(jsonb_agg(
        jsonb_build_object(
          'template_name', t.template_name,
          'steps_json', t.steps_json,
          'description', t.description,
          'created_by', t.created_by,
          'created_at', t.created_at
        ) ORDER BY t.template_name ASC
      ), '[]'::JSONB) INTO v_res
      FROM public.templates t;
    ELSIF public.sgl_actor_has_perm(v_actor, 'devices.print') OR public.sgl_actor_has_perm(v_actor, 'devices.print_host') OR public.sgl_actor_has_perm(v_actor, 'devices.view') THEN
      SELECT coalesce(jsonb_agg(
        jsonb_build_object(
          'template_name', t.template_name,
          'steps_json', t.steps_json,
          'description', t.description,
          'created_by', t.created_by,
          'created_at', t.created_at
        )
      ), '[]'::JSONB) INTO v_res
      FROM public.templates t
      WHERE t.template_name = 'sgl_printer_config';
    ELSE
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không có quyền xem kịch bản hệ thống.');
    END IF;
    RETURN jsonb_build_object('status', 'ok', 'templates', v_res);
  END IF;

  -- READ: GET_TASKS (50 gan nhat)
  IF v_action = 'get_tasks' THEN
    IF NOT public.sgl_actor_has_perm(v_actor, 'ota.deploy') AND NOT public.sgl_actor_has_perm(v_actor, 'templates.manage') THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không có quyền xem hàng đợi nhiệm vụ OTA.');
    END IF;
    v_mac := public.sgl_norm_mac(payload->>'mac');
    SELECT coalesce(jsonb_agg(sub.obj ORDER BY sub.created_at ASC), '[]'::JSONB) INTO v_res
    FROM (
      SELECT t.created_at, jsonb_build_object(
        'task_id', t.task_id,
        'template_name', t.template_name,
        'target_mac', t.target_mac,
        'status', t.status,
        'created_at', t.created_at,
        'claimed_at', t.claimed_at,
        'completed_at', t.completed_at,
        'result', t.result
      ) AS obj
      FROM public.tasks t
      LEFT JOIN public.devices d ON d.mac = t.target_mac
      WHERE (v_mac = '' OR t.target_mac = v_mac)
        AND (
          NOT v_has_proj_filter
          OR public.sgl_project_allowed(v_allowed_projs, coalesce(nullif(d.project, ''), 'Kho thiết bị'))
        )
      ORDER BY t.created_at DESC
      LIMIT 50
    ) sub;
    RETURN jsonb_build_object('status', 'ok', 'tasks', v_res);
  END IF;

  -- READ: GET_QA_LOGS
  IF v_action = 'get_qa_logs' THEN
    IF NOT public.sgl_actor_has_perm(v_actor, 'qa.view') THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không có quyền xem nhật ký QA.');
    END IF;
    v_filter_month := trim(coalesce(payload->>'month', ''));
    IF v_filter_month ~ '^\d{4}-\d{2}$' THEN
      SELECT coalesce(json_agg(t)::JSONB, '[]'::JSONB) INTO v_res
      FROM (
        SELECT
          q.log_id, q.qa_date, q.qa_month, q."timestamp",
          q.anydesk_id, q.mac, q.iot_id, q.project,
          q.result, q.qa_round, q.source, q.notes, q.performed_by
        FROM public.qa_logs q
        WHERE q.qa_month = v_filter_month
          AND (NOT v_has_proj_filter OR public.sgl_project_allowed(v_allowed_projs, q.project))
        ORDER BY q.qa_date DESC, q."timestamp" DESC
      ) t;
    ELSE
      SELECT coalesce(json_agg(t)::JSONB, '[]'::JSONB) INTO v_res
      FROM (
        SELECT
          q.log_id, q.qa_date, q.qa_month, q."timestamp",
          q.anydesk_id, q.mac, q.iot_id, q.project,
          q.result, q.qa_round, q.source, q.notes, q.performed_by
        FROM public.qa_logs q
        WHERE (NOT v_has_proj_filter OR public.sgl_project_allowed(v_allowed_projs, q.project))
        ORDER BY q.qa_date DESC, q."timestamp" DESC
        LIMIT 5000
      ) t;
    END IF;
    RETURN jsonb_build_object('status', 'ok', 'logs', v_res);
  END IF;

  -- DELETE QA LOG
  IF v_action = 'delete_qa_log' THEN
    IF NOT public.sgl_actor_has_perm(v_actor, 'qa.manage') THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không có quyền xóa lượt QA tính lương.');
    END IF;
    v_tid := trim(coalesce(payload->>'log_id', ''));
    IF v_tid = '' THEN RETURN jsonb_build_object('status', 'error', 'message', 'Thiếu log_id'); END IF;
    SELECT project INTO v_proj FROM public.qa_logs WHERE log_id = v_tid LIMIT 1;
    IF NOT FOUND THEN RETURN jsonb_build_object('status', 'error', 'message', 'Không tìm thấy dòng QA log: ' || v_tid); END IF;
    IF NOT public.sgl_project_allowed(v_allowed_projs, v_proj) THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không được phép xóa lượt QA của dự án: ' || coalesce(v_proj, ''));
    END IF;
    DELETE FROM public.qa_logs WHERE log_id = v_tid;
    IF NOT FOUND THEN RETURN jsonb_build_object('status', 'error', 'message', 'Không tìm thấy dòng QA log: ' || v_tid); END IF;
    PERFORM public.sgl_write_audit(v_actor, 'delete_qa_log', v_tid, '{}'::JSONB);
    RETURN jsonb_build_object('status', 'ok', 'deleted_log_id', v_tid, 'message', 'Đã xóa lượt QA thành công.');
  END IF;

  -- UPDATE IOT ID & ANYDESK
  IF v_action = 'update_iot_id' THEN
    IF NOT public.sgl_actor_has_perm(v_actor, 'devices.edit') THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không có quyền chỉnh sửa AnyDesk hoặc Mã IoT.');
    END IF;
    v_old_ad := public.sgl_norm_ad(payload->>'old_anydesk_id');
    v_ad := public.sgl_norm_ad(payload->>'anydesk_id');
    v_mac := public.sgl_norm_mac(payload->>'mac');
    v_iot := trim(coalesce(payload->>'iot_id', ''));
    v_has_notes := (payload ? 'notes');
    v_notes := left(trim(coalesce(payload->>'notes', '')), 500);

    IF v_old_ad = '' AND v_ad = '' AND v_mac = '' THEN
      RETURN jsonb_build_object('status', 'error', 'message', 'Thiếu thông tin nhận diện thiết bị');
    END IF;

    SELECT * INTO v_dev FROM public.devices
    WHERE (v_mac <> '' AND NOT public.sgl_is_placeholder_mac(v_mac) AND mac = v_mac)
       OR (v_old_ad <> '' AND (anydesk_id = v_old_ad OR mac = 'CHUA_MAC_' || v_old_ad OR mac = 'BOX_' || v_old_ad))
       OR (v_mac <> '' AND mac = v_mac)
       OR (v_old_ad = '' AND v_mac = '' AND v_ad <> '' AND (anydesk_id = v_ad OR mac = 'CHUA_MAC_' || v_ad OR mac = 'BOX_' || v_ad))
    ORDER BY
      CASE
        WHEN v_mac <> '' AND NOT public.sgl_is_placeholder_mac(v_mac) AND mac = v_mac THEN 1
        WHEN v_old_ad <> '' AND (anydesk_id = v_old_ad OR mac = 'CHUA_MAC_' || v_old_ad OR mac = 'BOX_' || v_old_ad) THEN 2
        WHEN v_mac <> '' AND mac = v_mac THEN 3
        ELSE 4
      END ASC,
      CASE WHEN public.sgl_is_placeholder_mac(mac) THEN 1 ELSE 0 END ASC
    LIMIT 1;

    IF NOT FOUND AND v_ad <> '' THEN
      SELECT * INTO v_dev FROM public.devices
      WHERE anydesk_id = v_ad OR mac = 'CHUA_MAC_' || v_ad OR mac = 'BOX_' || v_ad
      ORDER BY CASE WHEN public.sgl_is_placeholder_mac(mac) THEN 1 ELSE 0 END ASC
      LIMIT 1;
    END IF;

    IF FOUND THEN
      IF NOT public.sgl_project_allowed(v_allowed_projs, v_dev.project) THEN
        RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Thiết bị thuộc dự án ngoài phạm vi quyền của bạn.');
      END IF;

      v_has_target_dev := FALSE;
      IF v_ad <> '' THEN
        SELECT * INTO v_target_dev FROM public.devices
        WHERE mac <> v_dev.mac
          AND (anydesk_id = v_ad OR mac = 'CHUA_MAC_' || v_ad OR mac = 'BOX_' || v_ad)
        ORDER BY CASE WHEN public.sgl_is_placeholder_mac(mac) THEN 1 ELSE 0 END ASC
        LIMIT 1;
        v_has_target_dev := FOUND;
      END IF;

      IF v_has_target_dev AND NOT public.sgl_project_allowed(v_allowed_projs, v_target_dev.project) THEN
        RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Thiết bị đích thuộc dự án ngoài phạm vi quyền của bạn.');
      END IF;

      -- 2A
      IF v_has_target_dev AND public.sgl_is_placeholder_mac(v_dev.mac) THEN
        IF coalesce(trim(v_target_dev.iot_id), '') <> ''
           AND v_iot <> ''
           AND trim(v_target_dev.iot_id) <> v_iot
           AND coalesce(trim(v_target_dev.project), '') NOT IN ('', 'Kho thiết bị')
           AND trim(v_target_dev.project) <> trim(v_dev.project) THEN
          RETURN jsonb_build_object(
            'status', 'error',
            'message', 'Mã AnyDesk ' || v_ad || ' đã thuộc về Box khác (MAC: ' || v_target_dev.mac || ', Dự án: ' || v_target_dev.project || ', IoT: ' || v_target_dev.iot_id || ')!'
          );
        END IF;

        v_final_proj := CASE
          WHEN coalesce(trim(v_dev.project), '') NOT IN ('', 'Kho thiết bị') THEN trim(v_dev.project)
          ELSE coalesce(nullif(trim(v_target_dev.project), ''), 'Kho thiết bị')
        END;
        v_qa_date := coalesce(nullif(public.sgl_norm_qa_date(v_target_dev.qa_date), ''), public.sgl_norm_qa_date(v_dev.qa_date));
        IF v_qa_date = '' AND public.sgl_should_auto_qa(v_final_proj, v_iot) THEN
          v_qa_date := public.sgl_vn_date();
        END IF;

        v_final_notes := CASE
          WHEN v_has_notes THEN v_notes
          ELSE coalesce(nullif(trim(v_target_dev.notes), ''), v_dev.notes)
        END;

        UPDATE public.devices
        SET iot_id = v_iot,
            anydesk_id = v_ad,
            project = v_final_proj,
            software = CASE WHEN coalesce(trim(software), '') IN ('', 'Chưa đồng bộ') AND coalesce(trim(v_dev.software), '') <> '' THEN v_dev.software ELSE software END,
            mac_ics = coalesce(nullif(trim(mac_ics), ''), v_dev.mac_ics),
            imei_sim = coalesce(nullif(trim(imei_sim), ''), v_dev.imei_sim),
            notes = v_final_notes,
            qa_date = v_qa_date,
            created_at = clock_timestamp(),
            meta_updated_at = now(), updated_at = now()
        WHERE mac = v_target_dev.mac;

        DELETE FROM public.devices WHERE mac = v_dev.mac;

        SELECT EXISTS(
          SELECT 1 FROM public.qa_logs
          WHERE (v_ad <> '' AND anydesk_id = v_ad)
             OR (NOT public.sgl_is_placeholder_mac(v_target_dev.mac) AND mac = v_target_dev.mac)
        ) INTO v_has_log;
        IF v_has_log THEN
          DELETE FROM public.qa_logs
          WHERE mac = v_dev.mac OR (v_dev.anydesk_id <> '' AND anydesk_id = v_dev.anydesk_id AND mac <> v_target_dev.mac);
        ELSE
          UPDATE public.qa_logs
          SET mac = v_target_dev.mac,
              anydesk_id = v_ad,
              iot_id = CASE WHEN v_iot <> '' THEN v_iot ELSE iot_id END,
              project = v_final_proj
          WHERE mac = v_dev.mac OR (v_dev.anydesk_id <> '' AND anydesk_id = v_dev.anydesk_id);
        END IF;

        PERFORM public.sgl_record_qa_event(
          v_ad, v_target_dev.mac, v_iot, v_final_proj, v_qa_date, 'update_iot_id',
          v_final_notes, v_actor_user
        );
        PERFORM public.sgl_write_audit(v_actor, 'update_iot_id', v_target_dev.mac, jsonb_build_object('anydesk_id', v_ad, 'iot_id', v_iot, 'notes', v_final_notes, 'merged', true));
        RETURN jsonb_build_object(
          'status', 'ok',
          'merged', true,
          'deleted_mac', v_dev.mac,
          'message', 'Đã gộp & cập nhật sang Box ' || v_target_dev.mac || ' (đã xóa dòng chờ cũ ' || v_dev.mac || ')!',
          'mac', v_target_dev.mac,
          'project', v_final_proj,
          'old_anydesk_id', coalesce(nullif(v_old_ad, ''), v_dev.anydesk_id),
          'anydesk_id', v_ad,
          'iot_id', v_iot,
          'notes', v_final_notes,
          'qa_date', v_qa_date
        );
      END IF;

      -- 2B
      IF v_has_target_dev AND NOT public.sgl_is_placeholder_mac(v_dev.mac) AND public.sgl_is_placeholder_mac(v_target_dev.mac) THEN
        v_final_proj := CASE
          WHEN coalesce(trim(v_dev.project), '') NOT IN ('', 'Kho thiết bị') THEN trim(v_dev.project)
          ELSE coalesce(nullif(trim(v_target_dev.project), ''), 'Kho thiết bị')
        END;
        v_qa_date := coalesce(nullif(public.sgl_norm_qa_date(v_dev.qa_date), ''), public.sgl_norm_qa_date(v_target_dev.qa_date));
        IF v_qa_date = '' AND public.sgl_should_auto_qa(v_final_proj, v_iot) THEN
          v_qa_date := public.sgl_vn_date();
        END IF;

        v_final_notes := CASE
          WHEN v_has_notes THEN v_notes
          ELSE coalesce(nullif(trim(v_dev.notes), ''), v_target_dev.notes)
        END;

        DELETE FROM public.devices WHERE mac = v_target_dev.mac;

        UPDATE public.devices
        SET iot_id = v_iot,
            anydesk_id = v_ad,
            project = v_final_proj,
            mac_ics = coalesce(nullif(trim(mac_ics), ''), v_target_dev.mac_ics),
            imei_sim = coalesce(nullif(trim(imei_sim), ''), v_target_dev.imei_sim),
            notes = v_final_notes,
            qa_date = v_qa_date,
            meta_updated_at = now(), updated_at = now()
        WHERE mac = v_dev.mac;

        DELETE FROM public.qa_logs WHERE mac = v_target_dev.mac;
        UPDATE public.qa_logs
        SET anydesk_id = v_ad, iot_id = CASE WHEN v_iot <> '' THEN v_iot ELSE iot_id END, project = v_final_proj
        WHERE mac = v_dev.mac OR (v_dev.anydesk_id <> '' AND anydesk_id = v_dev.anydesk_id);

        PERFORM public.sgl_record_qa_event(v_ad, v_dev.mac, v_iot, v_final_proj, v_qa_date, 'update_iot_id', v_final_notes, v_actor_user);
        PERFORM public.sgl_write_audit(v_actor, 'update_iot_id', v_dev.mac, jsonb_build_object('anydesk_id', v_ad, 'iot_id', v_iot, 'notes', v_final_notes, 'merged', true));
        RETURN jsonb_build_object(
          'status', 'ok',
          'merged', true,
          'deleted_mac', v_target_dev.mac,
          'message', 'Đã cập nhật AnyDesk & gộp dòng chờ trùng lặp trên Supabase!',
          'mac', v_dev.mac,
          'project', v_final_proj,
          'old_anydesk_id', coalesce(nullif(v_old_ad, ''), v_dev.anydesk_id),
          'anydesk_id', v_ad,
          'iot_id', v_iot,
          'notes', v_final_notes,
          'qa_date', v_qa_date
        );
      END IF;

      -- 2C
      IF v_has_target_dev AND NOT public.sgl_is_placeholder_mac(v_dev.mac) AND NOT public.sgl_is_placeholder_mac(v_target_dev.mac) THEN
        IF coalesce(trim(v_target_dev.iot_id), '') <> '' AND v_iot <> '' AND trim(v_target_dev.iot_id) <> v_iot THEN
          RETURN jsonb_build_object(
            'status', 'error',
            'message', 'Mã AnyDesk ' || v_ad || ' đã thuộc về Box thật khác (MAC: ' || v_target_dev.mac || ', Dự án: ' || v_target_dev.project || ', IoT: ' || v_target_dev.iot_id || ')!'
          );
        END IF;

        v_final_proj := CASE
          WHEN coalesce(trim(v_dev.project), '') NOT IN ('', 'Kho thiết bị') THEN trim(v_dev.project)
          ELSE coalesce(nullif(trim(v_target_dev.project), ''), 'Kho thiết bị')
        END;
        v_qa_date := coalesce(nullif(public.sgl_norm_qa_date(v_target_dev.qa_date), ''), public.sgl_norm_qa_date(v_dev.qa_date));
        IF v_qa_date = '' AND public.sgl_should_auto_qa(v_final_proj, v_iot) THEN
          v_qa_date := public.sgl_vn_date();
        END IF;

        v_final_notes := CASE
          WHEN v_has_notes THEN v_notes
          ELSE coalesce(nullif(trim(v_target_dev.notes), ''), v_dev.notes)
        END;

        UPDATE public.devices
        SET iot_id = v_iot,
            anydesk_id = v_ad,
            project = v_final_proj,
            notes = v_final_notes,
            qa_date = v_qa_date,
            created_at = clock_timestamp(),
            meta_updated_at = now(), updated_at = now()
        WHERE mac = v_target_dev.mac;

        UPDATE public.devices
        SET iot_id = '',
            project = CASE WHEN coalesce(trim(project), '') NOT IN ('', 'Kho thiết bị') THEN 'Kho thiết bị' ELSE project END,
            meta_updated_at = now(), updated_at = now()
        WHERE mac = v_dev.mac;

        PERFORM public.sgl_record_qa_event(v_ad, v_target_dev.mac, v_iot, v_final_proj, v_qa_date, 'update_iot_id', v_final_notes, v_actor_user);
        PERFORM public.sgl_write_audit(v_actor, 'update_iot_id', v_target_dev.mac, jsonb_build_object('anydesk_id', v_ad, 'iot_id', v_iot, 'notes', v_final_notes, 'cleared_mac', v_dev.mac));
        RETURN jsonb_build_object(
          'status', 'ok',
          'merged', true,
          'cleared_mac', v_dev.mac,
          'cleared_project', 'Kho thiết bị',
          'message', 'Đã chuyển Mã IoT ' || v_iot || ' sang Box ' || v_target_dev.mac || ' và gỡ IoT khỏi Box cũ ' || v_dev.mac || '!',
          'mac', v_target_dev.mac,
          'project', v_final_proj,
          'old_anydesk_id', coalesce(nullif(v_old_ad, ''), v_dev.anydesk_id),
          'anydesk_id', v_ad,
          'iot_id', v_iot,
          'notes', v_final_notes,
          'qa_date', v_qa_date
        );
      END IF;

      -- 2D
      v_final_mac := CASE WHEN v_ad <> '' AND public.sgl_is_placeholder_mac(v_dev.mac) THEN 'CHUA_MAC_' || v_ad ELSE v_dev.mac END;
      v_qa_date := public.sgl_norm_qa_date(v_dev.qa_date);
      IF v_qa_date = '' AND public.sgl_should_auto_qa(v_dev.project, v_iot) THEN
        v_qa_date := public.sgl_vn_date();
      END IF;

      v_final_notes := CASE
        WHEN v_has_notes THEN v_notes
        ELSE coalesce(v_dev.notes, '')
      END;

      UPDATE public.devices
      SET iot_id = v_iot,
          anydesk_id = CASE WHEN v_ad <> '' THEN v_ad ELSE anydesk_id END,
          mac = v_final_mac,
          notes = v_final_notes,
          qa_date = v_qa_date,
          meta_updated_at = now(), updated_at = now()
      WHERE mac = v_dev.mac;

      IF v_ad <> '' AND (v_dev.anydesk_id <> v_ad OR v_dev.mac <> v_final_mac) THEN
        UPDATE public.qa_logs
        SET anydesk_id = v_ad,
            mac = v_final_mac,
            iot_id = CASE WHEN v_iot <> '' THEN v_iot ELSE iot_id END
        WHERE mac = v_dev.mac OR (v_dev.anydesk_id <> '' AND anydesk_id = v_dev.anydesk_id);
      END IF;

      PERFORM public.sgl_record_qa_event(
        coalesce(nullif(v_ad, ''), v_dev.anydesk_id),
        v_final_mac,
        v_iot, v_dev.project, v_qa_date, 'update_iot_id', v_final_notes, v_actor_user
      );
      PERFORM public.sgl_write_audit(v_actor, 'update_iot_id', v_final_mac, jsonb_build_object('anydesk_id', coalesce(nullif(v_ad, ''), v_dev.anydesk_id), 'iot_id', v_iot, 'notes', v_final_notes));
      RETURN jsonb_build_object(
        'status', 'ok',
        'message', 'Đã cập nhật AnyDesk & Mã IoT trên Supabase!',
        'mac', v_final_mac,
        'project', v_dev.project,
        'old_anydesk_id', coalesce(nullif(v_old_ad, ''), v_dev.anydesk_id),
        'anydesk_id', coalesce(nullif(v_ad, ''), v_dev.anydesk_id),
        'iot_id', v_iot,
        'notes', v_final_notes,
        'qa_date', v_qa_date
      );
    ELSE
      IF NOT public.sgl_project_allowed(v_allowed_projs, 'Kho thiết bị') THEN
        RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không được phép tạo thiết bị mới trong Kho thiết bị.');
      END IF;
      v_res := public.sgl_upsert_device(coalesce(nullif(v_mac, ''), 'CHUA_MAC_' || v_ad), v_ad, jsonb_build_object('iot_id', v_iot, 'project', 'Kho thiết bị', 'notes', v_notes));
      PERFORM public.sgl_write_audit(v_actor, 'update_iot_id', v_res->>'mac', jsonb_build_object('anydesk_id', v_ad, 'iot_id', v_iot, 'notes', v_notes, 'created', true));
      RETURN jsonb_build_object('status', 'ok', 'message', 'Đã tạo mới & cập nhật Mã IoT!', 'mac', v_res->>'mac', 'project', v_res->>'project', 'anydesk_id', v_ad, 'iot_id', v_iot, 'notes', v_notes, 'qa_date', v_res->>'qa_date');
    END IF;
  END IF;

  -- ASSIGN PROJECT (BATCH TRONG 1 TRANSACTION)
  IF v_action = 'assign_project' THEN
    IF NOT public.sgl_actor_has_perm(v_actor, 'devices.edit') THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không có quyền gán hoặc chuyển dự án cho thiết bị.');
    END IF;
    v_proj := trim(coalesce(payload->>'project', ''));
    v_soft := trim(coalesce(payload->>'software', ''));
    v_notes := left(trim(coalesce(payload->>'notes', '')), 500);
    v_clear_notes := lower(coalesce(payload->>'clear_notes', 'false')) = 'true';
    v_macs := payload->'target_macs';
    IF v_proj = '' THEN RETURN jsonb_build_object('status', 'error', 'message', 'Thiếu project'); END IF;
    IF NOT public.sgl_project_allowed(v_allowed_projs, v_proj) THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không được phép gán thiết bị sang dự án: ' || v_proj);
    END IF;
    IF jsonb_typeof(v_macs) = 'string' THEN v_macs := (v_macs#>>'{}')::JSONB; END IF;
    IF v_macs IS NULL OR jsonb_typeof(v_macs) <> 'array' THEN RETURN jsonb_build_object('status', 'error', 'message', 'target_macs không hợp lệ'); END IF;

    v_qa_date := public.sgl_vn_date();
    FOR v_elem IN SELECT jsonb_array_elements_text(v_macs) LOOP
      v_mac := public.sgl_norm_mac(v_elem);
      SELECT * INTO v_dev FROM public.devices WHERE mac = v_mac LIMIT 1;
      IF NOT FOUND THEN CONTINUE; END IF;
      IF NOT public.sgl_project_allowed(v_allowed_projs, v_dev.project) THEN
        RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Thiết bị ' || v_dev.mac || ' thuộc dự án ngoài phạm vi quyền của bạn.');
      END IF;

      v_final_notes := CASE
        WHEN v_notes <> '' THEN v_notes
        WHEN v_clear_notes THEN ''
        ELSE coalesce(v_dev.notes, '')
      END;

      v_qa_ev := public.sgl_record_qa_event(v_dev.anydesk_id, v_dev.mac, v_dev.iot_id, v_proj, v_qa_date, 'assign_project', v_final_notes, v_actor_user);
      IF v_qa_ev->>'action' IN ('created', 'flipped_pass_to_error') THEN v_qa_ev_cnt := v_qa_ev_cnt + 1; END IF;

      UPDATE public.devices
      SET project = v_proj,
          software = CASE WHEN v_soft <> '' THEN v_soft ELSE software END,
          notes = v_final_notes,
          qa_date = CASE
            WHEN (coalesce(qa_date, '') = '' AND public.sgl_should_auto_qa(v_proj, iot_id))
              OR (v_qa_ev->>'action' = 'created' AND coalesce(v_qa_ev->>'qa_date', '') <> '')
            THEN v_qa_date ELSE qa_date END,
          created_at = clock_timestamp(),
          meta_updated_at = now(), updated_at = now()
      WHERE mac = v_dev.mac;

      IF (coalesce(v_dev.qa_date, '') = '' AND public.sgl_should_auto_qa(v_proj, v_dev.iot_id))
         OR (v_qa_ev->>'action' = 'created') THEN
        v_qa_cnt := v_qa_cnt + 1;
      END IF;
      v_cnt := v_cnt + 1;
    END LOOP;

    PERFORM public.sgl_write_audit(v_actor, 'assign_project', v_proj, jsonb_build_object('updated_count', v_cnt, 'software', v_soft, 'notes', v_notes, 'clear_notes', v_clear_notes));
    RETURN jsonb_build_object('status', 'ok', 'updated_count', v_cnt, 'qa_stamped_count', v_qa_cnt, 'qa_events_recorded', v_qa_ev_cnt, 'project', v_proj, 'software', v_soft, 'notes', v_notes, 'clear_notes', v_clear_notes);
  END IF;

  -- SET QA DATE (BACKFILL)
  IF v_action = 'set_qa_date' THEN
    IF NOT public.sgl_actor_has_perm(v_actor, 'qa.manage') THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không có quyền chỉnh sửa hoặc chốt ngược ngày QA.');
    END IF;
    v_qa_date := public.sgl_norm_qa_date(payload->>'qa_date');
    v_proj := trim(coalesce(payload->>'project', ''));
    v_only_missing := lower(coalesce(payload->>'only_missing', 'false')) = 'true';
    v_macs := payload->'target_macs';
    IF jsonb_typeof(v_macs) = 'string' THEN v_macs := (v_macs#>>'{}')::JSONB; END IF;

    FOR v_dev IN
      SELECT * FROM public.devices d
      WHERE (
        (v_macs IS NOT NULL AND jsonb_typeof(v_macs) = 'array' AND d.mac IN (SELECT public.sgl_norm_mac(x) FROM jsonb_array_elements_text(v_macs) x))
        OR ((v_macs IS NULL OR jsonb_typeof(v_macs) <> 'array') AND v_proj <> '' AND d.project = v_proj AND public.sgl_should_auto_qa(d.project, d.iot_id))
      )
      AND public.sgl_project_allowed(v_allowed_projs, d.project)
    LOOP
      IF v_only_missing AND coalesce(v_dev.qa_date, '') <> '' THEN CONTINUE; END IF;
      UPDATE public.devices SET qa_date = v_qa_date, meta_updated_at = now(), updated_at = now() WHERE mac = v_dev.mac;
      v_cnt := v_cnt + 1;

      IF v_qa_date <> '' THEN
        SELECT EXISTS(
          SELECT 1 FROM public.qa_logs
          WHERE (v_dev.anydesk_id <> '' AND anydesk_id = v_dev.anydesk_id)
             OR (NOT public.sgl_is_placeholder_mac(v_dev.mac) AND mac = v_dev.mac)
        ) INTO v_has_log;
        IF NOT v_has_log THEN
          v_idx := v_idx + 1;
          INSERT INTO public.qa_logs(log_id, qa_date, qa_month, "timestamp", anydesk_id, mac, iot_id, project, result, qa_round, source, notes, performed_by)
          VALUES (
            'QA_BF_' || (extract(epoch FROM clock_timestamp()) * 1000)::BIGINT || '_' || v_idx,
            v_qa_date, substring(v_qa_date FROM 1 FOR 7), v_now_iso,
            v_dev.anydesk_id, v_dev.mac, v_dev.iot_id, v_dev.project,
            CASE WHEN public.sgl_is_error_project(v_dev.project) THEN 'ERROR' ELSE 'PASS' END,
            1, 'backfill', v_dev.notes, v_actor_user
          );
        END IF;
      END IF;
    END LOOP;

    PERFORM public.sgl_write_audit(v_actor, 'set_qa_date', v_proj, jsonb_build_object('qa_date', v_qa_date, 'updated_count', v_cnt));
    RETURN jsonb_build_object('status', 'ok', 'updated_count', v_cnt, 'qa_date', v_qa_date, 'project', v_proj);
  END IF;

  -- CREATE TASK (OTA DEPLOY)
  IF v_action = 'create_task' THEN
    IF NOT public.sgl_actor_has_perm(v_actor, 'ota.deploy') THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không có quyền triển khai lệnh OTA xuống thiết bị.');
    END IF;
    v_proj := trim(coalesce(payload->>'template_name', ''));
    v_macs := payload->'target_macs';
    IF v_proj = '' THEN RETURN jsonb_build_object('status', 'error', 'message', 'Thiếu template_name'); END IF;
    IF jsonb_typeof(v_macs) = 'string' THEN v_macs := (v_macs#>>'{}')::JSONB; END IF;
    IF v_macs IS NULL OR jsonb_typeof(v_macs) <> 'array' THEN RETURN jsonb_build_object('status', 'error', 'message', 'Thiếu target_macs'); END IF;

    -- Pass 1: validate every target MAC before any template/task DML (RETURN does not roll back earlier inserts)
    v_valid_macs := ARRAY[]::TEXT[];
    FOR v_elem IN SELECT jsonb_array_elements_text(v_macs) LOOP
      v_mac := public.sgl_norm_mac(v_elem);
      IF v_mac = '' THEN CONTINUE; END IF;
      IF v_has_proj_filter THEN
        SELECT * INTO v_dev FROM public.devices WHERE mac = v_mac LIMIT 1;
        IF NOT FOUND THEN
          RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Thiết bị ' || v_mac || ' chưa thuộc dự án trong phạm vi quyền của bạn.');
        END IF;
        IF NOT public.sgl_project_allowed(v_allowed_projs, v_dev.project) THEN
          RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Thiết bị ' || v_mac || ' thuộc dự án ngoài phạm vi quyền của bạn.');
        END IF;
      END IF;
      v_valid_macs := array_append(v_valid_macs, v_mac);
    END LOOP;

    IF NOT EXISTS(SELECT 1 FROM public.templates WHERE lower(template_name) = lower(v_proj)) THEN
      IF payload ? 'steps_json' THEN
        IF NOT public.sgl_actor_has_perm(v_actor, 'templates.manage') THEN
          RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn chỉ được chạy kịch bản có sẵn, không có quyền tạo mới kịch bản tùy biến.');
        END IF;
        v_steps := CASE WHEN jsonb_typeof(payload->'steps_json') IN ('object', 'array') THEN (payload->'steps_json')::TEXT ELSE coalesce(payload->>'steps_json', '[]') END;
        v_steps_json := NULL;
        BEGIN
          v_steps_json := v_steps::JSONB;
        EXCEPTION WHEN OTHERS THEN
          v_steps_json := NULL;
        END;
        IF (
             v_steps ~* '"action"\s*:\s*"(shell_cmd|exec_cmd)"'
             OR (
               v_steps_json IS NOT NULL
               AND jsonb_typeof(v_steps_json) = 'array'
               AND EXISTS (
                 SELECT 1 FROM jsonb_array_elements(v_steps_json) AS elem
                 WHERE lower(trim(coalesce(elem->>'action', ''))) IN ('shell_cmd', 'exec_cmd')
               )
             )
           )
           AND coalesce(v_actor->>'role', '') <> 'super_admin'
           AND NOT (coalesce(v_actor->>'role', '') = 'service' AND coalesce(v_actor->>'service_scope', '') = 'full_service') THEN
          RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Chỉ Quản trị tối cao (super_admin) hoặc Service Token full_service mới được phép tạo kịch bản chứa shell_cmd/exec_cmd.');
        END IF;
        v_safe_err := public.sgl_validate_safe_steps(v_steps);
        IF v_safe_err IS NOT NULL THEN
          RETURN jsonb_build_object('status', 'error', 'message', v_safe_err);
        END IF;
        INSERT INTO public.templates(template_name, steps_json, description, created_by, created_at)
        VALUES (v_proj, v_steps, coalesce(payload->>'description', ''), coalesce(nullif(v_actor_user, ''), 'auto'), v_now_iso)
        ON CONFLICT (template_name) DO NOTHING;
      ELSE
        RETURN jsonb_build_object('status', 'error', 'message', 'Không tìm thấy template: ' || v_proj);
      END IF;
    END IF;

    -- Pass 2: insert tasks only after all MACs and template validation succeeded
    v_base_ts := (extract(epoch FROM clock_timestamp()) * 1000)::BIGINT;
    FOREACH v_mac IN ARRAY v_valid_macs LOOP
      v_tid := 'TASK_' || v_base_ts || '_' || v_idx;
      INSERT INTO public.tasks(task_id, template_name, target_mac, status, created_at)
      VALUES (v_tid, v_proj, v_mac, 'pending', v_now_iso);
      v_task_ids := v_task_ids || to_jsonb(v_tid);
      v_idx := v_idx + 1;
    END LOOP;

    PERFORM public.sgl_write_audit(v_actor, 'create_task', v_proj, jsonb_build_object('count', v_idx));
    RETURN jsonb_build_object('status', 'ok', 'task_ids', v_task_ids);
  END IF;

  -- SAVE TEMPLATE
  IF v_action = 'save_template' THEN
    v_proj := trim(coalesce(payload->>'template_name', ''));
    IF v_proj = '' THEN RETURN jsonb_build_object('status', 'error', 'message', 'Thiếu template_name'); END IF;
    v_steps := CASE WHEN jsonb_typeof(payload->'steps_json') IN ('object', 'array') THEN (payload->'steps_json')::TEXT ELSE coalesce(payload->>'steps_json', '[]') END;

    v_is_printer_cfg := FALSE;
    IF v_proj = 'sgl_printer_config' THEN
      BEGIN
        v_steps_json := v_steps::JSONB;
        IF jsonb_typeof(v_steps_json) = 'array'
           AND jsonb_array_length(v_steps_json) = 1
           AND (v_steps_json->0->>'action') = 'printer_server' THEN
          v_is_printer_cfg := TRUE;
        END IF;
      EXCEPTION WHEN OTHERS THEN
        v_is_printer_cfg := FALSE;
      END;
    END IF;

    IF v_is_printer_cfg THEN
      IF NOT public.sgl_actor_has_perm(v_actor, 'devices.print_host') THEN
        RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không có quyền Host máy in / đồng bộ link máy in lên Cloud (devices.print_host).');
      END IF;
      IF NOT public.sgl_is_allowed_print_url(v_steps_json->0->'params'->>'url') THEN
        RETURN jsonb_build_object('status', 'error', 'code', 'INVALID_URL', 'message', 'URL máy in Cloud chỉ chấp nhận liên kết HTTPS dạng *.trycloudflare.com.');
      END IF;
    ELSE
      IF NOT public.sgl_actor_has_perm(v_actor, 'templates.manage') THEN
        RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không có quyền tạo hoặc chỉnh sửa kịch bản OTA.');
      END IF;
      v_steps_json := NULL;
      BEGIN
        v_steps_json := v_steps::JSONB;
      EXCEPTION WHEN OTHERS THEN
        v_steps_json := NULL;
      END;
      IF (
           v_steps ~* '"action"\s*:\s*"(shell_cmd|exec_cmd)"'
           OR (
             v_steps_json IS NOT NULL
             AND jsonb_typeof(v_steps_json) = 'array'
             AND EXISTS (
               SELECT 1 FROM jsonb_array_elements(v_steps_json) AS elem
               WHERE lower(trim(coalesce(elem->>'action', ''))) IN ('shell_cmd', 'exec_cmd')
             )
           )
         )
         AND coalesce(v_actor->>'role', '') <> 'super_admin'
         AND NOT (coalesce(v_actor->>'role', '') = 'service' AND coalesce(v_actor->>'service_scope', '') = 'full_service') THEN
        RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Chỉ Quản trị tối cao (super_admin) hoặc Service Token full_service mới được phép tạo hoặc chỉnh sửa kịch bản chứa shell_cmd/exec_cmd.');
      END IF;
      v_safe_err := public.sgl_validate_safe_steps(v_steps);
      IF v_safe_err IS NOT NULL THEN
        RETURN jsonb_build_object('status', 'error', 'message', v_safe_err);
      END IF;
    END IF;

    INSERT INTO public.templates(template_name, steps_json, description, created_by, created_at)
    VALUES (v_proj, v_steps, coalesce(payload->>'description', ''), coalesce(nullif(v_actor_user, ''), nullif(payload->>'created_by', ''), 'admin'), v_now_iso)
    ON CONFLICT (template_name) DO UPDATE
      SET steps_json = EXCLUDED.steps_json,
          description = EXCLUDED.description,
          created_by = EXCLUDED.created_by,
          created_at = EXCLUDED.created_at;

    PERFORM public.sgl_write_audit(v_actor, 'save_template', v_proj, '{}'::JSONB);
    RETURN jsonb_build_object('status', 'ok');
  END IF;

  -- BROWSER PRINT HOST: HEARTBEAT & ATOMIC CLAIM JOB
  IF v_action = 'print_host_heartbeat' THEN
    IF NOT public.sgl_actor_has_perm(v_actor, 'devices.print_host') THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không có quyền làm Host máy in (devices.print_host).');
    END IF;
    v_host_id := trim(coalesce(payload->>'host_id', ''));
    IF v_host_id = '' THEN
      RETURN jsonb_build_object('status', 'error', 'message', 'Thiếu host_id');
    END IF;
    v_transport := lower(trim(coalesce(payload->>'transport', 'serial')));
    IF v_transport NOT IN ('serial', 'ble', 'local') THEN
      v_transport := 'serial';
    END IF;
    v_host_name := coalesce(nullif(trim(coalesce(payload->>'host_name', '')), ''), nullif(v_actor_user, ''), 'Host xưởng');
    v_printer_label := coalesce(nullif(trim(coalesce(payload->>'printer_label', '')), ''), 'AiYin D11S');

    INSERT INTO public.print_hosts (host_id, host_name, transport, printer_label, owner_username, is_active, last_seen_at)
    VALUES (v_host_id, v_host_name, v_transport, v_printer_label, v_actor_user, TRUE, now())
    ON CONFLICT (host_id) DO UPDATE
      SET host_name = EXCLUDED.host_name,
          transport = EXCLUDED.transport,
          printer_label = EXCLUDED.printer_label,
          owner_username = EXCLUDED.owner_username,
          is_active = TRUE,
          last_seen_at = now();

    PERFORM public.sgl_cleanup_stale_print_jobs();

    v_claim_next := CASE WHEN lower(trim(coalesce(payload->>'claim_next', 'true'))) IN ('false', '0', 'no') THEN FALSE ELSE TRUE END;
    v_job := NULL;
    IF v_claim_next THEN
      UPDATE public.print_jobs
      SET status = 'printing',
          claimed_by_host = v_host_id,
          claimed_by_user = v_actor_user,
          claimed_at = now()
      WHERE job_id = (
        SELECT job_id FROM public.print_jobs
        WHERE status = 'pending'
        ORDER BY created_at ASC
        LIMIT 1
        FOR UPDATE SKIP LOCKED
      )
      RETURNING * INTO v_job;
    END IF;

    SELECT count(*) INTO v_pending_cnt FROM public.print_jobs WHERE status = 'pending';
    v_hosts_json := public.sgl_get_online_print_hosts();

    RETURN jsonb_build_object(
      'status', 'ok',
      'server_time', v_now_iso,
      'pending_count', v_pending_cnt,
      'online_hosts', v_hosts_json,
      'job', CASE WHEN coalesce(v_job.job_id, '') <> '' THEN jsonb_build_object(
        'job_id', v_job.job_id,
        'anydesk_id', v_job.anydesk_id,
        'iot_id', v_job.iot_id,
        'label_type', v_job.label_type,
        'status', v_job.status,
        'requested_by', v_job.requested_by,
        'created_at', to_char(v_job.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      ) ELSE NULL END
    );
  END IF;

  -- BROWSER PRINT HOST: OFFLINE
  IF v_action = 'print_host_offline' THEN
    IF NOT public.sgl_actor_has_perm(v_actor, 'devices.print_host') THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không có quyền tắt Host máy in (devices.print_host).');
    END IF;
    v_host_id := trim(coalesce(payload->>'host_id', ''));
    IF v_host_id <> '' THEN
      UPDATE public.print_hosts
      SET is_active = FALSE,
          last_seen_at = now()
      WHERE host_id = v_host_id
        AND (owner_username = v_actor_user OR public.sgl_actor_has_perm(v_actor, 'settings.manage'));
    END IF;
    RETURN jsonb_build_object('status', 'ok');
  END IF;

  -- BROWSER PRINT HOST: STATUS & RECENT JOBS
  IF v_action = 'get_print_host_status' THEN
    IF NOT public.sgl_actor_has_perm(v_actor, 'devices.print')
       AND NOT public.sgl_actor_has_perm(v_actor, 'devices.print_host')
       AND NOT public.sgl_actor_has_perm(v_actor, 'devices.view') THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không có quyền xem trạng thái Host máy in.');
    END IF;
    PERFORM public.sgl_cleanup_stale_print_jobs();
    v_hosts_json := public.sgl_get_online_print_hosts();
    SELECT count(*) INTO v_pending_cnt FROM public.print_jobs WHERE status IN ('pending', 'printing');

    IF lower(trim(coalesce(payload->>'include_recent_jobs', 'false'))) IN ('true', '1', 'yes') THEN
      SELECT coalesce(jsonb_agg(sub.obj ORDER BY sub.created_at DESC), '[]'::JSONB) INTO v_jobs_json
      FROM (
        SELECT j.created_at, jsonb_build_object(
          'job_id', j.job_id,
          'anydesk_id', j.anydesk_id,
          'iot_id', j.iot_id,
          'label_type', j.label_type,
          'status', j.status,
          'requested_by', j.requested_by,
          'claimed_by_host', j.claimed_by_host,
          'claimed_by_user', j.claimed_by_user,
          'error_message', j.error_message,
          'created_at', to_char(j.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
          'completed_at', CASE WHEN j.completed_at IS NOT NULL THEN to_char(j.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') ELSE '' END
        ) AS obj
        FROM public.print_jobs j
        WHERE (
          public.sgl_actor_has_perm(v_actor, 'devices.print_host')
          OR public.sgl_actor_has_perm(v_actor, 'settings.manage')
          OR (v_actor_user <> '' AND j.requested_by = v_actor_user)
        )
        ORDER BY j.created_at DESC
        LIMIT 15
      ) sub;
    END IF;

    RETURN jsonb_build_object(
      'status', 'ok',
      'has_online_host', (jsonb_array_length(v_hosts_json) > 0),
      'online_hosts', v_hosts_json,
      'pending_count', v_pending_cnt,
      'recent_jobs', v_jobs_json,
      'server_time', v_now_iso
    );
  END IF;

  -- BROWSER PRINT HOST: ENQUEUE PRINT JOB(S)
  IF v_action = 'enqueue_print_job' THEN
    IF NOT public.sgl_actor_has_perm(v_actor, 'devices.print') THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không có quyền gửi lệnh in tem (devices.print).');
    END IF;
    PERFORM public.sgl_cleanup_stale_print_jobs();
    v_hosts_json := public.sgl_get_online_print_hosts();
    v_req_host := CASE WHEN lower(trim(coalesce(payload->>'require_online_host', 'true'))) IN ('false', '0', 'no') THEN FALSE ELSE TRUE END;
    IF v_req_host AND jsonb_array_length(v_hosts_json) = 0 THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'NO_PRINT_HOST', 'message', 'Hiện chưa có Host máy in trình duyệt nào đang online.');
    END IF;

    v_macs := payload->'items';
    IF jsonb_typeof(v_macs) = 'string' THEN
      BEGIN
        v_macs := (v_macs#>>'{}')::JSONB;
      EXCEPTION WHEN OTHERS THEN
        v_macs := NULL;
      END;
    END IF;
    IF v_macs IS NULL OR jsonb_typeof(v_macs) <> 'array' THEN
      v_macs := jsonb_build_array(jsonb_build_object(
        'anydesk_id', coalesce(payload->>'anydesk_id', ''),
        'iot_id', coalesce(payload->>'iot_id', ''),
        'label_type', coalesce(payload->>'label_type', 'box_15x40')
      ));
    END IF;
    IF jsonb_array_length(v_macs) = 0 THEN
      RETURN jsonb_build_object('status', 'error', 'message', 'Danh sách tem cần in trống.');
    END IF;
    IF jsonb_array_length(v_macs) > 100 THEN
      RETURN jsonb_build_object('status', 'error', 'message', 'Chỉ hỗ trợ tối đa 100 tem mỗi lần gửi.');
    END IF;

    v_job_ids := '[]'::JSONB;
    FOR v_item IN SELECT jsonb_array_elements(v_macs) LOOP
      v_iot := trim(coalesce(v_item->>'iot_id', ''));
      v_label_type := lower(trim(coalesce(v_item->>'label_type', 'box_15x40')));
      IF v_label_type NOT IN ('box_15x40', 'anydesk_barcode', 'anydesk_only', 'iot_barcode') THEN
        v_label_type := 'box_15x40';
      END IF;
      v_ad := public.sgl_norm_ad(v_item->>'anydesk_id');
      IF v_label_type = 'iot_barcode' THEN
        IF v_iot = '' OR lower(v_iot) IN ('-', 'null', 'undefined') THEN
          CONTINUE;
        END IF;
        v_ad := coalesce(nullif(v_ad, ''), v_iot);
      ELSIF v_ad = '' OR lower(v_ad) IN ('chưacó', 'chuaco', 'unknown', 'null', 'undefined') THEN
        CONTINUE;
      END IF;
      v_job_id := 'PRT_' || floor(extract(epoch FROM clock_timestamp()) * 1000)::BIGINT || '_' || encode(extensions.gen_random_bytes(3), 'hex');
      INSERT INTO public.print_jobs (job_id, anydesk_id, iot_id, label_type, status, requested_by)
      VALUES (v_job_id, v_ad, v_iot, v_label_type, 'pending', v_actor_user);
      v_job_ids := v_job_ids || to_jsonb(v_job_id);
    END LOOP;

    IF jsonb_array_length(v_job_ids) = 0 THEN
      RETURN jsonb_build_object('status', 'error', 'message', 'Không có mã AnyDesk hoặc Mã IoT hợp lệ để in tem.');
    END IF;

    RETURN jsonb_build_object(
      'status', 'ok',
      'job_id', v_job_ids->>0,
      'job_ids', v_job_ids,
      'count', jsonb_array_length(v_job_ids),
      'online_hosts', v_hosts_json
    );
  END IF;

  -- BROWSER PRINT HOST: COMPLETE JOB
  IF v_action = 'complete_print_job' THEN
    IF NOT public.sgl_actor_has_perm(v_actor, 'devices.print_host') THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không có quyền xác nhận lệnh in (devices.print_host).');
    END IF;
    v_job_id := trim(coalesce(payload->>'job_id', ''));
    v_host_id := trim(coalesce(payload->>'host_id', ''));
    IF v_job_id = '' THEN
      RETURN jsonb_build_object('status', 'error', 'message', 'Thiếu job_id');
    END IF;
    v_success := lower(trim(coalesce(payload->>'success', 'false'))) IN ('true', '1', 'yes');
    v_err_msg := left(trim(coalesce(payload->>'error_message', '')), 500);

    UPDATE public.print_jobs
    SET status = CASE WHEN v_success THEN 'done' ELSE 'failed' END,
        error_message = CASE WHEN v_success THEN '' ELSE v_err_msg END,
        completed_at = now()
    WHERE job_id = v_job_id
      AND (claimed_by_host = v_host_id OR claimed_by_host = '' OR public.sgl_actor_has_perm(v_actor, 'settings.manage'));
    IF NOT FOUND THEN
      RETURN jsonb_build_object('status', 'error', 'message', 'Không tìm thấy hoặc không có quyền cập nhật lệnh in: ' || v_job_id);
    END IF;

    IF v_host_id <> '' THEN
      UPDATE public.print_hosts
      SET last_seen_at = now(), is_active = TRUE
      WHERE host_id = v_host_id AND owner_username = v_actor_user;
    END IF;

    RETURN jsonb_build_object('status', 'ok', 'job_id', v_job_id);
  END IF;

  -- BROWSER PRINT HOST: CHECK JOB STATUS
  IF v_action = 'get_print_job_status' THEN
    IF NOT public.sgl_actor_has_perm(v_actor, 'devices.print')
       AND NOT public.sgl_actor_has_perm(v_actor, 'devices.print_host') THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không có quyền xem trạng thái lệnh in.');
    END IF;
    PERFORM public.sgl_cleanup_stale_print_jobs();
    v_job_id := trim(coalesce(payload->>'job_id', ''));
    v_macs := payload->'job_ids';
    IF jsonb_typeof(v_macs) = 'string' THEN
      BEGIN
        v_macs := (v_macs#>>'{}')::JSONB;
      EXCEPTION WHEN OTHERS THEN
        v_macs := NULL;
      END;
    END IF;
    IF v_macs IS NULL OR jsonb_typeof(v_macs) <> 'array' THEN
      IF v_job_id <> '' THEN
        v_macs := jsonb_build_array(v_job_id);
      ELSE
        v_macs := '[]'::JSONB;
      END IF;
    END IF;
    IF jsonb_array_length(v_macs) = 0 THEN
      RETURN jsonb_build_object('status', 'error', 'message', 'Thiếu job_id hoặc job_ids.');
    END IF;

    SELECT coalesce(jsonb_agg(sub.obj ORDER BY sub.created_at ASC), '[]'::JSONB) INTO v_jobs_json
    FROM (
      SELECT j.created_at, jsonb_build_object(
        'job_id', j.job_id,
        'anydesk_id', j.anydesk_id,
        'iot_id', j.iot_id,
        'label_type', j.label_type,
        'status', j.status,
        'requested_by', j.requested_by,
        'claimed_by_host', j.claimed_by_host,
        'claimed_by_user', j.claimed_by_user,
        'error_message', j.error_message,
        'created_at', to_char(j.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'completed_at', CASE WHEN j.completed_at IS NOT NULL THEN to_char(j.completed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') ELSE '' END
      ) AS obj
      FROM public.print_jobs j
      WHERE j.job_id IN (SELECT jsonb_array_elements_text(v_macs))
        AND (
          public.sgl_actor_has_perm(v_actor, 'devices.print_host')
          OR public.sgl_actor_has_perm(v_actor, 'settings.manage')
          OR (v_actor_user <> '' AND j.requested_by = v_actor_user)
        )
      LIMIT 100
    ) sub;

    RETURN jsonb_build_object(
      'status', 'ok',
      'job', CASE WHEN jsonb_array_length(v_jobs_json) > 0 THEN v_jobs_json->0 ELSE NULL END,
      'jobs', v_jobs_json
    );
  END IF;

  -- BATCH IMPORT DEVICES
  IF v_action = 'batch_import_devices' THEN
    IF NOT public.sgl_actor_has_perm(v_actor, 'devices.import') THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không có quyền import hàng loạt thiết bị dự án cũ.');
    END IF;
    v_macs := payload->'devices';
    IF jsonb_typeof(v_macs) = 'string' THEN v_macs := (v_macs#>>'{}')::JSONB; END IF;
    IF v_macs IS NULL OR jsonb_typeof(v_macs) <> 'array' THEN RETURN jsonb_build_object('status', 'error', 'message', 'Danh sách devices không hợp lệ'); END IF;

    FOR v_item IN SELECT jsonb_array_elements(v_macs) LOOP
      v_proj := coalesce(nullif(trim(coalesce(v_item->>'project', '')), ''), 'Kho thiết bị');
      IF NOT public.sgl_project_allowed(v_allowed_projs, v_proj) THEN
        RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không được phép import thiết bị vào dự án: ' || v_proj);
      END IF;
      v_mac := public.sgl_norm_mac(v_item->>'mac');
      v_ad := public.sgl_norm_ad(v_item->>'anydesk_id');
      IF v_mac <> '' AND NOT public.sgl_is_placeholder_mac(v_mac) THEN
        SELECT * INTO v_dev FROM public.devices WHERE mac = v_mac LIMIT 1;
        IF FOUND AND NOT public.sgl_project_allowed(v_allowed_projs, v_dev.project) THEN
          RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không được phép ghi đè thiết bị đang thuộc dự án: ' || coalesce(v_dev.project, ''));
        END IF;
      END IF;
      IF v_ad <> '' THEN
        SELECT * INTO v_dev FROM public.devices
        WHERE anydesk_id = v_ad OR mac = ('CHUA_MAC_' || v_ad) OR mac = ('BOX_' || v_ad)
        LIMIT 1;
        IF FOUND AND NOT public.sgl_project_allowed(v_allowed_projs, v_dev.project) THEN
          RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không được phép ghi đè thiết bị đang thuộc dự án: ' || coalesce(v_dev.project, ''));
        END IF;
      END IF;
    END LOOP;

    FOR v_item IN SELECT jsonb_array_elements(v_macs) LOOP
      v_mac := public.sgl_norm_mac(v_item->>'mac');
      v_ad := public.sgl_norm_ad(v_item->>'anydesk_id');
      IF v_mac = '' AND v_ad = '' THEN CONTINUE; END IF;
      IF v_mac = '' THEN v_mac := 'CHUA_MAC_' || v_ad; END IF;
      v_item := v_item - '_allowAutoQaStamp' - '_forceQaDate' - '_bumpOrder' - '_allowOverwriteAnydesk';
      IF NOT public.sgl_actor_has_perm(v_actor, 'qa.manage') THEN
        v_item := v_item - 'qa_date';
      END IF;
      PERFORM public.sgl_upsert_device(v_mac, v_ad, v_item);
      v_cnt := v_cnt + 1;
    END LOOP;
    PERFORM public.sgl_write_audit(v_actor, 'batch_import_devices', 'devices', jsonb_build_object('imported_count', v_cnt));
    RETURN jsonb_build_object('status', 'ok', 'imported_count', v_cnt, 'message', 'Đã nạp thành công ' || v_cnt || ' thiết bị vào Supabase!');
  END IF;

  -- CLEANUP OLD HEARTBEATS (CHONG PHINH BANG LOGS)
  IF v_action = 'cleanup_old_heartbeats' THEN
    IF NOT public.sgl_actor_has_perm(v_actor, 'settings.manage') THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không có quyền dọn dẹp dữ liệu heartbeat cũ.');
    END IF;
    v_ret_days := GREATEST(3, LEAST(90, coalesce(NULLIF(trim(coalesce(payload->>'retention_days', '')), '')::INTEGER, 14)));
    v_batch_lim := GREATEST(1000, LEAST(50000, coalesce(NULLIF(trim(coalesce(payload->>'batch_limit', '')), '')::INTEGER, 20000)));
    WITH doomed AS (
      SELECT id FROM public.heartbeats
      WHERE created_at < now() - make_interval(days => v_ret_days)
      ORDER BY id ASC
      LIMIT v_batch_lim
    )
    DELETE FROM public.heartbeats h USING doomed d WHERE h.id = d.id;
    GET DIAGNOSTICS v_cnt = ROW_COUNT;

    WITH doomed_jobs AS (
      SELECT job_id FROM public.print_jobs
      WHERE status IN ('done', 'failed', 'cancelled')
        AND created_at < now() - make_interval(days => v_ret_days)
      ORDER BY created_at ASC
      LIMIT v_batch_lim
    )
    DELETE FROM public.print_jobs p USING doomed_jobs dj WHERE p.job_id = dj.job_id;

    UPDATE public.print_hosts
    SET is_active = FALSE
    WHERE is_active = TRUE
      AND last_seen_at < now() - interval '1 day';

    DELETE FROM public.login_rate_limits
    WHERE last_fail_at < now() - interval '7 days';

    DELETE FROM public.print_tickets
    WHERE expires_at <= now();

    RETURN jsonb_build_object('status', 'ok', 'deleted', v_cnt, 'retention_days', v_ret_days);
  END IF;

  -- COMPATIBILITY ACTIONS
  IF v_action IN ('sync_project_sheets', 'sync_dashboard') THEN
    IF NOT public.sgl_actor_has_perm(v_actor, 'settings.manage') THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không có quyền đồng bộ tách Sheet hệ thống.');
    END IF;
    SELECT count(*) INTO v_cnt FROM public.devices;
    RETURN jsonb_build_object('status', 'ok', 'total_devices', v_cnt, 'message', 'Đang chạy trực tiếp trên Supabase PostgreSQL (' || v_cnt || ' box) — dữ liệu luôn đồng bộ realtime!');
  END IF;

  IF v_action = 'get_external_sheet_config' THEN
    IF NOT public.sgl_actor_has_perm(v_actor, 'settings.manage') THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không có quyền xem cấu hình Google Sheet ngoài.');
    END IF;
    RETURN jsonb_build_object('status', 'ok', 'config', jsonb_build_object('enabled', false, 'sheet_url', '', 'spreadsheet_id', '', 'sheet_name', '', 'col_anydesk', 'C', 'col_mac', 'D', 'col_iot', 'B', 'col_ics', '', 'start_row', 2, 'filter_projects', '', 'require_iot', false));
  END IF;

  IF v_action = 'get_cmsiot_config_status' THEN
    IF NOT public.sgl_actor_has_perm(v_actor, 'settings.manage') THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không có quyền xem cấu hình SaigonIoT CMS.');
    END IF;
    RETURN jsonb_build_object('status', 'ok', 'configured', false, 'username_hint', '');
  END IF;

  IF v_action = 'get_iot_statuses' THEN
    IF NOT public.sgl_actor_has_perm(v_actor, 'devices.check_iot') THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'FORBIDDEN', 'message', 'Bạn không có quyền kiểm tra trạng thái IoT online (devices.check_iot).');
    END IF;
    RETURN jsonb_build_object('status', 'error', 'message', 'Hành động get_iot_statuses được xử lý qua cầu nối Google Apps Script.');
  END IF;

  RETURN jsonb_build_object('status', 'error', 'message', 'Hành động chưa hỗ trợ trên Supabase: ' || v_action);
END;
$$;

INSERT INTO public.templates(template_name, steps_json, description, created_by, created_at)
VALUES (
  'reinstall_stage1_anydesk',
  '[
  {
    "action": "shell_cmd",
    "params": {
      "cmd": "appops set com.anydesk.anydeskandroid PROJECT_MEDIA allow ; appops set com.anydesk.anydeskandroid SYSTEM_ALERT_WINDOW allow ; settings put secure enabled_accessibility_services com.anydesk.adcontrol.aosp/com.anydesk.adcontrol.AccService:com.anydesk.adcontrol.ad1/com.anydesk.adcontrol.AccService ; settings put secure accessibility_enabled 1 ; dumpsys deviceidle whitelist +com.anydesk.anydeskandroid >/dev/null 2>&1 ; cmd appops set com.anydesk.anydeskandroid RUN_IN_BACKGROUND allow >/dev/null 2>&1 ; cmd appops set com.anydesk.anydeskandroid RUN_ANY_IN_BACKGROUND allow >/dev/null 2>&1 ; true"
    }
  },
  {
    "action": "shell_cmd",
    "params": {
      "cmd": "has_id=\"\" ; for base in /data_mirror/data_de/null/0/com.anydesk.anydeskandroid /data_mirror/data_ce/null/0/com.anydesk.anydeskandroid /data/user_de/0/com.anydesk.anydeskandroid /data/user/0/com.anydesk.anydeskandroid /data/data/com.anydesk.anydeskandroid; do   for f in \"$base/files/.anydesk/system.conf\" \"$base/files/.anydesk/service.conf\"; do     if [ -f \"$f\" ] && grep -q ''ad.anynet.id='' \"$f\" 2>/dev/null; then has_id=\"1\"; fi;   done; done ; if [ -z \"$has_id\" ]; then   monkey -p com.anydesk.anydeskandroid -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1 ;   i=0; while [ $i -lt 10 ]; do sleep 1;     for base in /data_mirror/data_de/null/0/com.anydesk.anydeskandroid /data_mirror/data_ce/null/0/com.anydesk.anydeskandroid /data/user_de/0/com.anydesk.anydeskandroid /data/user/0/com.anydesk.anydeskandroid /data/data/com.anydesk.anydeskandroid; do       if [ -f \"$base/files/.anydesk/system.conf\" ] && grep -q ''ad.anynet.id='' \"$base/files/.anydesk/system.conf\" 2>/dev/null; then i=10; fi;     done; i=$((i+1));   done; fi"
    }
  },
  {
    "action": "shell_cmd",
    "params": {
      "cmd": "monkey -p com.anydesk.anydeskandroid -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1 ; sleep 2"
    }
  }
]',
  'GĐ1: Cài lại AnyDesk + Mật khẩu + Cấp quyền (giữ nguyên mọi app & dự án)',
  'admin',
  to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
)
ON CONFLICT (template_name) DO NOTHING;

-- Auto-cutover only when admin already uses bcrypt and at least one active Service Token exists;
-- never overrides an explicit LEGACY_AUTH_DISABLED setting (including an emergency rollback to 'false').
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.app_settings WHERE key = 'LEGACY_AUTH_DISABLED')
     AND EXISTS (SELECT 1 FROM public.app_users WHERE username = 'admin' AND coalesce(password_hash, '') LIKE '$2%')
     AND EXISTS (SELECT 1 FROM public.api_tokens WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now()))
  THEN
    INSERT INTO public.app_settings(key, value, updated_at)
    VALUES ('LEGACY_AUTH_DISABLED', 'true', now())
    ON CONFLICT (key) DO NOTHING;

    DELETE FROM public.app_settings WHERE key = 'ADMIN_V2_SERVER_HASH';
  END IF;
END;
$$;

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;

REVOKE ALL ON FUNCTION public.sgl_norm_ad(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sgl_norm_mac(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sgl_is_allowed_print_url(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sgl_is_placeholder_mac(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sgl_vn_date() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sgl_norm_qa_date(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sgl_is_error_project(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sgl_has_valid_iot(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sgl_should_auto_qa(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sgl_sha256_hex(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sgl_is_admin(JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sgl_all_permissions() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sgl_role_permissions(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sgl_effective_permissions(TEXT, JSONB, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sgl_project_allowed(JSONB, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sgl_validate_safe_steps(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sgl_resolve_actor(JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sgl_actor_has_perm(JSONB, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sgl_write_audit(JSONB, TEXT, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sgl_record_qa_event(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sgl_upsert_device(TEXT, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sgl_cleanup_stale_print_jobs() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sgl_get_online_print_hosts() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sgl_get_kill_switch_state() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sgl_check_login_rate_limit(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sgl_record_login_failure(TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sgl_service_scope_permissions(TEXT) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.sgl_webhook(JSONB) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
