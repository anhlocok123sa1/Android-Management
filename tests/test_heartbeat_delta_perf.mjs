import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/i, "$1")), "..");
const SQL_PATH = path.join(ROOT, "backend", "supabase_schema.sql");
const APP_JS_PATH = path.join(ROOT, "web", "app.js");
const CRON_PY_PATH = path.join(ROOT, "scripts", "cron_sync.py");

function testSqlHeartbeatAndCompositeCursor() {
  const sql = fs.readFileSync(SQL_PATH, "utf8");

  // 1. Idempotent meta_updated_at column & composite (updated_at, mac) index
  assert.match(
    sql,
    /ALTER TABLE public\.devices ADD COLUMN IF NOT EXISTS meta_updated_at TIMESTAMPTZ/i,
    "devices table must add meta_updated_at column idempotently"
  );
  assert.match(
    sql,
    /CREATE INDEX IF NOT EXISTS idx_devices_updated_at_mac\s+ON\s+public\.devices\s*\(\s*updated_at\s+ASC,\s*mac\s+ASC\s*\)/i,
    "devices table must define composite index idx_devices_updated_at_mac (updated_at ASC, mac ASC)"
  );

  // 2. Heartbeat fast-path avoids full sgl_upsert_device when existing device metadata is unchanged
  const hbMatch = sql.match(/IF v_action = 'heartbeat' THEN[\s\S]*?IF v_action = 'batch_heartbeat' THEN/);
  assert.ok(hbMatch, "Must locate heartbeat action block");
  const hbBlock = hbMatch[0];
  assert.match(
    hbBlock,
    /UPDATE public\.devices[\s\S]*?SET\s+last_seen\s*=\s*v_now_iso/i,
    "heartbeat must include lightweight UPDATE public.devices fast-path for unchanged metadata"
  );

  const batchHbMatch = sql.match(/IF v_action = 'batch_heartbeat' THEN[\s\S]*?IF v_action = 'claim_task' THEN/);
  assert.ok(batchHbMatch, "Must locate batch_heartbeat action block");
  assert.match(
    batchHbMatch[0],
    /UPDATE public\.devices[\s\S]*?SET\s+last_seen\s*=\s*v_now_iso/i,
    "batch_heartbeat must also include lightweight UPDATE public.devices fast-path"
  );

  // 3. Composite cursor (updated_at, mac) + has_more + compact _hb_only payload in get_device_updates
  const deltaMatch = sql.match(/IF v_action = 'get_device_updates' THEN[\s\S]*?IF v_action = 'get_templates' THEN/);
  assert.ok(deltaMatch, "Must locate get_device_updates block");
  const deltaBlock = deltaMatch[0];
  assert.match(deltaBlock, /since_mac/, "get_device_updates must read since_mac cursor");
  assert.match(
    deltaBlock,
    /ORDER BY\s+d\.updated_at\s+ASC,\s*d\.mac\s+ASC/i,
    "get_device_updates must order deterministically by (d.updated_at ASC, d.mac ASC)"
  );
  assert.match(deltaBlock, /'next_cursor_mac'/, "get_device_updates must return next_cursor_mac");
  assert.match(deltaBlock, /'has_more'/, "get_device_updates must return has_more flag");
  assert.match(deltaBlock, /'_hb_only'/, "get_device_updates must support compact _hb_only payloads when meta_updated_at <= v_since_ts");

  console.log("✅ SQL heartbeat fast-path, meta_updated_at & composite cursor invariants passed");
}

function testCronHeartbeatRetention() {
  const cronPy = fs.readFileSync(CRON_PY_PATH, "utf8");
  // cleanup_old_heartbeats must run in 30-min qa-sync too (not only nightly full-sync) and drain multiple batches in full-sync
  const beforeFullSync = cronPy.split('if args.mode == "full-sync":')[0] || "";
  assert.match(
    beforeFullSync,
    /cleanup_old_heartbeats/,
    "cron_sync.py must run a bounded cleanup_old_heartbeats pass even during regular qa-sync runs"
  );
  const fullSyncPart = cronPy.split('if args.mode == "full-sync":')[1] || "";
  assert.match(
    fullSyncPart,
    /for\s+\w+\s+in\s+range\(/,
    "cron_sync.py full-sync must drain multiple batches when cleanup_old_heartbeats hits batch_limit"
  );
  console.log("✅ cron_sync.py periodic + multi-batch heartbeat pruning checks passed");
}

async function testFrontendDeltaPaginationAndInPlaceHeartbeatPatch() {
  const appCode = fs.readFileSync(APP_JS_PATH, "utf8");
  const titleUpdates = [];
  const relTextUpdates = [];

  const makeMockRow = (html) => ({
    _html: html,
    querySelector: (sel) => {
      if (sel === ".js-rel-time") {
        let _text = "";
        return {
          setAttribute: (k, v) => {
            if (k === "title") titleUpdates.push(v);
          },
          set textContent(v) {
            _text = String(v);
            relTextUpdates.push(_text);
          },
          get textContent() {
            return _text;
          },
        };
      }
      return null;
    },
  });

  const makeMockTbody = () => {
    const el = {
      _inner: "",
      children: [],
      replaceChild(newNode, oldNode) {
        const idx = el.children.indexOf(oldNode);
        if (idx >= 0) el.children[idx] = newNode;
      },
    };
    Object.defineProperty(el, "innerHTML", {
      get() {
        return el._inner;
      },
      set(val) {
        el._inner = String(val || "");
        const matches = el._inner.match(/<tr[\s\S]*?<\/tr>/g) || [];
        el.children = matches.map((m) => makeMockRow(m));
      },
    });
    Object.defineProperty(el, "firstElementChild", {
      get() {
        return el.children[0] || null;
      },
    });
    return el;
  };

  const mockTbody = makeMockTbody();
  const mockPagination = { _inner: "", set innerHTML(v) { this._inner = String(v || ""); }, get innerHTML() { return this._inner; } };
  const makeTextEl = () => ({ textContent: "", value: "", hidden: false, style: {} });
  const mockEls = {
    txtSearch: { value: "" },
    selFilterProject: { value: "ALL", options: [{ value: "ALL" }], innerHTML: "", appendChild() {} },
    selFilterSoftware: { value: "ALL" },
    selFilterStatus: { value: "ALL" },
    deviceTableBody: mockTbody,
    deviceTablePagination: mockPagination,
    qaLogsTableBody: makeMockTbody(),
    inpQaStatsMonth: { value: "2026-12" },
    lblSelectedCount: makeTextEl(),
    lblLastSync: makeTextEl(),
    kpiTotal: makeTextEl(),
    kpiOnline: makeTextEl(),
    kpiSlow: makeTextEl(),
    kpiOffline: makeTextEl(),
    kpiProjects: makeTextEl(),
    kpiQaMonth: makeTextEl(),
    btnClearSearch: makeTextEl(),
    scanLookupBanner: makeTextEl(),
    dlExistingProjects: { innerHTML: "", appendChild() {} },
    projectComboTriggerLabel: makeTextEl(),
    projectComboMenu: { hidden: true },
    modalPrinterHost: { classList: { contains: () => false } },
    "tab-dashboard": { classList: { contains: () => true } },
  };

  const store = new Map();
  store.set("sgl_cloud_auth_session_v1", JSON.stringify({
    token: "sgl_sess_test_token",
    mode: "supabase_rbac",
    expiresAt: Date.now() + 86400_000,
    user: { id: 1, username: "admin", role: "super_admin", permissions: ["devices.view"] },
  }));

  const apiCalls = [];
  let queuedResponses = [];

  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    AbortController: class { constructor() { this.signal = {}; } abort() {} },
    URL,
    URLSearchParams,
    Date,
    Math,
    JSON,
    Promise,
    Set,
    Map,
    WeakMap,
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
    navigator: { userAgent: "NodeTest", clipboard: { writeText: async () => {} } },
    document: {
      hidden: false,
      body: { classList: { toggle() {} } },
      documentElement: { style: {}, dataset: {} },
      getElementById: (id) => mockEls[id] || null,
      createElement: (tag) => (tag === "tbody" ? makeMockTbody() : { value: "", textContent: "", setAttribute() {}, appendChild() {} }),
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
      removeEventListener() {},
    },
    window: {
      location: { hostname: "localhost", origin: "http://localhost:8080", search: "", href: "" },
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
      addEventListener() {},
    },
    fetch: async (_url, opts) => {
      const parsed = JSON.parse(opts.body);
      apiCalls.push(parsed.payload);
      const next = queuedResponses.shift() || { status: "ok", devices: [] };
      return { ok: true, status: 200, text: async () => JSON.stringify(next) };
    },
  };

  vm.createContext(sandbox);
  vm.runInContext(appCode, sandbox);

  // Seed 300 online devices and render initial table once
  const initialIso = new Date(Date.now() - 120_000).toISOString();
  const seeded = [];
  for (let i = 0; i < 300; i++) {
    const mac = `AABBCC${String(i).padStart(6, "0")}`;
    seeded.push({
      mac,
      anydesk_id: String(100000000 + i),
      project: "Dự án A",
      software: "Radio 3.6",
      mac_ics: "",
      iot_id: String(20000 + i),
      status: "online",
      last_seen: initialIso,
      notes: `Ghi chú ${i}`,
      qa_date: "2026-12-20",
      _rawIndex: i,
    });
  }

  vm.runInContext(
    `
    state.devices = ${JSON.stringify(seeded)};
    state.pageSize = 500;
    state.deltaSupported = true;
    state.lastDeltaSyncTs = "2027-01-01T04:00:00.000000Z";
    state.lastDeltaSyncMac = "";
    renderDeviceTable();
    `,
    sandbox
  );

  // Spy on renderDeviceTable & updateProjectFiltersAndPills
  vm.runInContext(
    `
    globalThis.__renderCalls = 0;
    globalThis.__pillCalls = 0;
    const _origRender = renderDeviceTable;
    const _origPills = updateProjectFiltersAndPills;
    renderDeviceTable = function(...args) { globalThis.__renderCalls++; return _origRender.apply(this, args); };
    updateProjectFiltersAndPills = function(...args) { globalThis.__pillCalls++; return _origPills.apply(this, args); };
    `,
    sandbox
  );

  // 1. Multi-page compact heartbeat-only delta: 2 pages with identical timestamp boundary!
  const fresherIso = new Date(Date.now() - 5_000).toISOString();
  apiCalls.length = 0;
  titleUpdates.length = 0;
  relTextUpdates.length = 0;
  queuedResponses = [
    {
      status: "ok",
      next_cursor: "2027-01-01T04:05:00.000000Z",
      next_cursor_mac: "AABBCC000001",
      has_more: true,
      devices: [
        { _hb_only: true, mac: "AABBCC000000", status: "online", last_seen: fresherIso, updated_at: "2027-01-01T04:05:00.000000Z" },
        { _hb_only: true, mac: "AABBCC000001", status: "online", last_seen: fresherIso, updated_at: "2027-01-01T04:05:00.000000Z" },
      ],
    },
    {
      status: "ok",
      next_cursor: "2027-01-01T04:05:00.000000Z",
      next_cursor_mac: "AABBCC000002",
      has_more: false,
      devices: [
        { _hb_only: true, mac: "AABBCC000002", status: "online", last_seen: fresherIso, updated_at: "2027-01-01T04:05:00.000000Z" },
      ],
    },
  ];

  await vm.runInContext(`pollDeltaDeviceUpdates()`, sandbox);

  assert.equal(apiCalls.length, 2, "pollDeltaDeviceUpdates must drain the second page when has_more is true");
  assert.equal(apiCalls[0].compact, true, "First delta request must request compact mode");
  assert.equal(apiCalls[1].since, "2027-01-01T04:05:00.000000Z", "Second page must pass updated since cursor");
  assert.equal(apiCalls[1].since_mac, "AABBCC000001", "Second page must pass since_mac tie-breaker cursor");

  const afterFastPatch = vm.runInContext(
    `({
      renderCalls: globalThis.__renderCalls,
      pillCalls: globalThis.__pillCalls,
      d0Notes: state.devices[0].notes,
      d0LastSeen: state.devices[0].last_seen,
      d2LastSeen: state.devices[2].last_seen,
      cursorMac: state.lastDeltaSyncMac
    })`,
    sandbox
  );

  assert.equal(afterFastPatch.d0Notes, "Ghi chú 0", "Compact _hb_only patch must preserve existing metadata fields");
  assert.equal(afterFastPatch.d0LastSeen, fresherIso);
  assert.equal(afterFastPatch.d2LastSeen, fresherIso);
  assert.equal(afterFastPatch.cursorMac, "AABBCC000002");
  assert.equal(afterFastPatch.renderCalls, 0, "Heartbeat-only delta with unchanged status tags must skip full renderDeviceTable sort/filter");
  assert.equal(afterFastPatch.pillCalls, 0, "Heartbeat-only delta with unchanged status tags must skip updateProjectFiltersAndPills");
  assert.ok(relTextUpdates.length >= 3, "Visible row relative timestamps must still be patched in place");

  // 2. When a device flips status tag (offline -> online), full table/KPI refresh MUST run
  vm.runInContext(`state.devices[5].status = "offline"; state.devices[5].last_seen = "2020-01-01T00:00:00.000Z";`, sandbox);
  queuedResponses = [
    {
      status: "ok",
      next_cursor: "2027-01-01T04:06:00.000000Z",
      next_cursor_mac: "AABBCC000005",
      has_more: false,
      devices: [
        { _hb_only: true, mac: "AABBCC000005", status: "online", last_seen: fresherIso, updated_at: "2027-01-01T04:06:00.000000Z" },
      ],
    },
  ];
  await vm.runInContext(`pollDeltaDeviceUpdates()`, sandbox);
  const afterFlip = vm.runInContext(`({ renderCalls: globalThis.__renderCalls, pillCalls: globalThis.__pillCalls })`, sandbox);
  assert.equal(afterFlip.renderCalls, 1, "Status tag transition (offline -> online) must trigger renderDeviceTable");
  assert.equal(afterFlip.pillCalls, 1, "Status tag transition (offline -> online) must trigger updateProjectFiltersAndPills");

  console.log("✅ Frontend composite-cursor drain & zero-sort in-place heartbeat patching tests passed");
}

testSqlHeartbeatAndCompositeCursor();
testCronHeartbeatRetention();
await testFrontendDeltaPaginationAndInPlaceHeartbeatPatch();
