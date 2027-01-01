package com.sgl.autosetup;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;

/**
 * Helper dựng lệnh shell an toàn cho việc tìm USB và cài đặt APK trực tiếp từ USB.
 */
public final class ApkInstallHelper {

    public enum InstallStatus {
        SUCCESS,
        NOT_FOUND,
        INSTALL_FAILED
    }

    public static final class InstallResult {
        public final InstallStatus status;
        public final String sourcePath;
        public final String detail;

        public InstallResult(InstallStatus status, String sourcePath, String detail) {
            this.status = status;
            this.sourcePath = sourcePath != null ? sourcePath : "";
            this.detail = detail != null ? detail : "";
        }

        public boolean isSuccess() {
            return status == InstallStatus.SUCCESS;
        }
    }

    private ApkInstallHelper() {}

    static String shDoubleQuote(String value) {
        if (value == null) return "";
        return value
                .replace("\\", "\\\\")
                .replace("\"", "\\\"")
                .replace("$", "\\$")
                .replace("`", "\\`");
    }

    public static boolean isSafeUsbDir(String usbDir) {
        if (usbDir == null) return false;
        for (int i = 0; i < usbDir.length(); i++) {
            char c = usbDir.charAt(i);
            if (c < 0x20 || c == 0x7f) {
                return false;
            }
        }
        String trimmed = usbDir.trim();
        if (trimmed.isEmpty()) return false;
        for (String seg : trimmed.split("/")) {
            if ("..".equals(seg)) {
                return false;
            }
        }
        return !extractUsbMountRoot(trimmed).isEmpty();
    }

    /**
     * Kiểm tra nhanh file APK ngay trong thư mục USB đã tìm thấy ở đầu quy trình,
     * tránh quét lặp lại toàn bộ /mnt/media_rw/*, /mnt/usb_storage/*, /storage/*.
     */
    public static String buildCheckDirectApkCommand(String usbDir, String apkFileName) {
        if (!isSafeUsbDir(usbDir) || apkFileName == null || apkFileName.trim().isEmpty()) {
            return "";
        }
        String qPref = shDoubleQuote(usbDir.trim());
        String qApk = shDoubleQuote(apkFileName.trim());
        return "if [ -s \"" + qPref + "/" + qApk + "\" ]; then echo \"" + qPref + "/" + qApk + "\"; fi";
    }

    /**
     * Chỉ quét các ổ USB thực tế (/mnt/media_rw/*, /mnt/usb_storage/*, /storage/* trừ emulated/self).
     * Không đọc từ bộ nhớ dự phòng nội bộ trên mạch.
     */
    public static String buildFindUsbAppFolderCommand(String[] knownApks) {
        StringBuilder usbFileChecks = new StringBuilder();
        for (int i = 0; i < knownApks.length; i++) {
            String qApk = shDoubleQuote(knownApks[i]);
            if (i > 0) {
                usbFileChecks.append(" || ");
            }
            usbFileChecks.append("[ -s \"$p/").append(qApk).append("\" ]");
        }

        return "for p in /mnt/media_rw/* /mnt/usb_storage/* /storage/*; do " +
                "  case \"$p\" in /storage/emulated|/storage/self|*/emulated|*/self) continue ;; esac; " +
                "  if [ -d \"$p/App box\" ]; then echo \"$p/App box\"; exit 0; fi; " +
                "  if " + usbFileChecks + "; then echo \"$p\"; exit 0; fi; " +
                "done 2>/dev/null";
    }

    /**
     * Tìm toàn bộ đường dẫn ứng viên cho một file APK trên các ổ USB thực tế:
     * 1. Thư mục USB đã xác định trước (nếu có)
     * 2. Toàn bộ các điểm gắn USB thực tế (/mnt/media_rw/*, /mnt/usb_storage/*, /storage/* trừ emulated/self).
     */
    public static String buildFindApkCandidatesCommand(String apkFileName, String preferredUsbDir) {
        String qApk = shDoubleQuote(apkFileName);
        StringBuilder cmd = new StringBuilder();

        if (preferredUsbDir != null && !preferredUsbDir.trim().isEmpty()) {
            String qPref = shDoubleQuote(preferredUsbDir.trim());
            cmd.append("if [ -f \"").append(qPref).append("/").append(qApk).append("\" ]; then echo \"")
                    .append(qPref).append("/").append(qApk).append("\"; fi ; ");
        }

        cmd.append("for p in /mnt/media_rw/* /mnt/usb_storage/* /storage/*; do ")
                .append("  case \"$p\" in /storage/emulated|/storage/self|*/emulated|*/self) continue ;; esac; ")
                .append("  if [ -f \"$p/App box/").append(qApk).append("\" ]; then echo \"$p/App box/").append(qApk).append("\"; fi; ")
                .append("  if [ -f \"$p/").append(qApk).append("\" ]; then echo \"$p/").append(qApk).append("\"; fi; ")
                .append("done 2>/dev/null");

        return cmd.toString();
    }

    public static List<String> parseCandidatePaths(String rawOutput) {
        LinkedHashSet<String> unique = new LinkedHashSet<>();
        if (rawOutput != null && !rawOutput.isEmpty()) {
            for (String line : rawOutput.split("\n")) {
                String trimmed = line.trim();
                if (!trimmed.isEmpty() && trimmed.startsWith("/")) {
                    unique.add(trimmed);
                }
            }
        }
        return new ArrayList<>(unique);
    }

    /**
     * Cài đặt APK trực tiếp từ USB:
     * - Ưu tiên truyền luồng qua pipe (cat "$SRC" | pm install -r -g -S "$SZ") để không tốn thêm 200MB trên /data/local/tmp
     *   và tránh lỗi SELinux khi system_server đọc trực tiếp FD từ USB.
     * - Nếu pm không hỗ trợ -S thì tự dự phòng sang cp vào /data/local/tmp/temp_install.apk có đối chiếu byte.
     */
    public static String buildInstallApkCommand(String sourcePath) {
        String qSrc = shDoubleQuote(sourcePath);
        return "SRC=\"" + qSrc + "\" ; " +
                "SZ=$(stat -c %s \"$SRC\" 2>/dev/null || wc -c < \"$SRC\" 2>/dev/null | tr -d ' ') ; " +
                "if [ -z \"$SZ\" ] || [ \"$SZ\" -le 0 ] 2>/dev/null; then echo \"SGL_ERR_EMPTY_FILE\"; exit 0; fi ; " +
                "echo \"SGL_FILE_SIZE:$SZ\" ; " +
                "RES=$( (cat \"$SRC\" | pm install -r -g -S \"$SZ\") 2>&1 ) ; " +
                "if echo \"$RES\" | grep -q \"Success\"; then echo \"$RES\"; exit 0; fi ; " +
                "if ! echo \"$RES\" | grep -qiE \"unknown option|unknown command|unrecognized option|usage:\" " +
                "&& echo \"$RES\" | grep -qiE \"Failed to parse|INSTALL_PARSE_FAILED|Invalid APK|ZipException|INSTALL_FAILED_\"; " +
                "then echo \"$RES\"; exit 0; fi ; " +
                "rm -f /data/local/tmp/temp_install.apk ; " +
                "CP_ERR=$(cp -f \"$SRC\" /data/local/tmp/temp_install.apk 2>&1) ; " +
                "if [ $? -ne 0 ]; then echo \"SGL_ERR_COPY_FAILED:$CP_ERR\"; rm -f /data/local/tmp/temp_install.apk; exit 0; fi ; " +
                "DST_SZ=$(stat -c %s /data/local/tmp/temp_install.apk 2>/dev/null || wc -c < /data/local/tmp/temp_install.apk 2>/dev/null | tr -d ' ') ; " +
                "if [ \"$SZ\" != \"$DST_SZ\" ]; then echo \"SGL_ERR_COPY_TRUNCATED:src=$SZ,dst=$DST_SZ\"; rm -f /data/local/tmp/temp_install.apk; exit 0; fi ; " +
                "chmod 644 /data/local/tmp/temp_install.apk && pm install -r -g /data/local/tmp/temp_install.apk 2>&1 ; " +
                "rm -f /data/local/tmp/temp_install.apk";
    }

    public static long parseReportedFileSize(String installOutput) {
        if (installOutput == null) return -1L;
        for (String line : installOutput.split("\n")) {
            String trimmed = line.trim();
            if (trimmed.startsWith("SGL_FILE_SIZE:")) {
                try {
                    return Long.parseLong(trimmed.substring("SGL_FILE_SIZE:".length()).trim());
                } catch (NumberFormatException ignored) {
                    return -1L;
                }
            }
        }
        return -1L;
    }

    public static String stripInternalMarkers(String installOutput) {
        if (installOutput == null) return "";
        StringBuilder sb = new StringBuilder();
        for (String line : installOutput.split("\n")) {
            if (line.trim().startsWith("SGL_FILE_SIZE:")) continue;
            if (sb.length() > 0) sb.append("\n");
            sb.append(line);
        }
        return sb.toString().trim();
    }

    public static String formatFileSizeMb(long bytes) {
        if (bytes < 0) return "? MB";
        return String.format(Locale.US, "%.1f MB", bytes / (1024.0 * 1024.0));
    }

    public enum UsbUnmountStatus {
        UNMOUNTED,
        REMOUNTED_RO,
        SKIPPED,
        FAILED
    }

    public static final class UsbUnmountResult {
        public final UsbUnmountStatus status;
        public final String detail;

        public UsbUnmountResult(UsbUnmountStatus status, String detail) {
            this.status = status;
            this.detail = detail != null ? detail : "";
        }

        public boolean isSafeToRemove() {
            return status == UsbUnmountStatus.UNMOUNTED || status == UsbUnmountStatus.REMOUNTED_RO;
        }
    }

    /**
     * Trích xuất điểm gắn gốc của ổ USB (ví dụ: "/mnt/media_rw/1A2B-3C4D/App box" -> "/mnt/media_rw/1A2B-3C4D").
     * Trả về chuỗi rỗng nếu đường dẫn không hợp lệ hoặc thuộc bộ nhớ trong của máy.
     */
    public static String extractUsbMountRoot(String usbDir) {
        if (usbDir == null) return "";
        String path = usbDir.trim();
        while (path.length() > 1 && path.endsWith("/")) {
            path = path.substring(0, path.length() - 1);
        }
        if (path.endsWith("/App box")) {
            path = path.substring(0, path.length() - "/App box".length());
        }
        while (path.length() > 1 && path.endsWith("/")) {
            path = path.substring(0, path.length() - 1);
        }
        if (path.isEmpty()
                || "/".equals(path)
                || "/storage".equals(path)
                || "/storage/emulated".equals(path)
                || path.startsWith("/storage/emulated/")
                || "/storage/self".equals(path)
                || path.startsWith("/storage/self/")
                || "/sdcard".equals(path)
                || path.startsWith("/sdcard/")
                || "/data".equals(path)
                || path.startsWith("/data/")
                || "/mnt".equals(path)
                || "/mnt/media_rw".equals(path)
                || "/mnt/usb_storage".equals(path)) {
            return "";
        }
        if (!path.startsWith("/mnt/media_rw/")
                && !path.startsWith("/mnt/usb_storage/")
                && !path.startsWith("/storage/")) {
            return "";
        }
        return path;
    }

    public static String extractUsbMountName(String usbDir) {
        String root = extractUsbMountRoot(usbDir);
        if (root.isEmpty()) return "";
        int lastSlash = root.lastIndexOf('/');
        if (lastSlash < 0 || lastSlash >= root.length() - 1) return "";
        return root.substring(lastSlash + 1);
    }

    /**
     * Dựng lệnh root ngắt kết nối USB an toàn sau khi cài xong:
     * 1. Chạy sync để xả toàn bộ bộ đệm ghi.
     * 2. Ưu tiên dùng `sm unmount` qua Android StorageManager (ngắt sạch cả FUSE/sdcardfs lẫn media_rw).
     * 3. Nếu box không có `sm` hoặc không ngắt được qua `sm`, dự phòng `umount` / `umount -l`,
     *    và cuối cùng khóa Read-Only (`mount -o remount,ro`) nếu ổ vẫn đang bị tiến trình hệ thống giữ.
     */
    public static String buildSafeUnmountUsbCommand(String usbDir) {
        return buildSafeUnmountUsbCommand(usbDir, true);
    }

    public static String buildSafeUnmountUsbCommand(String usbDir, boolean flushBeforeUnmount) {
        String mountRoot = extractUsbMountRoot(usbDir);
        String mountName = extractUsbMountName(usbDir);
        String qRoot = shDoubleQuote(mountRoot);
        String qName = shDoubleQuote(mountName);

        return (flushBeforeUnmount ? "sync ; " : "") +
                "TARGET_ROOT=\"" + qRoot + "\" ; " +
                "TARGET_NAME=\"" + qName + "\" ; " +
                "UNMOUNTED=0 ; " +
                "REMOUNTED_RO=0 ; " +
                "DETAIL=\"\" ; " +
                "if command -v sm >/dev/null 2>&1; then " +
                "  SM_OUT=$(sm list-volumes public 2>/dev/null | while read -r vid vstate vuuid vrest; do " +
                "    if [ \"$vstate\" = \"mounted\" ]; then " +
                "      if [ -z \"$TARGET_NAME\" ] || [ \"$vuuid\" = \"$TARGET_NAME\" ] || [ \"$vid\" = \"$TARGET_NAME\" ]; then " +
                "        if sm unmount \"$vid\" >/dev/null 2>&1; then " +
                "          echo \"$vid ($vuuid)\" ; " +
                "        fi ; " +
                "      fi ; " +
                "    fi ; " +
                "  done) ; " +
                "  if [ -n \"$SM_OUT\" ]; then " +
                "    UNMOUNTED=1 ; " +
                "    DETAIL=$(echo \"$SM_OUT\" | head -n 1) ; " +
                "  fi ; " +
                "fi ; " +
                "try_unmount_mp() { " +
                "  MP=\"$1\" ; " +
                "  case \"$MP\" in \"\"|\"/\"|/storage|/storage/emulated|/storage/emulated/*|/storage/self|/storage/self/*|/sdcard|/sdcard/*|/data|/data/*|/mnt|/mnt/media_rw|/mnt/usb_storage) return 1 ;; esac ; " +
                "  if grep -Fq \" $MP \" /proc/mounts 2>/dev/null; then " +
                "    sync ; " +
                "    if umount \"$MP\" 2>/dev/null || umount -l \"$MP\" 2>/dev/null; then " +
                "      UNMOUNTED=1 ; " +
                "      DETAIL=\"$MP\" ; " +
                "      return 0 ; " +
                "    elif mount -o remount,ro \"$MP\" 2>/dev/null; then " +
                "      REMOUNTED_RO=1 ; " +
                "      DETAIL=\"$MP\" ; " +
                "      return 0 ; " +
                "    fi ; " +
                "  fi ; " +
                "  return 1 ; " +
                "} ; " +
                "if [ \"$UNMOUNTED\" -eq 0 ]; then " +
                "  if [ -n \"$TARGET_ROOT\" ]; then " +
                "    try_unmount_mp \"$TARGET_ROOT\" ; " +
                "    if [ -n \"$TARGET_NAME\" ]; then " +
                "      try_unmount_mp \"/storage/$TARGET_NAME\" ; " +
                "      try_unmount_mp \"/mnt/media_rw/$TARGET_NAME\" ; " +
                "    fi ; " +
                "  else " +
                "    for p in /storage/* /mnt/media_rw/* /mnt/usb_storage/*; do " +
                "      case \"$p\" in /storage/emulated|/storage/self|*/emulated|*/self|*\"*\"*) continue ;; esac ; " +
                "      try_unmount_mp \"$p\" ; " +
                "    done ; " +
                "  fi ; " +
                "fi ; " +
                "if [ \"$UNMOUNTED\" -eq 1 ]; then " +
                "  echo \"SGL_USB_UNMOUNTED:$DETAIL\" ; " +
                "elif [ \"$REMOUNTED_RO\" -eq 1 ]; then " +
                "  echo \"SGL_USB_REMOUNTED_RO:$DETAIL\" ; " +
                "elif [ -z \"$TARGET_ROOT\" ]; then " +
                "  echo \"SGL_USB_UNMOUNT_SKIPPED\" ; " +
                "elif ! grep -Fq \" $TARGET_ROOT \" /proc/mounts 2>/dev/null; then " +
                "  echo \"SGL_USB_UNMOUNTED:$TARGET_ROOT\" ; " +
                "else " +
                "  echo \"SGL_USB_UNMOUNT_FAILED:$TARGET_ROOT\" ; " +
                "fi ; " +
                "exit 0";
    }

    public static UsbUnmountResult parseUsbUnmountResult(String rawOutput) {
        if (rawOutput == null || rawOutput.trim().isEmpty()) {
            return new UsbUnmountResult(UsbUnmountStatus.FAILED, "Empty output");
        }
        for (String line : rawOutput.split("\n")) {
            String trimmed = line.trim();
            if (trimmed.startsWith("SGL_USB_UNMOUNTED:")) {
                return new UsbUnmountResult(
                        UsbUnmountStatus.UNMOUNTED,
                        trimmed.substring("SGL_USB_UNMOUNTED:".length()).trim()
                );
            }
            if (trimmed.startsWith("SGL_USB_REMOUNTED_RO:")) {
                return new UsbUnmountResult(
                        UsbUnmountStatus.REMOUNTED_RO,
                        trimmed.substring("SGL_USB_REMOUNTED_RO:".length()).trim()
                );
            }
            if ("SGL_USB_UNMOUNT_SKIPPED".equals(trimmed)) {
                return new UsbUnmountResult(UsbUnmountStatus.SKIPPED, "");
            }
            if (trimmed.startsWith("SGL_USB_UNMOUNT_FAILED:")) {
                return new UsbUnmountResult(
                        UsbUnmountStatus.FAILED,
                        trimmed.substring("SGL_USB_UNMOUNT_FAILED:".length()).trim()
                );
            }
        }
        return new UsbUnmountResult(UsbUnmountStatus.FAILED, rawOutput.trim());
    }
}
