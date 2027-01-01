import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/i, "$1")), "..");
const BRIDGE_CORE_PATH = path.join(ROOT, "desktop", "src", "bridge-core.js");
const LOCAL_BRIDGE_PATH = path.join(ROOT, "desktop", "src", "local-bridge.js");
const COMPAT_SERVER_PATH = path.join(ROOT, "desktop", "src", "compat-server.js");

function testSharedDesktopBridgeCore() {
  assert.equal(
    fs.existsSync(BRIDGE_CORE_PATH),
    true,
    "desktop/src/bridge-core.js must exist as the single shared Local Bridge core"
  );

  const core = require(BRIDGE_CORE_PATH);
  for (const fnName of [
    "createMemoryTokenStore",
    "mergeTokenSave",
    "readJsonBody",
    "hasProxyHeaders",
    "isLoopbackAddress",
    "isDirectLocalhostRequest",
    "executeOpenAnydeskAction",
    "executePrintLabelAction",
  ]) {
    assert.equal(typeof core[fnName], "function", `bridge-core.js must export function ${fnName}`);
  }

  const lbSrc = fs.readFileSync(LOCAL_BRIDGE_PATH, "utf8");
  const csSrc = fs.readFileSync(COMPAT_SERVER_PATH, "utf8");

  assert.match(lbSrc, /require\(["']\.\/bridge-core["']\)/, "local-bridge.js must import ./bridge-core");
  assert.match(csSrc, /require\(["']\.\/bridge-core["']\)/, "compat-server.js must import ./bridge-core");

  // Neither file should duplicate its own local function readJsonBody or PROXY_HEADERS array literal anymore
  assert.doesNotMatch(lbSrc, /function\s+readJsonBody\s*\(/, "local-bridge.js must not duplicate readJsonBody");
  assert.doesNotMatch(csSrc, /function\s+readJsonBody\s*\(/, "compat-server.js must not duplicate readJsonBody");
  assert.doesNotMatch(lbSrc, /function\s+mergeTokenSave\s*\(/, "local-bridge.js must not duplicate mergeTokenSave");
  assert.doesNotMatch(csSrc, /function\s+isDirectLocalhostRequest\s*\(/, "compat-server.js must not duplicate isDirectLocalhostRequest");

  // Re-exports on local-bridge.js & compat-server.js must preserve identity with bridge-core.js
  const lbMod = require(LOCAL_BRIDGE_PATH);
  const csMod = require(COMPAT_SERVER_PATH);
  assert.equal(lbMod.mergeTokenSave, core.mergeTokenSave);
  assert.equal(lbMod.createMemoryTokenStore, core.createMemoryTokenStore);
  assert.equal(csMod.isDirectLocalhostRequest, core.isDirectLocalhostRequest);

  console.log("✅ Shared desktop/src/bridge-core.js consolidation invariants passed");
}

async function testPythonWebServerSingleBridgeDetection() {
  // Spin up a temporary HTTP server mimicking Desktop compat-server /api/tunnel_info
  const srv = http.createServer((req, res) => {
    if (req.url && req.url.startsWith("/api/tunnel_info")) {
      const body = JSON.stringify({
        status: "ok",
        desktop_compat: true,
        tunnel_url: "https://demo-bridge.trycloudflare.com",
        cloud_synced: true,
      });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(body);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const port = srv.address().port;

  try {
    const pyCode = `
import json, sys
sys.path.insert(0, ${JSON.stringify(ROOT)})
import web_server
info = web_server.detect_active_local_bridge(port=${port}, timeout=1.0)
assert isinstance(info, dict) and info.get("status") == "ok" and info.get("desktop_compat") is True, f"Unexpected: {info}"
none_info = web_server.detect_active_local_bridge(port=9, timeout=0.2)
assert none_info is None, f"Expected None on closed port, got: {none_info}"
print("PY_BRIDGE_DETECT_OK")
`;
    if (process.platform === "win32") {
      const run = await new Promise((resolve, reject) => {
        const child = spawn("py", ["-c", pyCode], { cwd: ROOT, windowsHide: true });
        let stdout = "";
        let stderr = "";
        child.stdout.setEncoding("utf8");
        child.stderr.setEncoding("utf8");
        child.stdout.on("data", (c) => { stdout += c; });
        child.stderr.on("data", (c) => { stderr += c; });
        child.on("error", reject);
        child.on("close", (status) => resolve({ status, stdout, stderr }));
      });
      assert.equal(run.status, 0, `Python detect_active_local_bridge check failed:\n${run.stdout}\n${run.stderr}`);
      assert.match(run.stdout, /PY_BRIDGE_DETECT_OK/);
    }

    // Also verify web_server.py main() checks detect_active_local_bridge BEFORE starting cloudflared/print-queue
    const wsSrc = fs.readFileSync(path.join(ROOT, "web_server.py"), "utf8");
    const mainPart = wsSrc.split("def main():")[1] || "";
    const detectPos = mainPart.indexOf("detect_active_local_bridge");
    const bindPos = mainPart.indexOf("SGLThreadingTCPServer");
    const tunnelPos = mainPart.indexOf("start_cloudflared_tunnel");
    assert.ok(detectPos >= 0, "web_server.py main() must call detect_active_local_bridge()");
    assert.ok(detectPos < tunnelPos, "detect_active_local_bridge() must run before start_cloudflared_tunnel()");
    assert.ok(bindPos < tunnelPos, "TCP server bind must succeed before spawning cloudflared tunnel / queue workers");

    console.log("✅ Python web_server.py single-active-bridge detection & startup order checks passed");
  } finally {
    await new Promise((resolve) => srv.close(resolve));
  }
}

testSharedDesktopBridgeCore();
await testPythonWebServerSingleBridgeDetection();
