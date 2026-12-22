import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/i, "$1")), "..");
const SQL_PATH = path.join(ROOT, "backend", "supabase_schema.sql");
const CODE_GS_PATH = path.join(ROOT, "backend", "Code.gs");
const APP_JS_PATH = path.join(ROOT, "web", "app.js");

function testSupabaseSecurityInvariants() {
  const sql = fs.readFileSync(SQL_PATH, "utf8");

  // 1. login_rate_limits table, index & RLS
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.login_rate_limits/i);
  assert.match(sql, /CREATE INDEX IF NOT EXISTS idx_login_rate_limits_last_fail/i);
  assert.match(sql, /ALTER TABLE public\.login_rate_limits ENABLE ROW LEVEL SECURITY;/i);

  // 2. Helper functions with SECURITY DEFINER, SET search_path = public, and REVOKE ALL
  assert.match(
    sql,
    /CREATE OR REPLACE FUNCTION public\.sgl_check_login_rate_limit\(p_rate_key TEXT\)[\s\S]*?SECURITY DEFINER SET search_path = public/i
  );
  assert.match(
    sql,
    /CREATE OR REPLACE FUNCTION public\.sgl_record_login_failure\(\s*p_rate_key TEXT,\s*p_is_unknown BOOLEAN DEFAULT FALSE\s*\)[\s\S]*?SECURITY DEFINER SET search_path = public/i
  );
  assert.match(
    sql,
    /REVOKE ALL ON FUNCTION public\.sgl_check_login_rate_limit\(TEXT\) FROM PUBLIC, anon, authenticated;/i
  );
  assert.match(
    sql,
    /REVOKE ALL ON FUNCTION public\.sgl_record_login_failure\(TEXT, BOOLEAN\) FROM PUBLIC, anon, authenticated;/i
  );

  // 3. Login rate-limit enforcement & cleanup
  const loginBlock = sql.match(/IF v_action = 'login' THEN([\s\S]*?)-- LEGACY BIND V2 AUTH/);
  assert.ok(loginBlock, "Phải trích được khối v_action = 'login'");
  assert.match(loginBlock[1], /sgl_check_login_rate_limit\(/);
  assert.match(loginBlock[1], /sgl_record_login_failure\(/);
  assert.match(loginBlock[1], /'code', 'RATE_LIMITED'/);
  assert.match(loginBlock[1], /DELETE FROM public\.login_rate_limits WHERE rate_key = v_rate_key;/);

  const cleanupBlock = sql.match(/IF v_action = 'cleanup_old_heartbeats' THEN([\s\S]*?)-- COMPATIBILITY ACTIONS/);
  assert.ok(cleanupBlock, "Phải trích được khối cleanup_old_heartbeats");
  assert.match(cleanupBlock[1], /DELETE FROM public\.login_rate_limits/);

  // 4. heartbeat MAC validation
  const hbBlock = sql.match(/IF v_action = 'heartbeat' THEN([\s\S]*?)-- BATCH HEARTBEAT/);
  assert.ok(hbBlock, "Phải trích được khối v_action = 'heartbeat'");
  assert.match(hbBlock[1], /v_mac !~ '\^\[0-9A-F\]\{12\}\$'/);
  assert.match(hbBlock[1], /'code', 'INVALID_MAC'/);

  // 5. claim_task MAC validation & ownership
  const claimBlock = sql.match(/IF v_action = 'claim_task' THEN([\s\S]*?)-- COMPLETE TASK/);
  assert.ok(claimBlock, "Phải trích được khối v_action = 'claim_task'");
  assert.match(claimBlock[1], /v_mac !~ '\^\[0-9A-F\]\{12\}\$'/);
  assert.match(claimBlock[1], /'code', 'INVALID_MAC'/);
  assert.match(claimBlock[1], /FOR UPDATE SKIP LOCKED/);
  assert.match(claimBlock[1], /upper\(v_task\.target_mac\) <> v_mac/);
  assert.match(claimBlock[1], /'code', 'FORBIDDEN'/);

  // 6. complete_task locking, ownership, state validation & no project overwrite
  const completeBlock = sql.match(/IF v_action = 'complete_task' THEN([\s\S]*?)-- GIAI MA PHIEN/);
  assert.ok(completeBlock, "Phải trích được khối v_action = 'complete_task'");
  assert.match(completeBlock[1], /SELECT \* INTO v_task FROM public\.tasks WHERE task_id = v_tid LIMIT 1 FOR UPDATE;/);
  assert.match(completeBlock[1], /upper\(v_task\.target_mac\) <> v_mac/);
  assert.match(completeBlock[1], /'code', 'FORBIDDEN'/);
  assert.match(completeBlock[1], /NOT IN \('pending', 'claimed'\)/);
  assert.match(completeBlock[1], /'code', 'INVALID_STATE'/);
  assert.match(completeBlock[1], /WHERE mac = v_task\.target_mac;/);
  assert.ok(
    !/\bproject\s*=/.test(completeBlock[1]),
    "complete_task tuyệt đối không được phép gán/ghi đè cột project"
  );

  // 7. Keep RBAC constraint clean
  assert.ok(!sql.includes("'operator'"), "Không được chứa vai trò operator đã loại bỏ");

  console.log("✅ Supabase SQL Group 1 security invariants passed");
}

function makeMockSheet(headers, initialRows = []) {
  const data = [headers.slice(), ...initialRows.map((r) => r.slice())];
  return {
    _data: data,
    getLastRow: () => data.length,
    getLastColumn: () => headers.length,
    getRange: (row, col, numRows = 1, numCols = 1) => ({
      getValues: () => {
        const out = [];
        for (let r = 0; r < numRows; r++) {
          const src = data[row - 1 + r] || [];
          const slice = [];
          for (let c = 0; c < numCols; c++) {
            slice.push(src[col - 1 + c] !== undefined ? src[col - 1 + c] : "");
          }
          out.push(slice);
        }
        return out;
      },
      setValue: (val) => {
        while (data.length < row) data.push(new Array(headers.length).fill(""));
        data[row - 1][col - 1] = val;
      },
      setValues: (vals) => {
        for (let r = 0; r < vals.length; r++) {
          while (data.length < row + r) data.push(new Array(headers.length).fill(""));
          for (let c = 0; c < vals[r].length; c++) {
            data[row - 1 + r][col - 1 + c] = vals[r][c];
          }
        }
      }
    }),
    appendRow: (rowVals) => {
      data.push(rowVals.slice());
    }
  };
}

function testCodeGsGroup1Handlers() {
  const code = fs.readFileSync(CODE_GS_PATH, "utf8");
  const cacheStore = {};
  const tasksSheet = makeMockSheet(
    ["task_id", "template_name", "target_mac", "status", "created_at", "claimed_at", "completed_at", "result"],
    [
      ["T_PEND", "tpl_a", "AABBCCDDEEFF", "pending", "2026-12-22T00:00:00Z", "", "", ""],
      ["T_DONE", "tpl_a", "AABBCCDDEEFF", "completed", "2026-12-22T00:00:00Z", "2026-12-22T00:01:00Z", "2026-12-22T00:02:00Z", "ok"]
    ]
  );
  const devicesSheet = makeMockSheet(
    ["mac", "anydesk_id", "project", "software", "mac_ics", "iot_id", "status", "last_seen", "task_id", "notes"],
    [
      ["AABBCCDDEEFF", "123456789", "DuAnGoc", "Radio 3.6", "", "1001", "online", "2026-12-22T00:00:00Z", "", ""]
    ]
  );

  const upsertCalls = [];
  const sandbox = {
    console,
    Logger: { log: () => {} },
    CacheService: {
      getScriptCache: () => ({
        get: (k) => (Object.prototype.hasOwnProperty.call(cacheStore, k) ? cacheStore[k] : null),
        put: (k, v) => { cacheStore[k] = String(v); },
        remove: (k) => { delete cacheStore[k]; }
      })
    },
    LockService: {
      getScriptLock: () => ({
        waitLock: () => {},
        tryLock: () => true,
        releaseLock: () => {}
      })
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: () => "",
        setProperty: () => {}
      })
    }
  };

  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: "Code.gs" });

  // Override sheet & side-effect helpers for isolated unit testing
  sandbox.getSheet = (name) => {
    if (name === "Tasks") return tasksSheet;
    if (name === "Devices") return devicesSheet;
    return makeMockSheet(["mac"]);
  };
  sandbox.getSheetHeaders = (sheet) => sheet._data[0];
  sandbox.getPendingTaskFromCacheOrSheet = () => null;
  sandbox.hasSyncedInitialDevice = () => true;
  sandbox.shouldFlushSheet = () => false;
  sandbox.syncProjectSheets = () => {};
  sandbox.upsertRow = (_sheet, _keyCol, keyVal, obj) => {
    upsertCalls.push({ keyVal, obj: { ...obj } });
    const headers = devicesSheet._data[0];
    const macIdx = headers.indexOf("mac");
    for (let i = 1; i < devicesSheet._data.length; i++) {
      if (devicesSheet._data[i][macIdx] === keyVal) {
        for (const [k, v] of Object.entries(obj)) {
          const ci = headers.indexOf(k);
          if (ci !== -1) devicesSheet._data[i][ci] = v;
        }
        return { row: i + 1, isNew: false };
      }
    }
    return { row: -1, isNew: true };
  };

  // 1. handleHeartbeat MAC validation
  for (const badMac of ["UNKNOWN", "CHUA_MAC_123456", "abc"]) {
    const res = sandbox.handleHeartbeat({ mac: badMac });
    assert.equal(res.status, "error");
    assert.equal(res.code, "INVALID_MAC", `handleHeartbeat phải từ chối ${badMac}`);
  }
  const okHb = sandbox.handleHeartbeat({ mac: "aa:bb:cc:dd:ee:ff", ram_mb: 512, storage_mb: 4096 });
  assert.equal(okHb.status, "ok");
  assert.ok(cacheStore["hb_AABBCCDDEEFF"], "handleHeartbeat phải chuẩn hóa MAC thành AABBCCDDEEFF");

  // 2. handleClaimTask validation & ownership
  assert.equal(sandbox.handleClaimTask({ task_id: "T_PEND", mac: "" }).code, "INVALID_MAC");
  assert.equal(sandbox.handleClaimTask({ task_id: "T_PEND", mac: "CHUA_MAC_999" }).code, "INVALID_MAC");
  assert.equal(sandbox.handleClaimTask({ task_id: "T_PEND", mac: "112233445566" }).code, "FORBIDDEN");
  const okClaim = sandbox.handleClaimTask({ task_id: "T_PEND", mac: "aa:bb:cc:dd:ee:ff" });
  assert.equal(okClaim.status, "ok");
  assert.equal(tasksSheet._data[1][3], "claimed");

  // 3. handleCompleteTask validation, ownership, state & project protection
  assert.equal(sandbox.handleCompleteTask({ task_id: "T_PEND", mac: "" }).code, "INVALID_MAC");
  assert.equal(sandbox.handleCompleteTask({ task_id: "T_PEND", mac: "BADMAC" }).code, "INVALID_MAC");
  assert.equal(sandbox.handleCompleteTask({ task_id: "T_PEND", mac: "112233445566" }).code, "FORBIDDEN");
  assert.equal(sandbox.handleCompleteTask({ task_id: "T_DONE", mac: "AABBCCDDEEFF", success: true }).code, "INVALID_STATE");

  upsertCalls.length = 0;
  const okComplete = sandbox.handleCompleteTask({
    task_id: "T_PEND",
    mac: "aa:bb:cc:dd:ee:ff",
    success: true,
    project: "Hacked",
    result: "project=Hacked;mac_ics=aabbccddeeff0011"
  });
  assert.equal(okComplete.status, "ok");
  assert.equal(tasksSheet._data[1][3], "completed");
  assert.equal(upsertCalls.length, 1);
  assert.equal(upsertCalls[0].keyVal, "AABBCCDDEEFF");
  assert.equal(upsertCalls[0].obj.project, undefined, "complete_task không được truyền project vào upsertRow");
  assert.equal(upsertCalls[0].obj.mac_ics, "aabbccddeeff0011");
  const projIdx = devicesSheet._data[0].indexOf("project");
  const icsIdx = devicesSheet._data[0].indexOf("mac_ics");
  assert.equal(devicesSheet._data[1][projIdx], "DuAnGoc", "Devices.project phải giữ nguyên DuAnGoc");
  assert.equal(devicesSheet._data[1][icsIdx], "aabbccddeeff0011");

  console.log("✅ Code.gs Group 1 handler security tests passed");
}

async function testFrontendGroup1() {
  const code = fs.readFileSync(APP_JS_PATH, "utf8");

  // 1. Static removal of embedded encrypted AnyDesk password helpers
  assert.ok(!code.includes("ENCRYPTED_DEFAULT_AD_PASS"), "web/app.js không được còn ENCRYPTED_DEFAULT_AD_PASS");
  assert.ok(!code.includes("decryptDefaultAdPassSync"), "web/app.js không được còn decryptDefaultAdPassSync");
  assert.ok(!code.includes("getDecryptedDefaultAdPass"), "web/app.js không được còn getDecryptedDefaultAdPass");

  // 2. Runtime test for RATE_LIMITED handling in handleLoginSubmit
  const elements = {};
  const makeEl = (id) => {
    if (!elements[id]) {
      elements[id] = {
        id,
        value: "",
        textContent: "",
        innerHTML: "",
        checked: false,
        disabled: false,
        style: {},
        classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false },
        setAttribute: () => {},
        removeAttribute: () => {},
        querySelector: () => null,
        querySelectorAll: () => []
      };
    }
    return elements[id];
  };
  const localMap = {};
  const sessionMap = {};
  const storageApi = (map) => ({
    getItem: (k) => (Object.prototype.hasOwnProperty.call(map, k) ? map[k] : null),
    setItem: (k, v) => { map[k] = String(v); },
    removeItem: (k) => { delete map[k]; }
  });

  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    URL,
    Blob,
    AbortController,
    fetch: async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        status: "error",
        code: "RATE_LIMITED",
        retry_after_seconds: 60,
        message: "Đăng nhập sai quá nhiều lần. Vui lòng thử lại sau 60 giây."
      })
    }),
    window: {
      location: { search: "", hostname: "example.github.io", origin: "https://example.github.io", href: "" },
      matchMedia: () => ({ matches: false, addEventListener: () => {} }),
      addEventListener: () => {}
    },
    document: {
      hidden: false,
      querySelector: () => ({ content: "" }),
      querySelectorAll: () => [],
      getElementById: (id) => makeEl(id),
      addEventListener: () => {},
      documentElement: { style: {} },
      body: { classList: { toggle: () => {} } }
    },
    localStorage: storageApi(localMap),
    sessionStorage: storageApi(sessionMap),
    navigator: { userAgent: "node-test" }
  };

  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: "app.js" });

  makeEl("loginUsername").value = "admin";
  makeEl("loginPassword").value = "wrongpass";
  makeEl("loginRemember").checked = true;

  const beforeMs = Date.now();
  await sandbox.handleLoginSubmit({ preventDefault: () => {} });
  const errBox = makeEl("loginErrorBox");
  const lockUntil = vm.runInContext("loginLockUntil", sandbox);

  assert.equal(errBox.style.display, "block");
  assert.match(errBox.textContent, /60 giây/);
  assert.ok(lockUntil >= beforeMs + 59000, `loginLockUntil phải khóa tối thiểu ~60s (nhận ${lockUntil - beforeMs}ms)`);
  assert.equal(makeEl("btnLoginSubmit").disabled, false);

  console.log("✅ Frontend Group 1 RATE_LIMITED & secret-removal tests passed");
}

testSupabaseSecurityInvariants();
testCodeGsGroup1Handlers();
await testFrontendGroup1();
