package com.sgl.autosetup;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.locks.ReentrantLock;

public class AgentService extends Service {

    private static final String PREFS_NAME = "sgl_agent_prefs";
    private static final String KEY_CURRENT_TASK = "current_task";
    private static final String KEY_PENDING_COMPLETE_TASK_ID = "pending_complete_task_id";
    private static final String KEY_PENDING_COMPLETE_RESULT = "pending_complete_result";
    private static final String KEY_PENDING_COMPLETE_SUCCESS = "pending_complete_success";
    private static final long KILL_SWITCH_RECHECK_INTERVAL_NS = 3_000_000_000L;

    private enum FlushStatus {
        READY,
        RETRY_LATER,
        SYSTEM_DISABLED
    }

    private volatile boolean isRunning = false;
    private volatile boolean systemPaused = false;
    private volatile boolean initialSyncDone = false;
    private volatile String lastSyncedAnydeskId = "";
    private volatile String lastSyncedSoftware = "";
    private volatile String lastSyncedMacIcs = "";
    private volatile long lastHeartbeatMs = 0L;
    private final ReentrantLock syncLock = new ReentrantLock();
    private Thread pollingThread;
    private WebhookClient webhookClient;
    private TaskExecutor taskExecutor;

    @Override
    public void onCreate() {
        super.onCreate();
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        if (!prefs.contains(KEY_CURRENT_TASK)) {
            prefs.edit().putString(KEY_CURRENT_TASK, "idle").apply();
        }
        webhookClient = new WebhookClient(Constants.WEBHOOK_URL);
        taskExecutor = new TaskExecutor();
        createNotificationChannel();
        ensureBackgroundKeepAlive();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        startForeground(Constants.NOTIFICATION_ID, buildNotification("SGL Agent đang chạy nền..."));

        if (!isRunning || pollingThread == null || !pollingThread.isAlive()) {
            isRunning = true;
            pollingThread = new Thread(this::pollingLoop, "SGL-Agent-Polling");
            pollingThread.start();
            Log.i(Constants.TAG, "AgentService started successfully.");
        } else if (System.currentTimeMillis() - lastHeartbeatMs >= 4 * 60 * 1000L) {
            new Thread(() -> {
                try {
                    performHeartbeatAndTaskCheck();
                } catch (Exception ignored) {}
            }, "SGL-Agent-WakePing").start();
        }

        return START_STICKY;
    }

    @Override
    public void onTimeout(int startId, int fgsType) {
        Log.w(Constants.TAG, "ForegroundService timeout reached (fgsType=" + fgsType + "), stopping cleanly.");
        isRunning = false;
        stopSelf(startId);
    }

    private void ensureBackgroundKeepAlive() {
        new Thread(() -> {
            try {
                String pkg = getPackageName();
                String cmd =
                        "dumpsys deviceidle whitelist +" + pkg + " >/dev/null 2>&1 ; " +
                        "cmd appops set " + pkg + " RUN_IN_BACKGROUND allow >/dev/null 2>&1 ; " +
                        "cmd appops set " + pkg + " RUN_ANY_IN_BACKGROUND allow >/dev/null 2>&1 ; " +
                        "if [ ! -f /data/local/tmp/sgl_agent_wd.pid ] || ! kill -0 $(cat /data/local/tmp/sgl_agent_wd.pid 2>/dev/null) 2>/dev/null; then " +
                        "  nohup sh -c 'echo $$ > /data/local/tmp/sgl_agent_wd.pid; c=0; while true; do sleep 180; c=$((c+1)); if ! pidof " + pkg + " >/dev/null 2>&1 || [ $((c % 5)) -eq 0 ]; then am start-foreground-service -n " + pkg + "/.AgentService >/dev/null 2>&1 || am startservice -n " + pkg + "/.AgentService >/dev/null 2>&1; fi; done' >/dev/null 2>&1 & " +
                        "fi";
                DeviceInfo.runRootCommand(cmd);
            } catch (Exception ignored) {}
        }, "SGL-KeepAlive-Init").start();
    }

    @Override
    public void onDestroy() {
        isRunning = false;
        if (pollingThread != null) {
            pollingThread.interrupt();
        }
        Log.i(Constants.TAG, "AgentService stopped.");
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void pollingLoop() {
        // Đợi 3 giây ở lần khởi chạy đầu tiên để MainActivity (nếu đang mở) xin quyền Root trước, tránh trùng hộp thoại Superuser
        try {
            Thread.sleep(3000);
        } catch (InterruptedException ignored) {}

        while (isRunning) {
            try {
                performHeartbeatAndTaskCheck();
            } catch (Exception e) {
                Log.e(Constants.TAG, "Error in polling loop: " + e.getMessage(), e);
            }

            try {
                // Thêm độ lệch ngẫu nhiên (Jitter 0 - 45 giây) để hàng nghìn Box không gửi cùng 1 giây khi có điện lại
                long jitterMs = (long) (Math.random() * 45000L);
                Thread.sleep(Constants.POLL_INTERVAL_MS + jitterMs);
            } catch (InterruptedException e) {
                Log.i(Constants.TAG, "Polling loop interrupted.");
                break;
            }
        }
    }

    private void performHeartbeatAndTaskCheck() {
        if (!syncLock.tryLock()) {
            Log.d(Constants.TAG, "Heartbeat/task check already in progress, skipping overlapping run.");
            return;
        }
        try {
            performHeartbeatAndTaskCheckInternal();
        } finally {
            syncLock.unlock();
        }
    }

    private void performHeartbeatAndTaskCheckInternal() {
        // Nếu hệ thống đang bị ngắt Phích cắm, chỉ kiểm tra trạng thái nhẹ để tự thức dậy khi Quản trị viên bật lại
        if (systemPaused) {
            WebhookClient.SystemStatusResult st = webhookClient.checkSystemStatus();
            if (!st.reachable || st.killSwitchEnabled || !st.systemEnabled) {
                Log.i(Constants.TAG, "System kill switch active — AgentService remains paused.");
                updateNotification("⏸ SGL Agent tạm ngưng (Hệ thống đang tắt)");
                return;
            }
            systemPaused = false;
            Log.i(Constants.TAG, "System re-enabled — AgentService resuming normal operations.");
            updateNotification("SGL Agent đang chạy nền...");
        }

        String mac = DeviceInfo.getMac();
        String anydeskId = readAnydeskId();

        // Ở lần kết nối đầu tiên, nếu chưa đọc được AnyDesk ID (do đang chờ bấm cấp quyền Root hoặc AnyDesk đang khởi tạo),
        // tự động thử lại tối đa 6 lần (mỗi lần cách nhau 2.5 giây) để đảm bảo gửi kèm cả MAC + AnyDesk ID ngay lần đầu!
        if (!initialSyncDone && (anydeskId == null || anydeskId.isEmpty())) {
            for (int retry = 0; retry < 6 && isRunning; retry++) {
                try {
                    Thread.sleep(2500);
                } catch (InterruptedException e) {
                    break;
                }
                anydeskId = readAnydeskId();
                if (mac == null || mac.isEmpty() || "UNKNOWN".equals(mac)) {
                    mac = DeviceInfo.getMac();
                }
                if (anydeskId != null && !anydeskId.isEmpty()) {
                    break;
                }
            }
        }

        long ramMb = DeviceInfo.getRamMb(this);
        long storageMb = DeviceInfo.getStorageMb();
        String appVersion = DeviceInfo.getAppVersion(this);
        String ip = DeviceInfo.getIpAddress();
        String software = DeviceInfo.detectInstalledSoftware(this);
        String macIcs = "VNPT ICS".equals(software) ? DeviceInfo.extractIcsMacIfPresent(this) : "";

        // Ngay lần đầu tiên gửi tín hiệu (hoặc khi phát hiện AnyDesk / phần mềm / Mã ICS mới),
        // gọi đồng bộ đầy đủ (register_device) nếu chưa đồng bộ gần đây để tránh trùng lặp với MainActivity.
        if (mac != null && !mac.isEmpty() && !"UNKNOWN".equals(mac)) {
            boolean adChanged = !anydeskId.isEmpty() && !anydeskId.equals(lastSyncedAnydeskId);
            boolean softChanged = !software.isEmpty() && !software.equals(lastSyncedSoftware);
            boolean icsChanged = !macIcs.isEmpty() && !macIcs.equals(lastSyncedMacIcs);

            if (!initialSyncDone || adChanged || softChanged || icsChanged) {
                if (DeviceInfo.isRecentlySynced(this, anydeskId, software, macIcs, 60_000L)) {
                    initialSyncDone = true;
                    if (!anydeskId.isEmpty()) lastSyncedAnydeskId = anydeskId;
                    if (!software.isEmpty()) lastSyncedSoftware = software;
                    if (!macIcs.isEmpty()) lastSyncedMacIcs = macIcs;
                } else {
                    try {
                        WebhookClient.SyncBoxResult syncRes = webhookClient.syncOldBoxByAnydesk(
                                mac, anydeskId, software, macIcs, appVersion, storageMb, ramMb, ip
                        );
                        if (syncRes != null && syncRes.systemDisabled) {
                            systemPaused = true;
                            Log.w(Constants.TAG, "System disabled during sync: " + syncRes.message);
                            updateNotification("⏸ SGL Agent tạm ngưng (Hệ thống đang tắt)");
                            return;
                        }
                        if (syncRes != null && syncRes.success) {
                            initialSyncDone = true;
                            if (!anydeskId.isEmpty()) lastSyncedAnydeskId = anydeskId;
                            if (!software.isEmpty()) lastSyncedSoftware = software;
                            if (!macIcs.isEmpty()) lastSyncedMacIcs = macIcs;
                            DeviceInfo.markSynced(this, anydeskId, software, macIcs);
                        }
                    } catch (Exception e) {
                        Log.w(Constants.TAG, "Initial syncOldBoxByAnydesk warning: " + e.getMessage());
                    }
                }
            }
        }

        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        FlushStatus flushStatus = flushPendingTaskCompletion(mac, prefs);
        if (flushStatus == FlushStatus.SYSTEM_DISABLED) {
            return;
        }
        String currentTask = prefs.getString(KEY_CURRENT_TASK, "idle");

        Log.d(Constants.TAG, "Sending heartbeat for MAC: " + mac + ", AnyDesk: " + anydeskId + ", soft: " + software);
        lastHeartbeatMs = System.currentTimeMillis();
        WebhookClient.HeartbeatResult hbRes = webhookClient.heartbeatDetailed(
                mac, anydeskId, ramMb, storageMb, currentTask, appVersion, ip, software, macIcs
        );
        if (hbRes != null && hbRes.systemDisabled) {
            systemPaused = true;
            Log.w(Constants.TAG, "System kill switch triggered on heartbeat: " + hbRes.message);
            updateNotification("⏸ SGL Agent tạm ngưng (Hệ thống đang tắt)");
            return;
        }
        String pendingTaskJson = hbRes != null ? hbRes.pendingTaskJson : null;

        if (flushStatus == FlushStatus.READY && pendingTaskJson != null && !pendingTaskJson.isEmpty() && "idle".equals(currentTask)) {
            try {
                JSONObject taskObj = new JSONObject(pendingTaskJson);
                String taskId = taskObj.getString("task_id");
                String templateName = taskObj.optString("template_name", "unnamed");
                String stepsJson = taskObj.optString("steps_json", "[]");

                Log.i(Constants.TAG, "Received pending task: " + taskId + " (" + templateName + ")");

                // Try to claim task
                WebhookClient.ClaimTaskResult claimRes = webhookClient.claimTaskDetailed(mac, taskId);
                if (claimRes.systemDisabled) {
                    systemPaused = true;
                    Log.w(Constants.TAG, "System kill switch triggered on claim_task: " + claimRes.message);
                    updateNotification("⏸ SGL Agent tạm ngưng (Hệ thống đang tắt)");
                    return;
                }
                if (claimRes.claimed) {
                    Log.i(Constants.TAG, "Claimed task " + taskId + " successfully. Starting execution...");
                    if (!prefs.edit().putString(KEY_CURRENT_TASK, taskId).commit()) {
                        Log.w(Constants.TAG, "Failed to persist current_task=" + taskId + " before execution.");
                    }
                    updateNotification("Đang chạy nhiệm vụ: " + templateName);

                    final long[] lastKillCheckNs = {0L};
                    final String[] cancelReason = {""};
                    TaskExecutor.CancellationCheck cancelCheck = new TaskExecutor.CancellationCheck() {
                        @Override
                        public boolean isCancelled() {
                            if (!isRunning) {
                                cancelReason[0] = "AgentService stopping";
                                return true;
                            }
                            if (systemPaused) {
                                cancelReason[0] = "System kill switch active";
                                return true;
                            }
                            long nowNs = System.nanoTime();
                            if (lastKillCheckNs[0] == 0L || (nowNs - lastKillCheckNs[0]) >= KILL_SWITCH_RECHECK_INTERVAL_NS) {
                                lastKillCheckNs[0] = nowNs;
                                WebhookClient.SystemStatusResult st = webhookClient.checkSystemStatus();
                                if (st != null && (st.killSwitchEnabled || (st.reachable && !st.systemEnabled))) {
                                    systemPaused = true;
                                    cancelReason[0] = (st.message != null && !st.message.trim().isEmpty())
                                            ? st.message.trim()
                                            : "Hệ thống đang tạm ngưng hoạt động.";
                                    updateNotification("⏸ SGL Agent tạm ngưng (Hệ thống đang tắt)");
                                    return true;
                                }
                            }
                            return false;
                        }

                        @Override
                        public String getCancelReason() {
                            return cancelReason[0];
                        }
                    };

                    TaskExecutor.ExecutionResult execRes = taskExecutor.execute(
                            this, taskId, templateName, stepsJson, mac, webhookClient, cancelCheck
                    );
                    Log.i(Constants.TAG, "Task execution finished. Success: " + execRes.success);
                    String reportText = execRes.result != null ? execRes.result : execRes.error;
                    if (reportText == null) reportText = "";

                    // Lưu bền kết quả trước khi gọi complete_task để retry nếu rớt mạng 4G
                    boolean savedPending = prefs.edit()
                            .putString(KEY_PENDING_COMPLETE_TASK_ID, taskId)
                            .putString(KEY_PENDING_COMPLETE_RESULT, reportText)
                            .putBoolean(KEY_PENDING_COMPLETE_SUCCESS, execRes.success)
                            .commit();
                    if (!savedPending) {
                        Log.w(Constants.TAG, "Failed to persist pending complete_task for " + taskId);
                    }

                    WebhookClient.CompleteTaskResult compRes = webhookClient.completeTaskDetailed(
                            mac, taskId, reportText, execRes.success
                    );
                    if (compRes.systemDisabled) {
                        systemPaused = true;
                        Log.w(Constants.TAG, "System kill switch triggered on complete_task: " + compRes.message);
                        updateNotification("⏸ SGL Agent tạm ngưng (Hệ thống đang tắt)");
                    } else if (compRes.success || compRes.terminalRejection) {
                        if (compRes.terminalRejection) {
                            Log.w(Constants.TAG, "complete_task terminally rejected for " + taskId + " (" + compRes.errorCode + ": " + compRes.message + "); clearing pending flag.");
                        }
                        clearPendingCompletionAndIdle(prefs);
                        updateNotification("SGL Agent đang chạy nền...");
                    } else {
                        Log.w(Constants.TAG, "complete_task not acknowledged yet (" + compRes.message + "); will retry on next poll without blocking heartbeat.");
                        updateNotification("Chờ gửi lại báo cáo nhiệm vụ: " + taskId);
                    }
                } else {
                    Log.w(Constants.TAG, "Could not claim task " + taskId + " (already claimed or cancelled)");
                }
            } catch (Exception e) {
                Log.e(Constants.TAG, "Failed to parse/process pending task: " + e.getMessage(), e);
            }
        }
    }

    private FlushStatus flushPendingTaskCompletion(String mac, SharedPreferences prefs) {
        String pendingId = prefs.getString(KEY_PENDING_COMPLETE_TASK_ID, "");
        String currentTask = prefs.getString(KEY_CURRENT_TASK, "idle");

        // Nếu tiến trình từng bị kill đột ngột khi đang thực thi task (chưa kịp lưu kết quả)
        if (pendingId.isEmpty() && currentTask != null && !currentTask.isEmpty() && !"idle".equals(currentTask)) {
            pendingId = currentTask;
            boolean savedRestartErr = prefs.edit()
                    .putString(KEY_PENDING_COMPLETE_TASK_ID, pendingId)
                    .putString(KEY_PENDING_COMPLETE_RESULT, "ERROR: Agent process restarted while executing task " + pendingId)
                    .putBoolean(KEY_PENDING_COMPLETE_SUCCESS, false)
                    .commit();
            if (!savedRestartErr) {
                Log.w(Constants.TAG, "Failed to persist restart recovery record for " + pendingId);
            }
        }

        if (pendingId.isEmpty()) {
            return FlushStatus.READY;
        }
        String pResult = prefs.getString(KEY_PENDING_COMPLETE_RESULT, "");
        boolean pSuccess = prefs.getBoolean(KEY_PENDING_COMPLETE_SUCCESS, false);
        WebhookClient.CompleteTaskResult res = webhookClient.completeTaskDetailed(mac, pendingId, pResult, pSuccess);
        if (res.systemDisabled) {
            systemPaused = true;
            Log.w(Constants.TAG, "System kill switch active during pending complete_task flush: " + res.message);
            updateNotification("⏸ SGL Agent tạm ngưng (Hệ thống đang tắt)");
            return FlushStatus.SYSTEM_DISABLED;
        }
        if (res.success || res.terminalRejection) {
            if (res.terminalRejection) {
                Log.w(Constants.TAG, "Pending complete_task for " + pendingId + " terminally rejected (" + res.errorCode + ": " + res.message + "); clearing to avoid blocking agent.");
            } else {
                Log.i(Constants.TAG, "Flushed pending complete_task for " + pendingId);
            }
            clearPendingCompletionAndIdle(prefs);
            updateNotification("SGL Agent đang chạy nền...");
            return FlushStatus.READY;
        }
        Log.w(Constants.TAG, "Pending complete_task for " + pendingId + " still unacknowledged (" + res.message + "); keeping heartbeat alive.");
        return FlushStatus.RETRY_LATER;
    }

    private void clearPendingCompletionAndIdle(SharedPreferences prefs) {
        if (!prefs.edit()
                .remove(KEY_PENDING_COMPLETE_TASK_ID)
                .remove(KEY_PENDING_COMPLETE_RESULT)
                .remove(KEY_PENDING_COMPLETE_SUCCESS)
                .putString(KEY_CURRENT_TASK, "idle")
                .commit()) {
            Log.w(Constants.TAG, "Failed to clear pending completion state.");
        }
    }

    private String readAnydeskId() {
        return DeviceInfo.getAnydeskId();
    }

    private void createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                    Constants.NOTIFICATION_CHANNEL_ID,
                    "SGL AutoSetup Agent Service",
                    NotificationManager.IMPORTANCE_LOW
            );
            channel.setDescription("Dịch vụ đồng bộ nhiệm vụ từ xa");
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager != null) {
                manager.createNotificationChannel(channel);
            }
        }
    }

    @SuppressWarnings("deprecation")
    private Notification buildNotification(String contentText) {
        Notification.Builder builder = (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O)
                ? new Notification.Builder(this, Constants.NOTIFICATION_CHANNEL_ID)
                : new Notification.Builder(this);
        return builder
                .setContentTitle("SGL Truyền Thanh Agent")
                .setContentText(contentText)
                .setSmallIcon(android.R.drawable.ic_dialog_info)
                .setPriority(Notification.PRIORITY_LOW)
                .setOngoing(true)
                .build();
    }

    private void updateNotification(String contentText) {
        NotificationManager manager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager != null) {
            manager.notify(Constants.NOTIFICATION_ID, buildNotification(contentText));
        }
    }
}
