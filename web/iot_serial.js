/* global requirePermission, hasPermission, showToast, openModal, closeModal, handleBarcodeScannedCode, fetchCmsIotStatusesOnDemand, interpretCmsIotStatus, isCmsIotCheckEnabled, escapeHtml */
// ============================================================================
// SGL SMART BROADCAST CLOUD — ĐỌC & CẤU HÌNH MẠCH IOT QUA CỔNG COM (WEB SERIAL)
// Hỗ trợ giao thức ASCII UART của mạch SaigonIoT / SOVN Configure (38400 8N1)
// ============================================================================

(function () {
  "use strict";

  const DEFAULT_IOT_BAUD = 38400;
  const IOT_SERIAL_BAUD_RATES = [2400, 4800, 9600, 19200, 38400, 57600, 115200];
  const IOT_SERIAL_PASS_SESSION_KEY = "sgl_iot_serial_pass_v1";
  const PREFERRED_USB_VENDOR_IDS = new Set([0x0403, 0x1a86, 0x10c4, 0x067b]);
  const MAX_LOG_CHARS = 32000;

  const serialState = {
    port: null,
    baudRate: DEFAULT_IOT_BAUD,
    reader: null,
    readLoopPromise: null,
    readActive: false,
    closing: false,
    busy: false,
    targetInputId: "",
    lastParsed: null,
    logCommitted: "",
    logPendingRaw: "",
    logText: "",
    collector: null,
    disconnectListenerBoundPort: null,
    portLabel: "",
  };

  function isIotSerialSupported() {
    return (
      typeof navigator !== "undefined" &&
      !!navigator.serial &&
      typeof navigator.serial.requestPort === "function"
    );
  }

  function normalizeSerialEscapes(raw) {
    const s = String(raw === undefined || raw === null ? "" : raw);
    if (!s) return "";
    let out = s.replace(/\\r/g, "\r").replace(/\\n/g, "\n");
    if (!out.endsWith("\n")) {
      out += "\r\n";
    }
    return out;
  }

  function maskKeyValue(rawKey) {
    const s = String(rawKey || "").trim();
    if (!s) return "";
    if (s.length <= 8) return "***";
    return `${s.slice(0, 4)}***${s.slice(-3)}`;
  }

  function maskSensitiveLogLine(line) {
    return String(line === undefined || line === null ? "" : line)
      .replace(/(\$LOGIN:)([^\r\n]+)/gi, "$1********")
      .replace(/(\bKEY\s*:\s*)([^\s\]]+)/gi, (_m, prefix, val) => `${prefix}${maskKeyValue(val)}`);
  }

  function isValidIpv4(value) {
    const m = String(value || "").match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (!m) return false;
    for (let i = 1; i <= 4; i++) {
      const n = Number(m[i]);
      if (!Number.isInteger(n) || n < 0 || n > 255) return false;
      if (m[i].length > 1 && m[i].startsWith("0")) return false;
    }
    return true;
  }

  function buildIotCommand(type, rawValue) {
    const kind = String(type || "").trim().toLowerCase();
    const rawStr = rawValue === undefined || rawValue === null ? "" : String(rawValue);
    if (/[\r\n\0]/.test(rawStr)) {
      return { ok: false, error: "Giá trị không được chứa ký tự xuống dòng hoặc ký tự NULL." };
    }

    switch (kind) {
      case "login": {
        if (!rawStr.trim()) {
          return { ok: false, error: "Vui lòng nhập mật khẩu mạch IoT." };
        }
        return { ok: true, command: `$LOGIN:${rawStr}\r\n` };
      }
      case "info":
        return { ok: true, command: "$INFO\r\n" };
      case "exit":
        return { ok: true, command: "$EXIT\r\n" };
      case "active":
        return { ok: true, command: "$ACTIVE\r\n" };
      case "domain": {
        const val = rawStr.trim();
        if (!val || /\s/.test(val)) {
          return { ok: false, error: "Domain không hợp lệ (không được rỗng hoặc chứa khoảng trắng)." };
        }
        return { ok: true, command: `$DOMAIN:${val}\r\n` };
      }
      case "serverip": {
        const val = rawStr.trim();
        if (!isValidIpv4(val)) {
          return { ok: false, error: "Server IP phải đúng định dạng IPv4 (VD: 223.27.104.244)." };
        }
        return { ok: true, command: `$SIP:${val}\r\n` };
      }
      case "port": {
        const val = rawStr.trim();
        if (!/^\d+$/.test(val)) {
          return { ok: false, error: "Port phải là số nguyên từ 1 đến 65535." };
        }
        const num = Number(val);
        if (!Number.isInteger(num) || num < 1 || num > 65535) {
          return { ok: false, error: "Port phải nằm trong khoảng 1–65535." };
        }
        return { ok: true, command: `$SPORT:${num}\r\n` };
      }
      case "id": {
        const val = rawStr.trim();
        if (!/^[A-Za-z0-9._-]{1,32}$/.test(val)) {
          return { ok: false, error: "Mã Device ID chỉ gồm chữ, số, '.', '_', '-' (1–32 ký tự)." };
        }
        return { ok: true, command: `$DVID:${val}\r\n` };
      }
      default:
        return { ok: false, error: `Loại lệnh không hợp lệ: ${kind}` };
    }
  }

  function cleanIotResponseLine(line) {
    let s = String(line || "");
    s = s.replace(/^\s*\[\s*\d{1,2}:\d{2}:\d{2}(?:\s*[AP]M)?\s*\]\s*/i, "");
    s = s.replace(/^\s*>\s*/, "");
    if (/^\s*\[/.test(s)) {
      s = s.replace(/^\s*\[/, "").replace(/\]\s*$/, "");
    }
    return s.trim();
  }

  function parseIotInfoResponse(rawText) {
    const lines = String(rawText || "").split(/\r\n|\r|\n/);
    const cleanedLines = lines.map(cleanIotResponseLine).filter(Boolean);
    const cleaned = cleanedLines.join("\n");

    const parsed = {
      id: "",
      mac: "",
      ip: "",
      gateway: "",
      subnet: "",
      dhcp: "",
      remote_domain: "",
      remote_ip: "",
      remote_port: "",
      hwid: "",
      fwid: "",
      udid: "",
      key_masked: "",
      qc: "",
      active: "",
      time: "",
      needsLogin: /Please first use command \$LOGIN/i.test(cleaned) || /\bnot\s+login\b/i.test(cleaned),
      loginSuccess: /Login\s+success/i.test(cleaned),
      loginFailed: /Login\s+(fail|error|denied)|wrong\s+password|invalid\s+password/i.test(cleaned),
      complete: false,
    };

    const fieldRules = [
      ["id", /^ID\s*:\s*(.+)$/],
      ["mac", /^MAC\s*:\s*(.+)$/],
      ["ip", /^IP\s*:\s*(.+)$/],
      ["gateway", /^Gateway\s*:\s*(.+)$/],
      ["subnet", /^Subnet\s+mask\s*:\s*(.+)$/],
      ["dhcp", /^DHCP\s*:\s*(.+)$/],
      ["remote_domain", /^REMOTE\s+DOMAIN\s*:\s*(.+)$/],
      ["remote_ip", /^REMOTE\s+IP\s*:\s*(.+)$/],
      ["remote_port", /^REMOTE\s+PORT\s*:\s*(.+)$/],
      ["hwid", /^HWID\s*:\s*(.+)$/],
      ["fwid", /^FWID\s*:\s*(.+)$/],
      ["udid", /^UDID\s*:\s*(.+)$/],
      ["key_masked", /^KEY\s*:\s*(.+)$/],
      ["qc", /^QC\s*:\s*(.+)$/],
      ["active", /^ACTIVE\s*:\s*(.+)$/],
      ["time", /^Time\s*:\s*(.+)$/],
    ];

    for (const line of cleanedLines) {
      for (const [key, re] of fieldRules) {
        const m = line.match(re);
        if (m) {
          const val = m[1].trim();
          parsed[key] = key === "key_masked" ? maskKeyValue(val) : val;
          break;
        }
      }
    }

    parsed.complete =
      Boolean(parsed.id) &&
      (/^#{20,}\s*$/m.test(cleaned) || Boolean(parsed.time || parsed.active));

    return parsed;
  }

  // --------------------------------------------------------------------------
  // SESSION PASSWORD STORAGE (CHỈ LƯU TRONG PHIÊN, KHÔNG LƯU LOCALSTORAGE)
  // --------------------------------------------------------------------------
  function getSessionPass() {
    try {
      if (typeof sessionStorage !== "undefined") {
        return String(sessionStorage.getItem(IOT_SERIAL_PASS_SESSION_KEY) || "");
      }
    } catch (_) {}
    return "";
  }

  function setSessionPass(pass) {
    try {
      if (typeof sessionStorage !== "undefined") {
        if (pass) sessionStorage.setItem(IOT_SERIAL_PASS_SESSION_KEY, String(pass));
        else sessionStorage.removeItem(IOT_SERIAL_PASS_SESSION_KEY);
      }
    } catch (_) {}
  }

  // --------------------------------------------------------------------------
  // UI HELPERS
  // --------------------------------------------------------------------------
  function getEl(id) {
    return typeof document !== "undefined" ? document.getElementById(id) : null;
  }

  function toast(msg, isError) {
    if (typeof showToast === "function") showToast(msg, Boolean(isError));
  }

  function checkPerm(perm) {
    if (typeof requirePermission === "function") return requirePermission(perm);
    return typeof hasPermission === "function" ? hasPermission(perm) : true;
  }

  function safeHtml(str) {
    if (typeof escapeHtml === "function") return escapeHtml(str);
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  function formatTimestamp() {
    try {
      const now = new Date();
      return now.toTimeString().slice(0, 8);
    } catch (_) {
      return "--:--:--";
    }
  }

  function appendLog(text, prefix = "") {
    const normalized = String(text === undefined || text === null ? "" : text)
      .replace(/\r\n/g, "\n")
      .replace(/\r/g, "\n");
    if (!normalized) return;

    if (prefix) {
      if (serialState.logPendingRaw) {
        serialState.logCommitted += `${maskSensitiveLogLine(serialState.logPendingRaw)}\n`;
        serialState.logPendingRaw = "";
      }
      serialState.logCommitted += `[${formatTimestamp()}] ${prefix} ${maskSensitiveLogLine(normalized)}\n`;
    } else {
      const combined = serialState.logPendingRaw + normalized;
      const parts = combined.split("\n");
      serialState.logPendingRaw = parts.pop() || "";
      for (const line of parts) {
        serialState.logCommitted += `${maskSensitiveLogLine(line)}\n`;
      }
    }

    if (serialState.logCommitted.length > MAX_LOG_CHARS) {
      serialState.logCommitted = serialState.logCommitted.slice(serialState.logCommitted.length - MAX_LOG_CHARS);
    }
    serialState.logText = serialState.logCommitted + maskSensitiveLogLine(serialState.logPendingRaw);
    const logEl = getEl("txtIotSerialLog");
    if (logEl) {
      logEl.textContent = serialState.logText;
      logEl.scrollTop = logEl.scrollHeight;
    }
  }

  function formatPortLabel(port) {
    if (!port) return "Chưa kết nối";
    try {
      const info = typeof port.getInfo === "function" ? port.getInfo() : {};
      if (info && info.usbVendorId) {
        const vid = info.usbVendorId.toString(16).toUpperCase().padStart(4, "0");
        const pid = (info.usbProductId || 0).toString(16).toUpperCase().padStart(4, "0");
        return `USB Serial (VID:${vid} PID:${pid})`;
      }
    } catch (_) {}
    return "Cổng COM (Serial)";
  }

  function updateSerialUiState() {
    const connected = Boolean(serialState.port && serialState.readActive && !serialState.closing);
    const badgeSidebar = getEl("badgeSidebarIotSerial");
    if (badgeSidebar) {
      badgeSidebar.hidden = !connected;
      badgeSidebar.textContent = "COM";
    }

    const barStatus = getEl("barIotSerialStatus");
    const lblPort = getEl("lblIotSerialPortState");
    const badgeState = getEl("badgeIotSerialState");
    if (lblPort) {
      lblPort.textContent = connected
        ? `Đang kết nối: ${serialState.portLabel || "Cổng COM"} • ${serialState.baudRate} baud`
        : "Chưa kết nối cổng COM mạch IoT";
    }
    if (badgeState) {
      badgeState.textContent = serialState.busy ? "Đang xử lý..." : (connected ? "ĐÃ KẾT NỐI" : "NGẮT KẾT NỐI");
      badgeState.className = `badge ${connected ? "badge-online" : "badge-offline"}`;
    }
    if (barStatus) {
      barStatus.classList.toggle("is-emerald", connected);
      barStatus.classList.toggle("is-cyan", !connected);
    }

    const btnDisconnect = getEl("btnIotSerialDisconnect");
    if (btnDisconnect) btnDisconnect.disabled = !connected || serialState.busy;
    const btnConnect = getEl("btnIotSerialConnectRead");
    if (btnConnect) btnConnect.disabled = serialState.busy;
    const btnPick = getEl("btnIotSerialPickPort");
    if (btnPick) btnPick.disabled = serialState.busy;
    const btnWrite = getEl("btnIotSerialWriteSend");
    if (btnWrite) btnWrite.disabled = !connected || serialState.busy;
    const btnRaw = getEl("btnIotSerialSendRaw");
    if (btnRaw) btnRaw.disabled = !connected || serialState.busy;

    const barTarget = getEl("barIotSerialTarget");
    const btnApply = getEl("btnIotSerialApplyForm");
    if (barTarget) {
      barTarget.hidden = !serialState.targetInputId;
      const lblTarget = getEl("lblIotSerialTargetText");
      if (lblTarget) {
        lblTarget.textContent = serialState.targetInputId === "txtEditIotValue"
          ? "Chế độ đọc trực tiếp vào ô sửa Mã IoT"
          : "Chế độ đọc trực tiếp vào ô Thêm Box mới";
      }
    }
    if (btnApply) {
      btnApply.hidden = !serialState.targetInputId;
    }

    const btnClearPass = getEl("btnIotSerialClearPass");
    if (btnClearPass) {
      btnClearPass.hidden = !getSessionPass();
    }
  }

  function renderParsedResult(parsed) {
    serialState.lastParsed = parsed || null;
    const card = getEl("iotSerialResultCard");
    if (!card) return;
    if (!parsed || !parsed.id) {
      card.hidden = true;
      return;
    }
    card.hidden = false;
    const lblId = getEl("lblIotSerialId");
    if (lblId) lblId.textContent = parsed.id;

    const cmsOut = getEl("lblIotSerialCmsResult");
    if (cmsOut) cmsOut.innerHTML = "";

    const metaGrid = getEl("gridIotSerialMeta");
    if (metaGrid) {
      const serverParts = [parsed.remote_domain, parsed.remote_ip].filter(Boolean).join(" / ");
      const serverText = serverParts
        ? `${serverParts}${parsed.remote_port ? `:${parsed.remote_port}` : ""}`
        : "--";
      const netText = [parsed.ip, parsed.gateway ? `GW ${parsed.gateway}` : ""].filter(Boolean).join(" • ") || "--";
      const fwHw = [parsed.fwid, parsed.hwid].filter(Boolean).join(" / ") || "--";
      const rows = [
        ["MAC", parsed.mac || "--"],
        ["FWID / HWID", fwHw],
        ["Server", serverText],
        ["ACTIVE", parsed.active || "--"],
        ["IP / Gateway", netText],
        ["UDID", parsed.udid || "--"],
        ["KEY", parsed.key_masked || "--"],
      ];
      metaGrid.innerHTML = rows
        .map(
          ([k, v]) =>
            `<div class="iot-serial-meta-item"><span class="iot-serial-meta-key">${safeHtml(k)}</span><span class="iot-serial-meta-val mono">${safeHtml(v)}</span></div>`
        )
        .join("");
    }
    updateSerialUiState();
  }

  function getSelectedBaudRate() {
    const sel = getEl("selIotSerialBaud");
    const parsed = sel ? Number(sel.value) : DEFAULT_IOT_BAUD;
    return IOT_SERIAL_BAUD_RATES.includes(parsed) ? parsed : DEFAULT_IOT_BAUD;
  }

  // --------------------------------------------------------------------------
  // WEB SERIAL TRANSPORT (KHÔNG DÙNG pipeTo(TextDecoderStream))
  // --------------------------------------------------------------------------
  function choosePreferredAuthorizedPort(ports) {
    if (!Array.isArray(ports) || ports.length === 0) return null;
    if (ports.length === 1) return ports[0];
    const preferred = ports.find((p) => {
      try {
        const info = typeof p.getInfo === "function" ? p.getInfo() : {};
        return info && PREFERRED_USB_VENDOR_IDS.has(Number(info.usbVendorId));
      } catch (_) {
        return false;
      }
    });
    if (preferred) return preferred;
    const anyUsb = ports.find((p) => {
      try {
        const info = typeof p.getInfo === "function" ? p.getInfo() : {};
        return info && Boolean(info.usbVendorId);
      } catch (_) {
        return false;
      }
    });
    return anyUsb || ports[0];
  }

  function bindPortDisconnectListener(port) {
    if (!port || typeof port.addEventListener !== "function") return;
    if (serialState.disconnectListenerBoundPort === port) return;
    serialState.disconnectListenerBoundPort = port;
    port.addEventListener("disconnect", () => {
      if (serialState.port !== port) return;
      serialState.port = null;
      serialState.reader = null;
      serialState.readLoopPromise = null;
      serialState.readActive = false;
      serialState.portLabel = "";
      if (serialState.collector) {
        serialState.collector.finish();
      }
      appendLog("Cáp COM đã bị ngắt kết nối.", "!");
      updateSerialUiState();
    });
  }

  function startReadLoop(port) {
    if (!port || !port.readable) return;
    const decoder = new TextDecoder("utf-8", { fatal: false });
    const reader = port.readable.getReader();
    serialState.reader = reader;
    serialState.readActive = true;

    serialState.readLoopPromise = (async () => {
      try {
        while (serialState.readActive && !serialState.closing) {
          const { value, done } = await reader.read();
          if (done) break;
          if (!value || value.length === 0) continue;
          const text = decoder.decode(value, { stream: true });
          if (!text) continue;
          appendLog(text);
          if (serialState.collector) {
            serialState.collector.push(text);
          }
        }
      } catch (err) {
        if (!serialState.closing) {
          appendLog(`Lỗi đọc cổng COM: ${(err && err.message) || err}`, "!");
        }
      } finally {
        try {
          reader.releaseLock();
        } catch (_) {}
        if (serialState.reader === reader) serialState.reader = null;
        serialState.readActive = false;
        if (serialState.collector) serialState.collector.finish();
        updateSerialUiState();
      }
    })();
  }

  async function closeCurrentPort(sendExit = false) {
    const port = serialState.port;
    if (!port) {
      serialState.readActive = false;
      serialState.portLabel = "";
      updateSerialUiState();
      return;
    }

    if (sendExit && serialState.readActive && port.writable) {
      try {
        await writeRawSerial("$EXIT\r\n");
      } catch (_) {}
    }

    serialState.closing = true;
    serialState.readActive = false;
    if (serialState.collector) serialState.collector.finish();

    const reader = serialState.reader;
    if (reader) {
      try {
        await reader.cancel();
      } catch (_) {}
    }
    if (serialState.readLoopPromise) {
      try {
        await serialState.readLoopPromise;
      } catch (_) {}
    }
    try {
      if (reader) reader.releaseLock();
    } catch (_) {}
    try {
      await port.close();
    } catch (_) {}

    serialState.port = null;
    serialState.reader = null;
    serialState.readLoopPromise = null;
    serialState.closing = false;
    serialState.portLabel = "";
    serialState.disconnectListenerBoundPort = null;
    updateSerialUiState();
  }

  function mapSerialOpenError(err) {
    const name = (err && err.name) || "";
    const msg = (err && err.message) || String(err || "");
    if (name === "NotFoundError") {
      return { cancelled: true, message: "" };
    }
    if (name === "NetworkError" || name === "InvalidStateError") {
      return {
        cancelled: false,
        message: "Không mở được cổng COM — hãy đóng ConfigureTool.exe hoặc phần mềm khác đang giữ cổng này rồi thử lại.",
      };
    }
    return { cancelled: false, message: `Lỗi mở cổng COM: ${msg}` };
  }

  async function ensurePortOpen({ baudRate = DEFAULT_IOT_BAUD, forcePickPort = false } = {}) {
    if (!isIotSerialSupported()) {
      return { ok: false, error: "Trình duyệt/thiết bị này chưa hỗ trợ Web Serial (dùng App Desktop hoặc Chrome/Edge trên PC)." };
    }

    const needBaud = IOT_SERIAL_BAUD_RATES.includes(Number(baudRate)) ? Number(baudRate) : DEFAULT_IOT_BAUD;
    if (!forcePickPort && serialState.port && serialState.readActive && serialState.baudRate === needBaud) {
      return { ok: true, port: serialState.port };
    }

    let targetPort = null;
    if (forcePickPort) {
      try {
        targetPort = await navigator.serial.requestPort();
      } catch (err) {
        const mapped = mapSerialOpenError(err);
        if (mapped.cancelled) return { ok: false, cancelled: true };
        return { ok: false, error: mapped.message };
      }
      if (serialState.port) {
        await closeCurrentPort(false);
      }
    } else if (serialState.port && serialState.baudRate !== needBaud) {
      targetPort = serialState.port;
      await closeCurrentPort(false);
    } else {
      let authorized = [];
      try {
        if (typeof navigator.serial.getPorts === "function") {
          authorized = await navigator.serial.getPorts();
        }
      } catch (_) {}
      targetPort = choosePreferredAuthorizedPort(authorized);
      if (!targetPort) {
        try {
          targetPort = await navigator.serial.requestPort();
        } catch (err) {
          const mapped = mapSerialOpenError(err);
          if (mapped.cancelled) return { ok: false, cancelled: true };
          return { ok: false, error: mapped.message };
        }
      }
    }

    try {
      await targetPort.open({
        baudRate: needBaud,
        dataBits: 8,
        stopBits: 1,
        parity: "none",
        flowControl: "none",
      });
    } catch (err) {
      const mapped = mapSerialOpenError(err);
      if (mapped.cancelled) return { ok: false, cancelled: true };
      return { ok: false, error: mapped.message };
    }

    serialState.port = targetPort;
    serialState.baudRate = needBaud;
    serialState.portLabel = formatPortLabel(targetPort);
    bindPortDisconnectListener(targetPort);
    startReadLoop(targetPort);
    appendLog(`Đã mở ${serialState.portLabel} @ ${needBaud} baud`, "✓");
    updateSerialUiState();
    return { ok: true, port: targetPort };
  }

  async function writeRawSerial(cmd) {
    if (!serialState.port || !serialState.port.writable) {
      throw new Error("Cổng COM chưa sẵn sàng để gửi lệnh.");
    }
    const writer = serialState.port.writable.getWriter();
    try {
      const bytes = new TextEncoder().encode(String(cmd || ""));
      await writer.write(bytes);
    } finally {
      try {
        writer.releaseLock();
      } catch (_) {}
    }
  }

  async function sendAndCollect(cmd, isDoneFn, { timeoutMs = 3500, idleMs = 450 } = {}) {
    if (!serialState.port || !serialState.readActive) {
      throw new Error("Chưa kết nối cổng COM.");
    }
    appendLog(cmd.trimEnd(), ">");

    return new Promise((resolve, reject) => {
      let buffer = "";
      let settled = false;
      let totalTimer = null;
      let idleTimer = null;

      const finish = () => {
        if (settled) return;
        settled = true;
        if (totalTimer) clearTimeout(totalTimer);
        if (idleTimer) clearTimeout(idleTimer);
        if (serialState.collector === collectorObj) {
          serialState.collector = null;
        }
        resolve(buffer);
      };

      const collectorObj = {
        push(chunk) {
          if (settled) return;
          buffer += chunk;
          if (typeof isDoneFn === "function" && isDoneFn(buffer)) {
            finish();
            return;
          }
          if (idleTimer) clearTimeout(idleTimer);
          idleTimer = setTimeout(finish, idleMs);
        },
        finish,
      };

      serialState.collector = collectorObj;
      totalTimer = setTimeout(finish, timeoutMs);

      writeRawSerial(cmd).catch((err) => {
        if (settled) return;
        settled = true;
        if (totalTimer) clearTimeout(totalTimer);
        if (idleTimer) clearTimeout(idleTimer);
        if (serialState.collector === collectorObj) serialState.collector = null;
        reject(err);
      });
    });
  }

  function isInfoPayloadComplete(buf) {
    const p = parseIotInfoResponse(buf);
    if (!p.id) return false;
    const lines = String(buf || "").split(/\r\n|\r|\n/).map(cleanIotResponseLine).filter(Boolean);
    const lastLine = lines.length > 0 ? lines[lines.length - 1] : "";
    return /^#{20,}$/.test(lastLine) || Boolean(p.time);
  }

  async function readIotInfoFromBoard({ password = "", baudRate = DEFAULT_IOT_BAUD, forcePickPort = false } = {}) {
    const opened = await ensurePortOpen({ baudRate, forcePickPort });
    if (!opened.ok) {
      return opened;
    }

    const firstRaw = await sendAndCollect("$INFO\r\n", (buf) => {
      const p = parseIotInfoResponse(buf);
      return p.needsLogin || isInfoPayloadComplete(buf);
    });
    const firstParsed = parseIotInfoResponse(firstRaw);
    if (firstParsed.id) {
      return { ok: true, parsed: firstParsed, raw: firstRaw };
    }

    if (firstParsed.needsLogin) {
      const pass = String(password || getSessionPass() || "");
      if (!pass.trim()) {
        return {
          ok: false,
          needsPassword: true,
          error: "Mạch IoT yêu cầu mật khẩu đăng nhập ($LOGIN). Vui lòng nhập mật khẩu rồi bấm Kết nối & Đọc Info.",
        };
      }
      const loginCmd = buildIotCommand("login", pass);
      if (!loginCmd.ok) {
        return { ok: false, error: loginCmd.error };
      }
      const loginRaw = await sendAndCollect(loginCmd.command, (buf) => {
        const p = parseIotInfoResponse(buf);
        return p.loginSuccess || p.loginFailed;
      }, { timeoutMs: 3000, idleMs: 400 });
      const loginParsed = parseIotInfoResponse(loginRaw);
      if (loginParsed.loginFailed || !loginParsed.loginSuccess) {
        if (loginParsed.loginFailed) {
          setSessionPass("");
        }
        return {
          ok: false,
          authFailed: true,
          error: loginParsed.loginFailed
            ? "Sai mật khẩu đăng nhập mạch IoT."
            : "Mạch chưa xác nhận đăng nhập (kiểm tra lại mật khẩu hoặc baud rate 38400).",
        };
      }
      setSessionPass(pass);

      const secondRaw = await sendAndCollect("$INFO\r\n", isInfoPayloadComplete, { timeoutMs: 4000, idleMs: 500 });
      const secondParsed = parseIotInfoResponse(secondRaw);
      if (secondParsed.id) {
        return { ok: true, parsed: secondParsed, raw: secondRaw };
      }
      return {
        ok: false,
        error: "Đã đăng nhập nhưng chưa đọc được Mã IoT từ phản hồi $INFO.",
        raw: secondRaw,
      };
    }

    return {
      ok: false,
      error: firstRaw.trim()
        ? "Chưa nhận được thông tin Mã IoT hợp lệ từ mạch (kiểm tra log bên dưới)."
        : "Không thấy mạch IoT phản hồi — kiểm tra nguồn, dây TX–RX và baud rate (38400).",
      raw: firstRaw,
    };
  }

  // --------------------------------------------------------------------------
  // UI ACTIONS
  // --------------------------------------------------------------------------
  function syncWebSerialBodyClass() {
    if (typeof document === "undefined" || !document.body) return;
    document.body.classList.toggle("no-web-serial", !isIotSerialSupported());
  }

  function openIotSerialModal(opts = {}) {
    if (!checkPerm("devices.edit")) return;
    if (!isIotSerialSupported()) {
      toast("⚠️ Thiết bị/trình duyệt này chưa hỗ trợ đọc cổng COM (dùng App Desktop hoặc Chrome/Edge trên PC).", true);
      return;
    }
    serialState.targetInputId = String((opts && opts.targetInputId) || "").trim();

    const selBaud = getEl("selIotSerialBaud");
    if (selBaud && !selBaud.value) selBaud.value = String(DEFAULT_IOT_BAUD);

    const passInput = getEl("txtIotSerialPassword");
    if (passInput && !passInput.value) {
      const saved = getSessionPass();
      if (saved) passInput.value = saved;
    }

    updateSerialUiState();
    if (typeof openModal === "function") openModal("modalIotSerial");
  }

  function closeIotSerialModal() {
    if (typeof closeModal === "function") closeModal("modalIotSerial");
  }

  async function readIotSerialIntoInput(inputId) {
    if (!checkPerm("devices.edit")) return;
    openIotSerialModal({ targetInputId: inputId });
    if (!isIotSerialSupported()) return;

    let hasAuthorizedPort = false;
    try {
      if (typeof navigator.serial.getPorts === "function") {
        const ports = await navigator.serial.getPorts();
        hasAuthorizedPort = Array.isArray(ports) && ports.length > 0;
      }
    } catch (_) {}

    const pass = (getEl("txtIotSerialPassword") && getEl("txtIotSerialPassword").value) || getSessionPass();
    if ((serialState.port && serialState.readActive) || (hasAuthorizedPort && pass)) {
      await iotSerialConnectAndRead({ autoApplyOnSuccess: false });
    }
  }

  async function iotSerialConnectAndRead(opts = {}) {
    if (!checkPerm("devices.edit")) return null;
    if (serialState.busy) return null;

    const passEl = getEl("txtIotSerialPassword");
    const password = passEl ? passEl.value : "";
    const baudRate = getSelectedBaudRate();
    const forcePickPort = Boolean(opts && opts.forcePickPort);
    const autoApply = Boolean(opts && opts.autoApplyOnSuccess);

    serialState.busy = true;
    updateSerialUiState();
    try {
      const res = await readIotInfoFromBoard({ password, baudRate, forcePickPort });
      if (!res.ok) {
        if (!res.cancelled) {
          toast(`⚠️ ${res.error}`, true);
          if ((res.needsPassword || res.authFailed) && passEl) {
            if (res.authFailed) passEl.value = "";
            passEl.focus();
          }
        }
        return res;
      }

      renderParsedResult(res.parsed);
      toast(`✅ Đã đọc Mã IoT: ${res.parsed.id}`);
      if (autoApply && serialState.targetInputId) {
        iotSerialApplyToForm();
      }
      return res;
    } catch (err) {
      toast(`❌ Lỗi đọc mạch IoT: ${(err && err.message) || err}`, true);
      return { ok: false, error: (err && err.message) || String(err) };
    } finally {
      serialState.busy = false;
      updateSerialUiState();
    }
  }

  async function iotSerialPickPort() {
    return iotSerialConnectAndRead({ forcePickPort: true });
  }

  async function iotSerialDisconnect() {
    if (serialState.busy) return;
    serialState.busy = true;
    updateSerialUiState();
    try {
      await closeCurrentPort(true);
      toast("Đã ngắt kết nối cổng COM.");
    } finally {
      serialState.busy = false;
      updateSerialUiState();
    }
  }

  function iotSerialClearSavedPassword() {
    setSessionPass("");
    const passEl = getEl("txtIotSerialPassword");
    if (passEl) passEl.value = "";
    updateSerialUiState();
    toast("Đã xóa mật khẩu mạch IoT khỏi phiên làm việc này.");
  }

  function iotSerialApplyToForm() {
    const id = serialState.lastParsed && serialState.lastParsed.id;
    if (!id) {
      toast("⚠️ Chưa có Mã IoT để điền.", true);
      return;
    }
    const targetId = serialState.targetInputId;
    if (!targetId) return;
    const input = getEl(targetId);
    if (input) {
      input.value = id;
      if (typeof input.dispatchEvent === "function" && typeof Event === "function") {
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
    }
    closeIotSerialModal();
    toast(`✅ Đã điền Mã IoT: ${id}`);
  }

  function iotSerialFindDevice() {
    const id = serialState.lastParsed && serialState.lastParsed.id;
    if (!id) {
      toast("⚠️ Chưa có Mã IoT để tìm.", true);
      return;
    }
    closeIotSerialModal();
    if (typeof handleBarcodeScannedCode === "function") {
      handleBarcodeScannedCode(id);
    }
  }

  async function iotSerialCopyId() {
    const id = serialState.lastParsed && serialState.lastParsed.id;
    if (!id) {
      toast("⚠️ Chưa có Mã IoT để sao chép.", true);
      return;
    }
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(id);
      }
      toast(`📋 Đã copy Mã IoT: ${id}`);
    } catch (_) {
      toast(`Mã IoT: ${id}`);
    }
  }

  function iotSerialPrintBarcode() {
    if (!checkPerm("devices.print")) return;
    const id = serialState.lastParsed && serialState.lastParsed.id;
    if (!id) {
      toast("⚠️ Chưa có Mã IoT để in tem.", true);
      return;
    }
    if (typeof window !== "undefined" && typeof window.printIotBarcodeLabel === "function") {
      return window.printIotBarcodeLabel(id);
    }
    toast("⚠️ Chức năng in tem chưa sẵn sàng.", true);
  }

  async function iotSerialLookupCms() {
    if (!checkPerm("devices.check_iot")) return;
    const id = serialState.lastParsed && serialState.lastParsed.id;
    const outEl = getEl("lblIotSerialCmsResult");
    if (!id) {
      toast("⚠️ Chưa có Mã IoT để tra CMS.", true);
      return;
    }
    if (typeof isCmsIotCheckEnabled === "function" && !isCmsIotCheckEnabled()) {
      toast("⚠️ Tính năng kiểm tra CMS IoT hiện đang tắt.", true);
      return;
    }
    if (outEl) {
      outEl.innerHTML = `<span style="color:var(--accent-amber-text);">⏳ Đang tra Mã IoT ${safeHtml(id)} trên cmsiot.saigoniot.vn...</span>`;
    }
    if (typeof fetchCmsIotStatusesOnDemand !== "function") return;
    const items = await fetchCmsIotStatusesOnDemand([id], true);
    if (!items) {
      if (outEl) outEl.innerHTML = `<span style="color:var(--accent-red-text);">❌ Không tra cứu được CMS IoT.</span>`;
      return;
    }
    const parsed = typeof interpretCmsIotStatus === "function"
      ? interpretCmsIotStatus(items[id] || { _notFound: true })
      : { cls: "badge-offline", label: "Không rõ", detail: "" };
    if (outEl) {
      outEl.innerHTML = `<span class="badge ${safeHtml(parsed.cls)}">${safeHtml(parsed.label)}</span> <span style="margin-left:6px;">${safeHtml(parsed.detail)}</span>`;
    }
  }

  function iotSerialOnWriteCmdChange(val) {
    const input = getEl("txtIotSerialWriteVal");
    if (!input) return;
    const kind = String(val || "").toLowerCase();
    const placeholders = {
      domain: "VD: cmsiot.saigoniot.vn",
      serverip: "VD: 223.27.104.244",
      port: "VD: 80",
      id: "VD: 10211",
      active: "(Không cần nhập giá trị)",
    };
    input.placeholder = placeholders[kind] || "";
    input.disabled = kind === "active";
    if (kind === "active") input.value = "";
  }

  function iotSerialOnPresetChange(val) {
    const rawInput = getEl("txtIotSerialRawCmd");
    if (rawInput && val) rawInput.value = val;
  }

  async function iotSerialSendWriteCommand() {
    if (!checkPerm("settings.manage")) return { ok: false, forbidden: true };
    if (!serialState.port || !serialState.readActive) {
      toast("⚠️ Vui lòng kết nối cổng COM trước khi ghi cấu hình.", true);
      return { ok: false };
    }
    const sel = getEl("selIotSerialWriteCmd");
    const valEl = getEl("txtIotSerialWriteVal");
    const cmdType = sel ? sel.value : "";
    const cmdVal = valEl ? valEl.value : "";
    const built = buildIotCommand(cmdType, cmdVal);
    if (!built.ok) {
      toast(`⚠️ ${built.error}`, true);
      return { ok: false, error: built.error };
    }
    const confirmed = typeof window !== "undefined" && typeof window.confirm === "function"
      ? window.confirm(`Bạn chắc chắn muốn gửi lệnh ghi cấu hình xuống mạch IoT?\n\n${built.command.trim()}`)
      : false;
    if (!confirmed) return { ok: false, cancelled: true };

    serialState.busy = true;
    updateSerialUiState();
    try {
      await sendAndCollect(built.command, () => false, { timeoutMs: 2500, idleMs: 400 });
      toast(`✅ Đã gửi lệnh: ${built.command.trim()}`);
      return { ok: true, command: built.command };
    } catch (err) {
      toast(`❌ Lỗi gửi lệnh: ${(err && err.message) || err}`, true);
      return { ok: false, error: (err && err.message) || String(err) };
    } finally {
      serialState.busy = false;
      updateSerialUiState();
    }
  }

  async function iotSerialSendRawCommand() {
    if (!checkPerm("settings.manage")) return { ok: false, forbidden: true };
    if (!serialState.port || !serialState.readActive) {
      toast("⚠️ Vui lòng kết nối cổng COM trước khi gửi lệnh.", true);
      return { ok: false };
    }
    const rawEl = getEl("txtIotSerialRawCmd");
    const presetEl = getEl("selIotSerialPreset");
    const rawVal = (rawEl && rawEl.value.trim())
      ? rawEl.value
      : (presetEl ? presetEl.value : "");
    const cmd = normalizeSerialEscapes(rawVal);
    if (!cmd.trim()) {
      toast("⚠️ Vui lòng nhập lệnh cần gửi.", true);
      return { ok: false };
    }
    const maskedPreview = maskSensitiveLogLine(cmd).trim();
    const confirmed = typeof window !== "undefined" && typeof window.confirm === "function"
      ? window.confirm(`Gửi lệnh trực tiếp xuống mạch IoT?\n\n${maskedPreview}`)
      : false;
    if (!confirmed) return { ok: false, cancelled: true };

    serialState.busy = true;
    updateSerialUiState();
    try {
      await sendAndCollect(cmd, () => false, { timeoutMs: 3000, idleMs: 450 });
      toast("✅ Đã gửi lệnh tay xuống mạch IoT.");
      return { ok: true, command: cmd };
    } catch (err) {
      toast(`❌ Lỗi gửi lệnh: ${(err && err.message) || err}`, true);
      return { ok: false, error: (err && err.message) || String(err) };
    } finally {
      serialState.busy = false;
      updateSerialUiState();
    }
  }

  function iotSerialClearLog() {
    serialState.logCommitted = "";
    serialState.logPendingRaw = "";
    serialState.logText = "";
    const logEl = getEl("txtIotSerialLog");
    if (logEl) logEl.textContent = "";
  }

  function iotSerialDownloadLog() {
    if (!serialState.logText) {
      toast("Log đang trống.", true);
      return;
    }
    try {
      const blob = new Blob([serialState.logText], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `iot_serial_log_${new Date().toISOString().slice(0, 10)}.txt`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      toast(`Không thể tải log: ${(err && err.message) || err}`, true);
    }
  }

  // Initialize visibility class based on Web Serial support
  if (typeof document !== "undefined") {
    if (document.body) {
      syncWebSerialBodyClass();
    } else if (typeof document.addEventListener === "function") {
      document.addEventListener("DOMContentLoaded", syncWebSerialBodyClass);
    }
  }

  const exportsObj = {
    DEFAULT_IOT_BAUD,
    IOT_SERIAL_BAUD_RATES,
    IOT_SERIAL_PASS_SESSION_KEY,
    isIotSerialSupported,
    normalizeSerialEscapes,
    maskSensitiveLogLine,
    buildIotCommand,
    parseIotInfoResponse,
    readIotInfoFromBoard,
    closeCurrentPort,
    openIotSerialModal,
    closeIotSerialModal,
    readIotSerialIntoInput,
    iotSerialConnectAndRead,
    iotSerialPickPort,
    iotSerialDisconnect,
    iotSerialFindDevice,
    iotSerialCopyId,
    iotSerialPrintBarcode,
    iotSerialApplyToForm,
    iotSerialLookupCms,
    iotSerialOnWriteCmdChange,
    iotSerialOnPresetChange,
    iotSerialSendWriteCommand,
    iotSerialSendRawCommand,
    iotSerialClearLog,
    iotSerialDownloadLog,
    iotSerialClearSavedPassword,
  };

  if (typeof window !== "undefined") {
    Object.assign(window, exportsObj);
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = exportsObj;
  }
})();
