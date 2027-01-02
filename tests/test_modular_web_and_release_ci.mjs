import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/i, "$1")), "..");

function testSplitWebModules() {
  const appJs = fs.readFileSync(path.join(ROOT, "web", "app.js"), "utf8");
  for (const fn of ["openQuickDeployModal", "computeMonthlyQaStats", "loadApiTokensPanel"]) {
    assert.ok(!new RegExp(`function\\s+${fn}\\b`).test(appJs), `web/app.js must not still define ${fn}`);
  }

  for (const file of ["app.js", "ota_tasks.js", "qa_payroll.js", "rbac_users.js"]) {
    const code = fs.readFileSync(path.join(ROOT, "web", file), "utf8");
    assert.doesNotThrow(() => new vm.Script(code, { filename: file }), `${file} must parse cleanly`);
  }

  const html = fs.readFileSync(path.join(ROOT, "web", "index.html"), "utf8");
  const expectedOrder = [
    "d11_printer.js",
    "app.js",
    "ota_tasks.js",
    "qa_payroll.js",
    "rbac_users.js",
    "ai_assistant.js",
    "iot_serial.js",
  ];
  let prevIdx = -1;
  for (const name of expectedOrder) {
    const rx = new RegExp(`src="${name.replace(".", "\\.")}(?:\\?v=[^"]+)?"`);
    const idx = html.search(rx);
    assert.ok(idx > prevIdx, `Script order broken at ${name} (idx=${idx}, prev=${prevIdx})`);
    prevIdx = idx;
  }
  console.log("✅ Split web modules & index.html script order passed");
}

function testSupabaseMigrationsBaseline() {
  const migDir = path.join(ROOT, "supabase", "migrations");
  assert.ok(fs.existsSync(path.join(migDir, "README.md")), "Missing supabase/migrations/README.md");
  const baseline = "20270101044147_perf_heartbeat_fastpath_and_composite_delta_cursor.sql";
  assert.ok(fs.existsSync(path.join(migDir, baseline)), `Missing baseline migration ${baseline}`);

  const sqlFiles = fs.readdirSync(migDir).filter((f) => f.endsWith(".sql"));
  assert.ok(sqlFiles.length >= 1, "supabase/migrations must contain at least 1 .sql file");
  for (const f of sqlFiles) {
    assert.match(f, /^\d{14}_[a-z0-9_]+\.sql$/, `Invalid migration filename: ${f}`);
  }
  console.log("✅ Supabase migrations baseline conventions passed");
}

function testReleaseAndGhPagesWorkflows() {
  const buildYml = fs.readFileSync(path.join(ROOT, ".github", "workflows", "build-desktop.yml"), "utf8");
  assert.match(buildYml, /^\s{2}release-desktop:/m);
  assert.ok(buildYml.includes("startsWith(github.ref, 'refs/tags/desktop-v')"));
  assert.match(buildYml, /contents:\s*write/);
  assert.ok(buildYml.includes("gh release create"));
  assert.ok(buildYml.includes("GH_REPO: ${{ github.repository }}"), "release-desktop must pass GH_REPO so gh does not require local .git");
  assert.ok(buildYml.includes('--repo "$GH_REPO"'), "gh release commands must pass --repo");
  assert.ok(!/\bnpm install\b/.test(buildYml), "build-desktop.yml must use npm ci instead of npm install");
  assert.equal((buildYml.match(/\bnpm ci\b/g) || []).length, 2, "build-desktop.yml must run npm ci in both test and build jobs");
  assert.ok(buildYml.includes("SHA256SUMS.txt"), "build-desktop.yml must generate SHA256SUMS.txt");
  assert.ok(buildYml.includes("sha256sum * > SHA256SUMS.txt"), "build-desktop.yml must hash release assets into SHA256SUMS.txt");
  assert.ok(
    buildYml.indexOf("SHA256SUMS.txt") < buildYml.indexOf("gh release create"),
    "SHA256SUMS.txt must be generated before creating/uploading the GitHub Release"
  );

  const cronYml = fs.readFileSync(path.join(ROOT, ".github", "workflows", "sgl-cron-sync.yml"), "utf8");
  assert.ok(cronYml.includes("EVENT_NAME: ${{ github.event_name }}"), "sgl-cron-sync.yml must pass EVENT_NAME via env");
  assert.ok(cronYml.includes("INPUT_MODE: ${{ github.event.inputs.mode }}"), "sgl-cron-sync.yml must pass INPUT_MODE via env");
  assert.ok(cronYml.includes("EVENT_SCHEDULE: ${{ github.event.schedule }}"), "sgl-cron-sync.yml must pass EVENT_SCHEDULE via env");
  const cronRunIdx = cronYml.indexOf("run: |");
  assert.ok(cronRunIdx > -1, "sgl-cron-sync.yml must have a run block");
  const cronRunBlock = cronYml.slice(cronRunIdx);
  assert.ok(!cronRunBlock.includes("${{ github.event.inputs"), "sgl-cron-sync.yml must not interpolate github.event.inputs directly inside run:");
  assert.ok(!cronRunBlock.includes("${{ github.event_name"), "sgl-cron-sync.yml must not interpolate github.event_name directly inside run:");
  assert.ok(!cronRunBlock.includes("${{ github.event.schedule"), "sgl-cron-sync.yml must not interpolate github.event.schedule directly inside run:");

  const ciYml = fs.readFileSync(path.join(ROOT, ".github", "workflows", "ci.yml"), "utf8");
  assert.match(ciYml, /^\s{2}postgres-sql-integration:/m, "ci.yml must include postgres-sql-integration job");
  assert.ok(ciYml.includes("image: postgres:16"), "ci.yml postgres-sql-integration must use postgres:16");
  assert.ok(ciYml.includes("tests/test_postgres_live.sql"), "ci.yml must run tests/test_postgres_live.sql");
  assert.ok(fs.existsSync(path.join(ROOT, "tests", "test_postgres_live.sql")), "Missing tests/test_postgres_live.sql");

  const ghPagesYml = fs.readFileSync(path.join(ROOT, ".github", "workflows", "sync-gh-pages.yml"), "utf8");
  assert.ok(ghPagesYml.includes("DEPLOY_SHA"));
  assert.ok(ghPagesYml.includes("SHORT_SHA"));

  // Apply the exact cache-busting regex against web/index.html
  const html = fs.readFileSync(path.join(ROOT, "web", "index.html"), "utf8");
  const ver = "20270101-abcdef12";
  const stamped = html.replace(
    /\b(href|src)="(?!https?:\/\/|\/\/|data:)([^"?#]+\.(?:css|js))(?:\?v=[^"]*)?"/g,
    `$1="$2?v=${ver}"`
  );
  for (const asset of [
    "styles.css",
    "d11_printer.js",
    "app.js",
    "ota_tasks.js",
    "qa_payroll.js",
    "rbac_users.js",
    "ai_assistant.js",
    "iot_serial.js",
  ]) {
    assert.ok(stamped.includes(`${asset}?v=${ver}`), `Expected ${asset}?v=${ver} after cache-busting stamp`);
  }
  assert.ok(
    stamped.includes('href="https://fonts.googleapis.com/css2?'),
    "External Google Fonts URL must stay untouched"
  );
  console.log("✅ Release workflow & gh-pages cache-busting transform passed");
}

testSplitWebModules();
testSupabaseMigrationsBaseline();
testReleaseAndGhPagesWorkflows();
