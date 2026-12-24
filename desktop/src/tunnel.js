"use strict";

const cp = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const TRYCLOUDFLARE_RE = /https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/;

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

function findCloudflaredExecutable(options = {}) {
  const platform = options.platform || process.platform;
  const existsSync = options.existsSync || fs.existsSync;
  const spawnSync = options.spawnSync || cp.spawnSync;
  const extraDirs = Array.isArray(options.extraDirs) ? options.extraDirs : [];
  const binaryName = platform === "win32" ? "cloudflared.exe" : "cloudflared";

  for (const dir of extraDirs) {
    if (!dir) continue;
    const candidate = path.join(dir, binaryName);
    try {
      if (existsSync(candidate)) return candidate;
    } catch (_) {
      // Tiếp tục kiểm tra thư mục khác
    }
  }

  if (platform === "win32") {
    return findViaPathLookup("where", "cloudflared.exe", spawnSync)
      || findViaPathLookup("where", "cloudflared", spawnSync);
  }
  return findViaPathLookup("which", "cloudflared", spawnSync);
}

function createTunnelManager(options = {}) {
  const port = Number(options.port) || 8080;
  const extraDirs = Array.isArray(options.extraDirs) ? options.extraDirs : [];
  const spawnFn = options.spawn || cp.spawn;
  const onUrl = typeof options.onUrl === "function" ? options.onUrl : null;
  const onStatusChange = typeof options.onStatusChange === "function" ? options.onStatusChange : null;
  const retryDelaysSec = Array.isArray(options.retryDelaysSec) && options.retryDelaysSec.length > 0
    ? options.retryDelaysSec
    : [30, 60, 120, 180];
  const reconnectDelaySec = Number(options.reconnectDelaySec) > 0 ? Number(options.reconnectDelaySec) : 15;
  const findBinaryFn = typeof options.findBinary === "function"
    ? options.findBinary
    : () => findCloudflaredExecutable({ extraDirs });

  const state = {
    running: false,
    status: "stopped",
    url: "",
    binaryFound: false,
    binaryPath: "",
    lastError: "",
    cloudSynced: false,
  };

  let binaryChecked = false;
  let activeProc = null;
  let retryTimer = null;
  let attempt = 0;

  function emitChange() {
    if (onStatusChange) {
      try {
        onStatusChange(getState());
      } catch (_) {}
    }
  }

  function clearRetryTimer() {
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
  }

  function refreshBinaryCheck() {
    const found = findBinaryFn() || "";
    binaryChecked = true;
    state.binaryFound = Boolean(found);
    state.binaryPath = found;
    return found;
  }

  function spawnOnce() {
    if (!state.running) return;
    if (!state.binaryPath) {
      refreshBinaryCheck();
    }
    if (!state.binaryPath) {
      state.running = false;
      state.status = "binary_missing";
      state.lastError = "Không tìm thấy cloudflared (vẫn in từ xa qua Supabase Cloud bình thường)";
      emitChange();
      return;
    }

    let proc = null;
    let gotUrl = false;
    let hitRateLimit = false;
    let exitHandled = false;

    const handleLine = (rawLine) => {
      const line = String(rawLine || "");
      if (!line) return;
      if (line.includes("429") || line.includes("Tunnelstore request failed")) {
        hitRateLimit = true;
      }
      if (!gotUrl) {
        const m = line.match(TRYCLOUDFLARE_RE);
        if (m) {
          gotUrl = true;
          attempt = 0;
          state.status = "online";
          state.url = m[0];
          state.cloudSynced = false;
          state.lastError = "";
          emitChange();
          if (onUrl) {
            Promise.resolve()
              .then(() => onUrl(m[0]))
              .catch(() => {});
          }
        }
      }
    };

    const attachStream = (stream) => {
      if (!stream || typeof stream.on !== "function") return;
      let remainder = "";
      stream.on("data", (chunk) => {
        remainder += String(chunk);
        const lines = remainder.split(/\r?\n/);
        remainder = lines.pop() || "";
        for (const line of lines) handleLine(line);
      });
      stream.on("end", () => {
        if (remainder) {
          handleLine(remainder);
          remainder = "";
        }
      });
    };

    const onProcessExit = (code) => {
      if (exitHandled) return;
      exitHandled = true;
      if (activeProc === proc) activeProc = null;
      if (!state.running) return;

      const hadUrl = gotUrl;
      state.url = "";
      state.cloudSynced = false;
      state.status = "retrying";

      let delaySec;
      if (hadUrl) {
        delaySec = reconnectDelaySec;
        state.lastError = `Cloudflare Tunnel vừa ngắt kết nối — tự kết nối lại sau ${delaySec}s...`;
      } else {
        delaySec = retryDelaysSec[Math.min(attempt, retryDelaysSec.length - 1)];
        attempt += 1;
        state.lastError = hitRateLimit
          ? `Cloudflare tạm giới hạn tạo link (HTTP 429) — tự thử lại sau ${delaySec}s.`
          : `Chưa tạo được Cloudflare Tunnel (mã ${code === null || code === undefined ? "?" : code}) — tự thử lại sau ${delaySec}s.`;
      }
      emitChange();

      clearRetryTimer();
      retryTimer = setTimeout(() => {
        retryTimer = null;
        if (state.running) {
          state.status = "starting";
          emitChange();
          spawnOnce();
        }
      }, delaySec * 1000);
      if (retryTimer && typeof retryTimer.unref === "function") {
        retryTimer.unref();
      }
    };

    try {
      proc = spawnFn(state.binaryPath, ["tunnel", "--url", `http://127.0.0.1:${port}`], {
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      activeProc = proc;
      attachStream(proc.stdout);
      attachStream(proc.stderr);
      proc.on("error", (err) => {
        state.lastError = `Lỗi khởi chạy cloudflared: ${err && err.message ? err.message : String(err)}`;
        onProcessExit(-1);
      });
      proc.on("close", (code) => onProcessExit(code));
    } catch (err) {
      state.lastError = `Lỗi khởi chạy cloudflared: ${err && err.message ? err.message : String(err)}`;
      onProcessExit(-1);
    }
  }

  function start() {
    if (state.running) {
      return { ok: true, code: "ALREADY_RUNNING", state: getState() };
    }
    const found = refreshBinaryCheck();
    if (!found) {
      state.running = false;
      state.status = "binary_missing";
      state.url = "";
      state.cloudSynced = false;
      state.lastError = "Không tìm thấy cloudflared (vẫn in từ xa qua Supabase Cloud bình thường)";
      emitChange();
      return { ok: false, code: "BINARY_MISSING", state: getState() };
    }

    clearRetryTimer();
    attempt = 0;
    state.running = true;
    state.status = "starting";
    state.url = "";
    state.cloudSynced = false;
    state.lastError = "";
    emitChange();
    spawnOnce();
    return { ok: true, code: "STARTING", state: getState() };
  }

  function stop() {
    clearRetryTimer();
    state.running = false;
    const proc = activeProc;
    activeProc = null;
    if (proc) {
      try {
        proc.kill();
      } catch (_) {}
    }
    state.status = "stopped";
    state.url = "";
    state.cloudSynced = false;
    state.lastError = "";
    emitChange();
    return getState();
  }

  function markCloudSynced(val) {
    state.cloudSynced = Boolean(val);
    emitChange();
  }

  function getState() {
    if (!state.running && !binaryChecked) {
      refreshBinaryCheck();
    }
    return { ...state };
  }

  return {
    start,
    stop,
    markCloudSynced,
    getState,
  };
}

module.exports = {
  findCloudflaredExecutable,
  createTunnelManager,
};
