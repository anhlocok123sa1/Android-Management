import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

export const WEB_APP_FILES = [
  "app.js",
  "ota_tasks.js",
  "qa_payroll.js",
  "rbac_users.js",
];

export function getWebAppPaths(rootDir) {
  return WEB_APP_FILES.map((file) => path.join(rootDir, "web", file));
}

export function readWebAppSource(rootDir) {
  return getWebAppPaths(rootDir)
    .map((filePath) => fs.readFileSync(filePath, "utf8"))
    .join("\n");
}

export function runWebAppInContext(rootDir, sandbox) {
  for (const file of WEB_APP_FILES) {
    const code = fs.readFileSync(path.join(rootDir, "web", file), "utf8");
    vm.runInContext(code, sandbox, { filename: file });
  }
}
