import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/i, "$1")), "..");
const CODE_GS_PATH = path.join(ROOT, "backend", "Code.gs");
const APP_JS_PATH = path.join(ROOT, "web", "app.js");
const INDEX_HTML_PATH = path.join(ROOT, "web", "index.html");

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
    appendRow: (arr) => rows.push(arr.slice()),
    deleteRow: (rowIdx1Based) => rows.splice(rowIdx1Based - 1, 1),
    clearContent: () => { rows.length = 0; },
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
      setFontWeights: () => {},
      setBackground: () => {},
      setBackgrounds: () => {},
      setFontColor: () => {},
      setFontColors: () => {},
      setHorizontalAlignments: () => {},
      setVerticalAlignment: () => {},
      setFontSize: () => {},
      merge: () => {},
      breakApart: () => {},
      clearContent: () => ({ setBackground: () => {} })
    })
  };
}

function loadBackendSandbox(initialDevices = []) {
  const code = fs.readFileSync(CODE_GS_PATH, "utf8");
  const headers = [
    "mac", "anydesk_id", "project", "software", "mac_ics",
    "status", "last_seen", "app_version", "storage_mb", "task_id",
    "iot_id", "imei_sim", "notes", "qa_date"
  ];
  const devicesSheet = createMockSheet("Devices", [headers, ...initialDevices]);
  const sheets = { Devices: devicesSheet };
  const cacheStore = {};

  const ss = {
    getSheetByName: (n) => sheets[n] || null,
    insertSheet: (n) => {
      sheets[n] = createMockSheet(n, []);
      return sheets[n];
    },
    getSheets: () => Object.values(sheets),
    deleteSheet: (sh) => { delete sheets[sh.getName()]; }
  };

  const sandbox = {
    console,
    Logger: { log: () => {} },
    Utilities: {
      DigestAlgorithm: { SHA_256: "SHA_256" },
      Charset: { UTF_8: "UTF_8" },
      computeDigest: () => [0, 1, 2, 3],
      formatDate: (dateObj, tz, fmt) => {
        // Compute Asia/Ho_Chi_Minh (UTC+7) YYYY-MM-DD deterministically
        const shifted = new Date(dateObj.getTime() + 7 * 3600 * 1000);
        const y = shifted.getUTCFullYear();
        const m = String(shifted.getUTCMonth() + 1).padStart(2, "0");
        const d = String(shifted.getUTCDate()).padStart(2, "0");
        return fmt === "yyyy-MM-dd" ? `${y}-${m}-${d}` : shifted.toISOString();
      }
    },
    CacheService: {
      getScriptCache: () => ({
        get: (k) => (Object.prototype.hasOwnProperty.call(cacheStore, k) ? cacheStore[k] : null),
        getAll: () => ({}),
        put: (k, v) => { cacheStore[k] = String(v); },
        remove: (k) => { delete cacheStore[k]; }
      })
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: () => null,
        setProperty: () => {}
      })
    },
    LockService: {
      getScriptLock: () => ({
        waitLock: () => {},
        tryLock: () => true,
        releaseLock: () => {}
      })
    },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ss,
      flush: () => {}
    }
  };

  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: "Code.gs" });
  sandbox.isAdminAuthenticated = () => true;
  sandbox.getVietnamDateString = () => "2026-11-27";
  return { sandbox, devicesSheet };
}

async function runBackendQaTests() {
  // 1. register_device auto-stamps qa_date according to exact rules
  {
    const { sandbox } = loadBackendSandbox();

    // Case A: Project + IoT -> stamped
    const r1 = sandbox.handleRegisterDevice({
      anydesk_id: "111111111",
      iot_id: "10001",
      project: "Dự án A",
      software: "Radio 3.6"
    });
    assert.equal(r1.status, "ok");
    assert.equal(r1.qa_date, "2026-11-27");

    // Case B: Project WITHOUT IoT -> NOT stamped yet
    const r2 = sandbox.handleRegisterDevice({
      anydesk_id: "222222222",
      iot_id: "",
      project: "Dự án A",
      software: "Radio 3.6"
    });
    assert.equal(r2.status, "ok");
    assert.equal(r2.qa_date, "");

    // Case C: Kho thiết bị WITH IoT -> NOT stamped
    const r3 = sandbox.handleRegisterDevice({
      anydesk_id: "333333333",
      iot_id: "10003",
      project: "Kho thiết bị",
      software: "Radio 3.6"
    });
    assert.equal(r3.status, "ok");
    assert.equal(r3.qa_date, "");

    // Case D: Dự án lỗi WITHOUT IoT -> STILL stamped
    const r4 = sandbox.handleRegisterDevice({
      anydesk_id: "444444444",
      iot_id: "",
      project: "Dự án lỗi",
      software: "Radio 3.6"
    });
    assert.equal(r4.status, "ok");
    assert.equal(r4.qa_date, "2026-11-27");
  }

  // 2. assign_project stamps when moving Kho -> Dự án (with IoT), preserves original qa_date when moving to Dự án lỗi
  {
    const { sandbox, devicesSheet } = loadBackendSandbox([
      ["MAC_KHO_IOT", "555555551", "Kho thiết bị", "Radio 3.6", "", "offline", "", "", "", "", "20001", "", "", ""],
      ["MAC_KHO_NOIOT", "555555552", "Kho thiết bị", "Radio 3.6", "", "offline", "", "", "", "", "", "", "", ""],
      ["MAC_ALREADY_QA", "555555553", "Dự án A", "Radio 3.6", "", "offline", "", "", "", "", "20003", "", "", "2026-11-10"]
    ]);

    const resProj = sandbox.handleAssignProject({
      project: "Dự án B",
      target_macs: ["MAC_KHO_IOT", "MAC_KHO_NOIOT"]
    });
    assert.equal(resProj.status, "ok");
    assert.equal(resProj.qa_stamped_count, 1, "Only box with IoT should get qa_date when assigned to normal project");
    assert.equal(devicesSheet.rows[1][13], "2026-11-27");
    assert.equal(devicesSheet.rows[2][13], "");

    // Move MAC_ALREADY_QA to Dự án lỗi -> preserves 2026-11-10
    // Move MAC_KHO_NOIOT to Dự án lỗi -> stamps 2026-11-27
    const resErr = sandbox.handleAssignProject({
      project: "Dự án lỗi",
      target_macs: ["MAC_ALREADY_QA", "MAC_KHO_NOIOT"]
    });
    assert.equal(resErr.status, "ok");
    assert.equal(devicesSheet.rows[3][13], "2026-11-10", "Existing qa_date must be preserved when moved to error project");
    assert.equal(devicesSheet.rows[2][13], "2026-11-27", "Box moved to error project without qa_date should get stamped");
  }

  // 3. update_iot_id auto-stamps qa_date when adding IoT to box already in a project
  {
    const { sandbox, devicesSheet } = loadBackendSandbox([
      ["CHUA_MAC_666666666", "666666666", "Dự án A", "Radio 3.6", "", "offline", "", "", "", "", "", "", "", ""]
    ]);
    const res = sandbox.handleUpdateIotId({
      mac: "CHUA_MAC_666666666",
      anydesk_id: "666666666",
      iot_id: "30001"
    });
    assert.equal(res.status, "ok");
    assert.equal(res.qa_date, "2026-11-27");
    assert.equal(devicesSheet.rows[1][13], "2026-11-27");
  }

  // 4. set_qa_date backfills only missing eligible rows in a project + get_devices normalizes Date cells in VN timezone
  {
    const { sandbox, devicesSheet } = loadBackendSandbox([
      ["MAC_OLD_1", "777777771", "Dự án C", "Radio 3.6", "", "offline", "", "", "", "", "40001", "", "", ""],
      ["MAC_OLD_NOIOT", "777777772", "Dự án C", "Radio 3.6", "", "offline", "", "", "", "", "", "", "", ""],
      ["MAC_HAS_DATE", "777777773", "Dự án C", "Radio 3.6", "", "offline", "", "", "", "", "40003", "", "", new Date("2026-11-01T17:00:00.000Z")] // 2026-11-02 00:00 VN
    ]);

    const res = sandbox.handleSetQaDate({
      project: "Dự án C",
      qa_date: "2026-11-27",
      only_missing: true
    });
    assert.equal(res.status, "ok");
    assert.equal(res.updated_count, 1);
    assert.equal(devicesSheet.rows[1][13], "2026-11-27");
    assert.equal(devicesSheet.rows[2][13], "");

    const devRes = sandbox.handleGetDevices({});
    assert.equal(devRes.status, "ok");
    const hasDateDev = devRes.devices.find(d => d.mac === "MAC_HAS_DATE");
    assert.equal(hasDateDev.qa_date, "2026-11-02", "Date cell should normalize to Vietnam date YYYY-MM-DD");
  }

  // 5. handleSyncDashboard / updateDashboardSheet builds complete DASHBOARD tab with KPIs, QA month breakdown, monthly history, all projects & software
  {
    const nowIso = new Date().toISOString();
    const { sandbox } = loadBackendSandbox([
      ["AA11BB22CC01", "111111101", "Dự án A", "Radio 3.6", "", "online", nowIso, "", "", "", "1001", "", "", "2026-11-05"],
      ["AA11BB22CC02", "111111102", "Dự án A", "Radio 3.6", "", "offline", "", "", "", "", "1002", "", "", "2026-11-20"],
      ["CHUA_MAC_111111103", "111111103", "Dự án B", "VNPT ICS", "", "offline", "", "", "", "", "2001", "", "", "2026-11-27"],
      ["AA11BB22CC04", "111111104", "Dự án lỗi", "Radio 3.6", "", "offline", "", "", "", "", "", "", "Lỗi nguồn", "2026-11-22"],
      ["AA11BB22CC05", "111111105", "Dự án A", "Radio 2.0", "", "offline", "", "", "", "", "1005", "", "", "2026-10-15"],
      ["AA11BB22CC06", "111111106", "Dự án Cũ", "Radio 3.6", "", "offline", "", "", "", "", "3001", "", "", ""],
      ["AA11BB22CC07", "111111107", "Kho thiết bị", "Radio 3.6", "", "offline", "", "", "", "", "", "", "", ""]
    ]);

    const res = sandbox.handleSyncDashboard({});
    assert.equal(res.status, "ok");
    assert.equal(res.sheet_name, "DASHBOARD");
    assert.equal(res.summary.total_devices, 7);
    assert.equal(res.summary.online, 1);
    assert.equal(res.summary.qa_month_total, 4, "Nov QA should count 2 (Dự án A) + 1 (Dự án B) + 1 (Dự án lỗi) = 4");
    assert.equal(res.summary.qa_month_pass, 3);
    assert.equal(res.summary.qa_month_error, 1);
    assert.equal(res.summary.missing_qa_date, 1, "Dự án Cũ has 1 eligible box missing qa_date");
    assert.equal(res.summary.months_count, 2, "Should have 2 months in history (11/2026 and 10/2026)");

    const dashSheet = sandbox.SpreadsheetApp.getActiveSpreadsheet().getSheetByName("DASHBOARD");
    assert.ok(dashSheet, "DASHBOARD sheet must be created");
    const flatText = dashSheet.rows.map(r => r.join(" | ")).join("\n");
    assert.match(flatText, /DASHBOARD TỔNG QUAN/);
    assert.match(flatText, /TỔNG CỘNG LƯỢT QA THÁNG 11\/2026/);
    assert.match(flatText, /11\/2026/);
    assert.match(flatText, /10\/2026/);
    assert.match(flatText, /Dự án lỗi/);
    assert.match(flatText, /PHÂN BỔ THIẾT BỊ THEO PHẦN MỀM/);

    // Verify syncProjectSheets protects DASHBOARD and does NOT delete or ingest it
    sandbox.syncProjectSheets();
    assert.ok(sandbox.SpreadsheetApp.getActiveSpreadsheet().getSheetByName("DASHBOARD"), "DASHBOARD must stay protected during syncProjectSheets");
  }

  console.log("✅ Backend Monthly QA & Dashboard tests passed (5/5)");
}

function createMockElement(tag, id = "") {
  const classes = new Set();
  return {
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
    classList: {
      add: (...cs) => cs.forEach(c => classes.add(c)),
      remove: (...cs) => cs.forEach(c => classes.delete(c)),
      contains: (c) => classes.has(c)
    },
    setAttribute: () => {},
    getAttribute: () => null,
    removeAttribute: () => {},
    addEventListener: () => {},
    appendChild: (c) => { return c; },
    remove: () => {},
    contains: () => false,
    matches: () => false
  };
}

function loadFrontendSandbox(fetchHandler) {
  const appCode = fs.readFileSync(APP_JS_PATH, "utf8");
  const elements = {};
  const ids = [
    "kpiTotal", "kpiOnline", "kpiSlow", "kpiOffline", "kpiProjects",
    "kpiQaMonthLabel", "kpiQaMonthTotal", "kpiQaMonthSub",
    "modalQaStats", "inpQaStatsMonth", "qaStatTotal", "qaStatPass", "qaStatError",
    "qaStatsProjectBody", "qaMissingDateSummary", "qaMissingDateList", "qaMissingDateDetails",
    "selFilterProject", "selFilterSoftware", "selFilterStatus", "txtSearch",
    "dlExistingProjects", "projectPillsBar", "deviceTableBody", "lblSelectedCount",
    "deploySelectedBadge", "lblLastSync", "toastContainer", "toastLiveRegion"
  ];
  for (const id of ids) {
    elements[id] = createMockElement(id.startsWith("sel") ? "select" : "div", id);
  }
  elements.selFilterProject.value = "ALL";
  elements.selFilterSoftware.value = "ALL";
  elements.selFilterStatus.value = "ALL";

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
    fetch: fetchHandler || (async () => ({ status: 200, text: async () => JSON.stringify({ status: "ok", devices: [], templates: [] }) })),
    window: {
      location: { search: "", hostname: "anhlocok123sa1.github.io", origin: "https://anhlocok123sa1.github.io" },
      matchMedia: () => ({ matches: true, addEventListener: () => {} }),
      addEventListener: () => {}
    },
    document: {
      activeElement: null,
      getElementById: (id) => elements[id] || null,
      createElement: (tag) => createMockElement(tag),
      querySelector: () => null,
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
  return { sandbox, elements, getState };
}

async function runFrontendQaTests() {
  const html = fs.readFileSync(INDEX_HTML_PATH, "utf8");
  assert.match(html, /id="kpiQaMonthTotal"/);
  assert.match(html, /id="modalQaStats"/);
  assert.match(html, /id="inpQaStatsMonth"/);
  assert.match(html, /id="qaStatsProjectBody"/);

  // 1. computeMonthlyQaStats sums normal projects (with IoT) + error projects (with/without IoT) and separates missing qa_date
  {
    const { sandbox, elements, getState } = loadFrontendSandbox();
    const sampleDevices = [
      { mac: "M1", anydesk_id: "100000001", project: "Dự án A", iot_id: "101", qa_date: "2026-11-05" },
      { mac: "M2", anydesk_id: "100000002", project: "Dự án A", iot_id: "102", qa_date: "2026-11-20" },
      { mac: "M3", anydesk_id: "100000003", project: "Dự án A", iot_id: "", qa_date: "2026-11-20" }, // No IoT -> excluded
      { mac: "M4", anydesk_id: "100000004", project: "Dự án B", iot_id: "201", qa_date: "2026-11-12" },
      { mac: "M5", anydesk_id: "100000005", project: "Dự án lỗi", iot_id: "301", qa_date: "2026-11-15" }, // Error with IoT -> counted
      { mac: "M6", anydesk_id: "100000006", project: "Box lỗi", iot_id: "", qa_date: "2026-11-18" }, // Error without IoT -> counted
      { mac: "M7", anydesk_id: "100000007", project: "Kho thiết bị", iot_id: "401", qa_date: "2026-11-19" }, // Kho -> excluded
      { mac: "M8", anydesk_id: "100000008", project: "Dự án A", iot_id: "108", qa_date: "2026-10-28" }, // Previous month -> excluded from Nov
      { mac: "M9", anydesk_id: "100000009", project: "Dự án Cũ", iot_id: "501", qa_date: "" } // Missing qa_date -> backfill list
    ];

    const novStats = sandbox.computeMonthlyQaStats(sampleDevices, "2026-11");
    assert.equal(novStats.totalCount, 5);
    assert.equal(novStats.passCount, 3);
    assert.equal(novStats.errorCount, 2);
    assert.equal(novStats.projects.length, 4);
    assert.equal(novStats.missingDateTotal, 1);
    assert.equal(novStats.missingDateProjects[0].project, "Dự án Cũ");

    const octStats = sandbox.computeMonthlyQaStats(sampleDevices, "2026-10");
    assert.equal(octStats.totalCount, 1);
    assert.equal(octStats.passCount, 1);
    assert.equal(octStats.errorCount, 0);

    // Render modal & verify UI values + month shifting
    getState().devices = sampleDevices;
    elements.inpQaStatsMonth.value = "2026-11";
    sandbox.openQaStatsModal();
    assert.equal(elements.modalQaStats.classList.contains("open"), true);
    assert.equal(elements.qaStatTotal.textContent, 5);
    assert.equal(elements.qaStatPass.textContent, 3);
    assert.equal(elements.qaStatError.textContent, 2);
    assert.match(elements.qaStatsProjectBody.innerHTML, /Dự án A/);
    assert.match(elements.qaStatsProjectBody.innerHTML, /Dự án lỗi/);
    assert.match(elements.qaMissingDateSummary.textContent, /1 box/);

    sandbox.shiftQaStatsMonth(-1);
    assert.equal(elements.inpQaStatsMonth.value, "2026-10");
    assert.equal(elements.qaStatTotal.textContent, 1);
  }

  // 2. backfillProjectQaDate calls set_qa_date and updates local stats immediately
  {
    let capturedPayload = null;
    const { sandbox, elements, getState } = loadFrontendSandbox(async (url, init) => {
      if (init && init.method === "POST") {
        const raw = JSON.parse(init.body);
        const body = raw.payload || raw;
        if (body.action === "set_qa_date") {
          capturedPayload = body;
          return {
            status: 200,
            text: async () => JSON.stringify({ status: "ok", updated_count: 1, qa_date: capturedPayload.qa_date })
          };
        }
      }
      return {
        status: 200,
        text: async () => JSON.stringify({
          status: "ok",
          devices: [{ mac: "M9", anydesk_id: "100000009", project: "Dự án Cũ", iot_id: "501", qa_date: "2026-11-27" }],
          templates: []
        })
      };
    });

    getState().devices = [{ mac: "M9", anydesk_id: "100000009", project: "Dự án Cũ", iot_id: "501", qa_date: "" }];
    elements.inpQaStatsMonth.value = "2026-11";
    await sandbox.backfillProjectQaDate("Dự án Cũ");

    assert.equal(capturedPayload.action, "set_qa_date");
    assert.equal(capturedPayload.project, "Dự án Cũ");
    assert.equal(capturedPayload.only_missing, true);
    assert.equal(elements.qaStatTotal.textContent, 1);
    assert.equal(elements.qaMissingDateDetails.hidden, true);
  }

  console.log("✅ Frontend Monthly QA tests passed (2/2)");
}

await runBackendQaTests();
await runFrontendQaTests();
