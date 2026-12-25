import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/i, "$1")), "..");
const CODE_GS_PATH = path.join(ROOT, "backend", "Code.gs");
const APP_JS_PATH = path.join(ROOT, "web", "app.js");
const INDEX_HTML_PATH = path.join(ROOT, "web", "index.html");
const STYLES_CSS_PATH = path.join(ROOT, "web", "styles.css");

function loadCodeGsSandbox({ props = {}, cache = {}, fetchHandler, fetchAllHandler, featureEnabled } = {}) {
  const code = fs.readFileSync(CODE_GS_PATH, "utf8");
  const propStore = { ...props };
  const cacheStore = { ...cache };
  const recorded = { fetchCalls: [], fetchAllCalls: [], putAllCalls: [] };

  const sandbox = {
    console,
    Logger: { log: () => {} },
    UrlFetchApp: {
      fetch: (url, opts) => {
        recorded.fetchCalls.push({ url, opts });
        if (fetchHandler) return fetchHandler(url, opts);
        return { getResponseCode: () => 200, getContentText: () => JSON.stringify({}) };
      },
      fetchAll: (reqs) => {
        recorded.fetchAllCalls.push(reqs);
        if (fetchAllHandler) return fetchAllHandler(reqs);
        return reqs.map(() => ({ getResponseCode: () => 200, getContentText: () => JSON.stringify({}) }));
      }
    },
    CacheService: {
      getScriptCache: () => ({
        get: (k) => (Object.prototype.hasOwnProperty.call(cacheStore, k) ? cacheStore[k] : null),
        put: (k, v) => { cacheStore[k] = String(v); },
        getAll: (keys) => {
          const out = {};
          for (const k of keys) {
            if (Object.prototype.hasOwnProperty.call(cacheStore, k)) out[k] = cacheStore[k];
          }
          return out;
        },
        putAll: (obj, ttl) => {
          recorded.putAllCalls.push({ keys: Object.keys(obj), ttl });
          for (const [k, v] of Object.entries(obj)) cacheStore[k] = String(v);
        }
      })
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (Object.prototype.hasOwnProperty.call(propStore, k) ? propStore[k] : ""),
        setProperty: (k, v) => { propStore[k] = String(v); }
      })
    },
    Utilities: {
      DigestAlgorithm: { SHA_256: "SHA_256" },
      Charset: { UTF_8: "UTF_8" },
      computeDigest: (_alg, str) => Array.from(crypto.createHash("sha256").update(String(str), "utf8").digest())
    }
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: "Code.gs" });
  if (featureEnabled !== undefined) {
    sandbox.CMSIOT_FEATURE_ENABLED = Boolean(featureEnabled);
  }
  return { sandbox, propStore, cacheStore, recorded };
}

function makeResp(statusCode, jsonObj) {
  return {
    getResponseCode: () => statusCode,
    getContentText: () => JSON.stringify(jsonObj)
  };
}

function countResponseForTab(tab, total = 1) {
  const data = { offline: 0, error: 0, warning: 0, online: 0, alarm: 0, unactive: 0, all: 0 };
  if (tab && Object.prototype.hasOwnProperty.call(data, tab)) {
    data[tab] = total;
    if (tab !== "unactive") data.all = total;
  }
  return { status: 1, items: null, data, total, error: null };
}

function testBackendCountRequestAndResolver() {
  const { sandbox } = loadCodeGsSandbox();

  // 1. QueryRequestBodyCount strict payload shape (deviceId mode)
  const reqById = sandbox.buildCmsIotCountRequest("tok-1", " 14052 ", false);
  assert.equal(reqById.url, "https://cmsiot.saigoniot.vn:444/api/Device/find-device-status-count");
  assert.equal(reqById.method, "post");
  assert.equal(reqById.headers.Authorization, "Bearer tok-1");
  const bodyById = JSON.parse(reqById.payload);
  assert.deepEqual(Object.keys(bodyById).sort(), ["filter", "searchTerm"]);
  assert.equal("paginator" in bodyById, false);
  assert.equal("sorting" in bodyById, false);
  assert.equal("deviceStatusFilter" in bodyById.filter, false);
  assert.equal(bodyById.filter.deviceId, "14052");
  assert.equal(bodyById.searchTerm, "");

  // 2. QueryRequestBodyCount strict payload shape (searchTerm fallback mode)
  const reqBySearch = sandbox.buildCmsIotCountRequest("tok-2", "14052", true);
  const bodyBySearch = JSON.parse(reqBySearch.payload);
  assert.deepEqual(Object.keys(bodyBySearch).sort(), ["filter", "searchTerm"]);
  assert.equal("paginator" in bodyBySearch, false);
  assert.equal("sorting" in bodyBySearch, false);
  assert.equal("deviceStatusFilter" in bodyBySearch.filter, false);
  assert.equal(bodyBySearch.filter.deviceId, "");
  assert.equal(bodyBySearch.searchTerm, "14052");

  // 3. Exact user F12 payload
  const exactF12 = {
    status: 1,
    items: null,
    data: { offline: 0, error: 0, warning: 0, online: 0, alarm: 0, unactive: 1, all: 0 },
    total: 1,
    error: null
  };
  const rUnactive = sandbox.resolveCmsTabFromCount(exactF12);
  assert.equal(rUnactive.tab, "unactive");
  assert.equal(rUnactive.total, 1);
  assert.equal(rUnactive.ambiguous, false);

  // 4. All 6 single statuses
  for (const tab of ["online", "offline", "warning", "error", "alarm", "unactive"]) {
    const res = sandbox.resolveCmsTabFromCount(countResponseForTab(tab, 1));
    assert.equal(res.tab, tab, `Expected single bucket ${tab}`);
    assert.equal(res.total, 1);
    assert.equal(res.ambiguous, false);
  }

  // 5. total === 1 multi-bucket priority tie-break (unactive > alarm > error > warning > online > offline)
  const tie = sandbox.resolveCmsTabFromCount({
    data: { offline: 1, online: 1, warning: 1, error: 1, alarm: 1, unactive: 1, all: 1 },
    total: 1
  });
  assert.equal(tie.tab, "unactive");
  assert.equal(tie.ambiguous, false);

  // 6. total > 1 multi-bucket ambiguous
  const ambig = sandbox.resolveCmsTabFromCount({
    data: { offline: 0, error: 0, warning: 0, online: 1, alarm: 0, unactive: 1, all: 1 },
    total: 2
  });
  assert.equal(ambig.tab, "");
  assert.equal(ambig.total, 2);
  assert.equal(ambig.ambiguous, true);

  // 7. All zeros
  const zero = sandbox.resolveCmsTabFromCount({
    data: { offline: 0, error: 0, warning: 0, online: 0, alarm: 0, unactive: 0, all: 0 },
    total: 0
  });
  assert.equal(zero.tab, "");
  assert.equal(zero.total, 0);
  assert.equal(zero.ambiguous, false);

  console.log("✅ Backend count request shape & resolver tests passed");
}

function testBackendHandleGetIotStatuses() {
  const baseProps = {
    CMSIOT_USERNAME: "demo_user",
    CMSIOT_PASSWORD: "demo_password",
    CMSIOT_TOKEN: "valid_tok"
  };

  // A. Exact match via filter.deviceId for 14052 (no fallback needed)
  {
    const { sandbox, cacheStore, recorded } = loadCodeGsSandbox({
      featureEnabled: true,
      props: baseProps,
      fetchAllHandler: (reqs) => {
        assert.equal(reqs.length, 2);
        return [
          makeResp(200, {
            items: [{
              deviceId: 14052,
              deviceName: "Tram Test 14052",
              deviceStatus: 0,
              isActive: false,
              unactiveTransferDate: "2026-12-01",
              firmwareVersion: "RADIO.XXX",
              modemSignal: 18,
              androidStatus: 0
            }]
          }),
          makeResp(200, {
            status: 1,
            items: null,
            data: { offline: 0, error: 0, warning: 0, online: 0, alarm: 0, unactive: 1, all: 0 },
            total: 1,
            error: null
          })
        ];
      }
    });
    const out = sandbox.handleGetIotStatuses({ ids: "14052", force: "true" });
    assert.equal(out.status, "ok");
    assert.equal(recorded.fetchAllCalls.length, 1, "Exact primary count must not trigger fallback");
    assert.equal(out.items["14052"].cms_tab, "unactive");
    assert.equal(out.items["14052"].firmware, "RADIO.XXX");
    assert.equal(out.items["14052"].is_active, false);
    assert.equal(out.items["14052"].unactive_date, "2026-12-01");
    assert.ok(cacheStore["sgl_cmsiot_status_cache_v3_14052"], "Must cache under v3 key");
  }

  // B. Fallback to searchTerm when primary returns system-wide totals or total 0
  {
    const { sandbox, recorded } = loadCodeGsSandbox({
      featureEnabled: true,
      props: baseProps,
      fetchAllHandler: (reqs) => {
        if (recorded.fetchAllCalls.length === 1) {
          assert.equal(reqs.length, 4);
          return [
            // 14052 find
            makeResp(200, {
              items: [{ deviceId: 14052, deviceName: "Box Unactive", deviceStatus: 0, firmwareVersion: "RADIO.XXX" }]
            }),
            // 14052 primary count ignores filter.deviceId and returns system-wide totals (ambiguous)
            makeResp(200, {
              status: 1,
              items: null,
              data: { offline: 120, error: 5, warning: 10, online: 350, alarm: 2, unactive: 13, all: 487 },
              total: 500,
              error: null
            }),
            // 14053 find
            makeResp(200, {
              items: [{ deviceId: 14053, deviceName: "Box Online", deviceStatus: 1, firmwareVersion: "RADIO.701" }]
            }),
            // 14053 primary count returns total 0
            makeResp(200, {
              status: 1,
              items: null,
              data: { offline: 0, error: 0, warning: 0, online: 0, alarm: 0, unactive: 0, all: 0 },
              total: 0,
              error: null
            })
          ];
        }
        // Fallback searchTerm batch for both 14052 and 14053
        assert.equal(reqs.length, 2);
        const fb0 = JSON.parse(reqs[0].payload);
        const fb1 = JSON.parse(reqs[1].payload);
        assert.equal(fb0.filter.deviceId, "");
        assert.equal(fb0.searchTerm, "14052");
        assert.equal(fb1.filter.deviceId, "");
        assert.equal(fb1.searchTerm, "14053");
        return [
          makeResp(200, countResponseForTab("unactive", 1)),
          makeResp(200, countResponseForTab("online", 1))
        ];
      }
    });
    const out = sandbox.handleGetIotStatuses({ ids: "14052,14053", force: "true" });
    assert.equal(recorded.fetchAllCalls.length, 2, "Must trigger searchTerm fallback");
    assert.equal(out.items["14052"].cms_tab, "unactive");
    assert.equal(out.items["14053"].cms_tab, "online");
  }

  // C. All 6 CMS tabs return exact cms_tab
  {
    const tabs = ["online", "offline", "warning", "error", "alarm", "unactive"];
    const ids = tabs.map((_, i) => String(20000 + i));
    const { sandbox } = loadCodeGsSandbox({
      featureEnabled: true,
      props: baseProps,
      fetchAllHandler: (reqs) => {
        const resps = [];
        for (let i = 0; i < reqs.length; i += 2) {
          const id = JSON.parse(reqs[i].payload).filter.deviceId;
          const idx = ids.indexOf(id);
          resps.push(makeResp(200, { items: [{ deviceId: Number(id), deviceName: `Box ${tabs[idx]}`, deviceStatus: idx }] }));
          resps.push(makeResp(200, countResponseForTab(tabs[idx], 1)));
        }
        return resps;
      }
    });
    const out = sandbox.handleGetIotStatuses({ ids: ids.join(","), force: "true" });
    tabs.forEach((tab, idx) => {
      assert.equal(out.items[ids[idx]].cms_tab, tab);
    });
  }

  // D. Ambiguous count (total: 2, online: 1, unactive: 1) sets cms_tab: "" and preserves is_active & status
  {
    const { sandbox } = loadCodeGsSandbox({
      featureEnabled: true,
      props: baseProps,
      fetchAllHandler: (reqs) => {
        if (reqs.length === 2) {
          return [
            makeResp(200, { items: [{ deviceId: 1405, deviceName: "Tram 1405", deviceStatus: 1, isActive: false, firmwareVersion: "RADIO.XXX" }] }),
            makeResp(200, { data: { offline: 0, error: 0, warning: 0, online: 1, alarm: 0, unactive: 1, all: 1 }, total: 2 })
          ];
        }
        return [
          makeResp(200, { data: { offline: 0, error: 0, warning: 0, online: 1, alarm: 0, unactive: 1, all: 1 }, total: 2 })
        ];
      }
    });
    const out = sandbox.handleGetIotStatuses({ ids: "1405", force: "true" });
    assert.equal(out.items["1405"].cms_tab, "");
    assert.equal(out.items["1405"].is_active, false);
    assert.equal(out.items["1405"].status, 1);
  }

  // E. Device omitted by find-status but found via count (unactive: 1, total: 1) -> minimal unactive item (not _notFound)
  {
    const { sandbox } = loadCodeGsSandbox({
      featureEnabled: true,
      props: baseProps,
      fetchAllHandler: () => [
        makeResp(200, { items: [] }),
        makeResp(200, countResponseForTab("unactive", 1))
      ]
    });
    const out = sandbox.handleGetIotStatuses({ ids: "99001", force: "true" });
    assert.ok(out.items["99001"], "Minimal unactive item must exist");
    assert.equal(out.items["99001"].cms_tab, "unactive");
    assert.equal(out.items["99001"].is_active, false);
    assert.equal(out.items["99001"].status, null);
  }

  // F. Non-existent device caches { _notFound: true } and is omitted from items
  {
    const { sandbox, cacheStore } = loadCodeGsSandbox({
      featureEnabled: true,
      props: baseProps,
      fetchAllHandler: (reqs) => reqs.map((r) => (
        r.url.includes("find-status")
          ? makeResp(200, { items: [] })
          : makeResp(200, countResponseForTab(null, 0))
      ))
    });
    const out = sandbox.handleGetIotStatuses({ ids: "99999", force: "true" });
    assert.equal(out.items["99999"], undefined);
    assert.deepEqual(JSON.parse(cacheStore["sgl_cmsiot_status_cache_v3_99999"]), { _notFound: true });
  }

  // G. HTTP 401 on fetchAll re-logs in once and retries batch
  {
    const { sandbox, propStore, recorded } = loadCodeGsSandbox({
      featureEnabled: true,
      props: { ...baseProps, CMSIOT_TOKEN: "expired_tok" },
      fetchHandler: (url) => {
        assert.ok(url.endsWith("/User/login"));
        return makeResp(200, { data: { access_token: "fresh_tok" } });
      },
      fetchAllHandler: (reqs) => {
        if (recorded.fetchAllCalls.length === 1) {
          return [
            makeResp(200, { items: [{ deviceId: 14052, deviceStatus: 0 }] }),
            makeResp(401, { message: "Unauthorized" })
          ];
        }
        assert.equal(reqs[0].headers.Authorization, "Bearer fresh_tok");
        assert.equal(reqs[1].headers.Authorization, "Bearer fresh_tok");
        return [
          makeResp(200, { items: [{ deviceId: 14052, deviceStatus: 0, firmwareVersion: "RADIO.XXX" }] }),
          makeResp(200, countResponseForTab("unactive", 1))
        ];
      }
    });
    const out = sandbox.handleGetIotStatuses({ ids: "14052", force: "true" });
    assert.equal(recorded.fetchCalls.length, 1, "Must re-login once");
    assert.equal(propStore.CMSIOT_TOKEN, "fresh_tok");
    assert.equal(out.items["14052"].cms_tab, "unactive");
  }

  // H. Cache key v3 serves cached cms_tab when force=false
  {
    const cachedItem = {
      id: "14052",
      name: "Cached Tram",
      status: 0,
      cms_tab: "unactive",
      is_active: false,
      unactive_date: "2026-12-01",
      signal: null,
      temp: null,
      humidity: null,
      firmware: "RADIO.XXX",
      last_ping: "",
      android_status: null
    };
    const { sandbox, recorded } = loadCodeGsSandbox({
      featureEnabled: true,
      props: baseProps,
      cache: { sgl_cmsiot_status_cache_v3_14052: JSON.stringify(cachedItem) },
      fetchAllHandler: () => { throw new Error("Should not hit network on cache hit"); }
    });
    const out = sandbox.handleGetIotStatuses({ ids: "14052", force: "false" });
    assert.equal(out.cached, true);
    assert.equal(recorded.fetchAllCalls.length, 0);
    assert.equal(out.items["14052"].cms_tab, "unactive");
  }

  console.log("✅ Backend handleGetIotStatuses integration tests passed");
}

function loadFrontendSandbox() {
  const code = fs.readFileSync(APP_JS_PATH, "utf8");
  const elements = {};
  const makeEl = (id) => {
    if (!elements[id]) {
      elements[id] = {
        id,
        value: "",
        textContent: "",
        innerHTML: "",
        checked: false,
        hidden: false,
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
  const storageApi = () => {
    const m = {};
    return {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(m, k) ? m[k] : null),
      setItem: (k, v) => { m[k] = String(v); },
      removeItem: (k) => { delete m[k]; }
    };
  };
  const fetchCalls = [];
  const toasts = [];
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    URL,
    Blob,
    fetch: async (...args) => {
      fetchCalls.push(args);
      return { ok: true, status: 200, text: async () => "{}" };
    },
    AbortController,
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
    localStorage: storageApi(),
    sessionStorage: storageApi(),
    navigator: { userAgent: "node-test" }
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: "app.js" });
  sandbox.state = vm.runInContext("state", sandbox);
  sandbox.RBAC_ROLES = vm.runInContext("RBAC_ROLES", sandbox);
  sandbox.showToast = (msg, isError) => toasts.push({ msg, isError: !!isError });
  return { sandbox, elements, fetchCalls, toasts };
}

function testFrontendInterpreterAndBadge() {
  const { sandbox } = loadFrontendSandbox();

  // 1. All 6 CMS tabs + _notFound
  const cases = [
    [{ cms_tab: "online", status: 0, firmware: "RADIO.701" }, "online", "badge-online", "IoT Online", "Online", false],
    [{ cms_tab: "offline", status: 1, firmware: "RADIO.701" }, "offline", "badge-iot-offline", "IoT Offline", "Offline", false],
    [{ cms_tab: "warning", status: 1, firmware: "RADIO.701" }, "warning", "badge-slow", "IoT Warning", "Warning", false],
    [{ cms_tab: "error", status: 1, firmware: "RADIO.701" }, "error", "badge-offline", "IoT Error", "Error", false],
    [{ cms_tab: "alarm", status: 1, firmware: "RADIO.701" }, "alarm", "badge-iot-alarm", "IoT Alarm", "Alarm", false],
    [{ cms_tab: "unactive", status: 1, firmware: "RADIO.XXX", unactive_date: "2026-12-01" }, "unactive", "badge-iot-unactive", "IoT Unactive", "Unactive", true],
    [{ _notFound: true }, "not_found", "badge-offline", "Không thấy CMS", "Không thấy trên CMS", false]
  ];
  for (const [item, key, cls, shortLabel, cmsStatusText, useBell] of cases) {
    const res = sandbox.interpretCmsIotStatus(item);
    assert.equal(res.statusKey, key);
    assert.equal(res.cls, cls);
    assert.equal(res.shortLabel, shortLabel);
    assert.equal(res.cmsStatusText, cmsStatusText);
    assert.equal(res.useBellIcon, useBell);
  }

  // 2. Firmware "RADIO.XXX" MUST NOT override cms_tab: "online"
  const onlineWithXxx = sandbox.interpretCmsIotStatus({
    cms_tab: "online",
    status: 1,
    firmware: "RADIO.XXX"
  });
  assert.equal(onlineWithXxx.statusKey, "online");
  assert.equal(onlineWithXxx.shortLabel, "IoT Online");
  assert.ok(onlineWithXxx.fields.some((f) => f.label === "Firmware" && f.value === "RADIO.XXX"));

  const unactiveWithXxx = sandbox.interpretCmsIotStatus({
    cms_tab: "unactive",
    status: 0,
    firmware: "RADIO.XXX"
  });
  assert.equal(unactiveWithXxx.statusKey, "unactive");
  assert.ok(unactiveWithXxx.fields.some((f) => f.label === "Firmware" && f.value === "RADIO.XXX"));

  // Minimal unactive item still includes Nguồn fallback field
  const minUnactive = sandbox.interpretCmsIotStatus({
    id: "99001",
    name: "",
    status: null,
    cms_tab: "unactive",
    is_active: false,
    firmware: "",
    last_ping: ""
  });
  assert.equal(minUnactive.statusKey, "unactive");
  assert.ok(minUnactive.fields.some((f) => f.label === "Nguồn" && f.value === "cmsiot.saigoniot.vn"));

  // 3. Fallback when cms_tab is absent
  assert.equal(sandbox.interpretCmsIotStatus({ is_active: false, status: 1 }).statusKey, "unactive");
  assert.equal(sandbox.interpretCmsIotStatus({ status: 1 }).statusKey, "online");
  assert.equal(sandbox.interpretCmsIotStatus({ status: 0, android_status: 1 }).statusKey, "online");
  assert.equal(sandbox.interpretCmsIotStatus({ status: 2 }).statusKey, "warning");
  assert.equal(sandbox.interpretCmsIotStatus({ status: 3 }).statusKey, "error");
  assert.equal(sandbox.interpretCmsIotStatus({ status: 4 }).statusKey, "alarm");
  assert.equal(sandbox.interpretCmsIotStatus({ status: 0 }).statusKey, "offline");
  assert.equal(sandbox.interpretCmsIotStatus({ status: null }).statusKey, "offline");

  // 4. renderInlineIotBadge renders bell SVG for unactive and dot for others + exact labels
  sandbox.state.iotStatusMap = {
    "1": { cms_tab: "online", firmware: "RADIO.701" },
    "2": { cms_tab: "offline", firmware: "RADIO.701" },
    "3": { cms_tab: "warning", firmware: "RADIO.701" },
    "4": { cms_tab: "error", firmware: "RADIO.701" },
    "5": { cms_tab: "alarm", firmware: "RADIO.701" },
    "6": { cms_tab: "unactive", firmware: "RADIO.XXX" },
    "7": { _notFound: true }
  };
  const expectedLabels = [
    ["1", "IoT Online", false],
    ["2", "IoT Offline", false],
    ["3", "IoT Warning", false],
    ["4", "IoT Error", false],
    ["5", "IoT Alarm", false],
    ["6", "IoT Unactive", true],
    ["7", "Không thấy CMS", false]
  ];
  for (const [id, lbl, isBell] of expectedLabels) {
    const html = sandbox.renderInlineIotBadge(id, Number(id));
    assert.ok(html.includes(lbl), `Badge for ${id} should contain ${lbl}`);
    if (isBell) {
      assert.ok(html.includes("iot-status-bell"), "Unactive badge must render bell SVG");
      assert.ok(!html.includes("iot-status-dot"), "Unactive badge should not render dot");
    } else {
      assert.ok(html.includes("iot-status-dot"), `Badge for ${id} must render dot`);
      assert.ok(!html.includes("iot-status-bell"), `Badge for ${id} should not render bell SVG`);
    }
  }

  console.log("✅ Frontend interpretCmsIotStatus & renderInlineIotBadge tests passed");
}

function testStylesCss() {
  const css = fs.readFileSync(STYLES_CSS_PATH, "utf8");
  for (const sel of [".badge-iot-offline", ".badge-iot-alarm", ".badge-iot-unactive", ".iot-status-bell"]) {
    assert.ok(css.includes(sel), `web/styles.css must define ${sel}`);
  }
  console.log("✅ CSS classes check passed");
}

async function testFeatureFlagEnabledAndKillSwitchGuard() {
  // 1. Default enabled state on backend & frontend
  {
    const { sandbox } = loadCodeGsSandbox({
      props: {
        CMSIOT_USERNAME: "demo_user",
        CMSIOT_PASSWORD: "demo_password",
        CMSIOT_TOKEN: "valid_tok"
      }
    });
    assert.equal(sandbox.CMSIOT_FEATURE_ENABLED, true, "Code.gs CMSIOT_FEATURE_ENABLED must default to true");

    const cfg = sandbox.handleGetCmsIotConfigStatus();
    assert.equal(cfg.status, "ok");
    assert.equal(cfg.configured, true);
    assert.notEqual(cfg.disabled, true);
  }

  {
    const { sandbox, elements } = loadFrontendSandbox();
    assert.equal(sandbox.CMSIOT_CHECK_ENABLED, true, "app.js CMSIOT_CHECK_ENABLED must default to true");

    sandbox.state.currentUser = {
      id: 1,
      username: "admin",
      full_name: "Super Admin",
      role: "super_admin",
      permissions: sandbox.RBAC_ROLES.super_admin.permissions.slice()
    };
    sandbox.state.devices = [{
      mac: "AABBCCDDEEFF",
      anydesk_id: "123456789",
      iot_id: "14052",
      project: "Xa Test",
      software: "Radio 3.6",
      status: "online",
      last_seen: new Date().toISOString()
    }];
    sandbox.state.selectedMacs = new Set(["AABBCCDDEEFF"]);
    sandbox.state.iotStatusMap = {
      "14052": { cms_tab: "online", firmware: "RADIO.701" }
    };
    sandbox.document.getElementById("selFilterProject").value = "ALL";
    sandbox.document.getElementById("selFilterSoftware").value = "ALL";
    sandbox.document.getElementById("selFilterStatus").value = "ALL";

    sandbox.renderDeviceTable();
    const tableHtml = elements["deviceTableBody"].innerHTML;
    assert.ok(tableHtml.includes('data-action="check-iot"'), "Check IoT row button must be visible while enabled");
    assert.ok(tableHtml.includes("iot-status-trigger"), "Inline IoT status badge must be visible while enabled");

    sandbox.syncCmsIotUiAvailability();
    assert.equal(elements["btnCheckSelectedIot"].hidden, false);
    assert.equal(elements["btnCheckSelectedIot"].disabled, false);
    assert.equal(elements["btnAddLookupCms"].hidden, false);
    assert.equal(elements["btnAddLookupCms"].disabled, false);
    assert.equal(elements["txtCmsIotUser"].disabled, false);
    assert.equal(elements["txtCmsIotPass"].disabled, false);
    assert.equal(elements["btnSaveCmsIot"].disabled, false);
    assert.equal(elements["cmsIotPausedNotice"].hidden, true);
  }

  // 2. Backend kill-switch still blocks all CMS IoT traffic when explicitly disabled
  {
    const { sandbox, recorded } = loadCodeGsSandbox({
      featureEnabled: false,
      props: {
        CMSIOT_USERNAME: "demo_user",
        CMSIOT_PASSWORD: "demo_password",
        CMSIOT_TOKEN: "valid_tok"
      }
    });
    assert.equal(sandbox.CMSIOT_FEATURE_ENABLED, false);

    const cfg = sandbox.handleGetCmsIotConfigStatus();
    assert.equal(cfg.status, "ok");
    assert.equal(cfg.enabled, false);
    assert.equal(cfg.disabled, true);
    assert.equal(cfg.configured, false);

    const saved = sandbox.handleSaveCmsIotConfig({ username: "u", password: "p" });
    assert.equal(saved.status, "error");
    assert.equal(saved.code, "FEATURE_DISABLED");
    assert.equal(saved.disabled, true);

    const login = sandbox.cmsIotLogin("u", "p");
    assert.equal(login.ok, false);
    assert.equal(login.disabled, true);

    const statuses = sandbox.handleGetIotStatuses({ ids: "14052,14053", force: "true" });
    assert.equal(statuses.status, "error");
    assert.equal(statuses.code, "FEATURE_DISABLED");
    assert.equal(statuses.disabled, true);
    assert.equal(statuses.enabled, false);
    assert.deepEqual({ ...statuses.items }, {});

    assert.equal(recorded.fetchCalls.length, 0, "Backend must make 0 UrlFetchApp.fetch calls while disabled");
    assert.equal(recorded.fetchAllCalls.length, 0, "Backend must make 0 UrlFetchApp.fetchAll calls while disabled");
  }

  // 3. Frontend kill-switch still blocks all fetches & hides/disables Check IoT UI when explicitly disabled
  {
    const { sandbox, elements, fetchCalls, toasts } = loadFrontendSandbox();
    sandbox.CMSIOT_CHECK_ENABLED = false;

    sandbox.state.currentUser = {
      id: 1,
      username: "admin",
      full_name: "Super Admin",
      role: "super_admin",
      permissions: sandbox.RBAC_ROLES.super_admin.permissions.slice()
    };
    sandbox.state.devices = [{
      mac: "AABBCCDDEEFF",
      anydesk_id: "123456789",
      iot_id: "14052",
      project: "Xa Test",
      software: "Radio 3.6",
      status: "online",
      last_seen: new Date().toISOString()
    }];
    sandbox.state.selectedMacs = new Set(["AABBCCDDEEFF"]);
    sandbox.state.iotStatusMap = {
      "14052": { cms_tab: "online", firmware: "RADIO.701" }
    };
    sandbox.document.getElementById("selFilterProject").value = "ALL";
    sandbox.document.getElementById("selFilterSoftware").value = "ALL";
    sandbox.document.getElementById("selFilterStatus").value = "ALL";
    sandbox.document.getElementById("txtCmsIotUser").value = "demo_user";
    sandbox.document.getElementById("txtCmsIotPass").value = "demo_pass";
    sandbox.document.getElementById("txtAddIot").value = "14052";

    await sandbox.loadCmsIotConfigStatus();
    await sandbox.saveCmsIotConfig();
    assert.equal(await sandbox.fetchCmsIotStatusesOnDemand(["14052"], true), null);
    await sandbox.checkSingleIotStatus("14052");
    await sandbox.checkSelectedIotStatuses();
    await sandbox.lookupSingleIotInModal();

    assert.equal(fetchCalls.length, 0, "Frontend must make 0 fetch() calls while disabled");
    assert.equal(sandbox.state.cmsIotConfigured, false);
    assert.ok(toasts.some(t => t.isError && t.msg.includes("tạm tắt")));

    sandbox.renderDeviceTable();
    const tableHtml = elements["deviceTableBody"].innerHTML;
    assert.ok(!tableHtml.includes('data-action="check-iot"'), "Check IoT row button must be hidden while disabled");
    assert.ok(!tableHtml.includes("iot-status-trigger"), "Inline IoT status badge must be hidden while disabled");
    assert.ok(tableHtml.includes('data-action="edit-iot"'), "Edit IoT button must remain available");

    sandbox.syncCmsIotUiAvailability();
    assert.equal(elements["btnCheckSelectedIot"].hidden, true);
    assert.equal(elements["btnCheckSelectedIot"].disabled, true);
    assert.equal(elements["btnAddLookupCms"].hidden, true);
    assert.equal(elements["btnAddLookupCms"].disabled, true);
    assert.equal(elements["txtCmsIotUser"].disabled, true);
    assert.equal(elements["txtCmsIotPass"].disabled, true);
    assert.equal(elements["btnSaveCmsIot"].disabled, true);
    assert.equal(elements["cmsIotPausedNotice"].hidden, false);
    assert.equal(elements["lblCmsIotStatus"].textContent, "⏸️ Đang tạm tắt");
  }

  // 4. Static HTML defaults & cache-buster
  {
    const html = fs.readFileSync(INDEX_HTML_PATH, "utf8");
    assert.match(html, /id="cmsIotPausedNotice"[^>]*\bhidden\b/, "index.html must keep #cmsIotPausedNotice hidden by default");
    const btnCheckSelectedTag = html.match(/<button[^>]*id="btnCheckSelectedIot"[^>]*>/)?.[0] || "";
    const btnAddLookupTag = html.match(/<button[^>]*id="btnAddLookupCms"[^>]*>/)?.[0] || "";
    const txtUserTag = html.match(/<input[^>]*id="txtCmsIotUser"[^>]*>/)?.[0] || "";
    const txtPassTag = html.match(/<input[^>]*id="txtCmsIotPass"[^>]*>/)?.[0] || "";
    const btnSaveTag = html.match(/<button[^>]*id="btnSaveCmsIot"[^>]*>/)?.[0] || "";

    assert.ok(btnCheckSelectedTag && !/\b(hidden|disabled)\b/.test(btnCheckSelectedTag), "#btnCheckSelectedIot must be enabled and visible");
    assert.ok(btnAddLookupTag && !/\b(hidden|disabled)\b/.test(btnAddLookupTag), "#btnAddLookupCms must be enabled and visible");
    assert.ok(txtUserTag && !/\bdisabled\b/.test(txtUserTag), "#txtCmsIotUser must be enabled");
    assert.ok(txtPassTag && !/\bdisabled\b/.test(txtPassTag), "#txtCmsIotPass must be enabled");
    assert.ok(btnSaveTag && !/\bdisabled\b/.test(btnSaveTag), "#btnSaveCmsIot must be enabled");
    assert.ok(html.includes("app.js?v=20261223l"), "index.html must bump app.js cache-buster to 20261223l");
    assert.match(html, /app\.js\?v=20261223[a-z]/, "index.html must match /app\\.js\\?v=20261223[a-z]/");
  }

  console.log("✅ CMS IoT default-enabled & kill-switch guard tests passed");
}

testBackendCountRequestAndResolver();
testBackendHandleGetIotStatuses();
testFrontendInterpreterAndBadge();
testStylesCss();
await testFeatureFlagEnabledAndKillSwitchGuard();
console.log("ALL CMS IOT STATUS TESTS PASSED");
