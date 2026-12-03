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

function loadBackendSandbox(initialDevices = [], initialQaLogs = null) {
  const code = fs.readFileSync(CODE_GS_PATH, "utf8");
  const devHeaders = [
    "mac", "anydesk_id", "project", "software", "mac_ics",
    "status", "last_seen", "app_version", "storage_mb", "task_id",
    "iot_id", "imei_sim", "notes", "qa_date"
  ];
  const devicesSheet = createMockSheet("Devices", [devHeaders, ...initialDevices]);
  const sheets = { Devices: devicesSheet };
  if (initialQaLogs) {
    const qaHeaders = [
      "log_id", "qa_date", "qa_month", "timestamp",
      "anydesk_id", "mac", "iot_id", "project",
      "result", "qa_round", "source", "notes"
    ];
    sheets.QA_Logs = createMockSheet("QA_Logs", [qaHeaders, ...initialQaLogs]);
  }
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

  let mockToday = "2026-11-28";

  const propsStore = {};
  const sandbox = {
    console,
    Logger: { log: () => {} },
    Utilities: {
      DigestAlgorithm: { SHA_256: "SHA_256" },
      Charset: { UTF_8: "UTF_8" },
      computeDigest: () => [0, 1, 2, 3],
      formatDate: (dateObj, tz, fmt) => {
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
        getProperty: (k) => (Object.prototype.hasOwnProperty.call(propsStore, k) ? propsStore[k] : null),
        setProperty: (k, v) => { propsStore[k] = String(v); }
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
  sandbox.getVietnamDateString = () => mockToday;
  const setMockToday = (d) => { mockToday = d; };
  return { sandbox, ss, setMockToday };
}

async function runBackendPayrollTests() {
  // 1. Full real-world faulty-box loop:
  //    Add to Dự án A (Lần 1 PASS) -> Move to Dự án lỗi (flips Lần 1 to ERROR, still 1 turn!)
  //    -> Repair & Add Box Lẻ back to Dự án A (Lần 2 PASS -> 2 turns!)
  //    -> Faulty again! Move to Dự án lỗi (flips Lần 2 to ERROR, still 2 turns!)
  //    -> Repair & Add Box Lẻ to Dự án B (Lần 3 PASS -> 3 turns!)
  {
    const { sandbox, setMockToday } = loadBackendSandbox();
    setMockToday("2026-11-20");

    // Step 1: Add box to Dự án A with IoT
    const r1 = sandbox.handleRegisterDevice({
      anydesk_id: "1371078125",
      iot_id: "11738",
      project: "Dự án A",
      software: "Radio 3.6"
    });
    assert.equal(r1.status, "ok");
    assert.equal(r1.qa_event.action, "created");
    assert.equal(r1.qa_event.qa_round, 1);
    assert.equal(r1.qa_event.result, "PASS");

    let logs = sandbox.handleGetQaLogs({ month: "2026-11" }).logs;
    assert.equal(logs.length, 1);

    // Step 2: Found faulty during QA -> move to Dự án lỗi (same month -> flips Lần 1 to ERROR, NOT 2 turns!)
    sandbox.handleAssignProject({
      project: "Dự án lỗi",
      target_macs: [r1.mac]
    });
    logs = sandbox.handleGetQaLogs({ month: "2026-11" }).logs;
    assert.equal(logs.length, 1, "Moving freshly added box to error project in same month must NOT double-count");
    assert.equal(logs[0].result, "ERROR");
    assert.equal(logs[0].qa_round, 1);

    // Step 3: Assembly fixes it -> QA clicks Thêm Box Lẻ again to Dự án A -> Lần 2 PASS!
    setMockToday("2026-11-25");
    const r2 = sandbox.handleRegisterDevice({
      anydesk_id: "1371078125",
      iot_id: "11738",
      project: "Dự án A",
      software: "Radio 3.6"
    });
    assert.equal(r2.status, "ok");
    assert.equal(r2.qa_event.action, "created");
    assert.equal(r2.qa_event.qa_round, 2);
    assert.equal(r2.qa_event.result, "PASS");

    logs = sandbox.handleGetQaLogs({ month: "2026-11" }).logs;
    assert.equal(logs.length, 2, "Box repaired & re-QA'd must count as 2 turns (1 ERROR + 1 PASS)");

    // Step 4: Faulty AGAIN -> move to Dự án lỗi (flips Lần 2 to ERROR, still 2 turns!)
    sandbox.handleAssignProject({
      project: "Dự án lỗi",
      target_macs: [r2.mac]
    });
    logs = sandbox.handleGetQaLogs({ month: "2026-11" }).logs;
    assert.equal(logs.length, 2);
    assert.equal(logs[0].result, "ERROR");
    assert.equal(logs[1].result, "ERROR");

    // Step 5: Fixed again -> Add Box Lẻ to Dự án B -> Lần 3 PASS (3 turns total!)
    setMockToday("2026-11-28");
    const r3 = sandbox.handleRegisterDevice({
      anydesk_id: "1371078125",
      iot_id: "11738",
      project: "Dự án B",
      software: "Radio 3.6"
    });
    assert.equal(r3.qa_event.action, "created");
    assert.equal(r3.qa_event.qa_round, 3);
    assert.equal(r3.qa_event.result, "PASS");

    logs = sandbox.handleGetQaLogs({ month: "2026-11" }).logs;
    assert.equal(logs.length, 3, "3 total QA turns (2 ERROR + 1 PASS)");

    // Step 6: Re-saving same PASS box to update notes or renaming normal project A->C must NOT create turn 4
    const rEdit = sandbox.handleRegisterDevice({
      anydesk_id: "1371078125",
      iot_id: "11738",
      project: "Dự án B",
      notes: "Cụm loa số 5"
    });
    assert.equal(rEdit.qa_event.action, "updated_existing_pass");
    logs = sandbox.handleGetQaLogs({ month: "2026-11" }).logs;
    assert.equal(logs.length, 3, "Editing notes on PASS box must NOT add duplicate turn");

    // Verify DASHBOARD sheet reflects exact payroll turns (3 turns, 1 PASS, 2 ERROR, 2 retests, 1 unique box)
    const dashRes = sandbox.handleSyncDashboard({});
    assert.equal(dashRes.status, "ok");
    assert.equal(dashRes.summary.qa_month_total, 3);
    assert.equal(dashRes.summary.qa_month_pass, 1);
    assert.equal(dashRes.summary.qa_month_error, 2);
    assert.equal(dashRes.summary.qa_month_retest, 2);
    assert.equal(dashRes.summary.qa_month_unique_boxes, 1);
  }

  // 2. Cross-month warranty return: Oct PASS stays untouched in Oct, Nov ERROR adds +1 turn in Nov, Dec PASS adds +1 turn in Dec
  {
    const { sandbox, setMockToday } = loadBackendSandbox();
    setMockToday("2026-10-15");
    const rOct = sandbox.handleRegisterDevice({
      anydesk_id: "199999999",
      iot_id: "99001",
      project: "Dự án A"
    });
    assert.equal(rOct.qa_event.qa_month, "2026-10");

    setMockToday("2026-11-10");
    sandbox.handleAssignProject({
      project: "Dự án lỗi",
      target_macs: [rOct.mac]
    });

    const octLogs = sandbox.handleGetQaLogs({ month: "2026-10" }).logs;
    const novLogs = sandbox.handleGetQaLogs({ month: "2026-11" }).logs;
    assert.equal(octLogs.length, 1, "Closed Oct payroll log must stay intact");
    assert.equal(octLogs[0].result, "PASS");
    assert.equal(novLogs.length, 1, "Warranty return in Nov creates a new ERROR turn in Nov");
    assert.equal(novLogs[0].result, "ERROR");
    assert.equal(novLogs[0].qa_round, 2);

    // Delete mistake log works cleanly
    const delRes = sandbox.handleDeleteQaLog({ log_id: novLogs[0].log_id });
    assert.equal(delRes.status, "ok");
    assert.equal(sandbox.handleGetQaLogs({ month: "2026-11" }).logs.length, 0);
  }

  console.log("✅ Backend QA_Logs Payroll state-machine tests passed (2/2)");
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
      toggle: (c, force) => (force ? classes.add(c) : classes.delete(c)),
      contains: (c) => classes.has(c)
    },
    setAttribute: () => {},
    getAttribute: () => null,
    removeAttribute: () => {},
    addEventListener: () => {},
    appendChild: (c) => c,
    remove: () => {},
    contains: () => false,
    matches: () => false
  };
}

async function runFrontendPayrollTests() {
  const html = fs.readFileSync(INDEX_HTML_PATH, "utf8");
  assert.match(html, /id="qaStatRetest"/);
  assert.match(html, /id="qaLogsTableBody"/);
  assert.match(html, /id="btnQaSubtabLogs"/);

  const appCode = fs.readFileSync(APP_JS_PATH, "utf8");
  const elements = {};
  const ids = [
    "kpiQaMonthLabel", "kpiQaMonthTotal", "kpiQaMonthSub",
    "modalQaStats", "inpQaStatsMonth", "qaStatTotal", "qaStatPass", "qaStatError",
    "qaStatRetest", "qaStatUniqueSub", "lblQaLogsCount",
    "qaPanelSummary", "qaPanelLogs", "btnQaSubtabSummary", "btnQaSubtabLogs",
    "qaStatsProjectBody", "qaLogsTableBody",
    "qaMissingDateSummary", "qaMissingDateList", "qaMissingDateDetails",
    "lblLastSync", "kpiTotal", "kpiOnline", "kpiSlow", "kpiOffline", "kpiProjects",
    "selFilterProject", "selFilterSoftware", "selFilterStatus", "txtSearch",
    "dlExistingProjects", "projectPillsBar", "deviceTableBody", "lblSelectedCount",
    "deploySelectedBadge", "selDeployTemplate", "lblTemplateDesc", "txtDeployStepsPreview",
    "templateListContainer", "toastContainer", "toastLiveRegion"
  ];
  for (const id of ids) elements[id] = createMockElement("div", id);

  let deletedLogId = null;
  const sandbox = {
    console,
    URL,
    URLSearchParams,
    AbortController,
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    confirm: () => true,
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    fetch: async (url, init) => {
      if (init && init.method === "POST") {
        const raw = JSON.parse(init.body);
        const body = raw.payload || raw;
        if (body.action === "delete_qa_log") {
          deletedLogId = body.log_id;
          return { status: 200, text: async () => JSON.stringify({ status: "ok", deleted_log_id: body.log_id }) };
        }
      }
      return { status: 200, text: async () => JSON.stringify({ status: "ok", devices: [], templates: [], logs: [] }) };
    },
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

  const state = vm.runInContext("state", sandbox);
  const rbacRoles = vm.runInContext("RBAC_ROLES", sandbox);
  state.currentUser = {
    id: 1,
    username: "admin",
    full_name: "Quản trị viên",
    role: "super_admin",
    permissions: rbacRoles.super_admin.permissions.slice()
  };
  state.qaLogsLoaded = true;
  state.qaLogs = [
    { log_id: "L1", qa_date: "2026-11-20", qa_month: "2026-11", anydesk_id: "1371078125", iot_id: "11738", project: "Dự án lỗi", result: "ERROR", qa_round: 1 },
    { log_id: "L2", qa_date: "2026-11-25", qa_month: "2026-11", anydesk_id: "1371078125", iot_id: "11738", project: "Dự án A", result: "PASS", qa_round: 2 },
    { log_id: "L3", qa_date: "2026-11-26", qa_month: "2026-11", anydesk_id: "1999999999", iot_id: "11739", project: "Dự án A", result: "PASS", qa_round: 1 }
  ];

  elements.inpQaStatsMonth.value = "2026-11";
  sandbox.openQaStatsModal();
  assert.equal(elements.qaStatTotal.textContent, 3, "Total payroll turns = 3");
  assert.equal(elements.qaStatPass.textContent, 2);
  assert.equal(elements.qaStatError.textContent, 1);
  assert.equal(elements.qaStatRetest.textContent, 1, "1 retest turn (Lần 2)");
  assert.equal(elements.qaStatUniqueSub.textContent, "2 Box duy nhất");
  assert.equal(elements.lblQaLogsCount.textContent, 3);
  assert.match(elements.qaLogsTableBody.innerHTML, /Lần 2/);

  sandbox.switchQaModalTab("logs");
  assert.equal(elements.qaPanelSummary.hidden, true);
  assert.equal(elements.qaPanelLogs.hidden, false);

  await sandbox.deleteQaLogEntry("L1");
  assert.equal(deletedLogId, "L1");
  assert.equal(elements.qaStatTotal.textContent, 2);

  console.log("✅ Frontend QA_Logs Payroll UI tests passed (1/1)");
}

await runBackendPayrollTests();
await runFrontendPayrollTests();
