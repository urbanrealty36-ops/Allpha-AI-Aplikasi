"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Room, Track, Participant } from "livekit-client";
import { LiveMediaToken, post } from "./live-stage-api";

export type MediaConnection = "off" | "connecting" | "connected" | "reconnecting" | "failed" | "unavailable";

export type MediaTile = {
  identity: string;
  name: string;
  isLocal: boolean;
  video: Track | null;
  screen: Track | null;
  audio: Track | null;
  speaking: boolean;
  micEnabled: boolean;
  cameraEnabled: boolean;
};

/**
 * Connects to the LiveKit room for a Live session using a short-lived token issued by FastAPI.
 * The token encodes the server-decided role (publish vs subscribe-only). Media never passes
 * through FastAPI. Unexpected disconnects fetch a fresh token and reconnect with backoff.
 */
export function useLiveMedia(sessionId: string | null, enabled: boolean) {
  const [connection, setConnection] = useState<MediaConnection>("off");
  const [error, setError] = useState("");
  const [tiles, setTiles] = useState<MediaTile[]>([]);
  const [canPublish, setCanPublish] = useState(false);
  const [micEnabled, setMicEnabled] = useState(false);
  const [cameraEnabled, setCameraEnabled] = useState(false);
  const [screenEnabled, setScreenEnabled] = useState(false);
  const roomRef = useRef<Room | null>(null);
  const attempts = useRef(0);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wanted = useRef(false);

  const rebuild = useCallback(() => {
    const room = roomRef.current;
    if (!room) { setTiles([]); return; }
    const all: Participant[] = [room.localParticipant, ...Array.from(room.remoteParticipants.values())];
    setTiles(all.map(p => {
      const pubs = Array.from(p.trackPublications.values());
      const find = (source: string) => pubs.find(pub => pub.source === source && pub.track && !pub.isMuted)?.track ?? null;
      return {
        identity: p.identity, name: p.name || p.identity, isLocal: p === room.localParticipant,
        video: find("camera"), screen: find("screen_share"), audio: p === room.localParticipant ? null : find("microphone"),
        speaking: p.isSpeaking, micEnabled: p.isMicrophoneEnabled, cameraEnabled: p.isCameraEnabled,
      };
    }));
    setMicEnabled(room.localParticipant.isMicrophoneEnabled);
    setCameraEnabled(room.localParticipant.isCameraEnabled);
    setScreenEnabled(room.localParticipant.isScreenShareEnabled);
    setCanPublish(Boolean(room.localParticipant.permissions?.canPublish));
  }, []);

  const disconnect = useCallback(async () => {
    wanted.current = false;
    if (retryTimer.current) clearTimeout(retryTimer.current);
    const room = roomRef.current;
    roomRef.current = null;
    if (room) await room.disconnect();
    setTiles([]); setConnection("off"); setMicEnabled(false); setCameraEnabled(false); setScreenEnabled(false);
  }, []);

  const connect = useCallback(async () => {
    if (!sessionId) return;
    wanted.current = true;
    setConnection(attempts.current > 0 ? "reconnecting" : "connecting");
    setError("");
    try {
      const token = await post<LiveMediaToken>(`/v1/live/sessions/${encodeURIComponent(sessionId)}/media-token`);
      const { Room, RoomEvent } = await import("livekit-client");
      if (!wanted.current) return;
      const room = new Room({ adaptiveStream: true, dynacast: true });
      roomRef.current = room;
      const update = () => rebuild();
      room
        .on(RoomEvent.ParticipantConnected, update).on(RoomEvent.ParticipantDisconnected, update)
        .on(RoomEvent.TrackSubscribed, update).on(RoomEvent.TrackUnsubscribed, update)
        .on(RoomEvent.TrackMuted, update).on(RoomEvent.TrackUnmuted, update)
        .on(RoomEvent.LocalTrackPublished, update).on(RoomEvent.LocalTrackUnpublished, update)
        .on(RoomEvent.ActiveSpeakersChanged, update).on(RoomEvent.ParticipantPermissionsChanged, update)
        .on(RoomEvent.Reconnecting, () => setConnection("reconnecting"))
        .on(RoomEvent.Reconnected, () => { setConnection("connected"); update(); })
        .on(RoomEvent.Disconnected, () => {
          if (roomRef.current !== room) return;
          roomRef.current = null;
          setTiles([]);
          if (!wanted.current) { setConnection("off"); return; }
          // Server-side removal/role change or network loss: get a fresh token and retry.
          attempts.current += 1;
          if (attempts.current > 6) { setConnection("failed"); setError("Koneksi media gagal dipulihkan."); return; }
          setConnection("reconnecting");
          retryTimer.current = setTimeout(() => { void connect(); }, Math.min(15000, 1000 * 2 ** attempts.current));
        });
      await room.connect(token.server_url, token.token);
      attempts.current = 0;
      setConnection("connected");
      rebuild();
    } catch (cause) {
      roomRef.current = null;
      const message = cause instanceof Error ? cause.message : "Media Live tidak dapat terhubung.";
      const code = (cause as { code?: string })?.code;
      if (code === "LIVE_MEDIA_PROVIDER_NOT_CONFIGURED" || code === "LIVE_MEDIA_ROOM_NOT_READY" || code === "LIVE_STAGE_PARTICIPANT_REQUIRED") {
        setConnection("unavailable"); setError(message); return;
      }
      attempts.current += 1;
      setError(message);
      if (wanted.current && attempts.current <= 6) {
        setConnection("reconnecting");
        retryTimer.current = setTimeout(() => { void connect(); }, Math.min(15000, 1000 * 2 ** attempts.current));
      } else {
        setConnection("failed");
      }
    }
  }, [sessionId, rebuild]);

  useEffect(() => {
    attempts.current = 0;
    if (enabled && sessionId) void connect();
    else void disconnect();
    return () => { void disconnect(); };
  }, [enabled, sessionId, connect, disconnect]);

  const guard = async (fn: (room: Room) => Promise<unknown>) => {
    const room = roomRef.current;
    if (!room) return;
    try { await fn(room); setError(""); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Perangkat media tidak dapat diakses."); }
    rebuild();
  };

  return {
    connection, error, tiles, canPublish, micEnabled, cameraEnabled, screenEnabled,
    reconnect: () => { attempts.current = 0; void disconnect().then(() => connect()); },
    toggleMic: () => guard(room => room.localParticipant.setMicrophoneEnabled(!room.localParticipant.isMicrophoneEnabled)),
    toggleCamera: () => guard(room => room.localParticipant.setCameraEnabled(!room.localParticipant.isCameraEnabled)),
    toggleScreen: () => guard(room => room.localParticipant.setScreenShareEnabled(!room.localParticipant.isScreenShareEnabled)),
  };
}

export type LiveMediaController = ReturnType<typeof useLiveMedia>;
