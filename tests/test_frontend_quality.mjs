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

testAllCssVarsDefined();
testSemanticHtmlAndFoldedMinorFixes();
testErrorToastsSetIsErrorFlag();
testButtonBusyHelpersAndNoSvgWipe();
testLanMonitorMobileLabelsAndA11y();
testWcagContrastAndSemanticStatusColors();
