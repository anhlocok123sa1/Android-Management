package com.sgl.autosetup;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.AccessibilityServiceInfo;
import android.accessibilityservice.GestureDescription;
import android.content.Intent;
import android.graphics.Path;
import android.graphics.Rect;
import android.os.Build;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * AccessibilityService gọn nhẹ phục vụ tự động đọc UI và bấm nút VNPT ICS trực tiếp trong RAM
 * (nhanh hơn nhiều so với gọi tiến trình JVM `uiautomator dump` và `input tap`).
 * Tự động nối thêm và gỡ sạch khỏi `enabled_accessibility_services` mà không đụng dịch vụ khác (AnyDesk).
 */
public class SglUiAccessService extends AccessibilityService {

    public static final String SERVICE_COMPONENT = "com.sgl.autosetup/com.sgl.autosetup.SglUiAccessService";
    static final String SERVICE_COMPONENT_SHORT = "com.sgl.autosetup/.SglUiAccessService";

    private static final int MAX_TREE_DEPTH = 32;
    private static final int MAX_TREE_NODES = 512;

    private static volatile SglUiAccessService activeInstance;
    private static final Object CONNECT_LOCK = new Object();
    private static final Object UI_CHANGE_LOCK = new Object();
    private static long uiChangeSeq = 0L;
    private static volatile long eventCount = 0L;
    private static volatile String lastEventPkg = "";
    private static volatile String lastCaptureDiag = "";
    private static volatile String cachedEventPkg = "";
    private static volatile List<IcsUiAutomator.UiNode> cachedEventNodes = Collections.emptyList();

    @Override
    protected void onServiceConnected() {
        super.onServiceConnected();
        try {
            AccessibilityServiceInfo info = getServiceInfo();
            if (info != null) {
                info.eventTypes = AccessibilityEvent.TYPES_ALL_MASK;
                info.feedbackType = AccessibilityServiceInfo.FEEDBACK_ALL_MASK;
                info.flags |= AccessibilityServiceInfo.DEFAULT
                        | AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS
                        | AccessibilityServiceInfo.FLAG_RETRIEVE_INTERACTIVE_WINDOWS
                        | AccessibilityServiceInfo.FLAG_INCLUDE_NOT_IMPORTANT_VIEWS;
                setServiceInfo(info);
            }
        } catch (Exception ignored) {}
        activeInstance = this;
        synchronized (CONNECT_LOCK) {
            CONNECT_LOCK.notifyAll();
        }
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {
        eventCount++;
        if (event != null) {
            String evPkg = charSeqToString(event.getPackageName());
            if (!evPkg.isEmpty()) {
                lastEventPkg = evPkg;
            }
            if ("com.app.ics_content_management".equals(evPkg) || "vnpt.smartcomm.radio".equals(evPkg)) {
                AccessibilityNodeInfo cur = null;
                try {
                    cur = event.getSource();
                    if (cur != null) {
                        for (int hop = 0; hop < 16; hop++) {
                            AccessibilityNodeInfo parent = cur.getParent();
                            if (parent == null) break;
                            safeRecycle(cur);
                            cur = parent;
                        }
                        safeRefresh(cur);
                        List<IcsUiAutomator.UiNode> list = new ArrayList<>();
                        collectNodes(cur, list, 0);
                        if (!list.isEmpty()) {
                            int newMeaningful = countMeaningfulNodes(list);
                            List<IcsUiAutomator.UiNode> prev = cachedEventNodes;
                            if (!evPkg.equals(cachedEventPkg)
                                    || newMeaningful >= countMeaningfulNodes(prev)
                                    || event.getEventType() == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) {
                                cachedEventPkg = evPkg;
                                cachedEventNodes = list;
                            }
                        }
                    }
                } catch (Exception ignored) {
                } finally {
                    safeRecycle(cur);
                }
            }
        }
        synchronized (UI_CHANGE_LOCK) {
            uiChangeSeq++;
            UI_CHANGE_LOCK.notifyAll();
        }
    }

    @Override
    public void onInterrupt() {
        // Không cần xử lý riêng
    }

    @Override
    public boolean onUnbind(Intent intent) {
        if (activeInstance == this) {
            activeInstance = null;
        }
        clearCachedEventNodes();
        return super.onUnbind(intent);
    }

    @Override
    public void onDestroy() {
        if (activeInstance == this) {
            activeInstance = null;
        }
        clearCachedEventNodes();
        super.onDestroy();
    }

    public static void clearCachedEventNodes() {
        cachedEventPkg = "";
        cachedEventNodes = Collections.emptyList();
    }

    public static String getLastCaptureDiag() {
        return lastCaptureDiag;
    }

    public static boolean isConnected() {
        return activeInstance != null;
    }

    public static long currentUiSeq() {
        synchronized (UI_CHANGE_LOCK) {
            return uiChangeSeq;
        }
    }

    public static void waitForUiChange(long sinceSeq, long maxWaitMs) {
        if (maxWaitMs <= 0L) return;
        long deadlineNs = System.nanoTime() + maxWaitMs * 1_000_000L;
        synchronized (UI_CHANGE_LOCK) {
            while (uiChangeSeq == sinceSeq) {
                long remainNs = deadlineNs - System.nanoTime();
                if (remainNs <= 0L) break;
                try {
                    UI_CHANGE_LOCK.wait(Math.max(1L, remainNs / 1_000_000L));
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    break;
                }
            }
        }
    }

    static String mergeAccessibilityService(String currentServices, String componentToAdd) {
        Set<String> items = new LinkedHashSet<>();
        boolean alreadyHasTarget = false;
        if (currentServices != null) {
            String trimmedAll = currentServices.trim();
            if (!trimmedAll.isEmpty() && !"null".equalsIgnoreCase(trimmedAll)) {
                for (String raw : trimmedAll.split(":")) {
                    String entry = raw.trim();
                    if (entry.isEmpty() || "null".equalsIgnoreCase(entry)) continue;
                    if (isEquivalentService(entry, componentToAdd)) {
                        alreadyHasTarget = true;
                    }
                    items.add(entry);
                }
            }
        }
        if (!alreadyHasTarget && componentToAdd != null && !componentToAdd.trim().isEmpty()) {
            items.add(componentToAdd.trim());
        }
        return joinColon(items);
    }

    static String removeAccessibilityService(String currentServices, String componentToRemove) {
        Set<String> items = new LinkedHashSet<>();
        if (currentServices != null) {
            String trimmedAll = currentServices.trim();
            if (!trimmedAll.isEmpty() && !"null".equalsIgnoreCase(trimmedAll)) {
                for (String raw : trimmedAll.split(":")) {
                    String entry = raw.trim();
                    if (entry.isEmpty() || "null".equalsIgnoreCase(entry)) continue;
                    if (isEquivalentService(entry, componentToRemove)) continue;
                    items.add(entry);
                }
            }
        }
        return joinColon(items);
    }

    private static boolean isEquivalentService(String entry, String target) {
        if (entry == null || entry.isEmpty()) return false;
        if (target != null && entry.equals(target.trim())) return true;
        return SERVICE_COMPONENT.equals(entry) || SERVICE_COMPONENT_SHORT.equals(entry);
    }

    private static String joinColon(Set<String> items) {
        StringBuilder sb = new StringBuilder();
        for (String item : items) {
            if (sb.length() > 0) sb.append(':');
            sb.append(item);
        }
        return sb.toString();
    }

    private static String shSingleQuoteEscape(String s) {
        return s == null ? "" : s.replace("'", "'\\''");
    }

    public static boolean ensureEnabledAndConnected(long timeoutMs) {
        if (isConnected()) return true;
        String current = DeviceInfo.runRootCommand("settings get secure enabled_accessibility_services 2>/dev/null");
        String merged = mergeAccessibilityService(current, SERVICE_COMPONENT);
        DeviceInfo.runRootCommand(
                "settings put secure enabled_accessibility_services '" + shSingleQuoteEscape(merged) + "' ; " +
                "settings put secure accessibility_enabled 1"
        );
        long deadlineNs = System.nanoTime() + Math.max(0L, timeoutMs) * 1_000_000L;
        synchronized (CONNECT_LOCK) {
            while (!isConnected()) {
                long remainNs = deadlineNs - System.nanoTime();
                if (remainNs <= 0L) break;
                try {
                    CONNECT_LOCK.wait(Math.max(1L, remainNs / 1_000_000L));
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    break;
                }
            }
        }
        return isConnected();
    }

    public static void disableCleanly() {
        String current = DeviceInfo.runRootCommand("settings get secure enabled_accessibility_services 2>/dev/null");
        String cleaned = removeAccessibilityService(current, SERVICE_COMPONENT);
        if (cleaned.isEmpty()) {
            DeviceInfo.runRootCommand("settings delete secure enabled_accessibility_services 2>/dev/null");
        } else {
            DeviceInfo.runRootCommand(
                    "settings put secure enabled_accessibility_services '" + shSingleQuoteEscape(cleaned) + "' ; " +
                    "settings put secure accessibility_enabled 1"
            );
        }
    }

    @SuppressWarnings("deprecation")
    private static AccessibilityNodeInfo obtainTargetRoot(SglUiAccessService svc, String preferredPkg) {
        AccessibilityNodeInfo active = null;
        try {
            active = svc.getRootInActiveWindow();
        } catch (Exception ignored) {}
        boolean wantPkg = preferredPkg != null && !preferredPkg.isEmpty();
        if (active != null && (!wantPkg || preferredPkg.equals(charSeqToString(active.getPackageName())))) {
            return active;
        }
        if (wantPkg) {
            try {
                List<AccessibilityWindowInfo> windows = svc.getWindows();
                if (windows != null) {
                    for (AccessibilityWindowInfo win : windows) {
                        if (win == null) continue;
                        AccessibilityNodeInfo root = win.getRoot();
                        if (root == null) continue;
                        if (preferredPkg.equals(charSeqToString(root.getPackageName()))) {
                            safeRecycle(active);
                            return root;
                        }
                        safeRecycle(root);
                    }
                }
            } catch (Exception ignored) {}
        }
        return active;
    }

    static int countMeaningfulNodes(List<IcsUiAutomator.UiNode> nodes) {
        if (nodes == null || nodes.isEmpty()) return 0;
        int count = 0;
        for (IcsUiAutomator.UiNode n : nodes) {
            if (n == null) continue;
            boolean hasText = n.text != null && !n.text.trim().isEmpty();
            boolean hasDesc = n.desc != null && !n.desc.trim().isEmpty();
            if (hasText || hasDesc || n.clickable) {
                count++;
            }
        }
        return count;
    }

    static boolean hasMeaningfulContent(List<IcsUiAutomator.UiNode> nodes) {
        return countMeaningfulNodes(nodes) > 0;
    }

    @SuppressWarnings("deprecation")
    private static void safeRefresh(AccessibilityNodeInfo node) {
        if (node != null) {
            try {
                node.refresh();
            } catch (Exception ignored) {}
        }
    }

    public static List<IcsUiAutomator.UiNode> captureNodes(String preferredPkg) {
        SglUiAccessService svc = activeInstance;
        if (svc == null) {
            lastCaptureDiag = "svc=null ev=" + eventCount;
            return Collections.emptyList();
        }

        boolean wantPkg = preferredPkg != null && !preferredPkg.isEmpty();
        List<IcsUiAutomator.UiNode> bestNodes = Collections.emptyList();
        int bestMeaningful = -1;
        boolean activeNull = true;
        String activePkg = "";
        int winCount = 0;
        int winMatched = 0;
        String err = "";

        AccessibilityNodeInfo active = null;
        try {
            active = svc.getRootInActiveWindow();
            if (active != null) {
                activeNull = false;
                activePkg = charSeqToString(active.getPackageName());
                if (!wantPkg || activePkg.isEmpty() || preferredPkg.equals(activePkg)) {
                    safeRefresh(active);
                    List<IcsUiAutomator.UiNode> list = new ArrayList<>();
                    collectNodes(active, list, 0);
                    boolean pkgOk = !wantPkg || preferredPkg.equals(activePkg)
                            || IcsUiAutomator.xmlContainsPackage(list, preferredPkg);
                    if (pkgOk) {
                        bestNodes = list;
                        bestMeaningful = countMeaningfulNodes(list);
                    }
                }
            }
        } catch (Exception e) {
            err = e.getClass().getSimpleName();
        } finally {
            safeRecycle(active);
        }

        if (wantPkg) {
            try {
                List<AccessibilityWindowInfo> windows = svc.getWindows();
                if (windows != null) {
                    winCount = windows.size();
                    for (AccessibilityWindowInfo win : windows) {
                        if (win == null) continue;
                        AccessibilityNodeInfo root = win.getRoot();
                        if (root == null) continue;
                        try {
                            String rPkg = charSeqToString(root.getPackageName());
                            if (rPkg.isEmpty() || preferredPkg.equals(rPkg)) {
                                safeRefresh(root);
                                List<IcsUiAutomator.UiNode> list = new ArrayList<>();
                                collectNodes(root, list, 0);
                                if (preferredPkg.equals(rPkg) || IcsUiAutomator.xmlContainsPackage(list, preferredPkg)) {
                                    winMatched++;
                                    int meaningful = countMeaningfulNodes(list);
                                    if (meaningful > bestMeaningful
                                            || (meaningful == bestMeaningful && list.size() > bestNodes.size())) {
                                        bestNodes = list;
                                        bestMeaningful = meaningful;
                                    }
                                }
                            }
                        } catch (Exception ignored) {
                        } finally {
                            safeRecycle(root);
                        }
                    }
                }
            } catch (Exception e) {
                if (err.isEmpty()) err = e.getClass().getSimpleName();
            }
        }

        List<IcsUiAutomator.UiNode> evNodes = cachedEventNodes;
        int evNodesCount = 0;
        if (!evNodes.isEmpty() && (!wantPkg || preferredPkg.equals(cachedEventPkg))) {
            evNodesCount = evNodes.size();
            int meaningful = countMeaningfulNodes(evNodes);
            if (meaningful > bestMeaningful
                    || (meaningful == bestMeaningful && evNodes.size() > bestNodes.size())) {
                bestNodes = evNodes;
                bestMeaningful = meaningful;
            }
        }

        lastCaptureDiag = "ev=" + eventCount
                + " lastEvPkg=" + lastEventPkg
                + " activeNull=" + activeNull
                + " activePkg=" + activePkg
                + " wins=" + winCount + "/" + winMatched
                + " evNodes=" + evNodesCount
                + (err.isEmpty() ? "" : (" err=" + err));
        return bestNodes;
    }

    private static void collectNodes(AccessibilityNodeInfo node, List<IcsUiAutomator.UiNode> out, int depth) {
        if (node == null || depth > MAX_TREE_DEPTH || out.size() >= MAX_TREE_NODES) return;
        Rect r = new Rect();
        node.getBoundsInScreen(r);
        out.add(new IcsUiAutomator.UiNode(
                charSeqToString(node.getClassName()),
                charSeqToString(node.getPackageName()),
                charSeqToString(node.getText()),
                charSeqToString(node.getContentDescription()),
                node.isClickable(),
                r.left, r.top, r.right, r.bottom
        ));
        int count = node.getChildCount();
        for (int i = 0; i < count && out.size() < MAX_TREE_NODES; i++) {
            AccessibilityNodeInfo child = null;
            try {
                child = node.getChild(i);
                if (child != null) {
                    collectNodes(child, out, depth + 1);
                }
            } finally {
                safeRecycle(child);
            }
        }
    }

    private static final class BestClickTarget {
        AccessibilityNodeInfo node;
        long area = Long.MAX_VALUE;
    }

    public static boolean clickAt(int x, int y) {
        return clickAt(x, y, null);
    }

    public static boolean clickAt(int x, int y, String preferredPkg) {
        SglUiAccessService svc = activeInstance;
        if (svc == null) return false;

        AccessibilityNodeInfo root = obtainTargetRoot(svc, preferredPkg);
        if (root != null) {
            safeRefresh(root);
            BestClickTarget best = new BestClickTarget();
            List<AccessibilityNodeInfo> visitedNodes = new ArrayList<>();
            try {
                findBestClickable(root, x, y, 0, visitedNodes, best);
                if (best.node != null && best.node.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
                    return true;
                }
            } catch (Exception ignored) {
            } finally {
                for (AccessibilityNodeInfo visited : visitedNodes) {
                    if (visited != root) {
                        safeRecycle(visited);
                    }
                }
                safeRecycle(root);
            }
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            Path path = new Path();
            path.moveTo(x, y);
            GestureDescription.Builder builder = new GestureDescription.Builder();
            builder.addStroke(new GestureDescription.StrokeDescription(path, 0L, 30L));
            CountDownLatch latch = new CountDownLatch(1);
            AtomicBoolean ok = new AtomicBoolean(false);
            boolean dispatched = false;
            try {
                dispatched = svc.dispatchGesture(builder.build(), new GestureResultCallback() {
                    @Override
                    public void onCompleted(GestureDescription gestureDescription) {
                        ok.set(true);
                        latch.countDown();
                    }

                    @Override
                    public void onCancelled(GestureDescription gestureDescription) {
                        ok.set(false);
                        latch.countDown();
                    }
                }, null);
            } catch (Exception ignored) {}
            if (dispatched) {
                try {
                    latch.await(500L, TimeUnit.MILLISECONDS);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
                return ok.get();
            }
        }
        return false;
    }

    private static void findBestClickable(AccessibilityNodeInfo node, int x, int y, int depth,
                                          List<AccessibilityNodeInfo> visitedNodes, BestClickTarget best) {
        if (node == null || depth > MAX_TREE_DEPTH || visitedNodes.size() >= MAX_TREE_NODES) return;
        visitedNodes.add(node);
        if (node.isClickable()) {
            Rect r = new Rect();
            node.getBoundsInScreen(r);
            int w = Math.max(0, r.right - r.left);
            int h = Math.max(0, r.bottom - r.top);
            if (w > 0 && h > 0) {
                boolean contains = r.contains(x, y);
                boolean nearCenter = Math.abs(r.centerX() - x) <= 8 && Math.abs(r.centerY() - y) <= 8;
                long area = (long) w * (long) h;
                if ((contains || nearCenter) && area < best.area) {
                    best.node = node;
                    best.area = area;
                }
            }
        }
        int count = node.getChildCount();
        for (int i = 0; i < count && visitedNodes.size() < MAX_TREE_NODES; i++) {
            AccessibilityNodeInfo child = node.getChild(i);
            if (child != null) {
                findBestClickable(child, x, y, depth + 1, visitedNodes, best);
            }
        }
    }

    private static String charSeqToString(CharSequence cs) {
        return cs != null ? cs.toString() : "";
    }

    @SuppressWarnings("deprecation")
    private static void safeRecycle(AccessibilityNodeInfo node) {
        if (node != null) {
            try {
                node.recycle();
            } catch (Exception ignored) {}
        }
    }
}
