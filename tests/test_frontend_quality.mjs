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
    "Tiến trình",
    "Thao tác nhanh",
    "Thứ tự",
    "Giờ in",
    "Kết quả",
  ]) {
    assert.ok(py.includes(`setAttribute("data-label", "${label}")`), `Missing data-label "${label}" in lan_monitor.py`);
  }
  console.log("✅ LAN Monitor mobile data-label, focus-visible & reduced-motion passed");
}

testAllCssVarsDefined();
testSemanticHtmlAndFoldedMinorFixes();
testErrorToastsSetIsErrorFlag();
testButtonBusyHelpersAndNoSvgWipe();
testLanMonitorMobileLabelsAndA11y();
