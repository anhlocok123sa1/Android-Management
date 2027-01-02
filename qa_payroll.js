// ============================================================================
// MONTHLY QA COUNTER & REPORT MODAL (ĐẾM SỐ LƯỢNG BOX ĐÃ QA THEO THÁNG)
// ============================================================================
function getCurrentVietnamDate() {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Ho_Chi_Minh",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).formatToParts(new Date());
    const y = parts.find(p => p.type === "year").value;
    const m = parts.find(p => p.type === "month").value;
    const d = parts.find(p => p.type === "day").value;
    return `${y}-${m}-${d}`;
  } catch (e) {
    return new Date().toISOString().slice(0, 10);
  }
}

function getCurrentVietnamMonth() {
  return getCurrentVietnamDate().slice(0, 7);
}

function isErrorProjectName(projName) {
  const p = String(projName || "").trim().toLowerCase();
  if (!p) return false;
  return p.includes("lỗi") || p.includes("loi") || p.includes("error");
}

function hasValidIotId(iotVal) {
  const s = String(iotVal || "").trim();
  return !!(s && s !== "-" && s.toLowerCase() !== "null" && s.toLowerCase() !== "undefined");
}

function normalizeQaDateClient(val) {
  const s = String(val || "").trim();
  if (!s) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (/^\d{4}-\d{2}$/.test(s)) return `${s}-01`;
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : "";
}

function formatQaDateVi(qaDateStr) {
  const norm = normalizeQaDateClient(qaDateStr);
  if (!norm) return "";
  const [y, m, d] = norm.split("-");
  return `${d}/${m}/${y}`;
}

function formatMonthVi(monthKey) {
  const m = String(monthKey || "").match(/^(\d{4})-(\d{2})$/);
  if (!m) return monthKey || "";
  return `${m[2]}/${m[1]}`;
}

function isDeviceQaEligible(d) {
  if (!d) return false;
  const proj = String(d.project || "").trim();
  if (!proj || proj.toLowerCase() === "kho thiết bị") return false;
  if (isErrorProjectName(proj)) return true;
  return hasValidIotId(d.iot_id || d.iot);
}

function computeMonthlyQaStats(devices, monthKey, qaLogsOpt) {
  const targetMonth = /^\d{4}-\d{2}$/.test(String(monthKey || ""))
    ? String(monthKey)
    : getCurrentVietnamMonth();

  const missingMap = {};
  let missingDateTotal = 0;

  (devices || []).forEach(d => {
    if (!isDeviceQaEligible(d)) return;
    const proj = String(d.project || "").trim();
    const isErr = isErrorProjectName(proj);
    const qaDate = normalizeQaDateClient(d.qa_date);
    if (!qaDate) {
      missingDateTotal++;
      if (!missingMap[proj]) {
        missingMap[proj] = { project: proj, isError: isErr, count: 0 };
      }
      missingMap[proj].count++;
    }
  });

  const missingDateProjects = Object.values(missingMap).sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    return a.project.localeCompare(b.project, "vi");
  });

  // Ưu tiên tính chính xác theo SỐ LƯỢT QA từ Sheet QA_Logs (nếu đã tải hoặc được truyền vào)
  const useLogs = Array.isArray(qaLogsOpt)
    ? true
    : (state.qaLogsLoaded && Array.isArray(state.qaLogs));
  const logsSource = Array.isArray(qaLogsOpt) ? qaLogsOpt : (state.qaLogs || []);

  const projectMap = {};
  const matchedLogs = [];
  const matchedDevices = [];
  const globalUniqueBoxes = new Set();
  let passCount = 0;
  let errorCount = 0;
  let retestCount = 0;

  if (useLogs) {
    logsSource.forEach(l => {
      const qDate = normalizeQaDateClient(l.qa_date);
      const qMonth = /^\d{4}-\d{2}$/.test(String(l.qa_month || "")) ? String(l.qa_month) : (qDate ? qDate.slice(0, 7) : "");
      if (qMonth !== targetMonth) return;

      const proj = String(l.project || "").trim() || "Khác";
      const isErr = String(l.result || "").toUpperCase() === "ERROR" || isErrorProjectName(proj);
      const roundNum = parseInt(l.qa_round || "1", 10) || 1;
      const boxKey = String(l.anydesk_id || l.mac || l.log_id || "").trim();

      if (isErr) errorCount++;
      else passCount++;
      if (roundNum >= 2) retestCount++;
      if (boxKey) globalUniqueBoxes.add(boxKey);

      if (!projectMap[proj]) {
        projectMap[proj] = {
          project: proj, isError: isErr, count: 0, retestCount: 0,
          uniqueBoxSet: new Set(), logs: []
        };
      }
      projectMap[proj].count++;
      if (roundNum >= 2) projectMap[proj].retestCount++;
      if (boxKey) projectMap[proj].uniqueBoxSet.add(boxKey);
      projectMap[proj].logs.push(l);
      matchedLogs.push(l);
    });
  } else {
    (devices || []).forEach(d => {
      if (!isDeviceQaEligible(d)) return;
      const qaDate = normalizeQaDateClient(d.qa_date);
      if (!qaDate || qaDate.slice(0, 7) !== targetMonth) return;

      const proj = String(d.project || "").trim();
      const isErr = isErrorProjectName(proj);
      const boxKey = String(d.anydesk_id || d.mac || "").trim();

      if (isErr) errorCount++;
      else passCount++;
      if (boxKey) globalUniqueBoxes.add(boxKey);

      if (!projectMap[proj]) {
        projectMap[proj] = {
          project: proj, isError: isErr, count: 0, retestCount: 0,
          uniqueBoxSet: new Set(), devices: []
        };
      }
      projectMap[proj].count++;
      if (boxKey) projectMap[proj].uniqueBoxSet.add(boxKey);
      projectMap[proj].devices.push(d);
      matchedDevices.push(d);
      matchedLogs.push({
        log_id: "",
        qa_date: qaDate,
        qa_month: targetMonth,
        anydesk_id: d.anydesk_id || "",
        mac: d.mac || "",
        iot_id: d.iot_id || d.iot || "",
        project: proj,
        result: isErr ? "ERROR" : "PASS",
        qa_round: 1,
        source: "devices",
        notes: d.notes || ""
      });
    });
  }

  const projects = Object.values(projectMap).map(p => ({
    project: p.project,
    isError: p.isError,
    count: p.count,
    retestCount: p.retestCount,
    uniqueBoxesCount: p.uniqueBoxSet.size
  })).sort((a, b) => {
    if (a.isError !== b.isError) return a.isError ? 1 : -1;
    if (b.count !== a.count) return b.count - a.count;
    return a.project.localeCompare(b.project, "vi");
  });

  // Sắp xếp nhật ký mới nhất lên đầu
  matchedLogs.sort((a, b) => {
    const dCmp = String(b.qa_date || "").localeCompare(String(a.qa_date || ""));
    if (dCmp !== 0) return dCmp;
    return String(b.timestamp || "").localeCompare(String(a.timestamp || ""));
  });

  return {
    monthKey: targetMonth,
    totalCount: passCount + errorCount,
    passCount,
    errorCount,
    retestCount,
    uniqueBoxesCount: globalUniqueBoxes.size,
    projects,
    matchedLogs,
    matchedDevices,
    missingDateProjects,
    missingDateTotal
  };
}

function updateQaMonthKpi() {
  const totalEl = document.getElementById("kpiQaMonthTotal");
  const subEl = document.getElementById("kpiQaMonthSub");
  const lblEl = document.getElementById("kpiQaMonthLabel");
  if (!totalEl) return;

  const curMonth = getCurrentVietnamMonth();
  const stats = computeMonthlyQaStats(state.devices, curMonth);
  if (lblEl) lblEl.textContent = `Lượt QA Tháng ${formatMonthVi(curMonth)}`;
  totalEl.textContent = stats.totalCount;
  if (subEl) {
    const retestTxt = stats.retestCount > 0 ? ` · ${stats.retestCount} QA lại` : "";
    subEl.textContent = `${stats.passCount} đạt · ${stats.errorCount} lỗi${retestTxt} — Bấm xem`;
  }

  const modal = document.getElementById("modalQaStats");
  if (modal && modal.classList.contains("open")) {
    renderQaStatsModal();
  }
}

function switchQaModalTab(tabName) {
  const sumPanel = document.getElementById("qaPanelSummary");
  const logPanel = document.getElementById("qaPanelLogs");
  const sumBtn = document.getElementById("btnQaSubtabSummary");
  const logBtn = document.getElementById("btnQaSubtabLogs");
  const isLogs = tabName === "logs";
  if (sumPanel) sumPanel.hidden = isLogs;
  if (logPanel) logPanel.hidden = !isLogs;
  if (sumBtn) {
    sumBtn.classList.toggle("active", !isLogs);
    sumBtn.setAttribute("aria-selected", String(!isLogs));
  }
  if (logBtn) {
    logBtn.classList.toggle("active", isLogs);
    logBtn.setAttribute("aria-selected", String(isLogs));
  }
}

function openQaStatsModal() {
  if (!requirePermission("qa.view")) return;
  const inp = document.getElementById("inpQaStatsMonth");
  if (inp && !inp.value) {
    inp.value = getCurrentVietnamMonth();
  }
  qaLogsVisibleLimit = QA_LOGS_PAGE_SIZE;
  switchQaModalTab("summary");
  renderQaStatsModal();
  const modal = document.getElementById("modalQaStats");
  if (modal) {
    if (typeof openModal === "function") openModal(modal.id);
    else modal.classList.add("open");
  }
}

function shiftQaStatsMonth(delta) {
  const inp = document.getElementById("inpQaStatsMonth");
  if (!inp) return;
  const base = /^\d{4}-\d{2}$/.test(inp.value) ? inp.value : getCurrentVietnamMonth();
  const [yStr, mStr] = base.split("-");
  const dt = new Date(Date.UTC(parseInt(yStr, 10), parseInt(mStr, 10) - 1 + delta, 1));
  const nextY = dt.getUTCFullYear();
  const nextM = String(dt.getUTCMonth() + 1).padStart(2, "0");
  inp.value = `${nextY}-${nextM}`;
  qaLogsVisibleLimit = QA_LOGS_PAGE_SIZE;
  renderQaStatsModal();
}

async function ensureQaLogsMonthLoaded(monthKey) {
  if (!isUsingSupabaseBackend() || !hasPermission("qa.view") || state.qaLogsAllLoaded) return;
  if (!/^\d{4}-\d{2}$/.test(String(monthKey || ""))) return;
  if (!state.qaLogsLoadedMonths) state.qaLogsLoadedMonths = new Set();
  if (!state.qaLogsLoadingMonths) state.qaLogsLoadingMonths = new Set();
  if (state.qaLogsLoadedMonths.has(monthKey) || state.qaLogsLoadingMonths.has(monthKey)) return;

  state.qaLogsLoadingMonths.add(monthKey);
  try {
    const res = await apiGet({ action: "get_qa_logs", month: monthKey });
    if (res && res.status === "ok" && Array.isArray(res.logs)) {
      const merged = (state.qaLogs || []).filter(l => {
        const m = String((l && (l.qa_month || (l.qa_date ? String(l.qa_date).slice(0, 7) : ""))) || "");
        return m !== monthKey;
      });
      const seenIds = new Set(merged.map(l => l && l.log_id).filter(Boolean));
      res.logs.forEach(l => {
        if (!l) return;
        if (!l.log_id || !seenIds.has(l.log_id)) {
          if (l.log_id) seenIds.add(l.log_id);
          merged.push(l);
        }
      });
      state.qaLogs = merged;
      state.qaLogsLoaded = true;
      state.qaLogsLoadedMonths.add(monthKey);
    }
  } catch (err) {
    console.warn("ensureQaLogsMonthLoaded warning:", err);
  } finally {
    state.qaLogsLoadingMonths.delete(monthKey);
    const modal = document.getElementById("modalQaStats");
    if (modal && modal.classList.contains("open")) {
      renderQaStatsModal();
    }
  }
}

function renderQaStatsModal() {
  const inp = document.getElementById("inpQaStatsMonth");
  const monthKey = (inp && /^\d{4}-\d{2}$/.test(inp.value)) ? inp.value : getCurrentVietnamMonth();
  if (inp && inp.value !== monthKey) inp.value = monthKey;
  if (monthKey !== lastQaLogsMonthKey) {
    qaLogsVisibleLimit = QA_LOGS_PAGE_SIZE;
    lastQaLogsMonthKey = monthKey;
  }

  if (isUsingSupabaseBackend() && !state.qaLogsAllLoaded && state.qaLogsLoadedMonths && state.qaLogsLoadedMonths.size > 0 && !state.qaLogsLoadedMonths.has(monthKey)) {
    ensureQaLogsMonthLoaded(monthKey);
  }
  const isMonthLoading = Boolean(state.qaLogsLoadingMonths && state.qaLogsLoadingMonths.has(monthKey));

  const stats = computeMonthlyQaStats(state.devices, monthKey);
  const elTotal = document.getElementById("qaStatTotal");
  const elPass = document.getElementById("qaStatPass");
  const elErr = document.getElementById("qaStatError");
  const elRetest = document.getElementById("qaStatRetest");
  const elUniqueSub = document.getElementById("qaStatUniqueSub");
  const elLogsCnt = document.getElementById("lblQaLogsCount");

  if (elTotal) elTotal.textContent = stats.totalCount;
  if (elPass) elPass.textContent = stats.passCount;
  if (elErr) elErr.textContent = stats.errorCount;
  if (elRetest) elRetest.textContent = stats.retestCount;
  if (elUniqueSub) elUniqueSub.textContent = `${stats.uniqueBoxesCount} Box duy nhất`;
  if (elLogsCnt) elLogsCnt.textContent = stats.matchedLogs.length;

  const tbody = document.getElementById("qaStatsProjectBody");
  if (tbody) {
    if (stats.projects.length === 0) {
      const emptyMsg = isMonthLoading
        ? `⏳ Đang tải dữ liệu QA tháng <b>${escapeHtml(formatMonthVi(monthKey))}</b>...`
        : `Chưa có lượt QA nào được ghi nhận trong tháng <b>${escapeHtml(formatMonthVi(monthKey))}</b>.`;
      tbody.innerHTML = `
        <tr>
          <td colspan="5" style="text-align:center; padding:22px; color:var(--text-secondary);">
            ${emptyMsg}
          </td>
        </tr>
      `;
    } else {
      let rowsHtml = stats.projects.map(p => {
        const typeBadge = p.isError
          ? `<span class="badge badge-offline">⚠️ Lượt lỗi</span>`
          : `<span class="badge badge-online">✅ Lượt đạt</span>`;
        const detailSub = p.retestCount > 0
          ? `${p.uniqueBoxesCount} box · <span style="color:var(--accent-purple-text); font-weight:700;">+${p.retestCount} QA lại</span>`
          : `${p.uniqueBoxesCount} box`;
        return `
          <tr>
            <td><span class="badge badge-proj">${escapeHtml(p.project)}</span></td>
            <td>${typeBadge}</td>
            <td class="mono" style="text-align:right; font-weight:700; font-size:14px;">${p.count}</td>
            <td style="text-align:right; font-size:12px; color:var(--text-secondary);">${detailSub}</td>
            <td style="text-align:right;">
              <button type="button" class="btn btn-outline btn-sm" data-action="filter-qa-project" data-project="${escapeHtml(p.project)}">
                🔍 Lọc bảng
              </button>
            </td>
          </tr>
        `;
      }).join("");

      rowsHtml += `
        <tr style="background:var(--bg-surface); font-weight:700;">
          <td colspan="2">TỔNG LƯỢT QA THÁNG ${escapeHtml(formatMonthVi(monthKey))} (${stats.projects.length} dự án)</td>
          <td class="mono" style="text-align:right; color:var(--accent-cyan-text); font-size:15px;">${stats.totalCount}</td>
          <td style="text-align:right; font-size:12px;">${stats.uniqueBoxesCount} box · ${stats.retestCount} QA lại</td>
          <td></td>
        </tr>
      `;
      tbody.innerHTML = rowsHtml;
    }
  }

  // Render tab Nhật ký từng lượt QA (QA_Logs)
  const canQaManage = hasPermission("qa.manage");
  const logsTbody = document.getElementById("qaLogsTableBody");
  if (logsTbody) {
    if (stats.matchedLogs.length === 0) {
      const emptyLogsMsg = isMonthLoading
        ? `⏳ Đang tải nhật ký QA tháng <b>${escapeHtml(formatMonthVi(monthKey))}</b>...`
        : `Chưa có lượt QA nào trong tháng <b>${escapeHtml(formatMonthVi(monthKey))}</b>.`;
      logsTbody.innerHTML = `
        <tr>
          <td colspan="8" style="text-align:center; padding:22px; color:var(--text-secondary);">
            ${emptyLogsMsg}
          </td>
        </tr>
      `;
    } else {
      const visibleLogs = stats.matchedLogs.slice(0, qaLogsVisibleLimit);
      let logsHtml = visibleLogs.map(l => {
        const isErr = String(l.result || "").toUpperCase() === "ERROR" || isErrorProjectName(l.project);
        const resBadge = isErr
          ? `<span class="badge badge-offline">⚠️ Lỗi</span>`
          : `<span class="badge badge-online">✅ Đạt</span>`;
        const roundBadge = (l.qa_round || 1) >= 2
          ? `<span class="badge badge-proj">Lần ${l.qa_round}</span>`
          : `<span class="mono" style="color:var(--text-secondary);">Lần 1</span>`;
        const delBtn = (canQaManage && l.log_id)
          ? `<button type="button" class="btn btn-danger btn-sm" data-action="delete-qa-log" data-log-id="${escapeHtml(l.log_id)}" title="Xóa lượt QA nhập nhầm">🗑️</button>`
          : "";
        return `
          <tr>
            <td class="mono">${escapeHtml(formatQaDateVi(l.qa_date))}</td>
            <td class="mono" style="font-weight:700; color:var(--accent-green-text);">${escapeHtml(l.anydesk_id || l.mac || "-")}</td>
            <td class="mono" style="color:var(--accent-cyan-text);">${escapeHtml(l.iot_id || "-")}</td>
            <td><span class="badge badge-proj">${escapeHtml(l.project || "-")}</span></td>
            <td>${roundBadge}</td>
            <td>${resBadge}</td>
            <td class="mono" style="font-size:11.5px; color:var(--text-secondary);">${escapeHtml(l.performed_by || "-")}</td>
            ${canQaManage ? `<td style="text-align:right;">${delBtn}</td>` : ""}
          </tr>
        `;
      }).join("");
      if (stats.matchedLogs.length > visibleLogs.length) {
        const remaining = stats.matchedLogs.length - visibleLogs.length;
        const nextBatch = Math.min(QA_LOGS_PAGE_SIZE, remaining);
        logsHtml += `
          <tr>
            <td colspan="${canQaManage ? 8 : 7}" style="text-align:center; padding:12px;">
              <button type="button" class="btn btn-outline btn-sm" data-action="qa-logs-more">
                Xem thêm (+${nextBatch} / còn ${remaining} lượt)
              </button>
            </td>
          </tr>
        `;
      }
      logsTbody.innerHTML = logsHtml;
    }
  }

  const missingSummary = document.getElementById("qaMissingDateSummary");
  const missingList = document.getElementById("qaMissingDateList");
  const missingDetails = document.getElementById("qaMissingDateDetails");
  if (missingSummary) {
    missingSummary.textContent = `🗓️ Dữ liệu cũ chưa có ngày QA (${stats.missingDateTotal} box / ${stats.missingDateProjects.length} dự án)`;
  }
  if (missingDetails) {
    missingDetails.hidden = !canQaManage || stats.missingDateTotal === 0;
    missingDetails.style.display = (canQaManage && stats.missingDateTotal > 0) ? "" : "none";
  }
  if (missingList) {
    if (stats.missingDateProjects.length === 0) {
      missingList.innerHTML = `<div style="font-size:12px; color:var(--text-secondary);">Tất cả các Box hợp lệ đều đã có ngày QA.</div>`;
    } else {
      const monthLabel = formatMonthVi(monthKey);
      missingList.innerHTML = stats.missingDateProjects.map(item => {
        const tag = item.isError ? "⚠️ Box lỗi" : "✅ Đạt";
        return `
          <div class="qa-backfill-item">
            <div>
              <strong>${escapeHtml(item.project)}</strong>
              <span style="margin-left:6px; color:var(--text-secondary);">(${item.count} box · ${tag})</span>
            </div>
            <button type="button" class="btn btn-amber btn-sm" data-action="backfill-qa-project" data-project="${escapeHtml(item.project)}">
              📅 Gán vào tháng ${escapeHtml(monthLabel)}
            </button>
          </div>
        `;
      }).join("");
    }
  }
}

async function deleteQaLogEntry(logId, btnEl) {
  if (!requirePermission("qa.manage")) return;
  if (!logId) return;
  if (typeof confirm === "function" && !confirm("Bạn chắc chắn muốn xóa lượt QA này khỏi bảng tính lương tháng?")) {
    return;
  }
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = "⏳";
  }
  try {
    const res = await apiPostWithRetry({
      action: "delete_qa_log",
      log_id: logId
    }, { maxAttempts: 2, baseDelayMs: 1000 });
    if (res && res.status === "ok") {
      state.refreshSeq++;
      state.qaLogs = state.qaLogs.filter(l => l.log_id !== logId);
      updateQaMonthKpi();
      renderQaStatsModal();
      showToast("🗑️ Đã xóa lượt QA khỏi bảng nhật ký!");
      refreshAllData();
    } else {
      showToast(`❌ Không thể xóa lượt QA: ${(res && res.message) || "Lỗi không xác định"}`, true);
    }
  } catch (err) {
    showToast(`❌ Lỗi kết nối khi xóa lượt QA: ${err.message}`, true);
  } finally {
    if (btnEl) {
      btnEl.disabled = false;
      btnEl.textContent = "🗑️";
    }
  }
}

function filterTableFromQaStats(projName) {
  closeModal("modalQaStats");
  const searchEl = document.getElementById("txtSearch");
  if (searchEl) searchEl.value = "";
  const statusEl = document.getElementById("selFilterStatus");
  if (statusEl) statusEl.value = "ALL";
  const softEl = document.getElementById("selFilterSoftware");
  if (softEl) softEl.value = "ALL";
  setProjectFilter(projName);
  showToast(`🔍 Đang lọc danh sách thiết bị thuộc dự án "${projName}"`);
}

async function backfillProjectQaDate(projName, btnEl) {
  if (!requirePermission("qa.manage")) return;
  const inp = document.getElementById("inpQaStatsMonth");
  const monthKey = (inp && /^\d{4}-\d{2}$/.test(inp.value)) ? inp.value : getCurrentVietnamMonth();
  const todayVn = getCurrentVietnamDate();
  const assignDate = monthKey === todayVn.slice(0, 7) ? todayVn : `${monthKey}-01`;

  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = "⏳ Đang gán...";
  }

  try {
    const res = await apiPostWithRetry({
      action: "set_qa_date",
      project: projName,
      qa_date: assignDate,
      only_missing: true
    }, { maxAttempts: 3, baseDelayMs: 1200 });

    if (res && res.status === "ok") {
      state.refreshSeq++;
      state.devices.forEach(d => {
        if (String(d.project || "").trim() === projName && !normalizeQaDateClient(d.qa_date) && isDeviceQaEligible(d)) {
          d.qa_date = assignDate;
          if (state.qaLogsLoaded) {
            state.qaLogs.push({
              log_id: `LOCAL_BF_${Date.now()}_${Math.random()}`,
              qa_date: assignDate,
              qa_month: assignDate.slice(0, 7),
              timestamp: new Date().toISOString(),
              anydesk_id: d.anydesk_id || "",
              mac: d.mac || "",
              iot_id: d.iot_id || d.iot || "",
              project: projName,
              result: isErrorProjectName(projName) ? "ERROR" : "PASS",
              qa_round: 1,
              source: "backfill",
              notes: d.notes || ""
            });
          }
        }
      });
      updateProjectFiltersAndPills();
      renderDeviceTable();
      renderQaStatsModal();
      showToast(`✅ Đã gán ${res.updated_count || 0} box dự án "${projName}" vào kỳ QA tháng ${formatMonthVi(monthKey)}!`);
      refreshAllData();
    } else {
      showToast(`❌ Không thể gán ngày QA: ${(res && res.message) || "Lỗi không xác định"}`, true);
    }
  } catch (err) {
    showToast(`❌ Lỗi kết nối khi gán ngày QA: ${err.message}`, true);
  } finally {
    if (btnEl) {
      btnEl.disabled = false;
      btnEl.textContent = `📅 Gán vào tháng ${formatMonthVi(monthKey)}`;
    }
  }
}

async function syncDashboardSheetOnCloud() {
  if (!requirePermission("settings.manage")) return;
  const btn = document.getElementById("btnSyncDashboardSheet");
  if (btn) {
    btn.disabled = true;
    btn.textContent = "⏳ Đang cập nhật Sheet DASHBOARD...";
  }
  try {
    const res = isUsingSupabaseBackend()
      ? await apiGasPost({ action: "sync_dashboard", source: "supabase" }, { timeoutMs: 45000 })
      : await apiPostWithRetry({ action: "sync_dashboard" }, { maxAttempts: 3, baseDelayMs: 1200 });
    if (res && res.status === "ok") {
      showToast(`✅ ${res.message || "Đã cập nhật Sheet DASHBOARD thành công!"}`);
    } else {
      showToast(`❌ Lỗi cập nhật Sheet DASHBOARD: ${(res && res.message) || "Không xác định"}`, true);
    }
  } catch (err) {
    showToast(`❌ Lỗi kết nối khi cập nhật Sheet DASHBOARD: ${err.message}`, true);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "📊 Cập Nhật Sheet DASHBOARD";
    }
  }
}

function exportQaMonthCsv() {
  const inp = document.getElementById("inpQaStatsMonth");
  const monthKey = (inp && /^\d{4}-\d{2}$/.test(inp.value)) ? inp.value : getCurrentVietnamMonth();
  const stats = computeMonthlyQaStats(state.devices, monthKey);
  if (stats.totalCount === 0) {
    showToast(`⚠️ Chưa có lượt QA nào trong tháng ${formatMonthVi(monthKey)} để xuất!`, true);
    return;
  }

  const lines = [];
  lines.push(`"BANG LUONG SAN LUONG LUOT QA THANG ${formatMonthVi(monthKey)}"`);
  lines.push(`"Tong luot QA (Tinh luong)",${stats.totalCount},"Luot dat",${stats.passCount},"Luot loi",${stats.errorCount},"Luot QA lai (Lan 2+)",${stats.retestCount},"So box duy nhat",${stats.uniqueBoxesCount}`);
  lines.push("");
  lines.push("STT,Du_An,Phan_Loai,So_Luot_QA,So_Box_Duy_Nhat,Luot_QA_Lai");
  stats.projects.forEach((p, idx) => {
    lines.push(`${idx + 1},${csvCell(p.project)},${csvCell(p.isError ? "Luot loi" : "Luot dat")},${p.count},${p.uniqueBoxesCount},${p.retestCount}`);
  });
  lines.push("");
  lines.push("STT,Ngay_QA,Lan_QA,Ket_Qua,Du_An,AnyDesk_ID,Ma_IoT,MAC,Nguon,Nguoi_QA,Ghi_Chu");
  stats.matchedLogs.forEach((l, idx) => {
    const proj = String(l.project || "").trim();
    const isErr = String(l.result || "").toUpperCase() === "ERROR" || isErrorProjectName(proj);
    lines.push([
      idx + 1,
      csvCell(normalizeQaDateClient(l.qa_date)),
      l.qa_round || 1,
      csvCell(isErr ? "Loi" : "Dat"),
      csvCell(proj),
      csvCell(l.anydesk_id || ""),
      csvCell(l.iot_id || ""),
      csvCell(l.mac || ""),
      csvCell(l.source || ""),
      csvCell(l.performed_by || ""),
      csvCell(l.notes || "")
    ].join(","));
  });

  const csvContent = "\uFEFF" + lines.join("\n");
  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `SGL_Bang_Luong_QA_${monthKey}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast(`📥 Đã xuất bảng lương QA tháng ${formatMonthVi(monthKey)} (${stats.totalCount} lượt QA)!`);
}
