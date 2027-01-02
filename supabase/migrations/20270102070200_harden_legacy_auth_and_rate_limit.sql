-- Task 1.3: Rate-limit sgl_is_admin() and auto-cutover LEGACY_AUTH_DISABLED when prerequisites hold
-- Idempotent migration (mirrors backend/supabase_schema.sql)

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

REVOKE ALL ON FUNCTION public.sgl_is_admin(JSONB) FROM PUBLIC, anon, authenticated;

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
