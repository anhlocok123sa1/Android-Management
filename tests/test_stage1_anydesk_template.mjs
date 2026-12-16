import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/i, "$1")), "..");
const SQL_PATH = path.join(ROOT, "backend", "supabase_schema.sql");
const CODE_GS_PATH = path.join(ROOT, "backend", "Code.gs");
const APP_JS_PATH = path.join(ROOT, "web", "app.js");
const INDEX_HTML_PATH = path.join(ROOT, "web", "index.html");

function loadFrontendSandbox() {
  const code = fs.readFileSync(APP_JS_PATH, "utf8");
  const elements = {};
  const makeEl = (id) => {
    if (!elements[id]) {
      const attrs = {};
      const classes = new Set();
      let focused = false;
      elements[id] = {
        id,
        value: "",
        textContent: "",
        innerHTML: "",
        href: "",
        disabled: false,
        hidden: false,
        open: false,
        checked: false,
        files: [],
        style: {},
        classList: {
          add: (...cs) => cs.forEach(c => classes.add(c)),
          remove: (...cs) => cs.forEach(c => classes.delete(c)),
          toggle: (c, force) => {
            if (force === undefined) {
              if (classes.has(c)) classes.delete(c);
              else classes.add(c);
            } else if (force) {
              classes.add(c);
            } else {
              classes.delete(c);
            }
          },
          contains: (c) => classes.has(c)
        },
        setAttribute: (k, v) => { attrs[k] = String(v); },
        getAttribute: (k) => (Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null),
        hasAttribute: (k) => Object.prototype.hasOwnProperty.call(attrs, k),
        removeAttribute: (k) => { delete attrs[k]; },
        focus: () => { focused = true; },
        isFocused: () => focused,
        click: () => {},
        appendChild: () => {},
        querySelector: () => null,
        querySelectorAll: () => []
      };
    }
    return elements[id];
  };

  const toasts = [];
  const localMap = {};
  const sessionMap = {};
  const storageApi = (map) => ({
    getItem: (k) => (Object.prototype.hasOwnProperty.call(map, k) ? map[k] : null),
    setItem: (k, v) => { map[k] = String(v); },
    removeItem: (k) => { delete map[k]; }
  });

  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval: () => {},
    URL,
    Blob,
    AbortController,
    window: {
      location: { search: "", hostname: "example.github.io", origin: "https://example.github.io", href: "" },
      matchMedia: () => ({ matches: false, addEventListener: () => {} }),
      addEventListener: () => {}
    },
    document: {
      hidden: false,
      querySelector: () => ({ content: "" }),
      querySelectorAll: () => [],
      getElementById: (id) => makeEl(id),
      addEventListener: () => {},
      documentElement: { style: {} },
      body: { classList: { toggle: () => {} } }
    },
    localStorage: storageApi(localMap),
    sessionStorage: storageApi(sessionMap),
    navigator: { userAgent: "node-test" }
  };

  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: "app.js" });
  sandbox.showToast = (msg, isError) => toasts.push({ msg, isError: !!isError });
  sandbox.DEFAULT_TEMPLATES = vm.runInContext("DEFAULT_TEMPLATES", sandbox);
  sandbox.STAGE1_ANYDESK_PERMS_CMD = vm.runInContext("STAGE1_ANYDESK_PERMS_CMD", sandbox);
  sandbox.STAGE1_ANYDESK_INIT_CMD = vm.runInContext("STAGE1_ANYDESK_INIT_CMD", sandbox);
  sandbox.state = vm.runInContext("state", sandbox);

  return { sandbox, elements, toasts, makeEl };
}

function loadCodeGsSandbox() {
  const code = fs.readFileSync(CODE_GS_PATH, "utf8");
  const sandbox = {
    console,
    Logger: { log: () => {} },
    UrlFetchApp: { fetch: () => ({ getResponseCode: () => 200, getContentText: () => "{}" }) },
    CacheService: { getScriptCache: () => ({ get: () => null, put: () => {} }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => "", setProperty: () => {} }) },
    Utilities: {
      DigestAlgorithm: { SHA_256: "SHA_256" },
      Charset: { UTF_8: "UTF_8" },
      computeDigest: (_alg, str) => Array.from(crypto.createHash("sha256").update(String(str), "utf8").digest())
    }
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: "Code.gs" });
  return sandbox;
}

function assertPassesSqlSafeSteps(stepsStr) {
  // Mirrors backend/supabase_schema.sql sgl_validate_safe_steps(steps_str TEXT)
  const dangerousRegexes = [
    /rm\s+-rf\s+\/(?![a-zA-Z0-9_])/i, // PostgreSQL 'rm\s+-rf\s+/\M' (end-of-word after '/')
    /rm\s+-rf\s+\/\b/i,               // Defensive JS check matching Code.gs validateSafeStepsJson
    /\bmkfs\b/i,
    /\bdd\s+if=/i,
    /\breboot\s+bootloader\b/i,
    /\/dev\/tcp\//i,
    /\bnc\s+-e\b/i,
    /\bncat\b/i
  ];
  for (const re of dangerousRegexes) {
    assert.ok(!re.test(stepsStr), `steps_json bị từ chối bởi regex an toàn: ${re}`);
  }
}

async function runTests() {
  const { sandbox, elements, toasts, makeEl } = loadFrontendSandbox();
  const gsSandbox = loadCodeGsSandbox();

  // 1. DEFAULT_TEMPLATES includes reinstall_stage1_anydesk with safe, AnyDesk-only steps
  const stage1Tpl = sandbox.DEFAULT_TEMPLATES.find(t => t.template_name === "reinstall_stage1_anydesk");
  assert.ok(stage1Tpl, "DEFAULT_TEMPLATES phải có reinstall_stage1_anydesk");
  const defaultSteps = JSON.parse(stage1Tpl.steps_json);
  assert.ok(Array.isArray(defaultSteps) && defaultSteps.length === 3, "Kịch bản mặc định gồm 3 bước shell_cmd");
  assert.ok(!stage1Tpl.steps_json.includes("report_field"), "Không ghi đè report_field (giữ nguyên software & project)");
  assert.ok(!/radiostation|ics_content_management|vnpt\.smartcomm\.radio/i.test(stage1Tpl.steps_json), "Không đụng tới app Radio/ICS");
  assert.equal(gsSandbox.validateSafeStepsJson(stage1Tpl.steps_json), null);
  assertPassesSqlSafeSteps(stage1Tpl.steps_json);

  // 2. mergeTemplatesWithDefaults appends missing defaults without overwriting Cloud templates
  const cloudCustom = {
    template_name: "deploy_radio_36",
    description: "Cloud custom version",
    steps_json: "[]"
  };
  const merged = sandbox.mergeTemplatesWithDefaults([cloudCustom]);
  const cloudEntry = merged.find(t => t.template_name === "deploy_radio_36");
  const addedDefault = merged.find(t => t.template_name === "reinstall_stage1_anydesk");
  assert.equal(cloudEntry.description, "Cloud custom version");
  assert.equal(cloudEntry._isBuiltInOnly, false);
  assert.ok(addedDefault, "Phải tự bổ sung reinstall_stage1_anydesk nếu Cloud chưa có");
  assert.equal(addedDefault._isBuiltInOnly, true);

  // 3. normalizeApkDownloadUrl handles Drive links, direct HTTPS, and rejects unsafe schemes
  assert.equal(
    sandbox.normalizeApkDownloadUrl("https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz12345/view?usp=sharing"),
    "https://drive.usercontent.google.com/download?id=1AbCdEfGhIjKlMnOpQrStUvWxYz12345&export=download&confirm=t"
  );
  assert.equal(
    sandbox.normalizeApkDownloadUrl("https://drive.google.com/uc?id=1AbCdEfGhIjKlMnOpQrStUvWxYz12345&export=download"),
    "https://drive.usercontent.google.com/download?id=1AbCdEfGhIjKlMnOpQrStUvWxYz12345&export=download&confirm=t"
  );
  assert.equal(
    sandbox.normalizeApkDownloadUrl("https://drive.google.com/open?id=1AbCdEfGhIjKlMnOpQrStUvWxYz12345"),
    "https://drive.usercontent.google.com/download?id=1AbCdEfGhIjKlMnOpQrStUvWxYz12345&export=download&confirm=t"
  );
  assert.equal(
    sandbox.normalizeApkDownloadUrl("https://cdn.example.com/apks/02_anydesk.apk"),
    "https://cdn.example.com/apks/02_anydesk.apk"
  );
  assert.equal(sandbox.normalizeApkDownloadUrl("javascript:alert(1)"), "");
  assert.equal(sandbox.normalizeApkDownloadUrl("file:///etc/passwd"), "");
  assert.equal(sandbox.normalizeApkDownloadUrl("not a url"), "");

  // 4. stripAnydeskIdentityLines strips device-specific identity & normalizes CRLF -> LF
  const sampleServiceConf = [
    "ad.anynet.id=999888777",
    "ad.anynet.cert=DUMMY_CERT_LINE",
    "ad.anynet.pkey=DUMMY_PKEY_LINE",
    "ad.anynet.alias=old-box",
    "ad.anynet.register=true",
    "ad.security.pwd_hash=synthetic_hash_abc",
    "ad.security.interactive_access=1"
  ].join("\r\n");
  const stripped = sandbox.stripAnydeskIdentityLines(sampleServiceConf);
  assert.ok(!stripped.includes("ad.anynet.id"));
  assert.ok(!stripped.includes("ad.anynet.cert"));
  assert.ok(!stripped.includes("ad.anynet.pkey"));
  assert.ok(!stripped.includes("ad.anynet.alias"));
  assert.ok(!stripped.includes("ad.anynet.register"));
  assert.ok(!stripped.includes("\r"));
  assert.equal(stripped, "ad.security.pwd_hash=synthetic_hash_abc\nad.security.interactive_access=1\n");

  // 5. buildStage1AnydeskSteps with APK URLs + synthetic anydesk_config files
  const fullStepsRaw = sandbox.buildStage1AnydeskSteps({
    anydeskUrl: "https://drive.google.com/file/d/1DummyAnyDeskFileId12345678901/view",
    adcontrolUrl: "https://cdn.example.com/03_adcontrol-aosp.apk",
    configFiles: {
      serviceConf: sampleServiceConf,
      systemConf: "ad.anynet.id=111222333\nad.security.permission_profiles._default.hash=synthetic_profile\n",
      userConf: "ad.ui.lang=vi\n",
      sharedPrefs: {
        "com.anydesk.anydeskandroid_preferences.xml": "<map><string name=\"incoming_cids\">1102591771,</string></map>"
      }
    }
  });

  const fullJson = JSON.stringify(fullStepsRaw, null, 2);
  const fullSteps = JSON.parse(fullJson);
  assert.equal(gsSandbox.validateSafeStepsJson(fullJson), null);
  assertPassesSqlSafeSteps(fullJson);

  assert.equal(fullSteps[0].action, "shell_cmd");
  assert.ok(fullSteps[0].params.cmd.includes("am force-stop com.anydesk.anydeskandroid"));
  assert.deepEqual(fullSteps[1], {
    action: "download_apk",
    params: {
      url: "https://drive.usercontent.google.com/download?id=1DummyAnyDeskFileId12345678901&export=download&confirm=t",
      save_as: "02_anydesk.apk"
    }
  });
  assert.deepEqual(fullSteps[2], { action: "install_apk", params: { file: "02_anydesk.apk" } });
  assert.deepEqual(fullSteps[3], {
    action: "download_apk",
    params: { url: "https://cdn.example.com/03_adcontrol-aosp.apk", save_as: "03_adcontrol-aosp.apk" }
  });
  assert.deepEqual(fullSteps[4], { action: "install_apk", params: { file: "03_adcontrol-aosp.apk" } });
  assert.ok(fullSteps[5].params.cmd.includes("PROJECT_MEDIA allow"));
  assert.ok(fullSteps[5].params.cmd.includes("enabled_accessibility_services"));
  assert.ok(fullSteps[6].params.cmd.includes("ad.anynet.id="));
  const restoreCmd = fullSteps[7].params.cmd;
  assert.ok(restoreCmd.includes("dec_b64"));
  assert.ok(restoreCmd.includes("grep -E '^ad\\.anynet\\.(id|cert|pkey|alias|register)'"));
  assert.ok(!restoreCmd.includes("rm -rf"), "Tuyệt đối không dùng rm -rf để tương thích validateSafeStepsJson");
  assert.ok(!restoreCmd.includes("999888777") && !restoreCmd.includes("DUMMY_CERT_LINE"), "ID/cert gốc phải bị lọc bỏ trước khi encode base64");
  // Verify base64 payload decodes cleanly to stripped config
  const b64Matches = [...restoreCmd.matchAll(/dec_b64 '([A-Za-z0-9+/=]+)' > "\$T\/([^"]+)"/g)];
  assert.equal(b64Matches.length, 4);
  const decodedService = Buffer.from(b64Matches[0][1], "base64").toString("utf8");
  assert.equal(decodedService, "ad.security.pwd_hash=synthetic_hash_abc\nad.security.interactive_access=1\n");
  const relaunchCmd = fullSteps[8].params.cmd;
  assert.ok(relaunchCmd.includes("rm -f /sdcard/SGL_Tasks/02_anydesk.apk /sdcard/SGL_Tasks/03_adcontrol-aosp.apk"));
  assert.ok(relaunchCmd.includes("monkey -p com.anydesk.anydeskandroid"));
  assert.ok(!fullJson.includes("report_field"));
  assert.ok(!/radiostation|ics_content_management|vnpt\.smartcomm\.radio/i.test(fullJson));

  // 6. Wizard DOM/handler integration tests
  sandbox.state.templates = sandbox.mergeTemplatesWithDefaults([]);
  sandbox.loadTemplateIntoBuilder("reinstall_stage1_anydesk");
  assert.equal(elements.stage1AnydeskWizard.open, true);
  assert.equal(elements.txtBuilderName.value, "reinstall_stage1_anydesk");

  // Invalid URL sets aria-invalid="true" and blocks JSON generation
  makeEl("txtStage1AnydeskUrl").value = "javascript:bad()";
  sandbox.applyStage1AnydeskWizard();
  assert.equal(makeEl("txtStage1AnydeskUrl").getAttribute("aria-invalid"), "true");
  assert.ok(makeEl("txtStage1AnydeskUrl").isFocused());

  // Valid file selection + valid URL updates builder fields
  makeEl("txtStage1AnydeskUrl").value = "https://cdn.example.com/02_anydesk.apk";
  makeEl("txtStage1AdcontrolUrl").value = "";
  await sandbox.handleStage1AnydeskFilesSelected([
    { name: "service.conf", size: 120, text: async () => sampleServiceConf },
    { name: "com.anydesk.anydeskandroid_preferences.xml", size: 80, text: async () => "<map/>" }
  ]);
  assert.ok(makeEl("lblStage1ConfigStatus").textContent.includes("service.conf"));
  assert.equal(makeEl("btnStage1ClearConfig").hidden, false);

  sandbox.applyStage1AnydeskWizard();
  assert.equal(makeEl("txtStage1AnydeskUrl").getAttribute("aria-invalid"), null);
  const generatedSteps = JSON.parse(makeEl("txtBuilderJson").value);
  assert.ok(generatedSteps.some(s => s.action === "download_apk" && s.params.save_as === "02_anydesk.apk"));
  assert.ok(generatedSteps.some(s => s.action === "shell_cmd" && s.params.cmd.includes("dec_b64")));

  sandbox.clearStage1AnydeskConfigFiles();
  assert.equal(makeEl("btnStage1ClearConfig").hidden, true);
  assert.ok(toasts.length >= 2);

  // Quick chip grant_anydesk_perms
  makeEl("txtBuilderJson").value = "[]";
  sandbox.addBuilderStep("grant_anydesk_perms");
  const chipSteps = JSON.parse(makeEl("txtBuilderJson").value);
  assert.equal(chipSteps.length, 1);
  assert.equal(chipSteps[0].params.cmd, sandbox.STAGE1_ANYDESK_PERMS_CMD);

  // 7. Backend SQL & GAS verification
  const sql = fs.readFileSync(SQL_PATH, "utf8");
  const sqlSeedMatch = sql.match(
    /INSERT INTO public\.templates\(template_name,\s*steps_json,\s*description,\s*created_by,\s*created_at\)\s*VALUES\s*\(\s*'reinstall_stage1_anydesk',\s*'([\s\S]*?)',\s*'GĐ1:[^']*',\s*'admin',[\s\S]*?\)\s*ON CONFLICT \(template_name\) DO NOTHING;/
  );
  assert.ok(sqlSeedMatch, "supabase_schema.sql phải có INSERT idempotent cho reinstall_stage1_anydesk");
  const sqlStepsJson = sqlSeedMatch[1].replace(/''/g, "'");
  assert.deepEqual(JSON.parse(sqlStepsJson), defaultSteps, "steps_json trong supabase_schema.sql phải khớp DEFAULT_TEMPLATES");

  const codeGs = fs.readFileSync(CODE_GS_PATH, "utf8");
  assert.ok(codeGs.includes('"reinstall_stage1_anydesk"'), "backend/Code.gs phải có template reinstall_stage1_anydesk");

  // 8. HTML accessibility & structure check
  const html = fs.readFileSync(INDEX_HTML_PATH, "utf8");
  assert.ok(html.includes('id="stage1AnydeskWizard"'), "web/index.html phải có #stage1AnydeskWizard");
  assert.ok(html.includes('for="txtStage1AnydeskUrl"'), "Phải có <label for='txtStage1AnydeskUrl'>");
  assert.ok(html.includes('for="txtStage1AdcontrolUrl"'), "Phải có <label for='txtStage1AdcontrolUrl'>");
  assert.ok(html.includes("addBuilderStep('grant_anydesk_perms')"), "Phải có nút thêm nhanh cấp quyền AnyDesk");
  const summaryMatch = html.match(/<summary[^>]*class="stage1-wizard-summary"[^>]*>([\s\S]*?)<\/summary>/);
  assert.ok(summaryMatch, "Phải có <summary class='stage1-wizard-summary'>");
  assert.ok(!/<h[1-6]\b/i.test(summaryMatch[1]), "Không đặt heading bên trong <summary>");

  console.log("✅ Stage 1 AnyDesk reinstall template & builder wizard tests passed");
}

runTests().catch(err => {
  console.error(err);
  process.exit(1);
});
