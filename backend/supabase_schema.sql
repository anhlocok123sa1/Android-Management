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

CREATE INDEX IF NOT EXISTS idx_devices_anydesk ON public.devices (anydesk_id);
CREATE INDEX IF NOT EXISTS idx_devices_project ON public.devices (project);
CREATE INDEX IF NOT EXISTS idx_devices_iot_id  ON public.devices (iot_id);
CREATE INDEX IF NOT EXISTS idx_devices_qa_date ON public.devices (qa_date);
CREATE INDEX IF NOT EXISTS idx_devices_updated_at ON public.devices (updated_at DESC);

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

CREATE INDEX IF NOT EXISTS idx_tasks_target_mac_status ON public.tasks (target_mac, status);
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

CREATE INDEX IF NOT EXISTS idx_heartbeats_mac_created ON public.heartbeats (mac, created_at DESC);

CREATE TABLE IF NOT EXISTS public.app_settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. BẬT BẢO MẬT ROW LEVEL SECURITY (CHẶN TRUY CẬP BẢNG TRỰC TIẾP TỪ PUBLISHABLE KEY)
ALTER TABLE public.devices      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.qa_logs      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tasks        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.templates    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.heartbeats   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_settings ENABLE ROW LEVEL SECURITY;

-- 3. CÁC HÀM TIỆN ÍCH CHUẨN HÓA & XÁC THỰC ADMIN (SHA-256 + PEPPER)
CREATE OR REPLACE FUNCTION public.sgl_norm_ad(val TEXT)
RETURNS TEXT LANGUAGE SQL IMMUTABLE AS $$
  SELECT trim(regexp_replace(coalesce(val, ''), E'[\\s\\-\\u200B-\\u200D\\uFEFF]+', '', 'g'));
$$;

CREATE OR REPLACE FUNCTION public.sgl_norm_mac(val TEXT)
RETURNS TEXT LANGUAGE SQL IMMUTABLE AS $$
  SELECT upper(trim(regexp_replace(coalesce(val, ''), '[:\\-\\s]+', '', 'g')));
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
  v_v2_hash TEXT := '';
  v_tok_hash TEXT := '';
  v_leg_hash TEXT := '';
BEGIN
  IF current_user = 'service_role' THEN
    RETURN TRUE;
  END IF;
  IF v_tok = '' AND v_leg = '' THEN
    RETURN FALSE;
  END IF;

  SELECT coalesce(value, '') INTO v_v2_hash FROM public.app_settings WHERE key = 'ADMIN_V2_SERVER_HASH';
  IF v_tok <> '' THEN v_tok_hash := public.sgl_sha256_hex(v_tok || ':' || c_pepper); END IF;
  IF v_leg <> '' THEN v_leg_hash := public.sgl_sha256_hex(v_leg || ':' || c_pepper); END IF;

  IF v_v2_hash <> '' AND v_tok_hash = v_v2_hash THEN
    RETURN TRUE;
  END IF;
  IF v_tok_hash = c_expected OR v_leg_hash = c_expected THEN
    RETURN TRUE;
  END IF;
  RETURN FALSE;
END;
$$;

-- 4. STATE MACHINE GHI NHẬN LƯỢT QA (QA_LOGS)
CREATE OR REPLACE FUNCTION public.sgl_record_qa_event(
  p_anydesk TEXT,
  p_mac TEXT,
  p_iot TEXT,
  p_project TEXT,
  p_qa_date TEXT,
  p_source TEXT,
  p_notes TEXT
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
    INSERT INTO public.qa_logs(log_id, qa_date, qa_month, "timestamp", anydesk_id, mac, iot_id, project, result, qa_round, source, notes)
    VALUES (v_new_id, v_ev_date, v_ev_month, v_now_iso, v_ad, v_mac, v_iot, v_proj, v_target_res, 1, v_src, v_notes);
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
            notes = CASE WHEN v_notes <> '' THEN v_notes ELSE notes END
        WHERE log_id = v_last.log_id;
        RETURN jsonb_build_object('action', 'flipped_pass_to_error', 'log_id', v_last.log_id, 'qa_date', coalesce(nullif(v_last.qa_date, ''), v_ev_date), 'qa_month', coalesce(nullif(v_last_month, ''), v_ev_month), 'result', 'ERROR', 'qa_round', coalesce(v_last.qa_round, v_cnt));
      ELSE
        v_new_id := 'QA_' || (extract(epoch FROM clock_timestamp()) * 1000)::BIGINT || '_' || floor(random() * 10000)::INT;
        INSERT INTO public.qa_logs(log_id, qa_date, qa_month, "timestamp", anydesk_id, mac, iot_id, project, result, qa_round, source, notes)
        VALUES (v_new_id, v_ev_date, v_ev_month, v_now_iso, v_ad, v_mac, v_iot, v_proj, 'ERROR', v_cnt + 1, v_src, v_notes);
        RETURN jsonb_build_object('action', 'created', 'log_id', v_new_id, 'qa_date', v_ev_date, 'qa_month', v_ev_month, 'result', 'ERROR', 'qa_round', v_cnt + 1);
      END IF;
    ELSE
      IF v_last_month = v_ev_month THEN
        UPDATE public.qa_logs
        SET project = CASE WHEN v_proj <> '' THEN v_proj ELSE project END,
            anydesk_id = CASE WHEN v_ad <> '' THEN v_ad ELSE anydesk_id END,
            mac = CASE WHEN v_has_real_mac THEN v_mac ELSE mac END,
            iot_id = CASE WHEN public.sgl_has_valid_iot(v_iot) THEN v_iot ELSE iot_id END,
            notes = CASE WHEN v_notes <> '' THEN v_notes ELSE notes END
        WHERE log_id = v_last.log_id;
      END IF;
      RETURN jsonb_build_object('action', 'updated_existing_pass', 'log_id', v_last.log_id, 'qa_date', coalesce(nullif(v_last.qa_date, ''), v_ev_date), 'qa_month', coalesce(nullif(v_last_month, ''), v_ev_month), 'result', 'PASS', 'qa_round', coalesce(v_last.qa_round, v_cnt));
    END IF;
  END IF;

  -- Lan gan nhat la ERROR
  IF v_target_res = 'PASS' THEN
    v_new_id := 'QA_' || (extract(epoch FROM clock_timestamp()) * 1000)::BIGINT || '_' || floor(random() * 10000)::INT;
    INSERT INTO public.qa_logs(log_id, qa_date, qa_month, "timestamp", anydesk_id, mac, iot_id, project, result, qa_round, source, notes)
    VALUES (v_new_id, v_ev_date, v_ev_month, v_now_iso, v_ad, v_mac, v_iot, v_proj, 'PASS', v_cnt + 1, v_src, v_notes);
    RETURN jsonb_build_object('action', 'created', 'log_id', v_new_id, 'qa_date', v_ev_date, 'qa_month', v_ev_month, 'result', 'PASS', 'qa_round', v_cnt + 1);
  ELSE
    BEGIN
      v_last_ts := NULLIF(trim(v_last."timestamp"), '')::TIMESTAMPTZ;
    EXCEPTION WHEN OTHERS THEN
      v_last_ts := NULL;
    END;
    IF v_src = 'register_device' AND (coalesce(v_last.qa_date, '') <> v_ev_date OR (v_last_ts IS NOT NULL AND now() - v_last_ts > interval '5 minutes')) THEN
      v_new_id := 'QA_' || (extract(epoch FROM clock_timestamp()) * 1000)::BIGINT || '_' || floor(random() * 10000)::INT;
      INSERT INTO public.qa_logs(log_id, qa_date, qa_month, "timestamp", anydesk_id, mac, iot_id, project, result, qa_round, source, notes)
      VALUES (v_new_id, v_ev_date, v_ev_month, v_now_iso, v_ad, v_mac, v_iot, v_proj, 'ERROR', v_cnt + 1, v_src, v_notes);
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

  IF v_has_mac AND v_has_ad AND v_mac_row.mac <> v_ad_row.mac THEN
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
  ELSIF v_has_ad THEN
    v_target := v_ad_row;
    v_old_pk := v_ad_row.mac;
    v_has_target := TRUE;
    IF public.sgl_is_placeholder_mac(v_ad_row.mac) OR (v_mac <> '' AND NOT public.sgl_is_placeholder_mac(v_mac) AND v_ad_row.mac <> v_mac) THEN
      v_matched_by_ad := TRUE;
    END IF;
  ELSIF v_has_mac THEN
    v_target := v_mac_row;
    v_old_pk := v_mac_row.mac;
    v_has_target := TRUE;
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
  IF v_ad <> '' THEN v_target.anydesk_id := v_ad; ELSE v_target.anydesk_id := coalesce(v_target.anydesk_id, ''); END IF;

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
    VALUES (v_target.mac, v_target.anydesk_id, v_target.project, v_target.software, v_target.mac_ics, v_target.iot_id, v_target.imei_sim, v_target.status, v_target.last_seen, v_target.app_version, v_target.storage_mb, v_target.task_id, v_target.notes, v_target.qa_date, now());
  ELSE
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
        updated_at = now()
    WHERE mac = v_old_pk;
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

-- 6. ENTRY POINT CHÍNH: POST /rest/v1/rpc/sgl_webhook (TƯƠNG THÍCH 100% VỚI WEB & ANDROID AGENT)
CREATE OR REPLACE FUNCTION public.sgl_webhook(payload JSONB DEFAULT '{}'::JSONB)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, extensions AS $$
DECLARE
  v_action TEXT := trim(coalesce(payload->>'action', ''));
  v_is_admin BOOLEAN;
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
  v_admin_actions TEXT[] := ARRAY[
    'assign_project','update_iot_id','set_qa_date','get_qa_logs','delete_qa_log',
    'create_task','save_template','batch_import_devices','sync_project_sheets','sync_dashboard',
    'get_devices','get_device_updates','get_templates','get_tasks','verify_auth',
    'get_external_sheet_config','save_external_sheet_config','sync_device_to_external_sheet',
    'get_cmsiot_config_status','save_cmsiot_config','get_iot_statuses'
  ];
BEGIN
  IF v_action = '' THEN
    RETURN jsonb_build_object(
      'status', 'ok',
      'version', '4.0.0-supabase',
      'backend', 'supabase',
      'message', 'SGL Smart Broadcast Supabase API is online',
      'timestamp', v_now_iso
    );
  END IF;

  v_is_admin := public.sgl_is_admin(payload);
  IF v_action = ANY(v_admin_actions) AND NOT v_is_admin THEN
    RETURN jsonb_build_object(
      'status', 'error',
      'code', 'UNAUTHORIZED',
      'message', 'Từ chối truy cập: Yêu cầu xác thực Quản trị viên.'
    );
  END IF;

  -- AUTH
  IF v_action = 'bind_v2_auth' THEN
    IF trim(coalesce(payload->>'auth_token', '')) = '' OR trim(coalesce(payload->>'legacy_token', '')) = '' THEN
      RETURN jsonb_build_object('status', 'error', 'message', 'Thiếu thông tin khóa V2.');
    END IF;
    IF public.sgl_sha256_hex(trim(payload->>'legacy_token') || ':SGL_SERVER_PEPPER_2026') <> '9a2ab7e32ba82f927abcd5fa6e9ad5d0db04fbccafee5597153184a5284b32a4' THEN
      RETURN jsonb_build_object('status', 'error', 'code', 'UNAUTHORIZED', 'message', 'Không thể xác thực chữ ký gốc.');
    END IF;
    INSERT INTO public.app_settings(key, value, updated_at)
    VALUES ('ADMIN_V2_SERVER_HASH', public.sgl_sha256_hex(trim(payload->>'auth_token') || ':SGL_SERVER_PEPPER_2026'), now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();
    RETURN jsonb_build_object('status', 'ok', 'v2_bound', true);
  END IF;

  IF v_action = 'verify_auth' THEN
    RETURN jsonb_build_object('status', 'ok', 'authenticated', true, 'version', '4.0.0-supabase', 'backend', 'supabase');
  END IF;

  -- READ: GET_DEVICES
  IF v_action = 'get_devices' THEN
    SELECT coalesce(jsonb_agg(
      jsonb_build_object(
        'mac', d.mac,
        'anydesk_id', d.anydesk_id,
        'project', coalesce(nullif(d.project, ''), 'Kho thiết bị'),
        'software', coalesce(nullif(d.software, ''), 'Radio 3.6'),
        'mac_ics', d.mac_ics,
        'iot_id', d.iot_id,
        'imei_sim', d.imei_sim,
        'status', CASE
          WHEN lower(d.status) = 'busy' THEN 'busy'
          WHEN d.last_seen <> '' AND (
            CASE WHEN d.last_seen ~ '^\d{4}-\d{2}-\d{2}T' THEN (now() - d.last_seen::TIMESTAMPTZ) <= interval '12 minutes' ELSE FALSE END
          ) THEN 'online'
          ELSE 'offline'
        END,
        'last_seen', d.last_seen,
        'app_version', d.app_version,
        'storage_mb', d.storage_mb,
        'task_id', d.task_id,
        'notes', d.notes,
        'qa_date', d.qa_date
      ) ORDER BY d.created_at ASC
    ), '[]'::JSONB) INTO v_res
    FROM public.devices d;

    RETURN jsonb_build_object('status', 'ok', 'version', '4.1.0-supabase', 'backend', 'supabase', 'server_time', v_now_iso, 'devices', v_res);
  END IF;

  -- READ: GET_DEVICE_UPDATES (DELTA REALTIME SYNC — CHI TAI CAC BOX VUA THAY DOI, SIEU NHE < 100 BYTES KHI KHONG DOI)
  IF v_action = 'get_device_updates' THEN
    BEGIN
      v_since_ts := NULLIF(trim(coalesce(payload->>'since', '')), '')::TIMESTAMPTZ;
    EXCEPTION WHEN OTHERS THEN
      v_since_ts := NULL;
    END;
    IF v_since_ts IS NULL THEN
      v_since_ts := now() - interval '30 seconds';
    END IF;

    SELECT
      coalesce(jsonb_agg(sub.obj ORDER BY sub.updated_at ASC), '[]'::JSONB),
      to_char(max(sub.updated_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
    INTO v_res, v_max_upd
    FROM (
      SELECT d.updated_at, jsonb_build_object(
        'mac', d.mac,
        'anydesk_id', d.anydesk_id,
        'project', coalesce(nullif(d.project, ''), 'Kho thiết bị'),
        'software', coalesce(nullif(d.software, ''), 'Radio 3.6'),
        'mac_ics', d.mac_ics,
        'iot_id', d.iot_id,
        'imei_sim', d.imei_sim,
        'status', CASE
          WHEN lower(d.status) = 'busy' THEN 'busy'
          WHEN d.last_seen <> '' AND (
            CASE WHEN d.last_seen ~ '^\d{4}-\d{2}-\d{2}T' THEN (now() - d.last_seen::TIMESTAMPTZ) <= interval '12 minutes' ELSE FALSE END
          ) THEN 'online'
          ELSE 'offline'
        END,
        'last_seen', d.last_seen,
        'app_version', d.app_version,
        'storage_mb', d.storage_mb,
        'task_id', d.task_id,
        'notes', d.notes,
        'qa_date', d.qa_date,
        'updated_at', to_char(d.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      ) AS obj
      FROM public.devices d
      WHERE d.updated_at > v_since_ts
      ORDER BY d.updated_at ASC
      LIMIT 200
    ) sub;

    RETURN jsonb_build_object(
      'status', 'ok',
      'version', '4.1.0-supabase',
      'backend', 'supabase',
      'server_time', v_now_iso,
      'next_cursor', coalesce(
        v_max_upd,
        to_char(GREATEST(v_since_ts, now() - interval '3 seconds') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      ),
      'devices', v_res
    );
  END IF;

  -- READ: GET_TEMPLATES
  IF v_action = 'get_templates' THEN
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
    RETURN jsonb_build_object('status', 'ok', 'templates', v_res);
  END IF;

  -- READ: GET_TASKS (50 gan nhat)
  IF v_action = 'get_tasks' THEN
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
      WHERE (v_mac = '' OR upper(t.target_mac) = v_mac)
      ORDER BY t.created_at DESC
      LIMIT 50
    ) sub;
    RETURN jsonb_build_object('status', 'ok', 'tasks', v_res);
  END IF;

  -- READ: GET_QA_LOGS (ho tro loc theo thang de tiet kiem bang thong!)
  IF v_action = 'get_qa_logs' THEN
    v_filter_month := trim(coalesce(payload->>'month', ''));
    SELECT coalesce(jsonb_agg(
      jsonb_build_object(
        'log_id', q.log_id,
        'qa_date', q.qa_date,
        'qa_month', q.qa_month,
        'timestamp', q."timestamp",
        'anydesk_id', q.anydesk_id,
        'mac', q.mac,
        'iot_id', q.iot_id,
        'project', q.project,
        'result', q.result,
        'qa_round', q.qa_round,
        'source', q.source,
        'notes', q.notes
      ) ORDER BY q.qa_date DESC, q."timestamp" DESC
    ), '[]'::JSONB) INTO v_res
    FROM public.qa_logs q
    WHERE (v_filter_month = '' OR v_filter_month !~ '^\d{4}-\d{2}$' OR q.qa_month = v_filter_month);
    RETURN jsonb_build_object('status', 'ok', 'logs', v_res);
  END IF;

  -- DELETE QA LOG
  IF v_action = 'delete_qa_log' THEN
    v_tid := trim(coalesce(payload->>'log_id', ''));
    IF v_tid = '' THEN RETURN jsonb_build_object('status', 'error', 'message', 'Thiếu log_id'); END IF;
    DELETE FROM public.qa_logs WHERE log_id = v_tid;
    IF NOT FOUND THEN RETURN jsonb_build_object('status', 'error', 'message', 'Không tìm thấy dòng QA log: ' || v_tid); END IF;
    RETURN jsonb_build_object('status', 'ok', 'deleted_log_id', v_tid, 'message', 'Đã xóa lượt QA thành công.');
  END IF;

  -- HEARTBEAT (ANDROID BOX AGENT)
  IF v_action = 'heartbeat' THEN
    v_mac := public.sgl_norm_mac(payload->>'mac');
    IF v_mac = '' THEN RETURN jsonb_build_object('status', 'error', 'message', 'Thiếu tham số bắt buộc: mac'); END IF;
    v_ad := public.sgl_norm_ad(payload->>'anydesk_id');

    PERFORM public.sgl_upsert_device(v_mac, v_ad, jsonb_build_object(
      'mac', v_mac,
      'anydesk_id', v_ad,
      'status', 'online',
      'last_seen', v_now_iso,
      'app_version', coalesce(payload->>'app_version', ''),
      'storage_mb', coalesce(payload->>'storage_mb', ''),
      'task_id', coalesce(payload->>'current_task', ''),
      'software', trim(coalesce(payload->>'software', '')),
      'mac_ics', trim(coalesce(payload->>'mac_ics', ''))
    ));

    INSERT INTO public.heartbeats(mac, "timestamp", ram_mb, storage_mb, current_task, app_version, ip)
    VALUES (
      v_mac,
      v_now_iso,
      coalesce(nullif(regexp_replace(coalesce(payload->>'ram_mb', ''), '[^0-9.]', '', 'g'), '')::NUMERIC, 0),
      coalesce(nullif(regexp_replace(coalesce(payload->>'storage_mb', ''), '[^0-9.]', '', 'g'), '')::NUMERIC, 0),
      coalesce(payload->>'current_task', ''),
      coalesce(payload->>'app_version', ''),
      coalesce(payload->>'ip', '')
    );

    SELECT * INTO v_task FROM public.tasks WHERE upper(target_mac) = v_mac AND lower(status) = 'pending' ORDER BY created_at ASC LIMIT 1;
    IF FOUND THEN
      SELECT coalesce(steps_json, '[]') INTO v_steps FROM public.templates WHERE lower(template_name) = lower(v_task.template_name) LIMIT 1;
      v_pending := jsonb_build_object('task_id', v_task.task_id, 'template_name', v_task.template_name, 'steps_json', coalesce(v_steps, '[]'));
    ELSE
      v_pending := NULL;
    END IF;

    RETURN jsonb_build_object('status', 'ok', 'pending_task', v_pending);
  END IF;

  -- CLAIM TASK
  IF v_action = 'claim_task' THEN
    v_tid := trim(coalesce(payload->>'task_id', ''));
    v_mac := public.sgl_norm_mac(payload->>'mac');
    IF v_tid <> '' THEN
      SELECT * INTO v_task FROM public.tasks WHERE task_id = v_tid LIMIT 1;
    ELSIF v_mac <> '' THEN
      SELECT * INTO v_task FROM public.tasks WHERE upper(target_mac) = v_mac AND lower(status) = 'pending' ORDER BY created_at ASC LIMIT 1;
    ELSE
      RETURN jsonb_build_object('status', 'error', 'message', 'Thiếu task_id hoặc mac');
    END IF;
    IF NOT FOUND THEN RETURN jsonb_build_object('status', 'error', 'message', 'Không tìm thấy task'); END IF;
    IF lower(v_task.status) <> 'pending' THEN RETURN jsonb_build_object('status', 'already_claimed'); END IF;

    UPDATE public.tasks SET status = 'claimed', claimed_at = v_now_iso WHERE task_id = v_task.task_id;
    IF v_mac <> '' THEN
      UPDATE public.devices SET status = 'busy', task_id = v_task.task_id, last_seen = v_now_iso, updated_at = now() WHERE mac = v_mac;
    END IF;
    RETURN jsonb_build_object('status', 'ok', 'task_id', v_task.task_id);
  END IF;

  -- COMPLETE TASK
  IF v_action = 'complete_task' THEN
    v_tid := trim(coalesce(payload->>'task_id', ''));
    v_mac := public.sgl_norm_mac(payload->>'mac');
    IF v_tid = '' THEN RETURN jsonb_build_object('status', 'error', 'message', 'Thiếu task_id'); END IF;

    v_result_str := CASE WHEN jsonb_typeof(payload->'result') IN ('object', 'array') THEN (payload->'result')::TEXT ELSE coalesce(payload->>'result', '') END;
    UPDATE public.tasks
    SET status = CASE WHEN lower(coalesce(payload->>'success', 'false')) IN ('true', '1') THEN 'completed' ELSE 'failed' END,
        completed_at = v_now_iso,
        result = v_result_str
    WHERE task_id = v_tid;
    IF NOT FOUND THEN RETURN jsonb_build_object('status', 'error', 'message', 'Không tìm thấy task: ' || v_tid); END IF;

    IF v_mac <> '' THEN
      v_m := regexp_match(v_result_str, 'mac_ics=([a-fA-F0-9]+)', 'i');
      UPDATE public.devices
      SET status = 'online',
          task_id = '',
          last_seen = v_now_iso,
          mac_ics = coalesce(nullif(trim(coalesce(payload->>'mac_ics', '')), ''), CASE WHEN v_m IS NOT NULL THEN v_m[1] ELSE mac_ics END),
          software = coalesce(nullif(trim(coalesce(payload->>'software', '')), ''), software),
          project = coalesce(nullif(trim(coalesce(payload->>'project', '')), ''), project),
          updated_at = now()
      WHERE mac = v_mac;
    END IF;
    RETURN jsonb_build_object('status', 'ok');
  END IF;

  -- REGISTER DEVICE
  IF v_action = 'register_device' THEN
    v_mac := public.sgl_norm_mac(payload->>'mac');
    v_ad := public.sgl_norm_ad(payload->>'anydesk_id');
    IF v_mac = '' AND v_ad = '' THEN RETURN jsonb_build_object('status', 'error', 'message', 'Thiếu mac hoặc anydesk_id'); END IF;
    IF v_mac = '' AND v_ad <> '' THEN v_mac := 'CHUA_MAC_' || v_ad; END IF;

    IF NOT v_is_admin THEN
      IF public.sgl_is_placeholder_mac(v_mac) OR v_mac !~ '^[0-9A-F]{12}$' THEN
        RETURN jsonb_build_object('status', 'error', 'code', 'UNAUTHORIZED', 'message', 'Chỉ Quản trị viên mới được phép thêm Box lẻ.');
      END IF;
      payload := payload - 'project' - 'iot_id' - 'imei_sim' - 'notes' - 'qa_date';
    END IF;

    v_preserve_ls := v_is_admin OR lower(trim(coalesce(payload->>'preserve_last_seen', ''))) IN ('true', '1', 'yes');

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
      '_allowAutoQaStamp', v_is_admin,
      '_forceQaDate', (v_is_admin AND trim(coalesce(payload->>'qa_date', '')) <> ''),
      '_bumpOrder', v_is_admin
    ));

    v_qa_ev := NULL;
    IF v_is_admin THEN
      v_qa_ev := public.sgl_record_qa_event(
        coalesce(nullif(v_res->>'anydesk_id', ''), v_ad),
        v_res->>'mac',
        coalesce(v_res->>'iot_id', ''),
        coalesce(v_res->>'project', ''),
        coalesce(payload->>'qa_date', ''),
        'register_device',
        coalesce(v_res->>'notes', '')
      );
      IF v_qa_ev->>'action' = 'created' AND coalesce(v_qa_ev->>'qa_date', '') <> '' THEN
        UPDATE public.devices SET qa_date = v_qa_ev->>'qa_date', updated_at = now() WHERE mac = v_res->>'mac';
        v_res := jsonb_set(v_res, '{qa_date}', to_jsonb(v_qa_ev->>'qa_date'));
      END IF;
    END IF;

    RETURN v_res || jsonb_build_object('status', 'ok', 'qa_event', v_qa_ev, 'device_status', v_res->>'status');
  END IF;

  -- UPDATE IOT ID & ANYDESK (CO UU TIEN DONG GOC + TU GOP/XOA DONG CHO CHUA_MAC_ TRUNG LAP)
  IF v_action = 'update_iot_id' THEN
    v_old_ad := public.sgl_norm_ad(payload->>'old_anydesk_id');
    v_ad := public.sgl_norm_ad(payload->>'anydesk_id');
    v_mac := public.sgl_norm_mac(payload->>'mac');
    v_iot := trim(coalesce(payload->>'iot_id', ''));

    IF v_old_ad = '' AND v_ad = '' AND v_mac = '' THEN
      RETURN jsonb_build_object('status', 'error', 'message', 'Thiếu thông tin nhận diện thiết bị');
    END IF;

    -- 1. Tim DONG GOC dang duoc chinh sua theo thu tu uu tien chat che (KHONG bat nham dong moi truoc!)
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
      -- 2. Kiem tra xem ma AnyDesk moi (v_ad) da ton tai tren MOT DONG KHAC hay chua
      v_has_target_dev := FALSE;
      IF v_ad <> '' THEN
        SELECT * INTO v_target_dev FROM public.devices
        WHERE mac <> v_dev.mac
          AND (anydesk_id = v_ad OR mac = 'CHUA_MAC_' || v_ad OR mac = 'BOX_' || v_ad)
        ORDER BY CASE WHEN public.sgl_is_placeholder_mac(mac) THEN 1 ELSE 0 END ASC
        LIMIT 1;
        v_has_target_dev := FOUND;
      END IF;

      -- 2A. Dong goc la dong cho (CHUA_MAC_...) nhung AnyDesk moi da ton tai (VD: box that trong Kho thiet bi)
      --     -> Gop du an/IoT/thong tin sang dong dich va XOA DONG CHO CU (chong trung dong & trung QA_Logs!)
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

        UPDATE public.devices
        SET iot_id = v_iot,
            anydesk_id = v_ad,
            project = v_final_proj,
            software = CASE WHEN coalesce(trim(software), '') IN ('', 'Chưa đồng bộ') AND coalesce(trim(v_dev.software), '') <> '' THEN v_dev.software ELSE software END,
            mac_ics = coalesce(nullif(trim(mac_ics), ''), v_dev.mac_ics),
            imei_sim = coalesce(nullif(trim(imei_sim), ''), v_dev.imei_sim),
            notes = coalesce(nullif(trim(notes), ''), v_dev.notes),
            qa_date = v_qa_date,
            created_at = clock_timestamp(),
            updated_at = now()
        WHERE mac = v_target_dev.mac;

        DELETE FROM public.devices WHERE mac = v_dev.mac;

        -- Chuyen / chong trung QA_Logs cua dong CHUA_MAC cu sang dong dich
        SELECT EXISTS(
          SELECT 1 FROM public.qa_logs
          WHERE (v_ad <> '' AND anydesk_id = v_ad)
             OR (NOT public.sgl_is_placeholder_mac(v_target_dev.mac) AND mac = v_target_dev.mac)
        ) INTO v_has_log;
        IF v_has_log THEN
          DELETE FROM public.qa_logs
          WHERE mac = v_dev.mac OR (v_dev.anydesk_id <> '' AND anydesk_id = v_dev.anydesk_id);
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
          coalesce(nullif(trim(v_target_dev.notes), ''), v_dev.notes)
        );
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
          'qa_date', v_qa_date
        );
      END IF;

      -- 2B. Dong goc co MAC that, dong trung v_ad la dong cho (CHUA_MAC_...) -> Gop vao dong MAC that va xoa dong cho
      IF v_has_target_dev AND NOT public.sgl_is_placeholder_mac(v_dev.mac) AND public.sgl_is_placeholder_mac(v_target_dev.mac) THEN
        v_final_proj := CASE
          WHEN coalesce(trim(v_dev.project), '') NOT IN ('', 'Kho thiết bị') THEN trim(v_dev.project)
          ELSE coalesce(nullif(trim(v_target_dev.project), ''), 'Kho thiết bị')
        END;
        v_qa_date := coalesce(nullif(public.sgl_norm_qa_date(v_dev.qa_date), ''), public.sgl_norm_qa_date(v_target_dev.qa_date));
        IF v_qa_date = '' AND public.sgl_should_auto_qa(v_final_proj, v_iot) THEN
          v_qa_date := public.sgl_vn_date();
        END IF;

        DELETE FROM public.devices WHERE mac = v_target_dev.mac;

        UPDATE public.devices
        SET iot_id = v_iot,
            anydesk_id = v_ad,
            project = v_final_proj,
            mac_ics = coalesce(nullif(trim(mac_ics), ''), v_target_dev.mac_ics),
            imei_sim = coalesce(nullif(trim(imei_sim), ''), v_target_dev.imei_sim),
            notes = coalesce(nullif(trim(notes), ''), v_target_dev.notes),
            qa_date = v_qa_date,
            updated_at = now()
        WHERE mac = v_dev.mac;

        DELETE FROM public.qa_logs WHERE mac = v_target_dev.mac;
        UPDATE public.qa_logs
        SET anydesk_id = v_ad, iot_id = CASE WHEN v_iot <> '' THEN v_iot ELSE iot_id END, project = v_final_proj
        WHERE mac = v_dev.mac OR (v_dev.anydesk_id <> '' AND anydesk_id = v_dev.anydesk_id);

        PERFORM public.sgl_record_qa_event(v_ad, v_dev.mac, v_iot, v_final_proj, v_qa_date, 'update_iot_id', v_dev.notes);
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
          'qa_date', v_qa_date
        );
      END IF;

      -- 2C. Ca 2 dong deu co MAC that khac nhau -> Chan ghi de neu box dich da co IoT khac; neu trong thi chuyen IoT & xoa IoT o box cu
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

        UPDATE public.devices
        SET iot_id = v_iot,
            anydesk_id = v_ad,
            project = v_final_proj,
            qa_date = v_qa_date,
            created_at = clock_timestamp(),
            updated_at = now()
        WHERE mac = v_target_dev.mac;

        UPDATE public.devices
        SET iot_id = '',
            project = CASE WHEN coalesce(trim(project), '') NOT IN ('', 'Kho thiết bị') THEN 'Kho thiết bị' ELSE project END,
            updated_at = now()
        WHERE mac = v_dev.mac;

        PERFORM public.sgl_record_qa_event(v_ad, v_target_dev.mac, v_iot, v_final_proj, v_qa_date, 'update_iot_id', v_target_dev.notes);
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
          'qa_date', v_qa_date
        );
      END IF;

      -- 2D. Truong hop binh thuong (AnyDesk moi chua ton tai tren dong khac): cap nhat tai cho
      v_final_mac := CASE WHEN v_ad <> '' AND public.sgl_is_placeholder_mac(v_dev.mac) THEN 'CHUA_MAC_' || v_ad ELSE v_dev.mac END;
      v_qa_date := public.sgl_norm_qa_date(v_dev.qa_date);
      IF v_qa_date = '' AND public.sgl_should_auto_qa(v_dev.project, v_iot) THEN
        v_qa_date := public.sgl_vn_date();
      END IF;

      UPDATE public.devices
      SET iot_id = v_iot,
          anydesk_id = CASE WHEN v_ad <> '' THEN v_ad ELSE anydesk_id END,
          mac = v_final_mac,
          qa_date = v_qa_date,
          updated_at = now()
      WHERE mac = v_dev.mac;

      -- Cap nhat luon AnyDesk/MAC trong QA_Logs de khong bi tinh trung luot QA khi sua AnyDesk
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
        v_iot, v_dev.project, v_qa_date, 'update_iot_id', v_dev.notes
      );
      RETURN jsonb_build_object(
        'status', 'ok',
        'message', 'Đã cập nhật AnyDesk & Mã IoT trên Supabase!',
        'mac', v_final_mac,
        'project', v_dev.project,
        'old_anydesk_id', coalesce(nullif(v_old_ad, ''), v_dev.anydesk_id),
        'anydesk_id', coalesce(nullif(v_ad, ''), v_dev.anydesk_id),
        'iot_id', v_iot,
        'qa_date', v_qa_date
      );
    ELSE
      v_res := public.sgl_upsert_device(coalesce(nullif(v_mac, ''), 'CHUA_MAC_' || v_ad), v_ad, jsonb_build_object('iot_id', v_iot, 'project', 'Kho thiết bị'));
      RETURN jsonb_build_object('status', 'ok', 'message', 'Đã tạo mới & cập nhật Mã IoT!', 'mac', v_res->>'mac', 'project', v_res->>'project', 'anydesk_id', v_ad, 'iot_id', v_iot, 'qa_date', v_res->>'qa_date');
    END IF;
  END IF;

  -- ASSIGN PROJECT (BATCH TRONG 1 TRANSACTION)
  IF v_action = 'assign_project' THEN
    v_proj := trim(coalesce(payload->>'project', ''));
    v_soft := trim(coalesce(payload->>'software', ''));
    v_macs := payload->'target_macs';
    IF v_proj = '' THEN RETURN jsonb_build_object('status', 'error', 'message', 'Thiếu project'); END IF;
    IF jsonb_typeof(v_macs) = 'string' THEN v_macs := (v_macs#>>'{}')::JSONB; END IF;
    IF v_macs IS NULL OR jsonb_typeof(v_macs) <> 'array' THEN RETURN jsonb_build_object('status', 'error', 'message', 'target_macs không hợp lệ'); END IF;

    v_qa_date := public.sgl_vn_date();
    FOR v_elem IN SELECT jsonb_array_elements_text(v_macs) LOOP
      v_mac := public.sgl_norm_mac(v_elem);
      SELECT * INTO v_dev FROM public.devices WHERE mac = v_mac LIMIT 1;
      IF NOT FOUND THEN CONTINUE; END IF;

      v_qa_ev := public.sgl_record_qa_event(v_dev.anydesk_id, v_dev.mac, v_dev.iot_id, v_proj, v_qa_date, 'assign_project', v_dev.notes);
      IF v_qa_ev->>'action' IN ('created', 'flipped_pass_to_error') THEN v_qa_ev_cnt := v_qa_ev_cnt + 1; END IF;

      UPDATE public.devices
      SET project = v_proj,
          software = CASE WHEN v_soft <> '' THEN v_soft ELSE software END,
          qa_date = CASE
            WHEN (coalesce(qa_date, '') = '' AND public.sgl_should_auto_qa(v_proj, iot_id))
              OR (v_qa_ev->>'action' = 'created' AND coalesce(v_qa_ev->>'qa_date', '') <> '')
            THEN v_qa_date ELSE qa_date END,
          created_at = clock_timestamp(),
          updated_at = now()
      WHERE mac = v_dev.mac;

      IF (coalesce(v_dev.qa_date, '') = '' AND public.sgl_should_auto_qa(v_proj, v_dev.iot_id))
         OR (v_qa_ev->>'action' = 'created') THEN
        v_qa_cnt := v_qa_cnt + 1;
      END IF;
      v_cnt := v_cnt + 1;
    END LOOP;

    RETURN jsonb_build_object('status', 'ok', 'updated_count', v_cnt, 'qa_stamped_count', v_qa_cnt, 'qa_events_recorded', v_qa_ev_cnt, 'project', v_proj, 'software', v_soft);
  END IF;

  -- SET QA DATE (BACKFILL)
  IF v_action = 'set_qa_date' THEN
    v_qa_date := public.sgl_norm_qa_date(payload->>'qa_date');
    v_proj := trim(coalesce(payload->>'project', ''));
    v_only_missing := lower(coalesce(payload->>'only_missing', 'false')) = 'true';
    v_macs := payload->'target_macs';
    IF jsonb_typeof(v_macs) = 'string' THEN v_macs := (v_macs#>>'{}')::JSONB; END IF;

    FOR v_dev IN
      SELECT * FROM public.devices d
      WHERE (v_macs IS NOT NULL AND jsonb_typeof(v_macs) = 'array' AND d.mac IN (SELECT public.sgl_norm_mac(x) FROM jsonb_array_elements_text(v_macs) x))
         OR ((v_macs IS NULL OR jsonb_typeof(v_macs) <> 'array') AND v_proj <> '' AND d.project = v_proj AND public.sgl_should_auto_qa(d.project, d.iot_id))
    LOOP
      IF v_only_missing AND coalesce(v_dev.qa_date, '') <> '' THEN CONTINUE; END IF;
      UPDATE public.devices SET qa_date = v_qa_date, updated_at = now() WHERE mac = v_dev.mac;
      v_cnt := v_cnt + 1;

      IF v_qa_date <> '' THEN
        SELECT EXISTS(
          SELECT 1 FROM public.qa_logs
          WHERE (v_dev.anydesk_id <> '' AND anydesk_id = v_dev.anydesk_id)
             OR (NOT public.sgl_is_placeholder_mac(v_dev.mac) AND mac = v_dev.mac)
        ) INTO v_has_log;
        IF NOT v_has_log THEN
          v_idx := v_idx + 1;
          INSERT INTO public.qa_logs(log_id, qa_date, qa_month, "timestamp", anydesk_id, mac, iot_id, project, result, qa_round, source, notes)
          VALUES (
            'QA_BF_' || (extract(epoch FROM clock_timestamp()) * 1000)::BIGINT || '_' || v_idx,
            v_qa_date, substring(v_qa_date FROM 1 FOR 7), v_now_iso,
            v_dev.anydesk_id, v_dev.mac, v_dev.iot_id, v_dev.project,
            CASE WHEN public.sgl_is_error_project(v_dev.project) THEN 'ERROR' ELSE 'PASS' END,
            1, 'backfill', v_dev.notes
          );
        END IF;
      END IF;
    END LOOP;

    RETURN jsonb_build_object('status', 'ok', 'updated_count', v_cnt, 'qa_date', v_qa_date, 'project', v_proj);
  END IF;

  -- CREATE TASK
  IF v_action = 'create_task' THEN
    v_proj := trim(coalesce(payload->>'template_name', ''));
    v_macs := payload->'target_macs';
    IF v_proj = '' THEN RETURN jsonb_build_object('status', 'error', 'message', 'Thiếu template_name'); END IF;
    IF jsonb_typeof(v_macs) = 'string' THEN v_macs := (v_macs#>>'{}')::JSONB; END IF;
    IF v_macs IS NULL OR jsonb_typeof(v_macs) <> 'array' THEN RETURN jsonb_build_object('status', 'error', 'message', 'Thiếu target_macs'); END IF;

    IF NOT EXISTS(SELECT 1 FROM public.templates WHERE lower(template_name) = lower(v_proj)) THEN
      IF payload ? 'steps_json' THEN
        INSERT INTO public.templates(template_name, steps_json, description, created_by, created_at)
        VALUES (v_proj, coalesce(payload->>'steps_json', '[]'), coalesce(payload->>'description', ''), 'auto', v_now_iso)
        ON CONFLICT (template_name) DO NOTHING;
      ELSE
        RETURN jsonb_build_object('status', 'error', 'message', 'Không tìm thấy template: ' || v_proj);
      END IF;
    END IF;

    v_base_ts := (extract(epoch FROM clock_timestamp()) * 1000)::BIGINT;
    FOR v_elem IN SELECT jsonb_array_elements_text(v_macs) LOOP
      v_mac := public.sgl_norm_mac(v_elem);
      IF v_mac = '' THEN CONTINUE; END IF;
      v_tid := 'TASK_' || v_base_ts || '_' || v_idx;
      INSERT INTO public.tasks(task_id, template_name, target_mac, status, created_at)
      VALUES (v_tid, v_proj, v_mac, 'pending', v_now_iso);
      v_task_ids := v_task_ids || to_jsonb(v_tid);
      v_idx := v_idx + 1;
    END LOOP;

    RETURN jsonb_build_object('status', 'ok', 'task_ids', v_task_ids);
  END IF;

  -- SAVE TEMPLATE
  IF v_action = 'save_template' THEN
    v_proj := trim(coalesce(payload->>'template_name', ''));
    IF v_proj = '' THEN RETURN jsonb_build_object('status', 'error', 'message', 'Thiếu template_name'); END IF;
    v_steps := CASE WHEN jsonb_typeof(payload->'steps_json') IN ('object', 'array') THEN (payload->'steps_json')::TEXT ELSE coalesce(payload->>'steps_json', '[]') END;
    INSERT INTO public.templates(template_name, steps_json, description, created_by, created_at)
    VALUES (v_proj, v_steps, coalesce(payload->>'description', ''), coalesce(nullif(payload->>'created_by', ''), 'admin'), v_now_iso)
    ON CONFLICT (template_name) DO UPDATE
      SET steps_json = EXCLUDED.steps_json,
          description = EXCLUDED.description,
          created_by = EXCLUDED.created_by,
          created_at = EXCLUDED.created_at;
    RETURN jsonb_build_object('status', 'ok');
  END IF;

  -- BATCH IMPORT DEVICES
  IF v_action = 'batch_import_devices' THEN
    v_macs := payload->'devices';
    IF jsonb_typeof(v_macs) = 'string' THEN v_macs := (v_macs#>>'{}')::JSONB; END IF;
    IF v_macs IS NULL OR jsonb_typeof(v_macs) <> 'array' THEN RETURN jsonb_build_object('status', 'error', 'message', 'Danh sách devices không hợp lệ'); END IF;

    FOR v_item IN SELECT jsonb_array_elements(v_macs) LOOP
      v_mac := public.sgl_norm_mac(v_item->>'mac');
      v_ad := public.sgl_norm_ad(v_item->>'anydesk_id');
      IF v_mac = '' AND v_ad = '' THEN CONTINUE; END IF;
      IF v_mac = '' THEN v_mac := 'CHUA_MAC_' || v_ad; END IF;
      PERFORM public.sgl_upsert_device(v_mac, v_ad, v_item);
      v_cnt := v_cnt + 1;
    END LOOP;
    RETURN jsonb_build_object('status', 'ok', 'imported_count', v_cnt, 'message', 'Đã nạp thành công ' || v_cnt || ' thiết bị vào Supabase!');
  END IF;

  -- COMPATIBILITY ACTIONS
  IF v_action IN ('sync_project_sheets', 'sync_dashboard') THEN
    SELECT count(*) INTO v_cnt FROM public.devices;
    RETURN jsonb_build_object('status', 'ok', 'total_devices', v_cnt, 'message', 'Đang chạy trực tiếp trên Supabase PostgreSQL (' || v_cnt || ' box) — dữ liệu luôn đồng bộ realtime!');
  END IF;

  IF v_action = 'get_external_sheet_config' THEN
    RETURN jsonb_build_object('status', 'ok', 'config', jsonb_build_object('enabled', false, 'sheet_url', '', 'spreadsheet_id', '', 'sheet_name', '', 'col_anydesk', 'C', 'col_mac', 'D', 'col_iot', 'B', 'col_ics', '', 'start_row', 2, 'filter_projects', '', 'require_iot', false));
  END IF;

  IF v_action = 'get_cmsiot_config_status' THEN
    RETURN jsonb_build_object('status', 'ok', 'configured', false, 'username_hint', '');
  END IF;

  RETURN jsonb_build_object('status', 'error', 'message', 'Hành động chưa hỗ trợ trên Supabase: ' || v_action);
END;
$$;

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
GRANT EXECUTE ON FUNCTION public.sgl_webhook(JSONB) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
