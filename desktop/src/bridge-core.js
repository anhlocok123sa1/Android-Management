"use strict";

const MAX_BODY_BYTES = 65536;
const PROXY_HEADERS = [
  "cf-connecting-ip",
  "cf-ray",
  "x-forwarded-for",
  "x-real-ip",
  "forwarded",
];
const LOOPBACK_ADDRS = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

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

function hasProxyHeaders(req) {
  return PROXY_HEADERS.some((header) => Boolean(req.headers[header]));
}

function isLoopbackAddress(address) {
  return LOOPBACK_ADDRS.has(String(address || ""));
}

function isDirectLocalhostRequest(req) {
  const remoteAddr = req.socket && req.socket.remoteAddress ? String(req.socket.remoteAddress) : "";
  if (!isLoopbackAddress(remoteAddr) || hasProxyHeaders(req)) return false;
  const hostHdr = String(req.headers.host || "").trim();
  if (hostHdr) {
    const hostOnly = hostHdr.startsWith("[")
      ? hostHdr.slice(1, hostHdr.indexOf("]")).toLowerCase()
      : hostHdr.split(":")[0].toLowerCase();
    if (hostOnly !== "localhost" && hostOnly !== "127.0.0.1" && hostOnly !== "::1") {
      return false;
    }
  }
  return true;
}

async function executeOpenAnydeskAction(data, anydeskRunner) {
  try {
    const result = await anydeskRunner(data.anydesk_id, data.password);
    return {
      status: result && result.ok ? "ok" : "error",
      message: (result && result.message) || "",
    };
  } catch (err) {
    return { status: "error", message: err && err.message ? err.message : String(err) };
  }
}

async function executePrintLabelAction(data, options) {
  const { printerHandler, renderRaster, normalizeLabel = false } = options;
  let printData = data;
  if (normalizeLabel) {
    const anydeskId = String(data.anydesk_id || "").trim();
    const iotId = String(data.iot_id || "").trim();
    if (!anydeskId) {
      return { status: "error", message: "Thiếu AnyDesk ID để in nhãn" };
    }
    let rasterB64 = String(data.raster_base64 || "").trim();
    if (!rasterB64 && renderRaster) {
      try {
        rasterB64 = String(await renderRaster(anydeskId, iotId, data.label_type || "box_15x40") || "").trim();
      } catch (_) {
        rasterB64 = "";
      }
    }
    printData = { ...data, anydesk_id: anydeskId, iot_id: iotId, raster_base64: rasterB64 };
  }
  try {
    const result = await printerHandler(printData);
    const payload = {
      status: result && result.ok ? "ok" : "error",
      message: (result && result.message) || "",
    };
    if (result && result.code) payload.code = result.code;
    return payload;
  } catch (err) {
    return { status: "error", message: err && err.message ? err.message : String(err) };
  }
}

module.exports = {
  MAX_BODY_BYTES,
  PROXY_HEADERS,
  LOOPBACK_ADDRS,
  createMemoryTokenStore,
  mergeTokenSave,
  readJsonBody,
  hasProxyHeaders,
  isLoopbackAddress,
  isDirectLocalhostRequest,
  executeOpenAnydeskAction,
  executePrintLabelAction,
};
