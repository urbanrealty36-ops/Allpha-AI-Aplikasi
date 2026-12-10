"use client";

import { useEffect } from "react";
import { getBrowserSupabase } from "../lib/supabase";

const apiBase = (process.env.NEXT_PUBLIC_API_BASE_URL || (process.env.NODE_ENV === "production" ? "https://api.allpha.web.id" : "http://localhost:8000")).replace(/\/$/, "");
const HEARTBEAT_MS = 45_000;

/**
 * Report the signed-in Human's presence to the canonical FastAPI presence service.
 * Visibility to others is enforced server-side (opt-in `show_presence` + follow + block rules).
 */
export function usePresenceHeartbeat(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    const supabase = getBrowserSupabase();
    if (!supabase) return;
    let stopped = false;

    const send = async (path: string, body?: Record<string, string>) => {
      const { data } = await supabase.auth.getSession();
      const token = data.session?.access_token;
      if (!token || (stopped && path.endsWith("heartbeat"))) return;
      await fetch(apiBase + path, {
        method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
        keepalive: path.endsWith("offline"),
        cache: "no-store",
      }).catch(() => undefined);
    };
    const beat = () => void send("/v1/presence/heartbeat", { status: document.visibilityState === "visible" ? "online" : "away", surface: "web" });
    const onVisibility = () => beat();
    const onLeave = () => void send("/v1/presence/offline");

    beat();
    const timer = setInterval(beat, HEARTBEAT_MS);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onLeave);
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onLeave);
    };
  }, [enabled]);
}
