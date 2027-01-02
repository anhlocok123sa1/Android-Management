import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import {
  TOOL_STATUS_LABELS_VI,
  buildSystemInstruction,
  computeFleetOverview,
  computeQaReport,
  createInMemoryRateLimiter,
  filterAndSortDevices,
  formatFriendlyAiError,
  getAllowedToolDeclarations,
  getAllowedToolNames,
  getVietnamNowParts,
  hasAnyAiPermission,
  isAllowedOrigin,
  normalizeMac,
  parseSseChunk,
  signInteractionId,
  summarizeOtaTasks,
  verifySignedInteractionId,
} from "./analytics.mjs";

const MAX_BODY_BYTES = 32768;
const MAX_MESSAGE_CHARS = 2000;
const MAX_TOOL_ROUNDS = 5;
const TURN_TIMEOUT_MS = 45000;
const DEFAULT_SUPABASE_URL = "https://ecxzwxjalcifpiuskdty.supabase.co";
const GEMINI_INTERACTIONS_URL = "https://generativelanguage.googleapis.com/v1/interactions";
const rawRateLimitMax = Number((Deno.env.get("AI_RATE_LIMIT_MAX") || "").trim());
const aiRateLimiter = createInMemoryRateLimiter({
  maxRequests: Number.isInteger(rawRateLimitMax) && rawRateLimitMax > 0 ? rawRateLimitMax : 20,
  windowMs: 10 * 60 * 1000,
});

class AuthAbortError extends Error {
  code: string;
  killSwitch?: unknown;

  constructor(code: string, message: string, killSwitch?: unknown) {
    super(message);
    this.name = "AuthAbortError";
    this.code = code;
    this.killSwitch = killSwitch;
  }
}

class GeminiStreamError extends Error {
  code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "GeminiStreamError";
    this.code = code;
  }
}

function getThinkingLevelForModel(model: string): string {
  const override = (Deno.env.get("GEMINI_THINKING_LEVEL") || "").trim().toLowerCase();
  if (override === "minimal" || override === "low" || override === "medium" || override === "high") {
    return override;
  }
  const m = model.trim().toLowerCase();
  if (m === "gemini-helium" || m === "gemini-3.5-flash-lite") {
    return "minimal";
  }
  return "low";
}

function buildCorsHeaders(origin: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, apikey, Authorization",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
    "X-Content-Type-Options": "nosniff",
  };
  if (origin) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return headers;
}

function jsonResponse(
  payload: Record<string, unknown>,
  status: number,
  corsHeaders: Record<string, string>,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

async function callGeminiInteractionsStream(
  apiKey: string,
  reqParams: Record<string, unknown>,
  onEvent: (eventObj: Record<string, unknown>) => void,
  timeoutMs = TURN_TIMEOUT_MS,
): Promise<void> {
  const startedAt = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(GEMINI_INTERACTIONS_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Accept": "text/event-stream",
        "x-goog-api-key": apiKey,
        "Api-Revision": "2026-05-20",
      },
      body: JSON.stringify(reqParams),
      signal: ctrl.signal,
    });
    console.log(
      "[sgl-ai-assistant] Gemini HTTP:",
      JSON.stringify({
        model: reqParams.model,
        status: resp.status,
        contentType: resp.headers.get("content-type") || "",
        elapsedMs: Date.now() - startedAt,
      }),
    );

    if (!resp.ok) {
      const errText = (await resp.text().catch(() => "")).slice(0, 600);
      let errCode = `HTTP_${resp.status}`;
      let errMsg = errText || `Gemini HTTP ${resp.status}`;
      try {
        const parsed = JSON.parse(errText);
        if (parsed && typeof parsed === "object" && parsed.error && typeof parsed.error === "object") {
          errCode = String(parsed.error.code || parsed.error.status || errCode);
          errMsg = String(parsed.error.message || errMsg);
        }
      } catch {
        // Keep raw snippet
      }
      console.error("[sgl-ai-assistant] Gemini HTTP error:", JSON.stringify({ model: reqParams.model, status: resp.status, errCode, errMsg }));
      throw new GeminiStreamError(errCode, errMsg);
    }

    const contentType = String(resp.headers.get("content-type") || "").toLowerCase();
    if (contentType.includes("application/json")) {
      const obj = await resp.json();
      if (obj && typeof obj === "object") {
        onEvent({ event_type: "interaction.created", interaction: obj });
        const steps = Array.isArray(obj.steps) ? obj.steps : [];
        steps.forEach((step: Record<string, unknown>, idx: number) => {
          if (!step || typeof step !== "object") return;
          if (step.type === "function_call") {
            onEvent({ event_type: "step.start", index: idx, step });
          } else if (step.type === "model_output" && Array.isArray(step.content)) {
            for (const item of step.content) {
              if (item && item.type === "text" && typeof item.text === "string" && item.text.length > 0) {
                onEvent({ event_type: "step.delta", index: idx, delta: { type: "text", text: item.text } });
              }
            }
          }
        });
        onEvent({ event_type: "interaction.completed", interaction: obj });
      }
      return;
    }

    if (!resp.body || typeof resp.body.getReader !== "function") {
      throw new GeminiStreamError("NO_STREAM_BODY", "Gemini response missing readable stream body.");
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let sseBuffer = "";

    const handleParsed = (evName: string, data: unknown) => {
      if (!data || typeof data !== "object") return;
      const obj = data as Record<string, unknown>;
      if (!obj.event_type && evName && evName !== "message") {
        obj.event_type = evName;
      }
      onEvent(obj);
    };

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        sseBuffer += decoder.decode(value, { stream: true });
        sseBuffer = parseSseChunk(sseBuffer, handleParsed);
      }
      sseBuffer += decoder.decode();
      if (sseBuffer.trim()) {
        parseSseChunk(`${sseBuffer}\n\n`, handleParsed);
      }
    } finally {
      try {
        await reader.cancel();
      } catch {
        // Already closed
      }
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      console.error("[sgl-ai-assistant] Gemini timeout:", JSON.stringify({ model: reqParams.model, timeoutMs, elapsedMs: Date.now() - startedAt }));
      throw new GeminiStreamError("TIMEOUT", `Gemini không phản hồi trong ${Math.round(timeoutMs / 1000)} giây.`);
    }
    if (err instanceof Error && err.name === "AbortError") {
      console.error("[sgl-ai-assistant] Gemini timeout:", JSON.stringify({ model: reqParams.model, timeoutMs, elapsedMs: Date.now() - startedAt }));
      throw new GeminiStreamError("TIMEOUT", `Gemini không phản hồi trong ${Math.round(timeoutMs / 1000)} giây.`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function callSglWebhook(
  supabaseUrl: string,
  supabaseAnonKey: string,
  payload: Record<string, unknown>,
  timeoutMs = 20000,
): Promise<Record<string, unknown>> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(`${supabaseUrl}/rest/v1/rpc/sgl_webhook`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "apikey": supabaseAnonKey,
      },
      body: JSON.stringify({ payload }),
      signal: ctrl.signal,
    });
    const text = await resp.text();
    let parsed: unknown = {};
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = { status: "error", message: `Invalid RPC response (HTTP ${resp.status})` };
    }
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } finally {
    clearTimeout(timer);
  }
}

Deno.serve(async (req: Request): Promise<Response> => {
  const origin = req.headers.get("origin");
  const extraOrigins = Deno.env.get("SGL_ALLOWED_ORIGINS") || "";
  if (origin && !isAllowedOrigin(origin, extraOrigins)) {
    return new Response(
      JSON.stringify({ status: "error", code: "ORIGIN_FORBIDDEN", message: "Origin không được phép." }),
      {
        status: 403,
        headers: { "Content-Type": "application/json; charset=utf-8", "X-Content-Type-Options": "nosniff" },
      },
    );
  }

  const corsHeaders = buildCorsHeaders(origin);
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }
  if (req.method !== "POST") {
    return jsonResponse({ status: "error", code: "METHOD_NOT_ALLOWED", message: "Chỉ hỗ trợ phương thức POST." }, 405, corsHeaders);
  }

  const rawLen = req.headers.get("content-length");
  if (rawLen !== null) {
    const parsedLen = Number(rawLen);
    if (!Number.isInteger(parsedLen) || parsedLen < 0) {
      return jsonResponse({ status: "error", code: "BAD_REQUEST", message: "Content-Length không hợp lệ." }, 400, corsHeaders);
    }
    if (parsedLen > MAX_BODY_BYTES) {
      return jsonResponse({ status: "error", code: "PAYLOAD_TOO_LARGE", message: "Nội dung yêu cầu quá lớn." }, 413, corsHeaders);
    }
  }

  let bodyText = "";
  try {
    bodyText = await req.text();
  } catch {
    return jsonResponse({ status: "error", code: "BAD_REQUEST", message: "Không đọc được nội dung yêu cầu." }, 400, corsHeaders);
  }
  if (new TextEncoder().encode(bodyText).byteLength > MAX_BODY_BYTES) {
    return jsonResponse({ status: "error", code: "PAYLOAD_TOO_LARGE", message: "Nội dung yêu cầu quá lớn." }, 413, corsHeaders);
  }

  let body: Record<string, unknown>;
  try {
    const parsed = JSON.parse(bodyText || "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("not object");
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return jsonResponse({ status: "error", code: "BAD_REQUEST", message: "JSON không hợp lệ." }, 400, corsHeaders);
  }

  const authToken = String(body.auth_token || "").trim();
  const message = String(body.message || "").trim();
  const rawPrevId = String(body.previous_interaction_id || "").trim();

  if (!authToken) {
    return jsonResponse(
      { status: "error", code: "UNAUTHORIZED", message: "Thiếu phiên đăng nhập (auth_token)." },
      401,
      corsHeaders,
    );
  }
  if (!message) {
    return jsonResponse(
      { status: "error", code: "BAD_REQUEST", message: "Vui lòng nhập câu hỏi." },
      400,
      corsHeaders,
    );
  }
  if (message.length > MAX_MESSAGE_CHARS) {
    return jsonResponse(
      { status: "error", code: "BAD_REQUEST", message: `Câu hỏi quá dài (tối đa ${MAX_MESSAGE_CHARS} ký tự).` },
      400,
      corsHeaders,
    );
  }

  const supabaseUrl = (Deno.env.get("SUPABASE_URL") || DEFAULT_SUPABASE_URL).replace(/\/+$/, "");
  const supabaseAnonKey = (Deno.env.get("SUPABASE_ANON_KEY") || req.headers.get("apikey") || "").trim();
  if (!supabaseAnonKey) {
    return jsonResponse(
      { status: "error", code: "SERVER_MISCONFIGURED", message: "Thiếu khóa SUPABASE_ANON_KEY trên Edge Function." },
      500,
      corsHeaders,
    );
  }

  // 1. Verify caller session & Master Kill Switch against public.sgl_webhook
  let authRes: Record<string, unknown>;
  try {
    authRes = await callSglWebhook(supabaseUrl, supabaseAnonKey, {
      action: "verify_auth",
      auth_token: authToken,
    });
  } catch {
    return jsonResponse(
      { status: "error", code: "AUTH_BACKEND_ERROR", message: "Không kết nối được Supabase RPC để xác thực phiên." },
      502,
      corsHeaders,
    );
  }

  if (authRes.code === "SYSTEM_DISABLED") {
    return jsonResponse(
      {
        status: "error",
        code: "SYSTEM_DISABLED",
        message: String(authRes.message || "Hệ thống đang tạm ngưng hoạt động."),
        kill_switch: authRes.kill_switch || null,
      },
      403,
      corsHeaders,
    );
  }
  if (authRes.status !== "ok" || !authRes.authenticated || !authRes.user || typeof authRes.user !== "object") {
    return jsonResponse(
      {
        status: "error",
        code: "UNAUTHORIZED",
        message: String(authRes.message || "Phiên đăng nhập không hợp lệ hoặc đã hết hạn."),
      },
      401,
      corsHeaders,
    );
  }

  const user = authRes.user as Record<string, unknown>;
  if (!hasAnyAiPermission(user)) {
    return jsonResponse(
      {
        status: "error",
        code: "FORBIDDEN",
        message: "Tài khoản chưa có quyền truy cập dữ liệu Fleet/QA/OTA để dùng Trợ lý AI.",
      },
      403,
      corsHeaders,
    );
  }

  const userKey = String(user.id ?? user.username ?? "").trim() || "anon";
  const rl = aiRateLimiter.check(userKey);
  if (!rl.allowed) {
    return jsonResponse(
      {
        status: "error",
        code: "RATE_LIMITED",
        retry_after_seconds: rl.retryAfterSeconds,
        message: `Bạn đã gửi quá nhiều yêu cầu tới Trợ lý AI. Vui lòng thử lại sau ${rl.retryAfterSeconds} giây.`,
      },
      429,
      corsHeaders,
      { "Retry-After": String(Math.max(1, Number(rl.retryAfterSeconds) || 60)) },
    );
  }

  const geminiApiKey = (Deno.env.get("GEMINI_API_KEY") || "").trim();
  if (!geminiApiKey) {
    return jsonResponse(
      {
        status: "error",
        code: "AI_NOT_CONFIGURED",
        message: "Chưa cấu hình GEMINI_API_KEY trong Supabase Edge Function Secrets.",
      },
      503,
      corsHeaders,
    );
  }

  const hmacSecret = (Deno.env.get("SGL_AI_HMAC_SECRET") || "").trim() || geminiApiKey;
  const initialPrevId = rawPrevId
    ? await verifySignedInteractionId(rawPrevId, userKey, hmacSecret)
    : "";
  if (rawPrevId && !initialPrevId) {
    console.warn("[sgl-ai-assistant] Ignored invalid or mismatched previous_interaction_id for user:", userKey);
  }

  const model = (Deno.env.get("GEMINI_MODEL") || "gemini-3.5-flash-lite").trim() || "gemini-3.5-flash-lite";
  const tools = getAllowedToolDeclarations(user);
  const allowedToolNames = getAllowedToolNames(user);
  const nowParts = getVietnamNowParts();
  const systemInstruction = buildSystemInstruction(user, nowParts);

  // Per-request memoized read-only RPC wrappers (always pass caller's own auth_token)
  let devicesPromise: Promise<unknown[]> | null = null;
  const qaLogsCache = new Map<string, Promise<unknown[]>>();
  const tasksCache = new Map<string, Promise<unknown[]>>();

  const unwrapRpcOrThrow = (res: Record<string, unknown>, fallbackMsg: string) => {
    if (res.code === "SYSTEM_DISABLED" || res.code === "UNAUTHORIZED") {
      throw new AuthAbortError(
        String(res.code),
        String(res.message || fallbackMsg),
        res.kill_switch,
      );
    }
    if (res.code === "FORBIDDEN") {
      return { forbidden: true, message: String(res.message || "Không có quyền truy cập dữ liệu này.") };
    }
    if (res.status !== "ok") {
      throw new Error(String(res.message || fallbackMsg));
    }
    return { forbidden: false };
  };

  const getDevicesCached = (): Promise<unknown[]> => {
    if (!devicesPromise) {
      devicesPromise = callSglWebhook(supabaseUrl, supabaseAnonKey, {
        action: "get_devices",
        auth_token: authToken,
      }).then((res) => {
        const chk = unwrapRpcOrThrow(res, "Không tải được danh sách thiết bị.");
        if (chk.forbidden) throw new Error(chk.message);
        return Array.isArray(res.devices) ? res.devices : [];
      });
    }
    return devicesPromise;
  };

  const getQaLogsCached = (monthKey: string): Promise<unknown[]> => {
    const cacheKey = monthKey || "all";
    if (!qaLogsCache.has(cacheKey)) {
      const rpcPayload: Record<string, unknown> = {
        action: "get_qa_logs",
        auth_token: authToken,
      };
      if (/^\d{4}-\d{2}$/.test(cacheKey)) {
        rpcPayload.month = cacheKey;
      }
      qaLogsCache.set(
        cacheKey,
        callSglWebhook(supabaseUrl, supabaseAnonKey, rpcPayload).then((res) => {
          const chk = unwrapRpcOrThrow(res, "Không tải được nhật ký QA.");
          if (chk.forbidden) throw new Error(chk.message);
          return Array.isArray(res.logs) ? res.logs : [];
        }),
      );
    }
    return qaLogsCache.get(cacheKey)!;
  };

  const getTasksCached = (mac: string): Promise<unknown[]> => {
    const key = normalizeMac(mac) || "__all__";
    if (!tasksCache.has(key)) {
      const rpcPayload: Record<string, unknown> = {
        action: "get_tasks",
        auth_token: authToken,
      };
      if (key !== "__all__") rpcPayload.mac = key;
      tasksCache.set(
        key,
        callSglWebhook(supabaseUrl, supabaseAnonKey, rpcPayload).then((res) => {
          const chk = unwrapRpcOrThrow(res, "Không tải được lịch sử nhiệm vụ OTA.");
          if (chk.forbidden) throw new Error(chk.message);
          return Array.isArray(res.tasks) ? res.tasks : [];
        }),
      );
    }
    return tasksCache.get(key)!;
  };

  const executeTool = async (name: string, args: Record<string, unknown>) => {
    if (!allowedToolNames.has(name)) {
      return {
        ok: false,
        result: { error: "FORBIDDEN", message: `Tài khoản không có quyền sử dụng công cụ ${name}.` },
      };
    }
    try {
      const nowMs = Date.now();
      if (name === "get_fleet_overview") {
        const devices = await getDevicesCached();
        return { ok: true, result: computeFleetOverview(devices, args, nowMs) };
      }
      if (name === "query_devices") {
        const devices = await getDevicesCached();
        return { ok: true, result: filterAndSortDevices(devices, args, nowMs) };
      }
      if (name === "get_qa_report") {
        const rawMonth = String(args.month || "").trim().toLowerCase();
        const monthToFetch = rawMonth === "all"
          ? "all"
          : /^\d{4}-\d{2}$/.test(rawMonth)
            ? rawMonth
            : getVietnamNowParts(nowMs).monthVn;
        const logs = await getQaLogsCached(monthToFetch);
        return { ok: true, result: computeQaReport(logs, { ...args, month: monthToFetch }, nowMs) };
      }
      if (name === "get_ota_tasks_summary") {
        const tasks = await getTasksCached(String(args.mac || ""));
        let devices: unknown[] = [];
        if (allowedToolNames.has("get_fleet_overview")) {
          try {
            devices = await getDevicesCached();
          } catch (devErr) {
            if (devErr instanceof AuthAbortError) throw devErr;
            devices = [];
          }
        }
        return { ok: true, result: summarizeOtaTasks(tasks, devices, args) };
      }
      return { ok: false, result: { error: "UNKNOWN_TOOL", message: `Công cụ không tồn tại: ${name}` } };
    } catch (err) {
      if (err instanceof AuthAbortError) throw err;
      return {
        ok: false,
        result: { error: "TOOL_ERROR", message: err instanceof Error ? err.message : String(err) },
      };
    }
  };

  const encoder = new TextEncoder();

  const readableStream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const emit = (eventName: string, dataObj: Record<string, unknown>) => {
        const chunk = `event: ${eventName}\ndata: ${JSON.stringify(dataObj)}\n\n`;
        controller.enqueue(encoder.encode(chunk));
      };

      try {
        emit("status", { label: "Đang phân tích câu hỏi...", tools: [] });

        let prevId = initialPrevId;
        let currentInput: unknown = message;
        let lastInteractionId = "";
        let lastUsage: unknown = null;
        let emittedAnyText = false;
        const thinkingLevel = getThinkingLevelForModel(model);
        const toolsUsed = new Set<string>();
        const seenEventTypes = new Set<string>();

        for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
          const roundStartedAt = Date.now();
          const reqParams: Record<string, unknown> = {
            model,
            input: currentInput,
            system_instruction: systemInstruction,
            tools,
            generation_config: { thinking_level: thinkingLevel },
            stream: true,
          };
          if (prevId) {
            reqParams.previous_interaction_id = prevId;
          }

          let turnInteractionId = "";
          let turnHadText = false;
          let terminalFailureStatus = "";
          const pendingCalls = new Map<number, {
            id: string;
            name: string;
            argsStr: string;
            argsObj: Record<string, unknown> | null;
          }>();

          await callGeminiInteractionsStream(geminiApiKey, reqParams, (event) => {
            const evType = String(event?.event_type || "");
            if (evType) seenEventTypes.add(evType);

            if (evType === "error") {
              const errObj = event.error && typeof event.error === "object" ? (event.error as Record<string, unknown>) : {};
              const errCode = String(errObj.code || "GEMINI_STREAM_ERROR");
              const errMsg = String(errObj.message || "Gemini stream error");
              console.error("[sgl-ai-assistant] Gemini SSE error:", JSON.stringify({ round, model, errCode, errMsg }));
              throw new GeminiStreamError(errCode, errMsg);
            } else if (evType === "interaction.status_update") {
              const st = String(event.status || "");
              if (st === "failed" || st === "cancelled" || st === "incomplete") {
                terminalFailureStatus = st;
              }
            } else if (evType === "interaction.created") {
              const inter = event.interaction && typeof event.interaction === "object" ? (event.interaction as Record<string, unknown>) : null;
              if (inter && inter.id) {
                turnInteractionId = String(inter.id);
              }
            } else if (evType === "interaction.completed") {
              const inter = event.interaction && typeof event.interaction === "object" ? (event.interaction as Record<string, unknown>) : null;
              if (inter && inter.id) {
                turnInteractionId = String(inter.id);
              }
              if (inter && inter.usage) {
                lastUsage = inter.usage;
              }
              const completedStatus = String(inter?.status || "");
              const completedErr = inter?.error && typeof inter.error === "object" ? (inter.error as Record<string, unknown>) : null;
              if (completedErr || completedStatus === "failed" || completedStatus === "cancelled") {
                const errCode = String(completedErr?.code || completedStatus || "GEMINI_FAILED");
                const errMsg = String(completedErr?.message || `Interaction ended with status ${completedStatus}`);
                console.error("[sgl-ai-assistant] Gemini completed error:", JSON.stringify({ round, model, errCode, errMsg }));
                throw new GeminiStreamError(errCode, errMsg);
              }
            } else if (evType === "step.start") {
              const step = event.step && typeof event.step === "object" ? (event.step as Record<string, unknown>) : null;
              if (step && step.type === "function_call" && step.id && step.name) {
                const idx = typeof event.index === "number" ? event.index : pendingCalls.size;
                const initialArgs =
                  step.arguments && typeof step.arguments === "object" && !Array.isArray(step.arguments)
                    ? (step.arguments as Record<string, unknown>)
                    : null;
                pendingCalls.set(idx, {
                  id: String(step.id),
                  name: String(step.name),
                  argsStr: "",
                  argsObj: initialArgs,
                });
              }
            } else if (evType === "step.delta") {
              const delta = event.delta && typeof event.delta === "object" ? (event.delta as Record<string, unknown>) : null;
              if (!delta) return;
              if (delta.type === "text" && typeof delta.text === "string" && delta.text.length > 0) {
                emittedAnyText = true;
                turnHadText = true;
                emit("delta", { text: delta.text });
              } else if (delta.type === "arguments_delta" && typeof delta.arguments === "string") {
                const idx = typeof event.index === "number" ? event.index : -1;
                const entry = pendingCalls.get(idx);
                if (entry) {
                  entry.argsStr += delta.arguments;
                }
              }
            }
          });

          console.log(
            "[sgl-ai-assistant] Round done:",
            JSON.stringify({ round, elapsedMs: Date.now() - roundStartedAt, pendingTools: pendingCalls.size, turnHadText, seenCount: seenEventTypes.size }),
          );

          if (terminalFailureStatus && !turnHadText && pendingCalls.size === 0) {
            console.error("[sgl-ai-assistant] Gemini terminal status:", JSON.stringify({ round, model, terminalFailureStatus }));
            throw new GeminiStreamError(terminalFailureStatus, `Interaction ended with status ${terminalFailureStatus}`);
          }

          if (turnInteractionId) {
            lastInteractionId = turnInteractionId;
          }

          if (pendingCalls.size === 0) {
            break;
          }

          const calls = Array.from(pendingCalls.values());
          const labels = calls.map((c) => {
            toolsUsed.add(c.name);
            return (TOOL_STATUS_LABELS_VI as Record<string, string>)[c.name] || `Đang gọi ${c.name}...`;
          });
          emit("status", {
            label: Array.from(new Set(labels)).join(" "),
            tools: calls.map((c) => c.name),
          });

          const functionResults = await Promise.all(
            calls.map(async (call) => {
              let parsedArgs: Record<string, unknown> = {};
              if (call.argsStr.trim()) {
                try {
                  const p = JSON.parse(call.argsStr);
                  if (p && typeof p === "object" && !Array.isArray(p)) {
                    parsedArgs = p as Record<string, unknown>;
                  }
                } catch {
                  parsedArgs = call.argsObj || {};
                }
              } else if (call.argsObj) {
                parsedArgs = call.argsObj;
              }

              const exec = await executeTool(call.name, parsedArgs);
              const out: Record<string, unknown> = {
                type: "function_result",
                name: call.name,
                call_id: call.id,
                result: [{ type: "text", text: JSON.stringify(exec.result) }],
              };
              if (!exec.ok) out.is_error = true;
              return out;
            }),
          );

          if (!turnInteractionId) {
            throw new Error("Không nhận được interaction ID khi phản hồi tool.");
          }
          prevId = turnInteractionId;
          currentInput = functionResults;
          emit("status", { label: "Đang tổng hợp câu trả lời...", tools: [] });
        }

        if (!emittedAnyText) {
          console.warn(
            "[sgl-ai-assistant] Empty assistant output:",
            JSON.stringify({ model, toolsUsed: Array.from(toolsUsed), lastInteractionId, seenEvents: Array.from(seenEventTypes) }),
          );
          emit("error", {
            code: "EMPTY_RESPONSE",
            message: "Trợ lý AI chưa nhận được câu trả lời từ Gemini (có thể do quá thời gian chờ). Vui lòng thử lại.",
          });
          return;
        }

        const signedInteractionId = lastInteractionId
          ? await signInteractionId(lastInteractionId, userKey, hmacSecret)
          : "";
        emit("done", {
          interaction_id: signedInteractionId,
          tools_used: Array.from(toolsUsed),
          model,
          usage: lastUsage,
        });
      } catch (err) {
        if (err instanceof AuthAbortError) {
          emit("error", {
            code: err.code,
            message: err.message,
            kill_switch: err.killSwitch || null,
          });
        } else {
          const errCode = err instanceof GeminiStreamError ? err.code : "";
          const raw = err instanceof Error ? err.message : String(err || "Unknown error");
          console.error("[sgl-ai-assistant] error:", JSON.stringify({ errCode, raw }));
          const friendly = formatFriendlyAiError(err);
          emit("error", friendly);
        }
      } finally {
        controller.close();
      }
    },
  });

  return new Response(readableStream, {
    status: 200,
    headers: {
      ...corsHeaders,
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
      "Connection": "keep-alive",
    },
  });
});
