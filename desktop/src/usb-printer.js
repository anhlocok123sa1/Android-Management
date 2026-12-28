"use strict";

const cp = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const DEFAULT_PRINTER_NAME = "AiYin_D11";
const PRINTER_NAME_RE = /^[A-Za-z0-9_ .-]{1,64}$/;
const MAX_RAW_BYTES = 65536;
const DETECT_CACHE_TTL_MS = 30000;

const _detectCache = new Map();
const _detectInFlight = new Map();

const PS_DETECT_PRINTER_SCRIPT = [
  "$name = $env:SGL_PRINTER_NAME",
  "$exists = $null -ne (Get-Printer -Name $name -ErrorAction SilentlyContinue)",
  "if ($exists) { Write-Output 'PRINTER_EXISTS'; exit 0 }",
  "try {",
  "  $cnt = (Get-ItemProperty -Path 'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\usbprint\\Enum' -Name Count -ErrorAction Stop).Count",
  "  if ([int]$cnt -gt 0) { Write-Output 'USBPRINT_PRESENT'; exit 0 }",
  "} catch {}",
  "Write-Output 'NONE'",
].join("; ");

const PS_RAW_PRINT_SCRIPT = `
$ErrorActionPreference = 'Stop'
$printerName = $env:SGL_PRINTER_NAME
$rawFile = $env:SGL_RAW_FILE
$docName = $env:SGL_DOC_NAME

if ($null -eq (Get-Printer -Name $printerName -ErrorAction SilentlyContinue)) {
  $usbCnt = 0
  try {
    $usbCnt = [int](Get-ItemProperty -Path 'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\usbprint\\Enum' -Name Count -ErrorAction Stop).Count
  } catch {}
  if ($usbCnt -gt 0) {
    Add-Printer -Name $printerName -DriverName 'Generic / Text Only' -PortName 'USB001'
  } else {
    throw "Printer not found and no USB printer detected."
  }
}

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public static class SglRawPrinterHelper {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public class DOCINFO {
    [MarshalAs(UnmanagedType.LPWStr)] public string pDocName;
    [MarshalAs(UnmanagedType.LPWStr)] public string pOutputFile;
    [MarshalAs(UnmanagedType.LPWStr)] public string pDataType;
  }

  [DllImport("winspool.drv", EntryPoint = "OpenPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool OpenPrinter(string szPrinter, out IntPtr hPrinter, IntPtr pd);

  [DllImport("winspool.drv", SetLastError = true)]
  public static extern bool ClosePrinter(IntPtr hPrinter);

  [DllImport("winspool.drv", EntryPoint = "StartDocPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool StartDocPrinter(IntPtr hPrinter, int level, [In] DOCINFO di);

  [DllImport("winspool.drv", SetLastError = true)]
  public static extern bool EndDocPrinter(IntPtr hPrinter);

  [DllImport("winspool.drv", SetLastError = true)]
  public static extern bool StartPagePrinter(IntPtr hPrinter);

  [DllImport("winspool.drv", SetLastError = true)]
  public static extern bool EndPagePrinter(IntPtr hPrinter);

  [DllImport("winspool.drv", SetLastError = true)]
  public static extern bool WritePrinter(IntPtr hPrinter, byte[] pBytes, int dwCount, out int dwWritten);

  public static void SendBytes(string printerName, byte[] data, string docName) {
    IntPtr hPrinter = IntPtr.Zero;
    if (!OpenPrinter(printerName, out hPrinter, IntPtr.Zero)) {
      throw new InvalidOperationException("OpenPrinter failed with error " + Marshal.GetLastWin32Error());
    }
    try {
      DOCINFO di = new DOCINFO();
      di.pDocName = docName;
      di.pDataType = "RAW";
      if (!StartDocPrinter(hPrinter, 1, di)) {
        throw new InvalidOperationException("StartDocPrinter failed with error " + Marshal.GetLastWin32Error());
      }
      try {
        if (!StartPagePrinter(hPrinter)) {
          throw new InvalidOperationException("StartPagePrinter failed with error " + Marshal.GetLastWin32Error());
        }
        try {
          int written = 0;
          if (!WritePrinter(hPrinter, data, data.Length, out written) || written != data.Length) {
            throw new InvalidOperationException("WritePrinter failed with error " + Marshal.GetLastWin32Error());
          }
        } finally {
          EndPagePrinter(hPrinter);
        }
      } finally {
        EndDocPrinter(hPrinter);
      }
    } finally {
      ClosePrinter(hPrinter);
    }
  }
}
"@

$bytes = [System.IO.File]::ReadAllBytes($rawFile)
[SglRawPrinterHelper]::SendBytes($printerName, $bytes, $docName)
Write-Output 'PRINT_OK'
`.trim();

function isValidPrinterName(name) {
  return typeof name === "string" && PRINTER_NAME_RE.test(name);
}

function detectLocalUsbPrinter(options = {}) {
  const platform = options.platform || process.platform;
  const env = options.env || process.env;
  const printerName = String(options.printerName || env.SGL_PRINTER_NAME || DEFAULT_PRINTER_NAME).trim();
  const isMockedExec = Boolean(options.execFileSync);
  const execFileSync = options.execFileSync || cp.execFileSync;

  if (env.SGL_MOCK_PRINT === "1") {
    return { available: true, mode: "mock", printerName };
  }

  if (!isValidPrinterName(printerName)) {
    return { available: false, mode: "none", printerName };
  }

  const cacheKey = `${platform}:${printerName}`;
  if (!options.forceRefresh && !isMockedExec) {
    const cached = _detectCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }
  }

  let result = { available: false, mode: "none", printerName };
  try {
    if (platform === "win32") {
      const out = execFileSync(
        "powershell",
        ["-NoProfile", "-NonInteractive", "-Command", PS_DETECT_PRINTER_SCRIPT],
        {
          encoding: "utf8",
          windowsHide: true,
          timeout: 5000,
          env: { ...env, SGL_PRINTER_NAME: printerName },
        }
      );
      const trimmed = String(out || "").trim();
      if (trimmed.includes("PRINTER_EXISTS") || trimmed.includes("USBPRINT_PRESENT")) {
        result = { available: true, mode: "win32_spooler", printerName };
      }
    } else {
      execFileSync("lpstat", ["-p", printerName], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 4000,
        env,
      });
      result = { available: true, mode: "cups", printerName };
    }
  } catch (_) {
    result = { available: false, mode: "none", printerName };
  }

  if (!isMockedExec) {
    _detectCache.set(cacheKey, {
      expiresAt: Date.now() + DETECT_CACHE_TTL_MS,
      value: result,
    });
  }
  return result;
}

function detectLocalUsbPrinterAsync(options = {}) {
  const platform = options.platform || process.platform;
  const env = options.env || process.env;
  const printerName = String(options.printerName || env.SGL_PRINTER_NAME || DEFAULT_PRINTER_NAME).trim();
  const isMockedExec = Boolean(options.execFile);
  const execFileFn = options.execFile || cp.execFile;

  if (env.SGL_MOCK_PRINT === "1") {
    return Promise.resolve({ available: true, mode: "mock", printerName });
  }

  if (!isValidPrinterName(printerName)) {
    return Promise.resolve({ available: false, mode: "none", printerName });
  }

  const cacheKey = `${platform}:${printerName}`;
  if (!options.forceRefresh && !isMockedExec) {
    const cached = _detectCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return Promise.resolve(cached.value);
    }
    const inflight = _detectInFlight.get(cacheKey);
    if (inflight) return inflight;
  }

  const promise = new Promise((resolve) => {
    const done = (result) => {
      if (!isMockedExec) {
        _detectCache.set(cacheKey, {
          expiresAt: Date.now() + DETECT_CACHE_TTL_MS,
          value: result,
        });
      }
      resolve(result);
    };

    try {
      if (platform === "win32") {
        execFileFn(
          "powershell",
          ["-NoProfile", "-NonInteractive", "-Command", PS_DETECT_PRINTER_SCRIPT],
          {
            encoding: "utf8",
            windowsHide: true,
            timeout: 5000,
            env: { ...env, SGL_PRINTER_NAME: printerName },
          },
          (err, stdout) => {
            if (err) {
              done({ available: false, mode: "none", printerName });
              return;
            }
            const trimmed = String(stdout || "").trim();
            if (trimmed.includes("PRINTER_EXISTS") || trimmed.includes("USBPRINT_PRESENT")) {
              done({ available: true, mode: "win32_spooler", printerName });
            } else {
              done({ available: false, mode: "none", printerName });
            }
          }
        );
      } else {
        execFileFn(
          "lpstat",
          ["-p", printerName],
          {
            encoding: "utf8",
            timeout: 4000,
            env,
          },
          (err) => {
            if (err) {
              done({ available: false, mode: "none", printerName });
            } else {
              done({ available: true, mode: "cups", printerName });
            }
          }
        );
      }
    } catch (_) {
      done({ available: false, mode: "none", printerName });
    }
  }).finally(() => {
    if (!isMockedExec && _detectInFlight.get(cacheKey) === promise) {
      _detectInFlight.delete(cacheKey);
    }
  });

  if (!isMockedExec) {
    _detectInFlight.set(cacheKey, promise);
  }
  return promise;
}

function sendRawBytesToUsbPrinter(rawBytes, options = {}) {
  const platform = options.platform || process.platform;
  const env = options.env || process.env;
  const printerName = String(options.printerName || env.SGL_PRINTER_NAME || DEFAULT_PRINTER_NAME).trim();
  const safeDocName = String(options.docName || "SGL_Box_Label").replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 64) || "SGL_Box_Label";

  if (!Buffer.isBuffer(rawBytes) || rawBytes.length === 0 || rawBytes.length > MAX_RAW_BYTES) {
    return Promise.resolve({
      ok: false,
      message: "Dữ liệu raster in tem không hợp lệ (trống hoặc vượt quá 64KB).",
    });
  }
  if (!isValidPrinterName(printerName)) {
    return Promise.resolve({
      ok: false,
      message: `Tên máy in không hợp lệ: ${printerName}`,
    });
  }
  if (env.SGL_MOCK_PRINT === "1") {
    return Promise.resolve({
      ok: true,
      message: `[MOCK] Đã in tem giả lập (${rawBytes.length} bytes)`,
    });
  }

  if (platform === "win32") {
    const execFileFn = options.execFile || cp.execFile;
    const tmpFile = path.join(os.tmpdir(), `sgl-d11-${Date.now()}-${crypto.randomBytes(6).toString("hex")}.bin`);
    try {
      fs.writeFileSync(tmpFile, rawBytes);
    } catch (err) {
      return Promise.resolve({
        ok: false,
        message: `Không thể ghi file tạm để in USB: ${err.message}`,
      });
    }

    return new Promise((resolve) => {
      execFileFn(
        "powershell",
        ["-NoProfile", "-NonInteractive", "-Command", PS_RAW_PRINT_SCRIPT],
        {
          windowsHide: true,
          timeout: 15000,
          env: {
            ...env,
            SGL_PRINTER_NAME: printerName,
            SGL_RAW_FILE: tmpFile,
            SGL_DOC_NAME: safeDocName,
          },
        },
        (err, stdout, stderr) => {
          try {
            if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
          } catch (_) {
            // Bỏ qua lỗi xóa file tạm
          }
          if (err) {
            const detail = String(stderr || err.message || "Lỗi Windows Print Spooler").trim();
            resolve({ ok: false, message: `Lỗi khi gửi lệnh in USB (${printerName}): ${detail}` });
            return;
          }
          resolve({
            ok: true,
            message: `Đã gửi lệnh in USB thành công (${printerName}, ${rawBytes.length} bytes)`,
          });
        }
      );
    });
  }

  // macOS / Linux (CUPS raw print)
  const spawnFn = options.spawn || cp.spawn;
  return new Promise((resolve) => {
    let stderrBuf = "";
    let finished = false;
    const finish = (res) => {
      if (!finished) {
        finished = true;
        resolve(res);
      }
    };

    try {
      const proc = spawnFn("lp", ["-d", printerName, "-o", "raw"], {
        stdio: ["pipe", "ignore", "pipe"],
        env,
      });
      if (proc.stderr) {
        proc.stderr.on("data", (chunk) => {
          if (stderrBuf.length < 1024) stderrBuf += String(chunk);
        });
      }
      proc.on("error", (err) => {
        finish({ ok: false, message: `Không thể gọi CUPS lp: ${err.message}` });
      });
      proc.on("close", (code) => {
        if (code === 0) {
          finish({
            ok: true,
            message: `Đã gửi lệnh in CUPS thành công (${printerName}, ${rawBytes.length} bytes)`,
          });
        } else {
          finish({
            ok: false,
            message: `Lệnh in CUPS thất bại (mã ${code}): ${stderrBuf.trim() || "Kiểm tra tên máy in"}`,
          });
        }
      });
      if (proc.stdin) {
        proc.stdin.on("error", () => {});
        proc.stdin.end(rawBytes);
      }
    } catch (err) {
      finish({ ok: false, message: `Lỗi khởi tạo lệnh in CUPS: ${err.message}` });
    }
  });
}

function probeLegacyPythonServer(port = 8080, timeoutMs = 600) {
  return new Promise((resolve) => {
    const req = http.get(
      {
        hostname: "127.0.0.1",
        port,
        path: "/api/tunnel_info",
        timeout: timeoutMs,
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          resolve(null);
          return;
        }
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          if (body.length < 16384) body += chunk;
        });
        res.on("end", () => {
          try {
            const parsed = JSON.parse(body);
            resolve(parsed && typeof parsed === "object" ? parsed : null);
          } catch (_) {
            resolve(null);
          }
        });
      }
    );
    req.on("timeout", () => {
      req.destroy();
      resolve(null);
    });
    req.on("error", () => resolve(null));
  });
}

function forwardPostToLegacyServer(pathname, bodyObj, port = 8080, timeoutMs = 8000) {
  return new Promise((resolve) => {
    const payload = Buffer.from(JSON.stringify(bodyObj || {}), "utf8");
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port,
        path: pathname,
        method: "POST",
        timeout: timeoutMs,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Length": payload.length,
        },
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          if (body.length < 32768) body += chunk;
        });
        res.on("end", () => {
          try {
            const parsed = JSON.parse(body);
            resolve(parsed && typeof parsed === "object" ? parsed : null);
          } catch (_) {
            resolve(null);
          }
        });
      }
    );
    req.on("timeout", () => {
      req.destroy();
      resolve(null);
    });
    req.on("error", () => resolve(null));
    req.end(payload);
  });
}

async function handleDesktopPrintLabel(data, options = {}) {
  const env = options.env || process.env;
  const anydeskId = String((data && data.anydesk_id) || "").trim();
  const iotId = String((data && data.iot_id) || "").trim();
  if (!anydeskId) {
    return {
      ok: false,
      code: "INVALID_INPUT",
      message: "Thiếu AnyDesk ID để in nhãn",
    };
  }

  if (env.SGL_MOCK_PRINT === "1") {
    return {
      ok: true,
      message: `[MOCK] Đã in tem cho Box ${anydeskId} (IoT: ${iotId || "---"})`,
    };
  }

  const detectFn = options.usbDetector || detectLocalUsbPrinterAsync;
  const sendFn = options.sendRaw || sendRawBytesToUsbPrinter;
  const legacyProbeFn = options.legacyProbe || probeLegacyPythonServer;
  const legacyForwardFn = options.legacyForward || forwardPostToLegacyServer;

  const detected = await Promise.resolve(detectFn({ ...options, env }));
  const rasterB64 = String((data && data.raster_base64) || "").trim();

  if (detected && detected.available && rasterB64) {
    let rawBytes;
    try {
      rawBytes = Buffer.from(rasterB64, "base64");
    } catch (_) {
      rawBytes = Buffer.alloc(0);
    }
    if (rawBytes.length > 0 && rawBytes.length <= MAX_RAW_BYTES) {
      return sendFn(rawBytes, {
        ...options,
        env,
        printerName: detected.printerName || DEFAULT_PRINTER_NAME,
        docName: `BoxLabel_${anydeskId}_${iotId || "NA"}`,
      });
    }
  }

  const legacyInfo = await legacyProbeFn(8080, 600);
  if (legacyInfo && legacyInfo.status === "ok") {
    const fwd = await legacyForwardFn(
      "/api/print_label",
      {
        anydesk_id: anydeskId,
        iot_id: iotId,
        label_type: String((data && data.label_type) || "box_15x40"),
        auth_token: String((data && data.auth_token) || ""),
      },
      8080,
      10000
    );
    if (fwd && typeof fwd === "object") {
      return {
        ok: fwd.status === "ok",
        code: fwd.code || "",
        message: fwd.message || (fwd.status === "ok" ? "Đã in tem qua máy chủ USB cục bộ" : "Lỗi máy chủ USB cục bộ"),
      };
    }
  }

  return {
    ok: false,
    code: "NO_LOCAL_USB_PRINTER",
    message: "Máy tính này chưa cắm máy in USB cục bộ — tự động chuyển sang máy chủ in Cloud.",
  };
}

module.exports = {
  DEFAULT_PRINTER_NAME,
  isValidPrinterName,
  detectLocalUsbPrinter,
  detectLocalUsbPrinterAsync,
  sendRawBytesToUsbPrinter,
  probeLegacyPythonServer,
  forwardPostToLegacyServer,
  handleDesktopPrintLabel,
};
