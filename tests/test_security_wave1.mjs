import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { runWebAppInContext } from "./helpers/load_web_app.mjs";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/i, "$1")), "..");
const SQL_PATH = path.join(ROOT, "backend", "supabase_schema.sql");
const MIG_PATH = path.join(ROOT, "supabase", "migrations", "20270102070100_print_ticket_and_printer_url_guard.sql");
const MIG_13_PATH = path.join(ROOT, "supabase", "migrations", "20270102070200_harden_legacy_auth_and_rate_limit.sql");
const MIG_14_PATH = path.join(ROOT, "supabase", "migrations", "20270102070300_harden_upsert_anydesk_and_batch_heartbeat.sql");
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

function createMockExternalSheet(name, initialRows = []) {
  const rows = initialRows.map((r) => r.slice());
  return {
    rows,
    getName: () => name,
    getLastRow: () => rows.length,
    getLastColumn: () => rows.reduce((m, r) => Math.max(m, r.length), 0),
    getRange: (r, c, numRows = 1, numCols = 1) => ({
      getValues: () => {
        const out = [];
        for (let i = 0; i < numRows; i++) {
          const src = rows[r - 1 + i] || [];
          const line = [];
          for (let j = 0; j < numCols; j++) {
            line.push(src[c - 1 + j] !== undefined ? src[c - 1 + j] : "");
          }
          out.push(line);
        }
        return out;
      },
      setValue: (val) => {
        const rowIdx = r - 1;
        while (rows.length <= rowIdx) rows.push([]);
        rows[rowIdx][c - 1] = val;
      },
      clearContent: () => {
        for (let i = 0; i < numRows; i++) {
          const rowIdx = r - 1 + i;
          if (!rows[rowIdx]) continue;
          for (let j = 0; j < numCols; j++) rows[rowIdx][c - 1 + j] = "";
        }
      },
    }),
  };
}

function loadGasExternalSyncSandbox({ config, devicesRows, initialCache = {} } = {}) {
  const code = fs.readFileSync(CODE_GS_PATH, "utf8");
  const cacheStore = { ...initialCache };
  const cacheTtls = {};
  const metrics = { lockAcquired: 0, openByIdCalls: 0, flushCalls: 0 };
  const extTabs = {
    DuAnA: createMockExternalSheet("DuAnA", [["STT", "IOT", "ANYDESK", "MAC", "ICS"]]),
    DuAnServer: createMockExternalSheet("DuAnServer", [["STT", "IOT", "ANYDESK", "MAC", "ICS"]]),
  };
  const devicesSheet = devicesRows
    ? createMockExternalSheet("Devices", [["mac", "anydesk_id", "project"], ...devicesRows])
    : null;
  const propsStore = {
    SGL_EXTERNAL_SHEET_CONFIG_V1: JSON.stringify(Object.assign({
      enabled: true,
      spreadsheet_id: "1234567890123456789012345",
      sheet_name: "DuAnA",
      col_iot: "B",
      col_anydesk: "C",
      col_mac: "D",
      col_ics: "E",
      start_row: 2,
    }, config || {})),
  };

  const sandbox = {
    console,
    Logger: { log: () => {} },
    LockService: {
      getScriptLock: () => ({
        tryLock: () => {
          metrics.lockAcquired++;
          return true;
        },
        waitLock: () => {
          metrics.lockAcquired++;
        },
        releaseLock: () => {},
      }),
    },
    CacheService: {
      getScriptCache: () => ({
        get: (k) => (Object.prototype.hasOwnProperty.call(cacheStore, k) ? cacheStore[k] : null),
        put: (k, v, ttl) => {
          cacheStore[k] = String(v);
          cacheTtls[k] = ttl;
        },
        remove: (k) => { delete cacheStore[k]; },
      }),
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (Object.prototype.hasOwnProperty.call(propsStore, k) ? propsStore[k] : ""),
        setProperty: (k, v) => { propsStore[k] = String(v); },
      }),
    },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ({
        getSheetByName: (n) => (n === "Devices" ? devicesSheet : null),
      }),
      openById: () => {
        metrics.openByIdCalls++;
        return {
          getSheetByName: (n) => extTabs[n] || null,
          getSheets: () => [extTabs.DuAnA],
        };
      },
      flush: () => {
        metrics.flushCalls++;
      },
    },
    Utilities: {
      DigestAlgorithm: { SHA_256: "SHA_256" },
      Charset: { UTF_8: "UTF_8" },
      computeDigest: (_alg, str) => Array.from(crypto.createHash("sha256").update(String(str), "utf8").digest()),
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: "Code.gs" });
  return { sandbox, extTabs, metrics, cacheStore, cacheTtls };
}

function testGasExternalSheetFormulaSanitization() {
  const formulas = [
    '=IMPORTXML("https://evil.tld","//a")',
    "+1+1",
    "-cmd",
    "@SUM(A1)",
  ];

  // 1. trySyncDeviceToExternalSheet sanitizes iot_id & mac_ics
  {
    const { sandbox, extTabs } = loadGasExternalSyncSandbox();
    formulas.forEach((payload, i) => {
      const mac = `AA000000000${i}`;
      const res = sandbox.trySyncDeviceToExternalSheet({
        mac,
        anydesk_id: String(123456780 + i),
        iot_id: payload,
        mac_ics: payload,
        project: "DuAnA",
      }, true);
      assert.equal(res.synced, true);
      const row = extTabs.DuAnA.rows[1 + i];
      assert.equal(row[1], "'" + payload, `trySyncDeviceToExternalSheet must escape iot_id ${payload}`);
      assert.equal(row[4], "'" + payload, `trySyncDeviceToExternalSheet must escape mac_ics ${payload}`);
    });
  }

  // 2. syncDevicesBatchToExternalSheet sanitizes formula strings in iot_id & mac_ics
  {
    const { sandbox, extTabs } = loadGasExternalSyncSandbox();
    const res = sandbox.syncDevicesBatchToExternalSheet(
      formulas.map((payload, i) => ({
        mac: `BB000000000${i}`,
        anydesk_id: String(223456780 + i),
        iot_id: payload,
        mac_ics: payload,
        project: "DuAnA",
      })),
      true
    );
    assert.equal(res.synced, formulas.length);
    formulas.forEach((payload, i) => {
      const row = extTabs.DuAnA.rows[1 + i];
      assert.equal(row[1], "'" + payload, `syncDevicesBatchToExternalSheet must escape iot_id ${payload}`);
      assert.equal(row[4], "'" + payload, `syncDevicesBatchToExternalSheet must escape mac_ics ${payload}`);
    });
  }

  console.log("✅ GAS external sheet formula sanitization tests passed");
}

function testGasHandleBoxExternalSyncHardening() {
  // 1. Rejects invalid/formula inputs before acquiring lock or opening external sheet
  {
    const { sandbox, metrics, cacheStore } = loadGasExternalSyncSandbox();
    const invalidCases = [
      { mac: "AABBCCDDEEFF", iot_id: '=IMPORTXML("https://evil.tld","//a")' },
      { mac: "AABBCCDDEEFF", iot_id: "+1+1" },
      { mac: "AABBCCDDEEFF", iot_id: "-cmd" },
      { mac: "AABBCCDDEEFF", mac_ics: "not-hex!!" },
      { mac: "AABBCCDDEEFF", anydesk_id: "abc" },
      { mac: "AABBCCDDEEFF", project: "=CMD|calc" },
      { mac: "AABBCCDDEEFF", project: "P".repeat(101) },
    ];
    for (const tc of invalidCases) {
      const res = sandbox.handleBoxExternalSync(tc);
      assert.equal(res.status, "error", `Expected rejection for ${JSON.stringify(tc)}`);
      assert.equal(res.code, "INVALID_INPUT", `Expected INVALID_INPUT for ${JSON.stringify(tc)}`);
    }
    assert.equal(metrics.lockAcquired, 0, "Invalid inputs must fail fast before ScriptLock");
    assert.equal(metrics.openByIdCalls, 0, "Invalid inputs must never open external spreadsheet");
    assert.equal(Object.keys(cacheStore).length, 0, "Invalid inputs must not consume rate limit");
  }

  // 2. Accepts valid payload (including when Devices sheet has no row yet under DASHBOARD_ONLY_SHEET_MODE)
  {
    const { sandbox, extTabs } = loadGasExternalSyncSandbox({ config: { sheet_name: "" } });
    const res = sandbox.handleBoxExternalSync({
      mac: "AABBCCDDEEFF",
      anydesk_id: "123456789",
      iot_id: "11250",
      mac_ics: "c760e8d4b13baab2",
      project: "DuAnA",
    });
    assert.equal(res.status, "ok");
    assert.equal(res.mac, "AABBCCDDEEFF");
    assert.equal(res.external_sync.synced, true);
    assert.equal(res.external_sync.sheet_name, "DuAnA");
    assert.deepEqual(extTabs.DuAnA.rows[1].slice(1, 5), ["11250", "123456789", "AABBCCDDEEFF", "c760e8d4b13baab2"]);
  }

  // 3. Prefers server-trusted project from Devices sheet over caller-supplied project
  {
    const { sandbox, extTabs } = loadGasExternalSyncSandbox({
      config: { sheet_name: "" },
      devicesRows: [
        ["AABBCCDDEEFF", "123456789", "DuAnServer"],
        ["112233445566", "987654321", "Kho thiết bị"],
      ],
    });
    const rKnown = sandbox.handleBoxExternalSync({
      mac: "AABBCCDDEEFF",
      anydesk_id: "123456789",
      iot_id: "11250",
      mac_ics: "c760e8d4b13baab2",
      project: "DuAnA",
    });
    assert.equal(rKnown.status, "ok");
    assert.equal(rKnown.external_sync.sheet_name, "DuAnServer");
    assert.equal(extTabs.DuAnServer.rows.length, 2);
    assert.equal(extTabs.DuAnA.rows.length, 1);

    const rWarehouse = sandbox.handleBoxExternalSync({
      mac: "112233445566",
      anydesk_id: "987654321",
      iot_id: "11251",
      project: "DuAnA",
    });
    assert.equal(rWarehouse.status, "ok");
    assert.equal(rWarehouse.external_sync.sheet_name, "DuAnA");
    assert.equal(extTabs.DuAnA.rows.length, 2);
  }

  // 4. Per-MAC rate limit (5 req/min/MAC, 6th returns RATE_LIMITED) + global 120 req/min
  {
    const { sandbox, cacheTtls } = loadGasExternalSyncSandbox();
    const payload = {
      mac: "AABBCCDDEEFF",
      anydesk_id: "123456789",
      iot_id: "11250",
      mac_ics: "c760e8d4b13baab2",
      project: "DuAnA",
    };
    for (let i = 1; i <= 5; i++) {
      const ok = sandbox.handleBoxExternalSync(payload);
      assert.equal(ok.status, "ok", `Call ${i} within per-MAC limit should succeed`);
    }
    const sixth = sandbox.handleBoxExternalSync(payload);
    assert.equal(sixth.status, "error");
    assert.equal(sixth.code, "RATE_LIMITED");
    assert.equal(cacheTtls["sgl_box_ext_sync_mac_v1_AABBCCDDEEFF"], 60);
    assert.equal(cacheTtls["sgl_box_ext_sync_rate_v1"], 60);

    const otherMac = sandbox.handleBoxExternalSync({ ...payload, mac: "DDEEFF001122" });
    assert.equal(otherMac.status, "ok", "Different MAC must have its own per-MAC bucket");

    const { sandbox: sbGlobal } = loadGasExternalSyncSandbox({
      initialCache: { sgl_box_ext_sync_rate_v1: "120" },
    });
    const overGlobal = sbGlobal.handleBoxExternalSync({ ...payload, mac: "001122334455" });
    assert.equal(overGlobal.status, "error");
    assert.equal(overGlobal.code, "RATE_LIMITED");
  }

  console.log("✅ GAS handleBoxExternalSync hardening tests passed");
}

function testLegacyAuthHardeningSql(label, sqlPath) {
  const sql = fs.readFileSync(sqlPath, "utf8");
  const isAdminMatch = sql.match(/CREATE OR REPLACE FUNCTION public\.sgl_is_admin\(payload JSONB\)([\s\S]*?)\$\$;/);
  assert.ok(isAdminMatch, `${label}: sgl_is_admin function not found`);
  const body = isAdminMatch[1];

  assert.match(body, /SECURITY DEFINER SET search_path = public, extensions/, `${label}: sgl_is_admin must be SECURITY DEFINER with search_path`);
  assert.match(body, /IF current_user = 'service_role' THEN\s+RETURN TRUE;\s+END IF;/, `${label}: sgl_is_admin must allow service_role`);
  assert.match(body, /LEGACY_AUTH_DISABLED/, `${label}: sgl_is_admin must check LEGACY_AUTH_DISABLED`);
  assert.match(
    body,
    /IF public\.sgl_check_login_rate_limit\('legacy_admin'\) > 0 THEN\s+RETURN FALSE;\s+END IF;/,
    `${label}: sgl_is_admin must check legacy_admin rate limit`
  );
  assert.match(
    body,
    /IF v_v2_hash <> '' THEN\s+RETURN \(v_tok_hash <> '' AND v_tok_hash = v_v2_hash\);\s+END IF;/,
    `${label}: sgl_is_admin must preserve exact v_v2_hash clause`
  );
  const failureCalls = body.match(/PERFORM public\.sgl_record_login_failure\('legacy_admin', FALSE\);/g) || [];
  assert.equal(failureCalls.length, 2, `${label}: sgl_is_admin must record failure for both v_v2_hash and c_expected mismatches`);
  const clearCalls = body.match(/DELETE FROM public\.login_rate_limits WHERE rate_key = 'legacy_admin';/g) || [];
  assert.equal(clearCalls.length, 2, `${label}: sgl_is_admin must clear legacy_admin rate limit on both v_v2_hash and c_expected success`);
  assert.match(
    sql,
    /REVOKE ALL ON FUNCTION public\.sgl_is_admin\(JSONB\) FROM PUBLIC, anon, authenticated;/,
    `${label}: missing REVOKE ALL on sgl_is_admin`
  );

  // Safe conditional cutover DO block
  const cutoverMatch = sql.match(/DO \$\$\s*BEGIN([\s\S]*?)END;\s*\$\$;/);
  assert.ok(cutoverMatch, `${label}: missing idempotent LEGACY_AUTH_DISABLED cutover DO block`);
  const cutover = cutoverMatch[1];
  assert.match(cutover, /NOT EXISTS\s*\(\s*SELECT 1 FROM public\.app_settings WHERE key = 'LEGACY_AUTH_DISABLED'\s*\)/, `${label}: cutover must not override existing LEGACY_AUTH_DISABLED`);
  assert.match(cutover, /EXISTS\s*\(\s*SELECT 1 FROM public\.app_users WHERE username = 'admin' AND coalesce\(password_hash, ''\) LIKE '\$2%'\s*\)/, `${label}: cutover must require admin bcrypt password`);
  assert.match(cutover, /EXISTS\s*\(\s*SELECT 1 FROM public\.api_tokens WHERE revoked_at IS NULL AND \(expires_at IS NULL OR expires_at > now\(\)\)\s*\)/, `${label}: cutover must require at least 1 active api_tokens row`);
  assert.match(cutover, /VALUES \('LEGACY_AUTH_DISABLED', 'true', now\(\)\)/, `${label}: cutover must insert LEGACY_AUTH_DISABLED='true'`);
  assert.match(cutover, /DELETE FROM public\.app_settings WHERE key = 'ADMIN_V2_SERVER_HASH';/, `${label}: cutover must remove ADMIN_V2_SERVER_HASH`);

  assert.ok(!sql.includes("'operator'"), `${label}: must not contain removed 'operator' role`);
}

function testRenderApiTokensPanelWarningBadge() {
  const elements = new Map();
  const attrs = new Map();
  const makeEl = (id) => {
    if (!elements.has(id)) {
      elements.set(id, {
        id,
        value: "",
        textContent: "",
        innerHTML: "",
        className: "",
        hidden: false,
        disabled: false,
        checked: false,
        style: {},
        classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
        addEventListener() {},
        removeEventListener() {},
        querySelector: () => null,
        querySelectorAll: () => [],
        setAttribute: (k, v) => attrs.set(`${id}:${k}`, String(v)),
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
    AbortController,
    URL,
    URLSearchParams,
    Date,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    navigator: { userAgent: "node-test" },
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
    fetch: async () => ({ ok: true, status: 200, text: async () => "{}" }),
  };

  vm.createContext(sandbox);
  runWebAppInContext(ROOT, sandbox);
  const state = vm.runInContext("state", sandbox);

  state.apiTokens = [];
  state.securityStatus = { legacy_auth_disabled: false, admin_has_bcrypt: true, active_cron_tokens: 0, active_print_tokens: 0 };
  sandbox.renderApiTokensPanel();
  const badge = makeEl("lblLegacyAuthStatus");
  assert.equal(badge.className, "badge badge-offline");
  assert.equal(badge.textContent, "Cảnh báo: Legacy Auth đang mở — hãy tắt ngay sau khi cấp Service Token");
  assert.equal(attrs.get("lblLegacyAuthStatus:aria-live"), "polite");

  state.securityStatus = { legacy_auth_disabled: true, admin_has_bcrypt: true, active_cron_tokens: 1, active_print_tokens: 1 };
  sandbox.renderApiTokensPanel();
  assert.equal(badge.className, "badge badge-online");
  assert.equal(badge.textContent, "Đã tắt Legacy Auth");

  console.log("✅ Web renderApiTokensPanel warning badge tests passed");
}

function testTask14SqlInvariants(label, sqlPath) {
  const sql = fs.readFileSync(sqlPath, "utf8");

  // 1. sgl_upsert_device guards anydesk_id overwrite behind _allowOverwriteAnydesk
  const upsertMatch = sql.match(/CREATE OR REPLACE FUNCTION public\.sgl_upsert_device\([\s\S]*?\$\$;/);
  assert.ok(upsertMatch, `${label}: sgl_upsert_device not found`);
  const upsertBody = upsertMatch[0];
  assert.match(
    upsertBody,
    /v_allow_overwrite_ad BOOLEAN := coalesce\(\(p_data->>'_allowOverwriteAnydesk'\)::BOOLEAN, FALSE\);/,
    `${label}: sgl_upsert_device must declare v_allow_overwrite_ad`
  );
  assert.match(
    upsertBody,
    /IF v_ad <> '' AND \(v_allow_overwrite_ad OR coalesce\(trim\(v_target\.anydesk_id\), ''\) = ''\) THEN\s+v_target\.anydesk_id := v_ad;/,
    `${label}: main update assignment must guard anydesk_id overwrite`
  );
  assert.match(
    upsertBody,
    /anydesk_id = CASE\s+WHEN EXCLUDED\.anydesk_id <> '' AND \(v_allow_overwrite_ad OR coalesce\(trim\(public\.devices\.anydesk_id\), ''\) = ''\)\s+THEN EXCLUDED\.anydesk_id\s+ELSE public\.devices\.anydesk_id\s+END,/,
    `${label}: ON CONFLICT DO UPDATE must guard anydesk_id overwrite`
  );
  assert.match(
    upsertBody,
    /SET anydesk_id = CASE\s+WHEN v_target\.anydesk_id <> '' AND \(v_allow_overwrite_ad OR coalesce\(trim\(anydesk_id\), ''\) = ''\)\s+THEN v_target\.anydesk_id\s+ELSE anydesk_id\s+END,/,
    `${label}: unique_violation UPDATE must guard anydesk_id overwrite`
  );

  // 2. register_device passes _allowOverwriteAnydesk = v_is_authed
  const regMatch = sql.match(/IF v_action = 'register_device' THEN([\s\S]*?)-- TAT CA CAC ACTION CON LAI/);
  assert.ok(regMatch, `${label}: register_device block not found`);
  assert.match(
    regMatch[1],
    /'_allowOverwriteAnydesk',\s*v_is_authed/,
    `${label}: register_device must pass '_allowOverwriteAnydesk', v_is_authed`
  );

  // 3. batch_import_devices strips caller-supplied _allowOverwriteAnydesk
  const importMatch = sql.match(/IF v_action = 'batch_import_devices' THEN([\s\S]*?)IF v_action = 'cleanup_old_heartbeats' THEN/);
  assert.ok(importMatch, `${label}: batch_import_devices block not found`);
  assert.match(
    importMatch[1],
    /v_item := v_item - '_allowAutoQaStamp' - '_forceQaDate' - '_bumpOrder' - '_allowOverwriteAnydesk';/,
    `${label}: batch_import_devices must strip caller _allowOverwriteAnydesk`
  );

  // 4. heartbeat does NOT pass _allowOverwriteAnydesk
  const hbMatch = sql.match(/IF v_action = 'heartbeat' THEN([\s\S]*?)-- BATCH HEARTBEAT/);
  assert.ok(hbMatch, `${label}: heartbeat block not found`);
  assert.ok(!hbMatch[1].includes("_allowOverwriteAnydesk"), `${label}: heartbeat must not pass _allowOverwriteAnydesk`);

  // 5. batch_heartbeat requires auth, checks perms, parses numbers safely, caps lengths, omits _allowOverwriteAnydesk
  const batchMatch = sql.match(/-- BATCH HEARTBEAT[\s\S]*?IF v_action = 'batch_heartbeat' THEN([\s\S]*?)-- CLAIM TASK/);
  assert.ok(batchMatch, `${label}: batch_heartbeat block not found`);
  const batchBody = batchMatch[1];
  assert.match(batchBody, /v_actor := public\.sgl_resolve_actor\(payload\);/, `${label}: batch_heartbeat must resolve actor`);
  assert.match(batchBody, /'code', 'UNAUTHORIZED'/, `${label}: batch_heartbeat must return UNAUTHORIZED when unauthenticated`);
  assert.match(
    batchBody,
    /NOT public\.sgl_actor_has_perm\(v_actor, 'settings\.manage'\) AND NOT public\.sgl_actor_has_perm\(v_actor, 'devices\.edit'\)/,
    `${label}: batch_heartbeat must require settings.manage or devices.edit`
  );
  assert.match(batchBody, /'code', 'FORBIDDEN'/, `${label}: batch_heartbeat must return FORBIDDEN without permission`);
  assert.ok(!batchBody.includes("_allowOverwriteAnydesk"), `${label}: batch_heartbeat must not pass _allowOverwriteAnydesk`);
  assert.match(
    batchBody,
    /v_num_txt := regexp_replace\(coalesce\(v_item->>'ram_mb', ''\), '\[\^0-9\.\]', '', 'g'\);/,
    `${label}: batch_heartbeat must normalize ram_mb before numeric check`
  );
  assert.match(
    batchBody,
    /CASE WHEN v_num_txt ~ '\^\\d\+\(\\\.\\d\+\)\?\$' THEN v_num_txt::NUMERIC ELSE 0 END/,
    `${label}: batch_heartbeat must regex-guard ram_mb::NUMERIC`
  );
  assert.match(
    batchBody,
    /CASE WHEN regexp_replace\(coalesce\(v_item->>'storage_mb', ''\), '\[\^0-9\.\]', '', 'g'\) ~ '\^\\d\+\(\\\.\\d\+\)\?\$'/,
    `${label}: batch_heartbeat must regex-guard storage_mb::NUMERIC`
  );
  for (const cap of [
    "left(coalesce(v_item->>'app_version', ''), 64)",
    "left(coalesce(v_item->>'storage_mb', ''), 32)",
    "left(coalesce(v_item->>'current_task', ''), 128)",
    "left(trim(coalesce(v_item->>'software', '')), 64)",
    "left(trim(coalesce(v_item->>'mac_ics', '')), 64)",
    "left(coalesce(v_item->>'ip', ''), 64)",
  ]) {
    assert.ok(batchBody.includes(cap), `${label}: batch_heartbeat missing length cap ${cap}`);
  }

  // 6. Grants/revokes & anchors preserved
  assert.match(
    sql,
    /REVOKE ALL ON FUNCTION public\.sgl_upsert_device\(TEXT, TEXT, JSONB\) FROM PUBLIC, anon, authenticated;/,
    `${label}: missing REVOKE ALL on sgl_upsert_device`
  );
  assert.match(
    sql,
    /GRANT EXECUTE ON FUNCTION public\.sgl_webhook\(JSONB\) TO anon, authenticated, service_role;/,
    `${label}: missing GRANT EXECUTE on sgl_webhook`
  );
  for (const anchor of [
    "-- LEGACY BIND V2 AUTH",
    "-- BATCH HEARTBEAT",
    "-- CLAIM TASK",
    "-- COMPLETE TASK",
    "-- GIAI MA PHIEN",
    "-- COMPATIBILITY ACTIONS",
  ]) {
    assert.ok(sql.includes(anchor), `${label}: missing anchor ${anchor}`);
  }
  assert.ok(!sql.includes("'operator'"), `${label}: must not contain removed 'operator' role`);
}

function testGasForwardHeartbeatsBatchServiceToken() {
  const code = fs.readFileSync(CODE_GS_PATH, "utf8");
  const runCase = ({ svcToken = "", batchReply }) => {
    const rpcCalls = [];
    const fallbackCalls = [];
    const sandbox = {
      console,
      Logger: { log: () => {} },
      PropertiesService: {
        getScriptProperties: () => ({
          getProperty: (k) => (k === "SGL_SUPABASE_SERVICE_TOKEN" ? svcToken : ""),
        }),
      },
      UrlFetchApp: {
        fetch: (_url, opts) => {
          const payload = JSON.parse(opts.payload || "{}").payload || {};
          rpcCalls.push(payload);
          return {
            getResponseCode: () => 200,
            getContentText: () => JSON.stringify(batchReply),
          };
        },
        fetchAll: (reqs) => {
          for (const req of reqs) {
            fallbackCalls.push(JSON.parse(req.payload || "{}").payload || {});
          }
          return reqs.map(() => ({ getResponseCode: () => 200, getContentText: () => '{"status":"ok"}' }));
        },
      },
    };
    vm.createContext(sandbox);
    vm.runInContext(code, sandbox, { filename: "Code.gs" });
    const processed = sandbox.forwardHeartbeatsBatchToSupabase([
      { mac: "AABBCCDDEEFF", anydesk_id: "123456789", software: "Radio 3.6" },
    ]);
    return { processed, rpcCalls, fallbackCalls };
  };

  // 1. With token -> attaches auth_token and completes batch
  const withTok = runCase({
    svcToken: "  sgl_svc_gas_test  ",
    batchReply: { status: "ok", processed: 1 },
  });
  assert.equal(withTok.processed, 1);
  assert.equal(withTok.rpcCalls[0].action, "batch_heartbeat");
  assert.equal(withTok.rpcCalls[0].auth_token, "sgl_svc_gas_test");
  assert.equal(withTok.fallbackCalls.length, 0);

  // 2. Without token -> omits auth_token; UNAUTHORIZED/FORBIDDEN/unsupported fall back to single heartbeat
  for (const reply of [
    { status: "error", code: "UNAUTHORIZED", message: "missing token" },
    { status: "error", code: "FORBIDDEN", message: "no perm" },
    { status: "error", message: "Hành động chưa hỗ trợ trên Supabase: batch_heartbeat" },
  ]) {
    const fb = runCase({ svcToken: "", batchReply: reply });
    assert.equal(fb.rpcCalls[0].auth_token, undefined, "Empty service token must not be sent");
    assert.equal(fb.fallbackCalls.length, 1, `Expected fallback for ${JSON.stringify(reply)}`);
    assert.equal(fb.fallbackCalls[0].action, "heartbeat");
    assert.equal(fb.fallbackCalls[0].mac, "AABBCCDDEEFF");
    assert.equal(fb.processed, 1);
  }

  // 3. Unrelated error does not trigger single heartbeat storm
  const otherErr = runCase({
    svcToken: "sgl_svc_gas_test",
    batchReply: { status: "error", code: "INTERNAL_ERROR", message: "boom" },
  });
  assert.equal(otherErr.fallbackCalls.length, 0);
  assert.equal(otherErr.processed, 0);

  console.log("✅ GAS forwardHeartbeatsBatchToSupabase service token & fallback tests passed");
}

testSqlInvariants("backend/supabase_schema.sql", SQL_PATH);
testSqlInvariants("migration 20270102070100", MIG_PATH);
testSqlRegexEquivalence();
console.log("✅ SQL & migration print_ticket/URL-guard invariants passed");
testLegacyAuthHardeningSql("backend/supabase_schema.sql", SQL_PATH);
testLegacyAuthHardeningSql("migration 20270102070200", MIG_13_PATH);
console.log("✅ SQL & migration legacy auth hardening invariants passed");
testTask14SqlInvariants("backend/supabase_schema.sql", SQL_PATH);
testTask14SqlInvariants("migration 20270102070300", MIG_14_PATH);
console.log("✅ SQL & migration Task 1.4 anydesk/batch_heartbeat invariants passed");
testGasHandleSaveTemplateUrlGuard();
testGasExternalSheetFormulaSanitization();
testGasHandleBoxExternalSyncHardening();
testGasForwardHeartbeatsBatchServiceToken();
await testWebPrintUrlGuardAndTickets();
testRenderApiTokensPanelWarningBadge();
