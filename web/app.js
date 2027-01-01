// ============================================================================
// SGL SMART BROADCAST CLOUD — FRONTEND APPLICATION LOGIC
// ============================================================================

const DEFAULT_SUPABASE_URL = "https://ecxzwxjalcifpiuskdty.supabase.co";
const DEFAULT_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_-GlsGNPcgUkdJQ9Bhmfn8g_a9f1Cd46";
const DEFAULT_SUPABASE_WEBHOOK = `${DEFAULT_SUPABASE_URL}/rest/v1/rpc/sgl_webhook`;
const DEFAULT_SUPABASE_DASHBOARD_URL = "https://supabase.com/dashboard/project/ecxzwxjalcifpiuskdty/editor";
const DEFAULT_GAS_WEBHOOK_URL = "https://script.google.com/macros/s/AKfycbxqawYpW8SebK0EK21Cl7C2uw6vN3-Jr7vQIHSAbNxtwXA5H7c_lYRNhXuB7104P0NN/exec";
const DEFAULT_WEBHOOK_URL = DEFAULT_SUPABASE_WEBHOOK;
const DEFAULT_SHEET_URL = "https://docs.google.com/spreadsheets/d/1-7ZrYTDnoL68BNB7D9QQWxhDGcGNXW3VVfdedAtejAg/edit";
// Bật tính năng Check IoT (cmsiot.saigoniot.vn) theo nhu cầu (không tự động quét hàng loạt).
// Đổi thành false (kèm CMSIOT_FEATURE_ENABLED = false trong backend/Code.gs) nếu cần tạm tắt lại.
var CMSIOT_CHECK_ENABLED = true;
const CMSIOT_DISABLED_MESSAGE = "⏸️ Tính năng Check IoT (SaigonIoT CMS) đang tạm tắt để phối hợp bên CMS kiểm tra lỗi server.";

function isCmsIotCheckEnabled() {
  return Boolean(CMSIOT_CHECK_ENABLED);
}
const SB_WEBHOOK_STORAGE_KEY = "sgl_sb_webhook_url";
const RECENT_DEVICES_STORAGE_KEY = "sgl_recent_devices_order_v1";
const PRINT_HOST_IDLE_POLL_MS = 5000;
const AUTO_START_USB_HOST_KEY = "sgl_auto_start_usb_host";
const RECENT_DEVICES_MAX_ENTRIES = 500;
const RECENT_DEVICES_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 ngày
let lastRecentRank = 0;

function normalizeMacKey(mac) {
  return String(mac || "").trim().replace(/[:\-\s]/g, "").toUpperCase();
}

function normalizeAnydeskKey(ad) {
  return String(ad || "").replace(/\D/g, "");
}

function loadPersistedRecentOrder() {
  const map = new Map();
  try {
    const raw = localStorage.getItem(RECENT_DEVICES_STORAGE_KEY);
    if (!raw) return map;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return map;
    const minAllowed = (Date.now() - RECENT_DEVICES_MAX_AGE_MS) * 1000;
    const entries = Object.entries(parsed)
      .filter(([k, v]) => k && typeof v === "number" && isFinite(v) && v >= minAllowed)
      .sort((a, b) => b[1] - a[1])
      .slice(0, RECENT_DEVICES_MAX_ENTRIES);
    entries.forEach(([k, v]) => map.set(k, v));
  } catch (e) {}
  return map;
}

function savePersistedRecentOrder() {
  try {
    const minAllowed = (Date.now() - RECENT_DEVICES_MAX_AGE_MS) * 1000;
    const entries = Array.from(state.persistedRecentOrder.entries())
      .filter(([k, v]) => k && typeof v === "number" && isFinite(v) && v >= minAllowed)
      .sort((a, b) => b[1] - a[1])
      .slice(0, RECENT_DEVICES_MAX_ENTRIES);
    state.persistedRecentOrder = new Map(entries);
    const obj = {};
    entries.forEach(([k, v]) => {
      obj[k] = v;
    });
    localStorage.setItem(RECENT_DEVICES_STORAGE_KEY, JSON.stringify(obj));
  } catch (e) {}
}

function markDeviceAsRecentlyAdded(info, options = {}) {
  const rank = Math.max(Date.now() * 1000, lastRecentRank + 1);
  lastRecentRank = rank;
  const keys = new Set();
  if (info) {
    const addMac = (m) => {
      const k = normalizeMacKey(m);
      if (k) keys.add(k);
    };
    const addAd = (a) => {
      const k = normalizeAnydeskKey(a);
      if (k) keys.add(k);
    };
    if (typeof info === "string") {
      addMac(info);
    } else {
      addMac(info.mac);
      addMac(info.oldMac);
      addAd(info.anydesk_id);
      addAd(info.old_anydesk_id);
      if (Array.isArray(info.extraMacs)) info.extraMacs.forEach(addMac);
      if (Array.isArray(info.extraAds)) info.extraAds.forEach(addAd);
    }
  }
  keys.forEach((k) => {
    state.recentlyAddedKeys.add(k);
    state.sessionRecentOrder.set(k, rank);
    state.persistedRecentOrder.set(k, rank);
  });
  if (options.persist !== false && keys.size > 0) {
    savePersistedRecentOrder();
  }
  return rank;
}

function getDeviceRecentRank(dev, orderMap, preNormMac, preNormAd) {
  if (!orderMap || orderMap.size === 0 || !dev) return 0;
  const mKey = preNormMac !== undefined ? preNormMac : normalizeMacKey(dev.mac);
  const adKey = preNormAd !== undefined ? preNormAd : normalizeAnydeskKey(dev.anydesk_id);
  const rMac = mKey ? (orderMap.get(mKey) || 0) : 0;
  const rAd = adKey ? (orderMap.get(adKey) || 0) : 0;
  return rMac > rAd ? rMac : rAd;
}

let state = {
  webhookUrl: localStorage.getItem(SB_WEBHOOK_STORAGE_KEY) || DEFAULT_WEBHOOK_URL,
  supabaseKey: DEFAULT_SUPABASE_PUBLISHABLE_KEY,
  sheetUrl: localStorage.getItem("sgl_sheet_url") || DEFAULT_SHEET_URL,
  adPass: localStorage.getItem("sgl_ad_pass") || "",
  printServerUrl: localStorage.getItem("sgl_print_server_url") || "",
  printLabelTemplate: localStorage.getItem("sgl_print_label_template") || "auto",
  devices: [],
  qaLogs: [],
  qaLogsLoaded: false,
  qaLogsLoadedMonths: new Set(),
  qaLogsLoadingMonths: new Set(),
  qaLogsAllLoaded: false,
  templates: [],
  stage1AnydeskConfigFiles: { serviceConf: "", systemConf: "", userConf: "", sharedPrefs: {} },
  tasks: [],
  selectedMacs: new Set(),
  filteredDevices: [],
  recentlyAddedKeys: new Set(),
  sessionRecentOrder: new Map(),
  persistedRecentOrder: loadPersistedRecentOrder(),
  syncedMergeKeys: new Set(),
  refreshSeq: 0,
  isAddingDevice: false,
  pendingInitialSearchQuery: "",
  assignModalSingleMode: false,
  assignModalInitialNote: "",
  iotStatusMap: {},
  cmsIotConfigured: false,
  localTokenSynced: false,
  currentPage: 1,
  pageSize: 100,
  lastDeltaSyncTs: "",
  lastDeltaSyncMac: "",
  deltaSupported: true,
  deltaBusy: false,
  dashboardTableDirty: false,
  currentUser: null,
  usersList: [],
  auditLogs: [],
  apiTokens: [],
  securityStatus: null,
  roleDefinitions: null,
  killSwitch: {
    enabled: false,
    message: "Hệ thống đang tạm ngưng hoạt động theo lệnh Quản trị viên.",
    updated_by: "",
    updated_at: "",
    loaded: false
  },
  browserPrintHost: {
    active: false,
    hostId: "",
    hostName: localStorage.getItem("sgl_printer_host_name") || "",
    transport: "",
    printerLabel: "",
    density: parseInt(localStorage.getItem("sgl_printer_density") || "3", 10) || 3,
    printedCount: 0,
    busy: false,
    pollTimer: null,
    worker: null,
    workerUrl: "",
    wakeLock: null,
    onlineHosts: [],
    recentJobs: [],
    localUsbRunning: false
  }
};

let searchDebounceTimer = null;
let deltaIntervalId = null;
let visibilityListenerBound = false;
let printHostUnloadBound = false;
const QA_LOGS_PAGE_SIZE = 200;
let lastProjectOptionsSig = "";
let lastRenderedTableState = null;
let lastPrintHostIdleSig = "";
let qaLogsVisibleLimit = QA_LOGS_PAGE_SIZE;
let lastQaLogsMonthKey = "";
const deviceMetaCache = new WeakMap();

function isUsingSupabaseBackend() {
  const u = String(state.webhookUrl || "");
  return u.includes(".supabase.co") || u.includes("/rest/v1/rpc/sgl_webhook");
}

function updateTopBackendButton() {
  const btn = document.getElementById("btnOpenSheetTop");
  if (!btn) return;
  const labelEl = btn.querySelector ? btn.querySelector(".sidebar-link-text") : null;
  if (isUsingSupabaseBackend()) {
    btn.href = DEFAULT_SUPABASE_DASHBOARD_URL;
    if (labelEl) labelEl.textContent = "Mở Supabase Bảng";
    else btn.textContent = "Mở Supabase Bảng";
  } else {
    btn.href = state.sheetUrl || DEFAULT_SHEET_URL;
    if (labelEl) labelEl.textContent = "Mở Google Sheet";
    else btn.textContent = "Mở Google Sheet";
  }
}

function isAllowedPrintServerUrl(rawUrl) {
  const clean = String(rawUrl || "").trim().replace(/\/+$/, "");
  if (!clean) return false;
  try {
    const u = new URL(clean);
    const host = (u.hostname || "").toLowerCase();
    if (u.protocol === "https:") {
      return host.endsWith(".trycloudflare.com") && host.split(".").length >= 3;
    }
    if (u.protocol === "http:") {
      return host === "127.0.0.1" || host === "localhost";
    }
    return false;
  } catch (e) {
    return false;
  }
}

// Đọc tham số URL chia sẻ nhanh nếu có: ?printer=https://...
try {
  const urlParams = new URLSearchParams(window.location.search);
  const qPrinter = urlParams.get("printer") || urlParams.get("print_url");
  if (qPrinter) {
    const cleanUrl = qPrinter.trim().replace(/\/+$/, "");
    if (isAllowedPrintServerUrl(cleanUrl)) {
      state.printServerUrl = cleanUrl;
      localStorage.setItem("sgl_print_server_url", cleanUrl);
    }
  }
  const qScan = urlParams.get("q") || urlParams.get("scan") || urlParams.get("code");
  if (qScan && qScan.trim()) {
    state.pendingInitialSearchQuery = qScan.trim();
  }
} catch (e) {}

// ============================================================================
// THEME SWITCHER (DARK / LIGHT MODE — MODERN WEB GUIDANCE)
// ============================================================================
const colorSchemeMedia = window.matchMedia("(prefers-color-scheme: dark)");

function getSystemTheme() {
  return colorSchemeMedia.matches ? "dark" : "light";
}

function getStoredThemeOverride() {
  try {
    const val = localStorage.getItem("sgl_theme");
    return val === "light" || val === "dark" ? val : null;
  } catch (e) {
    return null;
  }
}

function getCurrentTheme() {
  return getStoredThemeOverride() || getSystemTheme();
}

function syncColorSchemeMeta(override) {
  const scheme = override === "light" || override === "dark" ? override : "light dark";
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (meta) {
    meta.content = scheme;
  }
  if (document.documentElement && document.documentElement.style) {
    document.documentElement.style.colorScheme = scheme;
  }
}

function updateThemeButtons(theme) {
  const isLight = theme === "light";
  const btnTop = document.getElementById("btnToggleTheme");
  const btnLogin = document.getElementById("btnLoginThemeToggle");
  const moonSvg = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  const sunSvg = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="4" stroke="currentColor" stroke-width="1.8"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`;
  const label = isLight ? `${moonSvg}<span>Chế độ tối</span>` : `${sunSvg}<span>Chế độ sáng</span>`;
  const title = isLight ? "Chuyển sang giao diện Tối" : "Chuyển sang giao diện Sáng";

  if (btnTop) {
    btnTop.innerHTML = label;
    btnTop.title = title;
  }
  if (btnLogin) {
    btnLogin.innerHTML = label;
    btnLogin.title = title;
  }
}

function toggleTheme() {
  const currentRendered = getCurrentTheme();
  const next = currentRendered === "light" ? "dark" : "light";
  const sysTheme = getSystemTheme();

  try {
    if (next === sysTheme) {
      localStorage.removeItem("sgl_theme");
      syncColorSchemeMeta(null);
    } else {
      localStorage.setItem("sgl_theme", next);
      syncColorSchemeMeta(next);
    }
  } catch (e) {
    syncColorSchemeMeta(next);
  }

  updateThemeButtons(next);
  if (typeof showToast === "function") {
    showToast(next === "light" ? "☀️ Đã chuyển sang Giao diện Sáng" : "🌙 Đã chuyển sang Giao diện Tối");
  }
}

window.addEventListener("storage", (e) => {
  if (e.key === "sgl_theme" || e.key === null) {
    syncColorSchemeMeta(getStoredThemeOverride());
    updateThemeButtons(getCurrentTheme());
  }
});

colorSchemeMedia.addEventListener("change", () => {
  updateThemeButtons(getCurrentTheme());
});

try {
  syncColorSchemeMeta(getStoredThemeOverride());
  updateThemeButtons(getCurrentTheme());
} catch (e) {}

const STAGE1_ANYDESK_PERMS_CMD =
  "appops set com.anydesk.anydeskandroid PROJECT_MEDIA allow ; " +
  "appops set com.anydesk.anydeskandroid SYSTEM_ALERT_WINDOW allow ; " +
  "settings put secure enabled_accessibility_services com.anydesk.adcontrol.aosp/com.anydesk.adcontrol.AccService:com.anydesk.adcontrol.ad1/com.anydesk.adcontrol.AccService ; " +
  "settings put secure accessibility_enabled 1 ; " +
  "dumpsys deviceidle whitelist +com.anydesk.anydeskandroid >/dev/null 2>&1 ; " +
  "cmd appops set com.anydesk.anydeskandroid RUN_IN_BACKGROUND allow >/dev/null 2>&1 ; " +
  "cmd appops set com.anydesk.anydeskandroid RUN_ANY_IN_BACKGROUND allow >/dev/null 2>&1 ; true";

const STAGE1_ANYDESK_INIT_CMD =
  'has_id="" ; ' +
  'for base in /data_mirror/data_de/null/0/com.anydesk.anydeskandroid /data_mirror/data_ce/null/0/com.anydesk.anydeskandroid /data/user_de/0/com.anydesk.anydeskandroid /data/user/0/com.anydesk.anydeskandroid /data/data/com.anydesk.anydeskandroid; do ' +
  '  for f in "$base/files/.anydesk/system.conf" "$base/files/.anydesk/service.conf"; do ' +
  '    if [ -f "$f" ] && grep -q \'ad.anynet.id=\' "$f" 2>/dev/null; then has_id="1"; fi; ' +
  '  done; ' +
  'done ; ' +
  'if [ -z "$has_id" ]; then ' +
  '  monkey -p com.anydesk.anydeskandroid -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1 ; ' +
  '  i=0; while [ $i -lt 10 ]; do sleep 1; ' +
  '    for base in /data_mirror/data_de/null/0/com.anydesk.anydeskandroid /data_mirror/data_ce/null/0/com.anydesk.anydeskandroid /data/user_de/0/com.anydesk.anydeskandroid /data/user/0/com.anydesk.anydeskandroid /data/data/com.anydesk.anydeskandroid; do ' +
  '      if [ -f "$base/files/.anydesk/system.conf" ] && grep -q \'ad.anynet.id=\' "$base/files/.anydesk/system.conf" 2>/dev/null; then i=10; fi; ' +
  '    done; i=$((i+1)); ' +
  '  done; ' +
  'fi';

function normalizeApkDownloadUrl(rawUrl) {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) return "";
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch (e) {
    return "";
  }
  const proto = (parsed.protocol || "").toLowerCase();
  if (proto !== "https:") {
    return "";
  }
  const host = (parsed.hostname || "").toLowerCase();
  if (host === "drive.google.com" || host === "drive.usercontent.google.com") {
    const match = trimmed.match(/(?:\/file\/d\/|[?&]id=)([a-zA-Z0-9_-]{20,})/);
    if (match && match[1]) {
      return `https://drive.usercontent.google.com/download?id=${match[1]}&export=download&confirm=t`;
    }
  }
  return trimmed;
}

function stripAnydeskIdentityLines(rawText) {
  const normalized = String(rawText || "").replace(/\r\n?/g, "\n");
  const kept = normalized
    .split("\n")
    .filter(line => !/^\s*ad\.anynet\.(id|cert|pkey|alias|register)\b/i.test(line));
  const joined = kept.join("\n").trim();
  return joined ? `${joined}\n` : "";
}

function utf8EncodeBytes(str) {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(str);
  }
  const bytes = [];
  for (let i = 0; i < str.length; i++) {
    let code = str.charCodeAt(i);
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(++i);
      const cp = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
      bytes.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f)
      );
    } else {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  return bytes;
}

function encodeUtf8ToBase64(text) {
  const str = String(text || "");
  if (typeof TextEncoder !== "undefined" && typeof btoa === "function") {
    const bytes = new TextEncoder().encode(str);
    let bin = "";
    for (let i = 0; i < bytes.length; i++) {
      bin += String.fromCharCode(bytes[i]);
    }
    return btoa(bin);
  }
  if (typeof Buffer !== "undefined") {
    return Buffer.from(str, "utf8").toString("base64");
  }
  const bytes = utf8EncodeBytes(str);
  if (typeof btoa === "function") {
    let bin = "";
    for (let i = 0; i < bytes.length; i++) {
      bin += String.fromCharCode(bytes[i]);
    }
    return btoa(bin);
  }
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    const n = (b0 << 16) | (b1 << 8) | b2;
    out += alphabet[(n >> 18) & 63];
    out += alphabet[(n >> 12) & 63];
    out += has1 ? alphabet[(n >> 6) & 63] : "=";
    out += has2 ? alphabet[n & 63] : "=";
  }
  return out;
}

function buildAnydeskConfigRestoreShellCmd(configFiles) {
  const cfg = configFiles && typeof configFiles === "object" ? configFiles : {};
  const confEntries = [
    ["service.conf", stripAnydeskIdentityLines(cfg.serviceConf || cfg["service.conf"] || "")],
    ["system.conf", stripAnydeskIdentityLines(cfg.systemConf || cfg["system.conf"] || "")],
    ["user.conf", stripAnydeskIdentityLines(cfg.userConf || cfg["user.conf"] || "")]
  ].filter(([, content]) => content.length > 0);

  const sharedPrefsMap = cfg.sharedPrefs && typeof cfg.sharedPrefs === "object" ? cfg.sharedPrefs : {};
  const xmlEntries = Object.entries(sharedPrefsMap)
    .map(([fileName, content]) => [
      String(fileName || "").split(/[\\/]/).pop(),
      String(content || "").replace(/\r\n?/g, "\n")
    ])
    .filter(([baseName, content]) => (
      /^[a-zA-Z0-9._-]+\.xml$/.test(baseName) &&
      !baseName.includes("..") &&
      content.trim().length > 0
    ));

  if (confEntries.length === 0 && xmlEntries.length === 0) {
    return "";
  }

  const lines = [
    "am force-stop com.anydesk.anydeskandroid 2>/dev/null || true",
    "sleep 1",
    "T=/data/local/tmp/sgl_ad_tpl",
    'mkdir -p "$T/shared_prefs"',
    'dec_b64() { if command -v base64 >/dev/null 2>&1; then printf \'%s\\n\' "$1" | base64 -d; elif command -v toybox >/dev/null 2>&1; then printf \'%s\\n\' "$1" | toybox base64 -d; else printf \'%s\\n\' "$1" | busybox base64 -d; fi; }'
  ];

  for (const [confName, content] of confEntries) {
    lines.push(`dec_b64 '${encodeUtf8ToBase64(content)}' > "$T/${confName}"`);
  }

  for (const [xmlName, content] of xmlEntries) {
    lines.push(`dec_b64 '${encodeUtf8ToBase64(content)}' > "$T/shared_prefs/${xmlName}"`);
  }

  let loopCmd =
    "for base in /data_mirror/data_de/null/0/com.anydesk.anydeskandroid /data_mirror/data_ce/null/0/com.anydesk.anydeskandroid /data/user_de/0/com.anydesk.anydeskandroid /data/user/0/com.anydesk.anydeskandroid /data/data/com.anydesk.anydeskandroid; do " +
    '  target="$base/files/.anydesk"; ' +
    '  OWNER=$(stat -c "%u:%g" "$base" 2>/dev/null); ';

  if (confEntries.length > 0) {
    loopCmd +=
      '  if [ -d "$target" ]; then ' +
      "    for f in service.conf system.conf user.conf; do " +
      '      if [ -s "$T/$f" ]; then ' +
      '        rm -f "$target/$f.new"; ' +
      '        if [ -f "$target/$f" ]; then ' +
      '          grep -E \'^ad\\.anynet\\.(id|cert|pkey|alias|register)\' "$target/$f" > "$target/$f.new" 2>/dev/null || true; ' +
      "        fi; " +
      '        cat "$T/$f" >> "$target/$f.new"; ' +
      '        mv "$target/$f.new" "$target/$f"; ' +
      "      fi; " +
      "    done; " +
      '    if [ -n "$OWNER" ]; then chown -R $OWNER "$base/files" 2>/dev/null; fi; ' +
      '    chmod 600 "$target"/*.conf 2>/dev/null; ' +
      "  fi; ";
  }

  if (xmlEntries.length > 0) {
    loopCmd +=
      '  if [ -d "$base" ]; then ' +
      '    mkdir -p "$base/shared_prefs" 2>/dev/null; ' +
      '    cp -f "$T/shared_prefs/"*.xml "$base/shared_prefs/" 2>/dev/null || true; ' +
      '    if [ -n "$OWNER" ]; then chown -R $OWNER "$base/shared_prefs" 2>/dev/null; fi; ' +
      '    chmod 660 "$base/shared_prefs/"*.xml 2>/dev/null; ' +
      "  fi; ";
  }

  loopCmd += "done";
  lines.push(loopCmd);
  lines.push('rm -f "$T/shared_prefs/"* "$T/"* 2>/dev/null ; rmdir "$T/shared_prefs" "$T" 2>/dev/null || true ; sync');

  return lines.join(" ; ");
}

function buildStage1AnydeskSteps(options = {}) {
  const opts = options && typeof options === "object" ? options : {};
  const anydeskUrl = normalizeApkDownloadUrl(opts.anydeskUrl || "");
  const adcontrolUrl = normalizeApkDownloadUrl(opts.adcontrolUrl || "");
  const anydeskSha256 = String(opts.anydeskSha256 || "").trim().toLowerCase();
  const adcontrolSha256 = String(opts.adcontrolSha256 || "").trim().toLowerCase();
  const steps = [];
  const cleanupFiles = [];

  if (anydeskUrl) {
    steps.push({
      action: "shell_cmd",
      params: {
        cmd: "am force-stop com.anydesk.anydeskandroid 2>/dev/null || true"
      }
    });
    const anydeskDlParams = {
      url: anydeskUrl,
      save_as: "02_anydesk.apk"
    };
    if (anydeskSha256) {
      anydeskDlParams.sha256 = anydeskSha256;
    }
    steps.push({
      action: "download_apk",
      params: anydeskDlParams
    });
    steps.push({
      action: "install_apk",
      params: {
        file: "02_anydesk.apk"
      }
    });
    cleanupFiles.push("/sdcard/SGL_Tasks/02_anydesk.apk");
  }

  if (adcontrolUrl) {
    const adcontrolDlParams = {
      url: adcontrolUrl,
      save_as: "03_adcontrol-aosp.apk"
    };
    if (adcontrolSha256) {
      adcontrolDlParams.sha256 = adcontrolSha256;
    }
    steps.push({
      action: "download_apk",
      params: adcontrolDlParams
    });
    steps.push({
      action: "install_apk",
      params: {
        file: "03_adcontrol-aosp.apk"
      }
    });
    cleanupFiles.push("/sdcard/SGL_Tasks/03_adcontrol-aosp.apk");
  }

  steps.push({
    action: "shell_cmd",
    params: {
      cmd: STAGE1_ANYDESK_PERMS_CMD
    }
  });

  steps.push({
    action: "shell_cmd",
    params: {
      cmd: STAGE1_ANYDESK_INIT_CMD
    }
  });

  const restoreCmd = buildAnydeskConfigRestoreShellCmd(opts.configFiles);
  if (restoreCmd) {
    steps.push({
      action: "shell_cmd",
      params: {
        cmd: restoreCmd
      }
    });
  }

  const cleanupPrefix = cleanupFiles.length > 0
    ? `rm -f ${cleanupFiles.join(" ")} 2>/dev/null ; `
    : "";

  steps.push({
    action: "shell_cmd",
    params: {
      cmd: `${cleanupPrefix}monkey -p com.anydesk.anydeskandroid -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1 ; sleep 2`
    }
  });

  return steps;
}

function mergeTemplatesWithDefaults(cloudTemplates) {
  const cloudList = Array.isArray(cloudTemplates) ? cloudTemplates : [];
  const merged = cloudList.map(t => ({ ...t, _isBuiltInOnly: false }));
  const existingNames = new Set(
    merged
      .map(t => String((t && t.template_name) || "").trim().toLowerCase())
      .filter(Boolean)
  );
  for (const defTpl of DEFAULT_TEMPLATES) {
    const key = String(defTpl.template_name || "").trim().toLowerCase();
    if (key && !existingNames.has(key)) {
      merged.push({ ...defTpl, _isBuiltInOnly: true });
      existingNames.add(key);
    }
  }
  return merged;
}

const DEFAULT_TEMPLATES = [
  {
    template_name: "deploy_radio_36",
    description: "Cài đặt & Nâng cấp Radio 3.6 (HTTPS + kiểm tra SHA-256 & cài qua Root)",
    steps_json: JSON.stringify([
      {
        action: "shell_cmd",
        params: {
          cmd: "am force-stop vn.phitn.app.radiostation ; am force-stop com.radiostation"
        }
      },
      {
        action: "download_apk",
        params: {
          url: "https://drive.usercontent.google.com/download?id=1fU02IfohDL0FnLFmkz1TZ3tlSrpDfRdD&export=download&confirm=t",
          save_as: "Radio3.6.apk",
          sha256: "009a270407ef34350468a5eaadfee7dd066c62519688f4a40cc22c1d41beabd2"
        }
      },
      {
        action: "install_apk",
        params: {
          file: "Radio3.6.apk"
        }
      },
      {
        action: "shell_cmd",
        params: {
          cmd: "rm -f /sdcard/SGL_Tasks/Radio3.6.apk 2>/dev/null || true"
        }
      },
      {
        action: "start_app",
        params: {
          package: "vn.phitn.app.radiostation",
          activity: "vn.phitn.app.radiostation.ui.SplashActivity"
        }
      },
      {
        action: "report_field",
        params: {
          field: "software",
          value: "Radio 3.6"
        }
      }
    ], null, 2)
  },
  {
    template_name: "deploy_vnpt_ics",
    description: "Chuyển sang VNPT ICS (HTTPS + kiểm tra SHA-256, cài ICS, tự động lấy MAC ICS lên Sheet)",
    steps_json: JSON.stringify([
      {
        action: "shell_cmd",
        params: {
          cmd: "am force-stop vn.phitn.app.radiostation ; am force-stop com.radiostation"
        }
      },
      {
        action: "download_apk",
        params: {
          url: "https://drive.usercontent.google.com/download?id=1Qozu11xJNhvwSFlTPfC8rpFa8Zy8gLvF&export=download&confirm=t",
          save_as: "ics.apk",
          sha256: "905ab396b22cf413db8415cc9dc7d8230e317989ee7be86dbd6d66a72e6239b2"
        }
      },
      {
        action: "install_apk",
        params: {
          file: "ics.apk"
        }
      },
      {
        action: "shell_cmd",
        params: {
          cmd: "rm -f /sdcard/SGL_Tasks/ics.apk 2>/dev/null || true"
        }
      },
      {
        action: "start_app",
        params: {
          package: "com.app.ics_content_management",
          activity: "vn.vnpt.digo.ics.MainActivity"
        }
      },
      {
        action: "extract_ics_mac",
        params: {
          package: "com.app.ics_content_management"
        }
      },
      {
        action: "report_field",
        params: {
          field: "software",
          value: "VNPT ICS"
        }
      }
    ], null, 2)
  },
  {
    template_name: "deploy_radio_166",
    description: "Chuyển sang Radio 1.66 (HTTPS + kiểm tra SHA-256 & cài đè hạ phiên bản qua Root)",
    steps_json: JSON.stringify([
      {
        action: "shell_cmd",
        params: {
          cmd: "am force-stop vn.phitn.app.radiostation ; am force-stop com.radiostation"
        }
      },
      {
        action: "download_apk",
        params: {
          url: "https://drive.usercontent.google.com/download?id=1fa3-qqFUJ6d9sCuLjidHAI6eom1mlxJ5&export=download&confirm=t",
          save_as: "radio.apk",
          sha256: "3d2138fb5b222512d4b9937ecdf3656fb4cc6f066ed48702d1ed45f1ed79bf2b"
        }
      },
      {
        action: "install_apk",
        params: {
          file: "radio.apk",
          allow_downgrade: true
        }
      },
      {
        action: "shell_cmd",
        params: {
          cmd: "rm -f /sdcard/SGL_Tasks/radio.apk 2>/dev/null || true"
        }
      },
      {
        action: "start_app",
        params: {
          package: "vn.phitn.app.radiostation",
          activity: "vn.phitn.app.radiostation.ui.SplashActivity"
        }
      },
      {
        action: "report_field",
        params: {
          field: "software",
          value: "Radio 1.66"
        }
      }
    ], null, 2)
  },
  {
    template_name: "deploy_radio_20",
    description: "Nâng cấp Radio 2.0 (HTTPS + kiểm tra SHA-256 & cài đè sạch qua Root, cấu hình Radio 2.0)",
    steps_json: JSON.stringify([
      {
        action: "shell_cmd",
        params: {
          cmd: "am force-stop vn.phitn.app.radiostation ; am force-stop com.radiostation"
        }
      },
      {
        action: "download_apk",
        params: {
          url: "https://drive.usercontent.google.com/download?id=1bLxqszxg5DficlG02cWZFjmGLxbMhiFT&export=download&confirm=t",
          save_as: "Radio2.0.apk",
          sha256: "c03bfcecdfb475894475a37bf3b16ee773a81049d0f7e20472a73efb7b91f4d1"
        }
      },
      {
        action: "install_apk",
        params: {
          file: "Radio2.0.apk"
        }
      },
      {
        action: "shell_cmd",
        params: {
          cmd: "rm -f /sdcard/SGL_Tasks/Radio2.0.apk 2>/dev/null || true"
        }
      },
      {
        action: "start_app",
        params: {
          package: "vn.phitn.app.radiostation",
          activity: "vn.phitn.app.radiostation.ui.SplashActivity"
        }
      },
      {
        action: "report_field",
        params: {
          field: "software",
          value: "Radio 2.0"
        }
      }
    ], null, 2)
  },
  {
    template_name: "reinstall_stage1_anydesk",
    description: "GĐ1: Cài lại AnyDesk + Mật khẩu + Cấp quyền (giữ nguyên mọi app & dự án)",
    steps_json: JSON.stringify(buildStage1AnydeskSteps(), null, 2)
  }
];

// ============================================================================
// AUTHENTICATION & SECURITY (SUPABASE RBAC SESSIONS & SERVICE TOKENS)
// ============================================================================
const AUTH_STORAGE_KEY = "sgl_cloud_auth_session_v1";
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

// ============================================================================
// RBAC ROLES & PERMISSIONS CATALOG (3 VAI TRÒ CHUẨN + 11 QUYỀN CHI TIẾT)
// ============================================================================
const RBAC_ROLES = {
  super_admin: {
    label: "Quản trị tối cao",
    shortLabel: "Quản trị",
    permissions: [
      "devices.view",
      "devices.check_iot",
      "devices.anydesk",
      "devices.print",
      "devices.print_host",
      "devices.edit",
      "devices.import",
      "qa.view",
      "qa.manage",
      "ota.deploy",
      "templates.manage",
      "settings.manage",
      "users.manage"
    ]
  },
  technician: {
    label: "Kỹ thuật / Kho / OTA",
    shortLabel: "Kỹ thuật",
    permissions: [
      "devices.view",
      "devices.check_iot",
      "devices.anydesk",
      "devices.print",
      "devices.print_host",
      "devices.edit",
      "devices.import",
      "qa.view",
      "ota.deploy"
    ]
  },
  viewer: {
    label: "Chỉ xem / Kế toán",
    shortLabel: "Chỉ xem",
    permissions: [
      "devices.view",
      "qa.view"
    ]
  }
};

const RBAC_PERMISSION_CATALOG = [
  { key: "devices.view", group: "Thiết bị", label: "Xem Dashboard, lọc & xuất CSV" },
  { key: "devices.check_iot", group: "Thiết bị", label: "Kiểm tra trạng thái IoT online (CMS SaigonIoT)" },
  { key: "devices.anydesk", group: "Thiết bị", label: "Kết nối AnyDesk & dùng mật khẩu mặc định" },
  { key: "devices.print", group: "Thiết bị", label: "In tem mã vạch đơn lẻ & hàng loạt" },
  { key: "devices.print_host", group: "Thiết bị", label: "Host máy in xưởng & đồng bộ link Cloudflare Tunnel" },
  { key: "devices.edit", group: "Thiết bị", label: "Thêm Box lẻ, sửa AnyDesk/IoT, gán dự án" },
  { key: "devices.import", group: "Thiết bị", label: "Import dự án cũ & Đẩy Google Sheet ngoài" },
  { key: "qa.view", group: "QA & Lương", label: "Xem & xuất báo cáo Thống kê QA tháng" },
  { key: "qa.manage", group: "QA & Lương", label: "Chốt ngược ngày QA & Xóa lượt QA" },
  { key: "ota.deploy", group: "Triển khai OTA", label: "Xem Tab OTA & Đẩy lệnh OTA xuống Box" },
  { key: "templates.manage", group: "Triển khai OTA", label: "Xem & soạn/sửa kịch bản hệ thống (Root)" },
  { key: "settings.manage", group: "Hệ thống", label: "Cấu hình Backend, Sheet, CMS IoT, Tách Sheet" },
  { key: "users.manage", group: "Hệ thống", label: "Quản lý Tài khoản, Phân quyền & Audit Log" }
];

function computeEffectivePermissions(role, extraPermissions, revokedPermissions) {
  const roleDef = RBAC_ROLES[String(role || "").toLowerCase()] || RBAC_ROLES.viewer;
  const set = new Set(roleDef.permissions || []);
  if (Array.isArray(extraPermissions)) {
    extraPermissions.forEach(p => {
      if (RBAC_PERMISSION_CATALOG.some(item => item.key === p)) set.add(p);
    });
  }
  if (Array.isArray(revokedPermissions)) {
    revokedPermissions.forEach(p => set.delete(p));
  }
  return Array.from(set);
}

function getCurrentUser() {
  if (state.currentUser && state.currentUser.username) return state.currentUser;
  const sess = getStoredAuthSession();
  return (sess && sess.user) ? sess.user : null;
}

function hasPermission(perm) {
  if (!perm) return true;
  const user = getCurrentUser();
  if (!user) return false;
  const perms = Array.isArray(user.permissions)
    ? user.permissions
    : computeEffectivePermissions(user.role, user.extra_permissions, user.revoked_permissions);
  return perms.includes(perm);
}

function hasAnyPermission(perms) {
  if (!Array.isArray(perms) || perms.length === 0) return true;
  return perms.some(p => hasPermission(p));
}

function canAccessTab(tabId) {
  switch (tabId) {
    case "tab-dashboard": return hasPermission("devices.view");
    case "tab-deploy": return hasPermission("ota.deploy");
    case "tab-builder": return hasPermission("templates.manage");
    case "tab-settings": return hasPermission("settings.manage");
    case "tab-users": return hasPermission("users.manage");
    default: return true;
  }
}

function requirePermission(perm, customMsg) {
  if (hasPermission(perm)) return true;
  const permInfo = RBAC_PERMISSION_CATALOG.find(item => item.key === perm);
  const label = permInfo ? permInfo.label : perm;
  showToast(customMsg || `⛔ Tài khoản của bạn chưa được cấp quyền: ${label}`, true);
  return false;
}

function applyRolePermissionsToUI() {
  if (typeof document === "undefined") return;
  const user = getCurrentUser();

  document.querySelectorAll("[data-perm]").forEach(el => {
    const req = el.getAttribute("data-perm");
    const allowed = hasPermission(req) && !(req === "devices.check_iot" && !isCmsIotCheckEnabled());
    el.hidden = !allowed;
    el.style.display = allowed ? "" : "none";
  });

  document.querySelectorAll("[data-any-perm]").forEach(el => {
    const reqList = String(el.getAttribute("data-any-perm") || "").split(",").map(s => s.trim()).filter(Boolean);
    const allowed = hasAnyPermission(reqList);
    el.hidden = !allowed;
    el.style.display = allowed ? "" : "none";
  });

  const avatarEl = document.getElementById("sidebarUserAvatar");
  const nameEl = document.getElementById("sidebarUserName");
  const roleEl = document.getElementById("sidebarUserRole");
  if (user) {
    const displayName = user.full_name || user.username || "Người dùng";
    const initials = displayName.trim().split(/\s+/).map(w => w[0] || "").join("").slice(0, 2).toUpperCase() || "US";
    const roleMeta = RBAC_ROLES[user.role] || { shortLabel: user.role || "viewer" };
    const projScope = Array.isArray(user.allowed_projects) && user.allowed_projects.length > 0
      ? ` · ${user.allowed_projects.length} dự án`
      : "";
    if (avatarEl) {
      avatarEl.textContent = initials;
      avatarEl.title = `${displayName} (${user.username})`;
    }
    if (nameEl) nameEl.textContent = displayName;
    if (roleEl) roleEl.textContent = `${user.username} • ${roleMeta.shortLabel}${projScope}`;
  }

  const kpiProjSub = document.getElementById("kpiProjectsSub");
  if (kpiProjSub) {
    kpiProjSub.textContent = hasPermission("settings.manage")
      ? "Bấm tách Sheet tự động"
      : "Danh sách dự án quản lý";
  }

  const btnChangePass = document.getElementById("btnOpenChangePassword");
  if (btnChangePass) {
    const sess = getStoredAuthSession();
    const canSelfPwd = !!(sess && sess.mode === "supabase_rbac");
    btnChangePass.hidden = !canSelfPwd;
    btnChangePass.style.display = canSelfPwd ? "" : "none";
  }

  syncCmsIotUiAvailability();
  if (typeof renderKillSwitchUI === "function") {
    renderKillSwitchUI();
  }
  if (typeof syncAiAssistantUserContext === "function") {
    syncAiAssistantUserContext();
  }
}

function handleProjectsKpiClick() {
  if (hasPermission("settings.manage")) {
    syncSheetsOnCloud();
  } else {
    toggleProjectComboMenu();
  }
}

let syncIntervalId = null;
let failedLoginAttempts = 0;
let loginLockUntil = 0;

function validateAndNormalizeSessionObj(parsed) {
  if (!parsed || typeof parsed !== "object") return null;

  // Chỉ chấp nhận phiên RBAC xác thực phía server qua Supabase (session_token = sgl_sess_...)
  if (parsed.mode === "supabase_rbac" && typeof parsed.token === "string" && parsed.token.startsWith("sgl_sess_")) {
    const u = parsed.user && typeof parsed.user === "object" ? parsed.user : null;
    if (!u || !u.username) return null;
    const role = RBAC_ROLES[u.role] ? u.role : "viewer";
    const normUser = {
      id: u.id || 0,
      username: String(u.username),
      full_name: String(u.full_name || u.username),
      role: role,
      extra_permissions: Array.isArray(u.extra_permissions) ? u.extra_permissions : [],
      revoked_permissions: Array.isArray(u.revoked_permissions) ? u.revoked_permissions : [],
      allowed_projects: Array.isArray(u.allowed_projects) ? u.allowed_projects : [],
      permissions: computeEffectivePermissions(role, u.extra_permissions, u.revoked_permissions)
    };
    return {
      mode: "supabase_rbac",
      user: normUser,
      username: normUser.username,
      token: parsed.token,
      expiresAt: parsed.expiresAt || (Date.now() + SEVEN_DAYS_MS)
    };
  }

  // Từ chối toàn bộ phiên legacy cũ để buộc đăng nhập lại qua Supabase RBAC
  return null;
}

function getStoredAuthSession() {
  try {
    const rawSession = sessionStorage.getItem(AUTH_STORAGE_KEY);
    if (rawSession) {
      const norm = validateAndNormalizeSessionObj(JSON.parse(rawSession));
      if (norm && norm.expiresAt > Date.now()) return norm;
      sessionStorage.removeItem(AUTH_STORAGE_KEY);
    }
    const rawLocal = localStorage.getItem(AUTH_STORAGE_KEY);
    if (rawLocal) {
      const parsed = JSON.parse(rawLocal);
      const norm = validateAndNormalizeSessionObj(parsed);
      if (norm && norm.expiresAt > Date.now()) {
        return norm;
      } else {
        localStorage.removeItem(AUTH_STORAGE_KEY);
      }
    }
  } catch (e) {
    // Ignore storage errors
  }
  return null;
}

function saveStoredAuthSession(tokenObj, remember) {
  try {
    sessionStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(tokenObj));
    if (remember) {
      localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(tokenObj));
    } else {
      localStorage.removeItem(AUTH_STORAGE_KEY);
    }
  } catch (e) {}
}

function isSessionAuthenticated() {
  return getStoredAuthSession() !== null;
}

async function syncCurrentUserSession() {
  const sess = getStoredAuthSession();
  if (!sess || sess.mode !== "supabase_rbac" || !isUsingSupabaseBackend()) return;
  try {
    const res = await apiSupabaseRpc({ action: "verify_auth", auth_token: sess.token });
    if (res && res.status === "ok" && res.user) {
      const role = RBAC_ROLES[res.user.role] ? res.user.role : "viewer";
      res.user.permissions = computeEffectivePermissions(role, res.user.extra_permissions, res.user.revoked_permissions);
      state.currentUser = res.user;
      if (res.kill_switch) {
        updateKillSwitchState(res.kill_switch);
      }
      if (hasPermission("devices.anydesk")) {
        if (res.default_ad_pass) {
          state.adPass = res.default_ad_pass;
          const adInput = document.getElementById("txtDefaultAdPass");
          if (adInput && hasPermission("settings.manage") && !adInput.value) {
            adInput.value = res.default_ad_pass;
          }
        }
      } else {
        state.adPass = "";
      }
      const updated = Object.assign({}, sess, { user: res.user });
      const hadLocal = !!localStorage.getItem(AUTH_STORAGE_KEY);
      saveStoredAuthSession(updated, hadLocal);
      applyRolePermissionsToUI();
      renderDeviceTable();
    }
  } catch (e) {}
}

function unlockApplication() {
  const sess = getStoredAuthSession();
  if (!sess) {
    handleLogout("🔒 Vui lòng đăng nhập để sử dụng hệ thống!");
    return;
  }

  state.currentUser = sess.user;
  if (!hasPermission("devices.anydesk")) {
    state.adPass = "";
  }

  const gate = document.getElementById("loginGate");
  const topbar = document.getElementById("appTopbar");
  const main = document.getElementById("appMain");
  if (gate) gate.style.display = "none";
  if (topbar) topbar.style.display = "flex";
  if (main) main.style.display = "block";

  if (document.getElementById("txtWebhookUrl")) document.getElementById("txtWebhookUrl").value = state.webhookUrl;
  if (document.getElementById("txtSheetUrl")) document.getElementById("txtSheetUrl").value = state.sheetUrl;
  if (document.getElementById("txtDefaultAdPass")) {
    document.getElementById("txtDefaultAdPass").value = hasPermission("settings.manage") ? state.adPass : "";
  }
  if (document.getElementById("txtPrintServerUrl")) {
    document.getElementById("txtPrintServerUrl").value = state.printServerUrl;
  }
  updateTopBackendButton();
  applyRolePermissionsToUI();

  // Đảm bảo tab đang kích hoạt phù hợp với quyền hiện tại
  const activeTabEl = document.querySelector(".tab-panel.active");
  const activeTabId = activeTabEl ? activeTabEl.id : "tab-dashboard";
  if (!canAccessTab(activeTabId)) {
    const firstAllowed = ["tab-dashboard", "tab-deploy", "tab-builder", "tab-settings", "tab-users"].find(canAccessTab);
    if (firstAllowed) switchTab(firstAllowed);
  }

  syncCurrentUserSession();
  refreshAllData();
  if (hasPermission("devices.print_host")) {
    autoSyncLocalTunnel();
    maybeAutoStartDesktopUsbCloudHost();
  }
  if (hasPermission("settings.manage")) {
    loadExternalSheetConfig();
    loadCmsIotConfigStatus();
  }
  if (syncIntervalId) clearInterval(syncIntervalId);
  // Tối ưu băng thông cho Supabase Free (5GB/tháng): đồng bộ đầy đủ 5 phút/lần + delta siêu nhẹ mỗi 10 giây
  const syncPeriodMs = isUsingSupabaseBackend() ? 300000 : 30000;
  syncIntervalId = setInterval(() => {
    if (typeof document !== "undefined" && document.hidden) return;
    refreshAllData();
  }, syncPeriodMs);

  if (deltaIntervalId) clearInterval(deltaIntervalId);
  deltaIntervalId = setInterval(() => {
    if (typeof document !== "undefined" && document.hidden) return;
    pollDeltaDeviceUpdates();
  }, 10000);

  if (!visibilityListenerBound && typeof document !== "undefined") {
    visibilityListenerBound = true;
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) {
        pollDeltaDeviceUpdates();
      }
    });
  }
}

async function handleLoginSubmit(event) {
  event.preventDefault();
  const errBox = document.getElementById("loginErrorBox");
  const card = document.getElementById("loginCard");
  const submitBtn = document.getElementById("btnLoginSubmit");

  if (Date.now() < loginLockUntil) {
    const remainSec = Math.ceil((loginLockUntil - Date.now()) / 1000);
    errBox.textContent = `⏳ Đăng nhập sai quá nhiều lần. Vui lòng thử lại sau ${remainSec} giây.`;
    errBox.style.display = "block";
    return;
  }

  const username = (document.getElementById("loginUsername").value || "").trim().toLowerCase();
  const password = (document.getElementById("loginPassword").value || "").trim();
  const remember = document.getElementById("loginRemember").checked;

  // Luôn xác thực qua Supabase RBAC (kể cả khi đang chuyển backend hiển thị sang GAS)
  const authRpcUrl = isUsingSupabaseBackend() ? state.webhookUrl : DEFAULT_SUPABASE_WEBHOOK;
  if (submitBtn) submitBtn.disabled = true;
  try {
    const res = await apiSupabaseRpc({
      action: "login",
      username,
      password,
      remember,
      user_agent: (typeof navigator !== "undefined" ? navigator.userAgent : "")
    }, { urlOverride: authRpcUrl });
    if (res && res.status === "ok" && res.session_token && res.user) {
      failedLoginAttempts = 0;
      errBox.style.display = "none";

      const u = res.user;
      const role = RBAC_ROLES[u.role] ? u.role : "viewer";
      u.permissions = computeEffectivePermissions(role, u.extra_permissions, u.revoked_permissions);

      const tokenObj = {
        mode: "supabase_rbac",
        user: u,
        username: u.username,
        token: res.session_token,
        expiresAt: res.expires_at ? new Date(res.expires_at).getTime() : (Date.now() + (remember ? SEVEN_DAYS_MS : 24 * 60 * 60 * 1000))
      };
      saveStoredAuthSession(tokenObj, remember);
      state.currentUser = u;
      if (res.kill_switch) {
        updateKillSwitchState(res.kill_switch);
      }

      if (u.permissions.includes("devices.anydesk")) {
        const serverAdPass = String(res.default_ad_pass || "").trim();
        if (serverAdPass) {
          state.adPass = serverAdPass;
        } else {
          state.adPass = (localStorage.getItem("sgl_ad_pass") || "").trim();
          if (state.adPass && u.permissions.includes("settings.manage")) {
            apiSupabaseRpc({
              action: "save_system_settings",
              auth_token: res.session_token,
              default_ad_pass: state.adPass
            }, { urlOverride: authRpcUrl }).catch(() => {});
          }
        }
      } else {
        state.adPass = "";
      }

      document.getElementById("loginPassword").value = "";
      const roleLabel = (RBAC_ROLES[u.role] && RBAC_ROLES[u.role].shortLabel) || u.role;
      showToast(`🔓 Xin chào ${u.full_name || u.username} (${roleLabel})!`);
      unlockApplication();
      return;
    }

    if (res && res.code === "ACCOUNT_DISABLED") {
      errBox.textContent = `🚫 ${res.message || "Tài khoản đã bị khóa."}`;
      errBox.style.display = "block";
      return;
    }

    if (res && res.code === "SYSTEM_DISABLED") {
      updateKillSwitchState(res.kill_switch || { enabled: true, message: res.message });
      errBox.textContent = `🔌 ${res.message || "Hệ thống đang tạm ngưng hoạt động. Chỉ super_admin mới có thể đăng nhập."}`;
      errBox.style.display = "block";
      return;
    }

    if (res && res.code === "RATE_LIMITED") {
      const retrySec = Math.max(1, parseInt(res.retry_after_seconds || "60", 10) || 60);
      loginLockUntil = Date.now() + retrySec * 1000;
      failedLoginAttempts = 0;
      errBox.textContent = `⏳ ${res.message || `Đăng nhập sai quá nhiều lần. Vui lòng thử lại sau ${retrySec} giây.`}`;
      errBox.style.display = "block";
      return;
    }

    failedLoginAttempts++;
    card.classList.remove("shake");
    void card.offsetWidth;
    card.classList.add("shake");
    if (failedLoginAttempts >= 5) {
      loginLockUntil = Date.now() + 30000;
      failedLoginAttempts = 0;
      errBox.textContent = "🚫 Nhập sai 5 lần liên tiếp! Tạm khóa đăng nhập trong 30 giây.";
    } else {
      errBox.textContent = `❌ ${(res && res.message) || "Sai tài khoản hoặc mật khẩu!"} (Còn ${5 - failedLoginAttempts} lần thử)`;
    }
    errBox.style.display = "block";
    return;
  } catch (err) {
    errBox.textContent = `⚠️ Không thể kết nối máy chủ xác thực: ${err.message}`;
    errBox.style.display = "block";
    return;
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}

function togglePasswordVisibility() {
  const input = document.getElementById("loginPassword");
  const btn = document.getElementById("btnTogglePass");
  const eyeOpenSvg = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="12" r="3" stroke="currentColor" stroke-width="1.8"/></svg>`;
  const eyeOffSvg = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><line x1="1" y1="1" x2="23" y2="23" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`;
  if (input.type === "password") {
    input.type = "text";
    btn.innerHTML = eyeOffSvg;
  } else {
    input.type = "password";
    btn.innerHTML = eyeOpenSvg;
  }
}

function handleLogout(customMsg) {
  if (state.browserPrintHost && state.browserPrintHost.active) {
    stopBrowserPrintHost(true);
  }
  if (typeof resetAiAssistantChat === "function") {
    resetAiAssistantChat(true);
  }
  if (typeof closeAiAssistantDrawer === "function") {
    closeAiAssistantDrawer();
  }
  const prevSess = getStoredAuthSession();
  if (prevSess && prevSess.mode === "supabase_rbac" && prevSess.token && isUsingSupabaseBackend()) {
    try {
      fetch(state.webhookUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "apikey": state.supabaseKey || DEFAULT_SUPABASE_PUBLISHABLE_KEY
        },
        body: JSON.stringify({ payload: { action: "logout", auth_token: prevSess.token } })
      }).catch(() => {});
    } catch (e) {}
  }

  sessionStorage.removeItem(AUTH_STORAGE_KEY);
  localStorage.removeItem(AUTH_STORAGE_KEY);
  localStorage.removeItem("sgl_ad_pass");
  state.currentUser = null;
  state.usersList = [];
  state.auditLogs = [];
  state.apiTokens = [];
  state.securityStatus = null;
  closeRevealedApiToken();
  state.adPass = "";
  state.devices = [];
  state.filteredDevices = [];
  if (state.selectedMacs && typeof state.selectedMacs.clear === "function") {
    state.selectedMacs.clear();
  }
  state.iotStatusMap = {};
  state.lastDeltaSyncTs = "";
  state.lastDeltaSyncMac = "";
  state.localTokenSynced = false;
  state.dashboardTableDirty = false;
  lastProjectOptionsSig = "";
  lastRenderedTableState = null;
  lastPrintHostIdleSig = "";
  qaLogsVisibleLimit = QA_LOGS_PAGE_SIZE;
  lastQaLogsMonthKey = "";
  state.qaLogs = [];
  state.qaLogsLoaded = false;
  if (state.qaLogsLoadedMonths && typeof state.qaLogsLoadedMonths.clear === "function") {
    state.qaLogsLoadedMonths.clear();
  }
  if (state.qaLogsLoadingMonths && typeof state.qaLogsLoadingMonths.clear === "function") {
    state.qaLogsLoadingMonths.clear();
  }
  state.qaLogsAllLoaded = false;
  if (state.browserPrintHost) {
    state.browserPrintHost.onlineHosts = [];
    state.browserPrintHost.recentJobs = [];
    state.browserPrintHost.printedCount = 0;
    state.browserPrintHost.localUsbRunning = false;
  }
  for (const tbId of ["deviceTableBody", "tasksTableBody", "usersTableBody", "auditLogsTableBody"]) {
    const tbEl = document.getElementById(tbId);
    if (tbEl) tbEl.innerHTML = "";
  }
  if (syncIntervalId) {
    clearInterval(syncIntervalId);
    syncIntervalId = null;
  }
  if (deltaIntervalId) {
    clearInterval(deltaIntervalId);
    deltaIntervalId = null;
  }
  const adPassInput = document.getElementById("txtDefaultAdPass");
  if (adPassInput) adPassInput.value = "";
  if (document.getElementById("appTopbar")) document.getElementById("appTopbar").style.display = "none";
  if (document.getElementById("appMain")) document.getElementById("appMain").style.display = "none";
  if (document.getElementById("loginGate")) document.getElementById("loginGate").style.display = "flex";
  if (document.getElementById("loginPassword")) document.getElementById("loginPassword").value = "";
  showToast(typeof customMsg === "string" && customMsg ? customMsg : "🔒 Đã đăng xuất khỏi hệ thống an toàn.");
}

// ============================================================================
// INITIALIZATION
// ============================================================================
// ============================================================================
// SIDEBAR COLLAPSE / EXPAND (PERSISTED IN LOCALSTORAGE — v2.1)
// ============================================================================
const SIDEBAR_COLLAPSED_KEY = "sgl_sidebar_collapsed";

function applySidebarCollapsedState(collapsed) {
  if (typeof document === "undefined" || !document.body) return;
  document.body.classList.toggle("sidebar-collapsed", !!collapsed);
  const btn = document.getElementById("btnToggleSidebar");
  if (btn) {
    btn.setAttribute("aria-expanded", collapsed ? "false" : "true");
    btn.title = collapsed ? "Mở rộng thanh điều hướng" : "Thu gọn thanh điều hướng";
  }
}

function toggleSidebar() {
  const isNowCollapsed = !(typeof document !== "undefined" && document.body && document.body.classList.contains("sidebar-collapsed"));
  applySidebarCollapsedState(isNowCollapsed);
  try {
    localStorage.setItem(SIDEBAR_COLLAPSED_KEY, isNowCollapsed ? "1" : "0");
  } catch (e) {}
}

let _delegatedHandlersBound = false;
function initDelegatedHandlers() {
  if (_delegatedHandlersBound) return;
  _delegatedHandlersBound = true;

  document.addEventListener("click", (evt) => {
    const target = evt && evt.target && typeof evt.target.closest === "function"
      ? evt.target.closest("[data-action]")
      : null;
    if (!target) return;
    const action = target.getAttribute("data-action");
    if (!action) return;

    switch (action) {
      case "select-project":
        selectProjectFromCombo(target.getAttribute("data-project") || "ALL");
        break;
      case "connect-anydesk":
        connectAnyDesk(target.getAttribute("data-ad") || "");
        break;
      case "quick-assign":
        quickAssignSingle(target.getAttribute("data-mac") || "");
        break;
      case "print-label":
        printDeviceLabel(target.getAttribute("data-ad") || "", target.getAttribute("data-iot") || "");
        break;
      case "copy-text":
        copyText(target.getAttribute("data-copy") || "", target.getAttribute("data-copy-msg") || "");
        break;
      case "check-iot":
        checkSingleIotStatus(target.getAttribute("data-iot") || "");
        break;
      case "edit-iot":
        openEditIotModal(
          target.getAttribute("data-mac") || "",
          target.getAttribute("data-ad") || "",
          target.getAttribute("data-iot") || ""
        );
        break;
      case "clear-search":
        clearSearchInput();
        break;
      case "load-template":
        loadTemplateIntoBuilder(target.getAttribute("data-template") || "");
        break;
      case "filter-qa-project":
        filterTableFromQaStats(target.getAttribute("data-project") || "");
        break;
      case "delete-qa-log":
        deleteQaLogEntry(target.getAttribute("data-log-id") || "", target);
        break;
      case "qa-logs-more":
        qaLogsVisibleLimit += QA_LOGS_PAGE_SIZE;
        renderQaStatsModal();
        break;
      case "backfill-qa-project":
        backfillProjectQaDate(target.getAttribute("data-project") || "", target);
        break;
      case "edit-user":
        openUserFormModal(Number(target.getAttribute("data-user-id")));
        break;
      case "reset-user-pw":
        openResetPasswordModal(Number(target.getAttribute("data-user-id")), target.getAttribute("data-username") || "");
        break;
      case "revoke-user-sessions":
        revokeUserSessions(Number(target.getAttribute("data-user-id")), target.getAttribute("data-username") || "");
        break;
      case "toggle-user-active":
        toggleUserActive(
          Number(target.getAttribute("data-user-id")),
          target.getAttribute("data-next-active") === "true",
          target.getAttribute("data-username") || ""
        );
        break;
      case "delete-user":
        deleteUserAccount(Number(target.getAttribute("data-user-id")), target.getAttribute("data-username") || "");
        break;
      case "revoke-api-token":
        revokeApiToken(Number(target.getAttribute("data-token-id")), target.getAttribute("data-token-name") || "");
        break;
      case "stage1-pick-folder":
        document.getElementById("inpStage1ConfigFolder")?.click();
        break;
      case "stage1-pick-files":
        document.getElementById("inpStage1ConfigFiles")?.click();
        break;
      case "stage1-clear-config":
        clearStage1AnydeskConfigFiles();
        break;
      case "stage1-generate-json":
        applyStage1AnydeskWizard();
        break;
      default:
        break;
    }
  });

  document.addEventListener("change", (evt) => {
    const target = evt && evt.target;
    if (!target || typeof target.getAttribute !== "function") return;
    const action = target.getAttribute("data-action");
    if (action === "toggle-select") {
      toggleSelectDevice(target.getAttribute("data-mac") || "", !!target.checked, target);
    } else if (action === "stage1-config-folder-change" || action === "stage1-config-files-change") {
      handleStage1AnydeskFilesSelected(target.files);
    }
  });

  document.addEventListener("input", (evt) => {
    const target = evt && evt.target;
    if (!target || typeof target.getAttribute !== "function") return;
    if (target.getAttribute("data-clear-invalid") === "true" && target.hasAttribute("aria-invalid")) {
      target.removeAttribute("aria-invalid");
    }
  });
}

window.addEventListener("DOMContentLoaded", () => {
  initDelegatedHandlers();
  updateThemeButtons(getCurrentTheme());
  try {
    const savedCollapsed = localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "1";
    applySidebarCollapsedState(savedCollapsed);
  } catch (e) {}
  initIotTooltipSystem();
  syncPrintLabelTemplateSelect();
  fetchPublicSystemStatus();
  if (isSessionAuthenticated()) {
    unlockApplication();
  } else {
    const userInp = document.getElementById("loginUsername");
    if (userInp) userInp.focus();
  }
});

// ============================================================================
// MASTER KILL SWITCH ("PHÍCH CẮM HỆ THỐNG") — SUPER_ADMIN ONLY
// ============================================================================
const DEFAULT_KILL_SWITCH_MSG = "Hệ thống đang tạm ngưng hoạt động theo lệnh Quản trị viên.";

function isSuperAdminUser() {
  return !!(state.currentUser && state.currentUser.role === "super_admin");
}

function updateKillSwitchState(ksObj) {
  if (!ksObj || typeof ksObj !== "object") return;
  const enabled = !!ksObj.enabled;
  const msg = String(ksObj.message || "").trim() || DEFAULT_KILL_SWITCH_MSG;
  state.killSwitch = {
    enabled,
    message: msg,
    updated_by: String(ksObj.updated_by || "").trim(),
    updated_at: String(ksObj.updated_at || "").trim(),
    loaded: true
  };
  renderKillSwitchUI();
}

function formatKillSwitchMeta(ks) {
  if (!ks || !ks.updated_at) return "";
  try {
    const dt = new Date(ks.updated_at);
    const timeStr = isNaN(dt.getTime()) ? ks.updated_at : dt.toLocaleString("vi-VN");
    return ks.updated_by ? `Cập nhật bởi ${ks.updated_by} lúc ${timeStr}` : `Cập nhật lúc ${timeStr}`;
  } catch (e) {
    return ks.updated_by ? `Cập nhật bởi ${ks.updated_by}` : "";
  }
}

function renderKillSwitchUI() {
  if (typeof document === "undefined") return;
  const ks = state.killSwitch || { enabled: false, message: DEFAULT_KILL_SWITCH_MSG, updated_by: "", updated_at: "" };
  const isKilled = !!ks.enabled;
  const isSuper = isSuperAdminUser();
  const metaText = formatKillSwitchMeta(ks);

  // 1. Login Gate banner + status pill
  const loginBanner = document.getElementById("loginSystemDisabledBanner");
  const loginMsg = document.getElementById("lblLoginKillSwitchMsg");
  const loginMeta = document.getElementById("lblLoginKillSwitchMeta");
  const loginPill = document.getElementById("loginLivePill");
  const loginPillText = document.getElementById("loginLiveText");
  if (loginBanner) loginBanner.hidden = !isKilled;
  if (loginMsg) loginMsg.textContent = ks.message || DEFAULT_KILL_SWITCH_MSG;
  if (loginMeta) {
    loginMeta.textContent = metaText
      ? `${metaText} • Chỉ Quản trị tối cao (super_admin) mới đăng nhập bật lại được.`
      : "Chỉ Quản trị tối cao (super_admin) mới có thể đăng nhập để bật lại hệ thống.";
  }
  if (loginPill) loginPill.classList.toggle("is-killed", isKilled);
  if (loginPillText) {
    loginPillText.textContent = isKilled
      ? "HỆ THỐNG ĐANG TẠM NGƯNG (KILL SWITCH BẬT)"
      : "Supabase PostgreSQL Cloud • Hoạt động 24/7";
  }

  // 2. Workspace Header 1-click button (ONLY super_admin)
  const btnHeader = document.getElementById("btnSystemKillSwitch");
  const lblHeader = document.getElementById("lblBtnSystemKillSwitch");
  if (btnHeader) {
    btnHeader.hidden = !isSuper;
    btnHeader.style.display = isSuper ? "" : "none";
    btnHeader.classList.toggle("is-system-off", isKilled);
    btnHeader.title = isKilled
      ? "Hệ thống đang TẮT — bấm để BẬT LẠI toàn bộ hệ thống"
      : "Phích cắm hệ thống — bấm để NGẮT hoạt động toàn bộ Web, API, App PC và Android Box";
  }
  if (lblHeader) {
    lblHeader.textContent = isKilled ? "Đang TẮT · Bật lại" : "Ngắt hệ thống";
  }

  // 3. Emergency Workspace Banner (ONLY super_admin when system is killed)
  const wsBanner = document.getElementById("systemKilledBanner");
  const wsMsg = document.getElementById("lblWorkspaceKillSwitchMsg");
  if (wsBanner) wsBanner.hidden = !(isSuper && isKilled);
  if (wsMsg) {
    wsMsg.textContent = `${ks.message || DEFAULT_KILL_SWITCH_MSG}${metaText ? ` (${metaText})` : ""}`;
  }

  // 4. Security & Tokens tab card (ONLY super_admin)
  const card = document.getElementById("cardSystemKillSwitch");
  const badge = document.getElementById("lblKillSwitchCardBadge");
  const cardMsg = document.getElementById("lblKillSwitchCardMsg");
  const cardMeta = document.getElementById("lblKillSwitchCardMeta");
  const cardBtn = document.getElementById("btnCardKillSwitchToggle");
  if (card) {
    card.hidden = !isSuper;
    card.classList.toggle("is-killed", isKilled);
  }
  if (badge) {
    badge.className = isKilled ? "badge badge-offline" : "badge badge-online";
    badge.textContent = isKilled ? "ĐÃ NGẮT PHÍCH CẮM" : "ĐANG HOẠT ĐỘNG";
  }
  if (cardMsg) {
    cardMsg.textContent = isKilled
      ? `Hệ thống đang TẮT — Thông báo hiển thị: "${ks.message || DEFAULT_KILL_SWITCH_MSG}"`
      : "Toàn bộ Web, API, App PC kho và Android Box đang hoạt động bình thường.";
  }
  if (cardMeta) {
    cardMeta.textContent = metaText || "Chưa có thao tác ngắt hệ thống nào.";
  }
  if (cardBtn) {
    cardBtn.classList.toggle("is-system-off", isKilled);
    cardBtn.textContent = isKilled ? "⚡ Bật lại toàn bộ hệ thống" : "🔌 Ngắt toàn bộ hệ thống";
  }
}

async function fetchPublicSystemStatus() {
  try {
    const res = await apiSupabaseRpc(
      { action: "get_system_status" },
      { urlOverride: DEFAULT_SUPABASE_WEBHOOK, timeoutMs: 12000, skipAuthHandlers: true }
    );
    if (res && res.status === "ok" && res.kill_switch) {
      updateKillSwitchState(res.kill_switch);
    }
  } catch (e) {}
}

function handleSystemDisabledResponse(data) {
  const ksPayload = (data && data.kill_switch) || {
    enabled: true,
    message: (data && data.message) || DEFAULT_KILL_SWITCH_MSG
  };
  updateKillSwitchState(ksPayload);
  if (!isSuperAdminUser() && getStoredAuthSession()) {
    handleLogout(`🔌 ${ksPayload.message || DEFAULT_KILL_SWITCH_MSG}`);
    renderKillSwitchUI();
  }
}

function openKillSwitchDialog(forceTargetEnabled) {
  if (!isSuperAdminUser()) {
    showToast("⛔ Chỉ Quản trị tối cao (super_admin) mới được phép dùng Phích cắm hệ thống.", true);
    return;
  }
  const dialog = document.getElementById("dialogKillSwitch");
  if (!dialog) return;

  const currentlyKilled = !!(state.killSwitch && state.killSwitch.enabled);
  const targetEnabled = typeof forceTargetEnabled === "boolean" ? forceTargetEnabled : !currentlyKilled;

  const hidTarget = document.getElementById("hidKillSwitchTarget");
  const titleEl = document.getElementById("dialogKillSwitchTitle");
  const iconEl = document.getElementById("iconDialogKillSwitch");
  const impactBox = document.getElementById("boxKillSwitchImpact");
  const introEl = document.getElementById("lblKillSwitchImpactIntro");
  const listEl = document.getElementById("listKillSwitchImpact");
  const rowMsg = document.getElementById("rowKillSwitchMessage");
  const txtMsg = document.getElementById("txtKillSwitchMessage");
  const btnConfirm = document.getElementById("btnConfirmKillSwitch");
  const btnCancel = document.getElementById("btnCancelKillSwitch");
  const feedbackEl = document.getElementById("killSwitchFeedback");

  if (hidTarget) hidTarget.value = targetEnabled ? "true" : "false";
  if (feedbackEl) {
    feedbackEl.hidden = true;
    feedbackEl.textContent = "";
  }
  if (txtMsg) {
    txtMsg.value = (state.killSwitch && state.killSwitch.message) || DEFAULT_KILL_SWITCH_MSG;
  }

  if (targetEnabled) {
    if (titleEl) titleEl.textContent = "Ngắt Phích Cắm Toàn Bộ Hệ Thống";
    if (iconEl) iconEl.className = "modal-icon is-red";
    if (impactBox) impactBox.className = "ks-impact-box is-danger";
    if (introEl) introEl.textContent = "Khi bấm xác nhận, toàn bộ hệ thống sẽ ngừng hoạt động ngay lập tức:";
    if (listEl) {
      listEl.innerHTML = [
        "<li>Đá văng toàn bộ phiên đang đăng nhập khác trên Web &amp; chặn nhân viên đăng nhập mới.</li>",
        "<li>Chặn toàn bộ API trên Supabase &amp; cầu nối Google Apps Script (trả mã <code>SYSTEM_DISABLED</code>).</li>",
        "<li>Khóa toàn bộ App PC tại kho (LAN Installer, Manager, Local Print Server).</li>",
        "<li>Android Box Agent tự chuyển sang chế độ tạm ngưng (tự chạy lại ngay khi bạn bật hệ thống).</li>"
      ].join("");
    }
    if (rowMsg) rowMsg.hidden = false;
    if (btnConfirm) {
      btnConfirm.className = "btn btn-danger";
      btnConfirm.textContent = "🔌 Xác Nhận Ngắt Hệ Thống";
      btnConfirm.disabled = false;
    }
  } else {
    if (titleEl) titleEl.textContent = "Bật Lại Toàn Bộ Hệ Thống";
    if (iconEl) iconEl.className = "modal-icon is-emerald";
    if (impactBox) impactBox.className = "ks-impact-box is-success";
    if (introEl) introEl.textContent = "Khi bấm xác nhận, toàn bộ hệ thống sẽ hoạt động trở lại bình thường:";
    if (listEl) {
      listEl.innerHTML = [
        "<li>Mở lại cổng đăng nhập Web cho toàn bộ nhân viên và Service Token.</li>",
        "<li>Mở lại API Supabase, Google Apps Script và các job đồng bộ Cron.</li>",
        "<li>App PC tại kho tự mở khóa trong vài giây và cho phép cài LAN / in tem trở lại.</li>",
        "<li>Android Box ngoài thực địa tự kết nối lại và tiếp tục đồng bộ / nhận OTA.</li>"
      ].join("");
    }
    if (rowMsg) rowMsg.hidden = true;
    if (btnConfirm) {
      btnConfirm.className = "btn btn-success";
      btnConfirm.textContent = "⚡ Xác Nhận Bật Lại Hệ Thống";
      btnConfirm.disabled = false;
    }
  }

  if (typeof dialog.showModal === "function") {
    if (!dialog.open) dialog.showModal();
  } else {
    dialog.setAttribute("open", "open");
  }
  if (targetEnabled && btnCancel) {
    btnCancel.focus();
  }
}

function closeKillSwitchDialog() {
  const dialog = document.getElementById("dialogKillSwitch");
  if (!dialog) return;
  if (typeof dialog.close === "function" && dialog.open) {
    dialog.close();
  } else {
    dialog.removeAttribute("open");
  }
}

async function submitKillSwitchToggle(event) {
  event.preventDefault();
  if (!isSuperAdminUser()) {
    showToast("⛔ Bạn không có quyền thực hiện thao tác này.", true);
    return;
  }
  const sess = getStoredAuthSession();
  if (!sess || !sess.token) {
    handleLogout("🔒 Phiên đăng nhập đã hết hạn.");
    return;
  }

  const targetEnabled = document.getElementById("hidKillSwitchTarget")?.value === "true";
  const customMsg = (document.getElementById("txtKillSwitchMessage")?.value || "").trim() || DEFAULT_KILL_SWITCH_MSG;
  const btnConfirm = document.getElementById("btnConfirmKillSwitch");
  const feedbackEl = document.getElementById("killSwitchFeedback");

  if (btnConfirm) btnConfirm.disabled = true;
  if (feedbackEl) {
    feedbackEl.hidden = true;
    feedbackEl.textContent = "";
  }

  try {
    const res = await apiSupabaseRpc(
      {
        action: "set_system_kill_switch",
        auth_token: sess.token,
        enabled: targetEnabled,
        message: customMsg
      },
      { urlOverride: DEFAULT_SUPABASE_WEBHOOK, timeoutMs: 20000 }
    );
    if (!res || res.status !== "ok") {
      const errText = (res && res.message) || "Không thể cập nhật trạng thái phích cắm hệ thống.";
      if (feedbackEl) {
        feedbackEl.textContent = `❌ ${errText}`;
        feedbackEl.className = "modal-feedback is-error";
        feedbackEl.hidden = false;
      }
      return;
    }

    if (res.kill_switch) {
      updateKillSwitchState(res.kill_switch);
    } else {
      updateKillSwitchState({ enabled: targetEnabled, message: customMsg });
    }

    // Đồng bộ xóa cache cầu nối Google Apps Script ngay lập tức (không chặn UI nếu GAS chậm)
    apiGasPost(
      {
        action: "set_system_kill_switch",
        enabled: targetEnabled,
        message: customMsg
      },
      { timeoutMs: 12000 }
    ).catch(() => {});

    closeKillSwitchDialog();
    showToast(res.message || (targetEnabled ? "🔌 Đã ngắt toàn bộ hệ thống!" : "⚡ Đã bật lại toàn bộ hệ thống!"), targetEnabled);
  } catch (err) {
    if (feedbackEl) {
      feedbackEl.textContent = `⚠️ Lỗi kết nối máy chủ: ${err.message}`;
      feedbackEl.className = "modal-feedback is-error";
      feedbackEl.hidden = false;
    }
  } finally {
    if (btnConfirm) btnConfirm.disabled = false;
  }
}

// ============================================================================
// API CLIENT (CORS-SAFE FOR GOOGLE APPS SCRIPT + AUTO ADMIN TOKEN + TIMEOUT/RETRY)
// ============================================================================
function parseApiJsonResponse(rawText, statusCode) {
  let data = null;
  try {
    data = rawText ? JSON.parse(rawText) : null;
  } catch (parseErr) {
    const snippet = String(rawText || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
    const err = new Error(
      statusCode && statusCode >= 400
        ? `Google Apps Script trả về lỗi HTTP ${statusCode} (máy chủ đang bận hoặc quá tải).`
        : `Google Apps Script trả về phản hồi không hợp lệ${snippet ? `: ${snippet}` : "."}`
    );
    err.retryable = true;
    err.httpStatus = statusCode || 0;
    throw err;
  }
  if (!data || typeof data !== "object") {
    const err = new Error("Phản hồi từ Google Sheet trống hoặc không hợp lệ.");
    err.retryable = true;
    throw err;
  }
  return data;
}

function classifyFetchError(err) {
  if (err && err.name === "AbortError") {
    const e = new Error("Hết thời gian chờ phản hồi từ Google Sheet (quá 35 giây).");
    e.retryable = true;
    e.code = "TIMEOUT";
    return e;
  }
  const msg = String((err && err.message) || err || "");
  if (/failed to fetch|networkerror|load failed|fetch/i.test(msg)) {
    const e = new Error("Không thể kết nối tới Google Apps Script (mạng chập chờn hoặc Server đang quá tải).");
    e.retryable = true;
    e.code = "NETWORK_ERROR";
    return e;
  }
  return err instanceof Error ? err : new Error(msg);
}

function isRetryableApiResult(res) {
  if (!res || res.status === "ok") return false;
  if (res.retryable === true || res.code === "LOCK_BUSY") return true;
  const msg = String(res.message || "").toLowerCase();
  return msg.includes("đang bận") || msg.includes("thử lại sau") || msg.includes("service invoked too many times") || msg.includes("lock");
}

async function apiGasGet(params, options = {}) {
  const sess = getStoredAuthSession();
  const url = new URL(DEFAULT_GAS_WEBHOOK_URL);
  Object.keys(params).forEach(k => url.searchParams.set(k, params[k]));
  if (sess && sess.token) {
    url.searchParams.set("auth_token", sess.token);
  }
  const timeoutMs = options.timeoutMs || 25000;
  const ctrl = new AbortController();
  const timerId = setTimeout(() => ctrl.abort(), timeoutMs);
  let resp;
  try {
    resp = await fetch(url.toString(), {
      method: "GET",
      redirect: "follow",
      signal: ctrl.signal
    });
  } catch (err) {
    throw classifyFetchError(err);
  } finally {
    clearTimeout(timerId);
  }
  const rawText = await resp.text();
  const data = parseApiJsonResponse(rawText, resp.status);
  if (data && data.code === "SYSTEM_DISABLED") {
    handleSystemDisabledResponse(data);
    throw new Error(data.message || "SYSTEM_DISABLED");
  }
  if (data && data.code === "UNAUTHORIZED") {
    handleLogout("🔒 Phiên đăng nhập hết hạn. Vui lòng đăng nhập lại!");
    throw new Error(data.message || "UNAUTHORIZED");
  }
  if (data && data.code === "FORBIDDEN") {
    showToast(`⛔ ${data.message || "Bạn không có quyền thực hiện thao tác này."}`, true);
  }
  return data;
}

async function apiGasPost(payload, options = {}) {
  const sess = getStoredAuthSession();
  const bodyObj = Object.assign({}, payload);
  if (sess && !bodyObj.auth_token && sess.token) {
    bodyObj.auth_token = sess.token;
  }
  const timeoutMs = options.timeoutMs || 35000;
  const ctrl = new AbortController();
  const timerId = setTimeout(() => ctrl.abort(), timeoutMs);
  let resp;
  try {
    resp = await fetch(DEFAULT_GAS_WEBHOOK_URL, {
      method: "POST",
      redirect: "follow",
      headers: {
        "Content-Type": "text/plain;charset=utf-8"
      },
      body: JSON.stringify(bodyObj),
      signal: ctrl.signal
    });
  } catch (err) {
    throw classifyFetchError(err);
  } finally {
    clearTimeout(timerId);
  }
  const rawText = await resp.text();
  const data = parseApiJsonResponse(rawText, resp.status);
  if (data && data.code === "SYSTEM_DISABLED") {
    handleSystemDisabledResponse(data);
    throw new Error(data.message || "SYSTEM_DISABLED");
  }
  if (data && data.code === "UNAUTHORIZED") {
    handleLogout("🔒 Phiên đăng nhập hết hạn. Vui lòng đăng nhập lại!");
    throw new Error(data.message || "UNAUTHORIZED");
  }
  if (data && data.code === "FORBIDDEN") {
    showToast(`⛔ ${data.message || "Bạn không có quyền thực hiện thao tác này."}`, true);
  }
  return data;
}

async function apiSupabaseRpc(bodyObj, options = {}) {
  const timeoutMs = options.timeoutMs || 25000;
  const targetUrl = options.urlOverride || state.webhookUrl;
  const ctrl = new AbortController();
  const timerId = setTimeout(() => ctrl.abort(), timeoutMs);
  let resp;
  try {
    resp = await fetch(targetUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "apikey": state.supabaseKey || DEFAULT_SUPABASE_PUBLISHABLE_KEY
      },
      body: JSON.stringify({ payload: bodyObj }),
      signal: ctrl.signal
    });
  } catch (err) {
    throw classifyFetchError(err);
  } finally {
    clearTimeout(timerId);
  }
  const rawText = await resp.text();
  const data = parseApiJsonResponse(rawText, resp.status);
  if (data && data.code === "SYSTEM_DISABLED" && !options.skipAuthHandlers && bodyObj.action !== "login") {
    handleSystemDisabledResponse(data);
    throw new Error(data.message || "SYSTEM_DISABLED");
  }
  if (data && data.code === "UNAUTHORIZED" && !options.skipAuthHandlers && bodyObj.action !== "login") {
    handleLogout("🔒 Phiên đăng nhập không hợp lệ hoặc đã hết hạn. Vui lòng đăng nhập lại!");
    throw new Error(data.message || "UNAUTHORIZED");
  }
  if (data && data.code === "FORBIDDEN") {
    showToast(`⛔ ${data.message || "Bạn không có quyền thực hiện chức năng này."}`, true);
  }
  return data;
}

async function apiGet(params, options = {}) {
  const sess = getStoredAuthSession();
  if (isUsingSupabaseBackend()) {
    const bodyObj = Object.assign({}, params);
    if (sess && sess.token) {
      bodyObj.auth_token = sess.token;
    }
    return apiSupabaseRpc(bodyObj, options);
  }

  const url = new URL(state.webhookUrl);
  Object.keys(params).forEach(k => url.searchParams.set(k, params[k]));
  if (sess && sess.token) {
    url.searchParams.set("auth_token", sess.token);
  }
  const timeoutMs = options.timeoutMs || 25000;
  const ctrl = new AbortController();
  const timerId = setTimeout(() => ctrl.abort(), timeoutMs);
  let resp;
  try {
    resp = await fetch(url.toString(), {
      method: "GET",
      redirect: "follow",
      signal: ctrl.signal
    });
  } catch (err) {
    throw classifyFetchError(err);
  } finally {
    clearTimeout(timerId);
  }
  const rawText = await resp.text();
  const data = parseApiJsonResponse(rawText, resp.status);
  if (data && data.code === "SYSTEM_DISABLED") {
    handleSystemDisabledResponse(data);
    throw new Error(data.message || "SYSTEM_DISABLED");
  }
  if (data && data.code === "UNAUTHORIZED") {
    handleLogout("🔒 Phiên đăng nhập không hợp lệ hoặc đã hết hạn. Vui lòng đăng nhập lại!");
    throw new Error(data.message || "UNAUTHORIZED");
  }
  if (data && data.code === "FORBIDDEN") {
    showToast(`⛔ ${data.message || "Bạn không có quyền thực hiện chức năng này."}`, true);
  }
  return data;
}

async function apiPost(payload, options = {}) {
  const sess = getStoredAuthSession();
  const bodyObj = Object.assign({}, payload);
  if (sess && !bodyObj.auth_token && sess.token) {
    bodyObj.auth_token = sess.token;
  }
  if (isUsingSupabaseBackend()) {
    return apiSupabaseRpc(bodyObj, options);
  }

  const timeoutMs = options.timeoutMs || 35000;
  const ctrl = new AbortController();
  const timerId = setTimeout(() => ctrl.abort(), timeoutMs);
  let resp;
  try {
    // Dùng Content-Type text/plain để tránh lỗi CORS OPTIONS preflight trên Google Apps Script
    resp = await fetch(state.webhookUrl, {
      method: "POST",
      redirect: "follow",
      headers: {
        "Content-Type": "text/plain;charset=utf-8"
      },
      body: JSON.stringify(bodyObj),
      signal: ctrl.signal
    });
  } catch (err) {
    throw classifyFetchError(err);
  } finally {
    clearTimeout(timerId);
  }
  const rawText = await resp.text();
  const data = parseApiJsonResponse(rawText, resp.status);
  if (data && data.code === "SYSTEM_DISABLED" && !options.skipAuthHandlers && bodyObj.action !== "login") {
    handleSystemDisabledResponse(data);
    throw new Error(data.message || "SYSTEM_DISABLED");
  }
  if (data && data.code === "UNAUTHORIZED" && !options.skipAuthHandlers && bodyObj.action !== "login") {
    handleLogout("🔒 Phiên đăng nhập không hợp lệ hoặc đã hết hạn. Vui lòng đăng nhập lại!");
    throw new Error(data.message || "UNAUTHORIZED");
  }
  if (data && data.code === "FORBIDDEN") {
    showToast(`⛔ ${data.message || "Bạn không có quyền thực hiện chức năng này."}`, true);
  }
  return data;
}

async function apiPostWithRetry(payload, options = {}) {
  const maxAttempts = options.maxAttempts || 3;
  const baseDelayMs = options.baseDelayMs || 1500;
  const onRetry = typeof options.onRetry === "function" ? options.onRetry : null;
  let lastError = null;
  let lastRes = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await apiPost(payload, options);
      lastRes = res;
      if (res && res.status === "ok") {
        return res;
      }
      if (!isRetryableApiResult(res) || attempt === maxAttempts) {
        return res;
      }
      const waitMs = baseDelayMs * attempt;
      if (onRetry) {
        onRetry(attempt + 1, maxAttempts, (res && res.message) || "Google Sheet đang bận");
      }
      await new Promise(r => setTimeout(r, waitMs));
    } catch (err) {
      lastError = err;
      if (!err || !err.retryable || attempt === maxAttempts) {
        throw err;
      }
      const waitMs = baseDelayMs * attempt;
      if (onRetry) {
        onRetry(attempt + 1, maxAttempts, err.message || "Lỗi kết nối tạm thời");
      }
      await new Promise(r => setTimeout(r, waitMs));
    }
  }
  if (lastRes) return lastRes;
  throw lastError || new Error("Không nhận được phản hồi từ máy chủ.");
}

function syncToastPopoverState(container) {
  if (!container) return;
  const hasPopover = typeof HTMLElement !== "undefined" && Object.hasOwn(HTMLElement.prototype, "popover");
  if (!hasPopover) return;
  try {
    if (container.children.length > 0) {
      if (!container.matches(":popover-open")) {
        container.showPopover();
      }
    } else if (container.matches(":popover-open")) {
      container.hidePopover();
    }
  } catch (e) {}
}

function announceToastMessage(msg) {
  if (typeof document.ariaNotify === "function") {
    try {
      document.ariaNotify(String(msg || ""));
      return;
    } catch (e) {}
  }
  const liveEl = document.getElementById("toastLiveRegion");
  if (liveEl) {
    liveEl.textContent = "";
    setTimeout(() => {
      liveEl.textContent = String(msg || "");
    }, 30);
  }
}

function showToast(msg, isError = false, options = {}) {
  const container = document.getElementById("toastContainer");
  if (!container) return null;

  const el = document.createElement("div");
  el.className = isError ? "toast toast-error" : "toast";
  el.setAttribute("role", isError ? "alert" : "status");

  const body = document.createElement("div");
  body.className = "toast-body";
  body.textContent = msg;

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "toast-close";
  closeBtn.setAttribute("aria-label", "Đóng thông báo");
  closeBtn.textContent = "×";

  let dismissTimer = null;
  const removeToast = (fromKeyboardOrClick = false) => {
    if (dismissTimer) {
      clearTimeout(dismissTimer);
      dismissTimer = null;
    }
    const wasFocused = el.contains(document.activeElement);
    const nextToast = el.nextElementSibling || el.previousElementSibling;
    el.remove();
    syncToastPopoverState(container);
    if (fromKeyboardOrClick && wasFocused && nextToast) {
      const nextClose = nextToast.querySelector(".toast-close");
      if (nextClose) nextClose.focus();
    }
  };

  closeBtn.addEventListener("click", () => removeToast(true));

  el.appendChild(body);
  el.appendChild(closeBtn);
  container.appendChild(el);
  syncToastPopoverState(container);
  announceToastMessage(msg);

  // Thông báo LỖI giữ hiển thị cho đến khi người dùng bấm đóng (tránh mất lỗi sau 4 giây không kịp đọc)
  const persistent = options.persistent !== undefined ? options.persistent : isError;
  const durationMs = options.durationMs || 5000;

  if (!persistent) {
    const startTimer = () => {
      if (dismissTimer) clearTimeout(dismissTimer);
      dismissTimer = setTimeout(() => {
        if (el.contains(document.activeElement)) return;
        removeToast(false);
      }, durationMs);
    };
    const pauseTimer = () => {
      if (dismissTimer) {
        clearTimeout(dismissTimer);
        dismissTimer = null;
      }
    };
    el.addEventListener("mouseenter", pauseTimer);
    el.addEventListener("mouseleave", startTimer);
    el.addEventListener("focusin", pauseTimer);
    el.addEventListener("focusout", startTimer);
    startTimer();
  }

  return el;
}

function showAddResultBanner(type, htmlContent) {
  const banner = document.getElementById("lastAddResultBanner");
  if (!banner) return;
  banner.className = "inline-status-banner" + (type === "error" ? " is-error" : type === "warning" ? " is-warning" : "");
  banner.setAttribute("role", type === "error" ? "alert" : "status");
  banner.innerHTML = `
    <div style="flex:1; min-width:0;">${htmlContent}</div>
    <button type="button" class="banner-close-btn" aria-label="Đóng thông báo" onclick="hideAddResultBanner()">×</button>
  `;
  banner.hidden = false;
}

function hideAddResultBanner() {
  const banner = document.getElementById("lastAddResultBanner");
  if (banner) banner.hidden = true;
}

// ============================================================================
// NAVIGATION
// ============================================================================
const TAB_META = {
  "tab-dashboard": {
    title: "Dashboard Thực Địa",
    subtitle: "Giám sát trạng thái trực tuyến, gán dự án & điều khiển Android Box truyền thanh",
  },
  "tab-deploy": {
    title: "Triển Khai Dự Án Từ Xa (OTA — GĐ2)",
    subtitle: "Phát lệnh cài đặt APK, chuyển đổi phần mềm & theo dõi hàng đợi nhiệm vụ thời gian thực",
  },
  "tab-builder": {
    title: "Trình Tạo Kịch Bản Tự Động (Script Builder)",
    subtitle: "Soạn thảo chuỗi lệnh Root / APK / Báo cáo trường và lưu trữ mẫu triển khai lên Cloud",
  },
  "tab-settings": {
    title: "Cấu Hình Hệ Thống & Đồng Bộ Cloud",
    subtitle: "Quản lý kết nối Supabase Webhook, AnyDesk, máy in xưởng Cloudflare Tunnel, Google Sheet ngoài & SaigonIoT CMS",
  },
  "tab-users": {
    title: "Quản Lý Tài Khoản & Phân Quyền",
    subtitle: "Cấp tài khoản nhân viên, tùy chỉnh quyền chi tiết, giới hạn dự án & theo dõi nhật ký thao tác hệ thống",
  },
};

function switchTab(tabId) {
  if (!canAccessTab(tabId)) {
    showToast("⛔ Tài khoản của bạn chưa được cấp quyền truy cập mục này!", true);
    return;
  }
  document.querySelectorAll(".tab-panel").forEach(p => p.classList.remove("active"));
  document.querySelectorAll(".nav-tab").forEach(b => b.classList.remove("active"));

  const target = document.getElementById(tabId);
  if (target) target.classList.add("active");

  const btn = document.querySelector(`.nav-tab[data-tab="${tabId}"]`);
  if (btn) btn.classList.add("active");

  const meta = TAB_META[tabId];
  if (meta) {
    const tEl = document.getElementById("workspaceTitle");
    const sEl = document.getElementById("workspaceSubtitle");
    if (tEl) tEl.textContent = meta.title;
    if (sEl) sEl.textContent = meta.subtitle;
  }

  if (tabId === "tab-deploy") {
    syncSelectedMacsToDeployBox();
    loadTasksQueue();
  } else if (tabId === "tab-users") {
    refreshUsersAndAuditTab();
  } else if (tabId === "tab-dashboard" && state.dashboardTableDirty) {
    state.dashboardTableDirty = false;
    renderDeviceTable();
  }
}

// ============================================================================
// DATA LOADING & STATUS EVALUATION
// ============================================================================
async function refreshAllData() {
  const mySeq = ++state.refreshSeq;
  const lblSync = document.getElementById("lblLastSync");
  if (lblSync) lblSync.textContent = "⏳ Đang đồng bộ...";

  try {
    const useSb = isUsingSupabaseBackend();
    const curQaMonth = getCurrentVietnamMonth();
    const canQaView = hasPermission("qa.view");
    const canFetchTpl = hasAnyPermission(["ota.deploy", "templates.manage", "devices.print", "devices.print_host", "devices.view"]);
    const [devRes, tplRes, qaRes] = await Promise.all([
      apiGet({ action: "get_devices" }),
      canFetchTpl ? apiGet({ action: "get_templates" }).catch(() => null) : Promise.resolve(null),
      canQaView
        ? apiGet(useSb ? { action: "get_qa_logs", month: curQaMonth } : { action: "get_qa_logs" }).catch(() => null)
        : Promise.resolve(null)
    ]);

    // Bỏ qua phản hồi cũ nếu trong lúc chờ đã có thao tác thêm/sửa Box hoặc lần đồng bộ mới hơn
    if (mySeq !== state.refreshSeq) {
      return;
    }

    if (qaRes && qaRes.status === "ok" && Array.isArray(qaRes.logs)) {
      if (useSb) {
        const otherMonthsLogs = (state.qaLogs || []).filter(l => {
          const m = String((l && (l.qa_month || (l.qa_date ? String(l.qa_date).slice(0, 7) : ""))) || "");
          return m && m !== curQaMonth;
        });
        state.qaLogs = qaRes.logs.concat(otherMonthsLogs);
        if (state.qaLogsLoadedMonths) state.qaLogsLoadedMonths.add(curQaMonth);
        state.qaLogsAllLoaded = false;
      } else {
        state.qaLogs = qaRes.logs;
        state.qaLogsAllLoaded = true;
      }
      state.qaLogsLoaded = true;
    }

    if (devRes && Array.isArray(devRes.devices)) {
      devRes.devices.forEach((d, idx) => {
        if (d._rawIndex === undefined) {
          d._rawIndex = idx;
        }
      });
      state.devices = mergeDuplicateAnydeskRows(devRes.devices);
      if (isUsingSupabaseBackend()) {
        state.lastDeltaSyncTs = devRes.server_time || new Date(Date.now() - 5000).toISOString();
        state.lastDeltaSyncMac = "";
      }
    }

    if (tplRes && Array.isArray(tplRes.templates) && tplRes.templates.length > 0) {
      state.templates = mergeTemplatesWithDefaults(tplRes.templates);
      // Tự động đồng bộ cấu hình máy in từ Cloud nếu client chưa có hoặc nếu Cloud có URL mới
      const printerTpl = tplRes.templates.find(t => t.template_name === "sgl_printer_config");
      if (printerTpl) {
        try {
          const parsed = JSON.parse(printerTpl.steps_json);
          const cloudUrl = parsed && parsed[0] && parsed[0].params && parsed[0].params.url;
          if (cloudUrl && cloudUrl.startsWith("http")) {
            const cur = (state.printServerUrl || "").trim();
            if (!cur || (cur.includes("trycloudflare.com") && cur !== cloudUrl)) {
              state.printServerUrl = cloudUrl;
              localStorage.setItem("sgl_print_server_url", cloudUrl);
              const txtInput = document.getElementById("txtPrintServerUrl");
              if (txtInput) txtInput.value = cloudUrl;
            }
          }
        } catch (e) {}
      }
    } else {
      state.templates = DEFAULT_TEMPLATES.map(t => ({ ...t, _isBuiltInOnly: true }));
    }

    updateProjectFiltersAndPills();
    renderDeviceTable();
    renderTemplatesUI();

    if (state.pendingInitialSearchQuery && state.devices.length > 0) {
      const pendingQ = state.pendingInitialSearchQuery;
      state.pendingInitialSearchQuery = "";
      handleBarcodeScannedCode(pendingQ, { silentToast: false });
    }

    const nowStr = new Date().toLocaleTimeString("vi-VN");
    if (lblSync) lblSync.textContent = `Đã đồng bộ: ${nowStr} (${state.devices.length} box)`;
    if (!state.localTokenSynced && hasPermission("devices.print_host")) {
      autoSyncLocalTunnel();
    }
  } catch (err) {
    console.error("refreshAllData error:", err);
    if (lblSync) lblSync.textContent = "⚠️ Lỗi kết nối Cloud";
  }
}

async function pollDeltaDeviceUpdates() {
  if (!isUsingSupabaseBackend() || !state.deltaSupported || state.deltaBusy || !state.lastDeltaSyncTs) {
    return;
  }
  if (state.isAddingDevice || !getStoredAuthSession()) {
    return;
  }

  state.deltaBusy = true;
  const seqBefore = state.refreshSeq;
  try {
    const updates = [];
    let curSince = state.lastDeltaSyncTs;
    let curSinceMac = state.lastDeltaSyncMac;
    for (let page = 0; page < 5; page++) {
      let res;
      try {
        res = await apiGet({
          action: "get_device_updates",
          since: curSince,
          since_mac: curSinceMac,
          compact: true
        });
      } catch (err) {
        if (updates.length === 0) throw err;
        break;
      }
      if (seqBefore !== state.refreshSeq) return;
      if (!res || res.status !== "ok") {
        const msg = String((res && res.message) || "");
        if (msg.includes("chưa hỗ trợ")) {
          state.deltaSupported = false;
        }
        break;
      }

      updates.push(...(Array.isArray(res.devices) ? res.devices : []));
      curSince = res.next_cursor || res.server_time || curSince;
      curSinceMac = res.next_cursor_mac || "";
      if (res.has_more !== true) break;
    }
    state.lastDeltaSyncTs = curSince;
    state.lastDeltaSyncMac = curSinceMac;
    if (updates.length === 0) return;

    const newIcsAlerts = [];
    let anyChanged = false;
    let structureChanged = false;
    let heartbeatOnly = true;
    const nowMs = Date.now();
    const patchedDevices = new Map();
    let needFullRefresh = false;

    const macToIdx = new Map();
    const adToIdx = new Map();
    for (let i = 0; i < state.devices.length; i++) {
      const m = getDeviceMeta(state.devices[i]);
      if (m.normMac && !macToIdx.has(m.normMac)) macToIdx.set(m.normMac, i);
      if (m.normAd && !adToIdx.has(m.normAd)) adToIdx.set(m.normAd, i);
    }

    for (const upd of updates) {
      const uMac = normalizeMacKey(upd.mac);
      const uAd = normalizeAnydeskKey(upd.anydesk_id);
      const uIcs = String(upd.mac_ics || "").trim();
      const uIot = String(upd.iot_id || "").trim();
      const uProj = String(upd.project || "Kho thiết bị").trim();

      let matchIdx = -1;
      if (uMac && macToIdx.has(uMac)) {
        matchIdx = macToIdx.get(uMac);
      } else if (uAd && adToIdx.has(uAd)) {
        matchIdx = adToIdx.get(uAd);
      }

      if (matchIdx >= 0) {
        const oldDev = state.devices[matchIdx];
        const oldIcs = String(oldDev.mac_ics || "").trim();
        const oldMac = String(oldDev.mac || "").trim();
        const oldNormMac = normalizeMacKey(oldMac);
        const oldNormAd = normalizeAnydeskKey(oldDev.anydesk_id);
        const oldProj = String(oldDev.project || "Kho thiết bị").trim();
        const oldIot = String(oldDev.iot_id || "").trim();
        const oldQa = String(oldDev.qa_date || "").trim();

        // Bảo toàn trạng thái checkbox nếu box vừa nâng từ CHUA_MAC_ lên MAC thật
        if (oldMac && uMac && oldNormMac !== uMac && state.selectedMacs.has(oldMac)) {
          state.selectedMacs.delete(oldMac);
          state.selectedMacs.add(upd.mac || uMac);
        }

        if (
          (uMac && oldNormMac !== uMac) ||
          (uAd && oldNormAd !== uAd) ||
          (upd.project !== undefined && uProj !== oldProj) ||
          (upd.iot_id !== undefined && uIot !== oldIot) ||
          (upd.qa_date !== undefined && String(upd.qa_date || "").trim() !== oldQa)
        ) {
          structureChanged = true;
        }

        upd._rawIndex = oldDev._rawIndex !== undefined ? oldDev._rawIndex : matchIdx;
        const updatedDev = Object.assign({}, oldDev, upd);
        delete updatedDev._hb_only;
        const onlyHeartbeatFields = Object.keys(upd).every(key =>
          ["_hb_only", "_rawIndex", "last_seen", "status", "updated_at"].includes(key) ||
          upd[key] === oldDev[key]
        );
        if (!onlyHeartbeatFields ||
            evaluateDeviceStatus(oldDev, nowMs).tag !== evaluateDeviceStatus(updatedDev, nowMs).tag) {
          heartbeatOnly = false;
        }
        state.devices[matchIdx] = updatedDev;
        patchedDevices.set(uMac || uAd, updatedDev);
        const updatedMeta = getDeviceMeta(state.devices[matchIdx]);
        if (updatedMeta.normMac && !macToIdx.has(updatedMeta.normMac)) macToIdx.set(updatedMeta.normMac, matchIdx);
        if (updatedMeta.normAd && !adToIdx.has(updatedMeta.normAd)) adToIdx.set(updatedMeta.normAd, matchIdx);
        anyChanged = true;

        if (uIcs && uIcs !== oldIcs) {
          newIcsAlerts.push({ ad: uAd || uMac, proj: upd.project || oldDev.project || "", ics: uIcs });
        }
      } else {
        // Nếu có dòng chờ CHUA_MAC_ cũ cùng IoT & Dự án (do tab khác vừa đổi AnyDesk/xóa dòng chờ),
        // đồng bộ lại toàn bộ danh sách thay vì chèn thêm dòng trùng!
        if (upd._hb_only === true) {
          needFullRefresh = true;
          continue;
        }
        const hasStalePlaceholderSameIot = uIot && state.devices.some(d => {
          const dm = getDeviceMeta(d);
          return dm.isPending && dm.iotRaw === uIot && dm.proj === uProj;
        });
        if (hasStalePlaceholderSameIot) {
          needFullRefresh = true;
          continue;
        }
        upd._rawIndex = state.devices.length;
        const newIdx = state.devices.length;
        state.devices.push(upd);
        const newMeta = getDeviceMeta(upd);
        if (newMeta.normMac && !macToIdx.has(newMeta.normMac)) macToIdx.set(newMeta.normMac, newIdx);
        if (newMeta.normAd && !adToIdx.has(newMeta.normAd)) adToIdx.set(newMeta.normAd, newIdx);
        anyChanged = true;
        structureChanged = true;
        if (uIcs) {
          newIcsAlerts.push({ ad: uAd || uMac, proj: upd.project || "", ics: uIcs });
        }
      }
    }

    if (needFullRefresh) {
      refreshAllData();
      return;
    }

    if (anyChanged) {
      if (structureChanged) {
        state.devices = mergeDuplicateAnydeskRows(state.devices);
      }
      if (!structureChanged && heartbeatOnly) {
        const prev = lastRenderedTableState;
        if (prev) {
          prev.rowKeys.forEach((key, i) => {
            const device = patchedDevices.get(key);
            if (!device) return;
            const row = prev.tbody.children[i];
            const relEl = row && typeof row.querySelector === "function"
              ? row.querySelector(".js-rel-time") : null;
            const lastSeen = device.last_seen || "";
            const relTime = formatRelativeTime(lastSeen, evaluateDeviceStatus(device, nowMs).mins);
            if (relEl) {
              if (typeof relEl.setAttribute === "function") relEl.setAttribute("title", lastSeen);
              relEl.textContent = relTime;
            }
            if (prev.rowLastSeens) prev.rowLastSeens[i] = lastSeen;
            if (prev.rowRelTimes) prev.rowRelTimes[i] = relTime;
          });
        }
      } else {
        updateProjectFiltersAndPills({ skipQa: !structureChanged });
        renderDeviceTable({ fromBackgroundDelta: true });
      }

      const lblSync = document.getElementById("lblLastSync");
      if (lblSync) {
        const nowStr = new Date().toLocaleTimeString("vi-VN");
        lblSync.textContent = `⚡ Live: ${nowStr} (${state.devices.length} box)`;
      }

      if (newIcsAlerts.length === 1) {
        const a = newIcsAlerts[0];
        showToast(`⚡ Box ${a.ad}${a.proj ? ` (${a.proj})` : ""} vừa cập nhật Mã ICS: ${a.ics}`);
      } else if (newIcsAlerts.length > 1) {
        showToast(`⚡ ${newIcsAlerts.length} box vừa cập nhật Mã ICS mới!`);
      }
    }
  } catch (err) {
    // Bỏ qua lỗi mạng thoáng qua để không làm phiền người dùng
  } finally {
    state.deltaBusy = false;
  }
}

function getDeviceMeta(d) {
  if (!d || typeof d !== "object") {
    return {
      macRaw: "", adRaw: "", iotRaw: "", projRaw: "", softRaw: "", icsRaw: "", notesRaw: "", lastSeenRaw: "", qaRaw: "",
      normMac: "", normAd: "", isPending: true, proj: "Kho thiết bị", isErrProj: false, soft: "Radio 3.6", softLower: "radio 3.6",
      lastSeenMs: NaN, searchHay: "", qaDateFormatted: ""
    };
  }
  const macRaw = d.mac || "";
  const adRaw = d.anydesk_id || "";
  const iotRaw = String(d.iot_id || d.iot || "").trim();
  const projRaw = d.project || "";
  const softRaw = d.software || "";
  const icsRaw = d.mac_ics || "";
  const notesRaw = d.notes || "";
  const lastSeenRaw = d.last_seen || "";
  const qaRaw = d.qa_date || "";

  const cached = deviceMetaCache.get(d);
  if (
    cached &&
    cached.macRaw === macRaw &&
    cached.adRaw === adRaw &&
    cached.iotRaw === iotRaw &&
    cached.projRaw === projRaw &&
    cached.softRaw === softRaw &&
    cached.icsRaw === icsRaw &&
    cached.notesRaw === notesRaw &&
    cached.lastSeenRaw === lastSeenRaw &&
    cached.qaRaw === qaRaw
  ) {
    return cached;
  }

  const normMac = normalizeMacKey(macRaw);
  const normAd = normalizeAnydeskKey(adRaw);
  const isPending = isPlaceholderMac(normMac);
  const proj = String(projRaw || "Kho thiết bị").trim() || "Kho thiết bị";
  const isErrProj = isErrorStyleProject(proj);
  const soft = String(softRaw || "Radio 3.6").trim() || "Radio 3.6";
  const softLower = soft.toLowerCase();
  const lastSeenMs = (!lastSeenRaw || lastSeenRaw === "Chưa có" || lastSeenRaw === "None")
    ? NaN
    : Date.parse(lastSeenRaw);
  const searchHay = `${macRaw} ${adRaw} ${iotRaw} ${proj} ${soft} ${icsRaw} ${notesRaw}`.toLowerCase();
  const qaDateFormatted = qaRaw ? formatQaDateVi(qaRaw) : "";

  const meta = {
    macRaw, adRaw, iotRaw, projRaw, softRaw, icsRaw, notesRaw, lastSeenRaw, qaRaw,
    normMac, normAd, isPending, proj, isErrProj, soft, softLower,
    lastSeenMs, searchHay, qaDateFormatted
  };
  deviceMetaCache.set(d, meta);
  return meta;
}

function getDiffMinutes(lastSeenStr, nowMsOpt) {
  if (!lastSeenStr || lastSeenStr === "Chưa có" || lastSeenStr === "None") {
    return 999999;
  }
  const ts = Date.parse(lastSeenStr);
  if (isNaN(ts)) return 999999;
  const nowMs = nowMsOpt !== undefined ? nowMsOpt : Date.now();
  return Math.max(0, (nowMs - ts) / 60000);
}

function isPlaceholderMac(mac) {
  const m = String(mac || "").trim().toUpperCase();
  return !m || m === "UNKNOWN" || m.startsWith("CHUA_MAC_") || m.startsWith("BOX_");
}

/**
 * Tự động gộp các dòng chờ CHUA_MAC_<anydesk> (từ Sheet dự án cũ / Thêm Box Lẻ) với dòng MAC thật
 * khi Box được cài App quản lý và gửi tín hiệu đầu tiên có cùng mã AnyDesk.
 */
function mergeDuplicateAnydeskRows(rawDevices) {
  const placeholderByAd = {};
  const realByAd = {};

  rawDevices.forEach(d => {
    const ad = String(d.anydesk_id || "").replace(/[\s\-]/g, "").trim();
    const mac = String(d.mac || "").trim().toUpperCase();
    if (!ad) return;
    if (isPlaceholderMac(mac)) {
      placeholderByAd[ad] = d;
    } else {
      realByAd[ad] = d;
    }
  });

  const mergedList = [];
  rawDevices.forEach(d => {
    const ad = String(d.anydesk_id || "").replace(/[\s\-]/g, "").trim();
    const mac = String(d.mac || "").trim().toUpperCase();
    if (isPlaceholderMac(mac) && ad && realByAd[ad]) {
      // Đã có Box thật cùng mã AnyDesk -> Gộp Dự án, Mã IoT, IMEI, Ghi chú từ dòng chờ sang dòng Box thật
      const realDev = realByAd[ad];
      let needSync = false;
      if (d._rawIndex !== undefined) {
        realDev._rawIndex = Math.max(realDev._rawIndex || 0, d._rawIndex);
      }
      if ((!realDev.project || realDev.project === "Kho thiết bị") && d.project && d.project !== "Kho thiết bị") {
        realDev.project = d.project;
        needSync = true;
      }
      if (!realDev.iot_id && d.iot_id) {
        realDev.iot_id = d.iot_id;
        needSync = true;
      }
      if (!realDev.imei_sim && d.imei_sim) {
        realDev.imei_sim = d.imei_sim;
        needSync = true;
      }
      if (!realDev.notes && d.notes) {
        realDev.notes = d.notes;
        needSync = true;
      }
      if (needSync && hasPermission("devices.edit")) {
        const mergeKey = `${realDev.mac}|${ad}|${realDev.project || ""}|${realDev.iot_id || ""}`;
        if (!state.syncedMergeKeys.has(mergeKey)) {
          state.syncedMergeKeys.add(mergeKey);
          apiPost({
            action: "register_device",
            mac: realDev.mac,
            anydesk_id: ad,
            project: realDev.project,
            software: realDev.software || d.software || "Radio 3.6",
            iot_id: realDev.iot_id || "",
            imei_sim: realDev.imei_sim || "",
            notes: realDev.notes || "",
            preserve_last_seen: true
          }).catch(() => {
            state.syncedMergeKeys.delete(mergeKey);
          });
        }
      }
      return; // Bỏ qua dòng CHUA_MAC_ trùng lặp
    }
    mergedList.push(d);
  });

  // Chống trùng lặp tuyệt đối (Deduplication) theo cả MAC thật lẫn AnyDesk ID
  const seenMacs = new Set();
  const seenAds = new Set();
  const uniqueList = [];

  mergedList.forEach(d => {
    const mac = String(d.mac || "").trim().toUpperCase();
    const ad = String(d.anydesk_id || "").replace(/[\s\-]/g, "").trim();

    const hasRealMac = !isPlaceholderMac(mac);
    if (hasRealMac && seenMacs.has(mac)) {
      return; // Bỏ qua nếu MAC thật này đã được thêm
    }
    if (ad && seenAds.has(ad)) {
      return; // Bỏ qua nếu AnyDesk ID này đã được thêm
    }

    if (hasRealMac) seenMacs.add(mac);
    if (ad) seenAds.add(ad);
    uniqueList.push(d);
  });

  return uniqueList;
}

function evaluateDeviceStatus(dev, nowMsOpt) {
  const meta = getDeviceMeta(dev);
  const mins = isNaN(meta.lastSeenMs)
    ? 999999
    : Math.max(0, ((nowMsOpt !== undefined ? nowMsOpt : Date.now()) - meta.lastSeenMs) / 60000);
  if (mins <= 8) {
    return { tag: "online", label: "🟢 Online", mins };
  } else if (mins <= 12) {
    return { tag: "slow", label: "🟡 Chậm", mins };
  } else {
    return { tag: "offline", label: "🔴 Offline", mins };
  }
}

function formatRelativeTime(lastSeenStr, mins) {
  if (!lastSeenStr || mins >= 999999) return "Chưa kết nối";
  if (mins < 1) return "Vừa xong";
  if (mins < 60) return `${Math.floor(mins)} phút trước`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} giờ trước`;
  const days = Math.floor(hours / 24);
  return `${days} ngày trước`;
}

// ============================================================================
// RENDER DASHBOARD, PROJECT PILLS & TABLE
// ============================================================================
let projectComboData = { projects: [], counts: {}, total: 0 };

function normalizeViText(str) {
  return String(str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "d")
    .toLowerCase()
    .trim();
}

function isPinnedSystemProject(name) {
  const n = normalizeViText(name);
  return n === "kho thiet bi" || n === "new" || n.includes("loi") || n.includes("tra sua");
}

function isErrorStyleProject(name) {
  const n = normalizeViText(name);
  return n.includes("loi") || n.includes("tra sua");
}

function updateProjectComboTrigger(activeProj) {
  const lblEl = document.getElementById("lblProjectComboText");
  const cntEl = document.getElementById("lblProjectComboCount");
  const btnEl = document.getElementById("btnProjectCombo");
  if (!lblEl || !cntEl) return;

  if (!activeProj || activeProj === "ALL") {
    lblEl.textContent = "Dự án: Tất cả";
    cntEl.textContent = `${projectComboData.projects.length} · ${projectComboData.total}`;
    if (btnEl) btnEl.title = `Tất cả dự án (${projectComboData.projects.length} dự án, ${projectComboData.total} thiết bị)`;
  } else {
    const cnt = projectComboData.counts[activeProj] || 0;
    lblEl.textContent = activeProj;
    cntEl.textContent = String(cnt);
    if (btnEl) btnEl.title = `Dự án đang chọn: ${activeProj} (${cnt} thiết bị)`;
  }
}

function renderProjectComboList(searchQuery = "") {
  const listEl = document.getElementById("projectComboList");
  if (!listEl) return;
  const selProj = document.getElementById("selFilterProject");
  const activeProj = selProj ? selProj.value || "ALL" : "ALL";
  const qNorm = normalizeViText(searchQuery);

  const checkSvg = `<svg class="ic-emerald" width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true"><polyline points="20 6 9 17 4 12" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  const folderSvg = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z" stroke="currentColor" stroke-width="1.8"/></svg>`;

  const renderItem = (val, label, count, isErr) => {
    const isAct = activeProj === val;
    const cls = `project-combo-item${isAct ? " is-active" : ""}${isErr ? " is-error" : ""}`;
    return `
      <button type="button" role="option" aria-selected="${isAct ? "true" : "false"}" class="${cls}" data-action="select-project" data-project="${escapeHtml(val)}" title="${escapeHtml(label)} (${count})">
        <span class="project-combo-item-left">
          ${isAct ? checkSvg : folderSvg}
          <span class="project-combo-item-name">${escapeHtml(label)}</span>
        </span>
        <span class="project-combo-item-count">${count}</span>
      </button>
    `;
  };

  const matched = projectComboData.projects.filter(p => !qNorm || normalizeViText(p).includes(qNorm));
  const showAll = !qNorm || normalizeViText("Tất cả dự án").includes(qNorm);

  if (!showAll && matched.length === 0) {
    listEl.innerHTML = `<div class="project-combo-empty">Không tìm thấy dự án nào khớp "${escapeHtml(searchQuery)}"</div>`;
    return;
  }

  const pinned = matched.filter(isPinnedSystemProject);
  const local = matched.filter(p => !isPinnedSystemProject(p));
  let html = "";

  if (showAll || pinned.length > 0) {
    html += `<div class="project-combo-group-label">Phổ biến &amp; Hệ thống</div>`;
    if (showAll) html += renderItem("ALL", "Tất cả dự án", projectComboData.total, false);
    pinned.forEach(p => {
      html += renderItem(p, p, projectComboData.counts[p] || 0, isErrorStyleProject(p));
    });
  }

  if (local.length > 0) {
    if (showAll || pinned.length > 0) html += `<div class="project-combo-divider"></div>`;
    html += `<div class="project-combo-group-label">Dự án địa phương (${local.length})</div>`;
    local.forEach(p => {
      html += renderItem(p, p, projectComboData.counts[p] || 0, false);
    });
  }

  listEl.innerHTML = html;
}

function toggleProjectComboMenu() {
  const menu = document.getElementById("projectComboMenu");
  const btn = document.getElementById("btnProjectCombo");
  if (!menu || !btn) return;
  const isHidden = menu.hidden;
  if (isHidden) {
    menu.hidden = false;
    btn.setAttribute("aria-expanded", "true");
    const inp = document.getElementById("txtProjectComboSearch");
    if (inp) {
      inp.value = "";
      renderProjectComboList("");
      setTimeout(() => inp.focus(), 10);
    } else {
      renderProjectComboList("");
    }
  } else {
    closeProjectComboMenu();
  }
}

function closeProjectComboMenu() {
  const menu = document.getElementById("projectComboMenu");
  const btn = document.getElementById("btnProjectCombo");
  if (menu) menu.hidden = true;
  if (btn) btn.setAttribute("aria-expanded", "false");
}

function selectProjectFromCombo(projName) {
  closeProjectComboMenu();
  setProjectFilter(projName);
}

if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
  document.addEventListener("click", (e) => {
    const combo = document.getElementById("projectCombobox");
    if (combo && !combo.contains(e.target)) {
      closeProjectComboMenu();
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeProjectComboMenu();
  });
}

function updateProjectFiltersAndPills(options = {}) {
  const projCounts = {};
  let cntOnline = 0;
  let cntSlow = 0;
  let cntOffline = 0;
  const nowMs = Date.now();

  state.devices.forEach(d => {
    const meta = getDeviceMeta(d);
    const p = meta.proj;
    projCounts[p] = (projCounts[p] || 0) + 1;

    const st = evaluateDeviceStatus(d, nowMs);
    if (st.tag === "online") cntOnline++;
    else if (st.tag === "slow") cntSlow++;
    else cntOffline++;
  });

  const projects = Object.keys(projCounts).sort((a, b) => a.localeCompare(b, "vi"));
  projectComboData = { projects, counts: projCounts, total: state.devices.length };

  // Update KPI Cards
  document.getElementById("kpiTotal").textContent = state.devices.length;
  const navBadge = document.getElementById("navBadgeTotal");
  if (navBadge) navBadge.textContent = state.devices.length;
  document.getElementById("kpiOnline").textContent = cntOnline;
  document.getElementById("kpiSlow").textContent = cntSlow;
  document.getElementById("kpiOffline").textContent = cntOffline;
  document.getElementById("kpiProjects").textContent = projects.length;
  if (!(options && options.skipQa)) {
    updateQaMonthKpi();
  }

  // Sync hidden native select for backward compatibility (skip full DOM rebuild when counts unchanged)
  const selProj = document.getElementById("selFilterProject");
  const currentVal = selProj.value || "ALL";
  const projSig = projects.map(p => `${p}\0${projCounts[p]}`).join("\n") + `\0TOTAL:${state.devices.length}`;
  const needRebuildOptions = projSig !== lastProjectOptionsSig || !selProj.options || selProj.options.length <= 1;
  if (needRebuildOptions) {
    selProj.innerHTML = `<option value="ALL">Dự án: Tất cả (${state.devices.length})</option>`;
    projects.forEach(p => {
      const opt = document.createElement("option");
      opt.value = p;
      opt.textContent = `${p} (${projCounts[p]})`;
      selProj.appendChild(opt);
    });

    // Update Datalist in Modals
    const dl = document.getElementById("dlExistingProjects");
    if (dl) {
      dl.innerHTML = "";
      projects.forEach(p => {
        const opt = document.createElement("option");
        opt.value = p;
        dl.appendChild(opt);
      });
    }
    lastProjectOptionsSig = projSig;
  }
  if (projects.includes(currentVal)) {
    selProj.value = currentVal;
  } else {
    selProj.value = "ALL";
  }

  // Update Searchable Project Combobox (v2.1)
  updateProjectComboTrigger(selProj.value);
  const comboMenu = document.getElementById("projectComboMenu");
  if (comboMenu && !comboMenu.hidden) {
    const inp = document.getElementById("txtProjectComboSearch");
    renderProjectComboList(inp ? inp.value : "");
  }
}

function onSearchInput() {
  if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
  searchDebounceTimer = setTimeout(() => {
    state.currentPage = 1;
    renderDeviceTable();
  }, 120);
}

function onFilterControlChange() {
  state.currentPage = 1;
  renderDeviceTable();
}

function setDeviceTablePage(page) {
  state.currentPage = Math.max(1, parseInt(page, 10) || 1);
  renderDeviceTable();
  const tableScroll = document.querySelector(".table-scroll");
  if (tableScroll) tableScroll.scrollTop = 0;
}

const MAX_DEVICE_PAGE_SIZE = 500;

function setDevicePageSize(size) {
  const parsed = parseInt(size, 10) || MAX_DEVICE_PAGE_SIZE;
  state.pageSize = Math.min(MAX_DEVICE_PAGE_SIZE, Math.max(50, parsed));
  state.currentPage = 1;
  renderDeviceTable();
}

function setProjectFilter(projName) {
  const sel = document.getElementById("selFilterProject");
  sel.value = projName;
  state.currentPage = 1;
  updateProjectFiltersAndPills({ skipQa: true });
  renderDeviceTable();
}

function onProjectSelectChange() {
  state.currentPage = 1;
  updateProjectFiltersAndPills({ skipQa: true });
  renderDeviceTable();
}

function setStatusFilter(statusTag) {
  document.getElementById("selFilterStatus").value = statusTag;
  state.currentPage = 1;
  renderDeviceTable();
}

function renderDeviceTable(options = {}) {
  if (options && options.fromBackgroundDelta === true) {
    const tabDash = document.getElementById("tab-dashboard");
    if (tabDash && tabDash.classList && typeof tabDash.classList.contains === "function" && !tabDash.classList.contains("active")) {
      state.dashboardTableDirty = true;
      return;
    }
  }

  const q = (document.getElementById("txtSearch").value || "").trim().toLowerCase();
  const selProjEl = document.getElementById("selFilterProject");
  const fProj = selProjEl ? selProjEl.value : "ALL";
  const fSoft = document.getElementById("selFilterSoftware").value;
  const fSoftLower = fSoft !== "ALL" ? fSoft.toLowerCase() : "";
  const fStat = document.getElementById("selFilterStatus").value;

  const tbody = document.getElementById("deviceTableBody");
  const nowMs = Date.now();
  const statusRankMap = { online: 0, slow: 1, offline: 2 };
  const entries = [];

  for (let i = 0; i < state.devices.length; i++) {
    const d = state.devices[i];
    const meta = getDeviceMeta(d);
    if (fProj !== "ALL" && meta.proj !== fProj) continue;
    if (fSoft !== "ALL" && !meta.softLower.includes(fSoftLower)) continue;
    const st = evaluateDeviceStatus(d, nowMs);
    if (fStat !== "ALL" && st.tag !== fStat) continue;
    if (q && !meta.searchHay.includes(q)) continue;

    entries.push({
      d,
      meta,
      st,
      stRank: statusRankMap[st.tag] !== undefined ? statusRankMap[st.tag] : 2,
      sessRank: getDeviceRecentRank(d, state.sessionRecentOrder, meta.normMac, meta.normAd),
      savedRank: getDeviceRecentRank(d, state.persistedRecentOrder, meta.normMac, meta.normAd),
      rawIdx: d._rawIndex ?? 0
    });
  }

  // Sắp xếp: chỉ dùng các trường số/boolean đã tính sẵn trong entries — không parse lại ngày giờ hay regex trong sort
  const curProj = fProj;
  entries.sort((a, b) => {
    // 1. Ưu tiên số 1: Box vừa được thêm mới / đổi dự án / sửa trong phiên này
    if (a.sessRank !== b.sessRank) return b.sessRank - a.sessRank;

    // 2. Ưu tiên số 2: Box đang chờ (placeholder MAC: CHUA_MAC_...) luôn xếp trên các box cũ
    if (a.meta.isPending !== b.meta.isPending) return a.meta.isPending ? -1 : 1;

    const orderDiff = b.rawIdx - a.rawIdx;
    if (a.meta.isPending && b.meta.isPending) {
      if (a.savedRank !== b.savedRank) return b.savedRank - a.savedRank;
      return orderDiff;
    }

    // 3. Nếu đang xem một Dự Án cụ thể: xếp box mới thêm/chuyển vào dự án lên đầu table (kể cả sau khi F5)
    if (curProj !== "ALL") {
      if (a.savedRank !== b.savedRank) return b.savedRank - a.savedRank;
      return orderDiff;
    }

    // 4. Nếu xem "TẤT CẢ" dự án: Ưu tiên Online -> Chậm -> Offline. Trong cùng nhóm, box mới nhất lên đầu
    if (a.stRank !== b.stRank) return a.stRank - b.stRank;
    if (a.savedRank !== b.savedRank) return b.savedRank - a.savedRank;
    return orderDiff;
  });

  const filtered = entries.map(e => e.d);
  state.filteredDevices = filtered;
  updateSelectedCounter();

  const btnClearSearch = document.getElementById("btnClearSearch");
  if (btnClearSearch) btnClearSearch.hidden = !q;

  renderScanLookupBanner(q, filtered);

  const paginationEl = document.getElementById("deviceTablePagination");

  if (filtered.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="8" style="text-align:center; padding:32px; color:var(--text-secondary);">
          Không tìm thấy thiết bị nào khớp với bộ lọc hiện tại.
        </td>
      </tr>
    `;
    if (paginationEl) paginationEl.innerHTML = "";
    lastRenderedTableState = null;
    return;
  }

  const totalItems = entries.length;
  const pageSize = state.pageSize > 0 ? Math.min(state.pageSize, MAX_DEVICE_PAGE_SIZE) : MAX_DEVICE_PAGE_SIZE;
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  if (state.currentPage > totalPages) state.currentPage = totalPages;
  if (state.currentPage < 1) state.currentPage = 1;
  const startIdx = (state.currentPage - 1) * pageSize;
  const endIdx = Math.min(totalItems, startIdx + pageSize);
  const pageEntries = entries.slice(startIdx, endIdx);

  const icCheckIot = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M5 12.55a11 11 0 0 1 14.08 0M8.53 16.11a6 6 0 0 1 6.95 0" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="12" cy="20" r="1.4" fill="currentColor"/></svg>`;
  const icEdit = `<svg width="12.5" height="12.5" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" stroke="currentColor" stroke-width="1.8"/></svg>`;
  const icMonitor = `<svg width="12.5" height="12.5" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2" stroke="currentColor" stroke-width="1.8"/><line x1="8" y1="21" x2="16" y2="21" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><line x1="12" y1="17" x2="12" y2="21" stroke="currentColor" stroke-width="1.8"/></svg>`;
  const icFolder = `<svg width="12.5" height="12.5" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z" stroke="currentColor" stroke-width="1.8"/></svg>`;
  const icPrint = `<svg width="12.5" height="12.5" viewBox="0 0 24 24" fill="none" aria-hidden="true"><polyline points="6 9 6 2 18 2 18 9" stroke="currentColor" stroke-width="1.8"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" stroke="currentColor" stroke-width="1.8"/><rect x="6" y="14" width="12" height="8" rx="1" stroke="currentColor" stroke-width="1.8"/></svg>`;
  const icClock = `<svg width="10.5" height="10.5" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="2"/><polyline points="12 7 12 12 15 14" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`;

  const canCheckIot = isCmsIotCheckEnabled() && hasPermission("devices.check_iot");
  const canEdit = hasPermission("devices.edit");
  const canAnydesk = hasPermission("devices.anydesk");
  const canPrint = hasPermission("devices.print");

  const rowKeys = [];
  const rowHtmls = [];
  const rowVisualKeys = [];
  const rowLastSeens = [];
  const rowRelTimes = [];
  const REL_TITLE_SENTINEL = "__SGL_REL_TITLE__";
  const REL_TIME_SENTINEL = "__SGL_REL_TIME__";

  pageEntries.forEach((entry, pageOffset) => {
    const idx = startIdx + pageOffset;
    const { d, meta, st, sessRank } = entry;
    const mac = meta.macRaw;
    const adId = meta.adRaw;
    const iotId = d.iot_id || d.iot || "-";
    const proj = meta.proj;
    const soft = meta.soft;
    const ics = meta.icsRaw || "-";
    const storage = d.storage_mb ? `${d.storage_mb} MB` : "—";
    const task = d.task_id || "idle";
    const relTime = formatRelativeTime(d.last_seen, st.mins);
    const isChecked = state.selectedMacs.has(mac);

    const badgeClass =
      st.tag === "online" ? "badge-online" :
      st.tag === "slow" ? "badge-slow" : "badge-offline";

    const safeMac = escapeHtml(mac);
    const safeAd = escapeHtml(adId);
    const safeIot = escapeHtml(iotId);
    const safeProj = escapeHtml(proj);
    const safeSoft = escapeHtml(soft);
    const safeIcs = escapeHtml(ics);
    const isPendingMac = meta.isPending;
    const isErrProj = meta.isErrProj;
    const noteText = String(meta.notesRaw || "").trim();
    const safeNote = escapeHtml(noteText);
    const isRecent = sessRank > 0;
    const lastSeenTitleEsc = escapeHtml(d.last_seen || "");
    const safeRelTime = escapeHtml(relTime);

    const rowActionBtns = [
      canAnydesk ? `<button type="button" class="btn btn-primary btn-sm" data-action="connect-anydesk" data-ad="${safeAd}" title="Mở AnyDesk &amp; tự nạp mật khẩu">${icMonitor}<span>AnyDesk</span></button>` : "",
      canEdit ? `<button type="button" class="btn btn-outline btn-sm" data-action="quick-assign" data-mac="${safeMac}" title="Đổi dự án">${icFolder}<span class="act-proj-label">Dự án</span></button>` : "",
      canPrint ? `<button type="button" class="btn btn-success btn-sm" data-action="print-label" data-ad="${safeAd}" data-iot="${safeIot}" title="In tem dán vỏ Box (AiYin D11S)">${icPrint}<span>In Tem</span></button>` : ""
    ].filter(Boolean).join("");

    const rowHead = `
      <tr class="${isChecked ? 'selected-row' : ''} ${isRecent ? 'newly-added-row' : ''}">
        <td>
          <span class="td-chk-wrap">
            <input type="checkbox" ${isChecked ? "checked" : ""} data-action="toggle-select" data-mac="${safeMac}" aria-label="Chọn thiết bị ${safeAd || safeMac}" />
            <span class="mono" style="color:var(--text-muted); font-size:11px;">${idx + 1}</span>
          </span>
        </td>
        <td>
          <div class="cell-stack">
            <span class="badge ${badgeClass}">${st.label}</span>
            <span class="cell-sub js-rel-time" title="`;
    const rowMid = `">`;
    const rowTail = `</span>
          </div>
        </td>
        <td>
          <div class="cell-stack">
            <span class="copy-chip cell-trunc" style="color:var(--accent-green-text); font-weight:700;" data-action="copy-text" data-copy="${safeAd}" data-copy-msg="Đã chép AnyDesk: ${safeAd}" title="Bấm để sao chép AnyDesk ID: ${safeAd || 'Chưa có'}">
              ${safeAd || "Chưa có"}
            </span>
            ${isPendingMac
              ? `<span class="mac-pending-chip" title="Đang chờ Box (${safeAd}) gửi tín hiệu lần đầu để tự động điền MAC thật">${icClock}<span>Tự lấy MAC</span></span>`
              : `<span class="cell-sub mono cell-trunc" style="cursor:pointer;" data-action="copy-text" data-copy="${safeMac}" data-copy-msg="Đã chép MAC: ${safeMac}" title="Bấm sao chép MAC: ${safeMac}">MAC: ${safeMac}</span>`
            }
          </div>
        </td>
        <td class="mono">
          <div class="cell-stack">
            <div class="iot-cell-row">
              ${iotId !== "-"
                ? `<span class="copy-chip cell-trunc" style="color:var(--accent-cyan-text); font-weight:700;" data-action="copy-text" data-copy="${safeIot}" data-copy-msg="Đã chép Mã IoT: ${safeIot}" title="Bấm để sao chép Mã IoT: ${safeIot}">${safeIot}</span>
                   ${canCheckIot ? `<button type="button" class="iot-mini-btn" data-action="check-iot" data-iot="${safeIot}" title="Kiểm tra trạng thái Online trên cmsiot.saigoniot.vn" aria-label="Check IoT ${safeIot}">${icCheckIot}</button>` : ""}
                   ${canEdit ? `<button type="button" class="iot-mini-btn" data-action="edit-iot" data-mac="${safeMac}" data-ad="${safeAd}" data-iot="${escapeHtml(d.iot_id || '')}" title="Sửa AnyDesk &amp; Mã IoT" aria-label="Sửa IoT ${safeIot}">${icEdit}</button>` : ""}`
                : (canEdit ? `<button type="button" class="btn btn-outline btn-sm" style="padding:3px 7px; font-size:11px;" data-action="edit-iot" data-mac="${safeMac}" data-ad="${safeAd}" data-iot="" title="Thêm AnyDesk / Mã IoT">+ Thêm IoT</button>` : `<span class="cell-sub">—</span>`)
              }
            </div>
            ${iotId !== "-" && isCmsIotCheckEnabled() ? renderInlineIotBadge(iotId, idx) : ""}
          </div>
        </td>
        <td>
          <div class="cell-stack">
            <span class="badge badge-proj${isErrProj ? ' badge-proj-err' : ''} cell-trunc" tabindex="0" title="${safeProj}">${safeProj}</span>
            ${noteText
              ? (canEdit
                ? `<button type="button" class="device-note-chip${isErrProj ? ' is-error-note' : ''}" data-action="edit-iot" data-mac="${safeMac}" data-ad="${safeAd}" data-iot="${escapeHtml(d.iot_id || '')}" title="Ghi chú: ${safeNote} (bấm để sửa)">${isErrProj ? "⚠️" : "📝"} ${safeNote}</button>`
                : `<span class="device-note-chip${isErrProj ? ' is-error-note' : ''}" title="Ghi chú: ${safeNote}">${isErrProj ? "⚠️" : "📝"} ${safeNote}</span>`)
              : ""
            }
            ${d.qa_date ? `<span class="qa-date-chip mono cell-trunc" title="Ngày QA: ${escapeHtml(d.qa_date)}">QA: ${escapeHtml(meta.qaDateFormatted)}</span>` : (noteText ? "" : `<span class="cell-sub">—</span>`)}
          </div>
        </td>
        <td>
          <div class="cell-stack">
            <span class="badge badge-soft cell-trunc" title="${safeSoft}">${safeSoft}</span>
            ${ics !== "-"
              ? `<span class="cell-sub mono cell-trunc" style="cursor:pointer;" data-action="copy-text" data-copy="${safeIcs}" data-copy-msg="Đã chép Mã ICS: ${safeIcs}" title="Bấm sao chép Mã ICS: ${safeIcs}">${safeIcs}</span>`
              : `<span class="cell-sub mono">ICS: —</span>`
            }
          </div>
        </td>
        <td>
          <div class="cell-stack">
            <span class="mono cell-trunc" style="font-size:11.5px; color:var(--text-secondary);" title="Bộ nhớ trống: ${escapeHtml(storage)}">${escapeHtml(storage)}</span>
            <span class="cell-sub mono" style="color:${task !== 'idle' && task !== '' ? 'var(--accent-amber-text)' : 'var(--text-muted)'}; font-weight:${task !== 'idle' && task !== '' ? '700' : '400'};" title="Task: ${escapeHtml(task || 'idle')}">${escapeHtml(task || "idle")}</span>
          </div>
        </td>
        <td>
          <div class="row-actions-group">
            ${rowActionBtns || `<span class="badge badge-soft">Chỉ xem</span>`}
          </div>
        </td>
      </tr>
    `;

    rowKeys.push(meta.normMac || meta.normAd || String(idx));
    rowHtmls.push(rowHead + lastSeenTitleEsc + rowMid + safeRelTime + rowTail);
    rowVisualKeys.push(rowHead + REL_TITLE_SENTINEL + rowMid + REL_TIME_SENTINEL + rowTail);
    rowLastSeens.push(d.last_seen || "");
    rowRelTimes.push(relTime);
  });

  const html = rowHtmls.join("");
  const paginationHtml = `
      <div>
        Hiển thị <strong>${startIdx + 1}–${endIdx}</strong> / <strong>${totalItems.toLocaleString("vi-VN")}</strong> thiết bị
      </div>
      <div class="table-pagination-controls">
        <label style="font-size:12px;">Số dòng/trang:
          <select onchange="setDevicePageSize(this.value)">
            <option value="50" ${state.pageSize === 50 ? "selected" : ""}>50</option>
            <option value="100" ${state.pageSize === 100 ? "selected" : ""}>100</option>
            <option value="200" ${state.pageSize === 200 ? "selected" : ""}>200</option>
            <option value="500" ${state.pageSize === 500 ? "selected" : ""}>500</option>
          </select>
        </label>
        <button type="button" class="btn btn-outline btn-sm" onclick="setDeviceTablePage(${state.currentPage - 1})" ${state.currentPage <= 1 ? "disabled" : ""}>◀ Trước</button>
        <span class="mono">Trang ${state.currentPage} / ${totalPages}</span>
        <button type="button" class="btn btn-outline btn-sm" onclick="setDeviceTablePage(${state.currentPage + 1})" ${state.currentPage >= totalPages ? "disabled" : ""}>Sau ▶</button>
      </div>
    `;

  const canPatchRealDom = Boolean(
    tbody &&
    tbody.children &&
    typeof tbody.replaceChild === "function" &&
    typeof document.createElement === "function"
  );

  if (!canPatchRealDom) {
    tbody.innerHTML = html;
    if (paginationEl) paginationEl.innerHTML = paginationHtml;
    lastRenderedTableState = null;
    return;
  }

  const prev = lastRenderedTableState;
  const canDiffRows = Boolean(
    prev &&
    prev.tbody === tbody &&
    prev.rowKeys.length === rowKeys.length &&
    tbody.children.length === rowKeys.length &&
    rowKeys.every((k, i) => k === prev.rowKeys[i])
  );

  if (canDiffRows) {
    for (let i = 0; i < rowKeys.length; i++) {
      if (rowVisualKeys[i] === prev.rowVisualKeys[i]) {
        const titleChanged = rowLastSeens[i] !== prev.rowLastSeens[i];
        const relChanged = !prev.rowRelTimes || rowRelTimes[i] !== prev.rowRelTimes[i];
        if (titleChanged || relChanged) {
          const rowEl = tbody.children[i];
          const relEl = rowEl && typeof rowEl.querySelector === "function"
            ? rowEl.querySelector(".js-rel-time")
            : null;
          if (relEl) {
            if (titleChanged && typeof relEl.setAttribute === "function") {
              relEl.setAttribute("title", rowLastSeens[i]);
            }
            if (relChanged) {
              relEl.textContent = rowRelTimes[i];
            }
          }
        }
      } else {
        const tmp = document.createElement("tbody");
        tmp.innerHTML = rowHtmls[i];
        const nextRow = tmp.firstElementChild || (tmp.children && tmp.children[0]) || null;
        if (nextRow) {
          tbody.replaceChild(nextRow, tbody.children[i]);
        }
      }
    }
  } else {
    tbody.innerHTML = html;
  }

  if (paginationEl && (!prev || prev.paginationEl !== paginationEl || prev.paginationHtml !== paginationHtml)) {
    paginationEl.innerHTML = paginationHtml;
  }

  lastRenderedTableState = {
    tbody,
    html,
    rowKeys,
    rowVisualKeys,
    rowLastSeens,
    rowRelTimes,
    paginationEl,
    paginationHtml
  };
}

// ============================================================================
// SELECTION & CLIPBOARD
// ============================================================================
function toggleSelectDevice(mac, checked, checkboxEl) {
  if (checked) state.selectedMacs.add(mac);
  else state.selectedMacs.delete(mac);
  updateSelectedCounter();
  if (checkboxEl && typeof checkboxEl.closest === "function") {
    const tr = checkboxEl.closest("tr");
    if (tr) tr.classList.toggle("selected-row", !!checked);
    return;
  }
  renderDeviceTable();
}

function toggleSelectAll(checked) {
  if (checked) {
    state.filteredDevices.forEach(d => {
      if (d.mac) state.selectedMacs.add(d.mac);
    });
  } else {
    state.filteredDevices.forEach(d => {
      if (d.mac) state.selectedMacs.delete(d.mac);
    });
  }
  updateSelectedCounter();
  renderDeviceTable();
}

function updateSelectedCounter() {
  const cnt = state.selectedMacs.size;
  document.getElementById("lblSelectedCount").textContent = `Đã chọn: ${cnt}`;
  const badge = document.getElementById("deploySelectedBadge");
  if (badge) badge.textContent = `${cnt} thiết bị được chọn`;
  const chkAll = document.getElementById("chkSelectAll");
  if (chkAll) {
    chkAll.checked = cnt > 0 && state.filteredDevices.length > 0 && state.filteredDevices.every(d => d.mac && state.selectedMacs.has(d.mac));
  }
}

async function copyText(text, msg) {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    showToast(msg || `Đã sao chép: ${text}`);
  } catch (e) {
    showToast(`Đã chọn: ${text}`);
  }
}

// ============================================================================
// ANYDESK LAUNCHER (LOCAL HELPER + URI FALLBACK)
// ============================================================================
async function connectAnyDesk(adId) {
  if (!requirePermission("devices.anydesk")) return;
  if (!adId || adId === "Chưa có") {
    showToast("Thiết bị này chưa có mã AnyDesk ID!", true);
    return;
  }
  const cleanId = adId.replace(/\D/g, "");
  if (!cleanId) {
    showToast("Mã AnyDesk ID không hợp lệ!", true);
    return;
  }

  const effectivePass = (state.adPass || "").trim();
  if (effectivePass && !state.adPass) {
    state.adPass = effectivePass;
  }

  // Luôn chép sẵn mật khẩu vào clipboard dự phòng
  if (effectivePass) {
    try {
      await navigator.clipboard.writeText(effectivePass);
    } catch (e) {}
  }

  // Thử gọi Local Python Web Server (/api/open_anydesk) — ưu tiên 127.0.0.1 trước để tránh delay phân giải IPv6 ::1 trên Windows
  const localEndpoints = (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1")
    ? ["/api/open_anydesk"]
    : ["http://127.0.0.1:8080/api/open_anydesk", "http://localhost:8080/api/open_anydesk"];

  for (const ep of localEndpoints) {
    try {
      const ctrl = new AbortController();
      const tId = setTimeout(() => ctrl.abort(), 3500);
      const resp = await fetch(ep, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({ anydesk_id: cleanId, password: effectivePass }),
        signal: ctrl.signal
      });
      clearTimeout(tId);
      if (resp.ok) {
        const data = await resp.json();
        if (data.status === "ok") {
          showToast(`🚀 Đang mở AnyDesk ${cleanId} (Đã tự nạp mật khẩu)`);
          return;
        }
      }
    } catch (err) {
      // Máy đang xem chưa bật CHAY_WEB_QUAN_LY.bat -> thử endpoint tiếp theo hoặc fallback URI anydesk:
    }
  }

  showToast(`💻 Đang mở AnyDesk ${cleanId} (Đã chép mật khẩu vào Clipboard — bật CHAY_WEB_QUAN_LY.bat trên PC để tự đăng nhập!)`);
  window.location.href = `anydesk:${cleanId}`;
}

// ============================================================================
// BARCODE / SEARCH LOOKUP CARD & CAMERA SCANNER
// ============================================================================
function findExactScannedDevice(rawQuery, filteredList) {
  const qRaw = String(rawQuery || "").trim();
  if (!qRaw) return null;
  const qLower = qRaw.toLowerCase();
  const qDigits = normalizeAnydeskKey(qRaw);
  const qMac = normalizeMacKey(qRaw);

  const isExact = (d) => {
    if (!d) return false;
    const dAd = normalizeAnydeskKey(d.anydesk_id);
    const dMac = normalizeMacKey(d.mac);
    const dIot = String(d.iot_id || d.iot || "").trim().toLowerCase();
    const dIcs = String(d.mac_ics || "").trim().toLowerCase();
    if (qDigits && qDigits.length >= 6 && dAd === qDigits) return true;
    if (qMac && qMac.length >= 8 && dMac === qMac) return true;
    if (dIot && dIot === qLower) return true;
    if (dIcs && dIcs === qLower) return true;
    return false;
  };

  const list = Array.isArray(filteredList) ? filteredList : [];
  const inFiltered = list.find(isExact);
  if (inFiltered) return { device: inFiltered, hiddenByFilter: false };

  const inAll = state.devices.find(isExact);
  if (inAll) return { device: inAll, hiddenByFilter: true };

  if (list.length === 1 && qRaw.length >= 3) {
    return { device: list[0], hiddenByFilter: false };
  }
  return null;
}

function renderScanLookupBanner(q, filtered) {
  const banner = document.getElementById("scanLookupBanner");
  if (!banner) return;
  if (!q) {
    banner.hidden = true;
    banner.innerHTML = "";
    return;
  }

  const found = findExactScannedDevice(q, filtered);
  if (!found || !found.device) {
    banner.hidden = true;
    banner.innerHTML = "";
    return;
  }

  const d = found.device;
  const proj = String(d.project || "Kho thiết bị").trim();
  const noteText = String(d.notes || "").trim();
  const isErrProj = isErrorStyleProject(proj);
  const st = evaluateDeviceStatus(d);
  const badgeClass =
    st.tag === "online" ? "badge-online" :
    st.tag === "slow" ? "badge-slow" : "badge-offline";
  const canEdit = hasPermission("devices.edit");

  const safeMac = escapeHtml(d.mac || "");
  const safeAd = escapeHtml(d.anydesk_id || "Chưa có");
  const safeIot = escapeHtml(d.iot_id || d.iot || "—");
  const safeProj = escapeHtml(proj);
  const safeNote = escapeHtml(noteText);
  const safeQa = d.qa_date ? escapeHtml(formatQaDateVi(d.qa_date)) : "";

  banner.className = `scan-lookup-banner${isErrProj ? " is-error-box" : ""}`;
  banner.hidden = false;

  const noteBlockHtml = isErrProj && noteText
    ? `<div class="scan-lookup-note">⚠️ <strong>GHI CHÚ LỖI:</strong> ${safeNote}</div>`
    : noteText
      ? `<div class="scan-lookup-note">📝 <strong>Ghi chú:</strong> ${safeNote}</div>`
      : isErrProj
        ? `<div class="scan-lookup-note is-empty">⚠️ Box đang nằm ở dự án lỗi (chưa có ghi chú chi tiết).</div>`
        : `<div class="scan-lookup-note is-empty">📝 Ghi chú: Chưa có ghi chú.</div>`;

  const hiddenHintHtml = found.hiddenByFilter
    ? `<div class="scan-lookup-meta">ℹ️ Box này đang bị ẩn bởi bộ lọc dự án/trạng thái hiện tại — <button type="button" class="btn btn-outline btn-sm" style="padding:2px 8px; font-size:11.5px;" data-action="select-project" data-project="${safeProj}">Xem dự án ${safeProj}</button></div>`
    : "";

  const actionsHtml = [
    canEdit ? `<button type="button" class="btn btn-amber btn-sm" data-action="quick-assign" data-mac="${safeMac}">Chuyển dự án / Ghi chú</button>` : "",
    canEdit ? `<button type="button" class="btn btn-outline btn-sm" data-action="edit-iot" data-mac="${safeMac}" data-ad="${escapeHtml(d.anydesk_id || '')}" data-iot="${escapeHtml(d.iot_id || '')}">Sửa chi tiết</button>` : "",
    `<button type="button" class="btn btn-outline btn-sm" data-action="clear-search">Xóa tìm kiếm</button>`
  ].filter(Boolean).join("");

  banner.innerHTML = `
    <div class="scan-lookup-head">
      <div class="scan-lookup-title">
        <span class="mono">AnyDesk: ${safeAd}</span>
        <span class="badge badge-proj${isErrProj ? " badge-proj-err" : ""}">${safeProj}</span>
        <span class="badge ${badgeClass}">${escapeHtml(st.label)}</span>
      </div>
      <div class="scan-lookup-meta mono">IoT: ${safeIot} • MAC: ${safeMac}${safeQa ? ` • QA: ${safeQa}` : ""}</div>
    </div>
    ${hiddenHintHtml}
    ${noteBlockHtml}
    <div class="scan-lookup-actions">${actionsHtml}</div>
  `;
}

function clearSearchInput() {
  const searchEl = document.getElementById("txtSearch");
  if (searchEl) searchEl.value = "";
  const btnClear = document.getElementById("btnClearSearch");
  if (btnClear) btnClear.hidden = true;
  state.currentPage = 1;
  renderDeviceTable();
}

function extractScannedCode(rawText) {
  const trimmed = String(rawText || "").trim();
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      const param = u.searchParams.get("q") || u.searchParams.get("scan") || u.searchParams.get("code");
      if (param && param.trim()) return param.trim();
    } catch (e) {}
  }
  return trimmed;
}

function handleBarcodeScannedCode(rawCode, options = {}) {
  const code = extractScannedCode(rawCode);
  if (!code) return false;

  const selProj = document.getElementById("selFilterProject");
  if (selProj) selProj.value = "ALL";
  if (typeof setProjectFilter === "function") {
    try { setProjectFilter("ALL"); } catch (e) {}
  }
  const selSoft = document.getElementById("selFilterSoftware");
  if (selSoft) selSoft.value = "ALL";
  const selStat = document.getElementById("selFilterStatus");
  if (selStat) selStat.value = "ALL";

  const searchEl = document.getElementById("txtSearch");
  if (searchEl) searchEl.value = code;
  state.currentPage = 1;
  renderDeviceTable();

  if (!options.silentToast) {
    const found = findExactScannedDevice(code, state.filteredDevices);
    if (found && found.device) {
      const d = found.device;
      const proj = String(d.project || "Kho thiết bị").trim();
      const note = String(d.notes || "").trim();
      const label = d.anydesk_id || d.iot_id || d.mac;
      if (isErrorStyleProject(proj)) {
        showToast(`⚠️ Box ${label} (${proj})${note ? `: ${note}` : " — chưa có ghi chú lỗi"}`, true);
      } else if (note) {
        showToast(`📝 Box ${label} (${proj}): ${note}`);
      } else {
        showToast(`📦 Đã tìm thấy Box ${label} — Dự án: ${proj}`);
      }
    } else {
      showToast(`⚠️ Không tìm thấy Box khớp mã "${code}"`, true);
    }
  }
  return true;
}

// ============================================================================
// ASSIGN PROJECT MODAL
// ============================================================================
function onAssignProjectNameInput() {
  const projInput = document.getElementById("txtModalProjectName");
  const hintEl = document.getElementById("lblModalAssignNoteHint");
  if (!hintEl) return;
  const val = projInput ? projInput.value.trim() : "";
  hintEl.hidden = !isErrorStyleProject(val);
}

function appendAssignNoteTag(tagText, targetInputId = "txtModalAssignNotes") {
  const inputId = targetInputId || "txtModalAssignNotes";
  const noteEl = document.getElementById(inputId);
  if (!noteEl) return;
  const cleanTag = String(tagText || "").trim();
  if (!cleanTag) return;
  const parts = String(noteEl.value || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!parts.some((p) => p.toLowerCase() === cleanTag.toLowerCase())) {
    parts.push(cleanTag);
  }
  noteEl.value = parts.join(", ").slice(0, 500);
  if (inputId === "txtModalAssignNotes") {
    const clearEl = document.getElementById("chkModalAssignClearNotes");
    if (clearEl) clearEl.checked = false;
  }
  if (typeof noteEl.focus === "function") noteEl.focus();
}

function openAssignProjectModal() {
  if (!requirePermission("devices.edit")) return;
  if (state.selectedMacs.size === 0) {
    showToast("Vui lòng tick chọn ít nhất 1 thiết bị trong bảng!", true);
    return;
  }
  document.getElementById("lblModalAssignCount").textContent = `${state.selectedMacs.size} thiết bị`;
  const clearEl = document.getElementById("chkModalAssignClearNotes");
  if (clearEl) clearEl.checked = false;

  const noteEl = document.getElementById("txtModalAssignNotes");
  if (state.selectedMacs.size === 1) {
    const onlyMac = String(Array.from(state.selectedMacs)[0] || "").trim().toUpperCase();
    const dev = state.devices.find((d) => String(d.mac || "").trim().toUpperCase() === onlyMac);
    const curNote = dev ? String(dev.notes || "").trim() : "";
    if (noteEl) noteEl.value = curNote;
    state.assignModalSingleMode = true;
    state.assignModalInitialNote = curNote;
  } else {
    if (noteEl) noteEl.value = "";
    state.assignModalSingleMode = false;
    state.assignModalInitialNote = "";
  }
  onAssignProjectNameInput();
  document.getElementById("modalAssignProject").classList.add("open");
}

function quickAssignSingle(mac) {
  if (!requirePermission("devices.edit")) return;
  state.selectedMacs.clear();
  state.selectedMacs.add(mac);
  updateSelectedCounter();
  renderDeviceTable();
  openAssignProjectModal();
}

function openModal(modalId) {
  const el = document.getElementById(modalId);
  if (el) el.classList.add("open");
}

function closeModal(modalId) {
  if (modalId === "modalAddDevice" && state.isAddingDevice) {
    return; // Không cho đóng modal khi đang gửi dữ liệu lưu lên Sheet
  }
  const el = document.getElementById(modalId);
  if (el) el.classList.remove("open");
}

async function confirmAssignProject() {
  if (!requirePermission("devices.edit")) return;
  const projName = (document.getElementById("txtModalProjectName").value || "").trim();
  const software = document.getElementById("selModalSoftware").value;
  const noteEl = document.getElementById("txtModalAssignNotes");
  const noteVal = noteEl ? noteEl.value.trim().slice(0, 500) : "";
  const clearEl = document.getElementById("chkModalAssignClearNotes");
  let clearNotes = Boolean(
    (clearEl && clearEl.checked)
    || (state.assignModalSingleMode && state.assignModalInitialNote && !noteVal)
  );
  if (noteVal) clearNotes = false;

  if (!projName) {
    showToast("Vui lòng nhập tên Dự án!", true);
    return;
  }

  const macs = Array.from(state.selectedMacs);
  const macUpperSet = new Set(macs.map((m) => String(m || "").trim().toUpperCase()));
  // Ghi nhớ trạng thái & dự án cũ trước khi chuyển để tự động gỡ khỏi tab dự án cũ trên Google Sheet ngoài
  const moveSnapshots = macs.map(m => {
    const mUpper = String(m || "").trim().toUpperCase();
    const dev = state.devices.find(d => String(d.mac || "").trim().toUpperCase() === mUpper);
    return {
      mac: dev ? dev.mac : m,
      anydesk_id: dev ? (dev.anydesk_id || "") : "",
      iot_id: dev ? (dev.iot_id || dev.iot || "") : "",
      mac_ics: dev ? (dev.mac_ics || "") : "",
      project: projName,
      old_project: dev ? (dev.project || "") : ""
    };
  });

  closeModal("modalAssignProject");
  state.refreshSeq++;
  showToast(`⏳ Đang gán ${macs.length} thiết bị vào dự án '${projName}'...`);

  try {
    const res = await apiPost({
      action: "assign_project",
      project: projName,
      software: software,
      notes: noteVal,
      clear_notes: clearNotes,
      target_macs: macs
    });
    if (res && res.status === "ok") {
      state.devices.forEach((d) => {
        const dMac = String(d.mac || "").trim().toUpperCase();
        if (macUpperSet.has(dMac)) {
          d.project = projName;
          if (software) d.software = software;
          if (noteVal) d.notes = noteVal;
          else if (clearNotes) d.notes = "";
        }
      });
      moveSnapshots.forEach(snap => {
        markDeviceAsRecentlyAdded({ mac: snap.mac, anydesk_id: snap.anydesk_id }, { persist: false });
      });
      savePersistedRecentOrder();
      state.currentPage = 1;
      showToast(`✔ Đã cập nhật ${macs.length} thiết bị vào dự án '${projName}'${noteVal ? ` (Ghi chú: ${noteVal})` : ""}!`);
      if (projName && projName !== "ALL") {
        setProjectFilter(projName);
      }
      renderDeviceTable();

      // Tự động cập nhật sang Google Sheet ngoài (gỡ khỏi tab dự án cũ -> ghi sang tab dự án mới)
      if (moveSnapshots.length > 0) {
        const extSyncCall = isUsingSupabaseBackend()
          ? apiGasPost({ action: "sync_device_to_external_sheet", auto: true, devices: moveSnapshots })
          : apiPost({ action: "sync_device_to_external_sheet", auto: true, devices: moveSnapshots });
        extSyncCall.then(extRes => {
          if (!extRes || extRes.status !== "ok") return;
          const sCnt = Number(extRes.synced_count || 0);
          const rCnt = Number(extRes.removed_count || 0);
          if (rCnt > 0 && sCnt > 0) {
            showToast(`📋 Sheet ngoài: đã chuyển ${sCnt} box từ '${extRes.old_sheet_name || "tab cũ"}' → '${extRes.sheet_name || projName}'!`);
          } else if (sCnt > 0) {
            showToast(`📋 Sheet ngoài: đã cập nhật ${sCnt} box sang tab '${extRes.sheet_name || projName}'!`);
          } else if (rCnt > 0) {
            showToast(`📋 Sheet ngoài: đã gỡ ${rCnt} box khỏi tab cũ '${extRes.old_sheet_name || ""}'!`);
          }
        }).catch(() => {});
      }
    } else {
      showToast(`❌ Lỗi: ${(res && res.message) || "Không thể cập nhật dự án"}`, true);
    }
  } catch (err) {
    showToast(`❌ Lỗi kết nối khi gán dự án: ${err.message}`, true);
  }
}

// ============================================================================
// EDIT ANYDESK & IOT ID MODAL
// ============================================================================
function openEditIotModal(mac, anydeskId, currentIot) {
  if (!requirePermission("devices.edit")) return;
  const cleanAd = String(anydeskId || "").trim();
  const cleanMac = String(mac || "").trim();
  const cleanIot = (currentIot && currentIot !== "-") ? String(currentIot).trim() : "";

  document.getElementById("hidEditIotMac").value = cleanMac;
  document.getElementById("hidEditIotOldAnydesk").value = cleanAd;
  document.getElementById("txtEditAnydeskValue").value = cleanAd;
  document.getElementById("txtEditIotValue").value = cleanIot;

  const notesEl = document.getElementById("txtEditDeviceNotes");
  if (notesEl) {
    const cleanMacKey = normalizeMacKey(cleanMac);
    const cleanAdKey = normalizeAnydeskKey(cleanAd);
    const matched = state.devices.find((d) =>
      (cleanMacKey && !isPlaceholderMac(cleanMacKey) && normalizeMacKey(d.mac) === cleanMacKey)
      || (cleanAdKey && normalizeAnydeskKey(d.anydesk_id) === cleanAdKey)
      || (cleanMacKey && normalizeMacKey(d.mac) === cleanMacKey)
    );
    notesEl.value = matched ? String(matched.notes || "") : "";
  }

  const devTitle = cleanMac && !isPlaceholderMac(cleanMac)
    ? cleanMac
    : (cleanAd ? `Box (Chưa MAC - AnyDesk: ${cleanAd})` : "--");
  document.getElementById("lblEditIotDevice").textContent = devTitle;

  document.getElementById("modalEditIot").classList.add("open");

  setTimeout(() => {
    const anydeskInput = document.getElementById("txtEditAnydeskValue");
    const iotInput = document.getElementById("txtEditIotValue");
    if (!cleanAd) {
      anydeskInput.focus();
    } else {
      iotInput.focus();
      iotInput.select();
    }
  }, 100);
}

async function confirmSaveEditIot() {
  if (!requirePermission("devices.edit")) return;
  const mac = (document.getElementById("hidEditIotMac").value || "").trim();
  const oldAnydeskId = (document.getElementById("hidEditIotOldAnydesk").value || "").trim();
  const newAnydeskId = (document.getElementById("txtEditAnydeskValue").value || "").replace(/[\s\-]/g, "").trim();
  const newIot = (document.getElementById("txtEditIotValue").value || "").trim();
  const editNotesEl = document.getElementById("txtEditDeviceNotes");
  const hasEditNotes = Boolean(editNotesEl);
  const newNotes = hasEditNotes ? String(editNotesEl.value || "").trim().slice(0, 500) : "";

  if (!oldAnydeskId && !mac && !newAnydeskId) {
    showToast("Không tìm thấy thông tin thiết bị để lưu!", true);
    return;
  }

  if (newAnydeskId && !/^\d{8,11}$/.test(newAnydeskId)) {
    showToast("AnyDesk ID không hợp lệ (cần 9-10 chữ số)!", true);
    return;
  }

  const btn = document.getElementById("btnSaveEditIot");
  btn.disabled = true;
  btn.textContent = "⏳ Đang lưu...";
  state.refreshSeq++;

  // Ghi nhớ giá trị cũ trước khi lưu để cập nhật đè đúng dòng trên Google Sheet ngoài (tránh tạo dòng trùng!)
  const cleanOldAdBefore = normalizeAnydeskKey(oldAnydeskId);
  const cleanMacBefore = normalizeMacKey(mac);
  const prevDevSnapshot = state.devices.find(d => {
    const dAd = normalizeAnydeskKey(d.anydesk_id);
    const dMac = normalizeMacKey(d.mac);
    return (cleanMacBefore && !isPlaceholderMac(cleanMacBefore) && dMac === cleanMacBefore) ||
           (cleanOldAdBefore && dAd === cleanOldAdBefore) ||
           (cleanMacBefore && dMac === cleanMacBefore);
  });
  const oldIotBefore = prevDevSnapshot ? String(prevDevSnapshot.iot_id || prevDevSnapshot.iot || "").trim() : "";
  const prevProjBefore = prevDevSnapshot ? String(prevDevSnapshot.project || "Kho thiết bị").trim() : "Kho thiết bị";

  try {
    const editPayload = {
      action: "update_iot_id",
      mac: mac,
      old_anydesk_id: oldAnydeskId,
      anydesk_id: newAnydeskId,
      iot_id: newIot
    };
    if (hasEditNotes) {
      editPayload.notes = newNotes;
    }
    const res = await apiPost(editPayload);

    if (res && res.status === "ok") {
      const finalMac = normalizeMacKey(res.mac || (newAnydeskId && isPlaceholderMac(cleanMacBefore) ? ("CHUA_MAC_" + newAnydeskId) : cleanMacBefore));
      const finalAd = normalizeAnydeskKey(res.anydesk_id || newAnydeskId || cleanOldAdBefore);
      const deletedMac = normalizeMacKey(res.deleted_mac || "");
      const clearedMac = normalizeMacKey(res.cleared_mac || "");
      const finalProj = String(res.project || prevProjBefore || "Kho thiết bị").trim();

      // 1. Nếu backend đã gộp và xóa dòng chờ CHUA_MAC_ cũ -> gỡ ngay dòng cũ khỏi state.devices & selectedMacs
      if (deletedMac) {
        state.devices = state.devices.filter(d => normalizeMacKey(d.mac) !== deletedMac);
        Array.from(state.selectedMacs).forEach(selM => {
          if (normalizeMacKey(selM) === deletedMac) state.selectedMacs.delete(selM);
        });
      }

      // 2. Nếu backend đã chuyển IoT sang box thật khác và gỡ IoT khỏi box cũ -> cập nhật box cũ
      if (clearedMac) {
        state.devices.forEach(d => {
          if (normalizeMacKey(d.mac) === clearedMac) {
            d.iot_id = "";
            d.iot = "";
            if (res.cleared_project) d.project = res.cleared_project;
          }
        });
      }

      // 3. Cập nhật dòng đích (ưu tiên khớp đúng finalMac từ server, fallback về dòng vừa sửa)
      let updatedTarget = null;
      if (finalMac) {
        updatedTarget = state.devices.find(d => normalizeMacKey(d.mac) === finalMac) || null;
      }
      if (!updatedTarget) {
        updatedTarget = state.devices.find(d => {
          const dAd = normalizeAnydeskKey(d.anydesk_id);
          const dMac = normalizeMacKey(d.mac);
          if (cleanMacBefore && !isPlaceholderMac(cleanMacBefore) && dMac === cleanMacBefore) return true;
          if (cleanOldAdBefore && dAd === cleanOldAdBefore) return true;
          if (cleanMacBefore && dMac === cleanMacBefore) return true;
          return false;
        }) || null;
      }

      if (updatedTarget) {
        const oldTargetMac = String(updatedTarget.mac || "").trim();
        updatedTarget.iot_id = newIot;
        updatedTarget.iot = newIot;
        if (hasEditNotes) updatedTarget.notes = newNotes;
        if (res.qa_date) updatedTarget.qa_date = res.qa_date;
        if (finalProj) updatedTarget.project = finalProj;
        if (finalAd) updatedTarget.anydesk_id = finalAd;
        if (finalMac) {
          updatedTarget.mac = finalMac;
          if (oldTargetMac && normalizeMacKey(oldTargetMac) !== finalMac && state.selectedMacs.has(oldTargetMac)) {
            state.selectedMacs.delete(oldTargetMac);
            state.selectedMacs.add(finalMac);
          }
        }
      }

      state.devices = mergeDuplicateAnydeskRows(state.devices);
      state.refreshSeq++;
      markDeviceAsRecentlyAdded({
        mac: finalMac && !isPlaceholderMac(finalMac) ? finalMac : "",
        anydesk_id: finalAd
      });
      state.currentPage = 1;

      closeModal("modalEditIot");
      showToast(`✔ ${res.message || `Đã cập nhật thành công thiết bị ${finalAd || finalMac}!`}`);
      updateProjectFiltersAndPills();
      renderDeviceTable();

      // Tự động cập nhật ngay sang Google Sheet ngoài (khớp chính xác dòng cũ bằng old_anydesk_id / old_iot_id / mac)
      if (isUsingSupabaseBackend()) {
        const matchedDev = updatedTarget || state.devices.find(d =>
          (finalMac && normalizeMacKey(d.mac) === finalMac) ||
          (finalAd && normalizeAnydeskKey(d.anydesk_id) === finalAd)
        ) || prevDevSnapshot;
        const extPayload = {
          action: "sync_device_to_external_sheet",
          auto: true,
          mac: finalMac || (matchedDev && matchedDev.mac) || mac,
          anydesk_id: finalAd || cleanOldAdBefore,
          old_anydesk_id: cleanOldAdBefore,
          iot_id: newIot,
          old_iot_id: oldIotBefore,
          allow_clear_iot: true,
          mac_ics: (matchedDev && matchedDev.mac_ics) || "",
          project: finalProj
        };
        apiGasPost(extPayload).then(extRes => {
          if (extRes && extRes.status === "ok" && Number(extRes.synced_count || 0) > 0) {
            showToast(`📋 Sheet ngoài: đã cập nhật dòng ${extRes.last_row || "?"} (tab '${extRes.sheet_name || extPayload.project}')!`);
          }
        }).catch(() => {});
      }
    } else {
      showToast(`❌ Lỗi: ${(res && res.message) || "Không thể cập nhật thiết bị"}`, true);
    }
  } catch (err) {
    showToast(`❌ Lỗi kết nối: ${err.message}`, true);
  } finally {
    btn.disabled = false;
    btn.textContent = "✔ Lưu Thay Đổi";
  }
}

// ============================================================================
// ADD DEVICE MODAL (KEEP OPEN UNTIL CONFIRMED + INLINE FEEDBACK + AUTO RETRY)
// ============================================================================
function setAddDeviceFeedback(mode, message) {
  const box = document.getElementById("addDeviceFeedback");
  if (!box) return;
  if (!mode || !message) {
    box.hidden = true;
    box.textContent = "";
    box.className = "modal-feedback";
    return;
  }
  box.hidden = false;
  box.className = `modal-feedback is-${mode}`;
  box.setAttribute("role", mode === "error" ? "alert" : "status");
  box.textContent = message;
}

function setAddDeviceSavingState(isSaving, buttonText) {
  state.isAddingDevice = isSaving;
  const saveBtn = document.getElementById("btnConfirmAddDevice");
  const cancelBtn = document.getElementById("btnCancelAddDevice");
  const cmsBtn = document.getElementById("btnAddLookupCms");
  if (saveBtn) {
    saveBtn.disabled = isSaving;
    saveBtn.textContent = buttonText || (isSaving ? "⏳ Đang lưu lên Sheet..." : "➕ Lưu Thiết Bị");
  }
  if (cancelBtn) cancelBtn.disabled = isSaving;
  if (cmsBtn) cmsBtn.disabled = isSaving || !isCmsIotCheckEnabled();
}

function openAddDeviceModal() {
  if (!requirePermission("devices.edit")) return;
  if (state.isAddingDevice) return;
  document.getElementById("txtAddMac").value = "";
  document.getElementById("txtAddAnydesk").value = "";
  document.getElementById("txtAddIot").value = "";
  document.getElementById("txtAddIcs").value = "";
  document.getElementById("txtAddImei").value = "";
  document.getElementById("txtAddNotes").value = "";
  const adInput = document.getElementById("txtAddAnydesk");
  if (adInput) adInput.removeAttribute("aria-invalid");

  // Nếu đang lọc một Dự án cụ thể, tự điền sẵn tên Dự án đó khi ô Dự án đang là mặc định
  const curFilterProj = document.getElementById("selFilterProject") ? document.getElementById("selFilterProject").value : "ALL";
  const projInput = document.getElementById("txtAddProject");
  if (projInput && curFilterProj && curFilterProj !== "ALL" && (!projInput.value || projInput.value === "Kho thiết bị")) {
    projInput.value = curFilterProj;
  }

  const cmsRes = document.getElementById("lblAddCmsLookupResult");
  if (cmsRes) cmsRes.innerHTML = "";
  const hint = document.getElementById("lblAutoMacHint");
  if (hint) {
    hint.style.color = "var(--accent-cyan)";
    hint.textContent = "⚡ Chỉ cần nhập Mã AnyDesk & Mã IoT, hệ thống sẽ tự động lấy MAC thật ngay lần đầu Box kết nối!";
  }
  setAddDeviceFeedback(null, "");
  setAddDeviceSavingState(false, "➕ Lưu Thiết Bị");
  syncCmsIotUiAvailability();
  document.getElementById("modalAddDevice").classList.add("open");
  setTimeout(() => {
    if (adInput) adInput.focus();
  }, 60);
}

function onAddAnydeskInput(val) {
  const adInput = document.getElementById("txtAddAnydesk");
  if (adInput) adInput.removeAttribute("aria-invalid");
  const fb = document.getElementById("addDeviceFeedback");
  if (fb && fb.classList.contains("is-error")) {
    setAddDeviceFeedback(null, "");
  }

  const cleanAd = String(val || "").replace(/[\s\-\u200B-\u200D\uFEFF]/g, "").trim();
  const macInput = document.getElementById("txtAddMac");
  const hint = document.getElementById("lblAutoMacHint");
  if (!cleanAd) {
    if (hint) {
      hint.style.color = "var(--accent-cyan)";
      hint.textContent = "⚡ Chỉ cần nhập Mã AnyDesk & Mã IoT, hệ thống sẽ tự động lấy MAC thật ngay lần đầu Box kết nối!";
    }
    return;
  }

  const found = state.devices.find(d => {
    const dAd = String(d.anydesk_id || "").replace(/[\s\-\u200B-\u200D\uFEFF]/g, "").trim();
    return dAd === cleanAd && !isPlaceholderMac(d.mac);
  });

  if (found) {
    macInput.value = found.mac;
    if (!document.getElementById("txtAddIot").value && found.iot_id) {
      document.getElementById("txtAddIot").value = found.iot_id;
    }
    if (hint) {
      hint.style.color = "var(--accent-green)";
      hint.textContent = `✅ Đã tự động lấy MAC thật (${found.mac}) từ dữ liệu Box đã kết nối!`;
    }
  } else {
    if (hint) {
      hint.style.color = "var(--accent-cyan)";
      hint.textContent = "⚡ Không cần nhập MAC — Khi cài 00_AutoSetup.apk lên Box này, MAC thật sẽ tự động điền ngay lần đầu kết nối!";
    }
  }
}

function upsertDeviceIntoLocalState(deviceObj) {
  const newMac = String(deviceObj.mac || "").trim().replace(/[:\-]/g, "").toUpperCase();
  const newAd = String(deviceObj.anydesk_id || "").replace(/[\s\-\u200B-\u200D\uFEFF]/g, "").trim();
  let maxRawIdx = 0;
  let existingIdx = -1;

  state.devices.forEach((d, idx) => {
    if (typeof d._rawIndex === "number" && d._rawIndex > maxRawIdx) {
      maxRawIdx = d._rawIndex;
    }
    const dMac = String(d.mac || "").trim().replace(/[:\-]/g, "").toUpperCase();
    const dAd = String(d.anydesk_id || "").replace(/[\s\-\u200B-\u200D\uFEFF]/g, "").trim();
    if (existingIdx === -1) {
      if (newMac && !isPlaceholderMac(newMac) && dMac === newMac) {
        existingIdx = idx;
      } else if (newAd && dAd === newAd) {
        existingIdx = idx;
      }
    }
  });

  const merged = Object.assign(
    existingIdx >= 0 ? Object.assign({}, state.devices[existingIdx]) : {},
    {
      mac: newMac || (existingIdx >= 0 ? state.devices[existingIdx].mac : ""),
      anydesk_id: newAd || (existingIdx >= 0 ? state.devices[existingIdx].anydesk_id : ""),
      iot_id: deviceObj.iot_id !== undefined && deviceObj.iot_id !== "" ? deviceObj.iot_id : (existingIdx >= 0 ? state.devices[existingIdx].iot_id || "" : ""),
      project: deviceObj.project || (existingIdx >= 0 ? state.devices[existingIdx].project : "Kho thiết bị"),
      software: deviceObj.software || (existingIdx >= 0 ? state.devices[existingIdx].software : "Radio 3.6"),
      mac_ics: deviceObj.mac_ics || (existingIdx >= 0 ? state.devices[existingIdx].mac_ics || "" : ""),
      imei_sim: deviceObj.imei_sim || (existingIdx >= 0 ? state.devices[existingIdx].imei_sim || "" : ""),
      notes: deviceObj.notes || (existingIdx >= 0 ? state.devices[existingIdx].notes || "" : ""),
      qa_date: deviceObj.qa_date !== undefined && deviceObj.qa_date !== "" ? deviceObj.qa_date : (existingIdx >= 0 ? state.devices[existingIdx].qa_date || "" : ""),
      status: deviceObj.status || (existingIdx >= 0 ? state.devices[existingIdx].status : "offline"),
      last_seen: deviceObj.last_seen !== undefined && deviceObj.last_seen !== "" ? deviceObj.last_seen : (existingIdx >= 0 ? state.devices[existingIdx].last_seen || "" : ""),
      _rawIndex: maxRawIdx + 1
    }
  );

  if (existingIdx >= 0) {
    state.devices[existingIdx] = merged;
  } else {
    state.devices.push(merged);
  }
  return merged;
}

function handleAddDeviceSubmit(event) {
  if (event) event.preventDefault();
  confirmAddDevice();
}

async function confirmAddDevice() {
  if (!requirePermission("devices.edit")) return;
  if (state.isAddingDevice) return;

  const adInput = document.getElementById("txtAddAnydesk");
  let mac = (document.getElementById("txtAddMac").value || "").trim().replace(/[:\-]/g, "").toUpperCase();
  const adId = (adInput.value || "").replace(/[\s\-\u200B-\u200D\uFEFF]/g, "").trim();
  const iotId = (document.getElementById("txtAddIot").value || "").trim();
  const proj = (document.getElementById("txtAddProject").value || "Kho thiết bị").trim() || "Kho thiết bị";
  const soft = document.getElementById("selAddSoftware").value;
  const ics = (document.getElementById("txtAddIcs").value || "").trim();
  const imei = (document.getElementById("txtAddImei").value || "").trim();
  const notes = (document.getElementById("txtAddNotes").value || "").trim();

  if (!adId && !mac) {
    setAddDeviceFeedback("error", "❌ Vui lòng nhập Mã AnyDesk ID (hoặc Địa chỉ MAC) trước khi lưu!");
    if (adInput) {
      adInput.setAttribute("aria-invalid", "true");
      adInput.focus();
    }
    return;
  }
  if (adId && !/^\d{8,11}$/.test(adId)) {
    setAddDeviceFeedback("error", `❌ Mã AnyDesk ID "${adId}" không hợp lệ (cần 8–11 chữ số, không chứa chữ hoặc ký tự lạ)!`);
    if (adInput) {
      adInput.setAttribute("aria-invalid", "true");
      adInput.focus();
      adInput.select();
    }
    return;
  }

  // Ghi nhớ dự án cũ nếu Box này đã tồn tại trên hệ thống (để tự gỡ khỏi tab cũ trên Sheet ngoài khi đổi dự án)
  const existingPrevDevice = state.devices.find(d => {
    const dAd = String(d.anydesk_id || "").replace(/[\s\-\u200B-\u200D\uFEFF]/g, "").trim();
    const dMac = String(d.mac || "").trim().toUpperCase();
    return (adId && dAd === adId) || (mac && !isPlaceholderMac(mac) && dMac === mac.toUpperCase());
  });
  const existingPrevProj = existingPrevDevice ? String(existingPrevDevice.project || "").trim() : "";

  if (!mac && adId) {
    // Kiểm tra xem Box có mã AnyDesk này đã từng gửi MAC thật lên hệ thống chưa
    const existing = state.devices.find(d => {
      const dAd = String(d.anydesk_id || "").replace(/[\s\-\u200B-\u200D\uFEFF]/g, "").trim();
      return dAd === adId && !isPlaceholderMac(d.mac);
    });
    mac = existing ? existing.mac : `CHUA_MAC_${adId}`;
  }

  // GIỮ MODAL MỞ trong suốt quá trình gửi để người dùng luôn thấy trạng thái & không mất dữ liệu nếu lỗi
  setAddDeviceSavingState(true, "⏳ Đang lưu lên Sheet...");
  setAddDeviceFeedback("loading", `⏳ Đang lưu thiết bị AnyDesk ${adId || mac} lên Google Sheet... Vui lòng chờ vài giây.`);

  try {
    const res = await apiPostWithRetry({
      action: "register_device",
      mac: mac,
      anydesk_id: adId,
      iot_id: iotId,
      project: proj,
      software: soft,
      mac_ics: ics,
      imei_sim: imei,
      notes: notes,
      preserve_last_seen: true
    }, {
      maxAttempts: 3,
      baseDelayMs: 1500,
      timeoutMs: 35000,
      onRetry: (nextAttempt, maxAttempts, reason) => {
        setAddDeviceSavingState(true, `⏳ Đang thử lại (${nextAttempt}/${maxAttempts})...`);
        setAddDeviceFeedback(
          "loading",
          `⏳ ${reason} — Hệ thống đang tự động thử lưu lại (lần ${nextAttempt}/${maxAttempts})...`
        );
      }
    });

    if (res && res.status === "ok") {
      const confirmedMac = String(res.mac || mac || "").trim().toUpperCase();
      const confirmedAd = String(res.anydesk_id || adId || "").replace(/[\s\-\u200B-\u200D\uFEFF]/g, "").trim();
      const confirmedProj = String(res.project || proj || "Kho thiết bị").trim();
      const confirmedSoft = String(res.software || soft || "Radio 3.6").trim();
      const confirmedIot = res.iot_id !== undefined && res.iot_id !== "" ? String(res.iot_id).trim() : iotId;
      const confirmedIcs = res.mac_ics !== undefined && res.mac_ics !== "" ? String(res.mac_ics).trim() : ics;

      // Vô hiệu hóa mọi luồng refreshAllData() cũ đang chạy ngầm trước đó để không ghi đè mất Box vừa thêm
      state.refreshSeq++;

      markDeviceAsRecentlyAdded({
        mac: confirmedMac,
        oldMac: mac,
        anydesk_id: confirmedAd,
        old_anydesk_id: adId
      });

      const savedDevice = upsertDeviceIntoLocalState({
        mac: confirmedMac,
        anydesk_id: confirmedAd,
        iot_id: confirmedIot,
        project: confirmedProj,
        software: confirmedSoft,
        mac_ics: confirmedIcs,
        imei_sim: res.imei_sim || imei,
        notes: res.notes || notes,
        qa_date: res.qa_date || "",
        status: res.device_status || "offline",
        last_seen: res.last_seen || ""
      });

      // Nếu backend vừa ghi lượt QA mới vào QA_Logs -> cập nhật ngay vào state.qaLogs để KPI tăng tức thì
      if (res.qa_event && res.qa_event.action === "created" && res.qa_event.log_id) {
        state.qaLogs.push({
          log_id: res.qa_event.log_id,
          qa_date: res.qa_event.qa_date || res.qa_date || getCurrentVietnamDate(),
          qa_month: res.qa_event.qa_month || (res.qa_event.qa_date || getCurrentVietnamDate()).slice(0, 7),
          timestamp: new Date().toISOString(),
          anydesk_id: confirmedAd,
          mac: confirmedMac,
          iot_id: confirmedIot,
          project: confirmedProj,
          result: res.qa_event.result || (isErrorProjectName(confirmedProj) ? "ERROR" : "PASS"),
          qa_round: res.qa_event.qa_round || 1,
          source: "register_device",
          notes: res.notes || notes
        });
        state.qaLogsLoaded = true;
      }

      // Xóa bộ lọc đang che mất Box mới thêm (ô tìm kiếm, lọc trạng thái/phần mềm không khớp)
      const searchEl = document.getElementById("txtSearch");
      if (searchEl && searchEl.value.trim()) {
        searchEl.value = "";
      }
      const statusSel = document.getElementById("selFilterStatus");
      const savedStatusTag = evaluateDeviceStatus(savedDevice).tag;
      if (statusSel && statusSel.value !== "ALL" && statusSel.value !== savedStatusTag) {
        statusSel.value = "ALL";
      }
      const softSel = document.getElementById("selFilterSoftware");
      if (softSel && softSel.value !== "ALL" && !confirmedSoft.toLowerCase().includes(softSel.value.toLowerCase())) {
        softSel.value = "ALL";
      }

      // Cập nhật dropdown dự án TRƯỚC khi chọn filter (hỗ trợ cả Dự án mới tạo lần đầu)
      state.currentPage = 1;
      updateProjectFiltersAndPills();
      if (confirmedProj && confirmedProj !== "ALL") {
        const selProj = document.getElementById("selFilterProject");
        if (selProj) {
          selProj.value = confirmedProj;
        }
        updateProjectFiltersAndPills();
      }
      renderDeviceTable();

      const tableScroll = document.querySelector(".table-scroll");
      if (tableScroll) tableScroll.scrollTop = 0;

      // Chỉ đóng modal SAU KHI server đã xác nhận lưu thành công
      setAddDeviceSavingState(false, "➕ Lưu Thiết Bị");
      setAddDeviceFeedback(null, "");
      closeModal("modalAddDevice");

      const macLabel = confirmedMac && !isPlaceholderMac(confirmedMac)
        ? `MAC: <code>${escapeHtml(confirmedMac)}</code>`
        : "Sẽ tự điền MAC khi Box kết nối";
      const iotLabel = confirmedIot ? ` · IoT: <code>${escapeHtml(confirmedIot)}</code>` : "";
      const actionVerb = res.is_new === false ? "Đã cập nhật" : "Đã thêm mới";
      const extReasonWarn = (res.external_sync && res.external_sync.synced === false)
        ? formatExternalSheetSkipWarning(res.external_sync.reason)
        : "";
      const extWarn = res.external_sync && res.external_sync.error
        ? `<div style="margin-top:4px; color:var(--accent-amber);">⚠️ Lưu thành công, nhưng chưa đẩy được sang Sheet ngoài: ${escapeHtml(res.external_sync.error)}</div>`
        : (extReasonWarn ? `<div style="margin-top:4px; color:var(--accent-amber);">${escapeHtml(extReasonWarn)}</div>` : "");
      const qaRoundBadge = res.qa_event && res.qa_event.action === "created" && res.qa_event.qa_round >= 2
        ? ` <span class="badge badge-proj" style="margin-left:4px;">🔁 Đã cộng +1 lượt QA lại (Lần ${res.qa_event.qa_round})</span>`
        : "";

      showAddResultBanner(
        extWarn ? "warning" : "success",
        `<strong>✅ ${actionVerb} thành công Box AnyDesk <code>${escapeHtml(confirmedAd || confirmedMac)}</code></strong>${iotLabel} · Dự án: <strong>${escapeHtml(confirmedProj)}</strong> · ${macLabel}.${qaRoundBadge} <span style="opacity:0.9;">(Đang hiển thị ngay ở dòng #1 bên dưới)</span>${extWarn}`
      );
      const saveTarget = isUsingSupabaseBackend() ? "lên hệ thống" : "lên Google Sheet";
      showToast(`✔ ${actionVerb} AnyDesk ${confirmedAd || confirmedMac} (${confirmedProj}) ${saveTarget}!`);

      // Nếu đang dùng Supabase, tự động đẩy ngầm sang Google Sheet ngoài (nếu đã bật tự động)
      if (isUsingSupabaseBackend()) {
        apiGasPost({
          action: "sync_device_to_external_sheet",
          auto: true,
          mac: confirmedMac,
          anydesk_id: confirmedAd,
          iot_id: confirmedIot,
          mac_ics: confirmedIcs,
          project: confirmedProj,
          old_project: (existingPrevProj && existingPrevProj.toLowerCase() !== confirmedProj.toLowerCase()) ? existingPrevProj : ""
        }).then(extRes => {
          notifyExternalSheetSyncResult(extRes, confirmedProj);
        }).catch(err => {
          showToast(`⚠️ Đã lưu lên hệ thống nhưng không kết nối được Sheet ngoài: ${(err && err.message) || err}`, true);
        });
      }
    } else {
      const errMsg = (res && res.message) || "Google Sheet không trả về xác nhận lưu thành công.";
      setAddDeviceSavingState(false, "🔄 Thử Lưu Lại");
      setAddDeviceFeedback(
        "error",
        `❌ CHƯA LƯU ĐƯỢC THIẾT BỊ: ${errMsg} — Thông tin bạn nhập vẫn được giữ nguyên, hãy kiểm tra và bấm "🔄 Thử Lưu Lại".`
      );
    }
  } catch (err) {
    const errMsg = (err && err.message) || "Không thể kết nối máy chủ Google Sheet";
    setAddDeviceSavingState(false, "🔄 Thử Lưu Lại");
    setAddDeviceFeedback(
      "error",
      `❌ CHƯA XÁC NHẬN LƯU ĐƯỢC (đã tự động thử 3 lần): ${errMsg} — Dữ liệu vừa nhập vẫn còn nguyên, bạn có thể bấm "🔄 Thử Lưu Lại" ngay (an toàn, không bị trùng dòng).`
    );
  }
}

function openBulkImportOldProjectModal() {
  if (!requirePermission("devices.import")) return;
  document.getElementById("txtBulkOldProjectName").value = "";
  document.getElementById("txtBulkOldAnydeskList").value = "";
  document.getElementById("modalBulkImportOldProject").classList.add("open");
}

async function confirmBulkImportOldProject() {
  if (!requirePermission("devices.import")) return;
  const projName = document.getElementById("txtBulkOldProjectName").value.trim();
  const defaultSoft = document.getElementById("selBulkOldSoftware").value;
  const rawText = document.getElementById("txtBulkOldAnydeskList").value || "";

  if (!projName) {
    showToast("Vui lòng nhập Tên Dự Án (Tên Sheet mới cần tạo)!", true);
    return;
  }

  // Trích xuất tất cả các mã AnyDesk (8-11 chữ số) từ nội dung dán vào
  const lines = rawText.split(/[\r\n,;]+/);
  const adSet = new Set();
  lines.forEach(line => {
    const cleaned = line.replace(/[\s\-]/g, "").trim();
    if (/^\d{8,11}$/.test(cleaned)) {
      adSet.add(cleaned);
    } else {
      const m = line.match(/\b(\d[\d\s]{7,13}\d)\b/);
      if (m) {
        const digits = m[1].replace(/\s+/g, "");
        if (/^\d{8,11}$/.test(digits)) adSet.add(digits);
      }
    }
  });

  const adList = Array.from(adSet);
  if (adList.length === 0) {
    showToast("Không tìm thấy mã AnyDesk hợp lệ nào (8–11 chữ số) trong danh sách vừa dán!", true);
    return;
  }

  const btn = document.getElementById("btnConfirmBulkOld");
  btn.disabled = true;
  btn.textContent = `⏳ Đang tạo Sheet & nạp ${adList.length} mã AnyDesk...`;

  try {
    // Kiểm tra xem có mã AnyDesk nào đã có MAC thật trên hệ thống chưa để giữ nguyên MAC thật
    const existingByAd = {};
    state.devices.forEach(d => {
      const cleanAd = String(d.anydesk_id || "").replace(/[\s\-]/g, "").trim();
      if (cleanAd) existingByAd[cleanAd] = d;
    });

    const devicesPayload = adList.map(ad => {
      const ex = existingByAd[ad];
      const realMac = ex && ex.mac && !String(ex.mac).startsWith("CHUA_MAC_") ? ex.mac : `CHUA_MAC_${ad}`;
      const soft = ex && ex.software && ex.software !== "Chưa đồng bộ" ? ex.software : defaultSoft;
      return {
        mac: realMac,
        anydesk_id: ad,
        project: projName,
        software: soft,
        status: ex ? ex.status : "offline",
        last_seen: ex ? ex.last_seen : "",
        mac_ics: ex ? ex.mac_ics : ""
      };
    });

    const res = await apiPost({
      action: "batch_import_devices",
      devices: devicesPayload
    });

    if (res && res.status === "ok") {
      adList.forEach(ad => {
        const ex = existingByAd[ad];
        markDeviceAsRecentlyAdded({
          mac: ex && ex.mac ? ex.mac : "",
          anydesk_id: ad
        }, { persist: false });
      });
      savePersistedRecentOrder();
      closeModal("modalBulkImportOldProject");
      showToast(`✔ Đã tạo Sheet dự án "${projName}" với ${adList.length} mã AnyDesk!`);
      setProjectFilter(projName);
      await refreshAllData();
    } else {
      showToast(`❌ Lỗi nạp danh sách: ${(res && res.message) || "Không xác định"}`, true);
    }
  } catch (err) {
    showToast(`❌ Lỗi kết nối: ${err.message}`, true);
  } finally {
    btn.disabled = false;
    btn.textContent = "📥 Tạo Sheet Dự Án & Nạp Mã AnyDesk";
  }
}

// ============================================================================
// REMOTE DEPLOYMENT (STAGE 2) & TASKS QUEUE
// ============================================================================
function openQuickDeployModal() {
  if (!requirePermission("ota.deploy")) return;
  if (state.selectedMacs.size === 0) {
    showToast("Vui lòng tick chọn các thiết bị cần chốt dự án từ xa!", true);
    return;
  }
  switchTab("tab-deploy");
}

function syncSelectedMacsToDeployBox() {
  const macs = Array.from(state.selectedMacs);
  if (macs.length > 0) {
    document.getElementById("txtDeployTargetMacs").value = macs.join(", ");
  }
}

function fillOnlineMacsToDeploy() {
  const onlineMacs = state.devices
    .filter(d => evaluateDeviceStatus(d).tag === "online")
    .map(d => d.mac)
    .filter(Boolean);
  document.getElementById("txtDeployTargetMacs").value = onlineMacs.join(", ");
  showToast(`Đã điền ${onlineMacs.length} máy đang Online vào danh sách triển khai.`);
}

function renderTemplatesUI() {
  const sel = document.getElementById("selDeployTemplate");
  if (!sel) return;
  const prevVal = sel.value;
  sel.innerHTML = "";

  state.templates.forEach(t => {
    const opt = document.createElement("option");
    opt.value = t.template_name;
    opt.textContent = `${t.template_name} — ${t.description || ""}`;
    sel.appendChild(opt);
  });

  if (prevVal && state.templates.some(t => t.template_name === prevVal)) {
    sel.value = prevVal;
  }
  onDeployTemplateChange();

  // Render danh sách bên tab Builder
  const listEl = document.getElementById("templateListContainer");
  if (listEl) {
    listEl.innerHTML = state.templates.map(t => `
      <div class="template-card-item">
        <div class="template-card-meta">
          <div class="template-card-head">
            <span class="mono template-card-name">${escapeHtml(t.template_name)}</span>
            ${t._isBuiltInOnly ? '<span class="badge badge-soft">Mẫu sẵn · Chưa lưu Cloud</span>' : ""}
          </div>
          <div class="template-card-desc">${escapeHtml(t.description || "")}</div>
        </div>
        <button type="button" class="btn btn-outline btn-sm" data-action="load-template" data-template="${escapeHtml(t.template_name)}">
          ✏️ Sửa
        </button>
      </div>
    `).join("");
  }
}

function onDeployTemplateChange() {
  const selEl = document.getElementById("selDeployTemplate");
  if (!selEl) return;
  const selName = selEl.value;
  const tpl = state.templates.find(t => t.template_name === selName);
  if (tpl) {
    document.getElementById("lblTemplateDesc").textContent = tpl.description || "Không có mô tả";
    try {
      const parsed = JSON.parse(tpl.steps_json || "[]");
      document.getElementById("txtDeployStepsPreview").value = JSON.stringify(parsed, null, 2);
    } catch (e) {
      document.getElementById("txtDeployStepsPreview").value = tpl.steps_json || "[]";
    }
  }
}

async function executeRemoteDeploy() {
  if (!requirePermission("ota.deploy")) return;
  const tplName = document.getElementById("selDeployTemplate").value;
  const rawMacs = document.getElementById("txtDeployTargetMacs").value || "";
  const macList = rawMacs.split(/[\s,;]+/).map(s => s.trim()).filter(Boolean);

  if (!tplName) {
    showToast("Vui lòng chọn một kịch bản triển khai!", true);
    return;
  }
  if (macList.length === 0) {
    showToast("Vui lòng chọn hoặc nhập ít nhất 1 địa chỉ MAC mục tiêu!", true);
    return;
  }

  const tplObj = state.templates.find(t => t.template_name === tplName) || {};
  const btn = document.getElementById("btnExecuteDeploy");
  btn.disabled = true;
  btn.textContent = "⏳ Đang gửi lệnh lên Google Sheet...";

  try {
    let res = await apiPost({
      action: "create_task",
      template_name: tplName,
      target_macs: macList,
      steps_json: tplObj.steps_json || "[]",
      description: tplObj.description || ""
    });

    // Tự động lưu template nếu Sheet báo chưa có template
    if (res && res.status === "error" && String(res.message || "").toLowerCase().includes("template")) {
      await apiPost({
        action: "save_template",
        template_name: tplName,
        steps_json: tplObj.steps_json || "[]",
        description: tplObj.description || ""
      });
      res = await apiPost({
        action: "create_task",
        template_name: tplName,
        target_macs: macList
      });
    }

    if (res && res.status === "ok") {
      const ids = res.task_ids || [];
      showToast(`🎉 Đã tạo thành công ${ids.length} nhiệm vụ từ xa cho kịch bản '${tplName}'!`);
      loadTasksQueue();
      refreshAllData();
    } else {
      showToast(`❌ Lỗi tạo task: ${(res && res.message) || "Không xác định"}`, true);
    }
  } catch (err) {
    showToast(`❌ Lỗi kết nối: ${err.message}`, true);
  } finally {
    btn.disabled = false;
    btn.textContent = "🚀 PHÁT LỆNH TRIỂN KHAI LÊN CLOUD SHEET";
  }
}

async function loadTasksQueue() {
  const tbody = document.getElementById("tasksTableBody");
  try {
    const res = await apiGet({ action: "get_tasks" });
    const tasks = (res && Array.isArray(res.tasks)) ? res.tasks.slice().reverse() : [];
    state.tasks = tasks;

    if (tasks.length === 0) {
      tbody.innerHTML = `<tr><td colspan="5" style="text-align:center; padding:24px; color:var(--text-secondary);">Chưa có nhiệm vụ nào trên Sheet.</td></tr>`;
      return;
    }

    tbody.innerHTML = tasks.map(t => {
      const st = String(t.status || "").toLowerCase();
      const badge =
        st === "completed" ? "badge-online" :
        st === "claimed" || st === "pending" ? "badge-slow" : "badge-offline";
      return `
        <tr>
          <td class="mono">${escapeHtml(t.task_id || "")}</td>
          <td class="mono">${escapeHtml(t.target_mac || "")}</td>
          <td class="mono" style="color:var(--accent-cyan);">${escapeHtml(t.template_name || "")}</td>
          <td><span class="badge ${badge}">${escapeHtml(t.status || "")}</span></td>
          <td style="max-width:260px; overflow:hidden; text-overflow:ellipsis;" title="${escapeHtml(t.result || '')}">
            ${escapeHtml(t.result || "-")}
          </td>
        </tr>
      `;
    }).join("");
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="5" style="text-align:center; color:var(--accent-red);">Lỗi tải hàng đợi Task</td></tr>`;
  }
}

// ============================================================================
// TEMPLATE BUILDER
// ============================================================================
function loadTemplateIntoBuilder(tplName) {
  const tpl = state.templates.find(t => t.template_name === tplName);
  if (!tpl) return;
  document.getElementById("txtBuilderName").value = tpl.template_name;
  document.getElementById("txtBuilderDesc").value = tpl.description || "";
  try {
    document.getElementById("txtBuilderJson").value = JSON.stringify(JSON.parse(tpl.steps_json || "[]"), null, 2);
  } catch (e) {
    document.getElementById("txtBuilderJson").value = tpl.steps_json || "[]";
  }
  const wizardEl = document.getElementById("stage1AnydeskWizard");
  if (wizardEl && tplName === "reinstall_stage1_anydesk") {
    wizardEl.open = true;
  }
  showToast(`Đã nạp kịch bản '${tplName}' vào trình chỉnh sửa.`);
}

function addBuilderStep(actionType) {
  const editor = document.getElementById("txtBuilderJson");
  let steps = [];
  try {
    steps = JSON.parse(editor.value || "[]");
    if (!Array.isArray(steps)) steps = [];
  } catch (e) {
    steps = [];
  }

  const samples = {
    install_apk: { action: "install_apk", params: { file: "radio.apk" } },
    uninstall_pkg: { action: "uninstall_pkg", params: { package: "vn.phitn.app.radiostation" } },
    shell_cmd: { action: "shell_cmd", params: { cmd: "am force-stop vn.phitn.app.radiostation" } },
    start_app: { action: "start_app", params: { package: "com.app.ics_content_management" } },
    extract_ics_mac: { action: "extract_ics_mac", params: { package: "com.app.ics_content_management" } },
    report_field: { action: "report_field", params: { field: "software", value: "VNPT ICS" } },
    download_apk: { action: "download_apk", params: { url: "https://drive.usercontent.google.com/download?id=FILE_ID&export=download&confirm=t", save_as: "app.apk", sha256: "<DIEN_SHA256_APK_64_HEX>" } },
    grant_anydesk_perms: { action: "shell_cmd", params: { cmd: STAGE1_ANYDESK_PERMS_CMD } }
  };

  if (samples[actionType]) {
    steps.push(samples[actionType]);
    editor.value = JSON.stringify(steps, null, 2);
  }
}

async function saveCustomTemplate() {
  if (!requirePermission("templates.manage")) return;
  const name = (document.getElementById("txtBuilderName").value || "").trim();
  const desc = (document.getElementById("txtBuilderDesc").value || "").trim();
  const rawJson = (document.getElementById("txtBuilderJson").value || "").trim();

  if (!name) {
    showToast("Vui lòng nhập Tên kịch bản!", true);
    return;
  }
  try {
    JSON.parse(rawJson);
  } catch (e) {
    showToast("Nội dung JSON Steps không đúng cú pháp!", true);
    return;
  }

  showToast(`⏳ Đang lưu kịch bản '${name}' lên Google Sheet...`);
  try {
    const res = await apiPost({
      action: "save_template",
      template_name: name,
      steps_json: rawJson,
      description: desc
    });
    if (res && res.status === "ok") {
      showToast(`✔ Đã lưu kịch bản '${name}' thành công!`);
      refreshAllData();
    } else {
      showToast(`❌ Lỗi lưu kịch bản: ${(res && res.message) || ""}`, true);
    }
  } catch (err) {
    showToast(`❌ Lỗi kết nối: ${err.message}`, true);
  }
}

function readLocalFileAsText(file) {
  if (file && typeof file.text === "function") {
    return file.text();
  }
  return new Promise((resolve, reject) => {
    if (typeof FileReader === "undefined") {
      reject(new Error("Trình duyệt không hỗ trợ đọc file cục bộ."));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error || new Error("Lỗi đọc file."));
    reader.readAsText(file);
  });
}

function renderStage1ConfigStatus() {
  const statusEl = document.getElementById("lblStage1ConfigStatus");
  const clearBtn = document.getElementById("btnStage1ClearConfig");
  const cfg = state.stage1AnydeskConfigFiles || { serviceConf: "", systemConf: "", userConf: "", sharedPrefs: {} };
  const loadedNames = [];
  if (cfg.serviceConf) loadedNames.push("service.conf");
  if (cfg.systemConf) loadedNames.push("system.conf");
  if (cfg.userConf) loadedNames.push("user.conf");
  const xmlNames = Object.keys(cfg.sharedPrefs || {});
  xmlNames.forEach(n => loadedNames.push(`shared_prefs/${n}`));

  if (statusEl) {
    if (loadedNames.length > 0) {
      statusEl.textContent = `✔ Đã nạp ${loadedNames.length} file cấu hình (${loadedNames.join(", ")}) — đã tự lọc bỏ ID/cert thiết bị cũ.`;
      statusEl.classList.add("is-loaded");
    } else {
      statusEl.textContent = "Chưa nạp thư mục anydesk_config (bỏ qua bước ghi mật khẩu nếu để trống).";
      statusEl.classList.remove("is-loaded");
    }
  }
  if (clearBtn) {
    clearBtn.hidden = loadedNames.length === 0;
  }
}

async function handleStage1AnydeskFilesSelected(fileList) {
  const files = Array.from(fileList || []);
  if (files.length === 0) return;

  const nextCfg = {
    serviceConf: state.stage1AnydeskConfigFiles?.serviceConf || "",
    systemConf: state.stage1AnydeskConfigFiles?.systemConf || "",
    userConf: state.stage1AnydeskConfigFiles?.userConf || "",
    sharedPrefs: { ...(state.stage1AnydeskConfigFiles?.sharedPrefs || {}) }
  };

  let loadedCount = 0;
  let skippedLarge = 0;
  for (const file of files) {
    if (!file) continue;
    const rawName = String(file.name || "").trim();
    const lowerName = rawName.toLowerCase();
    const isConf = lowerName === "service.conf" || lowerName === "system.conf" || lowerName === "user.conf";
    const isSafeXml = /^[a-zA-Z0-9._-]+\.xml$/.test(rawName) && !rawName.includes("..");
    if (!isConf && !isSafeXml) continue;
    if (typeof file.size === "number" && file.size > 65536) {
      skippedLarge++;
      continue;
    }

    try {
      const content = await readLocalFileAsText(file);
      if (lowerName === "service.conf") {
        const cleaned = stripAnydeskIdentityLines(content);
        if (cleaned) { nextCfg.serviceConf = cleaned; loadedCount++; }
      } else if (lowerName === "system.conf") {
        const cleaned = stripAnydeskIdentityLines(content);
        if (cleaned) { nextCfg.systemConf = cleaned; loadedCount++; }
      } else if (lowerName === "user.conf") {
        const cleaned = stripAnydeskIdentityLines(content);
        if (cleaned) { nextCfg.userConf = cleaned; loadedCount++; }
      } else if (isSafeXml && content.trim()) {
        nextCfg.sharedPrefs[rawName] = content.replace(/\r\n?/g, "\n");
        loadedCount++;
      }
    } catch (e) {}
  }

  state.stage1AnydeskConfigFiles = nextCfg;
  renderStage1ConfigStatus();
  if (loadedCount > 0) {
    showToast(`✔ Đã nạp ${loadedCount} file cấu hình AnyDesk (đã tự bỏ ID/cert thiết bị cũ).`);
  } else if (skippedLarge > 0) {
    showToast("⚠️ File cấu hình vượt quá 64 KB đã bị bỏ qua.", true);
  } else {
    showToast("⚠️ Không tìm thấy file service.conf, system.conf, user.conf hoặc .xml hợp lệ.", true);
  }
}

function clearStage1AnydeskConfigFiles() {
  state.stage1AnydeskConfigFiles = { serviceConf: "", systemConf: "", userConf: "", sharedPrefs: {} };
  const folderInp = document.getElementById("inpStage1ConfigFolder");
  const filesInp = document.getElementById("inpStage1ConfigFiles");
  if (folderInp) folderInp.value = "";
  if (filesInp) filesInp.value = "";
  renderStage1ConfigStatus();
  const feedbackEl = document.getElementById("stage1WizardFeedback");
  if (feedbackEl) {
    feedbackEl.textContent = "Đã xóa cấu hình anydesk_config đã nạp.";
    feedbackEl.classList.remove("is-error");
  }
}

function applyStage1AnydeskWizard() {
  const anydeskInp = document.getElementById("txtStage1AnydeskUrl");
  const adcontrolInp = document.getElementById("txtStage1AdcontrolUrl");
  const feedbackEl = document.getElementById("stage1WizardFeedback");

  const rawAnydeskUrl = (anydeskInp ? anydeskInp.value : "").trim();
  const rawAdcontrolUrl = (adcontrolInp ? adcontrolInp.value : "").trim();

  if (anydeskInp) anydeskInp.removeAttribute("aria-invalid");
  if (adcontrolInp) adcontrolInp.removeAttribute("aria-invalid");

  const anydeskUrl = rawAnydeskUrl ? normalizeApkDownloadUrl(rawAnydeskUrl) : "";
  if (rawAnydeskUrl && !anydeskUrl) {
    if (anydeskInp) {
      anydeskInp.setAttribute("aria-invalid", "true");
      anydeskInp.focus();
    }
    if (feedbackEl) {
      feedbackEl.textContent = "❌ Link 02_anydesk.apk không hợp lệ (cần http:// hoặc https://).";
      feedbackEl.classList.add("is-error");
    }
    showToast("❌ Link 02_anydesk.apk không hợp lệ!", true);
    return;
  }

  const adcontrolUrl = rawAdcontrolUrl ? normalizeApkDownloadUrl(rawAdcontrolUrl) : "";
  if (rawAdcontrolUrl && !adcontrolUrl) {
    if (adcontrolInp) {
      adcontrolInp.setAttribute("aria-invalid", "true");
      adcontrolInp.focus();
    }
    if (feedbackEl) {
      feedbackEl.textContent = "❌ Link 03_adcontrol-aosp.apk không hợp lệ (cần http:// hoặc https://).";
      feedbackEl.classList.add("is-error");
    }
    showToast("❌ Link 03_adcontrol-aosp.apk không hợp lệ!", true);
    return;
  }

  const cfg = state.stage1AnydeskConfigFiles || { serviceConf: "", systemConf: "", userConf: "", sharedPrefs: {} };
  const steps = buildStage1AnydeskSteps({
    anydeskUrl,
    adcontrolUrl,
    configFiles: cfg
  });

  const parts = [];
  if (anydeskUrl || adcontrolUrl) {
    const apks = [];
    if (anydeskUrl) apks.push("AnyDesk");
    if (adcontrolUrl) apks.push("ADControl");
    parts.push(`Cài lại ${apks.join(" + ")}`);
  }
  const hasConfig = Boolean(cfg.serviceConf || cfg.systemConf || cfg.userConf || Object.keys(cfg.sharedPrefs || {}).length > 0);
  if (hasConfig) parts.push("Nạp mật khẩu");
  parts.push("Cấp quyền");

  const nameEl = document.getElementById("txtBuilderName");
  const descEl = document.getElementById("txtBuilderDesc");
  const jsonEl = document.getElementById("txtBuilderJson");
  if (nameEl) nameEl.value = "reinstall_stage1_anydesk";
  if (descEl) descEl.value = `GĐ1: ${parts.join(" + ")} (giữ nguyên mọi app & dự án)`;
  if (jsonEl) jsonEl.value = JSON.stringify(steps, null, 2);

  if (feedbackEl) {
    feedbackEl.textContent = `✔ Đã tạo JSON gồm ${steps.length} bước. Bấm "Lưu kịch bản lên Cloud" để lưu về Supabase.`;
    feedbackEl.classList.remove("is-error");
  }
  showToast("✔ Đã tạo JSON kịch bản GĐ1 — hãy bấm 'Lưu kịch bản lên Cloud'!");
}

// ============================================================================
// CLOUD SHEET SYNC & CSV EXPORT
// ============================================================================
async function syncSheetsOnCloud() {
  if (!requirePermission("settings.manage")) return;
  showToast("⏳ Đang yêu cầu Google Sheet tách các Sheet Dự Án & Sheet Final...");
  try {
    const res = await apiPost({ action: "sync_project_sheets" });
    if (res && res.status === "ok") {
      showToast(`✔ Đã tách & đồng bộ thành công ${res.total_devices || ""} thiết bị vào các Sheet Dự Án!`);
    } else {
      showToast("⚠️ Đã gửi yêu cầu đồng bộ Sheet.");
    }
  } catch (err) {
    showToast(`❌ Lỗi đồng bộ Sheet: ${err.message}`, true);
  }
}

function csvCell(val) {
  let s = String(val ?? "");
  if (/^[=+\-@\t\r]/.test(s)) {
    s = "'" + s;
  }
  return `"${s.replace(/"/g, '""')}"`;
}

function exportCurrentViewCsv() {
  if (!state.filteredDevices || state.filteredDevices.length === 0) {
    showToast("Không có dữ liệu để xuất!", true);
    return;
  }
  const headers = ["STT", "MAC", "AnyDesk_ID", "Ma_IoT", "Du_An", "Phan_Mem", "Ma_ICS", "IMEI_SIM", "Trang_Thai", "Lan_Cuoi_Online", "Bo_Nho_MB", "Ghi_Chu"];
  const rows = state.filteredDevices.map((d, i) => {
    const st = evaluateDeviceStatus(d);
    return [
      i + 1,
      csvCell(d.mac || ""),
      csvCell(d.anydesk_id || ""),
      csvCell(d.iot_id || ""),
      csvCell(d.project || ""),
      csvCell(d.software || ""),
      csvCell(d.mac_ics || ""),
      csvCell(d.imei_sim || ""),
      csvCell(st.tag),
      csvCell(d.last_seen || ""),
      csvCell(d.storage_mb || ""),
      csvCell(d.notes || "")
    ].join(",");
  });

  const csvContent = "\uFEFF" + headers.join(",") + "\n" + rows.join("\n");
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  const projFilter = document.getElementById("selFilterProject").value;
  const safeName = projFilter === "ALL" ? "Tat_Ca_Du_An" : projFilter.replace(/\s+/g, "_");
  a.href = url;
  a.download = `SGL_Danh_Sach_${safeName}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast(`📥 Đã xuất ${state.filteredDevices.length} thiết bị ra file CSV!`);
}

// ============================================================================
// REMOTE THERMAL PRINT (BROWSER BLUETOOTH HOST / SUPABASE QUEUE / FALLBACK)
// ============================================================================
async function waitForPrintJobs(jobIds, timeoutMs = 20000, pollIntervalMs = 700) {
  const ids = Array.isArray(jobIds) ? jobIds.filter(Boolean) : [];
  if (ids.length === 0) return { allFinished: true, jobs: [] };

  const deadline = Date.now() + timeoutMs;
  let lastJobs = [];
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, pollIntervalMs));
    try {
      const res = await apiPost({ action: "get_print_job_status", job_ids: ids }, { timeoutMs: 10000 });
      if (res && res.status === "ok" && Array.isArray(res.jobs)) {
        lastJobs = res.jobs;
        const stillPending = lastJobs.some(j => j.status === "pending" || j.status === "printing");
        if (lastJobs.length >= ids.length && !stillPending) {
          return { allFinished: true, jobs: lastJobs };
        }
      }
    } catch (err) {
      if (err && /UNAUTHORIZED/i.test(String(err.message || ""))) {
        throw err;
      }
    }
  }
  return { allFinished: false, jobs: lastJobs };
}

function openInputPromptModal(options = {}) {
  const title = String(options.title || "Nhập thông tin");
  const message = String(options.message || "");
  const placeholder = String(options.placeholder || "");
  const defaultValue = String(options.defaultValue || "");

  const modal = document.getElementById("modalInputPrompt");
  const form = document.getElementById("formModalInputPrompt");
  const titleEl = document.getElementById("modalInputPromptTitle");
  const msgEl = document.getElementById("modalInputPromptMessage");
  const inputEl = document.getElementById("txtModalInputPrompt");
  const okBtn = document.getElementById("btnModalInputPromptOk");
  const cancelBtn = document.getElementById("btnModalInputPromptCancel");
  const closeBtn = document.getElementById("btnModalInputPromptClose");

  if (!modal || !inputEl || !okBtn || !cancelBtn) {
    return Promise.resolve(typeof prompt === "function" ? prompt(message, defaultValue) : null);
  }

  return new Promise((resolve) => {
    let settled = false;
    if (titleEl) titleEl.textContent = title;
    if (msgEl) msgEl.textContent = message;
    inputEl.placeholder = placeholder;
    inputEl.value = defaultValue;
    modal.classList.add("open");

    const cleanup = () => {
      modal.classList.remove("open");
      if (form && typeof form.removeEventListener === "function") {
        form.removeEventListener("submit", onSubmit);
      }
      if (typeof okBtn.removeEventListener === "function") okBtn.removeEventListener("click", onOkClick);
      if (typeof cancelBtn.removeEventListener === "function") cancelBtn.removeEventListener("click", onCancel);
      if (closeBtn && typeof closeBtn.removeEventListener === "function") closeBtn.removeEventListener("click", onCancel);
      if (typeof modal.removeEventListener === "function") modal.removeEventListener("click", onBackdrop);
      if (typeof document.removeEventListener === "function") document.removeEventListener("keydown", onKeydown);
    };

    const finish = (val) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(val);
    };

    const onSubmit = (evt) => {
      if (evt && typeof evt.preventDefault === "function") evt.preventDefault();
      finish(inputEl.value);
    };
    const onOkClick = (evt) => {
      if (form) return;
      if (evt && typeof evt.preventDefault === "function") evt.preventDefault();
      finish(inputEl.value);
    };
    const onCancel = () => finish(null);
    const onBackdrop = (evt) => {
      if (evt && evt.target === modal) finish(null);
    };
    const onKeydown = (evt) => {
      if (evt && evt.key === "Escape") finish(null);
    };

    if (form && typeof form.addEventListener === "function") {
      form.addEventListener("submit", onSubmit);
    }
    if (typeof okBtn.addEventListener === "function") okBtn.addEventListener("click", onOkClick);
    if (typeof cancelBtn.addEventListener === "function") cancelBtn.addEventListener("click", onCancel);
    if (closeBtn && typeof closeBtn.addEventListener === "function") closeBtn.addEventListener("click", onCancel);
    if (typeof modal.addEventListener === "function") modal.addEventListener("click", onBackdrop);
    if (typeof document.addEventListener === "function") document.addEventListener("keydown", onKeydown);

    if (typeof setTimeout === "function") {
      setTimeout(() => {
        try {
          if (typeof inputEl.focus === "function") inputEl.focus();
          if (typeof inputEl.select === "function") inputEl.select();
        } catch (e) {}
      }, 20);
    }
  });
}

function isRunningInDesktopApp() {
  return Boolean(typeof window !== "undefined" && window.sglDesktop && window.sglDesktop.isDesktop);
}

function buildLocalRasterBase64(anydeskId, iotId, labelType = "box_15x40", densityOverride = null) {
  try {
    if (
      typeof SglD11Printer === "undefined"
      || typeof SglD11Printer.buildLabelPayload !== "function"
      || typeof document === "undefined"
      || typeof document.createElement !== "function"
      || typeof btoa !== "function"
    ) {
      return "";
    }
    const rawDensity = densityOverride !== null && densityOverride !== undefined
      ? densityOverride
      : ((state.browserPrintHost && state.browserPrintHost.density) || 3);
    const density = Math.max(1, Math.min(5, Math.round(Number(rawDensity) || 3)));
    const bytes = SglD11Printer.buildLabelPayload(anydeskId, iotId, { labelType, density });
    if (!bytes || !bytes.length) return "";
    let binary = "";
    for (let i = 0; i < bytes.length; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
  } catch (e) {
    return "";
  }
}

async function printViaDesktopUsbEndpoint(anydeskId, iotId, options = {}) {
  const sess = getStoredAuthSession();
  const labelType = options.labelType || "box_15x40";
  const density = options.density || (state.browserPrintHost && state.browserPrintHost.density) || 3;
  const rasterB64 = buildLocalRasterBase64(anydeskId, iotId, labelType, density);
  const bodyObj = {
    anydesk_id: String(anydeskId || "").trim(),
    iot_id: String(iotId || "").trim(),
    label_type: labelType,
    auth_token: (sess && sess.token) || ""
  };
  if (rasterB64) {
    bodyObj.raster_base64 = rasterB64;
  }
  const resp = await fetch("/api/print_label", {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify(bodyObj)
  });
  const result = await resp.json();
  if (!result || result.status !== "ok") {
    throw new Error((result && result.message) || "Không thể in qua cáp USB cục bộ");
  }
  return result;
}

function normalizePrintLabelTemplate(val) {
  const clean = String(val || "").trim().toLowerCase();
  if (clean === "anydesk_barcode" || clean === "box_15x40") return clean;
  return "auto";
}

function getPreferredPrintLabelTemplate() {
  const sel = typeof document !== "undefined" ? document.getElementById("selPrintLabelTemplate") : null;
  if (sel && sel.value) return normalizePrintLabelTemplate(sel.value);
  return normalizePrintLabelTemplate(state.printLabelTemplate);
}

function onPrintLabelTemplateChange(val) {
  const clean = normalizePrintLabelTemplate(val);
  state.printLabelTemplate = clean;
  try {
    localStorage.setItem("sgl_print_label_template", clean);
  } catch (e) {}
  const sel = typeof document !== "undefined" ? document.getElementById("selPrintLabelTemplate") : null;
  if (sel) sel.value = clean;
}

function syncPrintLabelTemplateSelect() {
  const clean = normalizePrintLabelTemplate(state.printLabelTemplate);
  state.printLabelTemplate = clean;
  const sel = typeof document !== "undefined" ? document.getElementById("selPrintLabelTemplate") : null;
  if (sel) sel.value = clean;
}

function hasValidIotValue(val) {
  const clean = String(val == null ? "" : val).trim();
  return Boolean(clean && clean !== "-" && clean !== "undefined" && clean !== "null");
}

function resolveBatchPrintItem(device) {
  const ad = String((device && device.anydesk_id) || "").trim();
  const rawIot = (device && (device.iot_id || device.iot)) || "";
  const validIot = hasValidIotValue(rawIot) ? String(rawIot).trim() : "";
  const mode = getPreferredPrintLabelTemplate();
  if (mode === "anydesk_barcode") {
    return { anydesk_id: ad, iot_id: "", label_type: "anydesk_barcode" };
  }
  if (mode === "box_15x40") {
    return { anydesk_id: ad, iot_id: validIot, label_type: "box_15x40" };
  }
  return validIot
    ? { anydesk_id: ad, iot_id: validIot, label_type: "box_15x40" }
    : { anydesk_id: ad, iot_id: "", label_type: "anydesk_barcode" };
}

function resolveEffectivePrintJobLabelType(labelType, iotId) {
  const clean = String(labelType || "box_15x40").trim().toLowerCase();
  if (clean === "iot_barcode") return "iot_barcode";
  if (clean === "anydesk_barcode" && hasValidIotValue(iotId)) return "iot_barcode";
  return clean || "box_15x40";
}

async function printIotBarcodeLabel(rawIotId) {
  if (!requirePermission("devices.print")) return false;
  const iotClean = String(rawIotId == null ? "" : rawIotId).trim();
  if (!hasValidIotValue(iotClean)) {
    showToast("❌ Vui lòng nhập Mã IoT hợp lệ để in tem mã vạch!", true);
    return false;
  }
  if (!/^[\x20-\x7E]{1,32}$/.test(iotClean)) {
    showToast("❌ Mã IoT chỉ hỗ trợ ký tự ASCII không dấu (1–32 ký tự) để tạo mã vạch Code 128.", true);
    return false;
  }
  return printDeviceLabel(iotClean, iotClean, { labelType: "iot_barcode", skipIotPrompt: true });
}

function printIotBarcodeFromInput(inputId) {
  const el = typeof document !== "undefined" ? document.getElementById(inputId) : null;
  return printIotBarcodeLabel(el ? el.value : "");
}

async function promptAndPrintIotBarcode() {
  if (!requirePermission("devices.print")) return false;
  const val = await openInputPromptModal({
    title: "In Tem Mã IoT + Mã Vạch",
    message: "Nhập Mã IoT cần in tem mã vạch Code 128 (VD: 10211, 9714, IOT-9988):",
    placeholder: "VD: 10211",
    defaultValue: ""
  });
  if (val === null) return false;
  return printIotBarcodeLabel(val);
}

async function printDeviceLabel(anydeskId, iotId, options = {}) {
  if (!requirePermission("devices.print")) return false;
  const mode = options.labelType || getPreferredPrintLabelTemplate();
  const adClean = String(anydeskId || "").trim();
  if (mode !== "iot_barcode" && (!adClean || adClean === "Chưa có")) {
    showToast("❌ Box chưa có AnyDesk ID để tạo mã vạch in!");
    return false;
  }

  let finalIot = hasValidIotValue(iotId) ? String(iotId).trim() : "";
  let resolvedLabelType = "box_15x40";

  if (mode === "iot_barcode") {
    resolvedLabelType = "iot_barcode";
    if (!finalIot) {
      showToast("❌ Thiếu Mã IoT để in tem mã vạch!", true);
      return false;
    }
  } else if (mode === "anydesk_barcode" || mode === "anydesk_only") {
    resolvedLabelType = mode;
    finalIot = "";
  } else if (mode === "auto" && !finalIot) {
    resolvedLabelType = "anydesk_barcode";
  } else {
    if (!finalIot && !options.skipIotPrompt) {
      const userVal = await openInputPromptModal({
        title: "Nhập Mã IoT Để In Tem",
        message: `Box AnyDesk: ${adClean} — Nhập Mã IoT để in tem chuẩn (AnyDesk + IoT), hoặc ĐỂ TRỐNG bấm Xác nhận để in mẫu chỉ AnyDesk + Mã vạch:`,
        placeholder: "VD: 11250 (để trống = chỉ AnyDesk + Mã vạch)",
        defaultValue: ""
      });
      if (userVal === null) return false;
      finalIot = userVal.trim();
      if (finalIot) {
        // Tự động lưu Mã IoT vừa nhập lên Cloud và đẩy sang Google Sheet ngoài
        apiPost({
          action: "update_iot_id",
          anydesk_id: adClean,
          iot_id: finalIot
        }).then(() => {
          let updatedDev = null;
          state.devices.forEach(d => {
            if (String(d.anydesk_id || "").replace(/[\s\-]/g, "") === adClean) {
              d.iot_id = finalIot;
              d.iot = finalIot;
              updatedDev = d;
            }
          });
          renderDeviceTable();
          if (isUsingSupabaseBackend() && updatedDev) {
            apiGasPost({
              action: "sync_device_to_external_sheet",
              auto: true,
              mac: updatedDev.mac || "",
              anydesk_id: adClean,
              iot_id: finalIot,
              mac_ics: updatedDev.mac_ics || "",
              project: updatedDev.project || "Kho thiết bị"
            }).catch(() => {});
          }
        }).catch(() => {});
      }
    }
    resolvedLabelType = finalIot ? "box_15x40" : (mode === "box_15x40" ? "box_15x40" : "anydesk_barcode");
  }

  const isIotOnlyBarcode = resolvedLabelType === "iot_barcode";
  const labelDesc = isIotOnlyBarcode
    ? "Mã IoT + Mã vạch"
    : (resolvedLabelType === "anydesk_barcode"
      ? "Chỉ AnyDesk + Mã vạch"
      : (resolvedLabelType === "anydesk_only" ? "Chỉ số AnyDesk" : `IoT: ${finalIot || "---"}`));
  const targetTitle = isIotOnlyBarcode ? `Mã IoT ${finalIot}` : `AnyDesk ${adClean}`;
  const targetShort = isIotOnlyBarcode ? `Mã IoT ${finalIot}` : `Box ${adClean}`;

  // ƯU TIÊN 1: Chính máy này đang làm Host máy in (Cáp USB Desktop hoặc Bluetooth trực tiếp)
  const hs = state.browserPrintHost;
  if (hs && hs.active && hs.transport === "local") {
    showToast(`⏳ Đang in trực tiếp qua cáp USB: ${targetTitle} (${labelDesc})...`);
    try {
      await printViaDesktopUsbEndpoint(adClean, finalIot, {
        labelType: resolvedLabelType,
        density: hs.density || 3
      });
      hs.printedCount += 1;
      renderBrowserPrintHostUI();
      showToast(`🖨️ In tem thành công cho ${targetShort} (Cáp USB trực tiếp)!`);
      return true;
    } catch (err) {
      const msg = (err && err.message) ? err.message : String(err);
      showToast(`❌ Lỗi máy in USB: ${msg}`, true);
      return false;
    }
  }
  if (hs && hs.active && typeof SglD11Printer !== "undefined" && SglD11Printer.isConnected()) {
    showToast(`⏳ Đang in trực tiếp qua Bluetooth: ${targetTitle} (${labelDesc})...`);
    try {
      await SglD11Printer.printLabel(adClean, finalIot, {
        labelType: resolvedLabelType,
        density: hs.density || 3
      });
      hs.printedCount += 1;
      renderBrowserPrintHostUI();
      showToast(`🖨️ In tem thành công cho ${targetShort} (Bluetooth trực tiếp)!`);
      return true;
    } catch (err) {
      const msg = (err && err.message) ? err.message : String(err);
      showToast(`❌ Lỗi máy in Bluetooth: ${msg}`, true);
      if (!SglD11Printer.isConnected()) {
        stopBrowserPrintHost(true, `Máy in Bluetooth mất kết nối (${msg})`);
      }
      return false;
    }
  }

  const isLocalPage = (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1");
  const sess = getStoredAuthSession();
  const printPayload = JSON.stringify({
    anydesk_id: adClean,
    iot_id: finalIot,
    label_type: resolvedLabelType,
    auth_token: sess?.token || ""
  });

  // ƯU TIÊN 1.5: Đang mở trực tiếp từ localhost (CHAY_WEB_QUAN_LY.bat hoặc Desktop App) -> ưu tiên USB cục bộ
  if (isLocalPage) {
    const localRasterB64 = buildLocalRasterBase64(adClean, finalIot, resolvedLabelType);
    const localBodyObj = {
      anydesk_id: adClean,
      iot_id: finalIot,
      label_type: resolvedLabelType,
      auth_token: sess?.token || ""
    };
    if (localRasterB64) {
      localBodyObj.raster_base64 = localRasterB64;
    }
    showToast(`⏳ Đang gửi lệnh in tem qua máy in USB cục bộ: ${targetTitle} (${labelDesc})...`);
    let noLocalUsbPrinter = false;
    try {
      const resp = await fetch("/api/print_label", {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify(localBodyObj)
      });
      const result = await resp.json();
      if (result.status === "ok") {
        showToast(`🖨️ In tem thành công cho ${targetShort}!`);
        return true;
      }
      if (result && result.code === "NO_LOCAL_USB_PRINTER") {
        noLocalUsbPrinter = true;
      } else {
        showToast(`❌ Lỗi máy in: ${result.message || "Không thể in"}`, true);
        return false;
      }
    } catch (err) {
      showToast(`❌ Không thể kết nối máy in cục bộ: ${err.message}`, true);
      return false;
    }
    if (!noLocalUsbPrinter) {
      return false;
    }
  }

  // ƯU TIÊN 2: Đẩy lệnh qua Supabase Print Queue tới Browser Host đang online
  // Tương thích ràng buộc CHECK hiện có của print_jobs (không cần chạy lại SQL migration)
  if (isUsingSupabaseBackend()) {
    try {
      const queueLabelType = isIotOnlyBarcode ? "anydesk_barcode" : resolvedLabelType;
      const qRes = await apiPost({
        action: "enqueue_print_job",
        anydesk_id: adClean,
        iot_id: finalIot,
        label_type: queueLabelType,
        require_online_host: true
      });
      if (qRes && qRes.code === "FORBIDDEN") {
        return false;
      }
      if (qRes && qRes.status === "ok" && qRes.job_id) {
        const hostObj = Array.isArray(qRes.online_hosts) && qRes.online_hosts[0];
        const hostLabel = (hostObj && (hostObj.host_name || hostObj.owner_username)) || "Host xưởng";
        showToast(`⏳ Đã gửi lệnh in lên Host (${hostLabel}) — đang chờ máy in...`);
        const waitRes = await waitForPrintJobs([qRes.job_id], 20000);
        const job = Array.isArray(waitRes.jobs) ? waitRes.jobs[0] : null;
        if (job && job.status === "done") {
          showToast(`🖨️ In tem thành công cho ${targetShort} (Host: ${job.claimed_by_user || hostLabel})!`);
          return true;
        }
        if (job && job.status === "failed") {
          showToast(`❌ Lỗi máy in từ Host: ${job.error_message || "Không thể in"}`, true);
          return false;
        }
        showToast("⚠️ Host máy in chưa phản hồi sau 20 giây. Vui lòng kiểm tra tab Host máy in.", true);
        return false;
      }
      const isUnsupported = qRes && qRes.status === "error" && /chưa hỗ trợ/i.test(String(qRes.message || ""));
      if (qRes && qRes.code && qRes.code !== "NO_PRINT_HOST") {
        showToast(`❌ ${(qRes && qRes.message) || "Không thể gửi lệnh in"}`, true);
        return false;
      }
      if (qRes && qRes.status === "error" && !qRes.code && !isUnsupported) {
        showToast(`❌ ${qRes.message || "Không thể gửi lệnh in"}`, true);
        return false;
      }
      // Nếu code === 'NO_PRINT_HOST' hoặc RPC chưa hỗ trợ -> rơi xuống fallback USB localhost:8080 / Cloudflare Tunnel
    } catch (err) {
      if (err && /UNAUTHORIZED/i.test(String(err.message || ""))) {
        throw err;
      }
      // Lỗi mạng tạm thời -> cho phép thử fallback local nếu đang chạy tại xưởng
    }
  }

  // ƯU TIÊN 3 (FALLBACK USB): Máy in USB qua web_server.py (127.0.0.1:8080 hoặc Cloudflare Tunnel)
  showToast(`⏳ Đang gửi lệnh in tem: ${targetTitle} (${labelDesc})...`);

  // Đang ở GitHub Pages: ưu tiên thử 127.0.0.1:8080 trước (timeout kết nối ngắn)
  try {
    const localCtrl = new AbortController();
    const localTimer = setTimeout(() => localCtrl.abort(), 4500);
    const localResp = await fetch("http://127.0.0.1:8080/api/print_label", {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: printPayload,
      signal: localCtrl.signal
    });
    clearTimeout(localTimer);
    if (localResp.ok) {
      const localResult = await localResp.json();
      if (localResult.status === "ok") {
        showToast(`🖨️ In tem thành công cho ${targetShort} (Máy in cục bộ)!`);
        return true;
      }
      showToast(`❌ Lỗi máy in: ${localResult.message || "Không thể in"}`, true);
      return false;
    }
  } catch (localErr) {
    // Máy đang thao tác không bật CHAY_WEB_QUAN_LY.bat -> chuyển sang in từ xa qua Cloudflare Tunnel
  }

  let targetServer = (state.printServerUrl || "").trim();
  if (!targetServer) {
    showToast("⚠️ Chưa có Host máy in nào đang online! Hãy mở 'Host Máy In Xưởng' để kết nối máy in Bluetooth hoặc dán link Cloudflare Tunnel.", true);
    if (hasPermission("devices.print_host")) {
      openPrinterHostModal();
    }
    return false;
  }
  targetServer = targetServer.replace(/\/+$/, "");

  const sendToRemotePrintServer = async (srvUrl) => {
    const resp = await fetch(`${srvUrl}/api/print_label`, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: printPayload
    });
    if (resp.ok === false) {
      let errMsg = `HTTP ${resp.status}`;
      try {
        const errJson = await resp.json();
        if (errJson && errJson.message) errMsg = errJson.message;
      } catch (_) {}
      const httpErr = new Error(errMsg);
      httpErr.status = resp.status;
      throw httpErr;
    }
    return resp.json();
  };

  try {
    const result = await sendToRemotePrintServer(targetServer);
    if (result.status === "ok") {
      showToast(`🖨️ In tem thành công cho ${targetShort}!`);
      return true;
    }
    showToast(`❌ Lỗi máy in: ${result.message || "Không thể in"}`, true);
    return false;
  } catch (err) {
    const canRetryCloud = !err.status || err.status >= 500;
    if (canRetryCloud) {
      const freshUrl = await fetchLatestCloudPrintServerUrl();
      if (freshUrl && freshUrl !== targetServer) {
        state.printServerUrl = freshUrl;
        localStorage.setItem("sgl_print_server_url", freshUrl);
        const inp = document.getElementById("txtPrintServerUrl");
        if (inp) inp.value = freshUrl;
        try {
          const retryRes = await sendToRemotePrintServer(freshUrl);
          if (retryRes.status === "ok") {
            showToast(`🖨️ In tem thành công cho ${targetShort} (Đã tự cập nhật link máy in mới)!`);
            return true;
          }
          showToast(`❌ Lỗi máy in: ${retryRes.message || "Không thể in"}`, true);
          return false;
        } catch (retryErr) {
          showToast(`❌ Không thể kết nối tới Máy in (${freshUrl}): ${retryErr.message}`, true);
          return false;
        }
      }
    }
    showToast(`❌ Không thể kết nối tới Máy in (${targetServer}): ${err.message}`, true);
    return false;
  }
}

async function fetchLatestCloudPrintServerUrl() {
  try {
    const res = await apiPost({ action: "get_templates" }, { timeoutMs: 10000 });
    if (res && res.status === "ok" && Array.isArray(res.templates)) {
      const tpl = res.templates.find(t => t.template_name === "sgl_printer_config");
      if (tpl && tpl.steps_json) {
        const parsed = JSON.parse(tpl.steps_json);
        const cloudUrl = parsed && parsed[0] && parsed[0].params && parsed[0].params.url;
        if (cloudUrl && /^https?:\/\//i.test(String(cloudUrl).trim())) {
          return String(cloudUrl).trim().replace(/\/+$/, "");
        }
      }
    }
  } catch (e) {}
  return "";
}

async function printSelectedDevices() {
  if (!requirePermission("devices.print")) return;
  if (!state.selectedMacs || state.selectedMacs.size === 0) {
    showToast("⚠️ Vui lòng tick chọn [X] ít nhất 1 box để in tem!");
    return;
  }

  const selectedList = state.devices.filter(d => state.selectedMacs.has(d.mac));
  if (selectedList.length === 0) return;

  if (!confirm(`Bạn có chắc chắn muốn in tem cho ${selectedList.length} box đã chọn qua máy in AiYin D11S?`)) {
    return;
  }

  const hs = state.browserPrintHost;
  const isLocalUsbHost = !!(hs && hs.active && hs.transport === "local");
  const isLocalBrowserHost = isLocalUsbHost || !!(hs && hs.active && typeof SglD11Printer !== "undefined" && SglD11Printer.isConnected());
  const isLocalPage = (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1");
  const isDesktopWithoutLocalUsb = Boolean(
    typeof window !== "undefined"
    && window.sglDesktop
    && window.sglDesktop.isDesktop
    && !(state.browserPrintHost && state.browserPrintHost.localUsbRunning)
  );
  const validItems = selectedList.filter(d => {
    const ad = String(d.anydesk_id || "").trim();
    return ad && ad !== "Chưa có";
  });

  if (!isLocalBrowserHost && (!isLocalPage || isDesktopWithoutLocalUsb) && isUsingSupabaseBackend() && validItems.length > 0) {
    try {
      const batchItems = validItems.slice(0, 100).map(resolveBatchPrintItem);
      const qRes = await apiPost({
        action: "enqueue_print_job",
        items: batchItems,
        require_online_host: true
      });
      if (qRes && qRes.code === "FORBIDDEN") return;
      if (qRes && qRes.status === "ok" && Array.isArray(qRes.job_ids) && qRes.job_ids.length > 0) {
        const hostObj = Array.isArray(qRes.online_hosts) && qRes.online_hosts[0];
        const hostLabel = (hostObj && (hostObj.host_name || hostObj.owner_username)) || "Host xưởng";
        showToast(`⏳ Đã gửi ${qRes.job_ids.length} lệnh in lên Host (${hostLabel}) — đang xử lý...`);

        const waitRes = await waitForPrintJobs(qRes.job_ids, Math.max(25000, qRes.job_ids.length * 4500));
        const doneAds = new Set();
        let failCount = 0;
        (waitRes.jobs || []).forEach(job => {
          if (job.status === "done") doneAds.add(normalizeAnydeskKey(job.anydesk_id));
          else if (job.status === "failed") failCount++;
        });

        let doneCount = 0;
        validItems.forEach(d => {
          if (doneAds.has(normalizeAnydeskKey(d.anydesk_id))) {
            doneCount++;
            if (d.mac) state.selectedMacs.delete(d.mac);
          }
        });

        const chkAll = document.getElementById("chkSelectAll");
        if (chkAll && state.selectedMacs.size === 0) chkAll.checked = false;
        updateSelectedCounter();
        renderDeviceTable();

        if (waitRes.allFinished) {
          showToast(
            failCount > 0
              ? `⚠️ Đã in xong ${doneCount} / ${validItems.length} box (${failCount} lỗi).`
              : `✅ Đã in thành công ${doneCount} / ${validItems.length} box qua Host (${hostLabel})!`,
            failCount > 0 && doneCount === 0
          );
        } else {
          showToast(`⏳ Đã in được ${doneCount} / ${validItems.length} box — các lệnh còn lại đang chờ Host.`);
        }
        return;
      }
      // Nếu NO_PRINT_HOST -> rơi xuống vòng lặp từng box (localhost:8080 / Cloudflare Tunnel)
    } catch (err) {
      if (err && /UNAUTHORIZED/i.test(String(err.message || ""))) {
        throw err;
      }
    }
  }

  let count = 0;
  for (const dev of selectedList) {
    const item = resolveBatchPrintItem(dev);
    if (item.anydesk_id && item.anydesk_id !== "Chưa có") {
      const ok = await printDeviceLabel(item.anydesk_id, item.iot_id, {
        labelType: item.label_type,
        skipIotPrompt: item.label_type === "anydesk_barcode"
      });
      if (ok) {
        count++;
        if (dev.mac) state.selectedMacs.delete(dev.mac);
      }
      // Delay nhỏ giữa các lệnh in
      await new Promise(r => setTimeout(r, isLocalBrowserHost ? 300 : 600));
    }
  }
  const chkAll = document.getElementById("chkSelectAll");
  if (chkAll && state.selectedMacs.size === 0) {
    chkAll.checked = false;
  }
  updateSelectedCounter();
  renderDeviceTable();
  showToast(`✅ Đã gửi lệnh in cho ${count} / ${selectedList.length} box!`);
}

// ============================================================================
// SETTINGS
// ============================================================================
function saveSettings() {
  if (!requirePermission("settings.manage")) return;

  state.webhookUrl = (document.getElementById("txtWebhookUrl").value || DEFAULT_WEBHOOK_URL).trim();
  state.sheetUrl = (document.getElementById("txtSheetUrl").value || DEFAULT_SHEET_URL).trim();
  state.adPass = (document.getElementById("txtDefaultAdPass").value || "").trim();

  if (isUsingSupabaseBackend() && state.adPass) {
    apiPost({
      action: "save_system_settings",
      default_ad_pass: state.adPass
    }).catch(() => {});
  }

  const printUrlInput = document.getElementById("txtPrintServerUrl");
  if (printUrlInput && hasPermission("devices.print_host")) {
    const nextPrintUrl = printUrlInput.value.trim().replace(/\/+$/, "");
    const prevPrintUrl = (state.printServerUrl || "").trim().replace(/\/+$/, "");
    state.printServerUrl = nextPrintUrl;
    if (nextPrintUrl) {
      localStorage.setItem("sgl_print_server_url", nextPrintUrl);
      if (nextPrintUrl !== prevPrintUrl) {
        apiPost({
          action: "save_template",
          template_name: "sgl_printer_config",
          steps_json: JSON.stringify([{ action: "printer_server", params: { url: nextPrintUrl } }]),
          description: "Cấu hình máy in nhãn nhiệt AiYin D11S từ xa (Cloudflare Tunnel)"
        }).then(res => {
          if (res && res.status === "ok") {
            showToast("☁️ Đã đồng bộ máy in lên Cloud cho tất cả người dùng!");
          }
        }).catch(err => console.warn("Lỗi đồng bộ printer template:", err));
      }
    } else {
      localStorage.removeItem("sgl_print_server_url");
    }
  }

  localStorage.setItem(SB_WEBHOOK_STORAGE_KEY, state.webhookUrl);
  localStorage.setItem("sgl_sheet_url", state.sheetUrl);
  if (state.adPass) {
    localStorage.setItem("sgl_ad_pass", state.adPass);
  } else {
    localStorage.removeItem("sgl_ad_pass");
  }
  updateTopBackendButton();

  showToast("✔ Đã lưu cấu hình hệ thống!");
  refreshAllData();
}

function useSupabaseBackend() {
  if (!requirePermission("settings.manage")) return;
  state.webhookUrl = DEFAULT_SUPABASE_WEBHOOK;
  localStorage.setItem(SB_WEBHOOK_STORAGE_KEY, state.webhookUrl);
  const inp = document.getElementById("txtWebhookUrl");
  if (inp) inp.value = state.webhookUrl;
  updateTopBackendButton();
  showToast("⚡ Đã chuyển sang Supabase Cloud (PostgreSQL 24/7)!");
  refreshAllData();
}

function useGoogleSheetBackend() {
  if (!requirePermission("settings.manage")) return;
  state.webhookUrl = DEFAULT_GAS_WEBHOOK_URL;
  localStorage.setItem(SB_WEBHOOK_STORAGE_KEY, state.webhookUrl);
  const inp = document.getElementById("txtWebhookUrl");
  if (inp) inp.value = state.webhookUrl;
  updateTopBackendButton();
  showToast("☁️ Đã chuyển tạm sang Google Apps Script Cloud!");
  refreshAllData();
}

function resetDefaultSettings() {
  if (!requirePermission("settings.manage")) return;
  localStorage.removeItem(SB_WEBHOOK_STORAGE_KEY);
  localStorage.removeItem("sgl_sheet_url");
  localStorage.removeItem("sgl_ad_pass");
  localStorage.removeItem("sgl_print_server_url");

  state.webhookUrl = DEFAULT_WEBHOOK_URL;
  state.sheetUrl = DEFAULT_SHEET_URL;
  state.adPass = "";
  state.printServerUrl = "";

  document.getElementById("txtWebhookUrl").value = state.webhookUrl;
  document.getElementById("txtSheetUrl").value = state.sheetUrl;
  document.getElementById("txtDefaultAdPass").value = state.adPass;
  if (document.getElementById("txtPrintServerUrl")) {
    document.getElementById("txtPrintServerUrl").value = "";
  }
  if (isUsingSupabaseBackend()) {
    syncCurrentUserSession();
  }
  updateTopBackendButton();

  showToast("🔄 Đã khôi phục cấu hình mặc định (Supabase Cloud)!");
  refreshAllData();
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

// ============================================================================
// AUTO-SYNC CLOUDFLARE TUNNEL TỪ MÁY CỤC BỘ LÊN CLOUD / GITHUB PAGES
// ============================================================================
async function autoSyncLocalTunnel(retryAttempt = 0) {
  if (!hasPermission("devices.print_host")) return;
  const sess = getStoredAuthSession();
  if (!sess) return;

  const baseCandidates = (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1")
    ? [window.location.origin]
    : ["http://127.0.0.1:8080", "http://localhost:8080"];

  for (const baseUrl of baseCandidates) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 2000);
      const infoResp = await fetch(`${baseUrl}/api/tunnel_info`, { signal: ctrl.signal });
      clearTimeout(timer);
      if (!infoResp.ok) continue;
      const info = await infoResp.json();

      // 1. Gửi token Host máy in cho server local lưu vào .sgl_local_token để lần sau bật .bat tự đẩy không cần mở trình duyệt
      const canManageTunnelToken = hasPermission("devices.print_host");
      if (canManageTunnelToken) {
        try {
          const tokResp = await fetch(`${baseUrl}/api/sync_admin_token`, {
            method: "POST",
            headers: { "Content-Type": "text/plain;charset=utf-8" },
            body: JSON.stringify({
              auth_token: sess.token || "",
              webhook_url: DEFAULT_GAS_WEBHOOK_URL
            })
          });
          if (tokResp.ok) {
            const tokData = await tokResp.json();
            if (tokData && tokData.status === "ok" && !state.localTokenSynced) {
              state.localTokenSynced = true;
              showToast("🔐 Đã liên kết máy xưởng — in trực tiếp & tự đồng bộ máy in đã sẵn sàng!");
            }
          }
        } catch (e) {}
      }

      // 2. Nếu máy cục bộ có link Cloudflare Tunnel mới -> cập nhật ngay trên Web & đẩy lên Cloud
      const localTunnel = String(info.tunnel_url || "").trim().replace(/\/+$/, "");
      if (localTunnel && localTunnel.startsWith("http") && localTunnel !== state.printServerUrl) {
        state.printServerUrl = localTunnel;
        localStorage.setItem("sgl_print_server_url", localTunnel);
        const txtInput = document.getElementById("txtPrintServerUrl");
        if (txtInput) txtInput.value = localTunnel;

        if (!info.cloud_synced && canManageTunnelToken) {
          await apiPost({
            action: "save_template",
            template_name: "sgl_printer_config",
            steps_json: JSON.stringify([{ action: "printer_server", params: { url: localTunnel } }]),
            description: "Cấu hình máy in nhãn nhiệt AiYin D11S từ xa (Cloudflare Tunnel - Auto Sync)"
          }).catch(() => {});
        }
        showToast(`⚡ Đã tự động cập nhật Cloudflare Tunnel mới: ${localTunnel}`);
      } else if (!localTunnel && retryAttempt < 3 && !(info.desktop_mode && !info.compat_server_running)) {
        // Cloudflare Tunnel có thể đang khởi động hoặc chờ hồi rate-limit 429 -> kiểm tra lại sau 20s
        setTimeout(() => autoSyncLocalTunnel(retryAttempt + 1), 20000);
      }
      return;
    } catch (e) {
      // Thử candidate tiếp theo hoặc bỏ qua im lặng nếu không có server local
    }
  }
}

async function refreshPrinterHostLocalStatus() {
  const statusEl = document.getElementById("lblModalPrinterLocalStatus");
  if (!statusEl) return;
  statusEl.textContent = "Đang kiểm tra localhost:8080...";
  const baseCandidates = (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1")
    ? [window.location.origin]
    : ["http://127.0.0.1:8080", "http://localhost:8080"];
  for (const baseUrl of baseCandidates) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 2000);
      const resp = await fetch(`${baseUrl}/api/tunnel_info`, { signal: ctrl.signal });
      clearTimeout(timer);
      if (!resp.ok) continue;
      const info = await resp.json();
      const tUrl = String(info.tunnel_url || "").trim();
      const isDesktopMode = Boolean(info && info.desktop_mode);
      const compatRunning = Boolean(info && info.compat_server_running);
      const localUsbAvail = isDesktopMode ? Boolean(info.local_usb_available) : true;
      if (tUrl) {
        statusEl.textContent = compatRunning
          ? `Đang chạy Máy chủ tích hợp (cổng 8080) • Tunnel: ${tUrl}`
          : `Đang chạy Tunnel: ${tUrl}`;
      } else if (compatRunning) {
        statusEl.textContent = "Đang chạy Máy chủ tích hợp (cổng 8080) — chưa có link Cloudflare Tunnel";
      } else if (isDesktopMode && localUsbAvail) {
        statusEl.textContent = "Desktop App — Máy in USB cục bộ đã sẵn sàng";
      } else if (isDesktopMode) {
        statusEl.textContent = "Desktop App — Không cắm máy in USB (tự động dùng Bluetooth / Cloud)";
      } else {
        statusEl.textContent = "Đang chạy máy in cục bộ (chưa có Cloudflare Tunnel)";
      }
      if (state.browserPrintHost) {
        state.browserPrintHost.localUsbRunning = localUsbAvail;
      }
      const usbDetails = document.getElementById("detailsUsbPrinterHost");
      if (usbDetails && (!isDesktopMode || tUrl || localUsbAvail || compatRunning)) usbDetails.open = true;
      renderBrowserPrintHostUI();
      return;
    } catch (e) {}
  }
  if (state.browserPrintHost) {
    state.browserPrintHost.localUsbRunning = false;
  }
  statusEl.textContent = "Không phát hiện server máy in cục bộ trên máy này";
  renderBrowserPrintHostUI();
}

function detectShortPlatform() {
  const ua = typeof navigator !== "undefined" ? String(navigator.userAgent || "") : "";
  if (/Android/i.test(ua)) return "Android";
  if (/Windows/i.test(ua)) return "Windows";
  if (/Mac OS|Macintosh/i.test(ua)) return "macOS";
  if (/Linux/i.test(ua)) return "Linux";
  return "Web";
}

function getDefaultBrowserHostName() {
  const hs = state.browserPrintHost;
  if (hs && hs.hostName) return hs.hostName;
  const userPart = (state.currentUser && (state.currentUser.full_name || state.currentUser.username)) || "Xưởng";
  return `${userPart} (${detectShortPlatform()})`;
}

async function requestPrintHostWakeLock() {
  const hs = state.browserPrintHost;
  if (!hs || !hs.active) return;
  try {
    if (typeof navigator !== "undefined" && navigator.wakeLock && typeof navigator.wakeLock.request === "function") {
      if (hs.wakeLock) return;
      hs.wakeLock = await navigator.wakeLock.request("screen");
      if (hs.wakeLock && typeof hs.wakeLock.addEventListener === "function") {
        hs.wakeLock.addEventListener("release", () => {
          hs.wakeLock = null;
        });
      }
    }
  } catch (e) {}
}

async function releasePrintHostWakeLock() {
  const hs = state.browserPrintHost;
  if (!hs || !hs.wakeLock) return;
  try {
    await hs.wakeLock.release();
  } catch (e) {}
  hs.wakeLock = null;
}

function bindPrintHostLifecycleEvents() {
  if (printHostUnloadBound) return;
  printHostUnloadBound = true;

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("pagehide", () => {
      const hs = state.browserPrintHost;
      if (!hs || !hs.active || !hs.hostId || !isUsingSupabaseBackend()) return;
      const sess = getStoredAuthSession();
      if (!sess || !sess.token) return;
      try {
        fetch(state.webhookUrl, {
          method: "POST",
          keepalive: true,
          headers: {
            "Content-Type": "application/json",
            "apikey": state.supabaseKey || DEFAULT_SUPABASE_PUBLISHABLE_KEY
          },
          body: JSON.stringify({
            payload: {
              action: "print_host_offline",
              host_id: hs.hostId,
              auth_token: sess.token
            }
          })
        }).catch(() => {});
      } catch (e) {}
    });
  }

  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && state.browserPrintHost && state.browserPrintHost.active) {
        requestPrintHostWakeLock();
        pollBrowserPrintHostTick(true);
      }
    });
  }
}

function getPrintJobStatusMeta(status) {
  const s = String(status || "").toLowerCase();
  if (s === "done") return { cls: "badge-online", text: "Đã in" };
  if (s === "printing") return { cls: "badge-busy", text: "Đang in" };
  if (s === "pending") return { cls: "badge-slow", text: "Chờ Host" };
  if (s === "cancelled") return { cls: "badge-offline", text: "Đã hủy" };
  return { cls: "badge-offline", text: "Lỗi" };
}

function renderBrowserPrintHostUI() {
  const hs = state.browserPrintHost;
  if (!hs) return;

  const sidePill = document.getElementById("badgeSidebarPrintHost");
  if (sidePill) sidePill.hidden = !hs.active;

  const sideBtn = document.getElementById("btnSidebarPrinterHost");
  if (sideBtn && sideBtn.classList) {
    sideBtn.classList.toggle("is-hosting", !!hs.active);
  }

  const stateBadge = document.getElementById("badgeBrowserHostState");
  if (stateBadge) {
    stateBadge.textContent = hs.active ? "Đang bật (LIVE)" : "Đang tắt";
    stateBadge.className = hs.active ? "badge badge-online" : "badge badge-offline";
  }

  const secHeading = document.getElementById("secBrowserHostHeading");
  const secDesc = document.getElementById("lblBrowserHostDesc");
  const isLocalUsbActive = !!(hs.active && hs.transport === "local");
  if (secHeading) {
    secHeading.textContent = isLocalUsbActive
      ? "Host Máy In Cáp USB Qua Cloud (Không Cần .bat)"
      : "Host Trực Tiếp Trên Trình Duyệt (Không Cần .bat)";
  }
  if (secDesc) {
    if (isLocalUsbActive) {
      secDesc.textContent = "Máy tính này đang dùng cáp USB trực tiếp (Spooler Windows) để nhận lệnh in từ mọi máy khác qua Supabase Cloud — không cần chạy .bat hay Cloudflare Tunnel.";
    } else {
      secDesc.innerHTML = 'Chọn máy in <strong>AiYin D11S</strong> đang kết nối Bluetooth với máy này (cổng <code>COM</code> hoặc <code>BLE</code>) để nhận lệnh in từ mọi máy khác qua Supabase Cloud.';
    }
  }

  const panelInactive = document.getElementById("panelBrowserHostInactive");
  const panelActive = document.getElementById("panelBrowserHostActive");
  if (panelInactive) panelInactive.hidden = !!hs.active;
  if (panelActive) panelActive.hidden = !hs.active;

  const detailsEl = document.getElementById("lblBrowserHostDetails");
  if (detailsEl && hs.active) {
    const modeLabel = hs.transport === "ble"
      ? "Bluetooth BLE"
      : hs.transport === "local"
        ? "Cáp USB (PC)"
        : "Bluetooth COM";
    detailsEl.textContent = `Máy in: ${hs.printerLabel || "AiYin D11S"} • Kết nối: ${modeLabel} • Đã in phiên này: ${hs.printedCount} tem`;
  }

  const inDesktop = isRunningInDesktopApp();
  const btnUsb = document.getElementById("btnStartUsbHost");
  if (btnUsb) {
    btnUsb.hidden = !inDesktop;
    btnUsb.disabled = false;
  }

  const hasPrinterMod = typeof SglD11Printer !== "undefined";
  const serialOk = hasPrinterMod && SglD11Printer.isSerialSupported();
  const bleOk = hasPrinterMod && SglD11Printer.isBleSupported();

  const btnSerial = document.getElementById("btnStartSerialHost");
  const btnBle = document.getElementById("btnStartBleHost");
  if (btnSerial) btnSerial.disabled = !serialOk;
  if (btnBle) btnBle.disabled = !bleOk;

  const panelDeskUsb = document.getElementById("panelDesktopUsbServer");
  const rowAutoUsbCloud = document.getElementById("rowAutoStartUsbCloudHost");
  if (rowAutoUsbCloud) {
    rowAutoUsbCloud.hidden = !inDesktop;
    const chkAutoUsbCloud = document.getElementById("chkAutoStartUsbCloudHost");
    if (chkAutoUsbCloud && inDesktop) {
      chkAutoUsbCloud.checked = getAutoStartUsbCloudHostPref();
    }
  }
  if (panelDeskUsb) {
    panelDeskUsb.hidden = !inDesktop;
    if (inDesktop) {
      const ds = hs.desktopUsbServer || null;
      const cs = (ds && ds.compat_server) || null;
      const csRunning = Boolean(cs && cs.running);
      const badgeEl = document.getElementById("badgeDesktopUsbServerState");
      if (badgeEl) {
        if (csRunning) {
          badgeEl.textContent = `Đang chạy (:${cs.port || 8080})`;
          badgeEl.className = "badge badge-online";
        } else if (cs && cs.external_running) {
          badgeEl.textContent = "Đang chạy (.bat ngoài)";
          badgeEl.className = "badge badge-busy";
        } else {
          badgeEl.textContent = "Đang tắt";
          badgeEl.className = "badge badge-offline";
        }
      }
      const usbStateEl = document.getElementById("lblDesktopUsbPrinterState");
      if (usbStateEl) {
        if (!ds) {
          usbStateEl.textContent = "Máy in USB: Đang kiểm tra...";
        } else if (ds.local_usb_available) {
          usbStateEl.textContent = `Máy in USB: 🟢 Đã phát hiện (${ds.printer_name || "AiYin_D11"})`;
        } else {
          usbStateEl.textContent = `Máy in USB: ⚪ Chưa cắm (${ds.printer_name || "AiYin_D11"})`;
        }
      }
      const tunEl = document.getElementById("lblDesktopTunnelState");
      if (tunEl) {
        if (cs && cs.tunnel_url) {
          const syncTag = cs.cloud_synced ? " • Đã đồng bộ Cloud" : " • Chưa đồng bộ Cloud";
          tunEl.textContent = `Cloudflare Tunnel: 🟢 ${cs.tunnel_url}${syncTag}`;
        } else if (cs && cs.tunnel_status === "starting") {
          tunEl.textContent = "Cloudflare Tunnel: ⏳ Đang tạo link HTTPS...";
        } else if (cs && cs.tunnel_status === "binary_missing" && cs.tunnel_enabled) {
          tunEl.textContent = "Cloudflare Tunnel: ℹ️ Không tìm thấy cloudflared (vẫn in qua Supabase Cloud bình thường)";
        } else if (cs && cs.tunnel_status === "retrying") {
          tunEl.textContent = `Cloudflare Tunnel: ⚠️ ${cs.last_error || "Đang thử kết nối lại..."}`;
        } else if (cs && cs.external_running && cs.external_tunnel_url) {
          tunEl.textContent = `Cloudflare Tunnel (.bat): 🟢 ${cs.external_tunnel_url}`;
        } else {
          tunEl.textContent = "Cloudflare Tunnel: Đang tắt (không cần dùng khi bật Host Cáp USB qua Supabase Cloud)";
        }
      }
      const btnStartSrv = document.getElementById("btnDesktopStartUsbServer");
      const btnStopSrv = document.getElementById("btnDesktopStopUsbServer");
      if (btnStartSrv) btnStartSrv.hidden = csRunning;
      if (btnStopSrv) btnStopSrv.hidden = !csRunning;

      const chkTun = document.getElementById("chkDesktopUsbEnableTunnel");
      if (chkTun && cs && typeof cs.enable_tunnel === "boolean") {
        chkTun.checked = cs.enable_tunnel;
      }
      const chkAuto = document.getElementById("chkDesktopAutoStartUsbServer");
      if (chkAuto && cs && typeof cs.auto_start === "boolean") {
        chkAuto.checked = cs.auto_start;
      }
    }
  }

  const compatBox = document.getElementById("boxBrowserHostCompatWarning");
  const compatTxt = document.getElementById("lblBrowserHostCompatText");
  if (compatBox && compatTxt) {
    if (hasPrinterMod && !serialOk && !bleOk && !inDesktop) {
      compatTxt.textContent = "Trình duyệt hiện tại không hỗ trợ Web Serial hoặc Web Bluetooth. Hãy mở trang Web bằng Chrome hoặc Microsoft Edge qua HTTPS (hoặc localhost).";
      compatBox.hidden = false;
    } else {
      compatBox.hidden = true;
    }
  }

  const summaryEl = document.getElementById("lblCloudPrintHostSummary");
  if (summaryEl) {
    const hasUsbTunnel = !!(state.printServerUrl && state.printServerUrl.trim());
    const hasUsbFallback = !!(hs.localUsbRunning || hasUsbTunnel);
    if (hs.active) {
      const hostKindLabel = hs.transport === "local" ? "Cáp USB" : "Bluetooth";
      summaryEl.textContent = `🟢 Máy này đang làm HOST ${hostKindLabel} (${hs.hostName || getDefaultBrowserHostName()})`;
    } else if (!isUsingSupabaseBackend()) {
      summaryEl.textContent = hasUsbFallback
        ? "🟢 Host USB / Google Sheet Bridge đang sẵn sàng"
        : "ℹ️ Đang dùng Google Sheet Bridge (hỗ trợ in Bluetooth trực tiếp hoặc Cloudflare Tunnel USB)";
    } else if (Array.isArray(hs.onlineHosts) && hs.onlineHosts.length > 0) {
      const names = hs.onlineHosts
        .map(h => `${h.host_name || h.owner_username || "Host"} (${h.transport === "ble" ? "BLE" : h.transport === "local" ? "USB/PC" : "COM"})`)
        .join(", ");
      summaryEl.textContent = `🟢 Host đang online: ${names}${hasUsbFallback ? " • Có dự phòng USB" : ""}`;
    } else if (hs.localUsbRunning) {
      summaryEl.textContent = "🟢 Host USB cục bộ (localhost:8080) đang hoạt động";
    } else if (hasUsbTunnel) {
      summaryEl.textContent = "🟢 Host USB từ xa (Cloudflare Tunnel) đang sẵn sàng";
    } else {
      summaryEl.textContent = "⚪ Chưa có Host máy in nào đang bật (Bluetooth hoặc USB)";
    }
  }

  const queueList = document.getElementById("listPrintQueueRecent");
  if (queueList) {
    if (!isUsingSupabaseBackend()) {
      queueList.innerHTML = `<div class="printer-queue-empty">Hàng đợi lệnh in Cloud chỉ hoạt động khi kết nối Supabase Backend.</div>`;
    } else if (!Array.isArray(hs.recentJobs) || hs.recentJobs.length === 0) {
      queueList.innerHTML = `<div class="printer-queue-empty">Chưa có lệnh in qua Cloud nào gần đây.</div>`;
    } else {
      queueList.innerHTML = hs.recentJobs.map(job => {
        const meta = getPrintJobStatusMeta(job.status);
        const adText = escapeHtml(job.anydesk_id || "---");
        const iotText = escapeHtml(job.iot_id || "---");
        const effType = resolveEffectivePrintJobLabelType(job.label_type, job.iot_id);
        const titleHtml = effType === "iot_barcode"
          ? `Mã IoT ${iotText !== "---" ? iotText : adText} <span style="font-weight:400;">(Mã IoT + Mã vạch)</span>`
          : `AnyDesk ${adText} <span style="font-weight:400;">${
            effType === "anydesk_barcode"
              ? "(Chỉ AnyDesk + Mã vạch)"
              : (effType === "anydesk_only" ? "(Chỉ số AnyDesk)" : `(IoT: ${iotText})`)
          }</span>`;
        const reqText = escapeHtml(job.requested_by || "Web");
        const hostUser = job.claimed_by_user ? ` • Host: ${escapeHtml(job.claimed_by_user)}` : "";
        const errText = job.error_message ? ` • Lỗi: ${escapeHtml(job.error_message)}` : "";
        return `
          <div class="printer-queue-item">
            <div class="printer-queue-item-meta">
              <div class="printer-queue-item-title mono">${titleHtml}</div>
              <div class="printer-queue-item-sub">Gửi bởi: ${reqText}${hostUser}${errText}</div>
            </div>
            <span class="badge ${meta.cls}">${meta.text}</span>
          </div>
        `;
      }).join("");
    }
  }
}

async function refreshCloudPrintHostStatus(includeRecentJobs = true) {
  if (!isUsingSupabaseBackend() || !getStoredAuthSession()) {
    renderBrowserPrintHostUI();
    return null;
  }
  try {
    const res = await apiPost({
      action: "get_print_host_status",
      include_recent_jobs: !!includeRecentJobs
    }, { timeoutMs: 10000 });
    if (res && res.status === "ok") {
      state.browserPrintHost.onlineHosts = Array.isArray(res.online_hosts) ? res.online_hosts : [];
      if (includeRecentJobs) {
        state.browserPrintHost.recentJobs = Array.isArray(res.recent_jobs) ? res.recent_jobs : [];
      }
      renderBrowserPrintHostUI();
      return res;
    }
  } catch (e) {}
  renderBrowserPrintHostUI();
  return null;
}

function stopPrintHostWorkerTicker() {
  const hs = state.browserPrintHost;
  if (!hs) return;
  if (hs.worker) {
    try {
      hs.worker.postMessage("stop");
      hs.worker.terminate();
    } catch (e) {}
    hs.worker = null;
  }
  if (hs.workerUrl && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
    try {
      URL.revokeObjectURL(hs.workerUrl);
    } catch (e) {}
    hs.workerUrl = "";
  }
}

function startPrintHostWorkerTicker() {
  stopPrintHostWorkerTicker();
  const hs = state.browserPrintHost;
  if (!hs || !hs.active) return;
  if (typeof Worker === "undefined" || typeof Blob === "undefined" || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
    return;
  }
  try {
    const workerCode = `let t=null;self.onmessage=e=>{if(e.data==='start'){if(t)clearInterval(t);t=setInterval(()=>self.postMessage('tick'),${PRINT_HOST_IDLE_POLL_MS});}else if(e.data==='stop'){if(t){clearInterval(t);t=null;}}};`;
    const blob = new Blob([workerCode], { type: "application/javascript" });
    const url = URL.createObjectURL(blob);
    const worker = new Worker(url);
    worker.onmessage = () => {
      if (!state.browserPrintHost || !state.browserPrintHost.active) {
        stopPrintHostWorkerTicker();
        return;
      }
      pollBrowserPrintHostTick();
    };
    worker.onerror = () => {
      stopPrintHostWorkerTicker();
    };
    hs.worker = worker;
    hs.workerUrl = url;
    worker.postMessage("start");
  } catch (e) {
    stopPrintHostWorkerTicker();
  }
}

async function pollBrowserPrintHostTick() {
  const hs = state.browserPrintHost;
  if (!hs || !hs.active) return;

  if (hs.pollTimer) {
    clearTimeout(hs.pollTimer);
    hs.pollTimer = null;
  }

  if (!isUsingSupabaseBackend() || !getStoredAuthSession()) {
    return;
  }

  if (hs.transport !== "local" && typeof SglD11Printer !== "undefined" && !SglD11Printer.isConnected()) {
    await stopBrowserPrintHost(true, "Kết nối Bluetooth tới máy in đã bị ngắt.");
    return;
  }

  if (hs.busy) {
    if (!hs.worker) {
      hs.pollTimer = setTimeout(() => pollBrowserPrintHostTick(), 1200);
    }
    return;
  }

  hs.busy = true;
  let nextDelayMs = PRINT_HOST_IDLE_POLL_MS;
  let hasMorePending = false;
  try {
    const hbRes = await apiPost({
      action: "print_host_heartbeat",
      host_id: hs.hostId,
      host_name: hs.hostName,
      transport: hs.transport,
      printer_label: hs.printerLabel,
      claim_next: true
    }, { timeoutMs: 12000 });

    if (!hs.active) return;

    if (hbRes && hbRes.status === "ok") {
      if (Array.isArray(hbRes.online_hosts)) {
        hs.onlineHosts = hbRes.online_hosts;
      }
      const job = hbRes.job;
      if (job && job.job_id) {
        try {
          const effType = resolveEffectivePrintJobLabelType(job.label_type, job.iot_id);
          const printTargetAd = effType === "iot_barcode" ? (job.iot_id || job.anydesk_id) : job.anydesk_id;
          if (hs.transport === "local") {
            await printViaDesktopUsbEndpoint(printTargetAd, job.iot_id || "", {
              labelType: effType,
              density: hs.density || 3
            });
          } else {
            await SglD11Printer.printLabel(printTargetAd, job.iot_id || "", {
              labelType: effType,
              density: hs.density || 3
            });
          }
          hs.printedCount += 1;
          await apiPost({
            action: "complete_print_job",
            job_id: job.job_id,
            host_id: hs.hostId,
            success: true
          }, { timeoutMs: 12000 }).catch(() => {});
          const doneLabel = effType === "iot_barcode"
            ? `tem Mã IoT ${job.iot_id || job.anydesk_id}`
            : `tem cho ${job.requested_by || "Web"}: AnyDesk ${job.anydesk_id}`;
          showToast(`🖨️ Đã in ${doneLabel}`);
          if (Number(hbRes.pending_count || 0) > 0) {
            hasMorePending = true;
          }
        } catch (printErr) {
          const msg = (printErr && printErr.message) ? printErr.message : String(printErr);
          await apiPost({
            action: "complete_print_job",
            job_id: job.job_id,
            host_id: hs.hostId,
            success: false,
            error_message: msg
          }, { timeoutMs: 12000 }).catch(() => {});
          showToast(`❌ Lỗi in lệnh ${job.anydesk_id}: ${msg}`, true);
          if (hs.transport !== "local" && typeof SglD11Printer !== "undefined" && !SglD11Printer.isConnected()) {
            await stopBrowserPrintHost(true, `Máy in Bluetooth vừa mất kết nối (${msg})`);
            return;
          }
        }
        renderBrowserPrintHostUI();
        const modalEl = document.getElementById("modalPrinterHost");
        if (modalEl && modalEl.classList && modalEl.classList.contains("open")) {
          refreshCloudPrintHostStatus(true);
        }
        lastPrintHostIdleSig = "";
      } else {
        const modalEl = document.getElementById("modalPrinterHost");
        const modalOpen = Boolean(modalEl && modalEl.classList && modalEl.classList.contains("open"));
        const hostsSig = `${hs.active}|${hs.printedCount}|${(hs.onlineHosts || []).map(h => `${h.host_id || h.host_name}:${h.transport}`).join(",")}`;
        if (modalOpen || hostsSig !== lastPrintHostIdleSig) {
          renderBrowserPrintHostUI();
          lastPrintHostIdleSig = hostsSig;
        }
      }
    } else if (hbRes && hbRes.code === "FORBIDDEN") {
      await stopBrowserPrintHost(true, hbRes.message || "Tài khoản không còn quyền Host máy in.");
      return;
    }
  } catch (err) {
    if (err && /UNAUTHORIZED/i.test(String(err.message || ""))) {
      return;
    }
    nextDelayMs = 6000;
  } finally {
    hs.busy = false;
    if (hs.active) {
      if (hasMorePending || !hs.worker) {
        hs.pollTimer = setTimeout(() => pollBrowserPrintHostTick(), hasMorePending ? 350 : nextDelayMs);
      }
    }
  }
}

function getAutoStartUsbCloudHostPref() {
  try {
    return localStorage.getItem(AUTO_START_USB_HOST_KEY) !== "0";
  } catch (e) {
    return true;
  }
}

function toggleAutoStartUsbCloudHost() {
  const chk = document.getElementById("chkAutoStartUsbCloudHost");
  const enabled = chk ? Boolean(chk.checked) : true;
  try {
    localStorage.setItem(AUTO_START_USB_HOST_KEY, enabled ? "1" : "0");
  } catch (e) {}
  showToast(enabled
    ? "✅ Đã bật tự động khởi chạy Host Cáp USB (Supabase Cloud) khi mở app."
    : "ℹ️ Đã tắt tự động khởi chạy Host Cáp USB khi mở app.");
  return enabled;
}

async function maybeAutoStartDesktopUsbCloudHost() {
  if (
    !isRunningInDesktopApp()
    || !isUsingSupabaseBackend()
    || !hasPermission("devices.print_host")
    || !getAutoStartUsbCloudHostPref()
    || !state.browserPrintHost
    || state.browserPrintHost.active
  ) {
    return false;
  }
  try {
    return await startBrowserPrintHost("local", { silentIfNoUsb: true });
  } catch (e) {
    return false;
  }
}

async function startBrowserPrintHost(mode = "serial", options = {}) {
  if (!requirePermission("devices.print_host")) return false;
  const silentIfNoUsb = Boolean(options && options.silentIfNoUsb);

  // Đọc input đồng bộ TRƯỚC khi mở hộp thoại trình duyệt để giữ nguyên user gesture
  const hostInput = document.getElementById("txtBrowserHostName");
  const densityEl = document.getElementById("selBrowserPrintDensity");
  const chkAllEl = document.getElementById("chkBleShowAllDevices");
  const chosenHostName = String((hostInput && hostInput.value) || "").trim() || getDefaultBrowserHostName();
  const chosenDensity = Math.max(1, Math.min(5, parseInt((densityEl && densityEl.value) || "3", 10) || 3));
  const acceptAllDevices = !!(chkAllEl && chkAllEl.checked);

  localStorage.setItem("sgl_printer_host_name", chosenHostName);
  localStorage.setItem("sgl_printer_density", String(chosenDensity));

  if (mode === "local") {
    if (!isRunningInDesktopApp()) {
      if (!silentIfNoUsb) {
        showToast("⚠️ Chế độ Host Cáp USB trực tiếp chỉ khả dụng trong App Desktop.", true);
      }
      return false;
    }
    const btnUsb = document.getElementById("btnStartUsbHost");
    if (btnUsb) btnUsb.disabled = true;
    try {
      const resp = await fetch(silentIfNoUsb ? "/api/desktop_info" : "/api/desktop_info?refresh_usb=1");
      const info = await resp.json();
      if (!info || info.status !== "ok" || !info.local_usb_available) {
        if (state.browserPrintHost) {
          state.browserPrintHost.desktopUsbServer = (info && info.status === "ok") ? info : state.browserPrintHost.desktopUsbServer;
          state.browserPrintHost.localUsbRunning = false;
        }
        renderBrowserPrintHostUI();
        if (!silentIfNoUsb) {
          showToast("⚠️ Chưa phát hiện máy in USB AiYin_D11 trên máy này. Hãy cắm cáp USB rồi thử lại.", true);
        }
        return false;
      }
      const hs = state.browserPrintHost;
      hs.active = true;
      hs.hostId = `usb_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      hs.hostName = chosenHostName;
      hs.transport = "local";
      hs.printerLabel = `${info.printer_name || "AiYin_D11"} (USB PC)`;
      hs.density = chosenDensity;
      hs.printedCount = 0;
      hs.busy = false;
      hs.localUsbRunning = true;
      hs.desktopUsbServer = info;

      bindPrintHostLifecycleEvents();
      requestPrintHostWakeLock();
      if (window.sglDesktop && typeof window.sglDesktop.setPrintHostActive === "function") {
        window.sglDesktop.setPrintHostActive(true);
      }
      renderBrowserPrintHostUI();
      showToast(`🖨️ Máy này đã bật Host Cáp USB (${hs.printerLabel})!`);

      if (isUsingSupabaseBackend()) {
        startPrintHostWorkerTicker();
        pollBrowserPrintHostTick();
      }
      return true;
    } catch (err) {
      renderBrowserPrintHostUI();
      showToast(`❌ Không thể kiểm tra máy in USB cục bộ: ${(err && err.message) || err}`, true);
      return false;
    }
  }

  if (typeof SglD11Printer === "undefined") {
    showToast("❌ Không tìm thấy module máy in SglD11Printer.", true);
    return false;
  }

  const btnSerial = document.getElementById("btnStartSerialHost");
  const btnBle = document.getElementById("btnStartBleHost");
  if (btnSerial) btnSerial.disabled = true;
  if (btnBle) btnBle.disabled = true;

  let connInfo = null;
  try {
    const onUnexpectedDisconnect = (reason) => {
      stopBrowserPrintHost(true, reason || "Máy in Bluetooth đã ngắt kết nối.");
    };
    connInfo = mode === "ble"
      ? await SglD11Printer.connectBle(onUnexpectedDisconnect, { acceptAllDevices })
      : await SglD11Printer.connectSerial(onUnexpectedDisconnect);
  } catch (err) {
    renderBrowserPrintHostUI();
    if (err && err.name === "NotFoundError") {
      showToast("ℹ️ Bạn đã hủy chọn thiết bị máy in Bluetooth.");
    } else {
      showToast(`❌ Không thể kết nối máy in: ${(err && err.message) || err}`, true);
    }
    return false;
  }

  const hs = state.browserPrintHost;
  hs.active = true;
  hs.hostId = `br_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  hs.hostName = chosenHostName;
  hs.transport = (connInfo && connInfo.transport) || mode;
  hs.printerLabel = (connInfo && connInfo.printerLabel) || "AiYin D11S";
  hs.density = chosenDensity;
  hs.printedCount = 0;
  hs.busy = false;

  bindPrintHostLifecycleEvents();
  requestPrintHostWakeLock();
  if (typeof window !== "undefined" && window.sglDesktop && typeof window.sglDesktop.setPrintHostActive === "function") {
    window.sglDesktop.setPrintHostActive(true);
  }
  renderBrowserPrintHostUI();
  showToast(`🖨️ Máy này đã bật Host máy in (${hs.printerLabel})!`);

  if (isUsingSupabaseBackend()) {
    startPrintHostWorkerTicker();
    pollBrowserPrintHostTick();
  }
  return true;
}

async function stopBrowserPrintHost(silent = false, reason = "") {
  const hs = state.browserPrintHost;
  if (!hs) return;

  const prevHostId = hs.hostId;
  const wasActive = hs.active;

  hs.active = false;
  hs.busy = false;
  stopPrintHostWorkerTicker();
  if (hs.pollTimer) {
    clearTimeout(hs.pollTimer);
    hs.pollTimer = null;
  }

  // Gửi báo offline ngay lập tức trước khi chờ giải phóng tài nguyên (tránh mất session nếu đang logout)
  if (wasActive && prevHostId && isUsingSupabaseBackend()) {
    const sess = getStoredAuthSession();
    if (sess && sess.token) {
      try {
        fetch(state.webhookUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "apikey": state.supabaseKey || DEFAULT_SUPABASE_PUBLISHABLE_KEY
          },
          body: JSON.stringify({
            payload: {
              action: "print_host_offline",
              host_id: prevHostId,
              auth_token: sess.token
            }
          })
        }).catch(() => {});
      } catch (e) {}
    }
  }

  hs.hostId = "";
  hs.transport = "";
  hs.printerLabel = "";
  lastPrintHostIdleSig = "";
  if (typeof window !== "undefined" && window.sglDesktop && typeof window.sglDesktop.setPrintHostActive === "function") {
    window.sglDesktop.setPrintHostActive(false);
  }
  renderBrowserPrintHostUI();

  await releasePrintHostWakeLock();
  if (typeof SglD11Printer !== "undefined") {
    try {
      await SglD11Printer.disconnect();
    } catch (e) {}
  }

  if (reason) {
    showToast(`⚠️ Đã tắt Host máy in: ${reason}`, true);
  } else if (!silent && wasActive) {
    showToast("🛑 Đã tắt Host máy in trình duyệt.");
  }
  if (!silent && isUsingSupabaseBackend() && getStoredAuthSession()) {
    refreshCloudPrintHostStatus(true);
  }
}

async function testBrowserPrintLabel() {
  if (!requirePermission("devices.print_host")) return false;
  const hs = state.browserPrintHost;
  const densityEl = document.getElementById("selBrowserPrintDensity");
  const chosenDensity = Math.max(1, Math.min(5, parseInt((densityEl && densityEl.value) || (hs && hs.density) || "3", 10) || 3));
  const useNoIotSample = getPreferredPrintLabelTemplate() === "anydesk_barcode";
  const sampleIot = useNoIotSample ? "" : "TEST";
  const sampleType = useNoIotSample ? "anydesk_barcode" : "box_15x40";
  if (hs && hs.active && hs.transport === "local") {
    hs.density = chosenDensity;
    localStorage.setItem("sgl_printer_density", String(chosenDensity));
    try {
      await printViaDesktopUsbEndpoint("123456789", sampleIot, { labelType: sampleType, density: chosenDensity });
      hs.printedCount += 1;
      renderBrowserPrintHostUI();
      showToast("🖨️ Đã bắn lệnh in thử 1 tem mẫu qua cáp USB!");
      return true;
    } catch (err) {
      showToast(`❌ Lỗi in thử USB: ${(err && err.message) || err}`, true);
      return false;
    }
  }
  if (!hs || !hs.active || typeof SglD11Printer === "undefined" || !SglD11Printer.isConnected()) {
    showToast("⚠️ Vui lòng kết nối máy in Bluetooth hoặc Cáp USB trước khi in thử.", true);
    return false;
  }
  hs.density = chosenDensity;
  localStorage.setItem("sgl_printer_density", String(chosenDensity));

  try {
    await SglD11Printer.printLabel("123456789", sampleIot, { labelType: sampleType, density: chosenDensity });
    hs.printedCount += 1;
    renderBrowserPrintHostUI();
    showToast("🖨️ Đã bắn lệnh in thử 1 tem mẫu sang AiYin D11S!");
    return true;
  } catch (err) {
    const msg = (err && err.message) ? err.message : String(err);
    showToast(`❌ Lỗi in thử: ${msg}`, true);
    if (!SglD11Printer.isConnected()) {
      stopBrowserPrintHost(true, `Máy in Bluetooth mất kết nối (${msg})`);
    }
    return false;
  }
}

async function refreshDesktopUsbServerStatus(forceUsb = false) {
  if (!isRunningInDesktopApp()) return null;
  try {
    const resp = await fetch(forceUsb ? "/api/desktop_info?refresh_usb=1" : "/api/desktop_info");
    if (!resp.ok) return null;
    const info = await resp.json();
    if (info && info.status === "ok" && state.browserPrintHost) {
      state.browserPrintHost.desktopUsbServer = info;
      state.browserPrintHost.localUsbRunning = Boolean(info.local_usb_available);
      const cs = info.compat_server || null;
      const tUrl = String((cs && cs.tunnel_url) || "").trim().replace(/\/+$/, "");
      if (tUrl && tUrl.startsWith("http") && tUrl !== state.printServerUrl) {
        state.printServerUrl = tUrl;
        localStorage.setItem("sgl_print_server_url", tUrl);
        const inp = document.getElementById("txtModalPrinterHostUrl");
        if (inp) inp.value = tUrl;
        const settingsInp = document.getElementById("txtPrintServerUrl");
        if (settingsInp) settingsInp.value = tUrl;
      }
      renderBrowserPrintHostUI();
      if (forceUsb) {
        showToast(info.local_usb_available
          ? `🟢 Đã phát hiện máy in USB (${info.printer_name || "AiYin_D11"})`
          : "⚪ Chưa phát hiện máy in USB cục bộ.");
      }
      return info;
    }
  } catch (e) {}
  return null;
}

async function startDesktopCompatUsbServer() {
  if (!requirePermission("devices.print_host") || !isRunningInDesktopApp()) return false;
  const chkTun = document.getElementById("chkDesktopUsbEnableTunnel");
  const enableTunnel = chkTun ? Boolean(chkTun.checked) : true;
  const btn = document.getElementById("btnDesktopStartUsbServer");
  if (btn) btn.disabled = true;
  try {
    const resp = await fetch("/api/usb_server_control", {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ action: "start", enable_tunnel: enableTunnel })
    });
    const res = await resp.json();
    if (state.browserPrintHost) {
      state.browserPrintHost.desktopUsbServer = res;
      state.browserPrintHost.localUsbRunning = Boolean(res.local_usb_available);
    }
    renderBrowserPrintHostUI();
    showToast(res.message || (res.status === "ok" ? "✅ Đã bật Máy chủ in cổng 8080!" : "❌ Không thể bật máy chủ"), res.status !== "ok");
    if (res.status === "ok" && enableTunnel) {
      setTimeout(() => refreshDesktopUsbServerStatus(false), 4000);
      setTimeout(() => refreshDesktopUsbServerStatus(false), 10000);
    }
    await refreshPrinterHostLocalStatus();
    return res.status === "ok";
  } catch (err) {
    showToast(`❌ Lỗi bật máy chủ cổng 8080: ${(err && err.message) || err}`, true);
    return false;
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function stopDesktopCompatUsbServer() {
  if (!requirePermission("devices.print_host") || !isRunningInDesktopApp()) return false;
  try {
    const resp = await fetch("/api/usb_server_control", {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ action: "stop" })
    });
    const res = await resp.json();
    if (state.browserPrintHost) {
      state.browserPrintHost.desktopUsbServer = res;
      state.browserPrintHost.localUsbRunning = Boolean(res.local_usb_available);
    }
    renderBrowserPrintHostUI();
    showToast("🛑 Đã tắt Máy chủ in cổng 8080 tích hợp.");
    await refreshPrinterHostLocalStatus();
    return true;
  } catch (err) {
    showToast(`❌ Lỗi tắt máy chủ cổng 8080: ${(err && err.message) || err}`, true);
    return false;
  }
}

async function toggleDesktopAutoStartUsbServer() {
  if (!isRunningInDesktopApp()) return false;
  const chkAuto = document.getElementById("chkDesktopAutoStartUsbServer");
  const chkTun = document.getElementById("chkDesktopUsbEnableTunnel");
  const autoStart = Boolean(chkAuto && chkAuto.checked);
  const enableTunnel = chkTun ? Boolean(chkTun.checked) : true;
  try {
    const resp = await fetch("/api/usb_server_control", {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({
        action: "set_auto_start",
        auto_start: autoStart,
        enable_tunnel: enableTunnel
      })
    });
    const res = await resp.json();
    if (state.browserPrintHost) {
      state.browserPrintHost.desktopUsbServer = res;
    }
    renderBrowserPrintHostUI();
    if (res && res.status === "ok") {
      showToast(res.message || "Đã lưu tùy chọn Máy chủ cổng 8080");
    }
    return Boolean(res && res.status === "ok");
  } catch (e) {
    return false;
  }
}

function openPrinterHostModal() {
  if (!requirePermission("devices.print_host")) return;
  const input = document.getElementById("txtModalPrinterHostUrl");
  if (input) input.value = state.printServerUrl || "";

  const hostNameInput = document.getElementById("txtBrowserHostName");
  if (hostNameInput && !hostNameInput.value) {
    hostNameInput.value = getDefaultBrowserHostName();
  }
  const densityEl = document.getElementById("selBrowserPrintDensity");
  if (densityEl && state.browserPrintHost) {
    densityEl.value = String(state.browserPrintHost.density || 3);
  }

  openModal("modalPrinterHost");
  renderBrowserPrintHostUI();
  refreshCloudPrintHostStatus(true);
  refreshPrinterHostLocalStatus();
  if (isRunningInDesktopApp()) {
    refreshDesktopUsbServerStatus(false);
  }
}

async function syncPrinterHostFromLocal() {
  if (!requirePermission("devices.print_host")) return;
  state.localTokenSynced = false;
  await autoSyncLocalTunnel(0);
  const input = document.getElementById("txtModalPrinterHostUrl");
  if (input) input.value = state.printServerUrl || "";
  await refreshPrinterHostLocalStatus();
  if (state.localTokenSynced || state.printServerUrl) {
    showToast("✅ Đã kiểm tra & đồng bộ thông tin Host máy in từ máy cục bộ!");
  } else {
    showToast("⚠️ Không tìm thấy tool Host máy in (localhost:8080) đang chạy trên máy này.", true);
  }
}

async function savePrinterHostUrl(event) {
  if (event && typeof event.preventDefault === "function") event.preventDefault();
  if (!requirePermission("devices.print_host")) return;
  const input = document.getElementById("txtModalPrinterHostUrl");
  const cleanUrl = String((input && input.value) || "").trim().replace(/\/+$/, "");
  if (!cleanUrl || (!cleanUrl.startsWith("http://") && !cleanUrl.startsWith("https://"))) {
    showToast("⚠️ Vui lòng nhập link máy in hợp lệ (bắt đầu bằng https:// hoặc http://)!", true);
    return;
  }

  const submitBtn = document.getElementById("btnSubmitPrinterHost");
  const origLabel = submitBtn ? submitBtn.textContent : "";
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = "⏳ Đang đồng bộ Cloud...";
  }
  try {
    const res = await apiPost({
      action: "save_template",
      template_name: "sgl_printer_config",
      steps_json: JSON.stringify([{ action: "printer_server", params: { url: cleanUrl } }]),
      description: "Cấu hình máy in nhãn nhiệt AiYin D11S từ xa (Cloudflare Tunnel)"
    });
    if (res && res.status === "ok") {
      state.printServerUrl = cleanUrl;
      localStorage.setItem("sgl_print_server_url", cleanUrl);
      const settingsInp = document.getElementById("txtPrintServerUrl");
      if (settingsInp) settingsInp.value = cleanUrl;
      showToast("☁️ Đã lưu & đồng bộ Host máy in lên Cloud!");
      closeModal("modalPrinterHost");
    } else {
      showToast(`❌ ${(res && res.message) || "Không thể lưu cấu hình Host máy in"}`, true);
    }
  } catch (err) {
    showToast(`❌ Lỗi đồng bộ Host máy in: ${err.message}`, true);
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = origLabel || "Lưu & Đồng Bộ Lên Cloud";
    }
  }
}

// ============================================================================
// EXTERNAL GOOGLE SHEET AUTO-SYNC CONFIG & MANUAL PUSH
// ============================================================================
function formatExternalSheetSkipWarning(reason) {
  const r = String(reason || "").trim();
  if (!r) return "";
  if (r === "missing_iot") {
    return "⚠️ Sheet ngoài: chưa tự đẩy vì Box chưa có Mã IoT (đang bật tùy chọn 'Chỉ tự động đẩy khi Box đã có Mã IoT' trong Cấu Hình).";
  }
  if (r === "no_writable_fields") {
    return "⚠️ Sheet ngoài: chưa ghi được dữ liệu nào khớp các cột đã cấu hình (kiểm tra lại Cột AnyDesk / MAC / IoT / ICS trong Cấu Hình).";
  }
  if (r.indexOf("sheet_not_found:") === 0) {
    const missingTab = r.slice("sheet_not_found:".length).trim();
    return `⚠️ Sheet ngoài: không tìm thấy tab '${missingTab}' trong file đích.`;
  }
  return "";
}

function notifyExternalSheetSyncResult(extRes, fallbackTabName = "") {
  if (!extRes) return;
  if (extRes.status === "ok") {
    const sCnt = Number(extRes.synced_count != null ? extRes.synced_count : (extRes.synced ? 1 : 0));
    const rCnt = Number(extRes.removed_count != null ? extRes.removed_count : (extRes.removed_from_old ? 1 : 0));
    const tab = extRes.sheet_name || fallbackTabName;
    const row = extRes.last_row || extRes.row || "?";
    if (sCnt > 0 && rCnt > 0) {
      showToast(`📋 Sheet ngoài: đã chuyển sang tab '${tab}' (dòng ${row})!`);
    } else if (sCnt > 0) {
      showToast(`📋 Sheet ngoài: đã ghi dòng ${row} (tab '${tab}')!`);
    } else if (rCnt > 0) {
      showToast(`📋 Sheet ngoài: đã gỡ khỏi tab cũ '${extRes.old_sheet_name || ""}'!`);
    } else {
      const warnText = formatExternalSheetSkipWarning(extRes.reason);
      if (warnText) showToast(warnText, true);
    }
  } else if (extRes.code !== "FORBIDDEN") {
    showToast(`⚠️ Chưa đẩy được sang Sheet ngoài: ${extRes.message || extRes.error || "Lỗi không xác định"}`, true);
  }
}

async function loadExternalSheetConfig() {
  const badge = document.getElementById("lblExtSheetStatus");
  try {
    const res = isUsingSupabaseBackend()
      ? await apiGasGet({ action: "get_external_sheet_config" })
      : await apiGet({ action: "get_external_sheet_config" });
    if (res && res.status === "ok" && res.config) {
      const c = res.config;
      const chk = document.getElementById("chkExtSheetEnabled");
      if (chk) chk.checked = !!c.enabled;
      if (document.getElementById("txtExtSheetUrl")) document.getElementById("txtExtSheetUrl").value = c.sheet_url || "";
      if (document.getElementById("txtExtSheetName")) document.getElementById("txtExtSheetName").value = c.sheet_name || "";
      if (document.getElementById("txtExtSheetStartRow")) document.getElementById("txtExtSheetStartRow").value = c.start_row || 2;
      if (document.getElementById("txtExtColAnydesk")) document.getElementById("txtExtColAnydesk").value = c.col_anydesk || "";
      if (document.getElementById("txtExtColMac")) document.getElementById("txtExtColMac").value = c.col_mac || "";
      if (document.getElementById("txtExtColIot")) document.getElementById("txtExtColIot").value = c.col_iot || "";
      if (document.getElementById("txtExtColIcs")) document.getElementById("txtExtColIcs").value = c.col_ics || "";
      if (document.getElementById("txtExtFilterProjects")) document.getElementById("txtExtFilterProjects").value = c.filter_projects || "";
      if (document.getElementById("chkExtRequireIot")) document.getElementById("chkExtRequireIot").checked = !!c.require_iot;

      if (badge) {
        if (c.enabled && c.spreadsheet_id) {
          const filterNote = c.filter_projects ? ` · Lọc: ${c.filter_projects}` : "";
          badge.className = "badge badge-online";
          badge.textContent = `🟢 Tự động (${c.sheet_name || "Theo Dự Án"}${filterNote})`;
        } else if (c.spreadsheet_id) {
          badge.className = "badge badge-slow";
          badge.textContent = `🟡 Thủ công (${c.sheet_name || "Theo Dự Án"})`;
        } else {
          badge.className = "badge badge-slow";
          badge.textContent = "⚪ Chưa cấu hình";
        }
      }
    }
  } catch (err) {
    if (badge) {
      badge.className = "badge badge-offline";
      badge.textContent = "⚠️ Chưa hỗ trợ trên Server";
    }
  }
}

async function saveExternalSheetConfig() {
  if (!requirePermission("settings.manage")) return;
  const btn = document.getElementById("btnSaveExtSheet");
  const enabled = !!(document.getElementById("chkExtSheetEnabled") && document.getElementById("chkExtSheetEnabled").checked);
  const sheet_url = (document.getElementById("txtExtSheetUrl").value || "").trim();
  const sheet_name = (document.getElementById("txtExtSheetName").value || "").trim();
  const start_row = parseInt(document.getElementById("txtExtSheetStartRow").value || "2", 10) || 2;
  const col_anydesk = (document.getElementById("txtExtColAnydesk").value || "").trim().toUpperCase();
  const col_mac = (document.getElementById("txtExtColMac").value || "").trim().toUpperCase();
  const col_iot = (document.getElementById("txtExtColIot").value || "").trim().toUpperCase();
  const col_ics = (document.getElementById("txtExtColIcs").value || "").trim().toUpperCase();
  const filter_projects = (document.getElementById("txtExtFilterProjects") ? document.getElementById("txtExtFilterProjects").value : "").trim();
  const require_iot = !!(document.getElementById("chkExtRequireIot") && document.getElementById("chkExtRequireIot").checked);

  if (btn) {
    btn.disabled = true;
    btn.textContent = "⏳ Đang kiểm tra quyền ghi Sheet...";
  }
  try {
    const payload = {
      action: "save_external_sheet_config",
      enabled,
      sheet_url,
      sheet_name,
      start_row,
      col_anydesk,
      col_mac,
      col_iot,
      col_ics,
      filter_projects,
      require_iot
    };
    const res = isUsingSupabaseBackend() ? await apiGasPost(payload) : await apiPost(payload);
    if (res && res.status === "ok") {
      showToast(`✔ ${res.message || "Đã lưu cấu hình Google Sheet ngoài!"}`);
      loadExternalSheetConfig();
    } else {
      showToast(`❌ ${(res && res.message) || "Không thể lưu cấu hình Sheet ngoài"}`, true);
    }
  } catch (err) {
    showToast(`❌ Lỗi kết nối: ${err.message}`, true);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "💾 Lưu & Kiểm Tra Quyền Sheet";
    }
  }
}

async function pushSelectedToExternalSheet() {
  if (!requirePermission("devices.import")) return;
  if (!state.selectedMacs || state.selectedMacs.size === 0) {
    showToast("⚠️ Vui lòng tick chọn [X] ít nhất 1 box để đẩy sang Google Sheet ngoài!", true);
    return;
  }
  const selected = state.devices
    .filter(d => state.selectedMacs.has(d.mac))
    .slice(0, 50)
    .map(d => ({
      mac: d.mac || "",
      anydesk_id: d.anydesk_id || "",
      iot_id: d.iot_id || d.iot || "",
      mac_ics: d.mac_ics || "",
      project: d.project || ""
    }));

  if (selected.length === 0) return;
  showToast(`⏳ Đang đồng bộ ${selected.length} box sang Google Sheet ngoài...`);

  try {
    const payload = {
      action: "sync_device_to_external_sheet",
      devices: selected
    };
    const res = isUsingSupabaseBackend() ? await apiGasPost(payload) : await apiPost(payload);
    if (res && res.status === "ok") {
      showToast(`✅ ${res.message || "Đã đồng bộ xong!"}`);
    } else {
      showToast(`❌ ${(res && res.message) || "Không thể đồng bộ Sheet ngoài"}`, true);
    }
  } catch (err) {
    showToast(`❌ Lỗi đồng bộ Sheet ngoài: ${err.message}`, true);
  }
}

// ============================================================================
// SAIGONIOT CMS ON-DEMAND CHECK (CHỈ CHẠY KHI NGƯỜI DÙNG BẤM NÚT)
// ============================================================================
function syncCmsIotUiAvailability() {
  if (typeof document === "undefined") return;
  const enabled = isCmsIotCheckEnabled();
  const pausedNotice = document.getElementById("cmsIotPausedNotice");
  const badge = document.getElementById("lblCmsIotStatus");
  const userInput = document.getElementById("txtCmsIotUser");
  const passInput = document.getElementById("txtCmsIotPass");
  const saveBtn = document.getElementById("btnSaveCmsIot");
  const addLookupBtn = document.getElementById("btnAddLookupCms");
  const checkSelectedBtn = document.getElementById("btnCheckSelectedIot");

  if (pausedNotice) {
    pausedNotice.hidden = enabled;
    pausedNotice.style.display = enabled ? "none" : "";
  }
  if (userInput) userInput.disabled = !enabled;
  if (passInput) passInput.disabled = !enabled;
  if (saveBtn) saveBtn.disabled = !enabled;
  if (!enabled && badge) {
    badge.className = "badge badge-slow";
    badge.textContent = "⏸️ Đang tạm tắt";
  }
  const allowCheckBtn = enabled && hasPermission("devices.check_iot");
  if (checkSelectedBtn) {
    checkSelectedBtn.hidden = !allowCheckBtn;
    checkSelectedBtn.style.display = allowCheckBtn ? "" : "none";
    checkSelectedBtn.disabled = !allowCheckBtn;
  }
  if (addLookupBtn) {
    addLookupBtn.hidden = !allowCheckBtn;
    addLookupBtn.style.display = allowCheckBtn ? "" : "none";
    addLookupBtn.disabled = !allowCheckBtn || Boolean(state.isAddingDevice);
  }
}

async function loadCmsIotConfigStatus() {
  syncCmsIotUiAvailability();
  if (!isCmsIotCheckEnabled()) {
    state.cmsIotConfigured = false;
    return;
  }
  const badge = document.getElementById("lblCmsIotStatus");
  try {
    const res = isUsingSupabaseBackend()
      ? await apiGasGet({ action: "get_cmsiot_config_status" })
      : await apiGet({ action: "get_cmsiot_config_status" });
    if (res && (res.disabled === true || res.enabled === false)) {
      state.cmsIotConfigured = false;
      if (badge) {
        badge.className = "badge badge-slow";
        badge.textContent = "⏸️ Đang tạm tắt (Server)";
      }
      return;
    }
    if (res && res.status === "ok") {
      state.cmsIotConfigured = !!res.configured;
      if (badge) {
        if (res.configured) {
          badge.className = "badge badge-online";
          badge.textContent = `🟢 Đã kết nối (${res.username_hint || "OK"})`;
        } else {
          badge.className = "badge badge-slow";
          badge.textContent = "⚪ Chưa cấu hình";
        }
      }
    }
  } catch (err) {
    if (badge) {
      badge.className = "badge badge-offline";
      badge.textContent = "⚠️ Chưa kết nối Server";
    }
  }
}

async function saveCmsIotConfig() {
  if (!requirePermission("settings.manage")) return;
  if (!isCmsIotCheckEnabled()) {
    showToast(CMSIOT_DISABLED_MESSAGE, true);
    return;
  }
  const u = (document.getElementById("txtCmsIotUser").value || "").trim();
  const p = (document.getElementById("txtCmsIotPass").value || "").trim();
  if (!u || !p) {
    showToast("⚠️ Vui lòng nhập đầy đủ Tài khoản và Mật khẩu SaigonIoT CMS!", true);
    return;
  }

  const btn = document.getElementById("btnSaveCmsIot");
  if (btn) {
    btn.disabled = true;
    btn.textContent = "⏳ Đang đăng nhập cmsiot.saigoniot.vn...";
  }
  try {
    const payload = {
      action: "save_cmsiot_config",
      username: u,
      password: p
    };
    const res = isUsingSupabaseBackend() ? await apiGasPost(payload) : await apiPost(payload);
    if (res && res.status === "ok") {
      document.getElementById("txtCmsIotPass").value = "";
      state.cmsIotConfigured = true;
      showToast(`✔ ${res.message || "Đã lưu tài khoản SaigonIoT CMS!"}`);
      loadCmsIotConfigStatus();
    } else {
      showToast(`❌ ${(res && res.message) || "Đăng nhập SaigonIoT CMS thất bại"}`, true);
    }
  } catch (err) {
    showToast(`❌ Lỗi kết nối: ${err.message}`, true);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "🔐 Lưu & Kiểm Tra Kết Nối IoT";
    }
  }
}

const CMS_IOT_STATUS_META = {
  online:   { cls: "badge-online",       label: "🟢 IoT Online",   shortLabel: "IoT Online",   cmsStatusText: "Online",   useBellIcon: false },
  offline:  { cls: "badge-iot-offline",  label: "⚫ IoT Offline",  shortLabel: "IoT Offline",  cmsStatusText: "Offline",  useBellIcon: false },
  warning:  { cls: "badge-slow",         label: "🟡 IoT Warning",  shortLabel: "IoT Warning",  cmsStatusText: "Warning",  useBellIcon: false },
  error:    { cls: "badge-offline",      label: "🔴 IoT Error",    shortLabel: "IoT Error",    cmsStatusText: "Error",    useBellIcon: false },
  alarm:    { cls: "badge-iot-alarm",    label: "🔵 IoT Alarm",    shortLabel: "IoT Alarm",    cmsStatusText: "Alarm",    useBellIcon: false },
  unactive: { cls: "badge-iot-unactive", label: "🔔 IoT Unactive", shortLabel: "IoT Unactive", cmsStatusText: "Unactive", useBellIcon: true }
};

function interpretCmsIotStatus(item) {
  if (!item || item._notFound) {
    return {
      statusKey: "not_found",
      cls: "badge-offline",
      label: "❓ Không thấy trên CMS",
      shortLabel: "Không thấy CMS",
      cmsStatusText: "Không thấy trên CMS",
      useBellIcon: false,
      detail: "Không tìm thấy Mã IoT này trên cmsiot.saigoniot.vn",
      fields: [
        { label: "Chi tiết", value: "Không tìm thấy Mã IoT này trên cmsiot.saigoniot.vn" }
      ]
    };
  }
  const rawTab = String(item.cms_tab || "").trim().toLowerCase();
  let statusKey = "";
  if (Object.prototype.hasOwnProperty.call(CMS_IOT_STATUS_META, rawTab)) {
    statusKey = rawTab;
  } else {
    const isExplicitUnactive =
      item.is_active === false ||
      item.is_active === 0 ||
      String(item.is_active).toLowerCase() === "false";
    const st = (item.status === null || item.status === undefined || item.status === "")
      ? NaN
      : Number(item.status);
    if (isExplicitUnactive) {
      statusKey = "unactive";
    } else if (st === 1 || (st === 0 && Number(item.android_status) === 1)) {
      statusKey = "online";
    } else if (st === 2) {
      statusKey = "warning";
    } else if (st === 3) {
      statusKey = "error";
    } else if (st === 4) {
      statusKey = "alarm";
    } else {
      statusKey = "offline";
    }
  }
  const meta = CMS_IOT_STATUS_META[statusKey];
  const { cls, label, shortLabel, cmsStatusText, useBellIcon } = meta;

  const parts = [];
  const fields = [];
  if (item.name) {
    parts.push(`Trạm: ${item.name}`);
    fields.push({ label: "Trạm / Box", value: String(item.name) });
  }
  if (cmsStatusText !== "Online" && cmsStatusText !== "Offline") {
    fields.push({ label: "Trạng thái CMS", value: cmsStatusText });
  }
  if (item.unactive_date) {
    parts.push(`Unactive: ${item.unactive_date}`);
    fields.push({ label: "Ngày Unactive", value: String(item.unactive_date) });
  }
  if (item.signal !== null && item.signal !== undefined && item.signal !== "") {
    parts.push(`Sóng 4G: ${item.signal}`);
    fields.push({ label: "Sóng 4G", value: String(item.signal) });
  }
  if (item.temp !== null && item.temp !== undefined && item.temp !== "") {
    parts.push(`Nhiệt độ: ${item.temp}°C`);
    fields.push({ label: "Nhiệt độ", value: `${item.temp}°C` });
  }
  if (item.humidity !== null && item.humidity !== undefined && item.humidity !== "") {
    parts.push(`Độ ẩm: ${item.humidity}%`);
    fields.push({ label: "Độ ẩm", value: `${item.humidity}%` });
  }
  if (item.firmware) {
    parts.push(`FW: ${item.firmware}`);
    fields.push({ label: "Firmware", value: String(item.firmware) });
  }
  if (item.last_ping) {
    parts.push(`Ping: ${item.last_ping}`);
    fields.push({ label: "Ping cuối", value: String(item.last_ping) });
  }
  if (item.android_status !== null && item.android_status !== undefined && item.android_status !== "") {
    const androidOnline = Number(item.android_status) === 1;
    fields.push({ label: "Android Box", value: androidOnline ? "Online" : "Offline" });
  }
  if (fields.length === 0 || (statusKey === "unactive" && !item.name && !item.firmware && !item.last_ping)) {
    fields.push({ label: "Nguồn", value: "cmsiot.saigoniot.vn" });
  }
  return { statusKey, cls, label, shortLabel, cmsStatusText, useBellIcon, detail: parts.join(" | "), fields };
}

function renderInlineIotBadge(iotId, rowIndex = 0) {
  const key = String(iotId || "").trim();
  if (!key || !state.iotStatusMap || !state.iotStatusMap[key]) return "";
  const info = state.iotStatusMap[key];
  if (info._loading) {
    return `<div class="iot-badge-wrap"><span class="badge badge-slow iot-status-loading"><span class="iot-status-dot" aria-hidden="true"></span><span>Đang kiểm tra...</span></span></div>`;
  }
  const parsed = interpretCmsIotStatus(info);
  const safeKey = escapeHtml(key);
  const idToken = `${rowIndex}-${key.replace(/[^a-zA-Z0-9_-]/g, "") || "id"}`;
  const tipId = `iot-tip-${idToken}`;
  const anchorName = `--iot-anchor-${idToken}`;
  const icBell = `<svg class="iot-status-bell" width="11" height="11" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M13.73 21a2 2 0 0 1-3.46 0" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  const indicatorHtml = parsed.useBellIcon
    ? icBell
    : `<span class="iot-status-dot" aria-hidden="true"></span>`;
  const icInfo = `<svg class="iot-info-ic" width="11" height="11" viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="9.5" stroke="currentColor" stroke-width="2"/><path d="M12 10.5v5.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="12" cy="7.5" r="1.2" fill="currentColor"/></svg>`;

  const rowsHtml = parsed.fields.map(f => `
    <div class="iot-tooltip-row">
      <dt>${escapeHtml(f.label)}</dt>
      <dd>${escapeHtml(f.value)}</dd>
    </div>
  `).join("");

  return `
    <div class="iot-badge-wrap">
      <button
        type="button"
        class="badge ${parsed.cls} iot-status-trigger"
        interestfor="${tipId}"
        popovertarget="${tipId}"
        popovertargetaction="show"
        aria-expanded="false"
        aria-label="${escapeHtml(parsed.shortLabel)} — Xem chi tiết Mã IoT ${safeKey}"
        style="anchor-name:${anchorName};"
      >
        ${indicatorHtml}
        <span>${escapeHtml(parsed.shortLabel)}</span>
        ${icInfo}
      </button>
      <div
        id="${tipId}"
        popover="hint"
        role="tooltip"
        class="iot-tooltip-popover"
        style="position-anchor:${anchorName};"
      >
        <div class="iot-tooltip-head">
          <span class="badge ${parsed.cls} iot-tooltip-pill">
            ${indicatorHtml}
            <span>${escapeHtml(parsed.cmsStatusText)}</span>
          </span>
          <span class="iot-tooltip-id mono">IoT #${safeKey}</span>
        </div>
        <dl class="iot-tooltip-list">${rowsHtml}</dl>
      </div>
    </div>
  `;
}

let iotTooltipSystemInitialized = false;

function initIotTooltipSystem() {
  if (iotTooltipSystemInitialized || typeof document === "undefined") return;
  iotTooltipSystemInitialized = true;

  const supportsPopover = Object.hasOwn(HTMLElement.prototype, "popover");
  const supportsInterest = typeof HTMLButtonElement !== "undefined" && ("interestForElement" in HTMLButtonElement.prototype);
  const supportsAnchorPos = typeof CSS !== "undefined" && typeof CSS.supports === "function"
    && CSS.supports("position-area: block-start") && CSS.supports("anchor-name: --a");

  let supportsHintPopover = false;
  if (supportsPopover) {
    try {
      const probe = document.createElement("div");
      probe.popover = "hint";
      supportsHintPopover = probe.popover === "hint";
    } catch (e) {
      supportsHintPopover = false;
    }
  }

  let activeTip = null;
  let activeTrigger = null;
  let openTimer = null;
  let closeTimer = null;

  function clearTimers() {
    if (openTimer) { clearTimeout(openTimer); openTimer = null; }
    if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; }
  }

  function findTriggerForTip(tipEl) {
    if (!tipEl || !tipEl.id) return null;
    const escapedId = (typeof CSS !== "undefined" && CSS.escape) ? CSS.escape(tipEl.id) : tipEl.id;
    return document.querySelector(`.iot-status-trigger[interestfor="${escapedId}"]`);
  }

  function positionTipFallback(trigger, tipEl) {
    if (!trigger || !tipEl) return;
    tipEl.classList.add("is-js-positioned");
    const rect = trigger.getBoundingClientRect();
    const tipRect = tipEl.getBoundingClientRect();
    const vw = window.innerWidth || document.documentElement.clientWidth || 1280;
    const vh = window.innerHeight || document.documentElement.clientHeight || 720;
    const gap = 8;
    const margin = 12;

    const tipW = tipRect.width || 240;
    const tipH = tipRect.height || 100;

    let top = rect.top - tipH - gap;
    if (top < margin) {
      top = Math.min(vh - tipH - margin, rect.bottom + gap);
    }
    let left = rect.left + (rect.width / 2) - (tipW / 2);
    left = Math.max(margin, Math.min(left, vw - tipW - margin));

    tipEl.style.top = `${Math.round(top)}px`;
    tipEl.style.left = `${Math.round(left)}px`;
  }

  function showTip(trigger, tipEl) {
    if (!trigger || !tipEl) return;
    if (activeTip && activeTip !== tipEl) {
      hideTip(activeTip);
    }
    activeTip = tipEl;
    activeTrigger = trigger;
    trigger.classList.add("interest-source");
    tipEl.classList.add("interest-target");

    if (supportsPopover) {
      if (!supportsHintPopover && tipEl.getAttribute("popover") === "hint") {
        tipEl.popover = "auto";
      }
      try {
        if (!tipEl.matches(":popover-open")) {
          tipEl.showPopover();
        }
      } catch (e) {
        tipEl.classList.add("is-open");
      }
    } else {
      tipEl.classList.add("is-open");
      trigger.setAttribute("aria-expanded", "true");
    }

    if (!supportsAnchorPos) {
      requestAnimationFrame(() => positionTipFallback(trigger, tipEl));
    }
  }

  function hideTip(tipEl) {
    if (!tipEl) return;
    const trigger = findTriggerForTip(tipEl) || (activeTip === tipEl ? activeTrigger : null);
    if (trigger) trigger.classList.remove("interest-source");
    tipEl.classList.remove("interest-target", "is-open");

    if (supportsPopover) {
      try {
        if (tipEl.matches(":popover-open")) {
          tipEl.hidePopover();
        }
      } catch (e) {}
    } else if (trigger) {
      trigger.setAttribute("aria-expanded", "false");
    }

    if (activeTip === tipEl) {
      activeTip = null;
      activeTrigger = null;
    }
  }

  // Capturing beforetoggle: degrade popover="hint" to "auto" when unsupported (for click toggletip)
  if (supportsPopover && !supportsHintPopover) {
    document.addEventListener("beforetoggle", (ev) => {
      const target = ev.target;
      if (!target || !target.classList || !target.classList.contains("iot-tooltip-popover")) return;
      if (ev.newState === "open" && target.getAttribute("popover") === "hint") {
        target.popover = "auto";
      }
    }, true);
  }

  // Capturing toggle: keep aria-expanded in sync and position fallback when anchor positioning is absent
  if (supportsPopover) {
    document.addEventListener("toggle", (ev) => {
      const target = ev.target;
      if (!target || !target.classList || !target.classList.contains("iot-tooltip-popover")) return;
      const isOpen = ev.newState === "open";
      const trigger = findTriggerForTip(target);
      if (trigger) {
        trigger.setAttribute("aria-expanded", isOpen ? "true" : "false");
        trigger.classList.toggle("interest-source", isOpen);
      }
      target.classList.toggle("interest-target", isOpen);
      if (isOpen) {
        activeTip = target;
        activeTrigger = trigger;
        if (!supportsAnchorPos && trigger) {
          requestAnimationFrame(() => positionTipFallback(trigger, target));
        }
      } else if (activeTip === target) {
        activeTip = null;
        activeTrigger = null;
      }
    }, true);
  }

  // Hover & focus fallback when native interestfor is not supported
  if (!supportsInterest) {
    document.addEventListener("pointerover", (ev) => {
      const trigger = ev.target && ev.target.closest ? ev.target.closest(".iot-status-trigger[interestfor]") : null;
      if (trigger) {
        if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; }
        const tipEl = document.getElementById(trigger.getAttribute("interestfor"));
        if (!tipEl) return;
        if (activeTip === tipEl) return;
        if (openTimer) clearTimeout(openTimer);
        const delay = activeTip ? 0 : 120;
        openTimer = setTimeout(() => {
          openTimer = null;
          showTip(trigger, tipEl);
        }, delay);
        return;
      }
      const inTip = ev.target && ev.target.closest ? ev.target.closest(".iot-tooltip-popover") : null;
      if (inTip && inTip === activeTip && closeTimer) {
        clearTimeout(closeTimer);
        closeTimer = null;
      }
    });

    document.addEventListener("pointerout", (ev) => {
      const fromTrigger = ev.target && ev.target.closest ? ev.target.closest(".iot-status-trigger[interestfor]") : null;
      const fromTip = ev.target && ev.target.closest ? ev.target.closest(".iot-tooltip-popover") : null;
      if (!fromTrigger && !fromTip) return;

      const toEl = ev.relatedTarget;
      if (fromTrigger && toEl && fromTrigger.contains(toEl)) return;
      if (fromTip && toEl && fromTip.contains(toEl)) return;

      const tipId = fromTrigger ? fromTrigger.getAttribute("interestfor") : (fromTip ? fromTip.id : "");
      const tipEl = tipId ? document.getElementById(tipId) : null;
      if (!tipEl) return;

      if (toEl && tipEl.contains(toEl)) return;
      const trigger = fromTrigger || findTriggerForTip(tipEl);
      if (trigger && toEl && trigger.contains(toEl)) return;

      if (openTimer) { clearTimeout(openTimer); openTimer = null; }
      if (closeTimer) clearTimeout(closeTimer);
      closeTimer = setTimeout(() => {
        closeTimer = null;
        if (activeTip === tipEl) hideTip(tipEl);
      }, 150);
    });

    document.addEventListener("focusin", (ev) => {
      const trigger = ev.target && ev.target.closest ? ev.target.closest(".iot-status-trigger[interestfor]") : null;
      if (!trigger) return;
      clearTimers();
      const tipEl = document.getElementById(trigger.getAttribute("interestfor"));
      if (tipEl) showTip(trigger, tipEl);
    });

    document.addEventListener("focusout", (ev) => {
      const trigger = ev.target && ev.target.closest ? ev.target.closest(".iot-status-trigger[interestfor]") : null;
      if (!trigger) return;
      const tipEl = document.getElementById(trigger.getAttribute("interestfor"));
      if (!tipEl) return;
      const nextFocus = ev.relatedTarget;
      if (nextFocus && (trigger.contains(nextFocus) || tipEl.contains(nextFocus))) return;
      if (activeTip === tipEl) hideTip(tipEl);
    });

    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && activeTip) {
        clearTimers();
        hideTip(activeTip);
      }
    });
  }

  // Click fallback for ancient browsers without native popovertarget
  if (!supportsPopover) {
    document.addEventListener("click", (ev) => {
      const trigger = ev.target && ev.target.closest ? ev.target.closest(".iot-status-trigger[interestfor]") : null;
      if (trigger) {
        const tipEl = document.getElementById(trigger.getAttribute("interestfor"));
        if (tipEl) showTip(trigger, tipEl);
        return;
      }
      if (activeTip && (!ev.target || !ev.target.closest || !ev.target.closest(".iot-tooltip-popover"))) {
        hideTip(activeTip);
      }
    });
  }

  // Close JS-positioned fallback tooltip on scroll/resize so it never floats detached
  if (!supportsAnchorPos) {
    window.addEventListener("scroll", () => {
      if (activeTip) {
        clearTimers();
        hideTip(activeTip);
      }
    }, true);
    window.addEventListener("resize", () => {
      if (activeTip && activeTrigger) {
        positionTipFallback(activeTrigger, activeTip);
      }
    });
  }
}

async function fetchCmsIotStatusesOnDemand(idsList, forceRefresh = true) {
  if (!requirePermission("devices.check_iot")) return null;
  if (!isCmsIotCheckEnabled()) {
    showToast(CMSIOT_DISABLED_MESSAGE, true);
    return null;
  }
  const cleanIds = Array.from(new Set(
    (idsList || []).map(x => String(x || "").trim()).filter(x => x && x !== "-")
  ));
  if (cleanIds.length === 0) {
    showToast("⚠️ Không có Mã IoT hợp lệ để kiểm tra!", true);
    return null;
  }
  if (cleanIds.length > 20) {
    showToast("⚠️ Giới hạn tối đa 20 Mã IoT mỗi lần kiểm tra để tránh lag CMS!", true);
    return null;
  }

  cleanIds.forEach(id => {
    state.iotStatusMap[id] = { _loading: true };
  });
  renderDeviceTable();

  try {
    const params = {
      action: "get_iot_statuses",
      ids: cleanIds.join(","),
      force: forceRefresh ? "true" : "false"
    };
    const res = isUsingSupabaseBackend() ? await apiGasGet(params) : await apiGet(params);
    if (!res || res.status !== "ok") {
      cleanIds.forEach(id => delete state.iotStatusMap[id]);
      renderDeviceTable();
      showToast(`❌ ${(res && res.message) || "Không thể kiểm tra SaigonIoT CMS"}`, true);
      return null;
    }
    if (res.configured === false) {
      cleanIds.forEach(id => delete state.iotStatusMap[id]);
      renderDeviceTable();
      showToast("⚠️ Chưa cấu hình tài khoản SaigonIoT CMS! Vui lòng vào tab Cấu hình & Sheet để đăng nhập.", true);
      return null;
    }
    const items = res.items || {};
    cleanIds.forEach(id => {
      state.iotStatusMap[id] = items[id] || { _notFound: true };
    });
    renderDeviceTable();
    return items;
  } catch (err) {
    cleanIds.forEach(id => delete state.iotStatusMap[id]);
    renderDeviceTable();
    showToast(`❌ Lỗi kết nối SaigonIoT CMS: ${err.message}`, true);
    return null;
  }
}

async function checkSingleIotStatus(iotId) {
  if (!requirePermission("devices.check_iot")) return;
  if (!isCmsIotCheckEnabled()) {
    showToast(CMSIOT_DISABLED_MESSAGE, true);
    return;
  }
  const clean = String(iotId || "").trim();
  if (!clean || clean === "-") return;
  showToast(`🔌 Đang kiểm tra Mã IoT ${clean} trên cmsiot.saigoniot.vn...`);
  const items = await fetchCmsIotStatusesOnDemand([clean], true);
  if (items) {
    const parsed = interpretCmsIotStatus(items[clean] || { _notFound: true });
    showToast(`${parsed.label} — ${parsed.detail || clean}`);
  }
}

async function checkSelectedIotStatuses() {
  if (!requirePermission("devices.check_iot")) return;
  if (!isCmsIotCheckEnabled()) {
    showToast(CMSIOT_DISABLED_MESSAGE, true);
    return;
  }
  if (!state.selectedMacs || state.selectedMacs.size === 0) {
    showToast("⚠️ Vui lòng tick chọn [X] các Box cần kiểm tra (tối đa 20 box), hoặc bấm biểu tượng 🔌 cạnh Mã IoT từng dòng!", true);
    return;
  }
  const selectedIotIds = state.devices
    .filter(d => state.selectedMacs.has(d.mac))
    .map(d => String(d.iot_id || d.iot || "").trim())
    .filter(x => x && x !== "-");

  if (selectedIotIds.length === 0) {
    showToast("⚠️ Các Box bạn chọn chưa có Mã IoT!", true);
    return;
  }
  if (selectedIotIds.length > 20) {
    showToast(`⚠️ Bạn đang chọn ${selectedIotIds.length} box. Chỉ cho phép kiểm tra tối đa 20 box/lần để tránh quá tải CMS!`, true);
    return;
  }

  const btn = document.getElementById("btnCheckSelectedIot");
  if (btn) {
    btn.disabled = true;
    btn.textContent = `⏳ Đang check ${selectedIotIds.length} IoT...`;
  }
  try {
    const items = await fetchCmsIotStatusesOnDemand(selectedIotIds, true);
    if (items) {
      const uniqueSelectedIds = Array.from(new Set(selectedIotIds));
      const counts = {
        online: 0,
        offline: 0,
        warning: 0,
        error: 0,
        alarm: 0,
        unactive: 0,
        not_found: 0
      };
      uniqueSelectedIds.forEach(id => {
        const parsed = interpretCmsIotStatus(items[id] || { _notFound: true });
        if (Object.prototype.hasOwnProperty.call(counts, parsed.statusKey)) {
          counts[parsed.statusKey] += 1;
        }
      });
      const summaryLabels = [
        ["online", "Online"],
        ["offline", "Offline"],
        ["warning", "Warning"],
        ["error", "Error"],
        ["alarm", "Alarm"],
        ["unactive", "Unactive"],
        ["not_found", "Không thấy CMS"]
      ];
      const summaryParts = summaryLabels
        .filter(([k]) => counts[k] > 0)
        .map(([k, lbl]) => `${lbl}: ${counts[k]}`);
      const found = Object.keys(items).length;
      const suffix = summaryParts.length > 0 ? ` (${summaryParts.join(", ")})` : "";
      showToast(`✅ Đã kiểm tra ${found}/${uniqueSelectedIds.length} Mã IoT${suffix}`);
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "🔌 Check IoT (Đã chọn)";
    }
  }
}

async function lookupSingleIotInModal() {
  if (!requirePermission("devices.check_iot")) return;
  if (!isCmsIotCheckEnabled()) {
    const outEl = document.getElementById("lblAddCmsLookupResult");
    if (outEl) {
      outEl.innerHTML = `<span style="color:var(--accent-amber);">${escapeHtml(CMSIOT_DISABLED_MESSAGE)}</span>`;
    }
    showToast(CMSIOT_DISABLED_MESSAGE, true);
    return;
  }
  const iotVal = (document.getElementById("txtAddIot").value || "").trim();
  const outEl = document.getElementById("lblAddCmsLookupResult");
  if (!iotVal) {
    showToast("⚠️ Vui lòng nhập Mã IoT trước khi tra CMS!", true);
    return;
  }
  if (outEl) outEl.innerHTML = `<span style="color:var(--accent-amber);">⏳ Đang tra Mã IoT ${escapeHtml(iotVal)} trên cmsiot.saigoniot.vn...</span>`;

  const items = await fetchCmsIotStatusesOnDemand([iotVal], true);
  if (!items) {
    if (outEl) outEl.innerHTML = `<span style="color:var(--accent-red);">❌ Không tra cứu được (kiểm tra cấu hình tài khoản CMS).</span>`;
    return;
  }
  const item = items[iotVal];
  const parsed = interpretCmsIotStatus(item || { _notFound: true });
  if (outEl) {
    outEl.innerHTML = `<span class="badge ${parsed.cls}" style="font-size:11px;">${escapeHtml(parsed.label)}</span> <span style="margin-left:6px;">${escapeHtml(parsed.detail)}</span>`;
  }
  // Tự gợi ý ghi chú nếu ô Ghi chú đang trống và CMS có tên trạm
  const notesEl = document.getElementById("txtAddNotes");
  if (item && item.name && notesEl && !notesEl.value.trim()) {
    notesEl.value = item.name;
  }
}

// ============================================================================
// MONTHLY QA COUNTER & REPORT MODAL (ĐẾM SỐ LƯỢNG BOX ĐÃ QA THEO THÁNG)
// ============================================================================
function getCurrentVietnamDate() {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Ho_Chi_Minh",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).formatToParts(new Date());
    const y = parts.find(p => p.type === "year").value;
    const m = parts.find(p => p.type === "month").value;
    const d = parts.find(p => p.type === "day").value;
    return `${y}-${m}-${d}`;
  } catch (e) {
    return new Date().toISOString().slice(0, 10);
  }
}

function getCurrentVietnamMonth() {
  return getCurrentVietnamDate().slice(0, 7);
}

function isErrorProjectName(projName) {
  const p = String(projName || "").trim().toLowerCase();
  if (!p) return false;
  return p.includes("lỗi") || p.includes("loi") || p.includes("error");
}

function hasValidIotId(iotVal) {
  const s = String(iotVal || "").trim();
  return !!(s && s !== "-" && s.toLowerCase() !== "null" && s.toLowerCase() !== "undefined");
}

function normalizeQaDateClient(val) {
  const s = String(val || "").trim();
  if (!s) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (/^\d{4}-\d{2}$/.test(s)) return `${s}-01`;
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : "";
}

function formatQaDateVi(qaDateStr) {
  const norm = normalizeQaDateClient(qaDateStr);
  if (!norm) return "";
  const [y, m, d] = norm.split("-");
  return `${d}/${m}/${y}`;
}

function formatMonthVi(monthKey) {
  const m = String(monthKey || "").match(/^(\d{4})-(\d{2})$/);
  if (!m) return monthKey || "";
  return `${m[2]}/${m[1]}`;
}

function isDeviceQaEligible(d) {
  if (!d) return false;
  const proj = String(d.project || "").trim();
  if (!proj || proj.toLowerCase() === "kho thiết bị") return false;
  if (isErrorProjectName(proj)) return true;
  return hasValidIotId(d.iot_id || d.iot);
}

function computeMonthlyQaStats(devices, monthKey, qaLogsOpt) {
  const targetMonth = /^\d{4}-\d{2}$/.test(String(monthKey || ""))
    ? String(monthKey)
    : getCurrentVietnamMonth();

  const missingMap = {};
  let missingDateTotal = 0;

  (devices || []).forEach(d => {
    if (!isDeviceQaEligible(d)) return;
    const proj = String(d.project || "").trim();
    const isErr = isErrorProjectName(proj);
    const qaDate = normalizeQaDateClient(d.qa_date);
    if (!qaDate) {
      missingDateTotal++;
      if (!missingMap[proj]) {
        missingMap[proj] = { project: proj, isError: isErr, count: 0 };
      }
      missingMap[proj].count++;
    }
  });

  const missingDateProjects = Object.values(missingMap).sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    return a.project.localeCompare(b.project, "vi");
  });

  // Ưu tiên tính chính xác theo SỐ LƯỢT QA từ Sheet QA_Logs (nếu đã tải hoặc được truyền vào)
  const useLogs = Array.isArray(qaLogsOpt)
    ? true
    : (state.qaLogsLoaded && Array.isArray(state.qaLogs));
  const logsSource = Array.isArray(qaLogsOpt) ? qaLogsOpt : (state.qaLogs || []);

  const projectMap = {};
  const matchedLogs = [];
  const matchedDevices = [];
  const globalUniqueBoxes = new Set();
  let passCount = 0;
  let errorCount = 0;
  let retestCount = 0;

  if (useLogs) {
    logsSource.forEach(l => {
      const qDate = normalizeQaDateClient(l.qa_date);
      const qMonth = /^\d{4}-\d{2}$/.test(String(l.qa_month || "")) ? String(l.qa_month) : (qDate ? qDate.slice(0, 7) : "");
      if (qMonth !== targetMonth) return;

      const proj = String(l.project || "").trim() || "Khác";
      const isErr = String(l.result || "").toUpperCase() === "ERROR" || isErrorProjectName(proj);
      const roundNum = parseInt(l.qa_round || "1", 10) || 1;
      const boxKey = String(l.anydesk_id || l.mac || l.log_id || "").trim();

      if (isErr) errorCount++;
      else passCount++;
      if (roundNum >= 2) retestCount++;
      if (boxKey) globalUniqueBoxes.add(boxKey);

      if (!projectMap[proj]) {
        projectMap[proj] = {
          project: proj, isError: isErr, count: 0, retestCount: 0,
          uniqueBoxSet: new Set(), logs: []
        };
      }
      projectMap[proj].count++;
      if (roundNum >= 2) projectMap[proj].retestCount++;
      if (boxKey) projectMap[proj].uniqueBoxSet.add(boxKey);
      projectMap[proj].logs.push(l);
      matchedLogs.push(l);
    });
  } else {
    (devices || []).forEach(d => {
      if (!isDeviceQaEligible(d)) return;
      const qaDate = normalizeQaDateClient(d.qa_date);
      if (!qaDate || qaDate.slice(0, 7) !== targetMonth) return;

      const proj = String(d.project || "").trim();
      const isErr = isErrorProjectName(proj);
      const boxKey = String(d.anydesk_id || d.mac || "").trim();

      if (isErr) errorCount++;
      else passCount++;
      if (boxKey) globalUniqueBoxes.add(boxKey);

      if (!projectMap[proj]) {
        projectMap[proj] = {
          project: proj, isError: isErr, count: 0, retestCount: 0,
          uniqueBoxSet: new Set(), devices: []
        };
      }
      projectMap[proj].count++;
      if (boxKey) projectMap[proj].uniqueBoxSet.add(boxKey);
      projectMap[proj].devices.push(d);
      matchedDevices.push(d);
      matchedLogs.push({
        log_id: "",
        qa_date: qaDate,
        qa_month: targetMonth,
        anydesk_id: d.anydesk_id || "",
        mac: d.mac || "",
        iot_id: d.iot_id || d.iot || "",
        project: proj,
        result: isErr ? "ERROR" : "PASS",
        qa_round: 1,
        source: "devices",
        notes: d.notes || ""
      });
    });
  }

  const projects = Object.values(projectMap).map(p => ({
    project: p.project,
    isError: p.isError,
    count: p.count,
    retestCount: p.retestCount,
    uniqueBoxesCount: p.uniqueBoxSet.size
  })).sort((a, b) => {
    if (a.isError !== b.isError) return a.isError ? 1 : -1;
    if (b.count !== a.count) return b.count - a.count;
    return a.project.localeCompare(b.project, "vi");
  });

  // Sắp xếp nhật ký mới nhất lên đầu
  matchedLogs.sort((a, b) => {
    const dCmp = String(b.qa_date || "").localeCompare(String(a.qa_date || ""));
    if (dCmp !== 0) return dCmp;
    return String(b.timestamp || "").localeCompare(String(a.timestamp || ""));
  });

  return {
    monthKey: targetMonth,
    totalCount: passCount + errorCount,
    passCount,
    errorCount,
    retestCount,
    uniqueBoxesCount: globalUniqueBoxes.size,
    projects,
    matchedLogs,
    matchedDevices,
    missingDateProjects,
    missingDateTotal
  };
}

function updateQaMonthKpi() {
  const totalEl = document.getElementById("kpiQaMonthTotal");
  const subEl = document.getElementById("kpiQaMonthSub");
  const lblEl = document.getElementById("kpiQaMonthLabel");
  if (!totalEl) return;

  const curMonth = getCurrentVietnamMonth();
  const stats = computeMonthlyQaStats(state.devices, curMonth);
  if (lblEl) lblEl.textContent = `Lượt QA Tháng ${formatMonthVi(curMonth)}`;
  totalEl.textContent = stats.totalCount;
  if (subEl) {
    const retestTxt = stats.retestCount > 0 ? ` · ${stats.retestCount} QA lại` : "";
    subEl.textContent = `${stats.passCount} đạt · ${stats.errorCount} lỗi${retestTxt} — Bấm xem`;
  }

  const modal = document.getElementById("modalQaStats");
  if (modal && modal.classList.contains("open")) {
    renderQaStatsModal();
  }
}

function switchQaModalTab(tabName) {
  const sumPanel = document.getElementById("qaPanelSummary");
  const logPanel = document.getElementById("qaPanelLogs");
  const sumBtn = document.getElementById("btnQaSubtabSummary");
  const logBtn = document.getElementById("btnQaSubtabLogs");
  const isLogs = tabName === "logs";
  if (sumPanel) sumPanel.hidden = isLogs;
  if (logPanel) logPanel.hidden = !isLogs;
  if (sumBtn) {
    sumBtn.classList.toggle("active", !isLogs);
    sumBtn.setAttribute("aria-selected", String(!isLogs));
  }
  if (logBtn) {
    logBtn.classList.toggle("active", isLogs);
    logBtn.setAttribute("aria-selected", String(isLogs));
  }
}

function openQaStatsModal() {
  if (!requirePermission("qa.view")) return;
  const inp = document.getElementById("inpQaStatsMonth");
  if (inp && !inp.value) {
    inp.value = getCurrentVietnamMonth();
  }
  qaLogsVisibleLimit = QA_LOGS_PAGE_SIZE;
  switchQaModalTab("summary");
  renderQaStatsModal();
  const modal = document.getElementById("modalQaStats");
  if (modal) modal.classList.add("open");
}

function shiftQaStatsMonth(delta) {
  const inp = document.getElementById("inpQaStatsMonth");
  if (!inp) return;
  const base = /^\d{4}-\d{2}$/.test(inp.value) ? inp.value : getCurrentVietnamMonth();
  const [yStr, mStr] = base.split("-");
  const dt = new Date(Date.UTC(parseInt(yStr, 10), parseInt(mStr, 10) - 1 + delta, 1));
  const nextY = dt.getUTCFullYear();
  const nextM = String(dt.getUTCMonth() + 1).padStart(2, "0");
  inp.value = `${nextY}-${nextM}`;
  qaLogsVisibleLimit = QA_LOGS_PAGE_SIZE;
  renderQaStatsModal();
}

async function ensureQaLogsMonthLoaded(monthKey) {
  if (!isUsingSupabaseBackend() || !hasPermission("qa.view") || state.qaLogsAllLoaded) return;
  if (!/^\d{4}-\d{2}$/.test(String(monthKey || ""))) return;
  if (!state.qaLogsLoadedMonths) state.qaLogsLoadedMonths = new Set();
  if (!state.qaLogsLoadingMonths) state.qaLogsLoadingMonths = new Set();
  if (state.qaLogsLoadedMonths.has(monthKey) || state.qaLogsLoadingMonths.has(monthKey)) return;

  state.qaLogsLoadingMonths.add(monthKey);
  try {
    const res = await apiGet({ action: "get_qa_logs", month: monthKey });
    if (res && res.status === "ok" && Array.isArray(res.logs)) {
      const merged = (state.qaLogs || []).filter(l => {
        const m = String((l && (l.qa_month || (l.qa_date ? String(l.qa_date).slice(0, 7) : ""))) || "");
        return m !== monthKey;
      });
      const seenIds = new Set(merged.map(l => l && l.log_id).filter(Boolean));
      res.logs.forEach(l => {
        if (!l) return;
        if (!l.log_id || !seenIds.has(l.log_id)) {
          if (l.log_id) seenIds.add(l.log_id);
          merged.push(l);
        }
      });
      state.qaLogs = merged;
      state.qaLogsLoaded = true;
      state.qaLogsLoadedMonths.add(monthKey);
    }
  } catch (err) {
    console.warn("ensureQaLogsMonthLoaded warning:", err);
  } finally {
    state.qaLogsLoadingMonths.delete(monthKey);
    const modal = document.getElementById("modalQaStats");
    if (modal && modal.classList.contains("open")) {
      renderQaStatsModal();
    }
  }
}

function renderQaStatsModal() {
  const inp = document.getElementById("inpQaStatsMonth");
  const monthKey = (inp && /^\d{4}-\d{2}$/.test(inp.value)) ? inp.value : getCurrentVietnamMonth();
  if (inp && inp.value !== monthKey) inp.value = monthKey;
  if (monthKey !== lastQaLogsMonthKey) {
    qaLogsVisibleLimit = QA_LOGS_PAGE_SIZE;
    lastQaLogsMonthKey = monthKey;
  }

  if (isUsingSupabaseBackend() && !state.qaLogsAllLoaded && state.qaLogsLoadedMonths && state.qaLogsLoadedMonths.size > 0 && !state.qaLogsLoadedMonths.has(monthKey)) {
    ensureQaLogsMonthLoaded(monthKey);
  }
  const isMonthLoading = Boolean(state.qaLogsLoadingMonths && state.qaLogsLoadingMonths.has(monthKey));

  const stats = computeMonthlyQaStats(state.devices, monthKey);
  const elTotal = document.getElementById("qaStatTotal");
  const elPass = document.getElementById("qaStatPass");
  const elErr = document.getElementById("qaStatError");
  const elRetest = document.getElementById("qaStatRetest");
  const elUniqueSub = document.getElementById("qaStatUniqueSub");
  const elLogsCnt = document.getElementById("lblQaLogsCount");

  if (elTotal) elTotal.textContent = stats.totalCount;
  if (elPass) elPass.textContent = stats.passCount;
  if (elErr) elErr.textContent = stats.errorCount;
  if (elRetest) elRetest.textContent = stats.retestCount;
  if (elUniqueSub) elUniqueSub.textContent = `${stats.uniqueBoxesCount} Box duy nhất`;
  if (elLogsCnt) elLogsCnt.textContent = stats.matchedLogs.length;

  const tbody = document.getElementById("qaStatsProjectBody");
  if (tbody) {
    if (stats.projects.length === 0) {
      const emptyMsg = isMonthLoading
        ? `⏳ Đang tải dữ liệu QA tháng <b>${escapeHtml(formatMonthVi(monthKey))}</b>...`
        : `Chưa có lượt QA nào được ghi nhận trong tháng <b>${escapeHtml(formatMonthVi(monthKey))}</b>.`;
      tbody.innerHTML = `
        <tr>
          <td colspan="5" style="text-align:center; padding:22px; color:var(--text-secondary);">
            ${emptyMsg}
          </td>
        </tr>
      `;
    } else {
      let rowsHtml = stats.projects.map(p => {
        const typeBadge = p.isError
          ? `<span class="badge badge-offline">⚠️ Lượt lỗi</span>`
          : `<span class="badge badge-online">✅ Lượt đạt</span>`;
        const detailSub = p.retestCount > 0
          ? `${p.uniqueBoxesCount} box · <span style="color:var(--accent-purple); font-weight:700;">+${p.retestCount} QA lại</span>`
          : `${p.uniqueBoxesCount} box`;
        return `
          <tr>
            <td><span class="badge badge-proj">${escapeHtml(p.project)}</span></td>
            <td>${typeBadge}</td>
            <td class="mono" style="text-align:right; font-weight:700; font-size:14px;">${p.count}</td>
            <td style="text-align:right; font-size:12px; color:var(--text-secondary);">${detailSub}</td>
            <td style="text-align:right;">
              <button type="button" class="btn btn-outline btn-sm" data-action="filter-qa-project" data-project="${escapeHtml(p.project)}">
                🔍 Lọc bảng
              </button>
            </td>
          </tr>
        `;
      }).join("");

      rowsHtml += `
        <tr style="background:var(--bg-surface); font-weight:700;">
          <td colspan="2">TỔNG LƯỢT QA THÁNG ${escapeHtml(formatMonthVi(monthKey))} (${stats.projects.length} dự án)</td>
          <td class="mono" style="text-align:right; color:var(--accent-cyan); font-size:15px;">${stats.totalCount}</td>
          <td style="text-align:right; font-size:12px;">${stats.uniqueBoxesCount} box · ${stats.retestCount} QA lại</td>
          <td></td>
        </tr>
      `;
      tbody.innerHTML = rowsHtml;
    }
  }

  // Render tab Nhật ký từng lượt QA (QA_Logs)
  const canQaManage = hasPermission("qa.manage");
  const logsTbody = document.getElementById("qaLogsTableBody");
  if (logsTbody) {
    if (stats.matchedLogs.length === 0) {
      const emptyLogsMsg = isMonthLoading
        ? `⏳ Đang tải nhật ký QA tháng <b>${escapeHtml(formatMonthVi(monthKey))}</b>...`
        : `Chưa có lượt QA nào trong tháng <b>${escapeHtml(formatMonthVi(monthKey))}</b>.`;
      logsTbody.innerHTML = `
        <tr>
          <td colspan="8" style="text-align:center; padding:22px; color:var(--text-secondary);">
            ${emptyLogsMsg}
          </td>
        </tr>
      `;
    } else {
      const visibleLogs = stats.matchedLogs.slice(0, qaLogsVisibleLimit);
      let logsHtml = visibleLogs.map(l => {
        const isErr = String(l.result || "").toUpperCase() === "ERROR" || isErrorProjectName(l.project);
        const resBadge = isErr
          ? `<span class="badge badge-offline">⚠️ Lỗi</span>`
          : `<span class="badge badge-online">✅ Đạt</span>`;
        const roundBadge = (l.qa_round || 1) >= 2
          ? `<span class="badge badge-proj">Lần ${l.qa_round}</span>`
          : `<span class="mono" style="color:var(--text-secondary);">Lần 1</span>`;
        const delBtn = (canQaManage && l.log_id)
          ? `<button type="button" class="btn btn-danger btn-sm" data-action="delete-qa-log" data-log-id="${escapeHtml(l.log_id)}" title="Xóa lượt QA nhập nhầm">🗑️</button>`
          : "";
        return `
          <tr>
            <td class="mono">${escapeHtml(formatQaDateVi(l.qa_date))}</td>
            <td class="mono" style="font-weight:700; color:var(--accent-green);">${escapeHtml(l.anydesk_id || l.mac || "-")}</td>
            <td class="mono" style="color:var(--accent-cyan);">${escapeHtml(l.iot_id || "-")}</td>
            <td><span class="badge badge-proj">${escapeHtml(l.project || "-")}</span></td>
            <td>${roundBadge}</td>
            <td>${resBadge}</td>
            <td class="mono" style="font-size:11.5px; color:var(--text-secondary);">${escapeHtml(l.performed_by || "-")}</td>
            ${canQaManage ? `<td style="text-align:right;">${delBtn}</td>` : ""}
          </tr>
        `;
      }).join("");
      if (stats.matchedLogs.length > visibleLogs.length) {
        const remaining = stats.matchedLogs.length - visibleLogs.length;
        const nextBatch = Math.min(QA_LOGS_PAGE_SIZE, remaining);
        logsHtml += `
          <tr>
            <td colspan="${canQaManage ? 8 : 7}" style="text-align:center; padding:12px;">
              <button type="button" class="btn btn-outline btn-sm" data-action="qa-logs-more">
                Xem thêm (+${nextBatch} / còn ${remaining} lượt)
              </button>
            </td>
          </tr>
        `;
      }
      logsTbody.innerHTML = logsHtml;
    }
  }

  const missingSummary = document.getElementById("qaMissingDateSummary");
  const missingList = document.getElementById("qaMissingDateList");
  const missingDetails = document.getElementById("qaMissingDateDetails");
  if (missingSummary) {
    missingSummary.textContent = `🗓️ Dữ liệu cũ chưa có ngày QA (${stats.missingDateTotal} box / ${stats.missingDateProjects.length} dự án)`;
  }
  if (missingDetails) {
    missingDetails.hidden = !canQaManage || stats.missingDateTotal === 0;
    missingDetails.style.display = (canQaManage && stats.missingDateTotal > 0) ? "" : "none";
  }
  if (missingList) {
    if (stats.missingDateProjects.length === 0) {
      missingList.innerHTML = `<div style="font-size:12px; color:var(--text-secondary);">Tất cả các Box hợp lệ đều đã có ngày QA.</div>`;
    } else {
      const monthLabel = formatMonthVi(monthKey);
      missingList.innerHTML = stats.missingDateProjects.map(item => {
        const tag = item.isError ? "⚠️ Box lỗi" : "✅ Đạt";
        return `
          <div class="qa-backfill-item">
            <div>
              <strong>${escapeHtml(item.project)}</strong>
              <span style="margin-left:6px; color:var(--text-secondary);">(${item.count} box · ${tag})</span>
            </div>
            <button type="button" class="btn btn-amber btn-sm" data-action="backfill-qa-project" data-project="${escapeHtml(item.project)}">
              📅 Gán vào tháng ${escapeHtml(monthLabel)}
            </button>
          </div>
        `;
      }).join("");
    }
  }
}

async function deleteQaLogEntry(logId, btnEl) {
  if (!requirePermission("qa.manage")) return;
  if (!logId) return;
  if (typeof confirm === "function" && !confirm("Bạn chắc chắn muốn xóa lượt QA này khỏi bảng tính lương tháng?")) {
    return;
  }
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = "⏳";
  }
  try {
    const res = await apiPostWithRetry({
      action: "delete_qa_log",
      log_id: logId
    }, { maxAttempts: 2, baseDelayMs: 1000 });
    if (res && res.status === "ok") {
      state.refreshSeq++;
      state.qaLogs = state.qaLogs.filter(l => l.log_id !== logId);
      updateQaMonthKpi();
      renderQaStatsModal();
      showToast("🗑️ Đã xóa lượt QA khỏi bảng nhật ký!");
      refreshAllData();
    } else {
      showToast(`❌ Không thể xóa lượt QA: ${(res && res.message) || "Lỗi không xác định"}`, true);
    }
  } catch (err) {
    showToast(`❌ Lỗi kết nối khi xóa lượt QA: ${err.message}`, true);
  } finally {
    if (btnEl) {
      btnEl.disabled = false;
      btnEl.textContent = "🗑️";
    }
  }
}

function filterTableFromQaStats(projName) {
  closeModal("modalQaStats");
  const searchEl = document.getElementById("txtSearch");
  if (searchEl) searchEl.value = "";
  const statusEl = document.getElementById("selFilterStatus");
  if (statusEl) statusEl.value = "ALL";
  const softEl = document.getElementById("selFilterSoftware");
  if (softEl) softEl.value = "ALL";
  setProjectFilter(projName);
  showToast(`🔍 Đang lọc danh sách thiết bị thuộc dự án "${projName}"`);
}

async function backfillProjectQaDate(projName, btnEl) {
  if (!requirePermission("qa.manage")) return;
  const inp = document.getElementById("inpQaStatsMonth");
  const monthKey = (inp && /^\d{4}-\d{2}$/.test(inp.value)) ? inp.value : getCurrentVietnamMonth();
  const todayVn = getCurrentVietnamDate();
  const assignDate = monthKey === todayVn.slice(0, 7) ? todayVn : `${monthKey}-01`;

  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = "⏳ Đang gán...";
  }

  try {
    const res = await apiPostWithRetry({
      action: "set_qa_date",
      project: projName,
      qa_date: assignDate,
      only_missing: true
    }, { maxAttempts: 3, baseDelayMs: 1200 });

    if (res && res.status === "ok") {
      state.refreshSeq++;
      state.devices.forEach(d => {
        if (String(d.project || "").trim() === projName && !normalizeQaDateClient(d.qa_date) && isDeviceQaEligible(d)) {
          d.qa_date = assignDate;
          if (state.qaLogsLoaded) {
            state.qaLogs.push({
              log_id: `LOCAL_BF_${Date.now()}_${Math.random()}`,
              qa_date: assignDate,
              qa_month: assignDate.slice(0, 7),
              timestamp: new Date().toISOString(),
              anydesk_id: d.anydesk_id || "",
              mac: d.mac || "",
              iot_id: d.iot_id || d.iot || "",
              project: projName,
              result: isErrorProjectName(projName) ? "ERROR" : "PASS",
              qa_round: 1,
              source: "backfill",
              notes: d.notes || ""
            });
          }
        }
      });
      updateProjectFiltersAndPills();
      renderDeviceTable();
      renderQaStatsModal();
      showToast(`✅ Đã gán ${res.updated_count || 0} box dự án "${projName}" vào kỳ QA tháng ${formatMonthVi(monthKey)}!`);
      refreshAllData();
    } else {
      showToast(`❌ Không thể gán ngày QA: ${(res && res.message) || "Lỗi không xác định"}`, true);
    }
  } catch (err) {
    showToast(`❌ Lỗi kết nối khi gán ngày QA: ${err.message}`, true);
  } finally {
    if (btnEl) {
      btnEl.disabled = false;
      btnEl.textContent = `📅 Gán vào tháng ${formatMonthVi(monthKey)}`;
    }
  }
}

async function syncDashboardSheetOnCloud() {
  if (!requirePermission("settings.manage")) return;
  const btn = document.getElementById("btnSyncDashboardSheet");
  if (btn) {
    btn.disabled = true;
    btn.textContent = "⏳ Đang cập nhật Sheet DASHBOARD...";
  }
  try {
    const res = isUsingSupabaseBackend()
      ? await apiGasPost({ action: "sync_dashboard", source: "supabase" }, { timeoutMs: 45000 })
      : await apiPostWithRetry({ action: "sync_dashboard" }, { maxAttempts: 3, baseDelayMs: 1200 });
    if (res && res.status === "ok") {
      showToast(`✅ ${res.message || "Đã cập nhật Sheet DASHBOARD thành công!"}`);
    } else {
      showToast(`❌ Lỗi cập nhật Sheet DASHBOARD: ${(res && res.message) || "Không xác định"}`, true);
    }
  } catch (err) {
    showToast(`❌ Lỗi kết nối khi cập nhật Sheet DASHBOARD: ${err.message}`, true);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "📊 Cập Nhật Sheet DASHBOARD";
    }
  }
}

function exportQaMonthCsv() {
  const inp = document.getElementById("inpQaStatsMonth");
  const monthKey = (inp && /^\d{4}-\d{2}$/.test(inp.value)) ? inp.value : getCurrentVietnamMonth();
  const stats = computeMonthlyQaStats(state.devices, monthKey);
  if (stats.totalCount === 0) {
    showToast(`⚠️ Chưa có lượt QA nào trong tháng ${formatMonthVi(monthKey)} để xuất!`, true);
    return;
  }

  const lines = [];
  lines.push(`"BANG LUONG SAN LUONG LUOT QA THANG ${formatMonthVi(monthKey)}"`);
  lines.push(`"Tong luot QA (Tinh luong)",${stats.totalCount},"Luot dat",${stats.passCount},"Luot loi",${stats.errorCount},"Luot QA lai (Lan 2+)",${stats.retestCount},"So box duy nhat",${stats.uniqueBoxesCount}`);
  lines.push("");
  lines.push("STT,Du_An,Phan_Loai,So_Luot_QA,So_Box_Duy_Nhat,Luot_QA_Lai");
  stats.projects.forEach((p, idx) => {
    lines.push(`${idx + 1},${csvCell(p.project)},${csvCell(p.isError ? "Luot loi" : "Luot dat")},${p.count},${p.uniqueBoxesCount},${p.retestCount}`);
  });
  lines.push("");
  lines.push("STT,Ngay_QA,Lan_QA,Ket_Qua,Du_An,AnyDesk_ID,Ma_IoT,MAC,Nguon,Nguoi_QA,Ghi_Chu");
  stats.matchedLogs.forEach((l, idx) => {
    const proj = String(l.project || "").trim();
    const isErr = String(l.result || "").toUpperCase() === "ERROR" || isErrorProjectName(proj);
    lines.push([
      idx + 1,
      csvCell(normalizeQaDateClient(l.qa_date)),
      l.qa_round || 1,
      csvCell(isErr ? "Loi" : "Dat"),
      csvCell(proj),
      csvCell(l.anydesk_id || ""),
      csvCell(l.iot_id || ""),
      csvCell(l.mac || ""),
      csvCell(l.source || ""),
      csvCell(l.performed_by || ""),
      csvCell(l.notes || "")
    ].join(","));
  });

  const csvContent = "\uFEFF" + lines.join("\n");
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `SGL_Bang_Luong_QA_${monthKey}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast(`📥 Đã xuất bảng lương QA tháng ${formatMonthVi(monthKey)} (${stats.totalCount} lượt QA)!`);
}


// ============================================================================
// RBAC USER MANAGEMENT, PERMISSIONS MATRIX, PASSWORD & AUDIT LOGS
// ============================================================================
let auditDebounceTimer = null;

function formatIsoVn(isoStr) {
  if (!isoStr) return "—";
  const d = new Date(isoStr);
  if (isNaN(d.getTime())) return isoStr;
  return d.toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
}

function switchUsersSubtab(tabName) {
  const panels = {
    list: document.getElementById("usersPanelList"),
    matrix: document.getElementById("usersPanelMatrix"),
    audit: document.getElementById("usersPanelAudit"),
    tokens: document.getElementById("usersPanelTokens")
  };
  const btns = {
    list: document.getElementById("btnUsersSubtabList"),
    matrix: document.getElementById("btnUsersSubtabMatrix"),
    audit: document.getElementById("btnUsersSubtabAudit"),
    tokens: document.getElementById("btnUsersSubtabTokens")
  };
  Object.keys(panels).forEach(k => {
    const active = k === tabName;
    if (panels[k]) panels[k].hidden = !active;
    if (btns[k]) {
      btns[k].classList.toggle("active", active);
      btns[k].setAttribute("aria-selected", String(active));
    }
  });
  if (tabName === "matrix") {
    renderRbacMatrix();
  } else if (tabName === "audit") {
    loadAuditLogs();
  } else if (tabName === "tokens") {
    loadApiTokensPanel();
  }
}

async function refreshUsersAndAuditTab() {
  if (!hasPermission("users.manage")) return;
  if (!isUsingSupabaseBackend()) {
    const tbody = document.getElementById("usersTableBody");
    if (tbody) {
      tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; padding:24px; color:var(--text-secondary);">Chức năng quản lý nhiều tài khoản chỉ hỗ trợ khi dùng Backend Supabase Cloud.</td></tr>`;
    }
    renderRbacMatrix();
    return;
  }

  try {
    const res = await apiPost({ action: "list_users" });
    if (res && res.status === "ok" && Array.isArray(res.users)) {
      state.usersList = res.users;
      if (res.role_definitions) state.roleDefinitions = res.role_definitions;
      const cntEl = document.getElementById("lblUsersTotalCount");
      if (cntEl) cntEl.textContent = res.users.length;
      renderUsersTable();
      renderRbacMatrix();
      const tokPanel = document.getElementById("usersPanelTokens");
      if (tokPanel && !tokPanel.hidden) {
        loadApiTokensPanel();
      }
    } else if (res && res.message) {
      showToast(`❌ Không thể tải danh sách tài khoản: ${res.message}`, true);
    }
  } catch (err) {
    showToast(`❌ Lỗi tải danh sách tài khoản: ${err.message}`, true);
  }
}

function renderUsersTable() {
  const tbody = document.getElementById("usersTableBody");
  if (!tbody) return;
  const search = (document.getElementById("txtUserSearch") ? document.getElementById("txtUserSearch").value : "").trim().toLowerCase();
  const roleFilter = document.getElementById("selUserRoleFilter") ? document.getElementById("selUserRoleFilter").value : "ALL";
  const me = getCurrentUser();

  const filtered = (state.usersList || []).filter(u => {
    if (roleFilter !== "ALL" && u.role !== roleFilter) return false;
    if (search) {
      const projStr = Array.isArray(u.allowed_projects) ? u.allowed_projects.join(" ") : "";
      const hay = `${u.username || ""} ${u.full_name || ""} ${projStr}`.toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });

  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; padding:26px; color:var(--text-secondary);">Không có tài khoản nào phù hợp bộ lọc.</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered.map(u => {
    const roleMeta = RBAC_ROLES[u.role] || { shortLabel: u.role };
    const extra = Array.isArray(u.extra_permissions) ? u.extra_permissions : [];
    const revoked = Array.isArray(u.revoked_permissions) ? u.revoked_permissions : [];
    const eff = Array.isArray(u.effective_permissions) ? u.effective_permissions : computeEffectivePermissions(u.role, extra, revoked);
    const projs = Array.isArray(u.allowed_projects) ? u.allowed_projects : [];
    const isMe = !!(me && me.username === u.username);

    const permChips = [
      `<span class="perm-chip-mini mono">${eff.length}/${RBAC_PERMISSION_CATALOG.length} quyền</span>`,
      ...extra.map(p => `<span class="perm-chip-mini is-extra mono" title="Cấp thêm">+${escapeHtml(p)}</span>`),
      ...revoked.map(p => `<span class="perm-chip-mini is-revoked mono" title="Thu hồi">-${escapeHtml(p)}</span>`)
    ].join("");

    const projHtml = projs.length > 0
      ? projs.map(p => `<span class="badge badge-proj">${escapeHtml(p)}</span>`).join(" ")
      : `<span class="badge badge-soft">Tất cả dự án</span>`;

    const statusBadge = u.is_active
      ? `<span class="badge badge-online">Hoạt động</span>`
      : `<span class="badge badge-offline">Đã khóa</span>`;

    const toggleLabel = u.is_active ? "Khóa" : "Mở khóa";
    const canDisableOrDelete = !isMe && u.username !== "admin";

    return `
      <tr>
        <td>
          <div class="cell-stack">
            <strong>${escapeHtml(u.full_name || u.username)} ${isMe ? '<span class="badge badge-proj">Bạn</span>' : ''}</strong>
            <span class="cell-sub mono">@${escapeHtml(u.username)}</span>
          </div>
        </td>
        <td>
          <span class="role-pill role-${escapeHtml(u.role)}">${escapeHtml(roleMeta.shortLabel)}</span>
        </td>
        <td>
          <div>${permChips}</div>
        </td>
        <td>${projHtml}</td>
        <td>
          <div class="cell-stack">
            <div>${statusBadge} <span class="cell-sub mono">· ${u.active_sessions || 0} phiên</span></div>
            <span class="cell-sub">${u.last_login_at ? escapeHtml(formatIsoVn(u.last_login_at)) : "Chưa đăng nhập"}</span>
          </div>
        </td>
        <td style="text-align:right;">
          <div class="row-actions-group" style="justify-content:flex-end;">
            <button type="button" class="btn btn-outline btn-sm" data-action="edit-user" data-user-id="${Number(u.id)}">Sửa quyền</button>
            <button type="button" class="btn btn-amber btn-sm" data-action="reset-user-pw" data-user-id="${Number(u.id)}" data-username="${escapeHtml(u.username)}">Đổi MK</button>
            ${u.active_sessions > 0 ? `<button type="button" class="btn btn-outline btn-sm" data-action="revoke-user-sessions" data-user-id="${Number(u.id)}" data-username="${escapeHtml(u.username)}">Đá phiên</button>` : ""}
            ${canDisableOrDelete ? `<button type="button" class="btn btn-outline btn-sm" data-action="toggle-user-active" data-user-id="${Number(u.id)}" data-next-active="${!u.is_active}" data-username="${escapeHtml(u.username)}">${toggleLabel}</button>` : ""}
            ${canDisableOrDelete ? `<button type="button" class="btn btn-danger btn-sm" data-action="delete-user" data-user-id="${Number(u.id)}" data-username="${escapeHtml(u.username)}">Xóa</button>` : ""}
          </div>
        </td>
      </tr>
    `;
  }).join("");
}

function renderRbacMatrix() {
  const tbody = document.getElementById("rbacMatrixBody");
  if (!tbody) return;
  const roles = ["super_admin", "technician", "viewer"];
  tbody.innerHTML = RBAC_PERMISSION_CATALOG.map(item => {
    const cells = roles.map(r => {
      const ok = (RBAC_ROLES[r] && RBAC_ROLES[r].permissions || []).includes(item.key);
      return `<td style="text-align:center;">${ok ? '<span class="badge badge-online">✓ Có</span>' : '<span class="cell-sub">—</span>'}</td>`;
    }).join("");
    return `
      <tr>
        <td>
          <div class="cell-stack">
            <span class="badge badge-soft" style="width:fit-content;">${escapeHtml(item.group)}</span>
            <code class="mono" style="font-size:11.5px;">${escapeHtml(item.key)}</code>
          </div>
        </td>
        <td>${escapeHtml(item.label)}</td>
        ${cells}
      </tr>
    `;
  }).join("");
}

function debouncedLoadAuditLogs() {
  if (auditDebounceTimer) clearTimeout(auditDebounceTimer);
  auditDebounceTimer = setTimeout(() => loadAuditLogs(), 300);
}

async function loadAuditLogs() {
  if (!hasPermission("users.manage") || !isUsingSupabaseBackend()) return;
  const tbody = document.getElementById("auditLogsTableBody");
  if (!tbody) return;
  const actor = (document.getElementById("txtAuditActorFilter") ? document.getElementById("txtAuditActorFilter").value : "").trim();
  const actionFilter = document.getElementById("selAuditActionFilter") ? document.getElementById("selAuditActionFilter").value : "";

  try {
    const res = await apiPost({
      action: "get_audit_logs",
      actor,
      action_filter: actionFilter
    });
    if (res && res.status === "ok" && Array.isArray(res.logs)) {
      state.auditLogs = res.logs;
      if (res.logs.length === 0) {
        tbody.innerHTML = `<tr><td colspan="5" style="text-align:center; padding:24px; color:var(--text-secondary);">Chưa có nhật ký thao tác nào khớp bộ lọc.</td></tr>`;
        return;
      }
      tbody.innerHTML = res.logs.map(l => {
        const detailsStr = l.details && Object.keys(l.details).length > 0 ? JSON.stringify(l.details) : "—";
        return `
          <tr>
            <td class="mono" style="font-size:11.5px;">${escapeHtml(formatIsoVn(l.created_at))}</td>
            <td>
              <div class="cell-stack">
                <strong class="mono">${escapeHtml(l.actor_username || "system")}</strong>
                <span class="cell-sub">${escapeHtml(l.actor_role || "")}</span>
              </div>
            </td>
            <td><span class="badge badge-proj mono">${escapeHtml(l.action)}</span></td>
            <td class="mono" style="font-size:12px;">${escapeHtml(l.target || "—")}</td>
            <td class="mono" style="font-size:11px; color:var(--text-secondary); max-width:340px; word-break:break-word;">${escapeHtml(detailsStr)}</td>
          </tr>
        `;
      }).join("");
    }
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="5" style="text-align:center; padding:24px; color:var(--accent-red-text);">Lỗi tải nhật ký: ${escapeHtml(err.message)}</td></tr>`;
  }
}

function setUserFormFeedback(type, msg) {
  const fb = document.getElementById("userFormFeedback");
  if (!fb) return;
  if (!type) {
    fb.hidden = true;
    fb.textContent = "";
    fb.className = "modal-feedback";
    return;
  }
  fb.hidden = false;
  fb.className = `modal-feedback is-${type}`;
  fb.textContent = msg;
}

function openUserFormModal(userId) {
  if (!requirePermission("users.manage")) return;
  const userObj = userId ? (state.usersList || []).find(u => Number(u.id) === Number(userId)) : null;

  document.getElementById("hidUserEditId").value = userObj ? String(userObj.id) : "";
  document.getElementById("modalUserFormTitle").textContent = userObj
    ? `Chỉnh Sửa Tài Khoản: @${userObj.username}`
    : "Tạo Tài Khoản Mới";

  const userInp = document.getElementById("txtUserFormUsername");
  const nameInp = document.getElementById("txtUserFormFullName");
  const passRow = document.getElementById("rowUserFormPassword");
  const passInp = document.getElementById("txtUserFormPassword");
  const roleSel = document.getElementById("selUserFormRole");
  const projInp = document.getElementById("txtUserFormProjects");
  const activeChk = document.getElementById("chkUserFormActive");

  if (userObj) {
    userInp.value = userObj.username || "";
    userInp.disabled = true;
    nameInp.value = userObj.full_name || "";
    passRow.hidden = true;
    passInp.required = false;
    passInp.value = "";
    roleSel.value = userObj.role || "viewer";
    projInp.value = Array.isArray(userObj.allowed_projects) ? userObj.allowed_projects.join(", ") : "";
    activeChk.checked = !!userObj.is_active;
  } else {
    userInp.value = "";
    userInp.disabled = false;
    nameInp.value = "";
    passRow.hidden = false;
    passInp.required = true;
    passInp.value = "";
    roleSel.value = "technician";
    projInp.value = "";
    activeChk.checked = true;
  }

  setUserFormFeedback(null, "");
  renderUserPermOverridesEditor(
    userObj ? (userObj.extra_permissions || []) : [],
    userObj ? (userObj.revoked_permissions || []) : []
  );
  document.getElementById("modalUserForm").classList.add("open");
}

function renderUserPermOverridesEditor(presetExtra, presetRevoked) {
  const grid = document.getElementById("userPermOverridesGrid");
  if (!grid) return;
  const role = document.getElementById("selUserFormRole") ? document.getElementById("selUserFormRole").value : "technician";
  const basePerms = (RBAC_ROLES[role] && RBAC_ROLES[role].permissions) || [];

  let curExtra = Array.isArray(presetExtra) ? presetExtra : null;
  let curRevoked = Array.isArray(presetRevoked) ? presetRevoked : null;
  if (!curExtra || !curRevoked) {
    curExtra = [];
    curRevoked = [];
    grid.querySelectorAll("select[data-perm-key]").forEach(sel => {
      if (sel.value === "grant") curExtra.push(sel.getAttribute("data-perm-key"));
      if (sel.value === "revoke") curRevoked.push(sel.getAttribute("data-perm-key"));
    });
  }

  grid.innerHTML = RBAC_PERMISSION_CATALOG.map(item => {
    const inBase = basePerms.includes(item.key);
    let mode = "default";
    if (curExtra.includes(item.key) && !inBase) mode = "grant";
    else if (curRevoked.includes(item.key) && inBase) mode = "revoke";
    const cls = mode === "grant" ? "is-grant" : (mode === "revoke" ? "is-revoke" : "");
    return `
      <div class="perm-override-item ${cls}">
        <div class="perm-override-meta">
          <div class="perm-override-name">${escapeHtml(item.label)}</div>
          <div class="perm-override-key mono">${escapeHtml(item.key)} · Vai trò: ${inBase ? "Có" : "Không"}</div>
        </div>
        <select class="select-control perm-override-select" data-perm-key="${escapeHtml(item.key)}" data-in-base="${inBase ? "1" : "0"}" onchange="onPermOverrideSelectChange(this)">
          <option value="default" ${mode === "default" ? "selected" : ""}>Mặc định (${inBase ? "Bật" : "Tắt"})</option>
          ${!inBase ? `<option value="grant" ${mode === "grant" ? "selected" : ""}>+ Cấp thêm</option>` : ""}
          ${inBase ? `<option value="revoke" ${mode === "revoke" ? "selected" : ""}>- Thu hồi</option>` : ""}
        </select>
      </div>
    `;
  }).join("");
}

function onPermOverrideSelectChange(sel) {
  const card = sel.closest(".perm-override-item");
  if (!card) return;
  card.classList.remove("is-grant", "is-revoke");
  if (sel.value === "grant") card.classList.add("is-grant");
  if (sel.value === "revoke") card.classList.add("is-revoke");
}

async function submitUserForm(event) {
  event.preventDefault();
  if (!requirePermission("users.manage")) return;
  const editId = document.getElementById("hidUserEditId").value.trim();
  const username = document.getElementById("txtUserFormUsername").value.trim().toLowerCase();
  const fullName = document.getElementById("txtUserFormFullName").value.trim();
  const password = document.getElementById("txtUserFormPassword").value;
  const role = document.getElementById("selUserFormRole").value;
  const rawProjects = document.getElementById("txtUserFormProjects").value || "";
  const isActive = !!document.getElementById("chkUserFormActive").checked;

  const allowedProjects = rawProjects.split(",").map(s => s.trim()).filter(Boolean);
  const extraPermissions = [];
  const revokedPermissions = [];
  document.querySelectorAll("#userPermOverridesGrid select[data-perm-key]").forEach(sel => {
    const key = sel.getAttribute("data-perm-key");
    if (sel.value === "grant") extraPermissions.push(key);
    if (sel.value === "revoke") revokedPermissions.push(key);
  });

  const btn = document.getElementById("btnSubmitUserForm");
  if (btn) btn.disabled = true;
  setUserFormFeedback("loading", "⏳ Đang lưu thông tin tài khoản...");

  try {
    const payload = editId
      ? {
          action: "update_user",
          user_id: Number(editId),
          full_name: fullName,
          role,
          extra_permissions: extraPermissions,
          revoked_permissions: revokedPermissions,
          allowed_projects: allowedProjects,
          is_active: isActive
        }
      : {
          action: "create_user",
          username,
          full_name: fullName,
          password,
          role,
          extra_permissions: extraPermissions,
          revoked_permissions: revokedPermissions,
          allowed_projects: allowedProjects,
          is_active: isActive
        };

    const res = await apiPost(payload);
    if (res && res.status === "ok") {
      closeModal("modalUserForm");
      showToast(`✔ ${res.message || "Đã lưu tài khoản thành công!"}`);
      await refreshUsersAndAuditTab();
      syncCurrentUserSession();
    } else {
      setUserFormFeedback("error", (res && res.message) || "Không thể lưu tài khoản.");
    }
  } catch (err) {
    setUserFormFeedback("error", `Lỗi kết nối: ${err.message}`);
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function toggleUserActive(userId, nextActive, username) {
  if (!requirePermission("users.manage")) return;
  const verb = nextActive ? "mở khóa" : "khóa";
  if (typeof confirm === "function" && !confirm(`Bạn chắc chắn muốn ${verb} tài khoản "@${username}"?`)) return;
  try {
    const res = await apiPost({ action: "update_user", user_id: userId, is_active: nextActive });
    if (res && res.status === "ok") {
      showToast(`✔ Đã ${verb} tài khoản "@${username}".`);
      refreshUsersAndAuditTab();
    } else {
      showToast(`❌ ${(res && res.message) || "Thao tác thất bại"}`, true);
    }
  } catch (err) {
    showToast(`❌ Lỗi: ${err.message}`, true);
  }
}

function openResetPasswordModal(userId, username) {
  if (!requirePermission("users.manage")) return;
  document.getElementById("hidResetPassUserId").value = String(userId);
  document.getElementById("lblResetPassUsername").textContent = `@${username}`;
  document.getElementById("txtResetPassNew").value = "";
  document.getElementById("txtResetPassConfirm").value = "";
  document.getElementById("modalResetPassword").classList.add("open");
}

async function submitResetUserPassword(event) {
  event.preventDefault();
  if (!requirePermission("users.manage")) return;
  const userId = Number(document.getElementById("hidResetPassUserId").value);
  const p1 = document.getElementById("txtResetPassNew").value;
  const p2 = document.getElementById("txtResetPassConfirm").value;
  if (p1.length < 6) {
    showToast("❌ Mật khẩu mới phải có ít nhất 6 ký tự!", true);
    return;
  }
  if (p1 !== p2) {
    showToast("❌ Xác nhận mật khẩu không khớp!", true);
    return;
  }
  const btn = document.getElementById("btnSubmitResetPass");
  if (btn) btn.disabled = true;
  try {
    const res = await apiPost({ action: "reset_user_password", user_id: userId, new_password: p1 });
    if (res && res.status === "ok") {
      closeModal("modalResetPassword");
      showToast(`✔ ${res.message}`);
      refreshUsersAndAuditTab();
    } else {
      showToast(`❌ ${(res && res.message) || "Không thể đặt lại mật khẩu"}`, true);
    }
  } catch (err) {
    showToast(`❌ Lỗi: ${err.message}`, true);
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function revokeUserSessions(userId, username) {
  if (!requirePermission("users.manage")) return;
  if (typeof confirm === "function" && !confirm(`Đăng xuất toàn bộ phiên làm việc của "@${username}"?`)) return;
  try {
    const res = await apiPost({ action: "revoke_user_sessions", user_id: userId });
    if (res && res.status === "ok") {
      showToast(`✔ ${res.message}`);
      refreshUsersAndAuditTab();
    } else {
      showToast(`❌ ${(res && res.message) || "Không thể thu hồi phiên"}`, true);
    }
  } catch (err) {
    showToast(`❌ Lỗi: ${err.message}`, true);
  }
}

async function deleteUserAccount(userId, username) {
  if (!requirePermission("users.manage")) return;
  if (typeof confirm === "function" && !confirm(`Xóa vĩnh viễn tài khoản "@${username}"?`)) return;
  try {
    const res = await apiPost({ action: "delete_user", user_id: userId });
    if (res && res.status === "ok") {
      showToast(`🗑️ ${res.message}`);
      refreshUsersAndAuditTab();
    } else {
      showToast(`❌ ${(res && res.message) || "Không thể xóa tài khoản"}`, true);
    }
  } catch (err) {
    showToast(`❌ Lỗi: ${err.message}`, true);
  }
}

function openChangePasswordModal() {
  const sess = getStoredAuthSession();
  if (!sess || sess.mode !== "supabase_rbac") {
    showToast("⚠️ Đổi mật khẩu chỉ khả dụng khi đăng nhập bằng Supabase RBAC.", true);
    return;
  }
  document.getElementById("txtChangePassOld").value = "";
  document.getElementById("txtChangePassNew").value = "";
  document.getElementById("txtChangePassConfirm").value = "";
  document.getElementById("modalChangePassword").classList.add("open");
}

async function submitChangeMyPassword(event) {
  event.preventDefault();
  const oldPassword = document.getElementById("txtChangePassOld").value;
  const newPassword = document.getElementById("txtChangePassNew").value;
  const confirmPass = document.getElementById("txtChangePassConfirm").value;
  if (newPassword.length < 6) {
    showToast("❌ Mật khẩu mới phải có ít nhất 6 ký tự!", true);
    return;
  }
  if (newPassword !== confirmPass) {
    showToast("❌ Mật khẩu xác nhận không khớp!", true);
    return;
  }
  const btn = document.getElementById("btnSubmitChangeMyPass");
  if (btn) btn.disabled = true;
  try {
    const res = await apiPost({
      action: "change_password",
      old_password: oldPassword,
      new_password: newPassword
    });
    if (res && res.status === "ok") {
      closeModal("modalChangePassword");
      showToast(`✔ ${res.message || "Đã đổi mật khẩu thành công!"}`);
    } else {
      showToast(`❌ ${(res && res.message) || "Không thể đổi mật khẩu"}`, true);
    }
  } catch (err) {
    showToast(`❌ Lỗi: ${err.message}`, true);
  } finally {
    if (btn) btn.disabled = false;
  }
}

// ============================================================================
// SERVICE / MACHINE API TOKENS (sgl_svc_...) & LEGACY AUTH CUTOVER
// ============================================================================
let lastRevealedApiToken = "";

function closeRevealedApiToken() {
  lastRevealedApiToken = "";
  const box = document.getElementById("apiTokenRevealBox");
  const inp = document.getElementById("txtRevealedApiToken");
  if (inp) inp.value = "";
  if (box) box.hidden = true;
}

async function loadApiTokensPanel() {
  if (!hasPermission("users.manage") || !isUsingSupabaseBackend()) return;
  try {
    const res = await apiPost({ action: "list_api_tokens" });
    if (res && res.status === "ok") {
      state.apiTokens = Array.isArray(res.tokens) ? res.tokens : [];
      state.securityStatus = res.security_status || null;
      renderApiTokensPanel();
    } else if (res && res.message) {
      showToast(`❌ Không thể tải danh sách Service Token: ${res.message}`, true);
    }
  } catch (err) {
    showToast(`❌ Lỗi tải Service Token: ${err.message}`, true);
  }
}

function renderApiTokensPanel() {
  const sec = state.securityStatus || {};
  const statusBadge = document.getElementById("lblLegacyAuthStatus");
  const bcryptEl = document.getElementById("lblAdminBcryptStatus");
  const cronEl = document.getElementById("lblActiveCronTokens");
  const printEl = document.getElementById("lblActivePrintTokens");
  const toggleBtn = document.getElementById("btnToggleLegacyAuth");

  if (statusBadge) {
    if (sec.legacy_auth_disabled) {
      statusBadge.className = "badge badge-online";
      statusBadge.textContent = "Đã tắt Legacy Auth";
    } else {
      statusBadge.className = "badge badge-slow";
      statusBadge.textContent = "Đang bật (Giai đoạn chuyển tiếp)";
    }
  }
  if (bcryptEl) bcryptEl.textContent = sec.admin_has_bcrypt ? "Sẵn sàng" : "Chưa chuyển đổi";
  if (cronEl) cronEl.textContent = String(sec.active_cron_tokens || 0);
  if (printEl) printEl.textContent = String(sec.active_print_tokens || 0);
  if (toggleBtn) {
    toggleBtn.textContent = sec.legacy_auth_disabled
      ? "Mở lại Legacy Auth (Khẩn cấp)"
      : "🔒 Tắt vĩnh viễn Legacy Auth";
  }

  const tbody = document.getElementById("apiTokensTableBody");
  if (!tbody) return;
  const rows = Array.isArray(state.apiTokens) ? state.apiTokens : [];
  if (rows.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; padding:24px; color:var(--text-secondary);">Chưa có Service Token nào. Hãy tạo token <code>cron_sync</code> và <code>print_host</code> trước khi tắt Legacy Auth.</td></tr>`;
    return;
  }

  tbody.innerHTML = rows.map(t => {
    const perms = Array.isArray(t.permissions) ? t.permissions.join(", ") : "";
    const statusHtml = t.is_active
      ? `<span class="badge badge-online">Đang hoạt động</span>`
      : t.revoked_at
        ? `<span class="badge badge-offline">Đã thu hồi</span>`
        : `<span class="badge badge-slow">Hết hạn</span>`;
    const expTxt = t.expires_at ? formatIsoVn(t.expires_at) : "Không hết hạn";
    const lastUsedTxt = t.last_used_at ? formatIsoVn(t.last_used_at) : "Chưa dùng";
    const actionHtml = t.is_active
      ? `<button type="button" class="btn btn-outline btn-sm" data-action="revoke-api-token" data-token-id="${Number(t.id)}" data-token-name="${escapeHtml(t.name || "")}">Thu hồi</button>`
      : `<span style="color:var(--text-secondary); font-size:12px;">—</span>`;

    return `
      <tr>
        <td>
          <div style="font-weight:600;">${escapeHtml(t.name || "")}</div>
          <div class="mono" style="font-size:11px; color:var(--text-secondary);">${escapeHtml(t.token_prefix || "")}</div>
        </td>
        <td><span class="badge badge-soft mono">${escapeHtml(t.scope || "")}</span></td>
        <td style="font-size:12px; color:var(--text-secondary);">${escapeHtml(perms)}</td>
        <td style="font-size:12px;">
          <div>Dùng: ${escapeHtml(lastUsedTxt)}</div>
          <div style="color:var(--text-secondary);">Hạn: ${escapeHtml(expTxt)}</div>
        </td>
        <td>${statusHtml}</td>
        <td style="text-align:right;">${actionHtml}</td>
      </tr>
    `;
  }).join("");
}

async function handleCreateApiToken(event) {
  event.preventDefault();
  if (!requirePermission("users.manage")) return;
  const nameEl = document.getElementById("txtNewApiTokenName");
  const scopeEl = document.getElementById("selNewApiTokenScope");
  const expEl = document.getElementById("selNewApiTokenExpiry");
  const btn = document.getElementById("btnCreateApiToken");
  const name = (nameEl ? nameEl.value : "").trim();
  const scope = scopeEl ? scopeEl.value : "cron_sync";
  const expiresDays = parseInt(expEl ? expEl.value : "0", 10) || 0;
  if (name.length < 2) {
    showToast("❌ Vui lòng nhập tên Service Token (tối thiểu 2 ký tự)!", true);
    return;
  }

  if (btn) btn.disabled = true;
  try {
    const res = await apiPost({
      action: "create_api_token",
      name,
      scope,
      expires_days: expiresDays
    });
    if (res && res.status === "ok" && res.token) {
      lastRevealedApiToken = res.token;
      const box = document.getElementById("apiTokenRevealBox");
      const inp = document.getElementById("txtRevealedApiToken");
      if (inp) inp.value = res.token;
      if (box) box.hidden = false;
      if (nameEl) nameEl.value = "";
      showToast(`✔ Đã tạo Service Token "${name}" (${scope})! Hãy sao chép ngay.`);
      loadApiTokensPanel();
    } else {
      showToast(`❌ ${(res && res.message) || "Không thể tạo Service Token"}`, true);
    }
  } catch (err) {
    showToast(`❌ Lỗi tạo Service Token: ${err.message}`, true);
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function copyRevealedApiToken() {
  if (!lastRevealedApiToken) return;
  try {
    await navigator.clipboard.writeText(lastRevealedApiToken);
    showToast("✔ Đã sao chép Service Token vào clipboard!");
  } catch (err) {
    const inp = document.getElementById("txtRevealedApiToken");
    if (inp && typeof inp.select === "function") inp.select();
    showToast("Hãy nhấn Ctrl+C để sao chép token từ ô hiển thị.");
  }
}

async function syncRevealedTokenToLocalHost() {
  if (!lastRevealedApiToken) return;
  const baseCandidates = (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1")
    ? [window.location.origin]
    : ["http://127.0.0.1:8080", "http://localhost:8080"];
  for (const baseUrl of baseCandidates) {
    try {
      const resp = await fetch(`${baseUrl}/api/sync_admin_token`, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({
          auth_token: lastRevealedApiToken,
          webhook_url: DEFAULT_GAS_WEBHOOK_URL,
          force_replace: true
        })
      });
      if (resp.ok) {
        const data = await resp.json();
        if (data && data.status === "ok") {
          showToast("✔ Đã lưu Service Token xuống PC xưởng (.sgl_local_token)!");
          return;
        }
      }
    } catch (e) {}
  }
  showToast("❌ Không tìm thấy máy chủ cục bộ (localhost:8080). Hãy chắc chắn đã bật web_server.py trên máy này.", true);
}

async function revokeApiToken(tokenId, tokenName) {
  if (!requirePermission("users.manage") || !tokenId) return;
  if (typeof confirm === "function" && !confirm(`Thu hồi vĩnh viễn Service Token "${tokenName || tokenId}"?`)) {
    return;
  }
  try {
    const res = await apiPost({ action: "revoke_api_token", token_id: tokenId });
    if (res && res.status === "ok") {
      showToast(`🗑️ ${res.message || "Đã thu hồi Service Token."}`);
      loadApiTokensPanel();
    } else {
      showToast(`❌ ${(res && res.message) || "Không thể thu hồi token"}`, true);
    }
  } catch (err) {
    showToast(`❌ Lỗi thu hồi token: ${err.message}`, true);
  }
}

async function toggleLegacyAuthPolicy() {
  if (!requirePermission("users.manage")) return;
  const sec = state.securityStatus || {};
  const nextDisabled = !sec.legacy_auth_disabled;
  const confirmMsg = nextDisabled
    ? "Tắt vĩnh viễn Legacy Auth và xóa khóa V2 cũ trên cả Supabase lẫn Google Apps Script?\n\nHãy đảm bảo GitHub Secret SGL_AUTH_TOKEN và máy in xưởng đã chuyển sang Service Token (sgl_svc_...)."
    : "Bật lại chế độ tương thích Legacy Auth tạm thời?";
  if (typeof confirm === "function" && !confirm(confirmMsg)) {
    return;
  }

  try {
    const sbRes = await apiPost({
      action: "set_legacy_auth_disabled",
      disabled: nextDisabled
    });
    if (!sbRes || sbRes.status !== "ok") {
      showToast(`❌ ${(sbRes && sbRes.message) || "Không thể cập nhật chính sách trên Supabase"}`, true);
      return;
    }

    let gasSynced = false;
    try {
      const gasRes = await apiGasPost({
        action: "set_legacy_auth_disabled",
        disabled: nextDisabled
      });
      gasSynced = !!(gasRes && gasRes.status === "ok");
    } catch (e) {}

    if (gasSynced) {
      showToast(`✔ ${sbRes.message} (Đã đồng bộ cả Google Apps Script)`);
    } else {
      showToast(`⚠️ ${sbRes.message} — Nhưng chưa đồng bộ được sang Google Apps Script, hãy kiểm tra lại kết nối GAS.`, true);
    }
    loadApiTokensPanel();
  } catch (err) {
    showToast(`❌ Lỗi cập nhật chính sách: ${err.message}`, true);
  }
}
