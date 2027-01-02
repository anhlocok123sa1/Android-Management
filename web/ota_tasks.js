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
  const origSpan = typeof btn.querySelector === "function" ? btn.querySelector("span") : null;
  const origText = (origSpan || btn).textContent;
  btn.disabled = true;
  if (typeof setButtonBusyLabel === "function") setButtonBusyLabel(btn, "⏳ Đang gửi lệnh lên Cloud...");
  else (origSpan || btn).textContent = "⏳ Đang gửi lệnh lên Cloud...";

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
    if (typeof restoreButtonLabel === "function") restoreButtonLabel(btn);
    else (origSpan || btn).textContent = origText;
  }
}

async function loadTasksQueue() {
  const tbody = document.getElementById("tasksTableBody");
  try {
    const res = await apiGet({ action: "get_tasks" });
    const tasks = (res && Array.isArray(res.tasks)) ? res.tasks.slice().reverse() : [];
    state.tasks = tasks;

    if (tasks.length === 0) {
      tbody.innerHTML = `<tr><td colspan="5" style="text-align:center; padding:24px; color:var(--text-secondary);">Chưa có nhiệm vụ nào trên Cloud.</td></tr>`;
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
          <td class="mono" style="color:var(--accent-cyan-text);">${escapeHtml(t.template_name || "")}</td>
          <td><span class="badge ${badge}">${escapeHtml(t.status || "")}</span></td>
          <td style="max-width:260px; overflow:hidden; text-overflow:ellipsis;" title="${escapeHtml(t.result || '')}">
            ${escapeHtml(t.result || "-")}
          </td>
        </tr>
      `;
    }).join("");
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="5" style="text-align:center; color:var(--accent-red-text);">Lỗi tải hàng đợi Task</td></tr>`;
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
    install_apk: { action: "install_apk", params: { file: "radio.apk", sha256: "<DIEN_SHA256_APK_64_HEX>" } },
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

  showToast(`⏳ Đang lưu kịch bản '${name}' lên Cloud...`);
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

  const shaHint = (anydeskUrl || adcontrolUrl)
    ? ' Lưu ý: APK bảo mật yêu cầu bổ sung "sha256" vào cả bước download_apk và install_apk.'
    : "";
  if (feedbackEl) {
    feedbackEl.textContent = `✔ Đã tạo JSON gồm ${steps.length} bước. Bấm "Lưu kịch bản lên Cloud" để lưu về Supabase.${shaHint}`;
    feedbackEl.classList.remove("is-error");
  }
  showToast((anydeskUrl || adcontrolUrl)
    ? "⚠ Đã tạo JSON GĐ1 — cần bổ sung sha256 vào bước download_apk/install_apk cho APK bảo mật trước khi lưu!"
    : "✔ Đã tạo JSON kịch bản GĐ1 — hãy bấm 'Lưu kịch bản lên Cloud'!");
}
