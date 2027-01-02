/**
 * ==============================================================================
 * RADIO DEVICE MANAGER - GOOGLE APPS SCRIPT BACKEND
 * ==============================================================================
 * Hệ thống middleware trung gian kết nối giữa Android Box Agent và PC App Quản lý.
 * 
 * Lưu trữ dữ liệu trên 4 Sheet:
 *  1. Devices    : Danh sách thiết bị Android, trạng thái, last seen
 *  2. Tasks      : Hàng đợi nhiệm vụ cho từng thiết bị
 *  3. Templates  : Mẫu kịch bản cài đặt / cấu hình (steps JSON)
 *  4. Heartbeat  : Nhật ký xung nhịp định kỳ từ các box (5 phút/lần)
 * ==============================================================================
 */

// ĐIỀN ID SPREADSHEET NẾU DÙNG STANDALONE SCRIPT.
// Nếu Script được tạo trực tiếp từ Sheet (Extensions -> Apps Script), CÓ THỂ ĐỂ TRỐNG "".
var SPREADSHEET_ID = "";

// Cầu nối Supabase Cloud (dùng cho Dashboard tổng quan từ Supabase & chuyển tiếp Heartbeat từ Box APK cũ)
var SUPABASE_RPC_URL = "https://ecxzwxjalcifpiuskdty.supabase.co/rest/v1/rpc/sgl_webhook";
var SUPABASE_PUBLISHABLE_KEY = "sb_publishable_-GlsGNPcgUkdJQ9Bhmfn8g_a9f1Cd46";
// Chế độ Google Sheet gọn (Supabase làm DB chính, Google Sheet chỉ giữ DASHBOARD + bảng hệ thống, không tách 100+ tab dự án)
var DASHBOARD_ONLY_SHEET_MODE = true;

function callSupabaseRpcFromGas(payloadObj) {
  var resp = UrlFetchApp.fetch(SUPABASE_RPC_URL, {
    method: "post",
    contentType: "application/json",
    muteHttpExceptions: true,
    headers: {
      apikey: SUPABASE_PUBLISHABLE_KEY
    },
    payload: JSON.stringify({ payload: payloadObj || {} })
  });
  var code = resp.getResponseCode();
  var text = resp.getContentText() || "{}";
  if (code < 200 || code >= 300) {
    throw new Error("Supabase HTTP " + code + ": " + text.slice(0, 180));
  }
  return JSON.parse(text);
}

function forwardHeartbeatsBatchToSupabase(items) {
  if (!Array.isArray(items) || items.length === 0) return 0;
  try {
    var maxItems = items.slice(0, 240);
    var batchItems = [];
    for (var i = 0; i < maxItems.length; i++) {
      var it = maxItems[i];
      if (!it || !it.mac || isPlaceholderMac(it.mac)) continue;
      batchItems.push({
        mac: it.mac,
        anydesk_id: it.anydesk_id || "",
        software: it.software || "",
        mac_ics: it.mac_ics || "",
        app_version: it.app_version || "",
        storage_mb: it.storage_mb || "",
        current_task: it.current_task || ""
      });
    }
    if (batchItems.length === 0) return 0;

    var svcToken = "";
    try {
      if (typeof PropertiesService !== "undefined" && PropertiesService.getScriptProperties) {
        svcToken = String(PropertiesService.getScriptProperties().getProperty("SGL_SUPABASE_SERVICE_TOKEN") || "").trim();
      }
    } catch (_) {}

    var BATCH_CHUNK = 60;
    var processedTotal = 0;
    var fallbackItems = [];
    for (var c = 0; c < batchItems.length; c += BATCH_CHUNK) {
      var chunk = batchItems.slice(c, c + BATCH_CHUNK);
      try {
        var batchPayload = {
          action: "batch_heartbeat",
          items: chunk
        };
        if (svcToken) {
          batchPayload.auth_token = svcToken;
        }
        var res = callSupabaseRpcFromGas(batchPayload);
        if (res && res.status === "ok") {
          processedTotal += (typeof res.processed === "number" ? res.processed : chunk.length);
          continue;
        }
        var code = String((res && res.code) || "");
        var msg = String((res && res.message) || "");
        if (code === "UNAUTHORIZED" || code === "FORBIDDEN" || msg.indexOf("chưa hỗ trợ") >= 0) {
          fallbackItems = fallbackItems.concat(chunk);
        } else {
          Logger.log("forwardHeartbeatsBatchToSupabase batch_heartbeat error: " + msg);
        }
      } catch (batchErr) {
        Logger.log("forwardHeartbeatsBatchToSupabase batch_heartbeat exception: " + batchErr.message);
      }
    }

    if (fallbackItems.length > 0) {
      var reqs = [];
      for (var j = 0; j < fallbackItems.length; j++) {
        var fb = fallbackItems[j];
        reqs.push({
          url: SUPABASE_RPC_URL,
          method: "post",
          contentType: "application/json",
          muteHttpExceptions: true,
          headers: { apikey: SUPABASE_PUBLISHABLE_KEY },
          payload: JSON.stringify({
            payload: {
              action: "heartbeat",
              mac: fb.mac,
              anydesk_id: fb.anydesk_id,
              software: fb.software,
              mac_ics: fb.mac_ics,
              app_version: fb.app_version,
              storage_mb: fb.storage_mb,
              current_task: fb.current_task
            }
          })
        });
      }
      var FALLBACK_CHUNK = 5;
      for (var k = 0; k < reqs.length; k += FALLBACK_CHUNK) {
        UrlFetchApp.fetchAll(reqs.slice(k, k + FALLBACK_CHUNK));
      }
      processedTotal += reqs.length;
    }

    return processedTotal;
  } catch (e) {
    Logger.log("forwardHeartbeatsBatchToSupabase warning: " + e.message);
    return 0;
  }
}

/**
 * Lấy tham chiếu đến Spreadsheet hiện tại hoặc theo SPREADSHEET_ID.
 */
function getSpreadsheet() {
  if (SPREADSHEET_ID && SPREADSHEET_ID.trim() !== "") {
    return SpreadsheetApp.openById(SPREADSHEET_ID.trim());
  }
  var active = SpreadsheetApp.getActiveSpreadsheet();
  if (active) {
    return active;
  }
  throw new Error("Spreadsheet not found. Vui lòng cung cấp SPREADSHEET_ID hoặc bind Script vào Google Sheet.");
}

/**
 * Lấy Sheet theo tên và kiểm tra tồn tại.
 */
function getSheet(sheetName) {
  var ss = getSpreadsheet();
  var sheet = ss.getSheetByName(sheetName);
  if (!sheet) {
    throw new Error("Không tìm thấy Sheet '" + sheetName + "'. Vui lòng chạy hàm setupSheets() hoặc tạo thủ công.");
  }
  return sheet;
}

/**
 * Trả về response JSON chuẩn cho Web App.
 */
function jsonResponse(data) {
  return ContentService.createTextOutput(JSON.stringify(data))
    .setMimeType(ContentService.MimeType.JSON);
}

/**
 * Trả về response lỗi chuẩn.
 */
function errorResponse(message) {
  return {
    status: "error",
    message: message || "Unknown error occurred"
  };
}

/**
 * Sinh mã task_id ngẫu nhiên theo chuẩn.
 */
function generateTaskId() {
  return "TASK_" + new Date().getTime() + "_" + Math.floor(Math.random() * 1000);
}

/**
 * Đọc toàn bộ danh sách header (dòng 1) của một sheet dưới dạng mảng chữ thường/chuẩn hóa.
 */
function getSheetHeaders(sheet) {
  var lastCol = sheet.getLastColumn();
  if (lastCol === 0) return [];
  var rawHeaders = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  var headers = [];
  for (var i = 0; i < rawHeaders.length; i++) {
    headers.push(String(rawHeaders[i]).trim());
  }
  return headers;
}

/**
 * Đảm bảo các cột yêu cầu có mặt trong sheet. Nếu chưa có thì tự động append vào cuối header.
 * @param {Sheet} sheet
 * @param {string[]} requiredHeaders
 * @return {string[]} Danh sách headers sau khi đã đảm bảo
 */
function ensureHeaders(sheet, requiredHeaders) {
  var existing = getSheetHeaders(sheet);
  if (existing.length === 0) {
    sheet.getRange(1, 1, 1, requiredHeaders.length).setValues([requiredHeaders]);
    sheet.getRange(1, 1, 1, requiredHeaders.length).setFontWeight("bold");
    sheet.getRange(1, 1, 1, requiredHeaders.length).setBackground("#EFEFEF");
    sheet.setFrozenRows(1);
    return requiredHeaders;
  }
  var missing = [];
  var existingLower = existing.map(function(h) { return String(h).trim().toLowerCase(); });
  for (var i = 0; i < requiredHeaders.length; i++) {
    if (existingLower.indexOf(String(requiredHeaders[i]).trim().toLowerCase()) === -1) {
      missing.push(requiredHeaders[i]);
    }
  }
  if (missing.length > 0) {
    var startCol = existing.length + 1;
    sheet.getRange(1, startCol, 1, missing.length).setValues([missing]);
    sheet.getRange(1, startCol, 1, missing.length).setFontWeight("bold");
    sheet.getRange(1, startCol, 1, missing.length).setBackground("#EFEFEF");
    return existing.concat(missing);
  }
  return existing;
}

function sanitizeSheetCell(val) {
  if (typeof val === "string" && /^[=+\-@\t\r]/.test(val)) {
    return "'" + val;
  }
  return val;
}

/**
 * Helper tìm row theo key (keyCol), cập nhật nếu đã có hoặc chèn thêm row mới nếu chưa có.
 * @param {Sheet} sheet - Google Sheet cần thao tác
 * @param {string|number} keyCol - Tên cột (string) hoặc chỉ số cột 1-based (number) làm khóa
 * @param {string} keyValue - Giá trị khóa cần tìm kiếm
 * @param {Object} dataObj - Object chứa dữ liệu cần ghi, map theo tên cột
 * @return {Object} { row: number, isNew: boolean }
 */
function upsertRow(sheet, keyCol, keyValue, dataObj) {
  var headers = getSheetHeaders(sheet);
  if (headers.length === 0) {
    throw new Error("Sheet '" + sheet.getName() + "' chưa có dòng tiêu đề (header).");
  }

  var keyColIndex = -1;
  if (typeof keyCol === "number") {
    keyColIndex = keyCol - 1;
  } else {
    for (var h = 0; h < headers.length; h++) {
      if (headers[h].toLowerCase() === String(keyCol).toLowerCase()) {
        keyColIndex = h;
        break;
      }
    }
  }

  if (keyColIndex === -1) {
    throw new Error("Không tìm thấy cột khóa '" + keyCol + "' trong Sheet '" + sheet.getName() + "'");
  }

  var lastRow = sheet.getLastRow();
  var foundRowIndex = -1;
  var existingRowData = [];

  if (lastRow > 1) {
    var values = sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
    var searchVal = String(keyValue).trim().toLowerCase();
    for (var i = 0; i < values.length; i++) {
      if (String(values[i][keyColIndex]).trim().toLowerCase() === searchVal) {
        foundRowIndex = i + 2; // 1-based index trên sheet
        existingRowData = values[i];
        break;
      }
    }
  }

  if (foundRowIndex > 0) {
    // Cập nhật row đã có, giữ nguyên các cột không nằm trong dataObj
    var updatedRow = [];
    for (var j = 0; j < headers.length; j++) {
      var colHeader = headers[j];
      var matchedKey = null;

      // Tìm key trong dataObj không phân biệt hoa thường
      for (var k in dataObj) {
        if (k.toLowerCase() === colHeader.toLowerCase()) {
          matchedKey = k;
          break;
        }
      }

      if (matchedKey !== null && dataObj[matchedKey] !== undefined) {
        updatedRow.push(sanitizeSheetCell(dataObj[matchedKey]));
      } else {
        updatedRow.push(existingRowData[j]);
      }
    }
    sheet.getRange(foundRowIndex, 1, 1, headers.length).setValues([updatedRow]);
    return { row: foundRowIndex, isNew: false };
  } else {
    // Chèn row mới
    var newRow = [];
    for (var col = 0; col < headers.length; col++) {
      var headerName = headers[col];
      var valKey = null;
      for (var prop in dataObj) {
        if (prop.toLowerCase() === headerName.toLowerCase()) {
          valKey = prop;
          break;
        }
      }
      if (valKey !== null && dataObj[valKey] !== undefined) {
        newRow.push(sanitizeSheetCell(dataObj[valKey]));
      } else {
        newRow.push("");
      }
    }
    sheet.appendRow(newRow);
    return { row: sheet.getLastRow(), isNew: true };
  }
}

var DEVICES_REQUIRED_HEADERS = [
  "mac", "anydesk_id", "project", "software", "mac_ics",
  "status", "last_seen", "app_version", "storage_mb", "task_id",
  "iot_id", "imei_sim", "notes", "qa_date"
];

/**
 * Lấy ngày hiện tại theo múi giờ Việt Nam (YYYY-MM-DD).
 */
function getVietnamDateString() {
  try {
    return Utilities.formatDate(new Date(), "Asia/Ho_Chi_Minh", "yyyy-MM-dd");
  } catch (e) {
    return new Date().toISOString().slice(0, 10);
  }
}

/**
 * Chuẩn hóa giá trị qa_date từ ô Google Sheet hoặc tham số đầu vào sang dạng YYYY-MM-DD.
 */
function normalizeQaDateValue(val) {
  if (val === null || val === undefined || val === "") return "";
  if (val instanceof Date) {
    try {
      return Utilities.formatDate(val, "Asia/Ho_Chi_Minh", "yyyy-MM-dd");
    } catch (e) {
      return val.toISOString().slice(0, 10);
    }
  }
  var s = String(val).trim();
  if (!s) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (/^\d{4}-\d{2}$/.test(s)) return s + "-01";
  var parsed = new Date(s);
  if (!isNaN(parsed.getTime())) {
    try {
      return Utilities.formatDate(parsed, "Asia/Ho_Chi_Minh", "yyyy-MM-dd");
    } catch (e) {
      return parsed.toISOString().slice(0, 10);
    }
  }
  return "";
}

/**
 * Kiểm tra xem tên Dự án có phải nhóm Dự án lỗi / Box lỗi hay không.
 */
function isErrorProjectName(projName) {
  var p = String(projName || "").trim().toLowerCase();
  if (!p) return false;
  return p.indexOf("lỗi") !== -1 || p.indexOf("loi") !== -1 || p.indexOf("error") !== -1;
}

/**
 * Kiểm tra Mã IoT có hợp lệ (không rỗng và không phải dấu gạch ngang) hay không.
 */
function hasValidIotId(iotVal) {
  var s = String(iotVal || "").trim();
  return !!(s && s !== "-" && s.toLowerCase() !== "null" && s.toLowerCase() !== "undefined");
}

/**
 * Quy tắc tự động đóng dấu ngày QA:
 * - Dự án bình thường (khác "Kho thiết bị"): cần có Mã IoT hợp lệ.
 * - Dự án lỗi ("Box lỗi", "Dự án lỗi"...): luôn được tính QA (kể cả khi chưa/đã gỡ Mã IoT).
 */
function shouldAutoStampQaDate(projectName, iotId) {
  var p = String(projectName || "").trim();
  if (!p || p.toLowerCase() === "kho thiết bị") return false;
  if (isErrorProjectName(p)) return true;
  return hasValidIotId(iotId);
}

var QA_LOGS_HEADERS = [
  "log_id", "qa_date", "qa_month", "timestamp",
  "anydesk_id", "mac", "iot_id", "project",
  "result", "qa_round", "source", "notes"
];

function generateQaLogId() {
  return "QA_" + new Date().getTime() + "_" + Math.floor(Math.random() * 10000);
}

/**
 * Lấy hoặc tạo Sheet "QA_Logs" (nhật ký từng lượt QA dùng để tính lương theo lượt).
 */
function getOrCreateQaLogsSheet() {
  var ss = getSpreadsheet();
  var sheet = ss.getSheetByName("QA_Logs");
  if (!sheet) {
    sheet = ss.insertSheet("QA_Logs");
    try {
      if (typeof sheet.setTabColor === "function") sheet.setTabColor("#0EA5E9");
    } catch (e) {}
  }
  ensureHeaders(sheet, QA_LOGS_HEADERS);
  return sheet;
}

/**
 * Nếu QA_Logs đang hoàn toàn trống (lần đầu nâng cấp lên hệ thống đếm theo lượt),
 * tự động tạo Lần 1 từ các Box đã có qa_date hợp lệ trên bảng Devices để không bị hụt số liệu cũ.
 */
var QA_LOGS_BOOTSTRAPPED_PROP = "SGL_QA_LOGS_BOOTSTRAPPED_V1";

function bootstrapQaLogsFromDevicesIfEmpty(qaSheet) {
  var props = null;
  try {
    props = PropertiesService.getScriptProperties();
    if (props.getProperty(QA_LOGS_BOOTSTRAPPED_PROP) === "1") return 0;
  } catch (e) {}

  qaSheet = qaSheet || getOrCreateQaLogsSheet();
  if (qaSheet.getLastRow() > 1) {
    try { if (props) props.setProperty(QA_LOGS_BOOTSTRAPPED_PROP, "1"); } catch (e) {}
    return 0;
  }

  var devicesSheet = null;
  try {
    devicesSheet = getSheet("Devices");
  } catch (e) {
    return 0;
  }
  var devRows = getSheetRowsAsObjects(devicesSheet);
  if (!devRows || devRows.length === 0) {
    try { if (props) props.setProperty(QA_LOGS_BOOTSTRAPPED_PROP, "1"); } catch (e) {}
    return 0;
  }

  var headers = getSheetHeaders(qaSheet);
  var nowIso = new Date().toISOString();
  var batchRows = [];
  var seenKey = {};

  for (var i = 0; i < devRows.length; i++) {
    var d = devRows[i];
    var proj = String(d.project || "").trim();
    var iotId = String(d.iot_id || "").trim();
    var qaDate = normalizeQaDateValue(d.qa_date);
    if (!qaDate || !shouldAutoStampQaDate(proj, iotId)) continue;

    var cleanAd = normalizeAnydeskId(d.anydesk_id);
    var cleanMac = String(d.mac || "").trim().replace(/[:\-]/g, "").toUpperCase();
    var dedupeKey = cleanAd || cleanMac;
    if (!dedupeKey || seenKey[dedupeKey]) continue;
    seenKey[dedupeKey] = true;

    var rec = {
      log_id: "QA_BOOT_" + (i + 1) + "_" + new Date().getTime(),
      qa_date: qaDate,
      qa_month: qaDate.slice(0, 7),
      timestamp: nowIso,
      anydesk_id: cleanAd,
      mac: cleanMac,
      iot_id: iotId,
      project: proj,
      result: isErrorProjectName(proj) ? "ERROR" : "PASS",
      qa_round: 1,
      source: "bootstrap",
      notes: String(d.notes || "").trim()
    };
    var arr = [];
    for (var h = 0; h < headers.length; h++) {
      var hk = headers[h].toLowerCase();
      arr.push(rec[hk] !== undefined ? rec[hk] : "");
    }
    batchRows.push(arr);
  }

  if (batchRows.length > 0) {
    qaSheet.getRange(2, 1, batchRows.length, headers.length).setValues(batchRows);
  }
  try { if (props) props.setProperty(QA_LOGS_BOOTSTRAPPED_PROP, "1"); } catch (e) {}
  return batchRows.length;
}

/**
 * Đọc toàn bộ danh sách lượt QA từ Sheet QA_Logs dưới dạng mảng Object chuẩn hóa.
 */
function getAllQaLogsObjects() {
  var qaSheet = getOrCreateQaLogsSheet();
  bootstrapQaLogsFromDevicesIfEmpty(qaSheet);
  var raw = getSheetRowsAsObjects(qaSheet);
  var logs = [];
  for (var i = 0; i < raw.length; i++) {
    var r = raw[i];
    var qDate = normalizeQaDateValue(r.qa_date);
    var qMonth = String(r.qa_month || "").trim();
    if (!/^\d{4}-\d{2}$/.test(qMonth) && qDate) qMonth = qDate.slice(0, 7);
    var resVal = String(r.result || "").trim().toUpperCase();
    if (resVal !== "ERROR" && resVal !== "PASS") {
      resVal = isErrorProjectName(r.project) ? "ERROR" : "PASS";
    }
    var rnd = parseInt(r.qa_round || "1", 10);
    if (isNaN(rnd) || rnd < 1) rnd = 1;
    logs.push({
      log_id: String(r.log_id || ""),
      qa_date: qDate,
      qa_month: qMonth,
      timestamp: String(r.timestamp || ""),
      anydesk_id: normalizeAnydeskId(r.anydesk_id),
      mac: String(r.mac || "").trim().replace(/[:\-]/g, "").toUpperCase(),
      iot_id: String(r.iot_id || "").trim(),
      project: String(r.project || "").trim(),
      result: resVal,
      qa_round: rnd,
      source: String(r.source || ""),
      notes: String(r.notes || "")
    });
  }
  return logs;
}

/**
 * State Machine ghi nhận 1 lượt QA vào Sheet QA_Logs (phục vụ tính lương theo lượt):
 * - Chưa có log -> ghi Lần 1 (PASS hoặc ERROR).
 * - Lần gần nhất là PASS:
 *   + Chuyển sang Dự án lỗi cùng tháng -> đổi dòng gần nhất thành ERROR (không tính oan thành 2 lượt trong cùng 1 lần test).
 *   + Chuyển sang Dự án lỗi ở tháng mới (bảo hành quay lại) -> ghi Lần N+1 ERROR ở tháng mới (không đụng tháng cũ).
 *   + Thao tác lại trên Dự án thường -> không cộng trùng, chỉ cập nhật project/iot/mac nếu cùng tháng.
 * - Lần gần nhất là ERROR (đã trả lắp ráp sửa):
 *   + Thêm Box Lẻ / Gán Dự Án vào Dự án thường -> ghi Lần N+1 PASS!
 *   + Thêm Box Lẻ thẳng vào Dự án lỗi (cách lần trước > 5 phút hoặc khác ngày) -> ghi Lần N+1 ERROR!
 */
function recordQaEventIfNeeded(opts) {
  opts = opts || {};
  var proj = String(opts.project || "").trim();
  var iotId = String(opts.iot_id || "").trim();
  if (!shouldAutoStampQaDate(proj, iotId)) {
    return { action: "skipped_ineligible", qa_round: 0 };
  }

  var qaSheet = getOrCreateQaLogsSheet();
  bootstrapQaLogsFromDevicesIfEmpty(qaSheet);
  var headers = getSheetHeaders(qaSheet);

  var colLogId = headers.indexOf("log_id");
  var colDate = headers.indexOf("qa_date");
  var colMonth = headers.indexOf("qa_month");
  var colTs = headers.indexOf("timestamp");
  var colAd = headers.indexOf("anydesk_id");
  var colMac = headers.indexOf("mac");
  var colIot = headers.indexOf("iot_id");
  var colProj = headers.indexOf("project");
  var colRes = headers.indexOf("result");
  var colRound = headers.indexOf("qa_round");
  var colSrc = headers.indexOf("source");
  var colNotes = headers.indexOf("notes");

  var cleanAd = normalizeAnydeskId(opts.anydesk_id);
  var cleanMac = String(opts.mac || "").trim().replace(/[:\-]/g, "").toUpperCase();
  var hasRealMac = !!(cleanMac && !isPlaceholderMac(cleanMac));
  var targetResult = isErrorProjectName(proj) ? "ERROR" : "PASS";
  var eventDate = normalizeQaDateValue(opts.qa_date) || getVietnamDateString();
  var eventMonth = eventDate.slice(0, 7);
  var nowMs = new Date().getTime();
  var nowIso = new Date(nowMs).toISOString();
  var srcTag = String(opts.source || "register_device");
  var notesStr = String(opts.notes || "").trim();

  var lastRow = qaSheet.getLastRow();
  var existingCount = 0;
  var lastMatchRowIdx = -1;
  var lastMatchRow = null;

  if (lastRow > 1) {
    var vals = qaSheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
    for (var i = 0; i < vals.length; i++) {
      var rAd = colAd !== -1 ? normalizeAnydeskId(vals[i][colAd]) : "";
      var rMac = colMac !== -1 ? String(vals[i][colMac] || "").trim().replace(/[:\-]/g, "").toUpperCase() : "";
      var isSameBox = false;
      if (cleanAd && rAd && rAd === cleanAd) {
        isSameBox = true;
      } else if (hasRealMac && rMac && rMac === cleanMac) {
        isSameBox = true;
      } else if (!cleanAd && cleanMac && rMac && rMac === cleanMac) {
        isSameBox = true;
      }
      if (isSameBox) {
        existingCount++;
        lastMatchRowIdx = i + 2;
        lastMatchRow = vals[i];
      }
    }
  }

  function appendNewQaRow(roundNum) {
    var logId = generateQaLogId();
    var rec = {
      log_id: logId,
      qa_date: eventDate,
      qa_month: eventMonth,
      timestamp: nowIso,
      anydesk_id: cleanAd,
      mac: cleanMac,
      iot_id: iotId,
      project: proj,
      result: targetResult,
      qa_round: roundNum,
      source: srcTag,
      notes: notesStr
    };
    var rowArr = [];
    for (var h = 0; h < headers.length; h++) {
      var hk = headers[h].toLowerCase();
      rowArr.push(rec[hk] !== undefined ? rec[hk] : "");
    }
    qaSheet.appendRow(rowArr);
    return {
      action: "created",
      log_id: logId,
      qa_date: eventDate,
      qa_month: eventMonth,
      result: targetResult,
      qa_round: roundNum
    };
  }

  // Trường hợp 1: Chưa có lượt QA nào -> tạo Lần 1
  if (existingCount === 0 || !lastMatchRow) {
    return appendNewQaRow(1);
  }

  var lastRes = colRes !== -1 ? String(lastMatchRow[colRes] || "").trim().toUpperCase() : "PASS";
  var lastDate = colDate !== -1 ? normalizeQaDateValue(lastMatchRow[colDate]) : "";
  var lastMonth = colMonth !== -1 ? String(lastMatchRow[colMonth] || "").trim() : (lastDate ? lastDate.slice(0, 7) : "");
  if (!/^\d{4}-\d{2}$/.test(lastMonth) && lastDate) lastMonth = lastDate.slice(0, 7);
  var lastRound = colRound !== -1 ? (parseInt(lastMatchRow[colRound] || existingCount, 10) || existingCount) : existingCount;
  var lastTsStr = colTs !== -1 ? String(lastMatchRow[colTs] || "").trim() : "";
  var lastTsMs = lastTsStr ? new Date(lastTsStr).getTime() : 0;

  // Trường hợp 2: Lần gần nhất đang là PASS
  if (lastRes === "PASS") {
    if (targetResult === "ERROR") {
      if (lastMonth === eventMonth) {
        // Cùng tháng: vừa thêm vào dự án thường rồi test ra lỗi -> đổi lượt PASS đó sang ERROR (vẫn là 1 lượt, không tính oan 2 lượt)
        var flippedRow = lastMatchRow.slice();
        if (colRes !== -1) flippedRow[colRes] = "ERROR";
        if (colProj !== -1) flippedRow[colProj] = proj;
        if (colAd !== -1 && cleanAd) flippedRow[colAd] = cleanAd;
        if (colMac !== -1 && hasRealMac) flippedRow[colMac] = cleanMac;
        if (colIot !== -1 && hasValidIotId(iotId)) flippedRow[colIot] = iotId;
        if (colNotes !== -1 && notesStr) flippedRow[colNotes] = notesStr;
        qaSheet.getRange(lastMatchRowIdx, 1, 1, headers.length).setValues([flippedRow]);
        return {
          action: "flipped_pass_to_error",
          log_id: colLogId !== -1 ? String(flippedRow[colLogId] || "") : "",
          qa_date: lastDate || eventDate,
          qa_month: lastMonth || eventMonth,
          result: "ERROR",
          qa_round: lastRound
        };
      } else {
        // Khác tháng (bảo hành quay lại ở tháng mới) -> giữ nguyên tháng cũ, ghi lượt mới ở tháng hiện tại
        return appendNewQaRow(existingCount + 1);
      }
    } else {
      // Đang PASS -> vẫn thao tác trên Dự án thường (sửa thông tin hoặc đổi tên dự án) -> KHÔNG cộng trùng lượt
      if (lastMonth === eventMonth) {
        var updatedPass = lastMatchRow.slice();
        if (colProj !== -1 && proj) updatedPass[colProj] = proj;
        if (colAd !== -1 && cleanAd) updatedPass[colAd] = cleanAd;
        if (colMac !== -1 && hasRealMac) updatedPass[colMac] = cleanMac;
        if (colIot !== -1 && hasValidIotId(iotId)) updatedPass[colIot] = iotId;
        if (colNotes !== -1 && notesStr) updatedPass[colNotes] = notesStr;
        qaSheet.getRange(lastMatchRowIdx, 1, 1, headers.length).setValues([updatedPass]);
      }
      return {
        action: "updated_existing_pass",
        log_id: colLogId !== -1 ? String(lastMatchRow[colLogId] || "") : "",
        qa_date: lastDate || eventDate,
        qa_month: lastMonth || eventMonth,
        result: "PASS",
        qa_round: lastRound
      };
    }
  }

  // Trường hợp 3: Lần gần nhất đang là ERROR (đã trả về lắp ráp sửa)
  if (targetResult === "PASS") {
    // Sửa xong quay lại QA và đạt -> TỰ ĐỘNG CỘNG THÊM +1 LƯỢT QA (Lần N+1 · PASS)!
    return appendNewQaRow(existingCount + 1);
  } else {
    // Sửa xong bấm Thêm Box Lẻ thẳng vào Dự án lỗi (vẫn lỗi tiếp) -> cộng lượt mới nếu khác ngày hoặc cách > 5 phút
    var isDistinctRetest = srcTag === "register_device" && (lastDate !== eventDate || (lastTsMs > 0 && (nowMs - lastTsMs) > 5 * 60 * 1000));
    if (isDistinctRetest) {
      return appendNewQaRow(existingCount + 1);
    }
    return {
      action: "skipped_duplicate_error",
      log_id: colLogId !== -1 ? String(lastMatchRow[colLogId] || "") : "",
      qa_date: lastDate || eventDate,
      qa_month: lastMonth || eventMonth,
      result: "ERROR",
      qa_round: lastRound
    };
  }
}

/**
 * Chuẩn hóa mã AnyDesk (loại bỏ dấu cách, gạch ngang).
 */
function normalizeAnydeskId(val) {
  if (val === null || val === undefined) return "";
  return String(val).replace(/[\s\-\u200B-\u200D\uFEFF]/g, "").trim();
}

/**
 * Quét tất cả các Sheet dự án do người dùng tự tạo (copy/paste danh sách mã AnyDesk vào Sheet mới)
 * và tự động đồng bộ ngược vào bảng Devices tổng (gắn đúng tên Sheet làm tên Dự án).
 */
function ingestProjectSheetsToMaster() {
  var ss = getSpreadsheet();
  var devicesSheet = getSheet("Devices");
  var requiredCols = [
    "mac", "anydesk_id", "project", "software", "mac_ics",
    "status", "last_seen", "app_version", "storage_mb", "task_id",
    "iot_id", "imei_sim", "notes"
  ];
  var headers = ensureHeaders(devicesSheet, requiredCols);
  var macIdx = headers.indexOf("mac");
  var adIdx = headers.indexOf("anydesk_id");
  var projIdx = headers.indexOf("project");

  var lastDevRow = devicesSheet.getLastRow();
  var devValues = lastDevRow > 1 ? devicesSheet.getRange(2, 1, lastDevRow - 1, headers.length).getValues() : [];

  // Map anydesk_id -> row index in Devices (0-based in devValues)
  var adToRowIdx = {};
  for (var d = 0; d < devValues.length; d++) {
    var existingAd = normalizeAnydeskId(devValues[d][adIdx]);
    if (existingAd) {
      adToRowIdx[existingAd] = d;
    }
  }

  var systemSheets = {
    "devices": true,
    "tasks": true,
    "templates": true,
    "heartbeat": true,
    "qa_logs": true,
    "dashboard": true,
    "dashboard - tổng quan": true,
    "final - tất cả dự án": true,
    "config_radio20": true,
    "android mới": true,
    "radio 3.6": true,
    "radio 1.66": true,
    "ics": true,
    "sheet1": true,
    "trang tính 1": true
  };

  var allSheets = ss.getSheets();
  var newRowsToAppend = [];

  for (var s = 0; s < allSheets.length; s++) {
    var sheet = allSheets[s];
    var sheetName = String(sheet.getName() || "").trim();
    if (!sheetName || systemSheets[sheetName.toLowerCase()]) continue;

    var lastRow = sheet.getLastRow();
    var lastCol = sheet.getLastColumn();
    if (lastRow === 0 || lastCol === 0) continue;

    var data = sheet.getRange(1, 1, lastRow, Math.min(lastCol, 15)).getValues();
    var adCol = -1;
    var iotCol = -1;
    var macCol = -1;
    var softCol = -1;
    var noteCol = -1;
    var startRow = 0;

    // Kiểm tra xem dòng 1 có phải dòng tiêu đề không
    var row0Str = data[0].join(" ").toLowerCase();
    if (row0Str.indexOf("anydesk") !== -1 || row0Str.indexOf("stt") !== -1 || row0Str.indexOf("mac") !== -1) {
      startRow = 1;
      for (var c = 0; c < data[0].length; c++) {
        var h = String(data[0][c] || "").trim().toLowerCase();
        if (h.indexOf("anydesk") !== -1) adCol = c;
        else if (h.indexOf("iot") !== -1) iotCol = c;
        else if (h.indexOf("mac android") !== -1 || h === "mac") macCol = c;
        else if (h.indexOf("phần mềm") !== -1 || h === "software") softCol = c;
        else if (h.indexOf("ghi chú") !== -1 || h === "notes") noteCol = c;
      }
    }

    for (var r = startRow; r < data.length; r++) {
      var row = data[r];
      var foundAd = "";
      if (adCol !== -1) {
        var candidate = normalizeAnydeskId(row[adCol]);
        if (/^\d{8,11}$/.test(candidate)) foundAd = candidate;
      } else {
        // Người dùng vừa tạo Sheet mới và paste thẳng cột mã AnyDesk vào cột A, B hoặc C
        for (var colScan = 0; colScan < Math.min(row.length, 4); colScan++) {
          var cand = normalizeAnydeskId(row[colScan]);
          if (/^\d{8,11}$/.test(cand)) {
            foundAd = cand;
            break;
          }
        }
      }

      if (!foundAd) continue;

      var isLoiSheet = (sheetName.toLowerCase().indexOf("lỗi") !== -1 || sheetName.toLowerCase().indexOf("loi") !== -1 || sheetName.toLowerCase().indexOf("error") !== -1);
      var isStagingNew = (sheetName.toLowerCase() === "new" || sheetName.toLowerCase() === "mới" || sheetName.toLowerCase() === "box mới");

      if (adToRowIdx[foundAd] !== undefined) {
        // Đã có trên bảng Devices -> nếu đang ở "Kho thiết bị" hoặc rỗng thì cập nhật sang tên Sheet dự án mới
        var idx = adToRowIdx[foundAd];
        var curProj = String(devValues[idx][projIdx] || "").trim();
        if (!curProj || curProj === "Kho thiết bị") {
          if (isLoiSheet) {
            var noteColIdx = headers.indexOf("notes");
            if (noteColIdx !== -1) {
              devValues[idx][noteColIdx] = "Box lỗi";
              devicesSheet.getRange(idx + 2, noteColIdx + 1).setValue("Box lỗi");
            }
          } else if (!isStagingNew) {
            devValues[idx][projIdx] = sheetName;
            devicesSheet.getRange(idx + 2, projIdx + 1).setValue(sheetName);
          }
        }
      } else {
        // Chưa có trên bảng Devices -> thêm mới với project = tên Sheet
        var rowMac = (macCol !== -1 && row[macCol]) ? String(row[macCol]).trim().replace(/[:\-]/g, "").toUpperCase() : "";
        if (!rowMac) rowMac = "CHUA_MAC_" + foundAd;
        var rowSoft = (softCol !== -1 && row[softCol]) ? String(row[softCol]).trim() : "Chưa đồng bộ";
        var rowIot = (iotCol !== -1 && row[iotCol]) ? String(row[iotCol]).trim() : "";
        var rowNote = (noteCol !== -1 && row[noteCol]) ? String(row[noteCol]).trim() : "";

        var initProj = sheetName;
        if (isLoiSheet) {
          initProj = "Kho thiết bị";
          if (!rowNote) rowNote = "Box lỗi";
        } else if (isStagingNew) {
          initProj = "Kho thiết bị";
        }

        var newRowArr = [];
        var newObj = {
          mac: rowMac,
          anydesk_id: foundAd,
          project: initProj,
          software: rowSoft,
          mac_ics: "",
          status: "offline",
          last_seen: "",
          app_version: "",
          storage_mb: "",
          task_id: "",
          iot_id: rowIot,
          imei_sim: "",
          notes: rowNote
        };
        for (var hc = 0; hc < headers.length; hc++) {
          var key = headers[hc].toLowerCase();
          newRowArr.push(newObj[key] !== undefined ? newObj[key] : "");
        }
        newRowsToAppend.push(newRowArr);
        adToRowIdx[foundAd] = devValues.length + newRowsToAppend.length - 1;
      }
    }
  }

  if (newRowsToAppend.length > 0) {
    var appendStart = devicesSheet.getLastRow() + 1;
    devicesSheet.getRange(appendStart, 1, newRowsToAppend.length, headers.length).setValues(newRowsToAppend);
  }
}

/**
 * Kiểm tra xem giá trị MAC có phải là mã giữ chỗ tạm (chưa có MAC thật) hay không.
 */
function isPlaceholderMac(mac) {
  var m = String(mac || "").trim().toUpperCase();
  return !m || m === "UNKNOWN" || m.indexOf("CHUA_MAC_") === 0 || m.indexOf("BOX_") === 0;
}

/**
 * Tìm và cập nhật thiết bị trong bảng Devices theo cả MAC lẫn AnyDesk ID.
 * Nếu Box cũ đã có mã AnyDesk trong một Sheet dự án (với mã tạm CHUA_MAC_<anydesk>),
 * hàm này sẽ tự động khớp mã AnyDesk đó, giữ nguyên Dự án của Sheet, điền MAC thật,
 * phần mềm đang sử dụng và trạng thái Online!
 */
function upsertDeviceByMacOrAnydesk(devicesSheet, mac, anydeskId, dataObj) {
  var headers = ensureHeaders(devicesSheet, DEVICES_REQUIRED_HEADERS);
  var macColIdx = headers.indexOf("mac");
  var adColIdx = headers.indexOf("anydesk_id");
  var projColIdx = headers.indexOf("project");
  var softColIdx = headers.indexOf("software");
  var icsColIdx = headers.indexOf("mac_ics");
  var iotColIdx = headers.indexOf("iot_id");
  var qaDateColIdx = headers.indexOf("qa_date");

  var cleanMac = String(mac || "").trim().replace(/[:\-]/g, "").toUpperCase();
  var cleanAd = normalizeAnydeskId(anydeskId);

  // Nếu lúc thêm Box lẻ / Dự án cũ chưa truyền MAC thật (hoặc đã có MAC thật) nhưng Box vừa gửi Heartbeat vào RAM Cache,
  // tự động lấy luôn MAC thật và thông tin mới nhất từ RAM Cache (~5ms, không cần flush toàn bộ bảng)!
  try {
    var scriptCache = CacheService.getScriptCache();
    var cachedHbStr = null;
    if (cleanAd) {
      cachedHbStr = scriptCache.get("hbad_" + cleanAd);
    }
    if (!cachedHbStr && cleanMac && !isPlaceholderMac(cleanMac)) {
      cachedHbStr = scriptCache.get("hb_" + cleanMac);
    }
    if (cachedHbStr) {
      var cachedHb = JSON.parse(cachedHbStr);
      if (cachedHb) {
        if (isPlaceholderMac(cleanMac) && cachedHb.mac && !isPlaceholderMac(cachedHb.mac)) {
          cleanMac = String(cachedHb.mac).trim().replace(/[:\-]/g, "").toUpperCase();
        }
        if (!dataObj.software || dataObj.software === "Chưa đồng bộ") {
          dataObj.software = cachedHb.software || dataObj.software;
        }
        if (!dataObj.mac_ics && cachedHb.mac_ics) dataObj.mac_ics = cachedHb.mac_ics;
        if (!dataObj.last_seen && cachedHb.last_seen) dataObj.last_seen = cachedHb.last_seen;
        if (!dataObj.app_version && cachedHb.app_version) dataObj.app_version = cachedHb.app_version;
        if (!dataObj.storage_mb && cachedHb.storage_mb) dataObj.storage_mb = cachedHb.storage_mb;
        if (cachedHb.last_seen) {
          dataObj.status = "online";
        }
      }
    }
  } catch (e) {}

  var lastRow = devicesSheet.getLastRow();
  var macRowIdx = -1;     // 1-based row on sheet
  var adRowIdx = -1;      // 1-based row on sheet
  var macRowData = null;
  var adRowData = null;
  var pendingChuaMacRows = [];

  if (lastRow > 1) {
    var values = devicesSheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
    for (var i = 0; i < values.length; i++) {
      var rMac = String(values[i][macColIdx] || "").trim().replace(/[:\-]/g, "").toUpperCase();
      var rAd = normalizeAnydeskId(values[i][adColIdx]);

      if (cleanMac && !isPlaceholderMac(cleanMac) && rMac === cleanMac) {
        macRowIdx = i + 2;
        macRowData = values[i];
      }
      if (cleanAd && (rAd === cleanAd || rMac === ("CHUA_MAC_" + cleanAd) || rMac === ("BOX_" + cleanAd))) {
        adRowIdx = i + 2;
        adRowData = values[i];
      }
      if (rMac.indexOf("CHUA_MAC_") === 0 && rAd) {
        pendingChuaMacRows.push({ rowIdx: i + 2, rowData: values[i], ad: rAd });
      }
    }
  }

  // KHÔNG dùng fallback đoán mò theo recent_pending_ad vì nếu một Box khác vừa cắm nguồn
  // chưa đọc kịp AnyDesk ID sẽ cướp nhầm vị trí và Mã IoT của Box người dùng vừa thêm!
  // Chỉ ghép MAC thật vào dòng CHUA_MAC_<anydesk> khi Box gửi LÊN ĐÚNG MÃ ANYDESK ĐÓ!

  var targetRowIdx = -1;
  var existingRowData = null;
  var matchedByAnydesk = false;
  var previousProjects = [];

  if (macRowIdx > 0 && adRowIdx > 0 && macRowIdx !== adRowIdx) {
    // Có cả dòng MAC thật (vd ở Kho thiết bị) và dòng chờ CHUA_MAC_<anydesk> trên Sheet dự án mới -> Gộp lại!
    var macPrevProj = String(macRowData[projColIdx] || "").trim() || "Kho thiết bị";
    var adProj = String(adRowData[projColIdx] || "").trim();
    previousProjects.push(macPrevProj);
    if (adProj && adProj !== macPrevProj) {
      previousProjects.push(adProj);
    }
    if (adProj && adProj !== "Kho thiết bị") {
      macRowData[projColIdx] = adProj;
    }
    // Giữ lại thông tin iot_id, imei_sim, notes nếu dòng AnyDesk có
    for (var c = 0; c < headers.length; c++) {
      if (!macRowData[c] && adRowData[c]) {
        macRowData[c] = adRowData[c];
      }
    }
    targetRowIdx = macRowIdx;
    existingRowData = macRowData;
    matchedByAnydesk = true;
    // Xóa dòng CHUA_MAC_ dư thừa
    devicesSheet.deleteRow(adRowIdx);
    if (adRowIdx < targetRowIdx) {
      targetRowIdx--;
    }
  } else if (adRowIdx > 0) {
    // Khớp theo mã AnyDesk trên Sheet dự án (hoặc CHUA_MAC_<anydesk>)!
    targetRowIdx = adRowIdx;
    existingRowData = adRowData;
    var adExistingProj = String(existingRowData[projColIdx] || "").trim() || "Kho thiết bị";
    previousProjects.push(adExistingProj);
    var oldMacVal = String(existingRowData[macColIdx] || "").trim().toUpperCase();
    if (isPlaceholderMac(oldMacVal) || (cleanMac && !isPlaceholderMac(cleanMac) && oldMacVal !== cleanMac)) {
      matchedByAnydesk = true;
    }
  } else if (macRowIdx > 0) {
    targetRowIdx = macRowIdx;
    existingRowData = macRowData;
    var macExistingProj = String(existingRowData[projColIdx] || "").trim() || "Kho thiết bị";
    previousProjects.push(macExistingProj);
  }

  var statusColIdx = headers.indexOf("status");
  var lastSeenColIdx = headers.indexOf("last_seen");
  var imeiColIdx = headers.indexOf("imei_sim");
  var notesColIdx = headers.indexOf("notes");

  if (targetRowIdx > 0 && existingRowData) {
    var updatedRow = [];
    for (var j = 0; j < headers.length; j++) {
      var colHeader = headers[j].toLowerCase();
      var existingVal = existingRowData[j];
      var incomingVal = dataObj[colHeader];

      if (colHeader === "mac") {
        var existingMacClean = String(existingVal || "").trim().replace(/[:\-]/g, "").toUpperCase();
        // Tuyệt đối không bao giờ ghi đè MAC thật đã có bằng mã tạm CHUA_MAC_
        if (cleanMac && !isPlaceholderMac(cleanMac)) {
          updatedRow.push(cleanMac);
        } else if (existingMacClean && !isPlaceholderMac(existingMacClean)) {
          updatedRow.push(existingMacClean);
        } else {
          updatedRow.push(cleanMac || existingMacClean || (cleanAd ? ("CHUA_MAC_" + cleanAd) : ""));
        }
      } else if (colHeader === "anydesk_id" && cleanAd) {
        updatedRow.push(cleanAd);
      } else if (colHeader === "project") {
        // Giữ nguyên dự án đã gắn trên Sheet nếu dataObj không truyền dự án cụ thể
        var curProjVal = String(existingVal || "").trim();
        if (incomingVal && incomingVal !== "Kho thiết bị") {
          updatedRow.push(incomingVal);
        } else if (curProjVal) {
          updatedRow.push(curProjVal);
        } else {
          updatedRow.push("Kho thiết bị");
        }
      } else if (colHeader === "software") {
        var curSoftVal = String(existingVal || "").trim();
        if (incomingVal && incomingVal !== "Chưa đồng bộ") {
          updatedRow.push(incomingVal);
        } else if (curSoftVal && curSoftVal !== "Chưa đồng bộ") {
          updatedRow.push(curSoftVal);
        } else {
          updatedRow.push(incomingVal || curSoftVal || "Radio 3.6");
        }
      } else if (colHeader === "status") {
        var curStVal = String(existingVal || "").trim();
        if (incomingVal && !(incomingVal === "offline" && curStVal === "online" && isPlaceholderMac(cleanMac))) {
          updatedRow.push(incomingVal);
        } else {
          updatedRow.push(curStVal || incomingVal || "offline");
        }
      } else if (colHeader === "qa_date") {
        var existingQa = normalizeQaDateValue(existingVal);
        var incomingQa = normalizeQaDateValue(incomingVal);
        if (dataObj._forceQaDate && incomingVal !== undefined) {
          updatedRow.push(incomingQa);
        } else if (existingQa) {
          updatedRow.push(existingQa);
        } else if (incomingQa) {
          updatedRow.push(incomingQa);
        } else {
          updatedRow.push("");
        }
      } else if (incomingVal !== undefined && incomingVal !== "") {
        updatedRow.push(incomingVal);
      } else {
        updatedRow.push(existingVal);
      }
    }
    // Tự động đóng dấu qa_date nếu chưa có và đã đạt điều kiện QA (Admin thêm/sửa có dự án + Mã IoT hoặc dự án lỗi)
    if (qaDateColIdx !== -1 && dataObj._allowAutoQaStamp && !normalizeQaDateValue(updatedRow[qaDateColIdx])) {
      var finalRowProj = projColIdx !== -1 ? String(updatedRow[projColIdx] || "").trim() : "";
      var finalRowIot = iotColIdx !== -1 ? String(updatedRow[iotColIdx] || "").trim() : "";
      if (shouldAutoStampQaDate(finalRowProj, finalRowIot)) {
        updatedRow[qaDateColIdx] = getVietnamDateString();
      }
    }
    devicesSheet.getRange(targetRowIdx, 1, 1, headers.length).setValues([updatedRow]);
    var updatedLastSeen = lastSeenColIdx !== -1 ? updatedRow[lastSeenColIdx] : "";
    if (updatedLastSeen instanceof Date) updatedLastSeen = updatedLastSeen.toISOString();
    return {
      row: targetRowIdx,
      isNew: false,
      matchedByAnydesk: matchedByAnydesk,
      mac: String(updatedRow[macColIdx] || cleanMac),
      anydesk_id: adColIdx !== -1 ? normalizeAnydeskId(updatedRow[adColIdx] || cleanAd) : cleanAd,
      iot_id: iotColIdx !== -1 ? String(updatedRow[iotColIdx] || "").trim() : String(dataObj.iot_id || "").trim(),
      project: String(updatedRow[projColIdx] || "Kho thiết bị"),
      software: String(updatedRow[softColIdx] || ""),
      mac_ics: icsColIdx !== -1 ? String(updatedRow[icsColIdx] || "") : "",
      imei_sim: imeiColIdx !== -1 ? String(updatedRow[imeiColIdx] || "") : String(dataObj.imei_sim || ""),
      notes: notesColIdx !== -1 ? String(updatedRow[notesColIdx] || "") : String(dataObj.notes || ""),
      qa_date: qaDateColIdx !== -1 ? normalizeQaDateValue(updatedRow[qaDateColIdx]) : "",
      status: statusColIdx !== -1 ? String(updatedRow[statusColIdx] || "offline") : "offline",
      last_seen: String(updatedLastSeen || ""),
      previousProjects: previousProjects
    };
  } else {
    // Thiết bị hoàn toàn mới chưa có trong bất kỳ Sheet dự án nào
    var newRow = [];
    var defaultProj = dataObj.project || "Kho thiết bị";
    var defaultSoft = dataObj.software || "Radio 3.6";
    var finalNewMac = cleanMac || (cleanAd ? ("CHUA_MAC_" + cleanAd) : "");
    var defaultStatus = dataObj.status || (isPlaceholderMac(finalNewMac) ? "offline" : "online");
    var finalNewQaDate = normalizeQaDateValue(dataObj.qa_date);
    if (!finalNewQaDate && dataObj._allowAutoQaStamp && shouldAutoStampQaDate(defaultProj, dataObj.iot_id)) {
      finalNewQaDate = getVietnamDateString();
    }
    for (var col = 0; col < headers.length; col++) {
      var hName = headers[col].toLowerCase();
      if (hName === "mac") newRow.push(finalNewMac);
      else if (hName === "anydesk_id") newRow.push(cleanAd);
      else if (hName === "project") newRow.push(defaultProj);
      else if (hName === "software") newRow.push(defaultSoft);
      else if (hName === "status") newRow.push(defaultStatus);
      else if (hName === "qa_date") newRow.push(finalNewQaDate);
      else if (dataObj[hName] !== undefined) newRow.push(dataObj[hName]);
      else newRow.push("");
    }
    devicesSheet.appendRow(newRow);
    return {
      row: devicesSheet.getLastRow(),
      isNew: true,
      matchedByAnydesk: false,
      mac: finalNewMac,
      anydesk_id: cleanAd,
      iot_id: String(dataObj.iot_id || "").trim(),
      project: defaultProj,
      software: defaultSoft,
      mac_ics: String(dataObj.mac_ics || ""),
      imei_sim: String(dataObj.imei_sim || ""),
      notes: String(dataObj.notes || ""),
      qa_date: finalNewQaDate,
      status: defaultStatus,
      last_seen: String(dataObj.last_seen || ""),
      previousProjects: []
    };
  }
}

/**
 * Đọc toàn bộ các row dữ liệu của sheet thành mảng Object (key theo tên header).
 */
function getSheetRowsAsObjects(sheet) {
  var lastRow = sheet.getLastRow();
  var headers = getSheetHeaders(sheet);
  if (lastRow <= 1 || headers.length === 0) {
    return [];
  }

  var values = sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
  var rows = [];
  for (var i = 0; i < values.length; i++) {
    var obj = { _rowIndex: i + 2 };
    for (var j = 0; j < headers.length; j++) {
      var colName = headers[j];
      var cellVal = values[i][j];
      if (cellVal instanceof Date) {
        if (String(colName || "").toLowerCase() === "qa_date") {
          cellVal = normalizeQaDateValue(cellVal);
        } else {
          cellVal = cellVal.toISOString();
        }
      }
      obj[colName] = (cellVal !== null && cellVal !== undefined) ? cellVal : "";
    }
    rows.push(obj);
  }
  return rows;
}

/**
 * Parse tham số từ e (query parameter và JSON body nếu có).
 */
function extractRequestParams(e) {
  var params = {};

  if (e && e.parameter) {
    for (var p in e.parameter) {
      params[p] = e.parameter[p];
    }
  }

  if (e && e.postData && e.postData.contents) {
    try {
      var parsedBody = JSON.parse(e.postData.contents);
      if (typeof parsedBody === "object" && parsedBody !== null) {
        for (var b in parsedBody) {
          params[b] = parsedBody[b];
        }
      }
    } catch (parseErr) {
      // Trường hợp không phải JSON thuần (ví dụ raw text / x-www-form-urlencoded)
      params._rawBody = e.postData.contents;
    }
  }

  return params;
}

// ==============================================================================
// HTTP ENTRY POINTS
// ==============================================================================

/**
 * Xử lý HTTP GET request.
 */
function doGet(e) {
  try {
    var params = extractRequestParams(e);
    var action = params.action ? String(params.action).trim() : "";
    var result = routeAction(action, params);
    return jsonResponse(result);
  } catch (error) {
    return jsonResponse(errorResponse(error.message || String(error)));
  }
}

/**
 * Xử lý HTTP POST request.
 */
function doPost(e) {
  try {
    var params = extractRequestParams(e);
    var action = params.action ? String(params.action).trim() : "";
    // Tương thích ngược với bộ cài kho LAN bản cũ gửi {sheet_name, sheet_type, anydesk_id, mac} không có trường action
    if (!action && params.mac && (params.anydesk_id || params.sheet_name || params.sheet_type)) {
      action = "register_device";
      if (!params.project && params.sheet_name) {
        var legacySheet = String(params.sheet_name).trim();
        params.project = (legacySheet === "Android Mới") ? "Kho thiết bị" : legacySheet;
      }
      if (!params.software && String(params.sheet_name || "").trim() === "Android Mới") {
        params.software = "Radio 3.6 (Test)";
      }
    }
    var result = routeAction(action, params);
    return jsonResponse(result);
  } catch (error) {
    return jsonResponse(errorResponse(error.message || String(error)));
  }
}

// ==============================================================================
// ADMIN AUTHENTICATION & SECURITY MODULE (SHA-256 DOUBLE-HASH + PEPPER)
// ==============================================================================

var SERVER_PEPPER = "SGL_SERVER_PEPPER_2026";
// SHA-256(clientToken + ":SGL_SERVER_PEPPER_2026") — Không lưu trực tiếp clientToken trong mã nguồn
var EXPECTED_SERVER_HASH = "9a2ab7e32ba82f927abcd5fa6e9ad5d0db04fbccafee5597153184a5284b32a4";
var AUTH_FAIL_CACHE_KEY = "sgl_auth_fail_count_v1";
var UNAUTH_REG_RATE_KEY = "sgl_unauth_reg_rate_v1";

/**
 * Băm chuỗi sang SHA-256 Hex chữ thường trên Google Apps Script.
 */
function sha256HexServer(inputStr) {
  var rawBytes = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    String(inputStr || ""),
    Utilities.Charset.UTF_8
  );
  var hex = "";
  for (var i = 0; i < rawBytes.length; i++) {
    var b = rawBytes[i];
    if (b < 0) b += 256;
    var bHex = b.toString(16);
    if (bHex.length === 1) bHex = "0" + bHex;
    hex += bHex;
  }
  return hex.toLowerCase();
}

function isSupabaseBearerToken(token) {
  var t = String(token || "").trim();
  return t.indexOf("sgl_sess_") === 0 || t.indexOf("sgl_svc_") === 0;
}

/**
 * Kiểm tra request có mang auth_token hợp lệ của Quản trị viên hay không.
 * Hỗ trợ nâng cấp tự động lên khóa V2 trong PropertiesService để vô hiệu hóa các hash cũ trên Git.
 * Khi LEGACY_AUTH_DISABLED = "true", vô hiệu hóa hoàn toàn cả hash cũ lẫn V2.
 */
function isAdminAuthenticated(params) {
  if (!params) return false;
  var token = params.auth_token ? String(params.auth_token).trim() : "";
  var legacyToken = params.legacy_token ? String(params.legacy_token).trim() : "";
  if (!token && !legacyToken) return false;

  try {
    var legacyDisabled = String(PropertiesService.getScriptProperties().getProperty("LEGACY_AUTH_DISABLED") || "").trim().toLowerCase();
    if (legacyDisabled === "true" || legacyDisabled === "1" || legacyDisabled === "yes") {
      return false;
    }
  } catch (e) {}

  var cache = CacheService.getScriptCache();
  try {
    var failCountStr = cache.get(AUTH_FAIL_CACHE_KEY);
    var failCount = failCountStr ? parseInt(failCountStr, 10) : 0;
    if (failCount >= 15) {
      return false; // Tạm khóa xác thực 60 giây nếu bị dò token sai quá 15 lần
    }
  } catch (e) {}

  var v2ServerHash = "";
  try {
    v2ServerHash = PropertiesService.getScriptProperties().getProperty("ADMIN_V2_SERVER_HASH") || "";
  } catch (e) {}

  var computedTokenHash = token ? sha256HexServer(token + ":" + SERVER_PEPPER) : "";
  var computedLegacyHash = legacyToken ? sha256HexServer(legacyToken + ":" + SERVER_PEPPER) : "";

  if (v2ServerHash) {
    // Khi khóa V2 đã được kích hoạt trong PropertiesService: bắt buộc khớp khóa V2 (chặn hoàn toàn hash cũ)
    if (computedTokenHash && computedTokenHash === v2ServerHash) {
      return true;
    }
  } else {
    // Trước khi khóa V2 được kích hoạt lần đầu: chấp nhận khớp EXPECTED_SERVER_HASH
    if (computedTokenHash === EXPECTED_SERVER_HASH || computedLegacyHash === EXPECTED_SERVER_HASH) {
      return true;
    }
  }

  try {
    var curFail = parseInt(cache.get(AUTH_FAIL_CACHE_KEY) || "0", 10);
    cache.put(AUTH_FAIL_CACHE_KEY, String(curFail + 1), 60);
  } catch (e) {}
  return false;
}

/**
 * Trả về lỗi UNAUTHORIZED nếu chưa xác thực Admin, hoặc null nếu hợp lệ.
 */
function requireAdminAuth(params) {
  if (!isAdminAuthenticated(params)) {
    return {
      status: "error",
      code: "UNAUTHORIZED",
      message: "Từ chối truy cập: Yêu cầu xác thực Quản trị viên (Invalid or missing auth_token)."
    };
  }
  return null;
}

var GAS_ACTION_PERMISSIONS = {
  "assign_project": "devices.edit",
  "update_iot_id": "devices.edit",
  "set_qa_date": "qa.manage",
  "get_qa_logs": "qa.view",
  "delete_qa_log": "qa.manage",
  "sync_qa_logs_from_supabase": "settings.manage",
  "create_task": "ota.deploy",
  "save_template": "templates.manage",
  "batch_import_devices": "devices.import",
  "sync_project_sheets": "settings.manage",
  "sync_dashboard": "settings.manage",
  "cleanup_google_sheet": "settings.manage",
  "get_devices": "devices.view",
  "get_templates": "ota.deploy",
  "get_tasks": "ota.deploy",
  "verify_auth": null,
  "get_external_sheet_config": "settings.manage",
  "save_external_sheet_config": "settings.manage",
  "sync_device_to_external_sheet": "devices.import",
  "get_cmsiot_config_status": "settings.manage",
  "save_cmsiot_config": "settings.manage",
  "get_iot_statuses": "devices.check_iot",
  "set_legacy_auth_disabled": "users.manage",
  "set_system_kill_switch": "users.manage"
};

/**
 * Xác thực session_token (sgl_sess_...) hoặc Service Token (sgl_svc_...) qua Supabase RPC và cache 60 giây.
 */
function resolveSupabaseActorFromGas(params) {
  if (!params) return null;
  var token = params.session_token ? String(params.session_token).trim() : (params.auth_token ? String(params.auth_token).trim() : "");
  if (!isSupabaseBearerToken(token)) return null;

  var cache = null;
  var cacheKey = "";
  try {
    cache = CacheService.getScriptCache();
    cacheKey = "sgl_rbac_actor_" + sha256HexServer(token).slice(0, 32);
    var cachedStr = cache.get(cacheKey);
    if (cachedStr) {
      var cachedObj = JSON.parse(cachedStr);
      if (cachedObj && cachedObj.username) return cachedObj;
    }
  } catch (e) {}

  try {
    var res = callSupabaseRpcFromGas({ action: "verify_auth", auth_token: token });
    if (res && res.status === "ok" && res.user && res.user.username) {
      if (cache && cacheKey) {
        try { cache.put(cacheKey, JSON.stringify(res.user), 60); } catch (ce) {}
      }
      return res.user;
    }
  } catch (err) {
    Logger.log("resolveSupabaseActorFromGas error: " + err.message);
  }
  return null;
}

function isAllowedCloudPrintUrl(url) {
  var clean = String(url || "").trim();
  return /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.trycloudflare\.com\/?$/i.test(clean);
}

/**
 * Kiểm tra payload save_template có phải đồng bộ cấu hình Host máy in (sgl_printer_config) hay không.
 */
function isPrinterConfigTemplatePayload(params) {
  if (!params) return false;
  var templateName = params.template_name ? String(params.template_name).trim() : "";
  if (templateName !== "sgl_printer_config") return false;
  try {
    var parsed = typeof params.steps_json === "object"
      ? params.steps_json
      : JSON.parse(String(params.steps_json || "[]"));
    return Array.isArray(parsed)
      && parsed.length === 1
      && parsed[0]
      && parsed[0].action === "printer_server";
  } catch (e) {
    return false;
  }
}

/**
 * Kiểm tra quyền cho từng action (hỗ trợ cả token admin cũ và session RBAC từ Supabase).
 */
function requireActionAuth(action, params) {
  if (isAdminAuthenticated(params)) {
    return null;
  }

  var token = params && (params.session_token ? String(params.session_token).trim() : (params.auth_token ? String(params.auth_token).trim() : ""));
  if (isSupabaseBearerToken(token)) {
    var actor = resolveSupabaseActorFromGas(params);
    if (!actor) {
      return {
        status: "error",
        code: "UNAUTHORIZED",
        message: "Từ chối truy cập: Phiên đăng nhập không hợp lệ hoặc đã hết hạn."
      };
    }
    var reqPerm = GAS_ACTION_PERMISSIONS[action];
    if (action === "save_template" && isPrinterConfigTemplatePayload(params)) {
      reqPerm = "devices.print_host";
    }
    var perms = Array.isArray(actor.permissions) ? actor.permissions : [];
    var isAutoExtSync = action === "sync_device_to_external_sheet"
      && params
      && (params.auto === true || String(params.auto || "").toLowerCase() === "true");
    if (isAutoExtSync) {
      if (perms.indexOf("devices.import") === -1 && perms.indexOf("devices.edit") === -1) {
        return {
          status: "error",
          code: "FORBIDDEN",
          message: "Bạn không có quyền thực hiện chức năng này (devices.edit / devices.import)."
        };
      }
    } else if (reqPerm) {
      if (perms.indexOf(reqPerm) === -1) {
        return {
          status: "error",
          code: "FORBIDDEN",
          message: "Bạn không có quyền thực hiện chức năng này (" + reqPerm + ")."
        };
      }
    }
    return null;
  }

  return requireAdminAuth(params);
}

function resolveGasActorForScope(params) {
  if (isAdminAuthenticated(params)) {
    return null;
  }
  return resolveSupabaseActorFromGas(params);
}

function isGasProjectAllowed(actor, projectName) {
  if (!actor || !Array.isArray(actor.allowed_projects) || actor.allowed_projects.length === 0) {
    return true;
  }
  var target = String(projectName || "").trim() || "Kho thiết bị";
  var targetLower = target.toLowerCase();
  for (var i = 0; i < actor.allowed_projects.length; i++) {
    if (String(actor.allowed_projects[i] || "").trim().toLowerCase() === targetLower) {
      return true;
    }
  }
  return false;
}

/**
 * Cơ chế bind_v2_auth cũ đã bị vô hiệu hóa vì lý do bảo mật.
 */
function handleBindV2Auth(params) {
  return {
    status: "error",
    code: "DEPRECATED",
    message: "Cơ chế bind_v2_auth cũ đã bị vô hiệu hóa vì lý do bảo mật. Vui lòng dùng Service Token (sgl_svc_...)."
  };
}

/**
 * Bật/tắt chế độ Legacy Auth trên Google Apps Script để đồng bộ với Supabase.
 */
function handleSetLegacyAuthDisabled(params) {
  var raw = params && params.disabled !== undefined ? String(params.disabled).trim().toLowerCase() : "true";
  var disabled = !(raw === "false" || raw === "0" || raw === "no");
  try {
    var props = PropertiesService.getScriptProperties();
    props.setProperty("LEGACY_AUTH_DISABLED", disabled ? "true" : "false");
    if (disabled && typeof props.deleteProperty === "function") {
      props.deleteProperty("ADMIN_V2_SERVER_HASH");
    }
  } catch (e) {
    return errorResponse("Không thể cập nhật LEGACY_AUTH_DISABLED trong PropertiesService: " + e.message);
  }
  return {
    status: "ok",
    legacy_auth_disabled: disabled,
    message: disabled
      ? "Đã tắt vĩnh viễn Legacy Auth trên Google Apps Script."
      : "Đã bật lại chế độ tương thích Legacy Auth trên Google Apps Script."
  };
}

var KILL_SWITCH_CACHE_KEY = "sgl_kill_switch_state_v1";
var KILL_SWITCH_DEFAULT_MSG = "Hệ thống đang tạm ngưng hoạt động theo lệnh Quản trị viên.";

/**
 * Đọc trạng thái Phích Cắm Hệ Thống từ Supabase (cache 15 giây + dự phòng PropertiesService).
 */
function getKillSwitchStateFromSupabase(forceRefresh) {
  var cache = null;
  if (!forceRefresh) {
    try {
      cache = CacheService.getScriptCache();
      var cached = cache.get(KILL_SWITCH_CACHE_KEY);
      if (cached) {
        var parsedCache = JSON.parse(cached);
        if (parsedCache && typeof parsedCache.enabled === "boolean") {
          return parsedCache;
        }
      }
    } catch (e) {}
  }

  try {
    var res = callSupabaseRpcFromGas({ action: "get_system_status" });
    if (res && res.status === "ok" && res.kill_switch) {
      var ks = {
        enabled: !!res.kill_switch.enabled,
        message: String(res.kill_switch.message || KILL_SWITCH_DEFAULT_MSG),
        updated_by: String(res.kill_switch.updated_by || ""),
        updated_at: String(res.kill_switch.updated_at || "")
      };
      try {
        if (!cache) cache = CacheService.getScriptCache();
        cache.put(KILL_SWITCH_CACHE_KEY, JSON.stringify(ks), 15);
      } catch (ce) {}
      try {
        var props = PropertiesService.getScriptProperties();
        props.setProperty("SYSTEM_KILL_SWITCH_ENABLED", ks.enabled ? "true" : "false");
        props.setProperty("SYSTEM_KILL_SWITCH_MESSAGE", ks.message);
      } catch (pe) {}
      return ks;
    }
  } catch (err) {
    Logger.log("getKillSwitchStateFromSupabase warning: " + err.message);
  }

  // Fallback sang PropertiesService cục bộ nếu Supabase tạm lỗi kết nối
  var fallbackEnabled = false;
  var fallbackMsg = KILL_SWITCH_DEFAULT_MSG;
  try {
    var p = PropertiesService.getScriptProperties();
    var raw = String(p.getProperty("SYSTEM_KILL_SWITCH_ENABLED") || "").trim().toLowerCase();
    fallbackEnabled = (raw === "true" || raw === "1" || raw === "yes" || raw === "on");
    var savedMsg = String(p.getProperty("SYSTEM_KILL_SWITCH_MESSAGE") || "").trim();
    if (savedMsg) fallbackMsg = savedMsg;
  } catch (e2) {}

  return {
    enabled: fallbackEnabled,
    message: fallbackMsg,
    updated_by: "",
    updated_at: ""
  };
}

function isKillSwitchOperatorGas(params) {
  if (isAdminAuthenticated(params)) {
    return true;
  }
  var actor = resolveSupabaseActorFromGas(params);
  if (!actor) return false;
  if (actor.role === "super_admin") return true;
  if (actor.role === "service" && actor.service_scope === "full_service") return true;
  return false;
}

function handleGetSystemStatus() {
  var ks = getKillSwitchStateFromSupabase(true);
  return {
    status: "ok",
    system_enabled: !ks.enabled,
    kill_switch: ks,
    backend: "gas",
    server_time: new Date().toISOString()
  };
}

function handleSetSystemKillSwitch(params) {
  if (!isKillSwitchOperatorGas(params)) {
    return {
      status: "error",
      code: "FORBIDDEN",
      message: "Chỉ Quản trị tối cao (super_admin) mới được phép bật/tắt phích cắm hệ thống."
    };
  }
  var raw = params && params.enabled !== undefined ? String(params.enabled).trim().toLowerCase() : "";
  var enabled;
  if (raw === "true" || raw === "1" || raw === "yes" || raw === "on") {
    enabled = true;
  } else if (raw === "false" || raw === "0" || raw === "no" || raw === "off") {
    enabled = false;
  } else {
    return errorResponse("Tham số enabled không hợp lệ (true/false).");
  }
  var msg = String((params && params.message) || "").trim() || KILL_SWITCH_DEFAULT_MSG;
  var nowIso = new Date().toISOString();
  var ks = {
    enabled: enabled,
    message: msg,
    updated_by: "super_admin",
    updated_at: nowIso
  };
  try {
    var props = PropertiesService.getScriptProperties();
    props.setProperty("SYSTEM_KILL_SWITCH_ENABLED", enabled ? "true" : "false");
    props.setProperty("SYSTEM_KILL_SWITCH_MESSAGE", msg);
  } catch (e) {}
  try {
    CacheService.getScriptCache().put(KILL_SWITCH_CACHE_KEY, JSON.stringify(ks), 15);
  } catch (ce) {}
  return {
    status: "ok",
    system_enabled: !enabled,
    kill_switch: ks,
    message: enabled
      ? "Đã đồng bộ trạng thái NGẮT PHÍCH CẮM trên Google Apps Script."
      : "Đã đồng bộ trạng thái BẬT LẠI hệ thống trên Google Apps Script."
  };
}

/**
 * Kiểm tra kịch bản steps_json không chứa các lệnh phá hủy hệ thống trái phép.
 */
function validateSafeStepsJson(stepsJsonStr) {
  var s = String(stepsJsonStr || "");
  var dangerousPatterns = [
    /rm\s+-rf\s+\/\b/i,
    /\bmkfs\b/i,
    /\bdd\s+if=/i,
    /\breboot\s+bootloader\b/i,
    /\/dev\/tcp\//i,
    /\bnc\s+-e\b/i,
    /\bncat\b/i
  ];
  for (var i = 0; i < dangerousPatterns.length; i++) {
    if (dangerousPatterns[i].test(s)) {
      return "Từ chối kịch bản: Phát hiện lệnh hệ thống nguy hiểm bị cấm.";
    }
  }
  return null;
}

/**
 * Bộ định tuyến (Router) chuyển tiếp action tới handler tương ứng.
 */
function routeAction(action, params) {
  if (!action) {
    var statusKs = getKillSwitchStateFromSupabase(false);
    return {
      status: "ok",
      version: "2.3.0-killswitch",
      system_enabled: !statusKs.enabled,
      kill_switch: statusKs,
      message: statusKs.enabled ? statusKs.message : "Radio Device Manager Backend API is online (Auth Enforced)",
      timestamp: new Date().toISOString()
    };
  }

  if (action === "get_system_status") {
    return handleGetSystemStatus();
  }

  if (action === "set_system_kill_switch") {
    var ksAuthErr = requireActionAuth(action, params);
    if (ksAuthErr) return ksAuthErr;
    return handleSetSystemKillSwitch(params);
  }

  // Kiểm tra Phích Cắm Hệ Thống trước mọi hành động khác (chặn cả Box Agent & User thường)
  var activeKs = getKillSwitchStateFromSupabase(false);
  if (activeKs && activeKs.enabled && !isKillSwitchOperatorGas(params)) {
    return {
      status: "error",
      code: "SYSTEM_DISABLED",
      system_enabled: false,
      pending_task: null,
      kill_switch: activeKs,
      message: activeKs.message || KILL_SWITCH_DEFAULT_MSG
    };
  }

  // Các hành động Quản trị / Phân quyền bắt buộc phải có phiên hợp lệ
  if (Object.prototype.hasOwnProperty.call(GAS_ACTION_PERMISSIONS, action)) {
    var authErr = requireActionAuth(action, params);
    if (authErr) return authErr;
  }

  switch (action) {
    // Auth & Security Actions
    case "bind_v2_auth":
      return handleBindV2Auth(params);
    case "set_legacy_auth_disabled":
      return handleSetLegacyAuthDisabled(params);
    case "verify_auth": {
      var gasActor = resolveSupabaseActorFromGas(params);
      if (gasActor) {
        return { status: "ok", authenticated: true, user: gasActor, version: "5.0.0-rbac" };
      }
      return { status: "ok", authenticated: true, version: "2.2.0-auth-secured" };
    }

    // POST Actions (Agent & Admin)
    case "heartbeat":
      return handleHeartbeat(params);
    case "claim_task":
      return handleClaimTask(params);
    case "complete_task":
      return handleCompleteTask(params);
    case "register_device":
      return handleRegisterDevice(params);
    case "update_iot_id":
      return handleUpdateIotId(params);
    case "assign_project":
      return handleAssignProject(params);
    case "set_qa_date":
      return handleSetQaDate(params);
    case "get_qa_logs":
      return handleGetQaLogs(params);
    case "delete_qa_log":
      return handleDeleteQaLog(params);
    case "sync_qa_logs_from_supabase":
      return handleSyncQaLogsFromSupabase(params);
    case "create_task":
      return handleCreateTask(params);
    case "save_template":
      return handleSaveTemplate(params);
    case "batch_import_devices":
      return handleBatchImportDevices(params);
    case "sync_project_sheets":
      return handleSyncProjectSheets(params);
    case "sync_dashboard":
      return handleSyncDashboard(params);
    case "cleanup_google_sheet":
      return handleCleanupGoogleSheet(params);

    // GET Actions (Admin)
    case "get_devices":
      return handleGetDevices(params);
    case "get_templates":
      return handleGetTemplates(params);
    case "get_tasks":
      return handleGetTasks(params);

    // External Google Sheet Auto-Sync Actions (Admin + Box Bridge)
    case "get_external_sheet_config":
      return handleGetExternalSheetConfig();
    case "save_external_sheet_config":
      return handleSaveExternalSheetConfig(params);
    case "sync_device_to_external_sheet":
      return handleSyncDeviceToExternalSheet(params);
    case "box_external_sync":
      return handleBoxExternalSync(params);

    // SaigonIoT CMS On-Demand Lookup Actions (Admin)
    case "get_cmsiot_config_status":
      return handleGetCmsIotConfigStatus();
    case "save_cmsiot_config":
      return handleSaveCmsIotConfig(params);
    case "get_iot_statuses":
      return handleGetIotStatuses(params);

    default:
      return errorResponse("Hành động không hợp lệ: " + action);
  }
}

// ==============================================================================
// BUSINESS LOGIC HANDLERS
// ==============================================================================

// ==============================================================================
// HIGH-THROUGHPUT CACHE & BATCH FLUSH ENGINE (CHỊU TẢI 2.000+ BOX)
// ==============================================================================

var PENDING_TASKS_CACHE_KEY = "sgl_pending_tasks_map_v1";
var LAST_FLUSH_TS_KEY = "sgl_last_sheet_flush_ts_v1";
var NEW_HB_MACS_KEY = "sgl_new_hb_macs_v1";
var FLUSH_INTERVAL_MS = 5 * 60 * 1000; // Ghi gộp xuống Sheet tối đa 1 lần / 5 phút (API đọc realtime từ RAM Cache)

/**
 * Xóa cache nhiệm vụ đang chờ khi có thay đổi (create_task, claim_task, complete_task, save_template).
 */
function invalidatePendingTasksCache() {
  try {
    CacheService.getScriptCache().remove(PENDING_TASKS_CACHE_KEY);
  } catch (e) {}
}

/**
 * Đọc nhiệm vụ đang chờ của 1 MAC từ bộ nhớ đệm RAM (chỉ mất ~2ms, không cần đọc Sheet).
 * Nếu cache hết hạn (90 giây), tự động nạp lại từ bảng Tasks + Templates.
 */
function getPendingTaskFromCacheOrSheet(mac) {
  if (!mac) return null;
  var cleanMacLower = String(mac).trim().toLowerCase();
  var cache = CacheService.getScriptCache();

  try {
    var cachedStr = cache.get(PENDING_TASKS_CACHE_KEY);
    if (cachedStr) {
      var taskMap = JSON.parse(cachedStr);
      return taskMap[cleanMacLower] || null;
    }
  } catch (e) {}

  // Cache miss -> Đọc từ Sheet Tasks + Templates 1 lần và lưu vào RAM 90 giây
  try {
    var tasksSheet = getSheet("Tasks");
    var templatesSheet = getSheet("Templates");
    var allTasks = getSheetRowsAsObjects(tasksSheet);
    var allTemplates = getSheetRowsAsObjects(templatesSheet);

    var tplMap = {};
    for (var i = 0; i < allTemplates.length; i++) {
      var tName = String(allTemplates[i].template_name || "").trim().toLowerCase();
      if (tName) {
        tplMap[tName] = allTemplates[i].steps_json || "[]";
      }
    }

    // Sắp xếp tăng dần theo created_at
    var pendingTasks = allTasks.filter(function(t) {
      return String(t.status || "").trim().toLowerCase() === "pending";
    });
    pendingTasks.sort(function(a, b) {
      var tA = new Date(a.created_at).getTime() || 0;
      var tB = new Date(b.created_at).getTime() || 0;
      return tA - tB;
    });

    var newMap = {};
    for (var j = 0; j < pendingTasks.length; j++) {
      var pt = pendingTasks[j];
      var targetMac = String(pt.target_mac || "").trim().toLowerCase();
      if (targetMac && !newMap[targetMac]) {
        var tplName = String(pt.template_name || "").trim();
        newMap[targetMac] = {
          task_id: String(pt.task_id || ""),
          template_name: tplName,
          steps_json: tplMap[tplName.toLowerCase()] || "[]"
        };
      }
    }

    try {
      cache.put(PENDING_TASKS_CACHE_KEY, JSON.stringify(newMap), 90);
    } catch (cachePutErr) {}

    return newMap[cleanMacLower] || null;
  } catch (err) {
    return null;
  }
}

/**
 * Helper đọc hàng loạt key từ CacheService (chia nhỏ mỗi mẻ 500 keys để vượt giới hạn getAll).
 */
function getCacheBatch(cache, keys) {
  var result = {};
  if (!keys || keys.length === 0) return result;
  var CHUNK_SIZE = 500;
  for (var i = 0; i < keys.length; i += CHUNK_SIZE) {
    var chunk = keys.slice(i, i + CHUNK_SIZE);
    try {
      var part = cache.getAll(chunk);
      if (part) {
        for (var k in part) {
          result[k] = part[k];
        }
      }
    } catch (e) {}
  }
  return result;
}

/**
 * Thực thi các lời gọi mạng ra ngoài (External Google Sheet & Supabase RPC)
 * SAU KHI đã giải phóng ScriptLock cục bộ để tránh nghẽn khóa và hết quota chờ.
 */
function runFlushExternalIo(extSyncQueue, supabaseForwardQueue) {
  if (extSyncQueue && extSyncQueue.length > 0) {
    try {
      syncDevicesBatchToExternalSheet(extSyncQueue.slice(0, 30));
    } catch (extErr) {
      Logger.log("syncDevicesBatchToExternalSheet error in flushCachedHeartbeatsToSheet: " + extErr.message);
    }
  }

  if (supabaseForwardQueue && supabaseForwardQueue.length > 0) {
    try {
      forwardHeartbeatsBatchToSupabase(supabaseForwardQueue);
    } catch (sbErr) {
      Logger.log("forwardHeartbeatsBatchToSupabase error in flushCachedHeartbeatsToSheet: " + sbErr.message);
    }
  }
}

/**
 * Hàm Ghi Gộp Hàng Loạt (Batch Flush):
 * Gom toàn bộ nhịp sống (Heartbeat) của hàng nghìn Box đang lưu trong RAM Cache
 * và ghi xuống bảng Devices chỉ bằng 1 lệnh setValues() duy nhất!
 */
function flushCachedHeartbeatsToSheet(options) {
  options = options || {};
  var acquiredLock = null;
  // Khi chạy trực tiếp từ Trigger định kỳ 5 phút hoặc Menu Sheet (chưa có ScriptLock),
  // bắt buộc phải lấy ScriptLock để tránh ghi đè song song với register_device / update_iot_id!
  if (!options.hasLock) {
    var selfLock = LockService.getScriptLock();
    if (!selfLock.tryLock(3000)) {
      return { dirty: false, changedProjects: [], skippedDueToLock: true };
    }
    acquiredLock = selfLock;
  }

  try {
  var cache = CacheService.getScriptCache();

  // 1. Tách ingestProjectSheetsToMaster khỏi vòng flush định kỳ để tránh quét toàn bộ các tab Sheet mỗi chu kỳ.
  // Chỉ quét các tab dự án mới khi được yêu cầu tường minh (options.runIngest === true).
  if (options.runIngest === true && !options.skipIngest) {
    try {
      ingestProjectSheetsToMaster();
    } catch (e) {}
  }

  var devicesSheet = getSheet("Devices");
  var requiredCols = [
    "mac", "anydesk_id", "project", "software", "mac_ics",
    "status", "last_seen", "app_version", "storage_mb", "task_id",
    "iot_id", "imei_sim", "notes"
  ];
  var headers = ensureHeaders(devicesSheet, requiredCols);
  var macIdx = headers.indexOf("mac");
  var adIdx = headers.indexOf("anydesk_id");
  var projIdx = headers.indexOf("project");
  var softIdx = headers.indexOf("software");
  var icsIdx = headers.indexOf("mac_ics");
  var iotIdx = headers.indexOf("iot_id");
  var statusIdx = headers.indexOf("status");
  var lastSeenIdx = headers.indexOf("last_seen");
  var appVerIdx = headers.indexOf("app_version");
  var storageIdx = headers.indexOf("storage_mb");
  var taskIdx = headers.indexOf("task_id");

  var lastRow = devicesSheet.getLastRow();
  var values = lastRow > 1 ? devicesSheet.getRange(2, 1, lastRow - 1, headers.length).getValues() : [];

  // Danh sách các MAC mới gửi heartbeat nhưng có thể chưa nằm trong bảng Devices (hoặc đang là CHUA_MAC_)
  var extraMacs = [];
  try {
    var rawExtra = cache.get(NEW_HB_MACS_KEY);
    if (rawExtra) extraMacs = JSON.parse(rawExtra);
  } catch (e) {}

  var cacheKeysObj = {};
  for (var i = 0; i < values.length; i++) {
    var rMac = String(values[i][macIdx] || "").trim().replace(/[:\-]/g, "").toUpperCase();
    var rAd = normalizeAnydeskId(values[i][adIdx]);
    if (rMac) cacheKeysObj["hb_" + rMac] = true;
    if (rAd) cacheKeysObj["hbad_" + rAd] = true;
  }
  for (var m = 0; m < extraMacs.length; m++) {
    cacheKeysObj["hb_" + extraMacs[m]] = true;
  }

  var allCacheKeys = Object.keys(cacheKeysObj);
  var cachedMap = getCacheBatch(cache, allCacheKeys);

  var nowMs = new Date().getTime();
  var OFFLINE_THRESHOLD_MS = 12 * 60 * 1000;
  var dirtySheet = false;
  var matchedNewBoxOrSoft = false;
  var changedProjects = {};
  var handledMacs = {};
  var changedRowIndices = [];
  var extSyncQueue = [];
  var supabaseForwardQueue = [];
  var changedProjList = [];
  var isDirtyResult = false;

  for (var r = 0; r < values.length; r++) {
    var row = values[r];
    var rowChanged = false;
    var resolvedRealMacOrIcs = false;
    var rowMac = String(row[macIdx] || "").trim().replace(/[:\-]/g, "").toUpperCase();
    var rowAd = normalizeAnydeskId(row[adIdx]);
    var rowProj = String(row[projIdx] || "").trim() || "Kho thiết bị";

    var hbStr = cachedMap["hb_" + rowMac] || (rowAd ? cachedMap["hbad_" + rowAd] : null);
    if (hbStr) {
      try {
        var hb = JSON.parse(hbStr);
        if (hb.mac && !isPlaceholderMac(hb.mac) && isPlaceholderMac(rowMac)) {
          row[macIdx] = hb.mac;
          rowMac = hb.mac;
          matchedNewBoxOrSoft = true;
          rowChanged = true;
          resolvedRealMacOrIcs = true;
          changedProjects[rowProj] = true;
        }
        // Chỉ điền AnyDesk ID nếu dòng này chưa từng có AnyDesk ID, tuyệt đối không ghi đè mã AnyDesk khác
        if (hb.anydesk_id && !rowAd) {
          row[adIdx] = hb.anydesk_id;
          rowAd = hb.anydesk_id;
          dirtySheet = true;
          rowChanged = true;
          resolvedRealMacOrIcs = true;
          changedProjects[rowProj] = true;
        }
        if (hb.software && String(hb.software) !== String(row[softIdx] || "")) {
          row[softIdx] = hb.software;
          matchedNewBoxOrSoft = true;
          rowChanged = true;
          changedProjects[rowProj] = true;
        }
        if (hb.mac_ics && String(hb.mac_ics) !== String(row[icsIdx] || "")) {
          row[icsIdx] = hb.mac_ics;
          matchedNewBoxOrSoft = true;
          rowChanged = true;
          resolvedRealMacOrIcs = true;
          changedProjects[rowProj] = true;
        }
        if (resolvedRealMacOrIcs) {
          extSyncQueue.push({
            mac: rowMac,
            anydesk_id: rowAd,
            iot_id: iotIdx !== -1 ? String(row[iotIdx] || "").trim() : "",
            mac_ics: icsIdx !== -1 ? String(row[icsIdx] || "").trim() : "",
            project: rowProj
          });
        }
        var existingLsRaw = row[lastSeenIdx];
        var existingLsIso = (existingLsRaw instanceof Date && !isNaN(existingLsRaw.getTime()))
          ? existingLsRaw.toISOString()
          : String(existingLsRaw || "").trim();
        var existingLsMs = existingLsIso ? Date.parse(existingLsIso) : NaN;
        var hbLsStr = hb.last_seen ? String(hb.last_seen).trim() : "";
        var hbLsMs = hbLsStr ? Date.parse(hbLsStr) : NaN;
        var isNewerHeartbeat = false;
        if (hbLsStr) {
          if (!isNaN(hbLsMs) && !isNaN(existingLsMs)) {
            isNewerHeartbeat = (hbLsMs > existingLsMs + 1000);
          } else {
            isNewerHeartbeat = (hbLsStr !== existingLsIso);
          }
        }
        if (isNewerHeartbeat) {
          row[lastSeenIdx] = hbLsStr;
          dirtySheet = true;
          rowChanged = true;
        }
        if (hb.app_version !== undefined && String(hb.app_version) !== "" && String(hb.app_version) !== String(row[appVerIdx] || "")) {
          row[appVerIdx] = hb.app_version;
          dirtySheet = true;
          rowChanged = true;
        }
        if (hb.storage_mb !== undefined && String(hb.storage_mb) !== "" && String(hb.storage_mb) !== String(row[storageIdx] || "")) {
          row[storageIdx] = hb.storage_mb;
          dirtySheet = true;
          rowChanged = true;
        }
        if (hb.current_task !== undefined && String(hb.current_task) !== String(row[taskIdx] || "")) {
          row[taskIdx] = hb.current_task;
          dirtySheet = true;
          rowChanged = true;
        }
        handledMacs[rowMac] = true;
        var isFreshHeartbeat = !isNaN(hbLsMs) && ((nowMs - hbLsMs) <= 10 * 60 * 1000);
        if (isNewerHeartbeat && isFreshHeartbeat && rowMac && !isPlaceholderMac(rowMac)) {
          supabaseForwardQueue.push({
            mac: rowMac,
            anydesk_id: rowAd,
            software: softIdx !== -1 ? String(row[softIdx] || "") : "",
            mac_ics: icsIdx !== -1 ? String(row[icsIdx] || "") : "",
            app_version: appVerIdx !== -1 ? String(row[appVerIdx] || "") : "",
            storage_mb: storageIdx !== -1 ? String(row[storageIdx] || "") : "",
            current_task: taskIdx !== -1 ? String(row[taskIdx] || "") : ""
          });
        }
      } catch (parseErr) {}
    }

    // Tự động tính toán trạng thái online / offline theo mốc 12 phút
    var lsVal = String(row[lastSeenIdx] || "").trim();
    var curSt = String(row[statusIdx] || "").trim().toLowerCase();
    if (lsVal) {
      var seenMs = new Date(lsVal).getTime();
      if (!isNaN(seenMs)) {
        var newSt = (nowMs - seenMs) <= OFFLINE_THRESHOLD_MS ? "online" : "offline";
        if (curSt !== "busy" && curSt !== newSt) {
          row[statusIdx] = newSt;
          dirtySheet = true;
          rowChanged = true;
        }
      }
    }

    if (rowChanged) {
      changedRowIndices.push(r);
    }
  }

  // Ghi tối ưu xuống bảng Devices: nếu chỉ có ít dòng thay đổi, chỉ ghi các block dòng đó thay vì ghi đè toàn bảng
  if (changedRowIndices.length > 0 && values.length > 0) {
    if (changedRowIndices.length <= 20 && changedRowIndices.length * 3 < values.length) {
      var blockStart = changedRowIndices[0];
      var blockEnd = changedRowIndices[0];
      for (var cIdx = 1; cIdx < changedRowIndices.length; cIdx++) {
        var curRowIdx = changedRowIndices[cIdx];
        if (curRowIdx === blockEnd + 1) {
          blockEnd = curRowIdx;
        } else {
          devicesSheet.getRange(blockStart + 2, 1, blockEnd - blockStart + 1, headers.length)
            .setValues(values.slice(blockStart, blockEnd + 1));
          blockStart = curRowIdx;
          blockEnd = curRowIdx;
        }
      }
      devicesSheet.getRange(blockStart + 2, 1, blockEnd - blockStart + 1, headers.length)
        .setValues(values.slice(blockStart, blockEnd + 1));
    } else {
      devicesSheet.getRange(2, 1, values.length, headers.length).setValues(values);
    }
  }

  // Thêm các Box hoàn toàn mới chưa có trong bảng Devices
  for (var em = 0; em < extraMacs.length; em++) {
    var eMac = extraMacs[em];
    if (handledMacs[eMac]) continue;
    var eHbStr = cachedMap["hb_" + eMac];
    if (eHbStr) {
      try {
        var eHb = JSON.parse(eHbStr);
        var eUpsert = upsertDeviceByMacOrAnydesk(devicesSheet, eHb.mac, eHb.anydesk_id, {
          mac: eHb.mac,
          anydesk_id: eHb.anydesk_id || "",
          software: eHb.software || "Radio 3.6",
          mac_ics: eHb.mac_ics || "",
          status: "online",
          last_seen: eHb.last_seen || new Date().toISOString(),
          app_version: eHb.app_version || "",
          storage_mb: eHb.storage_mb || "",
          task_id: eHb.current_task || ""
        });
        if (eUpsert && eUpsert.project) {
          changedProjects[eUpsert.project] = true;
          extSyncQueue.push({
            mac: eUpsert.mac || eHb.mac,
            anydesk_id: eUpsert.anydesk_id || eHb.anydesk_id || "",
            iot_id: eUpsert.iot_id || "",
            mac_ics: eUpsert.mac_ics || eHb.mac_ics || "",
            project: eUpsert.project
          });
        }
        var finalEMac = (eUpsert && eUpsert.mac) ? eUpsert.mac : eHb.mac;
        if (finalEMac && !isPlaceholderMac(finalEMac)) {
          supabaseForwardQueue.push({
            mac: finalEMac,
            anydesk_id: (eUpsert && eUpsert.anydesk_id) ? eUpsert.anydesk_id : (eHb.anydesk_id || ""),
            software: (eUpsert && eUpsert.software) ? eUpsert.software : (eHb.software || "Radio 3.6"),
            mac_ics: (eUpsert && eUpsert.mac_ics) ? eUpsert.mac_ics : (eHb.mac_ics || ""),
            app_version: eHb.app_version || "",
            storage_mb: eHb.storage_mb || "",
            current_task: eHb.current_task || ""
          });
        }
        matchedNewBoxOrSoft = true;
      } catch (e) {}
    }
  }

  try {
    cache.remove(NEW_HB_MACS_KEY);
    cache.put(LAST_FLUSH_TS_KEY, String(nowMs), 3600);
  } catch (e) {}

  changedProjList = Object.keys(changedProjects);
  if (matchedNewBoxOrSoft && !options.skipSync) {
    try {
      syncProjectSheets({
        skipIngest: true,
        skipFinal: true,
        targetProjects: changedProjList
      });
    } catch (e) {}
  }

  isDirtyResult = dirtySheet || matchedNewBoxOrSoft;
  } finally {
    if (acquiredLock) {
      acquiredLock.releaseLock();
      acquiredLock = null;
    }
  }

  // Đẩy MAC thật / Mã ICS sang External Google Sheet và chuyển tiếp Heartbeat sang Supabase NGOÀI phạm vi giữ ScriptLock
  if (!options.deferExternalIo) {
    runFlushExternalIo(extSyncQueue, supabaseForwardQueue);
  }

  return {
    dirty: isDirtyResult,
    changedProjects: changedProjList,
    extSyncQueue: extSyncQueue,
    supabaseForwardQueue: supabaseForwardQueue
  };
}

/**
 * POST action=heartbeat (TỐI ƯU HÓA CHỊU TẢI CAO - PHƯƠNG ÁN A)
 * - Ghi trực tiếp vào bộ nhớ đệm RAM (CacheService) trong ~5ms, KHÔNG khóa LockService.
 * - Đọc nhiệm vụ đang chờ từ Cache RAM (~2ms).
 * - Định kỳ 60 giây mới gom toàn bộ dữ liệu trong RAM ghi gộp 1 lần xuống Google Sheet.
 */
function handleHeartbeat(params) {
  var rawMac = params.mac ? String(params.mac).trim() : "";
  if (!rawMac) {
    return errorResponse("Thiếu tham số bắt buộc: mac");
  }

  var cleanMac = rawMac.replace(/[:\-\s]/g, "").toUpperCase();
  if (!cleanMac || !/^[0-9A-F]{12}$/.test(cleanMac) || isPlaceholderMac(cleanMac)) {
    return {
      status: "error",
      code: "INVALID_MAC",
      message: "Địa chỉ MAC không hợp lệ (yêu cầu 12 ký tự hex)."
    };
  }
  var anydeskId = params.anydesk_id !== undefined ? normalizeAnydeskId(params.anydesk_id) : "";
  var nowIso = new Date().toISOString();
  var nowMs = new Date().getTime();

  var hbObj = {
    mac: cleanMac,
    anydesk_id: anydeskId,
    last_seen: nowIso,
    status: "online",
    ram_mb: params.ram_mb !== undefined ? params.ram_mb : "",
    storage_mb: params.storage_mb !== undefined ? params.storage_mb : "",
    current_task: params.current_task !== undefined ? params.current_task : "",
    app_version: params.app_version !== undefined ? params.app_version : "",
    ip: params.ip !== undefined ? params.ip : "",
    software: params.software !== undefined ? String(params.software).trim() : "",
    mac_ics: params.mac_ics !== undefined ? String(params.mac_ics).trim() : ""
  };

  var cache = CacheService.getScriptCache();
  try {
    var hbJson = JSON.stringify(hbObj);
    // Lưu nhịp sống vào RAM Cache (giữ trong 6 giờ = 21600 giây)
    cache.put("hb_" + cleanMac, hbJson, 21600);
    if (anydeskId) {
      cache.put("hbad_" + anydeskId, hbJson, 21600);
    }

    // Ghi nhận MAC vào danh sách chờ đồng bộ
    var rawExtra = cache.get(NEW_HB_MACS_KEY);
    var extraArr = rawExtra ? JSON.parse(rawExtra) : [];
    if (extraArr.indexOf(cleanMac) === -1 && extraArr.length < 400) {
      extraArr.push(cleanMac);
      cache.put(NEW_HB_MACS_KEY, JSON.stringify(extraArr), 3600);
    }
  } catch (cacheErr) {
    Logger.log("Cache put error: " + cacheErr.message);
  }

  // Nếu đây là lần đầu tiên Box gửi thông tin (hoặc vừa cập nhật AnyDesk ID / vừa thêm Box lẻ / Dự án cũ),
  // lập tức ghi thẳng MAC thật xuống Google Sheet ngay (0 giây trễ) thay vì đợi chu kỳ 60 giây!
  var syncPairKey = "synced_pair_" + cleanMac + "_" + (anydeskId || "noad");
  var isFirstSignalForPair = !cache.get(syncPairKey);

  // Kiểm tra xem đã đến chu kỳ 60 giây để ghi gộp (Batch Flush) xuống Google Sheet chưa, hoặc là tín hiệu đầu tiên của Box
  var lastFlushStr = cache.get(LAST_FLUSH_TS_KEY);
  var lastFlushMs = lastFlushStr ? parseInt(lastFlushStr, 10) : 0;
  if (isFirstSignalForPair || !lastFlushMs || (nowMs - lastFlushMs) >= FLUSH_INTERVAL_MS) {
    var lock = LockService.getScriptLock();
    var waitTimeMs = isFirstSignalForPair ? 5000 : 400;
    if (lock.tryLock(waitTimeMs)) {
      var hbFlushRes = null;
      try {
        cache.put(LAST_FLUSH_TS_KEY, String(nowMs), 3600);
        hbFlushRes = flushCachedHeartbeatsToSheet({ hasLock: true, deferExternalIo: true });
        cache.put(syncPairKey, "1", 21600);
      } catch (flushErr) {
        Logger.log("flushCachedHeartbeatsToSheet error: " + flushErr.message);
      } finally {
        lock.releaseLock();
      }
      if (hbFlushRes) {
        runFlushExternalIo(hbFlushRes.extSyncQueue, hbFlushRes.supabaseForwardQueue);
      }
    }
  }

  // Tìm task pending từ RAM Cache (chỉ mất 2ms)
  var pendingTaskResult = getPendingTaskFromCacheOrSheet(cleanMac);

  return {
    status: "ok",
    pending_task: pendingTaskResult
  };
}

/**
 * POST action=claim_task
 * Android Agent xác nhận nhận task để thực thi.
 * Tránh race condition: Chỉ claim khi status hiện tại là 'pending'.
 */
function handleClaimTask(params) {
  var taskId = params.task_id ? String(params.task_id).trim() : "";
  var mac = (params.mac ? String(params.mac).trim() : "").replace(/[:\-\s]/g, "").toUpperCase();

  if (!taskId) {
    return errorResponse("Thiếu tham số bắt buộc: task_id");
  }
  if (!mac || !/^[0-9A-F]{12}$/.test(mac) || isPlaceholderMac(mac)) {
    return {
      status: "error",
      code: "INVALID_MAC",
      message: "Thiếu hoặc sai định dạng mac thiết bị (yêu cầu 12 ký tự hex)."
    };
  }

  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
  } catch (e) {
    return {
      status: "error",
      code: "LOCK_BUSY",
      retryable: true,
      message: "Hệ thống đang bận, vui lòng thử lại sau."
    };
  }

  try {
    var tasksSheet = getSheet("Tasks");
    var headers = getSheetHeaders(tasksSheet);
    var taskIdColIdx = headers.indexOf("task_id");
    var targetMacColIdx = headers.indexOf("target_mac");
    var statusColIdx = headers.indexOf("status");
    var claimedAtColIdx = headers.indexOf("claimed_at");

    if (taskIdColIdx === -1 || statusColIdx === -1 || claimedAtColIdx === -1) {
      return errorResponse("Sheet Tasks thiếu các cột bắt buộc (task_id, status, claimed_at).");
    }

    var lastRow = tasksSheet.getLastRow();
    if (lastRow <= 1) {
      return errorResponse("Không tìm thấy task: " + taskId);
    }

    var values = tasksSheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
    var targetRowIdx = -1;
    var currentStatus = "";
    var taskTargetMac = "";

    for (var i = 0; i < values.length; i++) {
      if (String(values[i][taskIdColIdx]).trim() === taskId) {
        targetRowIdx = i + 2;
        currentStatus = String(values[i][statusColIdx]).trim().toLowerCase();
        taskTargetMac = targetMacColIdx !== -1
          ? String(values[i][targetMacColIdx] || "").trim().replace(/[:\-\s]/g, "").toUpperCase()
          : "";
        break;
      }
    }

    if (targetRowIdx === -1) {
      return errorResponse("Không tìm thấy task: " + taskId);
    }
    if (!taskTargetMac || taskTargetMac !== mac) {
      return {
        status: "error",
        code: "FORBIDDEN",
        message: "Task không thuộc thiết bị này"
      };
    }

    // Set Tasks.status='claimed', Tasks.claimed_at=now() CHỈ KHI status hiện tại='pending'
    if (currentStatus !== "pending") {
      return {
        status: "already_claimed"
      };
    }

    var nowIso = new Date().toISOString();
    tasksSheet.getRange(targetRowIdx, statusColIdx + 1).setValue("claimed");
    tasksSheet.getRange(targetRowIdx, claimedAtColIdx + 1).setValue(nowIso);
    invalidatePendingTasksCache();

    // Cập nhật trạng thái thiết bị thành busy và gán task_id
    var devicesSheet = getSheet("Devices");
    upsertRow(devicesSheet, "mac", taskTargetMac, {
      mac: taskTargetMac,
      status: "busy",
      task_id: taskId,
      last_seen: nowIso
    });

    return {
      status: "ok"
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * POST action=complete_task
 * Android Agent báo cáo hoàn thành nhiệm vụ (thành công hoặc thất bại).
 */
function handleCompleteTask(params) {
  var taskId = params.task_id ? String(params.task_id).trim() : "";
  var mac = (params.mac ? String(params.mac).trim() : "").replace(/[:\-\s]/g, "").toUpperCase();

  if (!taskId) {
    return errorResponse("Thiếu tham số bắt buộc: task_id");
  }
  if (!mac || !/^[0-9A-F]{12}$/.test(mac) || isPlaceholderMac(mac)) {
    return {
      status: "error",
      code: "INVALID_MAC",
      message: "Thiếu hoặc sai định dạng mac thiết bị (yêu cầu 12 ký tự hex)."
    };
  }

  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
  } catch (e) {
    return {
      status: "error",
      code: "LOCK_BUSY",
      retryable: true,
      message: "Hệ thống đang bận, vui lòng thử lại sau."
    };
  }

  try {
    var tasksSheet = getSheet("Tasks");
    var headers = getSheetHeaders(tasksSheet);
    var taskIdColIdx = headers.indexOf("task_id");
    var targetMacColIdx = headers.indexOf("target_mac");
    var statusColIdx = headers.indexOf("status");
    var completedAtColIdx = headers.indexOf("completed_at");
    var resultColIdx = headers.indexOf("result");

    var lastRow = tasksSheet.getLastRow();
    if (lastRow <= 1) {
      return errorResponse("Không tìm thấy task: " + taskId);
    }

    var values = tasksSheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
    var targetRowIdx = -1;
    var currentStatus = "";
    var taskTargetMac = "";

    for (var i = 0; i < values.length; i++) {
      if (String(values[i][taskIdColIdx]).trim() === taskId) {
        targetRowIdx = i + 2;
        currentStatus = statusColIdx !== -1 ? String(values[i][statusColIdx] || "").trim().toLowerCase() : "";
        taskTargetMac = targetMacColIdx !== -1
          ? String(values[i][targetMacColIdx] || "").trim().replace(/[:\-\s]/g, "").toUpperCase()
          : "";
        break;
      }
    }

    if (targetRowIdx === -1) {
      return errorResponse("Không tìm thấy task: " + taskId);
    }
    if (!taskTargetMac || taskTargetMac !== mac) {
      return {
        status: "error",
        code: "FORBIDDEN",
        message: "Task không thuộc thiết bị này"
      };
    }
    if (currentStatus !== "pending" && currentStatus !== "claimed") {
      return {
        status: "error",
        code: "INVALID_STATE",
        message: "Task đã kết thúc trước đó: " + currentStatus
      };
    }

    var isSuccess = params.success === true || params.success === "true" || params.success === 1 || params.success === "1";
    var finalStatus = isSuccess ? "completed" : "failed";
    var nowIso = new Date().toISOString();

    var resultStr = "";
    if (typeof params.result === "object") {
      resultStr = JSON.stringify(params.result);
    } else if (params.result !== undefined && params.result !== null) {
      resultStr = String(params.result);
    }
    resultStr = resultStr.slice(0, 16000);

    if (statusColIdx !== -1) {
      tasksSheet.getRange(targetRowIdx, statusColIdx + 1).setValue(finalStatus);
    }
    if (completedAtColIdx !== -1) {
      tasksSheet.getRange(targetRowIdx, completedAtColIdx + 1).setValue(nowIso);
    }
    if (resultColIdx !== -1) {
      tasksSheet.getRange(targetRowIdx, resultColIdx + 1).setValue(resultStr);
    }
    invalidatePendingTasksCache();

    // Cập nhật Devices.status, Devices.task_id='', và các trường báo cáo an toàn (không cho phép ghi đè project)
    var devicesSheet = getSheet("Devices");
    var updateDevObj = {
      mac: taskTargetMac,
      status: "online",
      task_id: "",
      last_seen: nowIso
    };
    if (params.mac_ics) updateDevObj.mac_ics = String(params.mac_ics).trim().slice(0, 64);
    if (params.software) updateDevObj.software = String(params.software).trim().slice(0, 64);

    // Trích xuất tự động từ chuỗi kết quả nếu có
    var mIcs = resultStr.match(/mac_ics=([a-fA-F0-9]{12,24})/i);
    if (mIcs) updateDevObj.mac_ics = mIcs[1];
    var mSoft = resultStr.match(/software=([^,\n;]+)/i);
    if (mSoft) updateDevObj.software = mSoft[1].trim().slice(0, 64);

    upsertRow(devicesSheet, "mac", taskTargetMac, updateDevObj);
    if (updateDevObj.mac_ics || updateDevObj.software) {
      try {
        syncProjectSheets({
          skipIngest: true,
          targetProjects: null
        });
      } catch (syncErr) {
        Logger.log(syncErr);
      }
    }

    return {
      status: "ok"
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * POST action=register_device
 * Đăng ký hoặc cập nhật AnyDesk ID của box.
 */
function handleRegisterDevice(params) {
  var isAdmin = isAdminAuthenticated(params);
  var rbacActor = !isAdmin ? resolveSupabaseActorFromGas(params) : null;
  if (rbacActor) {
    var actorPerms = Array.isArray(rbacActor.permissions) ? rbacActor.permissions : [];
    if (actorPerms.indexOf("devices.edit") === -1) {
      return {
        status: "error",
        code: "FORBIDDEN",
        message: "Bạn không có quyền thêm hoặc sửa thông tin thiết bị."
      };
    }
    isAdmin = true;
  }
  var mac = params.mac ? String(params.mac).trim() : "";
  var anydeskId = params.anydesk_id ? normalizeAnydeskId(params.anydesk_id) : "";

  if (!mac && !anydeskId) {
    return errorResponse("Thiếu tham số bắt buộc: cần ít nhất mac hoặc anydesk_id");
  }
  if (!mac && anydeskId) {
    mac = "CHUA_MAC_" + anydeskId;
  }

  // Nếu request KHÔNG có auth_token của Quản trị viên (tức là gọi từ Android Box ngoài thực địa):
  if (!isAdmin) {
    var cleanHexMac = mac.replace(/[:\-]/g, "").toUpperCase();
    // 1. Chặn việc tạo dòng CHUA_MAC_ hoặc gửi MAC giả mạo không đúng chuẩn 12 ký tự Hex
    if (isPlaceholderMac(mac) || !/^[0-9A-F]{12}$/.test(cleanHexMac)) {
      return {
        status: "error",
        code: "UNAUTHORIZED",
        message: "Từ chối truy cập: Chỉ Quản trị viên mới được phép thêm Box lẻ hoặc đăng ký mã chờ."
      };
    }
    mac = cleanHexMac;

    // 2. Chặn việc request không xác thực tự ý ghi đè thông tin quản trị (Dự án, Mã IoT, IMEI SIM, Ghi chú, Ngày QA)
    delete params.project;
    delete params.iot_id;
    delete params.imei_sim;
    delete params.notes;
    delete params.qa_date;

    // 3. Giới hạn tần suất (Rate Limit) đăng ký thiết bị từ xa để chống Botnet spam làm đầy Google Sheet
    try {
      var cache = CacheService.getScriptCache();
      var regCount = parseInt(cache.get(UNAUTH_REG_RATE_KEY) || "0", 10);
      if (regCount > 40) {
        return errorResponse("Hệ thống đang giới hạn tần suất đăng ký tự động. Vui lòng thử lại sau 1 phút.");
      }
      cache.put(UNAUTH_REG_RATE_KEY, String(regCount + 1), 60);
    } catch (e) {}
  }

  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(25000);
  } catch (e) {
    return {
      status: "error",
      code: "LOCK_BUSY",
      retryable: true,
      message: "Hệ thống Google Sheet đang bận xử lý đồng bộ, vui lòng thử lại sau vài giây."
    };
  }

  try {
    // Tối ưu tốc độ & chống timeout/lock-contention cho register_device:
    // KHÔNG quét toàn bộ tab dự án (ingestProjectSheetsToMaster) hay flush 2000+ heartbeat trong luồng thêm 1 Box lẻ.
    // upsertDeviceByMacOrAnydesk đã tự đọc trực tiếp RAM Cache (hbad_/hb_) của chính Box này trong ~5ms!
    var devicesSheet = getSheet("Devices");
    if (isAdmin) {
      try { bootstrapQaLogsFromDevicesIfEmpty(); } catch (bootErr) {}
    }
    var nowIso = new Date().toISOString();
    var isPlaceholder = isPlaceholderMac(mac);

    var deviceData = {
      mac: mac,
      anydesk_id: anydeskId,
      status: params.status || (isPlaceholder ? "offline" : "online"),
      last_seen: isPlaceholder ? "" : nowIso,
      _allowAutoQaStamp: isAdmin
    };
    if (params.project) deviceData.project = String(params.project).trim();
    if (params.software) deviceData.software = String(params.software).trim();
    if (params.mac_ics) deviceData.mac_ics = String(params.mac_ics).trim();
    if (params.iot_id) deviceData.iot_id = String(params.iot_id).trim();
    if (params.imei_sim) deviceData.imei_sim = String(params.imei_sim).trim();
    if (params.app_version) deviceData.app_version = String(params.app_version).trim();
    if (params.storage_mb) deviceData.storage_mb = String(params.storage_mb).trim();
    if (params.notes) deviceData.notes = String(params.notes).trim();
    if (isAdmin && params.qa_date !== undefined && String(params.qa_date).trim() !== "") {
      deviceData.qa_date = normalizeQaDateValue(params.qa_date);
      deviceData._forceQaDate = true;
    }

    var upsertRes = upsertDeviceByMacOrAnydesk(devicesSheet, mac, anydeskId, deviceData);
    // Ghi nhận lượt QA vào Sheet QA_Logs (phục vụ tính lương theo lượt, tự nhận diện box lỗi sửa xong QA lại!)
    var qaEventInfo = null;
    if (isAdmin) {
      try {
        qaEventInfo = recordQaEventIfNeeded({
          anydesk_id: upsertRes.anydesk_id || anydeskId,
          mac: upsertRes.mac,
          iot_id: upsertRes.iot_id || "",
          project: upsertRes.project || "",
          qa_date: params.qa_date ? normalizeQaDateValue(params.qa_date) : "",
          source: "register_device",
          notes: upsertRes.notes || ""
        });
        // Nếu vừa tạo lượt QA mới (VD: Lần 2 sau khi sửa box lỗi), cập nhật qa_date mới nhất trên Devices
        if (qaEventInfo && qaEventInfo.action === "created" && qaEventInfo.qa_date && upsertRes.row > 1) {
          var devHeadersNow = getSheetHeaders(devicesSheet);
          var qaIdxNow = devHeadersNow.indexOf("qa_date");
          if (qaIdxNow !== -1) {
            devicesSheet.getRange(upsertRes.row, qaIdxNow + 1).setValue(qaEventInfo.qa_date);
            upsertRes.qa_date = qaEventInfo.qa_date;
          }
        }
      } catch (qaErr) {
        Logger.log("recordQaEventIfNeeded error in register_device: " + qaErr.message);
      }
    }

    // Commit chắc chắn dữ liệu bảng Devices & QA_Logs trước khi chạy các đồng bộ phụ để tránh lỗi flush cuối request gây CORS error
    try {
      SpreadsheetApp.flush();
    } catch (primaryFlushErr) {
      return errorResponse("Không thể ghi dữ liệu xuống Sheet Devices: " + primaryFlushErr.message);
    }

    var targetProjMap = {};
    if (upsertRes.project) targetProjMap[upsertRes.project] = true;
    if (upsertRes.previousProjects) {
      for (var pp = 0; pp < upsertRes.previousProjects.length; pp++) {
        if (upsertRes.previousProjects[pp]) targetProjMap[upsertRes.previousProjects[pp]] = true;
      }
    }

    try {
      syncProjectSheets({
        skipIngest: true,
        skipFinal: true,
        targetProjects: Object.keys(targetProjMap),
        cleanupDrafts: !!upsertRes.matchedByAnydesk,
        updateDashboard: isAdmin
      });
      SpreadsheetApp.flush();
    } catch (syncErr) {
      Logger.log("syncProjectSheets error in register_device: " + syncErr.message);
    }

    // Chuyển tiếp đăng ký từ Box APK cũ hoặc bộ cài kho LAN (cả có/không có admin auth) sang Supabase Cloud
    // và lấy lại project + iot_id thực tế từ Supabase để đẩy Sheet ngoài chính xác!
    var supaSyncRes = null;
    var shouldForwardToSupabase = !params.skip_supabase_forward && upsertRes.mac && (isAdmin || !isPlaceholderMac(upsertRes.mac));
    if (shouldForwardToSupabase) {
      try {
        var supaRegPayload = {
          action: "register_device",
          mac: upsertRes.mac,
          anydesk_id: upsertRes.anydesk_id || anydeskId,
          software: upsertRes.software || "",
          mac_ics: upsertRes.mac_ics || "",
          app_version: params.app_version ? String(params.app_version) : "",
          storage_mb: params.storage_mb ? String(params.storage_mb) : ""
        };
        if (isAdmin) {
          if (params.session_token) supaRegPayload.session_token = String(params.session_token).trim();
          if (params.auth_token || params.session_token) supaRegPayload.auth_token = String(params.session_token || params.auth_token).trim();
          if (params.legacy_token) supaRegPayload.legacy_token = String(params.legacy_token).trim();
          if (params.token) supaRegPayload.token = String(params.token).trim();
          if (upsertRes.project) supaRegPayload.project = upsertRes.project;
          if (params.iot_id) supaRegPayload.iot_id = String(params.iot_id).trim();
          if (params.imei_sim) supaRegPayload.imei_sim = String(params.imei_sim).trim();
          if (params.notes) supaRegPayload.notes = String(params.notes).trim();
          if (params.qa_date !== undefined && String(params.qa_date).trim() !== "") {
            supaRegPayload.qa_date = normalizeQaDateValue(params.qa_date);
          }
        }
        supaSyncRes = callSupabaseRpcFromGas(supaRegPayload);
      } catch (supaFwdErr) {
        Logger.log("register_device forward to Supabase warning: " + supaFwdErr.message);
      }
    }

    var effectiveAnydesk = (supaSyncRes && supaSyncRes.anydesk_id) ? String(supaSyncRes.anydesk_id).trim() : (upsertRes.anydesk_id || anydeskId);
    var effectiveIot = (supaSyncRes && supaSyncRes.iot_id) ? String(supaSyncRes.iot_id).trim() : (upsertRes.iot_id || (params.iot_id ? String(params.iot_id).trim() : ""));
    var effectiveIcs = (supaSyncRes && supaSyncRes.mac_ics) ? String(supaSyncRes.mac_ics).trim() : (upsertRes.mac_ics || (params.mac_ics ? String(params.mac_ics).trim() : ""));
    var effectiveProj = (supaSyncRes && supaSyncRes.project && supaSyncRes.project !== "Kho thiết bị")
      ? String(supaSyncRes.project).trim()
      : (upsertRes.project || "");

    // Tự động đẩy sang Google Sheet đích ngoài (nếu Admin đã cấu hình)
    var extSyncInfo = null;
    try {
      extSyncInfo = trySyncDeviceToExternalSheet({
        mac: upsertRes.mac,
        anydesk_id: effectiveAnydesk,
        iot_id: effectiveIot,
        mac_ics: effectiveIcs,
        project: effectiveProj
      });
    } catch (extErr) {
      Logger.log("trySyncDeviceToExternalSheet error in register_device: " + extErr.message);
      extSyncInfo = { synced: false, error: extErr.message || String(extErr) };
    }

    return {
      status: "ok",
      is_new: upsertRes.isNew,
      matched_by_anydesk: upsertRes.matchedByAnydesk,
      mac: upsertRes.mac,
      anydesk_id: effectiveAnydesk,
      iot_id: effectiveIot,
      project: effectiveProj || upsertRes.project,
      software: upsertRes.software,
      mac_ics: effectiveIcs,
      imei_sim: upsertRes.imei_sim || "",
      notes: upsertRes.notes || "",
      qa_date: upsertRes.qa_date || "",
      qa_event: qaEventInfo,
      device_status: upsertRes.status || (isPlaceholderMac(upsertRes.mac) ? "offline" : "online"),
      last_seen: upsertRes.last_seen || "",
      external_sync: extSyncInfo
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * POST action=update_iot_id
 * Cho phép Quản trị viên cập nhật hoặc sửa Mã AnyDesk và Mã IoT (iot_id) cho thiết bị theo AnyDesk ID hoặc MAC.
 */
function handleUpdateIotId(params) {
  var oldAnydeskId = params.old_anydesk_id ? normalizeAnydeskId(params.old_anydesk_id) : "";
  var anydeskId = params.anydesk_id ? normalizeAnydeskId(params.anydesk_id) : "";
  var mac = params.mac ? String(params.mac).trim().replace(/[:\-]/g, "").toUpperCase() : "";
  var newIotId = params.iot_id !== undefined ? String(params.iot_id).trim() : "";
  var hasNotesParam = Object.prototype.hasOwnProperty.call(params, "notes");
  var notesParam = hasNotesParam ? String(params.notes || "").trim().slice(0, 500) : "";

  var lookupAnydesk = oldAnydeskId || anydeskId;

  if (!lookupAnydesk && !mac) {
    return errorResponse("Thiếu thông tin nhận diện thiết bị (cần anydesk_id hoặc mac)");
  }

  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
  } catch (e) {
    return {
      status: "error",
      code: "LOCK_BUSY",
      retryable: true,
      message: "Hệ thống đang bận, vui lòng thử lại sau."
    };
  }

  try {
    var devicesSheet = getSheet("Devices");
    ensureHeaders(devicesSheet, DEVICES_REQUIRED_HEADERS);
    var headers = getSheetHeaders(devicesSheet);
    var macColIdx = headers.indexOf("mac");
    var adColIdx = headers.indexOf("anydesk_id");
    var iotColIdx = headers.indexOf("iot_id");
    var projColIdx = headers.indexOf("project");
    var qaDateColIdx = headers.indexOf("qa_date");
    var notesColIdx = headers.indexOf("notes");

    if (iotColIdx === -1 || adColIdx === -1) {
      return errorResponse("Sheet Devices thiếu cột iot_id hoặc anydesk_id.");
    }

    var lastRow = devicesSheet.getLastRow();
    var matchRealMacIdx = -1;
    var matchOldAdIdx = -1;
    var matchPlaceholderMacIdx = -1;
    var matchNewAdIdx = -1;
    var allValues = [];

    if (lastRow > 1) {
      allValues = devicesSheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
      for (var i = 0; i < allValues.length; i++) {
        var rMac = String(allValues[i][macColIdx] || "").trim().replace(/[:\-]/g, "").toUpperCase();
        var rAd = normalizeAnydeskId(allValues[i][adColIdx]);

        if (matchRealMacIdx === -1 && mac && !isPlaceholderMac(mac) && rMac === mac) {
          matchRealMacIdx = i;
        }
        if (oldAnydeskId && (rAd === oldAnydeskId || rMac === ("CHUA_MAC_" + oldAnydeskId) || rMac === ("BOX_" + oldAnydeskId))) {
          if (matchOldAdIdx === -1 || (isPlaceholderMac(String(allValues[matchOldAdIdx][macColIdx] || "")) && !isPlaceholderMac(rMac))) {
            matchOldAdIdx = i;
          }
        }
        if (matchPlaceholderMacIdx === -1 && mac && rMac === mac) {
          matchPlaceholderMacIdx = i;
        }
        if (anydeskId && (rAd === anydeskId || rMac === ("CHUA_MAC_" + anydeskId) || rMac === ("BOX_" + anydeskId))) {
          if (matchNewAdIdx === -1 || (isPlaceholderMac(String(allValues[matchNewAdIdx][macColIdx] || "")) && !isPlaceholderMac(rMac))) {
            matchNewAdIdx = i;
          }
        }
      }
    }

    var sourceArrIdx = -1;
    if (matchRealMacIdx !== -1) sourceArrIdx = matchRealMacIdx;
    else if (matchOldAdIdx !== -1) sourceArrIdx = matchOldAdIdx;
    else if (matchPlaceholderMacIdx !== -1) sourceArrIdx = matchPlaceholderMacIdx;
    else if (matchNewAdIdx !== -1) sourceArrIdx = matchNewAdIdx;

    var targetAdArrIdx = (matchNewAdIdx !== -1 && matchNewAdIdx !== sourceArrIdx) ? matchNewAdIdx : -1;

    var targetRowIdx = sourceArrIdx >= 0 ? (sourceArrIdx + 2) : -1;
    var currentAdInRow = sourceArrIdx >= 0 ? normalizeAnydeskId(allValues[sourceArrIdx][adColIdx]) : "";
    var currentMacInRow = sourceArrIdx >= 0 ? String(allValues[sourceArrIdx][macColIdx] || "").trim().replace(/[:\-]/g, "").toUpperCase() : "";
    var currentIotInRow = sourceArrIdx >= 0 ? String(allValues[sourceArrIdx][iotColIdx] || "").trim() : "";
    var currentProjInRow = (sourceArrIdx >= 0 && projColIdx !== -1) ? String(allValues[sourceArrIdx][projColIdx] || "").trim() : "";
    var currentQaDateInRow = (sourceArrIdx >= 0 && qaDateColIdx !== -1) ? normalizeQaDateValue(allValues[sourceArrIdx][qaDateColIdx]) : "";

    var effectiveOldAd = oldAnydeskId || currentAdInRow;
    var finalQaDate = currentQaDateInRow;
    var finalMacOut = currentMacInRow || mac;
    var finalProjOut = currentProjInRow || "Kho thiết bị";
    var deletedMacOut = "";
    var clearedMacOut = "";
    var mergedOut = false;

    if (sourceArrIdx >= 0 && targetAdArrIdx >= 0) {
      var srcRow = allValues[sourceArrIdx];
      var dstRow = allValues[targetAdArrIdx];
      var srcMac = String(srcRow[macColIdx] || "").trim().replace(/[:\-]/g, "").toUpperCase();
      var dstMac = String(dstRow[macColIdx] || "").trim().replace(/[:\-]/g, "").toUpperCase();
      var srcProj = projColIdx !== -1 ? String(srcRow[projColIdx] || "").trim() : "";
      var dstProj = projColIdx !== -1 ? String(dstRow[projColIdx] || "").trim() : "";
      var dstIot = String(dstRow[iotColIdx] || "").trim();
      var dstQa = qaDateColIdx !== -1 ? normalizeQaDateValue(dstRow[qaDateColIdx]) : "";
      var srcIsPlaceholder = isPlaceholderMac(srcMac);
      var dstIsPlaceholder = isPlaceholderMac(dstMac);

      if (srcIsPlaceholder) {
        if (dstIot && newIotId && dstIot !== newIotId && dstProj && dstProj !== "Kho thiết bị" && dstProj !== srcProj) {
          return errorResponse("Mã AnyDesk " + anydeskId + " đã thuộc về Box khác (MAC: " + dstMac + ", Dự án: " + dstProj + ", IoT: " + dstIot + ")!");
        }
        var mergedProj = (srcProj && srcProj !== "Kho thiết bị") ? srcProj : (dstProj || "Kho thiết bị");
        finalQaDate = dstQa || currentQaDateInRow;
        if (!finalQaDate && shouldAutoStampQaDate(mergedProj, newIotId)) {
          finalQaDate = getVietnamDateString();
        }
        var dstRowNum = targetAdArrIdx + 2;
        var srcRowNum = sourceArrIdx + 2;
        devicesSheet.getRange(dstRowNum, iotColIdx + 1).setValue(newIotId);
        devicesSheet.getRange(dstRowNum, adColIdx + 1).setValue(anydeskId);
        if (projColIdx !== -1) devicesSheet.getRange(dstRowNum, projColIdx + 1).setValue(mergedProj);
        if (qaDateColIdx !== -1 && finalQaDate) devicesSheet.getRange(dstRowNum, qaDateColIdx + 1).setValue(finalQaDate);
        for (var cCopy = 0; cCopy < headers.length; cCopy++) {
          if (cCopy === macColIdx || cCopy === adColIdx || cCopy === iotColIdx || cCopy === projColIdx || cCopy === qaDateColIdx) continue;
          if (!String(dstRow[cCopy] || "").trim() && String(srcRow[cCopy] || "").trim()) {
            devicesSheet.getRange(dstRowNum, cCopy + 1).setValue(srcRow[cCopy]);
          }
        }
        devicesSheet.deleteRow(srcRowNum);
        targetRowIdx = srcRowNum < dstRowNum ? (dstRowNum - 1) : dstRowNum;
        finalMacOut = dstMac;
        finalProjOut = mergedProj;
        deletedMacOut = srcMac;
        mergedOut = true;
      } else if (dstIsPlaceholder) {
        var mergedProjB = (srcProj && srcProj !== "Kho thiết bị") ? srcProj : (dstProj || "Kho thiết bị");
        finalQaDate = currentQaDateInRow || dstQa;
        if (!finalQaDate && shouldAutoStampQaDate(mergedProjB, newIotId)) {
          finalQaDate = getVietnamDateString();
        }
        var srcRowNumB = sourceArrIdx + 2;
        var dstRowNumB = targetAdArrIdx + 2;
        devicesSheet.getRange(srcRowNumB, iotColIdx + 1).setValue(newIotId);
        devicesSheet.getRange(srcRowNumB, adColIdx + 1).setValue(anydeskId);
        if (projColIdx !== -1) devicesSheet.getRange(srcRowNumB, projColIdx + 1).setValue(mergedProjB);
        if (qaDateColIdx !== -1 && finalQaDate) devicesSheet.getRange(srcRowNumB, qaDateColIdx + 1).setValue(finalQaDate);
        devicesSheet.deleteRow(dstRowNumB);
        targetRowIdx = dstRowNumB < srcRowNumB ? (srcRowNumB - 1) : srcRowNumB;
        finalMacOut = srcMac;
        finalProjOut = mergedProjB;
        deletedMacOut = dstMac;
        mergedOut = true;
      } else {
        if (dstIot && newIotId && dstIot !== newIotId) {
          return errorResponse("Mã AnyDesk " + anydeskId + " đã thuộc về Box thật khác (MAC: " + dstMac + ", Dự án: " + dstProj + ", IoT: " + dstIot + ")!");
        }
        var mergedProjC = (srcProj && srcProj !== "Kho thiết bị") ? srcProj : (dstProj || "Kho thiết bị");
        finalQaDate = dstQa || currentQaDateInRow;
        if (!finalQaDate && shouldAutoStampQaDate(mergedProjC, newIotId)) {
          finalQaDate = getVietnamDateString();
        }
        var dstRowNumC = targetAdArrIdx + 2;
        var srcRowNumC = sourceArrIdx + 2;
        devicesSheet.getRange(dstRowNumC, iotColIdx + 1).setValue(newIotId);
        devicesSheet.getRange(dstRowNumC, adColIdx + 1).setValue(anydeskId);
        if (projColIdx !== -1) devicesSheet.getRange(dstRowNumC, projColIdx + 1).setValue(mergedProjC);
        if (qaDateColIdx !== -1 && finalQaDate) devicesSheet.getRange(dstRowNumC, qaDateColIdx + 1).setValue(finalQaDate);
        devicesSheet.getRange(srcRowNumC, iotColIdx + 1).setValue("");
        if (projColIdx !== -1 && srcProj && srcProj !== "Kho thiết bị") {
          devicesSheet.getRange(srcRowNumC, projColIdx + 1).setValue("Kho thiết bị");
        }
        targetRowIdx = dstRowNumC;
        finalMacOut = dstMac;
        finalProjOut = mergedProjC;
        clearedMacOut = srcMac;
        mergedOut = true;
      }

      try {
        recordQaEventIfNeeded({
          anydesk_id: anydeskId || currentAdInRow,
          mac: finalMacOut,
          iot_id: newIotId,
          project: finalProjOut,
          qa_date: finalQaDate || "",
          source: "update_iot_id",
          notes: ""
        });
      } catch (qaIotErr) {
        Logger.log("recordQaEventIfNeeded error in handleUpdateIotId: " + qaIotErr.message);
      }
    } else if (targetRowIdx > 0) {
      devicesSheet.getRange(targetRowIdx, iotColIdx + 1).setValue(newIotId);

      if (anydeskId) {
        devicesSheet.getRange(targetRowIdx, adColIdx + 1).setValue(anydeskId);

        if (isPlaceholderMac(currentMacInRow)) {
          var newPlaceholderMac = "CHUA_MAC_" + anydeskId;
          devicesSheet.getRange(targetRowIdx, macColIdx + 1).setValue(newPlaceholderMac);
          finalMacOut = newPlaceholderMac;
        }
      }

      // Nếu Box đã nằm trong một Dự án và vừa được bổ sung Mã IoT nhưng chưa có ngày QA -> tự đóng dấu ngày QA hôm nay & ghi QA_Logs
      if (qaDateColIdx !== -1 && !finalQaDate && shouldAutoStampQaDate(currentProjInRow, newIotId)) {
        finalQaDate = getVietnamDateString();
        devicesSheet.getRange(targetRowIdx, qaDateColIdx + 1).setValue(finalQaDate);
      }
      try {
        recordQaEventIfNeeded({
          anydesk_id: anydeskId || currentAdInRow,
          mac: finalMacOut,
          iot_id: newIotId,
          project: currentProjInRow,
          qa_date: finalQaDate || "",
          source: "update_iot_id",
          notes: hasNotesParam ? notesParam : ""
        });
      } catch (qaIotErr) {
        Logger.log("recordQaEventIfNeeded error in handleUpdateIotId: " + qaIotErr.message);
      }
    } else {
      // Nếu chưa có dòng nào, tự động thêm mới với AnyDesk / MAC và Mã IoT này
      upsertDeviceByMacOrAnydesk(devicesSheet, mac || (anydeskId ? "CHUA_MAC_" + anydeskId : ""), anydeskId, {
        mac: mac || (anydeskId ? "CHUA_MAC_" + anydeskId : ""),
        anydesk_id: anydeskId,
        iot_id: newIotId,
        project: "Kho thiết bị",
        notes: notesParam
      });
    }

    if (targetRowIdx > 0 && hasNotesParam && notesColIdx !== -1) {
      devicesSheet.getRange(targetRowIdx, notesColIdx + 1).setValue(sanitizeSheetCell(notesParam));
    }

    // Nếu AnyDesk bị đổi sang mã mới, thay thế mã cũ trên tất cả các Sheet dữ liệu khác
    if (effectiveOldAd && anydeskId && effectiveOldAd !== anydeskId) {
      var ss = getSpreadsheet();
      var allSheets = ss.getSheets();
      for (var s = 0; s < allSheets.length; s++) {
        var sh = allSheets[s];
        var shName = String(sh.getName() || "").toLowerCase();
        if (shName === "devices") continue;
        var sLastRow = sh.getLastRow();
        var sLastCol = sh.getLastColumn();
        if (sLastRow === 0 || sLastCol === 0) continue;
        var sRange = sh.getRange(1, 1, sLastRow, Math.min(sLastCol, 15));
        var sValues = sRange.getValues();
        var isModified = false;
        for (var r = 0; r < sValues.length; r++) {
          for (var c = 0; c < sValues[r].length; c++) {
            if (normalizeAnydeskId(sValues[r][c]) === effectiveOldAd) {
              sValues[r][c] = anydeskId;
              isModified = true;
            }
          }
        }
        if (isModified) {
          sRange.setValues(sValues);
        }
      }
    }

    // Tự động đồng bộ cập nhật Mã IoT & AnyDesk sang Sheet Dự Án và Sheet Final
    try {
      syncProjectSheets();
    } catch (syncErr) {
      Logger.log("syncProjectSheets error in handleUpdateIotId: " + syncErr.message);
    }

    // Tự động đẩy cập nhật Mã IoT & AnyDesk sang Google Sheet đích ngoài (nếu đã cấu hình)
    try {
      var deviceProj = "Kho thiết bị";
      if (targetRowIdx > 0) {
        var projColIdx = headers.indexOf("project");
        if (projColIdx >= 0) {
          var pv = String(devicesSheet.getRange(targetRowIdx, projColIdx + 1).getValue() || "").trim();
          if (pv) deviceProj = pv;
        }
      }
      trySyncDeviceToExternalSheet({
        mac: finalMacOut,
        anydesk_id: anydeskId || effectiveOldAd,
        old_anydesk_id: effectiveOldAd,
        iot_id: newIotId,
        old_iot_id: currentIotInRow,
        allow_clear_iot: true,
        mac_ics: "",
        project: deviceProj || finalProjOut
      });
    } catch (extErr) {
      Logger.log("trySyncDeviceToExternalSheet error in handleUpdateIotId: " + extErr.message);
    }

    return {
      status: "ok",
      merged: mergedOut,
      deleted_mac: deletedMacOut,
      cleared_mac: clearedMacOut,
      cleared_project: clearedMacOut ? "Kho thiết bị" : "",
      message: mergedOut
        ? ("Đã gộp & cập nhật AnyDesk " + (anydeskId || effectiveOldAd) + " (không trùng dòng)!")
        : "Đã cập nhật AnyDesk & Mã IoT thành công!",
      mac: finalMacOut,
      project: finalProjOut,
      old_anydesk_id: effectiveOldAd,
      anydesk_id: anydeskId || effectiveOldAd,
      iot_id: newIotId,
      notes: hasNotesParam ? notesParam : ((sourceArrIdx >= 0 && notesColIdx !== -1) ? String(allValues[sourceArrIdx][notesColIdx] || "").trim() : ""),
      qa_date: finalQaDate || ""
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * POST action=assign_project
 * Gán danh sách box (target_macs) vào một Dự án cụ thể (ví dụ: 'Xã Xuyên Mộc') và cập nhật loại phần mềm (software).
 */
function handleAssignProject(params) {
  var projectName = params.project ? String(params.project).trim() : "";
  var software = params.software ? String(params.software).trim() : "";
  var notesParam = params.notes !== undefined ? String(params.notes).trim().slice(0, 500) : "";
  var clearNotes = params.clear_notes === true || String(params.clear_notes || "").toLowerCase() === "true";
  var targetMacs = params.target_macs;
  var actorScope = resolveGasActorForScope(params);

  if (!projectName) {
    return errorResponse("Thiếu tham số bắt buộc: project (Tên dự án)");
  }
  if (!isGasProjectAllowed(actorScope, projectName)) {
    return {
      status: "error",
      code: "FORBIDDEN",
      message: "Bạn không được phép gán thiết bị vào dự án: " + projectName
    };
  }

  if (typeof targetMacs === "string") {
    try {
      targetMacs = JSON.parse(targetMacs);
    } catch (e) {
      targetMacs = targetMacs.split(",").map(function(m) { return m.trim(); }).filter(Boolean);
    }
  }

  if (!Array.isArray(targetMacs) || targetMacs.length === 0) {
    return errorResponse("target_macs phải là danh sách mảng các địa chỉ MAC");
  }

  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
  } catch (e) {
    return {
      status: "error",
      code: "LOCK_BUSY",
      retryable: true,
      message: "Hệ thống đang bận, vui lòng thử lại sau."
    };
  }

  try {
    var devicesSheet = getSheet("Devices");
    try { bootstrapQaLogsFromDevicesIfEmpty(); } catch (bootErr) {}
    ensureHeaders(devicesSheet, DEVICES_REQUIRED_HEADERS);
    var headers = getSheetHeaders(devicesSheet);
    var macColIdx = headers.indexOf("mac");
    var adColIdx = headers.indexOf("anydesk_id");
    var projColIdx = headers.indexOf("project");
    var softColIdx = headers.indexOf("software");
    var iotColIdx = headers.indexOf("iot_id");
    var notesColIdx = headers.indexOf("notes");
    var qaDateColIdx = headers.indexOf("qa_date");

    if (macColIdx === -1 || projColIdx === -1) {
      return errorResponse("Sheet Devices thiếu cột mac hoặc project.");
    }

    var lastRow = devicesSheet.getLastRow();
    var updatedCount = 0;
    var qaStampedCount = 0;
    var qaEventsRecorded = 0;
    var todayStr = getVietnamDateString();

    if (lastRow > 1) {
      var numCols = headers.length;
      var values = devicesSheet.getRange(2, 1, lastRow - 1, numCols).getValues();
      var macSet = {};
      for (var j = 0; j < targetMacs.length; j++) {
        macSet[String(targetMacs[j]).trim().toLowerCase()] = true;
      }

      if (actorScope && Array.isArray(actorScope.allowed_projects) && actorScope.allowed_projects.length > 0) {
        for (var pIdx = 0; pIdx < values.length; pIdx++) {
          var pMac = String(values[pIdx][macColIdx]).trim().toLowerCase();
          if (macSet[pMac]) {
            var curProjName = String(values[pIdx][projColIdx] || "").trim() || "Kho thiết bị";
            if (!isGasProjectAllowed(actorScope, curProjName)) {
              return {
                status: "error",
                code: "FORBIDDEN",
                message: "Bạn không được phép thay đổi thiết bị đang thuộc dự án: " + curProjName
              };
            }
          }
        }
      }

      for (var i = 0; i < values.length; i++) {
        var rowMac = String(values[i][macColIdx]).trim().toLowerCase();
        if (macSet[rowMac]) {
          var rowNum = i + 2;
          devicesSheet.getRange(rowNum, projColIdx + 1).setValue(sanitizeSheetCell(projectName));
          if (softColIdx !== -1 && software) {
            devicesSheet.getRange(rowNum, softColIdx + 1).setValue(sanitizeSheetCell(software));
          }
          var rowAd = adColIdx !== -1 ? normalizeAnydeskId(values[i][adColIdx]) : "";
          var rowIot = iotColIdx !== -1 ? String(values[i][iotColIdx] || "").trim() : "";
          var rowNote = notesColIdx !== -1 ? String(values[i][notesColIdx] || "").trim() : "";
          var finalNote = notesParam ? notesParam : (clearNotes ? "" : rowNote);
          if (notesColIdx !== -1 && (notesParam || clearNotes)) {
            devicesSheet.getRange(rowNum, notesColIdx + 1).setValue(sanitizeSheetCell(finalNote));
          }
          var curQa = qaDateColIdx !== -1 ? normalizeQaDateValue(values[i][qaDateColIdx]) : "";

          var evRes = null;
          try {
            evRes = recordQaEventIfNeeded({
              anydesk_id: rowAd,
              mac: String(values[i][macColIdx] || "").trim().toUpperCase(),
              iot_id: rowIot,
              project: projectName,
              qa_date: todayStr,
              source: "assign_project",
              notes: finalNote
            });
            if (evRes && (evRes.action === "created" || evRes.action === "flipped_pass_to_error")) {
              qaEventsRecorded++;
            }
          } catch (qaAssErr) {
            Logger.log("recordQaEventIfNeeded error in assign_project: " + qaAssErr.message);
          }

          if (qaDateColIdx !== -1) {
            // Nếu chưa có qa_date hoặc vừa tạo lượt QA mới (VD: chuyển từ Dự án lỗi sang Dự án thường sau khi sửa) -> cập nhật ngày QA
            if ((!curQa && shouldAutoStampQaDate(projectName, rowIot)) || (evRes && evRes.action === "created" && evRes.qa_date)) {
              devicesSheet.getRange(rowNum, qaDateColIdx + 1).setValue(todayStr);
              qaStampedCount++;
            }
          }
          updatedCount++;
        }
      }
      SpreadsheetApp.flush();
    }

    try {
      syncProjectSheets();
    } catch (syncErr) {
      Logger.log("syncProjectSheets error in assign_project: " + syncErr.message);
    }

    return {
      status: "ok",
      updated_count: updatedCount,
      qa_stamped_count: qaStampedCount,
      qa_events_recorded: qaEventsRecorded,
      project: projectName,
      software: software,
      notes: notesParam,
      clear_notes: clearNotes
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * POST action=set_qa_date
 * Cho phép Quản trị viên gán ngày QA (YYYY-MM-DD) cho danh sách MAC hoặc toàn bộ Box hợp lệ chưa có ngày QA trong 1 Dự án.
 */
function handleSetQaDate(params) {
  var rawQaDate = params.qa_date !== undefined ? String(params.qa_date).trim() : "";
  var qaDate = rawQaDate ? normalizeQaDateValue(rawQaDate) : "";
  if (rawQaDate && !qaDate) {
    return errorResponse("Định dạng ngày QA không hợp lệ (cần YYYY-MM-DD hoặc YYYY-MM).");
  }

  var targetMacs = params.target_macs;
  if (typeof targetMacs === "string" && targetMacs.trim()) {
    try {
      targetMacs = JSON.parse(targetMacs);
    } catch (e) {
      targetMacs = targetMacs.split(",").map(function(m) { return m.trim(); }).filter(Boolean);
    }
  }
  var targetProject = params.project ? String(params.project).trim() : "";
  var onlyMissing = params.only_missing === true || String(params.only_missing).toLowerCase() === "true";

  if ((!Array.isArray(targetMacs) || targetMacs.length === 0) && !targetProject) {
    return errorResponse("Cần truyền target_macs hoặc project để cập nhật ngày QA.");
  }

  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
  } catch (e) {
    return {
      status: "error",
      code: "LOCK_BUSY",
      retryable: true,
      message: "Hệ thống đang bận, vui lòng thử lại sau."
    };
  }

  try {
    var devicesSheet = getSheet("Devices");
    ensureHeaders(devicesSheet, DEVICES_REQUIRED_HEADERS);
    var headers = getSheetHeaders(devicesSheet);
    var macColIdx = headers.indexOf("mac");
    var adColIdx = headers.indexOf("anydesk_id");
    var projColIdx = headers.indexOf("project");
    var iotColIdx = headers.indexOf("iot_id");
    var notesColIdx = headers.indexOf("notes");
    var qaDateColIdx = headers.indexOf("qa_date");

    if (qaDateColIdx === -1) {
      return errorResponse("Không thể tạo cột qa_date trong Sheet Devices.");
    }

    var lastRow = devicesSheet.getLastRow();
    var updatedCount = 0;
    var backfilledForLogs = [];

    if (lastRow > 1) {
      var values = devicesSheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
      var macSet = null;
      if (Array.isArray(targetMacs) && targetMacs.length > 0) {
        macSet = {};
        for (var j = 0; j < targetMacs.length; j++) {
          macSet[String(targetMacs[j]).trim().toLowerCase()] = true;
        }
      }

      var qaColValues = [];
      for (var i = 0; i < values.length; i++) {
        var curQa = normalizeQaDateValue(values[i][qaDateColIdx]);
        var rowMac = String(values[i][macColIdx] || "").trim().toLowerCase();
        var rowProj = String(values[i][projColIdx] || "").trim();
        var rowIot = iotColIdx !== -1 ? String(values[i][iotColIdx] || "").trim() : "";

        var matched = false;
        if (macSet && macSet[rowMac]) {
          matched = true;
        } else if (!macSet && targetProject && rowProj === targetProject) {
          if (shouldAutoStampQaDate(rowProj, rowIot)) {
            matched = true;
          }
        }

        if (matched && (!onlyMissing || !curQa)) {
          qaColValues.push([qaDate]);
          updatedCount++;
          if (qaDate) {
            backfilledForLogs.push({
              anydesk_id: adColIdx !== -1 ? normalizeAnydeskId(values[i][adColIdx]) : "",
              mac: String(values[i][macColIdx] || "").trim().toUpperCase(),
              iot_id: rowIot,
              project: rowProj,
              notes: notesColIdx !== -1 ? String(values[i][notesColIdx] || "").trim() : ""
            });
          }
        } else {
          qaColValues.push([values[i][qaDateColIdx]]);
        }
      }

      if (updatedCount > 0) {
        devicesSheet.getRange(2, qaDateColIdx + 1, qaColValues.length, 1).setValues(qaColValues);
        // Ghi gộp các lượt backfill vào QA_Logs (chỉ cho những box chưa có log)
        if (backfilledForLogs.length > 0) {
          try {
            var qaSheet = getOrCreateQaLogsSheet();
            bootstrapQaLogsFromDevicesIfEmpty(qaSheet);
            var existingLogs = getAllQaLogsObjects();
            var loggedKeys = {};
            for (var el = 0; el < existingLogs.length; el++) {
              if (existingLogs[el].anydesk_id) loggedKeys["ad:" + existingLogs[el].anydesk_id] = true;
              if (existingLogs[el].mac && !isPlaceholderMac(existingLogs[el].mac)) loggedKeys["mac:" + existingLogs[el].mac] = true;
            }
            var qaHdrs = getSheetHeaders(qaSheet);
            var nowIso = new Date().toISOString();
            var toAppend = [];
            for (var bf = 0; bf < backfilledForLogs.length; bf++) {
              var bItem = backfilledForLogs[bf];
              if ((bItem.anydesk_id && loggedKeys["ad:" + bItem.anydesk_id]) ||
                  (bItem.mac && !isPlaceholderMac(bItem.mac) && loggedKeys["mac:" + bItem.mac])) {
                continue;
              }
              if (bItem.anydesk_id) loggedKeys["ad:" + bItem.anydesk_id] = true;
              if (bItem.mac && !isPlaceholderMac(bItem.mac)) loggedKeys["mac:" + bItem.mac] = true;
              var rec = {
                log_id: generateQaLogId() + "_" + bf,
                qa_date: qaDate,
                qa_month: qaDate.slice(0, 7),
                timestamp: nowIso,
                anydesk_id: bItem.anydesk_id,
                mac: bItem.mac,
                iot_id: bItem.iot_id,
                project: bItem.project,
                result: isErrorProjectName(bItem.project) ? "ERROR" : "PASS",
                qa_round: 1,
                source: "backfill",
                notes: bItem.notes
              };
              var arr = [];
              for (var qh = 0; qh < qaHdrs.length; qh++) {
                var qk = qaHdrs[qh].toLowerCase();
                arr.push(rec[qk] !== undefined ? rec[qk] : "");
              }
              toAppend.push(arr);
            }
            if (toAppend.length > 0) {
              qaSheet.getRange(qaSheet.getLastRow() + 1, 1, toAppend.length, qaHdrs.length).setValues(toAppend);
            }
          } catch (bfLogErr) {
            Logger.log("backfill QA_Logs error in handleSetQaDate: " + bfLogErr.message);
          }
        }
        SpreadsheetApp.flush();
        try {
          updateDashboardSheet();
          SpreadsheetApp.flush();
        } catch (dashErr) {
          Logger.log("updateDashboardSheet error in handleSetQaDate: " + dashErr.message);
        }
      }
    }

    return {
      status: "ok",
      updated_count: updatedCount,
      qa_date: qaDate,
      project: targetProject
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * GET action=get_qa_logs
 * Trả về danh sách nhật ký lượt QA (QA_Logs) dùng cho thống kê tính lương theo lượt.
 */
function handleGetQaLogs(params) {
  var logs = getAllQaLogsObjects();
  var actorScope = resolveGasActorForScope(params);
  if (actorScope && Array.isArray(actorScope.allowed_projects) && actorScope.allowed_projects.length > 0) {
    logs = logs.filter(function(l) { return isGasProjectAllowed(actorScope, l.project); });
  }
  var filterMonth = params && params.month ? String(params.month).trim() : "";
  if (filterMonth && /^\d{4}-\d{2}$/.test(filterMonth)) {
    logs = logs.filter(function(l) { return l.qa_month === filterMonth; });
  }
  return {
    status: "ok",
    logs: logs
  };
}

/**
 * POST action=delete_qa_log
 * Cho phép Quản trị viên xóa 1 dòng nhật ký QA nếu lỡ thao tác nhầm.
 */
function handleDeleteQaLog(params) {
  var logId = params && params.log_id ? String(params.log_id).trim() : "";
  if (!logId) {
    return errorResponse("Thiếu tham số log_id cần xóa.");
  }

  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
  } catch (e) {
    return {
      status: "error",
      code: "LOCK_BUSY",
      retryable: true,
      message: "Hệ thống đang bận, vui lòng thử lại sau."
    };
  }

  try {
    var qaSheet = getOrCreateQaLogsSheet();
    var headers = getSheetHeaders(qaSheet);
    var idIdx = headers.indexOf("log_id");
    var projIdx = headers.indexOf("project");
    if (idIdx === -1) return errorResponse("Sheet QA_Logs thiếu cột log_id.");

    var lastRow = qaSheet.getLastRow();
    var foundRow = -1;
    var foundProj = "";
    if (lastRow > 1) {
      var vals = qaSheet.getRange(2, idIdx + 1, lastRow - 1, 1).getValues();
      for (var i = 0; i < vals.length; i++) {
        if (String(vals[i][0] || "").trim() === logId) {
          foundRow = i + 2;
          break;
        }
      }
      if (foundRow !== -1 && projIdx !== -1) {
        foundProj = String(qaSheet.getRange(foundRow, projIdx + 1).getValue() || "").trim();
      }
    }
    if (foundRow === -1) {
      return errorResponse("Không tìm thấy dòng QA log cần xóa: " + logId);
    }

    var actorScope = resolveGasActorForScope(params);
    if (!isGasProjectAllowed(actorScope, foundProj)) {
      return {
        status: "error",
        code: "FORBIDDEN",
        message: "Bạn không được phép xóa lượt QA của dự án: " + (foundProj || "Kho thiết bị")
      };
    }

    qaSheet.deleteRow(foundRow);
    SpreadsheetApp.flush();

    try {
      updateDashboardSheet();
      SpreadsheetApp.flush();
    } catch (dashErr) {
      Logger.log("updateDashboardSheet error in handleDeleteQaLog: " + dashErr.message);
    }

    return {
      status: "ok",
      deleted_log_id: logId,
      message: "Đã xóa lượt QA khỏi bảng nhật ký thành công."
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * POST action=create_task
 * PC App tạo nhiệm vụ cho danh sách các MAC boxes.
 */
function handleCreateTask(params) {
  var templateName = params.template_name ? String(params.template_name).trim() : "";
  var targetMacs = params.target_macs;

  if (!templateName) {
    return errorResponse("Thiếu tham số bắt buộc: template_name");
  }

  if (typeof targetMacs === "string") {
    try {
      targetMacs = JSON.parse(targetMacs);
    } catch (e) {
      targetMacs = targetMacs.split(",").map(function(m) { return m.trim(); }).filter(Boolean);
    }
  }

  if (!Array.isArray(targetMacs) || targetMacs.length === 0) {
    return errorResponse("target_macs phải là danh sách mảng các địa chỉ MAC");
  }

  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
  } catch (e) {
    return {
      status: "error",
      code: "LOCK_BUSY",
      retryable: true,
      message: "Hệ thống đang bận, vui lòng thử lại sau."
    };
  }

  try {
    // Kiểm tra template có tồn tại trong Templates sheet
    var templatesSheet = getSheet("Templates");
    var allTemplates = getSheetRowsAsObjects(templatesSheet);
    var foundTemplate = allTemplates.some(function(t) {
      return String(t.template_name || "").trim().toLowerCase() === templateName.toLowerCase();
    });

    if (!foundTemplate) {
      // Nếu có gửi kèm steps_json thì chỉ cho phép tạo template mới nếu có quyền templates.manage (hoặc admin)
      if (params.steps_json) {
        var canCreateTpl = isAdminAuthenticated(params);
        if (!canCreateTpl) {
          var tplActor = resolveSupabaseActorFromGas(params);
          var tplPerms = (tplActor && Array.isArray(tplActor.permissions)) ? tplActor.permissions : [];
          canCreateTpl = tplPerms.indexOf("templates.manage") !== -1;
        }
        if (!canCreateTpl) {
          return {
            status: "error",
            code: "FORBIDDEN",
            message: "Bạn không có quyền tạo template OTA mới (templates.manage)."
          };
        }
        var rawStepsStr = typeof params.steps_json === "object" ? JSON.stringify(params.steps_json) : String(params.steps_json);
        var unsafeErr = validateSafeStepsJson(rawStepsStr);
        if (unsafeErr) return errorResponse(unsafeErr);

        upsertRow(templatesSheet, "template_name", templateName, {
          template_name: templateName,
          steps_json: rawStepsStr,
          description: params.description || "",
          created_by: "auto",
          created_at: new Date().toISOString()
        });
      } else {
        return errorResponse("Không tìm thấy template có tên: " + templateName);
      }
    }
    var tasksSheet = getSheet("Tasks");
    var nowIso = new Date().toISOString();
    var taskIds = [];
    var rowsToAppend = [];
    var baseTimestamp = new Date().getTime();

    for (var i = 0; i < targetMacs.length; i++) {
      var mac = String(targetMacs[i]).trim();
      if (!mac) continue;

      var taskId = "TASK_" + baseTimestamp + "_" + i;
      taskIds.push(taskId);

      // columns: task_id | template_name | target_mac | status | created_at | claimed_at | completed_at | result
      rowsToAppend.push([
        taskId,
        templateName,
        mac,
        "pending",
        nowIso,
        "", // claimed_at
        "", // completed_at
        ""  // result
      ]);
    }

    if (rowsToAppend.length > 0) {
      var startRow = tasksSheet.getLastRow() + 1;
      tasksSheet.getRange(startRow, 1, rowsToAppend.length, 8).setValues(rowsToAppend);
    }
    invalidatePendingTasksCache();

    return {
      status: "ok",
      task_ids: taskIds
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * POST action=save_template
 * PC App lưu mẫu kịch bản các bước cài đặt (steps_json).
 */
function handleSaveTemplate(params) {
  var templateName = params.template_name ? String(params.template_name).trim() : "";
  if (!templateName) {
    return errorResponse("Thiếu tham số bắt buộc: template_name");
  }

  var stepsJson = params.steps_json;
  if (typeof stepsJson === "object") {
    stepsJson = JSON.stringify(stepsJson);
  } else if (stepsJson === undefined || stepsJson === null) {
    stepsJson = "[]";
  } else {
    stepsJson = String(stepsJson);
  }

  if (isPrinterConfigTemplatePayload(params)) {
    var parsedPrinterSteps;
    try {
      parsedPrinterSteps = typeof params.steps_json === "object"
        ? params.steps_json
        : JSON.parse(stepsJson);
    } catch (e) {
      parsedPrinterSteps = null;
    }
    var printerUrl = parsedPrinterSteps && parsedPrinterSteps[0] && parsedPrinterSteps[0].params
      ? parsedPrinterSteps[0].params.url
      : "";
    if (!isAllowedCloudPrintUrl(printerUrl)) {
      return {
        status: "error",
        code: "INVALID_URL",
        message: "URL máy in Cloud chỉ chấp nhận liên kết HTTPS dạng *.trycloudflare.com."
      };
    }
  }

  var unsafeErr = validateSafeStepsJson(stepsJson);
  if (unsafeErr) return errorResponse(unsafeErr);

  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
  } catch (e) {
    return {
      status: "error",
      code: "LOCK_BUSY",
      retryable: true,
      message: "Hệ thống đang bận, vui lòng thử lại sau."
    };
  }

  try {
    var templatesSheet = getSheet("Templates");
    var nowIso = new Date().toISOString();

    upsertRow(templatesSheet, "template_name", templateName, {
      template_name: templateName,
      steps_json: stepsJson,
      description: params.description !== undefined ? String(params.description) : "",
      created_by: params.created_by !== undefined ? String(params.created_by) : "admin",
      created_at: nowIso
    });
    invalidatePendingTasksCache();

    return {
      status: "ok"
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * GET action=get_devices (TỐI ƯU HÓA CHỊU TẢI CAO - KẾT HỢP RAM CACHE + BATCH FLUSH)
 * - Ghép trực tiếp nhịp sống mới nhất từ RAM Cache (hb_<mac>) vào kết quả trả về cho Website/PC App.
 * - Tuyệt đối không ghi lẻ từng ô trong vòng lặp, chỉ gọi Batch Flush tối đa 1 lần / 60 giây.
 */
function handleGetDevices(params) {
  var nowMs = new Date().getTime();
  var cache = CacheService.getScriptCache();

  // Nếu đã quá 60 giây chưa flush xuống Sheet, tranh thủ flush gộp 1 lần
  var lastFlushStr = cache.get(LAST_FLUSH_TS_KEY);
  var lastFlushMs = lastFlushStr ? parseInt(lastFlushStr, 10) : 0;
  if (!lastFlushMs || (nowMs - lastFlushMs) >= FLUSH_INTERVAL_MS) {
    var lock = LockService.getScriptLock();
    if (lock.tryLock(600)) {
      var gdFlushRes = null;
      try {
        cache.put(LAST_FLUSH_TS_KEY, String(nowMs), 3600);
        gdFlushRes = flushCachedHeartbeatsToSheet({ hasLock: true, deferExternalIo: true });
      } catch (e) {} finally {
        lock.releaseLock();
      }
      if (gdFlushRes) {
        runFlushExternalIo(gdFlushRes.extSyncQueue, gdFlushRes.supabaseForwardQueue);
      }
    }
  }

  var sheet = getSheet("Devices");
  var rawRows = getSheetRowsAsObjects(sheet);
  var OFFLINE_THRESHOLD_MS = 12 * 60 * 1000; // Quá 12 phút không gửi heartbeat -> offline

  // Đọc toàn bộ nhịp sống mới nhất đang nằm trong RAM Cache (cập nhật tức thì < 1 giây)
  var cacheKeysObj = {};
  for (var i = 0; i < rawRows.length; i++) {
    var rMac = String(rawRows[i].mac || "").trim().replace(/[:\-]/g, "").toUpperCase();
    var rAd = normalizeAnydeskId(rawRows[i].anydesk_id);
    if (rMac) cacheKeysObj["hb_" + rMac] = true;
    if (rAd) cacheKeysObj["hbad_" + rAd] = true;
  }
  var cachedMap = getCacheBatch(cache, Object.keys(cacheKeysObj));

  var devices = rawRows.map(function(r) {
    var rMac = String(r.mac || "").trim().replace(/[:\-]/g, "").toUpperCase();
    var rAd = normalizeAnydeskId(r.anydesk_id);
    var st = String(r.status || "").trim();
    var ls = String(r.last_seen || "").trim();
    var soft = String(r.software || "Radio 3.6");
    var ics = String(r.mac_ics || "");
    var appVer = String(r.app_version || "");
    var storage = String(r.storage_mb || "");
    var taskId = String(r.task_id || "");

    // Ghép dữ liệu mới nhất từ bộ nhớ đệm RAM (nếu vừa có Heartbeat mới gửi lên)
    var hbStr = cachedMap["hb_" + rMac] || (rAd ? cachedMap["hbad_" + rAd] : null);
    if (hbStr) {
      try {
        var hb = JSON.parse(hbStr);
        if (hb.mac && (!rMac || rMac.indexOf("CHUA_MAC_") === 0)) rMac = hb.mac;
        if (hb.anydesk_id) rAd = hb.anydesk_id;
        if (hb.last_seen) ls = hb.last_seen;
        if (hb.software) soft = hb.software;
        if (hb.mac_ics) ics = hb.mac_ics;
        if (hb.app_version !== undefined && String(hb.app_version) !== "") appVer = String(hb.app_version);
        if (hb.storage_mb !== undefined && String(hb.storage_mb) !== "") storage = String(hb.storage_mb);
        if (hb.current_task !== undefined) taskId = String(hb.current_task);
      } catch (e) {}
    }

    if (ls) {
      var seenMs = new Date(ls).getTime();
      if (!isNaN(seenMs)) {
        st = (nowMs - seenMs) <= OFFLINE_THRESHOLD_MS ? "online" : "offline";
      }
    }

    return {
      mac: rMac,
      anydesk_id: rAd,
      project: String(r.project || "Kho thiết bị"),
      software: soft,
      mac_ics: ics,
      iot_id: String(r.iot_id || ""),
      imei_sim: String(r.imei_sim || ""),
      status: st,
      last_seen: ls,
      app_version: appVer,
      storage_mb: storage,
      task_id: taskId,
      notes: String(r.notes || ""),
      qa_date: normalizeQaDateValue(r.qa_date)
    };
  });

  // Tự động loại bỏ các bản ghi trùng lặp (Deduplication) theo MAC thật và AnyDesk ID
  var seenMacsMap = {};
  var seenAdsMap = {};
  var uniqueDevices = [];
  for (var ud = 0; ud < devices.length; ud++) {
    var devObj = devices[ud];
    var dMac = devObj.mac;
    var dAd = devObj.anydesk_id;
    var isReal = dMac && !isPlaceholderMac(dMac);

    if (isReal && seenMacsMap[dMac]) continue;
    if (dAd && seenAdsMap[dAd]) continue;

    if (isReal) seenMacsMap[dMac] = true;
    if (dAd) seenAdsMap[dAd] = true;
    uniqueDevices.push(devObj);
  }

  var actorScope = resolveGasActorForScope(params);
  if (actorScope && Array.isArray(actorScope.allowed_projects) && actorScope.allowed_projects.length > 0) {
    uniqueDevices = uniqueDevices.filter(function(devObj) {
      return isGasProjectAllowed(actorScope, devObj.project);
    });
  }

  return {
    status: "ok",
    version: "2.2.0-auth-secured",
    devices: uniqueDevices
  };
}

/**
 * GET action=get_templates
 * Lấy danh sách toàn bộ các template kịch bản từ sheet Templates.
 */
function handleGetTemplates(params) {
  var sheet = getSheet("Templates");
  var rawRows = getSheetRowsAsObjects(sheet);

  var templates = rawRows.map(function(r) {
    return {
      template_name: String(r.template_name || ""),
      steps_json: String(r.steps_json || ""),
      description: String(r.description || ""),
      created_by: String(r.created_by || ""),
      created_at: String(r.created_at || "")
    };
  });

  return {
    status: "ok",
    templates: templates
  };
}

/**
 * GET action=get_tasks
 * Lấy danh sách nhiệm vụ gần đây (tối đa 50 rows cuối), lọc theo mac nếu có.
 */
function handleGetTasks(params) {
  var sheet = getSheet("Tasks");
  var rawRows = getSheetRowsAsObjects(sheet);
  var filterMac = params.mac ? String(params.mac).trim().toLowerCase() : "";

  var filtered = rawRows.filter(function(t) {
    if (!filterMac) return true;
    return String(t.target_mac || "").trim().toLowerCase() === filterMac;
  });

  // Giới hạn 50 tasks gần nhất
  if (filtered.length > 50) {
    filtered = filtered.slice(filtered.length - 50);
  }

  var tasks = filtered.map(function(t) {
    return {
      task_id: String(t.task_id || ""),
      template_name: String(t.template_name || ""),
      target_mac: String(t.target_mac || ""),
      status: String(t.status || ""),
      created_at: String(t.created_at || ""),
      claimed_at: String(t.claimed_at || ""),
      completed_at: String(t.completed_at || ""),
      result: String(t.result || "")
    };
  });

  return {
    status: "ok",
    tasks: tasks
  };
}

// ==============================================================================
// TIỆN ÍCH THIẾT LẬP TỰ ĐỘNG (SETUP AUTOMATION)
// ==============================================================================

/**
 * Khởi tạo tự động 4 sheet chuẩn với đầy đủ header và định dạng.
 * Admin chỉ cần bấm "Run" -> chọn setupSheets() trong Apps Script Editor.
 */
function setupSheets() {
  var ss = getSpreadsheet();
  var sheetDefinitions = [
    {
      name: "Devices",
      headers: DEVICES_REQUIRED_HEADERS
    },
    {
      name: "Tasks",
      headers: ["task_id", "template_name", "target_mac", "status", "created_at", "claimed_at", "completed_at", "result"]
    },
    {
      name: "Templates",
      headers: ["template_name", "steps_json", "description", "created_by", "created_at"]
    },
    {
      name: "Heartbeat",
      headers: ["mac", "timestamp", "ram_mb", "storage_mb", "current_task", "app_version", "ip"]
    },
    {
      name: "QA_Logs",
      headers: QA_LOGS_HEADERS
    }
  ];

  sheetDefinitions.forEach(function(def) {
    var sheet = ss.getSheetByName(def.name);
    if (!sheet) {
      sheet = ss.insertSheet(def.name);
    }
    ensureHeaders(sheet, def.headers);
  });

  // Khởi tạo các mẫu kịch bản dự án mặc định nếu sheet Templates chưa có dữ liệu
  var tplSheet = ss.getSheetByName("Templates");
  if (tplSheet && tplSheet.getLastRow() <= 1) {
    var nowIso = new Date().toISOString();
    var defaultTemplates = [
      [
        "deploy_radio_36",
        JSON.stringify([
          {"action": "shell_cmd", "params": {"cmd": "am force-stop vn.phitn.app.radiostation ; am force-stop com.radiostation"}},
          {"action": "download_apk", "params": {"url": "https://drive.usercontent.google.com/download?id=1fU02IfohDL0FnLFmkz1TZ3tlSrpDfRdD&export=download&confirm=t", "save_as": "Radio3.6.apk", "sha256": "009a270407ef34350468a5eaadfee7dd066c62519688f4a40cc22c1d41beabd2"}},
          {"action": "install_apk", "params": {"file": "Radio3.6.apk", "sha256": "009a270407ef34350468a5eaadfee7dd066c62519688f4a40cc22c1d41beabd2"}},
          {"action": "shell_cmd", "params": {"cmd": "rm -f /sdcard/SGL_Tasks/Radio3.6.apk 2>/dev/null || true"}},
          {"action": "start_app", "params": {"package": "vn.phitn.app.radiostation", "activity": "vn.phitn.app.radiostation.ui.SplashActivity"}},
          {"action": "report_field", "params": {"field": "software", "value": "Radio 3.6"}}
        ], null, 2),
        "Cài đặt & Nâng cấp Radio 3.6 (HTTPS + kiểm tra SHA-256 & cài qua Root)",
        "admin",
        nowIso
      ],
      [
        "deploy_vnpt_ics",
        JSON.stringify([
          {"action": "shell_cmd", "params": {"cmd": "am force-stop vn.phitn.app.radiostation ; am force-stop com.radiostation"}},
          {"action": "download_apk", "params": {"url": "https://drive.usercontent.google.com/download?id=1Qozu11xJNhvwSFlTPfC8rpFa8Zy8gLvF&export=download&confirm=t", "save_as": "ics.apk", "sha256": "905ab396b22cf413db8415cc9dc7d8230e317989ee7be86dbd6d66a72e6239b2"}},
          {"action": "install_apk", "params": {"file": "ics.apk", "sha256": "905ab396b22cf413db8415cc9dc7d8230e317989ee7be86dbd6d66a72e6239b2"}},
          {"action": "shell_cmd", "params": {"cmd": "rm -f /sdcard/SGL_Tasks/ics.apk 2>/dev/null || true"}},
          {"action": "start_app", "params": {"package": "com.app.ics_content_management", "activity": "vn.vnpt.digo.ics.MainActivity"}},
          {"action": "extract_ics_mac", "params": {"package": "com.app.ics_content_management"}},
          {"action": "report_field", "params": {"field": "software", "value": "VNPT ICS"}}
        ], null, 2),
        "Chuyển sang VNPT ICS (HTTPS + kiểm tra SHA-256, cài ICS, tự động lấy MAC ICS lên Sheet)",
        "admin",
        nowIso
      ],
      [
        "deploy_radio_166",
        JSON.stringify([
          {"action": "shell_cmd", "params": {"cmd": "am force-stop vn.phitn.app.radiostation ; am force-stop com.radiostation"}},
          {"action": "download_apk", "params": {"url": "https://drive.usercontent.google.com/download?id=1fa3-qqFUJ6d9sCuLjidHAI6eom1mlxJ5&export=download&confirm=t", "save_as": "radio.apk", "sha256": "3d2138fb5b222512d4b9937ecdf3656fb4cc6f066ed48702d1ed45f1ed79bf2b"}},
          {"action": "install_apk", "params": {"file": "radio.apk", "sha256": "3d2138fb5b222512d4b9937ecdf3656fb4cc6f066ed48702d1ed45f1ed79bf2b", "allow_downgrade": true}},
          {"action": "shell_cmd", "params": {"cmd": "rm -f /sdcard/SGL_Tasks/radio.apk 2>/dev/null || true"}},
          {"action": "start_app", "params": {"package": "vn.phitn.app.radiostation", "activity": "vn.phitn.app.radiostation.ui.SplashActivity"}},
          {"action": "report_field", "params": {"field": "software", "value": "Radio 1.66"}}
        ], null, 2),
        "Chuyển sang Radio 1.66 (HTTPS + kiểm tra SHA-256 & cài đè hạ phiên bản qua Root)",
        "admin",
        nowIso
      ],
      [
        "deploy_radio_20",
        JSON.stringify([
          {"action": "shell_cmd", "params": {"cmd": "am force-stop vn.phitn.app.radiostation ; am force-stop com.radiostation"}},
          {"action": "download_apk", "params": {"url": "https://drive.usercontent.google.com/download?id=1bLxqszxg5DficlG02cWZFjmGLxbMhiFT&export=download&confirm=t", "save_as": "Radio2.0.apk", "sha256": "c03bfcecdfb475894475a37bf3b16ee773a81049d0f7e20472a73efb7b91f4d1"}},
          {"action": "install_apk", "params": {"file": "Radio2.0.apk", "sha256": "c03bfcecdfb475894475a37bf3b16ee773a81049d0f7e20472a73efb7b91f4d1"}},
          {"action": "shell_cmd", "params": {"cmd": "rm -f /sdcard/SGL_Tasks/Radio2.0.apk 2>/dev/null || true"}},
          {"action": "start_app", "params": {"package": "vn.phitn.app.radiostation", "activity": "vn.phitn.app.radiostation.ui.SplashActivity"}},
          {"action": "report_field", "params": {"field": "software", "value": "Radio 2.0"}}
        ], null, 2),
        "Nâng cấp Radio 2.0 (HTTPS + kiểm tra SHA-256 & cài đè sạch qua Root, cấu hình Radio 2.0)",
        "admin",
        nowIso
      ],
      [
        "reinstall_stage1_anydesk",
        JSON.stringify([
          {"action": "shell_cmd", "params": {"cmd": "appops set com.anydesk.anydeskandroid PROJECT_MEDIA allow ; appops set com.anydesk.anydeskandroid SYSTEM_ALERT_WINDOW allow ; settings put secure enabled_accessibility_services com.anydesk.adcontrol.aosp/com.anydesk.adcontrol.AccService:com.anydesk.adcontrol.ad1/com.anydesk.adcontrol.AccService ; settings put secure accessibility_enabled 1 ; dumpsys deviceidle whitelist +com.anydesk.anydeskandroid >/dev/null 2>&1 ; cmd appops set com.anydesk.anydeskandroid RUN_IN_BACKGROUND allow >/dev/null 2>&1 ; cmd appops set com.anydesk.anydeskandroid RUN_ANY_IN_BACKGROUND allow >/dev/null 2>&1 ; true"}},
          {"action": "shell_cmd", "params": {"cmd": "has_id=\"\" ; for base in /data_mirror/data_de/null/0/com.anydesk.anydeskandroid /data_mirror/data_ce/null/0/com.anydesk.anydeskandroid /data/user_de/0/com.anydesk.anydeskandroid /data/user/0/com.anydesk.anydeskandroid /data/data/com.anydesk.anydeskandroid; do   for f in \"$base/files/.anydesk/system.conf\" \"$base/files/.anydesk/service.conf\"; do     if [ -f \"$f\" ] && grep -q 'ad.anynet.id=' \"$f\" 2>/dev/null; then has_id=\"1\"; fi;   done; done ; if [ -z \"$has_id\" ]; then   monkey -p com.anydesk.anydeskandroid -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1 ;   i=0; while [ $i -lt 10 ]; do sleep 1;     for base in /data_mirror/data_de/null/0/com.anydesk.anydeskandroid /data_mirror/data_ce/null/0/com.anydesk.anydeskandroid /data/user_de/0/com.anydesk.anydeskandroid /data/user/0/com.anydesk.anydeskandroid /data/data/com.anydesk.anydeskandroid; do       if [ -f \"$base/files/.anydesk/system.conf\" ] && grep -q 'ad.anynet.id=' \"$base/files/.anydesk/system.conf\" 2>/dev/null; then i=10; fi;     done; i=$((i+1));   done; fi"}},
          {"action": "shell_cmd", "params": {"cmd": "monkey -p com.anydesk.anydeskandroid -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1 ; sleep 2"}}
        ], null, 2),
        "GĐ1: Cài lại AnyDesk + Mật khẩu + Cấp quyền (giữ nguyên mọi app & dự án)",
        "admin",
        nowIso
      ]
    ];
    tplSheet.getRange(2, 1, defaultTemplates.length, 5).setValues(defaultTemplates);
  }

  // Xóa sheet mặc định ("Sheet1" / "Trang tính 1") nếu đang trống và đã có các sheet khác
  var defaultSheet = ss.getSheetByName("Sheet1") || ss.getSheetByName("Trang tính 1");
  if (defaultSheet && defaultSheet.getLastRow() === 0 && ss.getSheets().length > 1) {
    try {
      ss.deleteSheet(defaultSheet);
    } catch (e) {
      Logger.log("Không thể xóa sheet mặc định: " + e.message);
    }
  }

  Logger.log("Khởi tạo cấu trúc các Sheet thành công!");
}

/**
 * Menu tùy chỉnh khi mở Google Sheet trực tiếp trên trình duyệt.
 */
function onOpen() {
  var ui = SpreadsheetApp.getUi();
  ui.createMenu("🚀 SGL Quản Trị")
    .addItem("📊 Cập nhật Sheet DASHBOARD Tổng Quan", "updateDashboardSheet")
    .addItem("🔄 Đồng bộ & Tách Sheet theo từng Dự án", "syncProjectSheets")
    .addItem("🚀 Ghi gộp RAM Cache xuống Sheet ngay (Batch Flush)", "flushCachedHeartbeatsToSheet")
    .addItem("⚡ Bật Chế Độ Chịu Tải Cao (Tự động Flush 5 phút/lần)", "setupHighLoadTrigger")
    .addSeparator()
    .addItem("🛠 Khởi tạo lại cấu trúc Sheet chuẩn", "setupSheets")
    .addToUi();
}

/**
 * Cài đặt Trigger định kỳ 5 phút/lần tự động gom dữ liệu Heartbeat từ RAM Cache ghi xuống Sheet.
 */
function setupHighLoadTrigger() {
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === "flushCachedHeartbeatsToSheet") {
      ScriptApp.deleteTrigger(triggers[i]);
    }
  }
  ScriptApp.newTrigger("flushCachedHeartbeatsToSheet")
    .timeBased()
    .everyMinutes(5)
    .create();
  try {
    SpreadsheetApp.getUi().alert("✅ Đã kích hoạt Chế độ Chịu Tải Cao (In-Memory Cache + Batch Flush 5 phút/lần) thành công!");
  } catch (e) {
    Logger.log("Đã kích hoạt Trigger flushCachedHeartbeatsToSheet 5 phút/lần.");
  }
}

/**
 * POST action=sync_project_sheets
 * Yêu cầu Webhook đồng bộ lại các sheet dự án.
 */
function handleSyncProjectSheets(params) {
  try {
    try { flushCachedHeartbeatsToSheet({ skipIngest: true, skipSync: true }); } catch (fe) {}
    syncProjectSheets({ updateDashboard: true, rebuildCharts: true });
    return {
      status: "ok",
      message: "Đã phân tách Sheet dự án và cập nhật Sheet DASHBOARD thành công."
    };
  } catch (e) {
    return errorResponse("Lỗi đồng bộ Sheet: " + e.message);
  }
}

/**
 * POST action=sync_dashboard
 * Cập nhật nhanh riêng Sheet DASHBOARD Tổng Quan (kèm biểu đồ).
 */
function handleSyncDashboard(params) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
  } catch (e) {
    return {
      status: "error",
      code: "LOCK_BUSY",
      retryable: true,
      message: "Hệ thống đang bận, vui lòng thử lại sau."
    };
  }
  try {
    var preloadedRows = null;
    var dashOpts = { rebuildCharts: true };
    var fromSupabase = params && String(params.source || "").toLowerCase() === "supabase";

    if (fromSupabase) {
      var authPayload = {
        session_token: (params && params.session_token) ? String(params.session_token).trim() : "",
        auth_token: (params && (params.session_token || params.auth_token)) ? String(params.session_token || params.auth_token).trim() : "",
        legacy_token: (params && params.legacy_token) || ""
      };
      var sbDevRes = callSupabaseRpcFromGas(Object.assign({ action: "get_devices" }, authPayload));
      var sbQaRes = callSupabaseRpcFromGas(Object.assign({ action: "get_qa_logs" }, authPayload));
      if (!sbDevRes || sbDevRes.status !== "ok" || !Array.isArray(sbDevRes.devices)) {
        return errorResponse("Không thể lấy danh sách thiết bị từ Supabase: " + ((sbDevRes && sbDevRes.message) || "Unknown"));
      }
      preloadedRows = sbDevRes.devices;
      if (sbQaRes && sbQaRes.status === "ok" && Array.isArray(sbQaRes.logs)) {
        dashOpts.preloadedQaLogs = sbQaRes.logs;
      }
    }

    var summary = updateDashboardSheet(preloadedRows, dashOpts);
    SpreadsheetApp.flush();
    return {
      status: "ok",
      sheet_name: "DASHBOARD",
      source: fromSupabase ? "supabase" : "sheet",
      summary: summary,
      message: "Đã cập nhật Sheet DASHBOARD Tổng Quan" + (fromSupabase ? " từ Supabase" : "") + " (" + summary.total_devices + " box, QA tháng " + summary.current_month_vi + ": " + summary.qa_month_total + " lượt)!"
    };
  } catch (e) {
    return errorResponse("Lỗi cập nhật Sheet DASHBOARD: " + e.message);
  } finally {
    lock.releaseLock();
  }
}

/**
 * POST action=sync_qa_logs_from_supabase
 * Đồng bộ toàn bộ bảng qa_logs từ Supabase Cloud về tab QA_Logs trên Google Sheet (không trùng dòng,
 * chỉ ghi lại khi có thay đổi thực sự). Dùng cho GitHub Actions Cron hoặc gọi thủ công.
 */
function handleSyncQaLogsFromSupabase(params) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
  } catch (e) {
    return {
      status: "error",
      code: "LOCK_BUSY",
      retryable: true,
      message: "Hệ thống đang bận, vui lòng thử lại sau."
    };
  }
  try {
    var authPayload = {
      session_token: (params && params.session_token) ? String(params.session_token).trim() : "",
      auth_token: (params && (params.session_token || params.auth_token)) ? String(params.session_token || params.auth_token).trim() : "",
      legacy_token: (params && params.legacy_token) || ""
    };
    var sbQaRes = callSupabaseRpcFromGas(Object.assign({ action: "get_qa_logs" }, authPayload));
    if (!sbQaRes || sbQaRes.status !== "ok" || !Array.isArray(sbQaRes.logs)) {
      return errorResponse("Không thể lấy danh sách QA_Logs từ Supabase: " + ((sbQaRes && sbQaRes.message) || "Unknown"));
    }

    var qaSheet = getOrCreateQaLogsSheet();
    var headers = getSheetHeaders(qaSheet);
    var logs = sbQaRes.logs;

    var newRows = [];
    var newMap = {};
    for (var i = 0; i < logs.length; i++) {
      var item = logs[i] || {};
      var logId = String(item.log_id || "").trim();
      if (!logId) continue;
      var rowArr = [];
      for (var c = 0; c < headers.length; c++) {
        var h = headers[c];
        var val = item[h];
        if (val === null || val === undefined) {
          rowArr.push("");
        } else if (h === "qa_round") {
          rowArr.push(String(val));
        } else {
          rowArr.push(String(val));
        }
      }
      newRows.push(rowArr);
      newMap[logId] = rowArr.join("\u001F");
    }

    var lastRow = qaSheet.getLastRow();
    var oldRowCount = lastRow > 1 ? (lastRow - 1) : 0;
    var oldMap = {};
    var logIdColIdx = headers.indexOf("log_id");
    var sameOrderAndContent = (oldRowCount === newRows.length);

    if (oldRowCount > 0) {
      var oldDisplay = qaSheet.getRange(2, 1, oldRowCount, headers.length).getDisplayValues();
      for (var r = 0; r < oldDisplay.length; r++) {
        var oRow = oldDisplay[r];
        var oId = logIdColIdx !== -1 ? String(oRow[logIdColIdx] || "").trim() : "";
        var oSig = oRow.map(function(v) { return String(v == null ? "" : v); }).join("\u001F");
        if (oId) oldMap[oId] = oSig;
        if (sameOrderAndContent && oSig !== newRows[r].join("\u001F")) {
          sameOrderAndContent = false;
        }
      }
    }

    var added = 0;
    var updated = 0;
    var removed = 0;
    var newIds = Object.keys(newMap);
    for (var n = 0; n < newIds.length; n++) {
      var nid = newIds[n];
      if (!oldMap.hasOwnProperty(nid)) {
        added++;
      } else if (oldMap[nid] !== newMap[nid]) {
        updated++;
      }
    }
    var oldIds = Object.keys(oldMap);
    for (var o = 0; o < oldIds.length; o++) {
      if (!newMap.hasOwnProperty(oldIds[o])) {
        removed++;
      }
    }

    var changed = !sameOrderAndContent || added > 0 || updated > 0 || removed > 0;
    if (changed) {
      if (newRows.length > 0) {
        var targetRange = qaSheet.getRange(2, 1, newRows.length, headers.length);
        targetRange.setNumberFormat("@");
        targetRange.setValues(newRows);
      }
      if (oldRowCount > newRows.length) {
        qaSheet.getRange(2 + newRows.length, 1, oldRowCount - newRows.length, headers.length).clearContent();
      }
      try {
        PropertiesService.getScriptProperties().setProperty(QA_LOGS_BOOTSTRAPPED_PROP, "1");
      } catch (propErr) {}
      SpreadsheetApp.flush();
    }

    return {
      status: "ok",
      sheet_name: "QA_Logs",
      total_logs: newRows.length,
      added: added,
      updated: updated,
      removed: removed,
      changed: changed,
      message: changed
        ? ("Đã đồng bộ QA_Logs từ Supabase: " + newRows.length + " dòng (+" + added + " mới, ~" + updated + " sửa, -" + removed + " xóa).")
        : ("QA_Logs đã khớp hoàn toàn với Supabase (" + newRows.length + " dòng, không có thay đổi).")
    };
  } catch (e) {
    return errorResponse("Lỗi đồng bộ QA_Logs từ Supabase: " + e.message);
  } finally {
    lock.releaseLock();
  }
}

/**
 * POST action=batch_import_devices
 * Nạp hàng loạt thiết bị (từ file Excel/Google Sheet cũ) vào hệ thống quản lý.
 */
function handleBatchImportDevices(params) {
  var rawDevices = params.devices;
  if (!rawDevices) {
    return errorResponse("Thiếu tham số devices");
  }

  var devicesList = [];
  if (typeof rawDevices === "string") {
    try {
      devicesList = JSON.parse(rawDevices);
    } catch (e) {
      return errorResponse("devices phải là chuỗi JSON mảng hợp lệ: " + e.message);
    }
  } else if (Array.isArray(rawDevices)) {
    devicesList = rawDevices;
  }

  if (devicesList.length === 0) {
    return errorResponse("Danh sách devices rỗng");
  }

  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(30000);
  } catch (e) {
    return errorResponse("Hệ thống đang bận, vui lòng thử lại sau.");
  }

  try {
    try {
      flushCachedHeartbeatsToSheet({ skipIngest: true, skipSync: true, hasLock: true });
    } catch (fe) {}

    var devicesSheet = getSheet("Devices");
    ensureHeaders(devicesSheet, [
      "mac", "anydesk_id", "project", "software", "mac_ics", 
      "status", "last_seen", "app_version", "storage_mb", "task_id", 
      "iot_id", "imei_sim", "notes"
    ]);

    var importedCount = 0;
    for (var i = 0; i < devicesList.length; i++) {
      var d = devicesList[i];
      var mac = d.mac ? String(d.mac).trim().replace(/[:\-]/g, "").toUpperCase() : "";
      var adId = d.anydesk_id ? normalizeAnydeskId(d.anydesk_id) : "";
      if (!mac && !adId) continue;
      if (!mac) mac = "CHUA_MAC_" + (adId || i);

      upsertDeviceByMacOrAnydesk(devicesSheet, mac, adId, {
        mac: mac,
        anydesk_id: adId,
        project: d.project ? String(d.project).trim() : "Kho thiết bị",
        software: d.software ? String(d.software).trim() : "Radio 3.6",
        mac_ics: d.mac_ics ? String(d.mac_ics).trim() : "",
        status: d.status || "offline",
        last_seen: d.last_seen || "",
        app_version: d.app_version || "",
        storage_mb: d.storage_mb || "",
        task_id: d.task_id || "",
        iot_id: d.iot_id ? String(d.iot_id).trim() : "",
        imei_sim: d.imei_sim ? String(d.imei_sim).trim() : "",
        notes: d.notes ? String(d.notes).trim() : ""
      });
      importedCount++;
    }

    // Tự động phân tách dữ liệu sang từng Sheet dự án
    try {
      syncProjectSheets();
    } catch (syncErr) {
      Logger.log("syncProjectSheets error: " + syncErr.message);
    }

    return {
      status: "ok",
      imported_count: importedCount,
      message: "Đã nạp thành công " + importedCount + " thiết bị và phân tách các Sheet dự án."
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Tự động đồng bộ và tách dữ liệu:
 * 1. Sheet "FINAL - TẤT CẢ DỰ ÁN": Tổng hợp toàn bộ các thiết bị trên hệ thống.
 * 2. Mỗi Dự án (vd: "Xã Xuyên Mộc (Đợt 1)", "Box Bảo Hành", "Android Dự Phòng", "Kho thiết bị"...)
 *    có riêng 1 Sheet hiển thị danh sách thiết bị thuộc dự án đó.
 */
/**
 * Ghi dữ liệu dạng bảng vào Sheet mà KHÔNG dùng clear() hoặc setBorder() lặp lại.
 * Chỉ định dạng header 1 lần nếu header chưa khớp hoặc mới tạo sheet; chỉ clearContent() phần dòng dư.
 */
function writeStyledTableNoClear(sheet, headers, tableData, headerBg, headerFg) {
  var numCols = headers.length;
  var prevLastRow = sheet.getLastRow();
  var prevLastCol = sheet.getLastColumn();

  var needHeaderFormat = false;
  if (prevLastRow === 0 || prevLastCol < numCols) {
    needHeaderFormat = true;
  } else {
    var curHeader = sheet.getRange(1, 1, 1, numCols).getValues()[0];
    for (var h = 0; h < numCols; h++) {
      if (String(curHeader[h] || "").trim() !== String(headers[h])) {
        needHeaderFormat = true;
        break;
      }
    }
  }

  if (needHeaderFormat) {
    var hdrRange = sheet.getRange(1, 1, 1, numCols);
    hdrRange.setValues([headers]);
    hdrRange.setFontWeight("bold");
    if (headerBg) hdrRange.setBackground(headerBg);
    if (headerFg) hdrRange.setFontColor(headerFg);
    if (sheet.getFrozenRows() < 1) {
      sheet.setFrozenRows(1);
    }
  }

  if (tableData && tableData.length > 0) {
    sheet.getRange(2, 1, tableData.length, numCols).setValues(tableData);
  }

  var newTotalRows = 1 + (tableData ? tableData.length : 0);
  if (prevLastRow > newTotalRows) {
    sheet.getRange(newTotalRows + 1, 1, prevLastRow - newTotalRows, Math.max(prevLastCol, numCols)).clearContent();
  }
  if (prevLastCol > numCols && prevLastRow > 0) {
    sheet.getRange(1, numCols + 1, Math.max(prevLastRow, newTotalRows), prevLastCol - numCols).clearContent();
  }
}

function handleCleanupGoogleSheet(params) {
  params = params || {};
  var dryRun = params.dry_run === true || String(params.dry_run || "").toLowerCase() === "true";
  var keepCore = {
    "dashboard": true,
    "devices": true,
    "qa_logs": true,
    "tasks": true,
    "templates": true,
    "heartbeat": true,
    "config_radio20": true
  };
  var hideInternal = {
    "tasks": true,
    "templates": true,
    "heartbeat": true
  };
  var keepExtra = {};
  if (Array.isArray(params.keep_extra)) {
    for (var ke = 0; ke < params.keep_extra.length; ke++) {
      var kn = String(params.keep_extra[ke] || "").trim().toLowerCase();
      if (kn) keepExtra[kn] = true;
    }
  }

  var ss = getSpreadsheet();
  var sheets = ss.getSheets();
  var inspection = [];
  var toDelete = [];

  for (var i = 0; i < sheets.length; i++) {
    var sh = sheets[i];
    var name = String(sh.getName() || "").trim();
    var lower = name.toLowerCase();
    var isKept = !!(keepCore[lower] || keepExtra[lower]);
    var info = {
      name: name,
      rows: sh.getLastRow(),
      cols: sh.getLastColumn(),
      hidden: typeof sh.isSheetHidden === "function" ? sh.isSheetHidden() : false,
      action: isKept ? (hideInternal[lower] ? "keep_and_hide" : "keep_visible") : "delete"
    };
    inspection.push(info);
    if (!isKept) {
      toDelete.push(sh);
    }
  }

  if (dryRun) {
    return {
      status: "ok",
      dry_run: true,
      total_sheets: sheets.length,
      to_delete_count: toDelete.length,
      sheets: inspection
    };
  }

  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(25000);
  } catch (e) {
    return { status: "error", code: "LOCK_BUSY", retryable: true, message: "Hệ thống đang bận, thử lại sau." };
  }

  try {
    var deletedNames = [];
    for (var d = 0; d < toDelete.length; d++) {
      if (ss.getSheets().length <= 1) break;
      var delName = toDelete[d].getName();
      try {
        ss.deleteSheet(toDelete[d]);
        deletedNames.push(delName);
      } catch (delErr) {
        Logger.log("Không thể xóa tab " + delName + ": " + delErr.message);
      }
    }

    // Dọn bớt log Heartbeat cũ (chỉ giữ tiêu đề cho nhẹ file)
    var hbSheet = ss.getSheetByName("Heartbeat");
    if (hbSheet && hbSheet.getLastRow() > 1) {
      hbSheet.getRange(2, 1, hbSheet.getLastRow() - 1, Math.max(hbSheet.getLastColumn(), 1)).clearContent();
    }

    // Đặt DASHBOARD lên tab đầu tiên, hiện rõ DASHBOARD / Devices / QA_Logs và ẩn các tab kỹ thuật ít xem
    var dashSheet = ss.getSheetByName("DASHBOARD");
    if (dashSheet) {
      try {
        dashSheet.showSheet();
        ss.setActiveSheet(dashSheet);
        ss.moveActiveSheet(1);
      } catch (mvErr) {}
    }

    var remaining = ss.getSheets();
    var finalTabs = [];
    for (var r = 0; r < remaining.length; r++) {
      var rs = remaining[r];
      var rName = String(rs.getName() || "").trim();
      var rLower = rName.toLowerCase();
      if (hideInternal[rLower] && remaining.length > 1) {
        try { rs.hideSheet(); } catch (hErr) {}
      } else if (rLower === "dashboard" || rLower === "devices" || rLower === "qa_logs") {
        try { rs.showSheet(); } catch (sErr) {}
      }
      finalTabs.push({
        name: rName,
        rows: rs.getLastRow(),
        hidden: typeof rs.isSheetHidden === "function" ? rs.isSheetHidden() : false
      });
    }

    SpreadsheetApp.flush();
    return {
      status: "ok",
      dry_run: false,
      deleted_count: deletedNames.length,
      deleted_tabs: deletedNames,
      remaining_tabs: finalTabs,
      message: "Đã dọn sạch " + deletedNames.length + " tab dự án thừa! Google Sheet hiện chỉ còn " + finalTabs.length + " tab gọn nhẹ (ưu tiên DASHBOARD đầu tiên)."
    };
  } finally {
    lock.releaseLock();
  }
}

function syncProjectSheets(options) {
  options = options || {};
  if (DASHBOARD_ONLY_SHEET_MODE && !options.forceSplitTabs) {
    if (options.updateDashboard) {
      try {
        updateDashboardSheet(null, { rebuildCharts: !!options.rebuildCharts });
      } catch (dashErr) {}
    }
    return;
  }
  var targetProjects = Array.isArray(options.targetProjects) ? options.targetProjects : null;
  var isPartial = !!(targetProjects && targetProjects.length > 0);
  var targetProjectsSet = {};
  if (isPartial) {
    for (var tp = 0; tp < targetProjects.length; tp++) {
      var tpName = String(targetProjects[tp] || "").trim();
      if (tpName) targetProjectsSet[tpName] = true;
    }
  }

  var ss = getSpreadsheet();
  var masterSheet = getSheet("Devices");
  ensureHeaders(masterSheet, DEVICES_REQUIRED_HEADERS);

  // 0. Trước khi xóa/vẽ lại các Sheet dự án, tự động quét xem người dùng có vừa tạo Sheet dự án mới
  // và paste danh sách mã AnyDesk vào đó không để gom về bảng Devices tổng trước.
  if (!options.skipIngest) {
    try {
      ingestProjectSheetsToMaster();
    } catch (ingErr) {
      Logger.log("ingestProjectSheetsToMaster error in syncProjectSheets: " + ingErr.message);
    }
  }

  // Xóa các tab cũ thời điểm đầu không còn phù hợp (chỉ quét khi đồng bộ toàn bộ)
  if (!isPartial) {
    var legacySheets = ["Android Mới", "Radio 3.6", "Radio 1.66", "ICS"];
    for (var l = 0; l < legacySheets.length; l++) {
      var oldS = ss.getSheetByName(legacySheets[l]);
      if (oldS) {
        try { ss.deleteSheet(oldS); } catch (e) {}
      }
    }
  }

  var rawRows = getSheetRowsAsObjects(masterSheet);

  // Loại bỏ các bản ghi trùng lặp trước khi vẽ các Sheet dự án
  var seenMacsProj = {};
  var seenAdsProj = {};
  var dedupedRows = [];
  for (var dr = 0; dr < rawRows.length; dr++) {
    var rowItem = rawRows[dr];
    var rMacClean = String(rowItem.mac || "").trim().replace(/[:\-]/g, "").toUpperCase();
    var rAdClean = normalizeAnydeskId(rowItem.anydesk_id);
    var hasReal = rMacClean && !isPlaceholderMac(rMacClean);

    if (hasReal && seenMacsProj[rMacClean]) continue;
    if (rAdClean && seenAdsProj[rAdClean]) continue;

    if (hasReal) seenMacsProj[rMacClean] = true;
    if (rAdClean) seenAdsProj[rAdClean] = true;
    dedupedRows.push(rowItem);
  }

  var byProject = {};

  for (var i = 0; i < dedupedRows.length; i++) {
    var r = dedupedRows[i];
    var proj = String(r.project || "").trim();
    if (!proj) proj = "Kho thiết bị";
    if (!byProject[proj]) {
      byProject[proj] = [];
    }
    byProject[proj].push(r);
  }

  var hasEmptiedTargetProj = false;
  if (isPartial) {
    for (var chkProj in targetProjectsSet) {
      if (!byProject[chkProj]) {
        hasEmptiedTargetProj = true;
        break;
      }
    }
  }

  // Cột hiển thị cho từng sheet dự án
  var projHeaders = [
    "STT", "MÃ ANYDESK", "MÃ IOT", "MAC ANDROID", "MÃ ICS", 
    "TRẠNG THÁI", "PHẦN MỀM", "APP VER", "PING CUỐI (HEARTBEAT)", 
    "IMEI SIM", "TASK HIỆN TẠI", "GHI CHÚ"
  ];

  // 1. CẬP NHẬT TỪNG SHEET DỰ ÁN (ở chế độ partial chỉ vẽ lại các tab dự án thực sự có thay đổi, không clear()/setBorder())
  var activeProjectSafeNames = {};
  for (var projName in byProject) {
    var safeName = projName.replace(/[\[\]\*\?\/\\:]/g, "-").substring(0, 80).trim();
    activeProjectSafeNames[safeName.toLowerCase()] = true;
    var pSheet = ss.getSheetByName(safeName);
    if (isPartial && pSheet && !targetProjectsSet[projName]) {
      continue;
    }
    if (!pSheet) {
      pSheet = ss.insertSheet(safeName);
    }

    var items = byProject[projName];
    var tableData = [];
    if (items && items.length > 0) {
      for (var j = 0; j < items.length; j++) {
        var it = items[j];
        tableData.push([
          j + 1,
          String(it.anydesk_id || ""),
          String(it.iot_id || ""),
          String(it.mac || "").toUpperCase(),
          String(it.mac_ics || ""),
          String(it.status || ""),
          String(it.software || ""),
          String(it.app_version || ""),
          String(it.last_seen || ""),
          String(it.imei_sim || ""),
          String(it.task_id || ""),
          String(it.notes || "")
        ]);
      }
    }
    writeStyledTableNoClear(pSheet, projHeaders, tableData, "#1E293B", "#F8FAFC");
  }

  // 1b. TỰ ĐỘNG DỌN DẸP / XÓA CÁC TAB DỰ ÁN CŨ KHÔNG CÒN THIẾT BỊ NÀO & LÀM SẠCH CÁC TAB NHÁP (New, Box Lỗi...)
  if (!isPartial || options.cleanupDrafts || hasEmptiedTargetProj) {
    var protectedSheets = {
      "devices": true,
      "tasks": true,
      "templates": true,
      "heartbeat": true,
      "qa_logs": true,
      "dashboard": true,
      "dashboard - tổng quan": true,
      "final - tất cả dự án": true,
      "config_radio20": true,
      "sheet1": true,
      "trang tính 1": true,
      "cấu hình": true
    };

    // Tạo bảng tra cứu nhanh AnyDesk -> Dự án chính thức hiện tại
    var adToActiveProj = {};
    for (var dIdx = 0; dIdx < dedupedRows.length; dIdx++) {
      var dRow = dedupedRows[dIdx];
      var normAd = normalizeAnydeskId(dRow.anydesk_id);
      var dProj = String(dRow.project || "").trim();
      if (normAd) {
        adToActiveProj[normAd] = dProj;
      }
    }

    var existingSheets = ss.getSheets();
    for (var esIdx = 0; esIdx < existingSheets.length; esIdx++) {
      var curS = existingSheets[esIdx];
      var curName = String(curS.getName() || "").trim();
      var curLower = curName.toLowerCase();

      // Giữ nguyên các sheet hệ thống và sheet dự án đang có thiết bị hoạt động
      if (!curName || protectedSheets[curLower] || activeProjectSafeNames[curLower]) {
        continue;
      }

      var isStagingOrDraft = (
        curLower === "new" || curLower === "mới" || curLower === "box mới" ||
        curLower === "box lỗi" || curLower === "loi" || curLower === "lỗi" ||
        curLower.indexOf("nháp") !== -1 || curLower.indexOf("draft") !== -1
      );

      if (isStagingOrDraft) {
        // Sheet nháp / staging (New, box lỗi):
        // Tự động loại bỏ các dòng AnyDesk đã được phân chia vào các Dự Án chính thức
        var curLastRow = curS.getLastRow();
        var curLastCol = curS.getLastColumn();
        if (curLastRow > 0 && curLastCol > 0) {
          var sheetData = curS.getRange(1, 1, curLastRow, Math.min(curLastCol, 15)).getValues();
          var keptRows = [];
          var removedCount = 0;

          for (var r = 0; r < sheetData.length; r++) {
            var row = sheetData[r];
            var rowText = row.join(" ").toLowerCase();

            // Giữ lại dòng tiêu đề nếu có
            if (r === 0 && (rowText.indexOf("stt") !== -1 || rowText.indexOf("anydesk") !== -1 || rowText.indexOf("mac") !== -1)) {
              keptRows.push(row);
              continue;
            }

            var rowAd = "";
            for (var c = 0; c < Math.min(row.length, 5); c++) {
              var candAd = normalizeAnydeskId(row[c]);
              if (/^\d{8,11}$/.test(candAd)) {
                rowAd = candAd;
                break;
              }
            }

            if (rowAd) {
              var assignedP = adToActiveProj[rowAd];
              // Nếu Box này ĐÃ ĐƯỢC CHUYỂN vào một Dự Án thực tế (khác "Kho thiết bị" và khác tên sheet này) -> Bỏ dòng!
              if (assignedP && assignedP !== "Kho thiết bị" && assignedP.toLowerCase() !== curLower) {
                removedCount++;
                continue;
              }
            }
            keptRows.push(row);
          }

          if (removedCount > 0) {
            // Kiểm tra xem còn dòng dữ liệu thực tế nào không (ngoài tiêu đề)
            var hasRealData = false;
            for (var kr = 0; kr < keptRows.length; kr++) {
              var krStr = keptRows[kr].join("").trim();
              if (krStr && !/^(stt|anydesk|mac|mã)/i.test(keptRows[kr].join(" "))) {
                hasRealData = true;
                break;
              }
            }

            if (hasRealData && keptRows.length > 0) {
              curS.getRange(1, 1, keptRows.length, keptRows[0].length).setValues(keptRows);
              if (curLastRow > keptRows.length) {
                curS.getRange(keptRows.length + 1, 1, curLastRow - keptRows.length, Math.max(curLastCol, keptRows[0].length)).clearContent();
              }
            } else {
              curS.clearContent();
            }
          }
        }
      } else {
        // Đối với tab Dự Án cũ (như 'tịnh biên 83 box' sau khi chuyển hết sang 'tịnh biên 87 box'):
        // Vì số lượng Box hiện tại thuộc dự án này đã = 0, tự động XÓA TAB để làm sạch bảng tính!
        try {
          if (ss.getSheets().length > 1) {
            ss.deleteSheet(curS);
          }
        } catch (delErr) {
          Logger.log("Không thể tự động xóa tab dự án cũ '" + curName + "': " + delErr.message);
        }
      }
    }
  }

  // 2. CẬP NHẬT SHEET "FINAL - TẤT CẢ DỰ ÁN"
  // Bỏ qua khi đang flush ngầm (skipFinal) hoặc khi đồng bộ cục bộ 1 vài dự án (trừ khi yêu cầu syncFinal: true)
  if (!options.skipFinal && (!isPartial || options.syncFinal)) {
    var finalSheetName = "FINAL - TẤT CẢ DỰ ÁN";
    var fSheet = ss.getSheetByName(finalSheetName);
    if (!fSheet) {
      fSheet = ss.insertSheet(finalSheetName, 0); // Đặt ở vị trí đầu tiên
    }

    var finalHeaders = [
      "STT", "DỰ ÁN (ĐỊA BÀN)", "MÃ ANYDESK", "MÃ IOT", "MAC ANDROID", "MÃ ICS", 
      "TRẠNG THÁI", "PHẦN MỀM", "APP VER", "PING CUỐI (HEARTBEAT)", 
      "IMEI SIM", "TASK HIỆN TẠI", "GHI CHÚ", "NGÀY QA"
    ];

    var globalStt = 1;
    var finalData = [];
    for (var p in byProject) {
      var pItems = byProject[p];
      for (var k = 0; k < pItems.length; k++) {
        var itm = pItems[k];
        finalData.push([
          globalStt++,
          p,
          String(itm.anydesk_id || ""),
          String(itm.iot_id || ""),
          String(itm.mac || "").toUpperCase(),
          String(itm.mac_ics || ""),
          String(itm.status || ""),
          String(itm.software || ""),
          String(itm.app_version || ""),
          String(itm.last_seen || ""),
          String(itm.imei_sim || ""),
          String(itm.task_id || ""),
          String(itm.notes || ""),
          normalizeQaDateValue(itm.qa_date)
        ]);
      }
    }

    writeStyledTableNoClear(fSheet, finalHeaders, finalData, "#0F172A", "#38BDF8");
  }

  // 3. CẬP NHẬT SHEET "DASHBOARD" TỔNG QUAN (khi đồng bộ đầy đủ hoặc được yêu cầu)
  if (!isPartial || options.updateDashboard) {
    try {
      updateDashboardSheet(dedupedRows, { rebuildCharts: !isPartial || !!options.rebuildCharts });
    } catch (dashErr) {
      Logger.log("updateDashboardSheet error in syncProjectSheets: " + dashErr.message);
    }
  }
}

/**
 * Tạo / cập nhật tự động Sheet "DASHBOARD" ở vị trí đầu tiên của Google Sheet:
 * - Khối KPI Tổng quan toàn hệ thống & Sản lượng QA tháng hiện tại (tính cả Box lỗi)
 * - Bảng 1: Chi tiết số lượng Box đã QA theo từng Dự án trong tháng hiện tại
 * - Bảng 2: Lịch sử sản lượng QA theo từng tháng (Đạt / Lỗi / Tỷ lệ lỗi / Chi tiết dự án)
 * - Bảng 3: Tổng hợp toàn bộ số lượng Box theo từng Dự án (Online / Chậm / Offline / Mã IoT / Chưa MAC / QA tháng này)
 * - Bảng 4: Phân bổ theo Phần mềm cài đặt
 * - Biểu đồ cột sản lượng QA theo tháng (tự tạo ở cột L khi có dữ liệu)
 */
function updateDashboardSheet(preloadedRows, options) {
  options = options || {};
  var ss = getSpreadsheet();
  var now = new Date();
  var nowMs = now.getTime();
  var todayStr = getVietnamDateString();
  var curMonthKey = todayStr.slice(0, 7); // YYYY-MM
  var curMonthVi = curMonthKey.slice(5, 7) + "/" + curMonthKey.slice(0, 4);
  var updatedAtStr = "";
  try {
    updatedAtStr = Utilities.formatDate(now, "Asia/Ho_Chi_Minh", "dd/MM/yyyy HH:mm:ss");
  } catch (e) {
    updatedAtStr = now.toISOString();
  }

  var rows = preloadedRows;
  if (!Array.isArray(rows)) {
    var masterSheet = getSheet("Devices");
    ensureHeaders(masterSheet, DEVICES_REQUIRED_HEADERS);
    var rawRows = getSheetRowsAsObjects(masterSheet);

    // Ghép trạng thái Heartbeat mới nhất từ RAM Cache để số Online/Offline chính xác tức thì
    var cache = CacheService.getScriptCache();
    var cacheKeysObj = {};
    for (var rk = 0; rk < rawRows.length; rk++) {
      var cMac = String(rawRows[rk].mac || "").trim().replace(/[:\-]/g, "").toUpperCase();
      var cAd = normalizeAnydeskId(rawRows[rk].anydesk_id);
      if (cMac) cacheKeysObj["hb_" + cMac] = true;
      if (cAd) cacheKeysObj["hbad_" + cAd] = true;
    }
    var cachedMap = getCacheBatch(cache, Object.keys(cacheKeysObj));

    var seenMac = {};
    var seenAd = {};
    rows = [];
    for (var ri = 0; ri < rawRows.length; ri++) {
      var item = rawRows[ri];
      var iMac = String(item.mac || "").trim().replace(/[:\-]/g, "").toUpperCase();
      var iAd = normalizeAnydeskId(item.anydesk_id);
      var hbStr = cachedMap["hb_" + iMac] || (iAd ? cachedMap["hbad_" + iAd] : null);
      if (hbStr) {
        try {
          var hb = JSON.parse(hbStr);
          if (hb.mac && isPlaceholderMac(iMac)) iMac = String(hb.mac).trim().replace(/[:\-]/g, "").toUpperCase();
          if (hb.last_seen) item.last_seen = hb.last_seen;
          if (hb.software) item.software = hb.software;
        } catch (pe) {}
      }
      var hasReal = iMac && !isPlaceholderMac(iMac);
      if (hasReal && seenMac[iMac]) continue;
      if (iAd && seenAd[iAd]) continue;
      if (hasReal) seenMac[iMac] = true;
      if (iAd) seenAd[iAd] = true;
      item.mac = iMac;
      item.anydesk_id = iAd;
      rows.push(item);
    }
  }

  // Tổng hợp dữ liệu thiết bị
  var totalDevices = rows.length;
  var cntOnline = 0;
  var cntSlow = 0;
  var cntOffline = 0;
  var cntPendingMac = 0;
  var cntMissingQaDate = 0;

  var qaCurMonthTotal = 0;   // Tổng LƯỢT QA tháng hiện tại (tính lương)
  var qaCurMonthPass = 0;
  var qaCurMonthError = 0;
  var qaCurMonthRetest = 0;  // Số lượt QA lại (Lần 2+)
  var qaCurUniqueBoxMap = {};

  var projStats = {};     // project -> { project, isError, isKho, total, online, slow, offline, hasIot, pendingMac, qaMonthCount }
  var qaCurProjStats = {}; // project -> { project, isError, count, passCount, errorCount, retestCount, uniqueBoxes, latestDate }
  var monthlyStats = {};   // YYYY-MM -> { monthKey, total, pass, error, retest, uniqueBoxes, projCounts }
  var softStats = {};      // software -> { software, total, online, slow, offline, hasIot, pendingMac, qaMonthCount }
  var softByBoxKey = {};

  for (var i = 0; i < rows.length; i++) {
    var d = rows[i];
    var mac = String(d.mac || "").trim().replace(/[:\-]/g, "").toUpperCase();
    var adClean = normalizeAnydeskId(d.anydesk_id);
    var proj = String(d.project || "").trim() || "Kho thiết bị";
    var soft = String(d.software || "").trim() || "Radio 3.6";
    var iotId = String(d.iot_id || "").trim();
    var qaDate = normalizeQaDateValue(d.qa_date);
    var isPending = isPlaceholderMac(mac);
    var isErrProj = isErrorProjectName(proj);
    var isKho = proj.toLowerCase() === "kho thiết bị";
    var hasIot = hasValidIotId(iotId);
    var qaEligible = shouldAutoStampQaDate(proj, iotId);

    if (adClean) softByBoxKey["ad:" + adClean] = soft;
    if (mac && !isPending) softByBoxKey["mac:" + mac] = soft;

    // Đánh giá trạng thái giống Web Dashboard (<=8p Online, <=12p Chậm, >12p Offline)
    var stTag = "offline";
    var ls = String(d.last_seen || "").trim();
    if (ls) {
      var seenMs = new Date(ls).getTime();
      if (!isNaN(seenMs)) {
        var diffMin = Math.max(0, (nowMs - seenMs) / 60000);
        if (diffMin <= 8) stTag = "online";
        else if (diffMin <= 12) stTag = "slow";
      }
    }

    if (stTag === "online") cntOnline++;
    else if (stTag === "slow") cntSlow++;
    else cntOffline++;
    if (isPending) cntPendingMac++;

    if (!projStats[proj]) {
      projStats[proj] = {
        project: proj, isError: isErrProj, isKho: isKho,
        total: 0, online: 0, slow: 0, offline: 0,
        hasIot: 0, pendingMac: 0, qaMonthCount: 0
      };
    }
    var ps = projStats[proj];
    ps.total++;
    if (stTag === "online") ps.online++;
    else if (stTag === "slow") ps.slow++;
    else ps.offline++;
    if (hasIot) ps.hasIot++;
    if (isPending) ps.pendingMac++;

    if (!softStats[soft]) {
      softStats[soft] = {
        software: soft, total: 0, online: 0, slow: 0, offline: 0,
        hasIot: 0, pendingMac: 0, qaMonthCount: 0
      };
    }
    var ssItem = softStats[soft];
    ssItem.total++;
    if (stTag === "online") ssItem.online++;
    else if (stTag === "slow") ssItem.slow++;
    else ssItem.offline++;
    if (hasIot) ssItem.hasIot++;
    if (isPending) ssItem.pendingMac++;

    if (qaEligible && !qaDate) {
      cntMissingQaDate++;
    }
  }

  // Tổng hợp LƯỢT QA (tính lương) từ dữ liệu truyền vào (Supabase) hoặc Sheet QA_Logs
  var qaLogs = [];
  if (Array.isArray(options.preloadedQaLogs)) {
    qaLogs = options.preloadedQaLogs;
  } else {
    try {
      qaLogs = getAllQaLogsObjects();
    } catch (qlErr) {
      Logger.log("getAllQaLogsObjects error in updateDashboardSheet: " + qlErr.message);
    }
  }

  for (var li = 0; li < qaLogs.length; li++) {
    var log = qaLogs[li];
    if (!log.qa_month || !/^\d{4}-\d{2}$/.test(log.qa_month)) continue;
    var lMonth = log.qa_month;
    var lProj = String(log.project || "").trim() || "Khác";
    var lIsErr = log.result === "ERROR" || isErrorProjectName(lProj);
    var lRound = log.qa_round || 1;
    var lBoxKey = log.anydesk_id || log.mac || log.log_id;

    if (!monthlyStats[lMonth]) {
      monthlyStats[lMonth] = {
        monthKey: lMonth, total: 0, pass: 0, error: 0, retest: 0,
        uniqueBoxes: {}, projCounts: {}
      };
    }
    var ms = monthlyStats[lMonth];
    ms.total++;
    if (lIsErr) ms.error++;
    else ms.pass++;
    if (lRound >= 2) ms.retest++;
    if (lBoxKey) ms.uniqueBoxes[lBoxKey] = true;
    ms.projCounts[lProj] = (ms.projCounts[lProj] || 0) + 1;

    if (lMonth === curMonthKey) {
      qaCurMonthTotal++;
      if (lIsErr) qaCurMonthError++;
      else qaCurMonthPass++;
      if (lRound >= 2) qaCurMonthRetest++;
      if (lBoxKey) qaCurUniqueBoxMap[lBoxKey] = true;

      if (projStats[lProj]) projStats[lProj].qaMonthCount++;
      var boxSoft = (log.anydesk_id && softByBoxKey["ad:" + log.anydesk_id]) || (log.mac && softByBoxKey["mac:" + log.mac]) || "";
      if (boxSoft && softStats[boxSoft]) softStats[boxSoft].qaMonthCount++;

      if (!qaCurProjStats[lProj]) {
        qaCurProjStats[lProj] = {
          project: lProj, isError: lIsErr, count: 0, passCount: 0, errorCount: 0,
          retestCount: 0, uniqueBoxes: {}, latestDate: ""
        };
      }
      var qcp = qaCurProjStats[lProj];
      qcp.count++;
      if (lIsErr) qcp.errorCount++;
      else qcp.passCount++;
      if (lRound >= 2) qcp.retestCount++;
      if (lBoxKey) qcp.uniqueBoxes[lBoxKey] = true;
      if (log.qa_date && (!qcp.latestDate || log.qa_date > qcp.latestDate)) qcp.latestDate = log.qa_date;
    }
  }
  var qaCurMonthUniqueBoxes = Object.keys(qaCurUniqueBoxMap).length;

  // Sắp xếp danh sách
  var allProjectsList = Object.keys(projStats).map(function(k) { return projStats[k]; }).sort(function(a, b) {
    if (a.isKho !== b.isKho) return a.isKho ? 1 : -1;
    if (a.isError !== b.isError) return a.isError ? 1 : -1;
    if (b.total !== a.total) return b.total - a.total;
    return a.project.localeCompare(b.project);
  });

  var qaCurProjectsList = Object.keys(qaCurProjStats).map(function(k) { return qaCurProjStats[k]; }).sort(function(a, b) {
    if (a.isError !== b.isError) return a.isError ? 1 : -1;
    if (b.count !== a.count) return b.count - a.count;
    return a.project.localeCompare(b.project);
  });

  var monthlyList = Object.keys(monthlyStats).map(function(k) { return monthlyStats[k]; }).sort(function(a, b) {
    return b.monthKey.localeCompare(a.monthKey); // Mới nhất lên đầu
  });

  var softList = Object.keys(softStats).map(function(k) { return softStats[k]; }).sort(function(a, b) {
    return b.total - a.total;
  });

  // Dựng ma trận 10 cột (A:J) để ghi hàng loạt cực nhanh
  var COLS = 10;
  var gridValues = [];
  var gridBgs = [];
  var gridFColors = [];
  var gridFWeights = [];
  var gridHAligns = [];
  var merges = [];       // { row (1-based), col (1-based), numCols }
  var bigValueRows = []; // 1-based row indices for larger font size
  var sectionTitleRows = [];

  function fillArr(val, len) {
    var a = [];
    for (var x = 0; x < len; x++) a.push(val);
    return a;
  }

  function pushRow(vals, bg, fg, weight, align) {
    var rowV = [];
    for (var c = 0; c < COLS; c++) {
      rowV.push(vals[c] !== undefined ? vals[c] : "");
    }
    gridValues.push(rowV);
    gridBgs.push(Array.isArray(bg) ? bg : fillArr(bg || "#FFFFFF", COLS));
    gridFColors.push(Array.isArray(fg) ? fg : fillArr(fg || "#0F172A", COLS));
    gridFWeights.push(Array.isArray(weight) ? weight : fillArr(weight || "normal", COLS));
    gridHAligns.push(Array.isArray(align) ? align : fillArr(align || "left", COLS));
    return gridValues.length; // 1-based row number
  }

  function pushBlank() {
    return pushRow([], "#FFFFFF", "#0F172A", "normal", "left");
  }

  function pushSectionHeader(title) {
    var rIdx = pushRow([title], "#0F172A", "#38BDF8", "bold", "left");
    merges.push({ row: rIdx, col: 1, numCols: COLS });
    sectionTitleRows.push(rIdx);
    return rIdx;
  }

  function formatPct(num, den) {
    if (!den || den <= 0) return "0.0%";
    return ((num * 100) / den).toFixed(1) + "%";
  }

  function formatDateViSimple(isoDate) {
    if (!isoDate || isoDate.length < 10) return "";
    return isoDate.slice(8, 10) + "/" + isoDate.slice(5, 7) + "/" + isoDate.slice(0, 4);
  }

  // --- BANNER TIÊU ĐỀ ---
  var rTitle = pushRow(["📊 SGL SMART BROADCAST — DASHBOARD TỔNG QUAN THIẾT BỊ & SẢN LƯỢNG QA"], "#0B1120", "#FFFFFF", "bold", "left");
  merges.push({ row: rTitle, col: 1, numCols: COLS });
  bigValueRows.push({ row: rTitle, size: 14 });

  var rSub = pushRow([
    "Cập nhật: " + updatedAtStr + " (GMT+7)   |   Kỳ QA hiện tại: Tháng " + curMonthVi + "   |   Tự động đồng bộ từ Sheet Devices"
  ], "#1E293B", "#CBD5E1", "normal", "left");
  merges.push({ row: rSub, col: 1, numCols: COLS });

  pushBlank();

  // --- MỤC 1: KPI TỔNG QUAN ---
  pushSectionHeader("1. CHỈ SỐ TỔNG QUAN HỆ THỐNG & LƯỢT QA TÍNH LƯƠNG THÁNG " + curMonthVi);
  pushRow(
    [
      "TỔNG BOX", "ĐANG ONLINE", "MẠNG CHẬM", "ĐANG OFFLINE", "SỐ DỰ ÁN",
      "TỔNG LƯỢT QA " + curMonthVi, "LƯỢT ĐẠT", "LƯỢT LỖI", "LƯỢT QA LẠI (L2+)", "CHƯA NGÀY QA (CŨ)"
    ],
    ["#E0F2FE", "#DCFCE7", "#FEF3C7", "#FEE2E2", "#F3E8FF", "#CCFBF1", "#DCFCE7", "#FEE2E2", "#EDE9FE", "#FEF3C7"],
    ["#0369A1", "#15803D", "#B45309", "#B91C1C", "#6D28D9", "#0F766E", "#15803D", "#B91C1C", "#6D28D9", "#B45309"],
    "bold",
    "center"
  );
  var rKpiVal = pushRow(
    [
      totalDevices, cntOnline, cntSlow, cntOffline, allProjectsList.length,
      qaCurMonthTotal, qaCurMonthPass, qaCurMonthError, qaCurMonthRetest, cntMissingQaDate
    ],
    ["#F0F9FF", "#F0FDF4", "#FFFBEB", "#FEF2F2", "#FAF5FF", "#F0FDFA", "#F0FDF4", "#FEF2F2", "#F5F3FF", "#FFFBEB"],
    ["#0284C7", "#16A34A", "#D97706", "#DC2626", "#7C3AED", "#0D9488", "#16A34A", "#DC2626", "#7C3AED", "#D97706"],
    "bold",
    "center"
  );
  bigValueRows.push({ row: rKpiVal, size: 16 });

  pushBlank();

  // --- MỤC 2: CHI TIẾT LƯỢT QA THÁNG HIỆN TẠI (TÍNH LƯƠNG) ---
  pushSectionHeader("2. CHI TIẾT SỐ LƯỢT QA TRONG THÁNG " + curMonthVi + " (TÍNH LƯƠNG — GỒM CẢ BOX LỖI & QA LẠI)");
  pushRow(
    ["STT", "DỰ ÁN", "PHÂN LOẠI", "SỐ LƯỢT QA", "TỶ TRỌNG (%)", "BOX DUY NHẤT", "LƯỢT QA LẠI (L2+)", "NGÀY QA GẦN NHẤT", "NGUỒN DỮ LIỆU", "GHI CHÚ"],
    "#334155", "#F8FAFC", "bold",
    ["center", "left", "center", "right", "right", "right", "right", "center", "center", "left"]
  );

  if (qaCurProjectsList.length === 0) {
    var rEmptyQa = pushRow(["Chưa có lượt QA nào trong tháng " + curMonthVi + ". (Nếu đã làm từ đầu tháng, vào Web -> Thống Kê QA Tháng -> Gán ngày QA cho dữ liệu cũ)"], "#F8FAFC", "#64748B", "normal", "left");
    merges.push({ row: rEmptyQa, col: 1, numCols: COLS });
  } else {
    for (var qi = 0; qi < qaCurProjectsList.length; qi++) {
      var qp = qaCurProjectsList[qi];
      var qpUniqueCnt = Object.keys(qp.uniqueBoxes).length;
      var rowBg = qp.isError ? "#FEF2F2" : (qi % 2 === 1 ? "#F8FAFC" : "#FFFFFF");
      var rowFg = qp.isError ? "#991B1B" : "#0F172A";
      pushRow(
        [
          qi + 1,
          qp.project,
          qp.isError ? "⚠️ Lượt lỗi" : "✅ Lượt đạt",
          qp.count,
          formatPct(qp.count, qaCurMonthTotal),
          qpUniqueCnt,
          qp.retestCount,
          formatDateViSimple(qp.latestDate),
          "QA_Logs",
          qp.isError ? "Tính vào tổng lượt QA tháng" : (qp.retestCount > 0 ? ("Có " + qp.retestCount + " lượt QA lại sau sửa") : "")
        ],
        rowBg, rowFg,
        ["normal", "bold", "bold", "bold", "normal", "normal", qp.retestCount > 0 ? "bold" : "normal", "normal", "normal", "normal"],
        ["center", "left", "center", "right", "right", "right", "right", "center", "center", "left"]
      );
    }
    pushRow(
      [
        "",
        "TỔNG CỘNG LƯỢT QA THÁNG " + curMonthVi,
        qaCurMonthPass + " đạt · " + qaCurMonthError + " lỗi",
        qaCurMonthTotal,
        "100.0%",
        qaCurMonthUniqueBoxes,
        qaCurMonthRetest,
        "",
        qaCurProjectsList.length + " dự án",
        "Con số tính lương tháng " + curMonthVi
      ],
      "#CCFBF1", "#0F766E", "bold",
      ["center", "left", "center", "right", "right", "right", "right", "center", "center", "left"]
    );
  }

  pushBlank();

  // --- MỤC 3: LỊCH SỬ SẢN LƯỢNG LƯỢT QA THEO TỪNG THÁNG (TÍNH LƯƠNG) ---
  pushSectionHeader("3. LỊCH SỬ SỐ LƯỢT QA THEO TỪNG THÁNG (BẢNG ĐỐI SOÁT LƯƠNG)");
  var monthlyHeaderRow = pushRow(
    ["THÁNG", "TỔNG LƯỢT QA", "LƯỢT ĐẠT", "LƯỢT LỖI", "BOX DUY NHẤT", "QA LẠI (L2+)", "CHI TIẾT SỐ LƯỢT THEO TỪNG DỰ ÁN TRONG THÁNG", "", "", ""],
    "#334155", "#F8FAFC", "bold",
    ["center", "right", "right", "right", "right", "right", "left", "left", "left", "left"]
  );
  merges.push({ row: monthlyHeaderRow, col: 7, numCols: 4 });

  var monthlyDataStartRow = monthlyHeaderRow + 1;
  var monthlyDataCount = 0;

  if (monthlyList.length === 0) {
    var rEmptyM = pushRow(["Chưa có dữ liệu lịch sử lượt QA theo tháng."], "#F8FAFC", "#64748B", "normal", "left");
    merges.push({ row: rEmptyM, col: 1, numCols: COLS });
  } else {
    var allMonthsTotal = 0;
    var allMonthsPass = 0;
    var allMonthsError = 0;
    var allMonthsRetest = 0;
    for (var mi = 0; mi < monthlyList.length; mi++) {
      var mItem = monthlyList[mi];
      allMonthsTotal += mItem.total;
      allMonthsPass += mItem.pass;
      allMonthsError += mItem.error;
      allMonthsRetest += mItem.retest;
      var mUniqueCnt = Object.keys(mItem.uniqueBoxes).length;
      var mLabel = mItem.monthKey.slice(5, 7) + "/" + mItem.monthKey.slice(0, 4);
      var projKeys = Object.keys(mItem.projCounts).sort(function(a, b) {
        return mItem.projCounts[b] - mItem.projCounts[a];
      });
      var detailParts = [];
      for (var pk = 0; pk < projKeys.length; pk++) {
        detailParts.push(projKeys[pk] + " (" + mItem.projCounts[projKeys[pk]] + " lượt)");
      }
      var mBg = mItem.monthKey === curMonthKey ? "#F0FDFA" : (mi % 2 === 1 ? "#F8FAFC" : "#FFFFFF");
      var rMonth = pushRow(
        [
          mLabel,
          mItem.total,
          mItem.pass,
          mItem.error,
          mUniqueCnt,
          mItem.retest,
          detailParts.join(" · "),
          "", "", ""
        ],
        mBg, "#0F172A",
        ["bold", "bold", "normal", mItem.error > 0 ? "bold" : "normal", "normal", mItem.retest > 0 ? "bold" : "normal", "normal", "normal", "normal", "normal"],
        ["center", "right", "right", "right", "right", "right", "left", "left", "left", "left"]
      );
      merges.push({ row: rMonth, col: 7, numCols: 4 });
      monthlyDataCount++;
    }
    var rMonthSum = pushRow(
      [
        "TỔNG CỘNG",
        allMonthsTotal,
        allMonthsPass,
        allMonthsError,
        "",
        allMonthsRetest,
        "Tổng số lượt QA đã ghi nhận trên toàn hệ thống (" + monthlyList.length + " tháng)",
        "", "", ""
      ],
      "#E0F2FE", "#0369A1", "bold",
      ["center", "right", "right", "right", "right", "right", "left", "left", "left", "left"]
    );
    merges.push({ row: rMonthSum, col: 7, numCols: 4 });
  }

  pushBlank();

  // --- MỤC 4: THỐNG KÊ TOÀN BỘ SỐ LƯỢNG BOX THEO TỪNG DỰ ÁN ---
  pushSectionHeader("4. THỐNG KÊ SỐ LƯỢNG BOX THEO TỪNG DỰ ÁN (TOÀN BỘ HỆ THỐNG)");
  pushRow(
    ["STT", "DỰ ÁN", "PHÂN LOẠI", "TỔNG BOX", "ONLINE", "CHẬM", "OFFLINE", "CÓ MÃ IOT", "CHƯA MAC", "ĐÃ QA THÁNG " + curMonthVi],
    "#334155", "#F8FAFC", "bold",
    ["center", "left", "center", "right", "right", "right", "right", "right", "right", "right"]
  );

  var sumAllIot = 0;
  for (var pi = 0; pi < allProjectsList.length; pi++) {
    var pRow = allProjectsList[pi];
    sumAllIot += pRow.hasIot;
    var pType = pRow.isError ? "⚠️ Box lỗi" : (pRow.isKho ? "📦 Kho" : "📁 Dự án");
    var pBg = pRow.isError ? "#FEF2F2" : (pRow.isKho ? "#FFFBEB" : (pi % 2 === 1 ? "#F8FAFC" : "#FFFFFF"));
    var pFg = pRow.isError ? "#991B1B" : "#0F172A";
    pushRow(
      [
        pi + 1,
        pRow.project,
        pType,
        pRow.total,
        pRow.online,
        pRow.slow,
        pRow.offline,
        pRow.hasIot,
        pRow.pendingMac,
        pRow.qaMonthCount
      ],
      pBg, pFg,
      ["normal", "bold", "normal", "bold", "normal", "normal", "normal", "normal", "normal", pRow.qaMonthCount > 0 ? "bold" : "normal"],
      ["center", "left", "center", "right", "right", "right", "right", "right", "right", "right"]
    );
  }
  pushRow(
    [
      "", "TỔNG CỘNG TOÀN HỆ THỐNG", allProjectsList.length + " dự án",
      totalDevices, cntOnline, cntSlow, cntOffline, sumAllIot, cntPendingMac, qaCurMonthTotal
    ],
    "#DBEAFE", "#1E3A8A", "bold",
    ["center", "left", "center", "right", "right", "right", "right", "right", "right", "right"]
  );

  pushBlank();

  // --- MỤC 5: PHÂN BỔ THEO PHẦN MỀM CÀI ĐẶT ---
  pushSectionHeader("5. PHÂN BỔ THIẾT BỊ THEO PHẦN MỀM CÀI ĐẶT");
  pushRow(
    ["STT", "PHẦN MỀM", "TỔNG BOX", "ONLINE", "CHẬM", "OFFLINE", "TỶ LỆ (%)", "CÓ MÃ IOT", "CHƯA MAC", "ĐÃ QA THÁNG " + curMonthVi],
    "#334155", "#F8FAFC", "bold",
    ["center", "left", "right", "right", "right", "right", "right", "right", "right", "right"]
  );
  for (var si = 0; si < softList.length; si++) {
    var sf = softList[si];
    pushRow(
      [
        si + 1, sf.software, sf.total, sf.online, sf.slow, sf.offline,
        formatPct(sf.total, totalDevices), sf.hasIot, sf.pendingMac, sf.qaMonthCount
      ],
      si % 2 === 1 ? "#F8FAFC" : "#FFFFFF", "#0F172A",
      ["normal", "bold", "bold", "normal", "normal", "normal", "normal", "normal", "normal", "normal"],
      ["center", "left", "right", "right", "right", "right", "right", "right", "right", "right"]
    );
  }
  pushRow(
    ["", "TỔNG CỘNG", totalDevices, cntOnline, cntSlow, cntOffline, "100.0%", sumAllIot, cntPendingMac, qaCurMonthTotal],
    "#F1F5F9", "#0F172A", "bold",
    ["center", "left", "right", "right", "right", "right", "right", "right", "right", "right"]
  );

  // Ghi toàn bộ Dashboard xuống Sheet "DASHBOARD" ở tab đầu tiên
  var dashName = "DASHBOARD";
  var dSheet = ss.getSheetByName(dashName);
  var isNewSheet = false;
  if (!dSheet) {
    dSheet = ss.insertSheet(dashName, 0);
    isNewSheet = true;
  }

  var prevRows = dSheet.getLastRow();
  var prevCols = dSheet.getLastColumn();
  if (prevRows > 0 && prevCols > 0) {
    try {
      dSheet.getRange(1, 1, Math.max(prevRows, gridValues.length), Math.max(prevCols, COLS)).breakApart();
    } catch (baErr) {}
  }

  var totalRows = gridValues.length;
  var mainRange = dSheet.getRange(1, 1, totalRows, COLS);
  mainRange.setValues(gridValues);
  mainRange.setBackgrounds(gridBgs);
  mainRange.setFontColors(gridFColors);
  mainRange.setFontWeights(gridFWeights);
  mainRange.setHorizontalAlignments(gridHAligns);
  mainRange.setVerticalAlignment("middle");
  mainRange.setFontSize(10);

  if (prevRows > totalRows) {
    dSheet.getRange(totalRows + 1, 1, prevRows - totalRows, Math.max(prevCols, COLS)).clearContent().setBackground(null);
  }
  if (prevCols > COLS && prevRows > 0) {
    dSheet.getRange(1, COLS + 1, Math.max(prevRows, totalRows), prevCols - COLS).clearContent().setBackground(null);
  }

  // Merge tiêu đề mục & chi tiết tháng
  for (var mg = 0; mg < merges.length; mg++) {
    try {
      dSheet.getRange(merges[mg].row, merges[mg].col, 1, merges[mg].numCols).merge();
    } catch (mErr) {}
  }

  // Cỡ chữ nổi bật cho Banner & hàng giá trị KPI
  for (var bv = 0; bv < bigValueRows.length; bv++) {
    try {
      dSheet.getRange(bigValueRows[bv].row, 1, 1, COLS).setFontSize(bigValueRows[bv].size);
    } catch (fErr) {}
  }

  // Thiết lập chiều rộng cột & màu tab 1 lần khi tạo mới hoặc khi đồng bộ đầy đủ
  if (isNewSheet || options.rebuildCharts) {
    try {
      if (typeof dSheet.setTabColor === "function") dSheet.setTabColor("#10B981");
      if (dSheet.getFrozenRows() < 2) dSheet.setFrozenRows(2);
      var colWidths = [95, 230, 125, 115, 110, 130, 120, 130, 150, 155];
      for (var cw = 0; cw < colWidths.length; cw++) {
        if (typeof dSheet.setColumnWidth === "function") {
          dSheet.setColumnWidth(cw + 1, colWidths[cw]);
        }
      }
      if (typeof dSheet.setRowHeight === "function") {
        dSheet.setRowHeight(rTitle, 34);
        dSheet.setRowHeight(rKpiVal, 34);
      }
    } catch (styleErr) {}
  }

  // Tạo/cập nhật biểu đồ cột Sản lượng QA theo tháng (đặt ở cột L để không đè dữ liệu)
  if (options.rebuildCharts && typeof dSheet.newChart === "function") {
    try {
      var existingCharts = dSheet.getCharts ? dSheet.getCharts() : [];
      for (var ec = 0; ec < existingCharts.length; ec++) {
        dSheet.removeChart(existingCharts[ec]);
      }
      if (monthlyDataCount > 0) {
        var chart = dSheet.newChart()
          .setChartType(Charts.ChartType.COLUMN)
          .addRange(dSheet.getRange(monthlyHeaderRow, 1, monthlyDataCount + 1, 1))
          .addRange(dSheet.getRange(monthlyHeaderRow, 3, monthlyDataCount + 1, 2))
          .setPosition(4, 12, 0, 0)
          .setOption("title", "Sản lượng Box đã QA theo tháng (Đạt vs Lỗi)")
          .setOption("isStacked", true)
          .setOption("colors", ["#10B981", "#EF4444"])
          .setOption("legend", { position: "bottom" })
          .setOption("width", 520)
          .setOption("height", 320)
          .build();
        dSheet.insertChart(chart);
      }
    } catch (chartErr) {
      Logger.log("Dashboard chart error: " + chartErr.message);
    }
  }

  return {
    total_devices: totalDevices,
    online: cntOnline,
    slow: cntSlow,
    offline: cntOffline,
    projects_count: allProjectsList.length,
    current_month: curMonthKey,
    current_month_vi: curMonthVi,
    qa_month_total: qaCurMonthTotal,
    qa_month_pass: qaCurMonthPass,
    qa_month_error: qaCurMonthError,
    qa_month_retest: qaCurMonthRetest,
    qa_month_unique_boxes: qaCurMonthUniqueBoxes,
    missing_qa_date: cntMissingQaDate,
    months_count: monthlyList.length,
    rows_written: totalRows
  };
}

// ==============================================================================
// EXTERNAL GOOGLE SHEET AUTO-SYNC (ĐỒNG BỘ TỰ ĐỘNG SANG SHEET DỰ ÁN NGOÀI)
// ==============================================================================

var EXT_SHEET_CONFIG_PROP = "SGL_EXTERNAL_SHEET_CONFIG_V1";

/**
 * Trích xuất Spreadsheet ID từ full URL Google Sheet hoặc trả về nguyên ID nếu đã là ID.
 */
function parseSpreadsheetIdFromUrl(urlOrId) {
  var raw = String(urlOrId || "").trim();
  if (!raw) return "";
  var m = raw.match(/\/spreadsheets\/d\/([a-zA-Z0-9\-_]{20,})/);
  if (m && m[1]) return m[1];
  if (/^[a-zA-Z0-9\-_]{20,}$/.test(raw)) return raw;
  return "";
}

/**
 * Chuyển chữ cái cột (A, B, C, ..., AA) sang chỉ số cột 1-based. Trả về 0 nếu trống/không hợp lệ.
 */
function columnLetterToIndex(letter) {
  var s = String(letter || "").trim().toUpperCase().replace(/[^A-Z]/g, "");
  if (!s) return 0;
  var col = 0;
  for (var i = 0; i < s.length; i++) {
    col = col * 26 + (s.charCodeAt(i) - 64);
  }
  return col > 0 && col <= 100 ? col : 0;
}

function getExternalSheetConfigObj() {
  try {
    var raw = PropertiesService.getScriptProperties().getProperty(EXT_SHEET_CONFIG_PROP) || "";
    if (!raw) return null;
    var cfg = JSON.parse(raw);
    return cfg && typeof cfg === "object" ? cfg : null;
  } catch (e) {
    return null;
  }
}

function handleGetExternalSheetConfig() {
  var cfg = getExternalSheetConfigObj() || {
    enabled: false,
    sheet_url: "",
    spreadsheet_id: "",
    sheet_name: "",
    col_anydesk: "C",
    col_mac: "D",
    col_iot: "B",
    col_ics: "",
    start_row: 2,
    filter_projects: "",
    require_iot: false
  };
  if (cfg.filter_projects === undefined) cfg.filter_projects = "";
  if (cfg.require_iot === undefined) cfg.require_iot = false;
  return {
    status: "ok",
    config: cfg
  };
}

function handleSaveExternalSheetConfig(params) {
  var enabled = params.enabled === true || String(params.enabled).toLowerCase() === "true";
  var sheetUrl = String(params.sheet_url || "").trim();
  var spreadsheetId = parseSpreadsheetIdFromUrl(sheetUrl);
  var sheetName = String(params.sheet_name || "").trim();
  var colAnydesk = String(params.col_anydesk || "").trim().toUpperCase().replace(/[^A-Z]/g, "");
  var colMac = String(params.col_mac || "").trim().toUpperCase().replace(/[^A-Z]/g, "");
  var colIot = String(params.col_iot || "").trim().toUpperCase().replace(/[^A-Z]/g, "");
  var colIcs = String(params.col_ics || "").trim().toUpperCase().replace(/[^A-Z]/g, "");
  var filterProjects = String(params.filter_projects || "").trim();
  var requireIot = params.require_iot === true || String(params.require_iot).toLowerCase() === "true";
  var startRow = parseInt(params.start_row || "2", 10);
  if (isNaN(startRow) || startRow < 1) startRow = 2;

  if (enabled || sheetUrl) {
    if (!spreadsheetId) {
      return errorResponse("Link hoặc ID Google Sheet đích không hợp lệ!");
    }
    if (!colAnydesk && !colMac && !colIot && !colIcs) {
      return errorResponse("Vui lòng nhập ít nhất 1 cột (AnyDesk, MAC, IoT hoặc ICS)!");
    }
    // Kiểm tra quyền truy cập ngay khi lưu (kể cả khi chỉ dùng chế độ đẩy thủ công)
    try {
      var targetSs = SpreadsheetApp.openById(spreadsheetId);
      if (sheetName) {
        var targetTab = targetSs.getSheetByName(sheetName);
        if (!targetTab) {
          return errorResponse("Mở được file '" + targetSs.getName() + "' nhưng không thấy tab tên '" + sheetName + "'.");
        }
      }
    } catch (openErr) {
      return errorResponse("Không thể mở Google Sheet đích (hãy kiểm tra lại quyền chia sẻ Editor cho tài khoản chạy Apps Script): " + openErr.message);
    }
  }

  var cfg = {
    enabled: enabled,
    sheet_url: sheetUrl,
    spreadsheet_id: spreadsheetId,
    sheet_name: sheetName,
    col_anydesk: colAnydesk,
    col_mac: colMac,
    col_iot: colIot,
    col_ics: colIcs,
    start_row: startRow,
    filter_projects: filterProjects,
    require_iot: requireIot
  };

  PropertiesService.getScriptProperties().setProperty(EXT_SHEET_CONFIG_PROP, JSON.stringify(cfg));
  return {
    status: "ok",
    config: cfg,
    message: enabled
      ? ("Đã lưu & xác thực Google Sheet đích (Tự động: BẬT" + (filterProjects ? (" — Lọc dự án: " + filterProjects) : "") + ")!")
      : (spreadsheetId
          ? "Đã lưu & xác thực Google Sheet đích (Chế độ Thủ công — bấm 'Đẩy Sheet Ngoài' khi cần)!"
          : "Đã lưu cấu hình (Chưa thiết lập Sheet ngoài).")
  };
}

/**
 * Gỡ nội dung các cột cấu hình (AnyDesk / MAC / IoT / ICS) của 1 thiết bị khỏi tab dự án cũ
 * trên Google Sheet ngoài khi thiết bị được chuyển sang dự án khác.
 * Chỉ xóa nội dung các cột dữ liệu cấu hình (giữ nguyên cột STT và định dạng/công thức dòng).
 */
function removeDeviceFromExternalSheetTab(targetSs, oldTabName, cfg, deviceObj) {
  var cleanOldTab = String(oldTabName || "").trim();
  if (!targetSs || !cleanOldTab || !cfg) {
    return { removed: false, sheet_name: cleanOldTab, rows: [] };
  }
  var sheet = targetSs.getSheetByName(cleanOldTab);
  if (!sheet) {
    return { removed: false, sheet_name: cleanOldTab, rows: [] };
  }

  var cAd = columnLetterToIndex(cfg.col_anydesk);
  var cMac = columnLetterToIndex(cfg.col_mac);
  var cIot = columnLetterToIndex(cfg.col_iot);
  var cIcs = columnLetterToIndex(cfg.col_ics);
  var activeCols = [];
  if (cAd > 0) activeCols.push(cAd);
  if (cMac > 0) activeCols.push(cMac);
  if (cIot > 0) activeCols.push(cIot);
  if (cIcs > 0) activeCols.push(cIcs);
  if (activeCols.length === 0) {
    return { removed: false, sheet_name: cleanOldTab, rows: [] };
  }

  var cleanAd = normalizeAnydeskId(deviceObj.anydesk_id);
  var rawMac = String(deviceObj.mac || "").trim().replace(/[:\-]/g, "").toUpperCase();
  var realMac = (rawMac && !isPlaceholderMac(rawMac)) ? rawMac : "";
  var cleanIot = String(deviceObj.iot_id || "").trim();
  if (cleanIot === "-") cleanIot = "";
  if (!cleanAd && !realMac && !cleanIot) {
    return { removed: false, sheet_name: cleanOldTab, rows: [] };
  }

  var maxCol = Math.max.apply(null, activeCols);
  var startRow = parseInt(cfg.start_row || 2, 10);
  if (isNaN(startRow) || startRow < 1) startRow = 2;
  var lastRow = sheet.getLastRow();
  if (lastRow < startRow) {
    return { removed: false, sheet_name: sheet.getName(), rows: [] };
  }

  var values = sheet.getRange(startRow, 1, lastRow - startRow + 1, maxCol).getValues();
  var removedRows = [];
  for (var i = 0; i < values.length; i++) {
    var rowVals = values[i];
    var rowAd = cAd > 0 ? normalizeAnydeskId(rowVals[cAd - 1]) : "";
    var rowMac = cMac > 0 ? String(rowVals[cMac - 1] || "").trim().replace(/[:\-]/g, "").toUpperCase() : "";
    var rowIot = cIot > 0 ? String(rowVals[cIot - 1] || "").trim() : "";

    if ((cleanAd && rowAd && rowAd === cleanAd) ||
        (realMac && rowMac && rowMac === realMac) ||
        (cleanIot && rowIot && rowIot === cleanIot)) {
      var rowNum = startRow + i;
      for (var ac = 0; ac < activeCols.length; ac++) {
        sheet.getRange(rowNum, activeCols[ac]).clearContent();
      }
      removedRows.push(rowNum);
    }
  }

  return {
    removed: removedRows.length > 0,
    sheet_name: sheet.getName(),
    rows: removedRows
  };
}

/**
 * Ghi hoặc cập nhật 1 thiết bị sang Google Sheet đích ngoài theo đúng cấu hình cột.
 * Tự động tìm dòng đã có theo AnyDesk / MAC / IoT; nếu chưa có thì điền vào dòng trống đầu tiên
 * (bỏ qua cột STT đã đánh số sẵn).
 * Nếu có truyền deviceObj.old_project khác deviceObj.project (và Sheet ngoài đang tự khớp tab theo Dự án),
 * sẽ tự động gỡ box khỏi tab dự án cũ trước khi ghi sang tab dự án mới!
 */
function trySyncDeviceToExternalSheet(deviceObj, forceManual, cachedSs) {
  var cfg = getExternalSheetConfigObj();
  if (!cfg || !cfg.spreadsheet_id) {
    return { synced: false, reason: "not_configured" };
  }
  if (!forceManual && !cfg.enabled) {
    return { synced: false, reason: "disabled" };
  }

  var targetSs = cachedSs || null;
  var removedInfo = { removed: false, sheet_name: "", rows: [] };
  var fixedTabName = String(cfg.sheet_name || "").trim();
  var oldProj = String(deviceObj.old_project || "").trim();
  var newProj = String(deviceObj.project || "").trim();

  // Nếu đang chạy chế độ khớp tab theo tên Dự án và thiết bị vừa đổi dự án (A -> B):
  // Luôn gỡ dòng cũ ở tab Dự án A trước (kể cả khi chuyển sang 'Kho thiết bị' hoặc dự án không có tab!)
  if (!fixedTabName && oldProj && oldProj.toLowerCase() !== newProj.toLowerCase()) {
    try {
      if (!targetSs) targetSs = SpreadsheetApp.openById(cfg.spreadsheet_id);
      removedInfo = removeDeviceFromExternalSheetTab(targetSs, oldProj, cfg, deviceObj);
    } catch (rmErr) {
      Logger.log("removeDeviceFromExternalSheetTab warning: " + rmErr.message);
    }
  }

  var cleanAd = normalizeAnydeskId(deviceObj.anydesk_id);
  var cleanOldAd = normalizeAnydeskId(deviceObj.old_anydesk_id);
  var rawMac = String(deviceObj.mac || "").trim().replace(/[:\-]/g, "").toUpperCase();
  var realMac = (rawMac && !isPlaceholderMac(rawMac)) ? rawMac : "";
  var cleanIot = String(deviceObj.iot_id || "").trim();
  if (cleanIot === "-") cleanIot = "";
  var cleanOldIot = String(deviceObj.old_iot_id || "").trim();
  if (cleanOldIot === "-") cleanOldIot = "";
  var allowClearIot = deviceObj.allow_clear_iot === true || String(deviceObj.allow_clear_iot || "").toLowerCase() === "true";
  var cleanIcs = String(deviceObj.mac_ics || "").trim();
  if (cleanIcs === "-") cleanIcs = "";

  // Bộ lọc cho chế độ TỰ ĐỘNG (bấm tay 'Đẩy Sheet Ngoài' sẽ luôn bỏ qua bộ lọc này)
  var skipCreateDueToMissingIot = false;
  if (!forceManual) {
    var filterRaw = String(cfg.filter_projects || "").trim();
    if (filterRaw) {
      var allowed = filterRaw.split(",").map(function(p) { return p.trim().toLowerCase(); }).filter(Boolean);
      var devProj = String(deviceObj.project || "Kho thiết bị").trim().toLowerCase();
      if (allowed.length > 0 && allowed.indexOf(devProj) === -1) {
        if (removedInfo.removed) SpreadsheetApp.flush();
        return {
          synced: false,
          removed_from_old: removedInfo.removed,
          old_sheet_name: removedInfo.sheet_name,
          removed_rows: removedInfo.rows,
          reason: "filtered_project:" + devProj
        };
      }
    }
    if (cfg.require_iot) {
      if (!cleanIot) {
        // Nếu người dùng vừa chủ động sửa/xóa IoT của dòng đã tồn tại -> vẫn cho phép tìm dòng cũ để cập nhật (nhưng không tạo dòng mới)
        if (allowClearIot && (cleanAd || cleanOldAd || realMac || cleanOldIot)) {
          skipCreateDueToMissingIot = true;
        } else {
          if (removedInfo.removed) SpreadsheetApp.flush();
          return {
            synced: false,
            removed_from_old: removedInfo.removed,
            old_sheet_name: removedInfo.sheet_name,
            removed_rows: removedInfo.rows,
            reason: "missing_iot"
          };
        }
      }
    }
  }

  var cAd = columnLetterToIndex(cfg.col_anydesk);
  var cMac = columnLetterToIndex(cfg.col_mac);
  var cIot = columnLetterToIndex(cfg.col_iot);
  var cIcs = columnLetterToIndex(cfg.col_ics);
  var activeCols = [];
  if (cAd > 0) activeCols.push(cAd);
  if (cMac > 0) activeCols.push(cMac);
  if (cIot > 0) activeCols.push(cIot);
  if (cIcs > 0) activeCols.push(cIcs);
  if (activeCols.length === 0) return { synced: false, reason: "no_columns" };

  var maxCol = Math.max.apply(null, activeCols);
  var startRow = parseInt(cfg.start_row || 2, 10);
  if (isNaN(startRow) || startRow < 1) startRow = 2;

  if (!cleanAd && !cleanOldAd && !realMac && !cleanIot && !cleanOldIot && !cleanIcs) {
    if (removedInfo.removed) SpreadsheetApp.flush();
    return {
      synced: false,
      removed_from_old: removedInfo.removed,
      old_sheet_name: removedInfo.sheet_name,
      removed_rows: removedInfo.rows,
      reason: "empty_device"
    };
  }

  var hasWritableVal = (cAd > 0 && !!cleanAd)
    || (cMac > 0 && !!realMac)
    || (cIot > 0 && !!cleanIot)
    || (cIcs > 0 && !!cleanIcs)
    || (allowClearIot && cIot > 0 && !!(cleanOldAd || cleanAd || realMac || cleanOldIot));
  if (!hasWritableVal) {
    if (removedInfo.removed) SpreadsheetApp.flush();
    return {
      synced: false,
      removed_from_old: removedInfo.removed,
      old_sheet_name: removedInfo.sheet_name,
      removed_rows: removedInfo.rows,
      reason: "no_writable_fields"
    };
  }

  if (!targetSs) targetSs = SpreadsheetApp.openById(cfg.spreadsheet_id);
  var tabName = fixedTabName;
  if (!tabName && deviceObj.project) {
    tabName = String(deviceObj.project).trim();
  }
  var sheet = tabName ? targetSs.getSheetByName(tabName) : targetSs.getSheets()[0];
  if (!sheet) {
    if (removedInfo.removed) SpreadsheetApp.flush();
    return {
      synced: false,
      removed_from_old: removedInfo.removed,
      old_sheet_name: removedInfo.sheet_name,
      removed_rows: removedInfo.rows,
      reason: "sheet_not_found:" + tabName
    };
  }

  var lastRow = Math.max(sheet.getLastRow(), startRow);
  var numRows = lastRow - startRow + 1;
  var values = numRows > 0 ? sheet.getRange(startRow, 1, numRows, maxCol).getValues() : [];

  var matchByRealMac = -1;
  var matchByOldAd = -1;
  var matchByOldIot = -1;
  var matchByNewAd = -1;
  var matchByNewIot = -1;
  var firstEmptyRow = -1;

  for (var i = 0; i < values.length; i++) {
    var rowVals = values[i];
    var rowAd = cAd > 0 ? normalizeAnydeskId(rowVals[cAd - 1]) : "";
    var rowMac = cMac > 0 ? String(rowVals[cMac - 1] || "").trim().replace(/[:\-]/g, "").toUpperCase() : "";
    var rowIot = cIot > 0 ? String(rowVals[cIot - 1] || "").trim() : "";
    var curRowNum = startRow + i;

    if (matchByRealMac === -1 && realMac && rowMac && rowMac === realMac) {
      matchByRealMac = curRowNum;
    }
    if (matchByOldAd === -1 && cleanOldAd && rowAd && rowAd === cleanOldAd) {
      matchByOldAd = curRowNum;
    }
    if (matchByOldIot === -1 && cleanOldIot && rowIot && rowIot === cleanOldIot) {
      matchByOldIot = curRowNum;
    }
    if (matchByNewAd === -1 && cleanAd && rowAd && rowAd === cleanAd) {
      matchByNewAd = curRowNum;
    }
    if (matchByNewIot === -1 && cleanIot && rowIot && rowIot === cleanIot) {
      matchByNewIot = curRowNum;
    }

    if (firstEmptyRow === -1) {
      var allTargetEmpty = true;
      for (var ac = 0; ac < activeCols.length; ac++) {
        if (String(rowVals[activeCols[ac] - 1] || "").trim() !== "") {
          allTargetEmpty = false;
          break;
        }
      }
      if (allTargetEmpty) {
        firstEmptyRow = curRowNum;
      }
    }
  }

  var matchedRow = matchByRealMac > 0 ? matchByRealMac
    : (matchByOldAd > 0 ? matchByOldAd
    : (matchByOldIot > 0 ? matchByOldIot
    : (matchByNewAd > 0 ? matchByNewAd : matchByNewIot)));

  // Nếu sửa AnyDesk cũ -> mới mà cả dòng cũ lẫn dòng mới cùng đang tồn tại trên cùng tab -> xóa nội dung dòng trùng còn lại
  if (matchedRow > 0 && cleanOldAd && cleanAd && cleanOldAd !== cleanAd) {
    var dupRowsToClear = [];
    if (matchByOldAd > 0 && matchByOldAd !== matchedRow) dupRowsToClear.push(matchByOldAd);
    if (matchByNewAd > 0 && matchByNewAd !== matchedRow && dupRowsToClear.indexOf(matchByNewAd) === -1) dupRowsToClear.push(matchByNewAd);
    for (var dr = 0; dr < dupRowsToClear.length; dr++) {
      for (var acClr = 0; acClr < activeCols.length; acClr++) {
        sheet.getRange(dupRowsToClear[dr], activeCols[acClr]).clearContent();
      }
    }
  }

  if (matchedRow === -1 && skipCreateDueToMissingIot) {
    if (removedInfo.removed) SpreadsheetApp.flush();
    return {
      synced: false,
      removed_from_old: removedInfo.removed,
      old_sheet_name: removedInfo.sheet_name,
      removed_rows: removedInfo.rows,
      reason: "missing_iot"
    };
  }

  var targetRow = matchedRow > 0 ? matchedRow : (firstEmptyRow > 0 ? firstEmptyRow : (lastRow + 1));
  var wroteAnyCell = false;

  if (cAd > 0 && cleanAd) {
    sheet.getRange(targetRow, cAd).setValue(sanitizeSheetCell(String(cleanAd)));
    wroteAnyCell = true;
  }
  if (cMac > 0 && realMac) {
    sheet.getRange(targetRow, cMac).setValue(sanitizeSheetCell(String(realMac)));
    wroteAnyCell = true;
  }
  if (cIot > 0) {
    if (cleanIot) {
      sheet.getRange(targetRow, cIot).setValue(sanitizeSheetCell(String(cleanIot)));
      wroteAnyCell = true;
    } else if (allowClearIot && matchedRow > 0) {
      sheet.getRange(targetRow, cIot).clearContent();
      wroteAnyCell = true;
    }
  }
  if (cIcs > 0 && cleanIcs) {
    sheet.getRange(targetRow, cIcs).setValue(sanitizeSheetCell(String(cleanIcs)));
    wroteAnyCell = true;
  }
  if (!wroteAnyCell) {
    if (removedInfo.removed) SpreadsheetApp.flush();
    return {
      synced: false,
      removed_from_old: removedInfo.removed,
      old_sheet_name: removedInfo.sheet_name,
      removed_rows: removedInfo.rows,
      reason: "no_writable_fields"
    };
  }
  SpreadsheetApp.flush();

  return {
    synced: true,
    sheet_name: sheet.getName(),
    row: targetRow,
    updated: matchedRow > 0,
    removed_from_old: removedInfo.removed,
    old_sheet_name: removedInfo.sheet_name,
    removed_rows: removedInfo.rows
  };
}

/**
 * Ghi gộp hàng loạt thiết bị sang Google Sheet đích ngoài trong 1 lần mở file & 1 lần flush duy nhất,
 * tránh giữ ScriptLock quá lâu khi flushCachedHeartbeatsToSheet chạy.
 */
function syncDevicesBatchToExternalSheet(devicesList, forceManual) {
  if (!Array.isArray(devicesList) || devicesList.length === 0) {
    return { synced: 0 };
  }
  var cfg = getExternalSheetConfigObj();
  if (!cfg || !cfg.spreadsheet_id) {
    return { synced: 0, reason: "not_configured" };
  }
  if (!forceManual && !cfg.enabled) {
    return { synced: 0, reason: "disabled" };
  }

  var cAd = columnLetterToIndex(cfg.col_anydesk);
  var cMac = columnLetterToIndex(cfg.col_mac);
  var cIot = columnLetterToIndex(cfg.col_iot);
  var cIcs = columnLetterToIndex(cfg.col_ics);
  var activeCols = [];
  if (cAd > 0) activeCols.push(cAd);
  if (cMac > 0) activeCols.push(cMac);
  if (cIot > 0) activeCols.push(cIot);
  if (cIcs > 0) activeCols.push(cIcs);
  if (activeCols.length === 0) return { synced: 0, reason: "no_columns" };

  var maxCol = Math.max.apply(null, activeCols);
  var startRow = parseInt(cfg.start_row || 2, 10);
  if (isNaN(startRow) || startRow < 1) startRow = 2;

  var allowedProjects = null;
  if (!forceManual) {
    var filterRaw = String(cfg.filter_projects || "").trim();
    if (filterRaw) {
      allowedProjects = filterRaw.split(",").map(function(p) { return p.trim().toLowerCase(); }).filter(Boolean);
      if (allowedProjects.length === 0) allowedProjects = null;
    }
  }

  // Lọc các thiết bị hợp lệ trước khi mở Google Sheet ngoài
  var byTab = {};
  var hasAnyCandidate = false;
  for (var i = 0; i < devicesList.length; i++) {
    var dev = devicesList[i] || {};
    if (!forceManual) {
      if (allowedProjects) {
        var devProj = String(dev.project || "Kho thiết bị").trim().toLowerCase();
        if (allowedProjects.indexOf(devProj) === -1) continue;
      }
      if (cfg.require_iot) {
        var iotCheck = String(dev.iot_id || "").trim();
        if (!iotCheck || iotCheck === "-") continue;
      }
    }
    var cleanAd = normalizeAnydeskId(dev.anydesk_id);
    var rawMac = String(dev.mac || "").trim().replace(/[:\-]/g, "").toUpperCase();
    var realMac = (rawMac && !isPlaceholderMac(rawMac)) ? rawMac : "";
    var cleanIot = String(dev.iot_id || "").trim();
    if (cleanIot === "-") cleanIot = "";
    var cleanIcs = String(dev.mac_ics || "").trim();
    if (cleanIcs === "-") cleanIcs = "";
    if (!((cAd > 0 && cleanAd) || (cMac > 0 && realMac) || (cIot > 0 && cleanIot) || (cIcs > 0 && cleanIcs))) continue;

    var tabKey = String(cfg.sheet_name || "").trim();
    if (!tabKey && dev.project) tabKey = String(dev.project).trim();
    var bucketKey = tabKey || "__FIRST_TAB__";
    if (!byTab[bucketKey]) byTab[bucketKey] = { tabName: tabKey, items: [] };
    byTab[bucketKey].items.push({
      cleanAd: cleanAd,
      realMac: realMac,
      cleanIot: cleanIot,
      cleanIcs: cleanIcs
    });
    hasAnyCandidate = true;
  }

  if (!hasAnyCandidate) return { synced: 0 };

  var targetSs = SpreadsheetApp.openById(cfg.spreadsheet_id);
  var syncedCount = 0;

  for (var bKey in byTab) {
    var bucket = byTab[bKey];
    var sheet = bucket.tabName ? targetSs.getSheetByName(bucket.tabName) : targetSs.getSheets()[0];
    if (!sheet) continue;

    var lastRow = Math.max(sheet.getLastRow(), startRow);
    var numRows = lastRow - startRow + 1;
    var values = numRows > 0 ? sheet.getRange(startRow, 1, numRows, maxCol).getValues() : [];

    for (var k = 0; k < bucket.items.length; k++) {
      var item = bucket.items[k];
      var matchedIdx = -1;
      var firstEmptyIdx = -1;

      for (var r = 0; r < values.length; r++) {
        var rowVals = values[r];
        var rowAd = cAd > 0 ? normalizeAnydeskId(rowVals[cAd - 1]) : "";
        var rowMac = cMac > 0 ? String(rowVals[cMac - 1] || "").trim().replace(/[:\-]/g, "").toUpperCase() : "";
        var rowIot = cIot > 0 ? String(rowVals[cIot - 1] || "").trim() : "";

        if (matchedIdx === -1) {
          if ((item.cleanAd && rowAd && rowAd === item.cleanAd) ||
              (item.realMac && rowMac && rowMac === item.realMac) ||
              (item.cleanIot && rowIot && rowIot === item.cleanIot)) {
            matchedIdx = r;
          }
        }
        if (firstEmptyIdx === -1) {
          var allEmpty = true;
          for (var ac = 0; ac < activeCols.length; ac++) {
            if (String(rowVals[activeCols[ac] - 1] || "").trim() !== "") {
              allEmpty = false;
              break;
            }
          }
          if (allEmpty) firstEmptyIdx = r;
        }
      }

      var targetIdx = matchedIdx !== -1 ? matchedIdx : (firstEmptyIdx !== -1 ? firstEmptyIdx : values.length);
      if (targetIdx === values.length) {
        var blankRow = [];
        for (var c = 0; c < maxCol; c++) blankRow.push("");
        values.push(blankRow);
      }
      var targetRow = startRow + targetIdx;

      if (cAd > 0 && item.cleanAd) {
        var safeAd = sanitizeSheetCell(String(item.cleanAd));
        sheet.getRange(targetRow, cAd).setValue(safeAd);
        values[targetIdx][cAd - 1] = safeAd;
      }
      if (cMac > 0 && item.realMac) {
        var safeMac = sanitizeSheetCell(String(item.realMac));
        sheet.getRange(targetRow, cMac).setValue(safeMac);
        values[targetIdx][cMac - 1] = safeMac;
      }
      if (cIot > 0 && item.cleanIot) {
        var safeIot = sanitizeSheetCell(String(item.cleanIot));
        sheet.getRange(targetRow, cIot).setValue(safeIot);
        values[targetIdx][cIot - 1] = safeIot;
      }
      if (cIcs > 0 && item.cleanIcs) {
        var safeIcs = sanitizeSheetCell(String(item.cleanIcs));
        sheet.getRange(targetRow, cIcs).setValue(safeIcs);
        values[targetIdx][cIcs - 1] = safeIcs;
      }
      syncedCount++;
    }
  }

  if (syncedCount > 0) {
    SpreadsheetApp.flush();
  }
  return { synced: syncedCount };
}

/**
 * POST action=sync_device_to_external_sheet
 * Cho phép Admin đẩy thủ công 1 hoặc nhiều thiết bị đã chọn sang Google Sheet ngoài.
 */
function handleSyncDeviceToExternalSheet(params) {
  var cfg = getExternalSheetConfigObj();
  if (!cfg || !cfg.spreadsheet_id) {
    return errorResponse("Chưa cấu hình Link Google Sheet đích trong mục Cấu Hình!");
  }

  var devicesList = [];
  if (params.devices && Array.isArray(params.devices)) {
    devicesList = params.devices;
  } else if (typeof params.devices === "string" && params.devices.trim()) {
    try {
      devicesList = JSON.parse(params.devices);
    } catch (e) {}
  } else {
    devicesList = [{
      mac: params.mac || "",
      anydesk_id: params.anydesk_id || "",
      old_anydesk_id: params.old_anydesk_id || "",
      iot_id: params.iot_id || "",
      old_iot_id: params.old_iot_id || "",
      allow_clear_iot: params.allow_clear_iot,
      mac_ics: params.mac_ics || "",
      project: params.project || "",
      old_project: params.old_project || ""
    }];
  }

  if (!devicesList.length) {
    return errorResponse("Không có thiết bị nào để đồng bộ.");
  }

  var isAuto = params.auto === true || String(params.auto || "").toLowerCase() === "true";
  var syncedCount = 0;
  var removedCount = 0;
  var lastResult = null;
  var lastRemovedSheet = "";
  var lastReason = "";
  var cachedSs = null;
  try {
    cachedSs = SpreadsheetApp.openById(cfg.spreadsheet_id);
  } catch (openErr) {
    return errorResponse("Không thể mở Google Sheet đích: " + openErr.message);
  }

  for (var i = 0; i < devicesList.length && i < 100; i++) {
    try {
      var res = trySyncDeviceToExternalSheet(devicesList[i], !isAuto, cachedSs);
      if (res && res.removed_from_old) {
        removedCount++;
        if (res.old_sheet_name) lastRemovedSheet = res.old_sheet_name;
      }
      if (res && res.synced) {
        syncedCount++;
        lastResult = res;
      } else if (res && res.reason) {
        lastReason = res.reason;
      }
    } catch (e) {
      return errorResponse("Lỗi ghi Sheet ngoài: " + e.message);
    }
  }

  if (syncedCount === 0) {
    if (removedCount > 0) {
      return {
        status: "ok",
        synced_count: 0,
        removed_count: removedCount,
        old_sheet_name: lastRemovedSheet,
        reason: lastReason || "",
        message: "Đã gỡ " + removedCount + " thiết bị khỏi tab dự án cũ '" + lastRemovedSheet + "'!"
      };
    }
    if (isAuto) {
      return { status: "ok", synced_count: 0, removed_count: 0, skipped: true, reason: lastReason || "filtered_or_disabled" };
    }
    if (lastReason.indexOf("sheet_not_found:") === 0) {
      var missingTab = lastReason.substring("sheet_not_found:".length);
      return errorResponse("Không tìm thấy tab tên '" + missingTab + "' trong Google Sheet đích! Hãy kiểm tra lại Tên Sheet (Tab) trong mục Cấu Hình.");
    }
    if (lastReason === "no_columns") {
      return errorResponse("Chưa cấu hình cột nào (AnyDesk / MAC / IoT / ICS) trong mục Cấu Hình!");
    }
    if (lastReason === "no_writable_fields") {
      return errorResponse("Thiết bị chưa có dữ liệu khớp các cột đã cấu hình (AnyDesk / MAC / IoT / ICS) để ghi sang Sheet ngoài! Hãy kiểm tra lại ánh xạ cột trong Cấu Hình.");
    }
    return errorResponse("Không thể ghi dữ liệu sang Sheet ngoài (" + (lastReason || "không có dữ liệu hợp lệ") + ").");
  }

  var moveSuffix = removedCount > 0 && lastRemovedSheet
    ? (" (đã gỡ " + removedCount + " box khỏi tab cũ '" + lastRemovedSheet + "')")
    : "";
  return {
    status: "ok",
    synced_count: syncedCount,
    removed_count: removedCount,
    old_sheet_name: lastRemovedSheet,
    last_row: lastResult ? lastResult.row : null,
    sheet_name: lastResult ? lastResult.sheet_name : "",
    message: "Đã đẩy " + syncedCount + " thiết bị sang Sheet '" + (lastResult ? lastResult.sheet_name : "") + "' (dòng " + (lastResult ? lastResult.row : "?") + ")" + moveSuffix + "!"
  };
}

/**
 * POST action=box_external_sync
 * Cầu nối gọn nhẹ cho Android Box APK (bản Supabase): sau khi Box đăng ký trực tiếp lên Supabase
 * và nhận về thông tin dự án + IoT + MAC + Mã ICS, Box gọi action này để tự động điền sang Google Sheet ngoài.
 */
function getKnownDeviceProjectForExternalSync(cleanMac) {
  try {
    var devicesSheet = getSheet("Devices");
    if (!devicesSheet) return "";
    var lastRow = devicesSheet.getLastRow();
    if (lastRow < 2) return "";
    var headers = getSheetHeaders(devicesSheet);
    var macIdx = -1;
    var projIdx = -1;
    for (var h = 0; h < headers.length; h++) {
      var colName = String(headers[h] || "").trim().toLowerCase();
      if (colName === "mac") macIdx = h;
      else if (colName === "project") projIdx = h;
    }
    if (macIdx === -1 || projIdx === -1) return "";
    var maxIdx = Math.max(macIdx, projIdx);
    var rows = devicesSheet.getRange(2, 1, lastRow - 1, maxIdx + 1).getValues();
    for (var r = 0; r < rows.length; r++) {
      var rowMac = String(rows[r][macIdx] || "").trim().replace(/[:\-]/g, "").toUpperCase();
      if (rowMac === cleanMac) {
        var knownProj = String(rows[r][projIdx] || "").trim();
        if (knownProj && knownProj.toLowerCase() !== "kho thiết bị" && knownProj.length <= 100 && !/^[=+\-@\t\r]/.test(knownProj)) {
          return knownProj;
        }
        return "";
      }
    }
  } catch (e) {
    Logger.log("getKnownDeviceProjectForExternalSync warning: " + e.message);
  }
  return "";
}

function handleBoxExternalSync(params) {
  var cleanMac = String(params.mac || "").trim().replace(/[:\-]/g, "").toUpperCase();
  if (!cleanMac || !/^[0-9A-F]{12}$/.test(cleanMac) || isPlaceholderMac(cleanMac)) {
    return {
      status: "error",
      code: "UNAUTHORIZED",
      message: "Thiếu địa chỉ MAC hợp lệ (12 ký tự hex)."
    };
  }

  var cleanAnydesk = normalizeAnydeskId(params.anydesk_id);
  if (cleanAnydesk && !/^\d{7,12}$/.test(cleanAnydesk)) {
    return {
      status: "error",
      code: "INVALID_INPUT",
      message: "Mã AnyDesk không hợp lệ (chỉ chấp nhận 7-12 chữ số)."
    };
  }

  var cleanIot = String(params.iot_id || "").trim();
  if (cleanIot === "-") cleanIot = "";
  if (cleanIot && (!/^[A-Za-z0-9._-]{1,32}$/.test(cleanIot) || /^[=+\-@\t\r]/.test(cleanIot))) {
    return {
      status: "error",
      code: "INVALID_INPUT",
      message: "Mã IoT không hợp lệ."
    };
  }

  var cleanIcs = String(params.mac_ics || "").trim();
  if (cleanIcs === "-") cleanIcs = "";
  if (cleanIcs && !/^[0-9A-Fa-f]{12,24}$/.test(cleanIcs)) {
    return {
      status: "error",
      code: "INVALID_INPUT",
      message: "Mã ICS không hợp lệ (chỉ chấp nhận 12-24 ký tự hex)."
    };
  }

  var cleanProject = String(params.project || "").trim();
  if (cleanProject && (/^[=+\-@\t\r]/.test(cleanProject) || cleanProject.length > 100)) {
    return {
      status: "error",
      code: "INVALID_INPUT",
      message: "Tên dự án không hợp lệ."
    };
  }

  try {
    var cache = CacheService.getScriptCache();
    var macRateKey = "sgl_box_ext_sync_mac_v1_" + cleanMac;
    var rateKey = "sgl_box_ext_sync_rate_v1";
    var macCnt = parseInt(cache.get(macRateKey) || "0", 10);
    if (macCnt >= 5) {
      return {
        status: "error",
        code: "RATE_LIMITED",
        message: "Thiết bị đã vượt quá giới hạn đẩy Sheet ngoài (5 lần/phút), vui lòng thử lại sau."
      };
    }
    var cnt = parseInt(cache.get(rateKey) || "0", 10);
    if (cnt >= 120) {
      return {
        status: "error",
        code: "RATE_LIMITED",
        message: "Quá giới hạn tần suất đẩy Sheet ngoài, vui lòng thử lại sau."
      };
    }
    cache.put(macRateKey, String(macCnt + 1), 60);
    cache.put(rateKey, String(cnt + 1), 60);
  } catch (rateErr) {}

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    return {
      status: "error",
      code: "LOCK_BUSY",
      retryable: true,
      message: "Hệ thống đang bận ghi Sheet ngoài, vui lòng thử lại."
    };
  }

  try {
    // Ưu tiên dự án đã xác nhận trong sheet Devices nếu có (chỉ tin project từ Box khi chưa có dòng hoặc đang ở Kho thiết bị)
    var trustedProject = getKnownDeviceProjectForExternalSync(cleanMac);
    var effectiveProject = trustedProject || cleanProject;
    var extRes = trySyncDeviceToExternalSheet({
      mac: cleanMac,
      anydesk_id: cleanAnydesk,
      iot_id: cleanIot,
      mac_ics: cleanIcs,
      project: effectiveProject
    }, false);

    return {
      status: "ok",
      mac: cleanMac,
      external_sync: extRes
    };
  } catch (err) {
    return errorResponse("Lỗi đẩy Sheet ngoài từ Box: " + err.message);
  } finally {
    lock.releaseLock();
  }
}

// ==============================================================================
// SAIGONIOT CMS INTEGRATION (ON-DEMAND ONLY — MAX 20 BOXES PER CLICK)
// ==============================================================================

// Bật tính năng Check IoT (cmsiot.saigoniot.vn) theo nhu cầu (chỉ kiểm tra thủ công tối đa 20 box/lần).
// Đổi thành false (kèm CMSIOT_CHECK_ENABLED = false trong web/app.js) nếu cần tạm tắt lại.
var CMSIOT_FEATURE_ENABLED = true;
var CMSIOT_DISABLED_MESSAGE = "Tính năng Check IoT (SaigonIoT CMS) đang tạm tắt để phối hợp bên CMS kiểm tra lỗi server.";

var CMSIOT_API_BASE = "https://cmsiot.saigoniot.vn:444/api";
var CMSIOT_PROP_USER = "CMSIOT_USERNAME";
var CMSIOT_PROP_PASS = "CMSIOT_PASSWORD";
var CMSIOT_PROP_TOKEN = "CMSIOT_TOKEN";
var CMSIOT_CACHE_KEY = "sgl_cmsiot_status_cache_v3";
var CMSIOT_MAX_IDS_PER_REQUEST = 20;

function maskCmsIotUsername(u) {
  var s = String(u || "").trim();
  if (s.length <= 2) return s ? s[0] + "*" : "";
  if (s.length <= 5) return s.slice(0, 2) + "***";
  return s.slice(0, 3) + "***" + s.slice(-2);
}

function cmsIotLogin(username, password) {
  if (!CMSIOT_FEATURE_ENABLED) {
    return { ok: false, disabled: true, message: CMSIOT_DISABLED_MESSAGE };
  }
  try {
    var resp = UrlFetchApp.fetch(CMSIOT_API_BASE + "/User/login", {
      method: "post",
      contentType: "application/json",
      muteHttpExceptions: true,
      payload: JSON.stringify({
        UserName: String(username || "").trim(),
        PassWord: String(password || ""),
        RecaptchaToken: "",
        TwoFactorCode: ""
      })
    });
    var code = resp.getResponseCode();
    var text = resp.getContentText();
    var json = {};
    try {
      json = JSON.parse(text);
    } catch (e) {
      return { ok: false, message: "Phản hồi không hợp lệ từ CMS IoT (HTTP " + code + ")" };
    }
    var token = (json.data && json.data.access_token) || json.access_token || "";
    if (code >= 200 && code < 300 && token) {
      return { ok: true, token: token };
    }
    var errMsg = (json.error && (json.error.msg || json.error.message)) || json.message || ("HTTP " + code);
    return { ok: false, message: errMsg };
  } catch (err) {
    return { ok: false, message: err.message || String(err) };
  }
}

function handleGetCmsIotConfigStatus() {
  if (!CMSIOT_FEATURE_ENABLED) {
    return {
      status: "ok",
      enabled: false,
      disabled: true,
      configured: false,
      username_hint: "",
      message: CMSIOT_DISABLED_MESSAGE
    };
  }
  var props = PropertiesService.getScriptProperties();
  var u = props.getProperty(CMSIOT_PROP_USER) || "";
  var p = props.getProperty(CMSIOT_PROP_PASS) || "";
  return {
    status: "ok",
    configured: !!(u && p),
    username_hint: u ? maskCmsIotUsername(u) : ""
  };
}

function handleSaveCmsIotConfig(params) {
  if (!CMSIOT_FEATURE_ENABLED) {
    return {
      status: "error",
      code: "FEATURE_DISABLED",
      disabled: true,
      message: CMSIOT_DISABLED_MESSAGE
    };
  }
  var u = String(params.username || "").trim();
  var p = String(params.password || "").trim();
  if (!u || !p) {
    return errorResponse("Vui lòng nhập đầy đủ Tên đăng nhập và Mật khẩu SaigonIoT CMS.");
  }
  var loginRes = cmsIotLogin(u, p);
  if (!loginRes.ok) {
    return errorResponse("Đăng nhập SaigonIoT CMS thất bại: " + loginRes.message);
  }
  var props = PropertiesService.getScriptProperties();
  props.setProperty(CMSIOT_PROP_USER, u);
  props.setProperty(CMSIOT_PROP_PASS, p);
  props.setProperty(CMSIOT_PROP_TOKEN, loginRes.token);
  return {
    status: "ok",
    configured: true,
    username_hint: maskCmsIotUsername(u),
    message: "Đã đăng nhập và lưu tài khoản SaigonIoT CMS an toàn trên Server!"
  };
}

function buildCompactIotItem(it, cmsTab) {
  return {
    id: String(it.deviceId || "").trim(),
    name: it.deviceName || "",
    status: it.deviceStatus,
    cms_tab: cmsTab || "",
    is_active: it.isActive !== undefined ? it.isActive : null,
    unactive_date: it.unactiveTransferDate || "",
    signal: it.modemSignal !== undefined ? it.modemSignal : null,
    temp: it.temperature !== undefined ? it.temperature : null,
    humidity: it.humidity !== undefined ? it.humidity : null,
    firmware: it.firmwareVersion || "",
    last_ping: it.lastTimePing || "",
    android_status: it.androidStatus !== undefined ? it.androidStatus : null
  };
}

function buildCmsIotFindRequest(token, deviceId) {
  return {
    url: CMSIOT_API_BASE + "/Device/find-status",
    method: "post",
    contentType: "application/json",
    muteHttpExceptions: true,
    headers: {
      Authorization: "Bearer " + token
    },
    payload: JSON.stringify({
      filter: {
        customerId: "",
        deviceType: "",
        areaCodeTinh: "",
        areaCodeHuyen: "",
        areaCodeXa: "",
        deviceId: String(deviceId || "").trim(),
        deviceName: "",
        deviceStatusFilter: "-3",
        firmwareVersion: "",
        isInterestedDevices: "0"
      },
      paginator: {
        page: 1,
        pageSize: 5,
        total: 0,
        pageSizes: []
      },
      sorting: {
        column: "",
        direction: "asc"
      },
      searchTerm: ""
    })
  };
}

function buildCmsIotCountRequest(token, deviceId, useSearchTerm) {
  var cleanId = String(deviceId || "").trim();
  return {
    url: CMSIOT_API_BASE + "/Device/find-device-status-count",
    method: "post",
    contentType: "application/json",
    muteHttpExceptions: true,
    headers: {
      Authorization: "Bearer " + token
    },
    payload: JSON.stringify({
      filter: {
        customerId: "",
        deviceType: "",
        areaCodeTinh: "",
        areaCodeHuyen: "",
        areaCodeXa: "",
        deviceId: useSearchTerm ? "" : cleanId,
        deviceName: "",
        firmwareVersion: "",
        isInterestedDevices: "0"
      },
      searchTerm: useSearchTerm ? cleanId : ""
    })
  };
}

function resolveCmsTabFromCount(countJson) {
  var data = (countJson && countJson.data) || {};
  var order = ["unactive", "alarm", "error", "warning", "online", "offline"];
  var counts = {
    unactive: Number(data.unactive) || 0,
    alarm: Number(data.alarm) || 0,
    error: Number(data.error) || 0,
    warning: Number(data.warning) || 0,
    online: Number(data.online) || 0,
    offline: Number(data.offline) || 0,
    all: Number(data.all) || 0
  };
  var sumBuckets = 0;
  var nonZero = [];
  for (var i = 0; i < order.length; i++) {
    var key = order[i];
    if (counts[key] > 0) {
      sumBuckets += counts[key];
      nonZero.push(key);
    }
  }
  var rawTotal = countJson && countJson.total !== undefined && countJson.total !== null ? Number(countJson.total) : NaN;
  var total = !isNaN(rawTotal) ? rawTotal : ((counts.all + counts.unactive) || sumBuckets);
  if (nonZero.length === 0) {
    return { tab: "", total: total, ambiguous: false, counts: counts };
  }
  if (nonZero.length === 1) {
    return { tab: nonZero[0], total: total, ambiguous: false, counts: counts };
  }
  if (total === 1) {
    return { tab: nonZero[0], total: total, ambiguous: false, counts: counts };
  }
  return { tab: "", total: total, ambiguous: true, counts: counts };
}

function parseCmsIotCountResponse(resp) {
  var empty = { tab: "", total: 0, ambiguous: false, counts: null };
  if (!resp) return empty;
  var code = resp.getResponseCode();
  if (code < 200 || code >= 300) return empty;
  try {
    var json = JSON.parse(resp.getContentText() || "{}");
    return resolveCmsTabFromCount(json);
  } catch (e) {
    return empty;
  }
}

/**
 * Kiểm tra trạng thái IoT theo yêu cầu (on-demand), giới hạn tối đa 20 mã mỗi lần gọi
 * để tuyệt đối tránh quá tải / giống DDOS lên hệ thống cmsiot.saigoniot.vn.
 */
function handleGetIotStatuses(params) {
  if (!CMSIOT_FEATURE_ENABLED) {
    return {
      status: "error",
      code: "FEATURE_DISABLED",
      disabled: true,
      enabled: false,
      items: {},
      message: CMSIOT_DISABLED_MESSAGE
    };
  }
  var props = PropertiesService.getScriptProperties();
  var username = props.getProperty(CMSIOT_PROP_USER) || "";
  var password = props.getProperty(CMSIOT_PROP_PASS) || "";
  if (!username || !password) {
    return {
      status: "ok",
      configured: false,
      message: "Chưa cấu hình tài khoản SaigonIoT CMS trong mục Cấu Hình.",
      items: {}
    };
  }

  var rawIds = params.ids ? String(params.ids).split(",") : [];
  var uniqueIds = [];
  var seen = {};
  for (var i = 0; i < rawIds.length; i++) {
    var clean = String(rawIds[i] || "").trim();
    if (!clean || clean === "-" || seen[clean]) continue;
    seen[clean] = true;
    uniqueIds.push(clean);
    if (uniqueIds.length >= CMSIOT_MAX_IDS_PER_REQUEST) break;
  }

  if (uniqueIds.length === 0) {
    return errorResponse("Vui lòng chọn ít nhất 1 thiết bị có Mã IoT để kiểm tra.");
  }

  var forceRefresh = params.force === true || String(params.force).toLowerCase() === "true";
  var cache = CacheService.getScriptCache();
  var resultItems = {};
  var missingIds = [];

  if (!forceRefresh) {
    var cacheKeys = uniqueIds.map(function(id) { return CMSIOT_CACHE_KEY + "_" + id; });
    var cachedMap = getCacheBatch(cache, cacheKeys);
    for (var u = 0; u < uniqueIds.length; u++) {
      var id = uniqueIds[u];
      var cachedRaw = cachedMap[CMSIOT_CACHE_KEY + "_" + id];
      if (cachedRaw) {
        try {
          var parsed = JSON.parse(cachedRaw);
          if (!parsed._notFound) {
            resultItems[id] = parsed;
          }
          continue;
        } catch (e) {}
      }
      missingIds.push(id);
    }
  } else {
    missingIds = uniqueIds.slice();
  }

  if (missingIds.length === 0) {
    return {
      status: "ok",
      configured: true,
      cached: true,
      checked_at: new Date().toISOString(),
      items: resultItems
    };
  }

  var token = props.getProperty(CMSIOT_PROP_TOKEN) || "";
  if (!token) {
    var initLogin = cmsIotLogin(username, password);
    if (!initLogin.ok) {
      return errorResponse("Đăng nhập SaigonIoT CMS thất bại: " + initLogin.message);
    }
    token = initLogin.token;
    props.setProperty(CMSIOT_PROP_TOKEN, token);
  }

  var toCache = {};
  var batchSize = 5; // Gửi từng tốp nhỏ 5 mã để nhẹ tải cho CMS IoT
  var retriedAuth = false;

  function hasAuthError(resps) {
    if (!resps) return false;
    for (var idx = 0; idx < resps.length; idx++) {
      var rc = resps[idx].getResponseCode();
      if (rc === 401 || rc === 403) return true;
    }
    return false;
  }

  for (var start = 0; start < missingIds.length; start += batchSize) {
    var batch = missingIds.slice(start, start + batchSize);
    var reqs = [];
    for (var b = 0; b < batch.length; b++) {
      reqs.push(buildCmsIotFindRequest(token, batch[b]));
      reqs.push(buildCmsIotCountRequest(token, batch[b], false));
    }
    var resps = UrlFetchApp.fetchAll(reqs);

    if (!retriedAuth && hasAuthError(resps)) {
      retriedAuth = true;
      var relogin = cmsIotLogin(username, password);
      if (!relogin.ok) {
        return errorResponse("Phiên SaigonIoT CMS hết hạn và đăng nhập lại thất bại: " + relogin.message);
      }
      token = relogin.token;
      props.setProperty(CMSIOT_PROP_TOKEN, token);
      reqs = [];
      for (var rb = 0; rb < batch.length; rb++) {
        reqs.push(buildCmsIotFindRequest(token, batch[rb]));
        reqs.push(buildCmsIotCountRequest(token, batch[rb], false));
      }
      resps = UrlFetchApp.fetchAll(reqs);
    }

    var batchState = [];
    var fallbackIndices = [];
    for (var j = 0; j < batch.length; j++) {
      var targetId = batch[j];
      var findResp = resps[2 * j];
      var countResp = resps[2 * j + 1];
      var matched = null;
      var code = findResp.getResponseCode();
      if (code >= 200 && code < 300) {
        try {
          var json = JSON.parse(findResp.getContentText() || "{}");
          var list = json.items || (json.data && json.data.items) || [];
          for (var k = 0; k < list.length; k++) {
            if (String(list[k].deviceId || "").trim() === targetId) {
              matched = list[k];
              break;
            }
          }
          if (!matched && list.length > 0) matched = list[0];
        } catch (parseErr) {}
      }
      var primaryCount = parseCmsIotCountResponse(countResp);
      batchState.push({
        targetId: targetId,
        matched: matched,
        primaryCount: primaryCount,
        fbCount: null
      });
      if (!(primaryCount.tab && primaryCount.total === 1)) {
        fallbackIndices.push(j);
      }
    }

    if (fallbackIndices.length > 0) {
      var fbReqs = fallbackIndices.map(function(idx) {
        return buildCmsIotCountRequest(token, batchState[idx].targetId, true);
      });
      var fbResps = UrlFetchApp.fetchAll(fbReqs);
      if (!retriedAuth && hasAuthError(fbResps)) {
        retriedAuth = true;
        var fbRelogin = cmsIotLogin(username, password);
        if (!fbRelogin.ok) {
          return errorResponse("Phiên SaigonIoT CMS hết hạn và đăng nhập lại thất bại: " + fbRelogin.message);
        }
        token = fbRelogin.token;
        props.setProperty(CMSIOT_PROP_TOKEN, token);
        fbReqs = fallbackIndices.map(function(idx) {
          return buildCmsIotCountRequest(token, batchState[idx].targetId, true);
        });
        fbResps = UrlFetchApp.fetchAll(fbReqs);
      }
      for (var f = 0; f < fallbackIndices.length; f++) {
        batchState[fallbackIndices[f]].fbCount = parseCmsIotCountResponse(fbResps[f]);
      }
    }

    for (var s = 0; s < batchState.length; s++) {
      var entry = batchState[s];
      var tid = entry.targetId;
      var cmsTab = "";
      if (entry.primaryCount.tab && entry.primaryCount.total === 1) {
        cmsTab = entry.primaryCount.tab;
      } else if (entry.fbCount && entry.fbCount.tab && entry.fbCount.total === 1) {
        cmsTab = entry.fbCount.tab;
      } else if (entry.matched && entry.primaryCount.tab) {
        cmsTab = entry.primaryCount.tab;
      } else if (entry.matched && entry.fbCount && entry.fbCount.tab) {
        cmsTab = entry.fbCount.tab;
      }
      var hasExactCount = (entry.primaryCount.tab && entry.primaryCount.total === 1) ||
        !!(entry.fbCount && entry.fbCount.tab && entry.fbCount.total === 1);

      if (entry.matched) {
        var compact = buildCompactIotItem(entry.matched, cmsTab);
        resultItems[tid] = compact;
        toCache[CMSIOT_CACHE_KEY + "_" + tid] = JSON.stringify(compact);
      } else if (cmsTab && hasExactCount) {
        var minimal = {
          id: tid,
          name: "",
          status: null,
          cms_tab: cmsTab,
          is_active: cmsTab === "unactive" ? false : null,
          unactive_date: "",
          signal: null,
          temp: null,
          humidity: null,
          firmware: "",
          last_ping: "",
          android_status: null
        };
        resultItems[tid] = minimal;
        toCache[CMSIOT_CACHE_KEY + "_" + tid] = JSON.stringify(minimal);
      } else {
        toCache[CMSIOT_CACHE_KEY + "_" + tid] = JSON.stringify({ _notFound: true });
      }
    }
  }

  try {
    if (Object.keys(toCache).length > 0) {
      cache.putAll(toCache, 60);
    }
  } catch (e) {}

  return {
    status: "ok",
    configured: true,
    cached: false,
    checked_at: new Date().toISOString(),
    items: resultItems
  };
}
