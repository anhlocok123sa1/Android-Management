"use strict";

const cp = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

function sanitizeAnydeskId(rawId) {
  if (rawId === null || rawId === undefined) return "";
  const str = String(rawId).trim();
  if (!str) return "";
  const upper = str.toUpperCase();
  if (upper.includes("CHƯA") || upper.includes("KHONG")) return "";
  const digits = str.replace(/\D/g, "");
  if (digits.length < 6) return "";
  return digits;
}

function findViaPathLookup(cmd, arg, spawnSync) {
  try {
    const res = spawnSync(cmd, [arg], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 3000,
    });
    if (res && res.status === 0 && res.stdout) {
      const firstLine = String(res.stdout)
        .split(/\r?\n/)
        .map((s) => s.trim())
        .find(Boolean);
      if (firstLine) return firstLine;
    }
  } catch (_) {
    // Bỏ qua lỗi khi không có lệnh lookup
  }
  return null;
}

const ANYDESK_CACHE_TTL_MS = 60000;
let _anydeskExeCache = { value: null, expiresAt: 0 };

function findAnydeskExecutable(options = {}) {
  const platform = options.platform || process.platform;
  const env = options.env || process.env;
  const existsSync = options.existsSync || fs.existsSync;
  const spawnSync = options.spawnSync || cp.spawnSync;
  const home = env.HOME || env.USERPROFILE || os.homedir();
  const useCache = !options.forceRefresh && !options.platform && !options.env && !options.existsSync && !options.spawnSync;

  if (useCache && _anydeskExeCache.expiresAt > Date.now()) {
    return _anydeskExeCache.value;
  }

  let candidates = [];
  if (platform === "win32") {
    candidates = [
      env["ProgramFiles(x86)"] ? path.win32.join(env["ProgramFiles(x86)"], "AnyDesk", "AnyDesk.exe") : "",
      env.ProgramFiles ? path.win32.join(env.ProgramFiles, "AnyDesk", "AnyDesk.exe") : "",
      env.LocalAppData ? path.win32.join(env.LocalAppData, "AnyDesk", "AnyDesk.exe") : "",
      env.AppData ? path.win32.join(env.AppData, "AnyDesk", "AnyDesk.exe") : "",
      env.USERPROFILE ? path.win32.join(env.USERPROFILE, "Downloads", "AnyDesk.exe") : "",
      env.USERPROFILE ? path.win32.join(env.USERPROFILE, "Desktop", "AnyDesk.exe") : "",
    ].filter(Boolean);
  } else if (platform === "darwin") {
    candidates = [
      "/Applications/AnyDesk.app/Contents/MacOS/AnyDesk",
      home ? path.posix.join(home, "Applications", "AnyDesk.app", "Contents", "MacOS", "AnyDesk") : "",
    ].filter(Boolean);
  } else {
    candidates = [
      "/usr/bin/anydesk",
      "/usr/local/bin/anydesk",
      "/snap/bin/anydesk",
    ];
  }

  let found = null;
  for (const candidate of candidates) {
    try {
      if (existsSync(candidate)) {
        found = candidate;
        break;
      }
    } catch (_) {
      // Tiếp tục kiểm tra đường dẫn khác
    }
  }

  if (!found) {
    if (platform === "win32") {
      found = findViaPathLookup("where", "AnyDesk.exe", spawnSync);
    } else {
      found = findViaPathLookup("which", "anydesk", spawnSync);
    }
  }

  if (useCache) {
    _anydeskExeCache = { value: found, expiresAt: Date.now() + ANYDESK_CACHE_TTL_MS };
  }
  return found;
}

function loadFallbackAnydeskPassword(baseDirs = []) {
  const fromEnv = String(process.env.SGL_ANYDESK_PASS || "").trim();
  if (fromEnv) return fromEnv;
  for (const dir of baseDirs) {
    if (!dir) continue;
    const secretFile = path.join(dir, ".sgl_local_secret");
    try {
      if (fs.existsSync(secretFile)) {
        const val = fs.readFileSync(secretFile, "utf8").trim();
        if (val) return val;
      }
    } catch (_) {
      // Không log lỗi hay nội dung bí mật
    }
  }
  return "";
}

function openAnydeskSession(adId, password = "", options = {}) {
  const cleanId = sanitizeAnydeskId(adId);
  if (!cleanId) {
    return {
      ok: false,
      mode: "invalid",
      message: "Mã AnyDesk ID không hợp lệ hoặc thiết bị chưa có AnyDesk!",
    };
  }

  const platform = options.platform || process.platform;
  const effectivePass = String(password || "").trim() || loadFallbackAnydeskPassword(options.secretBaseDirs || []);

  if (effectivePass && typeof options.copyClipboard === "function") {
    try {
      options.copyClipboard(effectivePass);
    } catch (_) {
      // Tiếp tục mở AnyDesk dù không chép được Clipboard
    }
  }

  const exe = findAnydeskExecutable(options);
  if (exe) {
    const spawnFn = options.spawn || cp.spawn;
    try {
      const proc = spawnFn(exe, [cleanId, "--with-password"], {
        detached: true,
        windowsHide: false,
        stdio: ["pipe", "ignore", "ignore"],
      });
      if (proc && proc.stdin) {
        if (typeof proc.stdin.on === "function") {
          proc.stdin.on("error", () => {});
        }
        const eol = platform === "win32" ? "\r\n" : "\n";
        proc.stdin.write(effectivePass + eol);
        proc.stdin.end();
      }
      if (proc && typeof proc.unref === "function") {
        proc.unref();
      }
      return {
        ok: true,
        mode: "cli",
        message: `Đang kết nối AnyDesk ID: ${cleanId} (Đã tự động nạp mật khẩu)`,
      };
    } catch (err) {
      return {
        ok: false,
        mode: "error",
        message: `Lỗi khởi chạy AnyDesk: ${err && err.message ? err.message : String(err)}`,
      };
    }
  }

  if (typeof options.openExternal === "function") {
    try {
      const maybePromise = options.openExternal(`anydesk:${cleanId}`);
      if (maybePromise && typeof maybePromise.catch === "function") {
        maybePromise.catch(() => {});
      }
      return {
        ok: true,
        mode: "uri",
        message: `Đã gọi giao thức anydesk:${cleanId} (mật khẩu đã chép vào Clipboard)`,
      };
    } catch (err) {
      return {
        ok: false,
        mode: "error",
        message: `Không thể mở giao thức AnyDesk: ${err && err.message ? err.message : String(err)}`,
      };
    }
  }

  return {
    ok: false,
    mode: "missing",
    message: "Không tìm thấy AnyDesk trên máy tính. Mật khẩu đã được sao chép vào Clipboard.",
  };
}

module.exports = {
  sanitizeAnydeskId,
  findAnydeskExecutable,
  loadFallbackAnydeskPassword,
  openAnydeskSession,
};
