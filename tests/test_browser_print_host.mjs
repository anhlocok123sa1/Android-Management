import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { runWebAppInContext } from "./helpers/load_web_app.mjs";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/i, "$1")), "..");
const SQL_PATH = path.join(ROOT, "backend", "supabase_schema.sql");
const D11_JS_PATH = path.join(ROOT, "web", "d11_printer.js");
const INDEX_HTML_PATH = path.join(ROOT, "web", "index.html");

function testSupabasePrintQueueSchema() {
  const sql = fs.readFileSync(SQL_PATH, "utf8");

  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.print_hosts/i);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.print_jobs/i);
  assert.match(sql, /CHECK \(label_type IN \('box_15x40', 'anydesk_barcode', 'anydesk_only'\)\)/i);
  assert.match(sql, /ADD CONSTRAINT print_jobs_label_type_check/i);
  assert.match(sql, /CREATE INDEX IF NOT EXISTS idx_print_hosts_active_seen[\s\S]*WHERE is_active = TRUE/i);
  assert.match(sql, /CREATE INDEX IF NOT EXISTS idx_print_jobs_pending_created[\s\S]*WHERE status = 'pending'/i);
  assert.match(sql, /CREATE INDEX IF NOT EXISTS idx_print_jobs_status_claimed[\s\S]*WHERE status = 'printing'/i);
  assert.match(sql, /ALTER TABLE public\.print_hosts\s+ENABLE ROW LEVEL SECURITY/i);
  assert.match(sql, /ALTER TABLE public\.print_jobs\s+ENABLE ROW LEVEL SECURITY/i);

  assert.match(sql, /IF v_action = 'print_host_heartbeat'[\s\S]*sgl_actor_has_perm\(v_actor, 'devices\.print_host'\)/);
  assert.match(sql, /IF v_action = 'print_host_heartbeat'[\s\S]*FOR UPDATE SKIP LOCKED/);
  assert.match(sql, /IF v_action = 'print_host_offline'[\s\S]*sgl_actor_has_perm\(v_actor, 'devices\.print_host'\)/);
  assert.match(sql, /IF v_action = 'get_print_host_status'[\s\S]*sgl_actor_has_perm\(v_actor, 'devices\.print'\)/);
  assert.match(sql, /IF v_action = 'enqueue_print_job'[\s\S]*'NO_PRINT_HOST'/);
  assert.match(sql, /IF v_action = 'enqueue_print_job'[\s\S]*'anydesk_barcode'/);
  assert.match(sql, /IF v_action = 'enqueue_print_job'[\s\S]*extensions\.gen_random_bytes\(3\)/);
  assert.match(sql, /IF v_action = 'complete_print_job'[\s\S]*sgl_actor_has_perm\(v_actor, 'devices\.print_host'\)/);
  assert.match(sql, /IF v_action = 'get_print_job_status'/);
  assert.match(sql, /interval '10 minutes'/i);
  assert.match(sql, /interval '45 seconds'/i);
  assert.match(sql, /interval '75 seconds'/i);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.sgl_cleanup_stale_print_jobs\(\) FROM PUBLIC, anon, authenticated;/);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.sgl_get_online_print_hosts\(\) FROM PUBLIC, anon, authenticated;/);

  console.log("✅ Supabase print queue schema & RPC rules passed");
}

function testHtmlStructure() {
  const html = fs.readFileSync(INDEX_HTML_PATH, "utf8");
  const d11Match = html.match(/src="d11_printer\.js(?:\?v=[^"]+)?"/);
  const appMatch = html.match(/src="app\.js(?:\?v=[^"]+)?"/);
  assert.ok(d11Match && appMatch && appMatch.index > d11Match.index, "index.html phải nạp d11_printer.js trước app.js");

  for (const id of [
    "btnSidebarPrinterHost",
    "badgeSidebarPrintHost",
    "btnStartSerialHost",
    "btnStartBleHost",
    "btnStopBrowserHost",
    "btnTestBrowserPrint",
    "selPrintLabelTemplate",
    "listPrintQueueRecent",
    "detailsUsbPrinterHost",
    "lblModalPrinterLocalStatus",
    "txtModalPrinterHostUrl",
    "btnSubmitPrinterHost"
  ]) {
    assert.ok(html.includes(`id="${id}"`), `index.html phải có phần tử #${id}`);
  }

  assert.ok(!/<summary>(?:(?!<\/summary>)[\s\S])*?<h[1-6]/i.test(html), "Không được đặt thẻ heading bên trong <summary>");
  assert.match(html, /value="auto"/);
  assert.match(html, /value="anydesk_barcode"/);
  assert.match(html, /value="box_15x40"/);
  assert.match(html, /id="btnIotSerialPrintBarcode"[^>]*data-perm="devices\.print"/);
  assert.match(html, /id="btnEditPrintIotBarcode"[^>]*data-perm="devices\.print"/);
  assert.match(html, /id="btnPrintStandaloneIotBarcode"[^>]*data-perm="devices\.print"/);
  console.log("✅ HTML structure & fallback ID preservation passed");
}

async function testD11PrinterModule() {
  const d11 = require(D11_JS_PATH);

  // 1. Code 128 encoding
  const c1 = d11.encodeCode128("1233589246");
  assert.equal(c1.totalModules, 90);
  assert.equal(c1.codes[0], 105);

  const c2 = d11.encodeCode128("123456789");
  assert.equal(c2.totalModules, 101);
  assert.ok(c2.codes.includes(100), "Phải chuyển Code C -> Code B cho chữ số lẻ cuối");

  const c3 = d11.encodeCode128("SGL-01");
  assert.equal(c3.codes[0], 104);
  assert.equal(c3.totalModules, 101);

  // 2. Raster packing & -90 deg rotation (4 corners)
  const gray = new Uint8Array(320 * 96).fill(255);
  // Top-left (srcX=0, srcY=0) -> rotates -90 to (outX=95, outY=0): row 0, last byte 11, bit 0 (0x01)
  gray[0 * 320 + 0] = 0;
  // Bottom-left (srcX=0, srcY=95) -> rotates -90 to (outX=0, outY=0): row 0, byte 0, bit 7 (0x80)
  gray[95 * 320 + 0] = 0;
  // Top-right (srcX=319, srcY=0) -> rotates -90 to (outX=95, outY=319): row 319, byte 11, bit 0 (0x01)
  gray[0 * 320 + 319] = 0;
  // Bottom-right (srcX=319, srcY=95) -> rotates -90 to (outX=0, outY=319): row 319, byte 0, bit 7 (0x80)
  gray[95 * 320 + 319] = 0;

  const pkt = d11.packGrayscaleToD11Raster(gray, 320, 96, 3);
  assert.equal(pkt.length, 3869);
  const expectedHeader = [
    0x10, 0xff, 0x10, 0x00, 0x03,
    0x10, 0xff, 0x84, 0x00,
    0x00, 0x00,
    0x10, 0xff, 0xfe, 0x01,
    0x1d, 0x76, 0x30, 0x00, 12, 0, 64, 1
  ];
  assert.deepEqual(Array.from(pkt.subarray(0, 23)), expectedHeader);
  assert.deepEqual(Array.from(pkt.subarray(3863, 3869)), [0x1d, 0x0c, 0x10, 0xff, 0xfe, 0x45]);

  // Row 0 starts at offset 23, row 319 starts at 23 + 319 * 12 = 3851
  assert.equal(pkt[23 + 0], 0x80);
  assert.equal(pkt[23 + 11], 0x01);
  assert.equal(pkt[3851 + 0], 0x80);
  assert.equal(pkt[3851 + 11], 0x01);

  // 3. Mock Canvas + Web Serial + Web BLE transport chunking & disconnect
  const serialWritten = [];
  let serialDisconnectFn = null;
  let serialClosed = false;
  const mockSerialPort = {
    writable: {
      getWriter: () => ({
        write: async (chunk) => { serialWritten.push(...chunk); },
        releaseLock: () => {}
      })
    },
    getInfo: () => ({}),
    open: async () => {},
    close: async () => { serialClosed = true; },
    addEventListener: (ev, fn) => { if (ev === "disconnect") serialDisconnectFn = fn; },
    removeEventListener: () => {}
  };

  let bleDisconnectFn = null;
  const bleWritten = [];
  let bleFirstWrite = true;
  const mockBleChar = {
    properties: { writeWithoutResponse: true, write: false },
    writeValueWithoutResponse: async (chunk) => {
      if (bleFirstWrite && chunk.length > 20) {
        bleFirstWrite = false;
        throw new Error("GATT operation failed: Value length exceeds MTU");
      }
      bleFirstWrite = false;
      bleWritten.push(...chunk);
    }
  };
  const mockBleDevice = {
    name: "D11_BCDA",
    gatt: {
      connected: true,
      connect: async () => ({
        getPrimaryService: async () => ({
          getCharacteristics: async () => [mockBleChar]
        })
      }),
      disconnect: () => { mockBleDevice.gatt.connected = false; }
    },
    addEventListener: (ev, fn) => { if (ev === "gattserverdisconnected") bleDisconnectFn = fn; },
    removeEventListener: () => {}
  };

  const drawnTexts = [];
  const drawnRects = [];
  const sandboxCtx = {
    console,
    Uint8Array,
    Promise,
    setTimeout,
    clearTimeout,
    Math,
    Number,
    String,
    Array,
    Error,
    navigator: {
      serial: { requestPort: async () => mockSerialPort },
      bluetooth: { requestDevice: async () => mockBleDevice }
    },
    document: {
      createElement: (tag) => {
        assert.equal(tag, "canvas");
        return {
          width: 0,
          height: 0,
          getContext: () => ({
            fillStyle: "#000",
            font: "",
            textAlign: "left",
            textBaseline: "top",
            fillRect: (x, y, w, h) => { drawnRects.push({ x, y, w, h }); },
            fillText: (txt, x, y) => { drawnTexts.push({ txt: String(txt), x, y }); },
            measureText: (txt) => ({ width: String(txt).length * 10 }),
            getImageData: () => ({ data: new Uint8ClampedArray(320 * 96 * 4).fill(255) })
          })
        };
      }
    }
  };
  vm.createContext(sandboxCtx);
  vm.runInContext(fs.readFileSync(D11_JS_PATH, "utf8"), sandboxCtx, { filename: "d11_printer.js" });
  const printer = sandboxCtx.SglD11Printer;

  let disconnectReason = "";
  const serialInfo = await printer.connectSerial((r) => { disconnectReason = r; });
  assert.equal(serialInfo.connected, true);
  assert.equal(serialInfo.transport, "serial");
  await printer.printLabel("1233589246", "11250", { density: 4 });
  assert.equal(serialWritten.length, 3869);
  assert.equal(serialWritten[4], 4);
  serialDisconnectFn();
  assert.ok(disconnectReason.includes("COM"));
  assert.equal(printer.isConnected(), false);

  mockBleDevice.gatt.connected = true;
  let bleDiscReason = "";
  const bleInfo = await printer.connectBle((r) => { bleDiscReason = r; });
  assert.equal(bleInfo.connected, true);
  assert.equal(bleInfo.transport, "ble");
  assert.ok(bleInfo.printerLabel.includes("D11_BCDA"));
  await printer.printLabel("1233589246", "11250", { density: 3 });
  assert.equal(bleWritten.length, 3869, "BLE MTU fallback về 20 bytes phải gửi đủ 3869 bytes");
  assert.equal(bleWritten[4], 3);
  bleDisconnectFn();
  assert.ok(bleDiscReason.includes("BLE"));
  assert.equal(printer.isConnected(), false);
  await printer.disconnect();
  assert.equal(serialClosed, false);

  // 4. anydesk_barcode draws barcode bars + AnyDesk text only (never "---") and packs to 3869 bytes
  drawnTexts.length = 0;
  drawnRects.length = 0;
  const barcodeOnlyPkt = printer.buildLabelPayload("1233589246", "", { labelType: "anydesk_barcode", density: 3 });
  assert.equal(barcodeOnlyPkt.length, 3869);
  assert.ok(drawnRects.length > 10, "anydesk_barcode phải vẽ các vạch mã vạch Code 128");
  assert.deepEqual(drawnTexts.map((t) => t.txt), ["1233589246"]);
  assert.ok(!drawnTexts.some((t) => t.txt.includes("---")), "anydesk_barcode không được vẽ placeholder '---'");

  // 5. iot_barcode draws Code 128 + formatted IoT caption (no double "IoT: IoT")
  drawnTexts.length = 0;
  drawnRects.length = 0;
  const iotPkt1 = printer.buildLabelPayload("10211", "10211", { labelType: "iot_barcode", density: 3 });
  assert.equal(iotPkt1.length, 3869);
  assert.ok(drawnRects.length > 10, "iot_barcode phải vẽ các vạch mã vạch Code 128");
  assert.deepEqual(drawnTexts.map((t) => t.txt), ["IoT: 10211"]);

  drawnTexts.length = 0;
  drawnRects.length = 0;
  const iotPkt2 = printer.buildLabelPayload("IOT-9988", "IOT-9988", { labelType: "iot_barcode", density: 3 });
  assert.equal(iotPkt2.length, 3869);
  assert.ok(drawnRects.length > 10);
  assert.deepEqual(drawnTexts.map((t) => t.txt), ["IOT-9988"]);

  console.log("✅ d11_printer.js Code128, raster packing, Serial & BLE tests passed");
}

function loadAppWithMockPrinter(fetchImpl) {
  const localMap = {};
  const sessionMap = {};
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
        classList: {
          _set: new Set(),
          add: function (c) { this._set.add(c); },
          remove: function (c) { this._set.delete(c); },
          toggle: function (c, force) { force ? this._set.add(c) : this._set.delete(c); },
          contains: function (c) { return this._set.has(c); }
        },
        setAttribute: () => {},
        removeAttribute: () => {},
        querySelector: () => null,
        querySelectorAll: () => []
      };
    }
    return elements[id];
  };

  let directPrinted = [];
  let printerConnected = false;
  const mockPrinter = {
    isSerialSupported: () => true,
    isBleSupported: () => true,
    isConnected: () => printerConnected,
    connectSerial: async () => {
      printerConnected = true;
      return { connected: true, transport: "serial", printerLabel: "AiYin D11S (Bluetooth COM)" };
    },
    connectBle: async () => {
      printerConnected = true;
      return { connected: true, transport: "ble", printerLabel: "D11_BCDA (BLE)" };
    },
    disconnect: async () => { printerConnected = false; },
    printLabel: async (ad, iot, opts) => {
      directPrinted.push({ ad, iot, opts });
      return { ok: true, bytes: 3869 };
    }
  };

  const toasts = [];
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
    SglD11Printer: mockPrinter,
    prompt: () => null,
    confirm: () => true,
    fetch: fetchImpl,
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
    navigator: { userAgent: "Mozilla/5.0 (Windows NT 10.0)" }
  };

  vm.createContext(sandbox);
  runWebAppInContext(ROOT, sandbox);
  sandbox.showToast = (msg, isError) => toasts.push({ msg, isError: !!isError });
  sandbox.state = vm.runInContext("state", sandbox);

  return {
    sandbox,
    elements,
    toasts,
    directPrinted,
    setPrinterConnected: (val) => { printerConnected = val; }
  };
}

async function testFrontendPrintRoutingAndHost() {
  const rpcCalls = [];
  let queueMode = "done";
  let failLocal8080 = false;
  const { sandbox, elements, toasts, directPrinted, setPrinterConnected } = loadAppWithMockPrinter(async (url, opts) => {
    const body = JSON.parse((opts && opts.body) || "{}");
    const payload = body.payload || body;
    rpcCalls.push({ url, payload });

    if (String(url).includes("dead-tunnel.trycloudflare.com")) {
      throw new TypeError("Failed to fetch");
    }
    if (String(url).includes("127.0.0.1:8080") && failLocal8080) {
      throw new TypeError("Connection refused");
    }
    if (payload.action === "get_templates") {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          status: "ok",
          templates: [{
            template_name: "sgl_printer_config",
            steps_json: JSON.stringify([{ action: "printer_server", params: { url: "https://fresh-tunnel.trycloudflare.com" } }])
          }]
        })
      };
    }

    if (payload.action === "print_host_heartbeat") {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          status: "ok",
          pending_count: 0,
          online_hosts: [{ host_id: payload.host_id, host_name: payload.host_name, transport: payload.transport }],
          job: null
        })
      };
    }
    if (payload.action === "print_host_offline") {
      return { ok: true, status: 200, text: async () => JSON.stringify({ status: "ok" }) };
    }
    if (payload.action === "get_print_host_status") {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ status: "ok", has_online_host: false, online_hosts: [], recent_jobs: [] })
      };
    }
    if (payload.action === "enqueue_print_job") {
      if (queueMode === "no_host") {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ status: "error", code: "NO_PRINT_HOST", message: "No online host" })
        };
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          status: "ok",
          job_id: "PRT_TEST_1",
          job_ids: ["PRT_TEST_1"],
          online_hosts: [{ host_name: "May kho 1", owner_username: "kythuat01" }]
        })
      };
    }
    if (payload.action === "get_print_job_status") {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          status: "ok",
          jobs: [{
            job_id: "PRT_TEST_1",
            anydesk_id: "1233589246",
            status: queueMode === "failed" ? "failed" : "done",
            claimed_by_user: "kythuat01",
            error_message: queueMode === "failed" ? "Het giay" : ""
          }]
        })
      };
    }
    if (payload.action === "issue_print_ticket") {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          status: "ok",
          print_ticket: "sgl_prtk_mock_test_ticket",
          expires_in_seconds: 90
        })
      };
    }
    if (String(url).endsWith("/api/print_label")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ status: "ok" })
      };
    }
    return { ok: true, status: 200, text: async () => JSON.stringify({ status: "ok" }) };
  });

  // 1. Viewer không có quyền devices.print_host bị chặn
  sandbox.state.currentUser = { id: 3, username: "viewer1", role: "viewer", permissions: ["devices.view", "devices.print"] };
  assert.equal(await sandbox.startBrowserPrintHost("serial"), false);
  assert.ok(toasts.some(t => t.isError && t.msg.includes("chưa được cấp quyền")));

  // 2. Technician bật Browser Print Host & in trực tiếp (Priority 1)
  toasts.length = 0;
  rpcCalls.length = 0;
  sandbox.state.currentUser = {
    id: 2,
    username: "kythuat01",
    role: "technician",
    permissions: sandbox.computeEffectivePermissions("technician", [], [])
  };
  sandbox.saveStoredAuthSession({
    mode: "supabase_rbac",
    token: "sgl_sess_print_host",
    user: sandbox.state.currentUser,
    expiresAt: Date.now() + 60000
  }, true);

  sandbox.document.getElementById("txtBrowserHostName").value = "May Bluetooth Kho";
  sandbox.document.getElementById("selBrowserPrintDensity").value = "4";
  const started = await sandbox.startBrowserPrintHost("serial");
  assert.equal(started, true);
  assert.equal(sandbox.state.browserPrintHost.active, true);
  assert.equal(elements["badgeSidebarPrintHost"].hidden, false);

  const okDirect = await sandbox.printDeviceLabel("1233589246", "11250");
  assert.equal(okDirect, true);
  assert.equal(directPrinted.length, 1);
  assert.equal(directPrinted[0].ad, "1233589246");
  assert.equal(directPrinted[0].iot, "11250");
  assert.equal(directPrinted[0].opts.density, 4);
  assert.ok(!rpcCalls.some(c => c.payload.action === "enqueue_print_job"), "Khi máy này là Host phải in trực tiếp, không đẩy hàng đợi");

  // 3. Logout phải gửi print_host_offline với token TRƯỚC khi xóa session
  rpcCalls.length = 0;
  sandbox.handleLogout();
  const offlineCall = rpcCalls.find(c => c.payload.action === "print_host_offline");
  assert.ok(offlineCall, "handleLogout phải gửi print_host_offline");
  assert.equal(offlineCall.payload.auth_token, "sgl_sess_print_host");
  assert.equal(sandbox.state.browserPrintHost.active, false);
  assert.equal(elements["badgeSidebarPrintHost"].hidden, true);

  // 4. Priority 2: Máy khác (không bật Host) đẩy lệnh qua Supabase Print Queue
  sandbox.state.currentUser = {
    id: 2,
    username: "kythuat02",
    role: "technician",
    permissions: sandbox.computeEffectivePermissions("technician", [], [])
  };
  sandbox.saveStoredAuthSession({
    mode: "supabase_rbac",
    token: "sgl_sess_client",
    user: sandbox.state.currentUser,
    expiresAt: Date.now() + 60000
  }, true);

  queueMode = "done";
  rpcCalls.length = 0;
  const okQueued = await sandbox.printDeviceLabel("1233589246", "11250");
  assert.equal(okQueued, true);
  assert.ok(rpcCalls.some(c => c.payload.action === "enqueue_print_job"));
  assert.ok(rpcCalls.some(c => c.payload.action === "get_print_job_status"));

  queueMode = "failed";
  const okFailed = await sandbox.printDeviceLabel("1233589246", "11250");
  assert.equal(okFailed, false);
  assert.ok(toasts.some(t => t.isError && t.msg.includes("Het giay")));

  // 5. Priority 3: NO_PRINT_HOST fallback sang 127.0.0.1:8080
  queueMode = "no_host";
  rpcCalls.length = 0;
  const okFallback = await sandbox.printDeviceLabel("1233589246", "11250");
  assert.equal(okFallback, true);
  assert.ok(rpcCalls.some(c => String(c.url).includes("127.0.0.1:8080/api/print_label")));

  // 6. Priority 1.5: Đang mở trên localhost (CHAY_WEB_QUAN_LY.bat) ưu tiên in USB trực tiếp /api/print_label
  queueMode = "done";
  rpcCalls.length = 0;
  sandbox.window.location.hostname = "127.0.0.1";
  const okLocalUsb = await sandbox.printDeviceLabel("1233589246", "11250");
  sandbox.window.location.hostname = "example.github.io";
  assert.equal(okLocalUsb, true);
  assert.ok(rpcCalls.some(c => String(c.url) === "/api/print_label"));
  assert.ok(!rpcCalls.some(c => c.payload.action === "enqueue_print_job"), "Mở trên localhost phải ưu tiên USB cục bộ trước hàng đợi Cloud");

  // 7. Trạng thái hiển thị khi có Host USB qua Cloudflare Tunnel & openPrinterHostModal / closeModal
  sandbox.state.browserPrintHost.onlineHosts = [];
  sandbox.state.browserPrintHost.localUsbRunning = false;
  sandbox.state.printServerUrl = "https://usb-demo.trycloudflare.com";
  sandbox.openPrinterHostModal();
  assert.equal(sandbox.document.getElementById("modalPrinterHost").classList.contains("open"), true);
  assert.ok(sandbox.document.getElementById("lblCloudPrintHostSummary").textContent.includes("Host USB"));
  sandbox.closeModal("modalPrinterHost");
  assert.equal(sandbox.document.getElementById("modalPrinterHost").classList.contains("open"), false);

  // 8. Tự hồi phục khi link Cloudflare Tunnel cũ chết -> lấy link mới từ Cloud & thử lại
  queueMode = "no_host";
  failLocal8080 = true;
  rpcCalls.length = 0;
  sandbox.state.printServerUrl = "https://dead-tunnel.trycloudflare.com";
  const okAutoHeal = await sandbox.printDeviceLabel("1233589246", "11250");
  failLocal8080 = false;
  assert.equal(okAutoHeal, true);
  assert.equal(sandbox.state.printServerUrl, "https://fresh-tunnel.trycloudflare.com");
  assert.ok(rpcCalls.some(c => String(c.url).includes("fresh-tunnel.trycloudflare.com/api/print_label")));

  // 9. Mẫu in anydesk_barcode: không hỏi IoT, gửi label_type='anydesk_barcode' trên direct host, local USB & Supabase queue
  let promptOpened = false;
  sandbox.openInputPromptModal = async () => {
    promptOpened = true;
    return "";
  };
  sandbox.onPrintLabelTemplateChange("anydesk_barcode");
  directPrinted.length = 0;
  sandbox.state.browserPrintHost.active = true;
  sandbox.state.browserPrintHost.transport = "serial";
  setPrinterConnected(true);
  const okDirectNoIot = await sandbox.printDeviceLabel("1233589246", "");
  assert.equal(okDirectNoIot, true);
  assert.equal(promptOpened, false, "Chế độ anydesk_barcode không được mở popup hỏi IoT");
  assert.equal(directPrinted[0].iot, "");
  assert.equal(directPrinted[0].opts.labelType, "anydesk_barcode");
  sandbox.state.browserPrintHost.active = false;
  setPrinterConnected(false);

  // Local USB
  rpcCalls.length = 0;
  sandbox.window.location.hostname = "127.0.0.1";
  const okLocalNoIot = await sandbox.printDeviceLabel("1233589246", "");
  sandbox.window.location.hostname = "example.github.io";
  assert.equal(okLocalNoIot, true);
  const localPrintCall = rpcCalls.find(c => String(c.url) === "/api/print_label");
  assert.equal(localPrintCall.payload.label_type, "anydesk_barcode");
  assert.equal(localPrintCall.payload.iot_id, "");

  // Supabase queue single
  queueMode = "done";
  rpcCalls.length = 0;
  const okQueueNoIot = await sandbox.printDeviceLabel("1233589246", "");
  assert.equal(okQueueNoIot, true);
  const enqSingle = rpcCalls.find(c => c.payload.action === "enqueue_print_job");
  assert.equal(enqSingle.payload.label_type, "anydesk_barcode");
  assert.equal(enqSingle.payload.iot_id, "");

  // 10. Chế độ auto: in hàng loạt tự tách anydesk_barcode (không IoT) và box_15x40 (có IoT); in lẻ bỏ trống prompt tự chọn anydesk_barcode
  sandbox.onPrintLabelTemplateChange("auto");
  sandbox.state.devices = [
    { mac: "AA0000000001", anydesk_id: "111222333", iot_id: "" },
    { mac: "AA0000000002", anydesk_id: "444555666", iot_id: "12345" }
  ];
  sandbox.state.selectedMacs = new Set(["AA0000000001", "AA0000000002"]);
  rpcCalls.length = 0;
  await sandbox.printSelectedDevices();
  const enqBatch = rpcCalls.find(c => c.payload.action === "enqueue_print_job");
  assert.deepEqual(enqBatch.payload.items, [
    { anydesk_id: "111222333", iot_id: "", label_type: "anydesk_barcode" },
    { anydesk_id: "444555666", iot_id: "12345", label_type: "box_15x40" }
  ]);

  promptOpened = false;
  rpcCalls.length = 0;
  const okAutoBlankPrompt = await sandbox.printDeviceLabel("777888999", "");
  assert.equal(okAutoBlankPrompt, true);
  assert.equal(promptOpened, false, "Chế độ auto với box lẻ không IoT phải in thẳng anydesk_barcode, không mở popup xác nhận");
  const enqAutoBlank = rpcCalls.find(c => c.payload.action === "enqueue_print_job");
  assert.equal(enqAutoBlank.payload.label_type, "anydesk_barcode");
  assert.equal(enqAutoBlank.payload.iot_id, "");

  // Chế độ box_15x40 (chủ động chọn mẫu chuẩn) với box không IoT vẫn mở popup nhập IoT
  sandbox.onPrintLabelTemplateChange("box_15x40");
  promptOpened = false;
  rpcCalls.length = 0;
  const okStandardPrompt = await sandbox.printDeviceLabel("777888999", "");
  assert.equal(okStandardPrompt, true);
  assert.equal(promptOpened, true, "Chế độ box_15x40 với box không IoT vẫn mở popup nhập IoT");

  // 11. In tem Mã IoT + Mã vạch: direct host (iot_barcode), local USB (iot_barcode), Supabase queue (anydesk_barcode + iot_id -> decode lại iot_barcode)
  directPrinted.length = 0;
  sandbox.state.browserPrintHost.active = true;
  sandbox.state.browserPrintHost.transport = "serial";
  setPrinterConnected(true);
  const okIotDirect = await sandbox.printIotBarcodeLabel("10211");
  assert.equal(okIotDirect, true);
  assert.equal(directPrinted[0].iot, "10211");
  assert.equal(directPrinted[0].opts.labelType, "iot_barcode");
  sandbox.state.browserPrintHost.active = false;
  setPrinterConnected(false);

  rpcCalls.length = 0;
  sandbox.window.location.hostname = "127.0.0.1";
  const okIotLocal = await sandbox.printIotBarcodeLabel("10211");
  sandbox.window.location.hostname = "example.github.io";
  assert.equal(okIotLocal, true);
  const localIotCall = rpcCalls.find(c => String(c.url) === "/api/print_label");
  assert.equal(localIotCall.payload.label_type, "iot_barcode");
  assert.equal(localIotCall.payload.iot_id, "10211");

  queueMode = "done";
  rpcCalls.length = 0;
  const okIotQueue = await sandbox.printIotBarcodeLabel("10211");
  assert.equal(okIotQueue, true);
  const enqIot = rpcCalls.find(c => c.payload.action === "enqueue_print_job");
  assert.equal(enqIot.payload.label_type, "anydesk_barcode");
  assert.equal(enqIot.payload.iot_id, "10211");
  assert.equal(enqIot.payload.anydesk_id, "10211");
  assert.equal(sandbox.resolveEffectivePrintJobLabelType("anydesk_barcode", "10211"), "iot_barcode");
  assert.equal(sandbox.resolveEffectivePrintJobLabelType("anydesk_barcode", ""), "anydesk_barcode");
  assert.equal(sandbox.resolveEffectivePrintJobLabelType("box_15x40", "10211"), "box_15x40");

  console.log("✅ Frontend Browser Print Host, USB coexistence & logout cleanup tests passed");
}

testSupabasePrintQueueSchema();
testHtmlStructure();
await testD11PrinterModule();
await testFrontendPrintRoutingAndHost();
