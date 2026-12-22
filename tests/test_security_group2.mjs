import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/i, "$1")), "..");
const SQL_PATH = path.join(ROOT, "backend", "supabase_schema.sql");
const CODE_GS_PATH = path.join(ROOT, "backend", "Code.gs");
const APP_JS_PATH = path.join(ROOT, "web", "app.js");
const INDEX_HTML_PATH = path.join(ROOT, "web", "index.html");

function testSupabaseSchemaGroup2() {
  const sql = fs.readFileSync(SQL_PATH, "utf8");

  // 1. api_tokens table, active index & RLS
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.api_tokens/i);
  assert.match(sql, /CHECK \(scope IN \('cron_sync', 'print_host', 'full_service'\)\)/i);
  assert.match(sql, /CREATE INDEX IF NOT EXISTS idx_api_tokens_active/i);
  assert.match(sql, /ALTER TABLE public\.api_tokens\s+ENABLE ROW LEVEL SECURITY;/i);

  // 2. Scope permissions helper & REVOKE ALL
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.sgl_service_scope_permissions\(p_scope TEXT\)/i);
  assert.match(
    sql,
    /REVOKE ALL ON FUNCTION public\.sgl_service_scope_permissions\(TEXT\) FROM PUBLIC, anon, authenticated;/i
  );

  // 3. sgl_is_admin respects LEGACY_AUTH_DISABLED & blocks c_expected once V2 hash is set
  const isAdminBlock = sql.match(/CREATE OR REPLACE FUNCTION public\.sgl_is_admin\(payload JSONB\)([\s\S]*?)\$\$;/);
  assert.ok(isAdminBlock, "Phải trích được hàm sgl_is_admin");
  assert.match(isAdminBlock[1], /LEGACY_AUTH_DISABLED/);
  assert.match(isAdminBlock[1], /IF v_v2_hash <> '' THEN\s+RETURN \(v_tok_hash <> '' AND v_tok_hash = v_v2_hash\);\s+END IF;/);

  // 4. sgl_resolve_actor supports sgl_svc_% tokens
  const resolveBlock = sql.match(/CREATE OR REPLACE FUNCTION public\.sgl_resolve_actor\([\s\S]*?\$\$;/);
  assert.ok(resolveBlock, "Phải trích được hàm sgl_resolve_actor");
  assert.match(resolveBlock[0], /IF v_tok LIKE 'sgl_svc_%' THEN/);
  assert.match(resolveBlock[0], /FROM public\.api_tokens/);
  assert.match(resolveBlock[0], /'is_service', TRUE/);

  // 5. bind_v2_auth deprecated & bootstrap legacy guarded by LEGACY_AUTH_DISABLED
  const bindBlock = sql.match(/IF v_action = 'bind_v2_auth' THEN([\s\S]*?)-- HEARTBEAT/);
  assert.ok(bindBlock, "Phải trích được nhánh bind_v2_auth");
  assert.match(bindBlock[1], /'code', 'DEPRECATED'/);
  assert.ok(!bindBlock[1].includes("INSERT INTO public.app_settings"), "bind_v2_auth không được ghi đè app_settings nữa");

  // 6. All 4 Service Token & Cutover actions enforce users.manage and never return token_hash
  for (const action of ["list_api_tokens", "create_api_token", "revoke_api_token", "set_legacy_auth_disabled"]) {
    const rx = new RegExp(`IF v_action = '${action}' THEN([\\s\\S]*?)END IF;`);
    const m = sql.match(rx);
    assert.ok(m, `Phải có nhánh v_action = '${action}'`);
    assert.match(m[1], /sgl_actor_has_perm\(v_actor, 'users\.manage'\)/, `${action} phải kiểm tra users.manage`);
    assert.match(m[1], /'code', 'FORBIDDEN'/);
  }
  const listBlock = sql.match(/IF v_action = 'list_api_tokens' THEN([\s\S]*?)IF v_action = 'create_api_token' THEN/);
  assert.ok(listBlock, "Phải trích được khối list_api_tokens");
  assert.ok(!listBlock[1].includes("t.token_hash"), "list_api_tokens không được trả về token_hash");

  const disableBlock = sql.match(/IF v_action = 'set_legacy_auth_disabled' THEN([\s\S]*?)-- READ: GET_DEVICES/);
  assert.ok(disableBlock, "Phải trích được khối set_legacy_auth_disabled");
  assert.match(disableBlock[1], /DELETE FROM public\.app_settings WHERE key = 'ADMIN_V2_SERVER_HASH';/);

  // 7. Keep RBAC constraint clean
  assert.ok(!sql.includes("'operator'"), "Không được chứa vai trò operator đã loại bỏ");

  console.log("✅ Supabase SQL Group 2 Service Token & Legacy Cutover invariants passed");
}

function loadCodeGsSandbox(mockSupabaseVerifyHandler, propsStore) {
  const code = fs.readFileSync(CODE_GS_PATH, "utf8");
  const cacheStore = {};
  const sandbox = {
    console,
    Logger: { log: () => {} },
    UrlFetchApp: {
      fetch: (_url, opts) => {
        const body = JSON.parse(opts.payload || "{}").payload || {};
        const res = mockSupabaseVerifyHandler(body);
        return {
          getResponseCode: () => 200,
          getContentText: () => JSON.stringify(res)
        };
      }
    },
    CacheService: {
      getScriptCache: () => ({
        get: (k) => (Object.prototype.hasOwnProperty.call(cacheStore, k) ? cacheStore[k] : null),
        put: (k, v) => { cacheStore[k] = String(v); },
        remove: (k) => { delete cacheStore[k]; }
      })
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (Object.prototype.hasOwnProperty.call(propsStore, k) ? propsStore[k] : ""),
        setProperty: (k, v) => { propsStore[k] = String(v); },
        deleteProperty: (k) => { delete propsStore[k]; }
      })
    },
    Utilities: {
      DigestAlgorithm: { SHA_256: "SHA_256" },
      Charset: { UTF_8: "UTF_8" },
      computeDigest: (_alg, str) => Array.from(crypto.createHash("sha256").update(String(str), "utf8").digest())
    }
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: "Code.gs" });
  return sandbox;
}

function testCodeGsGroup2() {
  const propsStore = {};
  const cronUser = {
    id: -1,
    username: "svc:cron",
    role: "service",
    is_service: true,
    permissions: ["settings.manage", "qa.view", "devices.view"]
  };
  const printUser = {
    id: -2,
    username: "svc:printer",
    role: "service",
    is_service: true,
    permissions: ["devices.print_host", "devices.print", "devices.view"]
  };
  const techUser = {
    id: 2,
    username: "kythuat",
    role: "technician",
    permissions: ["devices.view", "devices.print", "devices.print_host", "ota.deploy"]
  };
  const adminUser = {
    id: 1,
    username: "admin",
    role: "super_admin",
    permissions: ["settings.manage", "users.manage", "devices.view"]
  };

  const sandbox = loadCodeGsSandbox((payload) => {
    if (payload.action === "verify_auth") {
      if (payload.auth_token === "sgl_svc_cron_valid") return { status: "ok", authenticated: true, user: cronUser };
      if (payload.auth_token === "sgl_svc_print_valid") return { status: "ok", authenticated: true, user: printUser };
      if (payload.auth_token === "sgl_sess_tech_valid") return { status: "ok", authenticated: true, user: techUser };
      if (payload.auth_token === "sgl_sess_admin_valid") return { status: "ok", authenticated: true, user: adminUser };
    }
    return { status: "error", code: "UNAUTHORIZED", message: "Invalid token" };
  }, propsStore);

  // 1. Service token cron_sync permissions
  assert.equal(sandbox.requireActionAuth("sync_qa_logs_from_supabase", { auth_token: "sgl_svc_cron_valid" }), null);
  assert.equal(sandbox.requireActionAuth("sync_dashboard", { auth_token: "sgl_svc_cron_valid" }), null);
  assert.equal(sandbox.requireActionAuth("create_task", { auth_token: "sgl_svc_cron_valid" }).code, "FORBIDDEN");
  assert.equal(sandbox.requireActionAuth("set_legacy_auth_disabled", { auth_token: "sgl_svc_cron_valid" }).code, "FORBIDDEN");

  // 2. Service token print_host permissions
  assert.equal(
    sandbox.requireActionAuth("save_template", {
      auth_token: "sgl_svc_print_valid",
      template_name: "sgl_printer_config",
      steps_json: JSON.stringify([{ action: "printer_server", params: { url: "https://demo.trycloudflare.com" } }])
    }),
    null
  );
  assert.equal(
    sandbox.requireActionAuth("save_template", {
      auth_token: "sgl_svc_print_valid",
      template_name: "evil_tpl",
      steps_json: JSON.stringify([{ action: "shell_cmd", params: { cmd: "id" } }])
    }).code,
    "FORBIDDEN"
  );
  assert.equal(sandbox.requireActionAuth("sync_dashboard", { auth_token: "sgl_svc_print_valid" }).code, "FORBIDDEN");

  // 3. handleBindV2Auth deprecated
  const bindRes = sandbox.handleBindV2Auth({ auth_token: "abc", legacy_token: "def" });
  assert.equal(bindRes.status, "error");
  assert.equal(bindRes.code, "DEPRECATED");

  // 4. set_legacy_auth_disabled requires users.manage, disables legacy/V2 auth & clears ADMIN_V2_SERVER_HASH
  assert.equal(sandbox.requireActionAuth("set_legacy_auth_disabled", { auth_token: "sgl_sess_tech_valid" }).code, "FORBIDDEN");
  const fakeV2Token = "my_v2_secret_token";
  propsStore["ADMIN_V2_SERVER_HASH"] = sandbox.sha256HexServer(`${fakeV2Token}:${sandbox.SERVER_PEPPER}`);
  assert.equal(sandbox.isAdminAuthenticated({ auth_token: fakeV2Token }), true);

  const disableRes = sandbox.routeAction("set_legacy_auth_disabled", {
    auth_token: "sgl_sess_admin_valid",
    disabled: true
  });
  assert.equal(disableRes.status, "ok");
  assert.equal(disableRes.legacy_auth_disabled, true);
  assert.equal(propsStore["LEGACY_AUTH_DISABLED"], "true");
  assert.equal(propsStore["ADMIN_V2_SERVER_HASH"], undefined);
  assert.equal(sandbox.isAdminAuthenticated({ auth_token: fakeV2Token }), false);

  // Service token still works even after LEGACY_AUTH_DISABLED = "true"
  assert.equal(sandbox.requireActionAuth("sync_qa_logs_from_supabase", { auth_token: "sgl_svc_cron_valid" }), null);

  console.log("✅ Code.gs Group 2 Service Token & Legacy Cutover runtime tests passed");
}

function testFrontendGroup2() {
  const code = fs.readFileSync(APP_JS_PATH, "utf8");
  const html = fs.readFileSync(INDEX_HTML_PATH, "utf8");

  // 1. Static removal of legacy auth material from web/app.js
  for (const forbidden of [
    "EXPECTED_SERVER_HASH",
    "SERVER_PEPPER",
    "AUTH_SALT",
    "AUTH_SALT_V2",
    "legacy_admin",
    "bind_v2_auth"
  ]) {
    assert.ok(!code.includes(forbidden), `web/app.js không được còn chứa '${forbidden}'`);
  }

  // 2. HTML elements for Service Token & Legacy Cutover panel exist (and are unique!)
  for (const id of ["btnUsersSubtabTokens", "usersPanelTokens", "apiTokensTableBody", "btnToggleLegacyAuth"]) {
    const matches = html.match(new RegExp(`id="${id}"`, "g")) || [];
    assert.equal(matches.length, 1, `web/index.html phải có đúng 1 phần tử id="${id}" (tìm thấy ${matches.length})`);
  }

  // 3. Runtime check: validateAndNormalizeSessionObj rejects legacy sessions and accepts supabase_rbac
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    URL,
    Blob,
    AbortController,
    fetch: async () => ({ ok: true, status: 200, text: async () => "{}" }),
    window: {
      location: { search: "", hostname: "example.github.io", origin: "https://example.github.io", href: "" },
      matchMedia: () => ({ matches: false, addEventListener: () => {} }),
      addEventListener: () => {}
    },
    document: {
      hidden: false,
      querySelector: () => ({ content: "" }),
      querySelectorAll: () => [],
      getElementById: () => null,
      addEventListener: () => {},
      documentElement: { style: {} },
      body: { classList: { toggle: () => {} } }
    },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    navigator: { userAgent: "node-test" }
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: "app.js" });

  assert.equal(
    sandbox.validateAndNormalizeSessionObj({
      mode: "legacy_admin",
      token: "old_token",
      legacyToken: "old_legacy",
      expiresAt: Date.now() + 60000
    }),
    null,
    "Phiên legacy_admin phải bị từ chối"
  );
  const validSess = sandbox.validateAndNormalizeSessionObj({
    mode: "supabase_rbac",
    token: "sgl_sess_abcdef",
    user: { id: 1, username: "admin", role: "super_admin" },
    expiresAt: Date.now() + 60000
  });
  assert.ok(validSess);
  assert.equal(validSess.mode, "supabase_rbac");
  assert.equal(validSess.legacyToken, undefined);

  console.log("✅ Frontend Group 2 legacy removal & Service Token UI tests passed");
}

testSupabaseSchemaGroup2();
testCodeGsGroup2();
testFrontendGroup2();
