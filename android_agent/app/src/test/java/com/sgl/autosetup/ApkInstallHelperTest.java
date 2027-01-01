package com.sgl.autosetup;

import org.junit.Test;

import java.util.Arrays;
import java.util.List;

import static org.junit.Assert.*;

public class ApkInstallHelperTest {

    private static final String APK_ICS = "ics-android-box-202.apk";

    @Test
    public void findUsbAppFolderCommand_onlyScansRealUsbMountsAndNeverLocalBackup() {
        String cmd = ApkInstallHelper.buildFindUsbAppFolderCommand(
                new String[]{"02_anydesk.apk", "04_Audio_3.6_productionRelease.apk", "radio.apk", APK_ICS}
        );

        int mediaRwIdx = cmd.indexOf("/mnt/media_rw/*");
        int usbStorageIdx = cmd.indexOf("/mnt/usb_storage/*");
        int storageIdx = cmd.indexOf("/storage/*");

        assertTrue("Should check /mnt/media_rw/*", mediaRwIdx >= 0);
        assertTrue("Should check /mnt/usb_storage/*", usbStorageIdx > mediaRwIdx);
        assertTrue("Should check /storage/*", storageIdx > usbStorageIdx);
        assertFalse("Must NOT reference SGL_Backup_Apks", cmd.contains("SGL_Backup_Apks"));
        assertTrue("Should exclude /storage/emulated and /storage/self",
                cmd.contains("/storage/emulated") && cmd.contains("/storage/self"));
        assertTrue("Should require non-empty files (-s)", cmd.contains("[ -s "));
    }

    @Test
    public void findApkCandidatesCommand_onlyScansUsbAndHandlesSpacesAndParens() {
        String spacedApk = "ics-android-box (2.0.0).apk";
        String cmd = ApkInstallHelper.buildFindApkCandidatesCommand(
                spacedApk,
                "/mnt/media_rw/USB123"
        );

        int prefIdx = cmd.indexOf("/mnt/media_rw/USB123/" + spacedApk);
        int scanIdx = cmd.indexOf("for p in /mnt/media_rw/*");

        assertTrue("Preferred USB dir should be checked first", prefIdx >= 0);
        assertTrue("All USB mounts should be scanned next", scanIdx > prefIdx);
        assertFalse("Must NOT fall back to SGL_Backup_Apks", cmd.contains("SGL_Backup_Apks"));

        String cmd202 = ApkInstallHelper.buildFindApkCandidatesCommand(
                APK_ICS,
                "/mnt/media_rw/USB123"
        );
        assertTrue("Should also locate " + APK_ICS, cmd202.contains("/mnt/media_rw/USB123/" + APK_ICS));
    }

    @Test
    public void findApkCandidatesCommand_worksWhenPreferredDirIsEmpty() {
        String cmd = ApkInstallHelper.buildFindApkCandidatesCommand(APK_ICS, "");
        assertTrue("Should still scan all USB mounts", cmd.startsWith("for p in /mnt/media_rw/*"));
        assertFalse("Must NOT reference SGL_Backup_Apks", cmd.contains("SGL_Backup_Apks"));
    }

    @Test
    public void parseCandidatePaths_deduplicatesAndPreservesOrder() {
        String raw =
                "/mnt/media_rw/1234-5678/" + APK_ICS + "\n" +
                "\n" +
                "/mnt/media_rw/1234-5678/" + APK_ICS + "\n" +
                "/storage/1234-5678/" + APK_ICS + "\n";

        List<String> parsed = ApkInstallHelper.parseCandidatePaths(raw);
        assertEquals(Arrays.asList(
                "/mnt/media_rw/1234-5678/" + APK_ICS,
                "/storage/1234-5678/" + APK_ICS
        ), parsed);
    }

    @Test
    public void installApkCommand_streamsViaPipeAndHasVerifiedCopyFallback() {
        String cmd = ApkInstallHelper.buildInstallApkCommand("/mnt/media_rw/USB1/" + APK_ICS);

        assertTrue("Should reject empty files", cmd.contains("SGL_ERR_EMPTY_FILE"));
        assertTrue("Should report file size", cmd.contains("SGL_FILE_SIZE:"));
        assertTrue("Should stream via pipe to pm install -S", cmd.contains("cat \"$SRC\" | pm install -r -g -S \"$SZ\""));
        assertTrue("Should use mksh-safe subshell syntax", cmd.contains("RES=$( (cat \"$SRC\" | pm install -r -g -S \"$SZ\") 2>&1 )"));
        assertFalse("Must NOT use arithmetic expansion $((cat", cmd.contains("RES=$((cat"));
        assertTrue("Should guard unsupported pm -S option responses", cmd.contains("unknown option|unknown command|unrecognized option|usage:"));
        assertFalse("Should allow IOException to fall back to file install", cmd.contains("IOException"));
        assertTrue("Should verify copy size on fallback", cmd.contains("SGL_ERR_COPY_TRUNCATED"));
    }

    @Test
    public void parseReportedFileSizeAndStripMarkers() {
        String out = "SGL_FILE_SIZE:209419996\nSuccess";
        assertEquals(209419996L, ApkInstallHelper.parseReportedFileSize(out));
        assertEquals("Success", ApkInstallHelper.stripInternalMarkers(out));
        assertEquals("199.7 MB", ApkInstallHelper.formatFileSizeMb(209419996L));
    }

    @Test
    public void extractUsbMountRootAndName_handlesAppBoxAndRejectsInternalStorage() {
        assertEquals("/mnt/media_rw/1A2B-3C4D",
                ApkInstallHelper.extractUsbMountRoot("/mnt/media_rw/1A2B-3C4D/App box"));
        assertEquals("1A2B-3C4D",
                ApkInstallHelper.extractUsbMountName("/mnt/media_rw/1A2B-3C4D/App box"));
        assertEquals("/storage/USB_01",
                ApkInstallHelper.extractUsbMountRoot("/storage/USB_01/"));
        assertEquals("/mnt/usb_storage/USB_DISK0/udisk0",
                ApkInstallHelper.extractUsbMountRoot("/mnt/usb_storage/USB_DISK0/udisk0/App box"));

        assertEquals("", ApkInstallHelper.extractUsbMountRoot("/storage/emulated/0"));
        assertEquals("", ApkInstallHelper.extractUsbMountRoot("/storage/self/primary"));
        assertEquals("", ApkInstallHelper.extractUsbMountRoot("/sdcard/Download"));
        assertEquals("", ApkInstallHelper.extractUsbMountRoot("/data/local/tmp"));
        assertEquals("", ApkInstallHelper.extractUsbMountRoot("/mnt/media_rw"));
    }

    @Test
    public void buildSafeUnmountUsbCommand_syncsAndUsesSmUnmountWithFallback() {
        String cmd = ApkInstallHelper.buildSafeUnmountUsbCommand("/mnt/media_rw/1A2B-3C4D/App box");

        assertTrue("Should start with sync", cmd.startsWith("sync ;"));
        assertTrue("Should target extracted mount root", cmd.contains("TARGET_ROOT=\"/mnt/media_rw/1A2B-3C4D\""));
        assertTrue("Should target extracted mount name", cmd.contains("TARGET_NAME=\"1A2B-3C4D\""));
        assertTrue("Should use sm unmount for Android StorageManager", cmd.contains("sm unmount \"$vid\""));
        assertTrue("Should have umount fallback", cmd.contains("umount \"$MP\""));
        assertTrue("Should have read-only remount fallback", cmd.contains("mount -o remount,ro \"$MP\""));
        assertTrue("Should exit 0 to avoid duplicate fallback execution", cmd.endsWith("exit 0"));
    }

    @Test
    public void buildSafeUnmountUsbCommand_readOnlySkipsGlobalSyncButKeepsSmUnmountAndFallback() {
        String cmd = ApkInstallHelper.buildSafeUnmountUsbCommand("/mnt/media_rw/1A2B-3C4D/App box", false);

        assertFalse("Read-only unmount must not start with global sync", cmd.startsWith("sync ;"));
        assertFalse("Must not run trailing global sync after unmount", cmd.contains("; sync ; if [ \"$UNMOUNTED\""));
        assertTrue("Should target extracted mount root", cmd.contains("TARGET_ROOT=\"/mnt/media_rw/1A2B-3C4D\""));
        assertTrue("Should use sm unmount for Android StorageManager", cmd.contains("sm unmount \"$vid\""));
        assertTrue("Should have umount fallback", cmd.contains("umount \"$MP\""));
        assertTrue("Should have read-only remount fallback", cmd.contains("mount -o remount,ro \"$MP\""));
        assertTrue("Should exit 0 to avoid duplicate fallback execution", cmd.endsWith("exit 0"));
    }

    @Test
    public void parseUsbUnmountResult_parsesAllStatuses() {
        ApkInstallHelper.UsbUnmountResult unmounted =
                ApkInstallHelper.parseUsbUnmountResult("SGL_USB_UNMOUNTED:public:8,1 (1A2B-3C4D)");
        assertEquals(ApkInstallHelper.UsbUnmountStatus.UNMOUNTED, unmounted.status);
        assertEquals("public:8,1 (1A2B-3C4D)", unmounted.detail);
        assertTrue(unmounted.isSafeToRemove());

        ApkInstallHelper.UsbUnmountResult ro =
                ApkInstallHelper.parseUsbUnmountResult("SGL_USB_REMOUNTED_RO:/mnt/media_rw/1A2B-3C4D");
        assertEquals(ApkInstallHelper.UsbUnmountStatus.REMOUNTED_RO, ro.status);
        assertTrue(ro.isSafeToRemove());

        ApkInstallHelper.UsbUnmountResult skipped =
                ApkInstallHelper.parseUsbUnmountResult("SGL_USB_UNMOUNT_SKIPPED");
        assertEquals(ApkInstallHelper.UsbUnmountStatus.SKIPPED, skipped.status);
        assertFalse(skipped.isSafeToRemove());

        ApkInstallHelper.UsbUnmountResult failed =
                ApkInstallHelper.parseUsbUnmountResult("SGL_USB_UNMOUNT_FAILED:/mnt/media_rw/1A2B-3C4D");
        assertEquals(ApkInstallHelper.UsbUnmountStatus.FAILED, failed.status);
        assertFalse(failed.isSafeToRemove());
    }

    @Test
    public void isSafeUsbDir_validatesUsbMountsAndRejectsTraversalOrControlChars() {
        assertTrue(ApkInstallHelper.isSafeUsbDir("/mnt/media_rw/1A2B-3C4D/App box"));
        assertTrue(ApkInstallHelper.isSafeUsbDir("/storage/USB_01"));
        assertFalse(ApkInstallHelper.isSafeUsbDir(""));
        assertFalse(ApkInstallHelper.isSafeUsbDir("/sdcard/Download"));
        assertFalse(ApkInstallHelper.isSafeUsbDir("/storage/emulated/0/App box"));
        assertFalse(ApkInstallHelper.isSafeUsbDir("/mnt/media_rw/1A2B-3C4D/../evil"));
        assertFalse(ApkInstallHelper.isSafeUsbDir("/mnt/media_rw/1A2B-3C4D\nrm -rf /"));
        assertFalse(ApkInstallHelper.isSafeUsbDir("/mnt/media_rw/1A2B-3C4D\n"));
        assertEquals(
                "if [ -s \"/mnt/media_rw/1A2B-3C4D/App box/ics-android-box-202.apk\" ]; then echo \"/mnt/media_rw/1A2B-3C4D/App box/ics-android-box-202.apk\"; fi",
                ApkInstallHelper.buildCheckDirectApkCommand("/mnt/media_rw/1A2B-3C4D/App box", APK_ICS)
        );
        assertEquals("", ApkInstallHelper.buildCheckDirectApkCommand("/sdcard/Download", APK_ICS));
    }
}
