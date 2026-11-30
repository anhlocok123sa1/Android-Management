package com.sgl.autosetup;

public class Constants {
    // Supabase Cloud RPC Endpoint (24/7 PostgreSQL)
    public static final String WEBHOOK_URL = "https://ecxzwxjalcifpiuskdty.supabase.co/rest/v1/rpc/sgl_webhook";
    public static final String SUPABASE_PUBLISHABLE_KEY = "sb_publishable_-GlsGNPcgUkdJQ9Bhmfn8g_a9f1Cd46";
    public static final long POLL_INTERVAL_MS = 5 * 60 * 1000L; // 5 phút
    public static final int MAX_RETRY = 3;
    public static final String TAG = "SGL_AGENT";
    public static final String NOTIFICATION_CHANNEL_ID = "sgl_agent_channel";
    public static final int NOTIFICATION_ID = 1001;
    public static final String LOCAL_TASK_DIR = "/sdcard/SGL_Tasks/";
}
