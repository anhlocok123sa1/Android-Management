package com.sgl.autosetup;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.os.Build;
import android.graphics.Color;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.JsResult;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONObject;

import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.atomic.AtomicBoolean;

public class MainActivity extends Activity {

    // =========================================================================
    // ĐỊA CHỈ BACKEND MẶC ĐỊNH (DÙNG CHUNG TỪ Constants.WEBHOOK_URL = SUPABASE)
    // =========================================================================
    private static final String GOOGLE_SHEET_WEBHOOK_URL = Constants.WEBHOOK_URL;

    // Tên các file APK trên USB
    private static final String APK_ANYDESK = "02_anydesk.apk";
    private static final String APK_ADCONTROL = "03_adcontrol-aosp.apk";
    private static final String APK_RADIO_36 = "04_Audio_3.6_productionRelease.apk";
    private static final String APK_RADIO_166 = "radio.apk";
    private static final String APK_ICS = "ics-android-box-202.apk";
    private static final String ICS_PACKAGE_NAME = "com.app.ics_content_management";

    // Tên 4 Sheet trên Google Sheet theo đúng yêu cầu
    private static final String SHEET_ANDROID_MOI = "Android Mới";
    private static final String SHEET_RADIO_36 = "Radio 3.6";
    private static final String SHEET_RADIO_166 = "Radio 1.66";
    private static final String SHEET_ICS = "ICS";

    // Thư mục lưu đệm trên máy (giúp Giai đoạn 2 qua AnyDesk cài được ngay cả khi rút USB)
    private static final String LOCAL_BACKUP_DIR = "/sdcard/SGL_Backup_Apks";

    private TextView tvLog;
    private TextView tvAnydeskId;
    private LinearLayout boxSystemLockBanner;
    private TextView tvSystemLockMessage;
    private volatile boolean systemKillSwitchActive = false;
    private EditText edtRadioUser;
    private EditText edtRadioPass;
    private CheckBox cbAutoRemoveStage2;

    private Button btnStage1NewBox;
    private Button btnSyncOldBox;
    private Button btnStage2Radio36;
    private Button btnStage2Radio166;
    private Button btnStage2Ics;
    private Button btnUtilInstall;
    private Button btnUtilUninstall;
    private Button btnUtilDateTime;
    private Button btnUtilSaveMk;
    private Button btnDisableWifi4G;
    private Button btnUtilDeleteSelf;
    private Button btnSyncWifiAndDelete;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final AtomicBoolean wifiFlowRunning = new AtomicBoolean(false);
    private final AtomicBoolean userActionStarted = new AtomicBoolean(false);
    private int wifiSessionSeq = 0;
    private AlertDialog activeWifiDialog;
    private WebView activeWifiWebView;
    private Runnable activeWifiPollTask;
    private Runnable activeWifiTimeoutGuard;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(25, 14, 25, 14);
        root.setBackgroundColor(Color.parseColor("#121212"));

        TextView title = new TextView(this);
        title.setText("HỆ THỐNG CÀI ĐẶT & CHỐT DỰ ÁN ANDROID BOX (USB EDITION)");
        title.setTextColor(Color.WHITE);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 19);
        title.setGravity(Gravity.CENTER);
        root.addView(title);

        tvAnydeskId = new TextView(this);
        tvAnydeskId.setText("Đang kiểm tra AnyDesk & MAC...");
        tvAnydeskId.setTextColor(Color.parseColor("#00E676"));
        tvAnydeskId.setTextSize(TypedValue.COMPLEX_UNIT_SP, 18);
        tvAnydeskId.setGravity(Gravity.CENTER);
        tvAnydeskId.setPadding(0, 4, 0, 6);
        root.addView(tvAnydeskId);

        // Banner cảnh báo & khóa thao tác khi Phích cắm hệ thống đang ngắt
        boxSystemLockBanner = new LinearLayout(this);
        boxSystemLockBanner.setOrientation(LinearLayout.HORIZONTAL);
        boxSystemLockBanner.setGravity(Gravity.CENTER_VERTICAL);
        boxSystemLockBanner.setBackgroundColor(Color.parseColor("#991B1B"));
        boxSystemLockBanner.setPadding(16, 12, 16, 12);
        boxSystemLockBanner.setVisibility(View.GONE);

        tvSystemLockMessage = new TextView(this);
        tvSystemLockMessage.setTextColor(Color.WHITE);
        tvSystemLockMessage.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        LinearLayout.LayoutParams lockTextParams = new LinearLayout.LayoutParams(
                0, LinearLayout.LayoutParams.WRAP_CONTENT, 1.0f);
        tvSystemLockMessage.setLayoutParams(lockTextParams);
        boxSystemLockBanner.addView(tvSystemLockMessage);

        Button btnRecheckSystem = new Button(this);
        btnRecheckSystem.setText("KIỂM TRA LẠI");
        btnRecheckSystem.setBackgroundColor(Color.parseColor("#FFFFFF"));
        btnRecheckSystem.setTextColor(Color.parseColor("#991B1B"));
        btnRecheckSystem.setOnClickListener(v -> new Thread(this::refreshSystemKillSwitchUi).start());
        boxSystemLockBanner.addView(btnRecheckSystem);

        root.addView(boxSystemLockBanner);

        // =====================================================================
        // KHU VỰC 1: GIAI ĐOẠN 1 - CÀI CHUẨN MẠCH MỚI (XUẤT SHEET "Android Mới")
        // =====================================================================
        LinearLayout stage1Row = new LinearLayout(this);
        stage1Row.setOrientation(LinearLayout.HORIZONTAL);
        stage1Row.setGravity(Gravity.CENTER_VERTICAL);
        stage1Row.setPadding(0, 2, 0, 6);

        btnStage1NewBox = new Button(this);
        btnStage1NewBox.setText("GIAI ĐOẠN 1: CÀI MẠCH MỚI (3.6 + TEST Z755-01)");
        btnStage1NewBox.setBackgroundColor(Color.parseColor("#1E88E5"));
        btnStage1NewBox.setTextColor(Color.WHITE);
        btnStage1NewBox.setPadding(12, 16, 12, 16);
        LinearLayout.LayoutParams s1BtnParams = new LinearLayout.LayoutParams(
                0, LinearLayout.LayoutParams.WRAP_CONTENT, 1.0f);
        s1BtnParams.setMargins(4, 0, 8, 0);
        btnStage1NewBox.setLayoutParams(s1BtnParams);
        btnStage1NewBox.setOnClickListener(v -> {
            final String user = edtRadioUser.getText().toString().trim();
            final String pass = edtRadioPass.getText().toString().trim();
            new Thread(() -> runStage1StandardInstall(user, pass)).start();
        });
        stage1Row.addView(btnStage1NewBox);

        btnSyncOldBox = new Button(this);
        btnSyncOldBox.setText("🔄 ĐỒNG BỘ BOX CŨ LÊN SHEET (TỰ TÌM DỰ ÁN THEO ANYDESK)");
        btnSyncOldBox.setBackgroundColor(Color.parseColor("#00C853"));
        btnSyncOldBox.setTextColor(Color.parseColor("#04120A"));
        btnSyncOldBox.setPadding(12, 16, 12, 16);
        btnSyncOldBox.setLayoutParams(s1BtnParams);
        btnSyncOldBox.setOnClickListener(v -> new Thread(() -> syncOldBoxToSheet(false)).start());
        stage1Row.addView(btnSyncOldBox);

        TextView lblUser = new TextView(this);
        lblUser.setText("TK Test: ");
        lblUser.setTextColor(Color.LTGRAY);
        stage1Row.addView(lblUser);

        edtRadioUser = new EditText(this);
        edtRadioUser.setText("z755-01");
        edtRadioUser.setTextColor(Color.YELLOW);
        edtRadioUser.setMinWidth(130);
        stage1Row.addView(edtRadioUser);

        TextView lblPass = new TextView(this);
        lblPass.setText(" MK: ");
        lblPass.setTextColor(Color.LTGRAY);
        stage1Row.addView(lblPass);

        edtRadioPass = new EditText(this);
        edtRadioPass.setText("2");
        edtRadioPass.setTextColor(Color.YELLOW);
        edtRadioPass.setMinWidth(60);
        stage1Row.addView(edtRadioPass);

        root.addView(stage1Row);

        // =====================================================================
        // KHU VỰC 2: GIAI ĐOẠN 2 - CHỐT DỰ ÁN 1 CHẠM (XUẤT SHEET TƯƠNG ỨNG)
        // =====================================================================
        LinearLayout stage2HeaderRow = new LinearLayout(this);
        stage2HeaderRow.setOrientation(LinearLayout.HORIZONTAL);
        stage2HeaderRow.setGravity(Gravity.CENTER_VERTICAL);

        TextView lblStage2 = new TextView(this);
        lblStage2.setText("GIAI ĐOẠN 2 - CHỐT DỰ ÁN (Tự gỡ bản cũ -> Cài theo dự án -> Ghi Sheet riêng): ");
        lblStage2.setTextColor(Color.parseColor("#FFD54F"));
        lblStage2.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        stage2HeaderRow.addView(lblStage2);

        cbAutoRemoveStage2 = new CheckBox(this);
        cbAutoRemoveStage2.setText("Tự xóa 00_AutoSetup sau khi chốt dự án");
        cbAutoRemoveStage2.setTextColor(Color.WHITE);
        cbAutoRemoveStage2.setChecked(false);
        stage2HeaderRow.addView(cbAutoRemoveStage2);

        root.addView(stage2HeaderRow);

        LinearLayout stage2Row = new LinearLayout(this);
        stage2Row.setOrientation(LinearLayout.HORIZONTAL);
        stage2Row.setGravity(Gravity.CENTER);
        stage2Row.setPadding(0, 2, 0, 8);

        LinearLayout.LayoutParams btnParams = new LinearLayout.LayoutParams(
                0, LinearLayout.LayoutParams.WRAP_CONTENT, 1.0f);
        btnParams.setMargins(5, 2, 5, 2);

        // NÚT DỰ ÁN 1: RADIO 3.6 -> SHEET "Radio 3.6"
        btnStage2Radio36 = new Button(this);
        btnStage2Radio36.setText("DỰ ÁN RADIO 3.6\n(-> Sheet 'Radio 3.6')");
        btnStage2Radio36.setBackgroundColor(Color.parseColor("#00897B"));
        btnStage2Radio36.setTextColor(Color.WHITE);
        btnStage2Radio36.setPadding(10, 14, 10, 14);
        btnStage2Radio36.setLayoutParams(btnParams);
        btnStage2Radio36.setOnClickListener(v -> new Thread(() -> runStage2ProjectRadio36(cbAutoRemoveStage2.isChecked())).start());
        stage2Row.addView(btnStage2Radio36);

        // NÚT DỰ ÁN 2: RADIO 1.66 -> SHEET "Radio 1.66"
        btnStage2Radio166 = new Button(this);
        btnStage2Radio166.setText("DỰ ÁN RADIO 1.66\n(-> Sheet 'Radio 1.66')");
        btnStage2Radio166.setBackgroundColor(Color.parseColor("#FB8C00"));
        btnStage2Radio166.setTextColor(Color.WHITE);
        btnStage2Radio166.setPadding(10, 14, 10, 14);
        btnStage2Radio166.setLayoutParams(btnParams);
        btnStage2Radio166.setOnClickListener(v -> new Thread(() -> runStage2ProjectRadio166(cbAutoRemoveStage2.isChecked())).start());
        stage2Row.addView(btnStage2Radio166);

        // NÚT DỰ ÁN 3: VNPT ICS -> SHEET "ICS"
        btnStage2Ics = new Button(this);
        btnStage2Ics.setText("DỰ ÁN VNPT ICS\n(-> Sheet 'ICS')");
        btnStage2Ics.setBackgroundColor(Color.parseColor("#3949AB"));
        btnStage2Ics.setTextColor(Color.WHITE);
        btnStage2Ics.setPadding(10, 14, 10, 14);
        btnStage2Ics.setLayoutParams(btnParams);
        btnStage2Ics.setOnClickListener(v -> new Thread(() -> runStage2ProjectIcs(cbAutoRemoveStage2.isChecked())).start());
        stage2Row.addView(btnStage2Ics);

        root.addView(stage2Row);

        // =====================================================================
        // KHU VỰC 3: CÔNG CỤ LẺ (CÀI LẺ | GỠ LẺ | ĐỔI GIỜ +7 | LƯU MK | XÓA APP)
        // =====================================================================
        LinearLayout utilRow = new LinearLayout(this);
        utilRow.setOrientation(LinearLayout.HORIZONTAL);
        utilRow.setGravity(Gravity.CENTER);
        utilRow.setPadding(0, 0, 0, 6);

        btnUtilInstall = new Button(this);
        btnUtilInstall.setText("CÀI LẺ APP");
        btnUtilInstall.setBackgroundColor(Color.parseColor("#546E7A"));
        btnUtilInstall.setTextColor(Color.WHITE);
        btnUtilInstall.setLayoutParams(btnParams);
        btnUtilInstall.setOnClickListener(v -> showInstallSingleMenuDialog());
        utilRow.addView(btnUtilInstall);

        btnUtilUninstall = new Button(this);
        btnUtilUninstall.setText("GỠ LẺ APP");
        btnUtilUninstall.setBackgroundColor(Color.parseColor("#E53935"));
        btnUtilUninstall.setTextColor(Color.WHITE);
        btnUtilUninstall.setLayoutParams(btnParams);
        btnUtilUninstall.setOnClickListener(v -> showUninstallMenuDialog());
        utilRow.addView(btnUtilUninstall);

        btnUtilDateTime = new Button(this);
        btnUtilDateTime.setText("NGÀY GIỜ +7");
        btnUtilDateTime.setBackgroundColor(Color.parseColor("#8E24AA"));
        btnUtilDateTime.setTextColor(Color.WHITE);
        btnUtilDateTime.setLayoutParams(btnParams);
        btnUtilDateTime.setOnClickListener(v -> new Thread(() -> configureBangkokDateTime(true)).start());
        utilRow.addView(btnUtilDateTime);

        btnUtilSaveMk = new Button(this);
        btnUtilSaveMk.setText("LƯU MK ANYDESK");
        btnUtilSaveMk.setBackgroundColor(Color.parseColor("#43A047"));
        btnUtilSaveMk.setTextColor(Color.WHITE);
        btnUtilSaveMk.setLayoutParams(btnParams);
        btnUtilSaveMk.setOnClickListener(v -> new Thread(this::saveAnydeskTemplateToUsb).start());
        utilRow.addView(btnUtilSaveMk);

        btnDisableWifi4G = new Button(this);
        btnDisableWifi4G.setText("TẮT WIFI 4G (192.168.8.1)");
        btnDisableWifi4G.setBackgroundColor(Color.parseColor("#00838F"));
        btnDisableWifi4G.setTextColor(Color.WHITE);
        btnDisableWifi4G.setLayoutParams(btnParams);
        btnDisableWifi4G.setOnClickListener(v -> {
            if (!wifiFlowRunning.compareAndSet(false, true)) return;
            setButtonsEnabled(false);
            new Thread(() -> runDisableSmartWifi4G(null, null), "SGL-Wifi4G-Only").start();
        });
        utilRow.addView(btnDisableWifi4G);

        btnUtilDeleteSelf = new Button(this);
        btnUtilDeleteSelf.setText("XÓA 00_AUTOSETUP");
        btnUtilDeleteSelf.setBackgroundColor(Color.parseColor("#B71C1C"));
        btnUtilDeleteSelf.setTextColor(Color.WHITE);
        btnUtilDeleteSelf.setLayoutParams(btnParams);
        btnUtilDeleteSelf.setOnClickListener(v -> new Thread(this::uninstallSelfApp).start());
        utilRow.addView(btnUtilDeleteSelf);

        root.addView(utilRow);

        // =====================================================================
        // NÚT 1-CHẠM: TẮT WIFI 4G (192.168.8.1) + DỌN RÁC & WI-FI + TỰ XÓA APP
        // =====================================================================
        btnSyncWifiAndDelete = new Button(this);
        btnSyncWifiAndDelete.setText("⚡ TẮT WIFI 4G (192.168.8.1) + TỰ XÓA 00_AUTOSETUP");
        btnSyncWifiAndDelete.setBackgroundColor(Color.parseColor("#FF6F00"));
        btnSyncWifiAndDelete.setTextColor(Color.WHITE);
        btnSyncWifiAndDelete.setPadding(14, 16, 14, 16);
        LinearLayout.LayoutParams comboParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        comboParams.setMargins(5, 2, 5, 8);
        btnSyncWifiAndDelete.setLayoutParams(comboParams);
        btnSyncWifiAndDelete.setOnClickListener(v -> {
            if (!wifiFlowRunning.compareAndSet(false, true)) return;
            setButtonsEnabled(false);
            new Thread(this::runDisableWifiAndSelfDelete, "SGL-Wifi4G-OneClick").start();
        });
        root.addView(btnSyncWifiAndDelete);

        ScrollView scroll = new ScrollView(this);
        tvLog = new TextView(this);
        tvLog.setTextColor(Color.parseColor("#E0E0E0"));
        tvLog.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        tvLog.setPadding(16, 8, 16, 8);
        scroll.addView(tvLog);
        root.addView(scroll);

        setContentView(root);
        // Fail-closed: khóa tạm các nút hành động cho tới khi xác minh được trạng thái hệ thống từ Cloud
        setButtonsEnabled(false);
        boolean autoStartStage1 = getIntent() != null && getIntent().getBooleanExtra("AUTO_START_STAGE1", false);
        new Thread(() -> {
            if (!refreshSystemKillSwitchUi()) {
                return;
            }
            if (autoStartStage1) {
                log("⚡ Nhận tín hiệu từ cáp USB: Tự động kích hoạt GIAI ĐOẠN 1...");
                runStage1StandardInstall("z755-01", "2");
            } else {
                log("Sẵn sàng! Đang tự động kiểm tra mã AnyDesk và đồng bộ trạng thái Box lên Google Sheet...");
                syncOldBoxToSheet(true);
            }
        }).start();

        // Tự động khởi động AgentService chạy ngầm để nhận lệnh từ xa
        try {
            Intent agentIntent = new Intent(this, AgentService.class);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                startForegroundService(agentIntent);
            } else {
                startService(agentIntent);
            }
            log("🚀 Đã kích hoạt AgentService chạy nền (Heartbeat 5 phút/lần).");
        } catch (Exception e) {
            log("⚠ Không thể khởi động AgentService: " + e.getMessage());
        }
    }

    /**
     * Tự động đọc AnyDesk ID, MAC và phần mềm phát thanh đang sử dụng trên Box,
     * tìm kiếm mã AnyDesk trên các Sheet dự án của Google Sheet và đồng bộ trạng thái Online.
     */
    private boolean refreshSystemKillSwitchUi() {
        WebhookClient client = new WebhookClient(GOOGLE_SHEET_WEBHOOK_URL);
        WebhookClient.SystemStatusResult st = client.checkSystemStatus();
        if (WebhookClient.shouldLockUiForSystemStatus(st)) {
            String lockMsg;
            if (st != null && st.killSwitchEnabled && st.message != null && !st.message.trim().isEmpty()) {
                lockMsg = st.message.trim();
            } else if (st == null || !st.reachable) {
                lockMsg = "Không xác minh được trạng thái Phích cắm hệ thống (mất mạng hoặc máy chủ lỗi). Tạm khóa thao tác để an toàn — bấm [KIỂM TRA LẠI] khi có mạng.";
            } else {
                lockMsg = "Hệ thống đang tạm ngưng hoạt động theo lệnh Quản trị viên.";
            }
            applySystemLockState(true, lockMsg);
            return false;
        }
        applySystemLockState(false, "");
        return true;
    }

    private void applySystemLockState(boolean locked, String message) {
        systemKillSwitchActive = locked;
        final String displayMsg = (message != null && !message.trim().isEmpty())
                ? message.trim()
                : "Hệ thống đang tạm ngưng hoạt động theo lệnh Quản trị viên.";
        mainHandler.post(() -> {
            if (boxSystemLockBanner != null) {
                boxSystemLockBanner.setVisibility(locked ? View.VISIBLE : View.GONE);
            }
            if (tvSystemLockMessage != null && locked) {
                tvSystemLockMessage.setText("🔌 HỆ THỐNG ĐANG TẠM NGƯNG: " + displayMsg);
            }
            setButtonsEnabled(!locked);
        });
        if (locked) {
            log("🔌 [PHÍCH CẮM HỆ THỐNG] Đã tạm khóa ứng dụng: " + displayMsg);
        }
    }

    private boolean syncOldBoxToSheet(boolean isAutoStartup) {
        return syncOldBoxToSheet(isAutoStartup, !isAutoStartup);
    }

    private boolean syncOldBoxToSheet(boolean isAutoStartup, boolean manageButtons) {
        if (manageButtons) {
            setButtonsEnabled(false);
        }
        boolean syncedOk = false;
        try {
            if (isAutoStartup && userActionStarted.get()) {
                return false;
            }
            String anydeskId = readAnydeskId();
            if (anydeskId != null) {
                anydeskId = anydeskId.replaceAll("[^0-9]", "").trim();
            } else {
                anydeskId = "";
            }
            // Nếu chưa đọc được AnyDesk ID ngay (do đang chờ cấp quyền Root hoặc AnyDesk chưa khởi tạo),
            // kiểm tra AnyDesk đã cài chưa rồi mới thử lại tối đa 5 lần hoặc tự kích hoạt AnyDesk.
            if (anydeskId.isEmpty()) {
                if (isAutoStartup && userActionStarted.get()) {
                    return false;
                }
                boolean anydeskInstalled = !runRootCommand("pm path com.anydesk.anydeskandroid 2>/dev/null").isEmpty();
                if (anydeskInstalled) {
                    for (int r = 0; r < 5; r++) {
                        if (isAutoStartup && userActionStarted.get()) {
                            return false;
                        }
                        try { Thread.sleep(2000); } catch (InterruptedException ignored) {}
                        if (isAutoStartup && userActionStarted.get()) {
                            return false;
                        }
                        anydeskId = readAnydeskId();
                        if (anydeskId != null) {
                            anydeskId = anydeskId.replaceAll("[^0-9]", "").trim();
                        } else {
                            anydeskId = "";
                        }
                        if (!anydeskId.isEmpty()) break;
                    }
                    if (isAutoStartup && userActionStarted.get()) {
                        return false;
                    }
                    if (anydeskId.isEmpty()) {
                        anydeskId = ensureAnydeskIdReady();
                    }
                }
            }
            if (isAutoStartup && userActionStarted.get()) {
                return false;
            }

            String mac = DeviceInfo.getMac();
            if (mac == null || mac.isEmpty() || "UNKNOWN".equals(mac)) {
                mac = readFormattedMacAddress();
            }
            String software = DeviceInfo.detectInstalledSoftware(this);
            if (software.isEmpty()) {
                software = "Chưa cài App Đài";
            }
            String macIcs = "VNPT ICS".equals(software) ? DeviceInfo.extractIcsMacIfPresent(this) : "";

            if (!isAutoStartup && "VNPT ICS".equals(software) && macIcs.isEmpty()) {
                log("--------------------------------------------------");
                log("⏳ Phát hiện VNPT ICS nhưng chưa có Mã ICS trong bộ nhớ -> Đang mở ICS để lấy mã từ màn hình...");
                macIcs = extractIcsCodeFromUi("");
                if (!macIcs.isEmpty()) {
                    log("✔ Đã trích xuất và lưu Mã ICS: " + macIcs);
                } else {
                    log("⚠ Chưa đọc được Mã ICS từ màn hình (vẫn tiếp tục đồng bộ MAC & AnyDesk).");
                }
            }

            setStatusBanner(anydeskId, mac, macIcs);

            log("--------------------------------------------------");
            log("🔍 [ĐỒNG BỘ BOX DỰ ÁN] Đang dò tìm mã AnyDesk [" + (anydeskId.isEmpty() ? "Chưa có" : anydeskId) + "] trên Google Sheet...");
            log("   • Địa chỉ MAC thiết bị : " + mac);
            log("   • App đang sử dụng     : " + software + (macIcs.isEmpty() ? "" : (" (MAC ICS: " + macIcs + ")")));

            if (DeviceInfo.isSystemClockSuspect()) {
                log("⏳ Phát hiện đồng hồ Box bị sai ngày -> Tự động đồng bộ giờ chuẩn trước khi kết nối Sheet...");
                DeviceInfo.TimeSyncResult ts = DeviceInfo.syncSystemDateTimeBangkok(true);
                if (ts.timeSynced) {
                    log("✔ Đã chỉnh lại giờ hệ thống: " + ts.formattedNow + " (GMT+7)");
                }
            }

            if (isAutoStartup && userActionStarted.get()) {
                return false;
            }

            WebhookClient client = new WebhookClient(getWebhookUrl(findUsbAppFolder()));
            WebhookClient.SyncBoxResult res = client.syncOldBoxByAnydesk(
                    mac,
                    anydeskId,
                    software,
                    macIcs,
                    DeviceInfo.getAppVersion(this),
                    DeviceInfo.getStorageMb(),
                    DeviceInfo.getRamMb(this),
                    DeviceInfo.getIpAddress()
            );

            if (res.success) {
                String finalIcs = !macIcs.isEmpty() ? macIcs : (res.macIcs != null ? res.macIcs : "");
                DeviceInfo.markSynced(this, anydeskId, res.software, finalIcs);

                String matchNote = res.matchedByAnydesk
                        ? "✅ ĐÃ TÌM THẤY MÃ ANYDESK TRÊN DỰ ÁN: " + res.project
                        : "ℹ Mã AnyDesk chưa có sẵn trong Sheet dự án -> Đã thêm vào: " + res.project;
                log(matchNote);
                log("✔ Đã đồng bộ lên Google Sheet: Dự án [" + res.project + "] | App [" + res.software + "]"
                        + (finalIcs.isEmpty() ? "" : (" | Mã ICS [" + finalIcs + "]"))
                        + " | Trạng thái [ONLINE]");
                final String finalAd = anydeskId;
                final String finalMac = mac;
                final String finalProj = res.project;
                final String finalSoft = res.software;
                final String finalIcsBanner = finalIcs;
                mainHandler.post(() -> tvAnydeskId.setText(
                        "ANYDESK: " + (finalAd.isEmpty() ? "Chưa có" : finalAd) +
                        "  |  MAC: " + finalMac +
                        (finalIcsBanner.isEmpty() ? "" : ("  |  ICS: " + finalIcsBanner)) +
                        "  |  DỰ ÁN: " + finalProj + " (" + finalSoft + " - ONLINE)"
                ));
                syncedOk = true;
            } else if (res.systemDisabled) {
                applySystemLockState(true, res.message);
            } else {
                log("⚠ Chưa thể đồng bộ Google Sheet: " + res.message);
            }
        } catch (Exception e) {
            log("⚠ Lỗi khi đồng bộ Box lên Sheet: " + e.getMessage());
        } finally {
            if (manageButtons && !systemKillSwitchActive) {
                setButtonsEnabled(true);
            }
        }
        return syncedOk;
    }

    /**
     * Quy trình 1-chạm: Tắt Wi-Fi 4G (192.168.8.1) -> Tự xóa 00_AutoSetup.
     * Nếu bước Tắt Wi-Fi 4G thất bại thì DỪNG LẠI và KHÔNG xóa app để kỹ thuật viên kiểm tra.
     */
    private void runDisableWifiAndSelfDelete() {
        setButtonsEnabled(false);
        log("==================================================");
        log("⚡ [1-CHẠM] BẮT ĐẦU: TẮT WIFI 4G (192.168.8.1) -> DỌN RÁC & WI-FI KHO -> TỰ XÓA 00_AUTOSETUP");
        log(">>> [GIAI ĐOẠN 1/3] Đang tắt Wi-Fi 4G (192.168.8.1)...");

        runDisableSmartWifi4G(
                () -> new Thread(() -> {
                    try {
                        log("✔ [GIAI ĐOẠN 1/3] Đã tắt Wi-Fi 4G thành công! Bắt đầu dọn sạch Box ngay...");
                        log(">>> [GIAI ĐOẠN 2/3] Đang dọn rác QA và quên/tắt Wi-Fi nội bộ xưởng...");
                        PreShipCleaner.CleanupResult cleanRes = PreShipCleaner.runCleanup(
                                true,
                                true,
                                cmd -> runRootCommand(cmd, 20_000L),
                                this::log
                        );
                        if (!cleanRes.tempFilesCleaned || !cleanRes.wifiCleaned) {
                            log("❌ [DỪNG] Chưa xác minh dọn sạch thành công (file tạm=" + cleanRes.tempFilesCleaned
                                    + ", Wi-Fi=" + cleanRes.wifiCleaned + ") -> GIỮ LẠI 00_AutoSetup để bạn kiểm tra!");
                            wifiFlowRunning.set(false);
                            setButtonsEnabled(true);
                            return;
                        }
                        log(">>> [GIAI ĐOẠN 3/3] Đang dừng watchdog và tự xóa 00_AutoSetup...");
                        uninstallSelfApp(true);
                    } catch (Exception e) {
                        log("❌ [DỪNG] Lỗi trong bước dọn sạch Box: " + e.getMessage() + " -> GIỮ LẠI 00_AutoSetup để kiểm tra!");
                        wifiFlowRunning.set(false);
                        setButtonsEnabled(true);
                    }
                }, "SGL-PreShip-Cleanup").start(),
                () -> {
                    log("❌ [DỪNG] Tắt Wi-Fi 4G chưa hoàn tất -> GIỮ LẠI 00_AutoSetup để bạn kiểm tra!");
                    wifiFlowRunning.set(false);
                    setButtonsEnabled(true);
                }
        );
    }

    // =========================================================================
    // GIAI ĐOẠN 1: CÀI CHUẨN MẠCH MỚI (3.6 + TEST Z755-01) -> SHEET "Android Mới"
    // =========================================================================
    private void runStage1StandardInstall(String radioUser, String radioPass) {
        userActionStarted.set(true);
        setButtonsEnabled(false);
        log("==================================================");
        log(">>> BẮT ĐẦU GIAI ĐOẠN 1: CÀI CHUẨN MẠCH MỚI (XUẤT SHEET '" + SHEET_ANDROID_MOI + "') <<<");

        log("[Bước 1/8] Đặt múi giờ & đồng bộ thời gian GMT+07:00 (Asia/Bangkok)...");
        configureBangkokDateTime(false);

        log("\n[Bước 2/8] Tìm thư mục bộ cài trên USB...");
        String usbDir = findUsbAppFolder();
        if (usbDir.isEmpty()) {
            log("❌ KHÔNG TÌM THẤY THƯ MỤC BỘ CÀI TRÊN USB! Hãy kiểm tra lại USB.");
            setButtonsEnabled(true);
            return;
        }
        log("✔ Đã tìm thấy USB tại: " + usbDir);

        log("\n[Bước 3/8] Đang cài đặt AnyDesk + Radio 3.6 trực tiếp từ USB...");

        String[] stage1Apks = { APK_ANYDESK, APK_ADCONTROL, APK_RADIO_36 };
        for (String apk : stage1Apks) {
            installApkFromUsb(apk, usbDir);
        }

        String radio36Pkg = resolvePackageName(usbDir, APK_RADIO_36, "radio|audio|station|streamer");
        if (isSafePkgName(radio36Pkg)) {
            runRootCommand("am force-stop " + radio36Pkg);
        }
        bringAutoSetupToFront();

        log("\n[Bước 4/8] Cấp quyền hệ thống & lệnh Root cho AnyDesk...");
        runRootCommand("appops set com.anydesk.anydeskandroid PROJECT_MEDIA allow");
        runRootCommand("appops set com.anydesk.anydeskandroid SYSTEM_ALERT_WINDOW allow");
        runRootCommand("settings put secure enabled_accessibility_services com.anydesk.adcontrol.aosp/com.anydesk.adcontrol.AccService:com.anydesk.adcontrol.ad1/com.anydesk.adcontrol.AccService");
        runRootCommand("settings put secure accessibility_enabled 1");
        log("✔ Đã cấp xong PROJECT_MEDIA, Hiển thị trên ứng dụng khác và Accessibility!");

        log("\n[Bước 5/8] Khởi tạo mã ID AnyDesk và nạp mật khẩu bảo mật...");
        runRootCommand("monkey -p com.anydesk.anydeskandroid -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1");

        String confDir = "";
        String anydeskId = "";
        for (int i = 0; i < 10; i++) {
            try { Thread.sleep(1000); } catch (InterruptedException ignored) {}
            confDir = findAnydeskConfDir();
            anydeskId = readAnydeskId();
            if (!confDir.isEmpty() && !anydeskId.isEmpty()) break;
        }
        bringAutoSetupToFront();

        String qUsbDir = ApkInstallHelper.shDoubleQuote(usbDir);
        String hasTemplate = runRootCommand(
                "if [ -s \"" + qUsbDir + "/anydesk_config/system.conf\" ] || " +
                        "[ -s \"" + qUsbDir + "/anydesk_config/service.conf\" ] || " +
                        "[ -s \"" + qUsbDir + "/anydesk_config/user.conf\" ]; then echo 'YES'; fi"
        );

        if ("YES".equals(hasTemplate) && !confDir.isEmpty()) {
            runRootCommand("am force-stop com.anydesk.anydeskandroid");
            try { Thread.sleep(1000); } catch (InterruptedException ignored) {}

            String restoreCmd =
                    "for base in " +
                            "  /data_mirror/data_de/null/0/com.anydesk.anydeskandroid " +
                            "  /data_mirror/data_ce/null/0/com.anydesk.anydeskandroid " +
                            "  /data/user_de/0/com.anydesk.anydeskandroid " +
                            "  /data/user/0/com.anydesk.anydeskandroid " +
                            "  /data/data/com.anydesk.anydeskandroid; do " +
                            "  target=\"$base/files/.anydesk\"; " +
                            "  if [ -d \"$target\" ]; then " +
                            "    for f in service.conf system.conf user.conf; do " +
                            "      if [ -s \"" + qUsbDir + "/anydesk_config/$f\" ]; then " +
                            "        rm -f \"$target/$f.new\"; " +
                            "        if [ -f \"$target/$f\" ]; then " +
                            "          grep -E '^ad\\.anynet\\.(id|cert|pkey|alias|register)' \"$target/$f\" > \"$target/$f.new\" 2>/dev/null || true; " +
                            "        fi; " +
                            "        cat \"" + qUsbDir + "/anydesk_config/$f\" >> \"$target/$f.new\"; " +
                            "        mv \"$target/$f.new\" \"$target/$f\"; " +
                            "      fi; " +
                            "    done; " +
                            "    OWNER=$(stat -c '%u:%g' \"$base\" 2>/dev/null); " +
                            "    if [ -n \"$OWNER\" ]; then chown -R $OWNER \"$base/files\" 2>/dev/null; fi; " +
                            "    chmod 600 \"$target\"/*.conf 2>/dev/null; " +
                            "  fi; " +
                            "  if [ -d \"$base\" ] && [ -d \"" + qUsbDir + "/anydesk_config/shared_prefs\" ]; then " +
                            "    mkdir -p \"$base/shared_prefs\" 2>/dev/null; " +
                            "    cp -f \"" + qUsbDir + "/anydesk_config/shared_prefs/\"*.xml \"$base/shared_prefs/\" 2>/dev/null || true; " +
                            "    OWNER=$(stat -c '%u:%g' \"$base\" 2>/dev/null); " +
                            "    if [ -n \"$OWNER\" ]; then chown -R $OWNER \"$base/shared_prefs\" 2>/dev/null; fi; " +
                            "    chmod 660 \"$base/shared_prefs/\"*.xml 2>/dev/null; " +
                            "  fi; " +
                            "done; " +
                            "sync";
            runRootCommand(restoreCmd);

            runRootCommand("monkey -p com.anydesk.anydeskandroid -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1");
            try { Thread.sleep(2500); } catch (InterruptedException ignored) {}
            bringAutoSetupToFront();
            log("✔ Đã nạp tự động mật khẩu bảo mật và Full Access!");
        } else {
            log("⚠ CHÚ Ý: Chưa có mẫu mật khẩu AnyDesk trên USB. Hãy cài mật khẩu AnyDesk rồi bấm [LƯU MK ANYDESK].");
        }

        log("\n[Bước 6/8] Xuất [AnyDesk | MAC] lên Sheet '" + SHEET_ANDROID_MOI + "'...");
        anydeskId = readAnydeskId();
        String formattedMac = readFormattedMacAddress();
        setStatusBanner(anydeskId, formattedMac, "");
        sendToProjectSheet(SHEET_ANDROID_MOI, anydeskId, formattedMac, "", usbDir);

        log("\n[Bước 7/8] Tự động ngắt kết nối USB an toàn...");
        safeUnmountUsbAfterInstall(usbDir);

        log("\n[Bước 8/8] Đăng nhập tức thì Radio 3.6 (" + radioUser + " / " + radioPass + ")...");
        autoLoginRadioStation(radio36Pkg, radioUser, radioPass);

        log("🎉 HOÀN TẤT GIAI ĐOẠN 1! Mạch đã sẵn sàng chuyển sang xưởng lắp ráp.");
        setButtonsEnabled(true);
    }

    // =========================================================================
    // GIAI ĐOẠN 2 - NÚT 1: CHỐT DỰ ÁN RADIO 3.6 -> XUẤT SHEET "Radio 3.6"
    // =========================================================================
    private void runStage2ProjectRadio36(boolean autoRemoveSelf) {
        userActionStarted.set(true);
        setButtonsEnabled(false);
        log("==================================================");
        log(">>> GIAI ĐOẠN 2: CHỐT DỰ ÁN [RADIO 3.6] -> XUẤT SHEET '" + SHEET_RADIO_36 + "' <<<");

        String usbDir = findUsbAppFolder();

        // 1. Gỡ ICS và Radio 1.66 (nếu có) bằng 1 lệnh su duy nhất, không copy APK từ USB
        log("[1/4] Kiểm tra và gỡ các ứng dụng dự án khác (ICS / Radio 1.66)...");
        uninstallKnownPackagesFast(new String[]{ICS_PACKAGE_NAME, "vnpt.smartcomm.radio"}, true);

        // 2. Cài đặt chuẩn lại bản Radio 3.6
        log("[2/4] Đảm bảo cài đặt đúng phiên bản Radio 3.6 (" + APK_RADIO_36 + ")...");
        installApkFromUsb(APK_RADIO_36, usbDir);
        bringAutoSetupToFront();

        // 3. Xuất AnyDesk & MAC ra Sheet "Radio 3.6"
        log("[3/4] Đang xuất [AnyDesk | MAC] ra Sheet '" + SHEET_RADIO_36 + "'...");
        String anydeskId = ensureAnydeskIdReady();
        String mac = readFormattedMacAddress();
        setStatusBanner(anydeskId, mac, "");
        sendToProjectSheet(SHEET_RADIO_36, anydeskId, mac, "", usbDir);
        safeUnmountUsbAfterInstall(usbDir);

        log("[4/4] Hoàn tất chốt dự án Radio 3.6!");
        if (autoRemoveSelf) {
            uninstallSelfApp();
        } else {
            setButtonsEnabled(true);
        }
    }

    // =========================================================================
    // GIAI ĐOẠN 2 - NÚT 2: CHỐT DỰ ÁN RADIO 1.66 -> XUẤT SHEET "Radio 1.66"
    // =========================================================================
    private void runStage2ProjectRadio166(boolean autoRemoveSelf) {
        userActionStarted.set(true);
        setButtonsEnabled(false);
        log("==================================================");
        log(">>> GIAI ĐOẠN 2: CHỐT DỰ ÁN [RADIO 1.66] -> XUẤT SHEET '" + SHEET_RADIO_166 + "' <<<");

        String usbDir = findUsbAppFolder();

        // Đọc sẵn AnyDesk ID, MAC và URL webhook song song với bước gỡ app cũ và cài APK Radio 1.66
        final String[] prefetchedAd = {""};
        final String[] prefetchedMac = {""};
        final String[] prefetchedUrl = {Constants.WEBHOOK_URL};
        final String usbDirFinal = usbDir;
        Thread prefetchThread = new Thread(() -> {
            prefetchedAd[0] = readAnydeskId();
            prefetchedMac[0] = readFormattedMacAddress();
            prefetchedUrl[0] = getWebhookUrl(usbDirFinal);
        }, "SGL-Radio166Prefetch");
        prefetchThread.start();

        // 1. Gỡ bản Radio 3.6 test và ICS (nếu có) bằng 1 lệnh su duy nhất, không copy APK từ USB
        log("[1/4] Đang gỡ bản Radio 3.6 test (và ICS nếu có)...");
        uninstallKnownPackagesFast(new String[]{
                "vn.phitn.app.radiostation", "com.radiostation",
                ICS_PACKAGE_NAME, "vnpt.smartcomm.radio"
        }, true);

        // 2. Cài đặt bản Radio 1.66 (radio.apk)
        log("[2/4] Đang cài đặt Radio 1.66 (" + APK_RADIO_166 + ")...");
        ApkInstallHelper.InstallResult radio166Res = installApkFromUsbDetailed(APK_RADIO_166, usbDir);
        if (!radio166Res.isSuccess()) {
            bringAutoSetupToFront();
            if (radio166Res.status == ApkInstallHelper.InstallStatus.NOT_FOUND) {
                log("❌ Không tìm thấy bộ cài " + APK_RADIO_166 + "! Hãy cắm USB chứa file " + APK_RADIO_166 + ".");
            } else {
                log("❌ Cài đặt Radio 1.66 thất bại! File APK bị lỗi/không trọn vẹn hoặc thiếu dung lượng (xem log phía trên).");
            }
            setButtonsEnabled(true);
            return;
        }

        try {
            prefetchThread.join(3000L);
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        }

        // 3. Xuất AnyDesk & MAC ra Sheet "Radio 1.66" song song với ngắt USB an toàn
        log("[3/4] Đang xuất [AnyDesk | MAC] ra Sheet '" + SHEET_RADIO_166 + "' & ngắt USB song song...");
        String anydeskId = !prefetchedAd[0].isEmpty() ? prefetchedAd[0] : ensureAnydeskIdReady();
        String mac = !prefetchedMac[0].isEmpty() ? prefetchedMac[0] : readFormattedMacAddress();
        String resolvedWebhookUrl = (prefetchedUrl[0] != null && !prefetchedUrl[0].isEmpty())
                ? prefetchedUrl[0]
                : getWebhookUrl(usbDirFinal);
        setStatusBanner(anydeskId, mac, "");

        final String fAd = anydeskId;
        final String fMac = mac;
        final String fUrl = resolvedWebhookUrl;
        Thread unmountThread = null;
        if (usbDirFinal != null && !usbDirFinal.trim().isEmpty()) {
            unmountThread = new Thread(() -> safeUnmountUsbAfterInstall(usbDirFinal), "SGL-UsbUnmount-166");
            unmountThread.start();
        }
        sendToProjectSheetWithUrl(SHEET_RADIO_166, fAd, fMac, "", fUrl);
        if (unmountThread != null) {
            try {
                unmountThread.join(15_000L);
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            }
        }

        log("[4/4] Hoàn tất chốt dự án Radio 1.66!");
        if (autoRemoveSelf) {
            uninstallSelfApp();
        } else {
            setButtonsEnabled(true);
        }
    }

    // =========================================================================
    // GIAI ĐOẠN 2 - NÚT 3: CHỐT DỰ ÁN VNPT ICS -> XUẤT SHEET "ICS"
    // =========================================================================
    private void runStage2ProjectIcs(boolean autoRemoveSelf) {
        userActionStarted.set(true);
        setButtonsEnabled(false);
        log("==================================================");
        log(">>> GIAI ĐOẠN 2: CHỐT DỰ ÁN [VNPT ICS] -> XUẤT SHEET '" + SHEET_ICS + "' <<<");
        if (DeviceInfo.isSystemClockSuspect()) {
            log("⏳ Đồng hồ Box đang sai ngày -> Tự động đồng bộ giờ chuẩn trước khi đăng ký ICS...");
            DeviceInfo.syncSystemDateTimeBangkok(true);
        }

        String usbDir = findUsbAppFolder();

        // 1. Gỡ bản Radio 3.6 / 1.66 & kiểm tra ICS bằng 1 lệnh pm list packages + su duy nhất
        log("[1/6] Đang gỡ ứng dụng RadioStation cũ và kiểm tra VNPT ICS...");
        String prepOut = runRootCommand(
                "PKGS=$(pm list packages 2>/dev/null); " +
                        "for pkg in vn.phitn.app.radiostation com.radiostation; do " +
                        "  if printf '%s\\n' \"$PKGS\" | grep -q \"^package:$pkg$\"; then " +
                        "    am force-stop \"$pkg\" >/dev/null 2>&1; " +
                        "    pm uninstall \"$pkg\" >/dev/null 2>&1 || true; " +
                        "    if pm list packages \"$pkg\" 2>/dev/null | grep -q \"^package:$pkg$\"; then " +
                        "      echo \"SGL_UNINST_FAIL:$pkg\"; " +
                        "    else echo \"SGL_UNINST_OK:$pkg\"; fi; " +
                        "  fi; " +
                        "done; " +
                        "if printf '%s\\n' \"$PKGS\" | grep -q \"^package:" + ICS_PACKAGE_NAME + "$\"; then " +
                        "  echo \"SGL_ICS_PRESENT:1\"; else echo \"SGL_ICS_PRESENT:0\"; fi"
        );
        for (String line : prepOut.split("\\r?\\n")) {
            String trimmed = line.trim();
            if (trimmed.startsWith("SGL_UNINST_OK:")) {
                log("   -> Đã xác minh gỡ ứng dụng cũ: " + trimmed.substring("SGL_UNINST_OK:".length()));
            } else if (trimmed.startsWith("SGL_UNINST_FAIL:")) {
                log("   ⚠ Chưa gỡ được ứng dụng cũ: " + trimmed.substring("SGL_UNINST_FAIL:".length()));
            }
        }
        boolean icsAlreadyInstalled = prepOut.contains("SGL_ICS_PRESENT:1");

        // Đọc sẵn MAC, AnyDesk ID (không mở UI AnyDesk) và URL webhook từ USB song song với bước cài APK ICS
        final String[] prefetchedAd = {""};
        final String[] prefetchedMac = {""};
        final String[] prefetchedUrl = {Constants.WEBHOOK_URL};
        final String usbDirFinal = usbDir;
        Thread prefetchThread = new Thread(() -> {
            prefetchedAd[0] = readAnydeskId();
            prefetchedMac[0] = readFormattedMacAddress();
            prefetchedUrl[0] = getWebhookUrl(usbDirFinal);
        }, "SGL-IcsPrefetch");
        prefetchThread.start();

        // 2. Cài đặt ứng dụng ICS (ics-android-box-202.apk ~68MB) trực tiếp từ USB với timeout 180s
        final java.util.concurrent.atomic.AtomicBoolean accEnabledByUs = new java.util.concurrent.atomic.AtomicBoolean(false);
        Thread accEnableThread = null;
        if (!icsAlreadyInstalled) {
            // Bật sẵn SglUiAccessService song song với bước cài APK 68MB (tốn 0ms trên đường găng)
            accEnabledByUs.set(true);
            accEnableThread = new Thread(() -> SglUiAccessService.ensureEnabledAndConnected(2000L), "SGL-AccEnable");
            accEnableThread.start();
            log("[2/6] Đang cài đặt ứng dụng ICS (" + APK_ICS + ")...");
            ApkInstallHelper.InstallResult icsRes = installApkFromUsbDetailed(APK_ICS, usbDir);
            if (!icsRes.isSuccess()) {
                try { accEnableThread.join(2500L); } catch (InterruptedException ignored) { Thread.currentThread().interrupt(); }
                SglUiAccessService.disableCleanly();
                bringAutoSetupToFront();
                if (icsRes.status == ApkInstallHelper.InstallStatus.NOT_FOUND) {
                    log("❌ Không tìm thấy bộ cài " + APK_ICS + "! Hãy cắm USB chứa file " + APK_ICS + ".");
                } else {
                    log("❌ Cài đặt " + APK_ICS + " thất bại! File APK bị lỗi/chưa chép đủ dung lượng hoặc bộ nhớ máy không đủ (xem đường dẫn & lỗi chi tiết ở trên). Hãy chép lại file " + APK_ICS + " chuẩn vào USB rồi thử lại.");
                }
                setButtonsEnabled(true);
                return;
            }
        } else {
            log("[2/6] Ứng dụng ICS (" + ICS_PACKAGE_NAME + ") đã có sẵn trên mạch.");
        }

        // Chờ đọc xong sheet_url.txt từ USB rồi ngắt USB sớm song song với Bước 3-4 (không còn cần USB nữa)
        try {
            prefetchThread.join(3000L);
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        }
        Thread unmountThread = null;
        if (usbDirFinal != null && !usbDirFinal.trim().isEmpty()) {
            unmountThread = new Thread(() -> safeUnmountUsbAfterInstall(usbDirFinal), "SGL-UsbUnmount");
            unmountThread.start();
        }

        // 3 & 4. Nếu ICS đã đăng ký sẵn trong ics_home_life_box.gs thì đọc nhanh ~40ms, bỏ qua mở UI & dump
        String icsCode = "";
        IcsUiAutomator.RegistrationResult regRes = null;
        if (icsAlreadyInstalled) {
            DeviceInfo.IcsStorageState gsState = DeviceInfo.readIcsStorageState();
            if (gsState.loggedIn && !gsState.icsCode.isEmpty()) {
                icsCode = gsState.icsCode;
                DeviceInfo.saveCachedIcsCodeAsync(this, icsCode);
                regRes = new IcsUiAutomator.RegistrationResult();
                regRes.success = true;
                regRes.alreadyRegistered = true;
                regRes.message = "Thiết bị ICS đã đăng ký trước đó (đọc nhanh từ ics_home_life_box.gs).";
                log("[3/6] ✔ Đã đọc nhanh Mã ICS từ bộ nhớ (thiết bị đã đăng ký sẵn): " + icsCode);
                log("[4/6] ✔ " + regRes.message);
            }
        }

        Thread accDisableThread = null;
        if (regRes == null) {
            try {
                if (accEnableThread != null) {
                    try { accEnableThread.join(2500L); } catch (InterruptedException ignored) { Thread.currentThread().interrupt(); }
                } else {
                    accEnabledByUs.set(true);
                    SglUiAccessService.ensureEnabledAndConnected(1500L);
                }

                log("[3/6] Đang mở ứng dụng ICS để đọc Mã ICS (" +
                        (SglUiAccessService.isConnected() ? "Accessibility siêu nhanh" : "fallback uiautomator") + ")...");
                DeviceInfo.IcsUiCapture icsCapture = DeviceInfo.extractIcsCodeWithUiDump(
                        this, ICS_PACKAGE_NAME, "vnpt.smartcomm.radio", true);
                icsCode = icsCapture.icsCode;
                if (icsCode.isEmpty()) {
                    icsCode = DeviceInfo.extractIcsMacIfPresent(this);
                }
                if (icsCode.isEmpty()) {
                    if (unmountThread != null) {
                        try { unmountThread.join(5000L); } catch (InterruptedException ignored) { Thread.currentThread().interrupt(); }
                    }
                    bringAutoSetupToFront();
                    log("❌ Không đọc được Mã ICS trên màn hình!");
                    setButtonsEnabled(true);
                    return;
                }
                log("✔ Đã lấy được Mã ICS chuẩn: " + icsCode);

                // 4. Tự động bấm đăng ký thiết bị VNPT ICS ngay bằng node/XML vừa đọc (-> | OK Bước 1 Token | OK Bước 2 Topic)
                log("[4/6] Đang tự động đăng ký thiết bị trên app VNPT ICS...");
                String resolvedIcsPkg = isSafePkgName(icsCapture.resolvedPkg) ? icsCapture.resolvedPkg : ICS_PACKAGE_NAME;
                regRes = IcsUiAutomator.registerDevice(
                        this, resolvedIcsPkg, "vnpt.smartcomm.radio", icsCapture.uiXml, icsCapture.uiNodes, this::log);
                bringAutoSetupToFront();
                if (regRes.success) {
                    log("✔ " + regRes.message);
                } else {
                    log("⚠ Đăng ký thiết bị VNPT ICS chưa hoàn tất: " + regRes.message);
                }
            } finally {
                if (accEnabledByUs.getAndSet(false)) {
                    accDisableThread = new Thread(SglUiAccessService::disableCleanly, "SGL-AccDisable");
                    accDisableThread.start();
                }
            }
        }

        // 5. Đọc đủ AnyDesk/MAC (nếu chưa có AnyDesk mới mở UI AnyDesk sau khi đã xong UI ICS)
        log("[5/6] Đang xuất [AnyDesk | Mã ICS | MAC] ra Sheet '" + SHEET_ICS + "'...");
        String anydeskId = !prefetchedAd[0].isEmpty() ? prefetchedAd[0] : ensureAnydeskIdReady();
        String mac = !prefetchedMac[0].isEmpty() ? prefetchedMac[0] : readFormattedMacAddress();
        String resolvedWebhookUrl = (prefetchedUrl[0] != null && !prefetchedUrl[0].isEmpty())
                ? prefetchedUrl[0]
                : Constants.WEBHOOK_URL;
        setStatusBanner(anydeskId, mac, icsCode);

        // Gửi Google Sheet (USB đã bắt đầu ngắt nền ngay sau Bước 2, Accessibility đang tắt nền)
        sendToProjectSheetWithUrl(SHEET_ICS, anydeskId, mac, icsCode, resolvedWebhookUrl);
        if (unmountThread != null) {
            try {
                unmountThread.join(15_000L);
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            }
        }
        if (accDisableThread != null) {
            try {
                accDisableThread.join(5_000L);
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            }
        }

        log("[6/6] Hoàn tất chốt dự án VNPT ICS!");
        if (autoRemoveSelf) {
            if (!regRes.success) {
                log("❌ [DỪNG TỰ XÓA] Đăng ký VNPT ICS chưa thành công -> GIỮ LẠI 00_AutoSetup để bạn kiểm tra!");
                setButtonsEnabled(true);
            } else {
                uninstallSelfApp(false);
            }
        } else {
            setButtonsEnabled(true);
        }
    }

    // =========================================================================
    // HÀM DÙNG CHUNG: CÀI APK TRỰC TIẾP TỪ USB
    // =========================================================================
    private boolean installApkFromUsb(String apkFileName, String usbDir) {
        return installApkFromUsbDetailed(apkFileName, usbDir).isSuccess();
    }

    private ApkInstallHelper.InstallResult installApkFromUsbDetailed(String apkFileName, String usbDir) {
        String rawCandidates = "";
        String directCmd = ApkInstallHelper.buildCheckDirectApkCommand(usbDir, apkFileName);
        if (!directCmd.isEmpty()) {
            rawCandidates = runRootCommand(directCmd);
        }
        java.util.List<String> candidates = ApkInstallHelper.parseCandidatePaths(rawCandidates);
        if (candidates.isEmpty()) {
            rawCandidates = runRootCommand(
                    ApkInstallHelper.buildFindApkCandidatesCommand(apkFileName, usbDir)
            );
            candidates = ApkInstallHelper.parseCandidatePaths(rawCandidates);
        }
        if (candidates.isEmpty()) {
            log("   ❌ Không tìm thấy file " + apkFileName + " trên USB!");
            return new ApkInstallHelper.InstallResult(ApkInstallHelper.InstallStatus.NOT_FOUND, "", "File not found on USB");
        }

        String lastSource = "";
        String lastError = "";
        for (int i = 0; i < candidates.size(); i++) {
            String sourcePath = candidates.get(i);
            lastSource = sourcePath;
            log("   (Nguồn USB: " + sourcePath + ")");

            log("⏳ Đang cài đặt: " + apkFileName + " ...");
            String rawRes = runRootCommand(ApkInstallHelper.buildInstallApkCommand(sourcePath), 180_000L);
            long fileSize = ApkInstallHelper.parseReportedFileSize(rawRes);
            String cleanRes = ApkInstallHelper.stripInternalMarkers(rawRes);

            if (fileSize >= 0) {
                log("   -> Kích thước file: " + ApkInstallHelper.formatFileSizeMb(fileSize) + " (" + fileSize + " bytes)");
            }

            if (cleanRes.contains("SGL_ERR_EMPTY_FILE")) {
                lastError = "File APK rỗng (0 bytes): " + sourcePath;
                log("   ⚠ Bỏ qua file rỗng (0 bytes): " + sourcePath);
                continue;
            }

            log("   -> Kết quả: " + cleanRes);
            if (cleanRes.contains("Success")) {
                return new ApkInstallHelper.InstallResult(ApkInstallHelper.InstallStatus.SUCCESS, sourcePath, cleanRes);
            }

            lastError = cleanRes;
            if (i + 1 < candidates.size()) {
                log("   ⚠ Cài từ [" + sourcePath + "] thất bại -> Đang thử đường dẫn USB tiếp theo...");
            }
        }

        return new ApkInstallHelper.InstallResult(ApkInstallHelper.InstallStatus.INSTALL_FAILED, lastSource, lastError);
    }

    private static boolean isSafePkgName(String pkg) {
        return pkg != null && !pkg.isEmpty() && pkg.matches("^[a-zA-Z0-9_.]+$");
    }

    private void uninstallKnownPackagesFast(String[] knownPkgs, boolean clearIcsCache) {
        if (knownPkgs == null || knownPkgs.length == 0) return;
        StringBuilder script = new StringBuilder();
        for (String pkg : knownPkgs) {
            if (!isSafePkgName(pkg)) continue;
            script.append("if printf '%s\\n' \"$PKGS\" | grep -q \"^package:").append(pkg).append("$\"; then ")
                    .append("am force-stop ").append(pkg).append(" >/dev/null 2>&1; ")
                    .append("pm uninstall ").append(pkg).append(" >/dev/null 2>&1 || true; ")
                    .append("if pm list packages ").append(pkg).append(" 2>/dev/null | grep -q \"^package:").append(pkg).append("$\"; then ")
                    .append("echo \"SGL_UNINST_FAIL:").append(pkg).append("\"; ")
                    .append("else echo \"SGL_UNINST_OK:").append(pkg).append("\"; fi; fi; ");
        }
        if (script.length() == 0) return;
        String out = runRootCommand("PKGS=$(pm list packages 2>/dev/null); " + script);
        boolean removedAnyIcs = false;
        for (String line : out.split("\\r?\\n")) {
            String trimmed = line.trim();
            if (trimmed.startsWith("SGL_UNINST_OK:")) {
                String p = trimmed.substring("SGL_UNINST_OK:".length());
                log("   -> Đã xác minh gỡ ứng dụng cũ: " + p);
                if (p.contains("ics_content_management") || p.contains("vnpt.smartcomm.radio")) {
                    removedAnyIcs = true;
                }
            } else if (trimmed.startsWith("SGL_UNINST_FAIL:")) {
                log("   ⚠ Chưa gỡ được ứng dụng cũ: " + trimmed.substring("SGL_UNINST_FAIL:".length()));
            }
        }
        if (clearIcsCache && removedAnyIcs) {
            DeviceInfo.clearCachedIcsCode(this);
        }
    }

    private void uninstallAppSilently(String usbDir, String apkFileName, String fallbackRegex) {
        String pkg = resolvePackageName(usbDir, apkFileName, fallbackRegex);
        if (isSafePkgName(pkg)) {
            uninstallKnownPackagesFast(new String[]{pkg}, true);
        }
    }

    // =========================================================================
    // HÀM DÙNG CHUNG: GỬI DỮ LIỆU LÊN ĐÚNG SHEET CỦA TỪNG DỰ ÁN
    // =========================================================================
    private void sendToProjectSheet(String sheetName, String anydeskId, String mac, String icsCode, String usbDir) {
        sendToProjectSheetWithUrl(sheetName, anydeskId, mac, icsCode, getWebhookUrl(usbDir));
    }

    private void sendToProjectSheetWithUrl(String sheetName, String anydeskId, String mac, String icsCode, String webhookUrl) {
        if (mac == null || mac.isEmpty() || "UNKNOWN".equals(mac)) {
            mac = readFormattedMacAddress();
        }
        String cleanAd = anydeskId != null ? anydeskId.replaceAll("[^0-9]", "").trim() : "";

        // Bắn dữ liệu lên Google Sheet bằng OkHttp (timeout 60s + retry tự động + kiểm tra JSON)
        if (webhookUrl == null || webhookUrl.isEmpty() || webhookUrl.contains("DAN_LINK_GOOGLE_SCRIPT")) {
            log("⚠ Bạn chưa dán link Google Apps Script (hoặc file sheet_url.txt trên USB).");
            return;
        }
        if (mac == null || mac.isEmpty() || "UNKNOWN".equals(mac)) {
            log("⚠ Không đọc được địa chỉ MAC hợp lệ của Box nên chưa thể gửi lên Google Sheet.");
            return;
        }

        String software;
        if (SHEET_ANDROID_MOI.equals(sheetName)) {
            software = "Radio 3.6 (Test)";
        } else if (SHEET_ICS.equals(sheetName)) {
            software = "VNPT ICS";
        } else {
            software = sheetName;
        }

        WebhookClient client = new WebhookClient(webhookUrl);
        WebhookClient.SyncBoxResult res = client.registerProjectDevice(
                mac,
                cleanAd,
                sheetName,
                software,
                icsCode,
                DeviceInfo.getAppVersion(this),
                DeviceInfo.getStorageMb()
        );

        if (res.success) {
            String finalIcs = (icsCode != null && !icsCode.isEmpty())
                    ? icsCode
                    : (res.macIcs != null ? res.macIcs : "");
            DeviceInfo.markSynced(this, cleanAd, res.software, finalIcs);

            if (SHEET_ICS.equals(sheetName) || !finalIcs.isEmpty()) {
                log("🎉 ĐÃ GHI LÊN GOOGLE SHEET THÀNH CÔNG [" + res.project + "]: AnyDesk=" + cleanAd + " | ICS=" + finalIcs + " | MAC=" + mac);
            } else {
                log("🎉 ĐÃ GHI LÊN GOOGLE SHEET THÀNH CÔNG [" + res.project + "]: AnyDesk=" + cleanAd + " | MAC=" + mac);
            }
        } else {
            log("⚠ Không thể gửi lên Google Sheet [" + sheetName + "]: " + res.message);
            if (icsCode != null && !icsCode.isEmpty()) {
                log("ℹ Mã ICS (" + icsCode + ") đã được lưu đệm trên máy và sẽ tự đồng bộ lại khi có mạng hoặc khi bấm [ĐỒNG BỘ BOX CŨ].");
            }
        }
    }

    private String ensureAnydeskIdReady() {
        String id = readAnydeskId();
        if (id.isEmpty()) {
            runRootCommand("monkey -p com.anydesk.anydeskandroid -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1");
            try { Thread.sleep(4000); } catch (InterruptedException ignored) {}
            id = readAnydeskId();
            bringAutoSetupToFront();
        }
        return id;
    }

    // =========================================================================
    // TRÍCH XUẤT CHÍNH XÁC MÃ ICS TỪ GIAO DIỆN com.app.ics_content_management
    // =========================================================================
    private String extractIcsCodeFromUi(String usbDir) {
        return extractIcsCodeFromUi(usbDir, true);
    }

    private String extractIcsCodeFromUi(String usbDir, boolean bringToFrontAfter) {
        String icsPkg = resolvePackageName(usbDir, APK_ICS, "ics_content_management|ics");
        if (!isSafePkgName(icsPkg)) {
            icsPkg = ICS_PACKAGE_NAME;
        }

        String installed = runRootCommand("pm list packages " + icsPkg + " 2>/dev/null");
        if (installed.isEmpty()) {
            String fallbackInstalled = runRootCommand("pm list packages vnpt.smartcomm.radio 2>/dev/null");
            if (!fallbackInstalled.isEmpty()) {
                icsPkg = "vnpt.smartcomm.radio";
            } else {
                log("❌ Ứng dụng ICS (" + icsPkg + ") chưa được cài đặt trên thiết bị!");
                return "";
            }
        }

        log("⏳ Đang mở ứng dụng ICS (" + icsPkg + ") và đợi 5 giây để đọc mã ICS...");
        String icsCode = DeviceInfo.extractIcsCodeFromUi(this, icsPkg, ICS_PACKAGE_NAME);
        if (bringToFrontAfter) {
            bringAutoSetupToFront();
        }
        return icsCode;
    }

    private void uninstallSelfApp() {
        uninstallSelfApp(false);
    }

    private void uninstallSelfApp(boolean skipTempCleanup) {
        setButtonsEnabled(false);
        log("==================================================");
        log(skipTempCleanup
                ? "⏳ Đang dừng watchdog và tự động gỡ ứng dụng 00_AutoSetup khỏi mạch..."
                : "⏳ Đang dừng watchdog, xóa bộ nhớ tạm và tự động gỡ ứng dụng 00_AutoSetup khỏi mạch...");
        runRootCommand(PreShipCleaner.buildDetachedSelfUninstallCommand(
                getPackageName(),
                skipTempCleanup
        ));
    }

    private void setStatusBanner(String anydeskId, String mac, String icsCode) {
        String adText = (anydeskId == null || anydeskId.isEmpty()) ? "Chưa có" : anydeskId;
        String extra = (icsCode == null || icsCode.isEmpty()) ? "" : ("   |   ICS: " + icsCode);
        mainHandler.post(() -> tvAnydeskId.setText("ANYDESK: " + adText + "   |   MAC: " + mac + extra));
    }

    private void configureBangkokDateTime(boolean isStandaloneMenu) {
        if (isStandaloneMenu) {
            setButtonsEnabled(false);
            log("==================================================");
            log(">>> CÀI NGÀY GIỜ SANG GMT+07:00 (BANGKOK) <<<");
        }

        DeviceInfo.TimeSyncResult ts = DeviceInfo.syncSystemDateTimeBangkok(true);
        log("✔ Đã đặt múi giờ hệ thống: " + ts.timezone + " (GMT+07:00 Bangkok)");
        if (ts.timeSynced) {
            log("✔ Đã đồng bộ ngày giờ chuẩn qua Internet!");
        }
        log("🕒 Thời gian hiện tại: " + ts.formattedNow + " (GMT+7)");

        if (isStandaloneMenu) {
            setButtonsEnabled(true);
        }
    }

    private void showUninstallMenuDialog() {
        String[] options = {
                "1. Gỡ RadioStation 3.6 (" + APK_RADIO_36 + ")",
                "2. Gỡ RadioStation 1.66 (" + APK_RADIO_166 + ")",
                "3. Gỡ VNPT ICS (" + APK_ICS + ")"
        };
        new AlertDialog.Builder(this)
                .setTitle("GỠ CÀI ĐẶT LẺ ỨNG DỤNG")
                .setItems(options, (dialog, which) -> {
                    if (which == 0) {
                        new Thread(() -> uninstallSpecificApp("RadioStation 3.6", APK_RADIO_36, "radio|audio|station|streamer")).start();
                    } else if (which == 1) {
                        new Thread(() -> uninstallSpecificApp("RadioStation 1.66", APK_RADIO_166, "radio|audio|station|streamer")).start();
                    } else if (which == 2) {
                        new Thread(() -> uninstallSpecificApp("VNPT ICS", APK_ICS, ICS_PACKAGE_NAME)).start();
                    }
                })
                .setNegativeButton("Đóng", null)
                .show();
    }

    private void showInstallSingleMenuDialog() {
        String[] options = {
                "1. Cài lẻ RadioStation 3.6 (" + APK_RADIO_36 + ")",
                "2. Cài lẻ RadioStation 1.66 (" + APK_RADIO_166 + ")",
                "3. Cài lẻ VNPT ICS (" + APK_ICS + ")"
        };
        new AlertDialog.Builder(this)
                .setTitle("CÀI ĐẶT LẺ ỨNG DỤNG (TỪ USB)")
                .setItems(options, (dialog, which) -> {
                    if (which == 0) {
                        new Thread(() -> {
                            setButtonsEnabled(false);
                            String usbDir = findUsbAppFolder();
                            if (installApkFromUsb(APK_RADIO_36, usbDir)) {
                                safeUnmountUsbAfterInstall(usbDir);
                            }
                            bringAutoSetupToFront();
                            setButtonsEnabled(true);
                        }).start();
                    } else if (which == 1) {
                        new Thread(() -> {
                            setButtonsEnabled(false);
                            String usbDir = findUsbAppFolder();
                            if (installApkFromUsb(APK_RADIO_166, usbDir)) {
                                safeUnmountUsbAfterInstall(usbDir);
                            }
                            bringAutoSetupToFront();
                            setButtonsEnabled(true);
                        }).start();
                    } else if (which == 2) {
                        new Thread(() -> {
                            setButtonsEnabled(false);
                            String usbDir = findUsbAppFolder();
                            if (installApkFromUsb(APK_ICS, usbDir)) {
                                safeUnmountUsbAfterInstall(usbDir);
                            }
                            bringAutoSetupToFront();
                            setButtonsEnabled(true);
                        }).start();
                    }
                })
                .setNegativeButton("Đóng", null)
                .show();
    }

    private void uninstallSpecificApp(String appLabel, String apkFileName, String fallbackRegex) {
        setButtonsEnabled(false);
        log("==================================================");
        log(">>> Đang gỡ cài đặt: " + appLabel + " <<<");

        String usbDir = findUsbAppFolder();
        String pkg = resolvePackageName(usbDir, apkFileName, fallbackRegex);

        if (!isSafePkgName(pkg)) {
            log("⚠ Không tìm thấy ứng dụng " + appLabel + " hợp lệ trên thiết bị!");
            setButtonsEnabled(true);
            return;
        }

        String res = runRootCommand("am force-stop " + pkg + " ; pm uninstall " + pkg + " 2>&1");
        if (res.contains("Success")) {
            if (APK_ICS.equals(apkFileName) || pkg.contains("ics_content_management") || pkg.contains("vnpt.smartcomm.radio")) {
                DeviceInfo.clearCachedIcsCode(this);
            }
            log("✔ ĐÃ GỠ CÀI ĐẶT " + appLabel.toUpperCase() + " (" + pkg + ") THÀNH CÔNG!");
        } else {
            log("❌ Kết quả: " + res);
        }
        setButtonsEnabled(true);
    }

    private void log(String message) {
        // Bắn từng dòng trạng thái qua cáp USB về màn hình .bat trên máy tính
        for (String line : message.split("\n")) {
            if (!line.trim().isEmpty()) {
                android.util.Log.i("SGL_LOG", line);
            }
        }
        mainHandler.post(() -> tvLog.append(message + "\n"));
    }

    private void setButtonsEnabled(boolean enabled) {
        final boolean effective = enabled && !systemKillSwitchActive;
        Runnable action = () -> {
            btnStage1NewBox.setEnabled(effective);
            if (btnSyncOldBox != null) btnSyncOldBox.setEnabled(effective);
            btnStage2Radio36.setEnabled(effective);
            btnStage2Radio166.setEnabled(effective);
            btnStage2Ics.setEnabled(effective);
            btnUtilInstall.setEnabled(effective);
            btnUtilUninstall.setEnabled(effective);
            btnUtilDateTime.setEnabled(effective);
            btnUtilSaveMk.setEnabled(effective);
            if (btnDisableWifi4G != null) btnDisableWifi4G.setEnabled(effective);
            btnUtilDeleteSelf.setEnabled(effective);
            if (btnSyncWifiAndDelete != null) btnSyncWifiAndDelete.setEnabled(effective);
        };
        if (Looper.myLooper() == Looper.getMainLooper()) {
            action.run();
        } else {
            mainHandler.post(action);
        }
    }

    // =========================================================================
    // QUY TRÌNH TỰ ĐỘNG TẮT WIFI 2.4G TRÊN MODULE 4G (192.168.8.1)
    // =========================================================================
    private void runDisableSmartWifi4G() {
        runDisableSmartWifi4G(null, null);
    }

    private void runDisableSmartWifi4G(Runnable onSuccess, Runnable onFailure) {
        wifiFlowRunning.set(true);
        setButtonsEnabled(false);
        log("==================================================");
        log(">>> BẮT ĐẦU QUY TRÌNH TỰ ĐỘNG TẮT WIFI MODULE 4G (192.168.8.1) <<<");
        log("[Bước 1/4] Đang kiểm tra kết nối tới trang quản trị " + SmartWifiHelper.DEFAULT_ROUTER_URL + " ...");

        boolean reachable = false;
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(SmartWifiHelper.DEFAULT_ROUTER_URL).openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(1500);
            conn.setReadTimeout(1500);
            conn.setRequestMethod("GET");
            int code = conn.getResponseCode();
            reachable = (code >= 200 && code < 500);
        } catch (Exception e) {
            log("   (Kiểm tra HTTP lỗi: " + e.getMessage() + ")");
        } finally {
            if (conn != null) {
                try { conn.disconnect(); } catch (Exception ignored) {}
            }
        }

        if (!reachable) {
            String pingRes = runRootCommand("ping -c 1 -W 2 192.168.8.1 >/dev/null 2>&1 && echo 'OK'");
            reachable = "OK".equals(pingRes);
        }

        if (!reachable) {
            log("❌ Không kết nối được tới mạch 4G (192.168.8.1)! Hãy kiểm tra module 4G đã cắm vào mạch chưa.");
            wifiFlowRunning.set(false);
            if (onFailure != null) {
                onFailure.run();
            } else {
                setButtonsEnabled(true);
            }
            return;
        }

        log("✔ Đã kết nối tới Smart Wifi System (192.168.8.1). Đang thử tắt Wi-Fi 2.4G nhanh qua API...");
        SmartWifiHelper.ApiResult apiRes = SmartWifiHelper.disableWifi24gViaApi(SmartWifiHelper.DEFAULT_ADMIN_PASSWORD);
        if (apiRes.isSuccess()) {
            if (apiRes.status == SmartWifiHelper.ApiStatus.ALREADY_DISABLED) {
                log("✔ [API nhanh] Wi-Fi 2.4G trên module 4G vốn đã tắt sẵn (không cần mở WebView).");
            } else {
                log("✔ [API nhanh] Đã tắt Wi-Fi 2.4G trực tiếp qua /protocol.csp thành công!");
            }
            log("🎉 ĐÃ XÁC NHẬN TẮT WIFI 2.4G TRÊN MODULE 4G (192.168.8.1) THÀNH CÔNG!");
            if (apiRes.status == SmartWifiHelper.ApiStatus.DISABLED_NOW) {
                log("ℹ Lưu ý: Module 4G sẽ tự khởi động lại mạng trong khoảng 10-15 giây.");
            }
            mainHandler.post(() -> {
                if (isFinishing() || isDestroyed()) {
                    wifiFlowRunning.set(false);
                    return;
                }
                if (onSuccess != null) {
                    onSuccess.run();
                } else {
                    wifiFlowRunning.set(false);
                    setButtonsEnabled(true);
                }
            });
            return;
        }
        log("ℹ API nhanh chưa áp dụng được (" + apiRes.detail + ") -> chuyển sang WebView tự động...");
        mainHandler.post(() -> showSmartWifiAutomationDialog(onSuccess, onFailure));
    }

    @android.annotation.SuppressLint("SetJavaScriptEnabled")
    private void showSmartWifiAutomationDialog(Runnable onSuccess, Runnable onFailure) {
        if (isFinishing() || isDestroyed()
                || getWindow() == null
                || getWindow().getDecorView() == null
                || getWindow().getDecorView().getWindowToken() == null) {
            wifiFlowRunning.set(false);
            if (onFailure != null) {
                onFailure.run();
            } else {
                setButtonsEnabled(true);
            }
            return;
        }

        LinearLayout container = new LinearLayout(this);
        container.setOrientation(LinearLayout.VERTICAL);
        container.setPadding(16, 12, 16, 12);
        container.setBackgroundColor(Color.parseColor("#1E1E1E"));

        TextView tvStepStatus = new TextView(this);
        tvStepStatus.setText("⏳ Đang mở trang Smart Wifi System (192.168.8.1)...");
        tvStepStatus.setTextColor(Color.parseColor("#00E676"));
        tvStepStatus.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        tvStepStatus.setPadding(8, 4, 8, 10);
        container.addView(tvStepStatus);

        WebView webView = new WebView(this);
        int webHeightPx = (int) TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP, 380, getResources().getDisplayMetrics());
        LinearLayout.LayoutParams webParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, webHeightPx);
        webView.setLayoutParams(webParams);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);

        cleanupSmartWifiDialog(-1);
        final int sessionId = ++wifiSessionSeq;
        final boolean[] finished = {false};
        final long startTimeMs = System.currentTimeMillis();
        final long[] saveClickedTimeMs = {0L};
        final SmartWifiHelper.StepStatus[] lastLoggedStatus = {SmartWifiHelper.StepStatus.WAITING};

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                String targetUrl = (request != null && request.getUrl() != null) ? request.getUrl().toString() : "";
                return !SmartWifiHelper.isAllowedRouterUrl(targetUrl);
            }

            @Override
            @SuppressWarnings("deprecation")
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return !SmartWifiHelper.isAllowedRouterUrl(url);
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request == null || !request.isForMainFrame()) {
                    return;
                }
                if (finished[0] || sessionId != wifiSessionSeq || isFinishing() || isDestroyed()) {
                    return;
                }
                if (saveClickedTimeMs[0] > 0L) {
                    log("ℹ Mất kết nối tạm sau khi bấm Save (modem có thể đang khởi động lại mạng) — vẫn chờ xác nhận lưu...");
                    return;
                }
                finished[0] = true;
                String desc = error != null ? (error.getErrorCode() + ": " + error.getDescription()) : "unknown";
                log("❌ Lỗi tải trang 192.168.8.1 (" + desc + ").");
                cleanupSmartWifiDialog(sessionId);
                wifiFlowRunning.set(false);
                if (onFailure != null) {
                    onFailure.run();
                } else {
                    setButtonsEnabled(true);
                }
            }
        });
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onJsAlert(WebView view, String url, String message, JsResult result) {
                result.confirm();
                return true;
            }

            @Override
            public boolean onJsConfirm(WebView view, String url, String message, JsResult result) {
                result.confirm();
                return true;
            }
        });
        container.addView(webView);

        AlertDialog dialog = new AlertDialog.Builder(this)
                .setTitle("TỰ ĐỘNG TẮT WIFI MODULE 4G (192.168.8.1)")
                .setView(container)
                .setCancelable(false)
                .setNegativeButton("Đóng / Dừng", (d, w) -> {
                    if (finished[0] || sessionId != wifiSessionSeq) return;
                    finished[0] = true;
                    cleanupSmartWifiDialog(sessionId);
                    wifiFlowRunning.set(false);
                    log("⚠ Đã đóng cửa sổ tự động tắt Wi-Fi 4G.");
                    if (onFailure != null) {
                        onFailure.run();
                    } else {
                        setButtonsEnabled(true);
                    }
                })
                .create();

        activeWifiDialog = dialog;
        activeWifiWebView = webView;
        if (isFinishing() || isDestroyed()) {
            cleanupSmartWifiDialog(sessionId);
            wifiFlowRunning.set(false);
            if (onFailure != null) {
                onFailure.run();
            } else {
                setButtonsEnabled(true);
            }
            return;
        }
        try {
            dialog.show();
        } catch (WindowManager.BadTokenException e) {
            cleanupSmartWifiDialog(sessionId);
            wifiFlowRunning.set(false);
            if (onFailure != null) {
                onFailure.run();
            } else {
                setButtonsEnabled(true);
            }
            return;
        }

        final String jsBeforeSave = SmartWifiHelper.buildAutomationJs(SmartWifiHelper.DEFAULT_ADMIN_PASSWORD, false);
        final String jsAfterSave = SmartWifiHelper.buildAutomationJs(SmartWifiHelper.DEFAULT_ADMIN_PASSWORD, true);

        // Bộ hẹn giờ tổng độc lập với callback evaluateJavascript để phòng JS/WebView treo
        Runnable timeoutGuard = () -> {
            if (finished[0] || sessionId != wifiSessionSeq || isFinishing() || isDestroyed()) {
                return;
            }
            finished[0] = true;
            log("⚠ Hết thời gian chờ (28 giây) khi tự động tắt Wi-Fi 4G. Vui lòng kiểm tra lại.");
            cleanupSmartWifiDialog(sessionId);
            wifiFlowRunning.set(false);
            if (onFailure != null) {
                onFailure.run();
            } else {
                setButtonsEnabled(true);
            }
        };
        activeWifiTimeoutGuard = timeoutGuard;
        mainHandler.postDelayed(timeoutGuard, 28000L);

        Runnable pollTask = new Runnable() {
            @Override
            public void run() {
                if (finished[0] || sessionId != wifiSessionSeq || isFinishing() || isDestroyed()) {
                    cleanupSmartWifiDialog(sessionId);
                    return;
                }

                long now = System.currentTimeMillis();
                long elapsed = now - startTimeMs;
                boolean saveWaitTimedOut = saveClickedTimeMs[0] > 0L && (now - saveClickedTimeMs[0] >= 10000L);
                if (elapsed > 28000L || saveWaitTimedOut) {
                    finished[0] = true;
                    if (saveWaitTimedOut) {
                        log("⚠ Chưa nhận xác nhận lưu từ module 4G (10 giây sau khi bấm Save) — giữ lại 00_AutoSetup để kiểm tra!");
                    } else {
                        log("⚠ Hết thời gian chờ (28 giây) khi tự động tắt Wi-Fi 4G. Vui lòng kiểm tra lại.");
                    }
                    cleanupSmartWifiDialog(sessionId);
                    wifiFlowRunning.set(false);
                    if (onFailure != null) {
                        onFailure.run();
                    } else {
                        setButtonsEnabled(true);
                    }
                    return;
                }

                WebView wv = activeWifiWebView;
                if (wv == null) {
                    finished[0] = true;
                    cleanupSmartWifiDialog(sessionId);
                    wifiFlowRunning.set(false);
                    if (onFailure != null) {
                        onFailure.run();
                    } else {
                        setButtonsEnabled(true);
                    }
                    return;
                }

                String currentUrl = wv.getUrl();
                if (!SmartWifiHelper.isAllowedRouterUrl(currentUrl)) {
                    mainHandler.postDelayed(this, 300);
                    return;
                }

                String automationJs = (saveClickedTimeMs[0] > 0L) ? jsAfterSave : jsBeforeSave;
                wv.evaluateJavascript(automationJs, rawResult -> {
                    if (finished[0] || sessionId != wifiSessionSeq || isFinishing() || isDestroyed()) {
                        return;
                    }
                    SmartWifiHelper.StepStatus status = SmartWifiHelper.parseStepStatus(rawResult);

                    if (status != SmartWifiHelper.StepStatus.WAITING && status != lastLoggedStatus[0]) {
                        lastLoggedStatus[0] = status;
                        switch (status) {
                            case LOGIN_SUBMITTED:
                                tvStepStatus.setText("[Bước 2/4] 🔑 Đã nhập mật khẩu admin và bấm Login...");
                                log("[Bước 2/4] 🔑 Đã tự động nhập mật khẩu admin và bấm Login...");
                                break;
                            case OPENING_WIFI_MENU:
                                tvStepStatus.setText("[Bước 3/4] 📂 Đang mở menu WiFi Settings...");
                                log("[Bước 3/4] 📂 Đang mở menu WiFi Settings...");
                                break;
                            case OPENING_24G_MENU:
                                tvStepStatus.setText("[Bước 3/4] 📂 Đang mở mục 2.4G WiFi Settings...");
                                log("   -> Đang mở mục 2.4G WiFi Settings...");
                                break;
                            case UNCHECKED_ENABLE_WIFI:
                                tvStepStatus.setText("[Bước 4/4] ✔ Đã bỏ tích 'Enable Wi-Fi', chuẩn bị bấm Save...");
                                log("   -> Đã bỏ tích 'Enable Wi-Fi' (Tắt sóng Wi-Fi 2.4G)...");
                                break;
                            case CLICKED_SAVE:
                                saveClickedTimeMs[0] = System.currentTimeMillis();
                                tvStepStatus.setText("[Bước 4/4] 💾 Đã bấm Save! Đang chờ xác nhận lưu từ module 4G...");
                                log("[Bước 4/4] 💾 Đã bấm Save! Đang đợi xác nhận 'Save successful' từ module 4G...");
                                break;
                            case ALREADY_DISABLED:
                                tvStepStatus.setText("[Hoàn tất] ✔ Wi-Fi 2.4G trên module 4G vốn đã tắt sẵn.");
                                log("✔ Wi-Fi 2.4G trên module 4G vốn đã tắt sẵn.");
                                break;
                            default:
                                break;
                        }
                    }

                    if (SmartWifiHelper.isTerminalSuccess(status)) {
                        completeSuccess(sessionId, finished, onSuccess);
                    } else if (!finished[0] && sessionId == wifiSessionSeq) {
                        mainHandler.postDelayed(this, 300);
                    }
                });
            }
        };

        activeWifiPollTask = pollTask;
        final Runnable startLoad = () -> {
            if (finished[0] || sessionId != wifiSessionSeq || isFinishing() || isDestroyed()) {
                return;
            }
            WebView wv = activeWifiWebView;
            if (wv == null) {
                finished[0] = true;
                cleanupSmartWifiDialog(sessionId);
                wifiFlowRunning.set(false);
                if (onFailure != null) {
                    onFailure.run();
                } else {
                    setButtonsEnabled(true);
                }
                return;
            }
            wv.loadUrl(SmartWifiHelper.DEFAULT_ROUTER_URL);
            mainHandler.postDelayed(pollTask, 250);
        };
        try {
            CookieManager cm = CookieManager.getInstance();
            cm.setAcceptCookie(true);
            cm.removeAllCookies(removed -> mainHandler.post(startLoad));
        } catch (Exception ignored) {
            startLoad.run();
        }
    }

    private void completeSuccess(int sessionId, boolean[] finished, Runnable onSuccess) {
        if (finished[0] || sessionId != wifiSessionSeq) return;
        finished[0] = true;
        if (activeWifiTimeoutGuard != null) {
            mainHandler.removeCallbacks(activeWifiTimeoutGuard);
            activeWifiTimeoutGuard = null;
        }
        if (activeWifiPollTask != null) {
            mainHandler.removeCallbacks(activeWifiPollTask);
            activeWifiPollTask = null;
        }
        log("🎉 ĐÃ XÁC NHẬN TẮT WIFI 2.4G TRÊN MODULE 4G (192.168.8.1) THÀNH CÔNG!");
        log("ℹ Lưu ý: Module 4G sẽ tự khởi động lại mạng trong khoảng 10-15 giây.");
        mainHandler.postDelayed(() -> {
            if (sessionId != wifiSessionSeq) {
                return;
            }
            cleanupSmartWifiDialog(sessionId);
            if (isFinishing() || isDestroyed()) {
                wifiFlowRunning.set(false);
                return;
            }
            if (onSuccess != null) {
                onSuccess.run();
            } else {
                wifiFlowRunning.set(false);
                setButtonsEnabled(true);
            }
        }, 200);
    }

    private void cleanupSmartWifiDialog(int sessionId) {
        if (sessionId >= 0 && sessionId != wifiSessionSeq) {
            return;
        }
        if (activeWifiTimeoutGuard != null) {
            mainHandler.removeCallbacks(activeWifiTimeoutGuard);
            activeWifiTimeoutGuard = null;
        }
        if (activeWifiPollTask != null) {
            mainHandler.removeCallbacks(activeWifiPollTask);
            activeWifiPollTask = null;
        }
        if (activeWifiDialog != null) {
            try {
                if (activeWifiDialog.isShowing()) {
                    activeWifiDialog.dismiss();
                }
            } catch (Exception ignored) {}
            activeWifiDialog = null;
        }
        if (activeWifiWebView != null) {
            try {
                activeWifiWebView.stopLoading();
                activeWifiWebView.loadUrl("about:blank");
                activeWifiWebView.destroy();
            } catch (Exception ignored) {}
            activeWifiWebView = null;
        }
    }

    @Override
    protected void onDestroy() {
        wifiSessionSeq++;
        wifiFlowRunning.set(false);
        cleanupSmartWifiDialog(-1);
        mainHandler.removeCallbacksAndMessages(null);
        super.onDestroy();
    }

    private String readFormattedMacAddress() {
        String mac = DeviceInfo.normalizeStrictMac12(DeviceInfo.getMac());
        if (!mac.isEmpty()) {
            return mac;
        }
        String rawMac = runRootCommand(
                "cat /sys/class/net/eth0/address 2>/dev/null; " +
                        "cat /sys/class/net/wlan0/address 2>/dev/null; " +
                        "cat /sys/class/net/eth1/address 2>/dev/null"
        );
        if (rawMac != null && !rawMac.isEmpty()) {
            for (String line : rawMac.split("\\r?\\n")) {
                String norm = DeviceInfo.normalizeStrictMac12(line);
                if (!norm.isEmpty()) return norm;
            }
        }
        return "";
    }

    private String runRootCommand(String command) {
        return runRootCommand(command, 60_000L);
    }

    private String runRootCommand(String command, long timeoutMs) {
        DeviceInfo.RootExecResult res = DeviceInfo.runRootCommandDetailed(command, timeoutMs);
        if (res.timedOut) {
            log("Cảnh báo: Lệnh Root quá thời gian chờ.");
        }
        return res.output;
    }

    private void bringAutoSetupToFront() {
        runRootCommand("am start --activity-single-top -n com.sgl.autosetup/.MainActivity >/dev/null 2>&1");
    }

    private String findUsbAppFolder() {
        String cmd = ApkInstallHelper.buildFindUsbAppFolderCommand(
                new String[]{ APK_ANYDESK, APK_RADIO_36, APK_RADIO_166, APK_ICS }
        );
        String found = runRootCommand(cmd);
        if (!ApkInstallHelper.isSafeUsbDir(found)) {
            if (found != null && !found.trim().isEmpty()) {
                log("⚠ Từ chối đường dẫn USB không an toàn: " + found);
            }
            return "";
        }
        return found.trim();
    }

    private void safeUnmountUsbAfterInstall(String usbDir) {
        safeUnmountUsbAfterInstall(usbDir, false);
    }

    private void safeUnmountUsbAfterInstall(String usbDir, boolean flushBeforeUnmount) {
        if (usbDir == null || usbDir.trim().isEmpty()) {
            return;
        }
        String rawOut = runRootCommand(ApkInstallHelper.buildSafeUnmountUsbCommand(usbDir, flushBeforeUnmount));
        ApkInstallHelper.UsbUnmountResult res = ApkInstallHelper.parseUsbUnmountResult(rawOut);
        if (res.status == ApkInstallHelper.UsbUnmountStatus.UNMOUNTED) {
            log("✅ ĐÃ NGẮT USB AN TOÀN (" + res.detail + ") — Có thể rút USB khỏi Box ngay!");
            runOnUiThread(() -> Toast.makeText(
                    MainActivity.this,
                    "Đã ngắt USB an toàn — Có thể rút USB",
                    Toast.LENGTH_LONG
            ).show());
        } else if (res.status == ApkInstallHelper.UsbUnmountStatus.REMOUNTED_RO) {
            log("🛡 ĐÃ KHÓA USB CHỈ ĐỌC (" + res.detail + ") — An toàn để rút USB!");
            runOnUiThread(() -> Toast.makeText(
                    MainActivity.this,
                    "Đã khóa USB chỉ đọc — An toàn để rút USB",
                    Toast.LENGTH_LONG
            ).show());
        } else if (res.status == ApkInstallHelper.UsbUnmountStatus.FAILED) {
            log("⚠ Chưa thể tự ngắt USB (" + res.detail + "). Vui lòng đợi 3 giây hoặc ngắt USB trong Cài đặt trước khi rút.");
        }
    }

    private String resolvePackageName(String usbDir, String apkFileName, String fallbackRegex) {
        if (APK_ICS.equals(apkFileName)) {
            String checkIcs = runRootCommand("pm list packages " + ICS_PACKAGE_NAME + " 2>/dev/null");
            if (!checkIcs.isEmpty()) return ICS_PACKAGE_NAME;
        }
        String qCheckSource = !usbDir.isEmpty() ? ApkInstallHelper.shDoubleQuote(usbDir + "/" + apkFileName) : "";
        String copyRes = !qCheckSource.isEmpty() ? runRootCommand(
                "if [ -f \"" + qCheckSource + "\" ]; then " +
                        "  cp \"" + qCheckSource + "\" /data/local/tmp/probe.apk && chmod 644 /data/local/tmp/probe.apk && echo 'COPIED'; " +
                        "fi"
        ) : "";
        if ("COPIED".equals(copyRes)) {
            try {
                PackageManager pm = getPackageManager();
                PackageInfo info = pm.getPackageArchiveInfo("/data/local/tmp/probe.apk", 0);
                runRootCommand("rm -f /data/local/tmp/probe.apk");
                if (info != null && info.packageName != null) {
                    return info.packageName;
                }
            } catch (Exception ignored) {
                runRootCommand("rm -f /data/local/tmp/probe.apk");
            }
        }
        String cmd = "pm list packages -3 2>/dev/null | cut -d':' -f2 | " +
                "grep -vE '^com\\.(sgl\\.autosetup|anydesk\\.)' | " +
                "grep -iE '" + fallbackRegex + "' | head -n 1";
        return runRootCommand(cmd);
    }

    private String getWebhookUrl(String usbDir) {
        String webhookUrl = Constants.WEBHOOK_URL;
        if (usbDir != null && !usbDir.isEmpty()) {
            String qSheetUrl = ApkInstallHelper.shDoubleQuote(usbDir + "/sheet_url.txt");
            String urlFromUsb = runRootCommand("if [ -f \"" + qSheetUrl + "\" ]; then head -n 1 \"" + qSheetUrl + "\" | tr -d '\\r\\n '; fi");
            if (urlFromUsb != null && !urlFromUsb.isEmpty()) {
                if (WebhookClient.isAllowedWebhookUrl(urlFromUsb)) {
                    webhookUrl = urlFromUsb.trim();
                } else {
                    log("⚠ Bỏ qua URL trong sheet_url.txt do không thuộc host allowlist hợp lệ.");
                }
            }
        }
        return webhookUrl;
    }

    private String findAnydeskConfDir() {
        String cmd =
                "for base in " +
                        "  /data_mirror/data_de/null/0/com.anydesk.anydeskandroid " +
                        "  /data_mirror/data_ce/null/0/com.anydesk.anydeskandroid " +
                        "  /data/user_de/0/com.anydesk.anydeskandroid " +
                        "  /data/user/0/com.anydesk.anydeskandroid " +
                        "  /data/data/com.anydesk.anydeskandroid; do " +
                        "  for sub in files/.anydesk files; do " +
                        "    d=\"$base/$sub\"; " +
                        "    if [ -f \"$d/system.conf\" ] || [ -f \"$d/service.conf\" ] || [ -f \"$d/user.conf\" ]; then " +
                        "      echo \"$d\"; exit 0; " +
                        "    fi; " +
                        "  done; " +
                        "done 2>/dev/null";
        return runRootCommand(cmd);
    }

    private String readAnydeskId() {
        return DeviceInfo.getAnydeskId();
    }

    private static String shSingleQuoteEscape(String value) {
        if (value == null) return "";
        return value.replace("'", "'\\''");
    }

    private static String xmlEscapeAttr(String value) {
        if (value == null) return "";
        return value
                .replace("&", "&amp;")
                .replace("<", "&lt;")
                .replace(">", "&gt;")
                .replace("\"", "&quot;")
                .replace("'", "&apos;");
    }

    private void autoLoginRadioStation(String radioPkg, String user, String pass) {
        if (radioPkg == null || radioPkg.isEmpty() || !radioPkg.matches("^[a-zA-Z0-9_.]+$")) {
            radioPkg = "vn.phitn.app.radiostation";
        }
        String safePass = shSingleQuoteEscape(pass);
        String safeUser = shSingleQuoteEscape(xmlEscapeAttr(user));
        String loginCmd =
                "PASS_MD5=$(printf '%s' '" + safePass + "' | md5sum | cut -d' ' -f1) ; " +
                "for pkg in " + radioPkg + " vn.phitn.app.radiostation com.radiostation; do " +
                "  am force-stop $pkg 2>/dev/null ; " +
                "  for base in /data_mirror/data_ce/null/0/$pkg /data/user/0/$pkg /data/data/$pkg; do " +
                "    if [ -d \"$base\" ]; then " +
                "      mkdir -p \"$base/shared_prefs\" 2>/dev/null ; " +
                "      printf '<?xml version=\"1.0\" encoding=\"utf-8\" standalone=\"yes\" ?>\\n<map>\\n    <string name=\"user_info\">{&quot;username&quot;:&quot;%s&quot;,&quot;password&quot;:&quot;%s&quot;}</string>\\n</map>\\n' '" + safeUser + "' \"$PASS_MD5\" > \"$base/shared_prefs/${pkg}_preferences.xml\" ; " +
                "      OWNER=$(stat -c '%u:%g' \"$base\" 2>/dev/null) ; " +
                "      if [ -n \"$OWNER\" ]; then chown -R $OWNER \"$base/shared_prefs\" 2>/dev/null; fi ; " +
                "      chmod 660 \"$base/shared_prefs/\"*.xml 2>/dev/null ; " +
                "    fi ; " +
                "  done ; " +
                "done ; " +
                "monkey -p " + radioPkg + " -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1 || " +
                "monkey -p vn.phitn.app.radiostation -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1";
        runRootCommand(loginCmd);
    }

    private void waitForAudioAndExit() {
        for (int i = 1; i <= 10; i++) {
            try { Thread.sleep(1000); } catch (InterruptedException ignored) {}
            if (i >= 5) {
                String audioActive = runRootCommand(
                        "if dumpsys audio 2>/dev/null | grep -qiE 'state:started|PLAYER_STATE_STARTED'; then echo 'PLAYING'; fi"
                );
                if ("PLAYING".equals(audioActive) || i >= 6) {
                    break;
                }
            }
        }
        runRootCommand("input keyevent 3");
    }

    private void saveAnydeskTemplateToUsb() {
        setButtonsEnabled(false);
        log("--------------------------------------------------");
        log("⏳ Đang trích xuất cấu hình mật khẩu AnyDesk vào USB...");

        String usbDir = findUsbAppFolder();
        if (usbDir.isEmpty()) {
            log("❌ Không tìm thấy thư mục bộ cài trên USB!");
            setButtonsEnabled(true);
            return;
        }

        String confDir = findAnydeskConfDir();
        if (confDir.isEmpty()) {
            log("❌ Không tìm thấy thư mục .anydesk! Hãy mở AnyDesk lên trước rồi thử lại.");
            setButtonsEnabled(true);
            return;
        }

        runRootCommand("sync");
        runRootCommand("am force-stop com.anydesk.anydeskandroid");
        try { Thread.sleep(800); } catch (InterruptedException ignored) {}

        String qUsbDir = ApkInstallHelper.shDoubleQuote(usbDir);
        String saveCmd =
                "rm -rf \"" + qUsbDir + "/anydesk_config\" ; " +
                        "mkdir -p \"" + qUsbDir + "/anydesk_config/shared_prefs\" ; " +
                        "for base in " +
                        "  /data_mirror/data_de/null/0/com.anydesk.anydeskandroid " +
                        "  /data_mirror/data_ce/null/0/com.anydesk.anydeskandroid " +
                        "  /data/user_de/0/com.anydesk.anydeskandroid " +
                        "  /data/user/0/com.anydesk.anydeskandroid " +
                        "  /data/data/com.anydesk.anydeskandroid; do " +
                        "  d=\"$base/files/.anydesk\"; " +
                        "  if [ -d \"$d\" ]; then " +
                        "    for f in service.conf system.conf user.conf; do " +
                        "      if [ -s \"$d/$f\" ] && [ ! -s \"" + qUsbDir + "/anydesk_config/$f\" ]; then " +
                        "        grep -vE '^ad\\.anynet\\.(id|cert|pkey|alias|register)' \"$d/$f\" > \"" + qUsbDir + "/anydesk_config/$f\" 2>/dev/null || true ; " +
                        "      fi ; " +
                        "    done ; " +
                        "  fi ; " +
                        "  if [ -d \"$base/shared_prefs\" ]; then " +
                        "    cp -f \"$base/shared_prefs/\"*.xml \"" + qUsbDir + "/anydesk_config/shared_prefs/\" 2>/dev/null || true ; " +
                        "  fi ; " +
                        "done ; " +
                        "sync";
        runRootCommand(saveCmd);

        String verifyFiles = runRootCommand("ls -la \"" + qUsbDir + "/anydesk_config/\" 2>&1");
        log("✔ ĐÃ LƯU MẪU MẬT KHẨU ANYDESK VÀO USB:\n" + verifyFiles);
        safeUnmountUsbAfterInstall(usbDir, true);
        runRootCommand("monkey -p com.anydesk.anydeskandroid -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1");
        try { Thread.sleep(1500); } catch (InterruptedException ignored) {}
        bringAutoSetupToFront();
        setButtonsEnabled(true);
    }
}