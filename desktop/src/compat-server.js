"use strict";

const crypto = require("node:crypto");
const http = require("node:http");
const https = require("node:https");
const { URL } = require("node:url");

const {
  createMemoryTokenStore,
  mergeTokenSave,
  readJsonBody,
  isDirectLocalhostRequest,
  executeOpenAnydeskAction,
  executePrintLabelAction,
} = require("./bridge-core");
const { openAnydeskSession } = require("./anydesk");
const {
  detectLocalUsbPrinter,
  handleDesktopPrintLabel,
  probeLegacyPythonServer,
} = require("./usb-printer");

const DEFAULT_SUPABASE_RPC_URL = "https://ecxzwxjalcifpiuskdty.supabase.co/rest/v1/rpc/sgl_webhook";
const DEFAULT_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_-GlsGNPcgUkdJQ9Bhmfn8g_a9f1Cd46";
const ALLOWED_ORIGIN_EXACT = new Set(["https://anhlocok123sa1.github.io"]);
const LOCALHOST_ORIGIN_RE = /^http:\/\/(localhost|127\.0\.0\.1):(8080|1848\d|1849\d)$/i;
const PRINT_TICKET_RE = /^sgl_prtk_[0-9a-f]{64}$/;
const MAX_AUTH_CACHE_SIZE = 500;

function isAllowedCompatOrigin(origin, env = process.env) {
  const clean = String(origin || "").trim().replace(/\/+$/, "");
  if (!clean) return false;
  if (ALLOWED_ORIGIN_EXACT.has(clean) || LOCALHOST_ORIGIN_RE.test(clean)) {
    return true;
  }
  const extra = String((env && env.SGL_ALLOWED_ORIGINS) || "");
  for (const raw of extra.split(",")) {
    const candidate = raw.trim().replace(/\/+$/, "");
    if (candidate && clean === candidate) return true;
  }
  return false;
}

function postSupabaseRpc(payloadObj, options = {}) {
  const timeoutMs = Number(options.timeoutMs) || 10000;
  const rpcUrl = String(options.rpcUrl || process.env.SGL_SUPABASE_RPC_URL || DEFAULT_SUPABASE_RPC_URL).trim();
  const apikey = String(options.apikey || process.env.SGL_SUPABASE_PUBLISHABLE_KEY || DEFAULT_SUPABASE_PUBLISHABLE_KEY).trim();

  return new Promise((resolve, reject) => {
    let parsedUrl;
    try {
      parsedUrl = new URL(rpcUrl);
    } catch (err) {
      reject(err);
      return;
    }
    if (parsedUrl.protocol !== "https:") {
      reject(new Error("RPC URL bắt buộc dùng HTTPS"));
      return;
    }

    const body = Buffer.from(JSON.stringify({ payload: payloadObj || {} }), "utf8");
    const req = https.request(
      {
        hostname: parsedUrl.hostname,
        port: parsedUrl.port || 443,
        path: parsedUrl.pathname + parsedUrl.search,
        method: "POST",
        timeout: timeoutMs,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          Accept: "application/json",
          apikey,
          "Content-Length": body.length,
        },
      },
      (res) => {
        const chunks = [];
        let total = 0;
        res.on("data", (chunk) => {
          total += chunk.length;
          if (total <= 1024 * 1024) chunks.push(chunk);
        });
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          try {
            const parsed = JSON.parse(text);
            resolve(parsed && typeof parsed === "object" ? parsed : {});
          } catch (err) {
            reject(new Error(`Phản hồi Supabase không hợp lệ: ${err.message}`));
          }
        });
      }
    );
    req.on("timeout", () => {
      req.destroy(new Error("Kết nối Supabase timeout"));
    });
    req.on("error", reject);
    req.end(body);
  });
}

function createKillSwitchChecker(options = {}) {
  const rpcPost = options.rpcPost || postSupabaseRpc;
  const allowedTtlMs = Number(options.allowedTtlMs) || 10000;
  const blockedTtlMs = Number(options.blockedTtlMs) || 4000;
  let cache = null;

  async function check(force = false) {
    const now = Date.now();
    if (!force && cache && cache.expiresAt > now) {
      return cache.value;
    }

    let status;
    try {
      const res = await rpcPost({ action: "get_system_status" }, { timeoutMs: 8000 });
      if (!res || res.status !== "ok") {
        status = {
          allowed: false,
          code: "CLOUD_UNREACHABLE",
          message: "Không thể xác thực trạng thái hệ thống từ Cloud (Chế độ khóa an toàn Fail-Closed).",
        };
      } else if (res.kill_switch && res.kill_switch.enabled === true) {
        status = {
          allowed: false,
          code: "SYSTEM_DISABLED",
          message: String(res.kill_switch.message || "Hệ thống đang tạm ngưng hoạt động theo lệnh Quản trị viên."),
        };
      } else {
        status = {
          allowed: true,
          code: "OK",
          message: "",
        };
      }
    } catch (_) {
      status = {
        allowed: false,
        code: "CLOUD_UNREACHABLE",
        message: "Không thể kết nối máy chủ Cloud để xác thực trạng thái hệ thống (Fail-Closed).",
      };
    }

    cache = {
      expiresAt: now + (status.allowed ? allowedTtlMs : blockedTtlMs),
      value: status,
    };
    return status;
  }

  return { check };
}

function createRemoteAuthVerifier(options = {}) {
  const rpcPost = options.rpcPost || postSupabaseRpc;
  const cache = new Map();

  function setCache(key, entry, now) {
    if (cache.has(key)) cache.delete(key);
    if (cache.size >= MAX_AUTH_CACHE_SIZE) {
      for (const [k, v] of cache) {
        if (!v || v.expiresAt <= now) cache.delete(k);
      }
    }
    if (cache.size >= MAX_AUTH_CACHE_SIZE) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey !== undefined) cache.delete(oldestKey);
    }
    cache.set(key, entry);
  }

  async function verify(authToken, legacyToken = "", printTicket = "") {
    const ticket = String(printTicket || "").trim();
    const tok = String(authToken || "").trim();
    const leg = String(legacyToken || "").trim();

    if (ticket) {
      if (!PRINT_TICKET_RE.test(ticket)) {
        return { ok: false, message: "Print ticket không hợp lệ" };
      }
      const ticketKey = `ticket:${crypto.createHash("sha256").update(ticket).digest("hex")}`;
      const now = Date.now();
      const cached = cache.get(ticketKey);
      if (cached && cached.expiresAt > now) {
        return {
          ok: cached.allowed,
          message: cached.allowed ? "ok" : "Print ticket hết hạn hoặc không tồn tại",
        };
      }
      try {
        const res = await rpcPost(
          {
            action: "verify_print_ticket",
            print_ticket: ticket,
          },
          { timeoutMs: 10000 }
        );
        const allowed = Boolean(res && res.status === "ok" && res.allowed === true);
        setCache(ticketKey, { expiresAt: now + (allowed ? 30000 : 15000), allowed }, now);
        return {
          ok: allowed,
          message: allowed ? "ok" : String((res && res.message) || "Print ticket hết hạn hoặc không tồn tại"),
        };
      } catch (err) {
        return {
          ok: false,
          message: `Lỗi xác thực print ticket: ${err && err.message ? err.message : String(err)}`,
        };
      }
    }

    if (!tok && !leg) {
      return { ok: false, message: "Thiếu token xác thực để in từ xa" };
    }

    const key = `auth:${crypto.createHash("sha256").update(`${tok}:${leg}`).digest("hex")}`;
    const now = Date.now();
    const cached = cache.get(key);
    if (cached && cached.expiresAt > now) {
      return {
        ok: cached.allowed,
        message: cached.allowed ? "ok" : "Tài khoản không có quyền devices.print",
      };
    }

    try {
      const res = await rpcPost(
        {
          action: "verify_auth",
          auth_token: tok,
          legacy_token: leg,
        },
        { timeoutMs: 10000 }
      );
      const user = res && typeof res.user === "object" ? res.user : null;
      if (!res || res.status !== "ok" || !user) {
        setCache(key, { expiresAt: now + 15000, allowed: false }, now);
        return { ok: false, message: "Token xác thực không hợp lệ hoặc đã hết hạn" };
      }

      const role = String(user.role || "").trim().toLowerCase();
      const perms = Array.isArray(user.permissions) ? user.permissions : [];
      const allowed = role === "super_admin" || perms.includes("devices.print");
      setCache(key, { expiresAt: now + (allowed ? 30000 : 15000), allowed }, now);
      return {
        ok: allowed,
        message: allowed ? "ok" : "Tài khoản không có quyền devices.print",
      };
    } catch (err) {
      return {
        ok: false,
        message: `Lỗi xác thực quyền in từ xa: ${err && err.message ? err.message : String(err)}`,
      };
    }
  }

  return { verify, _cache: cache };
}

async function verifyTokenOverwrite(authToken, legacyToken, rpcPost) {
  const tok = String(authToken || "").trim();
  const leg = String(legacyToken || "").trim();
  if (!tok && !leg) {
    return { ok: false, statusCode: 401, message: "Thiếu token xác thực để ghi đè token cục bộ" };
  }
  try {
    const res = await rpcPost(
      { action: "verify_auth", auth_token: tok, legacy_token: leg },
      { timeoutMs: 10000 }
    );
    const user = res && typeof res.user === "object" ? res.user : null;
    if (!res || res.status !== "ok" || !user) {
      return { ok: false, statusCode: 401, message: "Token xác thực không hợp lệ hoặc đã hết hạn" };
    }
    const role = String(user.role || "").trim().toLowerCase();
    const perms = Array.isArray(user.permissions) ? user.permissions : [];
    if (role !== "super_admin" && !perms.includes("devices.print_host")) {
      return { ok: false, statusCode: 403, message: "Tài khoản không có quyền devices.print_host" };
    }
    return { ok: true, statusCode: 200, message: "ok" };
  } catch (err) {
    return {
      ok: false,
      statusCode: 401,
      message: `Lỗi xác thực token ghi đè: ${err && err.message ? err.message : String(err)}`,
    };
  }
}

async function pushTunnelUrlToSupabase(tunnelUrl, tokenStore, options = {}) {
  const rpcPost = options.rpcPost || postSupabaseRpc;
  const killSwitch = options.killSwitch;

  if (killSwitch) {
    const ks = await killSwitch.check();
    if (!ks.allowed) {
      return { ok: false, message: ks.message };
    }
  }

  const cleanUrl = String(tunnelUrl || "").trim().replace(/\/+$/, "");
  if (!cleanUrl.startsWith("http")) {
    return { ok: false, message: "Link Tunnel không hợp lệ" };
  }

  const tokens = (tokenStore && typeof tokenStore.load === "function" ? tokenStore.load() : null) || {};
  const authToken = String(tokens.auth_token || "").trim();
  const legacyToken = authToken.startsWith("sgl_svc_") ? "" : String(tokens.legacy_token || "").trim();
  if (!authToken && !legacyToken) {
    return { ok: false, message: "Chưa có token cục bộ để đẩy link Tunnel lên Supabase" };
  }

  try {
    const res = await rpcPost(
      {
        action: "save_template",
        template_name: "sgl_printer_config",
        steps_json: JSON.stringify([{ action: "printer_server", params: { url: cleanUrl } }]),
        description: "Cấu hình máy in nhãn nhiệt AiYin D11S từ xa (Cloudflare Tunnel - Desktop Auto Sync)",
        auth_token: authToken,
        legacy_token: legacyToken,
      },
      { timeoutMs: 12000 }
    );
    if (res && res.status === "ok") {
      return { ok: true, message: "Đã đồng bộ Tunnel lên Supabase" };
    }
    return { ok: false, message: (res && res.message) || "Không thể đẩy link Tunnel lên Supabase" };
  } catch (err) {
    return { ok: false, message: err && err.message ? err.message : String(err) };
  }
}

function createCompatServer(options = {}) {
  const requestedPort = options.port === undefined ? 8080 : Number(options.port);
  const env = options.env || process.env;
  const tokenStore = options.tokenStore || createMemoryTokenStore();
  const rpcPost = options.rpcPost || postSupabaseRpc;
  const killSwitch = options.killSwitch || createKillSwitchChecker({ rpcPost });
  const remoteAuthVerifier = options.remoteAuthVerifier || createRemoteAuthVerifier({ rpcPost });
  const usbDetector = options.usbDetector || detectLocalUsbPrinter;
  const legacyProbe = options.legacyProbe || probeLegacyPythonServer;
  const anydeskRunner = options.anydeskRunner || ((adId, pw) => openAnydeskSession(adId, pw));
  const printerHandler = options.printerHandler || ((data) => handleDesktopPrintLabel(data, {
    usbDetector,
    legacyProbe: async () => null, // Không bao giờ proxy ngược lại chính cổng 8080
  }));
  const renderRaster = typeof options.renderRaster === "function" ? options.renderRaster : null;
  const tunnelManager = options.tunnelManager || null;
  const onStateChange = typeof options.onStateChange === "function" ? options.onStateChange : null;

  let server = null;
  let actualPort = 0;
  let running = false;
  let externalRunning = false;
  let externalTunnelUrl = "";
  let tunnelEnabled = true;
  let lastError = "";
  let cloudSynced = false;

  function emitState() {
    if (onStateChange) {
      try {
        onStateChange(getState());
      } catch (_) {}
    }
  }

  function applyCorsHeaders(req, headers) {
    const origin = String(req.headers.origin || "").trim();
    if (origin && isAllowedCompatOrigin(origin, env)) {
      headers["Access-Control-Allow-Origin"] = origin;
      headers.Vary = "Origin";
      headers["Access-Control-Allow-Private-Network"] = "true";
    }
  }

  function sendJson(req, res, payload, statusCode = 200) {
    const body = Buffer.from(JSON.stringify(payload), "utf8");
    const headers = {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": body.length,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Access-Control-Allow-Headers": "Content-Type",
    };
    applyCorsHeaders(req, headers);
    res.writeHead(statusCode, headers);
    res.end(body);
  }

  async function syncTunnelToCloud(urlOverride = "") {
    const tState = tunnelManager ? tunnelManager.getState() : null;
    const url = String(urlOverride || (tState && tState.url) || "").trim();
    if (!url) return { ok: false, message: "Chưa có link Tunnel" };
    const res = await pushTunnelUrlToSupabase(url, tokenStore, { rpcPost, killSwitch });
    cloudSynced = Boolean(res.ok);
    if (tunnelManager && typeof tunnelManager.markCloudSynced === "function") {
      tunnelManager.markCloudSynced(cloudSynced);
    }
    emitState();
    return res;
  }

  async function handleRequest(req, res) {
    const origin = String(req.headers.origin || "").trim();

    if (req.method === "OPTIONS") {
      if (origin && !isAllowedCompatOrigin(origin, env)) {
        sendJson(req, res, { status: "error", message: "Origin không được phép" }, 403);
        return;
      }
      const headers = {
        "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Requested-With",
        "Content-Length": 0,
      };
      applyCorsHeaders(req, headers);
      res.writeHead(200, headers);
      res.end();
      return;
    }

    if (req.method === "POST" && origin && !isAllowedCompatOrigin(origin, env)) {
      req.resume();
      sendJson(req, res, { status: "error", message: "Origin không được phép" }, 403);
      return;
    }

    let pathname = "/";
    try {
      pathname = new URL(req.url || "/", `http://127.0.0.1:${actualPort || requestedPort}`).pathname;
    } catch (_) {
      sendJson(req, res, { status: "error", message: "Bad request URL" }, 400);
      return;
    }

    if (req.method === "GET" && pathname === "/api/tunnel_info") {
      if (!isDirectLocalhostRequest(req)) {
        sendJson(req, res, { status: "error", message: "Chỉ cho phép truy cập nội bộ" }, 403);
        return;
      }
      const ks = await killSwitch.check();
      if (!ks.allowed) {
        sendJson(req, res, {
          status: "error",
          code: ks.code,
          system_enabled: false,
          message: ks.message,
        }, 503);
        return;
      }
      const tState = tunnelManager ? tunnelManager.getState() : null;
      const stored = tokenStore.load() || {};
      const hasSvc = String(stored.auth_token || "").startsWith("sgl_svc_");
      sendJson(req, res, {
        status: "ok",
        tunnel_url: String((tState && tState.url) || ""),
        local_url: `http://127.0.0.1:${actualPort || requestedPort}`,
        cloud_synced: Boolean(cloudSynced || (tState && tState.cloudSynced)),
        has_service_token: hasSvc,
        desktop_compat: true,
      });
      return;
    }

    if (req.method === "POST" && pathname === "/api/sync_admin_token") {
      if (!isDirectLocalhostRequest(req)) {
        req.resume();
        sendJson(req, res, { status: "error", message: "Chỉ cho phép đồng bộ token từ localhost" }, 403);
        return;
      }
      const { data, error } = await readJsonBody(req);
      if (error) {
        sendJson(req, res, { status: "error", message: error.message }, error.code);
        return;
      }
      const ks = await killSwitch.check();
      if (!ks.allowed) {
        sendJson(req, res, {
          status: "error",
          code: ks.code,
          system_enabled: false,
          message: ks.message,
        }, 503);
        return;
      }
      const existingTok = tokenStore.load() || {};
      const existingAuth = String(existingTok.auth_token || "").trim();
      const incomingAuth = String(data.auth_token || "").trim();
      const incomingLegacy = String(data.legacy_token || "").trim();
      if (Boolean(data.force_replace) || (existingAuth && incomingAuth !== existingAuth)) {
        const check = await verifyTokenOverwrite(incomingAuth, incomingLegacy, rpcPost);
        if (!check.ok) {
          sendJson(req, res, { status: "error", message: check.message }, check.statusCode);
          return;
        }
      }
      const saved = mergeTokenSave(tokenStore, data);
      const tState = tunnelManager ? tunnelManager.getState() : null;
      if (saved.ok && tState && tState.url && !cloudSynced) {
        await syncTunnelToCloud(tState.url);
      }
      const nextTunnel = tunnelManager ? tunnelManager.getState() : null;
      sendJson(req, res, {
        status: saved.ok ? "ok" : "error",
        tunnel_url: String((nextTunnel && nextTunnel.url) || ""),
        cloud_synced: Boolean(cloudSynced || (nextTunnel && nextTunnel.cloudSynced)),
        token_mode: saved.tokenMode,
      });
      return;
    }

    if (req.method === "POST" && pathname === "/api/open_anydesk") {
      if (!isDirectLocalhostRequest(req)) {
        req.resume();
        sendJson(req, res, { status: "error", message: "Chỉ cho phép mở AnyDesk từ localhost" }, 403);
        return;
      }
      const { data, error } = await readJsonBody(req);
      if (error) {
        sendJson(req, res, { status: "error", message: error.message }, error.code);
        return;
      }
      const ks = await killSwitch.check();
      if (!ks.allowed) {
        sendJson(req, res, {
          status: "error",
          code: ks.code,
          system_enabled: false,
          message: ks.message,
        }, 503);
        return;
      }
      sendJson(req, res, await executeOpenAnydeskAction(data, anydeskRunner));
      return;
    }

    if (req.method === "POST" && pathname === "/api/print_label") {
      const { data, error } = await readJsonBody(req);
      if (error) {
        sendJson(req, res, { status: "error", message: error.message }, error.code);
        return;
      }
      if (!isDirectLocalhostRequest(req)) {
        const authRes = await remoteAuthVerifier.verify(data.auth_token, data.legacy_token, data.print_ticket);
        if (!authRes.ok) {
          sendJson(req, res, { status: "error", message: authRes.message }, 401);
          return;
        }
      }
      const ks = await killSwitch.check();
      if (!ks.allowed) {
        sendJson(req, res, {
          status: "error",
          code: ks.code,
          system_enabled: false,
          message: ks.message,
        }, 503);
        return;
      }

      sendJson(req, res, await executePrintLabelAction(data, {
        printerHandler,
        renderRaster,
        normalizeLabel: true,
      }));
      return;
    }

    if (req.method === "POST") req.resume();
    sendJson(req, res, { status: "error", message: "Endpoint not found" }, 404);
  }

  function start(startOpts = {}) {
    const wantTunnel = startOpts.enableTunnel !== undefined ? Boolean(startOpts.enableTunnel) : true;
    if (running && server) {
      tunnelEnabled = wantTunnel;
      if (wantTunnel && tunnelManager && !tunnelManager.getState().running) {
        tunnelManager.start();
      } else if (!wantTunnel && tunnelManager && tunnelManager.getState().running) {
        tunnelManager.stop();
        cloudSynced = false;
      }
      emitState();
      return Promise.resolve({
        ok: true,
        port: actualPort,
        message: `Máy chủ cổng ${actualPort} đang chạy`,
        state: getState(),
      });
    }

    tunnelEnabled = wantTunnel;
    externalRunning = false;
    externalTunnelUrl = "";
    lastError = "";
    cloudSynced = false;

    return new Promise((resolve) => {
      const srv = http.createServer((req, res) => {
        handleRequest(req, res).catch((err) => {
          sendJson(req, res, {
            status: "error",
            message: err && err.message ? err.message : "Internal error",
          }, 500);
        });
      });

      srv.once("error", async (err) => {
        if (err && err.code === "EADDRINUSE") {
          const ext = await legacyProbe(requestedPort, 600);
          if (ext && ext.status === "ok") {
            externalRunning = true;
            externalTunnelUrl = String(ext.tunnel_url || "");
            lastError = "Cổng 8080 đang chạy bởi CHAY_WEB_QUAN_LY.bat bên ngoài";
            emitState();
            resolve({
              ok: false,
              code: "EXTERNAL_SERVER_RUNNING",
              message: lastError,
              state: getState(),
            });
            return;
          }
          lastError = `Cổng ${requestedPort} đang được ứng dụng khác sử dụng`;
          emitState();
          resolve({ ok: false, code: "PORT_IN_USE", message: lastError, state: getState() });
          return;
        }
        lastError = err && err.message ? err.message : String(err);
        emitState();
        resolve({ ok: false, code: "START_FAILED", message: lastError, state: getState() });
      });

      srv.listen(requestedPort, "127.0.0.1", () => {
        server = srv;
        actualPort = srv.address().port;
        running = true;
        lastError = "";
        if (wantTunnel && tunnelManager) {
          const tRes = tunnelManager.start();
          if (!tRes.ok && tRes.code === "BINARY_MISSING") {
            lastError = (tRes.state && tRes.state.lastError) || "";
          }
        }
        emitState();
        resolve({
          ok: true,
          port: actualPort,
          message: `Đã bật máy chủ in cục bộ trên cổng ${actualPort}`,
          state: getState(),
        });
      });
    });
  }

  function stop() {
    if (tunnelManager) {
      tunnelManager.stop();
    }
    cloudSynced = false;
    externalRunning = false;
    externalTunnelUrl = "";
    lastError = "";
    return new Promise((resolve) => {
      if (!server) {
        running = false;
        emitState();
        resolve(getState());
        return;
      }
      const srv = server;
      server = null;
      running = false;
      actualPort = 0;
      if (typeof srv.closeAllConnections === "function") {
        srv.closeAllConnections();
      }
      srv.close(() => {
        emitState();
        resolve(getState());
      });
    });
  }

  function getState() {
    const tState = tunnelManager ? tunnelManager.getState() : null;
    return {
      running,
      port: actualPort || requestedPort,
      external_running: externalRunning,
      external_tunnel_url: externalTunnelUrl,
      tunnel_enabled: tunnelEnabled,
      tunnel_status: (tState && tState.status) || "stopped",
      tunnel_url: String((tState && tState.url) || ""),
      tunnel_binary_found: Boolean(tState && tState.binaryFound),
      cloud_synced: Boolean(cloudSynced || (tState && tState.cloudSynced)),
      last_error: String((tState && tState.lastError) || lastError || ""),
    };
  }

  return {
    start,
    stop,
    syncTunnelToCloud,
    getState,
  };
}

module.exports = {
  DEFAULT_SUPABASE_RPC_URL,
  DEFAULT_SUPABASE_PUBLISHABLE_KEY,
  ALLOWED_ORIGIN_EXACT,
  isAllowedCompatOrigin,
  postSupabaseRpc,
  createKillSwitchChecker,
  createRemoteAuthVerifier,
  pushTunnelUrlToSupabase,
  verifyTokenOverwrite,
  isDirectLocalhostRequest,
  createCompatServer,
};
