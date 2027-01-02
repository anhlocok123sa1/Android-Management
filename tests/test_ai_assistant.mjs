import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import {
  buildSystemInstruction,
  computeFleetOverview,
  computeQaReport,
  createInMemoryRateLimiter,
  filterAndSortDevices,
  formatFriendlyAiError,
  getAllowedToolDeclarations,
  hasAnyAiPermission,
  isAllowedOrigin,
  isErrorProjectName,
  parseSseChunk,
  parseStorageMb,
  signInteractionId,
  summarizeOtaTasks,
  validateInteractionId,
  verifySignedInteractionId,
} from "../supabase/functions/sgl-ai-assistant/analytics.mjs";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/i, "$1")), "..");
const aiUi = require(path.join(ROOT, "web", "ai_assistant.js"));

function testOriginAndInputGuards() {
  assert.equal(isAllowedOrigin("https://anhlocok123sa1.github.io"), true);
  assert.equal(isAllowedOrigin("http://localhost:8080"), true);
  assert.equal(isAllowedOrigin("http://127.0.0.1:5173"), true);
  assert.equal(isAllowedOrigin("https://evil.example"), false);
  assert.equal(isAllowedOrigin("https://evil.example", "https://custom.sgl.vn, https://other.local"), false);
  assert.equal(isAllowedOrigin("https://custom.sgl.vn", "https://custom.sgl.vn, https://other.local"), true);

  assert.equal(validateInteractionId("v1_abc123-XYZ.99"), "v1_abc123-XYZ.99");
  assert.equal(validateInteractionId(""), "");
  assert.equal(validateInteractionId("bad id with spaces"), "");
  assert.equal(validateInteractionId("a/b"), "");
  assert.equal(validateInteractionId("x"), "");
  assert.equal(validateInteractionId("a".repeat(200)), "");

  const sseEvents = [];
  let sseBuf = "";
  sseBuf = parseSseChunk(sseBuf + "event: step.delta\r\ndata: {\"delta\":{\"type\":\"text\",\"text\":\"ok\"}}\r\n\r\ndata: [DONE]\n\n", (e, d) => sseEvents.push([e, d]));
  assert.equal(sseEvents.length, 1);
  assert.equal(sseEvents[0][0], "step.delta");
  assert.equal(sseEvents[0][1].delta.text, "ok");
  assert.equal(sseBuf, "");
  console.log("✅ Origin, interaction ID & backend SSE parser guards passed");
}

function testRbacToolGating() {
  const noPermUser = { username: "guest", role: "viewer", permissions: [] };
  assert.equal(hasAnyAiPermission(noPermUser), false);
  assert.equal(getAllowedToolDeclarations(noPermUser).length, 0);

  const devicesOnlyViewer = { username: "v1", role: "viewer", permissions: ["devices.view"] };
  assert.equal(hasAnyAiPermission(devicesOnlyViewer), true);
  const devTools = getAllowedToolDeclarations(devicesOnlyViewer).map((t) => t.name);
  assert.deepEqual(devTools, ["get_fleet_overview", "query_devices"]);

  const qaOnly = { username: "qa1", role: "viewer", permissions: ["qa.view"] };
  assert.deepEqual(getAllowedToolDeclarations(qaOnly).map((t) => t.name), ["get_qa_report"]);

  const tech = {
    username: "tech1",
    role: "technician",
    permissions: ["devices.view", "qa.view", "ota.deploy"],
    allowed_projects: ["Xã A", "Xã B"],
  };
  assert.deepEqual(
    getAllowedToolDeclarations(tech).map((t) => t.name),
    ["get_fleet_overview", "query_devices", "get_qa_report", "get_ota_tasks_summary"],
  );
  const sysInst = buildSystemInstruction(tech, { isoVn: "2026-12-30T10:00:00+07:00", dateVn: "2026-12-30", monthVn: "2026-12" });
  assert.ok(sysInst.includes("2 dự án được phép: Xã A, Xã B"));

  const admin = { username: "admin", role: "super_admin", permissions: [] };
  assert.equal(hasAnyAiPermission(admin), true);
  assert.equal(getAllowedToolDeclarations(admin).length, 4);
  console.log("✅ RBAC tool gating passed");
}

function testFleetOverviewAndFiltering() {
  const nowMs = Date.parse("2026-12-30T03:00:00Z");
  const devices = [
    {
      mac: "AA11BB22CC01",
      anydesk_id: "111222333",
      project: "Xã An Phú",
      software: "Radio 3.6",
      status: "online",
      last_seen: "2026-12-30T02:58:00Z",
      storage_mb: "1200 MB",
      iot_id: "IOT01",
      qa_date: "2026-12-20",
      notes: "Bình thường",
    },
    {
      mac: "AA11BB22CC02",
      anydesk_id: "111222334",
      project: "Xã An Phú",
      software: "Radio 3.6",
      status: "offline",
      last_seen: "2026-12-28T00:00:00Z", // 51h ago
      storage_mb: "320",
      iot_id: "",
      qa_date: "",
      notes: "Hết dung lượng",
    },
    {
      mac: "AA11BB22CC03",
      anydesk_id: "",
      project: "Xã Bình Lợi",
      software: "ICS 2.0",
      status: "offline",
      last_seen: "", // never seen -> counts as over threshold
      storage_mb: "450",
      iot_id: "-",
      qa_date: "2026-12-01",
      notes: "",
    },
    {
      mac: "AA11BB22CC04",
      anydesk_id: "999888777",
      project: "Xã Bình Lợi",
      software: "Radio 3.6",
      status: "busy",
      last_seen: "2026-12-30T02:50:00Z",
      storage_mb: "800",
      iot_id: "IOT04",
      qa_date: "2026-12-25",
    },
  ];

  assert.equal(parseStorageMb("1200 MB"), 1200);
  assert.equal(parseStorageMb("320,5"), 320.5);
  assert.equal(parseStorageMb(""), null);
  assert.equal(parseStorageMb("0"), null);

  const overview = computeFleetOverview(devices, { offline_hours_threshold: 24, low_storage_mb_threshold: 500 }, nowMs);
  assert.equal(overview.total_devices, 4);
  assert.equal(overview.online, 1);
  assert.equal(overview.offline, 2);
  assert.equal(overview.busy, 1);
  assert.equal(overview.offline_over_threshold_count, 2);
  assert.equal(overview.low_storage_count, 2);
  assert.equal(overview.missing_iot_id_count, 2);
  assert.equal(overview.missing_anydesk_count, 1);
  assert.equal(overview.missing_qa_date_count, 1);
  assert.equal(overview.by_project.length, 2);

  const filteredProj = computeFleetOverview(devices, { project: "an phú" }, nowMs);
  assert.equal(filteredProj.total_devices, 2);
  assert.equal(filteredProj.online, 1);
  assert.equal(filteredProj.offline, 1);

  const qOffline = filterAndSortDevices(devices, { offline_hours_min: 24, sort_by: "last_seen_asc" }, nowMs);
  assert.equal(qOffline.total_matched, 2);
  assert.equal(qOffline.devices[0].mac, "AA11BB22CC03");
  assert.equal(qOffline.devices[1].mac, "AA11BB22CC02");
  assert.equal(qOffline.devices[1].offline_hours, 51);

  const qLowStorage = filterAndSortDevices(devices, { max_storage_mb: 400 }, nowMs);
  assert.equal(qLowStorage.total_matched, 1);
  assert.equal(qLowStorage.devices[0].mac, "AA11BB22CC02");

  const qSearch = filterAndSortDevices(devices, { search: "bình lợi" }, nowMs);
  assert.equal(qSearch.total_matched, 2);

  // Limit cap at 50
  const many = Array.from({ length: 65 }, (_, i) => ({
    mac: `AA00000000${String(i).padStart(2, "0")}`,
    project: "Test",
    status: "offline",
  }));
  const qCap = filterAndSortDevices(many, { limit: 999 }, nowMs);
  assert.equal(qCap.total_matched, 65);
  assert.equal(qCap.returned_count, 50);
  assert.equal(qCap.truncated, true);
  console.log("✅ Fleet overview & device filtering passed");
}

function testQaReportAndOtaSummary() {
  assert.equal(isErrorProjectName("Mạch lỗi tháng 12"), true);
  assert.equal(isErrorProjectName("Box Loi"), true);
  assert.equal(isErrorProjectName("Xã An Phú"), false);

  const logs = [
    { log_id: "L1", qa_date: "2026-12-10", qa_month: "2026-12", anydesk_id: "111", mac: "AA01", project: "Xã A", result: "PASS", qa_round: 1, performed_by: "kiet" },
    { log_id: "L2", qa_date: "2026-12-11", qa_month: "2026-12", anydesk_id: "111", mac: "AA01", project: "Xã A", result: "PASS", qa_round: 2, performed_by: "kiet" },
    { log_id: "L3", qa_date: "2026-12-11", qa_month: "2026-12", anydesk_id: "222", mac: "AA02", project: "Bảo hành lỗi", result: "PASS", qa_round: 1, performed_by: "" },
    { log_id: "L4", qa_date: "2026-11-28", qa_month: "2026-11", anydesk_id: "333", mac: "AA03", project: "Xã B", result: "PASS", qa_round: 1, performed_by: "minh" },
  ];

  const report = computeQaReport(logs, { month: "2026-12", include_recent_logs: true, recent_limit: 5 });
  assert.equal(report.month, "2026-12");
  assert.equal(report.total_turns, 3);
  assert.equal(report.pass_count, 2);
  assert.equal(report.error_count, 1);
  assert.equal(report.retest_count, 1);
  assert.equal(report.unique_boxes_count, 2);
  assert.equal(report.pass_rate_pct, 66.7);
  assert.equal(report.by_technician[0].technician, "kiet");
  assert.equal(report.by_technician[0].total, 2);
  assert.equal(report.by_technician[1].technician, "(Chưa ghi nhận)");
  assert.equal(report.by_technician[1].error, 1);
  assert.equal(report.recent_logs.length, 3);

  const longLog = "E".repeat(600);
  const ota = summarizeOtaTasks(
    [
      { task_id: "T1", template_name: "Update Radio 3.6", target_mac: "aa:11:bb:22:cc:01", status: "failed", created_at: "2026-12-30T01:00:00Z", result: longLog },
      { task_id: "T2", template_name: "Update Radio 3.6", target_mac: "AA11BB22CC02", status: "completed", created_at: "2026-12-30T02:00:00Z", result: "OK" },
    ],
    [{ mac: "AA11BB22CC01", project: "Xã An Phú", anydesk_id: "111222333" }],
  );
  assert.equal(ota.total_recent, 2);
  assert.equal(ota.by_status.failed, 1);
  assert.equal(ota.by_status.completed, 1);
  assert.equal(ota.tasks[0].task_id, "T2");
  assert.equal(ota.tasks[1].project, "Xã An Phú");
  assert.ok(ota.tasks[1].result.length <= 401);
  console.log("✅ QA report & OTA summary passed");
}

function testFrontendHelpersAndXssDefense() {
  assert.equal(
    aiUi.getAiAssistantEndpoint("https://ecxzwxjalcifpiuskdty.supabase.co/rest/v1/rpc/sgl_webhook"),
    "https://ecxzwxjalcifpiuskdty.supabase.co/functions/v1/sgl-ai-assistant",
  );
  assert.equal(
    aiUi.getAiAssistantEndpoint("https://script.google.com/macros/s/abc/exec"),
    "https://ecxzwxjalcifpiuskdty.supabase.co/functions/v1/sgl-ai-assistant",
  );

  // Split SSE chunk parsing across CRLF and LF boundaries
  const events = [];
  let buf = "";
  buf = aiUi.parseSseChunk(buf + "event: status\r\ndata: {\"label\":\"Đang ", (e, d) => events.push([e, d]));
  assert.equal(events.length, 0);
  buf = aiUi.parseSseChunk(buf + "lọc\"}\r\n\r\nevent: delta\ndata: {\"text\":\"Xin ", (e, d) => events.push([e, d]));
  assert.equal(events.length, 1);
  assert.equal(events[0][0], "status");
  assert.equal(events[0][1].label, "Đang lọc");
  buf = aiUi.parseSseChunk(buf + "chào\"}\n\n", (e, d) => events.push([e, d]));
  assert.equal(events.length, 2);
  assert.equal(events[1][0], "delta");
  assert.equal(events[1][1].text, "Xin chào");
  assert.equal(buf, "");

  // XSS defense & Markdown formatting
  const unsafe = `<script>alert(1)</script>\n<img src=x onerror=alert(2)>\n\n**Báo cáo**\n| Dự án | Số box |\n| --- | --- |\n| Xã A | 10 |\n- Mục \`MAC123\`\n[link](javascript:alert(3))`;
  const rendered = aiUi.renderSafeAiMarkdown(unsafe);
  assert.ok(!rendered.includes("<script>"), "Must escape <script>");
  assert.ok(!rendered.includes("<img "), "Must escape <img>");
  assert.ok(!rendered.includes("href=\"javascript:"), "Must not render executable links");
  assert.ok(rendered.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  assert.ok(rendered.includes("<strong>Báo cáo</strong>"));
  assert.ok(rendered.includes("<table class=\"ai-md-table\">"));
  assert.ok(rendered.includes("<td>Xã A</td><td>10</td>"));
  assert.ok(rendered.includes("<code class=\"ai-inline-code\">MAC123</code>"));

  const qaPrompts = aiUi.getQuickPromptsForUser({ role: "viewer", permissions: ["qa.view"] });
  assert.ok(qaPrompts.some((p) => p.label.includes("QA")));
  assert.ok(!qaPrompts.some((p) => p.label.includes("Fleet")));
  console.log("✅ Frontend SSE parser, Markdown XSS defense & quick prompts passed");
}

async function testRateLimiterAndSignedIdsAndErrorSanitization() {
  const rl = createInMemoryRateLimiter({ maxRequests: 3, windowMs: 10_000 });
  const t0 = 1_700_000_000_000;
  assert.deepEqual(rl.check("user-1", t0), { allowed: true, retryAfterSeconds: 0, remaining: 2 });
  assert.deepEqual(rl.check("user-1", t0 + 1000), { allowed: true, retryAfterSeconds: 0, remaining: 1 });
  assert.deepEqual(rl.check("user-1", t0 + 2000), { allowed: true, retryAfterSeconds: 0, remaining: 0 });
  const blocked = rl.check("user-1", t0 + 3000);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSeconds > 0);
  assert.equal(blocked.remaining, 0);
  assert.equal(rl.check("user-2", t0 + 3000).allowed, true);
  assert.equal(rl.check("user-1", t0 + 10_000).allowed, true);

  // Exercise automatic pruning when bucket map exceeds 500 keys
  for (let i = 0; i < 510; i++) {
    assert.equal(rl.check(`bulk-${i}`, t0).allowed, true);
  }
  assert.equal(rl.check("bulk-0", t0 + 10_001).allowed, true);

  const secret = "hmac-test-secret-key";
  const rawId = "v1_abc123-XYZ.99";
  const signed = await signInteractionId(rawId, "user-42", secret);
  assert.match(signed, /^v1_abc123-XYZ\.99\.[0-9a-f]{16}$/);
  assert.equal(await verifySignedInteractionId(signed, "user-42", secret), rawId);
  assert.equal(await verifySignedInteractionId(signed, "user-99", secret), "");
  assert.equal(await verifySignedInteractionId(signed, "user-42", "wrong-secret"), "");
  const flippedChar = signed.endsWith("0") ? "1" : "0";
  const tamperedSig = signed.slice(0, -1) + flippedChar;
  assert.equal(await verifySignedInteractionId(tamperedSig, "user-42", secret), "");
  assert.equal(await verifySignedInteractionId(`tampered_${signed}`, "user-42", secret), "");
  assert.equal(await verifySignedInteractionId(rawId, "user-42", secret), "");
  assert.equal(await verifySignedInteractionId(signed.toUpperCase(), "user-42", secret), "");
  assert.equal(await signInteractionId("bad id", "user-42", secret), "");
  assert.equal(await signInteractionId(rawId, "user-42", ""), "");

  const secretErr = new Error("INTERNAL_KEY=super-secret-value\n    at secretFn (/srv/edge/index.ts:42:7)");
  const sanitized = formatFriendlyAiError(secretErr);
  assert.equal(sanitized.code, "AI_ERROR");
  assert.equal(sanitized.message, "Trợ lý AI gặp lỗi khi xử lý yêu cầu. Vui lòng thử lại sau.");
  assert.ok(!sanitized.message.includes("super-secret-value"));
  assert.ok(!sanitized.message.includes("/srv/edge/index.ts"));

  const codedErr = Object.assign(new Error("Upstream exploded: token=xyz"), { code: "INTERNAL" });
  const sanitizedCoded = formatFriendlyAiError(codedErr);
  assert.equal(sanitizedCoded.code, "INTERNAL");
  assert.equal(sanitizedCoded.message, "Trợ lý AI gặp lỗi khi xử lý yêu cầu. Vui lòng thử lại sau.");
  assert.ok(!sanitizedCoded.message.includes("token=xyz"));

  assert.equal(formatFriendlyAiError(new Error("gateway_timeout")).code, "TIMEOUT");
  assert.equal(formatFriendlyAiError(new Error("HTTP 429 quota")).code, "RATE_LIMITED");
  assert.equal(formatFriendlyAiError(new Error("invalid api_key")).code, "AI_AUTH_ERROR");
  assert.equal(formatFriendlyAiError(new Error("model not found")).code, "MODEL_NOT_FOUND");
  console.log("✅ Rate limiter, HMAC interaction IDs & error sanitization passed");
}

function testStaticContractsAndSecurityInvariants() {
  const edgeCode = fs.readFileSync(path.join(ROOT, "supabase", "functions", "sgl-ai-assistant", "index.ts"), "utf8");
  const analyticsCode = fs.readFileSync(path.join(ROOT, "supabase", "functions", "sgl-ai-assistant", "analytics.mjs"), "utf8");
  const html = fs.readFileSync(path.join(ROOT, "web", "index.html"), "utf8");
  const appJs = fs.readFileSync(path.join(ROOT, "web", "app.js"), "utf8");

  assert.match(edgeCode, /gemini-3\.5-flash-lite/);
  assert.match(edgeCode, /generativelanguage\.googleapis\.com\/v1\/interactions/);
  assert.match(edgeCode, /Api-Revision/);
  assert.match(edgeCode, /2026-05-20/);
  assert.match(edgeCode, /AbortController/);
  assert.ok(!/gemini-(2\.5|2\.0|1\.5)/.test(edgeCode), "Must not use deprecated Gemini models");
  assert.ok(!edgeCode.includes("generateContent"), "Must use Interactions API, not legacy generateContent");
  assert.ok(!/\b(temperature|top_p|top_k|thinking_budget)\b/.test(edgeCode), "Must not pass deprecated Gemini params");
  assert.match(edgeCode, /verify_auth/);
  assert.match(edgeCode, /SYSTEM_DISABLED/);
  assert.match(edgeCode, /UNAUTHORIZED/);
  assert.match(edgeCode, /FORBIDDEN/);
  assert.match(edgeCode, /AI_NOT_CONFIGURED/);
  assert.match(edgeCode, /GEMINI_API_KEY/);
  assert.match(edgeCode, /aiRateLimiter/);
  assert.match(edgeCode, /AI_RATE_LIMIT_MAX/);
  assert.match(edgeCode, /RATE_LIMITED/);
  assert.match(edgeCode, /verifySignedInteractionId/);
  assert.match(edgeCode, /signInteractionId/);
  assert.match(edgeCode, /SGL_AI_HMAC_SECRET/);
  assert.match(edgeCode, /429,/);
  assert.match(edgeCode, /console\.error\("\[sgl-ai-assistant\] error:"/);
  assert.ok(!edgeCode.includes("raw.slice("), "Must not interpolate raw upstream error slice into user message");
  assert.ok(!analyticsCode.includes("raw.slice("), "Must not interpolate raw upstream error slice into user message");
  assert.match(edgeCode, /evType === "error"/);
  assert.match(edgeCode, /EMPTY_RESPONSE/);
  assert.match(edgeCode, /getThinkingLevelForModel/);
  assert.match(edgeCode, /return "minimal"/);

  const d11Idx = html.search(/src="d11_printer\.js(?:\?v=[^"]+)?"/);
  const appIdx = html.search(/src="app\.js(?:\?v=[^"]+)?"/);
  const aiIdx = html.search(/src="ai_assistant\.js(?:\?v=[^"]+)?"/);
  assert.ok(d11Idx > 0 && appIdx > d11Idx && aiIdx > appIdx, "Script order must be d11_printer.js -> app.js -> ai_assistant.js");

  for (const id of ["btnSidebarAiAssistant", "btnOpenAiAssistant", "drawerAiAssistant", "aiQuickPrompts", "aiMessagesList", "txtAiPrompt", "btnAiSend", "btnAiStop"]) {
    assert.ok(html.includes(`id="${id}"`), `index.html missing #${id}`);
  }

  assert.match(appJs, /function handleLogout[\s\S]*?resetAiAssistantChat\(true\)/);
  assert.match(appJs, /function applyRolePermissionsToUI[\s\S]*?syncAiAssistantUserContext\(\)/);
  assert.ok(!html.includes("GEMINI_API_KEY"), "Must never embed GEMINI_API_KEY in frontend HTML");
  assert.ok(!fs.readFileSync(path.join(ROOT, "web", "ai_assistant.js"), "utf8").includes("GEMINI_API_KEY"));
  console.log("✅ Static security & contract invariants passed");
}

testOriginAndInputGuards();
testRbacToolGating();
testFleetOverviewAndFiltering();
testQaReportAndOtaSummary();
testFrontendHelpersAndXssDefense();
await testRateLimiterAndSignedIdsAndErrorSanitization();
testStaticContractsAndSecurityInvariants();
console.log("🎉 ALL AI ASSISTANT TESTS PASSED");
