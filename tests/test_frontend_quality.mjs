import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/i, "$1")), "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

function testAllCssVarsDefined() {
  const css = read("web/styles.css");
  const html = read("web/index.html");
  const defined = new Set();
  for (const m of css.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)) defined.add(m[1]);
  for (const m of html.matchAll(/style="[^"]*?(--[a-zA-Z0-9_-]+)\s*:/g)) defined.add(m[1]);

  const missing = [...new Set([...css.matchAll(/var\((--[a-zA-Z0-9_-]+)/g)].map((m) => m[1]).filter((v) => !defined.has(v)))];
  assert.deepEqual(missing, [], `Undefined CSS custom properties in web/styles.css: ${missing.join(", ")}`);
  for (const req of ["--border-strong", "--bg-hover", "--bg-panel"]) {
    assert.ok(defined.has(req), `Missing expected token ${req} in web/styles.css`);
  }
  assert.match(css, /\.panel-header\s*\{[^}]*flex-wrap:\s*wrap;/, ".panel-header must set flex-wrap: wrap");
  console.log("✅ CSS custom properties & .panel-header wrapping passed");
}

function testSemanticHtmlAndFoldedMinorFixes() {
  const html = read("web/index.html");
  assert.doesNotMatch(html, /class="[^"]*\bmodal-close\b(?!-)/, "web/index.html must use modal-close-btn instead of modal-close");
  assert.match(html, /<h2 class="modal-title" id="dialogKillSwitchTitle">/, "#dialogKillSwitchTitle must be an <h2>");
  assert.doesNotMatch(html, /<h1[^>]*id="dialogKillSwitchTitle"/, "#dialogKillSwitchTitle must not be an <h1>");
  assert.doesNotMatch(html, /<p class="visually-hidden">Thông báo trình đọc màn hình<\/p>/, "Dead visually-hidden <p> must be removed");
  assert.match(html, /id="toastLiveRegion"/, "#toastLiveRegion must be preserved");
  assert.match(html, /<span id="lblLegacyAuthStatus"[^>]*aria-live="polite"/, "#lblLegacyAuthStatus must have static aria-live=polite");

  const printUrlTag = html.match(/<input[^>]*id="txtPrintServerUrl"[^>]*>/);
  assert.ok(printUrlTag, "Missing #txtPrintServerUrl input");
  assert.doesNotMatch(printUrlTag[0], /http:\/\/localhost:8080/, "#txtPrintServerUrl placeholder must not reference http://localhost:8080");
  console.log("✅ Semantic HTML & folded Wave 1 minor fixes passed");
}

function testErrorToastsSetIsErrorFlag() {
  const files = ["web/app.js", "web/ota_tasks.js", "web/qa_payroll.js", "web/rbac_users.js"];
  const offenders = [];
  for (const rel of files) {
    const lines = read(rel).split(/\r?\n/);
    lines.forEach((line, idx) => {
      if (!line.includes("showToast(") || !line.includes("❌")) return;
      if (/,\s*true\s*(?:,|\))/.test(line)) return;
      if (/res\.status\s*!==\s*"ok"|targetEnabled/.test(line)) return;
      offenders.push(`${rel}:${idx + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(offenders, [], `Error toasts missing isError=true flag:\n${offenders.join("\n")}`);
  console.log("✅ Error toast isError=true flags passed");
}

function testButtonBusyHelpersAndNoSvgWipe() {
  const appJs = read("web/app.js");
  const otaJs = read("web/ota_tasks.js");

  // Ensure direct btn.textContent assignments are gone from the 7 managed buttons
  for (const [label, src, id] of [
    ["web/app.js", appJs, "btnCheckSelectedIot"],
    ["web/app.js", appJs, "btnSaveEditIot"],
    ["web/app.js", appJs, "btnConfirmAddDevice"],
    ["web/app.js", appJs, "btnConfirmBulkOld"],
    ["web/app.js", appJs, "btnSaveExtSheet"],
    ["web/app.js", appJs, "btnSaveCmsIot"],
    ["web/ota_tasks.js", otaJs, "btnExecuteDeploy"],
  ]) {
    const idx = src.indexOf(`getElementById("${id}")`);
    assert.ok(idx !== -1, `Expected ${id} lookup in ${label}`);
    const block = src.slice(idx, idx + 450);
    assert.doesNotMatch(block, /\b(?:btn|saveBtn)\.textContent\s*=/, `${label} must not assign textContent directly on #${id}`);
  }

  // Runtime test setButtonBusyLabel / restoreButtonLabel preserving <svg>
  const helperMatch = appJs.match(/function setButtonBusyLabel\([\s\S]*?\nfunction restoreButtonLabel\([\s\S]*?\n\}/);
  assert.ok(helperMatch, "Missing setButtonBusyLabel / restoreButtonLabel helpers in web/app.js");
  const ctx = {};
  vm.runInNewContext(helperMatch[0], ctx);

  const svgNode = { tagName: "SVG" };
  const spanNode = { textContent: "Check IoT" };
  const svgBtn = {
    children: [svgNode, spanNode],
    dataset: {},
    querySelector: (sel) => (sel === "span" ? spanNode : null),
    get textContent() { return spanNode.textContent; },
    set textContent(_) { this.children = []; throw new Error("Must not overwrite button.textContent when <span> exists"); },
  };
  ctx.setButtonBusyLabel(svgBtn, "⏳ Đang check 2 IoT...");
  assert.equal(spanNode.textContent, "⏳ Đang check 2 IoT...");
  assert.equal(svgBtn.children[0], svgNode, "<svg> child must remain intact while busy");
  ctx.setButtonBusyLabel(svgBtn, "⏳ Đang thử lại (2/3)...");
  assert.equal(spanNode.textContent, "⏳ Đang thử lại (2/3)...");
  ctx.restoreButtonLabel(svgBtn);
  assert.equal(spanNode.textContent, "Check IoT", "Original <span> label must be restored after repeated busy calls");
  assert.equal(svgBtn.children[0], svgNode, "<svg> child must remain intact after restore");
  assert.equal(svgBtn.dataset.origLabel, undefined);

  // Plain button without <span> or dataset (minimal stub)
  const plainBtn = { textContent: "Lưu Thay Đổi" };
  ctx.setButtonBusyLabel(plainBtn, "⏳ Đang lưu...");
  assert.equal(plainBtn.textContent, "⏳ Đang lưu...");
  ctx.restoreButtonLabel(plainBtn);
  assert.equal(plainBtn.textContent, "Lưu Thay Đổi");
  console.log("✅ CTA button busy helpers & SVG preservation passed");
}

function testLanMonitorMobileLabelsAndA11y() {
  const py = read("sgl_manager/lan_monitor.py");
  assert.doesNotMatch(py, /--label-[1-6]:/, "Unused --label-1..6 custom properties must be removed");
  assert.doesNotMatch(py, /tbody td:nth-child\(/, "Hardcoded nth-child mobile labels must be replaced with attr(data-label)");
  assert.match(py, /content:\s*attr\(data-label\)\s*":\s*";/, "Mobile card CSS must use attr(data-label)");
  assert.match(py, /:focus-visible/, "lan_monitor.py must define :focus-visible styles");
  assert.match(py, /@media\s*\(prefers-reduced-motion:\s*reduce\)/, "lan_monitor.py must honor prefers-reduced-motion: reduce");

  for (const label of [
    "Tem / Trạng thái",
    "Địa chỉ MAC",
    "AnyDesk ID",
    "IP LAN",
    "Tiến trình cài đặt",
    "Thao tác nhanh",
    "Thứ tự",
    "Giờ in",
    "Kết quả",
  ]) {
    assert.ok(py.includes(`setAttribute("data-label", "${label}")`), `Missing data-label "${label}" in lan_monitor.py`);
  }
  console.log("✅ LAN Monitor mobile data-label, focus-visible & reduced-motion passed");
}

function contrastRatio(fgHex, bgHex) {
  const lum = (hex) => {
    const clean = hex.replace("#", "");
    const rgb = [0, 2, 4].map((i) => {
      const c = parseInt(clean.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  };
  const [l1, l2] = [lum(fgHex), lum(bgHex)].sort((a, b) => b - a);
  return (l1 + 0.05) / (l2 + 0.05);
}

function testWcagContrastAndSemanticStatusColors() {
  const css = read("web/styles.css");
  assert.match(css, /--accent-green-light:\s*#047857;/, "--accent-green-light must be #047857");
  assert.match(css, /--accent-cyan-light:\s*#0369a1;/, "--accent-cyan-light must be #0369a1");
  assert.match(css, /--cta-text-cyan-light:\s*#ffffff;/, "--cta-text-cyan-light must be #ffffff");
  assert.match(css, /--cta-text-cyan-dark:\s*#04161a;/, "--cta-text-cyan-dark must be #04161a");

  // --cta-text-cyan must resolve in all theme blocks (:root light, media dark, supports-not dark/light, supports light-dark)
  const ctaCyanLightDecls = css.match(/--cta-text-cyan:\s*var\(--cta-text-cyan-light\);/g) || [];
  const ctaCyanDarkDecls = css.match(/--cta-text-cyan:\s*var\(--cta-text-cyan-dark\);/g) || [];
  assert.equal(ctaCyanLightDecls.length, 2, "Expected --cta-text-cyan light fallback in :root and @supports not");
  assert.equal(ctaCyanDarkDecls.length, 2, "Expected --cta-text-cyan dark fallback in @media dark and @supports not");
  assert.match(css, /--cta-text-cyan:\s*light-dark\(var\(--cta-text-cyan-light\),\s*var\(--cta-text-cyan-dark\)\);/, "Expected light-dark() mapping for --cta-text-cyan");

  assert.match(css, /\.btn-cyan:hover:not\(:disabled\)\s*\{[^}]*color:\s*var\(--cta-text-cyan\);/, ".btn-cyan:hover:not(:disabled) must use var(--cta-text-cyan)");
  assert.match(css, /\.ai-msg-user\s+\.ai-msg-bubble\s*\{[^}]*color:\s*var\(--cta-text-cyan\);/, ".ai-msg-user .ai-msg-bubble must use var(--cta-text-cyan)");

  assert.doesNotMatch(css, /#(?:fb7185|f43f5e)\b/i, "web/styles.css must not contain hardcoded Rose hexes (#fb7185 / #f43f5e)");

  const alarmBlock = css.match(/\.badge-iot-alarm\s*\{[^}]*\}/);
  assert.ok(alarmBlock, "Missing .badge-iot-alarm rule in web/styles.css");
  assert.match(alarmBlock[0], /--accent-red/, ".badge-iot-alarm must use --accent-red tokens");
  assert.doesNotMatch(alarmBlock[0], /--accent-cyan/, ".badge-iot-alarm must not use --accent-cyan tokens");

  // Inline raw color: var(--accent-*) check
  const rawInlineRe = /color\s*:\s*var\(--accent-(green|amber|red|cyan|purple)[\s;,)]/;
  const offenders = [];
  for (const rel of ["web/index.html", "web/app.js", "web/ota_tasks.js", "web/qa_payroll.js", "web/rbac_users.js", "web/ai_assistant.js"]) {
    read(rel).split(/\r?\n/).forEach((line, idx) => {
      if (rawInlineRe.test(line)) offenders.push(`${rel}:${idx + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(offenders, [], `Inline raw color:var(--accent-*) found:\n${offenders.join("\n")}`);

  // Programmatic WCAG AA (>= 4.5:1) contrast checks for CTA pairings read from web/styles.css
  const greenLight = css.match(/--accent-green-light:\s*(#[0-9a-f]{6});/i)[1];
  const cyanLight = css.match(/--accent-cyan-light:\s*(#[0-9a-f]{6});/i)[1];
  const cyanDark = css.match(/--accent-cyan-dark:\s*(#[0-9a-f]{6});/i)[1];
  const ctaCyanLight = css.match(/--cta-text-cyan-light:\s*(#[0-9a-f]{6});/i)[1];
  const ctaCyanDark = css.match(/--cta-text-cyan-dark:\s*(#[0-9a-f]{6});/i)[1];

  const rGreen = contrastRatio("#ffffff", greenLight);
  const rCyanLight = contrastRatio(ctaCyanLight, cyanLight);
  const rCyanDark = contrastRatio(ctaCyanDark, cyanDark);
  assert.ok(rGreen >= 4.5, `#ffffff on ${greenLight} contrast ${rGreen.toFixed(2)}:1 < 4.5:1`);
  assert.ok(rCyanLight >= 4.5, `${ctaCyanLight} on ${cyanLight} contrast ${rCyanLight.toFixed(2)}:1 < 4.5:1`);
  assert.ok(rCyanDark >= 4.5, `${ctaCyanDark} on ${cyanDark} contrast ${rCyanDark.toFixed(2)}:1 < 4.5:1`);
  console.log(`✅ WCAG AA contrast & semantic colors passed (green=${rGreen.toFixed(2)}:1, cyan-light=${rCyanLight.toFixed(2)}:1, cyan-dark=${rCyanDark.toFixed(2)}:1)`);
}

function testResponsiveAndA11yCss() {
  const css = read("web/styles.css");
  const m960Start = css.indexOf("@media (max-width: 960px)");
  const m720Start = css.indexOf("@media (max-width: 720px)");
  assert.ok(m960Start !== -1 && m720Start > m960Start, "Could not locate @media (max-width: 960px) block");
  const m960 = css.slice(m960Start, m720Start);

  // Quick links must not be hidden in display: none list at <= 960px
  const displayNoneBlocks = [...m960.matchAll(/([^{}]+)\{\s*display:\s*none;\s*\}/g)];
  for (const b of displayNoneBlocks) {
    assert.doesNotMatch(b[1], /\.sidebar-quick-links\b/, ".sidebar-quick-links must not be hidden with display: none at <= 960px");
  }
  assert.match(m960, /\.sidebar-quick-links\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*row;[^}]*overflow-x:\s*auto;/, ".sidebar-quick-links must become horizontal scrollable strip at <= 960px");
  assert.match(m960, /\.sidebar-quick-links\s+\.sidebar-link\s*\{[^}]*white-space:\s*nowrap;[^}]*flex-shrink:\s*0;[^}]*width:\s*auto;/, ".sidebar-quick-links .sidebar-link must stay compact inline at <= 960px");
  assert.match(m960, /\.workspace-header\s*\{[^}]*position:\s*static;/, ".workspace-header must be position: static at <= 960px");

  // Consistent :focus-visible ring using :where() so component-level overrides win
  const focusVisibleBlock = css.match(/:where\([\s\S]*?\):focus-visible\s*\{[^}]*\}/);
  assert.ok(focusVisibleBlock, "Missing consistent :where(...):focus-visible rule");
  for (const sel of ["button", "a", "summary", "input", "select", "textarea", ".btn", ".nav-tab", ".sidebar-link", ".kpi-card", ".modal-close-btn", ".copy-chip", ".cell-copy-btn", ".iot-mini-btn", ".search-clear-btn", '[tabindex]:not([tabindex="-1"])']) {
    assert.ok(focusVisibleBlock[0].includes(sel), `:focus-visible selector missing ${sel}`);
  }
  assert.match(focusVisibleBlock[0], /outline:\s*2px solid var\(--accent-cyan\);[^}]*outline-offset:\s*2px;/, ":focus-visible must set 2px solid var(--accent-cyan) with 2px offset");

  // Touch targets
  assert.match(css, /\.iot-mini-btn\s*\{[^}]*min-width:\s*30px;[^}]*min-height:\s*30px;/, ".iot-mini-btn must enforce min-width/min-height 30px");
  assert.match(css, /padding-left:\s*35px;\s*padding-right:\s*42px;/, ".search-box must reserve padding-right: 42px for 30px .search-clear-btn");
  assert.match(css, /\.search-clear-btn\s*\{[^}]*min-width:\s*30px;[^}]*min-height:\s*30px;/, ".search-clear-btn must enforce min-width/min-height 30px");
  assert.match(css, /(?:^|\n)input\[type="checkbox"\]\s*\{[^}]*width:\s*17px;[^}]*height:\s*17px;/, 'input[type="checkbox"] must be 17px x 17px');

  // Button reset: preserve .copy-chip pill/mono styling, wrap cell-copy-btn reset in :where()
  const copyChipBtnBlock = css.match(/button\.copy-chip\s*\{[^}]*\}/);
  assert.ok(copyChipBtnBlock, "Missing button.copy-chip rule");
  assert.match(copyChipBtnBlock[0], /text-align:\s*left;/);
  assert.match(copyChipBtnBlock[0], /max-width:\s*100%;/);
  assert.match(copyChipBtnBlock[0], /appearance:\s*none;/);
  for (const stripped of [/background:\s*transparent/, /border:\s*none/, /padding:\s*0/, /font-family:\s*inherit/]) {
    assert.doesNotMatch(copyChipBtnBlock[0], stripped, `button.copy-chip must not strip .copy-chip pill/mono style (${stripped})`);
  }
  const cellCopyBtnBlock = css.match(/:where\(button\.cell-copy-btn\)\s*\{[^}]*\}/);
  assert.ok(cellCopyBtnBlock, "Missing :where(button.cell-copy-btn) reset rule");
  for (const req of [/background:\s*transparent;/, /border:\s*none;/, /padding:\s*0;/, /font-family:\s*inherit;/]) {
    assert.match(cellCopyBtnBlock[0], req, `:where(button.cell-copy-btn) must include ${req}`);
  }

  // prefers-reduced-motion: reduce must live at the very end without !important
  const reducedMatches = [...css.matchAll(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?\n\}/g)];
  assert.equal(reducedMatches.length, 1, "Expected exactly one @media (prefers-reduced-motion: reduce) block in web/styles.css");
  const reducedBlock = reducedMatches[0][0];
  assert.match(reducedBlock, /\*,\s*\*::before,\s*\*::after/, "prefers-reduced-motion must target *, *::before, *::after");
  assert.doesNotMatch(reducedBlock, /!important/, "prefers-reduced-motion must not use !important");
  assert.equal(css.trimEnd().endsWith(reducedBlock), true, "prefers-reduced-motion block must be at the end of web/styles.css");
  console.log("✅ Responsive <=960px, focus-visible, touch targets & reduced-motion CSS passed");
}

function testSemanticCopyButtonsAndModalFocusTrap() {
  const appJs = read("web/app.js");
  const qaJs = read("web/qa_payroll.js");
  const rbacJs = read("web/rbac_users.js");

  // renderDeviceTable must render 4 <button type="button"> copy controls and 0 <span> copy controls
  const tblStart = appJs.indexOf("function renderDeviceTable(");
  const tblEnd = appJs.indexOf("\nfunction ", tblStart + 10);
  assert.ok(tblStart !== -1 && tblEnd > tblStart, "Could not locate renderDeviceTable in web/app.js");
  const tblSrc = appJs.slice(tblStart, tblEnd);
  assert.doesNotMatch(tblSrc, /<span[^>]*data-action="copy-text"/, "renderDeviceTable must not use <span> for copy-text controls");
  const copyBtnMatches = tblSrc.match(/<button type="button"[^>]*data-action="copy-text"[^>]*>/g) || [];
  assert.equal(copyBtnMatches.length, 4, `Expected 4 <button type="button" data-action="copy-text"> controls, got ${copyBtnMatches.length}`);
  for (const expr of ["${safeAd}", "${safeMac}", "${safeIot}", "${safeIcs}"]) {
    assert.ok(copyBtnMatches.some((tag) => tag.includes(`data-copy="${expr}"`)), `Missing copy button preserving data-copy="${expr}"`);
  }
  assert.ok(copyBtnMatches.every((tag) => tag.includes("data-copy-msg=")), "Every copy button must preserve data-copy-msg");

  // Only openModal() itself should call classList.add("open") in web/app.js
  assert.equal((appJs.match(/classList\.add\("open"\)/g) || []).length, 1, "web/app.js must route all modal opens through openModal()");
  // Sibling modules keep standalone unit-test guard
  assert.match(qaJs, /typeof openModal === "function"\)\s*openModal\(/, "web/qa_payroll.js must guard openModal call");
  assert.equal((rbacJs.match(/typeof openModal === "function"\)\s*openModal\(/g) || []).length, 3, "web/rbac_users.js must guard all 3 openModal calls");

  // Runtime VM stub test for modalFocusStack, Escape close, Tab trap, dialog[open] skip, and focus restore
  const modalStart = appJs.indexOf("const modalFocusStack = [];");
  const modalEnd = appJs.indexOf("\nasync function confirmAssignProject()", modalStart);
  assert.ok(modalStart !== -1 && modalEnd > modalStart, "Could not extract modal focus stack block from web/app.js");
  const modalBlock = appJs.slice(modalStart, modalEnd);

  const keyListeners = [];
  let activeDialogOpen = false;
  const makeNode = (id, { focusables = [], offsetParent = {} } = {}) => {
    const classes = new Set();
    const attrs = {};
    const node = {
      id,
      offsetParent,
      isConnected: true,
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        contains: (c) => classes.has(c),
      },
      setAttribute: (k, v) => { attrs[k] = v; },
      focus() { doc.activeElement = node; },
      contains: (other) => other === node || focusables.includes(other),
      querySelectorAll: () => focusables,
    };
    return node;
  };
  const opener1 = makeNode("btnOpen1");
  const opener2 = makeNode("btnOpen2");
  const m1First = makeNode("m1First");
  const m1Hidden = makeNode("m1Hidden", { offsetParent: null });
  const m1Last = makeNode("m1Last");
  const m2First = makeNode("m2First");
  const modal1 = makeNode("modalAssignProject", { focusables: [m1Hidden, m1First, m1Last] });
  const modal2 = makeNode("modalAddDevice", { focusables: [m2First] });
  const nodes = { modalAssignProject: modal1, modalAddDevice: modal2 };
  const doc = {
    activeElement: opener1,
    getElementById: (id) => nodes[id] || null,
    querySelector: (sel) => (sel === "dialog[open]" && activeDialogOpen ? {} : null),
    addEventListener: (ev, fn) => { if (ev === "keydown") keyListeners.push(fn); },
  };
  const state = { isAddingDevice: false };
  const ctx = { document: doc, state };
  vm.runInNewContext(modalBlock, ctx);

  const fireKey = (key, shiftKey = false) => {
    let prevented = false;
    keyListeners.forEach((fn) => fn({ key, shiftKey, preventDefault: () => { prevented = true; } }));
    return prevented;
  };

  ctx.openModal("modalAssignProject");
  assert.equal(modal1.classList.contains("open"), true);
  assert.equal(doc.activeElement, m1First, "openModal must skip hidden focusables and focus first visible control");

  // Shift+Tab on first wraps to last; Tab on last wraps to first
  assert.equal(fireKey("Tab", true), true);
  assert.equal(doc.activeElement, m1Last);
  assert.equal(fireKey("Tab", false), true);
  assert.equal(doc.activeElement, m1First);

  // Nested modal stacks & restores opener2 on Escape
  doc.activeElement = opener2;
  ctx.openModal("modalAddDevice");
  assert.equal(modal2.classList.contains("open"), true);
  assert.equal(doc.activeElement, m2First);

  // Native <dialog open> suppresses custom Escape handler
  activeDialogOpen = true;
  assert.equal(fireKey("Escape"), false);
  assert.equal(modal2.classList.contains("open"), true);
  activeDialogOpen = false;

  // isAddingDevice guard blocks closing modalAddDevice
  state.isAddingDevice = true;
  fireKey("Escape");
  assert.equal(modal2.classList.contains("open"), true, "Escape must not close modalAddDevice while saving");
  state.isAddingDevice = false;

  // Close top modal -> focus returns to opener2, modal1 stays open
  assert.equal(fireKey("Escape"), true);
  assert.equal(modal2.classList.contains("open"), false);
  assert.equal(modal1.classList.contains("open"), true);
  assert.equal(doc.activeElement, opener2);

  // Close modal1 -> focus returns to opener1
  assert.equal(fireKey("Escape"), true);
  assert.equal(modal1.classList.contains("open"), false);
  assert.equal(doc.activeElement, opener1);
  console.log("✅ Semantic copy buttons, modal focus stack, Escape & Tab trap passed");
}

function testIndustrialBenchIdentity() {
  const html = read("web/index.html");
  const css = read("web/styles.css");
  const appJs = read("web/app.js");

  // 1. Live Login Status Card replaces fake SYNC 99.8% telemetry bars
  assert.doesNotMatch(html, /SYNC 99\.8%/, "web/index.html must not contain hardcoded SYNC 99.8%");
  assert.doesNotMatch(html, /telemetry-bars/, "web/index.html must not contain decorative telemetry-bars");
  assert.match(html, /<div[^>]*id="loginStatusCard"/, "Missing #loginStatusCard");
  assert.doesNotMatch(html, /<div[^>]*id="loginStatusCard"[^>]*aria-hidden=/, "#loginStatusCard must not set aria-hidden");
  assert.match(html, /<span[^>]*id="loginStatusBadge"[^>]*aria-live="polite"[^>]*>ĐANG KIỂM TRA\.\.\.<\/span>/, "Missing #loginStatusBadge with aria-live=polite");
  assert.match(html, /<div[^>]*id="loginStatusDetail"[^>]*class="telemetry-detail"/, "Missing #loginStatusDetail");

  // 2. CSS cleanup, tabular-nums, MAC grouping, calm row actions
  assert.doesNotMatch(css, /\.telemetry-bars/, "web/styles.css must remove unused .telemetry-bars rules");
  assert.match(css, /\.telemetry-detail\s*\{/, "Missing .telemetry-detail style");
  assert.match(css, /\.telemetry-sync\.is-online\s*\{/, "Missing .telemetry-sync.is-online style");
  assert.match(css, /\.telemetry-sync\.is-offline\s*\{/, "Missing .telemetry-sync.is-offline style");
  assert.match(css, /\.telemetry-sync\.is-warn\s*\{/, "Missing .telemetry-sync.is-warn style");
  const tabularMatch = css.match(/([^{}]+)\{[^}]*font-variant-numeric:\s*tabular-nums;/);
  assert.ok(tabularMatch, "Missing font-variant-numeric: tabular-nums; rule in web/styles.css");
  for (const sel of [".mono", ".kpi-val", ".kpi-value", "table", ".telemetry-stat-val", ".badge", ".role-pill"]) {
    assert.ok(tabularMatch[1].includes(sel), `tabular-nums rule missing selector ${sel}`);
  }
  assert.match(css, /\.mac-prefix\s*\{[^}]*color:\s*var\(--text-muted\);/, "Missing .mac-prefix muted token style");
  assert.match(css, /\.mac-tail\s*\{[^}]*color:\s*var\(--text-primary\);/, "Missing .mac-tail primary bold token style");
  assert.match(css, /\.row-actions-group\s+\.btn-outline\s*\{[^}]*border-color:\s*transparent;[^}]*background:\s*transparent;/, "Resting row outline action must lower chrome");
  assert.match(css, /tbody tr:hover\s+\.row-actions-group\s+\.btn-outline/, "Missing tr:hover restore selector for row outline actions");
  assert.match(css, /tbody tr:focus-within\s+\.row-actions-group\s+\.btn-outline/, "Missing tr:focus-within restore selector for row outline actions");
  assert.match(css, /\.row-actions-group\s+\.btn-outline:focus-visible/, "Missing :focus-visible restore selector for row outline actions");

  // 3. Deduplicated QA toolbar button (sidebar + KPI card only)
  const qaCalls = html.match(/openQaStatsModal\(\)/g) || [];
  assert.equal(qaCalls.length, 2, `Expected openQaStatsModal() exactly twice in web/index.html, got ${qaCalls.length}`);

  // 4. Runtime test formatMacDisplayHtml + renderDeviceTable preserves raw data-copy
  const macHelpers = appJs.match(/function normalizeMacKey\([\s\S]*?\n\}\s*\n\s*function formatMacDisplayHtml\([\s\S]*?\n\}/);
  assert.ok(macHelpers, "Missing normalizeMacKey / formatMacDisplayHtml in web/app.js");
  const ctx = {
    escapeHtml: (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
  };
  vm.runInNewContext(macHelpers[0], ctx);
  assert.equal(
    ctx.formatMacDisplayHtml("aabbcc112233"),
    '<span class="mac-prefix">AABBCC</span><span class="mac-tail">112233</span>'
  );
  assert.equal(
    ctx.formatMacDisplayHtml("aa:bb:cc:11:22:33"),
    '<span class="mac-prefix">AABBCC</span><span class="mac-tail">112233</span>'
  );
  assert.equal(ctx.formatMacDisplayHtml("<script>"), "&lt;script&gt;");

  const tblStart = appJs.indexOf("function renderDeviceTable(");
  const tblEnd = appJs.indexOf("\nfunction ", tblStart + 10);
  const tblSrc = appJs.slice(tblStart, tblEnd);
  assert.match(
    tblSrc,
    /data-copy="\$\{safeMac\}"[^>]*>MAC: \$\{formatMacDisplayHtml\(mac\)\}<\/button>/,
    "renderDeviceTable must keep full data-copy=${safeMac} while rendering grouped MAC HTML"
  );

  // 5. Runtime test fetchPublicSystemStatus live states
  const fnMatch = appJs.match(/async function fetchPublicSystemStatus\(\)\s*\{[\s\S]*?\n\}/);
  assert.ok(fnMatch, "Missing fetchPublicSystemStatus in web/app.js");
  const makeStatusEl = () => {
    const set = new Set();
    return {
      textContent: "",
      classList: {
        add: (...c) => c.forEach((x) => set.add(x)),
        remove: (...c) => c.forEach((x) => set.delete(x)),
        contains: (c) => set.has(c),
      },
    };
  };
  const badge = makeStatusEl();
  const detail = makeStatusEl();
  let mockRpc = async () => ({ status: "ok", kill_switch: { enabled: false } });
  let ksCalls = 0;
  const sCtx = {
    DEFAULT_SUPABASE_WEBHOOK: "https://example.invalid/rpc",
    DEFAULT_KILL_SWITCH_MSG: "Hệ thống đang tạm ngưng.",
    document: { getElementById: (id) => (id === "loginStatusBadge" ? badge : id === "loginStatusDetail" ? detail : null) },
    apiSupabaseRpc: () => mockRpc(),
    updateKillSwitchState: () => { ksCalls += 1; },
    formatKillSwitchMeta: (ks) => (ks.updated_at ? `Cập nhật lúc ${ks.updated_at}` : ""),
  };
  vm.runInNewContext(fnMatch[0], sCtx);

  return (async () => {
    await sCtx.fetchPublicSystemStatus();
    assert.equal(ksCalls, 1);
    assert.equal(badge.textContent, "HOẠT ĐỘNG");
    assert.equal(badge.classList.contains("is-online"), true);
    assert.equal(detail.textContent, "Hệ thống sẵn sàng nhận kết nối.");

    mockRpc = async () => ({ status: "ok", kill_switch: { enabled: true, message: "Bảo trì", updated_at: "2027-01-02T08:00:00Z" } });
    await sCtx.fetchPublicSystemStatus();
    assert.equal(badge.textContent, "ĐANG NGẮT PHÍCH CẮM");
    assert.equal(badge.classList.contains("is-offline"), true);
    assert.equal(badge.classList.contains("is-online"), false);
    assert.match(detail.textContent, /Bảo trì.*2027-01-02T08:00:00Z/);

    mockRpc = async () => { throw new Error("network down"); };
    await sCtx.fetchPublicSystemStatus();
    assert.equal(badge.textContent, "CHƯA KẾT NỐI");
    assert.equal(badge.classList.contains("is-warn"), true);
    assert.equal(badge.classList.contains("is-offline"), false);
    assert.equal(detail.textContent, "Chưa kết nối được máy chủ trạng thái. Vui lòng thử lại.");

    // Guard when elements are absent
    sCtx.document = { getElementById: () => null };
    mockRpc = async () => ({ status: "ok", kill_switch: { enabled: false } });
    await sCtx.fetchPublicSystemStatus();
    console.log("✅ Industrial bench identity (live login status, tabular-nums, MAC grouping, calm row actions) passed");
  })();
}

function testTask42ConsolidationAndHygiene() {
  const css = read("web/styles.css");
  const html = read("web/index.html");
  const rbacJs = read("web/rbac_users.js");
  const appJs = read("web/app.js");
  const otaJs = read("web/ota_tasks.js");
  const agentsMd = read("AGENTS.md");

  // Zero !important declarations in web/styles.css
  const importantMatches = css.match(/!important/g) || [];
  assert.equal(importantMatches.length, 0, `Expected 0 !important in web/styles.css, found ${importantMatches.length}`);

  // .device-note-chip has at most 1 display: declaration
  const chipMatch = css.match(/\.device-note-chip\s*\{([^}]*)\}/);
  assert.ok(chipMatch, "Missing .device-note-chip rule in web/styles.css");
  const chipDisplays = chipMatch[1].match(/\bdisplay\s*:/g) || [];
  assert.ok(chipDisplays.length <= 1, `.device-note-chip has duplicate display declarations (${chipDisplays.length})`);

  // Readability line length caps
  assert.match(css, /\.panel-desc\s*\{[^}]*max-width:\s*72ch;/, ".panel-desc must cap max-width: 72ch");
  assert.match(css, /\.inline-status-banner\s*\{[^}]*max-width:\s*72ch;/, ".inline-status-banner must cap max-width: 72ch");

  // Zero inline style attributes inside #usersPanelTokens
  const tokStart = html.indexOf('id="usersPanelTokens"');
  assert.ok(tokStart !== -1, "Missing #usersPanelTokens in web/index.html");
  const tokEnd = html.indexOf("<!-- Subtab", tokStart + 10);
  const nextSection = html.indexOf("</section>", tokStart + 10);
  const tokSliceEnd = tokEnd !== -1 && tokEnd < nextSection ? tokEnd : nextSection;
  assert.ok(tokSliceEnd > tokStart, "Could not bound #usersPanelTokens section");
  const tokBlock = html.slice(tokStart, tokSliceEnd);
  assert.doesNotMatch(tokBlock, /\bstyle="/, "#usersPanelTokens must not contain inline style attributes");

  // Zero harsh session revocation copy in web/
  for (const fname of fs.readdirSync(path.join(ROOT, "web"))) {
    if (!/\.(html|js|css)$/.test(fname)) continue;
    const src = read(`web/${fname}`);
    assert.doesNotMatch(src, /Đá phiên|Đá văng/, `Found outdated harsh copy in web/${fname}`);
  }

  // Password minimum lengths aligned to >= 8 (super_admin >= 10)
  assert.doesNotMatch(html, /minlength="6"|&ge;\s*6\s*ký tự/, "web/index.html must not contain minlength=6 or >= 6 chars labels");
  assert.doesNotMatch(rbacJs, /length\s*<\s*6|ít nhất 6 ký tự/, "web/rbac_users.js must not enforce 6-char minimum");

  // Supabase-path copy cleanup & idle task display
  assert.doesNotMatch(otaJs, /lên Google Sheet/, "web/ota_tasks.js must use Cloud wording on Supabase paths");
  assert.match(appJs, /task === "idle" \|\| task === "" \? "Chờ lệnh" : task/, "renderDeviceTable must display idle task as Chờ lệnh");

  // AGENTS.md stays strictly under 150 lines
  const agentLines = agentsMd.split(/\r?\n/).length;
  assert.ok(agentLines < 150, `AGENTS.md has ${agentLines} lines (must be < 150)`);
  console.log(`✅ Task 4.2 consolidation, zero !important, copy & AGENTS.md (${agentLines} lines) passed`);
}

testAllCssVarsDefined();
testSemanticHtmlAndFoldedMinorFixes();
testErrorToastsSetIsErrorFlag();
testButtonBusyHelpersAndNoSvgWipe();
testLanMonitorMobileLabelsAndA11y();
testWcagContrastAndSemanticStatusColors();
testResponsiveAndA11yCss();
testSemanticCopyButtonsAndModalFocusTrap();
await testIndustrialBenchIdentity();
testTask42ConsolidationAndHygiene();
