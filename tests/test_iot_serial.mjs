import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/i, "$1")), "..");
const IOT_JS_PATH = path.join(ROOT, "web", "iot_serial.js");
const INDEX_HTML_PATH = path.join(ROOT, "web", "index.html");
const STYLES_CSS_PATH = path.join(ROOT, "web", "styles.css");

const SAMPLE_INFO_LOG = `
[ 11:25:50 AM ]  SYSTEM information: 
[ 11:25:50 AM ]  #################### NETWORK informations #####################
[ 11:25:50 AM ]  MAC : 8C-A9-82-BD-A5-28
[ 11:25:50 AM ]  IP : 192.168.10.191
[ 11:25:50 AM ]  Gateway : 192.168.10.254
[ 11:25:50 AM ]  Subnet mask : 255.255.255.0
[ 11:25:50 AM ]  DHCP : auto
[ 11:25:50 AM ]  REMOTE DOMAIN : cmsiot.saigoniot.vn
[ 11:25:50 AM ]  REMOTE IP : 223.27.104.244
[ 11:25:50 AM ]  REMOTE PORT : 80
[ 11:25:50 AM ]  #################### CONFIGURE informations ###################
[ 11:25:50 AM ]  HWID : HW023.109
[ 11:25:50 AM ]  FWID : RADIO.602
[ 11:25:50 AM ]  UDID : FF927078-FF148000-FFFFFF11-FFFF0250-FFFF0256
[ 11:25:50 AM ]  ID : 9714
[ 11:25:50 AM ]  KEY : D8dX0dnZCkFMpd9uqna3GbPBI8xFh4id
[ 11:25:50 AM ]  QC : 0x55
[ 11:25:50 AM ]  ACTIVE : 0x55 - <<9:44:8 25/9/26>>
[ 11:25:50 AM ]  Time : <<0:4:6 1/1/0>>
[ 11:25:50 AM ]  ################################################################
`;

function createMockSessionStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
    clear: () => { store.clear(); },
  };
}

function createMockElement(id = "") {
  return {
    id,
    value: "",
    textContent: "",
    innerHTML: "",
    hidden: false,
    disabled: false,
    scrollTop: 0,
    scrollHeight: 0,
    placeholder: "",
    className: "",
    classList: {
      set: new Set(),
      toggle(cls, force) {
        if (force === undefined) {
          if (this.set.has(cls)) this.set.delete(cls);
          else this.set.add(cls);
        } else if (force) {
          this.set.add(cls);
        } else {
          this.set.delete(cls);
        }
      },
      add(cls) { this.set.add(cls); },
      remove(cls) { this.set.delete(cls); },
      contains(cls) { return this.set.has(cls); },
    },
    focus() {},
    dispatchEvent() {},
  };
}

function loadIotSerialInSandbox({ permissions = ["devices.edit"], onCommand, confirmResult = true } = {}) {
  const sessionStorage = createMockSessionStorage();
  const elements = {};
  const ids = [
    "badgeSidebarIotSerial", "barIotSerialStatus", "lblIotSerialPortState", "badgeIotSerialState",
    "btnIotSerialDisconnect", "btnIotSerialConnectRead", "btnIotSerialPickPort",
    "btnIotSerialWriteSend", "btnIotSerialSendRaw", "barIotSerialTarget", "lblIotSerialTargetText",
    "btnIotSerialApplyForm", "btnIotSerialClearPass", "selIotSerialBaud", "txtIotSerialPassword",
    "iotSerialResultCard", "lblIotSerialId", "lblIotSerialCmsResult", "gridIotSerialMeta",
    "selIotSerialWriteCmd", "txtIotSerialWriteVal", "selIotSerialPreset", "txtIotSerialRawCmd",
    "txtIotSerialLog", "txtAddIot", "txtEditIotValue",
  ];
  for (const id of ids) elements[id] = createMockElement(id);
  elements.selIotSerialBaud.value = "38400";
  elements.selIotSerialWriteCmd.value = "domain";

  const permSet = new Set(permissions);
  const toasts = [];
  const written = [];
  const closedModals = [];
  let portClosed = false;
  let readerCancelled = false;
  let readQueue = [];
  let readWaiter = null;

  function pushIncoming(text) {
    const chunk = new TextEncoder().encode(text);
    if (readWaiter) {
      const w = readWaiter;
      readWaiter = null;
      w({ value: chunk, done: false });
    } else {
      readQueue.push({ value: chunk, done: false });
    }
  }

  function closeIncoming() {
    if (readWaiter) {
      const w = readWaiter;
      readWaiter = null;
      w({ value: undefined, done: true });
    } else {
      readQueue.push({ value: undefined, done: true });
    }
  }

  const mockReader = {
    async read() {
      if (readQueue.length > 0) return readQueue.shift();
      return new Promise((resolve) => {
        readWaiter = resolve;
      });
    },
    async cancel() {
      readerCancelled = true;
      closeIncoming();
    },
    releaseLock() {},
  };

  const mockPort = {
    getInfo: () => ({ usbVendorId: 0x0403, usbProductId: 0x6001 }),
    open: async () => {
      portClosed = false;
      readerCancelled = false;
      readQueue = [];
    },
    close: async () => {
      portClosed = true;
    },
    addEventListener: () => {},
    readable: {
      getReader: () => mockReader,
    },
    writable: {
      getWriter: () => ({
        async write(bytes) {
          const text = new TextDecoder().decode(bytes);
          written.push(text);
          if (typeof onCommand === "function") {
            const reply = onCommand(text, written.length);
            if (reply) setTimeout(() => pushIncoming(reply), 5);
          }
        },
        releaseLock() {},
      }),
    },
  };

  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    TextEncoder,
    TextDecoder,
    Event: function Event(t) { this.type = t; },
    sessionStorage,
    navigator: {
      serial: {
        getPorts: async () => [mockPort],
        requestPort: async () => mockPort,
      },
      clipboard: { writeText: async () => {} },
    },
    document: {
      body: createMockElement("body"),
      getElementById: (id) => elements[id] || null,
      addEventListener: () => {},
      createElement: () => createMockElement(),
    },
    window: {
      confirm: () => confirmResult,
    },
    hasPermission: (p) => permSet.has(p),
    requirePermission: (p) => {
      if (permSet.has(p)) return true;
      toasts.push({ msg: `FORBIDDEN:${p}`, isError: true });
      return false;
    },
    showToast: (msg, isError) => toasts.push({ msg, isError: Boolean(isError) }),
    openModal: () => {},
    closeModal: (id) => closedModals.push(id),
    handleBarcodeScannedCode: () => {},
    fetchCmsIotStatusesOnDemand: async () => ({}),
    interpretCmsIotStatus: () => ({ cls: "badge-online", label: "Online", detail: "" }),
    isCmsIotCheckEnabled: () => true,
    escapeHtml: (s) => String(s || ""),
    module: { exports: {} },
  };
  sandbox.window.sessionStorage = sessionStorage;

  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(IOT_JS_PATH, "utf8"), sandbox, { filename: "iot_serial.js" });

  return {
    api: sandbox.module.exports,
    elements,
    sessionStorage,
    toasts,
    written,
    closedModals,
    pushIncoming,
    getPortState: () => ({ portClosed, readerCancelled }),
  };
}

function testPureHelpers() {
  const { api } = loadIotSerialInSandbox();

  // parseIotInfoResponse on real ConfigureLog format
  const parsed = api.parseIotInfoResponse(SAMPLE_INFO_LOG);
  assert.equal(parsed.id, "9714", "ID must be 9714 and NOT overwritten by HWID/FWID/UDID");
  assert.equal(parsed.mac, "8C-A9-82-BD-A5-28");
  assert.equal(parsed.ip, "192.168.10.191");
  assert.equal(parsed.gateway, "192.168.10.254");
  assert.equal(parsed.subnet, "255.255.255.0");
  assert.equal(parsed.dhcp, "auto");
  assert.equal(parsed.remote_domain, "cmsiot.saigoniot.vn");
  assert.equal(parsed.remote_ip, "223.27.104.244");
  assert.equal(parsed.remote_port, "80");
  assert.equal(parsed.hwid, "HW023.109");
  assert.equal(parsed.fwid, "RADIO.602");
  assert.equal(parsed.udid, "FF927078-FF148000-FFFFFF11-FFFF0250-FFFF0256");
  assert.equal(parsed.key_masked, "D8dX***4id");
  assert.ok(!parsed.key_masked.includes("dnZCkFMpd9uqna3GbPBI8xFh"), "KEY must be masked");
  assert.equal(parsed.qc, "0x55");
  assert.equal(parsed.active, "0x55 - <<9:44:8 25/9/26>>");
  assert.equal(parsed.time, "<<0:4:6 1/1/0>>");
  assert.equal(parsed.complete, true);

  // Firmware RADIO.701 bracketed lines without leading '>'
  const radio701Log = [
    "[SYSTEM information: ]",
    "[#################### NETWORK informations #####################]",
    " > [MAC : 8C-A9-82-BD-A5-28]",
    " > [IP : 192.168.8.191]",
    " > [Gateway : 192.168.8.1]",
    "[#################### CONFIGURE informations ###################]",
    "[MCB CONTROL : 1",
    "[HWID : HW023.110]",
    "[FWID : RADIO.701]",
    "[UDID : FF927171-FF633000-FFFFFF06-FFFF0244-FFFF0271]",
    "[ID : 14435]",
    "[KEY : D8dX0dnZCkFMpd9uqna3GbPBI8xFh4id]",
    "[ACTIVE : 0x55 - <<14:54:20 15/12/26>>]",
    "[Time : <<20:3:57 30/12/26>>]",
    "[################################################################]",
  ].join("\r\n");
  const p701 = api.parseIotInfoResponse(radio701Log);
  assert.equal(p701.id, "14435");
  assert.equal(p701.hwid, "HW023.110");
  assert.equal(p701.fwid, "RADIO.701");
  assert.equal(p701.mac, "8C-A9-82-BD-A5-28");
  assert.equal(p701.key_masked, "D8dX***4id");
  assert.equal(p701.complete, true);

  // Wrapped > [...] responses
  const loginPrompt = api.parseIotInfoResponse("\n > [Please first use command $LOGIN:<<password>><CR><LF> for login]");
  assert.equal(loginPrompt.needsLogin, true);
  assert.equal(loginPrompt.loginSuccess, false);

  const loginOk = api.parseIotInfoResponse(" > [Login success]");
  assert.equal(loginOk.loginSuccess, true);
  assert.equal(loginOk.loginFailed, false);

  const loginFail = api.parseIotInfoResponse(" > [Login failed: wrong password]");
  assert.equal(loginFail.loginFailed, true);

  // buildIotCommand valid cases (spread to normalize VM realm prototype)
  assert.deepEqual({ ...api.buildIotCommand("login", "abc123") }, { ok: true, command: "$LOGIN:abc123\r\n" });
  assert.deepEqual({ ...api.buildIotCommand("info") }, { ok: true, command: "$INFO\r\n" });
  assert.deepEqual({ ...api.buildIotCommand("exit") }, { ok: true, command: "$EXIT\r\n" });
  assert.deepEqual({ ...api.buildIotCommand("active") }, { ok: true, command: "$ACTIVE\r\n" });
  assert.deepEqual({ ...api.buildIotCommand("domain", "cmsiot.saigoniot.vn") }, { ok: true, command: "$DOMAIN:cmsiot.saigoniot.vn\r\n" });
  assert.deepEqual({ ...api.buildIotCommand("serverip", "223.27.104.244") }, { ok: true, command: "$SIP:223.27.104.244\r\n" });
  assert.deepEqual({ ...api.buildIotCommand("port", "8080") }, { ok: true, command: "$SPORT:8080\r\n" });
  assert.deepEqual({ ...api.buildIotCommand("id", "10211_A.1-b") }, { ok: true, command: "$DVID:10211_A.1-b\r\n" });

  // buildIotCommand invalid cases
  assert.equal(api.buildIotCommand("serverip", "999.1.1.1").ok, false);
  assert.equal(api.buildIotCommand("serverip", "1.2.3").ok, false);
  assert.equal(api.buildIotCommand("serverip", "01.2.3.4").ok, false);
  assert.equal(api.buildIotCommand("port", "0").ok, false);
  assert.equal(api.buildIotCommand("port", "65536").ok, false);
  assert.equal(api.buildIotCommand("port", "80abc").ok, false);
  assert.equal(api.buildIotCommand("domain", "bad\r\n$ACTIVE").ok, false);
  assert.equal(api.buildIotCommand("login", "pw\n$INFO").ok, false);
  assert.equal(api.buildIotCommand("id", "123\0").ok, false);
  assert.equal(api.buildIotCommand("id", "123 bad id!").ok, false);
  assert.equal(api.buildIotCommand("domain", "has space.vn").ok, false);

  // maskSensitiveLogLine & normalizeSerialEscapes
  assert.equal(api.maskSensitiveLogLine("$LOGIN:secretPass123\r\n"), "$LOGIN:********\r\n");
  assert.equal(
    api.maskSensitiveLogLine("KEY : D8dX0dnZCkFMpd9uqna3GbPBI8xFh4id"),
    "KEY : D8dX***4id"
  );
  assert.equal(
    api.maskSensitiveLogLine("[KEY : D8dX0dnZCkFMpd9uqna3GbPBI8xFh4id]"),
    "[KEY : D8dX***4id]"
  );
  assert.equal(api.maskSensitiveLogLine("KEY : short"), "KEY : ***");
  assert.equal(api.normalizeSerialEscapes("$LOG\\r\\n"), "$LOG\r\n");
  assert.equal(api.normalizeSerialEscapes("$LOG"), "$LOG\r\n");
  assert.equal(api.normalizeSerialEscapes(""), "");

  console.log("✅ iot_serial pure helper tests passed");
}

async function testMockWebSerialAndRbac() {
  // 1. $INFO needs login -> auto $LOGIN -> $INFO returns ID 9714 -> disconnect sends $EXIT and closes cleanly
  let infoCount = 0;
  const ctx1 = loadIotSerialInSandbox({
    permissions: ["devices.edit"],
    onCommand: (cmd) => {
      if (cmd === "$INFO\r\n") {
        infoCount += 1;
        return infoCount === 1
          ? "\n > [Please first use command $LOGIN:<<password>><CR><LF> for login]"
          : SAMPLE_INFO_LOG;
      }
      if (cmd === "$LOGIN:test_pw\r\n") {
        return "Login success\r\n";
      }
      return "";
    },
  });

  const resOk = await ctx1.api.readIotInfoFromBoard({ password: "test_pw", baudRate: 38400 });
  assert.equal(resOk.ok, true);
  assert.equal(resOk.parsed.id, "9714");
  assert.deepEqual(ctx1.written, ["$INFO\r\n", "$LOGIN:test_pw\r\n", "$INFO\r\n"]);
  assert.equal(ctx1.sessionStorage.getItem(ctx1.api.IOT_SERIAL_PASS_SESSION_KEY), "test_pw");
  assert.ok(!ctx1.elements.txtIotSerialLog.textContent.includes("test_pw"), "Log must mask $LOGIN password");
  assert.ok(!ctx1.elements.txtIotSerialLog.textContent.includes("D8dX0dnZCkFMpd9uqna3GbPBI8xFh4id"), "Log must mask KEY");

  // Technician (no settings.manage) MUST be blocked from write & raw commands
  const blockedWrite = await ctx1.api.iotSerialSendWriteCommand();
  assert.equal(blockedWrite.ok, false);
  assert.equal(blockedWrite.forbidden, true);
  const blockedRaw = await ctx1.api.iotSerialSendRawCommand();
  assert.equal(blockedRaw.ok, false);
  assert.equal(blockedRaw.forbidden, true);
  assert.equal(ctx1.written.length, 3, "Technician must not transmit write/raw commands");

  await ctx1.api.iotSerialDisconnect();
  assert.equal(ctx1.written[3], "$EXIT\r\n");
  assert.equal(ctx1.getPortState().readerCancelled, true);
  assert.equal(ctx1.getPortState().portClosed, true);

  // 2. Wrong password clears sessionStorage
  const ctx2 = loadIotSerialInSandbox({
    permissions: ["devices.edit"],
    onCommand: (cmd) => {
      if (cmd === "$INFO\r\n") return " > [Please first use command $LOGIN:<<password>><CR><LF> for login]";
      if (cmd.startsWith("$LOGIN:")) return "Login failed\r\n";
      return "";
    },
  });
  ctx2.sessionStorage.setItem(ctx2.api.IOT_SERIAL_PASS_SESSION_KEY, "stale_pw");
  const resFail = await ctx2.api.readIotInfoFromBoard({ password: "wrong_pw", baudRate: 38400 });
  assert.equal(resFail.ok, false);
  assert.equal(resFail.authFailed, true);
  assert.equal(ctx2.sessionStorage.getItem(ctx2.api.IOT_SERIAL_PASS_SESSION_KEY), null, "Wrong password must clear sessionStorage");
  await ctx2.api.closeCurrentPort(false);

  // 3. Super admin (settings.manage) can send write & raw commands after confirm
  const ctx3 = loadIotSerialInSandbox({
    permissions: ["devices.edit", "settings.manage"],
    confirmResult: true,
    onCommand: (cmd) => (cmd === "$INFO\r\n" ? SAMPLE_INFO_LOG : "OK\r\n"),
  });
  const resAdminRead = await ctx3.api.readIotInfoFromBoard({ baudRate: 38400 });
  assert.equal(resAdminRead.ok, true);
  ctx3.elements.selIotSerialWriteCmd.value = "domain";
  ctx3.elements.txtIotSerialWriteVal.value = "cmsiot.saigoniot.vn";
  const writeRes = await ctx3.api.iotSerialSendWriteCommand();
  assert.equal(writeRes.ok, true);
  assert.equal(writeRes.command, "$DOMAIN:cmsiot.saigoniot.vn\r\n");

  ctx3.elements.txtIotSerialRawCmd.value = "$LOG\\r\\n";
  const rawRes = await ctx3.api.iotSerialSendRawCommand();
  assert.equal(rawRes.ok, true);
  assert.equal(rawRes.command, "$LOG\r\n");

  // Preset fallback when txtIotSerialRawCmd is empty
  ctx3.elements.txtIotSerialRawCmd.value = "";
  ctx3.elements.selIotSerialPreset.value = "$LOG\\r\\n";
  const rawPresetRes = await ctx3.api.iotSerialSendRawCommand();
  assert.equal(rawPresetRes.ok, true);
  assert.equal(rawPresetRes.command, "$LOG\r\n");

  // Split-chunk KEY masking must not leak the tail across chunk boundaries
  ctx3.api.iotSerialClearLog();
  ctx3.pushIncoming("[KEY : D8dX0dnZCkFMpd9uqna3GbPB");
  await new Promise((r) => setTimeout(r, 15));
  ctx3.pushIncoming("I8xFh4id]\r\n");
  await new Promise((r) => setTimeout(r, 15));
  assert.ok(ctx3.elements.txtIotSerialLog.textContent.includes("[KEY : D8dX***4id]"));
  assert.ok(!ctx3.elements.txtIotSerialLog.textContent.includes("I8xFh4id]"), "Split chunk must NOT leak KEY tail");

  // readIotSerialIntoInput keeps modal open for review instead of auto-applying & closing
  ctx3.elements.txtAddIot.value = "";
  ctx3.closedModals.length = 0;
  await ctx3.api.readIotSerialIntoInput("txtAddIot");
  assert.equal(ctx3.elements.lblIotSerialId.textContent, "9714");
  assert.equal(ctx3.elements.txtAddIot.value, "", "Đọc COM must NOT auto-fill before user clicks Điền vào form");
  assert.equal(ctx3.closedModals.length, 0, "Đọc COM must NOT auto-close modal");
  ctx3.api.iotSerialApplyToForm();
  assert.equal(ctx3.elements.txtAddIot.value, "9714");
  assert.deepEqual(ctx3.closedModals, ["modalIotSerial"]);

  await ctx3.api.closeCurrentPort(false);

  console.log("✅ iot_serial mock Web Serial & RBAC tests passed");
}

function testDomAndCssWiring() {
  const html = fs.readFileSync(INDEX_HTML_PATH, "utf8");
  const css = fs.readFileSync(STYLES_CSS_PATH, "utf8");

  const requiredIds = [
    "btnSidebarIotSerial",
    "badgeSidebarIotSerial",
    "btnAddReadIotSerial",
    "btnEditReadIotSerial",
    "modalIotSerial",
    "barIotSerialStatus",
    "lblIotSerialPortState",
    "badgeIotSerialState",
    "barIotSerialTarget",
    "selIotSerialBaud",
    "txtIotSerialPassword",
    "btnIotSerialClearPass",
    "btnIotSerialConnectRead",
    "btnIotSerialPickPort",
    "btnIotSerialDisconnect",
    "iotSerialResultCard",
    "lblIotSerialId",
    "btnIotSerialApplyForm",
    "lblIotSerialCmsResult",
    "gridIotSerialMeta",
    "secIotSerialAdmin",
    "selIotSerialWriteCmd",
    "txtIotSerialWriteVal",
    "btnIotSerialWriteSend",
    "selIotSerialPreset",
    "txtIotSerialRawCmd",
    "btnIotSerialSendRaw",
    "txtIotSerialLog",
  ];
  for (const id of requiredIds) {
    assert.ok(html.includes(`id="${id}"`), `index.html missing id="${id}"`);
  }

  assert.match(html, /id="btnSidebarIotSerial"[^>]*data-perm="devices\.edit"/);
  assert.match(html, /id="btnAddReadIotSerial"[^>]*data-perm="devices\.edit"/);
  assert.match(html, /id="btnEditReadIotSerial"[^>]*data-perm="devices\.edit"/);
  assert.match(html, /id="secIotSerialAdmin"[^>]*data-perm="settings\.manage"/);

  const d11Idx = html.search(/src="d11_printer\.js(?:\?v=[^"]+)?"/);
  const appIdx = html.search(/src="app\.js(?:\?v=[^"]+)?"/);
  const aiIdx = html.search(/src="ai_assistant\.js(?:\?v=[^"]+)?"/);
  const iotIdx = html.search(/src="iot_serial\.js(?:\?v=[^"]+)?"/);
  assert.ok(
    d11Idx > 0 && appIdx > d11Idx && aiIdx > appIdx && iotIdx > aiIdx,
    "Script order must be d11_printer.js -> app.js -> ai_assistant.js -> iot_serial.js"
  );

  assert.match(css, /body\.no-web-serial\s+\.iot-serial-only\s*\{\s*display:\s*none\s*!important;/);
  console.log("✅ iot_serial DOM & CSS wiring tests passed");
}

await (async () => {
  testPureHelpers();
  await testMockWebSerialAndRbac();
  testDomAndCssWiring();
})();
