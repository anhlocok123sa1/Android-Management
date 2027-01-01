import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { readWebAppSource, runWebAppInContext } from "./helpers/load_web_app.mjs";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/i, "$1")), "..");
const SQL_PATH = path.join(ROOT, "backend", "supabase_schema.sql");
const GAS_PATH = path.join(ROOT, "backend", "Code.gs");
const HTML_PATH = path.join(ROOT, "web", "index.html");

function testSqlNotesInvariants() {
  const sql = fs.readFileSync(SQL_PATH, "utf8");

  assert.match(sql, /v_notes\s+TEXT\s*:=\s*'';/, "DECLARE must define v_notes");
  assert.match(sql, /v_clear_notes\s+BOOLEAN\s*:=\s*FALSE;/, "DECLARE must define v_clear_notes");
  assert.match(sql, /v_has_notes\s+BOOLEAN\s*:=\s*FALSE;/, "DECLARE must define v_has_notes");
  assert.match(sql, /v_final_notes\s+TEXT\s*:=\s*'';/, "DECLARE must define v_final_notes");

  // assign_project block
  const assignBlockMatch = sql.match(/IF v_action = 'assign_project' THEN[\s\S]*?RETURN jsonb_build_object\([\s\S]*?'software', v_soft[\s\S]*?\);/);
  assert.ok(assignBlockMatch, "Must locate assign_project block");
  const assignBlock = assignBlockMatch[0];
  assert.match(assignBlock, /payload->>'notes'/);
  assert.match(assignBlock, /payload->>'clear_notes'/);
  assert.match(assignBlock, /notes = v_final_notes,/);
  assert.match(assignBlock, /sgl_record_qa_event\([\s\S]*?v_final_notes,\s*v_actor_user\)/);
  assert.match(assignBlock, /sgl_write_audit\([\s\S]*?'notes',\s*v_notes,\s*'clear_notes',\s*v_clear_notes/);

  // update_iot_id block
  const iotBlockMatch = sql.match(/IF v_action = 'update_iot_id' THEN[\s\S]*?IF v_action = 'assign_project' THEN/);
  assert.ok(iotBlockMatch, "Must locate update_iot_id block");
  const iotBlock = iotBlockMatch[0];
  assert.match(iotBlock, /v_has_notes\s*:=\s*\(payload \? 'notes'\);/);
  assert.match(iotBlock, /notes = v_final_notes/);
  assert.match(iotBlock, /'notes',\s*v_final_notes/);

  console.log("✅ SQL notes invariants (assign_project + update_iot_id) passed");
}

function testGasNotesRuntime() {
  const gasCode = fs.readFileSync(GAS_PATH, "utf8");
  const headers = ["mac", "anydesk_id", "project", "software", "iot_id", "notes", "qa_date"];
  let sheetRows = [
    ["AABBCCDDEEFF", "123456789", "Kho thiết bị", "Radio 3.6", "11250", "Ghi chú cũ", "2026-12-01"],
  ];
  const recordedQaEvents = [];

  const mockSheet = {
    getLastRow: () => sheetRows.length + 1,
    getRange(row, col, numRows = 1, numCols = 1) {
      return {
        getValues: () => sheetRows.slice(row - 2, row - 2 + numRows).map((r) => r.slice(col - 1, col - 1 + numCols)),
        getValue: () => sheetRows[row - 2][col - 1],
        setValue: (val) => {
          sheetRows[row - 2][col - 1] = val;
        },
      };
    },
  };

  const sandbox = {
    console,
    Date,
    JSON,
    Math,
    String,
    Number,
    Boolean,
    Array,
    Object,
    RegExp,
    DEVICES_REQUIRED_HEADERS: headers,
    Logger: { log() {} },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    SpreadsheetApp: { flush() {} },
    getSheet: () => mockSheet,
    ensureHeaders() {},
    getSheetHeaders: () => headers,
    bootstrapQaLogsFromDevicesIfEmpty() {},
    resolveGasActorForScope: () => ({ role: "super_admin", allowed_projects: [] }),
    isGasProjectAllowed: () => true,
    errorResponse: (msg) => ({ status: "error", message: msg }),
    getVietnamDateString: () => "2026-12-24",
    normalizeAnydeskId: (v) => String(v || "").replace(/\D/g, ""),
    normalizeQaDateValue: (v) => String(v || ""),
    shouldAutoStampQaDate: () => false,
    sanitizeSheetCell: (v) => String(v ?? ""),
    syncProjectSheets() {},
    recordQaEventIfNeeded: (ev) => {
      recordedQaEvents.push(ev);
      return { action: "skipped" };
    },
  };

  vm.createContext(sandbox);
  vm.runInContext(gasCode, sandbox);
  sandbox.getSheet = () => mockSheet;
  sandbox.ensureHeaders = () => {};
  sandbox.getSheetHeaders = () => headers;
  sandbox.bootstrapQaLogsFromDevicesIfEmpty = () => {};
  sandbox.resolveGasActorForScope = () => ({ role: "super_admin", allowed_projects: [] });
  sandbox.isGasProjectAllowed = () => true;
  sandbox.syncProjectSheets = () => {};
  sandbox.recordQaEventIfNeeded = (ev) => {
    recordedQaEvents.push(ev);
    return { action: "skipped" };
  };

  // 1. Preserve existing note when notes omitted and clear_notes false
  const resKeep = sandbox.handleAssignProject({
    project: "Xã Test",
    target_macs: ["AABBCCDDEEFF"],
  });
  assert.equal(resKeep.status, "ok");
  assert.equal(sheetRows[0][5], "Ghi chú cũ");
  assert.equal(recordedQaEvents[recordedQaEvents.length - 1].notes, "Ghi chú cũ");

  // 2. Save new fault note when moving to Box lỗi
  const resSave = sandbox.handleAssignProject({
    project: "Box lỗi",
    notes: "Hỏng cổng LAN, mất tiếng",
    target_macs: ["AABBCCDDEEFF"],
  });
  assert.equal(resSave.status, "ok");
  assert.equal(resSave.notes, "Hỏng cổng LAN, mất tiếng");
  assert.equal(sheetRows[0][2], "Box lỗi");
  assert.equal(sheetRows[0][5], "Hỏng cổng LAN, mất tiếng");
  assert.equal(recordedQaEvents[recordedQaEvents.length - 1].notes, "Hỏng cổng LAN, mất tiếng");

  // 3. Clear note when clear_notes = true
  const resClear = sandbox.handleAssignProject({
    project: "Kho thiết bị",
    clear_notes: true,
    target_macs: ["AABBCCDDEEFF"],
  });
  assert.equal(resClear.status, "ok");
  assert.equal(resClear.clear_notes, true);
  assert.equal(sheetRows[0][5], "");
  assert.equal(recordedQaEvents[recordedQaEvents.length - 1].notes, "");

  console.log("✅ GAS handleAssignProject notes runtime tests passed");
}

async function testFrontendNotesAndScanLookup() {
  const html = fs.readFileSync(HTML_PATH, "utf8");
  const appCode = readWebAppSource(ROOT);

  for (const id of [
    "txtModalAssignNotes",
    "chkModalAssignClearNotes",
    "lblModalAssignNoteHint",
    "txtEditDeviceNotes",
    "scanLookupBanner",
    "btnClearSearch",
  ]) {
    assert.ok(html.includes(`id="${id}"`), `web/index.html must include #${id}`);
  }

  for (const removedId of [
    "btnScanBarcodeSearch",
    "modalBarcodeScanner",
    "videoBarcodeScanner",
    "txtBarcodeManualFallback",
  ]) {
    assert.ok(!html.includes(`id="${removedId}"`), `web/index.html must NOT include removed camera scanner #${removedId}`);
  }

  const assignModalStart = html.indexOf('id="modalAssignProject"');
  const assignModalEnd = html.indexOf('id="modalAddDevice"');
  assert.ok(assignModalStart !== -1 && assignModalEnd > assignModalStart, "Must locate #modalAssignProject block");
  const assignModalHtml = html.slice(assignModalStart, assignModalEnd);
  for (const iotTag of ["IoT Unactive", "IoT Error", "IoT Alarm", "IoT Warning", "IoT Offline", "Lỗi mạch IoT"]) {
    assert.ok(assignModalHtml.includes(iotTag), `#modalAssignProject must include IoT quick tag "${iotTag}"`);
  }

  const elements = {};
  const makeEl = (id) => {
    if (!elements[id]) {
      const classes = new Set();
      elements[id] = {
        id,
        value: id.startsWith("selFilter") ? "ALL" : "",
        textContent: "",
        innerHTML: "",
        hidden: false,
        disabled: false,
        checked: false,
        open: false,
        className: "",
        href: "",
        style: {},
        classList: {
          add: (...cs) => cs.forEach((c) => classes.add(c)),
          remove: (...cs) => cs.forEach((c) => classes.delete(c)),
          toggle: (c, force) => (force === undefined ? (classes.has(c) ? classes.delete(c) : classes.add(c)) : force ? classes.add(c) : classes.delete(c)),
          contains: (c) => classes.has(c),
        },
        addEventListener() {},
        removeEventListener() {},
        querySelector: () => null,
        querySelectorAll: () => [],
        setAttribute() {},
        removeAttribute() {},
        appendChild() {},
        focus() {},
        select() {},
      };
    }
    return elements[id];
  };

  const store = new Map();
  const apiCalls = [];
  const toasts = [];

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
    navigator: { userAgent: "Mozilla/5.0 Android" },
    document: {
      hidden: false,
      body: makeEl("body"),
      documentElement: { style: {}, dataset: {} },
      getElementById: (id) => makeEl(id),
      createElement: (tag) => makeEl(`_tmp_${tag}`),
      querySelector: () => makeEl("_qs"),
      querySelectorAll: () => [],
      addEventListener() {},
      removeEventListener() {},
    },
    window: {
      location: { hostname: "example.github.io", origin: "https://example.github.io", search: "", href: "" },
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
      addEventListener() {},
    },
    prompt: () => null,
    confirm: () => true,
    alert() {},
    fetch: async (_url, init) => {
      const parsed = init && init.body ? JSON.parse(init.body) : {};
      const payload = parsed.payload || parsed;
      apiCalls.push(payload);
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ status: "ok", devices: [] }),
      };
    },
  };

  vm.createContext(sandbox);
  runWebAppInContext(ROOT, sandbox);
  sandbox.showToast = (msg, isError) => toasts.push({ msg, isError: Boolean(isError) });
  sandbox.refreshAllData = () => {};
  sandbox.state = vm.runInContext("state", sandbox);

  sandbox.state.currentUser = {
    id: 1,
    username: "admin",
    role: "super_admin",
    permissions: sandbox.computeEffectivePermissions("super_admin", [], []),
  };
  sandbox.saveStoredAuthSession(
    {
      mode: "supabase_rbac",
      token: "sgl_sess_notes",
      user: sandbox.state.currentUser,
      expiresAt: Date.now() + 60000,
    },
    true
  );

  sandbox.state.devices = [
    {
      mac: "AABBCCDDEEFF",
      anydesk_id: "123456789",
      iot_id: "11250",
      project: "Kho thiết bị",
      software: "Radio 3.6",
      notes: "Ghi chú ban đầu",
      status: "online",
      last_seen: new Date().toISOString(),
      _rawIndex: 1,
    },
  ];

  // 1. openAssignProjectModal prefills existing single device note
  sandbox.state.selectedMacs.add("AABBCCDDEEFF");
  sandbox.openAssignProjectModal();
  assert.equal(makeEl("txtModalAssignNotes").value, "Ghi chú ban đầu");

  // 2. Append quick tag & confirmAssignProject sends notes + updates state & table HTML
  makeEl("txtModalProjectName").value = "Box lỗi";
  sandbox.onAssignProjectNameInput();
  assert.equal(makeEl("lblModalAssignNoteHint").hidden, false, "Error project hint should be visible");

  makeEl("txtModalAssignNotes").value = "";
  sandbox.appendAssignNoteTag("Hỏng cổng LAN");
  sandbox.appendAssignNoteTag("mất tiếng");
  assert.equal(makeEl("txtModalAssignNotes").value, "Hỏng cổng LAN, mất tiếng");

  // 2b. IoT quick-note tags dedupe case-insensitively and work on secondary textarea (#txtEditDeviceNotes)
  sandbox.appendAssignNoteTag("IoT Unactive");
  sandbox.appendAssignNoteTag("iot unactive");
  sandbox.appendAssignNoteTag("IoT Alarm");
  assert.equal(makeEl("txtModalAssignNotes").value, "Hỏng cổng LAN, mất tiếng, IoT Unactive, IoT Alarm");

  makeEl("txtEditDeviceNotes").value = "";
  sandbox.appendAssignNoteTag("IoT Error", "txtEditDeviceNotes");
  sandbox.appendAssignNoteTag("iot error", "txtEditDeviceNotes");
  assert.equal(makeEl("txtEditDeviceNotes").value, "IoT Error");

  // Reset to original fault note for subsequent assign_project assertion
  makeEl("txtModalAssignNotes").value = "Hỏng cổng LAN, mất tiếng";

  await sandbox.confirmAssignProject();
  const assignCall = apiCalls.find((c) => c.action === "assign_project");
  assert.ok(assignCall, "Must call assign_project API");
  assert.equal(assignCall.project, "Box lỗi");
  assert.equal(assignCall.notes, "Hỏng cổng LAN, mất tiếng");
  assert.equal(assignCall.clear_notes, false);

  assert.equal(sandbox.state.devices[0].project, "Box lỗi");
  assert.equal(sandbox.state.devices[0].notes, "Hỏng cổng LAN, mất tiếng");
  assert.ok(makeEl("deviceTableBody").innerHTML.includes("device-note-chip is-error-note"), "Table must render error note chip");
  assert.ok(makeEl("deviceTableBody").innerHTML.includes("Hỏng cổng LAN, mất tiếng"));

  // 3. Exact lookup surfaces box in #scanLookupBanner even when hidden by active project filter
  makeEl("selFilterProject").value = "Xã Khác";
  makeEl("txtSearch").value = "123456789";
  sandbox.renderDeviceTable();
  assert.equal(makeEl("scanLookupBanner").hidden, false, "Lookup banner must stay visible when hidden by filter");
  assert.ok(makeEl("scanLookupBanner").innerHTML.includes("Hỏng cổng LAN, mất tiếng"));
  assert.ok(makeEl("scanLookupBanner").innerHTML.includes("Xem dự án Box lỗi"));

  // 4. handleBarcodeScannedCode resets filter to ALL and shows prominent error card
  toasts.length = 0;
  sandbox.handleBarcodeScannedCode("123456789");
  assert.equal(makeEl("selFilterProject").value, "ALL");
  assert.equal(makeEl("txtSearch").value, "123456789");
  assert.equal(makeEl("scanLookupBanner").hidden, false);
  assert.ok(makeEl("scanLookupBanner").className.includes("is-error-box"));
  assert.ok(makeEl("scanLookupBanner").innerHTML.includes("Hỏng cổng LAN, mất tiếng"));
  assert.ok(toasts.some((t) => t.isError && t.msg.includes("Hỏng cổng LAN, mất tiếng")));

  console.log("✅ Frontend device notes, error chip, barcode lookup & filter bypass tests passed");
}

testSqlNotesInvariants();
testGasNotesRuntime();
await testFrontendNotesAndScanLookup();
