import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/i, "$1")), "..");
const GAS_PATH = path.join(ROOT, "backend", "Code.gs");
const CONSTANTS_PATH = path.join(ROOT, "android_agent", "app", "src", "main", "java", "com", "sgl", "autosetup", "Constants.java");

function makeFixture({ fetchThrows = false } = {}) {
  const events = [];
  const cacheValues = new Map();
  const removed = [];
  const headers = ["mac", "anydesk_id", "project", "software", "mac_ics", "status", "last_seen", "app_version", "storage_mb", "task_id", "iot_id", "imei_sim", "notes"];
  const rows = [["CHUA_MAC_123456789", "123456789", "Dự án X", "Radio 3.6", "", "offline", "", "", "", "", "11250", "", ""]];
  const heartbeat = JSON.stringify({ mac: "AABBCCDDEEFF", mac_ics: "ICS001", last_seen: new Date().toISOString(), software: "Radio 3.6" });
  cacheValues.set("hbad_123456789", heartbeat);
  cacheValues.set("sgl_new_hb_macs_v1", JSON.stringify(["AABBCCDDEEFF"]));

  const sheet = {
    getLastRow: () => rows.length + 1,
    getLastColumn: () => headers.length,
    getRange(row, col, numRows = 1, numCols = 1) {
      return {
        getValues: () => row === 1 ? [headers.slice(col - 1, col - 1 + numCols)] : rows.slice(row - 2, row - 2 + numRows).map((r) => r.slice(col - 1, col - 1 + numCols)),
        setValues: (values) => {
          events.push("sheet:setValues");
          for (let i = 0; i < values.length; i++) rows[row - 2 + i] = values[i].slice();
        },
      };
    },
  };
  const cache = {
    get: (key) => cacheValues.get(key) || null,
    getAll: (keys) => Object.fromEntries(keys.filter((key) => cacheValues.has(key)).map((key) => [key, cacheValues.get(key)])),
    remove: (key) => { removed.push(key); cacheValues.delete(key); },
    put: (key, value) => cacheValues.set(key, String(value)),
  };
  const sandbox = {
    console, Date, JSON, Math, String, Number, Boolean, Array, Object, RegExp,
    Logger: { log() {} },
    CacheService: { getScriptCache: () => cache },
    LockService: { getScriptLock: () => ({ tryLock: () => { events.push("lock:acquire"); return true; }, releaseLock: () => events.push("lock:release") }) },
    SpreadsheetApp: { openById: () => { events.push("ext:sync"); return {}; }, getActiveSpreadsheet: () => ({}) },
    UrlFetchApp: {
      fetch: () => { events.push("net:supabase"); if (fetchThrows) throw new Error("network timeout"); return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ status: "ok", processed: 1 }) }; },
      fetchAll: () => { events.push("net:supabase"); if (fetchThrows) throw new Error("network timeout"); return []; },
    },
    getSheet: () => sheet,
    ensureHeaders: () => headers,
    getCacheBatch: (cacheArg, keys) => cacheArg.getAll(keys),
    syncDevicesBatchToExternalSheet: () => events.push("ext:sync"),
    syncProjectSheets() {},
    upsertDeviceByMacOrAnydesk() { return null; },
  };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(GAS_PATH, "utf8"), sandbox);
  sandbox.getSheet = () => sheet;
  sandbox.ensureHeaders = () => headers;
  sandbox.getCacheBatch = (cacheArg, keys) => cacheArg.getAll(keys);
  sandbox.syncDevicesBatchToExternalSheet = () => events.push("ext:sync");
  sandbox.upsertDeviceByMacOrAnydesk = () => null;
  return { sandbox, events, removed };
}

function testLockReleasedBeforeIo() {
  const { sandbox, events } = makeFixture();
  sandbox.flushCachedHeartbeatsToSheet({});
  const at = (name) => events.indexOf(name);
  assert.ok(at("sheet:setValues") > at("lock:acquire"));
  assert.ok(at("sheet:setValues") < at("lock:release"));
  assert.ok(at("lock:release") < at("ext:sync"), `I/O timeline: ${events.join(" -> ")}`);
  assert.ok(at("lock:release") < at("net:supabase"), `I/O timeline: ${events.join(" -> ")}`);
}

function testNetworkFailureStillReleasesAndRemoves() {
  const { sandbox, events, removed } = makeFixture({ fetchThrows: true });
  sandbox.flushCachedHeartbeatsToSheet({});
  assert.ok(events.includes("sheet:setValues"));
  assert.ok(removed.includes("sgl_new_hb_macs_v1"));
  assert.equal(events.filter((event) => event === "lock:acquire").length, 1);
  assert.equal(events.filter((event) => event === "lock:release").length, 1);
}

function testApkUsesSupabaseRpc() {
  const source = fs.readFileSync(CONSTANTS_PATH, "utf8");
  const match = source.match(/WEBHOOK_URL\s*=\s*"([^"]+)"/);
  assert.ok(match);
  assert.match(match[1], /\/rest\/v1\/rpc\/sgl_webhook$/);
  assert.doesNotMatch(match[1], /script\.google\.com/);
}

const failures = [];
for (const [name, test] of [["lock ordering", testLockReleasedBeforeIo], ["network failure cleanup", testNetworkFailureStillReleasesAndRemoves], ["APK endpoint", testApkUsesSupabaseRpc]]) {
  try { test(); console.log(`PASS ${name}`); } catch (error) { failures.push(`${name}: ${error.message}`); console.error(`FAIL ${name}: ${error.message}`); }
}
assert.equal(failures.length, 0, failures.join("\n"));
