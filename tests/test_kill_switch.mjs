import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { runWebAppInContext } from "./helpers/load_web_app.mjs";

const ROOT = process.cwd();
const sql = fs.readFileSync(path.join(ROOT, "backend/supabase_schema.sql"), "utf8");
const gas = fs.readFileSync(path.join(ROOT, "backend/Code.gs"), "utf8");
const html = fs.readFileSync(path.join(ROOT, "web/index.html"), "utf8");
const css = fs.readFileSync(path.join(ROOT, "web/styles.css"), "utf8");

// ============================================================================
// 1. SUPABASE SQL SCHEMA CHECKS
// ============================================================================
assert.match(sql, /CREATE OR REPLACE FUNCTION public\.sgl_get_kill_switch_state\(\)/, "Missing sgl_get_kill_switch_state()");
assert.match(sql, /SYSTEM_KILL_SWITCH_ENABLED/, "Missing SYSTEM_KILL_SWITCH_ENABLED setting key");
assert.match(sql, /IF v_action = 'get_system_status' THEN/, "Missing public get_system_status action");
assert.match(sql, /IF v_ks_enabled AND v_u\.role <> 'super_admin' THEN[\s\S]*?'SYSTEM_DISABLED'/, "login must block non-super_admin when kill switch is enabled");
assert.match(sql, /IF v_ks_enabled AND v_action IN \('heartbeat', 'batch_heartbeat', 'claim_task', 'complete_task'\) THEN[\s\S]*?'SYSTEM_DISABLED'/, "Device actions must return SYSTEM_DISABLED when kill switch is enabled");
assert.match(sql, /v_is_ks_operator := v_is_authed AND \([\s\S]*?'super_admin'[\s\S]*?'full_service'/, "Kill switch operator must be restricted to super_admin or full_service");
assert.match(sql, /IF v_ks_enabled AND NOT v_is_ks_operator THEN[\s\S]*?'SYSTEM_DISABLED'/, "Non-operator authenticated/unauthenticated actions must be blocked with SYSTEM_DISABLED");
assert.match(sql, /IF v_action = 'set_system_kill_switch' THEN/, "Missing set_system_kill_switch action");
assert.match(sql, /DELETE FROM public\.app_sessions\s+WHERE v_sess_hash = '' OR token_hash <> v_sess_hash;/, "set_system_kill_switch must kick all other active sessions");
assert.match(sql, /UPDATE public\.print_hosts SET is_active = FALSE WHERE is_active = TRUE;/, "set_system_kill_switch must mark print_hosts inactive");
assert.match(sql, /PERFORM public\.sgl_write_audit\([\s\S]*?'set_system_kill_switch'/, "set_system_kill_switch must write audit log");
assert.match(sql, /REVOKE ALL ON FUNCTION public\.sgl_get_kill_switch_state\(\) FROM PUBLIC, anon, authenticated;/, "sgl_get_kill_switch_state must revoke public execute");

// ============================================================================
// 2. GOOGLE APPS SCRIPT BRIDGE CHECKS (EXECUTION IN VM)
// ============================================================================
{
  const scriptProps = {};
  const scriptCache = {};
  let supabaseKillSwitchEnabled = true;

  const sandbox = {
    console,
    Date,
    Math,
    JSON,
    Object,
    Array,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    Logger: { log: () => {} },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (Object.prototype.hasOwnProperty.call(scriptProps, k) ? scriptProps[k] : null),
        setProperty: (k, v) => { scriptProps[k] = String(v); },
        deleteProperty: (k) => { delete scriptProps[k]; },
      }),
    },
    CacheService: {
      getScriptCache: () => ({
        get: (k) => (Object.prototype.hasOwnProperty.call(scriptCache, k) ? scriptCache[k] : null),
        put: (k, v) => { scriptCache[k] = String(v); },
      }),
    },
    Utilities: {
      DigestAlgorithm: { SHA_256: "SHA_256" },
      Charset: { UTF_8: "UTF_8" },
      computeDigest: (_alg, str) => Array.from(crypto.createHash("sha256").update(String(str || ""), "utf8").digest()),
    },
    UrlFetchApp: {
      fetch: (_url, opts) => {
        const parsed = JSON.parse(opts.payload || "{}");
        const act = parsed.payload && parsed.payload.action;
        if (act === "get_system_status") {
          return {
            getResponseCode: () => 200,
            getContentText: () => JSON.stringify({
              status: "ok",
              system_enabled: !supabaseKillSwitchEnabled,
              kill_switch: {
                enabled: supabaseKillSwitchEnabled,
                message: "Tạm ngưng từ test",
                updated_by: "admin",
                updated_at: "2026-12-23T06:00:00Z",
              },
            }),
          };
        }
        if (act === "verify_auth") {
          const tok = parsed.payload.auth_token || "";
          if (tok === "sgl_sess_super") {
            return {
              getResponseCode: () => 200,
              getContentText: () => JSON.stringify({
                status: "ok",
                user: { username: "admin", role: "super_admin", permissions: ["users.manage", "devices.view"] },
              }),
            };
          }
          if (tok === "sgl_sess_tech") {
            return {
              getResponseCode: () => 200,
              getContentText: () => JSON.stringify({
                status: "ok",
                user: { username: "kythuat", role: "technician", permissions: ["devices.view"] },
              }),
            };
          }
        }
        return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ status: "error" }) };
      },
    },
  };

  vm.runInNewContext(gas, sandbox, { filename: "Code.gs" });

  // Public get_system_status reports disabled
  const st = sandbox.routeAction("get_system_status", {});
  assert.equal(st.status, "ok");
  assert.equal(st.system_enabled, false);
  assert.equal(st.kill_switch.enabled, true);

  // Android box heartbeat is blocked when kill switch enabled
  const hb = sandbox.routeAction("heartbeat", { mac: "AABBCCDDEEFF" });
  assert.equal(hb.status, "error");
  assert.equal(hb.code, "SYSTEM_DISABLED");
  assert.equal(hb.pending_task, null);

  // Technician is blocked when kill switch enabled
  const techRes = sandbox.routeAction("get_devices", { auth_token: "sgl_sess_tech" });
  assert.equal(techRes.status, "error");
  assert.equal(techRes.code, "SYSTEM_DISABLED");

  // Technician cannot toggle kill switch
  const techToggle = sandbox.routeAction("set_system_kill_switch", { auth_token: "sgl_sess_tech", enabled: "false" });
  assert.equal(techToggle.status, "error");
  assert.equal(techToggle.code, "FORBIDDEN");

  // super_admin can toggle kill switch off on GAS
  const adminToggle = sandbox.routeAction("set_system_kill_switch", {
    auth_token: "sgl_sess_super",
    enabled: "false",
    message: "Đã mở lại",
  });
  assert.equal(adminToggle.status, "ok");
  assert.equal(adminToggle.system_enabled, true);
  assert.equal(scriptProps.SYSTEM_KILL_SWITCH_ENABLED, "false");
}

// ============================================================================
// 3. WEB HTML / CSS / JS CHECKS (MODERN WEB GUIDANCE + RBAC VISIBILITY)
// ============================================================================
assert.match(html, /<dialog id="dialogKillSwitch" class="sgl-native-dialog" aria-labelledby="dialogKillSwitchTitle">/, "Must use native <dialog> without redundant role/aria-modal");
assert.doesNotMatch(html, /<dialog[^>]+role="dialog"/, "Native <dialog> must not have redundant role='dialog'");
assert.doesNotMatch(html, /<dialog[^>]+aria-modal=/, "Native <dialog> must not have redundant aria-modal");
assert.match(html, /id="btnSystemKillSwitch"/, "Missing header Kill Switch button");
assert.match(html, /id="systemKilledBanner"/, "Missing emergency killed banner");
assert.match(html, /id="loginSystemDisabledBanner"/, "Missing login gate disabled banner");
assert.match(css, /dialog\.sgl-native-dialog:modal\s*\{[\s\S]*?overscroll-behavior:\s*contain;/, "Missing modal overscroll-behavior containment");
assert.match(css, /dialog\.sgl-native-dialog::backdrop\s*\{[\s\S]*?overflow:\s*hidden;[\s\S]*?overscroll-behavior:\s*contain;/, "Missing backdrop overscroll-behavior containment");

// Verify Web JS helper behavior in isolated DOM mock
{
  const elements = new Map();
  const makeEl = (id) => ({
    id,
    hidden: false,
    textContent: "",
    innerHTML: "",
    value: "",
    title: "",
    className: "",
    style: {},
    classList: {
      set: new Set(),
      toggle(cls, force) {
        if (force) this.set.add(cls);
        else this.set.delete(cls);
      },
      contains(cls) { return this.set.has(cls); },
    },
    addEventListener() {},
    setAttribute() {},
    removeAttribute() {},
    appendChild(child) { this.children.push(child); return child; },
    remove() {},
    contains: () => false,
    children: [],
    querySelectorAll: () => [],
  });
  for (const id of [
    "loginSystemDisabledBanner",
    "lblLoginKillSwitchMsg",
    "lblLoginKillSwitchMeta",
    "loginLivePill",
    "loginLiveText",
    "btnSystemKillSwitch",
    "lblBtnSystemKillSwitch",
    "systemKilledBanner",
    "lblWorkspaceKillSwitchMsg",
    "cardSystemKillSwitch",
    "lblKillSwitchCardBadge",
    "lblKillSwitchCardMsg",
    "lblKillSwitchCardMeta",
    "btnCardKillSwitchToggle",
    "toastContainer",
    "toastLiveRegion",
  ]) {
    elements.set(id, makeEl(id));
  }

  let loggedOutMsg = "";
  const makeStorage = () => {
    const m = new Map();
    return {
      getItem: (k) => (m.has(k) ? m.get(k) : null),
      setItem: (k, v) => m.set(k, String(v)),
      removeItem: (k) => m.delete(k),
    };
  };

  const sandbox = {
    console,
    Date,
    Math,
    JSON,
    Map,
    Set,
    URL,
    URLSearchParams,
    Object,
    Array,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    Promise,
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    localStorage: makeStorage(),
    sessionStorage: makeStorage(),
    navigator: { userAgent: "test" },
    window: {
      location: { search: "" },
      matchMedia: () => ({ matches: false, addEventListener: () => {} }),
      addEventListener: () => {},
    },
    document: {
      documentElement: { style: {} },
      body: { classList: { toggle() {}, contains: () => false } },
      getElementById: (id) => elements.get(id) || null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
      createElement: () => makeEl("dyn"),
    },
    fetch: async () => ({ status: 200, text: async () => '{"status":"ok"}' }),
  };
  sandbox.window.document = sandbox.document;

  vm.createContext(sandbox);
  runWebAppInContext(ROOT, sandbox);
  sandbox.__state = vm.runInContext("state", sandbox);

  // 1) Technician must NEVER see Kill Switch header button or workspace banner
  sandbox.__state.currentUser = { username: "tech1", role: "technician" };
  sandbox.updateKillSwitchState({ enabled: true, message: "Ngắt khẩn cấp", updated_by: "admin", updated_at: "2026-12-23T06:00:00Z" });
  assert.equal(elements.get("btnSystemKillSwitch").hidden, true);
  assert.equal(elements.get("systemKilledBanner").hidden, true);
  assert.equal(elements.get("cardSystemKillSwitch").hidden, true);
  assert.equal(elements.get("loginSystemDisabledBanner").hidden, false);
  assert.equal(elements.get("lblLoginKillSwitchMsg").textContent, "Ngắt khẩn cấp");

  // 2) super_admin DOES see Kill Switch button + emergency workspace banner when disabled
  sandbox.__state.currentUser = { username: "admin", role: "super_admin" };
  sandbox.renderKillSwitchUI();
  assert.equal(elements.get("btnSystemKillSwitch").hidden, false);
  assert.equal(elements.get("btnSystemKillSwitch").classList.contains("is-system-off"), true);
  assert.equal(elements.get("systemKilledBanner").hidden, false);
  assert.equal(elements.get("cardSystemKillSwitch").hidden, false);
  assert.equal(elements.get("lblKillSwitchCardBadge").textContent, "ĐÃ NGẮT PHÍCH CẮM");

  // 3) Non-super_admin gets kicked out immediately on SYSTEM_DISABLED response
  sandbox.__state.currentUser = { username: "tech1", role: "technician" };
  sandbox.saveStoredAuthSession({
    mode: "supabase_rbac",
    token: "sgl_sess_" + "a".repeat(64),
    username: "tech1",
    user: { id: 2, username: "tech1", full_name: "Tech", role: "technician", permissions: [] },
    expiresAt: Date.now() + 60000,
  }, false);
  const origLogout = sandbox.handleLogout;
  sandbox.handleLogout = (msg) => {
    loggedOutMsg = msg;
    origLogout(msg);
  };
  sandbox.handleSystemDisabledResponse({
    code: "SYSTEM_DISABLED",
    kill_switch: { enabled: true, message: "Bảo trì toàn hệ thống" },
  });
  assert.match(loggedOutMsg, /Bảo trì toàn hệ thống/);
  assert.equal(sandbox.getStoredAuthSession(), null);
}

console.log("✅ PASS: test_kill_switch.mjs (SQL + GAS + Web UI & Auth Lock)");
