"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const {
  BrowserWindow,
  Menu,
  Notification,
  Tray,
  app,
  clipboard,
  dialog,
  ipcMain,
  nativeImage,
  safeStorage,
  screen,
  shell,
} = require("electron");

const { findAnydeskExecutable, openAnydeskSession } = require("./anydesk");
const { createCompatServer } = require("./compat-server");
const { createLocalBridge } = require("./local-bridge");
const { createTunnelManager } = require("./tunnel");
const { detectLocalUsbPrinterAsync, handleDesktopPrintLabel, probeLegacyPythonServer } = require("./usb-printer");

const IS_SMOKE_TEST = process.argv.includes("--smoke-test");
const APP_TITLE = "SGL Smart Broadcast Cloud";
const DEFAULT_WINDOW_STATE = {
  width: 1380,
  height: 880,
  isMaximized: false,
  minimizeToTray: true,
  autoStartUsbServer: false,
  usbServerEnableTunnel: false,
};

let mainWindow = null;
let tray = null;
let localBridge = null;
let compatServer = null;
let tunnelManager = null;
let compatController = null;
let tokenStoreInstance = null;
let bridgeOrigin = "";
let isQuitting = false;
let isPrintHostActive = false;
let hasShownTrayNotice = false;
let windowState = { ...DEFAULT_WINDOW_STATE };

let activeSerialPicker = null;
let activeBlePicker = null;

// Bật hỗ trợ Web Bluetooth cho Chromium/Electron (đặc biệt hữu ích trên Linux/macOS)
app.commandLine.appendSwitch("enable-web-bluetooth");

function resolveWebDir() {
  return app.isPackaged
    ? path.join(process.resourcesPath, "web")
    : path.resolve(__dirname, "..", "..", "web");
}

function resolveIconPath() {
  return path.resolve(__dirname, "..", "build", "icon.png");
}

function getSecretBaseDirs() {
  const dirs = [];
  try {
    dirs.push(path.dirname(app.getPath("exe")));
  } catch (_) {}
  dirs.push(path.resolve(__dirname, "..", ".."));
  return dirs;
}

function getWindowStatePath() {
  return path.join(app.getPath("userData"), "window-state.json");
}

function getTokenStorePath() {
  return path.join(app.getPath("userData"), "sgl_desktop_token.dat");
}

function createEncryptedTokenStore() {
  const filePath = getTokenStorePath();
  const ENC_PREFIX = "SGL_SAFE_V1:";
  let memState = { auth_token: "", legacy_token: "", webhook_url: "" };

  return {
    load() {
      try {
        if (!fs.existsSync(filePath)) {
          return { ...memState };
        }
        const raw = fs.readFileSync(filePath, "utf8");
        if (!raw) return { ...memState };
        let jsonStr = raw;
        if (raw.startsWith(ENC_PREFIX)) {
          if (!safeStorage.isEncryptionAvailable()) {
            return { ...memState };
          }
          const encBuf = Buffer.from(raw.slice(ENC_PREFIX.length), "base64");
          jsonStr = safeStorage.decryptString(encBuf);
        } else if (!safeStorage.isEncryptionAvailable()) {
          return { ...memState };
        }
        const parsed = JSON.parse(jsonStr);
        return {
          auth_token: String((parsed && parsed.auth_token) || "").trim(),
          legacy_token: String((parsed && parsed.legacy_token) || "").trim(),
          webhook_url: String((parsed && parsed.webhook_url) || "").trim(),
        };
      } catch (_) {
        return { ...memState };
      }
    },
    save(nextObj) {
      const normalized = {
        auth_token: String((nextObj && nextObj.auth_token) || "").trim(),
        legacy_token: String((nextObj && nextObj.legacy_token) || "").trim(),
        webhook_url: String((nextObj && nextObj.webhook_url) || "").trim(),
      };
      if (!safeStorage.isEncryptionAvailable()) {
        memState = { ...normalized };
        console.warn("SGL Desktop: safeStorage encryption unavailable; keeping token in memory only and refusing plaintext disk write.");
        return false;
      }
      try {
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        const encBuf = safeStorage.encryptString(JSON.stringify(normalized));
        const content = ENC_PREFIX + encBuf.toString("base64");
        fs.writeFileSync(filePath, content, { encoding: "utf8", mode: 0o600 });
        memState = { ...normalized };
        return true;
      } catch (_) {
        return false;
      }
    },
  };
}

function isRectVisibleOnDisplays(rect) {
  if (typeof rect.x !== "number" || typeof rect.y !== "number") return false;
  const displays = screen.getAllDisplays();
  if (!Array.isArray(displays) || displays.length === 0) return false;
  return displays.some((d) => {
    const wa = d.workArea;
    return (
      rect.x < wa.x + wa.width - 80 &&
      rect.x + rect.width > wa.x + 80 &&
      rect.y < wa.y + wa.height - 60 &&
      rect.y + rect.height > wa.y + 40
    );
  });
}

function loadWindowState() {
  try {
    const statePath = getWindowStatePath();
    if (!fs.existsSync(statePath)) return { ...DEFAULT_WINDOW_STATE };
    const parsed = JSON.parse(fs.readFileSync(statePath, "utf8"));
    const next = {
      width: Math.max(1024, Number(parsed.width) || DEFAULT_WINDOW_STATE.width),
      height: Math.max(680, Number(parsed.height) || DEFAULT_WINDOW_STATE.height),
      isMaximized: Boolean(parsed.isMaximized),
      minimizeToTray: parsed.minimizeToTray !== false,
      autoStartUsbServer: Boolean(parsed.autoStartUsbServer),
      usbServerEnableTunnel: Boolean(parsed.usbServerEnableTunnel),
    };
    if (typeof parsed.x === "number" && typeof parsed.y === "number") {
      const candidate = { x: parsed.x, y: parsed.y, width: next.width, height: next.height };
      if (isRectVisibleOnDisplays(candidate)) {
        next.x = parsed.x;
        next.y = parsed.y;
      }
    }
    return next;
  } catch (_) {
    return { ...DEFAULT_WINDOW_STATE };
  }
}

function saveWindowState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    const isMax = mainWindow.isMaximized();
    const bounds = isMax ? mainWindow.getNormalBounds() : mainWindow.getBounds();
    windowState = {
      ...windowState,
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      isMaximized: isMax,
    };
    const statePath = getWindowStatePath();
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    fs.writeFileSync(statePath, JSON.stringify(windowState, null, 2), "utf8");
  } catch (_) {}
}

function isAllowedExternalUrl(rawUrl) {
  const s = String(rawUrl || "").trim();
  if (!s) return false;
  if (/^anydesk:\d+$/i.test(s)) return true;
  try {
    const parsed = new URL(s);
    return parsed.protocol === "https:";
  } catch (_) {
    return false;
  }
}

function formatSerialDevices(portList) {
  const list = Array.isArray(portList) ? [...portList] : [];
  const isUsbSerial = (p) => {
    const label = `${p.displayName || ""} ${p.portName || ""}`;
    if (/bluetooth/i.test(label)) return false;
    return Boolean(p.vendorId) || /usb|ftdi|ch340|cp210|pl2303|serial port/i.test(label);
  };
  list.sort((a, b) => Number(isUsbSerial(b)) - Number(isUsbSerial(a)));
  return list.map((p) => {
    const id = String(p.portId || "");
    const baseName = String(p.displayName || p.portName || "Cổng Serial");
    const name = p.portName && !baseName.includes(p.portName)
      ? `${baseName} (${p.portName})`
      : baseName;
    const parts = [];
    if (p.portName) parts.push(p.portName);
    if (p.vendorId) parts.push(`VID:${p.vendorId}`);
    if (p.productId) parts.push(`PID:${p.productId}`);
    return {
      id,
      name,
      detail: parts.join(" • ") || id,
    };
  });
}

function formatBleDevices(deviceList) {
  const list = Array.isArray(deviceList) ? deviceList : [];
  const seen = new Set();
  const result = [];
  for (const d of list) {
    const id = String(d.deviceId || "");
    if (!id || seen.has(id)) continue;
    seen.add(id);
    result.push({
      id,
      name: String(d.deviceName || "Thiết bị Bluetooth BLE"),
      detail: id,
    });
  }
  return result;
}

function cancelActivePickers() {
  if (activeSerialPicker && !activeSerialPicker.resolved) {
    activeSerialPicker.resolved = true;
    const cb = activeSerialPicker.callback;
    activeSerialPicker = null;
    try {
      cb("");
    } catch (_) {}
  }
  if (activeBlePicker && !activeBlePicker.resolved) {
    activeBlePicker.resolved = true;
    const cb = activeBlePicker.callback;
    activeBlePicker = null;
    try {
      cb("");
    } catch (_) {}
  }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("sgl:device-picker-close");
  }
}

function buildAppMenu() {
  const isMac = process.platform === "darwin";
  const template = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { label: "Giới thiệu", click: showAboutDialog },
              { type: "separator" },
              { role: "hide", label: "Ẩn ứng dụng" },
              { role: "hideOthers", label: "Ẩn ứng dụng khác" },
              { role: "unhide", label: "Hiện tất cả" },
              { type: "separator" },
              { label: "Thoát hẳn", accelerator: "Cmd+Q", click: quitApp },
            ],
          },
        ]
      : []),
    {
      label: "Tệp",
      submenu: [
        {
          label: "Tải lại trang",
          accelerator: "CmdOrCtrl+R",
          click: () => {
            if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.reload();
          },
        },
        {
          label: "Thu gọn xuống khay khi đóng",
          type: "checkbox",
          checked: Boolean(windowState.minimizeToTray),
          click: (item) => {
            windowState.minimizeToTray = Boolean(item.checked);
            saveWindowState();
            rebuildTrayMenu();
          },
        },
        {
          label: "Mở thư mục dữ liệu ứng dụng",
          click: () => shell.openPath(app.getPath("userData")),
        },
        { type: "separator" },
        { label: "Thoát hẳn", accelerator: isMac ? "Cmd+Q" : "Alt+F4", click: quitApp },
      ],
    },
    {
      label: "Chỉnh sửa",
      submenu: [
        { role: "undo", label: "Hoàn tác" },
        { role: "redo", label: "Làm lại" },
        { type: "separator" },
        { role: "cut", label: "Cắt" },
        { role: "copy", label: "Sao chép" },
        { role: "paste", label: "Dán" },
        { role: "selectAll", label: "Chọn tất cả" },
      ],
    },
    {
      label: "Hiển thị",
      submenu: [
        { role: "zoomIn", label: "Phóng to" },
        { role: "zoomOut", label: "Thu nhỏ" },
        { role: "resetZoom", label: "Kích thước mặc định" },
        { type: "separator" },
        { role: "togglefullscreen", label: "Toàn màn hình" },
        ...(!app.isPackaged || process.env.SGL_ENABLE_DEVTOOLS === "1"
          ? [
              { type: "separator" },
              { role: "toggleDevTools", label: "Công cụ nhà phát triển (DevTools)" },
            ]
          : []),
      ],
    },
    {
      label: "Trợ giúp",
      submenu: [
        { label: "Giới thiệu SGL Desktop", click: showAboutDialog },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function showAboutDialog() {
  const usb = await detectLocalUsbPrinterAsync();
  const hasAnydesk = Boolean(findAnydeskExecutable());
  dialog.showMessageBox(mainWindow || undefined, {
    type: "info",
    title: APP_TITLE,
    message: APP_TITLE,
    detail: [
      `Phiên bản: ${app.getVersion()}`,
      `Nền tảng: ${process.platform} (${process.arch})`,
      `Electron: ${process.versions.electron}`,
      `Máy in USB cục bộ: ${usb.available ? "Đã phát hiện" : "Chưa phát hiện"}`,
      `AnyDesk trên máy: ${hasAnydesk ? "Đã cài đặt" : "Chưa tìm thấy"}`,
    ].join("\n"),
    buttons: ["Đóng"],
  });
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function rebuildTrayMenu() {
  if (!tray) return;
  const cs = compatController ? compatController.getState() : null;
  const statusItems = [];
  if (isPrintHostActive) {
    statusItems.push({ label: "🟢 Host Máy In đang hoạt động", enabled: false });
  }
  if (cs && cs.running) {
    statusItems.push({
      label: cs.tunnel_url
        ? `🟢 Máy chủ 8080 • Tunnel online`
        : "🟢 Máy chủ in 8080 đang chạy",
      enabled: false,
    });
  }
  const menu = Menu.buildFromTemplate([
    { label: "Mở SGL Smart Broadcast", click: showMainWindow },
    {
      label: "Thu gọn xuống khay khi đóng",
      type: "checkbox",
      checked: Boolean(windowState.minimizeToTray),
      click: (item) => {
        windowState.minimizeToTray = Boolean(item.checked);
        saveWindowState();
        buildAppMenu();
      },
    },
    ...statusItems,
    { type: "separator" },
    { label: "Thoát hẳn", click: quitApp },
  ]);
  tray.setContextMenu(menu);
}

function setupTray() {
  if (IS_SMOKE_TEST) return;
  try {
    const iconPath = resolveIconPath();
    const img = nativeImage.createFromPath(iconPath);
    if (img.isEmpty()) return;
    const trayImg = img.resize({ width: 16, height: 16 });
    tray = new Tray(trayImg);
    tray.setToolTip(APP_TITLE);
    tray.on("click", showMainWindow);
    tray.on("double-click", showMainWindow);
    rebuildTrayMenu();
  } catch (_) {
    tray = null;
  }
}

function quitApp() {
  isQuitting = true;
  cancelActivePickers();
  saveWindowState();
  app.quit();
}

function wireSessionAndPickers(win) {
  const sess = win.webContents.session;
  const allowedPerms = new Set([
    "serial",
    "bluetooth",
    "clipboard-read",
    "clipboard-sanitized-write",
    "notifications",
  ]);

  const isTrustedOrigin = (origin) => {
    if (!origin || !bridgeOrigin) return false;
    return String(origin).replace(/\/+$/, "") === bridgeOrigin;
  };

  sess.setPermissionCheckHandler((_wc, permission, requestingOrigin) => {
    return allowedPerms.has(permission) && isTrustedOrigin(requestingOrigin);
  });

  sess.setPermissionRequestHandler((_wc, permission, callback, details) => {
    const origin = (details && details.requestingUrl) ? (() => {
      try {
        return new URL(details.requestingUrl).origin;
      } catch (_) {
        return "";
      }
    })() : "";
    callback(allowedPerms.has(permission) && isTrustedOrigin(origin));
  });

  sess.setDevicePermissionHandler((details) => {
    const dtype = details && details.deviceType;
    return (dtype === "serial" || dtype === "bluetooth") && isTrustedOrigin(details.origin);
  });

  // Web Serial port picker
  sess.on("serial-port-added", (_event, port) => {
    if (!activeSerialPicker || activeSerialPicker.resolved) return;
    if (!activeSerialPicker.ports.some((p) => p.portId === port.portId)) {
      activeSerialPicker.ports.push(port);
    }
    if (win && !win.isDestroyed()) {
      win.webContents.send("sgl:device-picker-update", {
        requestId: activeSerialPicker.requestId,
        devices: formatSerialDevices(activeSerialPicker.ports),
      });
    }
  });

  sess.on("serial-port-removed", (_event, port) => {
    if (!activeSerialPicker || activeSerialPicker.resolved) return;
    activeSerialPicker.ports = activeSerialPicker.ports.filter((p) => p.portId !== port.portId);
    if (win && !win.isDestroyed()) {
      win.webContents.send("sgl:device-picker-update", {
        requestId: activeSerialPicker.requestId,
        devices: formatSerialDevices(activeSerialPicker.ports),
      });
    }
  });

  sess.on("select-serial-port", (event, portList, _wc, callback) => {
    event.preventDefault();
    cancelActivePickers();
    const requestId = `serial_${crypto.randomBytes(6).toString("hex")}`;
    const ports = Array.isArray(portList) ? [...portList] : [];
    activeSerialPicker = { requestId, callback, ports, resolved: false };
    if (win && !win.isDestroyed()) {
      win.webContents.send("sgl:device-picker-open", {
        requestId,
        kind: "serial",
        title: "Chọn cổng COM (Serial)",
        devices: formatSerialDevices(ports),
      });
    } else {
      cancelActivePickers();
    }
  });

  // Web Bluetooth BLE picker (Electron gọi sự kiện này lặp lại khi phát hiện thiết bị mới)
  win.webContents.on("select-bluetooth-device", (event, deviceList, callback) => {
    event.preventDefault();
    const devices = formatBleDevices(deviceList);
    if (activeBlePicker && !activeBlePicker.resolved) {
      activeBlePicker.callback = callback;
      if (win && !win.isDestroyed()) {
        win.webContents.send("sgl:device-picker-update", {
          requestId: activeBlePicker.requestId,
          devices,
        });
      }
      return;
    }
    if (activeSerialPicker && !activeSerialPicker.resolved) {
      cancelActivePickers();
    }
    const requestId = `ble_${crypto.randomBytes(6).toString("hex")}`;
    activeBlePicker = { requestId, callback, resolved: false };
    if (win && !win.isDestroyed()) {
      win.webContents.send("sgl:device-picker-open", {
        requestId,
        kind: "bluetooth",
        title: "Chọn máy in Bluetooth BLE",
        devices,
      });
    } else {
      cancelActivePickers();
    }
  });
}

function wireSecurityAndContextMenu(win) {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(String(url || ""))) {
      shell.openExternal(url).catch(() => {});
    }
    return { action: "deny" };
  });

  win.webContents.on("will-navigate", (event, targetUrl) => {
    if (!targetUrl) return;
    try {
      if (bridgeOrigin && new URL(targetUrl).origin === bridgeOrigin) return;
    } catch (_) {}
    event.preventDefault();
    if (/^anydesk:\d+$/i.test(targetUrl)) {
      const adId = targetUrl.replace(/^anydesk:/i, "");
      const res = openAnydeskSession(adId, "", {
        secretBaseDirs: getSecretBaseDirs(),
        copyClipboard: (txt) => clipboard.writeText(txt),
        openExternal: (u) => shell.openExternal(u),
      });
      if (!res.ok) {
        shell.openExternal(targetUrl).catch(() => {});
      }
      return;
    }
  });

  win.webContents.on("context-menu", (_event, params) => {
    const items = [];
    if (params.isEditable) {
      items.push(
        { role: "cut", label: "Cắt", enabled: params.editFlags.canCut },
        { role: "copy", label: "Sao chép", enabled: params.editFlags.canCopy },
        { role: "paste", label: "Dán", enabled: params.editFlags.canPaste },
        { type: "separator" },
        { role: "selectAll", label: "Chọn tất cả" }
      );
    } else if (params.selectionText && params.selectionText.trim()) {
      items.push(
        { role: "copy", label: "Sao chép" },
        { role: "selectAll", label: "Chọn tất cả" }
      );
    }
    if (items.length > 0) {
      Menu.buildFromTemplate(items).popup({ window: win });
    }
  });
}

function registerIpcHandlers() {
  ipcMain.handle("sgl:get-info", async () => {
    const usb = await detectLocalUsbPrinterAsync();
    return {
      desktop: true,
      version: app.getVersion(),
      platform: process.platform,
      arch: process.arch,
      origin: bridgeOrigin,
      localUsbAvailable: Boolean(usb && usb.available),
      hasAnydesk: Boolean(findAnydeskExecutable()),
      isPrintHostActive,
      compatServer: compatController ? compatController.getState() : null,
    };
  });

  ipcMain.on("sgl:set-print-host-active", (_event, active) => {
    isPrintHostActive = Boolean(active);
    rebuildTrayMenu();
  });

  ipcMain.handle("sgl:open-external", (_event, url) => {
    if (!isAllowedExternalUrl(url)) {
      return { ok: false, message: "Liên kết không được phép" };
    }
    return shell
      .openExternal(String(url))
      .then(() => ({ ok: true }))
      .catch((err) => ({ ok: false, message: err && err.message ? err.message : String(err) }));
  });

  ipcMain.on("sgl:device-picker-result", (_event, payload) => {
    const requestId = String((payload && payload.requestId) || "");
    const selectedId = String((payload && payload.selectedId) || "");
    if (activeSerialPicker && activeSerialPicker.requestId === requestId && !activeSerialPicker.resolved) {
      activeSerialPicker.resolved = true;
      const cb = activeSerialPicker.callback;
      activeSerialPicker = null;
      try {
        cb(selectedId);
      } catch (_) {}
      return;
    }
    if (activeBlePicker && activeBlePicker.requestId === requestId && !activeBlePicker.resolved) {
      activeBlePicker.resolved = true;
      const cb = activeBlePicker.callback;
      activeBlePicker = null;
      try {
        cb(selectedId);
      } catch (_) {}
    }
  });
}

function getCloudflaredSearchDirs() {
  const dirs = [];
  if (process.env.PORTABLE_EXECUTABLE_DIR) {
    const portableDir = process.env.PORTABLE_EXECUTABLE_DIR;
    dirs.push(portableDir);
    dirs.push(path.join(portableDir, "bin"));
    dirs.push(path.resolve(portableDir, "..", "..", "bin"));
  }
  if (process.resourcesPath) dirs.push(path.join(process.resourcesPath, "bin"));
  try {
    const exeDir = path.dirname(app.getPath("exe"));
    dirs.push(path.join(exeDir, "bin"));
    dirs.push(exeDir);
    dirs.push(path.resolve(exeDir, "..", "..", "bin"));
  } catch (_) {}
  dirs.push(path.resolve(__dirname, "..", "..", "bin"));
  try {
    dirs.push(path.join(app.getPath("userData"), "bin"));
  } catch (_) {}
  return dirs;
}

async function renderLabelRasterInWindow(anydeskId, iotId, labelType = "box_15x40", density = 3) {
  if (!mainWindow || mainWindow.isDestroyed()) return "";
  try {
    const script = `typeof buildLocalRasterBase64 === "function" ? buildLocalRasterBase64(${JSON.stringify(String(anydeskId || ""))}, ${JSON.stringify(String(iotId || ""))}, ${JSON.stringify(String(labelType || "box_15x40"))}, ${JSON.stringify(Number(density) || 3)}) : ""`;
    const result = await mainWindow.webContents.executeJavaScript(script, true);
    return typeof result === "string" ? result : "";
  } catch (_) {
    return "";
  }
}

async function createWindowAndStart() {
  const webDir = resolveWebDir();
  if (!fs.existsSync(path.join(webDir, "index.html"))) {
    throw new Error(`Không tìm thấy giao diện web tại: ${webDir}`);
  }

  windowState = loadWindowState();
  tokenStoreInstance = createEncryptedTokenStore();

  const anydeskRunner = (adId, password) =>
    openAnydeskSession(adId, password, {
      secretBaseDirs: getSecretBaseDirs(),
      copyClipboard: (txt) => clipboard.writeText(txt),
      openExternal: (u) => shell.openExternal(u),
    });

  tunnelManager = createTunnelManager({
    port: 8080,
    extraDirs: getCloudflaredSearchDirs(),
    onUrl: (url) => {
      if (compatServer) {
        compatServer.syncTunnelToCloud(url).catch(() => {});
      }
    },
    onStatusChange: () => {
      rebuildTrayMenu();
    },
  });

  compatServer = createCompatServer({
    port: 8080,
    tokenStore: tokenStoreInstance,
    anydeskRunner,
    usbDetector: detectLocalUsbPrinterAsync,
    printerHandler: (data) =>
      handleDesktopPrintLabel(data, {
        usbDetector: detectLocalUsbPrinterAsync,
        legacyProbe: async () => null, // Không gọi đệ quy lại chính cổng 8080
      }),
    renderRaster: renderLabelRasterInWindow,
    tunnelManager,
    onStateChange: () => {
      rebuildTrayMenu();
    },
  });

  compatController = {
    getState: () => ({
      ...compatServer.getState(),
      auto_start: Boolean(windowState.autoStartUsbServer),
      enable_tunnel: Boolean(windowState.usbServerEnableTunnel),
    }),
    start: (opts) => compatServer.start(opts),
    stop: () => compatServer.stop(),
    syncTunnelToCloud: (url) => compatServer.syncTunnelToCloud(url),
    getAutoStart: () => Boolean(windowState.autoStartUsbServer),
    setAutoStart: (autoStart, enableTunnel) => {
      windowState.autoStartUsbServer = Boolean(autoStart);
      if (enableTunnel !== undefined) {
        windowState.usbServerEnableTunnel = Boolean(enableTunnel);
      }
      saveWindowState();
      rebuildTrayMenu();
    },
  };

  localBridge = createLocalBridge({
    webDir,
    preferredPort: IS_SMOKE_TEST ? 0 : 18480,
    appVersion: app.getVersion(),
    tokenStore: tokenStoreInstance,
    usbDetector: detectLocalUsbPrinterAsync,
    anydeskRunner,
    compatController,
    printerHandler: (data) =>
      handleDesktopPrintLabel(data, {
        usbDetector: detectLocalUsbPrinterAsync,
        legacyProbe: () => (compatServer && compatServer.getState().running
          ? Promise.resolve(null)
          : probeLegacyPythonServer(8080, 250)),
      }),
  });

  const started = await localBridge.start();
  bridgeOrigin = started.origin;

  const iconPath = resolveIconPath();

  const winOpts = {
    title: APP_TITLE,
    width: windowState.width,
    height: windowState.height,
    minWidth: 1024,
    minHeight: 680,
    backgroundColor: "#0b1120",
    show: false,
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  };
  if (typeof windowState.x === "number" && typeof windowState.y === "number") {
    winOpts.x = windowState.x;
    winOpts.y = windowState.y;
  }

  mainWindow = new BrowserWindow(winOpts);
  wireSessionAndPickers(mainWindow);
  wireSecurityAndContextMenu(mainWindow);

  const localConsoleErrors = [];
  if (IS_SMOKE_TEST) {
    mainWindow.webContents.on("console-message", (_event, level, message, _line, sourceId) => {
      if (level >= 3) {
        const src = String(sourceId || "");
        const msg = String(message || "");
        const isLocal = !src || src.startsWith(bridgeOrigin);
        const isRemoteFetch = /Failed to fetch|net::ERR_|supabase\.co|fonts\.g|gstatic/i.test(msg);
        if (isLocal && !isRemoteFetch) {
          localConsoleErrors.push(`${msg} (${src})`);
        }
      }
    });
  }

  mainWindow.once("ready-to-show", () => {
    if (IS_SMOKE_TEST) return;
    if (windowState.isMaximized) mainWindow.maximize();
    mainWindow.show();
  });

  mainWindow.on("close", (event) => {
    if (IS_SMOKE_TEST || isQuitting) return;
    const compatRunning = Boolean(compatServer && compatServer.getState().running);
    if (windowState.minimizeToTray || isPrintHostActive || compatRunning) {
      event.preventDefault();
      saveWindowState();
      mainWindow.hide();
      if (!hasShownTrayNotice && tray) {
        hasShownTrayNotice = true;
        try {
          if (Notification.isSupported()) {
            new Notification({
              title: APP_TITLE,
              body: (isPrintHostActive || compatRunning)
                ? "Ứng dụng đang chạy ngầm ở khay hệ thống để tiếp tục nhận lệnh in tem."
                : "Ứng dụng đã thu gọn xuống khay hệ thống. Nhấp biểu tượng SGL để mở lại.",
            }).show();
          }
        } catch (_) {}
      }
      return;
    }
    saveWindowState();
  });

  if (!IS_SMOKE_TEST && windowState.autoStartUsbServer && compatController) {
    mainWindow.webContents.once("did-finish-load", () => {
      compatController.start({ enableTunnel: Boolean(windowState.usbServerEnableTunnel) }).catch(() => {});
    });
  }

  mainWindow.on("closed", () => {
    cancelActivePickers();
    mainWindow = null;
  });

  if (IS_SMOKE_TEST) {
    const safetyTimer = setTimeout(() => {
      console.error("DESKTOP_SMOKE_FAIL: Timeout waiting for page load");
      app.exit(1);
    }, 15000);

    mainWindow.webContents.once("did-finish-load", async () => {
      try {
        const check = await mainWindow.webContents.executeJavaScript(
          `({
            isDesktop: Boolean(window.sglDesktop && window.sglDesktop.isDesktop === true),
            hasLoginGate: Boolean(document.getElementById("loginGate")),
            hasPrintFn: typeof printDeviceLabel === "function",
            hasD11Printer: typeof SglD11Printer === "object"
          })`,
          true
        );
        clearTimeout(safetyTimer);
        if (!check.isDesktop || !check.hasLoginGate || !check.hasPrintFn || !check.hasD11Printer) {
          console.error("DESKTOP_SMOKE_FAIL: Invalid runtime checks", JSON.stringify(check));
          app.exit(1);
          return;
        }
        if (localConsoleErrors.length > 0) {
          console.error("DESKTOP_SMOKE_FAIL: Local console errors", JSON.stringify(localConsoleErrors));
          app.exit(1);
          return;
        }
        console.log("DESKTOP_SMOKE_OK", JSON.stringify({ origin: bridgeOrigin, ...check }));
        await localBridge.stop();
        app.exit(0);
      } catch (err) {
        clearTimeout(safetyTimer);
        console.error("DESKTOP_SMOKE_FAIL:", err && err.message ? err.message : String(err));
        app.exit(1);
      }
    });
  }

  await mainWindow.loadURL(`${bridgeOrigin}/`);
}

const gotLock = IS_SMOKE_TEST ? true : app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    showMainWindow();
  });

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindowAndStart().catch(() => {});
    } else {
      showMainWindow();
    }
  });

  app.on("before-quit", () => {
    isQuitting = true;
    cancelActivePickers();
    saveWindowState();
    if (compatServer) {
      const c = compatServer;
      compatServer = null;
      c.stop().catch(() => {});
    }
    if (localBridge) {
      const b = localBridge;
      localBridge = null;
      b.stop().catch(() => {});
    }
  });

  app.on("window-all-closed", () => {
    if (IS_SMOKE_TEST) return;
    const compatRunning = Boolean(compatServer && compatServer.getState().running);
    if (process.platform !== "darwin") {
      if (!tray || (!windowState.minimizeToTray && !isPrintHostActive && !compatRunning) || isQuitting) {
        app.quit();
      }
    }
  });

  app.whenReady().then(async () => {
    registerIpcHandlers();
    if (!IS_SMOKE_TEST) {
      buildAppMenu();
      setupTray();
    }
    try {
      await createWindowAndStart();
    } catch (err) {
      if (IS_SMOKE_TEST) {
        console.error("DESKTOP_SMOKE_FAIL:", err && err.message ? err.message : String(err));
        app.exit(1);
        return;
      }
      dialog.showErrorBox(APP_TITLE, err && err.message ? err.message : String(err));
      app.quit();
    }
  });
}
