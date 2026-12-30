// ============================================================================
// SGL SMART BROADCAST — AIYIN D11S BROWSER PRINT ENGINE
// Hỗ trợ vẽ tem 15x40mm (96x320px), mã vạch Code 128, đóng gói raster ESC/POS
// và truyền qua Web Serial (Bluetooth COM) hoặc Web Bluetooth (BLE GATT).
// ============================================================================
(function (root) {
  "use strict";

  const LABEL_WIDTH_PX = 96;
  const LABEL_LENGTH_PX = 320;

  const BLE_PRIORITY_SERVICES = [
    "0000ff00-0000-1000-8000-00805f9b34fb",
    "000018f0-0000-1000-8000-00805f9b34fb",
    "e7810a71-73ae-499d-8c15-faa9aef0c3f2",
    "49535343-fe7d-4ae5-8fa9-9fafd205e455"
  ];

  const BLE_OPTIONAL_SERVICES = [
    ...BLE_PRIORITY_SERVICES,
    "0000ae30-0000-1000-8000-00805f9b34fb",
    "0000ae00-0000-1000-8000-00805f9b34fb",
    "0000ffe0-0000-1000-8000-00805f9b34fb"
  ];

  // Bảng 107 mẫu độ rộng vạch/khoảng trống chuẩn ISO/IEC 15417 (Code 128)
  const CODE128_PATTERNS = [
    "212222", "222122", "222221", "121223", "121322", "131222", "122213", "122312", "132212", "221213",
    "221312", "231212", "112232", "122132", "122231", "113222", "123122", "123221", "223211", "221132",
    "221231", "213212", "223112", "312131", "311222", "321122", "321221", "312212", "322112", "322211",
    "212123", "212321", "232121", "111323", "131123", "131321", "112313", "132113", "132311", "211313",
    "231113", "231311", "112133", "112331", "132131", "113123", "113321", "133121", "313121", "211331",
    "231131", "213113", "213311", "213131", "311123", "311321", "331121", "312113", "312311", "332111",
    "314111", "221411", "431111", "111224", "111422", "121124", "121421", "141122", "141221", "112214",
    "112412", "122114", "122411", "142112", "142211", "241211", "221114", "413111", "241112", "134111",
    "111242", "121142", "121241", "114212", "124112", "124211", "411212", "421112", "421211", "212141",
    "214121", "412121", "111143", "111341", "131141", "114113", "114311", "411113", "411311", "113141",
    "114131", "311141", "411131", "211412", "211214", "211232", "2331112"
  ];

  let transportType = "";
  let serialPort = null;
  let serialDisconnectHandler = null;
  let bleDevice = null;
  let bleWriteChar = null;
  let bleDisconnectHandler = null;
  let userDisconnectCb = null;
  let printQueuePromise = Promise.resolve();

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function isSerialSupported() {
    return typeof navigator !== "undefined" && !!navigator.serial && typeof navigator.serial.requestPort === "function";
  }

  function isBleSupported() {
    return typeof navigator !== "undefined" && !!navigator.bluetooth && typeof navigator.bluetooth.requestDevice === "function";
  }

  function countLeadingDigits(str, idx) {
    let count = 0;
    while (idx + count < str.length) {
      const ch = str.charCodeAt(idx + count);
      if (ch < 48 || ch > 57) break;
      count++;
    }
    return count;
  }

  function sanitizeCode128Text(rawText) {
    const str = String(rawText == null ? "" : rawText);
    let out = "";
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      if (code >= 32 && code <= 126) {
        out += str[i];
      }
    }
    return out || "000000000";
  }

  /**
   * Mã hóa chuỗi ký tự thành dãy bit (1 = vạch đen, 0 = khoảng trắng) theo chuẩn Code 128 (tự chuyển Code B/C).
   */
  function encodeCode128(rawText) {
    const text = sanitizeCode128Text(rawText);
    const codes = [];

    const initialDigits = countLeadingDigits(text, 0);
    let mode = (initialDigits === 2 && text.length === 2) || initialDigits >= 4 ? "C" : "B";
    codes.push(mode === "C" ? 105 : 104);

    let i = 0;
    while (i < text.length) {
      if (mode === "C") {
        const dCount = countLeadingDigits(text, i);
        if (dCount >= 2) {
          codes.push(parseInt(text.slice(i, i + 2), 10));
          i += 2;
        } else {
          codes.push(100); // Switch to Code B
          mode = "B";
        }
      } else {
        const dCount = countLeadingDigits(text, i);
        const atEnd = i + dCount === text.length;
        if (dCount >= 6 || (atEnd && dCount >= 4 && dCount % 2 === 0)) {
          codes.push(99); // Switch to Code C
          mode = "C";
        } else {
          codes.push(text.charCodeAt(i) - 32);
          i += 1;
        }
      }
    }

    let checksum = codes[0];
    for (let idx = 1; idx < codes.length; idx++) {
      checksum += idx * codes[idx];
    }
    codes.push(checksum % 103);
    codes.push(106); // Stop

    const modules = [];
    for (let c = 0; c < codes.length; c++) {
      const pattern = CODE128_PATTERNS[codes[c]];
      for (let p = 0; p < pattern.length; p++) {
        const width = parseInt(pattern[p], 10);
        const bit = p % 2 === 0 ? 1 : 0;
        for (let w = 0; w < width; w++) {
          modules.push(bit);
        }
      }
    }

    return {
      text,
      codes,
      modules,
      totalModules: modules.length,
      bars: modules.join("")
    };
  }

  /**
   * Xoay ảnh xám 320x96 (-90 độ theo chiều kim đồng hồ -> 96x320) và đóng gói giao thức AiYin D11S.
   * Khớp tuyệt đối từng byte với sgl_manager/printer_engine.py.
   */
  function packGrayscaleToD11Raster(grayPixels, srcW = LABEL_LENGTH_PX, srcH = LABEL_WIDTH_PX, density = 3) {
    if (srcW !== LABEL_LENGTH_PX || srcH !== LABEL_WIDTH_PX) {
      throw new Error(`Kích thước ảnh tem phải là ${LABEL_LENGTH_PX}x${LABEL_WIDTH_PX}, hiện tại là ${srcW}x${srcH}`);
    }
    if (!grayPixels || grayPixels.length < srcW * srcH) {
      throw new Error("Dữ liệu điểm ảnh không đủ kích thước 320x96");
    }

    const d = Math.max(1, Math.min(5, Math.round(Number(density) || 3)));
    const rowBytesCount = LABEL_WIDTH_PX / 8; // 12 bytes
    const outW = LABEL_WIDTH_PX;  // 96
    const outH = LABEL_LENGTH_PX; // 320

    const header = [
      0x10, 0xff, 0x10, 0x00, d,      // Density (1..5)
      0x10, 0xff, 0x84, 0x00,         // Paper type: Gap label
      0x00, 0x00,                     // Wake-up
      0x10, 0xff, 0xfe, 0x01,         // AiYin Enable
      0x1d, 0x76, 0x30, 0x00,         // GS v 0
      rowBytesCount, 0x00,            // xL = 12, xH = 0
      outH & 0xff, (outH >> 8) & 0xff // yL = 64, yH = 1 (320)
    ];
    const footer = [
      0x1d, 0x0c,                     // Form feed
      0x10, 0xff, 0xfe, 0x45          // AiYin Stop
    ];

    const totalLen = header.length + outH * rowBytesCount + footer.length; // 3869 bytes
    const out = new Uint8Array(totalLen);
    out.set(header, 0);

    let offset = header.length;
    for (let outY = 0; outY < outH; outY++) {
      for (let outX = 0; outX < outW; outX++) {
        // Pillow rotate(-90, expand=True): out(x, y) lấy từ src(y, srcH - 1 - x)
        const srcX = outY;
        const srcY = srcH - 1 - outX;
        const px = grayPixels[srcY * srcW + srcX];
        if (px < 128) {
          out[offset + (outX >> 3)] |= 1 << (7 - (outX & 7));
        }
      }
      offset += rowBytesCount;
    }

    out.set(footer, offset);
    return out;
  }

  function createLabelCanvas() {
    if (typeof document === "undefined" || typeof document.createElement !== "function") {
      throw new Error("Môi trường hiện tại không hỗ trợ HTML5 Canvas để vẽ tem.");
    }
    const canvas = document.createElement("canvas");
    canvas.width = LABEL_LENGTH_PX;
    canvas.height = LABEL_WIDTH_PX;
    const ctx = canvas.getContext("2d", { willReadFrequently: true }) || canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Không thể khởi tạo Canvas 2D context.");
    }
    ctx.fillStyle = "#FFFFFF";
    ctx.fillRect(0, 0, LABEL_LENGTH_PX, LABEL_WIDTH_PX);
    return { canvas, ctx };
  }

  function canvasToGrayscale(ctx) {
    const imgData = ctx.getImageData(0, 0, LABEL_LENGTH_PX, LABEL_WIDTH_PX).data;
    const gray = new Uint8Array(LABEL_LENGTH_PX * LABEL_WIDTH_PX);
    for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
      // Độ sáng chuẩn BT.601 tương đồng Pillow .convert("L")
      gray[i] = Math.round(0.299 * imgData[p] + 0.587 * imgData[p + 1] + 0.114 * imgData[p + 2]);
    }
    return gray;
  }

  function drawCode128OnCanvas(ctx, modules, startX, startY, modulePx, barHeight) {
    ctx.fillStyle = "#000000";
    let runStart = -1;
    for (let i = 0; i <= modules.length; i++) {
      const bit = i < modules.length ? modules[i] : 0;
      if (bit === 1 && runStart === -1) {
        runStart = i;
      } else if (bit === 0 && runStart !== -1) {
        ctx.fillRect(startX + runStart * modulePx, startY, (i - runStart) * modulePx, barHeight);
        runStart = -1;
      }
    }
  }

  function renderLabel15x40Grayscale(anydeskId, iotId) {
    const { ctx } = createLabelCanvas();
    const anydeskClean = String(anydeskId || "").replace(/\s+/g, "").trim() || "000000000";
    let iotClean = String(iotId || "").trim();
    if (!iotClean || iotClean === "-") iotClean = "---";

    const encoded = encodeCode128(anydeskClean);
    const modulePx = encoded.totalModules * 2 <= 212 ? 2 : 1;
    const bcWidth = encoded.totalModules * modulePx;
    const bcX = 4;
    const bcY = 6;
    const barHeight = 46;

    drawCode128OnCanvas(ctx, encoded.modules, bcX, bcY, modulePx, barHeight);

    // Chữ AnyDesk ID ngay dưới mã vạch
    ctx.fillStyle = "#000000";
    ctx.font = '700 20px Arial, "Segoe UI", Tahoma, sans-serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    const adWidth = ctx.measureText(anydeskClean).width;
    const minAdCenter = Math.ceil(adWidth / 2) + 2;
    const adX = Math.max(minAdCenter, Math.round(bcX + bcWidth / 2));
    const adY = bcY + barHeight + 4;
    ctx.fillText(anydeskClean, adX, adY);

    // Mã IoT bên phải mã vạch, tự co cỡ chữ từ 34px xuống 16px trong vùng an toàn
    const gap = 8;
    const iotX = bcX + bcWidth + gap;
    const maxSafeX = 286;
    const availW = Math.max(24, maxSafeX - iotX);
    let chosenSz = 34;
    for (let sz = 34; sz >= 16; sz -= 2) {
      ctx.font = `700 ${sz}px Arial, "Segoe UI", Tahoma, sans-serif`;
      const tw = ctx.measureText(iotClean).width;
      chosenSz = sz;
      if (tw <= availW) break;
    }

    ctx.font = `700 ${chosenSz}px Arial, "Segoe UI", Tahoma, sans-serif`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(iotClean, iotX, Math.round(LABEL_WIDTH_PX / 2), availW);

    return canvasToGrayscale(ctx);
  }

  function renderAnydeskTextLabel15x40Grayscale(anydeskId) {
    const { ctx } = createLabelCanvas();
    const anydeskClean = String(anydeskId || "").replace(/\s+/g, "").trim() || "000000000";

    const maxW = 276;
    const maxH = 82;
    let chosenSz = 24;
    for (let sz = 56; sz >= 18; sz -= 2) {
      ctx.font = `700 ${sz}px Arial, "Segoe UI", Tahoma, sans-serif`;
      const m = ctx.measureText(anydeskClean);
      const tw = m.width;
      const th = (m.actualBoundingBoxAscent !== undefined && m.actualBoundingBoxDescent !== undefined)
        ? (m.actualBoundingBoxAscent + m.actualBoundingBoxDescent)
        : (sz * 0.85);
      chosenSz = sz;
      if (tw <= maxW && th <= maxH) break;
    }

    ctx.fillStyle = "#000000";
    ctx.font = `700 ${chosenSz}px Arial, "Segoe UI", Tahoma, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(anydeskClean, 6 + Math.round(maxW / 2), Math.round(LABEL_WIDTH_PX / 2), maxW);

    return canvasToGrayscale(ctx);
  }

  function renderAnydeskBarcodeLabel15x40Grayscale(anydeskId) {
    const { ctx } = createLabelCanvas();
    const anydeskClean = String(anydeskId || "").replace(/\s+/g, "").trim() || "000000000";
    const encoded = encodeCode128(anydeskClean);

    const safeLeft = 6;
    const safeWidth = 280;
    const modulePx = encoded.totalModules * 2 <= 256 ? 2 : 1;
    const bcWidth = encoded.totalModules * modulePx;
    const bcX = safeLeft + Math.floor((safeWidth - bcWidth) / 2);
    const bcY = 6;
    const barHeight = 52;

    drawCode128OnCanvas(ctx, encoded.modules, bcX, bcY, modulePx, barHeight);

    let chosenSz = 16;
    for (let sz = 24; sz >= 16; sz -= 2) {
      ctx.font = `700 ${sz}px Arial, "Segoe UI", Tahoma, sans-serif`;
      chosenSz = sz;
      if (ctx.measureText(anydeskClean).width <= safeWidth) break;
    }

    ctx.fillStyle = "#000000";
    ctx.font = `700 ${chosenSz}px Arial, "Segoe UI", Tahoma, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.fillText(anydeskClean, safeLeft + Math.round(safeWidth / 2), bcY + barHeight + 6, safeWidth);

    return canvasToGrayscale(ctx);
  }

  function formatIotBarcodeCaption(iotClean) {
    const s = String(iotClean || "").trim();
    if (!s) return "IoT: 00000";
    return /^iot(?:\b|[-_])/i.test(s) ? s : `IoT: ${s}`;
  }

  function renderIotBarcodeLabel15x40Grayscale(iotId) {
    const { ctx } = createLabelCanvas();
    const iotClean = String(iotId || "").trim() || "00000";
    const encoded = encodeCode128(iotClean);

    const safeLeft = 6;
    const safeWidth = 280;
    const modulePx = encoded.totalModules * 3 <= 240
      ? 3
      : (encoded.totalModules * 2 <= 256 ? 2 : 1);
    const bcWidth = encoded.totalModules * modulePx;
    const bcX = safeLeft + Math.floor((safeWidth - bcWidth) / 2);
    const bcY = 6;
    const barHeight = 52;

    drawCode128OnCanvas(ctx, encoded.modules, bcX, bcY, modulePx, barHeight);

    const caption = formatIotBarcodeCaption(iotClean);
    let chosenSz = 16;
    for (let sz = 24; sz >= 16; sz -= 2) {
      ctx.font = `700 ${sz}px Arial, "Segoe UI", Tahoma, sans-serif`;
      chosenSz = sz;
      if (ctx.measureText(caption).width <= safeWidth) break;
    }

    ctx.fillStyle = "#000000";
    ctx.font = `700 ${chosenSz}px Arial, "Segoe UI", Tahoma, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.fillText(caption, safeLeft + Math.round(safeWidth / 2), bcY + barHeight + 6, safeWidth);

    return canvasToGrayscale(ctx);
  }

  function buildLabelPayload(anydeskId, iotId, options = {}) {
    const labelType = options.labelType === "anydesk_only"
      ? "anydesk_only"
      : (options.labelType === "anydesk_barcode"
        ? "anydesk_barcode"
        : (options.labelType === "iot_barcode" ? "iot_barcode" : "box_15x40"));
    const density = options.density == null ? 3 : options.density;
    const gray = labelType === "anydesk_only"
      ? renderAnydeskTextLabel15x40Grayscale(anydeskId)
      : (labelType === "anydesk_barcode"
        ? renderAnydeskBarcodeLabel15x40Grayscale(anydeskId)
        : (labelType === "iot_barcode"
          ? renderIotBarcodeLabel15x40Grayscale(iotId || anydeskId)
          : renderLabel15x40Grayscale(anydeskId, iotId)));
    return packGrayscaleToD11Raster(gray, LABEL_LENGTH_PX, LABEL_WIDTH_PX, density);
  }

  function clearInternalHandles(notifyUnexpected, reason) {
    const prevCb = userDisconnectCb;

    if (serialPort && serialDisconnectHandler && typeof serialPort.removeEventListener === "function") {
      try {
        serialPort.removeEventListener("disconnect", serialDisconnectHandler);
      } catch (_) {}
    }
    if (bleDevice && bleDisconnectHandler && typeof bleDevice.removeEventListener === "function") {
      try {
        bleDevice.removeEventListener("gattserverdisconnected", bleDisconnectHandler);
      } catch (_) {}
    }

    transportType = "";
    serialPort = null;
    serialDisconnectHandler = null;
    bleDevice = null;
    bleWriteChar = null;
    bleDisconnectHandler = null;

    if (notifyUnexpected && typeof prevCb === "function") {
      userDisconnectCb = null;
      try {
        prevCb(reason || "Mất kết nối máy in Bluetooth.");
      } catch (_) {}
    }
  }

  async function disconnect() {
    userDisconnectCb = null;
    const prevSerial = serialPort;
    const prevBle = bleDevice;
    clearInternalHandles(false, "");

    if (prevSerial) {
      try {
        if (typeof prevSerial.close === "function") {
          await prevSerial.close();
        }
      } catch (_) {}
    }
    if (prevBle && prevBle.gatt && prevBle.gatt.connected) {
      try {
        prevBle.gatt.disconnect();
      } catch (_) {}
    }
  }

  function isConnected() {
    if (transportType === "serial") {
      return !!(serialPort && serialPort.writable);
    }
    if (transportType === "ble") {
      return !!(bleDevice && bleDevice.gatt && bleDevice.gatt.connected && bleWriteChar);
    }
    return false;
  }

  function getConnectionInfo() {
    if (!isConnected()) {
      return { connected: false, transport: "", printerLabel: "" };
    }
    if (transportType === "serial") {
      let label = "AiYin D11S (Bluetooth COM)";
      try {
        const info = typeof serialPort.getInfo === "function" ? serialPort.getInfo() : {};
        if (info && info.usbVendorId) {
          label = `AiYin D11S (USB/COM ${info.usbVendorId.toString(16)}:${(info.usbProductId || 0).toString(16)})`;
        }
      } catch (_) {}
      return { connected: true, transport: "serial", printerLabel: label };
    }
    return {
      connected: true,
      transport: "ble",
      printerLabel: (bleDevice && bleDevice.name) ? `${bleDevice.name} (BLE)` : "AiYin D11S (BLE)"
    };
  }

  /**
   * Kết nối qua Web Serial (cổng COM Bluetooth hoặc USB-Serial).
   * PHẢI gọi ngay trong user gesture (click nút) trước khi await network.
   */
  async function connectSerial(onDisconnect) {
    if (!isSerialSupported()) {
      throw new Error("Trình duyệt không hỗ trợ Web Serial (hãy dùng Chrome hoặc Edge trên máy tính).");
    }

    const port = await navigator.serial.requestPort();

    if (serialPort && serialPort !== port) {
      await disconnect();
    } else if (bleDevice) {
      await disconnect();
    }

    if (!port.writable) {
      await port.open({
        baudRate: 115200,
        dataBits: 8,
        stopBits: 1,
        parity: "none",
        flowControl: "none"
      });
    }

    userDisconnectCb = typeof onDisconnect === "function" ? onDisconnect : null;
    serialDisconnectHandler = () => {
      if (serialPort === port) {
        clearInternalHandles(true, "Cổng Bluetooth COM máy in đã ngắt kết nối.");
      }
    };
    if (typeof port.addEventListener === "function") {
      port.addEventListener("disconnect", serialDisconnectHandler);
    }

    transportType = "serial";
    serialPort = port;
    return getConnectionInfo();
  }

  async function findWritableBleCharacteristic(server) {
    for (const svcUuid of BLE_PRIORITY_SERVICES) {
      try {
        const svc = await server.getPrimaryService(svcUuid);
        const chars = await svc.getCharacteristics();
        const best = chars.find((c) => c.properties && (c.properties.writeWithoutResponse || c.properties.write));
        if (best) return best;
      } catch (_) {}
    }

    if (typeof server.getPrimaryServices === "function") {
      try {
        const allServices = await server.getPrimaryServices();
        for (const svc of allServices) {
          try {
            const chars = await svc.getCharacteristics();
            const best = chars.find((c) => c.properties && (c.properties.writeWithoutResponse || c.properties.write));
            if (best) return best;
          } catch (_) {}
        }
      } catch (_) {}
    }
    return null;
  }

  /**
   * Kết nối qua Web Bluetooth (BLE GATT).
   * PHẢI gọi ngay trong user gesture (click nút) trước khi await network.
   */
  async function connectBle(onDisconnect, options = {}) {
    if (!isBleSupported()) {
      throw new Error("Trình duyệt không hỗ trợ Web Bluetooth (hãy dùng Chrome hoặc Edge qua HTTPS / localhost).");
    }

    const reqOptions = options.acceptAllDevices
      ? {
          acceptAllDevices: true,
          optionalServices: BLE_OPTIONAL_SERVICES
        }
      : {
          filters: [
            { namePrefix: "D11" },
            { namePrefix: "AiYin" },
            { namePrefix: "AIYIN" },
            { namePrefix: "M02" },
            { namePrefix: "Printer" },
            { services: ["000018f0-0000-1000-8000-00805f9b34fb"] },
            { services: ["0000ff00-0000-1000-8000-00805f9b34fb"] },
            { services: ["49535343-fe7d-4ae5-8fa9-9fafd205e455"] },
            { services: ["e7810a71-73ae-499d-8c15-faa9aef0c3f2"] }
          ],
          optionalServices: BLE_OPTIONAL_SERVICES
        };

    const device = await navigator.bluetooth.requestDevice(reqOptions);
    await disconnect();

    if (!device || !device.gatt) {
      throw new Error("Thiết bị Bluetooth được chọn không hỗ trợ GATT.");
    }

    const server = await device.gatt.connect();
    const writeChar = await findWritableBleCharacteristic(server);
    if (!writeChar) {
      try {
        if (device.gatt.connected) device.gatt.disconnect();
      } catch (_) {}
      throw new Error("Không tìm thấy kênh ghi dữ liệu BLE trên thiết bị này. Hãy thử kết nối qua cổng Bluetooth COM.");
    }

    userDisconnectCb = typeof onDisconnect === "function" ? onDisconnect : null;
    bleDisconnectHandler = () => {
      if (bleDevice === device) {
        clearInternalHandles(true, "Thiết bị Bluetooth BLE đã ngắt kết nối.");
      }
    };
    if (typeof device.addEventListener === "function") {
      device.addEventListener("gattserverdisconnected", bleDisconnectHandler);
    }

    transportType = "ble";
    bleDevice = device;
    bleWriteChar = writeChar;
    return getConnectionInfo();
  }

  async function writeSerialBytes(bytes) {
    if (!serialPort || !serialPort.writable) {
      throw new Error("Cổng Serial máy in chưa sẵn sàng.");
    }
    const writer = serialPort.writable.getWriter();
    const chunkSize = 256;
    try {
      for (let offset = 0; offset < bytes.length; offset += chunkSize) {
        const chunk = bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length));
        await writer.write(chunk);
        if (offset + chunkSize < bytes.length) {
          await sleep(12);
        }
      }
    } finally {
      try {
        writer.releaseLock();
      } catch (_) {}
    }
  }

  async function writeBleChunk(charObj, chunk) {
    const props = charObj.properties || {};
    if (props.writeWithoutResponse && typeof charObj.writeValueWithoutResponse === "function") {
      await charObj.writeValueWithoutResponse(chunk);
      await sleep(15);
      return;
    }
    if (typeof charObj.writeValueWithResponse === "function") {
      await charObj.writeValueWithResponse(chunk);
      return;
    }
    await charObj.writeValue(chunk);
    await sleep(15);
  }

  async function writeBleBytes(bytes) {
    if (!bleDevice || !bleDevice.gatt || !bleDevice.gatt.connected || !bleWriteChar) {
      throw new Error("Kết nối Bluetooth BLE đã bị ngắt.");
    }

    let chunkSize = 100;
    let offset = 0;
    while (offset < bytes.length) {
      const end = Math.min(offset + chunkSize, bytes.length);
      const chunk = bytes.subarray(offset, end);
      try {
        await writeBleChunk(bleWriteChar, chunk);
        offset = end;
      } catch (err) {
        // Một số adapter BLE chỉ nhận gói tối đa 20 bytes khi chưa đàm phán MTU lớn hơn
        if (offset === 0 && chunkSize > 20) {
          chunkSize = 20;
          await writeBleChunk(bleWriteChar, bytes.subarray(0, Math.min(20, bytes.length)));
          offset = Math.min(20, bytes.length);
        } else {
          throw err;
        }
      }
    }
  }

  async function writeRawBytes(bytes) {
    if (transportType === "serial") {
      await writeSerialBytes(bytes);
      return;
    }
    if (transportType === "ble") {
      await writeBleBytes(bytes);
      return;
    }
    throw new Error("Chưa kết nối máy in Bluetooth.");
  }

  function printLabel(anydeskId, iotId, options = {}) {
    const runTask = async () => {
      if (!isConnected()) {
        throw new Error("Chưa kết nối máy in Bluetooth.");
      }
      const payload = buildLabelPayload(anydeskId, iotId, options);
      await writeRawBytes(payload);
      return { ok: true, bytes: payload.length };
    };

    const queued = printQueuePromise.then(runTask, runTask);
    printQueuePromise = queued.catch(() => {});
    return queued;
  }

  const api = {
    LABEL_WIDTH_PX,
    LABEL_LENGTH_PX,
    BLE_OPTIONAL_SERVICES,
    isSerialSupported,
    isBleSupported,
    encodeCode128,
    packGrayscaleToD11Raster,
    renderAnydeskBarcodeLabel15x40Grayscale,
    renderIotBarcodeLabel15x40Grayscale,
    buildLabelPayload,
    connectSerial,
    connectBle,
    disconnect,
    isConnected,
    getConnectionInfo,
    printLabel
  };

  root.SglD11Printer = api;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
