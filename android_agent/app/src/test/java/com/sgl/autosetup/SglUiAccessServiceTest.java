package com.sgl.autosetup;

import org.junit.Test;

import static org.junit.Assert.*;

public class SglUiAccessServiceTest {

    private static final String ANYDESK_AOSP = "com.anydesk.adcontrol.aosp/com.anydesk.adcontrol.AccService";
    private static final String ANYDESK_AD1 = "com.anydesk.adcontrol.ad1/com.anydesk.adcontrol.AccService";

    @Test
    public void mergeAccessibilityService_handlesEmptyNullAndPreservesOtherServices() {
        assertEquals(SglUiAccessService.SERVICE_COMPONENT,
                SglUiAccessService.mergeAccessibilityService(null, SglUiAccessService.SERVICE_COMPONENT));
        assertEquals(SglUiAccessService.SERVICE_COMPONENT,
                SglUiAccessService.mergeAccessibilityService("", SglUiAccessService.SERVICE_COMPONENT));
        assertEquals(SglUiAccessService.SERVICE_COMPONENT,
                SglUiAccessService.mergeAccessibilityService("null", SglUiAccessService.SERVICE_COMPONENT));

        String existing = ANYDESK_AOSP + ":" + ANYDESK_AD1;
        assertEquals(existing + ":" + SglUiAccessService.SERVICE_COMPONENT,
                SglUiAccessService.mergeAccessibilityService(existing, SglUiAccessService.SERVICE_COMPONENT));

        // Does not duplicate full or short form
        assertEquals(existing + ":" + SglUiAccessService.SERVICE_COMPONENT,
                SglUiAccessService.mergeAccessibilityService(
                        existing + ":" + SglUiAccessService.SERVICE_COMPONENT,
                        SglUiAccessService.SERVICE_COMPONENT));
        assertEquals(existing + ":" + SglUiAccessService.SERVICE_COMPONENT_SHORT,
                SglUiAccessService.mergeAccessibilityService(
                        existing + ":" + SglUiAccessService.SERVICE_COMPONENT_SHORT,
                        SglUiAccessService.SERVICE_COMPONENT));
    }

    @Test
    public void removeAccessibilityService_preservesAnydeskAndStripsFullOrShort() {
        String existing = ANYDESK_AOSP + ":" + ANYDESK_AD1;
        assertEquals(existing,
                SglUiAccessService.removeAccessibilityService(
                        existing + ":" + SglUiAccessService.SERVICE_COMPONENT,
                        SglUiAccessService.SERVICE_COMPONENT));
        assertEquals(existing,
                SglUiAccessService.removeAccessibilityService(
                        SglUiAccessService.SERVICE_COMPONENT_SHORT + ":" + existing,
                        SglUiAccessService.SERVICE_COMPONENT));
        assertEquals("",
                SglUiAccessService.removeAccessibilityService(
                        SglUiAccessService.SERVICE_COMPONENT,
                        SglUiAccessService.SERVICE_COMPONENT));
        assertEquals("",
                SglUiAccessService.removeAccessibilityService("null", SglUiAccessService.SERVICE_COMPONENT));
    }

    @Test
    public void hasMeaningfulContent_distinguishesEmptyWrapperViewsFromRealUiNodes() {
        assertEquals(0, SglUiAccessService.countMeaningfulNodes(null));
        assertFalse(SglUiAccessService.hasMeaningfulContent(java.util.Collections.emptyList()));

        java.util.List<IcsUiAutomator.UiNode> emptyWrappers = java.util.Arrays.asList(
                new IcsUiAutomator.UiNode("android.widget.FrameLayout", "com.app.ics_content_management", "", "   ", false, 0, 0, 1280, 720),
                new IcsUiAutomator.UiNode("android.view.View", "com.app.ics_content_management", null, "", false, 0, 0, 1280, 720)
        );
        assertEquals(0, SglUiAccessService.countMeaningfulNodes(emptyWrappers));
        assertFalse(SglUiAccessService.hasMeaningfulContent(emptyWrappers));

        assertTrue(SglUiAccessService.hasMeaningfulContent(java.util.Collections.singletonList(
                new IcsUiAutomator.UiNode("android.view.View", "com.app.ics_content_management", "OK", "", false, 0, 0, 60, 40)
        )));
        assertTrue(SglUiAccessService.hasMeaningfulContent(java.util.Collections.singletonList(
                new IcsUiAutomator.UiNode("android.view.View", "com.app.ics_content_management", "", "HTTTN ICS", false, 0, 0, 200, 40)
        )));
        assertTrue(SglUiAccessService.hasMeaningfulContent(java.util.Collections.singletonList(
                new IcsUiAutomator.UiNode("android.widget.Button", "com.app.ics_content_management", "", "", true, 1191, 571, 1239, 619)
        )));
    }
}
