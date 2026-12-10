"use client";

import { useEffect, useRef } from "react";
import type { Track } from "livekit-client";
import type { MediaTile } from "@/lib/use-live-media";

export function LiveTrackVideo({ track, mirrored = false, className = "" }: { track: Track; mirrored?: boolean; className?: string }) {
  const ref = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    track.attach(element);
    return () => { track.detach(element); };
  }, [track]);
  return <video ref={ref} autoPlay playsInline muted className={`h-full w-full object-cover ${mirrored ? "-scale-x-100" : ""} ${className}`} />;
}

function LiveTrackAudio({ track }: { track: Track }) {
  const ref = useRef<HTMLAudioElement | null>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    track.attach(element);
    return () => { track.detach(element); };
  }, [track]);
  return <audio ref={ref} autoPlay />;
}

/** Plays every remote participant's audio and shows video tiles for everyone except `excludeVideoIdentity`. */
export default function LiveMediaTiles({ tiles, excludeVideoIdentity, labelFor }: {
  tiles: MediaTile[]; excludeVideoIdentity?: string | null; labelFor: (identity: string, fallback: string) => string;
}) {
  const videoTiles = tiles.filter(tile => (tile.video || tile.screen) && tile.identity !== excludeVideoIdentity);
  return (
    <>
      {tiles.filter(tile => tile.audio).map(tile => <LiveTrackAudio key={`a-${tile.identity}`} track={tile.audio as Track} />)}
      {videoTiles.length > 0 && (
        <div className="mx-auto grid w-full max-w-5xl grid-cols-2 gap-3 px-4 sm:grid-cols-3">
          {videoTiles.map(tile => (
            <div key={`v-${tile.identity}`} className={`relative aspect-video overflow-hidden rounded-2xl border-2 bg-slate-950 shadow-[3px_3px_0px_#0f172a] ${tile.speaking ? "border-emerald-500" : "border-slate-900"}`}>
              <LiveTrackVideo track={(tile.screen || tile.video) as Track} mirrored={tile.isLocal && !tile.screen} />
              <span className="absolute bottom-2 left-2 rounded-full border border-slate-900 bg-white/95 px-2 py-0.5 text-[10px] font-black text-slate-950">
                {labelFor(tile.identity, tile.name)}{tile.isLocal ? " (Anda)" : ""}{tile.micEnabled ? "" : " · mic off"}{tile.screen ? " · layar" : ""}
              </span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
