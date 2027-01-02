\set ON_ERROR_STOP on

CREATE SCHEMA IF NOT EXISTS extensions;

DO $$
BEGIN
  CREATE ROLE anon NOLOGIN;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  CREATE ROLE authenticated NOLOGIN;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  CREATE ROLE service_role NOLOGIN;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Load schema twice to verify full idempotency on vanilla Postgres 16
\i backend/supabase_schema.sql
\i backend/supabase_schema.sql

BEGIN;

DO $$
DECLARE
  v_cron_tok    TEXT := 'sgl_svc_ci_cron_token_0123456789abcdef';
  v_admin_sess  TEXT := 'sgl_sess_ci_admin_0123456789abcdef';
  v_tech_sess   TEXT := 'sgl_sess_ci_tech_0123456789abcdef';
  v_admin_uid   BIGINT;
  v_tech_uid    BIGINT;
  v_res         JSONB;
  v_ticket      TEXT;
  v_ad          TEXT;
  v_cnt         INTEGER;
  v_ram         NUMERIC;
  v_storage     NUMERIC;
  v_fail_before INTEGER;
  v_fail_after  INTEGER;
  v_i           INTEGER;
BEGIN
  -- 1. sgl_is_allowed_print_url allowlist
  IF NOT public.sgl_is_allowed_print_url('https://demo-1.trycloudflare.com') THEN
    RAISE EXCEPTION 'FAIL #1: expected https://demo-1.trycloudflare.com to be allowed';
  END IF;
  IF public.sgl_is_allowed_print_url('https://evil.tld') THEN
    RAISE EXCEPTION 'FAIL #1: expected https://evil.tld to be rejected';
  END IF;
  IF public.sgl_is_allowed_print_url('http://demo.trycloudflare.com') THEN
    RAISE EXCEPTION 'FAIL #1: expected http://demo.trycloudflare.com to be rejected';
  END IF;
  IF public.sgl_is_allowed_print_url('https://demo.trycloudflare.com/path') THEN
    RAISE EXCEPTION 'FAIL #1: expected https://demo.trycloudflare.com/path to be rejected';
  END IF;

  -- Seed service token and RBAC sessions for RPC assertions
  INSERT INTO public.api_tokens (token_hash, token_prefix, name, scope, permissions, created_by)
  VALUES (
    public.sgl_sha256_hex(v_cron_tok || ':SGL_API_TOKEN_PEPPER_2026'),
    left(v_cron_tok, 16) || '...',
    'ci_cron_sync',
    'cron_sync',
    to_jsonb(public.sgl_service_scope_permissions('cron_sync')),
    'ci'
  );

  INSERT INTO public.app_users (username, full_name, password_hash, role, allowed_projects, is_active, created_by)
  VALUES ('ci_super_admin', 'CI Admin', '', 'super_admin', '[]'::JSONB, TRUE, 'ci')
  RETURNING id INTO v_admin_uid;

  INSERT INTO public.app_sessions (token_hash, user_id, expires_at)
  VALUES (
    public.sgl_sha256_hex(v_admin_sess || ':SGL_SESSION_PEPPER_2026'),
    v_admin_uid,
    now() + interval '1 hour'
  );

  INSERT INTO public.app_users (username, full_name, password_hash, role, allowed_projects, is_active, created_by)
  VALUES ('ci_tech_scoped', 'CI Tech', '', 'technician', '["ProjectAlpha"]'::JSONB, TRUE, 'ci')
  RETURNING id INTO v_tech_uid;

  INSERT INTO public.app_sessions (token_hash, user_id, expires_at)
  VALUES (
    public.sgl_sha256_hex(v_tech_sess || ':SGL_SESSION_PEPPER_2026'),
    v_tech_uid,
    now() + interval '1 hour'
  );

  -- 2. batch_heartbeat rejects unauthenticated, accepts cron_sync, tolerates malformed ram_mb/storage_mb
  v_res := public.sgl_webhook(jsonb_build_object(
    'action', 'batch_heartbeat',
    'items', jsonb_build_array(jsonb_build_object('mac', 'AABBCCDDEEFF'))
  ));
  IF v_res->>'status' <> 'error' OR v_res->>'code' <> 'UNAUTHORIZED' THEN
    RAISE EXCEPTION 'FAIL #2a: unauthenticated batch_heartbeat returned %', v_res;
  END IF;

  v_res := public.sgl_webhook(jsonb_build_object(
    'action', 'batch_heartbeat',
    'auth_token', v_cron_tok,
    'items', jsonb_build_array(jsonb_build_object(
      'mac', 'AABBCCDDEEFF',
      'ram_mb', '1.2.3',
      'storage_mb', '.',
      'app_version', '1.0.0'
    ))
  ));
  IF v_res->>'status' <> 'ok' OR coalesce((v_res->>'processed')::INTEGER, 0) <> 1 THEN
    RAISE EXCEPTION 'FAIL #2b: authenticated batch_heartbeat returned %', v_res;
  END IF;

  SELECT ram_mb, storage_mb INTO v_ram, v_storage
  FROM public.heartbeats
  WHERE mac = 'AABBCCDDEEFF'
  ORDER BY id DESC
  LIMIT 1;
  IF NOT FOUND OR v_ram IS DISTINCT FROM 0 OR v_storage IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'FAIL #2c: malformed batch_heartbeat stored ram_mb=%, storage_mb=% (found=%)', v_ram, v_storage, FOUND;
  END IF;

  -- 3. unauthenticated heartbeat must NOT overwrite an existing anydesk_id
  INSERT INTO public.devices (mac, anydesk_id, project, software, status)
  VALUES ('112233445566', '111222333', 'ProjectAlpha', 'Radio 3.6', 'offline');

  v_res := public.sgl_webhook(jsonb_build_object(
    'action', 'heartbeat',
    'mac', '112233445566',
    'anydesk_id', '999888777',
    'ram_mb', '512',
    'storage_mb', '1024'
  ));
  IF v_res->>'status' <> 'ok' THEN
    RAISE EXCEPTION 'FAIL #3a: heartbeat returned %', v_res;
  END IF;

  SELECT anydesk_id INTO v_ad FROM public.devices WHERE mac = '112233445566';
  IF v_ad IS DISTINCT FROM '111222333' THEN
    RAISE EXCEPTION 'FAIL #3b: unauthenticated heartbeat overwrote anydesk_id to %', v_ad;
  END IF;

  -- 4. print_tickets lifecycle & isolation from sgl_resolve_actor
  v_res := public.sgl_webhook(jsonb_build_object(
    'action', 'issue_print_ticket',
    'session_token', v_admin_sess
  ));
  v_ticket := coalesce(v_res->>'print_ticket', '');
  IF v_res->>'status' <> 'ok' OR v_ticket NOT LIKE 'sgl_prtk_%' THEN
    RAISE EXCEPTION 'FAIL #4a: issue_print_ticket returned %', v_res;
  END IF;

  v_res := public.sgl_webhook(jsonb_build_object(
    'action', 'verify_print_ticket',
    'print_ticket', v_ticket
  ));
  IF v_res->>'status' <> 'ok' OR NOT coalesce((v_res->>'allowed')::BOOLEAN, FALSE) THEN
    RAISE EXCEPTION 'FAIL #4b: verify_print_ticket returned %', v_res;
  END IF;

  v_res := public.sgl_resolve_actor(jsonb_build_object('session_token', v_ticket));
  IF coalesce((v_res->>'authenticated')::BOOLEAN, TRUE) THEN
    RAISE EXCEPTION 'FAIL #4c: sgl_resolve_actor accepted print ticket via session_token: %', v_res;
  END IF;

  v_res := public.sgl_resolve_actor(jsonb_build_object('auth_token', v_ticket));
  IF coalesce((v_res->>'authenticated')::BOOLEAN, TRUE) THEN
    RAISE EXCEPTION 'FAIL #4d: sgl_resolve_actor accepted print ticket via auth_token: %', v_res;
  END IF;

  -- 5. create_task rejects unknown MAC with FORBIDDEN for project-scoped technician
  INSERT INTO public.templates (template_name, steps_json, description, created_by, created_at)
  VALUES ('ci_dummy_tpl', '[]', 'CI template', 'ci', '2027-01-01T00:00:00Z');

  v_res := public.sgl_webhook(jsonb_build_object(
    'action', 'create_task',
    'session_token', v_tech_sess,
    'template_name', 'ci_dummy_tpl',
    'target_macs', jsonb_build_array('DEADBEEF0099')
  ));
  IF v_res->>'status' <> 'error' OR v_res->>'code' <> 'FORBIDDEN' THEN
    RAISE EXCEPTION 'FAIL #5a: create_task unknown MAC returned %', v_res;
  END IF;

  SELECT count(*) INTO v_cnt FROM public.tasks WHERE target_mac = 'DEADBEEF0099';
  IF v_cnt <> 0 THEN
    RAISE EXCEPTION 'FAIL #5b: create_task unexpectedly inserted % row(s) for unknown MAC', v_cnt;
  END IF;

  -- 6. print_jobs accepts label_type = 'iot_barcode' via enqueue_print_job
  v_res := public.sgl_webhook(jsonb_build_object(
    'action', 'enqueue_print_job',
    'session_token', v_admin_sess,
    'require_online_host', FALSE,
    'label_type', 'iot_barcode',
    'iot_id', '10211'
  ));
  IF v_res->>'status' <> 'ok' OR coalesce((v_res->>'count')::INTEGER, 0) <> 1 THEN
    RAISE EXCEPTION 'FAIL #6a: enqueue_print_job iot_barcode returned %', v_res;
  END IF;

  SELECT count(*) INTO v_cnt
  FROM public.print_jobs
  WHERE job_id = v_res->>'job_id'
    AND label_type = 'iot_barcode'
    AND iot_id = '10211';
  IF v_cnt <> 1 THEN
    RAISE EXCEPTION 'FAIL #6b: expected inserted print_jobs row with label_type=iot_barcode';
  END IF;

  -- 7. sgl_is_admin rate-limits repeated bad tokens
  DELETE FROM public.login_rate_limits WHERE rate_key = 'legacy_admin';
  FOR v_i IN 1..5 LOOP
    IF public.sgl_is_admin(jsonb_build_object('auth_token', 'bad-ci-token-' || v_i)) THEN
      RAISE EXCEPTION 'FAIL #7a: sgl_is_admin accepted bad token on attempt %', v_i;
    END IF;
  END LOOP;

  IF public.sgl_check_login_rate_limit('legacy_admin') <= 0 THEN
    RAISE EXCEPTION 'FAIL #7b: expected legacy_admin to be rate-limited after 5 bad tokens';
  END IF;

  SELECT fail_count INTO v_fail_before FROM public.login_rate_limits WHERE rate_key = 'legacy_admin';
  IF public.sgl_is_admin(jsonb_build_object('auth_token', 'bad-ci-token-6')) THEN
    RAISE EXCEPTION 'FAIL #7c: sgl_is_admin accepted token while rate-limited';
  END IF;
  SELECT fail_count INTO v_fail_after FROM public.login_rate_limits WHERE rate_key = 'legacy_admin';
  IF v_fail_after <> v_fail_before THEN
    RAISE EXCEPTION 'FAIL #7d: expected rate-limit short-circuit (fail_count % -> %)', v_fail_before, v_fail_after;
  END IF;

  RAISE NOTICE 'ALL 7 LIVE POSTGRES 16 INTEGRATION ASSERTIONS PASSED';
END $$;

ROLLBACK;
