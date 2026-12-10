"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  LiveApiError, LiveChatMessage, LiveMediaPlane, LiveParticipant, LiveRole, LiveSession, LiveStageEvent,
  LiveSyncResponse, newKey, post,
} from "./live-stage-api";

const SYNC_INTERVAL_MS = 2500;
const MAX_BACKOFF_MS = 20000;

export type LiveConnection = "idle" | "connecting" | "connected" | "reconnecting" | "removed" | "not_member";

export type LiveStageState = {
  session: LiveSession | null;
  role: LiveRole | null;
  me: LiveParticipant | null;
  participants: LiveParticipant[];
  onlineCount: number;
  events: LiveStageEvent[];
  chat: LiveChatMessage[];
  reactions: Record<string, number>;
  mediaPlane: LiveMediaPlane | null;
  connection: LiveConnection;
  error: string;
};

const EMPTY: LiveStageState = {
  session: null, role: null, me: null, participants: [], onlineCount: 0, events: [], chat: [],
  reactions: {}, mediaPlane: null, connection: "idle", error: "",
};

/**
 * Keeps one Live session in sync with the canonical FastAPI control plane.
 * Each tick is a presence heartbeat plus an incremental delta (events + chat after the last
 * sequence). Network failures back off exponentially and surface a "reconnecting" state; on
 * recovery the cursors resume, so nothing is lost or duplicated.
 */
export function useLiveStage(sessionId: string | null) {
  const [state, setState] = useState<LiveStageState>(EMPTY);
  const cursors = useRef({ event: 0, chat: 0 });
  const failures = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeId = useRef<string | null>(null);
  // Idempotency keys survive retries of the same user action until the server confirms it.
  const pendingKeys = useRef(new Map<string, string>());

  const keyFor = (scope: string) => {
    const existing = pendingKeys.current.get(scope);
    if (existing) return existing;
    const created = newKey();
    pendingKeys.current.set(scope, created);
    return created;
  };

  const tick = useCallback(async () => {
    const id = activeId.current;
    if (!id) return;
    try {
      const delta = await post<LiveSyncResponse>(`/v1/live/sessions/${encodeURIComponent(id)}/sync`, {
        after_event_seq: cursors.current.event, after_chat_seq: cursors.current.chat,
      });
      if (activeId.current !== id) return;
      failures.current = 0;
      cursors.current = { event: delta.next_event_seq, chat: delta.next_chat_seq };
      setState(previous => {
        const hidden = new Set(delta.hidden_chat_message_ids);
        const knownChat = new Set(previous.chat.map(m => m.id));
        const chat = [...previous.chat, ...delta.chat.filter(m => !knownChat.has(m.id))].filter(m => !hidden.has(m.id)).slice(-300);
        const knownEvents = new Set(previous.events.map(e => e.id));
        const events = [...previous.events, ...delta.events.filter(e => !knownEvents.has(e.id))].slice(-300);
        return {
          session: delta.session, role: delta.my_role, me: delta.my_participant, participants: delta.participants,
          onlineCount: delta.online_count, events, chat, reactions: delta.reactions, mediaPlane: delta.media_plane,
          connection: "connected", error: "",
        };
      });
      const terminal = ["ended", "cancelled", "failed", "moderation_stopped"].includes(delta.session.status);
      timer.current = setTimeout(tick, terminal ? 15000 : SYNC_INTERVAL_MS);
    } catch (cause) {
      if (activeId.current !== id) return;
      const err = cause instanceof LiveApiError ? cause : null;
      if (err && err.status === 403) {
        setState(previous => ({ ...previous, connection: err.code === "LIVE_PARTICIPANT_REMOVED" ? "removed" : "not_member", error: err.message }));
        return;
      }
      failures.current += 1;
      const delay = Math.min(MAX_BACKOFF_MS, SYNC_INTERVAL_MS * 2 ** Math.min(failures.current, 4));
      setState(previous => ({ ...previous, connection: "reconnecting", error: err?.message || "Koneksi Live terputus; mencoba menyambung ulang…" }));
      timer.current = setTimeout(tick, delay);
    }
  }, []);

  const restart = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    failures.current = 0;
    void tick();
  }, [tick]);

  useEffect(() => {
    activeId.current = sessionId;
    cursors.current = { event: 0, chat: 0 };
    failures.current = 0;
    setState({ ...EMPTY, connection: sessionId ? "connecting" : "idle" });
    if (timer.current) clearTimeout(timer.current);
    if (sessionId) void tick();
    const onOnline = () => restart();
    const onVisible = () => { if (document.visibilityState === "visible") restart(); };
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      activeId.current = null;
      if (timer.current) clearTimeout(timer.current);
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [sessionId, tick, restart]);

  const act = useCallback(async <T,>(scope: string, path: string, body: Record<string, unknown> = {}, withKey = true): Promise<T> => {
    if (!sessionId) throw new Error("Pilih sesi Live terlebih dahulu.");
    const payload = withKey ? { ...body, idempotency_key: keyFor(scope) } : body;
    const result = await post<T>(`/v1/live/sessions/${encodeURIComponent(sessionId)}${path}`, payload);
    pendingKeys.current.delete(scope);
    restart();
    return result;
  }, [sessionId, restart]);

  return {
    state,
    refresh: restart,
    join: () => act("join", "/join"),
    leave: () => act("leave", "/leave"),
    respondInvite: (accept: boolean) => act(`invite:${accept}`, "/invitation", { accept }),
    sendChat: (body: string) => act(`chat:${body}`, "/chat", { body }),
    hideChat: (messageId: string, reason = "") => act(`hide:${messageId}`, `/chat/${encodeURIComponent(messageId)}/hide`, { reason }),
    react: (reaction: "like" | "clap" | "heart" | "laugh" | "wow") =>
      act(`react:${reaction}:${Date.now()}`, "/stage-events", { event_type: "stage_reaction_added", payload: { reaction } }),
    raiseHand: (raised: boolean) => act(`hand:${raised}:${Date.now()}`, "/stage-events", { event_type: "stage_hand_raised", payload: { raised } }),
    askQuestion: (text: string) => act(`qa:${text}`, "/stage-events", { event_type: "stage_qa_submitted", payload: { text } }),
    changeSlide: (slideNumber: number) =>
      act(`slide:${slideNumber}:${Date.now()}`, "/stage-events", { event_type: "stage_slide_changed", payload: { slide_number: slideNumber } }),
    transition: (nextStatus: string, reason = "", expectedVersion?: number) => {
      const version = expectedVersion ?? state.session?.version ?? 1;
      return act<{ outcome: string; session: LiveSession }>("transition", "/transition", { expected_version: version, next_status: nextStatus, reason }, false);
    },
    invite: (userId: string, role: LiveRole) => act(`invite:${userId}:${role}`, "/participants", { user_id: userId, role }),
    changeRole: (userId: string, role: LiveRole) => act(`role:${userId}:${role}`, `/participants/${encodeURIComponent(userId)}/role`, { role }),
    moderate: (userId: string, action: string, durationSeconds?: number, reason = "") =>
      act(`mod:${userId}:${action}`, `/participants/${encodeURIComponent(userId)}/moderate`,
        { action, reason, ...(durationSeconds ? { duration_seconds: durationSeconds } : {}) }),
    updateSettings: (settings: { chat_enabled?: boolean; chat_slow_mode_seconds?: number; reactions_enabled?: boolean }) =>
      liveSettings(sessionId, settings, keyFor(`settings:${JSON.stringify(settings)}`)).then(result => { restart(); return result; }),
    report: (category: string, details = "", targetUserId?: string, chatMessageId?: string) =>
      act(`report:${category}:${targetUserId ?? ""}:${chatMessageId ?? ""}`, "/reports",
        { category, details, ...(targetUserId ? { target_user_id: targetUserId } : {}), ...(chatMessageId ? { chat_message_id: chatMessageId } : {}) }),
    setRecordingConsent: (consent: boolean) => act(`consent:${consent}`, "/recording-consent", { consent }),
  };
}

async function liveSettings(sessionId: string | null, settings: Record<string, unknown>, key: string) {
  if (!sessionId) throw new Error("Pilih sesi Live terlebih dahulu.");
  const { liveRequest } = await import("./live-stage-api");
  return liveRequest(`/v1/live/sessions/${encodeURIComponent(sessionId)}/settings`, {
    method: "PATCH", body: JSON.stringify({ ...settings, idempotency_key: key }),
  });
}

export type LiveStageController = ReturnType<typeof useLiveStage>;
