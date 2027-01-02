// ============================================================================
// RBAC USER MANAGEMENT, PERMISSIONS MATRIX, PASSWORD & AUDIT LOGS
// ============================================================================
let auditDebounceTimer = null;

function formatIsoVn(isoStr) {
  if (!isoStr) return "—";
  const d = new Date(isoStr);
  if (isNaN(d.getTime())) return isoStr;
  return d.toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" });
}

function switchUsersSubtab(tabName) {
  const panels = {
    list: document.getElementById("usersPanelList"),
    matrix: document.getElementById("usersPanelMatrix"),
    audit: document.getElementById("usersPanelAudit"),
    tokens: document.getElementById("usersPanelTokens")
  };
  const btns = {
    list: document.getElementById("btnUsersSubtabList"),
    matrix: document.getElementById("btnUsersSubtabMatrix"),
    audit: document.getElementById("btnUsersSubtabAudit"),
    tokens: document.getElementById("btnUsersSubtabTokens")
  };
  Object.keys(panels).forEach(k => {
    const active = k === tabName;
    if (panels[k]) panels[k].hidden = !active;
    if (btns[k]) {
      btns[k].classList.toggle("active", active);
      btns[k].setAttribute("aria-selected", String(active));
    }
  });
  if (tabName === "matrix") {
    renderRbacMatrix();
  } else if (tabName === "audit") {
    loadAuditLogs();
  } else if (tabName === "tokens") {
    loadApiTokensPanel();
  }
}

async function refreshUsersAndAuditTab() {
  if (!hasPermission("users.manage")) return;
  if (!isUsingSupabaseBackend()) {
    const tbody = document.getElementById("usersTableBody");
    if (tbody) {
      tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; padding:24px; color:var(--text-secondary);">Chức năng quản lý nhiều tài khoản chỉ hỗ trợ khi dùng Backend Supabase Cloud.</td></tr>`;
    }
    renderRbacMatrix();
    return;
  }

  try {
    const res = await apiPost({ action: "list_users" });
    if (res && res.status === "ok" && Array.isArray(res.users)) {
      state.usersList = res.users;
      if (res.role_definitions) state.roleDefinitions = res.role_definitions;
      const cntEl = document.getElementById("lblUsersTotalCount");
      if (cntEl) cntEl.textContent = res.users.length;
      renderUsersTable();
      renderRbacMatrix();
      const tokPanel = document.getElementById("usersPanelTokens");
      if (tokPanel && !tokPanel.hidden) {
        loadApiTokensPanel();
      }
    } else if (res && res.message) {
      showToast(`❌ Không thể tải danh sách tài khoản: ${res.message}`, true);
    }
  } catch (err) {
    showToast(`❌ Lỗi tải danh sách tài khoản: ${err.message}`, true);
  }
}

function renderUsersTable() {
  const tbody = document.getElementById("usersTableBody");
  if (!tbody) return;
  const search = (document.getElementById("txtUserSearch") ? document.getElementById("txtUserSearch").value : "").trim().toLowerCase();
  const roleFilter = document.getElementById("selUserRoleFilter") ? document.getElementById("selUserRoleFilter").value : "ALL";
  const me = getCurrentUser();

  const filtered = (state.usersList || []).filter(u => {
    if (roleFilter !== "ALL" && u.role !== roleFilter) return false;
    if (search) {
      const projStr = Array.isArray(u.allowed_projects) ? u.allowed_projects.join(" ") : "";
      const hay = `${u.username || ""} ${u.full_name || ""} ${projStr}`.toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });

  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; padding:26px; color:var(--text-secondary);">Không có tài khoản nào phù hợp bộ lọc.</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered.map(u => {
    const roleMeta = RBAC_ROLES[u.role] || { shortLabel: u.role };
    const extra = Array.isArray(u.extra_permissions) ? u.extra_permissions : [];
    const revoked = Array.isArray(u.revoked_permissions) ? u.revoked_permissions : [];
    const eff = Array.isArray(u.effective_permissions) ? u.effective_permissions : computeEffectivePermissions(u.role, extra, revoked);
    const projs = Array.isArray(u.allowed_projects) ? u.allowed_projects : [];
    const isMe = !!(me && me.username === u.username);

    const permChips = [
      `<span class="perm-chip-mini mono">${eff.length}/${RBAC_PERMISSION_CATALOG.length} quyền</span>`,
      ...extra.map(p => `<span class="perm-chip-mini is-extra mono" title="Cấp thêm">+${escapeHtml(p)}</span>`),
      ...revoked.map(p => `<span class="perm-chip-mini is-revoked mono" title="Thu hồi">-${escapeHtml(p)}</span>`)
    ].join("");

    const projHtml = projs.length > 0
      ? projs.map(p => `<span class="badge badge-proj">${escapeHtml(p)}</span>`).join(" ")
      : `<span class="badge badge-soft">Tất cả dự án</span>`;

    const statusBadge = u.is_active
      ? `<span class="badge badge-online">Hoạt động</span>`
      : `<span class="badge badge-offline">Đã khóa</span>`;

    const toggleLabel = u.is_active ? "Khóa" : "Mở khóa";
    const canDisableOrDelete = !isMe && u.username !== "admin";

    return `
      <tr>
        <td>
          <div class="cell-stack">
            <strong>${escapeHtml(u.full_name || u.username)} ${isMe ? '<span class="badge badge-proj">Bạn</span>' : ''}</strong>
            <span class="cell-sub mono">@${escapeHtml(u.username)}</span>
          </div>
        </td>
        <td>
          <span class="role-pill role-${escapeHtml(u.role)}">${escapeHtml(roleMeta.shortLabel)}</span>
        </td>
        <td>
          <div>${permChips}</div>
        </td>
        <td>${projHtml}</td>
        <td>
          <div class="cell-stack">
            <div>${statusBadge} <span class="cell-sub mono">· ${u.active_sessions || 0} phiên</span></div>
            <span class="cell-sub">${u.last_login_at ? escapeHtml(formatIsoVn(u.last_login_at)) : "Chưa đăng nhập"}</span>
          </div>
        </td>
        <td style="text-align:right;">
          <div class="row-actions-group" style="justify-content:flex-end;">
            <button type="button" class="btn btn-outline btn-sm" data-action="edit-user" data-user-id="${Number(u.id)}">Sửa quyền</button>
            <button type="button" class="btn btn-amber btn-sm" data-action="reset-user-pw" data-user-id="${Number(u.id)}" data-username="${escapeHtml(u.username)}">Đổi MK</button>
            ${u.active_sessions > 0 ? `<button type="button" class="btn btn-outline btn-sm" data-action="revoke-user-sessions" data-user-id="${Number(u.id)}" data-username="${escapeHtml(u.username)}">Thu hồi phiên</button>` : ""}
            ${canDisableOrDelete ? `<button type="button" class="btn btn-outline btn-sm" data-action="toggle-user-active" data-user-id="${Number(u.id)}" data-next-active="${!u.is_active}" data-username="${escapeHtml(u.username)}">${toggleLabel}</button>` : ""}
            ${canDisableOrDelete ? `<button type="button" class="btn btn-danger btn-sm" data-action="delete-user" data-user-id="${Number(u.id)}" data-username="${escapeHtml(u.username)}">Xóa</button>` : ""}
          </div>
        </td>
      </tr>
    `;
  }).join("");
}

function renderRbacMatrix() {
  const tbody = document.getElementById("rbacMatrixBody");
  if (!tbody) return;
  const roles = ["super_admin", "technician", "viewer"];
  tbody.innerHTML = RBAC_PERMISSION_CATALOG.map(item => {
    const cells = roles.map(r => {
      const ok = (RBAC_ROLES[r] && RBAC_ROLES[r].permissions || []).includes(item.key);
      return `<td style="text-align:center;">${ok ? '<span class="badge badge-online">✓ Có</span>' : '<span class="cell-sub">—</span>'}</td>`;
    }).join("");
    return `
      <tr>
        <td>
          <div class="cell-stack">
            <span class="badge badge-soft" style="width:fit-content;">${escapeHtml(item.group)}</span>
            <code class="mono" style="font-size:11.5px;">${escapeHtml(item.key)}</code>
          </div>
        </td>
        <td>${escapeHtml(item.label)}</td>
        ${cells}
      </tr>
    `;
  }).join("");
}

function debouncedLoadAuditLogs() {
  if (auditDebounceTimer) clearTimeout(auditDebounceTimer);
  auditDebounceTimer = setTimeout(() => loadAuditLogs(), 300);
}

async function loadAuditLogs() {
  if (!hasPermission("users.manage") || !isUsingSupabaseBackend()) return;
  const tbody = document.getElementById("auditLogsTableBody");
  if (!tbody) return;
  const actor = (document.getElementById("txtAuditActorFilter") ? document.getElementById("txtAuditActorFilter").value : "").trim();
  const actionFilter = document.getElementById("selAuditActionFilter") ? document.getElementById("selAuditActionFilter").value : "";

  try {
    const res = await apiPost({
      action: "get_audit_logs",
      actor,
      action_filter: actionFilter
    });
    if (res && res.status === "ok" && Array.isArray(res.logs)) {
      state.auditLogs = res.logs;
      if (res.logs.length === 0) {
        tbody.innerHTML = `<tr><td colspan="5" style="text-align:center; padding:24px; color:var(--text-secondary);">Chưa có nhật ký thao tác nào khớp bộ lọc.</td></tr>`;
        return;
      }
      tbody.innerHTML = res.logs.map(l => {
        const detailsStr = l.details && Object.keys(l.details).length > 0 ? JSON.stringify(l.details) : "—";
        return `
          <tr>
            <td class="mono" style="font-size:11.5px;">${escapeHtml(formatIsoVn(l.created_at))}</td>
            <td>
              <div class="cell-stack">
                <strong class="mono">${escapeHtml(l.actor_username || "system")}</strong>
                <span class="cell-sub">${escapeHtml(l.actor_role || "")}</span>
              </div>
            </td>
            <td><span class="badge badge-proj mono">${escapeHtml(l.action)}</span></td>
            <td class="mono" style="font-size:12px;">${escapeHtml(l.target || "—")}</td>
            <td class="mono" style="font-size:11px; color:var(--text-secondary); max-width:340px; word-break:break-word;">${escapeHtml(detailsStr)}</td>
          </tr>
        `;
      }).join("");
    }
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="5" style="text-align:center; padding:24px; color:var(--accent-red-text);">Lỗi tải nhật ký: ${escapeHtml(err.message)}</td></tr>`;
  }
}

function setUserFormFeedback(type, msg) {
  const fb = document.getElementById("userFormFeedback");
  if (!fb) return;
  if (!type) {
    fb.hidden = true;
    fb.textContent = "";
    fb.className = "modal-feedback";
    return;
  }
  fb.hidden = false;
  fb.className = `modal-feedback is-${type}`;
  fb.textContent = msg;
}

function openUserFormModal(userId) {
  if (!requirePermission("users.manage")) return;
  const userObj = userId ? (state.usersList || []).find(u => Number(u.id) === Number(userId)) : null;

  document.getElementById("hidUserEditId").value = userObj ? String(userObj.id) : "";
  document.getElementById("modalUserFormTitle").textContent = userObj
    ? `Chỉnh Sửa Tài Khoản: @${userObj.username}`
    : "Tạo Tài Khoản Mới";

  const userInp = document.getElementById("txtUserFormUsername");
  const nameInp = document.getElementById("txtUserFormFullName");
  const passRow = document.getElementById("rowUserFormPassword");
  const passInp = document.getElementById("txtUserFormPassword");
  const roleSel = document.getElementById("selUserFormRole");
  const projInp = document.getElementById("txtUserFormProjects");
  const activeChk = document.getElementById("chkUserFormActive");

  if (userObj) {
    userInp.value = userObj.username || "";
    userInp.disabled = true;
    nameInp.value = userObj.full_name || "";
    passRow.hidden = true;
    passInp.required = false;
    passInp.value = "";
    roleSel.value = userObj.role || "viewer";
    projInp.value = Array.isArray(userObj.allowed_projects) ? userObj.allowed_projects.join(", ") : "";
    activeChk.checked = !!userObj.is_active;
  } else {
    userInp.value = "";
    userInp.disabled = false;
    nameInp.value = "";
    passRow.hidden = false;
    passInp.required = true;
    passInp.value = "";
    roleSel.value = "technician";
    projInp.value = "";
    activeChk.checked = true;
  }

  setUserFormFeedback(null, "");
  renderUserPermOverridesEditor(
    userObj ? (userObj.extra_permissions || []) : [],
    userObj ? (userObj.revoked_permissions || []) : []
  );
  if (typeof openModal === "function") openModal("modalUserForm");
  else document.getElementById("modalUserForm").classList.add("open");
}

function renderUserPermOverridesEditor(presetExtra, presetRevoked) {
  const grid = document.getElementById("userPermOverridesGrid");
  if (!grid) return;
  const role = document.getElementById("selUserFormRole") ? document.getElementById("selUserFormRole").value : "technician";
  const basePerms = (RBAC_ROLES[role] && RBAC_ROLES[role].permissions) || [];

  let curExtra = Array.isArray(presetExtra) ? presetExtra : null;
  let curRevoked = Array.isArray(presetRevoked) ? presetRevoked : null;
  if (!curExtra || !curRevoked) {
    curExtra = [];
    curRevoked = [];
    grid.querySelectorAll("select[data-perm-key]").forEach(sel => {
      if (sel.value === "grant") curExtra.push(sel.getAttribute("data-perm-key"));
      if (sel.value === "revoke") curRevoked.push(sel.getAttribute("data-perm-key"));
    });
  }

  grid.innerHTML = RBAC_PERMISSION_CATALOG.map(item => {
    const inBase = basePerms.includes(item.key);
    let mode = "default";
    if (curExtra.includes(item.key) && !inBase) mode = "grant";
    else if (curRevoked.includes(item.key) && inBase) mode = "revoke";
    const cls = mode === "grant" ? "is-grant" : (mode === "revoke" ? "is-revoke" : "");
    return `
      <div class="perm-override-item ${cls}">
        <div class="perm-override-meta">
          <div class="perm-override-name">${escapeHtml(item.label)}</div>
          <div class="perm-override-key mono">${escapeHtml(item.key)} · Vai trò: ${inBase ? "Có" : "Không"}</div>
        </div>
        <select class="select-control perm-override-select" data-perm-key="${escapeHtml(item.key)}" data-in-base="${inBase ? "1" : "0"}" onchange="onPermOverrideSelectChange(this)">
          <option value="default" ${mode === "default" ? "selected" : ""}>Mặc định (${inBase ? "Bật" : "Tắt"})</option>
          ${!inBase ? `<option value="grant" ${mode === "grant" ? "selected" : ""}>+ Cấp thêm</option>` : ""}
          ${inBase ? `<option value="revoke" ${mode === "revoke" ? "selected" : ""}>- Thu hồi</option>` : ""}
        </select>
      </div>
    `;
  }).join("");
}

function onPermOverrideSelectChange(sel) {
  const card = sel.closest(".perm-override-item");
  if (!card) return;
  card.classList.remove("is-grant", "is-revoke");
  if (sel.value === "grant") card.classList.add("is-grant");
  if (sel.value === "revoke") card.classList.add("is-revoke");
}

async function submitUserForm(event) {
  event.preventDefault();
  if (!requirePermission("users.manage")) return;
  const editId = document.getElementById("hidUserEditId").value.trim();
  const username = document.getElementById("txtUserFormUsername").value.trim().toLowerCase();
  const fullName = document.getElementById("txtUserFormFullName").value.trim();
  const password = document.getElementById("txtUserFormPassword").value;
  const role = document.getElementById("selUserFormRole").value;
  const rawProjects = document.getElementById("txtUserFormProjects").value || "";
  const isActive = !!document.getElementById("chkUserFormActive").checked;

  const allowedProjects = rawProjects.split(",").map(s => s.trim()).filter(Boolean);
  const extraPermissions = [];
  const revokedPermissions = [];
  document.querySelectorAll("#userPermOverridesGrid select[data-perm-key]").forEach(sel => {
    const key = sel.getAttribute("data-perm-key");
    if (sel.value === "grant") extraPermissions.push(key);
    if (sel.value === "revoke") revokedPermissions.push(key);
  });

  if (!editId) {
    const minLen = role === "super_admin" ? 10 : 8;
    if (password.length < minLen) {
      setUserFormFeedback(
        "error",
        minLen === 10
          ? "Mật khẩu khởi tạo cho super_admin phải có ít nhất 10 ký tự."
          : "Mật khẩu khởi tạo phải có ít nhất 8 ký tự (super_admin yêu cầu 10 ký tự)."
      );
      return;
    }
  }

  const btn = document.getElementById("btnSubmitUserForm");
  if (btn) btn.disabled = true;
  setUserFormFeedback("loading", "⏳ Đang lưu thông tin tài khoản...");

  try {
    const payload = editId
      ? {
          action: "update_user",
          user_id: Number(editId),
          full_name: fullName,
          role,
          extra_permissions: extraPermissions,
          revoked_permissions: revokedPermissions,
          allowed_projects: allowedProjects,
          is_active: isActive
        }
      : {
          action: "create_user",
          username,
          full_name: fullName,
          password,
          role,
          extra_permissions: extraPermissions,
          revoked_permissions: revokedPermissions,
          allowed_projects: allowedProjects,
          is_active: isActive
        };

    const res = await apiPost(payload);
    if (res && res.status === "ok") {
      closeModal("modalUserForm");
      showToast(`✔ ${res.message || "Đã lưu tài khoản thành công!"}`);
      await refreshUsersAndAuditTab();
      syncCurrentUserSession();
    } else {
      setUserFormFeedback("error", (res && res.message) || "Không thể lưu tài khoản.");
    }
  } catch (err) {
    setUserFormFeedback("error", `Lỗi kết nối: ${err.message}`);
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function toggleUserActive(userId, nextActive, username) {
  if (!requirePermission("users.manage")) return;
  const verb = nextActive ? "mở khóa" : "khóa";
  if (typeof confirm === "function" && !confirm(`Bạn chắc chắn muốn ${verb} tài khoản "@${username}"?`)) return;
  try {
    const res = await apiPost({ action: "update_user", user_id: userId, is_active: nextActive });
    if (res && res.status === "ok") {
      showToast(`✔ Đã ${verb} tài khoản "@${username}".`);
      refreshUsersAndAuditTab();
    } else {
      showToast(`❌ ${(res && res.message) || "Thao tác thất bại"}`, true);
    }
  } catch (err) {
    showToast(`❌ Lỗi: ${err.message}`, true);
  }
}

function openResetPasswordModal(userId, username) {
  if (!requirePermission("users.manage")) return;
  document.getElementById("hidResetPassUserId").value = String(userId);
  document.getElementById("lblResetPassUsername").textContent = `@${username}`;
  document.getElementById("txtResetPassNew").value = "";
  document.getElementById("txtResetPassConfirm").value = "";
  if (typeof openModal === "function") openModal("modalResetPassword");
  else document.getElementById("modalResetPassword").classList.add("open");
}

async function submitResetUserPassword(event) {
  event.preventDefault();
  if (!requirePermission("users.manage")) return;
  const userId = Number(document.getElementById("hidResetPassUserId").value);
  const p1 = document.getElementById("txtResetPassNew").value;
  const p2 = document.getElementById("txtResetPassConfirm").value;
  const targetUser = (state.usersList || []).find(u => Number(u.id) === userId);
  const minLen = targetUser && targetUser.role === "super_admin" ? 10 : 8;
  if (p1.length < minLen) {
    showToast(
      minLen === 10
        ? "❌ Mật khẩu mới cho super_admin phải có ít nhất 10 ký tự!"
        : "❌ Mật khẩu mới phải có ít nhất 8 ký tự (super_admin yêu cầu 10 ký tự)!",
      true
    );
    return;
  }
  if (p1 !== p2) {
    showToast("❌ Xác nhận mật khẩu không khớp!", true);
    return;
  }
  const btn = document.getElementById("btnSubmitResetPass");
  if (btn) btn.disabled = true;
  try {
    const res = await apiPost({ action: "reset_user_password", user_id: userId, new_password: p1 });
    if (res && res.status === "ok") {
      closeModal("modalResetPassword");
      showToast(`✔ ${res.message}`);
      refreshUsersAndAuditTab();
    } else {
      showToast(`❌ ${(res && res.message) || "Không thể đặt lại mật khẩu"}`, true);
    }
  } catch (err) {
    showToast(`❌ Lỗi: ${err.message}`, true);
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function revokeUserSessions(userId, username) {
  if (!requirePermission("users.manage")) return;
  if (typeof confirm === "function" && !confirm(`Đăng xuất toàn bộ phiên làm việc của "@${username}"?`)) return;
  try {
    const res = await apiPost({ action: "revoke_user_sessions", user_id: userId });
    if (res && res.status === "ok") {
      showToast(`✔ ${res.message}`);
      refreshUsersAndAuditTab();
    } else {
      showToast(`❌ ${(res && res.message) || "Không thể thu hồi phiên"}`, true);
    }
  } catch (err) {
    showToast(`❌ Lỗi: ${err.message}`, true);
  }
}

async function deleteUserAccount(userId, username) {
  if (!requirePermission("users.manage")) return;
  if (typeof confirm === "function" && !confirm(`Xóa vĩnh viễn tài khoản "@${username}"?`)) return;
  try {
    const res = await apiPost({ action: "delete_user", user_id: userId });
    if (res && res.status === "ok") {
      showToast(`🗑️ ${res.message}`);
      refreshUsersAndAuditTab();
    } else {
      showToast(`❌ ${(res && res.message) || "Không thể xóa tài khoản"}`, true);
    }
  } catch (err) {
    showToast(`❌ Lỗi: ${err.message}`, true);
  }
}

function openChangePasswordModal() {
  const sess = getStoredAuthSession();
  if (!sess || sess.mode !== "supabase_rbac") {
    showToast("⚠️ Đổi mật khẩu chỉ khả dụng khi đăng nhập bằng Supabase RBAC.", true);
    return;
  }
  document.getElementById("txtChangePassOld").value = "";
  document.getElementById("txtChangePassNew").value = "";
  document.getElementById("txtChangePassConfirm").value = "";
  if (typeof openModal === "function") openModal("modalChangePassword");
  else document.getElementById("modalChangePassword").classList.add("open");
}

async function submitChangeMyPassword(event) {
  event.preventDefault();
  const oldPassword = document.getElementById("txtChangePassOld").value;
  const newPassword = document.getElementById("txtChangePassNew").value;
  const confirmPass = document.getElementById("txtChangePassConfirm").value;
  const minLen = (typeof isSuperAdminUser === "function" && isSuperAdminUser()) ? 10 : 8;
  if (newPassword.length < minLen) {
    showToast(
      minLen === 10
        ? "❌ Mật khẩu mới cho super_admin phải có ít nhất 10 ký tự!"
        : "❌ Mật khẩu mới phải có ít nhất 8 ký tự (super_admin yêu cầu 10 ký tự)!",
      true
    );
    return;
  }
  if (newPassword !== confirmPass) {
    showToast("❌ Mật khẩu xác nhận không khớp!", true);
    return;
  }
  const btn = document.getElementById("btnSubmitChangeMyPass");
  if (btn) btn.disabled = true;
  try {
    const res = await apiPost({
      action: "change_password",
      old_password: oldPassword,
      new_password: newPassword
    });
    if (res && res.status === "ok") {
      closeModal("modalChangePassword");
      showToast(`✔ ${res.message || "Đã đổi mật khẩu thành công!"}`);
    } else {
      showToast(`❌ ${(res && res.message) || "Không thể đổi mật khẩu"}`, true);
    }
  } catch (err) {
    showToast(`❌ Lỗi: ${err.message}`, true);
  } finally {
    if (btn) btn.disabled = false;
  }
}

// ============================================================================
// SERVICE / MACHINE API TOKENS (sgl_svc_...) & LEGACY AUTH CUTOVER
// ============================================================================
let lastRevealedApiToken = "";

function closeRevealedApiToken() {
  lastRevealedApiToken = "";
  const box = document.getElementById("apiTokenRevealBox");
  const inp = document.getElementById("txtRevealedApiToken");
  if (inp) inp.value = "";
  if (box) box.hidden = true;
}

async function loadApiTokensPanel() {
  if (!hasPermission("users.manage") || !isUsingSupabaseBackend()) return;
  try {
    const res = await apiPost({ action: "list_api_tokens" });
    if (res && res.status === "ok") {
      state.apiTokens = Array.isArray(res.tokens) ? res.tokens : [];
      state.securityStatus = res.security_status || null;
      renderApiTokensPanel();
    } else if (res && res.message) {
      showToast(`❌ Không thể tải danh sách Service Token: ${res.message}`, true);
    }
  } catch (err) {
    showToast(`❌ Lỗi tải Service Token: ${err.message}`, true);
  }
}

function renderApiTokensPanel() {
  const sec = state.securityStatus || {};
  const statusBadge = document.getElementById("lblLegacyAuthStatus");
  const bcryptEl = document.getElementById("lblAdminBcryptStatus");
  const cronEl = document.getElementById("lblActiveCronTokens");
  const printEl = document.getElementById("lblActivePrintTokens");
  const toggleBtn = document.getElementById("btnToggleLegacyAuth");

  if (statusBadge) {
    if (typeof statusBadge.setAttribute === "function") {
      statusBadge.setAttribute("aria-live", "polite");
    }
    if (sec.legacy_auth_disabled) {
      statusBadge.className = "badge badge-online";
      statusBadge.textContent = "Đã tắt Legacy Auth";
    } else {
      statusBadge.className = "badge badge-offline";
      statusBadge.textContent = "Cảnh báo: Legacy Auth đang mở — hãy tắt ngay sau khi cấp Service Token";
    }
  }
  if (bcryptEl) bcryptEl.textContent = sec.admin_has_bcrypt ? "Sẵn sàng" : "Chưa chuyển đổi";
  if (cronEl) cronEl.textContent = String(sec.active_cron_tokens || 0);
  if (printEl) printEl.textContent = String(sec.active_print_tokens || 0);
  if (toggleBtn) {
    toggleBtn.textContent = sec.legacy_auth_disabled
      ? "Mở lại Legacy Auth (Khẩn cấp)"
      : "🔒 Tắt vĩnh viễn Legacy Auth";
  }

  const tbody = document.getElementById("apiTokensTableBody");
  if (!tbody) return;
  const rows = Array.isArray(state.apiTokens) ? state.apiTokens : [];
  if (rows.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" style="text-align:center; padding:24px; color:var(--text-secondary);">Chưa có Service Token nào. Hãy tạo token <code>cron_sync</code> và <code>print_host</code> trước khi tắt Legacy Auth.</td></tr>`;
    return;
  }

  tbody.innerHTML = rows.map(t => {
    const perms = Array.isArray(t.permissions) ? t.permissions.join(", ") : "";
    const statusHtml = t.is_active
      ? `<span class="badge badge-online">Đang hoạt động</span>`
      : t.revoked_at
        ? `<span class="badge badge-offline">Đã thu hồi</span>`
        : `<span class="badge badge-slow">Hết hạn</span>`;
    const expTxt = t.expires_at ? formatIsoVn(t.expires_at) : "Không hết hạn";
    const lastUsedTxt = t.last_used_at ? formatIsoVn(t.last_used_at) : "Chưa dùng";
    const actionHtml = t.is_active
      ? `<button type="button" class="btn btn-outline btn-sm" data-action="revoke-api-token" data-token-id="${Number(t.id)}" data-token-name="${escapeHtml(t.name || "")}">Thu hồi</button>`
      : `<span style="color:var(--text-secondary); font-size:12px;">—</span>`;

    return `
      <tr>
        <td>
          <div style="font-weight:600;">${escapeHtml(t.name || "")}</div>
          <div class="mono" style="font-size:11px; color:var(--text-secondary);">${escapeHtml(t.token_prefix || "")}</div>
        </td>
        <td><span class="badge badge-soft mono">${escapeHtml(t.scope || "")}</span></td>
        <td style="font-size:12px; color:var(--text-secondary);">${escapeHtml(perms)}</td>
        <td style="font-size:12px;">
          <div>Dùng: ${escapeHtml(lastUsedTxt)}</div>
          <div style="color:var(--text-secondary);">Hạn: ${escapeHtml(expTxt)}</div>
        </td>
        <td>${statusHtml}</td>
        <td style="text-align:right;">${actionHtml}</td>
      </tr>
    `;
  }).join("");
}

async function handleCreateApiToken(event) {
  event.preventDefault();
  if (!requirePermission("users.manage")) return;
  const nameEl = document.getElementById("txtNewApiTokenName");
  const scopeEl = document.getElementById("selNewApiTokenScope");
  const expEl = document.getElementById("selNewApiTokenExpiry");
  const btn = document.getElementById("btnCreateApiToken");
  const name = (nameEl ? nameEl.value : "").trim();
  const scope = scopeEl ? scopeEl.value : "cron_sync";
  const expiresDays = parseInt(expEl ? expEl.value : "0", 10) || 0;
  if (name.length < 2) {
    showToast("❌ Vui lòng nhập tên Service Token (tối thiểu 2 ký tự)!", true);
    return;
  }

  if (btn) btn.disabled = true;
  try {
    const res = await apiPost({
      action: "create_api_token",
      name,
      scope,
      expires_days: expiresDays
    });
    if (res && res.status === "ok" && res.token) {
      lastRevealedApiToken = res.token;
      const box = document.getElementById("apiTokenRevealBox");
      const inp = document.getElementById("txtRevealedApiToken");
      if (inp) inp.value = res.token;
      if (box) box.hidden = false;
      if (nameEl) nameEl.value = "";
      showToast(`✔ Đã tạo Service Token "${name}" (${scope})! Hãy sao chép ngay.`);
      loadApiTokensPanel();
    } else {
      showToast(`❌ ${(res && res.message) || "Không thể tạo Service Token"}`, true);
    }
  } catch (err) {
    showToast(`❌ Lỗi tạo Service Token: ${err.message}`, true);
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function copyRevealedApiToken() {
  if (!lastRevealedApiToken) return;
  try {
    await navigator.clipboard.writeText(lastRevealedApiToken);
    showToast("✔ Đã sao chép Service Token vào clipboard!");
  } catch (err) {
    const inp = document.getElementById("txtRevealedApiToken");
    if (inp && typeof inp.select === "function") inp.select();
    showToast("Hãy nhấn Ctrl+C để sao chép token từ ô hiển thị.");
  }
}

async function syncRevealedTokenToLocalHost() {
  if (!lastRevealedApiToken) return;
  const baseCandidates = (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1")
    ? [window.location.origin]
    : ["http://127.0.0.1:8080", "http://localhost:8080"];
  for (const baseUrl of baseCandidates) {
    try {
      const resp = await fetch(`${baseUrl}/api/sync_admin_token`, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({
          auth_token: lastRevealedApiToken,
          webhook_url: DEFAULT_GAS_WEBHOOK_URL,
          force_replace: true
        })
      });
      if (resp.ok) {
        const data = await resp.json();
        if (data && data.status === "ok") {
          showToast("✔ Đã lưu Service Token xuống PC xưởng (.sgl_local_token)!");
          return;
        }
      }
    } catch (e) {}
  }
  showToast("❌ Không tìm thấy máy chủ cục bộ (localhost:8080). Hãy chắc chắn đã bật web_server.py trên máy này.", true);
}

async function revokeApiToken(tokenId, tokenName) {
  if (!requirePermission("users.manage") || !tokenId) return;
  if (typeof confirm === "function" && !confirm(`Thu hồi vĩnh viễn Service Token "${tokenName || tokenId}"?`)) {
    return;
  }
  try {
    const res = await apiPost({ action: "revoke_api_token", token_id: tokenId });
    if (res && res.status === "ok") {
      showToast(`🗑️ ${res.message || "Đã thu hồi Service Token."}`);
      loadApiTokensPanel();
    } else {
      showToast(`❌ ${(res && res.message) || "Không thể thu hồi token"}`, true);
    }
  } catch (err) {
    showToast(`❌ Lỗi thu hồi token: ${err.message}`, true);
  }
}

async function toggleLegacyAuthPolicy() {
  if (!requirePermission("users.manage")) return;
  const sec = state.securityStatus || {};
  const nextDisabled = !sec.legacy_auth_disabled;
  const confirmMsg = nextDisabled
    ? "Tắt vĩnh viễn Legacy Auth và xóa khóa V2 cũ trên cả Supabase lẫn Google Apps Script?\n\nHãy đảm bảo GitHub Secret SGL_AUTH_TOKEN và máy in xưởng đã chuyển sang Service Token (sgl_svc_...)."
    : "Bật lại chế độ tương thích Legacy Auth tạm thời?";
  if (typeof confirm === "function" && !confirm(confirmMsg)) {
    return;
  }

  try {
    const sbRes = await apiPost({
      action: "set_legacy_auth_disabled",
      disabled: nextDisabled
    });
    if (!sbRes || sbRes.status !== "ok") {
      showToast(`❌ ${(sbRes && sbRes.message) || "Không thể cập nhật chính sách trên Supabase"}`, true);
      return;
    }

    let gasSynced = false;
    try {
      const gasRes = await apiGasPost({
        action: "set_legacy_auth_disabled",
        disabled: nextDisabled
      });
      gasSynced = !!(gasRes && gasRes.status === "ok");
    } catch (e) {}

    if (gasSynced) {
      showToast(`✔ ${sbRes.message} (Đã đồng bộ cả Google Apps Script)`);
    } else {
      showToast(`⚠️ ${sbRes.message} — Nhưng chưa đồng bộ được sang Google Apps Script, hãy kiểm tra lại kết nối GAS.`, true);
    }
    loadApiTokensPanel();
  } catch (err) {
    showToast(`❌ Lỗi cập nhật chính sách: ${err.message}`, true);
  }
}
