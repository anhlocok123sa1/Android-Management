"use strict";

const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { URL } = require("node:url");

const { findAnydeskExecutable, openAnydeskSession } = require("./anydesk");
const {
  detectLocalUsbPrinterAsync,
  forwardPostToLegacyServer,
  handleDesktopPrintLabel,
  probeLegacyPythonServer,
} = require("./usb-printer");

const LEGACY_PROBE_CACHE_TTL_MS = 15000;

const MAX_BODY_BYTES = 65536;
const PROXY_HEADERS = [
  "cf-connecting-ip",
  "cf-ray",
  "x-forwarded-for",
  "x-real-ip",
  "forwarded",
];
const LOOPBACK_ADDRS = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
};

function createMemoryTokenStore() {
  let state = { auth_token: "", legacy_token: "", webhook_url: "" };
  return {
    load() {
      return { ...state };
    },
    save(next) {
      state = {
        auth_token: String((next && next.auth_token) || "").trim(),
        legacy_token: String((next && next.legacy_token) || "").trim(),
        webhook_url: String((next && next.webhook_url) || "").trim(),
      };
      return true;
    },
  };
}

function sendJson(res, payload, statusCode = 200) {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve) => {
    const rawLen = req.headers["content-length"];
    if (rawLen !== undefined) {
      const parsedLen = Number(rawLen);
      if (!Number.isInteger(parsedLen) || parsedLen < 0) {
        req.resume();
        resolve({ error: { code: 400, message: "Invalid Content-Length" } });
        return;
      }
      if (parsedLen > maxBytes) {
        req.resume();
        resolve({ error: { code: 413, message: "Payload too large" } });
        return;
      }
    }

    const chunks = [];
    let total = 0;
    let aborted = false;

    req.on("data", (chunk) => {
      if (aborted) return;
      total += chunk.length;
      if (total > maxBytes) {
        aborted = true;
        req.resume();
        resolve({ error: { code: 413, message: "Payload too large" } });
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      if (aborted) return;
      const text = Buffer.concat(chunks).toString("utf8");
      if (!text) {
        resolve({ data: {} });
        return;
      }
      try {
        const parsed = JSON.parse(text);
        resolve({ data: parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {} });
      } catch (_) {
        resolve({ error: { code: 400, message: "Invalid JSON" } });
      }
    });

    req.on("error", () => {
      if (!aborted) {
        aborted = true;
        resolve({ error: { code: 400, message: "Request stream error" } });
      }
    });
  });
}

function isAllowedApiRequest(req, actualPort) {
  const remoteAddr = req.socket && req.socket.remoteAddress ? String(req.socket.remoteAddress) : "";
  if (!LOOPBACK_ADDRS.has(remoteAddr)) {
    return { ok: false, message: "Chỉ cho phép truy cập nội bộ" };
  }
  for (const hdr of PROXY_HEADERS) {
    if (req.headers[hdr]) {
      return { ok: false, message: "Từ chối truy cập qua proxy" };
    }
  }
  const hostHdr = String(req.headers.host || "").trim().toLowerCase();
  const allowedHosts = new Set([
    `127.0.0.1:${actualPort}`,
    `localhost:${actualPort}`,
  ]);
  if (!allowedHosts.has(hostHdr)) {
    return { ok: false, message: "Host header không hợp lệ" };
  }
  const originHdr = String(req.headers.origin || "").trim().toLowerCase().replace(/\/+$/, "");
  if (originHdr) {
    const allowedOrigins = new Set([
      `http://127.0.0.1:${actualPort}`,
      `http://localhost:${actualPort}`,
    ]);
    if (!allowedOrigins.has(originHdr)) {
      return { ok: false, message: "Origin không được phép" };
    }
  }
  return { ok: true };
}

function mergeTokenSave(tokenStore, incoming) {
  const existing = tokenStore.load() || {};
  const existingAuth = String(existing.auth_token || "").trim();
  const newAuth = String((incoming && incoming.auth_token) || "").trim();
  const newLegacy = String((incoming && incoming.legacy_token) || "").trim();
  const newWebhook = String((incoming && incoming.webhook_url) || "").trim();
  const forceReplace = Boolean(incoming && incoming.force_replace);

  if (!newAuth && !newLegacy) {
    return { ok: false, tokenMode: existingAuth.startsWith("sgl_svc_") ? "service" : "session" };
  }

  let finalAuth = newAuth;
  let finalLegacy = newLegacy;
  let finalWebhook = newWebhook || String(existing.webhook_url || "").trim();

  if (existingAuth.startsWith("sgl_svc_") && !newAuth.startsWith("sgl_svc_") && !forceReplace) {
    finalAuth = existingAuth;
    finalLegacy = "";
    finalWebhook = newWebhook || String(existing.webhook_url || "").trim();
  } else if (newAuth.startsWith("sgl_svc_")) {
    finalAuth = newAuth;
    finalLegacy = "";
  }

  const ok = tokenStore.save({
    auth_token: finalAuth,
    legacy_token: finalLegacy,
    webhook_url: finalWebhook,
  });

  return {
    ok: Boolean(ok),
    tokenMode: finalAuth.startsWith("sgl_svc_") ? "service" : "session",
  };
}

function resolveStaticPath(webDir, rawPathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(rawPathname || "/");
  } catch (_) {
    return { error: 400 };
  }
  if (decoded.includes("\0")) return { error: 400 };
  const rel = decoded === "/" ? "index.html" : decoded.replace(/^\/+/, "");
  const resolvedRoot = path.resolve(webDir);
  const candidate = path.resolve(resolvedRoot, rel);
  const relFromRoot = path.relative(resolvedRoot, candidate);
  if (relFromRoot.startsWith("..") || path.isAbsolute(relFromRoot)) {
    return { error: 403 };
  }
  return { filePath: candidate };
}

function createLocalBridge(options = {}) {
  const webDir = options.webDir;
  if (!webDir) {
    throw new Error("createLocalBridge requires webDir");
  }
  const preferredPort = options.preferredPort === undefined ? 18480 : Number(options.preferredPort);
  const appVersion = String(options.appVersion || "1.0.0");
  const tokenStore = options.tokenStore || createMemoryTokenStore();
  const usbDetector = options.usbDetector || detectLocalUsbPrinterAsync;
  const hasCustomLegacyProbe = typeof options.legacyProbe === "function";
  let _legacyProbeCache = { value: null, expiresAt: 0 };
  const legacyProbe = hasCustomLegacyProbe
    ? options.legacyProbe
    : async (port = 8080, timeoutMs = 250) => {
      if (_legacyProbeCache.expiresAt > Date.now()) {
        return _legacyProbeCache.value;
      }
      const res = await probeLegacyPythonServer(port, Math.min(timeoutMs, 250));
      _legacyProbeCache = { value: res, expiresAt: Date.now() + LEGACY_PROBE_CACHE_TTL_MS };
      return res;
    };
  const legacyForward = options.legacyForward || forwardPostToLegacyServer;
  const anydeskFinder = options.anydeskFinder || findAnydeskExecutable;
  const anydeskRunner = options.anydeskRunner || ((adId, pw) => openAnydeskSession(adId, pw));
  const compatController = options.compatController || null;
  const printerHandler = options.printerHandler || ((data) => handleDesktopPrintLabel(data, {
    usbDetector,
    legacyProbe: () => {
      if (compatController && typeof compatController.getState === "function" && compatController.getState().running) {
        return Promise.resolve(null);
      }
      return legacyProbe(8080, 600);
    },
    legacyForward,
  }));

  let actualPort = 0;
  let server = null;

  async function handleApi(req, res, pathname, parsedUrl) {
    const guard = isAllowedApiRequest(req, actualPort);
    if (!guard.ok) {
      if (req.method === "POST") req.resume();
      sendJson(res, { status: "error", message: guard.message }, 403);
      return;
    }

    if (req.method === "GET" && pathname === "/api/desktop_info") {
      const refreshUsb = parsedUrl && parsedUrl.searchParams && parsedUrl.searchParams.get("refresh_usb") === "1";
      const usb = await Promise.resolve(usbDetector(refreshUsb ? { forceRefresh: true } : {}));
      const hasAnydesk = Boolean(anydeskFinder());
      sendJson(res, {
        status: "ok",
        desktop: true,
        version: appVersion,
        platform: process.platform,
        arch: process.arch,
        local_usb_available: Boolean(usb && usb.available),
        usb_mode: (usb && usb.mode) || "none",
        printer_name: (usb && usb.printerName) || "AiYin_D11",
        has_anydesk: hasAnydesk,
        compat_server: compatController && typeof compatController.getState === "function"
          ? compatController.getState()
          : null,
      });
      return;
    }

    if (req.method === "GET" && pathname === "/api/tunnel_info") {
      const stored = tokenStore.load() || {};
      const hasSvc = String(stored.auth_token || "").startsWith("sgl_svc_");
      const compatState = compatController && typeof compatController.getState === "function"
        ? compatController.getState()
        : null;
      if (compatState && compatState.running) {
        const usb = await Promise.resolve(usbDetector());
        sendJson(res, {
          status: "ok",
          desktop_mode: true,
          compat_server_running: true,
          local_usb_available: Boolean(usb && usb.available),
          tunnel_url: String(compatState.tunnel_url || ""),
          local_url: `http://127.0.0.1:${compatState.port || 8080}`,
          cloud_synced: Boolean(compatState.cloud_synced),
          has_service_token: hasSvc,
          compat_server: compatState,
        });
        return;
      }
      const legacy = await legacyProbe(8080, 500);
      if (legacy && legacy.status === "ok") {
        sendJson(res, {
          status: "ok",
          desktop_mode: true,
          compat_server_running: false,
          local_usb_available: true,
          tunnel_url: String(legacy.tunnel_url || ""),
          local_url: `http://127.0.0.1:${actualPort}`,
          cloud_synced: Boolean(legacy.cloud_synced),
          has_service_token: Boolean(legacy.has_service_token || hasSvc),
          compat_server: compatState,
        });
        return;
      }
      const usb = await Promise.resolve(usbDetector());
      sendJson(res, {
        status: "ok",
        desktop_mode: true,
        compat_server_running: false,
        local_usb_available: Boolean(usb && usb.available),
        tunnel_url: "",
        local_url: `http://127.0.0.1:${actualPort}`,
        cloud_synced: false,
        has_service_token: hasSvc,
        compat_server: compatState,
      });
      return;
    }

    if (req.method === "POST" && pathname === "/api/usb_server_control") {
      const { data, error } = await readJsonBody(req);
      if (error) {
        sendJson(res, { status: "error", message: error.message }, error.code);
        return;
      }
      if (!compatController) {
        sendJson(res, {
          status: "error",
          code: "UNSUPPORTED",
          message: "Máy chủ cổng 8080 tích hợp không khả dụng trong môi trường này.",
        });
        return;
      }

      const action = String(data.action || "").trim().toLowerCase();
      let ok = true;
      let code = "";
      let message = "";
      let forceUsb = false;

      try {
        if (action === "start") {
          const enableTunnel = data.enable_tunnel !== false;
          const resStart = await compatController.start({ enableTunnel });
          ok = Boolean(resStart && resStart.ok);
          code = (resStart && resStart.code) || "";
          message = (resStart && resStart.message) || (ok ? "Đã bật máy chủ in cục bộ cổng 8080" : "Không thể bật máy chủ cổng 8080");
        } else if (action === "stop") {
          await compatController.stop();
          ok = true;
          message = "Đã tắt máy chủ in cục bộ cổng 8080";
        } else if (action === "refresh_usb") {
          forceUsb = true;
          ok = true;
          message = "Đã kiểm tra lại kết nối máy in USB";
        } else if (action === "set_auto_start") {
          const autoStart = Boolean(data.auto_start);
          const enableTunnel = data.enable_tunnel !== false;
          compatController.setAutoStart(autoStart, enableTunnel);
          ok = true;
          message = autoStart
            ? "Đã bật tự động khởi chạy máy chủ cổng 8080 khi mở app"
            : "Đã tắt tự động khởi chạy máy chủ cổng 8080";
        } else {
          ok = false;
          code = "INVALID_ACTION";
          message = "Thao tác điều khiển máy chủ USB không hợp lệ";
        }
      } catch (err) {
        ok = false;
        code = "CONTROL_ERROR";
        message = err && err.message ? err.message : String(err);
      }

      const usb = await Promise.resolve(usbDetector(forceUsb ? { forceRefresh: true } : {}));
      sendJson(res, {
        status: ok ? "ok" : "error",
        code,
        message,
        local_usb_available: Boolean(usb && usb.available),
        usb_mode: (usb && usb.mode) || "none",
        printer_name: (usb && usb.printerName) || "AiYin_D11",
        compat_server: compatController.getState(),
      });
      return;
    }

    if (req.method === "POST" && pathname === "/api/sync_admin_token") {
      const { data, error } = await readJsonBody(req);
      if (error) {
        sendJson(res, { status: "error", message: error.message }, error.code);
        return;
      }
      const saved = mergeTokenSave(tokenStore, data);
      let tunnelUrl = "";
      let cloudSynced = false;
      const compatState = compatController && typeof compatController.getState === "function"
        ? compatController.getState()
        : null;
      if (compatState && compatState.running) {
        tunnelUrl = String(compatState.tunnel_url || "");
        cloudSynced = Boolean(compatState.cloud_synced);
        if (saved.ok && tunnelUrl && !cloudSynced && typeof compatController.syncTunnelToCloud === "function") {
          const syncRes = await compatController.syncTunnelToCloud(tunnelUrl);
          cloudSynced = Boolean(syncRes && syncRes.ok);
        }
      } else {
        const legacy = await legacyProbe(8080, 400);
        if (legacy && legacy.status === "ok") {
          tunnelUrl = String(legacy.tunnel_url || "");
          cloudSynced = Boolean(legacy.cloud_synced);
          const fwd = await legacyForward("/api/sync_admin_token", data, 8080, 3000);
          if (fwd && fwd.status === "ok") {
            tunnelUrl = String(fwd.tunnel_url || tunnelUrl);
            cloudSynced = Boolean(fwd.cloud_synced || cloudSynced);
          }
        }
      }
      sendJson(res, {
        status: saved.ok ? "ok" : "error",
        tunnel_url: tunnelUrl,
        cloud_synced: cloudSynced,
        token_mode: saved.tokenMode,
      });
      return;
    }

    if (req.method === "POST" && pathname === "/api/open_anydesk") {
      const { data, error } = await readJsonBody(req);
      if (error) {
        sendJson(res, { status: "error", message: error.message }, error.code);
        return;
      }
      try {
        const result = await anydeskRunner(data.anydesk_id, data.password);
        sendJson(res, {
          status: result && result.ok ? "ok" : "error",
          message: (result && result.message) || "",
        });
      } catch (err) {
        sendJson(res, {
          status: "error",
          message: err && err.message ? err.message : String(err),
        });
      }
      return;
    }

    if (req.method === "POST" && pathname === "/api/print_label") {
      const { data, error } = await readJsonBody(req);
      if (error) {
        sendJson(res, { status: "error", message: error.message }, error.code);
        return;
      }
      try {
        const result = await printerHandler(data);
        const payload = {
          status: result && result.ok ? "ok" : "error",
          message: (result && result.message) || "",
        };
        if (result && result.code) payload.code = result.code;
        sendJson(res, payload);
      } catch (err) {
        sendJson(res, {
          status: "error",
          message: err && err.message ? err.message : String(err),
        });
      }
      return;
    }

    if (req.method === "POST") req.resume();
    sendJson(res, { status: "error", message: "Endpoint not found" }, 404);
  }

  function handleStatic(req, res, pathname) {
    if (req.method !== "GET" && req.method !== "HEAD") {
      sendJson(res, { status: "error", message: "Method not allowed" }, 405);
      return;
    }
    const resolved = resolveStaticPath(webDir, pathname);
    if (resolved.error) {
      sendJson(res, { status: "error", message: "Forbidden path" }, resolved.error);
      return;
    }
    const filePath = resolved.filePath;
    fs.stat(filePath, (err, stat) => {
      if (err || !stat.isFile()) {
        sendJson(res, { status: "error", message: "Not found" }, 404);
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      const contentType = MIME_TYPES[ext] || "application/octet-stream";
      res.writeHead(200, {
        "Content-Type": contentType,
        "Content-Length": stat.size,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      });
      if (req.method === "HEAD") {
        res.end();
        return;
      }
      fs.createReadStream(filePath).pipe(res);
    });
  }

  function listenOnPort(port) {
    return new Promise((resolve, reject) => {
      const srv = http.createServer((req, res) => {
        let pathname = "/";
        let parsedUrl = null;
        try {
          parsedUrl = new URL(req.url || "/", `http://127.0.0.1:${actualPort || port || 80}`);
          pathname = parsedUrl.pathname;
        } catch (_) {
          sendJson(res, { status: "error", message: "Bad request URL" }, 400);
          return;
        }
        if (pathname.startsWith("/api/")) {
          handleApi(req, res, pathname, parsedUrl).catch((err) => {
            sendJson(res, { status: "error", message: err && err.message ? err.message : "Internal error" }, 500);
          });
        } else {
          handleStatic(req, res, pathname);
        }
      });

      srv.once("error", (err) => reject(err));
      srv.listen(port, "127.0.0.1", () => {
        const addr = srv.address();
        resolve({ srv, port: addr.port });
      });
    });
  }

  async function start() {
    if (server) {
      return { port: actualPort, origin: `http://127.0.0.1:${actualPort}`, server };
    }
    const candidates = preferredPort === 0
      ? [0]
      : [...Array.from({ length: 20 }, (_, i) => preferredPort + i), 0];

    let lastErr = null;
    for (const candidatePort of candidates) {
      try {
        const started = await listenOnPort(candidatePort);
        server = started.srv;
        actualPort = started.port;
        return {
          port: actualPort,
          origin: `http://127.0.0.1:${actualPort}`,
          server,
        };
      } catch (err) {
        lastErr = err;
        if (err && err.code !== "EADDRINUSE" && err.code !== "EACCES") {
          throw err;
        }
      }
    }
    throw lastErr || new Error("Không thể khởi động local bridge server");
  }

  function stop() {
    return new Promise((resolve) => {
      if (!server) {
        resolve();
        return;
      }
      const srv = server;
      server = null;
      if (typeof srv.closeAllConnections === "function") {
        srv.closeAllConnections();
      }
      srv.close(() => resolve());
    });
  }

  return {
    start,
    stop,
    getPort: () => actualPort,
    getOrigin: () => (actualPort ? `http://127.0.0.1:${actualPort}` : ""),
  };
}

module.exports = {
  MAX_BODY_BYTES,
  createLocalBridge,
  createMemoryTokenStore,
  mergeTokenSave,
  resolveStaticPath,
};
