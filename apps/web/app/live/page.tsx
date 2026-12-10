"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import LiveExperienceStage, { type LiveStageBinding, type StageSlideItem } from "../../components/reference-ui/LiveExperienceStage";
import LiveStageAgentPrepPanel from "../../components/live/LiveStageAgentPrepPanel";
import LiveControlPanel from "../../components/live/LiveControlPanel";
import LiveMediaTiles, { LiveTrackVideo } from "../../components/live/LiveMediaTiles";
import { useLiveStage } from "../../lib/use-live-stage";
import { useLiveMedia } from "../../lib/use-live-media";
import { STATUS_LABEL, displayName } from "../../lib/live-stage-api";

const MEDIA_STATUSES = ["live", "paused", "reconnecting"];
const SLIDE_ROLES = ["host", "cohost", "speaker"];

function readSessionParam(): string | null {
  if (typeof window === "undefined") return null;
  return new URLSearchParams(window.location.search).get("session");
}

export default function LivePage() {
  const [revision, setRevision] = useState(0);
  const [stageTopic, setStageTopic] = useState<string | undefined>(undefined);
  const [stageSlides, setStageSlides] = useState<StageSlideItem[] | undefined>(undefined);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => { setSelectedId(readSessionParam()); }, []);

  const selectSession = useCallback((id: string | null) => {
    setSelectedId(id);
    const url = new URL(window.location.href);
    if (id) url.searchParams.set("session", id); else url.searchParams.delete("session");
    window.history.replaceState(null, "", url.toString());
  }, []);

  const controller = useLiveStage(selectedId);
  const { state } = controller;
  const session = state.session;
  const joined = state.me?.status === "joined";
  const mediaEnabled = Boolean(session && joined && MEDIA_STATUSES.includes(session.status) && ["room_ready", "active"].includes(session.media_state));
  const media = useLiveMedia(selectedId, mediaEnabled);

  function applyOutline(topic: string, slides: StageSlideItem[]) {
    setStageTopic(topic);
    setStageSlides(slides);
    setRevision(value => value + 1);
  }

  const goLive = useCallback(async () => {
    if (!session) return;
    let version = session.version;
    if (session.status === "planned") {
      const opened = await controller.transition("preparing", "", version);
      version = opened.session.version;
    }
    await controller.transition("live", "", version);
  }, [controller, session]);

  const profileFor = useCallback((userId: string) => state.participants.find(p => p.user_id === userId)?.profile, [state.participants]);

  const binding = useMemo<LiveStageBinding | undefined>(() => {
    if (!session) return undefined;
    const isHost = state.role === "host";
    const isLive = session.status === "live";
    const hostTile = media.tiles.find(tile => tile.identity === session.host_user_id);
    const hostTrack = hostTile?.screen || hostTile?.video || null;
    let chatDisabledReason: string | null = null;
    if (!joined) chatDisabledReason = "Gabung sesi untuk mengirim pesan.";
    else if (!session.chat_enabled) chatDisabledReason = "Chat dinonaktifkan oleh host.";
    else if (state.me?.chat_muted_until && new Date(state.me.chat_muted_until) > new Date()) chatDisabledReason = "Anda dibisukan sementara di chat.";
    const slideNumber = session.stage_state?.slide_number;
    return {
      statusLabel: state.connection === "reconnecting" ? "Menyambungkan ulang…" : STATUS_LABEL[session.status] ?? session.status,
      isLive,
      onToggleLive: isHost && ["planned", "preparing", "live", "paused", "reconnecting"].includes(session.status)
        ? () => { void (isLive ? controller.transition("ended") : goLive()).catch(() => controller.refresh()); }
        : undefined,
      viewerCount: state.onlineCount,
      likesCount: state.reactions.like ?? 0,
      onLike: joined && session.reactions_enabled ? () => { void controller.react("like").catch(() => undefined); } : undefined,
      chatMessages: state.chat.map(message => ({
        id: message.id,
        sender: displayName(message.author ?? profileFor(message.author_user_id), message.author_user_id),
        handle: message.author?.username ? `@${message.author.username}` : "",
        text: message.body,
      })),
      onSendChat: chatDisabledReason ? undefined : async (text: string) => { await controller.sendChat(text); },
      chatDisabledReason,
      hostVideo: hostTrack ? <LiveTrackVideo track={hostTrack} mirrored={Boolean(hostTile?.isLocal && !hostTile?.screen)} className="h-full w-full object-cover" /> : undefined,
      mediaLabel: media.connection === "connected" ? "LiveKit tersambung" : media.connection === "unavailable" ? media.error || "Media belum tersedia" : undefined,
      canPublish: media.canPublish && media.connection === "connected",
      micMuted: !media.micEnabled,
      cameraOn: media.cameraEnabled,
      onToggleMic: media.canPublish ? () => { void media.toggleMic(); } : undefined,
      onToggleCamera: media.canPublish ? () => { void media.toggleCamera(); } : undefined,
      slideIndex: typeof slideNumber === "number" ? Math.max(0, slideNumber - 1) : undefined,
      canControlSlides: joined && SLIDE_ROLES.includes(state.role ?? ""),
      onSlideChange: (index: number) => { void controller.changeSlide(index + 1).catch(() => undefined); },
    };
  }, [session, state, media, joined, controller, goLive, profileFor]);

  return (
    <>
      <LiveExperienceStage
        key={revision}
        live={binding}
        onBackToFeed={() => { window.location.assign("/feed"); }}
        userCredits={null}
        agentCredits={null}
        liveStateAvailable={Boolean(binding && joined)}
        initialTopic={stageTopic}
        initialSlides={stageSlides}
      />
      {session && media.tiles.length > 0 && (
        <section className="mx-auto max-w-6xl px-4 py-4" aria-label="Peserta video Live">
          <LiveMediaTiles tiles={media.tiles} excludeVideoIdentity={session.host_user_id} labelFor={(identity, fallback) => displayName(profileFor(identity), fallback)} />
        </section>
      )}
      <LiveControlPanel controller={controller} media={media} selectedId={selectedId} onSelect={selectSession} onGoLive={goLive} />
      <LiveStageAgentPrepPanel onApply={applyOutline} />
    </>
  );
}
