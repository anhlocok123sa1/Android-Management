"use strict";

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("sglDesktop", {
  isDesktop: true,
  platform: process.platform,
  arch: process.arch,
  getInfo: () => ipcRenderer.invoke("sgl:get-info"),
  setPrintHostActive: (active) => ipcRenderer.send("sgl:set-print-host-active", Boolean(active)),
  openExternal: (url) => ipcRenderer.invoke("sgl:open-external", String(url || "")),
});

let pickerState = {
  requestId: "",
  kind: "",
  devices: [],
  backdrop: null,
  titleEl: null,
  hintEl: null,
  listEl: null,
  emptyEl: null,
  cancelBtn: null,
  keydownBound: false,
};

function sendPickerResult(requestId, selectedId) {
  if (!requestId) return;
  ipcRenderer.send("sgl:device-picker-result", {
    requestId,
    selectedId: selectedId || "",
  });
}

function injectPickerStyles() {
  if (document.getElementById("sgl-desktop-picker-style")) return;
  const style = document.createElement("style");
  style.id = "sgl-desktop-picker-style";
  style.textContent = `
    .sgl-dp-backdrop {
      position: fixed;
      inset: 0;
      z-index: 99999;
      display: none;
      align-items: center;
      justify-content: center;
      background: rgba(2, 6, 23, 0.72);
      backdrop-filter: blur(4px);
      padding: 16px;
      font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    .sgl-dp-backdrop.is-open {
      display: flex;
    }
    .sgl-dp-box {
      width: min(480px, 100%);
      max-height: 82vh;
      display: flex;
      flex-direction: column;
      background: var(--bg-panel, #0f172a);
      color: var(--text-main, #f1f5f9);
      border: 1px solid var(--border, rgba(148, 163, 184, 0.28));
      border-radius: 14px;
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.45);
      overflow: hidden;
    }
    .sgl-dp-head {
      padding: 16px 20px 12px;
      border-bottom: 1px solid var(--border, rgba(148, 163, 184, 0.2));
    }
    .sgl-dp-title {
      margin: 0;
      font-size: 16px;
      font-weight: 700;
      color: var(--text-main, #f8fafc);
    }
    .sgl-dp-hint {
      margin: 6px 0 0;
      font-size: 12.5px;
      color: var(--text-muted, #94a3b8);
      line-height: 1.45;
    }
    .sgl-dp-body {
      padding: 12px 16px;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 8px;
      min-height: 92px;
      max-height: 360px;
    }
    .sgl-dp-empty {
      padding: 20px 12px;
      text-align: center;
      font-size: 13px;
      color: var(--text-muted, #94a3b8);
      border: 1px dashed var(--border, rgba(148, 163, 184, 0.3));
      border-radius: 10px;
    }
    .sgl-dp-item {
      width: 100%;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 11px 14px;
      border-radius: 10px;
      border: 1px solid var(--border, rgba(148, 163, 184, 0.24));
      background: var(--bg-card, rgba(30, 41, 59, 0.65));
      color: var(--text-main, #f1f5f9);
      text-align: left;
      cursor: pointer;
      transition: border-color 0.15s ease, background 0.15s ease;
    }
    .sgl-dp-item:hover {
      border-color: var(--accent-cyan, #06b6d4);
      background: rgba(6, 182, 212, 0.14);
    }
    .sgl-dp-item-meta {
      min-width: 0;
      flex: 1;
    }
    .sgl-dp-item-name {
      font-size: 13.5px;
      font-weight: 600;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .sgl-dp-item-detail {
      font-size: 11.5px;
      color: var(--text-muted, #94a3b8);
      margin-top: 2px;
      font-family: "JetBrains Mono", Consolas, monospace;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .sgl-dp-item-cta {
      font-size: 12px;
      font-weight: 600;
      color: #22d3ee;
      white-space: nowrap;
    }
    .sgl-dp-foot {
      display: flex;
      justify-content: flex-end;
      padding: 12px 16px;
      border-top: 1px solid var(--border, rgba(148, 163, 184, 0.2));
    }
    .sgl-dp-cancel {
      padding: 8px 16px;
      border-radius: 8px;
      border: 1px solid var(--border, rgba(148, 163, 184, 0.35));
      background: transparent;
      color: var(--text-main, #e2e8f0);
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
    }
    .sgl-dp-cancel:hover {
      background: rgba(148, 163, 184, 0.14);
    }
  `;
  (document.head || document.documentElement).appendChild(style);
}

function ensurePickerDom() {
  if (pickerState.backdrop && document.body.contains(pickerState.backdrop)) {
    return true;
  }
  if (!document.body) return false;
  injectPickerStyles();

  const backdrop = document.createElement("div");
  backdrop.className = "sgl-dp-backdrop";
  backdrop.setAttribute("role", "dialog");
  backdrop.setAttribute("aria-modal", "true");
  backdrop.setAttribute("aria-labelledby", "sgl-dp-title");

  const box = document.createElement("div");
  box.className = "sgl-dp-box";

  const head = document.createElement("div");
  head.className = "sgl-dp-head";

  const titleEl = document.createElement("h3");
  titleEl.id = "sgl-dp-title";
  titleEl.className = "sgl-dp-title";
  titleEl.textContent = "Chọn thiết bị";

  const hintEl = document.createElement("p");
  hintEl.className = "sgl-dp-hint";
  hintEl.textContent = "";

  head.appendChild(titleEl);
  head.appendChild(hintEl);

  const body = document.createElement("div");
  body.className = "sgl-dp-body";

  const emptyEl = document.createElement("div");
  emptyEl.className = "sgl-dp-empty";
  emptyEl.textContent = "Đang tìm thiết bị...";

  const listEl = document.createElement("div");
  listEl.style.display = "flex";
  listEl.style.flexDirection = "column";
  listEl.style.gap = "8px";

  body.appendChild(emptyEl);
  body.appendChild(listEl);

  const foot = document.createElement("div");
  foot.className = "sgl-dp-foot";

  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "sgl-dp-cancel";
  cancelBtn.textContent = "Hủy bỏ";

  const cancelPicker = () => {
    const reqId = pickerState.requestId;
    closePickerDom();
    sendPickerResult(reqId, "");
  };

  cancelBtn.addEventListener("click", cancelPicker);
  backdrop.addEventListener("click", (evt) => {
    if (evt.target === backdrop) cancelPicker();
  });

  foot.appendChild(cancelBtn);
  box.appendChild(head);
  box.appendChild(body);
  box.appendChild(foot);
  backdrop.appendChild(box);
  document.body.appendChild(backdrop);

  if (!pickerState.keydownBound) {
    pickerState.keydownBound = true;
    document.addEventListener("keydown", (evt) => {
      if (evt.key === "Escape" && pickerState.backdrop && pickerState.backdrop.classList.contains("is-open")) {
        cancelPicker();
      }
    });
  }

  pickerState.backdrop = backdrop;
  pickerState.titleEl = titleEl;
  pickerState.hintEl = hintEl;
  pickerState.listEl = listEl;
  pickerState.emptyEl = emptyEl;
  pickerState.cancelBtn = cancelBtn;
  return true;
}

function renderPickerDevices(devices, kind) {
  if (!pickerState.listEl || !pickerState.emptyEl) return;
  const list = Array.isArray(devices) ? devices : [];
  while (pickerState.listEl.firstChild) {
    pickerState.listEl.removeChild(pickerState.listEl.firstChild);
  }

  if (list.length === 0) {
    pickerState.emptyEl.style.display = "block";
    pickerState.emptyEl.textContent = kind === "bluetooth"
      ? "Đang quét thiết bị Bluetooth BLE xung quanh... Hãy bật máy in AiYin D11S."
      : "Chưa phát hiện cổng COM / Serial nào. Hãy kiểm tra cáp USB-TTL (FTDI) hoặc ghép đôi máy in rồi thử lại.";
    return;
  }

  pickerState.emptyEl.style.display = "none";
  for (const dev of list) {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "sgl-dp-item";

    const meta = document.createElement("div");
    meta.className = "sgl-dp-item-meta";

    const nameEl = document.createElement("div");
    nameEl.className = "sgl-dp-item-name";
    nameEl.textContent = String((dev && dev.name) || "Thiết bị không tên");

    const detailEl = document.createElement("div");
    detailEl.className = "sgl-dp-item-detail";
    detailEl.textContent = String((dev && dev.detail) || "");

    meta.appendChild(nameEl);
    if (detailEl.textContent) meta.appendChild(detailEl);

    const cta = document.createElement("span");
    cta.className = "sgl-dp-item-cta";
    cta.textContent = "Kết nối";

    item.appendChild(meta);
    item.appendChild(cta);
    item.addEventListener("click", () => {
      const reqId = pickerState.requestId;
      closePickerDom();
      sendPickerResult(reqId, String((dev && dev.id) || ""));
    });
    pickerState.listEl.appendChild(item);
  }
}

function openPickerDom(payload) {
  if (!ensurePickerDom()) {
    sendPickerResult(payload && payload.requestId, "");
    return;
  }
  const kind = payload && payload.kind === "bluetooth" ? "bluetooth" : "serial";
  pickerState.requestId = String((payload && payload.requestId) || "");
  pickerState.kind = kind;
  pickerState.devices = Array.isArray(payload && payload.devices) ? payload.devices : [];
  pickerState.titleEl.textContent = String(
    (payload && payload.title)
      || (kind === "bluetooth" ? "Chọn máy in Bluetooth BLE" : "Chọn cổng COM (Serial)")
  );
  pickerState.hintEl.textContent = kind === "bluetooth"
    ? "Danh sách sẽ tự động cập nhật khi phát hiện thiết bị BLE mới."
    : "Chọn cổng COM / Serial tương ứng với mạch IoT (USB-TTL / FTDI) hoặc máy in nhãn nhiệt AiYin D11S.";
  renderPickerDevices(pickerState.devices, kind);
  pickerState.backdrop.classList.add("is-open");
}

function updatePickerDom(payload) {
  if (!payload || payload.requestId !== pickerState.requestId) return;
  if (!pickerState.backdrop || !pickerState.backdrop.classList.contains("is-open")) return;
  pickerState.devices = Array.isArray(payload.devices) ? payload.devices : [];
  renderPickerDevices(pickerState.devices, pickerState.kind);
}

function closePickerDom() {
  pickerState.requestId = "";
  pickerState.kind = "";
  pickerState.devices = [];
  if (pickerState.backdrop) {
    pickerState.backdrop.classList.remove("is-open");
  }
}

window.addEventListener("DOMContentLoaded", () => {
  ensurePickerDom();
});

ipcRenderer.on("sgl:device-picker-open", (_, payload) => openPickerDom(payload));
ipcRenderer.on("sgl:device-picker-update", (_, payload) => updatePickerDom(payload));
ipcRenderer.on("sgl:device-picker-close", () => closePickerDom());
