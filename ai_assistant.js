/* global state, DEFAULT_SUPABASE_URL, DEFAULT_SUPABASE_PUBLISHABLE_KEY, getStoredAuthSession, getCurrentUser, hasPermission, hasAnyPermission, showToast, handleLogout, handleSystemDisabledResponse */
// ============================================================================
// SGL SMART BROADCAST CLOUD — TRỢ LÝ AI HỎI–ĐÁP FLEET & BÁO CÁO QA/DỰ ÁN
// ============================================================================

const AI_REQUIRED_ANY_PERMS = ["devices.view", "qa.view", "ota.deploy", "templates.manage"];

function getAiAssistantEndpoint(webhookUrl) {
  const fallbackBase = (typeof DEFAULT_SUPABASE_URL === "string" && DEFAULT_SUPABASE_URL)
    ? DEFAULT_SUPABASE_URL
    : "https://ecxzwxjalcifpiuskdty.supabase.co";
  const raw = String(webhookUrl || "").trim();
  if (raw) {
    try {
      const u = new URL(raw);
      if (u.protocol === "https:" && u.hostname.endsWith(".supabase.co")) {
        return `${u.origin}/functions/v1/sgl-ai-assistant`;
      }
    } catch (_) {
      // Fall back to default Supabase project origin
    }
  }
  return `${fallbackBase.replace(/\/+$/, "")}/functions/v1/sgl-ai-assistant`;
}

function parseSseChunk(buffer, onEvent) {
  const normalized = String(buffer || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const blocks = normalized.split("\n\n");
  const tail = blocks.pop() ?? "";

  for (const block of blocks) {
    if (!block.trim()) continue;
    let eventName = "message";
    const dataLines = [];
    for (const line of block.split("\n")) {
      if (!line || line.startsWith(":")) continue;
      const colonIdx = line.indexOf(":");
      const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
      let value = colonIdx === -1 ? "" : line.slice(colonIdx + 1);
      if (value.startsWith(" ")) value = value.slice(1);
      if (field === "event") {
        eventName = value.trim() || "message";
      } else if (field === "data") {
        dataLines.push(value);
      }
    }
    if (dataLines.length === 0) continue;
    const rawData = dataLines.join("\n");
    let parsed = rawData;
    try {
      parsed = JSON.parse(rawData);
    } catch (_) {
      // Keep raw string when payload is not JSON
    }
    if (typeof onEvent === "function") {
      onEvent(eventName, parsed);
    }
  }
  return tail;
}

function escapeAiHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function formatAiInline(escapedText) {
  const codeTokens = [];
  let out = escapedText.replace(/`([^`\n]+)`/g, (_m, code) => {
    const idx = codeTokens.length;
    codeTokens.push(`<code class="ai-inline-code">${code}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });
  out = out.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/\*([^*\n]+)\*/g, "<em>$1</em>");
  out = out.replace(/\u0000CODE(\d+)\u0000/g, (_m, i) => codeTokens[Number(i)] || "");
  return out;
}

function splitMarkdownTableRow(line) {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|")) trimmed = trimmed.slice(0, -1);
  return trimmed.split("|").map((cell) => cell.trim());
}

function isMarkdownTableSeparator(line) {
  const t = line.trim();
  if (!t.includes("-")) return false;
  return /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/.test(t);
}

function renderSafeAiMarkdown(mdText) {
  const escaped = escapeAiHtml(String(mdText || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n"));
  if (!escaped.trim()) return "";

  const lines = escaped.split("\n");
  const htmlParts = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith("```")) {
      const codeLines = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      htmlParts.push(`<pre class="ai-code-block"><code>${codeLines.join("\n")}</code></pre>`);
      continue;
    }

    // Headings
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.*)$/);
    if (headingMatch) {
      const level = Math.min(4, Math.max(2, headingMatch[1].length + 1));
      htmlParts.push(`<h${level} class="ai-md-h">${formatAiInline(headingMatch[2])}</h${level}>`);
      i++;
      continue;
    }

    // Pipe table
    if (trimmed.includes("|") && i + 1 < lines.length && isMarkdownTableSeparator(lines[i + 1])) {
      const headers = splitMarkdownTableRow(trimmed);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
        rows.push(splitMarkdownTableRow(lines[i]));
        i++;
      }
      const thead = `<thead><tr>${headers.map((h) => `<th>${formatAiInline(h)}</th>`).join("")}</tr></thead>`;
      const tbody = rows.length
        ? `<tbody>${rows.map((r) => `<tr>${headers.map((_h, col) => `<td>${formatAiInline(r[col] || "")}</td>`).join("")}</tr>`).join("")}</tbody>`
        : "";
      htmlParts.push(`<div class="ai-table-wrap"><table class="ai-md-table">${thead}${tbody}</table></div>`);
      continue;
    }

    // Unordered list
    if (/^[-*•]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        items.push(`<li>${formatAiInline(lines[i].trim().replace(/^[-*•]\s+/, ""))}</li>`);
        i++;
      }
      htmlParts.push(`<ul class="ai-md-list">${items.join("")}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(`<li>${formatAiInline(lines[i].trim().replace(/^\d+\.\s+/, ""))}</li>`);
        i++;
      }
      htmlParts.push(`<ol class="ai-md-list">${items.join("")}</ol>`);
      continue;
    }

    // Paragraph (group consecutive non-block lines)
    const pLines = [];
    while (i < lines.length) {
      const cur = lines[i];
      const curTrim = cur.trim();
      if (
        !curTrim
        || curTrim.startsWith("```")
        || /^(#{1,4})\s+/.test(curTrim)
        || /^[-*•]\s+/.test(curTrim)
        || /^\d+\.\s+/.test(curTrim)
        || (curTrim.includes("|") && i + 1 < lines.length && isMarkdownTableSeparator(lines[i + 1]))
      ) {
        break;
      }
      pLines.push(formatAiInline(curTrim));
      i++;
    }
    if (pLines.length > 0) {
      htmlParts.push(`<p class="ai-md-p">${pLines.join("<br>")}</p>`);
    }
  }

  return htmlParts.join("");
}

function userObjHasPerm(user, perm) {
  if (!user || typeof user !== "object") return false;
  if (String(user.role || "").toLowerCase() === "super_admin") return true;
  return Array.isArray(user.permissions) && user.permissions.includes(perm);
}

function getQuickPromptsForUser(user) {
  const prompts = [];
  if (userObjHasPerm(user, "devices.view")) {
    prompts.push({
      label: "Tổng quan Fleet",
      text: "Tổng quan số box online, offline quá 24h và bộ nhớ dưới 500MB theo từng dự án?",
    });
    prompts.push({
      label: "Box offline lâu nhất",
      text: "Liệt kê 15 box đang offline lâu nhất hoặc chưa có IoT ID để kỹ thuật kiểm tra.",
    });
  }
  if (userObjHasPerm(user, "qa.view")) {
    prompts.push({
      label: "Tổng kết QA tháng",
      text: "Tổng kết sản lượng QA tháng này theo từng kỹ thuật viên và dự án (đạt, lỗi, QA lại).",
    });
  }
  if (userObjHasPerm(user, "devices.view") || userObjHasPerm(user, "qa.view")) {
    prompts.push({
      label: "Báo cáo bàn giao hôm nay",
      text: "Viết báo cáo bàn giao ngắn gọn hôm nay dạng bảng Markdown để copy gửi quản lý.",
    });
  }
  if (prompts.length < 4 && (userObjHasPerm(user, "ota.deploy") || userObjHasPerm(user, "templates.manage"))) {
    prompts.push({
      label: "Tình hình OTA gần đây",
      text: "Tóm tắt các nhiệm vụ OTA gần đây và liệt kê các task lỗi cần xử lý.",
    });
  }
  return prompts.slice(0, 4);
}

const aiAssistantState = {
  open: false,
  busy: false,
  previousInteractionId: "",
  messages: [],
  abortController: null,
  escBound: false,
};

function getAiMessageCopyText(msgIdx) {
  const msg = aiAssistantState.messages[msgIdx];
  return msg ? String(msg.content || "") : "";
}

function copyAiAssistantMessage(msgIdx) {
  const text = getAiMessageCopyText(msgIdx);
  if (!text) return;
  const done = () => {
    if (typeof showToast === "function") showToast("✅ Đã sao chép báo cáo AI");
  };
  if (typeof navigator !== "undefined" && navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopyAiText(text, done));
  } else {
    fallbackCopyAiText(text, done);
  }
}

function fallbackCopyAiText(text, onDone) {
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
    if (onDone) onDone();
  } catch (_) {
    if (typeof showToast === "function") showToast("Không thể sao chép tự động, vui lòng chọn văn bản.", true);
  }
}

function syncAiAssistantUserContext() {
  if (typeof document === "undefined") return;
  const user = typeof getCurrentUser === "function" ? getCurrentUser() : null;
  const scopeEl = document.getElementById("aiScopePill");
  if (scopeEl) {
    if (!user) {
      scopeEl.textContent = "Chưa đăng nhập";
    } else if (Array.isArray(user.allowed_projects) && user.allowed_projects.length > 0) {
      scopeEl.textContent = `Phạm vi: ${user.allowed_projects.length} dự án`;
      scopeEl.title = user.allowed_projects.join(", ");
    } else {
      scopeEl.textContent = "Phạm vi: Toàn hệ thống";
      scopeEl.title = "Toàn bộ dự án bạn có quyền xem";
    }
  }

  const chipsEl = document.getElementById("aiQuickPrompts");
  if (chipsEl) {
    const prompts = getQuickPromptsForUser(user);
    chipsEl.innerHTML = prompts
      .map(
        (p, idx) =>
          `<button type="button" class="ai-chip" data-ai-prompt-idx="${idx}" title="${escapeAiHtml(p.text)}">${escapeAiHtml(p.label)}</button>`,
      )
      .join("");
    chipsEl.querySelectorAll("[data-ai-prompt-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.getAttribute("data-ai-prompt-idx"));
        if (prompts[idx]) sendAiAssistantMessage(prompts[idx].text);
      });
    });
  }
}

function renderAiMessages() {
  if (typeof document === "undefined") return;
  const listEl = document.getElementById("aiMessagesList");
  if (!listEl) return;

  if (aiAssistantState.messages.length === 0) {
    listEl.innerHTML = `
      <div class="ai-empty-state">
        <div class="ai-empty-icon" aria-hidden="true">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none">
            <path d="M12 3l1.9 5.8a2 2 0 0 0 1.3 1.3L21 12l-5.8 1.9a2 2 0 0 0-1.3 1.3L12 21l-1.9-5.8a2 2 0 0 0-1.3-1.3L3 12l5.8-1.9a2 2 0 0 0 1.3-1.3L12 3z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>
          </svg>
        </div>
        <div class="ai-empty-title">Trợ lý AI Hỏi–Đáp Fleet &amp; QA</div>
        <p class="ai-empty-desc">
          Hỏi nhanh số box offline, bộ nhớ thấp, sản lượng QA theo kỹ thuật viên, hoặc nhờ tổng hợp báo cáo bàn giao. Dữ liệu luôn tự động lọc theo quyền tài khoản của bạn.
        </p>
      </div>
    `;
    return;
  }

  listEl.innerHTML = aiAssistantState.messages
    .map((msg, idx) => {
      if (msg.role === "user") {
        return `
          <div class="ai-msg ai-msg-user">
            <div class="ai-msg-bubble">${escapeAiHtml(msg.content).replace(/\n/g, "<br>")}</div>
          </div>
        `;
      }
      const statusHtml = msg.status
        ? `<div class="ai-msg-status"><span class="ai-status-dot"></span><span>${escapeAiHtml(msg.status)}</span></div>`
        : "";
      const bodyHtml = msg.content
        ? `<div class="ai-md-body">${renderSafeAiMarkdown(msg.content)}</div>`
        : "";
      const errHtml = msg.error
        ? `<div class="ai-msg-error" role="alert">${escapeAiHtml(msg.error)}</div>`
        : "";
      const showCopy = !msg.streaming && Boolean(msg.content);
      const toolsMeta = Array.isArray(msg.toolsUsed) && msg.toolsUsed.length > 0
        ? `<span class="ai-tools-meta mono">${escapeAiHtml(msg.toolsUsed.join(", "))}</span>`
        : "";
      const footerHtml = (showCopy || toolsMeta)
        ? `
          <div class="ai-msg-actions">
            ${toolsMeta}
            ${showCopy ? `<button type="button" class="btn btn-outline btn-sm ai-copy-btn" data-ai-copy-idx="${idx}">Sao chép</button>` : ""}
          </div>
        `
        : "";

      return `
        <div class="ai-msg ai-msg-assistant">
          <div class="ai-msg-bubble">
            ${statusHtml}
            ${bodyHtml}
            ${errHtml}
            ${footerHtml}
          </div>
        </div>
      `;
    })
    .join("");

  listEl.querySelectorAll("[data-ai-copy-idx]").forEach((btn) => {
    btn.addEventListener("click", () => {
      copyAiAssistantMessage(Number(btn.getAttribute("data-ai-copy-idx")));
    });
  });

  listEl.scrollTop = listEl.scrollHeight;
}

function updateAiComposerState() {
  if (typeof document === "undefined") return;
  const sendBtn = document.getElementById("btnAiSend");
  const stopBtn = document.getElementById("btnAiStop");
  const input = document.getElementById("txtAiPrompt");
  if (sendBtn) {
    sendBtn.hidden = aiAssistantState.busy;
    sendBtn.disabled = aiAssistantState.busy;
  }
  if (stopBtn) {
    stopBtn.hidden = !aiAssistantState.busy;
  }
  if (input) {
    input.disabled = aiAssistantState.busy;
  }
}

function bindAiDrawerEvents() {
  if (typeof document === "undefined" || aiAssistantState.escBound) return;
  aiAssistantState.escBound = true;
  document.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && aiAssistantState.open) {
      closeAiAssistantDrawer();
    }
  });
  const txt = document.getElementById("txtAiPrompt");
  if (txt) {
    txt.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" && !ev.shiftKey) {
        ev.preventDefault();
        sendAiAssistantMessage();
      }
    });
  }
}

function openAiAssistantDrawer() {
  if (typeof hasAnyPermission === "function" && !hasAnyPermission(AI_REQUIRED_ANY_PERMS)) {
    if (typeof showToast === "function") {
      showToast("⛔ Tài khoản chưa được cấp quyền xem dữ liệu để dùng Trợ lý AI.", true);
    }
    return;
  }
  bindAiDrawerEvents();
  syncAiAssistantUserContext();
  renderAiMessages();
  updateAiComposerState();

  const drawer = document.getElementById("drawerAiAssistant");
  if (drawer) {
    drawer.classList.add("open");
    drawer.setAttribute("aria-hidden", "false");
  }
  aiAssistantState.open = true;
  const input = document.getElementById("txtAiPrompt");
  if (input && !aiAssistantState.busy) {
    setTimeout(() => input.focus(), 60);
  }
}

function closeAiAssistantDrawer() {
  const drawer = typeof document !== "undefined" ? document.getElementById("drawerAiAssistant") : null;
  if (drawer) {
    drawer.classList.remove("open");
    drawer.setAttribute("aria-hidden", "true");
  }
  aiAssistantState.open = false;
}

function handleAiDrawerBackdropClick(event) {
  if (event && event.target && event.target.id === "drawerAiAssistant") {
    closeAiAssistantDrawer();
  }
}

function stopAiAssistantStream() {
  if (aiAssistantState.abortController) {
    try {
      aiAssistantState.abortController.abort();
    } catch (_) {
      // Ignore abort errors
    }
  }
}

function resetAiAssistantChat(silent = false) {
  stopAiAssistantStream();
  aiAssistantState.previousInteractionId = "";
  aiAssistantState.messages = [];
  aiAssistantState.busy = false;
  aiAssistantState.abortController = null;
  renderAiMessages();
  updateAiComposerState();
  if (!silent && typeof showToast === "function") {
    showToast("Đã làm mới hội thoại Trợ lý AI");
  }
}

async function handleAiAssistantSubmit(event) {
  if (event && typeof event.preventDefault === "function") event.preventDefault();
  await sendAiAssistantMessage();
}

async function sendAiAssistantMessage(promptOverride) {
  if (aiAssistantState.busy) return;
  if (typeof hasAnyPermission === "function" && !hasAnyPermission(AI_REQUIRED_ANY_PERMS)) {
    if (typeof showToast === "function") showToast("⛔ Bạn không có quyền sử dụng Trợ lý AI.", true);
    return;
  }
  const inputEl = typeof document !== "undefined" ? document.getElementById("txtAiPrompt") : null;
  const message = String(promptOverride !== undefined ? promptOverride : (inputEl ? inputEl.value : "")).trim();
  if (!message) return;

  const sess = typeof getStoredAuthSession === "function" ? getStoredAuthSession() : null;
  if (!sess || !sess.token) {
    if (typeof handleLogout === "function") {
      handleLogout("🔒 Phiên đăng nhập hết hạn. Vui lòng đăng nhập lại!");
    }
    return;
  }

  if (inputEl && promptOverride === undefined) {
    inputEl.value = "";
  }

  aiAssistantState.messages.push({ role: "user", content: message });
  const assistantMsg = {
    role: "assistant",
    content: "",
    status: "Đang kết nối trợ lý AI...",
    error: "",
    streaming: true,
    toolsUsed: [],
  };
  aiAssistantState.messages.push(assistantMsg);
  aiAssistantState.busy = true;

  const ctrl = new AbortController();
  aiAssistantState.abortController = ctrl;
  renderAiMessages();
  updateAiComposerState();

  const endpoint = getAiAssistantEndpoint(typeof state !== "undefined" ? state.webhookUrl : "");
  const apikey = (typeof state !== "undefined" && state.supabaseKey)
    ? state.supabaseKey
    : (typeof DEFAULT_SUPABASE_PUBLISHABLE_KEY === "string" ? DEFAULT_SUPABASE_PUBLISHABLE_KEY : "");

  try {
    const resp = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "apikey": apikey,
      },
      body: JSON.stringify({
        auth_token: sess.token,
        message,
        previous_interaction_id: aiAssistantState.previousInteractionId || "",
      }),
      signal: ctrl.signal,
    });

    const contentType = String(resp.headers.get("content-type") || "").toLowerCase();
    if (!resp.ok || !contentType.includes("text/event-stream")) {
      let errData = {};
      try {
        errData = await resp.json();
      } catch (_) {
        errData = { message: `Máy chủ trả lỗi HTTP ${resp.status}` };
      }
      if (errData.code === "SYSTEM_DISABLED") {
        if (typeof handleSystemDisabledResponse === "function") handleSystemDisabledResponse(errData);
        assistantMsg.error = errData.message || "Hệ thống đang tạm ngưng hoạt động.";
      } else if (errData.code === "UNAUTHORIZED") {
        if (typeof handleLogout === "function") {
          handleLogout("🔒 Phiên đăng nhập không hợp lệ hoặc đã hết hạn. Vui lòng đăng nhập lại!");
        }
        return;
      } else if (errData.code === "FORBIDDEN") {
        if (typeof showToast === "function") showToast(`⛔ ${errData.message || "Không có quyền."}`, true);
        assistantMsg.error = errData.message || "Tài khoản không có quyền truy cập Trợ lý AI.";
      } else {
        assistantMsg.error = errData.message || `Không gọi được Trợ lý AI (HTTP ${resp.status}).`;
      }
      assistantMsg.status = "";
      return;
    }

    if (!resp.body || typeof resp.body.getReader !== "function") {
      assistantMsg.status = "";
      assistantMsg.error = "Trình duyệt không hỗ trợ đọc luồng phản hồi (streaming).";
      return;
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let sseBuffer = "";

    const handleEvent = (evName, payload) => {
      if (evName === "status" && payload && typeof payload === "object") {
        assistantMsg.status = String(payload.label || "Đang xử lý...");
      } else if (evName === "delta" && payload && typeof payload === "object") {
        assistantMsg.status = "";
        assistantMsg.content += String(payload.text || "");
      } else if (evName === "done" && payload && typeof payload === "object") {
        assistantMsg.status = "";
        if (payload.interaction_id && assistantMsg.content.trim().length > 0) {
          aiAssistantState.previousInteractionId = String(payload.interaction_id);
        }
        if (Array.isArray(payload.tools_used)) {
          assistantMsg.toolsUsed = payload.tools_used;
        }
        if (payload.model && typeof document !== "undefined") {
          const badgeEl = document.getElementById("aiModelBadge");
          if (badgeEl) badgeEl.textContent = String(payload.model);
        }
      } else if (evName === "error" && payload && typeof payload === "object") {
        assistantMsg.status = "";
        if (payload.code === "SYSTEM_DISABLED" && typeof handleSystemDisabledResponse === "function") {
          handleSystemDisabledResponse(payload);
        } else if (payload.code === "UNAUTHORIZED" && typeof handleLogout === "function") {
          handleLogout("🔒 Phiên đăng nhập hết hạn. Vui lòng đăng nhập lại!");
          return;
        }
        assistantMsg.error = String(payload.message || "Lỗi xử lý từ Trợ lý AI.");
      }
      renderAiMessages();
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      sseBuffer += decoder.decode(value, { stream: true });
      sseBuffer = parseSseChunk(sseBuffer, handleEvent);
    }
    sseBuffer += decoder.decode();
    if (sseBuffer.trim()) {
      parseSseChunk(`${sseBuffer}\n\n`, handleEvent);
    }
  } catch (err) {
    if (err && err.name === "AbortError") {
      assistantMsg.status = "";
      if (!assistantMsg.content) assistantMsg.content = "_(Đã dừng phản hồi)_";
    } else {
      assistantMsg.status = "";
      assistantMsg.error = `Không kết nối được Trợ lý AI: ${(err && err.message) || err}`;
    }
  } finally {
    assistantMsg.streaming = false;
    assistantMsg.status = "";
    if (!assistantMsg.content.trim() && !assistantMsg.error) {
      assistantMsg.error = "Không nhận được nội dung phản hồi từ Trợ lý AI. Vui lòng thử lại.";
    }
    aiAssistantState.busy = false;
    aiAssistantState.abortController = null;
    renderAiMessages();
    updateAiComposerState();
    if (inputEl && aiAssistantState.open) {
      inputEl.focus();
    }
  }
}

if (typeof window !== "undefined") {
  window.openAiAssistantDrawer = openAiAssistantDrawer;
  window.closeAiAssistantDrawer = closeAiAssistantDrawer;
  window.handleAiDrawerBackdropClick = handleAiDrawerBackdropClick;
  window.resetAiAssistantChat = resetAiAssistantChat;
  window.stopAiAssistantStream = stopAiAssistantStream;
  window.handleAiAssistantSubmit = handleAiAssistantSubmit;
  window.sendAiAssistantMessage = sendAiAssistantMessage;
  window.syncAiAssistantUserContext = syncAiAssistantUserContext;
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    getAiAssistantEndpoint,
    parseSseChunk,
    renderSafeAiMarkdown,
    getQuickPromptsForUser,
  };
}
