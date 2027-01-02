import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { runWebAppInContext } from "./helpers/load_web_app.mjs";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/i, "$1")), "..");
const SCHEMA_PATH = path.join(ROOT, "backend", "supabase_schema.sql");
const MIGRATION_PATH = path.join(ROOT, "supabase", "migrations", "20270102070400_security_hardening_wave2.sql");
const WEB_SERVER_PATH = path.join(ROOT, "web_server.py");
const APP_JS_PATH = path.join(ROOT, "web", "app.js");

function extractActionBlock(sql, action, nextMarker) {
  const rx = new RegExp(`IF v_action = '${action}' THEN([\\s\\S]*?)${nextMarker}`);
  const m = sql.match(rx);
  assert.ok(m, `Không tìm thấy khối v_action = '${action}'`);
  return m[1];
}

function assertSqlWave2Invariants(label, sql) {
  // 1. print_jobs CHECK constraint includes iot_barcode
  assert.match(
    sql,
    /ADD CONSTRAINT print_jobs_label_type_check\s+CHECK \(label_type IN \('box_15x40', 'anydesk_barcode', 'anydesk_only', 'iot_barcode'\)\);/i,
    `${label}: thiếu constraint print_jobs_label_type_check có 'iot_barcode'`
  );

  // 2. enqueue_print_job formally accepts iot_barcode & sets v_ad fallback
  const enq = extractActionBlock(sql, "enqueue_print_job", "-- BROWSER PRINT HOST: COMPLETE JOB");
  assert.match(enq, /NOT IN \('box_15x40', 'anydesk_barcode', 'anydesk_only', 'iot_barcode'\)/, `${label}: enqueue_print_job chưa nhận 'iot_barcode'`);
  assert.match(enq, /IF v_label_type = 'iot_barcode' THEN/, `${label}: enqueue_print_job thiếu nhánh kiểm tra v_iot cho 'iot_barcode'`);
  assert.match(enq, /lower\(v_iot\) IN \('-', 'null', 'undefined'\)/, `${label}: enqueue_print_job chưa chặn v_iot không hợp lệ`);
  assert.match(enq, /v_ad := coalesce\(nullif\(v_ad, ''\), v_iot\);/, `${label}: enqueue_print_job chưa fallback v_ad sang v_iot`);
  assert.match(enq, /Không có mã AnyDesk hoặc Mã IoT hợp lệ để in tem\./, `${label}: enqueue_print_job chưa cập nhật thông báo lỗi cho Mã IoT`);

  // 3. get_print_host_status & get_print_job_status read scoping
  const hostStatus = extractActionBlock(sql, "get_print_host_status", "-- BROWSER PRINT HOST: ENQUEUE PRINT JOB");
  assert.match(hostStatus, /sgl_actor_has_perm\(v_actor, 'devices\.print_host'\)/, `${label}: get_print_host_status thiếu check devices.print_host`);
  assert.match(hostStatus, /sgl_actor_has_perm\(v_actor, 'settings\.manage'\)/, `${label}: get_print_host_status thiếu check settings.manage`);
  assert.match(hostStatus, /j\.requested_by = v_actor_user/, `${label}: get_print_host_status thiếu scoping requested_by`);

  const jobStatus = extractActionBlock(sql, "get_print_job_status", "-- BATCH IMPORT DEVICES");
  assert.match(jobStatus, /sgl_actor_has_perm\(v_actor, 'devices\.print_host'\)/, `${label}: get_print_job_status thiếu check devices.print_host`);
  assert.match(jobStatus, /sgl_actor_has_perm\(v_actor, 'settings\.manage'\)/, `${label}: get_print_job_status thiếu check settings.manage`);
  assert.match(jobStatus, /j\.requested_by = v_actor_user/, `${label}: get_print_job_status thiếu scoping requested_by`);

  // 4. create_task 2-pass atomicity + unknown MAC project-scope bypass closed + inline shell_cmd/exec_cmd guard
  assert.match(sql, /v_valid_macs TEXT\[\] := ARRAY\[\]::TEXT\[\];/, `${label}: thiếu khai báo v_valid_macs`);
  const createTask = extractActionBlock(sql, "create_task", "-- SAVE TEMPLATE");
  const idxPass1 = createTask.indexOf("v_valid_macs := array_append(v_valid_macs, v_mac);");
  const idxInsertTpl = createTask.indexOf("INSERT INTO public.templates");
  const idxPass2 = createTask.indexOf("FOREACH v_mac IN ARRAY v_valid_macs LOOP");
  const idxInsertTask = createTask.indexOf("INSERT INTO public.tasks");
  assert.ok(idxPass1 > -1 && idxInsertTpl > idxPass1, `${label}: create_task Pass 1 phải chạy trước INSERT INTO public.templates`);
  assert.ok(idxPass2 > idxInsertTpl && idxInsertTask > idxPass2, `${label}: create_task Pass 2 phải chạy sau template check và trước INSERT INTO public.tasks`);
  assert.match(createTask, /IF v_has_proj_filter THEN/, `${label}: create_task chưa dùng v_has_proj_filter`);
  assert.match(
    createTask,
    /IF NOT FOUND THEN\s+RETURN jsonb_build_object\('status', 'error', 'code', 'FORBIDDEN', 'message', 'Thiết bị ' \|\| v_mac \|\| ' chưa thuộc dự án trong phạm vi quyền của bạn\.'\);/,
    `${label}: create_task chưa chặn MAC không tồn tại bằng FORBIDDEN`
  );
  assert.match(
    createTask,
    /IF NOT public\.sgl_project_allowed\(v_allowed_projs, v_dev\.project\) THEN/,
    `${label}: create_task thiếu check sgl_project_allowed cho thiết bị đã có`
  );
  assert.match(createTask, /"action"\\s\*:\\s\*"\(shell_cmd\|exec_cmd\)"/, `${label}: create_task inline steps_json thiếu chặn shell_cmd/exec_cmd`);
  assert.match(createTask, /'service_scope', ''\) = 'full_service'/, `${label}: create_task inline steps_json thiếu điều kiện full_service`);
  assert.match(createTask, /lower\(trim\(coalesce\(elem->>'action', ''\)\)\) IN \('shell_cmd', 'exec_cmd'\)/, `${label}: create_task thiếu check JSON decoded action`);

  // 5. Password policy 10 (super_admin) / 8 (others) and lookup happens before length check
  const changePw = extractActionBlock(sql, "change_password", "-- SYSTEM SETTINGS");
  const idxSelectU = changePw.indexOf("SELECT * INTO v_u FROM public.app_users");
  const idxLenChange = changePw.indexOf("CASE WHEN v_u.role = 'super_admin' THEN 10 ELSE 8 END");
  assert.ok(idxSelectU > -1 && idxLenChange > idxSelectU, `${label}: change_password phải SELECT v_u trước khi kiểm tra độ dài mật khẩu`);

  const createUser = extractActionBlock(sql, "create_user", "IF v_action = 'update_user' THEN");
  assert.match(createUser, /CASE WHEN v_role = 'super_admin' THEN 10 ELSE 8 END/, `${label}: create_user chưa áp dụng 10/8 ký tự`);
  assert.match(createUser, /IF v_role = 'super_admin'[\s\S]*?'service_scope', ''\) = 'full_service'[\s\S]*?'code', 'FORBIDDEN'/, `${label}: create_user chưa chặn non-super_admin tạo super_admin`);

  const resetPw = extractActionBlock(sql, "reset_user_password", "IF v_action = 'delete_user' THEN");
  const idxSelectTarget = resetPw.indexOf("SELECT * INTO v_target_u FROM public.app_users");
  const idxLenReset = resetPw.indexOf("CASE WHEN v_target_u.role = 'super_admin' THEN 10 ELSE 8 END");
  const idxResetGuard = resetPw.indexOf("IF v_target_u.role = 'super_admin' AND NOT v_is_ks_operator THEN");
  assert.ok(idxSelectTarget > -1 && idxResetGuard > idxSelectTarget, `${label}: reset_user_password phải chặn non-super_admin reset super_admin`);
  assert.match(resetPw, /v_target_u\.role = 'super_admin' AND NOT v_is_ks_operator[\s\S]*?'code', 'FORBIDDEN'/, `${label}: reset_user_password phải trả FORBIDDEN`);
  assert.ok(idxLenReset > idxResetGuard, `${label}: reset_user_password phải kiểm tra quyền trước độ dài mật khẩu`);

  // 6. Non-super_admin privilege escalation guards
  const updateUser = extractActionBlock(sql, "update_user", "IF v_action = 'reset_user_password' THEN");
  assert.match(
    updateUser,
    /IF \(v_role = 'super_admin' OR v_target_u\.role = 'super_admin'\)[\s\S]*?'service_scope', ''\) = 'full_service'[\s\S]*?'code', 'FORBIDDEN'/,
    `${label}: update_user chưa chặn non-super_admin chạm vào/nâng lên super_admin`
  );

  const deleteUser = extractActionBlock(sql, "delete_user", "IF v_action = 'revoke_user_sessions' THEN");
  assert.match(
    deleteUser,
    /IF v_target_u\.role = 'super_admin' AND NOT v_is_ks_operator THEN[\s\S]*?'code', 'FORBIDDEN'/,
    `${label}: delete_user chưa chặn non-super_admin xóa super_admin`
  );

  const revokeSess = extractActionBlock(sql, "revoke_user_sessions", "IF v_action = 'get_audit_logs' THEN");
  assert.match(
    revokeSess,
    /IF v_target_u\.role = 'super_admin' AND NOT v_is_ks_operator THEN[\s\S]*?'code', 'FORBIDDEN'/,
    `${label}: revoke_user_sessions chưa chặn non-super_admin thu hồi phiên super_admin`
  );

  const createTok = extractActionBlock(sql, "create_api_token", "IF v_action = 'revoke_api_token' THEN");
  assert.match(
    createTok,
    /IF v_tok_scope = 'full_service'[\s\S]*?'service_scope', ''\) = 'full_service'[\s\S]*?'code', 'FORBIDDEN'/,
    `${label}: create_api_token chưa chặn non-super_admin tạo full_service`
  );

  const revokeTok = extractActionBlock(sql, "revoke_api_token", "IF v_action = 'set_legacy_auth_disabled' THEN");
  const idxPreSelectTok = revokeTok.indexOf("SELECT * INTO v_svc_row FROM public.api_tokens");
  const idxGuardTok = revokeTok.indexOf("IF v_svc_row.scope = 'full_service' AND NOT v_is_ks_operator THEN");
  const idxUpdateTok = revokeTok.indexOf("UPDATE public.api_tokens");
  assert.ok(idxPreSelectTok > -1 && idxGuardTok > idxPreSelectTok && idxUpdateTok > idxGuardTok, `${label}: revoke_api_token phải pre-SELECT và chặn non-super_admin thu hồi full_service trước UPDATE`);
  assert.match(revokeTok, /v_svc_row\.scope = 'full_service' AND NOT v_is_ks_operator[\s\S]*?'code', 'FORBIDDEN'/, `${label}: revoke_api_token phải trả FORBIDDEN`);

  const setLegacy = extractActionBlock(sql, "set_legacy_auth_disabled", "-- READ: GET_DEVICES");
  assert.match(
    setLegacy,
    /IF NOT v_is_ks_operator THEN[\s\S]*?'code', 'FORBIDDEN'/,
    `${label}: set_legacy_auth_disabled chưa yêu cầu v_is_ks_operator`
  );

  const saveTpl = extractActionBlock(sql, "save_template", "-- BROWSER PRINT HOST: HEARTBEAT");
  assert.match(saveTpl, /"action"\\s\*:\\s\*"\(shell_cmd\|exec_cmd\)"/, `${label}: save_template thiếu chặn shell_cmd/exec_cmd`);
  assert.match(saveTpl, /'service_scope', ''\) = 'full_service'/, `${label}: save_template thiếu điều kiện full_service`);
  assert.match(saveTpl, /lower\(trim\(coalesce\(elem->>'action', ''\)\)\) IN \('shell_cmd', 'exec_cmd'\)/, `${label}: save_template thiếu check JSON decoded action`);

  // 7. get_qa_logs all-months cap
  const qaLogs = extractActionBlock(sql, "get_qa_logs", "-- DELETE QA LOG");
  const elsePart = qaLogs.split(/\bELSE\b/)[1] || "";
  assert.match(elsePart, /LIMIT 5000\b/, `${label}: get_qa_logs (all months) thiếu LIMIT 5000`);

  // 8. Required comment anchors intact
  for (const anchor of [
    "-- LEGACY BIND V2 AUTH",
    "-- BATCH HEARTBEAT",
    "-- CLAIM TASK",
    "-- COMPLETE TASK",
    "-- GIAI MA PHIEN",
    "-- COMPATIBILITY ACTIONS"
  ]) {
    assert.ok(sql.includes(anchor), `${label}: mất comment anchor '${anchor}'`);
  }

  // 9. No operator role introduced
  assert.ok(!sql.includes("'operator'"), `${label}: không được chứa role operator`);
}

function testSqlParityAndAnchors() {
  const schemaSql = fs.readFileSync(SCHEMA_PATH, "utf8");
  const migSql = fs.readFileSync(MIGRATION_PATH, "utf8");

  assert.match(schemaSql, /CREATE TABLE IF NOT EXISTS public\.print_jobs[\s\S]*?CHECK \(label_type IN \('box_15x40', 'anydesk_barcode', 'anydesk_only', 'iot_barcode'\)\)/i);
  assert.match(migSql, /CREATE OR REPLACE FUNCTION public\.sgl_webhook\(/);
  assert.match(migSql, /GRANT EXECUTE ON FUNCTION public\.sgl_webhook\(JSONB\) TO anon, authenticated, service_role;/);
  assert.match(migSql, /NOTIFY pgrst, 'reload schema';/);

  assertSqlWave2Invariants("backend/supabase_schema.sql", schemaSql);
  assertSqlWave2Invariants("migration 20270102070400", migSql);

  // Verify sgl_webhook bodies are identical between schema and migration
  const extractFn = (s) => (s.match(/CREATE OR REPLACE FUNCTION public\.sgl_webhook\(payload JSONB DEFAULT '\{\}'::JSONB\)[\s\S]*?\r?\n\$\$;/i) || [])[0];
  const schemaFn = extractFn(schemaSql)?.replace(/\r\n/g, "\n");
  const migFn = extractFn(migSql)?.replace(/\r\n/g, "\n");
  assert.ok(schemaFn && migFn, "Không trích được hàm sgl_webhook để đối chiếu");
  assert.equal(migFn, schemaFn, "Hàm sgl_webhook trong migration phải khớp từng dòng với backend/supabase_schema.sql");

  // Keep sgl_is_admin invariant intact in schema
  const isAdminBlock = schemaSql.match(/CREATE OR REPLACE FUNCTION public\.sgl_is_admin\(payload JSONB\)([\s\S]*?)\$\$;/);
  assert.ok(isAdminBlock && isAdminBlock[1].includes("IF v_v2_hash <> '' THEN"), "sgl_is_admin clause bị ảnh hưởng");

  console.log("✅ SQL Wave 2 schema & migration invariants + exact parity passed");
}

async function testWebAndPythonIotBarcodeStrict() {
  const appJs = fs.readFileSync(APP_JS_PATH, "utf8");
  assert.ok(!appJs.includes('const queueLabelType = isIotOnlyBarcode ? "anydesk_barcode" : resolvedLabelType;'), "web/app.js không được còn hack đổi iot_barcode thành anydesk_barcode");
  assert.match(appJs, /action:\s*"enqueue_print_job",[\s\S]{0,160}label_type:\s*resolvedLabelType,/, "web/app.js phải gửi thẳng label_type: resolvedLabelType");

  const webPy = fs.readFileSync(WEB_SERVER_PATH, "utf8");
  assert.ok(!/label_type\s*==\s*"anydesk_barcode"\s+and\s+iot_id/.test(webPy), "web_server.py không được còn suy đoán iot_barcode từ anydesk_barcode + iot_id");
  const strictMatches = webPy.match(/if label_type == "iot_barcode":/g) || [];
  assert.equal(strictMatches.length, 2, "web_server.py phải có đúng 2 kiểm tra nghiêm ngặt `if label_type == \"iot_barcode\":`");

  // Runtime check in web/app.js sandbox
  const rpcCalls = [];
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    URL,
    Blob,
    AbortController,
    prompt: () => null,
    confirm: () => true,
    fetch: async (_url, opts) => {
      const body = JSON.parse((opts && opts.body) || "{}");
      const payload = body.payload || body;
      rpcCalls.push(payload);
      if (payload.action === "enqueue_print_job") {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ status: "ok", job_id: "PRT_W2_1", online_hosts: [{ host_name: "H1" }] })
        };
      }
      if (payload.action === "get_print_job_status") {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ status: "ok", jobs: [{ job_id: "PRT_W2_1", status: "done" }] })
        };
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({ status: "ok" }) };
    },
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
  runWebAppInContext(ROOT, sandbox);
  sandbox.showToast = () => {};
  sandbox.state = vm.runInContext("state", sandbox);
  sandbox.state.currentUser = {
    id: 2,
    username: "kythuat01",
    role: "technician",
    permissions: sandbox.computeEffectivePermissions("technician", [], [])
  };
  sandbox.saveStoredAuthSession({
    mode: "supabase_rbac",
    token: "sgl_sess_wave2",
    user: sandbox.state.currentUser,
    expiresAt: Date.now() + 60000
  }, true);

  const ok = await sandbox.printIotBarcodeLabel("10211");
  assert.equal(ok, true);
  const enq = rpcCalls.find((p) => p.action === "enqueue_print_job");
  assert.ok(enq, "Phải gọi enqueue_print_job");
  assert.equal(enq.label_type, "iot_barcode");
  assert.equal(enq.iot_id, "10211");

  console.log("✅ Web & Python strict iot_barcode tests passed");
}

async function testTask23WebElectronAndTokenStoreHardening() {
  const indexHtml = fs.readFileSync(path.join(ROOT, "web", "index.html"), "utf8");
  const cspMatch = indexHtml.match(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i);
  assert.ok(cspMatch, "web/index.html must include Content-Security-Policy meta tag");
  assert.ok(!/frame-ancestors/i.test(cspMatch[1]), "CSP meta tag must omit frame-ancestors to avoid console warnings");
  assert.match(cspMatch[1], /worker-src 'self' blob:;/, "CSP meta tag must allow Blob workers via worker-src 'self' blob:;");
  assert.match(cspMatch[1], /object-src 'none'/);
  assert.match(cspMatch[1], /base-uri 'self'/);

  const appJs = fs.readFileSync(APP_JS_PATH, "utf8");
  assert.ok(!appJs.includes('localStorage.setItem("sgl_ad_pass"'), "web/app.js must not persist sgl_ad_pass in localStorage");
  assert.ok(!appJs.includes('localStorage.getItem("sgl_ad_pass"'), "web/app.js must not read sgl_ad_pass from localStorage");
  assert.match(appJs, /adPass:\s*"",/, "state.adPass must initialize empty");

  // Runtime test: stale non-trycloudflare printServerUrl auto-heals to Cloud URL & startup purges sgl_ad_pass
  const store = new Map([
    ["sgl_ad_pass", "legacy_plain_pw"],
    ["sgl_print_server_url", "https://stale-evil.example"],
  ]);
  const cloudPrinterUrl = "https://fresh-sgl-123.trycloudflare.com";
  const consoleErrors = [];
  const sandbox = {
    console: { log: () => {}, warn: () => {}, error: (...args) => consoleErrors.push(args.join(" ")) },
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    URL,
    Blob,
    AbortController,
    prompt: () => null,
    confirm: () => true,
    fetch: async (_url, opts) => {
      const body = JSON.parse((opts && opts.body) || "{}");
      const payload = body.payload || body;
      if (payload.action === "get_templates") {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            status: "ok",
            templates: [{
              template_name: "sgl_printer_config",
              steps_json: JSON.stringify([{ action: "printer_server", params: { url: cloudPrinterUrl } }]),
            }],
          }),
        };
      }
      if (payload.action === "get_devices") {
        return { ok: true, status: 200, text: async () => JSON.stringify({ status: "ok", devices: [] }) };
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({ status: "ok" }) };
    },
    window: {
      location: { search: "", hostname: "example.github.io", origin: "https://example.github.io", href: "" },
      matchMedia: () => ({ matches: false, addEventListener: () => {} }),
      addEventListener: () => {},
    },
    document: {
      hidden: false,
      querySelector: () => ({ content: "" }),
      querySelectorAll: () => [],
      getElementById: () => null,
      addEventListener: () => {},
      documentElement: { style: {} },
      body: { classList: { toggle: () => {} } },
    },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    sessionStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    navigator: { userAgent: "node-test" },
  };
  vm.createContext(sandbox);
  runWebAppInContext(ROOT, sandbox);
  sandbox.showToast = () => {};
  sandbox.updateProjectFiltersAndPills = () => {};
  sandbox.renderDeviceTable = () => {};
  sandbox.renderTemplatesUI = () => {};
  sandbox.autoSyncLocalTunnel = () => {};
  sandbox.state = vm.runInContext("state", sandbox);
  assert.equal(store.has("sgl_ad_pass"), false, "Startup must purge legacy sgl_ad_pass from localStorage");
  assert.equal(sandbox.state.adPass, "", "state.adPass must start empty");
  sandbox.state.currentUser = {
    id: 1,
    username: "admin",
    role: "super_admin",
    permissions: sandbox.computeEffectivePermissions("super_admin", [], []),
  };
  sandbox.saveStoredAuthSession({
    mode: "supabase_rbac",
    token: "sgl_sess_heal",
    user: sandbox.state.currentUser,
    expiresAt: Date.now() + 60000,
  }, true);
  sandbox.state.printServerUrl = "https://stale-evil.example";
  await sandbox.refreshAllData();
  assert.equal(consoleErrors.length, 0, `refreshAllData logged unexpected errors: ${consoleErrors.join(" | ")}`);
  assert.equal(sandbox.state.printServerUrl, cloudPrinterUrl, "Stale non-trycloudflare printServerUrl must auto-heal to Cloud URL");
  assert.equal(store.get("sgl_print_server_url"), cloudPrinterUrl);

  // Electron main.js hardening checks
  const mainJs = fs.readFileSync(path.join(ROOT, "desktop", "src", "main.js"), "utf8");
  assert.match(mainJs, /new URL\(targetUrl\)\.origin === bridgeOrigin/, "will-navigate must check exact URL.origin === bridgeOrigin");
  assert.ok(!mainJs.includes("targetUrl.startsWith(bridgeOrigin)"), "will-navigate must not use startsWith(bridgeOrigin)");
  assert.match(mainJs, /!app\.isPackaged \|\| process\.env\.SGL_ENABLE_DEVTOOLS === "1"/, "toggleDevTools must be gated in packaged builds");
  assert.match(mainJs, /if \(!safeStorage\.isEncryptionAvailable\(\)\) \{[\s\S]{0,200}return false;/, "createEncryptedTokenStore must refuse plaintext disk writes");

  // token_store.py atomic 0600 + warning
  const tokPy = fs.readFileSync(path.join(ROOT, "sgl_manager", "token_store.py"), "utf8");
  assert.match(tokPy, /os\.O_WRONLY \| os\.O_CREAT \| os\.O_EXCL, 0o600/);
  assert.match(tokPy, /warnings\.warn\(/);

  console.log("✅ Task 2.3 Web CSP/storage, stale URL auto-heal, Electron & token_store checks passed");
}

testSqlParityAndAnchors();
await testWebAndPythonIotBarcodeStrict();
await testTask23WebElectronAndTokenStoreHardening();
