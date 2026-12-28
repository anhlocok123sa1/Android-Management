import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/i, "$1")), "..");
const CODE_GS_PATH = path.join(ROOT, "backend", "Code.gs");
const APP_JS_PATH = path.join(ROOT, "web", "app.js");
const INDEX_HTML_PATH = path.join(ROOT, "web", "index.html");

// ============================================================================
// PART 1: BACKEND (Code.gs) TESTS
// ============================================================================
function createMockSheet(name, initialRows = []) {
  const rows = initialRows.map(r => r.slice());
  return {
    name,
    rows,
    getName: () => name,
    getLastRow: () => rows.length,
    getLastColumn: () => rows.reduce((m, r) => Math.max(m, r.length), 0),
    getFrozenRows: () => (rows.length > 0 ? 1 : 0),
    setFrozenRows: () => {},
    appendRow: (arr) => {
      rows.push(arr.slice());
    },
    deleteRow: (rowIdx1Based) => {
      rows.splice(rowIdx1Based - 1, 1);
    },
    clearContent: () => {
      rows.length = 0;
    },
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
      getValue: () => {
        const src = rows[r - 1] || [];
        return src[c - 1] !== undefined ? src[c - 1] : "";
      },
      setValues: (vals) => {
        for (let i = 0; i < vals.length; i++) {
          const rowIdx = r - 1 + i;
          while (rows.length <= rowIdx) rows.push([]);
          for (let j = 0; j < vals[i].length; j++) {
            rows[rowIdx][c - 1 + j] = vals[i][j];
          }
        }
      },
      setValue: (val) => {
        const rowIdx = r - 1;
        while (rows.length <= rowIdx) rows.push([]);
        rows[rowIdx][c - 1] = val;
      },
      setFontWeight: () => {},
      setBackground: () => {},
      setFontColor: () => {},
      clearContent: () => {
        for (let i = 0; i < numRows; i++) {
          const rowIdx = r - 1 + i;
          if (!rows[rowIdx]) continue;
          for (let j = 0; j < numCols; j++) {
            rows[rowIdx][c - 1 + j] = "";
          }
        }
      }
    })
  };
}

function loadBackendSandbox(opts = {}) {
  const code = fs.readFileSync(CODE_GS_PATH, "utf8");
  const devicesHeaders = [
    "mac", "anydesk_id", "project", "software", "mac_ics",
    "status", "last_seen", "app_version", "storage_mb", "task_id",
    "iot_id", "imei_sim", "notes"
  ];
  const devicesSheet = createMockSheet("Devices", [devicesHeaders, ...(opts.initialDevices || [])]);
  const extraSheets = { Devices: devicesSheet };
  const externalSheet = createMockSheet("DuAnA", [["STT", "IOT", "ANYDESK", "MAC"], ["1", "", "", ""], ["2", "", "", ""]]);

  const metrics = {
    flushCalls: 0,
    openByIdCalls: 0,
    ingestCalls: 0,
    flushHbCalls: 0,
    lockAcquired: 0,
    lockReleased: 0
  };

  const cacheStore = Object.assign({}, opts.cache || {});
  const propsStore = Object.assign({}, opts.props || {});

  const mainSs = {
    getSheetByName: (n) => extraSheets[n] || null,
    insertSheet: (n) => {
      extraSheets[n] = createMockSheet(n, []);
      return extraSheets[n];
    },
    getSheets: () => Object.values(extraSheets),
    deleteSheet: (sh) => {
      delete extraSheets[sh.getName()];
    }
  };

  const externalSs = {
    getName: () => "ExternalProjectSheet",
    getSheetByName: (n) => (n === "DuAnA" ? externalSheet : null),
    getSheets: () => [externalSheet]
  };

  const sandbox = {
    console,
    Logger: { log: () => {} },
    Utilities: {
      DigestAlgorithm: { SHA_256: "SHA_256" },
      Charset: { UTF_8: "UTF_8" },
      computeDigest: () => [0, 1, 2, 3]
    },
    CacheService: {
      getScriptCache: () => ({
        get: (k) => (Object.prototype.hasOwnProperty.call(cacheStore, k) ? cacheStore[k] : null),
        getAll: (keys) => {
          const out = {};
          for (const k of keys) {
            if (Object.prototype.hasOwnProperty.call(cacheStore, k)) out[k] = cacheStore[k];
          }
          return out;
        },
        put: (k, v) => { cacheStore[k] = String(v); },
        remove: (k) => { delete cacheStore[k]; }
      })
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (Object.prototype.hasOwnProperty.call(propsStore, k) ? propsStore[k] : null),
        setProperty: (k, v) => { propsStore[k] = String(v); }
      })
    },
    LockService: {
      getScriptLock: () => ({
        waitLock: () => {
          if (opts.lockBusy) throw new Error("Could not obtain lock");
          metrics.lockAcquired++;
        },
        tryLock: () => {
          if (opts.lockBusy) return false;
          metrics.lockAcquired++;
          return true;
        },
        releaseLock: () => {
          metrics.lockReleased++;
        }
      })
    },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => mainSs,
      openById: (id) => {
        metrics.openByIdCalls++;
        if (opts.externalSheetThrows) throw new Error("External sheet permission denied");
        return externalSs;
      },
      flush: () => {
        metrics.flushCalls++;
      }
    }
  };

  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: "Code.gs" });

  // Always authenticate admin in unit tests
  sandbox.isAdminAuthenticated = () => true;

  const origIngest = sandbox.ingestProjectSheetsToMaster;
  sandbox.ingestProjectSheetsToMaster = function () {
    metrics.ingestCalls++;
    return origIngest.apply(this, arguments);
  };
  const origFlushHb = sandbox.flushCachedHeartbeatsToSheet;
  sandbox.flushCachedHeartbeatsToSheet = function () {
    metrics.flushHbCalls++;
    return origFlushHb.apply(this, arguments);
  };

  return { sandbox, devicesSheet, externalSheet, metrics, extraSheets };
}

async function runBackendTests() {
  // 1. Fast path: handleRegisterDevice does NOT run ingestProjectSheetsToMaster or flushCachedHeartbeatsToSheet
  {
    const { sandbox, devicesSheet, metrics } = loadBackendSandbox({
      cache: {
        hbad_1371078125: JSON.stringify({
          mac: "AABBCCDDEEFF",
          anydesk_id: "1371078125",
          software: "Radio 3.6",
          last_seen: "2026-11-27T10:00:00.000Z"
        })
      }
    });

    const res = sandbox.handleRegisterDevice({
      anydesk_id: "137 107 8125\u200B",
      iot_id: "11738",
      project: "Xã Mới Test",
      software: "Radio 3.6",
      notes: "Cụm 1"
    });

    assert.equal(res.status, "ok");
    assert.equal(res.anydesk_id, "1371078125");
    assert.equal(res.mac, "AABBCCDDEEFF", "Should auto-resolve real MAC from RAM cache in ~5ms");
    assert.equal(res.iot_id, "11738");
    assert.equal(res.project, "Xã Mới Test");
    assert.equal(res.notes, "Cụm 1");
    assert.equal(metrics.ingestCalls, 0, "register_device must NOT scan all sheets via ingestProjectSheetsToMaster");
    assert.equal(metrics.flushHbCalls, 0, "register_device must NOT call flushCachedHeartbeatsToSheet");
    assert.equal(metrics.lockAcquired, 1);
    assert.equal(metrics.lockReleased, 1);
    assert.ok(metrics.flushCalls >= 1, "Should flush Devices sheet explicitly inside try/catch");
    assert.equal(devicesSheet.rows.length, 2);
  }

  // 2. Lock busy returns structured retryable error
  {
    const { sandbox } = loadBackendSandbox({ lockBusy: true });
    const res = sandbox.handleRegisterDevice({ anydesk_id: "1371078125", project: "Kho thiết bị" });
    assert.equal(res.status, "error");
    assert.equal(res.code, "LOCK_BUSY");
    assert.equal(res.retryable, true);
  }

  // 3. External sheet failure does NOT fail register_device; returns ok + external_sync.error
  {
    const { sandbox } = loadBackendSandbox({
      externalSheetThrows: true,
      props: {
        SGL_EXTERNAL_SHEET_CONFIG_V1: JSON.stringify({
          enabled: true,
          spreadsheet_id: "1234567890123456789012345",
          sheet_name: "DuAnA",
          col_anydesk: "C",
          col_mac: "D",
          col_iot: "B",
          start_row: 2
        })
      }
    });
    const res = sandbox.handleRegisterDevice({
      anydesk_id: "1371078125",
      iot_id: "11738",
      project: "DuAnA"
    });
    assert.equal(res.status, "ok");
    assert.equal(res.external_sync.synced, false);
    assert.match(res.external_sync.error, /External sheet permission denied/);
  }

  // 4. flushCachedHeartbeatsToSheet acquires lock when invoked directly (5-min trigger) & skips if lockBusy
  {
    const { sandbox, metrics } = loadBackendSandbox({ lockBusy: true });
    const res = sandbox.flushCachedHeartbeatsToSheet();
    assert.equal(res.skippedDueToLock, true);
    assert.equal(metrics.lockAcquired, 0);
  }

  // 5. syncDevicesBatchToExternalSheet opens external spreadsheet ONCE & flushes ONCE for multiple devices
  {
    const { sandbox, externalSheet, metrics } = loadBackendSandbox({
      props: {
        SGL_EXTERNAL_SHEET_CONFIG_V1: JSON.stringify({
          enabled: true,
          spreadsheet_id: "1234567890123456789012345",
          sheet_name: "DuAnA",
          col_anydesk: "C",
          col_mac: "D",
          col_iot: "B",
          start_row: 2
        })
      }
    });
    const res = sandbox.syncDevicesBatchToExternalSheet([
      { anydesk_id: "111222333", mac: "AA11BB22CC33", iot_id: "101", project: "DuAnA" },
      { anydesk_id: "444555666", mac: "DD44EE55FF66", iot_id: "102", project: "DuAnA" }
    ]);
    assert.equal(res.synced, 2);
    assert.equal(metrics.openByIdCalls, 1, "Batch sync should open external spreadsheet only ONCE");
    assert.equal(metrics.flushCalls, 1, "Batch sync should flush only ONCE");
    assert.equal(externalSheet.rows[1][2], "111222333");
    assert.equal(externalSheet.rows[2][2], "444555666");
  }

  // 6. When col_anydesk is blank and box has placeholder MAC + no IoT -> MUST return synced:false (no_writable_fields)
  {
    const { sandbox, externalSheet } = loadBackendSandbox({
      props: {
        SGL_EXTERNAL_SHEET_CONFIG_V1: JSON.stringify({
          enabled: true,
          spreadsheet_id: "1234567890123456789012345",
          sheet_name: "DuAnA",
          col_anydesk: "",
          col_mac: "D",
          col_iot: "B",
          start_row: 2
        })
      }
    });
    const res = sandbox.trySyncDeviceToExternalSheet({
      mac: "CHUA_MAC_1371078125",
      anydesk_id: "1371078125",
      iot_id: "",
      project: "DuAnA"
    }, false);
    assert.equal(res.synced, false);
    assert.equal(res.reason, "no_writable_fields");
    assert.equal(externalSheet.rows[1][1], "");
    assert.equal(externalSheet.rows[1][3], "");

    const manualRes = sandbox.handleSyncDeviceToExternalSheet({
      mac: "CHUA_MAC_1371078125",
      anydesk_id: "1371078125",
      iot_id: "",
      project: "DuAnA"
    });
    assert.equal(manualRes.status, "error");
    assert.match(manualRes.message, /ánh xạ cột|chưa có dữ liệu khớp/i);
  }

  // 7. When require_iot is true and box has no IoT in auto mode -> returns synced:false (missing_iot)
  {
    const { sandbox } = loadBackendSandbox({
      props: {
        SGL_EXTERNAL_SHEET_CONFIG_V1: JSON.stringify({
          enabled: true,
          spreadsheet_id: "1234567890123456789012345",
          sheet_name: "DuAnA",
          col_anydesk: "C",
          col_mac: "D",
          col_iot: "B",
          start_row: 2,
          require_iot: true
        })
      }
    });
    const res = sandbox.trySyncDeviceToExternalSheet({
      mac: "CHUA_MAC_1371078125",
      anydesk_id: "1371078125",
      iot_id: "",
      project: "DuAnA"
    }, false);
    assert.equal(res.synced, false);
    assert.equal(res.reason, "missing_iot");
  }

  console.log("✅ Backend (Code.gs) tests passed (7/7)");
}

// ============================================================================
// PART 2: FRONTEND (web/app.js + web/index.html) TESTS
// ============================================================================
function createMockElement(tag, id = "") {
  const classes = new Set();
  const attrs = {};
  const listeners = {};
  const el = {
    tagName: tag.toUpperCase(),
    id,
    value: "",
    textContent: "",
    innerHTML: "",
    hidden: false,
    disabled: false,
    style: {},
    children: [],
    options: [],
    scrollTop: 0,
    nextElementSibling: null,
    previousElementSibling: null,
    classList: {
      add: (...cs) => cs.forEach(c => classes.add(c)),
      remove: (...cs) => cs.forEach(c => classes.delete(c)),
      contains: (c) => classes.has(c)
    },
    set className(v) {
      classes.clear();
      String(v || "").split(/\s+/).filter(Boolean).forEach(c => classes.add(c));
    },
    get className() {
      return Array.from(classes).join(" ");
    },
    setAttribute: (k, v) => { attrs[k] = String(v); },
    getAttribute: (k) => attrs[k] ?? null,
    removeAttribute: (k) => { delete attrs[k]; },
    addEventListener: (ev, fn) => { (listeners[ev] = listeners[ev] || []).push(fn); },
    dispatchEvent: (ev) => { (listeners[ev] || []).forEach(fn => fn()); },
    appendChild: (child) => {
      if (tag === "select" && child.tagName === "OPTION") {
        el.options.push(child);
      }
      const prev = el.children[el.children.length - 1] || null;
      if (prev) {
        prev.nextElementSibling = child;
        child.previousElementSibling = prev;
      }
      el.children.push(child);
      child.parentNode = el;
      return child;
    },
    remove: () => {
      if (!el.parentNode) return;
      const idx = el.parentNode.children.indexOf(el);
      if (idx >= 0) el.parentNode.children.splice(idx, 1);
      el.parentNode = null;
    },
    contains: () => false,
    focus: () => { el._focused = true; },
    select: () => {},
    querySelector: () => null,
    matches: () => false
  };
  if (tag === "select") {
    let _val = "ALL";
    Object.defineProperty(el, "value", {
      get: () => _val,
      set: (v) => {
        if (el.options.length === 0 || el.options.some(o => o.value === v)) {
          _val = v;
        }
      }
    });
    Object.defineProperty(el, "innerHTML", {
      get: () => "",
      set: (html) => {
        el.options.length = 0;
        el.children.length = 0;
        const m = String(html).match(/value="([^"]+)"/);
        if (m) {
          el.options.push({ value: m[1] });
        }
      }
    });
  }
  return el;
}

function loadFrontendSandbox(fetchHandler) {
  const appCode = fs.readFileSync(APP_JS_PATH, "utf8");
  const elements = {};
  const ids = [
    "txtAddMac", "txtAddAnydesk", "txtAddIot", "txtAddProject", "selAddSoftware",
    "txtAddIcs", "txtAddImei", "txtAddNotes", "lblAddCmsLookupResult", "lblAutoMacHint",
    "modalAddDevice", "addDeviceFeedback", "btnConfirmAddDevice", "btnCancelAddDevice",
    "btnAddLookupCms", "lastAddResultBanner", "toastContainer", "toastLiveRegion",
    "txtSearch", "selFilterProject", "selFilterSoftware", "selFilterStatus",
    "deviceTableBody", "kpiTotal", "kpiOnline", "kpiSlow", "kpiOffline", "kpiProjects",
    "dlExistingProjects", "projectPillsBar", "lblSelectedCount", "deploySelectedBadge",
    "lblLastSync", "selDeployTemplate", "lblTemplateDesc", "txtDeployStepsPreview",
    "templateListContainer", "txtPrintServerUrl", "btnToggleTheme", "btnLoginThemeToggle"
  ];
  for (const id of ids) {
    const tag = id.startsWith("sel") ? "select" : "div";
    elements[id] = createMockElement(tag, id);
  }
  elements.selAddSoftware.value = "Radio 3.6";
  elements.selFilterProject.options.push({ value: "ALL" });
  elements.selFilterProject.value = "ALL";
  elements.selFilterSoftware.options.push({ value: "ALL" }, { value: "Radio 3.6" }, { value: "VNPT ICS" });
  elements.selFilterSoftware.value = "ALL";
  elements.selFilterStatus.options.push({ value: "ALL" }, { value: "online" }, { value: "offline" });
  elements.selFilterStatus.value = "ALL";
  const tableScroll = createMockElement("div");
  tableScroll.scrollTop = 250;

  const storage = {};
  const mockStorage = {
    getItem: (k) => (Object.prototype.hasOwnProperty.call(storage, k) ? storage[k] : null),
    setItem: (k, v) => { storage[k] = String(v); },
    removeItem: (k) => { delete storage[k]; }
  };

  const sandbox = {
    console,
    URL,
    URLSearchParams,
    AbortController,
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    localStorage: mockStorage,
    sessionStorage: mockStorage,
    fetch: fetchHandler,
    window: {
      location: { search: "", hostname: "anhlocok123sa1.github.io", origin: "https://anhlocok123sa1.github.io" },
      matchMedia: () => ({ matches: true, addEventListener: () => {} }),
      addEventListener: () => {}
    },
    document: {
      activeElement: null,
      getElementById: (id) => elements[id] || null,
      createElement: (tag) => createMockElement(tag),
      querySelector: (sel) => (sel === ".table-scroll" ? tableScroll : null),
      querySelectorAll: () => []
    }
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(appCode, sandbox, { filename: "app.js" });
  const getState = () => vm.runInContext("state", sandbox);
  const rbacRoles = vm.runInContext("RBAC_ROLES", sandbox);
  getState().currentUser = {
    id: 1,
    username: "admin",
    full_name: "Quản trị viên",
    role: "super_admin",
    permissions: rbacRoles.super_admin.permissions.slice()
  };
  return { sandbox, elements, tableScroll, getState };
}

async function runFrontendTests() {
  // Verify HTML markup has form, feedback box, accessible toast region, and banner
  const html = fs.readFileSync(INDEX_HTML_PATH, "utf8");
  assert.match(html, /<form id="formAddDevice"/);
  assert.match(html, /id="addDeviceFeedback"/);
  assert.match(html, /id="lastAddResultBanner"/);
  assert.match(html, /id="btnConfirmAddDevice"/);
  assert.match(html, /id="toastContainer"[^>]*role="region"[^>]*popover="manual"/);

  // 1. Validation error keeps modal open, shows inline error, makes ZERO fetch calls
  {
    let fetchCount = 0;
    const { sandbox, elements } = loadFrontendSandbox(async () => {
      fetchCount++;
      throw new Error("Should not call fetch");
    });
    sandbox.openAddDeviceModal();
    elements.txtAddAnydesk.value = "abc123";
    await sandbox.confirmAddDevice();
    assert.equal(fetchCount, 0);
    assert.equal(elements.modalAddDevice.classList.contains("open"), true);
    assert.equal(elements.addDeviceFeedback.hidden, false);
    assert.equal(elements.addDeviceFeedback.classList.contains("is-error"), true);
    assert.equal(elements.txtAddAnydesk.getAttribute("aria-invalid"), "true");
  }

  // 2. Auto-retry on LOCK_BUSY + transient Failed to fetch, succeeds on attempt 3, clears blocking filters, shows new project + row #1
  {
    let postAttempt = 0;
    const { sandbox, elements, tableScroll, getState } = loadFrontendSandbox(async (url, init) => {
      if (init && init.method === "POST") {
        const raw = JSON.parse(init.body || "{}");
        const body = raw.payload || raw;
        if (body.action === "register_device") {
          postAttempt++;
          if (postAttempt === 1) {
            return {
              status: 200,
              text: async () => JSON.stringify({ status: "error", code: "LOCK_BUSY", retryable: true, message: "Hệ thống đang bận" })
            };
          }
          if (postAttempt === 2) {
            throw new TypeError("Failed to fetch");
          }
          return {
            status: 200,
            text: async () => JSON.stringify({
              status: "ok",
              is_new: true,
              mac: "CHUA_MAC_1371078125",
              anydesk_id: "1371078125",
              iot_id: "11738",
              project: "Xã Mới 2026",
              software: "Radio 3.6",
              device_status: "offline",
              last_seen: ""
            })
          };
        }
      }
      // GET get_devices / get_templates
      return {
        status: 200,
        text: async () => JSON.stringify({
          status: "ok",
          devices: [{
            mac: "CHUA_MAC_1371078125",
            anydesk_id: "1371078125",
            iot_id: "11738",
            project: "Xã Mới 2026",
            software: "Radio 3.6",
            status: "offline",
            last_seen: ""
          }],
          templates: []
        })
      };
    });

    // Speed up retry delay for unit test
    const origRetry = sandbox.apiPostWithRetry;
    sandbox.apiPostWithRetry = (payload, opts) => origRetry(payload, Object.assign({}, opts, { baseDelayMs: 10 }));

    // Simulate user previously had a search query & online-only filter active
    elements.txtSearch.value = "999999999";
    elements.selFilterStatus.value = "online";
    elements.selFilterSoftware.value = "VNPT ICS";

    sandbox.openAddDeviceModal();
    elements.txtAddAnydesk.value = "137 107 8125";
    elements.txtAddIot.value = "11738";
    elements.txtAddProject.value = "Xã Mới 2026";
    elements.selAddSoftware.value = "Radio 3.6";

    await sandbox.confirmAddDevice();

    assert.equal(postAttempt, 3, "Should automatically retry LOCK_BUSY and Failed to fetch");
    assert.equal(elements.modalAddDevice.classList.contains("open"), false, "Modal closes ONLY after confirmed success");
    assert.equal(elements.txtSearch.value, "", "Should clear stale search filter so new box is immediately visible");
    assert.equal(elements.selFilterStatus.value, "ALL", "Should reset conflicting status filter");
    assert.equal(elements.selFilterSoftware.value, "ALL", "Should reset conflicting software filter");
    assert.equal(elements.selFilterProject.value, "Xã Mới 2026", "Should switch to brand-new project");
    assert.equal(tableScroll.scrollTop, 0, "Should scroll table to row #1");
    assert.equal(elements.lastAddResultBanner.hidden, false, "Should show persistent inline confirmation banner");
    assert.match(elements.lastAddResultBanner.innerHTML, /1371078125/);
    assert.equal(getState().filteredDevices.length, 1);
    assert.equal(getState().filteredDevices[0].anydesk_id, "1371078125");
  }

  // 3. Persistent failure keeps modal OPEN with all inputs intact and explicit retry button
  {
    const { sandbox, elements } = loadFrontendSandbox(async () => ({
      status: 200,
      text: async () => JSON.stringify({ status: "error", message: "Sheet Devices không tồn tại" })
    }));
    sandbox.openAddDeviceModal();
    elements.txtAddAnydesk.value = "1371078125";
    elements.txtAddIot.value = "11738";
    elements.txtAddNotes.value = "Cụm loa Thôn 3";

    await sandbox.confirmAddDevice();

    assert.equal(elements.modalAddDevice.classList.contains("open"), true, "Modal MUST remain open on failure");
    assert.equal(elements.txtAddAnydesk.value, "1371078125", "Entered AnyDesk MUST be preserved");
    assert.equal(elements.txtAddIot.value, "11738", "Entered IoT MUST be preserved");
    assert.equal(elements.txtAddNotes.value, "Cụm loa Thôn 3", "Entered Notes MUST be preserved");
    assert.equal(elements.addDeviceFeedback.hidden, false);
    assert.equal(elements.addDeviceFeedback.classList.contains("is-error"), true);
    assert.match(elements.addDeviceFeedback.textContent, /CHƯA LƯU ĐƯỢC/);
    assert.match(elements.btnConfirmAddDevice.textContent, /Thử Lưu Lại/);
  }

  // 4. Stale refreshAllData() started BEFORE confirmAddDevice() cannot overwrite newly added device
  {
    let resolveStaleGet;
    let getCalls = 0;
    const { sandbox, elements, getState } = loadFrontendSandbox(async (url, init) => {
      if (init && init.method === "POST") {
        const raw = JSON.parse(init.body || "{}");
        const body = raw.payload || raw;
        if (body.action === "register_device" || body.action === "sync_device_to_external_sheet") {
          return {
            status: 200,
            text: async () => JSON.stringify({
              status: "ok",
              is_new: true,
              mac: "CHUA_MAC_1888888888",
              anydesk_id: "1888888888",
              project: "Kho thiết bị",
              software: "Radio 3.6"
            })
          };
        }
      }
      getCalls++;
      if (getCalls <= 3) {
        // First refreshAllData() (devices + templates + qa_logs) hangs until AFTER add finishes
        return new Promise(resolve => {
          const prev = resolveStaleGet;
          resolveStaleGet = () => {
            if (prev) prev();
            resolve({
              status: 200,
              text: async () => JSON.stringify({ status: "ok", devices: [], templates: [] })
            });
          };
        });
      }
      return {
        status: 200,
        text: async () => JSON.stringify({
          status: "ok",
          devices: [{ mac: "CHUA_MAC_1888888888", anydesk_id: "1888888888", project: "Kho thiết bị", software: "Radio 3.6" }],
          templates: []
        })
      };
    });

    const stalePromise = sandbox.refreshAllData();
    sandbox.openAddDeviceModal();
    elements.txtAddAnydesk.value = "1888888888";
    await sandbox.confirmAddDevice();

    // Now stale GET resolves with empty devices []
    resolveStaleGet();
    await stalePromise;

    assert.equal(getState().devices.length, 1, "Stale refreshAllData must NOT wipe out newly added device");
    assert.equal(getState().devices[0].anydesk_id, "1888888888");
  }

  // 5. Error toast stays persistent with red styling and explicit close button
  {
    const { sandbox, elements } = loadFrontendSandbox(async () => ({ status: 200, text: async () => "{}" }));
    const toast = sandbox.showToast("Lỗi lưu thử nghiệm", true);
    assert.equal(toast.classList.contains("toast-error"), true);
    assert.equal(toast.getAttribute("role"), "alert");
    assert.equal(elements.toastContainer.children.length, 1);
    const closeBtn = toast.children[1];
    assert.equal(closeBtn.className, "toast-close");
  }

  // 6. confirmAddDevice shows explicit warning when external sheet skips due to missing_iot, and reports success when synced
  {
    const extToasts = [];
    const { sandbox, elements } = loadFrontendSandbox(async (url, init) => {
      const raw = JSON.parse((init && init.body) || "{}");
      const body = raw.payload || raw;
      if (body.action === "register_device") {
        return {
          status: 200,
          text: async () => JSON.stringify({
            status: "ok",
            is_new: true,
            mac: "CHUA_MAC_1999111222",
            anydesk_id: "1999111222",
            iot_id: "",
            project: "DuAnA",
            software: "Radio 3.6"
          })
        };
      }
      if (body.action === "sync_device_to_external_sheet") {
        return {
          status: 200,
          text: async () => JSON.stringify({
            status: "ok",
            synced_count: 0,
            removed_count: 0,
            skipped: true,
            reason: "missing_iot"
          })
        };
      }
      return { status: 200, text: async () => JSON.stringify({ status: "ok" }) };
    });
    const origShowToast = sandbox.showToast;
    sandbox.showToast = (msg, isError) => {
      extToasts.push({ msg, isError: !!isError });
      return origShowToast(msg, isError);
    };

    sandbox.openAddDeviceModal();
    elements.txtAddAnydesk.value = "1999111222";
    elements.txtAddIot.value = "";
    elements.txtAddProject.value = "DuAnA";
    await sandbox.confirmAddDevice();
    await new Promise(r => setTimeout(r, 20));

    assert.ok(extToasts.some(t => t.isError && t.msg.includes("Mã IoT")), "Must warn clearly when external sheet skips missing_iot");
    assert.ok(extToasts.some(t => !t.isError && t.msg.includes("lên hệ thống")), "Main toast on Supabase must say 'lên hệ thống'");

    const syncedToasts = [];
    const { sandbox: sb2, elements: els2 } = loadFrontendSandbox(async (url, init) => {
      const raw = JSON.parse((init && init.body) || "{}");
      const body = raw.payload || raw;
      if (body.action === "register_device") {
        return {
          status: 200,
          text: async () => JSON.stringify({
            status: "ok",
            is_new: true,
            mac: "CHUA_MAC_1999111333",
            anydesk_id: "1999111333",
            iot_id: "12345",
            project: "DuAnA",
            software: "Radio 3.6"
          })
        };
      }
      if (body.action === "sync_device_to_external_sheet") {
        return {
          status: 200,
          text: async () => JSON.stringify({
            status: "ok",
            synced_count: 1,
            removed_count: 0,
            last_row: 5,
            sheet_name: "DuAnA"
          })
        };
      }
      return { status: 200, text: async () => JSON.stringify({ status: "ok" }) };
    });
    sb2.showToast = (msg, isError) => syncedToasts.push({ msg, isError: !!isError });
    sb2.openAddDeviceModal();
    els2.txtAddAnydesk.value = "1999111333";
    els2.txtAddIot.value = "12345";
    els2.txtAddProject.value = "DuAnA";
    await sb2.confirmAddDevice();
    await new Promise(r => setTimeout(r, 20));

    assert.ok(syncedToasts.some(t => !t.isError && t.msg.includes("📋 Sheet ngoài:") && t.msg.includes("5")), "Must notify actual row synced to external sheet");
  }

  console.log("✅ Frontend (web/app.js + index.html) tests passed (6/6)");
}

await runBackendTests();
await runFrontendTests();
