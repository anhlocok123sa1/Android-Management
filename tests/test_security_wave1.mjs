import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { runWebAppInContext } from "./helpers/load_web_app.mjs";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/i, "$1")), "..");
const SQL_PATH = path.join(ROOT, "backend", "supabase_schema.sql");
const MIG_PATH = path.join(ROOT, "supabase", "migrations", "20270102070100_print_ticket_and_printer_url_guard.sql");
const CODE_GS_PATH = path.join(ROOT, "backend", "Code.gs");

function testSqlInvariants(label, sqlPath) {
  const sql = fs.readFileSync(sqlPath, "utf8");

  // 1. print_tickets table, index & RLS
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.print_tickets/i, `${label}: missing print_tickets table`);
  assert.match(sql, /token_hash\s+TEXT PRIMARY KEY/i, `${label}: print_tickets.token_hash PK missing`);
  assert.match(sql, /CREATE INDEX IF NOT EXISTS idx_print_tickets_expires\s+ON public\.print_tickets \(expires_at\)/i, `${label}: idx_print_tickets_expires missing`);
  assert.match(sql, /ALTER TABLE public\.print_tickets\s+ENABLE ROW LEVEL SECURITY;/i, `${label}: print_tickets RLS missing`);

  // 2. sgl_is_allowed_print_url helper & REVOKE ALL
  assert.match(
    sql,
    /CREATE OR REPLACE FUNCTION public\.sgl_is_allowed_print_url\(p_url TEXT\)\s+RETURNS BOOLEAN LANGUAGE SQL IMMUTABLE AS \$\$[\s\S]*?\^https:\/\/\[a-z0-9\]\(\?:\[a-z0-9-\]\{0,61\}\[a-z0-9\]\)\?\\\.trycloudflare\\\.com\/\?\$[\s\S]*?\$\$;/i,
    `${label}: sgl_is_allowed_print_url regex mismatch`
  );
  assert.match(
    sql,
    /REVOKE ALL ON FUNCTION public\.sgl_is_allowed_print_url\(TEXT\) FROM PUBLIC, anon, authenticated;/i,
    `${label}: missing REVOKE ALL on sgl_is_allowed_print_url`
  );

  // 3. save_template validates sgl_is_allowed_print_url when v_is_printer_cfg
  const saveTplBlock = sql.match(/IF v_action = 'save_template' THEN([\s\S]*?)IF v_action = 'print_host_heartbeat' THEN/);
  assert.ok(saveTplBlock, `${label}: save_template block not found`);
  assert.match(saveTplBlock[1], /sgl_is_allowed_print_url\(v_steps_json->0->'params'->>'url'\)/, `${label}: save_template must validate printer URL`);
  assert.match(saveTplBlock[1], /'code', 'INVALID_URL'/, `${label}: save_template must return INVALID_URL`);

  // 4. verify_print_ticket runs before sgl_resolve_actor, blocks on kill switch, checks pepper & sgl_prtk_
  const verifyTicketBlock = sql.match(/IF v_action = 'verify_print_ticket' THEN([\s\S]*?)-- GIAI MA PHIEN/);
  assert.ok(verifyTicketBlock, `${label}: verify_print_ticket must appear before -- GIAI MA PHIEN`);
  assert.match(verifyTicketBlock[1], /IF v_ks_enabled THEN[\s\S]*?'code', 'SYSTEM_DISABLED'/, `${label}: verify_print_ticket must honor kill switch`);
  assert.match(verifyTicketBlock[1], /NOT LIKE 'sgl_prtk_%'/, `${label}: verify_print_ticket must require sgl_prtk_ prefix`);
  assert.match(verifyTicketBlock[1], /:SGL_PRINT_TICKET_PEPPER_2026/, `${label}: verify_print_ticket must use pepper`);
  assert.match(verifyTicketBlock[1], /FROM public\.print_tickets/, `${label}: verify_print_ticket must query print_tickets`);
  assert.match(verifyTicketBlock[1], /expires_at > now\(\)/, `${label}: verify_print_ticket must check expiry`);

  // 5. issue_print_ticket requires devices.print, uses extensions.gen_random_bytes(32), 90s TTL
  const issueBlock = sql.match(/IF v_action = 'issue_print_ticket' THEN([\s\S]*?)END IF;\s*(?:--|\n)/);
  assert.ok(issueBlock, `${label}: issue_print_ticket block not found`);
  const issueFull = sql.slice(sql.indexOf("IF v_action = 'issue_print_ticket' THEN"), sql.indexOf("IF v_action = 'change_password' THEN"));
  assert.match(issueFull, /sgl_actor_has_perm\(v_actor, 'devices\.print'\)/, `${label}: issue_print_ticket must check devices.print`);
  assert.match(issueFull, /'code', 'FORBIDDEN'/, `${label}: issue_print_ticket must return FORBIDDEN`);
  assert.match(issueFull, /DELETE FROM public\.print_tickets WHERE expires_at <= now\(\);/, `${label}: issue_print_ticket must prune expired tickets`);
  assert.match(issueFull, /'sgl_prtk_' \|\| encode\(extensions\.gen_random_bytes\(32\), 'hex'\)/, `${label}: issue_print_ticket must use gen_random_bytes(32)`);
  assert.match(issueFull, /:SGL_PRINT_TICKET_PEPPER_2026/, `${label}: issue_print_ticket must use pepper`);
  assert.match(issueFull, /now\(\) \+ interval '90 seconds'/, `${label}: issue_print_ticket must expire in 90 seconds`);
  assert.match(issueFull, /'expires_in_seconds', 90/, `${label}: issue_print_ticket must return expires_in_seconds: 90`);

  // 6. cleanup_old_heartbeats cleans print_tickets
  const cleanupBlock = sql.match(/IF v_action = 'cleanup_old_heartbeats' THEN([\s\S]*?)-- COMPATIBILITY ACTIONS/);
  assert.ok(cleanupBlock, `${label}: cleanup_old_heartbeats block not found`);
  assert.match(cleanupBlock[1], /DELETE FROM public\.print_tickets\s+WHERE expires_at <= now\(\);/, `${label}: cleanup must delete expired print_tickets`);

  // 7. Required SQL comment anchors preserved
  for (const anchor of [
    "-- LEGACY BIND V2 AUTH",
    "-- BATCH HEARTBEAT",
    "-- COMPLETE TASK",
    "-- GIAI MA PHIEN",
    "-- COMPATIBILITY ACTIONS",
  ]) {
    assert.ok(sql.includes(anchor), `${label}: missing anchor ${anchor}`);
  }

  // 8. Only check sgl_resolve_actor in full schema (migration only replaces sgl_webhook)
  if (sqlPath === SQL_PATH) {
    const resolveMatch = sql.match(/CREATE OR REPLACE FUNCTION public\.sgl_resolve_actor\([\s\S]*?\$\$;/);
    assert.ok(resolveMatch, "sgl_resolve_actor not found");
    assert.ok(!resolveMatch[0].includes("sgl_prtk_"), "sgl_resolve_actor must NEVER accept sgl_prtk_ tokens");
    assert.ok(!resolveMatch[0].includes("print_tickets"), "sgl_resolve_actor must NEVER query print_tickets");
  }

  // 9. Keep RBAC constraint clean (no 'operator')
  assert.ok(!sql.includes("'operator'"), `${label}: must not contain removed 'operator' role`);
}

function testSqlRegexEquivalence() {
  const rx = /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.trycloudflare\.com\/?$/i;
  for (const good of [
    "https://demo-1.trycloudflare.com",
    "https://demo-1.trycloudflare.com/",
    "https://a.trycloudflare.com",
    "HTTPS://DEMO-AB.TRYCLOUDFLARE.COM",
  ]) {
    assert.equal(rx.test(good), true, `Expected valid URL: ${good}`);
  }
  for (const bad of [
    "",
    "https://attacker.tld",
    "https://demo.trycloudflare.com/evil",
    "https://user:pass@demo.trycloudflare.com",
    "http://demo.trycloudflare.com",
    "https://demo.trycloudflare.com?x=1",
    "https://demo.trycloudflare.com#frag",
    "https://demo.trycloudflare.com:8443",
    "https://a.b.trycloudflare.com",
    "https://-bad.trycloudflare.com",
    "https://bad-.trycloudflare.com",
    "https://trycloudflare.com",
  ]) {
    assert.equal(rx.test(bad), false, `Expected invalid URL: ${bad}`);
  }
}

function testGasHandleSaveTemplateUrlGuard() {
  const code = fs.readFileSync(CODE_GS_PATH, "utf8");
  const upserts = [];
  const sandbox = {
    console,
    Logger: { log: () => {} },
    LockService: {
      getScriptLock: () => ({
        waitLock: () => {},
        releaseLock: () => {},
      }),
    },
    CacheService: {
      getScriptCache: () => ({ get: () => null, put: () => {}, remove: () => {} }),
    },
    PropertiesService: {
      getScriptProperties: () => ({ getProperty: () => "", setProperty: () => {} }),
    },
    Utilities: {
      DigestAlgorithm: { SHA_256: "SHA_256" },
      Charset: { UTF_8: "UTF_8" },
      computeDigest: (_alg, str) => Array.from(crypto.createHash("sha256").update(String(str), "utf8").digest()),
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: "Code.gs" });

  sandbox.getSheet = () => ({});
  sandbox.upsertRow = (_sheet, _key, val, obj) => {
    upserts.push({ val, obj });
  };
  sandbox.invalidatePendingTasksCache = () => {};

  for (const badUrl of [
    "https://attacker.tld",
    "https://demo.trycloudflare.com/evil",
    "https://user:pass@demo.trycloudflare.com",
    "http://demo.trycloudflare.com",
    "https://demo.trycloudflare.com?a=1",
    "https://demo.trycloudflare.com#frag",
  ]) {
    const res = sandbox.handleSaveTemplate({
      template_name: "sgl_printer_config",
      steps_json: JSON.stringify([{ action: "printer_server", params: { url: badUrl } }]),
    });
    assert.equal(res.status, "error", `GAS must reject ${badUrl}`);
    assert.equal(res.code, "INVALID_URL", `GAS must return INVALID_URL for ${badUrl}`);
  }
  assert.equal(upserts.length, 0, "Invalid URLs must never reach upsertRow");

  const okRes = sandbox.handleSaveTemplate({
    template_name: "sgl_printer_config",
    steps_json: JSON.stringify([{ action: "printer_server", params: { url: "https://demo-1.trycloudflare.com" } }]),
  });
  assert.equal(okRes.status, "ok");
  assert.equal(upserts.length, 1);

  console.log("✅ GAS handleSaveTemplate print URL guard tests passed");
}

async function testWebPrintUrlGuardAndTickets() {
  const store = new Map();
  const elements = new Map();
  const toasts = [];
  const fetchCalls = [];
  let ticketMode = "ok";
  let forceGasBackend = false;

  const makeEl = (id) => {
    if (!elements.has(id)) {
      elements.set(id, {
        id,
        value: "",
        textContent: "",
        innerHTML: "",
        hidden: false,
        disabled: false,
        checked: false,
        style: {},
        classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
        addEventListener() {},
        removeEventListener() {},
        querySelector: () => null,
        querySelectorAll: () => [],
        setAttribute() {},
        removeAttribute() {},
      });
    }
    return elements.get(id);
  };

  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    AbortController: class {
      constructor() {
        this.signal = {};
      }
      abort() {}
    },
    URL,
    URLSearchParams,
    Date,
    Math,
    JSON,
    Promise,
    Set,
    Map,
    Array,
    Object,
    Number,
    String,
    Boolean,
    RegExp,
    Error,
    parseInt,
    parseFloat,
    isFinite,
    isNaN,
    encodeURIComponent,
    decodeURIComponent,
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
    navigator: { userAgent: "node-test", clipboard: { writeText: async () => {} } },
    document: {
      hidden: false,
      body: makeEl("body"),
      documentElement: { style: {}, dataset: {} },
      getElementById: (id) => makeEl(id),
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
      removeEventListener() {},
    },
    window: {
      location: { hostname: "anhlocok123sa1.github.io", origin: "https://anhlocok123sa1.github.io", search: "", href: "" },
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
      addEventListener() {},
    },
    fetch: async (url, init) => {
      const u = String(url);
      const rawBody = init && init.body ? String(init.body) : "";
      let parsed = {};
      try {
        parsed = rawBody ? JSON.parse(rawBody) : {};
      } catch (_) {}
      const payload = parsed.payload || parsed;
      fetchCalls.push({ url: u, payload });

      if (u.includes("127.0.0.1:8080")) {
        throw new TypeError("Local server offline");
      }
      if (payload.action === "enqueue_print_job") {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ status: "error", code: "NO_PRINT_HOST", message: "No online host" }),
        };
      }
      if (payload.action === "issue_print_ticket") {
        if (ticketMode === "fail") {
          return {
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ status: "error", code: "FORBIDDEN", message: "Ticket denied" }),
          };
        }
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            status: "ok",
            print_ticket: "sgl_prtk_issued_90s_token",
            expires_in_seconds: 90,
          }),
        };
      }
      if (u.endsWith("/api/print_label")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ status: "ok" }),
        };
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({ status: "ok" }) };
    },
  };

  vm.createContext(sandbox);
  runWebAppInContext(ROOT, sandbox);
  sandbox.showToast = (msg, isError) => toasts.push({ msg, isError: Boolean(isError) });
  sandbox.state = vm.runInContext("state", sandbox);

  // 1. isAllowedPrintServerUrl edge cases
  assert.equal(sandbox.isAllowedPrintServerUrl("https://demo-1.trycloudflare.com"), true);
  assert.equal(sandbox.isAllowedPrintServerUrl("https://demo-1.trycloudflare.com/"), true);
  assert.equal(sandbox.isAllowedPrintServerUrl("http://127.0.0.1:8080"), false);
  assert.equal(sandbox.isAllowedPrintServerUrl("http://127.0.0.1:8080", { allowLocalHttp: true }), true);
  assert.equal(sandbox.isAllowedPrintServerUrl("http://localhost:8080", { allowLocalHttp: true }), true);
  assert.equal(sandbox.isAllowedPrintServerUrl("http://localhost:8080", { allowLocalHttp: false }), false);
  for (const bad of [
    "https://attacker.tld",
    "https://demo.trycloudflare.com/evil",
    "https://demo.trycloudflare.com//",
    "https://demo.trycloudflare.com?a=1",
    "https://demo.trycloudflare.com?",
    "https://demo.trycloudflare.com#frag",
    "https://demo.trycloudflare.com#",
    "https://user:pass@demo.trycloudflare.com",
    "https://demo.trycloudflare.com:8443",
    "http://demo.trycloudflare.com",
    "https://a.b.trycloudflare.com",
    "https://-bad.trycloudflare.com",
    "https://bad-.trycloudflare.com",
  ]) {
    assert.equal(sandbox.isAllowedPrintServerUrl(bad, { allowLocalHttp: true }), false, `Must reject ${bad}`);
  }

  // 2. Setup authenticated technician with devices.print_host & settings.manage
  sandbox.state.currentUser = {
    id: 1,
    username: "admin",
    role: "super_admin",
    permissions: sandbox.computeEffectivePermissions("super_admin", [], []),
  };
  sandbox.saveStoredAuthSession({
    mode: "supabase_rbac",
    token: "sgl_sess_super_secret_do_not_leak",
    user: sandbox.state.currentUser,
    expiresAt: Date.now() + 60000,
  }, true);

  // 3. savePrinterHostUrl rejects malicious URL without calling apiPost
  fetchCalls.length = 0;
  makeEl("txtModalPrinterHostUrl").value = "https://attacker.tld";
  await sandbox.savePrinterHostUrl({ preventDefault: () => {} });
  assert.equal(fetchCalls.length, 0, "savePrinterHostUrl must not call cloud for invalid URL");
  makeEl("txtModalPrinterHostUrl").value = "http://localhost:8080";
  await sandbox.savePrinterHostUrl({ preventDefault: () => {} });
  assert.equal(fetchCalls.length, 0, "savePrinterHostUrl must reject http://localhost");

  // 4. saveSettings rejects invalid URL without saving to localStorage or Cloud
  fetchCalls.length = 0;
  store.set("sgl_print_server_url", "https://safe-old.trycloudflare.com");
  sandbox.state.printServerUrl = "https://safe-old.trycloudflare.com";
  makeEl("txtWebhookUrl").value = sandbox.state.webhookUrl;
  makeEl("txtSheetUrl").value = sandbox.state.sheetUrl;
  makeEl("txtPrintServerUrl").value = "https://demo.trycloudflare.com/evil";
  sandbox.saveSettings();
  assert.equal(store.get("sgl_print_server_url"), "https://safe-old.trycloudflare.com");
  assert.equal(fetchCalls.length, 0, "saveSettings must not call cloud for invalid print URL");

  // 5. printDeviceLabel remote tunnel fetches issue_print_ticket and NEVER sends auth_token / sgl_sess_
  fetchCalls.length = 0;
  sandbox.state.printServerUrl = "https://printer-box.trycloudflare.com";
  const okRemote = await sandbox.printDeviceLabel("123456789", "11250");
  assert.equal(okRemote, true);
  assert.ok(fetchCalls.some((c) => c.payload.action === "issue_print_ticket"), "Must request issue_print_ticket");
  const remoteCall = fetchCalls.find((c) => c.url === "https://printer-box.trycloudflare.com/api/print_label");
  assert.ok(remoteCall, "Must call remote trycloudflare /api/print_label");
  assert.equal(remoteCall.payload.print_ticket, "sgl_prtk_issued_90s_token");
  assert.equal(remoteCall.payload.auth_token, undefined, "Remote call must NOT include auth_token");
  assert.ok(!JSON.stringify(remoteCall.payload).includes("sgl_sess_"), "Remote call must NEVER leak sgl_sess_");

  // 6. printDeviceLabel fails closed when issue_print_ticket fails (no remote call, no sgl_sess_ leak)
  fetchCalls.length = 0;
  ticketMode = "fail";
  toasts.length = 0;
  const failTicket = await sandbox.printDeviceLabel("123456789", "11250");
  assert.equal(failTicket, false);
  assert.equal(fetchCalls.some((c) => c.url.includes("printer-box.trycloudflare.com")), false, "Must fail closed without calling tunnel");
  assert.ok(toasts.some((t) => t.isError));
  ticketMode = "ok";

  // 7. printDeviceLabel fails closed on invalid poisoned state.printServerUrl
  fetchCalls.length = 0;
  sandbox.state.printServerUrl = "https://attacker.tld";
  const failPoisoned = await sandbox.printDeviceLabel("123456789", "11250");
  assert.equal(failPoisoned, false);
  assert.equal(fetchCalls.some((c) => c.url.includes("attacker.tld")), false);
  assert.equal(fetchCalls.some((c) => c.payload.action === "issue_print_ticket"), false);

  // 8. printDeviceLabel fails closed on non-Supabase backend (GAS has no ticket support)
  fetchCalls.length = 0;
  forceGasBackend = true;
  sandbox.isUsingSupabaseBackend = () => !forceGasBackend;
  sandbox.state.printServerUrl = "https://printer-box.trycloudflare.com";
  const failGas = await sandbox.printDeviceLabel("123456789", "11250");
  assert.equal(failGas, false);
  assert.equal(fetchCalls.some((c) => c.url.includes("printer-box.trycloudflare.com")), false);

  console.log("✅ Web print URL allowlist & print_ticket tests passed");
}

testSqlInvariants("backend/supabase_schema.sql", SQL_PATH);
testSqlInvariants("migration 20270102070100", MIG_PATH);
testSqlRegexEquivalence();
console.log("✅ SQL & migration print_ticket/URL-guard invariants passed");
testGasHandleSaveTemplateUrlGuard();
await testWebPrintUrlGuardAndTickets();
