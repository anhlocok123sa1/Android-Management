import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { getWebAppPaths, runWebAppInContext } from "./helpers/load_web_app.mjs";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/i, "$1")), "..");

const CODE_GS_PATH = path.join(ROOT, "backend", "Code.gs");
const SQL_PATH = path.join(ROOT, "backend", "supabase_schema.sql");
const TASK_EXECUTOR_PATH = path.join(ROOT, "android_agent", "app", "src", "main", "java", "com", "sgl", "autosetup", "TaskExecutor.java");
const BUILD_GRADLE_PATH = path.join(ROOT, "android_agent", "app", "build.gradle.kts");
const MANIFEST_PATH = path.join(ROOT, "android_agent", "app", "src", "main", "AndroidManifest.xml");
const NSC_PATH = path.join(ROOT, "android_agent", "app", "src", "main", "res", "xml", "network_security_config.xml");
const WEBHOOK_CLIENT_PATH = path.join(ROOT, "android_agent", "app", "src", "main", "java", "com", "sgl", "autosetup", "WebhookClient.java");
const CI_YML_PATH = path.join(ROOT, ".github", "workflows", "ci.yml");
const GITIGNORE_PATH = path.join(ROOT, ".gitignore");
const TOKEN_STORE_PATH = path.join(ROOT, "sgl_manager", "token_store.py");

function testNoCurlInsecureFlags() {
  const targets = [...getWebAppPaths(ROOT), CODE_GS_PATH, SQL_PATH, TASK_EXECUTOR_PATH];
  const badCurlPattern = /curl\b[^\n"']*(?:\s-k(?:\s|$|"|')|--insecure)/i;
  for (const filePath of targets) {
    const content = fs.readFileSync(filePath, "utf8");
    assert.ok(
      !badCurlPattern.test(content),
      `Phát hiện cờ không an toàn curl -k / --insecure trong ${path.relative(ROOT, filePath)}`
    );
  }
  const taskJava = fs.readFileSync(TASK_EXECUTOR_PATH, "utf8");
  assert.ok(!taskJava.includes("curlFallbackCmd"), "TaskExecutor không được còn root curl fallback");
  assert.ok(!taskJava.includes("/vendor/xbin/wget"), "TaskExecutor không được còn root wget fallback");
  console.log("✅ No curl -k / --insecure / root download fallback found");
}

function testOtaTemplatesStructuredHttpsAndSha256() {
  const expectedNames = ["deploy_radio_36", "deploy_vnpt_ics", "deploy_radio_166", "deploy_radio_20"];

  // Web DEFAULT_TEMPLATES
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
      getElementById: () => null,
      addEventListener: () => {},
      documentElement: { style: {} },
      body: { classList: { toggle: () => {} } }
    },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    navigator: { userAgent: "node-test" }
  };
  vm.createContext(sandbox);
  runWebAppInContext(ROOT, sandbox);

  // Verify normalizeApkDownloadUrl rejects http:// and accepts https://
  assert.equal(sandbox.normalizeApkDownloadUrl("http://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/view"), "");
  assert.equal(sandbox.normalizeApkDownloadUrl("http://example.com/app.apk"), "");
  assert.equal(
    sandbox.normalizeApkDownloadUrl("https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/view"),
    "https://drive.usercontent.google.com/download?id=1AbCdEfGhIjKlMnOpQrStUvWxYz&export=download&confirm=t"
  );

  const sha256Re = /^[0-9a-f]{64}$/;
  const webHashes = {};
  const defaultTemplates = vm.runInContext("DEFAULT_TEMPLATES", sandbox);
  for (const name of expectedNames) {
    const tpl = defaultTemplates.find((t) => t.template_name === name);
    assert.ok(tpl, `DEFAULT_TEMPLATES thiếu ${name}`);
    const steps = JSON.parse(tpl.steps_json);
    const dl = steps.find((s) => s.action === "download_apk");
    const inst = steps.find((s) => s.action === "install_apk");
    assert.ok(dl && dl.params && /^https:\/\//.test(dl.params.url), `${name} (web) phải dùng download_apk HTTPS`);
    assert.ok(typeof dl.params.sha256 === "string" && sha256Re.test(dl.params.sha256), `${name} (web) phải có sha256 64-hex thật`);
    webHashes[name] = dl.params.sha256;
    assert.ok(inst && inst.params && inst.params.file === dl.params.save_as, `${name} (web) phải có install_apk khớp save_as`);
    assert.equal(inst.params.sha256, dl.params.sha256, `${name} (web): install_apk.params.sha256 phải khớp download_apk.params.sha256`);
    if (name === "deploy_radio_166") {
      assert.equal(inst.params.allow_downgrade, true, "deploy_radio_166 phải bật allow_downgrade");
    }
  }

  // Verify buildStage1AnydeskSteps propagates sha256 to paired install_apk steps when non-empty
  const adHash = "a".repeat(64);
  const ctlHash = "b".repeat(64);
  const stage1Steps = sandbox.buildStage1AnydeskSteps({
    anydeskUrl: "https://example.com/02_anydesk.apk",
    adcontrolUrl: "https://example.com/03_adcontrol-aosp.apk",
    anydeskSha256: adHash,
    adcontrolSha256: ctlHash,
  });
  const adInst = stage1Steps.find((s) => s.action === "install_apk" && s.params.file === "02_anydesk.apk");
  const ctlInst = stage1Steps.find((s) => s.action === "install_apk" && s.params.file === "03_adcontrol-aosp.apk");
  assert.equal(adInst && adInst.params.sha256, adHash, "buildStage1AnydeskSteps phải truyền anydeskSha256 sang install_apk");
  assert.equal(ctlInst && ctlInst.params.sha256, ctlHash, "buildStage1AnydeskSteps phải truyền adcontrolSha256 sang install_apk");
  const stage1NoHash = sandbox.buildStage1AnydeskSteps({ anydeskUrl: "https://example.com/02_anydesk.apk" });
  const adInstNoHash = stage1NoHash.find((s) => s.action === "install_apk" && s.params.file === "02_anydesk.apk");
  assert.equal(Object.hasOwn(adInstNoHash.params, "sha256"), false, "buildStage1AnydeskSteps không gắn sha256 rỗng");

  // Verify backend/Code.gs defaultTemplates matches the same structured pattern & exact SHA-256
  const gsCode = fs.readFileSync(CODE_GS_PATH, "utf8");
  for (const name of expectedNames) {
    const rx = new RegExp(`"${name}",\\s*JSON\\.stringify\\(([\\s\\S]*?), null, 2\\)`);
    const m = gsCode.match(rx);
    assert.ok(m, `Code.gs thiếu template ${name}`);
    const steps = JSON.parse(m[1]);
    const dl = steps.find((s) => s.action === "download_apk");
    const inst = steps.find((s) => s.action === "install_apk");
    assert.ok(dl && dl.params && /^https:\/\//.test(dl.params.url), `${name} (Code.gs) phải dùng download_apk HTTPS`);
    assert.ok(typeof dl.params.sha256 === "string" && sha256Re.test(dl.params.sha256), `${name} (Code.gs) phải có sha256 64-hex thật`);
    assert.equal(dl.params.sha256, webHashes[name], `${name}: sha256 trong Code.gs phải khớp web/app.js`);
    assert.ok(inst && inst.params && inst.params.file === dl.params.save_as, `${name} (Code.gs) phải có install_apk khớp save_as`);
    assert.equal(inst.params.sha256, dl.params.sha256, `${name} (Code.gs): install_apk.params.sha256 phải khớp download_apk.params.sha256`);
    if (name === "deploy_radio_166") {
      assert.equal(inst.params.allow_downgrade, true, "deploy_radio_166 (Code.gs) phải bật allow_downgrade");
    }
  }

  console.log("✅ OTA templates use structured HTTPS download_apk + sha256 + install_apk");
}

function testAndroidHardeningFiles() {
  const gradle = fs.readFileSync(BUILD_GRADLE_PATH, "utf8");
  assert.ok(!gradle.includes('signingConfigs.getByName("debug")'), "build.gradle.kts không được ký release bằng debug key");
  assert.match(gradle, /sgl\.requireReleaseSigning/);

  const manifest = fs.readFileSync(MANIFEST_PATH, "utf8");
  assert.match(manifest, /android:usesCleartextTraffic="false"/);
  assert.match(manifest, /android:networkSecurityConfig="@xml\/network_security_config"/);

  const nsc = fs.readFileSync(NSC_PATH, "utf8");
  assert.match(nsc, /<base-config\s+cleartextTrafficPermitted="false">/);
  for (const host of ["192.168.8.1", "clients3.google.com", "connectivitycheck.gstatic.com", "www.google.com"]) {
    assert.ok(nsc.includes(`>${host}</domain>`), `network_security_config.xml thiếu host hợp lệ ${host}`);
  }

  const webhookJava = fs.readFileSync(WEBHOOK_CLIENT_PATH, "utf8");
  assert.match(webhookJava, /\.followSslRedirects\(false\)/);

  const gitignore = fs.readFileSync(GITIGNORE_PATH, "utf8");
  for (const pat of ["*.jks", "*.keystore", "keystore.properties"]) {
    assert.ok(gitignore.includes(pat), `.gitignore thiếu ${pat}`);
  }

  assert.ok(fs.existsSync(TOKEN_STORE_PATH), "Thiếu sgl_manager/token_store.py");
  const ciYml = fs.readFileSync(CI_YML_PATH, "utf8");
  for (const job of ["node-and-sql-tests:", "python-tests:", "android-agent:", "app-release-unsigned.apk"]) {
    assert.ok(ciYml.includes(job), `ci.yml thiếu ${job}`);
  }

  console.log("✅ Android signing, cleartext config, redirect safety, gitignore & CI checks passed");
}

testNoCurlInsecureFlags();
testOtaTemplatesStructuredHttpsAndSha256();
testAndroidHardeningFiles();
