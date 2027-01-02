import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { readWebAppSource, runWebAppInContext } from "./helpers/load_web_app.mjs";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/i, "$1")), "..");

const anydesk = require(path.join(ROOT, "desktop", "src", "anydesk.js"));
const usbPrinter = require(path.join(ROOT, "desktop", "src", "usb-printer.js"));
const tunnelMod = require(path.join(ROOT, "desktop", "src", "tunnel.js"));
const compatMod = require(path.join(ROOT, "desktop", "src", "compat-server.js"));
const { createLocalBridge, createMemoryTokenStore } = require(path.join(ROOT, "desktop", "src", "local-bridge.js"));

function rawHttpRequest({ port, method = "GET", reqPath = "/", headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        method,
        path: reqPath,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json = null;
          try {
            json = JSON.parse(text);
          } catch (_) {}
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      }
    );
    req.on("error", reject);
    if (body !== null) {
      req.write(body);
    }
    req.end();
  });
}

function testAnydeskModule() {
  // sanitizeAnydeskId
  assert.equal(anydesk.sanitizeAnydeskId("123 456 789"), "123456789");
  assert.equal(anydesk.sanitizeAnydeskId("123-456-7890"), "1234567890");
  assert.equal(anydesk.sanitizeAnydeskId("Chưa có"), "");
  assert.equal(anydesk.sanitizeAnydeskId("KHONG_CO"), "");
  assert.equal(anydesk.sanitizeAnydeskId(""), "");
  assert.equal(anydesk.sanitizeAnydeskId("12345"), "");

  // findAnydeskExecutable across platforms
  assert.equal(
    anydesk.findAnydeskExecutable({
      platform: "win32",
      env: { "ProgramFiles(x86)": "C:\\Program Files (x86)" },
      existsSync: (p) => p === "C:\\Program Files (x86)\\AnyDesk\\AnyDesk.exe",
      spawnSync: () => ({ status: 1, stdout: "" }),
    }),
    "C:\\Program Files (x86)\\AnyDesk\\AnyDesk.exe"
  );
  assert.equal(
    anydesk.findAnydeskExecutable({
      platform: "darwin",
      env: { HOME: "/Users/test" },
      existsSync: (p) => p === "/Applications/AnyDesk.app/Contents/MacOS/AnyDesk",
      spawnSync: () => ({ status: 1, stdout: "" }),
    }),
    "/Applications/AnyDesk.app/Contents/MacOS/AnyDesk"
  );
  assert.equal(
    anydesk.findAnydeskExecutable({
      platform: "linux",
      env: {},
      existsSync: (p) => p === "/usr/bin/anydesk",
      spawnSync: () => ({ status: 1, stdout: "" }),
    }),
    "/usr/bin/anydesk"
  );
  assert.equal(
    anydesk.findAnydeskExecutable({
      platform: "linux",
      env: {},
      existsSync: () => false,
      spawnSync: () => ({ status: 0, stdout: "/opt/anydesk/anydesk\n" }),
    }),
    "/opt/anydesk/anydesk"
  );

  // openAnydeskSession: invalid ID
  const invalidRes = anydesk.openAnydeskSession("Chưa có", "secret");
  assert.equal(invalidRes.ok, false);
  assert.equal(invalidRes.mode, "invalid");

  // openAnydeskSession: CLI spawn + stdin password + clipboard
  let copiedPass = "";
  let writtenStdin = "";
  let stdinEnded = false;
  let unrefCalled = false;
  let spawnedArgs = null;

  const mockProc = new EventEmitter();
  mockProc.stdin = {
    on() {},
    write(chunk) {
      writtenStdin += String(chunk);
    },
    end() {
      stdinEnded = true;
    },
  };
  mockProc.unref = () => {
    unrefCalled = true;
  };

  const cliRes = anydesk.openAnydeskSession("123 456 789", "sgl_pass_test", {
    platform: "win32",
    env: { "ProgramFiles(x86)": "C:\\Program Files (x86)" },
    existsSync: (p) => p === "C:\\Program Files (x86)\\AnyDesk\\AnyDesk.exe",
    spawnSync: () => ({ status: 1, stdout: "" }),
    copyClipboard: (txt) => {
      copiedPass = txt;
    },
    spawn: (exe, args) => {
      spawnedArgs = { exe, args };
      return mockProc;
    },
  });
  assert.equal(cliRes.ok, true);
  assert.equal(cliRes.mode, "cli");
  assert.equal(copiedPass, "sgl_pass_test");
  assert.deepEqual(spawnedArgs, {
    exe: "C:\\Program Files (x86)\\AnyDesk\\AnyDesk.exe",
    args: ["123456789", "--with-password"],
  });
  assert.equal(writtenStdin, "sgl_pass_test\r\n");
  assert.equal(stdinEnded, true);
  assert.equal(unrefCalled, true);

  // openAnydeskSession: URI fallback when executable missing
  let openedUrl = "";
  const uriRes = anydesk.openAnydeskSession("987654321", "pw2", {
    platform: "linux",
    env: {},
    existsSync: () => false,
    spawnSync: () => ({ status: 1, stdout: "" }),
    openExternal: (u) => {
      openedUrl = u;
    },
  });
  assert.equal(uriRes.ok, true);
  assert.equal(uriRes.mode, "uri");
  assert.equal(openedUrl, "anydesk:987654321");

  console.log("✅ desktop/src/anydesk.js tests passed");
}

async function testUsbPrinterModule() {
  assert.equal(usbPrinter.isValidPrinterName("AiYin_D11"), true);
  assert.equal(usbPrinter.isValidPrinterName("D11 Thermal Printer 2"), true);
  assert.equal(usbPrinter.isValidPrinterName("AiYin; calc"), false);
  assert.equal(usbPrinter.isValidPrinterName("AiYin & whoami"), false);
  assert.equal(usbPrinter.isValidPrinterName("$(evil)"), false);
  assert.equal(usbPrinter.isValidPrinterName('AiYin"'), false);
  assert.equal(usbPrinter.isValidPrinterName("AiYin|cat"), false);

  const mockPrintRes = await usbPrinter.handleDesktopPrintLabel(
    { anydesk_id: "123456789", iot_id: "11250" },
    { env: { SGL_MOCK_PRINT: "1" } }
  );
  assert.equal(mockPrintRes.ok, true);
  assert.match(mockPrintRes.message, /MOCK/i);

  const noUsbRes = await usbPrinter.handleDesktopPrintLabel(
    { anydesk_id: "123456789", iot_id: "11250" },
    {
      env: {},
      usbDetector: () => ({ available: false, mode: "none", printerName: "AiYin_D11" }),
      legacyProbe: async () => null,
    }
  );
  assert.equal(noUsbRes.ok, false);
  assert.equal(noUsbRes.code, "NO_LOCAL_USB_PRINTER");

  console.log("✅ desktop/src/usb-printer.js tests passed");
}

async function testLocalBridgeModule() {
  const tokenStore = createMemoryTokenStore();
  let mockUsbAvailable = false;
  let mockPrintEnv = {};

  const bridge = createLocalBridge({
    webDir: path.join(ROOT, "web"),
    preferredPort: 0,
    appVersion: "1.0.0-test",
    tokenStore,
    rpcPost: async (payload) => {
      if (payload.action === "verify_auth") {
        if (payload.auth_token === "sgl_sess_valid_host") {
          return { status: "ok", user: { role: "technician", permissions: ["devices.print_host"] } };
        }
        if (payload.auth_token === "no_perm_tok") {
          return { status: "ok", user: { role: "viewer", permissions: ["devices.view"] } };
        }
        return { status: "error", message: "Invalid" };
      }
      return { status: "ok" };
    },
    usbDetector: () => ({ available: mockUsbAvailable, mode: mockUsbAvailable ? "mock" : "none", printerName: "AiYin_D11" }),
    legacyProbe: async () => null,
    anydeskFinder: () => "/usr/bin/anydesk",
    anydeskRunner: async (adId) => ({ ok: true, message: `MOCK_OPEN_${adId}` }),
    printerHandler: (data) =>
      usbPrinter.handleDesktopPrintLabel(data, {
        env: mockPrintEnv,
        usbDetector: () => ({ available: mockUsbAvailable, mode: "none", printerName: "AiYin_D11" }),
        legacyProbe: async () => null,
      }),
  });

  const { port } = await bridge.start();
  try {
    // 1. Static index.html
    const indexRes = await rawHttpRequest({ port, reqPath: "/" });
    assert.equal(indexRes.status, 200);
    assert.ok(indexRes.text.includes("loginGate"));

    // 2. Path traversal blocked
    const trav1 = await rawHttpRequest({ port, reqPath: "/../web_server.py" });
    assert.ok(trav1.status === 403 || trav1.status === 404, `Expected 403/404, got ${trav1.status}`);
    const trav2 = await rawHttpRequest({ port, reqPath: "/%2e%2e%2fweb_server.py" });
    assert.ok(trav2.status === 403 || trav2.status === 404, `Expected 403/404, got ${trav2.status}`);

    // 3. Untrusted Origin rejected
    const badOrigin = await rawHttpRequest({
      port,
      reqPath: "/api/desktop_info",
      headers: { Origin: "https://evil.example" },
    });
    assert.equal(badOrigin.status, 403);

    // 4. Proxy header rejected
    const proxyRes = await rawHttpRequest({
      port,
      reqPath: "/api/desktop_info",
      headers: { "X-Forwarded-For": "8.8.8.8" },
    });
    assert.equal(proxyRes.status, 403);

    // 5. GET /api/desktop_info & /api/tunnel_info
    const desktopInfo = await rawHttpRequest({ port, reqPath: "/api/desktop_info" });
    assert.equal(desktopInfo.status, 200);
    assert.equal(desktopInfo.json.desktop, true);
    assert.equal(desktopInfo.json.local_usb_available, false);
    assert.equal(desktopInfo.json.has_anydesk, true);

    const tunnelInfo = await rawHttpRequest({ port, reqPath: "/api/tunnel_info" });
    assert.equal(tunnelInfo.status, 200);
    assert.equal(tunnelInfo.json.desktop_mode, true);
    assert.equal(tunnelInfo.json.local_usb_available, false);

    // 6. Oversized body -> 413
    const hugeBody = "x".repeat(70000);
    const bigRes = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/print_label",
      headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(hugeBody) },
      body: hugeBody,
    });
    assert.equal(bigRes.status, 413);

    // 7. Invalid JSON -> 400
    const badJsonBody = "{not-json";
    const badJsonRes = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/print_label",
      headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(badJsonBody) },
      body: badJsonBody,
    });
    assert.equal(badJsonRes.status, 400);

    // 8. Token sync enforces overwrite verification & preserves sgl_svc_ over sgl_sess_
    const svcBody = JSON.stringify({ auth_token: "sgl_svc_keep_me", webhook_url: "https://example.com" });
    const svcRes = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/sync_admin_token",
      headers: { "Content-Type": "text/plain;charset=utf-8", "Content-Length": Buffer.byteLength(svcBody) },
      body: svcBody,
    });
    assert.equal(svcRes.status, 200);
    assert.equal(svcRes.json.token_mode, "service");

    const badOverwriteBody = JSON.stringify({ auth_token: "bad_tok" });
    const badOverwriteRes = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/sync_admin_token",
      headers: { "Content-Type": "text/plain;charset=utf-8", "Content-Length": Buffer.byteLength(badOverwriteBody) },
      body: badOverwriteBody,
    });
    assert.equal(badOverwriteRes.status, 401);
    assert.equal(tokenStore.load().auth_token, "sgl_svc_keep_me");

    const noPermOverwriteBody = JSON.stringify({ auth_token: "no_perm_tok" });
    const noPermOverwriteRes = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/sync_admin_token",
      headers: { "Content-Type": "text/plain;charset=utf-8", "Content-Length": Buffer.byteLength(noPermOverwriteBody) },
      body: noPermOverwriteBody,
    });
    assert.equal(noPermOverwriteRes.status, 403);
    assert.equal(tokenStore.load().auth_token, "sgl_svc_keep_me");

    const sessBody = JSON.stringify({ auth_token: "sgl_sess_valid_host" });
    const sessRes = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/sync_admin_token",
      headers: { "Content-Type": "text/plain;charset=utf-8", "Content-Length": Buffer.byteLength(sessBody) },
      body: sessBody,
    });
    assert.equal(sessRes.status, 200);
    assert.equal(sessRes.json.token_mode, "service");
    assert.equal(tokenStore.load().auth_token, "sgl_svc_keep_me");

    // 9. POST /api/open_anydesk
    const adBody = JSON.stringify({ anydesk_id: "123456789", password: "secret" });
    const adRes = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/open_anydesk",
      headers: { "Content-Type": "text/plain;charset=utf-8", "Content-Length": Buffer.byteLength(adBody) },
      body: adBody,
    });
    assert.equal(adRes.status, 200);
    assert.equal(adRes.json.status, "ok");
    assert.equal(adRes.json.message, "MOCK_OPEN_123456789");

    // 10. POST /api/print_label returns NO_LOCAL_USB_PRINTER when no USB
    const prBody = JSON.stringify({ anydesk_id: "123456789", iot_id: "11250" });
    const prNoUsb = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/print_label",
      headers: { "Content-Type": "text/plain;charset=utf-8", "Content-Length": Buffer.byteLength(prBody) },
      body: prBody,
    });
    assert.equal(prNoUsb.status, 200);
    assert.equal(prNoUsb.json.status, "error");
    assert.equal(prNoUsb.json.code, "NO_LOCAL_USB_PRINTER");

    // 11. POST /api/print_label succeeds with SGL_MOCK_PRINT=1
    mockPrintEnv = { SGL_MOCK_PRINT: "1" };
    mockUsbAvailable = true;
    const prOk = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/print_label",
      headers: { "Content-Type": "text/plain;charset=utf-8", "Content-Length": Buffer.byteLength(prBody) },
      body: prBody,
    });
    assert.equal(prOk.status, 200);
    assert.equal(prOk.json.status, "ok");
  } finally {
    await bridge.stop();
  }

  console.log("✅ desktop/src/local-bridge.js security & API tests passed");
}

async function testWebAppDesktopCompatibility() {
  const appCode = readWebAppSource(ROOT);
  const indexHtml = fs.readFileSync(path.join(ROOT, "web", "index.html"), "utf8");

  assert.ok(indexHtml.includes('id="modalInputPrompt"'), "web/index.html must include #modalInputPrompt");
  assert.ok(appCode.includes("function openInputPromptModal("), "web/app.js must define openInputPromptModal");

  // Confirm printDeviceLabel no longer calls blocking prompt(...) directly
  const fnMatch = appCode.match(/async function printDeviceLabel\([\s\S]*?\n\}/);
  assert.ok(fnMatch, "printDeviceLabel must exist");
  assert.ok(!/\bprompt\s*\(/.test(fnMatch[0]), "printDeviceLabel must use openInputPromptModal instead of raw prompt()");

  // Run VM test verifying NO_LOCAL_USB_PRINTER falls through to enqueue_print_job
  let usbAvailable = true;
  const toasts = [];
  const store = new Map();
  const rpcCalls = [];
  const noopEl = () => ({
    textContent: "",
    value: "",
    innerHTML: "",
    hidden: false,
    disabled: false,
    checked: false,
    open: false,
    href: "",
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    addEventListener() {},
    removeEventListener() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    setAttribute() {},
    removeAttribute() {},
    focus() {},
    select() {},
    appendChild() {},
    showPopover() {},
    hidePopover() {},
  });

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
    navigator: { userAgent: "Electron Windows", clipboard: { writeText: async () => {} } },
    document: {
      hidden: false,
      body: noopEl(),
      documentElement: { style: {}, dataset: {} },
      getElementById: () => noopEl(),
      querySelector: () => noopEl(),
      querySelectorAll: () => [],
      addEventListener() {},
      removeEventListener() {},
    },
    window: {
      location: { hostname: "127.0.0.1", origin: "http://127.0.0.1:18480", search: "", href: "" },
      sglDesktop: { isDesktop: true, setPrintHostActive() {} },
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
      addEventListener() {},
    },
    prompt: () => null,
    confirm: () => true,
    alert() {},
    fetch: async (url, init) => {
      const u = String(url);
      if (u === "/api/print_label") {
        rpcCalls.push({ url: u });
        return {
          ok: true,
          status: 200,
          json: async () => ({ status: "error", code: "NO_LOCAL_USB_PRINTER", message: "No local USB" }),
        };
      }
      const parsed = init && init.body ? JSON.parse(init.body) : {};
      const payload = parsed.payload || parsed;
      rpcCalls.push({ url: u, action: payload.action });
      if (payload.action === "enqueue_print_job") {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            status: "ok",
            job_id: "PRT_DESK_1",
            job_ids: ["PRT_DESK_1"],
            online_hosts: [{ host_name: "May xuong", owner_username: "kythuat01" }],
          }),
        };
      }
      if (payload.action === "get_print_job_status") {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            status: "ok",
            jobs: [{ job_id: "PRT_DESK_1", status: "done", claimed_by_user: "kythuat01" }],
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ status: "ok" }),
      };
    },
  };
  sandbox.document.getElementById = () => null;
  vm.createContext(sandbox);
  runWebAppInContext(ROOT, sandbox);
  sandbox.showToast = (msg, isError) => toasts.push({ msg, isError: Boolean(isError) });
  sandbox.state = vm.runInContext("state", sandbox);

  sandbox.state.currentUser = {
    id: 2,
    username: "kythuat01",
    role: "technician",
    permissions: sandbox.computeEffectivePermissions("technician", [], []),
  };
  sandbox.saveStoredAuthSession(
    {
      mode: "supabase_rbac",
      token: "sgl_sess_desktop",
      user: sandbox.state.currentUser,
      expiresAt: Date.now() + 60000,
    },
    true
  );

  const ok = await sandbox.printDeviceLabel("123456789", "11250");
  assert.equal(ok, true);
  assert.ok(rpcCalls.some((c) => c.url === "/api/print_label"), "Must probe local desktop /api/print_label first");
  assert.ok(rpcCalls.some((c) => c.action === "enqueue_print_job"), "Must fall through to Supabase Print Queue on NO_LOCAL_USB_PRINTER");

  console.log("✅ web/app.js desktop compatibility & NO_LOCAL_USB_PRINTER fallthrough passed");
}

function testGeneratedIcons() {
  const srcIconPath = path.join(ROOT, "docs", "assets", "sgl_agent_icon_512.png");
  assert.ok(fs.existsSync(srcIconPath), `Missing source icon: ${srcIconPath}`);
  assert.ok(fs.statSync(srcIconPath).size > 100, `Source icon too small: ${srcIconPath}`);
  const srcPngMagic = fs.readFileSync(srcIconPath).subarray(0, 8);
  assert.deepEqual([...srcPngMagic], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], "Invalid source PNG magic bytes");

  const buildDir = path.join(ROOT, "desktop", "build");
  const requireBuilt = process.env.SGL_REQUIRE_DESKTOP_ICONS === "1";
  if (!fs.existsSync(buildDir) && !requireBuilt) {
    console.log("ℹ️ Skipping desktop/build icon checks (not generated; set SGL_REQUIRE_DESKTOP_ICONS=1 to enforce)");
    return;
  }

  const pngPath = path.join(buildDir, "icon.png");
  const icoPath = path.join(buildDir, "icon.ico");
  const icnsPath = path.join(buildDir, "icon.icns");

  for (const p of [pngPath, icoPath, icnsPath]) {
    assert.ok(fs.existsSync(p), `Missing generated icon: ${p}`);
    assert.ok(fs.statSync(p).size > 100, `Icon file too small: ${p}`);
  }

  const pngMagic = fs.readFileSync(pngPath).subarray(0, 8);
  assert.deepEqual([...pngMagic], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], "Invalid PNG magic bytes");

  const icoMagic = fs.readFileSync(icoPath).subarray(0, 4);
  assert.deepEqual([...icoMagic], [0x00, 0x00, 0x01, 0x00], "Invalid ICO magic bytes");

  const icnsMagic = fs.readFileSync(icnsPath).subarray(0, 4).toString("ascii");
  assert.equal(icnsMagic, "icns", "Invalid ICNS magic bytes");

  console.log("✅ Generated desktop icons (PNG, ICO, ICNS) validated");
}

async function testTunnelManagerModule() {
  // findCloudflaredExecutable across platforms
  assert.equal(
    tunnelMod.findCloudflaredExecutable({
      platform: "win32",
      extraDirs: ["C:\\SGL\\bin"],
      existsSync: (p) => p === path.join("C:\\SGL\\bin", "cloudflared.exe"),
      spawnSync: () => ({ status: 1, stdout: "" }),
    }),
    path.join("C:\\SGL\\bin", "cloudflared.exe")
  );
  assert.equal(
    tunnelMod.findCloudflaredExecutable({
      platform: "linux",
      extraDirs: [],
      existsSync: () => false,
      spawnSync: () => ({ status: 0, stdout: "/usr/local/bin/cloudflared\n" }),
    }),
    "/usr/local/bin/cloudflared"
  );

  // Missing binary graceful handling
  const missingMgr = tunnelMod.createTunnelManager({
    port: 8080,
    findBinary: () => null,
  });
  const missingRes = missingMgr.start();
  assert.equal(missingRes.ok, false);
  assert.equal(missingRes.code, "BINARY_MISSING");
  assert.equal(missingMgr.getState().status, "binary_missing");

  // Simulated trycloudflare.com URL capture + onUrl + clean stop()
  let capturedUrl = "";
  let killed = false;
  let mockProc = null;
  const okMgr = tunnelMod.createTunnelManager({
    port: 8080,
    findBinary: () => "C:\\bin\\cloudflared.exe",
    onUrl: (u) => {
      capturedUrl = u;
    },
    spawn: () => {
      mockProc = new EventEmitter();
      mockProc.stdout = new EventEmitter();
      mockProc.stderr = new EventEmitter();
      mockProc.kill = () => {
        killed = true;
      };
      return mockProc;
    },
  });
  const startRes = okMgr.start();
  assert.equal(startRes.ok, true);
  assert.equal(okMgr.getState().status, "starting");

  mockProc.stderr.emit("data", "INF |  https://demo-sgl-123.trycloudflare.com  |\n");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(capturedUrl, "https://demo-sgl-123.trycloudflare.com");
  assert.equal(okMgr.getState().status, "online");
  assert.equal(okMgr.getState().url, "https://demo-sgl-123.trycloudflare.com");

  okMgr.markCloudSynced(true);
  assert.equal(okMgr.getState().cloudSynced, true);

  okMgr.stop();
  assert.equal(killed, true);
  assert.equal(okMgr.getState().status, "stopped");
  assert.equal(okMgr.getState().url, "");

  console.log("✅ desktop/src/tunnel.js tests passed");
}

async function testCompatServerModule() {
  const tokenStore = createMemoryTokenStore();
  tokenStore.save({ auth_token: "sgl_svc_tunnel_sync" });

  let ksMode = "ok";
  let pushedTemplates = [];
  let renderCalledWith = null;
  let printedPayload = null;

  const VALID_PRINT_TICKET = `sgl_prtk_${"a".repeat(64)}`;
  const EXPIRED_PRINT_TICKET = `sgl_prtk_${"b".repeat(64)}`;
  const rpcCalls = [];

  const mockRpcPost = async (payload) => {
    rpcCalls.push(payload);
    if (payload.action === "get_system_status") {
      if (ksMode === "unreachable") throw new Error("Network down");
      if (ksMode === "disabled") {
        return { status: "ok", kill_switch: { enabled: true, message: "Tạm khóa bảo trì" } };
      }
      return { status: "ok", kill_switch: { enabled: false } };
    }
    if (payload.action === "verify_print_ticket") {
      if (payload.print_ticket === VALID_PRINT_TICKET) {
        return { status: "ok", allowed: true, username: "kythuat01" };
      }
      return { status: "error", code: "UNAUTHORIZED", allowed: false, message: "Print ticket không hợp lệ" };
    }
    if (payload.action === "verify_auth") {
      if (payload.auth_token === "valid_print_tok") {
        return { status: "ok", user: { role: "technician", permissions: ["devices.print"] } };
      }
      if (payload.auth_token === "valid_print_host_tok") {
        return { status: "ok", user: { role: "technician", permissions: ["devices.print_host"] } };
      }
      if (payload.auth_token === "no_perm_tok") {
        return { status: "ok", user: { role: "viewer", permissions: ["devices.view"] } };
      }
      return { status: "error", message: "Invalid" };
    }
    if (payload.action === "save_template") {
      pushedTemplates.push(payload);
      return { status: "ok" };
    }
    return { status: "ok" };
  };

  // Origin allowlist tightening
  assert.equal(compatMod.isAllowedCompatOrigin("http://localhost:18480"), true);
  assert.equal(compatMod.isAllowedCompatOrigin("http://127.0.0.1:8080"), true);
  assert.equal(compatMod.isAllowedCompatOrigin("http://127.0.0.1:18499"), true);
  assert.equal(compatMod.isAllowedCompatOrigin("http://localhost:9999"), false);
  assert.equal(compatMod.isAllowedCompatOrigin("http://127.0.0.1:3000"), false);
  assert.equal(compatMod.isAllowedCompatOrigin("http://localhost:18500"), false);
  assert.equal(compatMod.isAllowedCompatOrigin("http://localhost:9999", { SGL_ALLOWED_ORIGINS: "http://localhost:9999" }), true);

  // Cache key prefix separation & bounded cache (<= 500)
  const boundedVerifier = compatMod.createRemoteAuthVerifier({ rpcPost: mockRpcPost });
  const rTick = await boundedVerifier.verify("", "", VALID_PRINT_TICKET);
  const rAuth = await boundedVerifier.verify("valid_print_tok", "", "");
  assert.equal(rTick.ok, true);
  assert.equal(rAuth.ok, true);
  const cacheKeys = [...boundedVerifier._cache.keys()];
  assert.ok(cacheKeys.some((k) => k.startsWith("ticket:")), "ticket cache key must start with ticket:");
  assert.ok(cacheKeys.some((k) => k.startsWith("auth:")), "auth cache key must start with auth:");
  for (let i = 0; i < 520; i++) {
    await boundedVerifier.verify(`bulk_tok_${i}`, "", "");
  }
  assert.ok(boundedVerifier._cache.size <= 500, `Remote auth cache must stay <= 500, got ${boundedVerifier._cache.size}`);
  rpcCalls.length = 0;

  // pushTunnelUrlToSupabase respects Kill Switch and pushes sgl_printer_config
  const ksDisabled = compatMod.createKillSwitchChecker({ rpcPost: async () => ({ status: "ok", kill_switch: { enabled: true, message: "Locked" } }) });
  const pushBlocked = await compatMod.pushTunnelUrlToSupabase("https://blocked.trycloudflare.com", tokenStore, { rpcPost: mockRpcPost, killSwitch: ksDisabled });
  assert.equal(pushBlocked.ok, false);

  const ksAllowed = compatMod.createKillSwitchChecker({ rpcPost: mockRpcPost, allowedTtlMs: 1, blockedTtlMs: 1 });
  const pushOk = await compatMod.pushTunnelUrlToSupabase("https://live-abc.trycloudflare.com", tokenStore, { rpcPost: mockRpcPost, killSwitch: ksAllowed });
  assert.equal(pushOk.ok, true);
  assert.equal(pushedTemplates.length, 1);
  assert.equal(pushedTemplates[0].template_name, "sgl_printer_config");
  assert.ok(pushedTemplates[0].steps_json.includes("https://live-abc.trycloudflare.com"));

  const compat = compatMod.createCompatServer({
    port: 0,
    tokenStore,
    rpcPost: mockRpcPost,
    killSwitch: compatMod.createKillSwitchChecker({ rpcPost: mockRpcPost, allowedTtlMs: 1, blockedTtlMs: 1 }),
    remoteAuthVerifier: compatMod.createRemoteAuthVerifier({ rpcPost: mockRpcPost }),
    anydeskRunner: async (id) => ({ ok: true, message: `OPEN_${id}` }),
    renderRaster: async (ad, iot, lt) => {
      renderCalledWith = { ad, iot, lt };
      return Buffer.from("RASTER_OK").toString("base64");
    },
    printerHandler: async (data) => {
      printedPayload = data;
      return { ok: true, message: "PRINTED" };
    },
    legacyProbe: async () => null,
  });

  const started = await compat.start({ enableTunnel: false });
  assert.equal(started.ok, true);
  const port = started.port;

  try {
    // 1. OPTIONS CORS allowlist & Private Network Access
    const optOk = await rawHttpRequest({
      port,
      method: "OPTIONS",
      reqPath: "/api/print_label",
      headers: { Origin: "https://anhlocok123sa1.github.io" },
    });
    assert.equal(optOk.status, 200);
    assert.equal(optOk.headers["access-control-allow-origin"], "https://anhlocok123sa1.github.io");
    assert.equal(optOk.headers["access-control-allow-private-network"], "true");

    const optBad = await rawHttpRequest({
      port,
      method: "OPTIONS",
      reqPath: "/api/print_label",
      headers: { Origin: "https://evil.example" },
    });
    assert.equal(optBad.status, 403);

    // 2. Kill Switch Fail-Closed -> 503 SYSTEM_DISABLED & CLOUD_UNREACHABLE
    ksMode = "disabled";
    const ksOffRes = await rawHttpRequest({ port, reqPath: "/api/tunnel_info" });
    assert.equal(ksOffRes.status, 503);
    assert.equal(ksOffRes.json.code, "SYSTEM_DISABLED");

    await new Promise((r) => setTimeout(r, 10));
    ksMode = "unreachable";
    const ksNetRes = await rawHttpRequest({ port, reqPath: "/api/tunnel_info" });
    assert.equal(ksNetRes.status, 503);
    assert.equal(ksNetRes.json.code, "CLOUD_UNREACHABLE");

    await new Promise((r) => setTimeout(r, 10));
    ksMode = "ok";

    // 3. Proxied /api/open_anydesk & /api/sync_admin_token rejected with 403
    const adProxied = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/open_anydesk",
      headers: { "X-Forwarded-For": "1.2.3.4", "Content-Type": "application/json" },
      body: JSON.stringify({ anydesk_id: "123456789" }),
    });
    assert.equal(adProxied.status, 403);

    const tokProxied = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/sync_admin_token",
      headers: { "X-Forwarded-For": "1.2.3.4", "Content-Type": "application/json" },
      body: JSON.stringify({ auth_token: "abc" }),
    });
    assert.equal(tokProxied.status, 403);

    // 4. Remote /api/print_label requires auth (401 without or without perm, 200 with valid_print_tok)
    const unauthBody = JSON.stringify({ anydesk_id: "123456789", iot_id: "11250", auth_token: "no_perm_tok" });
    const unauthRes = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/print_label",
      headers: {
        "X-Forwarded-For": "1.2.3.4",
        Origin: "https://anhlocok123sa1.github.io",
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(unauthBody),
      },
      body: unauthBody,
    });
    assert.equal(unauthRes.status, 401);

    const authBody = JSON.stringify({ anydesk_id: "123456789", iot_id: "11250", auth_token: "valid_print_tok" });
    const authRes = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/print_label",
      headers: {
        "X-Forwarded-For": "1.2.3.4",
        Origin: "https://anhlocok123sa1.github.io",
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(authBody),
      },
      body: authBody,
    });
    assert.equal(authRes.status, 200);
    assert.equal(authRes.json.status, "ok");
    assert.deepEqual(renderCalledWith, { ad: "123456789", iot: "11250", lt: "box_15x40" });
    assert.equal(printedPayload.raster_base64, Buffer.from("RASTER_OK").toString("base64"));

    // 5. Remote /api/print_label accepts valid 64-hex sgl_prtk_ print_ticket and rejects invalid/malformed ones without RPC
    const badTicketBody = JSON.stringify({ anydesk_id: "123456789", iot_id: "11250", print_ticket: EXPIRED_PRINT_TICKET });
    const badTicketRes = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/print_label",
      headers: {
        "X-Forwarded-For": "1.2.3.4",
        Origin: "https://anhlocok123sa1.github.io",
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(badTicketBody),
      },
      body: badTicketBody,
    });
    assert.equal(badTicketRes.status, 401);

    const beforeMalformedCount = rpcCalls.filter((c) => c.action === "verify_print_ticket").length;
    const malformedTicketBody = JSON.stringify({ anydesk_id: "123456789", iot_id: "11250", print_ticket: "sgl_prtk_bad" });
    const malformedTicketRes = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/print_label",
      headers: {
        "X-Forwarded-For": "1.2.3.4",
        Origin: "https://anhlocok123sa1.github.io",
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(malformedTicketBody),
      },
      body: malformedTicketBody,
    });
    assert.equal(malformedTicketRes.status, 401);
    assert.equal(
      rpcCalls.filter((c) => c.action === "verify_print_ticket").length,
      beforeMalformedCount,
      "Malformed sgl_prtk_bad must be rejected locally without calling RPC"
    );

    const validTicketBody = JSON.stringify({ anydesk_id: "123456789", iot_id: "11250", print_ticket: VALID_PRINT_TICKET });
    const validTicketRes = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/print_label",
      headers: {
        "X-Forwarded-For": "1.2.3.4",
        Origin: "https://anhlocok123sa1.github.io",
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(validTicketBody),
      },
      body: validTicketBody,
    });
    assert.equal(validTicketRes.status, 200);
    assert.equal(validTicketRes.json.status, "ok");

    // 6. Local /api/sync_admin_token verifies incoming token when replacing existing or force_replace=true
    const badNoForceBody = JSON.stringify({ auth_token: "bad_tok", force_replace: false });
    const badNoForceRes = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/sync_admin_token",
      headers: {
        Origin: "http://localhost:18480",
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(badNoForceBody),
      },
      body: badNoForceBody,
    });
    assert.equal(badNoForceRes.status, 401);
    assert.equal(tokenStore.load().auth_token, "sgl_svc_tunnel_sync");

    const viewerNoForceBody = JSON.stringify({ auth_token: "no_perm_tok", force_replace: false });
    const viewerNoForceRes = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/sync_admin_token",
      headers: {
        Origin: "http://localhost:18480",
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(viewerNoForceBody),
      },
      body: viewerNoForceBody,
    });
    assert.equal(viewerNoForceRes.status, 403);
    assert.equal(tokenStore.load().auth_token, "sgl_svc_tunnel_sync");

    const badReplaceBody = JSON.stringify({ auth_token: "bad_tok", force_replace: true });
    const badReplaceRes = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/sync_admin_token",
      headers: {
        Origin: "http://localhost:18480",
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(badReplaceBody),
      },
      body: badReplaceBody,
    });
    assert.equal(badReplaceRes.status, 401);
    assert.equal(tokenStore.load().auth_token, "sgl_svc_tunnel_sync");

    const viewerReplaceBody = JSON.stringify({ auth_token: "no_perm_tok", force_replace: true });
    const viewerReplaceRes = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/sync_admin_token",
      headers: {
        Origin: "http://localhost:18480",
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(viewerReplaceBody),
      },
      body: viewerReplaceBody,
    });
    assert.equal(viewerReplaceRes.status, 403);
    assert.equal(tokenStore.load().auth_token, "sgl_svc_tunnel_sync");

    const badLocalOrigin = await rawHttpRequest({
      port,
      method: "OPTIONS",
      reqPath: "/api/print_label",
      headers: { Origin: "http://localhost:9999" },
    });
    assert.equal(badLocalOrigin.status, 403);

    const okReplaceBody = JSON.stringify({ auth_token: "valid_print_host_tok", force_replace: true });
    const okReplaceRes = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/sync_admin_token",
      headers: {
        Origin: "http://localhost:18480",
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(okReplaceBody),
      },
      body: okReplaceBody,
    });
    assert.equal(okReplaceRes.status, 200);
    assert.equal(okReplaceRes.json.status, "ok");
    assert.equal(tokenStore.load().auth_token, "valid_print_host_tok");
  } finally {
    await compat.stop();
  }

  console.log("✅ desktop/src/compat-server.js tests passed");
}

async function testLocalBridgeUsbServerControl() {
  const usbForceFlags = [];
  const controlState = {
    running: false,
    port: 8080,
    tunnel_status: "stopped",
    tunnel_url: "",
    auto_start: false,
    enable_tunnel: true,
    cloud_synced: false,
  };
  const compatController = {
    getState: () => ({ ...controlState }),
    start: async ({ enableTunnel }) => {
      controlState.running = true;
      controlState.enable_tunnel = Boolean(enableTunnel);
      return { ok: true, message: "STARTED" };
    },
    stop: async () => {
      controlState.running = false;
      return { ...controlState };
    },
    setAutoStart: (autoStart, enableTunnel) => {
      controlState.auto_start = Boolean(autoStart);
      controlState.enable_tunnel = Boolean(enableTunnel);
    },
    getAutoStart: () => controlState.auto_start,
  };

  const bridge = createLocalBridge({
    webDir: path.join(ROOT, "web"),
    preferredPort: 0,
    compatController,
    usbDetector: (opts) => {
      usbForceFlags.push(Boolean(opts && opts.forceRefresh));
      return { available: true, mode: "mock", printerName: "AiYin_D11" };
    },
    legacyProbe: async () => null,
  });
  const { port } = await bridge.start();
  try {
    const infoRes = await rawHttpRequest({ port, reqPath: "/api/desktop_info?refresh_usb=1" });
    assert.equal(infoRes.status, 200);
    assert.equal(infoRes.json.local_usb_available, true);
    assert.equal(usbForceFlags[usbForceFlags.length - 1], true);

    const startBody = JSON.stringify({ action: "start", enable_tunnel: true });
    const startRes = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/usb_server_control",
      headers: { "Content-Type": "text/plain;charset=utf-8", "Content-Length": Buffer.byteLength(startBody) },
      body: startBody,
    });
    assert.equal(startRes.status, 200);
    assert.equal(startRes.json.status, "ok");
    assert.equal(startRes.json.compat_server.running, true);

    const autoBody = JSON.stringify({ action: "set_auto_start", auto_start: true, enable_tunnel: false });
    const autoRes = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/usb_server_control",
      headers: { "Content-Type": "text/plain;charset=utf-8", "Content-Length": Buffer.byteLength(autoBody) },
      body: autoBody,
    });
    assert.equal(autoRes.status, 200);
    assert.equal(autoRes.json.compat_server.auto_start, true);
    assert.equal(autoRes.json.compat_server.enable_tunnel, false);

    const stopBody = JSON.stringify({ action: "stop" });
    const stopRes = await rawHttpRequest({
      port,
      method: "POST",
      reqPath: "/api/usb_server_control",
      headers: { "Content-Type": "text/plain;charset=utf-8", "Content-Length": Buffer.byteLength(stopBody) },
      body: stopBody,
    });
    assert.equal(stopRes.status, 200);
    assert.equal(stopRes.json.compat_server.running, false);
  } finally {
    await bridge.stop();
  }

  console.log("✅ desktop/src/local-bridge.js /api/usb_server_control tests passed");
}

async function testWebAppDesktopUsbHostMode() {
  const appCode = readWebAppSource(ROOT);
  const indexHtml = fs.readFileSync(path.join(ROOT, "web", "index.html"), "utf8");

  assert.ok(indexHtml.includes('id="btnStartUsbHost"'), "web/index.html must include #btnStartUsbHost");
  assert.ok(indexHtml.includes('id="panelDesktopUsbServer"'), "web/index.html must include #panelDesktopUsbServer");
  assert.ok(indexHtml.includes('id="chkAutoStartUsbCloudHost"'), "web/index.html must include #chkAutoStartUsbCloudHost");
  assert.match(appCode, /const\s+PRINT_HOST_IDLE_POLL_MS\s*=\s*5000\s*;/, "PRINT_HOST_IDLE_POLL_MS must be 5000");
  assert.ok(!appCode.includes("setInterval(()=>self.postMessage('tick'),2500)"), "Worker ticker must not hardcode 2500ms");
  assert.ok(appCode.includes("${PRINT_HOST_IDLE_POLL_MS}"), "Worker ticker must use PRINT_HOST_IDLE_POLL_MS");

  let usbAvailable = true;
  const toasts = [];
  const store = new Map();
  const rpcCalls = [];
  const desktopInfoUrls = [];
  let jobClaimedOnce = false;
  let printHostActiveFlag = null;

  const noopEl = () => ({
    textContent: "",
    value: "",
    innerHTML: "",
    hidden: false,
    disabled: false,
    checked: false,
    open: false,
    href: "",
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    addEventListener() {},
    removeEventListener() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    setAttribute() {},
    removeAttribute() {},
    focus() {},
    select() {},
  });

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
    navigator: { userAgent: "Electron Windows" },
    document: {
      hidden: false,
      body: noopEl(),
      documentElement: { style: {}, dataset: {} },
      getElementById: () => null,
      querySelector: () => noopEl(),
      querySelectorAll: () => [],
      addEventListener() {},
      removeEventListener() {},
    },
    window: {
      location: { hostname: "127.0.0.1", origin: "http://127.0.0.1:18480", search: "", href: "" },
      sglDesktop: {
        isDesktop: true,
        setPrintHostActive: (val) => {
          printHostActiveFlag = val;
        },
      },
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
      addEventListener() {},
    },
    prompt: () => null,
    confirm: () => true,
    alert() {},
    fetch: async (url, init) => {
      const u = String(url);
      if (u.startsWith("/api/desktop_info")) {
        desktopInfoUrls.push(u);
        return {
          ok: true,
          status: 200,
          json: async () => ({
            status: "ok",
            desktop: true,
            local_usb_available: usbAvailable,
            printer_name: "AiYin_D11",
            compat_server: { running: false, auto_start: false, enable_tunnel: false },
          }),
        };
      }
      if (u === "/api/print_label") {
        rpcCalls.push({ url: u, body: JSON.parse(init.body) });
        return {
          ok: true,
          status: 200,
          json: async () => ({ status: "ok", message: "USB printed" }),
        };
      }
      const parsed = init && init.body ? JSON.parse(init.body) : {};
      const payload = parsed.payload || parsed;
      rpcCalls.push({ url: u, action: payload.action, payload });
      if (payload.action === "print_host_heartbeat") {
        const job = !jobClaimedOnce
          ? ((jobClaimedOnce = true), { job_id: "JOB_USB_1", anydesk_id: "998877665", iot_id: "22334", requested_by: "admin" })
          : null;
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ status: "ok", pending_count: 0, online_hosts: [], job }),
        };
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ status: "ok" }),
      };
    },
  };

  vm.createContext(sandbox);
  runWebAppInContext(ROOT, sandbox);
  sandbox.showToast = (msg, isError) => toasts.push({ msg, isError: Boolean(isError) });
  sandbox.state = vm.runInContext("state", sandbox);

  sandbox.state.currentUser = {
    id: 2,
    username: "kythuat01",
    role: "technician",
    permissions: sandbox.computeEffectivePermissions("technician", [], []),
  };
  sandbox.saveStoredAuthSession(
    {
      mode: "supabase_rbac",
      token: "sgl_sess_usb_host",
      user: sandbox.state.currentUser,
      expiresAt: Date.now() + 60000,
    },
    true
  );

  const started = await sandbox.startBrowserPrintHost("local");
  assert.equal(started, true);
  assert.ok(desktopInfoUrls.includes("/api/desktop_info?refresh_usb=1"), "Manual USB host start should refresh USB state");
  assert.equal(sandbox.state.browserPrintHost.transport, "local");
  assert.equal(printHostActiveFlag, true);

  await new Promise((r) => setTimeout(r, 80));
  await sandbox.stopBrowserPrintHost(true);
  assert.equal(printHostActiveFlag, false);

  const hbCall = rpcCalls.find((c) => c.action === "print_host_heartbeat");
  assert.ok(hbCall && hbCall.payload.transport === "local", "Must register heartbeat with transport='local'");
  const usbPrintCall = rpcCalls.find((c) => c.url === "/api/print_label");
  assert.ok(usbPrintCall && usbPrintCall.body.anydesk_id === "998877665", "Must print claimed job via /api/print_label");
  const completeCall = rpcCalls.find((c) => c.action === "complete_print_job");
  assert.ok(completeCall && completeCall.payload.job_id === "JOB_USB_1" && completeCall.payload.success === true, "Must complete job on Supabase");

  // maybeAutoStartDesktopUsbCloudHost: auto-starts when USB available & pref enabled (uses cached /api/desktop_info)
  toasts.length = 0;
  desktopInfoUrls.length = 0;
  usbAvailable = true;
  store.delete("sgl_auto_start_usb_host");
  const autoOk = await sandbox.maybeAutoStartDesktopUsbCloudHost();
  assert.equal(autoOk, true);
  assert.deepEqual(desktopInfoUrls, ["/api/desktop_info"], "Auto-start USB host must use cached /api/desktop_info without refresh_usb=1");
  assert.equal(sandbox.state.browserPrintHost.active, true);
  assert.equal(sandbox.state.browserPrintHost.transport, "local");
  await sandbox.stopBrowserPrintHost(true);

  // maybeAutoStartDesktopUsbCloudHost: stays inactive & silent when no USB
  toasts.length = 0;
  usbAvailable = false;
  const autoNoUsb = await sandbox.maybeAutoStartDesktopUsbCloudHost();
  assert.equal(autoNoUsb, false);
  assert.equal(sandbox.state.browserPrintHost.active, false);
  assert.equal(toasts.length, 0, "Auto-start with no USB must be silent");

  // maybeAutoStartDesktopUsbCloudHost: skips when pref === '0'
  toasts.length = 0;
  usbAvailable = true;
  store.set("sgl_auto_start_usb_host", "0");
  const autoDisabled = await sandbox.maybeAutoStartDesktopUsbCloudHost();
  assert.equal(autoDisabled, false);
  assert.equal(sandbox.state.browserPrintHost.active, false);

  console.log("✅ web/app.js Desktop USB Host mode, 5s poll & auto-start tests passed");
}

async function testPerformanceOptimizations() {
  // 1. detectLocalUsbPrinterAsync: non-blocking execFile, TTL cache & in-flight deduplication
  const cpMod = require("node:child_process");
  const origExecFile = cpMod.execFile;
  let execCalls = 0;
  let pendingCallbacks = [];
  cpMod.execFile = (_cmd, _args, _opts, cb) => {
    execCalls += 1;
    pendingCallbacks.push(() => cb(null, "PRINTER_EXISTS\r\n", ""));
  };
  try {
    const p1 = usbPrinter.detectLocalUsbPrinterAsync({
      platform: "win32",
      env: {},
      printerName: "AiYin_Perf_Dedup",
    });
    const p2 = usbPrinter.detectLocalUsbPrinterAsync({
      platform: "win32",
      env: {},
      printerName: "AiYin_Perf_Dedup",
    });
    assert.equal(execCalls, 1, "Concurrent detectLocalUsbPrinterAsync calls must deduplicate into 1 execFile call");
    while (pendingCallbacks.length > 0) pendingCallbacks.shift()();
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1.available, true);
    assert.equal(r2.available, true);

    const r3 = await usbPrinter.detectLocalUsbPrinterAsync({
      platform: "win32",
      env: {},
      printerName: "AiYin_Perf_Dedup",
    });
    assert.equal(r3.available, true);
    assert.equal(execCalls, 1, "Cached detectLocalUsbPrinterAsync call must not respawn execFile within TTL");
  } finally {
    cpMod.execFile = origExecFile;
  }

  // 2. web/app.js renderDeviceTable: 500 devices + surgical row patching
  const appCode = readWebAppSource(ROOT);
  const replaceCalls = [];
  const titleUpdates = [];
  const relTextUpdates = [];
  const makeMockRow = (html) => {
    const row = {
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
    };
    return row;
  };
  const makeMockTbody = () => {
    const el = {
      _inner: "",
      children: [],
      replaceChild(newNode, oldNode) {
        replaceCalls.push({ newNode, oldNode });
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
  const mockQaLogsTbody = makeMockTbody();
  const mockPagination = { _inner: "", set innerHTML(v) { this._inner = String(v || ""); }, get innerHTML() { return this._inner; } };
  const mockEls = {
    txtSearch: { value: "" },
    selFilterProject: { value: "ALL", options: [{ value: "ALL" }], innerHTML: "", appendChild() {} },
    selFilterSoftware: { value: "ALL" },
    selFilterStatus: { value: "ALL" },
    deviceTableBody: mockTbody,
    deviceTablePagination: mockPagination,
    qaLogsTableBody: mockQaLogsTbody,
    inpQaStatsMonth: { value: "2026-12" },
    lblSelectedCount: { textContent: "" },
    modalPrinterHost: { classList: { contains: () => false } },
    "tab-dashboard": { classList: { contains: () => true } },
  };
  const store = new Map();
  let renderUiCalls = 0;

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
    navigator: { userAgent: "Electron Windows", clipboard: { writeText: async () => {} } },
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
      location: { hostname: "127.0.0.1", origin: "http://127.0.0.1:18480", search: "", href: "" },
      sglDesktop: { isDesktop: true, setPrintHostActive() {} },
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
      addEventListener() {},
    },
    fetch: async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        status: "ok",
        online_hosts: [{ host_id: "h1", host_name: "USB PC", transport: "local" }],
        job: null,
      }),
    }),
  };

  vm.createContext(sandbox);
  runWebAppInContext(ROOT, sandbox);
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
      token: "sgl_sess_perf",
      user: sandbox.state.currentUser,
      expiresAt: Date.now() + 60000,
    },
    true
  );

  const nowMs = Date.now();
  const baseTs = new Date(nowMs - 2 * 60 * 1000 - 30 * 1000).toISOString();
  const baseTsPlus5s = new Date(nowMs - 2 * 60 * 1000 - 25 * 1000).toISOString();
  sandbox.state.devices = Array.from({ length: 500 }, (_, i) => ({
    mac: `AA0000${String(i).padStart(6, "0")}`,
    anydesk_id: String(100000000 + i),
    iot_id: String(20000 + i),
    project: `Xa ${i % 10}`,
    software: "Radio 3.6",
    last_seen: baseTs,
    notes: "",
    _rawIndex: i,
  }));
  sandbox.state.pageSize = 100;
  sandbox.renderDeviceTable();
  assert.equal(mockTbody.children.length, 100, "Page 1 must render 100 rows out of 500 devices");
  assert.equal(replaceCalls.length, 0);

  // Only last_seen seconds change (relative time stays "2 phút trước") -> 0 replaceChild, 1 title update
  const targetDev = sandbox.state.devices[499];
  sandbox.state.devices[499] = Object.assign({}, targetDev, { last_seen: baseTsPlus5s });
  sandbox.renderDeviceTable();
  assert.equal(replaceCalls.length, 0, "Seconds-only last_seen tick must not replace <tr>");
  assert.equal(titleUpdates.length, 1, "Seconds-only last_seen tick must update .js-rel-time title in place");
  assert.equal(titleUpdates[0], baseTsPlus5s);

  // One row note changes -> exactly 1 replaceChild
  sandbox.state.devices[499] = Object.assign({}, sandbox.state.devices[499], { notes: "Lỗi loa" });
  sandbox.renderDeviceTable();
  assert.equal(replaceCalls.length, 1, "Changing 1 row note must replace exactly 1 <tr>");

  // Relative time text changes ("2 phút trước" -> "Vừa xong") -> 0 additional replaceChild, updated in place
  const justNowTs = new Date(Date.now()).toISOString();
  sandbox.state.devices[499] = Object.assign({}, sandbox.state.devices[499], { last_seen: justNowTs });
  sandbox.renderDeviceTable();
  assert.equal(replaceCalls.length, 1, "Relative time change must patch textContent in place without replacing <tr>");
  assert.ok(relTextUpdates.includes("Vừa xong"), "Relative time change must update .js-rel-time textContent");

  // Device table page size caps at 500 even when setDevicePageSize(0) is called
  for (let i = 500; i < 550; i++) {
    sandbox.state.devices.push({
      mac: `AA0000${String(i).padStart(6, "0")}`,
      anydesk_id: String(100000000 + i),
      iot_id: String(20000 + i),
      project: `Xa ${i % 10}`,
      software: "Radio 3.6",
      last_seen: baseTs,
      notes: "",
      _rawIndex: i,
    });
  }
  sandbox.setDevicePageSize(0);
  assert.equal(sandbox.state.pageSize, 500, "setDevicePageSize(0) must clamp to 500");
  assert.equal(mockTbody.children.length, 500, "Device table must cap rendered rows at 500");

  // QA logs table initially renders 200 rows + 1 "Xem thêm" row
  sandbox.state.qaLogsLoaded = true;
  sandbox.state.qaLogs = Array.from({ length: 250 }, (_, i) => ({
    log_id: `L_${i}`,
    qa_date: "2026-12-20",
    qa_month: "2026-12",
    timestamp: "2026-12-20T10:00:00Z",
    anydesk_id: String(100000000 + i),
    mac: `AA0000${String(i).padStart(6, "0")}`,
    iot_id: String(20000 + i),
    project: "Xa 1",
    result: "PASS",
    qa_round: 1,
    performed_by: "admin",
  }));
  sandbox.renderQaStatsModal();
  assert.equal(mockQaLogsTbody.children.length, 201, "QA logs modal must render 200 rows + 1 'Xem thêm' row initially");
  assert.ok(mockQaLogsTbody.innerHTML.includes('data-action="qa-logs-more"'), "QA logs modal must render 'Xem thêm' button");

  // 3. pollBrowserPrintHostTick: repeated idle ticks skip renderBrowserPrintHostUI() when modal closed
  sandbox.renderBrowserPrintHostUI = () => {
    renderUiCalls += 1;
  };
  sandbox.state.browserPrintHost.active = true;
  sandbox.state.browserPrintHost.hostId = "h1";
  sandbox.state.browserPrintHost.hostName = "USB PC";
  sandbox.state.browserPrintHost.transport = "local";
  sandbox.state.browserPrintHost.busy = false;
  sandbox.state.browserPrintHost.worker = {}; // prevent setTimeout scheduling
  await sandbox.pollBrowserPrintHostTick();
  await sandbox.pollBrowserPrintHostTick();
  await sandbox.pollBrowserPrintHostTick();
  assert.equal(renderUiCalls, 1, "Idle print host ticks with unchanged onlineHosts & closed modal must only render UI once");
  sandbox.state.browserPrintHost.active = false;

  console.log("✅ Performance optimization tests (async USB dedup/cache, 500-device surgical patch, idle print-host skip) passed");
}

testAnydeskModule();
await testUsbPrinterModule();
await testLocalBridgeModule();
await testLocalBridgeUsbServerControl();
await testTunnelManagerModule();
await testCompatServerModule();
await testWebAppDesktopCompatibility();
await testWebAppDesktopUsbHostMode();
await testPerformanceOptimizations();
testGeneratedIcons();
